/**
 * SARN — Catalog Discovery, Keyword Search (FTS5 + Thai fallback) & Index Status
 *
 * Shared service layer used by both MCP tools (wiki_list, wiki_search,
 * wiki_index_status) and REST API routes. Enforces central path access policy
 * and principal-bound signed pagination cursors on every query.
 */

import type { Env } from "../types";
import {
  canAccessWikiPath,
  decodeSignedCursor,
  encodeSignedCursor,
  isFeatureEnabled,
  normalizeFolderPrefix,
  principalCursorBinding,
  type PrincipalContext,
} from "../policy/access";

const DEFAULT_LIST_LIMIT = 20;
const MAX_LIST_LIMIT = 50;
const DEFAULT_SEARCH_LIMIT = 10;
const MAX_SEARCH_LIMIT = 25;
const MAX_QUERY_CHARS = 400;
const MAX_SNIPPET_CHARS = 280;

export type ListSort = "updated_desc" | "path_asc" | "title_asc";
export type SearchMode = "auto" | "keyword" | "semantic" | "hybrid";

export interface ListDocumentsInput {
  prefix?: string;
  query?: string;
  tags?: string[];
  sort?: string;
  limit?: number;
  cursor?: string;
}

export interface SearchDocumentsInput {
  query: string;
  mode?: string;
  prefix?: string;
  tags?: string[];
  limit?: number;
  cursor?: string;
}

export interface IndexStatusInput {
  prefix?: string;
}

export interface ServiceError {
  ok: false;
  status: number;
  error: string;
  message: string;
}

export interface ServiceOk<T> {
  ok: true;
  data: T;
}

export type ServiceResult<T> = ServiceOk<T> | ServiceError;

type DocRow = {
  doc_id: string;
  path: string;
  title: string;
  category: string;
  tags_json: string;
  etag: string | null;
  modified_at: number;
  updated_at: number;
  visibility: string;
  state: string;
  revision: number;
  indexed_revision: number;
  index_state: string;
};

function parseTagsJson(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === "string") : [];
  } catch {
    return [];
  }
}

function normalizeTagFilters(tags: unknown): string[] | null {
  if (tags === undefined || tags === null) return [];
  if (!Array.isArray(tags) || tags.length > 10) return null;
  const out: string[] = [];
  for (const item of tags) {
    if (typeof item !== "string") return null;
    const cleaned = item.trim().toLowerCase().slice(0, 64);
    if (cleaned && !out.includes(cleaned)) out.push(cleaned);
  }
  return out;
}

function buildFtsMatchQuery(rawQuery: string): string | null {
  // Split on whitespace and punctuation while keeping Unicode letters/numbers (including Thai).
  const tokens = rawQuery
    .trim()
    .split(/[\s"'`~^*()[\]{}:;!?.,/\\|<>+=@#$%&]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 1)
    .slice(0, 12);
  if (tokens.length === 0) return null;
  // Quote every token to prevent FTS5 operator injection (AND/OR/NOT/NEAR/column:).
  return tokens.map((t) => `"${t.replace(/"/g, "")}"*`).join(" ");
}

function buildSnippet(text: string, query: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= MAX_SNIPPET_CHARS) return clean;
  const lowerClean = clean.toLowerCase();
  const terms = query
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length >= 2);
  let pos = -1;
  for (const term of terms) {
    const idx = lowerClean.indexOf(term);
    if (idx !== -1 && (pos === -1 || idx < pos)) pos = idx;
  }
  if (pos === -1) return clean.slice(0, MAX_SNIPPET_CHARS - 1) + "…";
  const start = Math.max(0, pos - 80);
  const end = Math.min(clean.length, start + MAX_SNIPPET_CHARS);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < clean.length ? "…" : "";
  return prefix + clean.slice(start, end) + suffix;
}

function hasAllTags(docTags: string[], requiredTags: string[]): boolean {
  if (requiredTags.length === 0) return true;
  const set = new Set(docTags.map((t) => t.toLowerCase()));
  return requiredTags.every((req) => set.has(req));
}

export async function listDocuments(
  env: Env,
  principal: PrincipalContext,
  input: ListDocumentsInput,
): Promise<ServiceResult<{
  items: Array<{
    path: string;
    title: string;
    etag: string | null;
    updated_at: string;
    tags: string[];
    index_state: string;
  }>;
  next_cursor: string | null;
  catalog_complete: boolean;
}>> {
  if (!env.SEARCH_DB) {
    return { ok: false, status: 503, error: "search_db_not_bound", message: "SEARCH_DB is not bound" };
  }

  const prefix = normalizeFolderPrefix(input.prefix);
  if (prefix === null) {
    return { ok: false, status: 400, error: "invalid_prefix", message: "Invalid or protected prefix" };
  }

  const sort: ListSort =
    input.sort === undefined || input.sort === ""
      ? "updated_desc"
      : input.sort === "updated_desc" || input.sort === "path_asc" || input.sort === "title_asc"
        ? input.sort
        : (null as unknown as ListSort);
  if (!sort) {
    return { ok: false, status: 400, error: "invalid_sort", message: "sort must be updated_desc, path_asc, or title_asc" };
  }

  const rawLimit = input.limit ?? DEFAULT_LIST_LIMIT;
  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > MAX_LIST_LIMIT) {
    return { ok: false, status: 400, error: "invalid_limit", message: `limit must be an integer between 1 and ${MAX_LIST_LIMIT}` };
  }

  const query = typeof input.query === "string" ? input.query.trim() : "";
  if (query.length > MAX_QUERY_CHARS) {
    return { ok: false, status: 400, error: "invalid_query", message: "query is too long" };
  }

  const tags = normalizeTagFilters(input.tags);
  if (tags === null) {
    return { ok: false, status: 400, error: "invalid_tags", message: "tags must be an array of up to 10 strings" };
  }

  const binding = principalCursorBinding(principal, "wiki_list", { prefix, query, tags, sort });
  let offset = 0;
  if (input.cursor) {
    const decoded = await decodeSignedCursor<{ offset?: unknown }>(env, input.cursor, binding);
    if (!decoded || typeof decoded.offset !== "number" || !Number.isInteger(decoded.offset) || decoded.offset < 0) {
      return { ok: false, status: 400, error: "invalid_cursor", message: "Cursor is invalid or bound to a different query/principal" };
    }
    offset = decoded.offset;
  }

  const where: string[] = ["state = 'active'", "visibility = 'shared'"];
  const binds: (string | number)[] = [];

  if (prefix) {
    where.push("SUBSTR(path, 1, ?) = ?");
    binds.push(prefix.length, prefix);
  }
  if (query) {
    const needle = query.toLowerCase();
    where.push("(INSTR(LOWER(path), ?) > 0 OR INSTR(LOWER(title), ?) > 0 OR INSTR(LOWER(tags_json), ?) > 0)");
    binds.push(needle, needle, needle);
  }

  const orderBy =
    sort === "path_asc"
      ? "path ASC"
      : sort === "title_asc"
        ? "title COLLATE NOCASE ASC, path ASC"
        : "updated_at DESC, path ASC";

  // Overfetch slightly to account for tag filtering & central policy verification.
  const fetchLimit = Math.min(250, rawLimit + (tags.length > 0 ? 100 : 15));
  const sql = `SELECT doc_id,path,title,category,tags_json,etag,modified_at,updated_at,visibility,state,revision,indexed_revision,index_state
    FROM documents WHERE ${where.join(" AND ")} ORDER BY ${orderBy} LIMIT ? OFFSET ?`;

  const { results } = await env.SEARCH_DB.prepare(sql)
    .bind(...binds, fetchLimit, offset)
    .all<DocRow>();

  const reconcile = await env.SEARCH_DB.prepare(
    "SELECT last_completed_at, r2_cursor FROM reconcile_state WHERE scope_key = 'global'",
  ).first<{ last_completed_at: number | null; r2_cursor: string | null }>();

  const authorized: Array<{
    path: string;
    title: string;
    etag: string | null;
    updated_at: string;
    tags: string[];
    index_state: string;
    rawOffset: number;
  }> = [];

  for (let i = 0; i < results.length; i++) {
    const row = results[i];
    if (!canAccessWikiPath(principal, row.path, "discover")) continue;
    const docTags = parseTagsJson(row.tags_json);
    if (!hasAllTags(docTags, tags)) continue;
    authorized.push({
      path: row.path,
      title: row.title,
      etag: row.etag,
      updated_at: new Date(row.updated_at).toISOString(),
      tags: docTags,
      index_state: row.index_state,
      rawOffset: offset + i + 1,
    });
    if (authorized.length > rawLimit) break;
  }

  const hasMore = authorized.length > rawLimit;
  const pageItems = authorized.slice(0, rawLimit);
  const nextCursor = hasMore
    ? await encodeSignedCursor(env, binding, { offset: pageItems[pageItems.length - 1].rawOffset })
    : null;

  return {
    ok: true,
    data: {
      items: pageItems.map(({ rawOffset: _ignored, ...item }) => item),
      next_cursor: nextCursor,
      catalog_complete: Boolean(reconcile?.last_completed_at && !reconcile.r2_cursor),
    },
  };
}

export async function searchKeyword(
  env: Env,
  principal: PrincipalContext,
  input: SearchDocumentsInput,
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
  mode_used: "keyword";
  freshness: {
    last_reconciled_at: string | null;
    pending_count: number;
  };
  degraded: boolean;
  degraded_reason?: string;
}>> {
  if (!env.SEARCH_DB) {
    return { ok: false, status: 503, error: "search_db_not_bound", message: "SEARCH_DB is not bound" };
  }

  const query = typeof input.query === "string" ? input.query.trim() : "";
  if (!query || query.length > MAX_QUERY_CHARS) {
    return { ok: false, status: 400, error: "invalid_query", message: "query must be a non-empty string up to 400 chars" };
  }

  const mode: SearchMode =
    input.mode === undefined || input.mode === ""
      ? "auto"
      : input.mode === "auto" || input.mode === "keyword" || input.mode === "semantic" || input.mode === "hybrid"
        ? input.mode
        : (null as unknown as SearchMode);
  if (!mode) {
    return { ok: false, status: 400, error: "invalid_mode", message: "mode must be auto, keyword, semantic, or hybrid" };
  }

  const prefix = normalizeFolderPrefix(input.prefix);
  if (prefix === null) {
    return { ok: false, status: 400, error: "invalid_prefix", message: "Invalid or protected prefix" };
  }

  const tags = normalizeTagFilters(input.tags);
  if (tags === null) {
    return { ok: false, status: 400, error: "invalid_tags", message: "tags must be an array of up to 10 strings" };
  }

  const rawLimit = input.limit ?? DEFAULT_SEARCH_LIMIT;
  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > MAX_SEARCH_LIMIT) {
    return { ok: false, status: 400, error: "invalid_limit", message: `limit must be an integer between 1 and ${MAX_SEARCH_LIMIT}` };
  }

  const binding = principalCursorBinding(principal, "wiki_search", { query, mode, prefix, tags });
  let offset = 0;
  if (input.cursor) {
    const decoded = await decodeSignedCursor<{ offset?: unknown }>(env, input.cursor, binding);
    if (!decoded || typeof decoded.offset !== "number" || !Number.isInteger(decoded.offset) || decoded.offset < 0) {
      return { ok: false, status: 400, error: "invalid_cursor", message: "Cursor is invalid or bound to a different query/principal" };
    }
    offset = decoded.offset;
  }

  const vectorEnabled = isFeatureEnabled(env.SEARCH_VECTOR);
  const degraded = (mode === "semantic" || mode === "hybrid") && !vectorEnabled;
  const degradedReason = degraded ? "vector_search_not_enabled" : undefined;

  type Candidate = {
    doc_id: string;
    path: string;
    title: string;
    etag: string | null;
    tags: string[];
    heading: string;
    snippet: string;
    score: number;
    matchedBy: Set<string>;
  };

  const candidates = new Map<string, Candidate>();
  const lowerQuery = query.toLowerCase();
  const prefixWhere = prefix ? " AND SUBSTR(d.path, 1, ?) = ?" : "";
  const prefixBinds: (string | number)[] = prefix ? [prefix.length, prefix] : [];

  // 1. Exact path / filename / title match boost (deterministic, SQL bound, D1-safe for Thai UTF-8).
  const exactRows = await env.SEARCH_DB.prepare(
    `SELECT d.doc_id, d.path, d.title, d.tags_json, d.etag,
            COALESCE((SELECT c.text FROM chunks c WHERE c.doc_id = d.doc_id AND c.state = 'active' ORDER BY c.ordinal ASC LIMIT 1), d.title) AS first_chunk,
            COALESCE((SELECT c.heading FROM chunks c WHERE c.doc_id = d.doc_id AND c.state = 'active' ORDER BY c.ordinal ASC LIMIT 1), d.title) AS first_heading
     FROM documents d
     WHERE d.state = 'active' AND d.visibility = 'shared'${prefixWhere}
       AND (INSTR(LOWER(d.path), ?) > 0 OR INSTR(LOWER(d.title), ?) > 0)
     ORDER BY d.updated_at DESC, d.path ASC
     LIMIT 40`,
  )
    .bind(...prefixBinds, lowerQuery, lowerQuery)
    .all<{
      doc_id: string;
      path: string;
      title: string;
      tags_json: string;
      etag: string | null;
      first_chunk: string;
      first_heading: string;
    }>();

  for (const row of exactRows.results) {
    if (!canAccessWikiPath(principal, row.path, "discover")) continue;
    const docTags = parseTagsJson(row.tags_json);
    if (!hasAllTags(docTags, tags)) continue;
    const isExactPath = row.path.toLowerCase() === lowerQuery || row.path.toLowerCase().endsWith("/" + lowerQuery);
    const boost = isExactPath ? 100 : 60;
    candidates.set(row.doc_id, {
      doc_id: row.doc_id,
      path: row.path,
      title: row.title,
      etag: row.etag,
      tags: docTags,
      heading: row.first_heading || row.title,
      snippet: buildSnippet(row.first_chunk || row.title, query),
      score: boost,
      matchedBy: new Set(["exact_path"]),
    });
  }

  // 2. FTS5 lexical search across title, path, tags, headings, and body chunks.
  const ftsQuery = buildFtsMatchQuery(query);
  if (ftsQuery) {
    try {
      const ftsRows = await env.SEARCH_DB.prepare(
        `SELECT document_fts.doc_id, document_fts.heading, document_fts.body,
                bm25(document_fts, 0.0, 0.0, 2.0, 4.0, 3.0, 2.5, 1.0) AS rank,
                d.path, d.title, d.tags_json, d.etag
         FROM document_fts
         JOIN documents d ON d.doc_id = document_fts.doc_id
         WHERE document_fts MATCH ? AND d.state = 'active' AND d.visibility = 'shared'${prefixWhere}
         ORDER BY rank ASC
         LIMIT 80`,
      )
        .bind(ftsQuery, ...prefixBinds)
        .all<{
          doc_id: string;
          heading: string;
          body: string;
          rank: number;
          path: string;
          title: string;
          tags_json: string;
          etag: string | null;
        }>();

      for (const row of ftsRows.results) {
        if (!canAccessWikiPath(principal, row.path, "discover")) continue;
        const docTags = parseTagsJson(row.tags_json);
        if (!hasAllTags(docTags, tags)) continue;
        // bm25 returns negative numbers in SQLite FTS5 (more negative = better match).
        const ftsScore = Math.max(1, 30 - Math.min(29, Number.isFinite(row.rank) ? row.rank : 0));
        const existing = candidates.get(row.doc_id);
        if (existing) {
          existing.score += ftsScore;
          existing.matchedBy.add("fts");
          if (row.body) {
            existing.snippet = buildSnippet(row.body, query);
            existing.heading = row.heading || existing.heading;
          }
        } else {
          candidates.set(row.doc_id, {
            doc_id: row.doc_id,
            path: row.path,
            title: row.title,
            etag: row.etag,
            tags: docTags,
            heading: row.heading || row.title,
            snippet: buildSnippet(row.body || row.title, query),
            score: ftsScore,
            matchedBy: new Set(["fts"]),
          });
        }
      }
    } catch {
      // Fall through to controlled substring fallback if FTS query cannot be parsed.
    }
  }

  // 3. Controlled Thai / non-whitespace substring fallback (bounded scan, D1-safe).
  const hasNonAscii = /[^\x00-\x7F]/.test(query);
  if (hasNonAscii || candidates.size < rawLimit + offset) {
    const subRows = await env.SEARCH_DB.prepare(
      `SELECT c.doc_id, c.heading, c.text, d.path, d.title, d.tags_json, d.etag
       FROM chunks c
       JOIN documents d ON d.doc_id = c.doc_id
       WHERE c.state = 'active' AND d.state = 'active' AND d.visibility = 'shared'${prefixWhere}
         AND (INSTR(LOWER(c.text), ?) > 0 OR INSTR(LOWER(c.heading), ?) > 0)
       ORDER BY d.updated_at DESC, c.ordinal ASC
       LIMIT 100`,
    )
      .bind(...prefixBinds, lowerQuery, lowerQuery)
      .all<{
        doc_id: string;
        heading: string;
        text: string;
        path: string;
        title: string;
        tags_json: string;
        etag: string | null;
      }>();

    for (const row of subRows.results) {
      if (!canAccessWikiPath(principal, row.path, "discover")) continue;
      const docTags = parseTagsJson(row.tags_json);
      if (!hasAllTags(docTags, tags)) continue;
      const existing = candidates.get(row.doc_id);
      if (existing) {
        existing.score += 10;
        existing.matchedBy.add("substring");
      } else {
        candidates.set(row.doc_id, {
          doc_id: row.doc_id,
          path: row.path,
          title: row.title,
          etag: row.etag,
          tags: docTags,
          heading: row.heading || row.title,
          snippet: buildSnippet(row.text || row.title, query),
          score: 20,
          matchedBy: new Set(["substring"]),
        });
      }
    }
  }

  const ranked = Array.from(candidates.values()).sort(
    (a, b) => b.score - a.score || a.path.localeCompare(b.path),
  );
  const slice = ranked.slice(offset, offset + rawLimit);
  const hasMore = ranked.length > offset + rawLimit;
  const nextCursor = hasMore
    ? await encodeSignedCursor(env, binding, { offset: offset + rawLimit })
    : null;

  const pendingStmt = env.SEARCH_DB.prepare(
    `SELECT COUNT(*) AS cnt FROM documents d WHERE d.state = 'active' AND d.visibility = 'shared'${prefixWhere} AND d.index_state IN ('pending','stale')`,
  );
  const [reconcile, pendingRow] = await Promise.all([
    env.SEARCH_DB.prepare("SELECT last_completed_at FROM reconcile_state WHERE scope_key = 'global'")
      .first<{ last_completed_at: number | null }>(),
    (prefixBinds.length ? pendingStmt.bind(...prefixBinds) : pendingStmt).first<{ cnt: number }>(),
  ]);

  return {
    ok: true,
    data: {
      hits: slice.map((c) => ({
        path: c.path,
        title: c.title,
        snippet: c.snippet,
        heading: c.heading,
        etag: c.etag,
        score: Math.round(c.score * 100) / 100,
        matched_by: Array.from(c.matchedBy),
      })),
      next_cursor: nextCursor,
      mode_used: "keyword",
      freshness: {
        last_reconciled_at: reconcile?.last_completed_at
          ? new Date(reconcile.last_completed_at).toISOString()
          : null,
        pending_count: pendingRow?.cnt ?? 0,
      },
      degraded,
      ...(degradedReason ? { degraded_reason: degradedReason } : {}),
    },
  };
}

export async function getIndexStatus(
  env: Env,
  principal: PrincipalContext,
  input: IndexStatusInput,
): Promise<ServiceResult<{
  scope_prefix: string;
  active_generation: string | null;
  counts: {
    total: number;
    ready: number;
    pending: number;
    stale: number;
    partial: number;
    failed: number;
  };
  vector_counts: {
    none: number;
    pending: number;
    accepted: number;
    ready: number;
    failed: number;
  };
  last_reconciled_at: string | null;
}>> {
  if (!env.SEARCH_DB) {
    return { ok: false, status: 503, error: "search_db_not_bound", message: "SEARCH_DB is not bound" };
  }

  const prefix = normalizeFolderPrefix(input.prefix);
  if (prefix === null) {
    return { ok: false, status: 400, error: "invalid_prefix", message: "Invalid or protected prefix" };
  }

  const where = ["state = 'active'", "visibility = 'shared'"];
  const binds: (string | number)[] = [];
  if (prefix) {
    where.push("SUBSTR(path, 1, ?) = ?");
    binds.push(prefix.length, prefix);
  }

  const statusStmt = env.SEARCH_DB.prepare(
    `SELECT path, index_state, vector_state FROM documents WHERE ${where.join(" AND ")}`,
  );
  const rows = await (binds.length ? statusStmt.bind(...binds) : statusStmt)
    .all<{ path: string; index_state: string; vector_state?: string | null }>();

  const counts = { total: 0, ready: 0, pending: 0, stale: 0, partial: 0, failed: 0 };
  const vectorCounts = { none: 0, pending: 0, accepted: 0, ready: 0, failed: 0 };
  for (const row of rows.results) {
    if (!canAccessWikiPath(principal, row.path, "discover")) continue;
    counts.total++;
    if (row.index_state === "ready") counts.ready++;
    else if (row.index_state === "pending") counts.pending++;
    else if (row.index_state === "stale") counts.stale++;
    else if (row.index_state === "partial") counts.partial++;
    else if (row.index_state === "failed") counts.failed++;

    const vs = row.vector_state || "none";
    if (vs === "none") vectorCounts.none++;
    else if (vs === "pending") vectorCounts.pending++;
    else if (vs === "accepted") vectorCounts.accepted++;
    else if (vs === "ready") vectorCounts.ready++;
    else if (vs === "failed") vectorCounts.failed++;
  }

  const [reconcile, gen] = await Promise.all([
    env.SEARCH_DB.prepare("SELECT last_completed_at FROM reconcile_state WHERE scope_key = 'global'")
      .first<{ last_completed_at: number | null }>(),
    env.SEARCH_DB.prepare("SELECT generation FROM model_generations WHERE state = 'active' LIMIT 1")
      .first<{ generation: string }>(),
  ]);

  return {
    ok: true,
    data: {
      scope_prefix: prefix,
      active_generation: gen?.generation ?? null,
      counts,
      vector_counts: vectorCounts,
      last_reconciled_at: reconcile?.last_completed_at
        ? new Date(reconcile.last_completed_at).toISOString()
        : null,
    },
  };
}
