/**
 * SARN — Safe Bounded Markdown Parser & Markdown-Aware Chunker
 *
 * Extracts non-authoritative metadata (title, tags, category, headings) and
 * splits Markdown documents into heading-preserving chunks for FTS5 and future
 * vector indexing. Front matter is NEVER trusted for authorization or actor identity.
 */

import { sha256Base64Url } from "../security/crypto-totp";

export const CHUNKER_VERSION = "md-v1";
const MAX_FRONTMATTER_CHARS = 16_384;
const MAX_INDEX_CHARS = 250_000;
const MAX_CHUNKS_PER_DOC = 128;
const TARGET_CHUNK_CHARS = 1400;
const OVERLAP_CHARS = 200;

export interface ParsedMarkdown {
  title: string;
  category: string;
  tags: string[];
  headings: string[];
  body: string;
  partial: boolean;
}

export interface MarkdownChunk {
  ordinal: number;
  heading: string;
  text: string;
  textHash: string;
  tokenCount: number;
  locator: string;
}

function stripQuotes(raw: string): string {
  const s = raw.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1).trim();
  }
  return s;
}

function normalizeTag(raw: string): string | null {
  const cleaned = stripQuotes(raw).replace(/^#+/, "").trim().toLowerCase().slice(0, 64);
  if (!cleaned) return null;
  return cleaned;
}

function defaultTitleFromPath(relativePath: string): string {
  const filename = relativePath.split("/").pop() || relativePath;
  return filename.replace(/\.md$/i, "");
}

function defaultCategoryFromPath(relativePath: string): string {
  const slash = relativePath.indexOf("/");
  return slash > 0 ? relativePath.slice(0, slash) : "";
}

/**
 * Bounded, regex-safe YAML front matter extractor for common wiki fields
 * (title, tags, category). Handles CRLF and malformed YAML gracefully.
 */
function parseFrontMatter(content: string): {
  title?: string;
  category?: string;
  tags: string[];
  body: string;
} {
  const normalized = content.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return { tags: [], body: normalized };
  }
  const endIdx = normalized.indexOf("\n---", 4);
  if (endIdx === -1 || endIdx > MAX_FRONTMATTER_CHARS) {
    return { tags: [], body: normalized };
  }
  const afterClose = normalized.slice(endIdx + 4);
  if (afterClose.length > 0 && !afterClose.startsWith("\n")) {
    return { tags: [], body: normalized };
  }

  const yamlBlock = normalized.slice(4, endIdx);
  const body = afterClose.startsWith("\n") ? afterClose.slice(1) : afterClose;
  const lines = yamlBlock.split("\n");

  let title: string | undefined;
  let category: string | undefined;
  const tags: string[] = [];
  let inTagsList = false;

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (!line.trim() || line.trim().startsWith("#")) continue;

    if (inTagsList) {
      const itemMatch = /^\s*-\s+(.+)$/.exec(line);
      if (itemMatch) {
        const tag = normalizeTag(itemMatch[1]);
        if (tag && !tags.includes(tag) && tags.length < 32) tags.push(tag);
        continue;
      }
      if (!/^\s+/.test(line)) {
        inTagsList = false;
      }
    }

    const kv = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!kv) continue;
    const key = kv[1].toLowerCase();
    const val = kv[2].trim();

    if (key === "title" && val) {
      title = stripQuotes(val).slice(0, 200);
    } else if (key === "category" && val) {
      category = stripQuotes(val).slice(0, 80);
    } else if (key === "tags") {
      if (!val) {
        inTagsList = true;
      } else if (val.startsWith("[") && val.endsWith("]")) {
        const inner = val.slice(1, -1);
        for (const part of inner.split(",")) {
          const tag = normalizeTag(part);
          if (tag && !tags.includes(tag) && tags.length < 32) tags.push(tag);
        }
      } else {
        for (const part of val.split(",")) {
          const tag = normalizeTag(part);
          if (tag && !tags.includes(tag) && tags.length < 32) tags.push(tag);
        }
      }
    }
  }

  return { title, category, tags, body };
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  // Rough conservative estimate that works reasonably for mixed Thai/English text.
  return Math.max(1, Math.ceil(text.length / 3.2));
}

export function parseMarkdownDocument(relativePath: string, rawContent: string): ParsedMarkdown {
  const partial = rawContent.length > MAX_INDEX_CHARS;
  const boundedContent = partial ? rawContent.slice(0, MAX_INDEX_CHARS) : rawContent;
  const fm = parseFrontMatter(boundedContent);

  const headings: string[] = [];
  let firstH1: string | undefined;
  let inFence = false;

  for (const line of fm.body.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const h = /^(#{1,6})\s+(.+?)\s*#*$/.exec(trimmed);
    if (h) {
      const headingText = h[2].trim().slice(0, 160);
      if (headingText) {
        headings.push(headingText);
        if (h[1].length === 1 && !firstH1) firstH1 = headingText;
      }
    }
  }

  return {
    title: fm.title || firstH1 || defaultTitleFromPath(relativePath),
    category: fm.category || defaultCategoryFromPath(relativePath),
    tags: fm.tags,
    headings: headings.slice(0, 64),
    body: fm.body,
    partial,
  };
}

/**
 * Splits a parsed Markdown body into heading-aware chunks with bounded size
 * and overlap. Preserves section heading context and reports `partial: true`
 * if the document exceeds MAX_INDEX_CHARS or MAX_CHUNKS_PER_DOC.
 */
export async function chunkMarkdownDocument(
  relativePath: string,
  rawContent: string,
): Promise<{ parsed: ParsedMarkdown; chunks: MarkdownChunk[]; partial: boolean; totalTokens: number }> {
  const parsed = parseMarkdownDocument(relativePath, rawContent);
  const lines = parsed.body.split("\n");

  const sections: Array<{ heading: string; startLine: number; text: string }> = [];
  let currentHeading = parsed.title;
  let currentStart = 1;
  let buffer: string[] = [];
  let inFence = false;

  const flushSection = () => {
    const text = buffer.join("\n").trim();
    if (text) {
      sections.push({ heading: currentHeading, startLine: currentStart, text });
    }
    buffer = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      inFence = !inFence;
      buffer.push(line);
      continue;
    }
    if (!inFence) {
      const h = /^(#{1,6})\s+(.+?)\s*#*$/.exec(trimmed);
      if (h) {
        flushSection();
        currentHeading = h[2].trim().slice(0, 160) || parsed.title;
        currentStart = i + 1;
        buffer.push(line);
        continue;
      }
    }
    buffer.push(line);
  }
  flushSection();

  if (sections.length === 0) {
    sections.push({ heading: parsed.title, startLine: 1, text: parsed.title });
  }

  const chunks: MarkdownChunk[] = [];
  let partial = parsed.partial;
  let totalTokens = 0;

  for (const section of sections) {
    if (chunks.length >= MAX_CHUNKS_PER_DOC) {
      partial = true;
      break;
    }

    if (section.text.length <= TARGET_CHUNK_CHARS) {
      const textHash = (await sha256Base64Url(section.text)).slice(0, 24);
      const tokenCount = estimateTokens(section.text);
      totalTokens += tokenCount;
      chunks.push({
        ordinal: chunks.length,
        heading: section.heading,
        text: section.text,
        textHash,
        tokenCount,
        locator: `L${section.startLine}`,
      });
      continue;
    }

    // Split oversized section along paragraph or character boundaries with overlap.
    let offset = 0;
    let subIndex = 0;
    while (offset < section.text.length) {
      if (chunks.length >= MAX_CHUNKS_PER_DOC) {
        partial = true;
        break;
      }
      let end = Math.min(section.text.length, offset + TARGET_CHUNK_CHARS);
      if (end < section.text.length) {
        const paraBreak = section.text.lastIndexOf("\n\n", end);
        if (paraBreak > offset + TARGET_CHUNK_CHARS * 0.5) {
          end = paraBreak;
        } else {
          const lineBreak = section.text.lastIndexOf("\n", end);
          if (lineBreak > offset + TARGET_CHUNK_CHARS * 0.6) {
            end = lineBreak;
          }
        }
      }
      const slice = section.text.slice(offset, end).trim();
      if (slice) {
        const textHash = (await sha256Base64Url(slice)).slice(0, 24);
        const tokenCount = estimateTokens(slice);
        totalTokens += tokenCount;
        chunks.push({
          ordinal: chunks.length,
          heading: section.heading,
          text: slice,
          textHash,
          tokenCount,
          locator: `L${section.startLine}#${subIndex}`,
        });
        subIndex++;
      }
      if (end >= section.text.length) break;
      offset = Math.max(end - OVERLAP_CHARS, offset + 1);
    }
  }

  return { parsed, chunks, partial, totalTokens };
}
