/**
 * SARN — Durable Outbox, Incremental FTS + Vector Indexer & Bounded R2 Reconciliation (M2 + R03/R05)
 *
 * Design invariants:
 * - R2 is the sole source of truth. A committed R2 write NEVER fails if D1/outbox
 *   fails; instead it returns index_state="pending" for reconciliation repair.
 * - `doc_id` is an immutable opaque UUID persisted on creation and resolved by
 *   active canonical `path` (NEVER re-derived by hashing `path`).
 * - When `SEARCH_VECTOR=true` and `WIKI_VECTORIZE` is bound, chunks are embedded
 *   through the active EmbeddingProvider and upserted/purged in Vectorize under
 *   the pinned `generation`.
 * - Reconciliation is bounded by cursor checkpoint + maxDocuments budget and
 *   never resurrects trashed tombstones.
 */

import type { Env } from "../types";
import { normalizePrefix } from "../middleware/path-guard";
import {
  isFeatureEnabled,
  isIndexableWikiPath,
  isPathRetired,
  isPathTrashed,
  newImmutableDocId,
  normalizeFolderPrefix,
  resolveActiveDocId,
} from "../policy/access";
import { sha256Base64Url } from "../security/crypto-totp";
import { CHUNKER_VERSION, chunkMarkdownDocument } from "./markdown";
import { resolveActiveEmbeddingProvider } from "./embedding";

const LEASE_MS = 30_000;
const MAX_OUTBOX_ATTEMPTS = 5;
const EMBED_BATCH_SIZE = 32;

export interface WriteIndexHookInput {
  relativePath: string;
  content: string;
  etag: string | null;
  actorId: string;
  actorLabel?: string;
  docIdOverride?: string;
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
    const existing = input.docIdOverride
      ? await env.SEARCH_DB.prepare("SELECT doc_id, revision FROM documents WHERE doc_id = ?")
          .bind(input.docIdOverride)
          .first<{ doc_id: string; revision: number }>()
      : await env.SEARCH_DB.prepare("SELECT doc_id, revision FROM documents WHERE path = ? AND state = 'active' LIMIT 1")
          .bind(input.relativePath)
          .first<{ doc_id: string; revision: number }>();

    const docId = existing?.doc_id || input.docIdOverride || newImmutableDocId();
    const contentHash = (await sha256Base64Url(input.content)).slice(0, 32);
    const sizeBytes = new TextEncoder().encode(input.content).byteLength;
    const defaultTitle = (input.relativePath.split("/").pop() || input.relativePath).replace(/\.md$/i, "");
    const slash = input.relativePath.indexOf("/");
    const category = slash > 0 ? input.relativePath.slice(0, slash) : "";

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

export async function purgeDocumentIndex(env: Env, docId: string): Promise<void> {
  if (!env.SEARCH_DB) return;
  if (env.WIKI_VECTORIZE) {
    try {
      const vecRows = await env.SEARCH_DB.prepare(
        "SELECT vector_id FROM chunks WHERE doc_id = ? AND vector_id IS NOT NULL",
      )
        .bind(docId)
        .all<{ vector_id: string }>();
      const ids = vecRows.results.map((r) => r.vector_id).filter(Boolean);
      if (ids.length > 0) {
        await env.WIKI_VECTORIZE.deleteByIds(ids);
      }
    } catch {
      console.warn("vector_purge_failed");
    }
  }
  await env.SEARCH_DB.prepare("DELETE FROM document_fts WHERE doc_id = ?").bind(docId).run();
  await env.SEARCH_DB.prepare("DELETE FROM chunks WHERE doc_id = ?").bind(docId).run();
}

/**
 * Indexes a single document directly from R2 into SEARCH_DB (documents, chunks,
 * document_fts) and optionally embeds + upserts chunk vectors into Vectorize
 * when SEARCH_VECTOR is enabled. Resolves immutable `doc_id` by active `path`
 * (or explicitDocId) and guards against stale revisions.
 */
export async function indexDocumentFromR2(
  env: Env,
  relativePath: string,
  expectedRevision?: number,
  explicitDocId?: string,
  fetchImpl?: typeof fetch,
  options?: { skipVectorEmbed?: boolean },
): Promise<{
  status: "ready" | "partial" | "deleted" | "skipped_stale" | "skipped_protected";
  vector_state: "none" | "pending" | "accepted" | "ready" | "failed";
  vector_generation: string | null;
  mutation_id?: string | null;
  doc_id?: string;
  chunks: number;
  vectors_upserted: number;
}> {
  if (!env.SEARCH_DB || !env.WIKI_BUCKET) {
    throw new Error("storage_unavailable");
  }
  if (!isIndexableWikiPath(relativePath)) {
    return { status: "skipped_protected", vector_state: "none", vector_generation: null, chunks: 0, vectors_upserted: 0 };
  }

  const prefix = normalizePrefix(env);
  const now = Date.now();

  const currentDoc = explicitDocId
    ? await env.SEARCH_DB.prepare(
        "SELECT doc_id, path, revision, indexed_revision, etag, state FROM documents WHERE doc_id = ?",
      )
        .bind(explicitDocId)
        .first<{ doc_id: string; path: string; revision: number; indexed_revision: number; etag: string | null; state: string }>()
    : await env.SEARCH_DB.prepare(
        "SELECT doc_id, path, revision, indexed_revision, etag, state FROM documents WHERE path = ? AND state = 'active' LIMIT 1",
      )
        .bind(relativePath)
        .first<{ doc_id: string; path: string; revision: number; indexed_revision: number; etag: string | null; state: string }>();

  const docId = currentDoc?.doc_id || explicitDocId || newImmutableDocId();

  // Guard against out-of-order / stale events overwriting a newer revision.
  if (expectedRevision !== undefined && currentDoc && currentDoc.revision > expectedRevision) {
    return { status: "skipped_stale", vector_state: "none", vector_generation: null, doc_id: docId, chunks: 0, vectors_upserted: 0 };
  }

  const obj = await env.WIKI_BUCKET.get(`${prefix}${relativePath}`);
  if (!obj) {
    await purgeDocumentIndex(env, docId);
    if (currentDoc) {
      await env.SEARCH_DB.prepare(
        "UPDATE documents SET state = 'deleted', index_state = 'ready', vector_state = 'none', vector_generation = NULL, updated_at = ? WHERE doc_id = ?",
      )
        .bind(now, docId)
        .run();
    }
    return { status: "deleted", vector_state: "none", vector_generation: null, doc_id: docId, chunks: 0, vectors_upserted: 0 };
  }

  const content = await obj.text();
  const contentHash = (await sha256Base64Url(content)).slice(0, 32);
  const sizeBytes = obj.size ?? new TextEncoder().encode(content).byteLength;
  const { parsed, chunks, partial } = await chunkMarkdownDocument(relativePath, content);
  const tagsJson = JSON.stringify(parsed.tags);
  const tagsText = parsed.tags.join(" ");
  const targetRevision = currentDoc ? Math.max(currentDoc.revision, expectedRevision ?? currentDoc.revision) : 1;
  let indexState: "ready" | "partial" = partial ? "partial" : "ready";
  let lastError: string | null = null;

  // Replace derived chunks, FTS entries, and obsolete vectors for this document.
  await purgeDocumentIndex(env, docId);

  const insertedChunks: Array<{ chunkId: string; text: string; heading: string; ordinal: number }> = [];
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

    insertedChunks.push({ chunkId, text: chunk.text, heading: chunk.heading, ordinal: chunk.ordinal });
  }

  // R05 & F3: End-to-end document embedding & Vectorize upsert with truthful readiness & async visibility.
  let vectorsUpserted = 0;
  let vectorState: "none" | "pending" | "accepted" | "ready" | "failed" = "none";
  let vectorGeneration: string | null = null;
  let mutationId: string | null = null;

  if (!options?.skipVectorEmbed && isFeatureEnabled(env.SEARCH_VECTOR) && env.WIKI_VECTORIZE && insertedChunks.length > 0) {
    const provider = await resolveActiveEmbeddingProvider(env, fetchImpl);
    if (!provider) {
      // F3: Never claim ready when semantic indexing is enabled but provider is unavailable!
      indexState = "partial";
      vectorState = "pending";
      lastError = "embedding_provider_unavailable";
    } else {
      try {
        let sawAsyncMutation = false;
        for (let i = 0; i < insertedChunks.length; i += EMBED_BATCH_SIZE) {
          const batch = insertedChunks.slice(i, i + EMBED_BATCH_SIZE);
          const vectors = await provider.embed(
            batch.map((b) => (b.heading ? `${b.heading}\n${b.text}` : b.text)),
            "document",
          );
          const records = batch.map((b, idx) => ({
            id: b.chunkId,
            values: vectors[idx],
            metadata: {
              doc_id: docId,
              chunk_id: b.chunkId,
              revision: targetRevision,
              generation: provider.generation,
              visibility: "shared",
            },
          }));
          const upsertRes = await env.WIKI_VECTORIZE.upsert(records);
          if (
            upsertRes &&
            typeof upsertRes === "object" &&
            "mutationId" in upsertRes &&
            typeof (upsertRes as { mutationId?: unknown }).mutationId === "string"
          ) {
            sawAsyncMutation = true;
            mutationId = (upsertRes as { mutationId: string }).mutationId;
          }
          for (const b of batch) {
            await env.SEARCH_DB.prepare(
              "UPDATE chunks SET model_generation = ?, vector_id = ? WHERE chunk_id = ?",
            )
              .bind(provider.generation, b.chunkId, b.chunkId)
              .run();
          }
          vectorsUpserted += records.length;
        }
        vectorGeneration = provider.generation;
        // F3: Distinguish Cloudflare Vectorize async mutation acceptance from verified visibility.
        vectorState = sawAsyncMutation ? "accepted" : "ready";
        await env.SEARCH_DB.prepare(
          `INSERT INTO model_generations(generation, provider, model, dimensions, metric, chunker_version, state, created_at, activated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)
           ON CONFLICT(generation) DO UPDATE SET state = 'active', activated_at = excluded.activated_at`,
        )
          .bind(
            provider.generation,
            provider.provider,
            provider.model,
            provider.dimensions,
            provider.metric,
            CHUNKER_VERSION,
            now,
            now,
          )
          .run();
      } catch (err) {
        // Keyword/FTS index remains usable; report partial status truthfully.
        const code = err instanceof Error ? err.message : "vector_embed_failed";
        console.warn(JSON.stringify({ event: "index_vector_embed_failed", code }));
        indexState = "partial";
        vectorState = "failed";
        lastError = /^provider_|^embedding_|^invalid_/.test(code) ? code : "vector_embed_failed";
      }
    }
  }

  if (currentDoc) {
    await env.SEARCH_DB.prepare(
      `UPDATE documents
       SET path = ?, title = ?, category = ?, tags_json = ?, etag = ?, content_hash = ?,
           size_bytes = ?, state = 'active', revision = ?, indexed_revision = ?,
           index_state = ?, vector_state = ?, vector_generation = ?, last_error = ?, updated_at = ?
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
        vectorState,
        vectorGeneration,
        lastError,
        now,
        docId,
      )
      .run();
  } else {
    await env.SEARCH_DB.prepare(
      `INSERT INTO documents(
         doc_id, path, title, category, tags_json, etag, content_hash, size_bytes,
         modified_at, visibility, state, revision, indexed_revision, index_state,
         vector_state, vector_generation, last_error,
         created_at, created_by_actor_id, created_by_label,
         updated_at, updated_by_actor_id, updated_by_label
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'shared', 'active', 1, 1, ?, ?, ?, ?, ?, 'unknown', 'unknown', ?, 'unknown', 'unknown')`,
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
        vectorState,
        vectorGeneration,
        lastError,
        now,
        now,
      )
      .run();
  }

  return {
    status: indexState,
    vector_state: vectorState,
    vector_generation: vectorGeneration,
    ...(mutationId ? { mutation_id: mutationId } : {}),
    doc_id: docId,
    chunks: chunks.length,
    vectors_upserted: vectorsUpserted,
  };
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
        await indexDocumentFromR2(env, row.path, row.revision, row.doc_id);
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
 * files, repairs missed outbox events, skips trashed tombstones, and marks
 * removed files deleted when a full pass completes.
 */
export async function reconcileCatalog(
  env: Env,
  options: { prefix?: string; maxDocuments?: number; resetCursor?: boolean; allowVectorEmbed?: boolean } = {},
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

  const allowVectorEmbed = options.allowVectorEmbed !== false;
  const vectorEnabled = allowVectorEmbed && isFeatureEnabled(env.SEARCH_VECTOR) && Boolean(env.WIKI_VECTORIZE);
  const activeProvider = vectorEnabled ? await resolveActiveEmbeddingProvider(env) : null;

  for (const obj of listed.objects) {
    if (!obj.key.startsWith(wikiPrefix)) continue;
    const relativePath = obj.key.slice(wikiPrefix.length);
    if (!isIndexableWikiPath(relativePath)) continue;
    // F2/R04: Never resurrect a logically retired (moved/trashed) object at its retired ETag.
    // If a concurrent writer saved newer bytes (new ETag), it is NOT retired and WILL be indexed.
    if (await isPathRetired(env, relativePath, obj.etag)) continue;
    if (await isPathTrashed(env, relativePath, obj.etag)) continue;

    scanned++;
    seenPaths.add(relativePath);

    const existing = await env.SEARCH_DB.prepare(
      "SELECT doc_id, etag, index_state, vector_state, vector_generation, state FROM documents WHERE path = ? AND state = 'active' LIMIT 1",
    )
      .bind(relativePath)
      .first<{
        doc_id: string;
        etag: string | null;
        index_state: string;
        vector_state: string | null;
        vector_generation: string | null;
        state: string;
      }>();

    // F3: Also repair documents missing active-generation vectors even if ETag is unchanged,
    // without re-embedding docs whose async mutation is already accepted for the active generation.
    const needsVectorRepair =
      Boolean(activeProvider) &&
      (!existing?.vector_state ||
        existing.vector_state === "none" ||
        existing.vector_state === "pending" ||
        existing.vector_state === "failed" ||
        existing.vector_generation !== activeProvider!.generation);

    const needsIndex =
      !existing ||
      existing.index_state !== "ready" ||
      (obj.etag && existing.etag !== obj.etag) ||
      needsVectorRepair;

    if (needsIndex) {
      await indexDocumentFromR2(
        env,
        relativePath,
        undefined,
        existing?.doc_id,
        undefined,
        allowVectorEmbed ? undefined : { skipVectorEmbed: true },
      );
      indexed++;
    }
  }

  const completedPass = !listed.truncated;
  const nextCursor = listed.truncated ? (listed.cursor ?? null) : null;

  if (completedPass && !prevState?.r2_cursor) {
    const existingDocs = folderPrefix
      ? await env.SEARCH_DB.prepare(
          "SELECT doc_id, path FROM documents WHERE state = 'active' AND SUBSTR(path, 1, ?) = ?",
        )
          .bind(folderPrefix.length, folderPrefix)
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

/**
 * F3: Bounded visibility promotion for asynchronously accepted Vectorize mutations.
 * Checks whether active-generation vectors for `vector_state = 'accepted'` documents
 * are demonstrably queryable in Vectorize and promotes them to `'ready'` WITHOUT
 * re-embedding or re-upserting while publication is still in flight.
 */
export async function promoteAcceptedVectors(
  env: Env,
  maxDocs = 20,
  fetchImpl?: typeof fetch,
): Promise<{ checked: number; promoted: number; still_pending: number }> {
  if (!env.SEARCH_DB || !env.WIKI_VECTORIZE || !isFeatureEnabled(env.SEARCH_VECTOR)) {
    return { checked: 0, promoted: 0, still_pending: 0 };
  }
  const provider = await resolveActiveEmbeddingProvider(env, fetchImpl);
  if (!provider) return { checked: 0, promoted: 0, still_pending: 0 };

  const { results } = await env.SEARCH_DB.prepare(
    `SELECT doc_id, title FROM documents
     WHERE state = 'active' AND vector_state = 'accepted' AND vector_generation = ?
     ORDER BY updated_at ASC
     LIMIT ?`,
  )
    .bind(provider.generation, Math.max(1, Math.min(50, maxDocs)))
    .all<{ doc_id: string; title: string }>();

  let checked = 0;
  let promoted = 0;
  let stillPending = 0;

  for (const row of results) {
    checked++;
    try {
      const firstChunk = await env.SEARCH_DB.prepare(
        "SELECT chunk_id, heading, text FROM chunks WHERE doc_id = ? AND state = 'active' ORDER BY ordinal ASC LIMIT 1",
      )
        .bind(row.doc_id)
        .first<{ chunk_id: string; heading: string; text: string }>();
      const probeText = firstChunk ? `${firstChunk.heading}\n${firstChunk.text}`.slice(0, 400) : row.title;
      const [probeVec] = await provider.embed([probeText], "query");
      const queried = await env.WIKI_VECTORIZE.query(probeVec, {
        topK: 10,
        filter: { generation: provider.generation, visibility: "shared" },
        returnMetadata: "all",
      });
      const visible = (queried.matches ?? []).some(
        (m) => m.metadata?.doc_id === row.doc_id || (firstChunk && m.id === firstChunk.chunk_id),
      );
      if (visible) {
        await env.SEARCH_DB.prepare(
          "UPDATE documents SET vector_state = 'ready', updated_at = ? WHERE doc_id = ? AND vector_state = 'accepted'",
        )
          .bind(Date.now(), row.doc_id)
          .run();
        promoted++;
      } else {
        stillPending++;
      }
    } catch {
      stillPending++;
    }
  }

  return { checked, promoted, still_pending: stillPending };
}
