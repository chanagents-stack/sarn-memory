/**
 * SARN — Durable Outbox, Incremental FTS Indexer & Bounded R2 Reconciliation (M2)
 *
 * Design invariants:
 * - R2 is the sole source of truth. A committed R2 write NEVER fails if D1/outbox
 *   fails; instead it returns index_state="pending" for reconciliation repair.
 * - Outbox processing is idempotent, lease-protected, retry-capped, and guards
 *   against stale/out-of-order events overwriting newer revisions.
 * - Reconciliation is always bounded by cursor checkpoint + maxDocuments budget.
 */

import type { Env } from "../types";
import { normalizePrefix } from "../middleware/path-guard";
import { isIndexableWikiPath, normalizeFolderPrefix, stableDocId } from "../policy/access";
import { sha256Base64Url } from "../security/crypto-totp";
import { chunkMarkdownDocument } from "./markdown";

const LEASE_MS = 30_000;
const MAX_OUTBOX_ATTEMPTS = 5;

export interface WriteIndexHookInput {
  relativePath: string;
  content: string;
  etag: string | null;
  actorId: string;
  actorLabel?: string;
}

export interface WriteIndexHookResult {
  doc_id: string | null;
  index_state: "pending" | "ready" | "partial";
  event_id: string | null;
}

type OutboxRow = {
  event_id: string;
  idempotency_key: string;
  doc_id: string;
  path: string;
  revision: number;
  etag: string | null;
  kind: "upsert" | "delete";
  state: string;
  attempts: number;
  lease_until: number | null;
};

/**
 * Records a committed R2 write in the catalog & durable outbox.
 * Never throws: if SEARCH_DB is unbound or fails, returns index_state="pending"
 * so the caller still reports the committed R2 ETag truthfully.
 */
export async function recordWriteAndEnqueue(
  env: Env,
  input: WriteIndexHookInput,
): Promise<WriteIndexHookResult> {
  if (!env.SEARCH_DB || !isIndexableWikiPath(input.relativePath)) {
    return { doc_id: null, index_state: "pending", event_id: null };
  }

  try {
    const now = Date.now();
    const docId = await stableDocId(input.relativePath);
    const contentHash = (await sha256Base64Url(input.content)).slice(0, 32);
    const sizeBytes = new TextEncoder().encode(input.content).byteLength;
    const defaultTitle = (input.relativePath.split("/").pop() || input.relativePath).replace(/\.md$/i, "");
    const slash = input.relativePath.indexOf("/");
    const category = slash > 0 ? input.relativePath.slice(0, slash) : "";

    const existing = await env.SEARCH_DB.prepare(
      "SELECT revision FROM documents WHERE doc_id = ?",
    )
      .bind(docId)
      .first<{ revision: number }>();

    const nextRevision = (existing?.revision ?? 0) + 1;
    const label = input.actorLabel || input.actorId;

    if (existing) {
      await env.SEARCH_DB.prepare(
        `UPDATE documents
         SET path = ?, etag = ?, content_hash = ?, size_bytes = ?, modified_at = ?,
             state = 'active', revision = ?, index_state = 'pending', last_error = NULL,
             updated_at = ?, updated_by_actor_id = ?, updated_by_label = ?
         WHERE doc_id = ?`,
      )
        .bind(
          input.relativePath,
          input.etag,
          contentHash,
          sizeBytes,
          now,
          nextRevision,
          now,
          input.actorId,
          label,
          docId,
        )
        .run();
    } else {
      await env.SEARCH_DB.prepare(
        `INSERT INTO documents(
           doc_id, path, title, category, tags_json, etag, content_hash, size_bytes,
           modified_at, visibility, state, revision, indexed_revision, index_state,
           created_at, created_by_actor_id, created_by_label,
           updated_at, updated_by_actor_id, updated_by_label
         ) VALUES (?, ?, ?, ?, '[]', ?, ?, ?, ?, 'shared', 'active', ?, 0, 'pending', ?, ?, ?, ?, ?, ?)`,
      )
        .bind(
          docId,
          input.relativePath,
          defaultTitle,
          category,
          input.etag,
          contentHash,
          sizeBytes,
          now,
          nextRevision,
          now,
          input.actorId,
          label,
          now,
          input.actorId,
          label,
        )
        .run();
    }

    const eventId = `evt_${crypto.randomUUID().replace(/-/g, "")}`;
    const idempotencyKey = `${docId}:${nextRevision}:${input.etag || contentHash}`;
    await env.SEARCH_DB.prepare(
      `INSERT OR IGNORE INTO index_outbox(
         event_id, idempotency_key, doc_id, path, revision, etag, kind, state, attempts, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, 'upsert', 'pending', 0, ?, ?)`,
    )
      .bind(eventId, idempotencyKey, docId, input.relativePath, nextRevision, input.etag, now, now)
      .run();

    return { doc_id: docId, index_state: "pending", event_id: eventId };
  } catch {
    console.warn("catalog_outbox_enqueue_failed");
    return { doc_id: null, index_state: "pending", event_id: null };
  }
}

async function purgeDocumentIndex(env: Env, docId: string): Promise<void> {
  if (!env.SEARCH_DB) return;
  await env.SEARCH_DB.prepare("DELETE FROM document_fts WHERE doc_id = ?").bind(docId).run();
  await env.SEARCH_DB.prepare("DELETE FROM chunks WHERE doc_id = ?").bind(docId).run();
}

/**
 * Indexes a single document directly from R2 into SEARCH_DB (documents, chunks,
 * document_fts). Guards against stale revisions overwriting newer state.
 */
export async function indexDocumentFromR2(
  env: Env,
  relativePath: string,
  expectedRevision?: number,
): Promise<{ status: "ready" | "partial" | "deleted" | "skipped_stale" | "skipped_protected"; chunks: number }> {
  if (!env.SEARCH_DB || !env.WIKI_BUCKET) {
    throw new Error("storage_unavailable");
  }
  if (!isIndexableWikiPath(relativePath)) {
    return { status: "skipped_protected", chunks: 0 };
  }

  const prefix = normalizePrefix(env);
  const docId = await stableDocId(relativePath);
  const now = Date.now();

  const currentDoc = await env.SEARCH_DB.prepare(
    "SELECT revision, indexed_revision, etag, state FROM documents WHERE doc_id = ?",
  )
    .bind(docId)
    .first<{ revision: number; indexed_revision: number; etag: string | null; state: string }>();

  // Guard against out-of-order / stale events overwriting a newer revision.
  if (expectedRevision !== undefined && currentDoc && currentDoc.revision > expectedRevision) {
    return { status: "skipped_stale", chunks: 0 };
  }

  const obj = await env.WIKI_BUCKET.get(`${prefix}${relativePath}`);
  if (!obj) {
    await purgeDocumentIndex(env, docId);
    if (currentDoc) {
      await env.SEARCH_DB.prepare(
        "UPDATE documents SET state = 'deleted', index_state = 'ready', updated_at = ? WHERE doc_id = ?",
      )
        .bind(now, docId)
        .run();
    }
    return { status: "deleted", chunks: 0 };
  }

  const content = await obj.text();
  const contentHash = (await sha256Base64Url(content)).slice(0, 32);
  const sizeBytes = obj.size ?? new TextEncoder().encode(content).byteLength;
  const { parsed, chunks, partial } = await chunkMarkdownDocument(relativePath, content);
  const tagsJson = JSON.stringify(parsed.tags);
  const tagsText = parsed.tags.join(" ");
  const targetRevision = currentDoc ? Math.max(currentDoc.revision, expectedRevision ?? currentDoc.revision) : 1;
  const indexState: "ready" | "partial" = partial ? "partial" : "ready";

  if (currentDoc) {
    await env.SEARCH_DB.prepare(
      `UPDATE documents
       SET path = ?, title = ?, category = ?, tags_json = ?, etag = ?, content_hash = ?,
           size_bytes = ?, state = 'active', revision = ?, indexed_revision = ?,
           index_state = ?, last_error = NULL, updated_at = ?
       WHERE doc_id = ?`,
    )
      .bind(
        relativePath,
        parsed.title,
        parsed.category,
        tagsJson,
        obj.etag,
        contentHash,
        sizeBytes,
        targetRevision,
        targetRevision,
        indexState,
        now,
        docId,
      )
      .run();
  } else {
    await env.SEARCH_DB.prepare(
      `INSERT INTO documents(
         doc_id, path, title, category, tags_json, etag, content_hash, size_bytes,
         modified_at, visibility, state, revision, indexed_revision, index_state,
         created_at, created_by_actor_id, created_by_label,
         updated_at, updated_by_actor_id, updated_by_label
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'shared', 'active', 1, 1, ?, ?, 'unknown', 'unknown', ?, 'unknown', 'unknown')`,
    )
      .bind(
        docId,
        relativePath,
        parsed.title,
        parsed.category,
        tagsJson,
        obj.etag,
        contentHash,
        sizeBytes,
        now,
        indexState,
        now,
        now,
      )
      .run();
  }

  // Replace derived chunks and FTS entries for this document.
  await purgeDocumentIndex(env, docId);
  for (const chunk of chunks) {
    const chunkId = `${docId}:r${targetRevision}:c${chunk.ordinal}`;
    await env.SEARCH_DB.prepare(
      `INSERT INTO chunks(
         chunk_id, doc_id, revision, ordinal, heading, text, text_hash, token_count, locator, state, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
    )
      .bind(
        chunkId,
        docId,
        targetRevision,
        chunk.ordinal,
        chunk.heading,
        chunk.text,
        chunk.textHash,
        chunk.tokenCount,
        chunk.locator,
        now,
      )
      .run();

    await env.SEARCH_DB.prepare(
      `INSERT INTO document_fts(doc_id, chunk_id, path, title, tags, heading, body)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(docId, chunkId, relativePath, parsed.title, tagsText, chunk.heading, chunk.text)
      .run();
  }

  return { status: indexState, chunks: chunks.length };
}

/**
 * Drains up to `maxEvents` pending (or lease-expired) outbox events idempotently.
 */
export async function drainOutbox(
  env: Env,
  maxEvents = 10,
): Promise<{ processed: number; failed: number; dlq: number }> {
  if (!env.SEARCH_DB || !env.WIKI_BUCKET) {
    return { processed: 0, failed: 0, dlq: 0 };
  }

  const now = Date.now();
  const { results } = await env.SEARCH_DB.prepare(
    `SELECT event_id, idempotency_key, doc_id, path, revision, etag, kind, state, attempts, lease_until
     FROM index_outbox
     WHERE (state = 'pending' AND (lease_until IS NULL OR lease_until <= ?))
        OR (state = 'processing' AND lease_until <= ?)
     ORDER BY created_at ASC
     LIMIT ?`,
  )
    .bind(now, now, Math.max(1, Math.min(50, maxEvents)))
    .all<OutboxRow>();

  let processed = 0;
  let failed = 0;
  let dlq = 0;

  for (const row of results) {
    const attemptNow = Date.now();
    const claim = await env.SEARCH_DB.prepare(
      `UPDATE index_outbox
       SET state = 'processing', lease_until = ?, attempts = attempts + 1, updated_at = ?
       WHERE event_id = ? AND state = ?`,
    )
      .bind(attemptNow + LEASE_MS, attemptNow, row.event_id, row.state)
      .run();
    if (!claim.meta.changes) continue;

    try {
      if (row.kind === "delete") {
        await purgeDocumentIndex(env, row.doc_id);
        await env.SEARCH_DB.prepare(
          "UPDATE documents SET state = 'deleted', index_state = 'ready', updated_at = ? WHERE doc_id = ?",
        )
          .bind(Date.now(), row.doc_id)
          .run();
      } else {
        await indexDocumentFromR2(env, row.path, row.revision);
      }
      await env.SEARCH_DB.prepare(
        "UPDATE index_outbox SET state = 'done', lease_until = NULL, last_error = NULL, updated_at = ? WHERE event_id = ?",
      )
        .bind(Date.now(), row.event_id)
        .run();
      processed++;
    } catch {
      const nextAttempts = row.attempts + 1;
      const isDlq = nextAttempts >= MAX_OUTBOX_ATTEMPTS;
      const backoffMs = Math.min(300_000, (2 ** nextAttempts) * 1000);
      await env.SEARCH_DB.prepare(
        "UPDATE index_outbox SET state = ?, lease_until = ?, last_error = ?, updated_at = ? WHERE event_id = ?",
      )
        .bind(
          isDlq ? "dlq" : "pending",
          isDlq ? null : Date.now() + backoffMs,
          "indexing_failed",
          Date.now(),
          row.event_id,
        )
        .run();
      await env.SEARCH_DB.prepare(
        "UPDATE documents SET index_state = 'failed', last_error = 'indexing_failed', updated_at = ? WHERE doc_id = ?",
      )
        .bind(Date.now(), row.doc_id)
        .run();
      if (isDlq) dlq++;
      else failed++;
    }
  }

  return { processed, failed, dlq };
}

/**
 * Bounded R2-to-D1 catalog reconciliation. Walks R2 objects page-by-page using
 * a saved cursor checkpoint in `reconcile_state`, discovers existing/changed
 * files, repairs missed outbox events, and tombstones removed files when a full
 * pass completes.
 */
export async function reconcileCatalog(
  env: Env,
  options: { prefix?: string; maxDocuments?: number; resetCursor?: boolean } = {},
): Promise<{
  scanned: number;
  indexed: number;
  deleted: number;
  completed_pass: boolean;
  next_cursor: string | null;
}> {
  if (!env.SEARCH_DB || !env.WIKI_BUCKET) {
    throw new Error("storage_unavailable");
  }

  const folderPrefix = normalizeFolderPrefix(options.prefix);
  if (folderPrefix === null) throw new Error("invalid_prefix");
  const scopeKey = folderPrefix ? `prefix:${folderPrefix}` : "global";
  const maxDocuments = Math.max(1, Math.min(200, options.maxDocuments ?? 50));
  const wikiPrefix = normalizePrefix(env);
  const fullPrefix = `${wikiPrefix}${folderPrefix}`;
  const now = Date.now();

  const prevState = options.resetCursor
    ? null
    : await env.SEARCH_DB.prepare("SELECT r2_cursor FROM reconcile_state WHERE scope_key = ?")
        .bind(scopeKey)
        .first<{ r2_cursor: string | null }>();

  const listed = await env.WIKI_BUCKET.list({
    prefix: fullPrefix,
    limit: maxDocuments,
    ...(prevState?.r2_cursor ? { cursor: prevState.r2_cursor } : {}),
  });

  let scanned = 0;
  let indexed = 0;
  let deleted = 0;
  const seenPaths = new Set<string>();

  for (const obj of listed.objects) {
    if (!obj.key.startsWith(wikiPrefix)) continue;
    const relativePath = obj.key.slice(wikiPrefix.length);
    if (!isIndexableWikiPath(relativePath)) continue;
    scanned++;
    seenPaths.add(relativePath);

    const docId = await stableDocId(relativePath);
    const existing = await env.SEARCH_DB.prepare(
      "SELECT etag, index_state, state FROM documents WHERE doc_id = ?",
    )
      .bind(docId)
      .first<{ etag: string | null; index_state: string; state: string }>();

    const needsIndex =
      !existing ||
      existing.state !== "active" ||
      existing.index_state !== "ready" ||
      (obj.etag && existing.etag !== obj.etag);

    if (needsIndex) {
      await indexDocumentFromR2(env, relativePath);
      indexed++;
    }
  }

  const completedPass = !listed.truncated;
  const nextCursor = listed.truncated ? (listed.cursor ?? null) : null;

  // When a full single-pass scan completes (started from beginning and not truncated),
  // detect active catalog entries in this scope that no longer exist in R2.
  if (completedPass && !prevState?.r2_cursor) {
    const likePrefix = folderPrefix ? `${folderPrefix.replace(/[\\%_]/g, (c) => "\\" + c)}%` : null;
    const existingDocs = likePrefix
      ? await env.SEARCH_DB.prepare(
          "SELECT doc_id, path FROM documents WHERE state = 'active' AND path LIKE ? ESCAPE '\\'",
        )
          .bind(likePrefix)
          .all<{ doc_id: string; path: string }>()
      : await env.SEARCH_DB.prepare("SELECT doc_id, path FROM documents WHERE state = 'active'")
          .all<{ doc_id: string; path: string }>();

    for (const doc of existingDocs.results) {
      if (!seenPaths.has(doc.path)) {
        const exists = env.WIKI_BUCKET.head
          ? await env.WIKI_BUCKET.head(`${wikiPrefix}${doc.path}`)
          : await env.WIKI_BUCKET.get(`${wikiPrefix}${doc.path}`);
        if (!exists) {
          await purgeDocumentIndex(env, doc.doc_id);
          await env.SEARCH_DB.prepare(
            "UPDATE documents SET state = 'deleted', index_state = 'ready', updated_at = ? WHERE doc_id = ?",
          )
            .bind(Date.now(), doc.doc_id)
            .run();
          deleted++;
        }
      }
    }
  }

  await env.SEARCH_DB.prepare(
    `INSERT INTO reconcile_state(scope_key, r2_cursor, last_started_at, last_completed_at, last_status, scanned_count, repaired_count, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(scope_key) DO UPDATE SET
       r2_cursor = excluded.r2_cursor,
       last_started_at = excluded.last_started_at,
       last_completed_at = COALESCE(excluded.last_completed_at, reconcile_state.last_completed_at),
       last_status = excluded.last_status,
       scanned_count = excluded.scanned_count,
       repaired_count = excluded.repaired_count,
       updated_at = excluded.updated_at`,
  )
    .bind(
      scopeKey,
      nextCursor,
      now,
      completedPass ? Date.now() : null,
      completedPass ? "completed" : "in_progress",
      scanned,
      indexed + deleted,
      Date.now(),
    )
    .run();

  return { scanned, indexed, deleted, completed_pass: completedPass, next_cursor: nextCursor };
}
