/**
 * SARN — Reversible Recycle Bin / Trash & Scoped Activity Timeline (M5d)
 *
 * Security invariants:
 * - Soft-delete ONLY for agents; NO permanent purge MCP tool exists.
 * - Single exact path only (no wildcards, no protected paths).
 * - Immutable snapshot staged under private R2 prefix `_trash/` BEFORE
 *   tombstoning catalog or retiring source.
 * - Tombstone immediately removes document from wiki_list, wiki_search,
 *   and normal wiki_read.
 * - `wiki_activity` queries trusted `activity_events` filtered by path access
 *   policy, never exposing raw `log.md`.
 */

import type { Env } from "../types";
import { normalizePrefix } from "../middleware/path-guard";
import {
  acquireDocLock,
  canAccessWikiPath,
  decodeSignedCursor,
  encodeSignedCursor,
  isPathRetired,
  newImmutableDocId,
  normalizeFolderPrefix,
  normalizeWikiPath,
  principalCursorBinding,
  recordRetiredPath,
  releaseDocLock,
  verifyDocLock,
  type PrincipalContext,
} from "../policy/access";
import { sha256Base64Url } from "../security/crypto-totp";
import { indexDocumentFromR2, purgeDocumentIndex } from "./indexer";
import { recordActivityEvent, recordRevision } from "./history";
import type { ServiceResult } from "./catalog";

const PLAN_TTL_MS = 15 * 60 * 1000;
const RETENTION_REVIEW_MS = 30 * 24 * 60 * 60 * 1000;
const createOnly = { onlyIf: { etagDoesNotMatch: "*" } };

export async function trashDocument(
  env: Env,
  principal: PrincipalContext & { label?: string },
  input: {
    path: string;
    if_match: string;
    dry_run?: boolean;
    approved_plan_id?: string;
    reason?: string;
    channel?: "oauth" | "mcp" | "api" | "web";
  },
): Promise<ServiceResult<Record<string, unknown>>> {
  if (!env.SEARCH_DB || !env.WIKI_BUCKET) {
    return { ok: false, status: 503, error: "storage_unavailable", message: "SEARCH_DB or WIKI_BUCKET not bound" };
  }
  if (!input.path || input.path.includes("*") || input.path.includes("?")) {
    return { ok: false, status: 400, error: "invalid_path", message: "Exact single .md path required (no wildcards)" };
  }
  const canonical = normalizeWikiPath(input.path);
  if (!canonical || !canAccessWikiPath(principal, canonical, "write")) {
    return { ok: false, status: 403, error: "forbidden", message: "Not authorized to trash this path" };
  }
  if (!input.if_match) {
    return { ok: false, status: 428, error: "precondition_required", message: "if_match with current ETag is required" };
  }

  const wikiPrefix = normalizePrefix(env);
  const srcObj = await env.WIKI_BUCKET.get(`${wikiPrefix}${canonical}`);
  if (!srcObj) return { ok: false, status: 404, error: "not_found", message: "Document not found" };
  const cleanMatch = input.if_match.replace(/^"|"$/g, "");
  if (srcObj.etag !== cleanMatch) {
    return { ok: false, status: 412, error: "conflict", message: "ETag mismatch; re-read document" };
  }

  const dryRun = input.dry_run !== false;
  const now = Date.now();
  const retentionUntil = now + RETENTION_REVIEW_MS;

  if (dryRun) {
    const planId = `plan_trash_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const expiresAt = now + PLAN_TTL_MS;
    await env.SEARCH_DB.prepare(
      `INSERT INTO action_plans(plan_id, kind, actor_id, manifest_json, expires_at, created_at)
       VALUES (?, 'trash', ?, ?, ?, ?)`,
    )
      .bind(planId, principal.actor, JSON.stringify({ path: canonical, etag: srcObj.etag }), expiresAt, now)
      .run();

    return {
      ok: true,
      data: {
        dry_run: true,
        plan_id: planId,
        expires_at: new Date(expiresAt).toISOString(),
        path: canonical,
        source_etag: srcObj.etag,
        retention_review_until: new Date(retentionUntil).toISOString(),
        reversible: true,
      },
    };
  }

  if (!input.approved_plan_id) {
    return { ok: false, status: 400, error: "approval_required", message: "approved_plan_id required to trash document" };
  }

  const plan = await env.SEARCH_DB.prepare(
    "SELECT plan_id, actor_id, manifest_json, expires_at, consumed_at FROM action_plans WHERE plan_id = ? AND kind = 'trash'",
  )
    .bind(input.approved_plan_id)
    .first<{ plan_id: string; actor_id: string; manifest_json: string; expires_at: number; consumed_at: number | null }>();

  if (!plan || plan.actor_id !== principal.actor || plan.consumed_at !== null || plan.expires_at <= now) {
    return { ok: false, status: 409, error: "invalid_or_expired_plan", message: "Plan missing, expired, or already used" };
  }
  const manifest = JSON.parse(plan.manifest_json) as { path: string; etag: string };
  if (manifest.path !== canonical || manifest.etag !== srcObj.etag) {
    return { ok: false, status: 409, error: "plan_manifest_mismatch", message: "Document changed since preview" };
  }

  // R04: Acquire per-document mutation lease before staging snapshot and retiring source.
  const lockOwner = await acquireDocLock(env, canonical);
  if (!lockOwner) {
    return { ok: false, status: 409, error: "document_locked", message: "Concurrent mutation in progress; retry" };
  }

  try {
    const freshSrc = await env.WIKI_BUCKET.get(`${wikiPrefix}${canonical}`);
    if (!freshSrc || freshSrc.etag !== srcObj.etag) {
      return { ok: false, status: 412, error: "conflict", message: "Document modified concurrently; re-read before trashing" };
    }

    const content = await freshSrc.text();
    const contentHash = (await sha256Base64Url(content)).slice(0, 32);
    const trashId = `trash_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const snapshotRef = `_trash/${trashId}.md`;

    // 1. Stage immutable snapshot in private trash store.
    const staged = await env.WIKI_BUCKET.put(snapshotRef, content, createOnly);
    if (!staged) return { ok: false, status: 500, error: "snapshot_failed", message: "Failed to stage trash snapshot" };
    const verified = await env.WIKI_BUCKET.get(snapshotRef);
    if (!verified || (await sha256Base64Url(await verified.text())).slice(0, 32) !== contentHash) {
      return { ok: false, status: 500, error: "snapshot_verification_failed", message: "Trash snapshot checksum mismatch" };
    }

    // 2. (F2 race-free retirement) Verify lease & source ETag, then commit durable logical
    // tombstone in `retired_paths` keyed by (canonical, srcObj.etag). Never issue unconditional
    // R2 delete so concurrent writer bytes can never be lost.
    const leaseStillValid = await verifyDocLock(env, canonical, lockOwner);
    const recheck = await env.WIKI_BUCKET.get(`${wikiPrefix}${canonical}`);
    if (!leaseStillValid || !recheck || recheck.etag !== srcObj.etag) {
      return {
        ok: false,
        status: 409,
        error: "lease_expired_or_concurrent_write",
        message: "Lease expired or source changed concurrently; original retained safely",
      };
    }

    // 3. Record trash metadata + durable logical tombstone + purge FTS/chunks/vectors.
    const existingDoc = await env.SEARCH_DB.prepare(
      "SELECT doc_id, title, revision FROM documents WHERE path = ? AND state = 'active' LIMIT 1",
    )
      .bind(canonical)
      .first<{ doc_id: string; title: string; revision: number }>();
    const docId = existingDoc?.doc_id || newImmutableDocId();
    const title = existingDoc?.title || (canonical.split("/").pop() || canonical).replace(/\.md$/i, "");
    const revAtDelete = existingDoc?.revision ?? 1;
    const safeReason = (input.reason || "").replace(/[\r\n]+/g, " ").slice(0, 240);

    await env.SEARCH_DB.prepare(
      `INSERT INTO trash_records(
         trash_id, doc_id, original_path, original_title, deleted_by_actor_id, deleted_by_label,
         deleted_at, retention_until, reason, revision_at_delete, source_etag, content_hash,
         snapshot_ref, policy_class, state, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'shared', 'trashed', ?)`,
    )
      .bind(
        trashId,
        docId,
        canonical,
        title,
        principal.actor,
        (principal.label || principal.actor).slice(0, 80),
        now,
        retentionUntil,
        safeReason,
        revAtDelete,
        srcObj.etag,
        contentHash,
        snapshotRef,
        now,
      )
      .run();

    await recordRetiredPath(env, {
      path: canonical,
      retiredEtag: srcObj.etag,
      docId,
      reason: "trashed",
    });

    await purgeDocumentIndex(env, docId);
    if (existingDoc) {
      await env.SEARCH_DB.prepare(
        "UPDATE documents SET state = 'trashed', index_state = 'ready', updated_at = ? WHERE doc_id = ?",
      )
        .bind(now, docId)
        .run();
    }
    await env.SEARCH_DB.prepare("UPDATE action_plans SET consumed_at = ? WHERE plan_id = ?").bind(now, plan.plan_id).run();

    await recordActivityEvent(env, {
      docId,
      path: canonical,
      actorType: principal.role,
      actorId: principal.actor,
      actorLabel: principal.label || principal.actor,
      channel: input.channel || "mcp",
      action: "trash",
      versionNum: revAtDelete,
      summary: safeReason || "Moved to trash",
    });

    return {
      ok: true,
      data: {
        ok: true,
        trash_id: trashId,
        doc_id: docId,
        original_path: canonical,
        retention_until: new Date(retentionUntil).toISOString(),
        source_retired: false,
        retirement_mode: "logical_tombstone",
        state: "trashed",
      },
    };
  } finally {
    await releaseDocLock(env, canonical, lockOwner);
  }
}

export async function listTrash(
  env: Env,
  principal: PrincipalContext,
  input: { prefix?: string; limit?: number; cursor?: string },
): Promise<ServiceResult<{
  items: Array<{
    trash_id: string;
    original_path: string;
    original_title: string;
    deleted_by: string;
    deleted_at: string;
    retention_until: string;
    reason: string;
    state: string;
  }>;
  next_cursor: string | null;
}>> {
  if (!env.SEARCH_DB) {
    return { ok: false, status: 503, error: "search_db_not_bound", message: "SEARCH_DB is not bound" };
  }
  const prefix = normalizeFolderPrefix(input.prefix);
  if (prefix === null) {
    return { ok: false, status: 400, error: "invalid_prefix", message: "Invalid or protected prefix" };
  }
  const limit = input.limit ?? 20;
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    return { ok: false, status: 400, error: "invalid_limit", message: "limit must be 1..50" };
  }

  const binding = principalCursorBinding(principal, "wiki_trash_list", { prefix });
  let offset = 0;
  if (input.cursor) {
    const decoded = await decodeSignedCursor<{ offset?: unknown }>(env, input.cursor, binding);
    if (!decoded || typeof decoded.offset !== "number" || !Number.isInteger(decoded.offset) || decoded.offset < 0) {
      return { ok: false, status: 400, error: "invalid_cursor", message: "Invalid cursor" };
    }
    offset = decoded.offset;
  }

  const where = ["state = 'trashed'", "policy_class = 'shared'"];
  const binds: (string | number)[] = [];
  if (prefix) {
    where.push("SUBSTR(original_path, 1, ?) = ?");
    binds.push(prefix.length, prefix);
  }

  const { results } = await env.SEARCH_DB.prepare(
    `SELECT trash_id, original_path, original_title, deleted_by_label, deleted_at, retention_until, reason, state
     FROM trash_records WHERE ${where.join(" AND ")} ORDER BY deleted_at DESC LIMIT ? OFFSET ?`,
  )
    .bind(...binds, limit + 15, offset)
    .all<{
      trash_id: string;
      original_path: string;
      original_title: string;
      deleted_by_label: string;
      deleted_at: number;
      retention_until: number;
      reason: string;
      state: string;
    }>();

  const authorized = results.filter((r) => canAccessWikiPath(principal, r.original_path, "discover"));
  const hasMore = authorized.length > limit;
  const page = authorized.slice(0, limit);
  const nextCursor = hasMore ? await encodeSignedCursor(env, binding, { offset: offset + limit }) : null;

  return {
    ok: true,
    data: {
      items: page.map((r) => ({
        trash_id: r.trash_id,
        original_path: r.original_path,
        original_title: r.original_title,
        deleted_by: r.deleted_by_label,
        deleted_at: new Date(r.deleted_at).toISOString(),
        retention_until: new Date(r.retention_until).toISOString(),
        reason: r.reason,
        state: r.state,
      })),
      next_cursor: nextCursor,
    },
  };
}

export async function restoreTrash(
  env: Env,
  principal: PrincipalContext & { label?: string },
  input: {
    trash_id: string;
    destination?: string;
    dry_run?: boolean;
    approved_plan_id?: string;
    channel?: "oauth" | "mcp" | "api" | "web";
  },
): Promise<ServiceResult<Record<string, unknown>>> {
  if (!env.SEARCH_DB || !env.WIKI_BUCKET) {
    return { ok: false, status: 503, error: "storage_unavailable", message: "SEARCH_DB or WIKI_BUCKET not bound" };
  }

  const record = await env.SEARCH_DB.prepare("SELECT * FROM trash_records WHERE trash_id = ?")
    .bind(input.trash_id)
    .first<{
      trash_id: string;
      doc_id: string;
      original_path: string;
      content_hash: string;
      snapshot_ref: string;
      state: string;
    }>();

  if (!record || record.state !== "trashed") {
    return { ok: false, status: 404, error: "not_found", message: "Trashed record not found" };
  }
  if (!canAccessWikiPath(principal, record.original_path, "discover")) {
    return { ok: false, status: 404, error: "not_found", message: "Trashed record not found" };
  }

  const targetPath = normalizeWikiPath(input.destination || record.original_path);
  if (!targetPath || !canAccessWikiPath(principal, targetPath, "write")) {
    return { ok: false, status: 403, error: "forbidden", message: "Not authorized to restore to target path" };
  }

  const wikiPrefix = normalizePrefix(env);
  const existing = await env.WIKI_BUCKET.get(`${wikiPrefix}${targetPath}`);
  const existingRetired = existing ? await isPathRetired(env, targetPath, existing.etag) : false;
  if (existing && !existingRetired) {
    return { ok: false, status: 409, error: "destination_exists", message: "Target path already exists; choose an alternate destination" };
  }

  const dryRun = input.dry_run !== false;
  const now = Date.now();
  if (dryRun) {
    const planId = `plan_trestore_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const expiresAt = now + PLAN_TTL_MS;
    await env.SEARCH_DB.prepare(
      `INSERT INTO action_plans(plan_id, kind, actor_id, manifest_json, expires_at, created_at)
       VALUES (?, 'trash_restore', ?, ?, ?, ?)`,
    )
      .bind(planId, principal.actor, JSON.stringify({ trash_id: record.trash_id, targetPath }), expiresAt, now)
      .run();

    return {
      ok: true,
      data: {
        dry_run: true,
        plan_id: planId,
        expires_at: new Date(expiresAt).toISOString(),
        trash_id: record.trash_id,
        original_path: record.original_path,
        destination_path: targetPath,
      },
    };
  }

  if (!input.approved_plan_id) {
    return { ok: false, status: 400, error: "approval_required", message: "approved_plan_id required to restore from trash" };
  }

  const plan = await env.SEARCH_DB.prepare(
    "SELECT plan_id, actor_id, manifest_json, expires_at, consumed_at FROM action_plans WHERE plan_id = ? AND kind = 'trash_restore'",
  )
    .bind(input.approved_plan_id)
    .first<{ plan_id: string; actor_id: string; manifest_json: string; expires_at: number; consumed_at: number | null }>();

  if (!plan || plan.actor_id !== principal.actor || plan.consumed_at !== null || plan.expires_at <= now) {
    return { ok: false, status: 409, error: "invalid_or_expired_plan", message: "Plan missing, expired, or consumed" };
  }
  const manifest = JSON.parse(plan.manifest_json) as { trash_id: string; targetPath: string };
  if (manifest.trash_id !== record.trash_id || manifest.targetPath !== targetPath) {
    return { ok: false, status: 409, error: "plan_manifest_mismatch", message: "Restore target does not match preview" };
  }

  const snap = await env.WIKI_BUCKET.get(record.snapshot_ref);
  if (!snap) return { ok: false, status: 404, error: "snapshot_missing", message: "Trash snapshot missing" };
  const content = await snap.text();
  if ((await sha256Base64Url(content)).slice(0, 32) !== record.content_hash) {
    return { ok: false, status: 500, error: "snapshot_corrupted", message: "Trash snapshot integrity check failed" };
  }

  const lockOwner = await acquireDocLock(env, targetPath);
  if (!lockOwner) {
    return { ok: false, status: 409, error: "document_locked", message: "Concurrent mutation in progress; retry" };
  }

  try {
    const currentTarget = await env.WIKI_BUCKET.get(`${wikiPrefix}${targetPath}`);
    let restoredObj;
    if (currentTarget) {
      // Only overwrite a logically retired (tombstoned) old object at the exact same ETag.
      if (!(await isPathRetired(env, targetPath, currentTarget.etag))) {
        return { ok: false, status: 409, error: "destination_exists", message: "Target created concurrently" };
      }
      restoredObj = await env.WIKI_BUCKET.put(`${wikiPrefix}${targetPath}`, content, {
        onlyIf: { etagMatches: currentTarget.etag },
      });
      await env.SEARCH_DB.prepare("DELETE FROM retired_paths WHERE path = ? AND retired_etag = ?")
        .bind(targetPath, currentTarget.etag)
        .run();
    } else {
      restoredObj = await env.WIKI_BUCKET.put(`${wikiPrefix}${targetPath}`, content, createOnly);
    }
    if (!restoredObj) {
      return { ok: false, status: 409, error: "destination_exists", message: "Target created concurrently" };
    }

    await env.SEARCH_DB.prepare("UPDATE action_plans SET consumed_at = ? WHERE plan_id = ?").bind(now, plan.plan_id).run();
    await env.SEARCH_DB.prepare(
      "UPDATE trash_records SET state = 'restored', restored_path = ?, updated_at = ? WHERE trash_id = ?",
    )
      .bind(targetPath, now, record.trash_id)
      .run();

    await env.SEARCH_DB.prepare(
      "UPDATE documents SET path = ?, state = 'active', etag = ?, index_state = 'pending', updated_at = ? WHERE doc_id = ?",
    )
      .bind(targetPath, restoredObj.etag, now, record.doc_id)
      .run();

    const rev = await recordRevision(env, {
      relativePath: targetPath,
      content,
      etag: restoredObj.etag,
      actorType: principal.role,
      actorId: principal.actor,
      actorLabel: principal.label || principal.actor,
      channel: input.channel || "mcp",
      action: "restore",
      summary: `Restored from trash (${record.trash_id})`,
      docIdOverride: record.doc_id,
    });

    await indexDocumentFromR2(env, targetPath, undefined, record.doc_id).catch(() => {});

    return {
      ok: true,
      data: {
        ok: true,
        trash_id: record.trash_id,
        doc_id: record.doc_id,
        path: targetPath,
        etag: restoredObj.etag,
        revision_id: rev?.revision_id ?? null,
        version: rev?.rev_num ?? null,
        state: "restored",
      },
    };
  } finally {
    await releaseDocLock(env, targetPath, lockOwner);
  }
}

export async function listActivity(
  env: Env,
  principal: PrincipalContext,
  input: {
    prefix?: string;
    query?: string;
    actor?: string;
    action?: string;
    since?: string;
    until?: string;
    limit?: number;
    cursor?: string;
  },
): Promise<ServiceResult<{
  events: Array<{
    event_id: string;
    path: string;
    actor_label: string;
    actor_type: string;
    channel: string;
    action: string;
    version: number | null;
    summary: string;
    created_at: string;
  }>;
  next_cursor: string | null;
}>> {
  if (!env.SEARCH_DB) {
    return { ok: false, status: 503, error: "search_db_not_bound", message: "SEARCH_DB is not bound" };
  }
  const prefix = normalizeFolderPrefix(input.prefix);
  if (prefix === null) {
    return { ok: false, status: 400, error: "invalid_prefix", message: "Invalid or protected prefix" };
  }
  const limit = input.limit ?? 20;
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    return { ok: false, status: 400, error: "invalid_limit", message: "limit must be 1..50" };
  }

  const binding = principalCursorBinding(principal, "wiki_activity", {
    prefix,
    query: input.query || "",
    actor: input.actor || "",
    action: input.action || "",
  });
  let offset = 0;
  if (input.cursor) {
    const decoded = await decodeSignedCursor<{ offset?: unknown }>(env, input.cursor, binding);
    if (!decoded || typeof decoded.offset !== "number" || !Number.isInteger(decoded.offset) || decoded.offset < 0) {
      return { ok: false, status: 400, error: "invalid_cursor", message: "Invalid cursor" };
    }
    offset = decoded.offset;
  }

  const where = ["visibility = 'shared'"];
  const binds: (string | number)[] = [];
  if (prefix) {
    where.push("SUBSTR(path, 1, ?) = ?");
    binds.push(prefix.length, prefix);
  }
  if (input.query) {
    const needle = input.query.trim().toLowerCase().slice(0, 200);
    where.push("(INSTR(LOWER(path), ?) > 0 OR INSTR(LOWER(summary), ?) > 0)");
    binds.push(needle, needle);
  }
  if (input.actor) {
    where.push("LOWER(actor_label) = LOWER(?)");
    binds.push(input.actor.trim().slice(0, 80));
  }
  if (input.action) {
    where.push("action = ?");
    binds.push(input.action.trim().slice(0, 40));
  }
  if (input.since) {
    const ts = Date.parse(input.since);
    if (Number.isFinite(ts)) {
      where.push("created_at >= ?");
      binds.push(ts);
    }
  }
  if (input.until) {
    const ts = Date.parse(input.until);
    if (Number.isFinite(ts)) {
      where.push("created_at <= ?");
      binds.push(ts);
    }
  }

  const { results } = await env.SEARCH_DB.prepare(
    `SELECT event_id, path, actor_label, actor_type, channel, action, version_num, summary, created_at
     FROM activity_events
     WHERE ${where.join(" AND ")}
     ORDER BY created_at DESC, event_id DESC
     LIMIT ? OFFSET ?`,
  )
    .bind(...binds, limit + 20, offset)
    .all<{
      event_id: string;
      path: string;
      actor_label: string;
      actor_type: string;
      channel: string;
      action: string;
      version_num: number | null;
      summary: string;
      created_at: number;
    }>();

  const authorized = results.filter((r) => canAccessWikiPath(principal, r.path, "discover"));
  const hasMore = authorized.length > limit;
  const page = authorized.slice(0, limit);
  const nextCursor = hasMore ? await encodeSignedCursor(env, binding, { offset: offset + limit }) : null;

  return {
    ok: true,
    data: {
      events: page.map((e) => ({
        event_id: e.event_id,
        path: e.path,
        actor_label: e.actor_label,
        actor_type: e.actor_type,
        channel: e.channel,
        action: e.action,
        version: e.version_num,
        summary: e.summary,
        created_at: new Date(e.created_at).toISOString(),
      })),
      next_cursor: nextCursor,
    },
  };
}
