/**
 * SARN — Verified Author Attribution & Immutable Version History (M5c)
 *
 * Security invariants:
 * - Actor identity, channel, and UTC timestamp come strictly from trusted
 *   Worker authentication — NEVER from Markdown front matter.
 * - Immutable snapshots are stored in private R2 prefix `_history/` using
 *   conditional create (`If-None-Match: *`), inaccessible to generic wiki tools.
 * - Restore ALWAYS creates a new revision with `restored_from_revision_id` and
 *   NEVER deletes or rewinds prior history.
 */

import type { Env } from "../types";
import { normalizePrefix } from "../middleware/path-guard";
import {
  acquireDocLock,
  canAccessWikiPath,
  decodeSignedCursor,
  encodeSignedCursor,
  isIndexableWikiPath,
  newImmutableDocId,
  normalizeWikiPath,
  principalCursorBinding,
  releaseDocLock,
  resolveActiveDocId,
  type PrincipalContext,
} from "../policy/access";
import { sha256Base64Url } from "../security/crypto-totp";
import { recordWriteAndEnqueue, indexDocumentFromR2 } from "./indexer";
import type { ServiceResult } from "./catalog";

const PLAN_TTL_MS = 15 * 60 * 1000;
const MAX_DIFF_LINES = 400;
const createOnly = { onlyIf: { etagDoesNotMatch: "*" } };

export interface RecordRevisionInput {
  relativePath: string;
  content: string;
  etag: string | null;
  parentEtag?: string | null;
  actorType: "agent" | "human" | "system";
  actorId: string;
  actorLabel: string;
  channel: "oauth" | "mcp" | "api" | "web" | "system";
  action: "create" | "update" | "move" | "rename" | "restore" | "baseline";
  summary?: string;
  restoredFromRevisionId?: string | null;
  docIdOverride?: string;
}

export async function recordActivityEvent(
  env: Env,
  input: {
    docId?: string | null;
    path: string;
    actorType: string;
    actorId: string;
    actorLabel: string;
    channel: string;
    action: string;
    versionNum?: number | null;
    summary?: string;
  },
): Promise<void> {
  if (!env.SEARCH_DB) return;
  try {
    const eventId = `act_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
    const safeSummary = (input.summary || "").replace(/[\r\n]+/g, " ").slice(0, 300);
    await env.SEARCH_DB.prepare(
      `INSERT INTO activity_events(
         event_id, doc_id, path, actor_type, actor_id, actor_label, channel,
         action, version_num, summary, visibility, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'shared', ?)`,
    )
      .bind(
        eventId,
        input.docId ?? null,
        input.path,
        input.actorType,
        input.actorId,
        input.actorLabel.slice(0, 80),
        input.channel,
        input.action,
        input.versionNum ?? null,
        safeSummary,
        Date.now(),
      )
      .run();
  } catch {
    console.warn("activity_event_record_failed");
  }
}

/**
 * Stages an immutable snapshot under `_history/` and records a verified
 * revision row + activity event. Returns null on storage outage without
 * throwing so an already-committed R2 write is never falsely reported failed.
 */
export async function recordRevision(
  env: Env,
  input: RecordRevisionInput,
): Promise<{ revision_id: string; rev_num: number } | null> {
  if (!env.SEARCH_DB || !env.WIKI_BUCKET || !isIndexableWikiPath(input.relativePath)) {
    return null;
  }

  try {
    const now = Date.now();
    const docId =
      input.docIdOverride ||
      (await resolveActiveDocId(env, input.relativePath)) ||
      newImmutableDocId();
    const contentHash = (await sha256Base64Url(input.content)).slice(0, 32);
    const prev = await env.SEARCH_DB.prepare(
      "SELECT revision_id, rev_num, etag FROM revisions WHERE doc_id = ? ORDER BY rev_num DESC LIMIT 1",
    )
      .bind(docId)
      .first<{ revision_id: string; rev_num: number; etag: string | null }>();

    const revNum = (prev?.rev_num ?? 0) + 1;
    const revisionId = `rev_${docId.slice(0, 12)}_v${revNum}_${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`;
    const snapshotRef = `_history/${docId}/${revisionId}.md`;

    const staged = await env.WIKI_BUCKET.put(snapshotRef, input.content, createOnly);
    if (!staged) return null;

    const safeSummary = (input.summary || "").replace(/[\r\n]+/g, " ").slice(0, 300);
    await env.SEARCH_DB.prepare(
      `INSERT INTO revisions(
         revision_id, doc_id, rev_num, path_at_commit, parent_revision_id, parent_etag,
         content_hash, etag, snapshot_ref, actor_type, actor_id, actor_label, channel,
         action, summary, restored_from_revision_id, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        revisionId,
        docId,
        revNum,
        input.relativePath,
        prev?.revision_id ?? null,
        input.parentEtag ?? prev?.etag ?? null,
        contentHash,
        input.etag,
        snapshotRef,
        input.actorType,
        input.actorId,
        input.actorLabel.slice(0, 80),
        input.channel,
        input.action,
        safeSummary,
        input.restoredFromRevisionId ?? null,
        now,
      )
      .run();

    await recordActivityEvent(env, {
      docId,
      path: input.relativePath,
      actorType: input.actorType,
      actorId: input.actorId,
      actorLabel: input.actorLabel,
      channel: input.channel,
      action: input.action,
      versionNum: revNum,
      summary: safeSummary,
    });

    return { revision_id: revisionId, rev_num: revNum };
  } catch {
    console.warn("revision_record_failed");
    return null;
  }
}

async function resolveDocIdForPath(env: Env, relativePath: string): Promise<string | null> {
  // R03/R08: Resolve strictly by active canonical path; never fall back to a path hash.
  return resolveActiveDocId(env, relativePath);
}

export async function listHistory(
  env: Env,
  principal: PrincipalContext,
  input: { path: string; limit?: number; cursor?: string },
): Promise<ServiceResult<{
  path: string;
  revisions: Array<{
    revision_id: string;
    version: number;
    path_at_commit: string;
    actor_label: string;
    actor_type: string;
    channel: string;
    action: string;
    summary: string;
    etag: string | null;
    restored_from_revision_id: string | null;
    created_at: string;
  }>;
  next_cursor: string | null;
}>> {
  if (!env.SEARCH_DB) {
    return { ok: false, status: 503, error: "search_db_not_bound", message: "SEARCH_DB is not bound" };
  }
  const canonical = normalizeWikiPath(input.path);
  if (!canonical || !canAccessWikiPath(principal, canonical, "discover")) {
    return { ok: false, status: 404, error: "not_found", message: "Document not found" };
  }

  const limit = input.limit ?? 20;
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    return { ok: false, status: 400, error: "invalid_limit", message: "limit must be 1..50" };
  }

  const binding = principalCursorBinding(principal, "wiki_history", { path: canonical });
  let offset = 0;
  if (input.cursor) {
    const decoded = await decodeSignedCursor<{ offset?: unknown }>(env, input.cursor, binding);
    if (!decoded || typeof decoded.offset !== "number" || !Number.isInteger(decoded.offset) || decoded.offset < 0) {
      return { ok: false, status: 400, error: "invalid_cursor", message: "Invalid pagination cursor" };
    }
    offset = decoded.offset;
  }

  const docId = await resolveDocIdForPath(env, canonical);
  if (!docId) return { ok: false, status: 404, error: "not_found", message: "Document not found" };

  const { results } = await env.SEARCH_DB.prepare(
    `SELECT revision_id, rev_num, path_at_commit, actor_label, actor_type, channel, action,
            summary, etag, restored_from_revision_id, created_at
     FROM revisions
     WHERE doc_id = ?
     ORDER BY rev_num DESC
     LIMIT ? OFFSET ?`,
  )
    .bind(docId, limit + 1, offset)
    .all<{
      revision_id: string;
      rev_num: number;
      path_at_commit: string;
      actor_label: string;
      actor_type: string;
      channel: string;
      action: string;
      summary: string;
      etag: string | null;
      restored_from_revision_id: string | null;
      created_at: number;
    }>();

  // R08: Enforce historical path policy on every revision (cross-prefix moves never leak unauthorized history).
  const permitted = results.filter((r) => canAccessWikiPath(principal, r.path_at_commit, "discover"));
  const hasMore = permitted.length > limit;
  const page = permitted.slice(0, limit);
  const nextCursor = hasMore ? await encodeSignedCursor(env, binding, { offset: offset + limit }) : null;

  return {
    ok: true,
    data: {
      path: canonical,
      revisions: page.map((r) => ({
        revision_id: r.revision_id,
        version: r.rev_num,
        path_at_commit: r.path_at_commit,
        actor_label: r.actor_label,
        actor_type: r.actor_type,
        channel: r.channel,
        action: r.action,
        summary: r.summary,
        etag: r.etag,
        restored_from_revision_id: r.restored_from_revision_id,
        created_at: new Date(r.created_at).toISOString(),
      })),
      next_cursor: nextCursor,
    },
  };
}

export async function readVersion(
  env: Env,
  principal: PrincipalContext,
  input: { path: string; version_id: string },
): Promise<ServiceResult<{
  path: string;
  revision_id: string;
  version: number;
  actor_label: string;
  action: string;
  etag: string | null;
  created_at: string;
  content: string;
}>> {
  if (!env.SEARCH_DB || !env.WIKI_BUCKET) {
    return { ok: false, status: 503, error: "storage_unavailable", message: "SEARCH_DB or WIKI_BUCKET not bound" };
  }
  const canonical = normalizeWikiPath(input.path);
  if (!canonical || !canAccessWikiPath(principal, canonical, "discover")) {
    return { ok: false, status: 404, error: "not_found", message: "Document not found" };
  }

  const docId = await resolveDocIdForPath(env, canonical);
  if (!docId) return { ok: false, status: 404, error: "not_found", message: "Document not found" };

  const rev = await env.SEARCH_DB.prepare(
    `SELECT revision_id, rev_num, path_at_commit, actor_label, action, etag, snapshot_ref, created_at
     FROM revisions WHERE doc_id = ? AND revision_id = ?`,
  )
    .bind(docId, input.version_id)
    .first<{
      revision_id: string;
      rev_num: number;
      path_at_commit: string;
      actor_label: string;
      action: string;
      etag: string | null;
      snapshot_ref: string;
      created_at: number;
    }>();

  if (!rev || !canAccessWikiPath(principal, rev.path_at_commit, "discover")) {
    return { ok: false, status: 404, error: "not_found", message: "Revision not found" };
  }

  const snap = await env.WIKI_BUCKET.get(rev.snapshot_ref);
  if (!snap) return { ok: false, status: 404, error: "snapshot_missing", message: "Historical snapshot unavailable" };

  return {
    ok: true,
    data: {
      path: canonical,
      revision_id: rev.revision_id,
      version: rev.rev_num,
      actor_label: rev.actor_label,
      action: rev.action,
      etag: rev.etag,
      created_at: new Date(rev.created_at).toISOString(),
      content: await snap.text(),
    },
  };
}

export async function diffVersions(
  env: Env,
  principal: PrincipalContext,
  input: { path: string; from_version: string; to_version: string; limit?: number },
): Promise<ServiceResult<{
  path: string;
  from_version: string;
  to_version: string;
  added_lines: number;
  removed_lines: number;
  lines: Array<{ op: "equal" | "add" | "remove"; text: string }>;
  truncated: boolean;
}>> {
  const fromRes = await readVersion(env, principal, { path: input.path, version_id: input.from_version });
  if (!fromRes.ok) return fromRes;
  const toRes = await readVersion(env, principal, { path: input.path, version_id: input.to_version });
  if (!toRes.ok) return toRes;

  const limit = Math.max(10, Math.min(MAX_DIFF_LINES, input.limit ?? 200));
  const aLines = fromRes.data.content.replace(/\r\n/g, "\n").split("\n");
  const bLines = toRes.data.content.replace(/\r\n/g, "\n").split("\n");

  const diff: Array<{ op: "equal" | "add" | "remove"; text: string }> = [];
  let added = 0;
  let removed = 0;
  const maxLen = Math.max(aLines.length, bLines.length);
  let truncated = false;

  for (let i = 0; i < maxLen; i++) {
    const a = aLines[i];
    const b = bLines[i];
    if (a === b) {
      if (diff.length < limit) diff.push({ op: "equal", text: a });
      else truncated = true;
    } else {
      if (a !== undefined) {
        removed++;
        if (diff.length < limit) diff.push({ op: "remove", text: a });
        else truncated = true;
      }
      if (b !== undefined) {
        added++;
        if (diff.length < limit) diff.push({ op: "add", text: b });
        else truncated = true;
      }
    }
  }

  return {
    ok: true,
    data: {
      path: fromRes.data.path,
      from_version: input.from_version,
      to_version: input.to_version,
      added_lines: added,
      removed_lines: removed,
      lines: diff,
      truncated,
    },
  };
}

export async function restoreVersion(
  env: Env,
  principal: PrincipalContext & { label?: string },
  input: {
    path: string;
    version_id: string;
    if_match: string;
    dry_run?: boolean;
    approved_plan_id?: string;
    channel?: "oauth" | "mcp" | "api" | "web";
  },
): Promise<ServiceResult<Record<string, unknown>>> {
  if (!env.SEARCH_DB || !env.WIKI_BUCKET) {
    return { ok: false, status: 503, error: "storage_unavailable", message: "SEARCH_DB or WIKI_BUCKET not bound" };
  }
  const canonical = normalizeWikiPath(input.path);
  if (!canonical || !canAccessWikiPath(principal, canonical, "write")) {
    return { ok: false, status: 403, error: "forbidden", message: "Not authorized to restore this document" };
  }
  if (!input.if_match) {
    return { ok: false, status: 428, error: "precondition_required", message: "if_match with current ETag is required" };
  }

  const versionRes = await readVersion(env, principal, { path: canonical, version_id: input.version_id });
  if (!versionRes.ok) return versionRes;

  const prefix = normalizePrefix(env);
  const currentObj = await env.WIKI_BUCKET.get(`${prefix}${canonical}`);
  if (!currentObj) return { ok: false, status: 404, error: "not_found", message: "Current document not found" };
  if (currentObj.etag !== input.if_match.replace(/^"|"$/g, "")) {
    return { ok: false, status: 412, error: "conflict", message: "Document changed; re-read current ETag" };
  }

  const dryRun = input.dry_run !== false;
  const now = Date.now();

  if (dryRun) {
    const planId = `plan_restore_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const expiresAt = now + PLAN_TTL_MS;
    await env.SEARCH_DB.prepare(
      `INSERT INTO action_plans(plan_id, kind, actor_id, manifest_json, expires_at, created_at)
       VALUES (?, 'restore', ?, ?, ?, ?)`,
    )
      .bind(
        planId,
        principal.actor,
        JSON.stringify({ path: canonical, version_id: input.version_id, if_match: currentObj.etag }),
        expiresAt,
        now,
      )
      .run();

    return {
      ok: true,
      data: {
        dry_run: true,
        plan_id: planId,
        expires_at: new Date(expiresAt).toISOString(),
        path: canonical,
        source_version_id: input.version_id,
        source_version: versionRes.data.version,
        current_etag: currentObj.etag,
        restored_bytes: new TextEncoder().encode(versionRes.data.content).byteLength,
      },
    };
  }

  if (!input.approved_plan_id) {
    return { ok: false, status: 400, error: "approval_required", message: "approved_plan_id required to execute restore" };
  }

  const plan = await env.SEARCH_DB.prepare(
    "SELECT plan_id, actor_id, manifest_json, expires_at, consumed_at FROM action_plans WHERE plan_id = ? AND kind = 'restore'",
  )
    .bind(input.approved_plan_id)
    .first<{ plan_id: string; actor_id: string; manifest_json: string; expires_at: number; consumed_at: number | null }>();

  if (!plan || plan.actor_id !== principal.actor || plan.consumed_at !== null || plan.expires_at <= now) {
    return { ok: false, status: 409, error: "invalid_or_expired_plan", message: "Plan missing, expired, or consumed" };
  }
  const manifest = JSON.parse(plan.manifest_json) as { path: string; version_id: string; if_match: string };
  if (manifest.path !== canonical || manifest.version_id !== input.version_id || manifest.if_match !== currentObj.etag) {
    return { ok: false, status: 409, error: "plan_manifest_mismatch", message: "Document state changed since preview" };
  }

  const lockOwner = await acquireDocLock(env, canonical);
  if (!lockOwner) {
    return { ok: false, status: 409, error: "document_locked", message: "Concurrent mutation in progress; retry" };
  }

  try {
    const saved = await env.WIKI_BUCKET.put(`${prefix}${canonical}`, versionRes.data.content, {
      onlyIf: { etagMatches: currentObj.etag },
    });
    if (!saved) {
      return { ok: false, status: 412, error: "conflict", message: "Concurrent write detected during restore" };
    }

    await env.SEARCH_DB.prepare("UPDATE action_plans SET consumed_at = ? WHERE plan_id = ?").bind(now, plan.plan_id).run();

    const docId = await resolveDocIdForPath(env, canonical);
    const rev = await recordRevision(env, {
      relativePath: canonical,
      content: versionRes.data.content,
      etag: saved.etag,
      parentEtag: currentObj.etag,
      actorType: principal.role,
      actorId: principal.actor,
      actorLabel: principal.label || principal.actor,
      channel: input.channel || "mcp",
      action: "restore",
      summary: `Restored from version v${versionRes.data.version}`,
      restoredFromRevisionId: input.version_id,
      docIdOverride: docId ?? undefined,
    });

    await recordWriteAndEnqueue(env, {
      relativePath: canonical,
      content: versionRes.data.content,
      etag: saved.etag,
      actorId: principal.actor,
      actorLabel: principal.label || principal.actor,
      docIdOverride: docId ?? undefined,
    });
    await indexDocumentFromR2(env, canonical, undefined, docId ?? undefined).catch(() => {});

    return {
      ok: true,
      data: {
        ok: true,
        path: canonical,
        etag: saved.etag,
        revision_id: rev?.revision_id ?? null,
        version: rev?.rev_num ?? null,
        restored_from: input.version_id,
      },
    };
  } finally {
    await releaseDocLock(env, canonical, lockOwner);
  }
}
