/**
 * SARN — Hybrid Retrieval (RRF Fusion) & Related Documents (M4)
 *
 * Combines exact/FTS5 keyword search with versioned Vectorize semantic retrieval
 * using Reciprocal Rank Fusion (k=60). Enforces active generation isolation,
 * central path access policy, and graceful keyword fallback on provider outages.
 */

import type { Env } from "../types";
import {
  canAccessWikiPath,
  isFeatureEnabled,
  normalizeFolderPrefix,
  normalizeWikiPath,
  resolveActiveDocId,
  type PrincipalContext,
} from "../policy/access";
import { searchKeyword, type SearchDocumentsInput, type ServiceResult } from "./catalog";
import { resolveActiveEmbeddingProvider } from "./embedding";

const RRF_K = 60;

export async function hybridSearch(
  env: Env,
  principal: PrincipalContext,
  input: SearchDocumentsInput,
  fetchImpl?: typeof fetch,
): Promise<ServiceResult<{
  hits: Array<{
    path: string;
    title: string;
    snippet: string;
    heading: string;
    etag: string | null;
    score: number;
    matched_by: string[];
  }>;
  next_cursor: string | null;
  mode_used: "keyword" | "semantic" | "hybrid";
  freshness: {
    last_reconciled_at: string | null;
    pending_count: number;
  };
  degraded: boolean;
  degraded_reason?: string;
  degraded_detail?: string;
}>> {
  const mode = input.mode || "auto";
  const vectorEnabled = isFeatureEnabled(env.SEARCH_VECTOR) && Boolean(env.WIKI_VECTORIZE);

  // Keyword-only fast path or vector disabled.
  if (mode === "keyword" || !vectorEnabled) {
    return searchKeyword(env, principal, input);
  }

  // Always compute keyword baseline (except pure semantic if it succeeds).
  const keywordRes = await searchKeyword(env, principal, { ...input, mode: "keyword" });
  if (!keywordRes.ok) return keywordRes;

  const provider = await resolveActiveEmbeddingProvider(env, fetchImpl);
  if (!provider || !env.WIKI_VECTORIZE || !env.SEARCH_DB) {
    return {
      ok: true,
      data: {
        ...keywordRes.data,
        mode_used: "keyword",
        degraded: true,
        degraded_reason: "embedding_provider_unavailable",
      },
    };
  }

  const prefix = normalizeFolderPrefix(input.prefix);
  if (prefix === null) {
    return { ok: false, status: 400, error: "invalid_prefix", message: "Invalid or protected prefix" };
  }
  const limit = input.limit ?? 10;

  const sanitizeError = (err: unknown, fallback: string): string => {
    if (err instanceof Error && err.name === "AbortError") return "provider_timeout";
    if (err instanceof SyntaxError) return "invalid_embedding_response";
    const msg = err instanceof Error ? err.message : "";
    if (/^(?:provider_http_[1-5][0-9]{2}(?:_[a-z_]+)?|provider_redirect_blocked|provider_timeout|invalid_embedding_response|invalid_embedding_index|embedding_dimension_mismatch|embedding_cardinality_mismatch|embedding_non_finite_value|embedding_dimensions_unsupported|batch_too_large)$/.test(msg)) {
      return msg;
    }
    if (err instanceof TypeError) return "provider_unreachable";
    return fallback;
  };

  let queryVec: number[];
  try {
    [queryVec] = await provider.embed([input.query.trim()], "query");
  } catch (err) {
    const detail = sanitizeError(err, "embed_error");
    console.warn(JSON.stringify({ event: "hybrid_embed_failed", detail }));
    return {
      ok: true,
      data: {
        ...keywordRes.data,
        mode_used: "keyword",
        degraded: true,
        degraded_reason: "embedding_provider_failed",
        degraded_detail: detail,
      },
    };
  }

  let vectorMatches: Array<{ id: string; score: number; metadata?: Record<string, string | number | boolean> }>;
  try {
    const queried = await env.WIKI_VECTORIZE.query(queryVec, {
      topK: Math.min(40, limit * 3),
      filter: { generation: provider.generation, visibility: "shared" },
      returnMetadata: "all",
    });
    vectorMatches = queried.matches ?? [];
  } catch (err) {
    const detail = err instanceof Error ? err.message.slice(0, 120) : "vectorize_error";
    console.warn(JSON.stringify({ event: "hybrid_vectorize_failed", detail }));
    return {
      ok: true,
      data: {
        ...keywordRes.data,
        mode_used: "keyword",
        degraded: true,
        degraded_reason: "vectorize_query_failed",
        degraded_detail: "vectorize_query_error",
      },
    };
  }

  // Re-verify every vector candidate against authoritative D1 state & access policy.
  type FusedItem = {
    path: string;
    title: string;
    snippet: string;
    heading: string;
    etag: string | null;
    score: number;
    matchedBy: Set<string>;
  };

  const fused = new Map<string, FusedItem>();

  if (mode !== "semantic") {
    keywordRes.data.hits.forEach((hit, idx) => {
      const rrf = 1 / (RRF_K + idx + 1);
      // Preserve strong boost for exact path matches.
      const exactBonus = hit.matched_by.includes("exact_path") ? 0.05 : 0;
      fused.set(hit.path, {
        path: hit.path,
        title: hit.title,
        snippet: hit.snippet,
        heading: hit.heading,
        etag: hit.etag,
        score: rrf + exactBonus,
        matchedBy: new Set(hit.matched_by),
      });
    });
  }

  let vecRank = 0;
  for (const match of vectorMatches) {
    const meta = match.metadata ?? {};
    if (meta.generation && meta.generation !== provider.generation) continue;
    const docId = typeof meta.doc_id === "string" ? meta.doc_id : null;
    const chunkId = typeof meta.chunk_id === "string" ? meta.chunk_id : match.id;
    if (!docId) continue;

    const doc = await env.SEARCH_DB.prepare(
      "SELECT path, title, etag, state, visibility, revision FROM documents WHERE doc_id = ?",
    )
      .bind(docId)
      .first<{ path: string; title: string; etag: string | null; state: string; visibility: string; revision: number }>();

    if (!doc || doc.state !== "active" || doc.visibility !== "shared") continue;
    if (prefix && !doc.path.startsWith(prefix)) continue;
    if (!canAccessWikiPath(principal, doc.path, "discover")) continue;

    const chunk = await env.SEARCH_DB.prepare(
      "SELECT heading, text FROM chunks WHERE chunk_id = ? AND doc_id = ? AND state = 'active'",
    )
      .bind(chunkId, docId)
      .first<{ heading: string; text: string }>();

    vecRank++;
    const rrf = 1 / (RRF_K + vecRank);
    const existing = fused.get(doc.path);
    if (existing) {
      existing.score += rrf;
      existing.matchedBy.add("vector");
    } else {
      fused.set(doc.path, {
        path: doc.path,
        title: doc.title,
        snippet: (chunk?.text || doc.title).replace(/\s+/g, " ").trim().slice(0, 280),
        heading: chunk?.heading || doc.title,
        etag: doc.etag,
        score: mode === "semantic" ? match.score : rrf,
        matchedBy: new Set(["vector"]),
      });
    }
  }

  const hits = Array.from(fused.values())
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
    .slice(0, limit)
    .map((h) => ({
      path: h.path,
      title: h.title,
      snippet: h.snippet,
      heading: h.heading,
      etag: h.etag,
      score: Math.round(h.score * 10000) / 10000,
      matched_by: Array.from(h.matchedBy),
    }));

  return {
    ok: true,
    data: {
      hits,
      next_cursor: null,
      mode_used: mode === "semantic" ? "semantic" : "hybrid",
      freshness: keywordRes.data.freshness,
      degraded: false,
    },
  };
}

/**
 * Finds related documents using wikilinks + shared tags under the same
 * authorization policy as wiki_list / wiki_search.
 */
export async function findRelatedDocuments(
  env: Env,
  principal: PrincipalContext,
  input: { path: string; limit?: number; prefix?: string },
): Promise<ServiceResult<{
  source_path: string;
  related: Array<{ path: string; title: string; etag: string | null; reason: string[]; score: number }>;
}>> {
  if (!env.SEARCH_DB || !env.WIKI_BUCKET) {
    return { ok: false, status: 503, error: "storage_unavailable", message: "SEARCH_DB or WIKI_BUCKET not bound" };
  }

  const canonical = normalizeWikiPath(input.path);
  if (!canonical || !canAccessWikiPath(principal, canonical, "discover")) {
    return { ok: false, status: 404, error: "not_found", message: "Document not found" };
  }

  const prefix = normalizeFolderPrefix(input.prefix);
  if (prefix === null) {
    return { ok: false, status: 400, error: "invalid_prefix", message: "Invalid or protected prefix" };
  }

  const limit = input.limit ?? 10;
  if (!Number.isInteger(limit) || limit < 1 || limit > 25) {
    return { ok: false, status: 400, error: "invalid_limit", message: "limit must be 1..25" };
  }

  const docId = await resolveActiveDocId(env, canonical);
  if (!docId) {
    return { ok: false, status: 404, error: "not_found", message: "Document not found" };
  }
  const sourceDoc = await env.SEARCH_DB.prepare(
    "SELECT doc_id, path, tags_json FROM documents WHERE doc_id = ? AND state = 'active'",
  )
    .bind(docId)
    .first<{ doc_id: string; path: string; tags_json: string }>();
  if (!sourceDoc) {
    return { ok: false, status: 404, error: "not_found", message: "Document not found" };
  }

  const sourceTags = new Set<string>(
    (() => {
      try {
        const p = JSON.parse(sourceDoc.tags_json);
        return Array.isArray(p) ? p.filter((t): t is string => typeof t === "string") : [];
      } catch {
        return [];
      }
    })(),
  );

  // Extract outgoing wikilinks from active chunks (ignoring code blocks).
  const chunks = await env.SEARCH_DB.prepare(
    "SELECT text FROM chunks WHERE doc_id = ? AND state = 'active' ORDER BY ordinal ASC",
  )
    .bind(docId)
    .all<{ text: string }>();
  const combined = chunks.results.map((c) => c.text).join("\n").replace(/```[\s\S]*?```|`[^`\n]*`/g, "");
  const linkedTargets = new Set<string>();
  for (const m of combined.matchAll(/\[\[([^\[\]\n]{1,300})\]\]/g)) {
    const rawTarget = m[1].split(/[|#]/)[0].trim().replace(/^(?:wiki\/|\.\/)/, "").replace(/\.md$/i, "");
    if (rawTarget) linkedTargets.add(rawTarget.toLowerCase());
  }

  const allDocs = await env.SEARCH_DB.prepare(
    "SELECT path, title, etag, tags_json FROM documents WHERE state = 'active' AND visibility = 'shared' AND doc_id != ? LIMIT 200",
  )
    .bind(docId)
    .all<{ path: string; title: string; etag: string | null; tags_json: string }>();

  const scored: Array<{ path: string; title: string; etag: string | null; reason: string[]; score: number }> = [];
  for (const row of allDocs.results) {
    if (prefix && !row.path.startsWith(prefix)) continue;
    if (!canAccessWikiPath(principal, row.path, "discover")) continue;

    let score = 0;
    const reason: string[] = [];
    const stem = row.path.replace(/\.md$/i, "").toLowerCase();
    const base = (stem.split("/").pop() || stem).toLowerCase();

    if (linkedTargets.has(stem) || linkedTargets.has(base)) {
      score += 10;
      reason.push("wikilink");
    }

    try {
      const tags = JSON.parse(row.tags_json);
      if (Array.isArray(tags)) {
        const shared = tags.filter((t) => typeof t === "string" && sourceTags.has(t));
        if (shared.length > 0) {
          score += shared.length * 3;
          reason.push("shared_tags");
        }
      }
    } catch {
      // ignore
    }

    if (score > 0) {
      scored.push({ path: row.path, title: row.title, etag: row.etag, reason, score });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  return {
    ok: true,
    data: {
      source_path: canonical,
      related: scored.slice(0, limit),
    },
  };
}
