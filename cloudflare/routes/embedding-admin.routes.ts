/**
 * SARN — Admin Routes for Embedding Provider Profiles & Synthetic Connection Test (M3)
 *
 * Protected by verified human admin session (L5/L6) + fresh TOTP step-up +
 * same-origin + HMAC CSRF token. Never stores or exposes plaintext provider keys.
 */

import type { Env, SessionPayload } from "../types";
import { BodyTooLarge, readBoundedJson } from "../middleware/body";
import { hmacSign, timingSafeEqual } from "../security/crypto-totp";
import {
  clearNineRouterCfAccess,
  nineRouterCfAccess,
  nineRouterKey,
  saveNineRouterCfAccess,
  saveNineRouterKey,
} from "../security/embedding-credential";
import { isHumanAdmin } from "../policy/rbac";
import {
  MAX_VECTORIZE_DIMENSIONS,
  NineRouterEmbeddingProvider,
  WorkersAiEmbeddingProvider,
  buildGenerationId,
  runSyntheticEmbeddingTest,
  validateApprovedBaseUrl,
  type EmbeddingProfileRecord,
} from "../services/embedding";

function reply(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      "cross-origin-resource-policy": "same-origin",
    },
  });
}

export async function handleEmbeddingAdmin(
  req: Request,
  env: Env,
  session: SessionPayload | null,
  pathname: string,
): Promise<Response> {
  if (req.headers.has("Authorization") || !session) return reply({ error: "login_required" }, 401);
  if (!env.SESSION_SECRET || !session.google_sub || !isHumanAdmin(env, session.sub)) {
    return reply({ error: "admin_required" }, 403);
  }
  const now = Date.now();
  if (!session.mfa_verified || !session.totp_at || session.totp_at > now) {
    return reply({ error: "reauthenticate" }, 401);
  }
  const writeUntil = Math.min(session.exp, session.totp_at + 900_000);
  if (req.method === "POST" && now >= writeUntil) {
    return reply({ error: "step_up_required" }, 401);
  }
  const searchDb = env.SEARCH_DB;
  if (!searchDb) return reply({ error: "search_db_not_bound" }, 503);

  const approvedBaseUrl = validateApprovedBaseUrl(env.NINEROUTER_BASE_URL ?? "");
  const csrf = await hmacSign(`embedding:${session.sub}:${session.totp_at}`, env.SESSION_SECRET);

  if (pathname === "/api/admin/embedding/profile" && req.method === "GET") {
    const profile = await searchDb.prepare(
      "SELECT * FROM embedding_profiles WHERE profile_id = 'default'",
    ).first<EmbeddingProfileRecord>();
    let credentialConfigured = false;
    let cfAccessConfigured = false;
    let credentialError = false;
    try {
      credentialConfigured = Boolean(approvedBaseUrl && await nineRouterKey(env, approvedBaseUrl));
      cfAccessConfigured = Boolean(approvedBaseUrl && await nineRouterCfAccess(env, approvedBaseUrl));
    } catch {
      credentialError = true;
    }
    return reply({
      credential_store_ready: Boolean(env.NINEROUTER_CREDENTIAL_MASTER && approvedBaseUrl?.startsWith("https:")),
      credential_error: credentialError,
      profile: profile
        ? {
            ...profile,
            enabled: Boolean(profile.enabled),
            auto_index: Boolean(profile.auto_index),
            credential_configured: credentialConfigured,
            cf_access_configured: cfAccessConfigured,
            generation: buildGenerationId(
              profile.provider,
              profile.model_id,
              profile.expected_dimensions,
              profile.upstream_identity,
            ),
          }
        : null,
      credential_configured: credentialConfigured,
      cf_access_configured: cfAccessConfigured,
      approved_base_url: approvedBaseUrl,
      workers_ai_bound: Boolean(env.AI),
      vectorize_bound: Boolean(env.WIKI_VECTORIZE),
      csrf,
      writeUntil,
    });
  }

  if (req.method !== "POST") return reply({ error: "method_not_allowed" }, 405);
  if (
    req.headers.get("Origin") !== new URL(req.url).origin ||
    !timingSafeEqual(req.headers.get("X-Sarn-CSRF") || "", csrf) ||
    req.headers.get("Content-Type")?.split(";")[0] !== "application/json"
  ) {
    return reply({ error: "origin_forbidden" }, 403);
  }

  let body: Record<string, unknown>;
  try {
    const parsed = await readBoundedJson(req, 8192);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return reply({ error: "invalid_body" }, 400);
    }
    body = parsed as Record<string, unknown>;
  } catch (err) {
    if (err instanceof BodyTooLarge) return reply({ error: "body_too_large" }, 413);
    return reply({ error: "invalid_json" }, 400);
  }

  if (pathname === "/api/admin/embedding/credential") {
    if (!approvedBaseUrl?.startsWith("https:") || !env.NINEROUTER_CREDENTIAL_MASTER) {
      return reply({ error: "credential_store_unavailable" }, 503);
    }
    const allowedFields = new Set([
      "api_key",
      "cf_access_client_id",
      "cf_access_client_secret",
      "clear_cf_access",
    ]);
    const keys = Object.keys(body);
    if (keys.length === 0 || keys.some((k) => !allowedFields.has(k))) {
      return reply({ error: "invalid_credential_input" }, 400);
    }
    const hasApiKey = body.api_key !== undefined;
    const hasCfId = body.cf_access_client_id !== undefined;
    const hasCfSecret = body.cf_access_client_secret !== undefined;
    const clearCf = body.clear_cf_access === true;

    if (hasApiKey && (typeof body.api_key !== "string" || !/^[!-~]{1,4096}$/.test(body.api_key))) {
      return reply({ error: "invalid_credential_input" }, 400);
    }
    if (hasCfId !== hasCfSecret) {
      return reply({ error: "invalid_cf_access_input" }, 400);
    }
    if (
      hasCfId &&
      (typeof body.cf_access_client_id !== "string" ||
        typeof body.cf_access_client_secret !== "string" ||
        !/^[!-~]{1,512}$/.test(body.cf_access_client_id) ||
        !/^[!-~]{1,4096}$/.test(body.cf_access_client_secret))
    ) {
      return reply({ error: "invalid_cf_access_input" }, 400);
    }
    if (!hasApiKey && !hasCfId && !clearCf) {
      return reply({ error: "invalid_credential_input" }, 400);
    }
    try {
      if (hasApiKey) {
        await saveNineRouterKey(env, approvedBaseUrl, String(body.api_key));
      }
      if (clearCf) {
        await clearNineRouterCfAccess(env);
      } else if (hasCfId) {
        await saveNineRouterCfAccess(env, approvedBaseUrl, {
          clientId: String(body.cf_access_client_id),
          clientSecret: String(body.cf_access_client_secret),
        });
      }
      return reply({ ok: true });
    } catch {
      return reply({ error: "credential_store_unavailable" }, 503);
    }
  }

  if (pathname === "/api/admin/embedding/profile") {
    if (Object.keys(body).some(field => ![
      "provider", "base_url", "model_id", "upstream_identity", "expected_dimensions",
      "enabled", "auto_index", "daily_token_budget",
    ].includes(field))) return reply({ error: "invalid_profile_fields" }, 400);
    const provider = body.provider === "workers_ai" ? "workers_ai" : body.provider === "9router" ? "9router" : null;
    if (!provider) return reply({ error: "invalid_provider" }, 400);

    let baseUrl: string | null = null;
    if (provider === "9router") {
      if (typeof body.base_url !== "string") return reply({ error: "invalid_base_url" }, 400);
      const suppliedUrl = validateApprovedBaseUrl(body.base_url);
      // Accept the provider's callable endpoint as well as the approved base.
      // Store only the base because the adapter appends /embeddings.
      baseUrl = suppliedUrl === approvedBaseUrl + "/embeddings" ? approvedBaseUrl : suppliedUrl;
      if (!approvedBaseUrl || !approvedBaseUrl.startsWith("https:") || baseUrl !== approvedBaseUrl) {
        return reply({ error: "base_url_not_approved" }, 400);
      }
      if (body.enabled === true && !await nineRouterKey(env, baseUrl!)) {
        return reply({ error: "credential_missing" }, 400);
      }
    }

    const modelId = typeof body.model_id === "string" ? body.model_id.trim().slice(0, 120) : "";
    if (!modelId) return reply({ error: "invalid_model_id" }, 400);

    const expectedDims = Number(body.expected_dimensions);
    if (!Number.isInteger(expectedDims) || expectedDims < 1 || expectedDims > MAX_VECTORIZE_DIMENSIONS) {
      return reply({ error: "invalid_dimensions" }, 400);
    }

    const upstream =
      typeof body.upstream_identity === "string" ? body.upstream_identity.trim().slice(0, 120) : null;
    if (provider === "workers_ai" && body.enabled === true && !env.AI) {
      return reply({ error: "workers_ai_not_bound" }, 503);
    }
    const enabled = body.enabled === true ? 1 : 0;
    const previous = await searchDb.prepare(
      "SELECT auto_index, daily_token_budget FROM embedding_profiles WHERE profile_id = 'default'",
    ).first<Pick<EmbeddingProfileRecord, "auto_index" | "daily_token_budget">>();
    const autoIndex = typeof body.auto_index === "boolean" ? Number(body.auto_index) : previous?.auto_index ?? 0;
    const dailyBudget =
      typeof body.daily_token_budget === "number" &&
      Number.isInteger(body.daily_token_budget) &&
      body.daily_token_budget >= 1000 &&
      body.daily_token_budget <= 100_000_000
        ? body.daily_token_budget
        : previous?.daily_token_budget ?? 500_000;

    await searchDb.prepare(
      `INSERT INTO embedding_profiles(
         profile_id, provider, base_url, credential_ref, model_id, upstream_identity,
         expected_dimensions, metric, enabled, auto_index, daily_token_budget, updated_by, updated_at
       ) VALUES ('default', ?, ?, ?, ?, ?, ?, 'cosine', ?, ?, ?, ?, ?)
       ON CONFLICT(profile_id) DO UPDATE SET
         provider = excluded.provider,
         base_url = excluded.base_url,
         credential_ref = excluded.credential_ref,
         model_id = excluded.model_id,
         upstream_identity = excluded.upstream_identity,
         expected_dimensions = excluded.expected_dimensions,
         enabled = excluded.enabled,
         auto_index = excluded.auto_index,
         daily_token_budget = excluded.daily_token_budget,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at`,
    )
      .bind(
        provider,
        baseUrl,
        provider === "9router" ? "NINEROUTER_EMBEDDING_KEY" : null,
        modelId,
        upstream,
        expectedDims,
        enabled,
        autoIndex,
        dailyBudget,
        session.sub,
        now,
      )
      .run();

    const generation = buildGenerationId(provider, modelId, expectedDims, upstream);
    return reply({ ok: true, profile_id: "default", generation });
  }

  if (pathname === "/api/admin/embedding/test") {
    const profile = await searchDb.prepare(
      "SELECT * FROM embedding_profiles WHERE profile_id = 'default'",
    ).first<EmbeddingProfileRecord>();
    if (!profile) return reply({ error: "profile_not_configured" }, 404);

    try {
      if (profile.provider === "9router") {
        const baseUrl = validateApprovedBaseUrl(profile.base_url ?? "");
        if (!approvedBaseUrl?.startsWith("https:") || baseUrl !== approvedBaseUrl) {
          return reply({ error: "base_url_not_approved" }, 400);
        }
        const apiKey = await nineRouterKey(env, baseUrl);
        if (!apiKey) return reply({ error: "credential_missing" }, 400);
        const cfAccess = await nineRouterCfAccess(env, baseUrl).catch(() => undefined);
        const adapter = new NineRouterEmbeddingProvider({
          baseUrl,
          apiKey,
          cfAccessClientId: cfAccess?.clientId,
          cfAccessClientSecret: cfAccess?.clientSecret,
          model: profile.model_id,
          dimensions: profile.expected_dimensions,
          upstreamIdentity: profile.upstream_identity,
        });
        const models = await adapter.discoverModels().catch(() => null);
        const result = await runSyntheticEmbeddingTest(adapter);
        return reply({ ...result, discovered_models: models });
      }
      if (!env.AI) return reply({ error: "workers_ai_not_bound" }, 503);
      const adapter = new WorkersAiEmbeddingProvider(env.AI, profile.model_id, profile.expected_dimensions);
      return reply(await runSyntheticEmbeddingTest(adapter));
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        return reply({ ok: false, error: "provider_timeout" }, 502);
      }
      if (err instanceof SyntaxError) {
        return reply({ ok: false, error: "invalid_embedding_response" }, 502);
      }
      const code = err instanceof Error ? err.message : "";
      if (/redirect/i.test(code)) {
        return reply({ ok: false, error: "provider_redirect_blocked" }, 502);
      }
      const known = /^(?:provider_http_[1-5][0-9]{2}|invalid_embedding_response|invalid_embedding_index|invalid_model_list|embedding_dimension_mismatch|embedding_cardinality_mismatch|embedding_non_finite_value|embedding_dimensions_unsupported)$/.test(code);
      if (known) return reply({ ok: false, error: code }, 502);
      if (err instanceof TypeError) {
        return reply({ ok: false, error: "provider_unreachable" }, 502);
      }
      return reply({ ok: false, error: "provider_test_failed" }, 502);
    }
  }

  return reply({ error: "not_found" }, 404);
}
