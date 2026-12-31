/**
 * SARN — Wiki Organization & Safe Non-Atomic R2 Move / Folder Management (M5b)
 *
 * Security & durability invariants:
 * - Logical folders live in D1 `folders` table (never creates fake .md notes).
 * - Requires explicit `structure.manage` + source/destination write access.
 * - Preview (`dry_run=true` default) creates a time-bound, actor-bound `plan_id`.
 * - Single & folder moves use copy (`If-None-Match: *`) -> checksum verify ->
 *   D1 canonical path update (preserving stable `doc_id` and revision history) ->
 *   Markdown-aware backlink updates (skipping fenced/inline code) ->
 *   conditional source retirement (never blindly deletes modified originals).
 */

import type { Env } from "../types";
import { normalizePrefix } from "../middleware/path-guard";
import {
  acquireDocLock,
  canAccessWikiPath,
  newImmutableDocId,
  normalizeFolderPrefix,
  normalizeWikiPath,
  recordRetiredPath,
  releaseDocLock,
  resolveActiveDocId,
  verifyDocLock,
  type PrincipalContext,
} from "../policy/access";
import { sha256Base64Url } from "../security/crypto-totp";
import { indexDocumentFromR2, purgeDocumentIndex } from "./indexer";
import { recordRevision } from "./history";
import type { ServiceResult } from "./catalog";

const PLAN_TTL_MS = 15 * 60 * 1000;
const MAX_FOLDER_MOVE_DOCS = 50;
const createOnly = { onlyIf: { etagDoesNotMatch: "*" } };

function stripMd(path: string): string {
  return path.replace(/\.md$/i, "");
}

/**
 * Replaces wikilinks referencing `oldPath` with `newPath` while preserving
 * fenced code blocks and inline code spans untouched.
 *
 * R07: Bare basename links (e.g. `[[Runbook]]`) are ONLY rewritten when
 * `allowBareBasename` is explicitly true (basename is unique across the active
 * wiki catalog). Ambiguous bare links are left untouched and counted in `ambiguous`.
 */
export function rewriteMarkdownWikilinks(
  markdown: string,
  oldRelativePath: string,
  newRelativePath: string,
  options: { allowBareBasename?: boolean } = {},
): { updated: string; count: number; ambiguous: number } {
  const allowBare = options.allowBareBasename === true;
  const oldStem = stripMd(oldRelativePath);
  const oldBase = oldStem.split("/").pop() || oldStem;
  const newStem = stripMd(newRelativePath);
  let count = 0;
  let ambiguous = 0;

  // Split around fenced code blocks (``` or ~~~) and inline code (`...`)
  const parts = markdown.split(/(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`)/g);
  const rebuilt = parts.map((segment, idx) => {
    // Odd indices are code blocks / inline code -> leave untouched.
    if (idx % 2 === 1) return segment;
    return segment.replace(/\[\[([^\[\]\n]{1,300})\]\]/g, (full, inner: string) => {
      const sepMatch = /^([^|#]+)([|#][\s\S]*)?$/.exec(inner);
      if (!sepMatch) return full;
      const rawTarget = sepMatch[1].trim();
      const suffix = sepMatch[2] || "";
      const normTarget = rawTarget.replace(/^(?:wiki\/|\.\/)/, "").replace(/\.md$/i, "");
      const isExplicit = normTarget.toLowerCase() === oldStem.toLowerCase();
      const isBare = !normTarget.includes("/") && normTarget.toLowerCase() === oldBase.toLowerCase();
      if (isExplicit) {
        count++;
        return `[[${newStem}${suffix}]]`;
      }
      if (isBare) {
        if (allowBare) {
          count++;
          return `[[${newStem}${suffix}]]`;
        }
        ambiguous++;
        return full;
      }
      return full;
    });
  });

  return { updated: rebuilt.join(""), count, ambiguous };
}

export async function mkdirFolder(
  env: Env,
  principal: PrincipalContext,
  input: { path: string },
): Promise<ServiceResult<{ prefix: string; created: boolean }>> {
  if (!env.SEARCH_DB) {
    return { ok: false, status: 503, error: "search_db_not_bound", message: "SEARCH_DB is not bound" };
  }
  const normalized = normalizeFolderPrefix(input.path);
  if (!normalized) {
    return { ok: false, status: 400, error: "invalid_folder_path", message: "Folder path is invalid or protected" };
  }
  if (
    principal.role === "agent" &&
    principal.allowedPrefixes &&
    principal.allowedPrefixes.length > 0 &&
    !principal.allowedPrefixes.some((p) => normalized.startsWith(p))
  ) {
    return { ok: false, status: 403, error: "prefix_forbidden", message: "Folder outside authorized prefixes" };
  }

  // Prevent colliding with an existing Markdown file of the same name.
  const asFile = normalized.slice(0, -1) + ".md";
  const fileConflict = await env.SEARCH_DB.prepare(
    "SELECT doc_id FROM documents WHERE LOWER(path) = LOWER(?) AND state = 'active'",
  )
    .bind(asFile)
    .first();
  if (fileConflict) {
    return { ok: false, status: 409, error: "folder_collides_with_file", message: "A document with this name exists" };
  }

  const existing = await env.SEARCH_DB.prepare(
    "SELECT prefix FROM folders WHERE LOWER(prefix) = LOWER(?) AND state = 'active'",
  )
    .bind(normalized)
    .first<{ prefix: string }>();
  if (existing) {
    return { ok: true, data: { prefix: existing.prefix, created: false } };
  }

  const segments = normalized.slice(0, -1).split("/");
  const label = segments[segments.length - 1];
  const parentPrefix = segments.length > 1 ? segments.slice(0, -1).join("/") + "/" : "";

  await env.SEARCH_DB.prepare(
    `INSERT INTO folders(prefix, parent_prefix, label, visibility, created_by, created_at, state)
     VALUES (?, ?, ?, 'shared', ?, ?, 'active')`,
  )
    .bind(normalized, parentPrefix, label, principal.actor, Date.now())
    .run();

  return { ok: true, data: { prefix: normalized, created: true } };
}

async function isBasenameUnique(env: Env, sourcePath: string): Promise<boolean> {
  if (!env.SEARCH_DB) return false;
  const baseFilename = (sourcePath.split("/").pop() || sourcePath).toLowerCase();
  const suffixWithSlash = "/" + baseFilename;
  const row = await env.SEARCH_DB.prepare(
    `SELECT COUNT(*) AS cnt FROM documents
     WHERE state = 'active'
       AND (LOWER(path) = ? OR (LENGTH(path) >= ? AND LOWER(SUBSTR(path, -?)) = ?))`,
  )
    .bind(baseFilename, suffixWithSlash.length, suffixWithSlash.length, suffixWithSlash)
    .first<{ cnt: number }>();
  return (row?.cnt ?? 0) <= 1;
}

async function findBacklinkDocs(
  env: Env,
  principal: PrincipalContext,
  sourcePath: string,
): Promise<{ writable: string[]; unwritableCount: number }> {
  if (!env.SEARCH_DB) return { writable: [], unwritableCount: 0 };
  const stem = stripMd(sourcePath).toLowerCase();
  const base = (stem.split("/").pop() || stem).toLowerCase();
  const writable: string[] = [];
  let unwritableCount = 0;
  let offset = 0;
  const pageSize = 100;

  // R07: Paginate across full active catalog rather than capping at LIMIT 50.
  while (true) {
    const rows = await env.SEARCH_DB.prepare(
      `SELECT DISTINCT d.path
       FROM chunks c
       JOIN documents d ON d.doc_id = c.doc_id
       WHERE c.state = 'active' AND d.state = 'active' AND d.path != ?
         AND (INSTR(LOWER(c.text), ?) > 0 OR INSTR(LOWER(c.text), ?) > 0)
       ORDER BY d.path ASC
       LIMIT ? OFFSET ?`,
    )
      .bind(sourcePath, `[[${stem}`, `[[${base}`, pageSize, offset)
      .all<{ path: string }>();

    for (const r of rows.results) {
      if (canAccessWikiPath(principal, r.path, "write")) {
        writable.push(r.path);
      } else {
        unwritableCount++;
      }
    }
    if (rows.results.length < pageSize) break;
    offset += pageSize;
    if (offset >= 2000) break;
  }

  return { writable, unwritableCount };
}

export async function moveDocument(
  env: Env,
  principal: PrincipalContext & { label?: string },
  input: {
    path: string;
    destination: string;
    if_match: string;
    dry_run?: boolean;
    approved_plan_id?: string;
    action?: "move" | "rename";
    channel?: "oauth" | "mcp" | "api" | "web";
  },
): Promise<ServiceResult<Record<string, unknown>>> {
  if (!env.SEARCH_DB || !env.WIKI_BUCKET) {
    return { ok: false, status: 503, error: "storage_unavailable", message: "SEARCH_DB or WIKI_BUCKET not bound" };
  }

  const src = normalizeWikiPath(input.path);
  const dst = normalizeWikiPath(input.destination);
  if (!src || !dst) {
    return { ok: false, status: 400, error: "invalid_path", message: "Source and destination must be valid relative .md paths" };
  }
  if (src.toLowerCase() === dst.toLowerCase()) {
    return { ok: false, status: 409, error: "same_path", message: "Source and destination normalize to the same path" };
  }
  if (!canAccessWikiPath(principal, src, "write") || !canAccessWikiPath(principal, dst, "write")) {
    return { ok: false, status: 403, error: "forbidden", message: "Not authorized for source or destination path" };
  }
  if (!input.if_match) {
    return { ok: false, status: 428, error: "precondition_required", message: "if_match with source ETag is required" };
  }

  const wikiPrefix = normalizePrefix(env);
  const srcObj = await env.WIKI_BUCKET.get(`${wikiPrefix}${src}`);
  if (!srcObj) return { ok: false, status: 404, error: "not_found", message: "Source document not found" };
  const cleanMatch = input.if_match.replace(/^"|"$/g, "");
  if (srcObj.etag !== cleanMatch) {
    return { ok: false, status: 412, error: "conflict", message: "Source ETag mismatch; re-read document" };
  }

  const dstExisting = await env.WIKI_BUCKET.get(`${wikiPrefix}${dst}`);
  if (dstExisting) {
    return { ok: false, status: 409, error: "destination_exists", message: "Destination already exists; overwrite is disabled" };
  }

  const backlinkScan = await findBacklinkDocs(env, principal, src);
  const backlinks = backlinkScan.writable;
  const allowBareBasename = await isBasenameUnique(env, src);
  const dryRun = input.dry_run !== false;
  const now = Date.now();
  const actionKind = input.action || "move";

  // Snapshot exact current ETags of every backlink in the manifest (F5 drift detection).
  const backlinkManifest: Array<{ path: string; etag: string }> = [];
  for (const blPath of backlinks) {
    const blObj = await env.WIKI_BUCKET.get(`${wikiPrefix}${blPath}`);
    if (blObj) backlinkManifest.push({ path: blPath, etag: blObj.etag });
  }

  if (dryRun) {
    const planId = `plan_move_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const expiresAt = now + PLAN_TTL_MS;
    await env.SEARCH_DB.prepare(
      `INSERT INTO action_plans(plan_id, kind, actor_id, manifest_json, expires_at, created_at)
       VALUES (?, 'move', ?, ?, ?, ?)`,
    )
      .bind(
        planId,
        principal.actor,
        JSON.stringify({ src, dst, etag: srcObj.etag, backlinks: backlinkManifest, allowBareBasename }),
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
        source_path: src,
        destination_path: dst,
        source_etag: srcObj.etag,
        affected_backlinks: backlinkManifest.map((b) => b.path),
        unwritable_backlinks_count: backlinkScan.unwritableCount,
        bare_basename_ambiguous: !allowBareBasename,
      },
    };
  }

  if (!input.approved_plan_id) {
    return { ok: false, status: 400, error: "approval_required", message: "approved_plan_id required to execute move" };
  }

  const plan = await env.SEARCH_DB.prepare(
    "SELECT plan_id, actor_id, manifest_json, expires_at, consumed_at FROM action_plans WHERE plan_id = ? AND kind = 'move'",
  )
    .bind(input.approved_plan_id)
    .first<{ plan_id: string; actor_id: string; manifest_json: string; expires_at: number; consumed_at: number | null }>();

  if (!plan || plan.actor_id !== principal.actor || plan.consumed_at !== null || plan.expires_at <= now) {
    return { ok: false, status: 409, error: "invalid_or_expired_plan", message: "Plan missing, expired, or already executed" };
  }
  const manifest = JSON.parse(plan.manifest_json) as {
    src: string;
    dst: string;
    etag: string;
    backlinks?: Array<{ path: string; etag: string }>;
    allowBareBasename?: boolean;
  };
  if (manifest.src !== src || manifest.dst !== dst || manifest.etag !== srcObj.etag) {
    return { ok: false, status: 409, error: "plan_manifest_mismatch", message: "Source changed since preview" };
  }

  // F5: Verify backlink membership, backlink ETags, and basename ambiguity have NOT drifted since preview!
  const approvedBacklinks = Array.isArray(manifest.backlinks) ? manifest.backlinks : [];
  if (
    manifest.allowBareBasename !== allowBareBasename ||
    approvedBacklinks.length !== backlinkManifest.length ||
    approvedBacklinks.some((a, i) => a.path !== backlinkManifest[i]?.path || a.etag !== backlinkManifest[i]?.etag)
  ) {
    return {
      ok: false,
      status: 409,
      error: "plan_manifest_drift",
      message: "Backlinks or basename ambiguity changed since preview; request a fresh preview",
    };
  }

  // F2: Acquire per-document mutation leases on both source and destination.
  const [firstPath, secondPath] = src < dst ? [src, dst] : [dst, src];
  const lock1 = await acquireDocLock(env, firstPath);
  if (!lock1) {
    return { ok: false, status: 409, error: "document_locked", message: "Concurrent mutation in progress; retry" };
  }
  const lock2 = await acquireDocLock(env, secondPath);
  if (!lock2) {
    await releaseDocLock(env, firstPath, lock1);
    return { ok: false, status: 409, error: "document_locked", message: "Concurrent mutation in progress; retry" };
  }
  const srcLockOwner = firstPath === src ? lock1 : lock2;

  try {
    const freshSrc = await env.WIKI_BUCKET.get(`${wikiPrefix}${src}`);
    if (!freshSrc || freshSrc.etag !== srcObj.etag) {
      return { ok: false, status: 412, error: "conflict", message: "Source changed before move execution" };
    }
    const srcBytes = await freshSrc.text();
    const srcHash = (await sha256Base64Url(srcBytes)).slice(0, 32);

    // Step 1: Conditional copy to destination (never overwrite).
    const copied = await env.WIKI_BUCKET.put(`${wikiPrefix}${dst}`, srcBytes, createOnly);
    if (!copied) {
      return { ok: false, status: 409, error: "destination_exists", message: "Destination created concurrently" };
    }

    // Step 2: Verify destination bytes match source checksum.
    const verifyDst = await env.WIKI_BUCKET.get(`${wikiPrefix}${dst}`);
    if (!verifyDst || (await sha256Base64Url(await verifyDst.text())).slice(0, 32) !== srcHash) {
      return { ok: false, status: 500, error: "copy_verification_failed", message: "Destination checksum verification failed; source retained" };
    }

    // Step 3 (F2 race-free retirement): Verify our exclusive lease & source ETag, then record
    // a durable logical tombstone in `retired_paths` keyed by (src, srcObj.etag).
    // NEVER issue an unconditional R2 delete here: R2 lacks conditional delete, so deferring
    // physical cleanup guarantees that any concurrent writer's newer bytes at `src` can NEVER be lost.
    const leaseStillValid = await verifyDocLock(env, src, srcLockOwner);
    const checkSrc = await env.WIKI_BUCKET.get(`${wikiPrefix}${src}`);
    if (!leaseStillValid || !checkSrc || checkSrc.etag !== srcObj.etag) {
      return {
        ok: false,
        status: 409,
        error: "lease_expired_or_concurrent_write",
        message: "Lease expired or source changed concurrently; original retained safely",
      };
    }

    // Step 4: Commit immutable doc_id -> new canonical path in D1 (R03) + durable logical tombstone (F2).
    const existingDoc = await env.SEARCH_DB.prepare(
      "SELECT doc_id, revision FROM documents WHERE path = ? AND state = 'active' LIMIT 1",
    )
      .bind(src)
      .first<{ doc_id: string; revision: number }>();
    const docId = existingDoc?.doc_id || newImmutableDocId();
    const nextRev = (existingDoc?.revision ?? 0) + 1;

    await recordRetiredPath(env, {
      path: src,
      retiredEtag: srcObj.etag,
      docId,
      reason: "moved",
      targetPath: dst,
    });

    if (existingDoc) {
      await env.SEARCH_DB.prepare(
        `UPDATE documents
         SET path = ?, etag = ?, revision = ?, index_state = 'pending',
             updated_at = ?, updated_by_actor_id = ?, updated_by_label = ?
         WHERE doc_id = ?`,
      )
        .bind(dst, copied.etag, nextRev, now, principal.actor, principal.label || principal.actor, docId)
        .run();
    }

    await env.SEARCH_DB.prepare("UPDATE action_plans SET consumed_at = ? WHERE plan_id = ?").bind(now, plan.plan_id).run();

    // Step 6: Record revision preserving immutable doc_id.
    await recordRevision(env, {
      relativePath: dst,
      content: srcBytes,
      etag: copied.etag,
      parentEtag: srcObj.etag,
      actorType: principal.role,
      actorId: principal.actor,
      actorLabel: principal.label || principal.actor,
      channel: input.channel || "mcp",
      action: actionKind,
      summary: `${actionKind === "rename" ? "Renamed" : "Moved"} from ${src} to ${dst}`,
      docIdOverride: docId,
    });

    // Step 7: Update ONLY the exact approved backlinks at their approved ETags (F5 + R07).
    const updatedBacklinks: string[] = [];
    const ambiguousBacklinks: string[] = [];
    for (const bl of approvedBacklinks) {
      const blObj = await env.WIKI_BUCKET.get(`${wikiPrefix}${bl.path}`);
      if (!blObj || blObj.etag !== bl.etag) continue;
      const blText = await blObj.text();
      const rewritten = rewriteMarkdownWikilinks(blText, src, dst, { allowBareBasename });
      if (rewritten.ambiguous > 0) ambiguousBacklinks.push(bl.path);
      if (rewritten.count > 0) {
        const savedBl = await env.WIKI_BUCKET.put(`${wikiPrefix}${bl.path}`, rewritten.updated, {
          onlyIf: { etagMatches: bl.etag },
        });
        if (savedBl) {
          updatedBacklinks.push(bl.path);
          const blDocId = await resolveActiveDocId(env, bl.path);
          await recordRevision(env, {
            relativePath: bl.path,
            content: rewritten.updated,
            etag: savedBl.etag,
            parentEtag: bl.etag,
            actorType: principal.role,
            actorId: principal.actor,
            actorLabel: principal.label || principal.actor,
            channel: input.channel || "mcp",
            action: "update",
            summary: `Updated wikilink from ${src} to ${dst}`,
            docIdOverride: blDocId ?? undefined,
          });
          await indexDocumentFromR2(env, bl.path, undefined, blDocId ?? undefined).catch(() => {});
        }
      }
    }

    // Step 8: Re-index destination using explicit immutable docId (R03: no UNIQUE constraint failure).
    await purgeDocumentIndex(env, docId);
    await indexDocumentFromR2(env, dst, undefined, docId);

    return {
      ok: true,
      data: {
        ok: true,
        doc_id: docId,
        previous_path: src,
        path: dst,
        etag: copied.etag,
        source_retired: false,
        retirement_mode: "logical_tombstone",
        updated_backlinks: updatedBacklinks,
        ambiguous_backlinks: ambiguousBacklinks,
      },
    };
  } finally {
    await releaseDocLock(env, secondPath, lock2);
    await releaseDocLock(env, firstPath, lock1);
  }
}

export async function renameDocument(
  env: Env,
  principal: PrincipalContext & { label?: string },
  input: {
    path: string;
    new_name: string;
    if_match: string;
    dry_run?: boolean;
    approved_plan_id?: string;
  },
): Promise<ServiceResult<Record<string, unknown>>> {
  const src = normalizeWikiPath(input.path);
  if (!src) return { ok: false, status: 400, error: "invalid_path", message: "Invalid source path" };
  if (!input.new_name || input.new_name.includes("/") || input.new_name.includes("\\")) {
    return { ok: false, status: 400, error: "invalid_new_name", message: "new_name must be a single filename without slashes" };
  }
  const parent = src.includes("/") ? src.slice(0, src.lastIndexOf("/") + 1) : "";
  const fileName = input.new_name.toLowerCase().endsWith(".md") ? input.new_name : `${input.new_name}.md`;
  return moveDocument(env, principal, {
    path: src,
    destination: `${parent}${fileName}`,
    if_match: input.if_match,
    dry_run: input.dry_run,
    approved_plan_id: input.approved_plan_id,
    action: "rename",
  });
}

export async function moveFolder(
  env: Env,
  principal: PrincipalContext & { label?: string },
  input: {
    prefix: string;
    destination_prefix: string;
    dry_run?: boolean;
    approved_plan_id?: string;
    max_documents?: number;
  },
): Promise<ServiceResult<Record<string, unknown>>> {
  if (!env.SEARCH_DB || !env.WIKI_BUCKET) {
    return { ok: false, status: 503, error: "storage_unavailable", message: "SEARCH_DB or WIKI_BUCKET not bound" };
  }
  const srcPrefix = normalizeFolderPrefix(input.prefix);
  const dstPrefix = normalizeFolderPrefix(input.destination_prefix);
  if (!srcPrefix || !dstPrefix) {
    return { ok: false, status: 400, error: "invalid_prefix", message: "Invalid or protected folder prefix" };
  }
  if (srcPrefix.toLowerCase() === dstPrefix.toLowerCase() || dstPrefix.toLowerCase().startsWith(srcPrefix.toLowerCase())) {
    return { ok: false, status: 409, error: "invalid_folder_target", message: "Cannot move a folder into itself" };
  }

  const maxDocs = Math.max(1, Math.min(MAX_FOLDER_MOVE_DOCS, input.max_documents ?? 25));
  const { results } = await env.SEARCH_DB.prepare(
    "SELECT path, etag FROM documents WHERE state = 'active' AND SUBSTR(path, 1, ?) = ? ORDER BY path ASC LIMIT ?",
  )
    .bind(srcPrefix.length, srcPrefix, maxDocs + 1)
    .all<{ path: string; etag: string | null }>();

  if (results.length > maxDocs) {
    return { ok: false, status: 400, error: "folder_move_limit_exceeded", message: `Folder exceeds max_documents (${maxDocs})` };
  }

  const items: Array<{ src: string; dst: string; etag: string }> = [];
  for (const row of results) {
    const dst = dstPrefix + row.path.slice(srcPrefix.length);
    if (!canAccessWikiPath(principal, row.path, "write") || !canAccessWikiPath(principal, dst, "write")) {
      return { ok: false, status: 403, error: "forbidden", message: "Not authorized for all documents in folder" };
    }
    if (!row.etag) {
      return { ok: false, status: 409, error: "missing_etag", message: `Missing ETag for ${row.path}` };
    }
    items.push({ src: row.path, dst, etag: row.etag });
  }

  const dryRun = input.dry_run !== false;
  const now = Date.now();
  if (dryRun) {
    const planId = `plan_fmove_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const expiresAt = now + PLAN_TTL_MS;
    await env.SEARCH_DB.prepare(
      `INSERT INTO action_plans(plan_id, kind, actor_id, manifest_json, expires_at, created_at)
       VALUES (?, 'folder_move', ?, ?, ?, ?)`,
    )
      .bind(planId, principal.actor, JSON.stringify({ srcPrefix, dstPrefix, items }), expiresAt, now)
      .run();

    return {
      ok: true,
      data: {
        dry_run: true,
        plan_id: planId,
        expires_at: new Date(expiresAt).toISOString(),
        source_prefix: srcPrefix,
        destination_prefix: dstPrefix,
        document_count: items.length,
        manifest: items,
      },
    };
  }

  if (!input.approved_plan_id) {
    return { ok: false, status: 400, error: "approval_required", message: "approved_plan_id required" };
  }

  const plan = await env.SEARCH_DB.prepare(
    "SELECT plan_id, actor_id, manifest_json, expires_at, consumed_at FROM action_plans WHERE plan_id = ? AND kind = 'folder_move'",
  )
    .bind(input.approved_plan_id)
    .first<{ plan_id: string; actor_id: string; manifest_json: string; expires_at: number; consumed_at: number | null }>();

  if (!plan || plan.actor_id !== principal.actor || plan.consumed_at !== null || plan.expires_at <= now) {
    return { ok: false, status: 409, error: "invalid_or_expired_plan", message: "Plan missing, expired, or consumed" };
  }

  await env.SEARCH_DB.prepare("UPDATE action_plans SET consumed_at = ? WHERE plan_id = ?").bind(now, plan.plan_id).run();

  const moved: string[] = [];
  const failed: Array<{ path: string; error: string }> = [];
  for (const item of items) {
    const subPreview = await moveDocument(env, principal, {
      path: item.src,
      destination: item.dst,
      if_match: item.etag,
      dry_run: true,
    });
    if (!subPreview.ok) {
      failed.push({ path: item.src, error: subPreview.error });
      continue;
    }
    const subExec = await moveDocument(env, principal, {
      path: item.src,
      destination: item.dst,
      if_match: item.etag,
      dry_run: false,
      approved_plan_id: String(subPreview.data.plan_id),
    });
    if (subExec.ok) moved.push(item.dst);
    else failed.push({ path: item.src, error: subExec.error });
  }

  return {
    ok: true,
    data: {
      ok: failed.length === 0,
      source_prefix: srcPrefix,
      destination_prefix: dstPrefix,
      moved_count: moved.length,
      failed_count: failed.length,
      moved,
      failed,
    },
  };
}
