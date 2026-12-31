/**
 * SARN — Provider-Agnostic Embedding Provider Adapter (M3)
 *
 * Primary adapter: 9Router Gateway (server-side approved HTTPS URL + Worker secret).
 * Alternative adapter: Cloudflare Workers AI (@cf/baai/bge-m3, 1024 dims).
 *
 * Security invariants:
 * - Agents NEVER supply arbitrary URLs, keys, or models per request.
 * - Redirects are disabled (redirect: "error") to prevent SSRF pivots.
 * - Output vectors are strictly validated for cardinality, finite numbers,
 *   expected dimensions, and Vectorize max dimension limit (1536).
 * - Connectivity tests use ONLY harmless synthetic inputs, never real Wiki text.
 */

import { nineRouterCfAccess, nineRouterKey, vercelAiGatewayKey } from "../security/embedding-credential";
import type { Env } from "../types";
import { CHUNKER_VERSION } from "./markdown";

export const MAX_VECTORIZE_DIMENSIONS = 1536;
export const VERCEL_AI_GATEWAY_BASE_URL = "https://ai-gateway.vercel.sh/v1";
const MAX_BATCH_TEXTS = 32;
const EMBED_TIMEOUT_MS = 15_000;

export type EmbeddingProviderKind = "9router" | "vercel_ai_gateway" | "workers_ai";

export interface EmbeddingProvider {
  readonly provider: EmbeddingProviderKind;
  readonly model: string;
  readonly dimensions: number;
  readonly metric: "cosine";
  readonly generation: string;
  embed(texts: string[], purpose: "document" | "query"): Promise<number[][]>;
}

export interface EmbeddingProfileRecord {
  profile_id: string;
  provider: EmbeddingProviderKind;
  base_url: string | null;
  credential_ref: string | null;
  model_id: string;
  upstream_identity: string | null;
  expected_dimensions: number;
  metric: "cosine";
  enabled: number;
  auto_index: number;
  daily_token_budget: number;
  updated_by: string;
  updated_at: number;
}

export function buildGenerationId(
  provider: string,
  model: string,
  dimensions: number,
  upstream?: string | null,
): string {
  const safe = (v: string) => v.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").slice(0, 48);
  const parts = [safe(provider), safe(model), `d${dimensions}`, CHUNKER_VERSION];
  if (upstream) parts.splice(1, 0, safe(upstream));
  return parts.join(":");
}

/**
 * Validates that a 9Router base URL is an approved HTTPS endpoint (or localhost
 * only in isolated local tests) with no embedded credentials or private IP literals.
 */
export function validateApprovedBaseUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.username || parsed.password) return null;
    if (parsed.search || parsed.hash) return null;
    const isHttps = parsed.protocol === "https:";
    const isLocalTest =
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost");
    if (!isHttps && !isLocalTest) return null;
    // Block link-local / metadata IP literals (e.g. 169.254.169.254).
    if (/^(?:169\.254\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|0\.)/.test(parsed.hostname)) {
      return null;
    }
    return parsed.toString().replace(/\/+$/, "");
  } catch {
    return null;
  }
}

function validateVectors(vectors: unknown, expectedCount: number, expectedDims: number): number[][] {
  if (!Array.isArray(vectors) || vectors.length !== expectedCount) {
    throw new Error("embedding_cardinality_mismatch");
  }
  if (expectedDims < 1 || expectedDims > MAX_VECTORIZE_DIMENSIONS) {
    throw new Error("embedding_dimensions_unsupported");
  }
  const out: number[][] = [];
  for (const vec of vectors) {
    if (!Array.isArray(vec) || vec.length !== expectedDims) {
      throw new Error("embedding_dimension_mismatch");
    }
    for (let i = 0; i < vec.length; i++) {
      const v = vec[i];
      if (typeof v !== "number" || !Number.isFinite(v)) {
        throw new Error("embedding_non_finite_value");
      }
    }
    out.push(vec as number[]);
  }
  return out;
}

export class NineRouterEmbeddingProvider implements EmbeddingProvider {
  readonly provider: "9router" | "vercel_ai_gateway";
  readonly metric = "cosine" as const;
  readonly generation: string;
  private readonly baseUrl: string;
  private readonly apiKey: string | undefined;
  private readonly cfAccessClientId: string | undefined;
  private readonly cfAccessClientSecret: string | undefined;
  private readonly modelsPath: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: {
    providerKind?: "9router" | "vercel_ai_gateway";
    baseUrl: string;
    apiKey?: string;
    cfAccessClientId?: string;
    cfAccessClientSecret?: string;
    model: string;
    dimensions: number;
    upstreamIdentity?: string | null;
    modelsPath?: string;
    fetchImpl?: typeof fetch;
  }) {
    const validated = validateApprovedBaseUrl(options.baseUrl);
    if (!validated) throw new Error("invalid_9router_base_url");
    if (options.dimensions < 1 || options.dimensions > MAX_VECTORIZE_DIMENSIONS) {
      throw new Error("unsupported_dimensions");
    }
    this.provider = options.providerKind ?? "9router";
    this.baseUrl = validated;
    this.apiKey = options.apiKey;
    this.cfAccessClientId = options.cfAccessClientId;
    this.cfAccessClientSecret = options.cfAccessClientSecret;
    this.model = options.model;
    this.dimensions = options.dimensions;
    this.modelsPath = options.modelsPath ?? "/models/embedding";
    this.generation = buildGenerationId(this.provider, options.model, options.dimensions, options.upstreamIdentity);
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
  }

  readonly model: string;
  readonly dimensions: number;

  private headers(): Record<string, string> {
    const h: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json",
    };
    if (this.apiKey) h.authorization = `Bearer ${this.apiKey}`;
    if (this.cfAccessClientId && this.cfAccessClientSecret) {
      h["CF-Access-Client-Id"] = this.cfAccessClientId;
      h["CF-Access-Client-Secret"] = this.cfAccessClientSecret;
    }
    return h;
  }

  async discoverModels(): Promise<Array<{ id: string; dimensions?: number; owned_by?: string }>> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), EMBED_TIMEOUT_MS);
    try {
      const res = await this.fetchImpl(`${this.baseUrl}${this.modelsPath}`, {
        method: "GET",
        headers: this.headers(),
        redirect: "manual",
        signal: controller.signal,
      });
      if (res.status >= 300 && res.status < 400) throw new Error("provider_redirect_blocked");
      if (!res.ok) {
        const ct = (res.headers.get("content-type") || "").toLowerCase();
        const cfMitigated = (res.headers.get("cf-mitigated") || "").toLowerCase();
        let source = "upstream";
        let upstreamCode = "";
        if (cfMitigated) {
          source = "cf_waf";
        } else if (ct.includes("application/json")) {
          source = "api";
          try {
            const errJson = (await res.json()) as {
              error?: { code?: unknown; type?: unknown } | string;
              code?: unknown;
            };
            const raw =
              typeof errJson?.error === "object" && errJson.error
                ? (errJson.error.code ?? errJson.error.type)
                : (errJson?.code ?? (typeof errJson?.error === "string" ? errJson.error : ""));
            if (typeof raw === "string") {
              upstreamCode = raw.replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 48);
            }
          } catch {
            // ignore unparseable JSON error body
          }
        } else if (ct.includes("text/html")) {
          const snippet = (await res.text().catch(() => "")).slice(0, 1500).toLowerCase();
          if (
            snippet.includes("cloudflare access") ||
            snippet.includes("access denied") ||
            snippet.includes("cf-access") ||
            snippet.includes("cloudflareaccess.com")
          ) {
            source = "cf_access";
          } else if (
            snippet.includes("cloudflare") ||
            snippet.includes("attention required") ||
            snippet.includes("you have been blocked") ||
            snippet.includes("ray id")
          ) {
            source = "cf_waf";
          } else {
            source = "html";
          }
        }
        console.warn(
          JSON.stringify({
            event: "ninerouter_http_error",
            status: res.status,
            source,
            content_type: ct.split(";")[0] || "unknown",
            cf_mitigated: cfMitigated || null,
            upstream_code: upstreamCode || null,
            cf_access_sent: Boolean(this.cfAccessClientId && this.cfAccessClientSecret),
            endpoint: "models",
          }),
        );
        const suffix = res.status === 403 && source !== "upstream" ? `_${source}` : "";
        throw new Error(`provider_http_${res.status}${suffix}`);
      }
      const json = (await res.json()) as { data?: Array<{ id?: unknown; dimensions?: unknown; owned_by?: unknown }> };
      if (!Array.isArray(json?.data)) throw new Error("invalid_model_list");
      return json.data
        .filter((m) => typeof m?.id === "string" && m.id.length > 0)
        .map((m) => ({
          id: String(m.id),
          ...(typeof m.dimensions === "number" ? { dimensions: m.dimensions } : {}),
          ...(typeof m.owned_by === "string" ? { owned_by: m.owned_by } : {}),
        }));
    } finally {
      clearTimeout(timer);
    }
  }

  async embed(texts: string[], _purpose: "document" | "query"): Promise<number[][]> {
    if (texts.length === 0) return [];
    if (texts.length > MAX_BATCH_TEXTS) throw new Error("batch_too_large");

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), EMBED_TIMEOUT_MS);
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/embeddings`, {
        method: "POST",
        headers: this.headers(),
        redirect: "manual",
        signal: controller.signal,
        body: JSON.stringify({
          model: this.model,
          input: texts,
          dimensions: this.dimensions,
          encoding_format: "float",
        }),
      });
      if (res.status >= 300 && res.status < 400) throw new Error("provider_redirect_blocked");
      if (!res.ok) {
        const ct = (res.headers.get("content-type") || "").toLowerCase();
        const cfMitigated = (res.headers.get("cf-mitigated") || "").toLowerCase();
        let source = "upstream";
        let upstreamCode = "";
        if (cfMitigated) {
          source = "cf_waf";
        } else if (ct.includes("application/json")) {
          source = "api";
          try {
            const errJson = (await res.json()) as {
              error?: { code?: unknown; type?: unknown } | string;
              code?: unknown;
            };
            const raw =
              typeof errJson?.error === "object" && errJson.error
                ? (errJson.error.code ?? errJson.error.type)
                : (errJson?.code ?? (typeof errJson?.error === "string" ? errJson.error : ""));
            if (typeof raw === "string") {
              upstreamCode = raw.replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 48);
            }
          } catch {
            // ignore unparseable JSON error body
          }
        } else if (ct.includes("text/html")) {
          const snippet = (await res.text().catch(() => "")).slice(0, 1500).toLowerCase();
          if (
            snippet.includes("cloudflare access") ||
            snippet.includes("access denied") ||
            snippet.includes("cf-access") ||
            snippet.includes("cloudflareaccess.com")
          ) {
            source = "cf_access";
          } else if (
            snippet.includes("cloudflare") ||
            snippet.includes("attention required") ||
            snippet.includes("you have been blocked") ||
            snippet.includes("ray id")
          ) {
            source = "cf_waf";
          } else {
            source = "html";
          }
        }
        console.warn(
          JSON.stringify({
            event: "ninerouter_http_error",
            status: res.status,
            source,
            content_type: ct.split(";")[0] || "unknown",
            cf_mitigated: cfMitigated || null,
            upstream_code: upstreamCode || null,
            cf_access_sent: Boolean(this.cfAccessClientId && this.cfAccessClientSecret),
            input_count: texts.length,
          }),
        );
        const suffix = res.status === 403 && source !== "upstream" ? `_${source}` : "";
        throw new Error(`provider_http_${res.status}${suffix}`);
      }
      const json = (await res.json()) as {
        data?: Array<{ index?: unknown; embedding?: unknown }>;
        model?: unknown;
      };
      if (!Array.isArray(json?.data)) throw new Error("invalid_embedding_response");

      // Order by data[].index to guard against out-of-order provider payloads.
      // Some OpenAI-compatible gateways omit `index` on single-input responses.
      const ordered: unknown[] = new Array(texts.length);
      const dataItems = json.data;
      for (const item of dataItems) {
        const idx =
          typeof item?.index === "number"
            ? item.index
            : texts.length === 1 && dataItems.length === 1
              ? 0
              : -1;
        if (idx < 0 || idx >= texts.length) {
          throw new Error("invalid_embedding_index");
        }
        ordered[idx] = item.embedding;
      }
      return validateVectors(ordered, texts.length, this.dimensions);
    } finally {
      clearTimeout(timer);
    }
  }
}

export class VercelAiGatewayEmbeddingProvider extends NineRouterEmbeddingProvider {
  constructor(options: {
    apiKey: string;
    model: string;
    dimensions: number;
    upstreamIdentity?: string | null;
    baseUrl?: string;
    fetchImpl?: typeof fetch;
  }) {
    super({
      providerKind: "vercel_ai_gateway",
      baseUrl: options.baseUrl ?? VERCEL_AI_GATEWAY_BASE_URL,
      apiKey: options.apiKey,
      model: options.model,
      dimensions: options.dimensions,
      upstreamIdentity: options.upstreamIdentity,
      modelsPath: "/models",
      fetchImpl: options.fetchImpl,
    });
  }
}

export class WorkersAiEmbeddingProvider implements EmbeddingProvider {
  readonly provider = "workers_ai" as const;
  readonly model: string;
  readonly dimensions: number;
  readonly metric = "cosine" as const;
  readonly generation: string;
  private readonly ai: NonNullable<Env["AI"]>;

  constructor(ai: NonNullable<Env["AI"]>, model = "@cf/baai/bge-m3", dimensions = 1024) {
    if (dimensions < 1 || dimensions > MAX_VECTORIZE_DIMENSIONS) {
      throw new Error("unsupported_dimensions");
    }
    this.ai = ai;
    this.model = model;
    this.dimensions = dimensions;
    this.generation = buildGenerationId("workers_ai", model, dimensions);
  }

  async embed(texts: string[], _purpose: "document" | "query"): Promise<number[][]> {
    if (texts.length === 0) return [];
    if (texts.length > MAX_BATCH_TEXTS) throw new Error("batch_too_large");
    const res = await this.ai.run(this.model, { text: texts });
    return validateVectors(res?.data, texts.length, this.dimensions);
  }
}

/**
 * Resolves the active server-side EmbeddingProvider from D1 profile or env vars.
 * Returns null if no embedding provider is configured/enabled.
 */
export async function resolveActiveEmbeddingProvider(
  env: Env,
  fetchImpl?: typeof fetch,
): Promise<EmbeddingProvider | null> {
  if (env.SEARCH_DB) {
    try {
      const profile = await env.SEARCH_DB.prepare(
        "SELECT * FROM embedding_profiles WHERE profile_id = 'default'",
      ).first<EmbeddingProfileRecord>();
      if (profile) {
        if (!profile.enabled) return null;
        if (profile.provider === "9router") {
          const approved = validateApprovedBaseUrl(env.NINEROUTER_BASE_URL ?? "");
          const stored = validateApprovedBaseUrl(profile.base_url ?? "");
          if (!approved?.startsWith("https:") || stored !== approved) return null;
          const apiKey = await nineRouterKey(env, approved);
          if (!apiKey) return null;
          const cfAccess = await nineRouterCfAccess(env, approved).catch(() => undefined);
          return new NineRouterEmbeddingProvider({
            baseUrl: approved,
            apiKey,
            cfAccessClientId: cfAccess?.clientId,
            cfAccessClientSecret: cfAccess?.clientSecret,
            model: profile.model_id,
            dimensions: profile.expected_dimensions,
            upstreamIdentity: profile.upstream_identity,
            fetchImpl,
          });
        }
        if (profile.provider === "vercel_ai_gateway") {
          const storeBaseUrl = validateApprovedBaseUrl(env.NINEROUTER_BASE_URL ?? "") ?? VERCEL_AI_GATEWAY_BASE_URL;
          const apiKey = await vercelAiGatewayKey(env, storeBaseUrl);
          if (!apiKey) return null;
          return new VercelAiGatewayEmbeddingProvider({
            apiKey,
            model: profile.model_id,
            dimensions: profile.expected_dimensions,
            upstreamIdentity: profile.upstream_identity,
            fetchImpl,
          });
        }
        if (profile.provider === "workers_ai" && env.AI) {
          return new WorkersAiEmbeddingProvider(env.AI, profile.model_id, profile.expected_dimensions);
        }
        return null;
      }
    } catch {
      return null;
    }
  }

  if (env.NINEROUTER_BASE_URL && env.NINEROUTER_EMBEDDING_MODEL) {
    const baseUrl = validateApprovedBaseUrl(env.NINEROUTER_BASE_URL);
    if (!baseUrl?.startsWith("https:")) return null;
    const apiKey = await nineRouterKey(env, baseUrl).catch(() => undefined);
    if (!apiKey && env.NINEROUTER_CREDENTIAL_MASTER) return null;
    return new NineRouterEmbeddingProvider({
      baseUrl,
      apiKey,
      model: env.NINEROUTER_EMBEDDING_MODEL,
      dimensions: 1024,
      fetchImpl,
    });
  }
  if (env.AI) {
    return new WorkersAiEmbeddingProvider(env.AI);
  }
  return null;
}

/**
 * Runs a harmless synthetic connectivity & consistency test against a 9Router
 * or Workers AI provider. NEVER sends real Wiki content or logs vectors/keys.
 */
export async function runSyntheticEmbeddingTest(provider: EmbeddingProvider): Promise<{
  ok: true;
  provider: string;
  model: string;
  dimensions: number;
  generation: string;
  latency_ms: number;
  consistency_cosine: number;
}> {
  const start = Date.now();
  const vectors = await provider.embed(
    ["SARN synthetic connection test", "SARN synthetic connection test"],
    "query",
  );
  const latencyMs = Math.max(0, Date.now() - start);
  const [a, b] = vectors;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  const cosine = denom > 0 ? Math.round((dot / denom) * 10000) / 10000 : 0;
  return {
    ok: true,
    provider: provider.provider,
    model: provider.model,
    dimensions: provider.dimensions,
    generation: provider.generation,
    latency_ms: latencyMs,
    consistency_cosine: cosine,
  };
}
