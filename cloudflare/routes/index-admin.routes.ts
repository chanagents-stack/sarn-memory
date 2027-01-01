/**
 * SARN — Admin Manual Index Routes (Wave B / T3)
 *
 * Human L5/L6 session only (rejects Bearer credentials). All POST mutations
 * require same-origin + HMAC CSRF; execute/cancel/resume require fresh MFA
 * step-up (`writeUntil`); `vector_rebuild` requires L6 Owner (`isHumanOwner`).
 */

import type { Env, SessionPayload } from "../types";
import { BodyTooLarge, readBoundedJson } from "../middleware/body";
import { hmacSign, timingSafeEqual } from "../security/crypto-totp";
import { isHumanAdmin, isHumanOwner } from "../policy/rbac";
import {
  cancelAdminIndexJob,
  executeAdminIndexJob,
  listAdminIndexJobEvents,
  previewAdminIndexJob,
  resumeAdminIndexJob,
  stepIndexJobs,
} from "../services/jobs";

function reply(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      "cross-origin-resource-policy": "same-origin",
      ...extra,
    },
  });
}

export async function consoleCsrfToken(env: Env, session: SessionPayload): Promise<string> {
  return hmacSign(`console:${session.sub}:${session.totp_at}`, env.SESSION_SECRET || "");
}

export async function handleIndexAdmin(
  req: Request,
  env: Env,
  session: SessionPayload | null,
  url: URL,
  ctx?: { waitUntil(p: Promise<unknown>): void },
): Promise<Response> {
  if (req.headers.has("Authorization") || !session) return reply({ error: "login_required" }, 401);
  const now = Date.now();
  if (!session.mfa_verified || !session.totp_at || session.totp_at > now) {
    return reply({ error: "reauthenticate" }, 401);
  }
  if (!env.SESSION_SECRET || !session.google_sub || !isHumanAdmin(env, session.sub)) {
    return reply({ error: "admin_required" }, 403);
  }

  // GET /api/admin/index/events?job_id=...&cursor=...
  if (url.pathname === "/api/admin/index/events") {
    if (req.method !== "GET" && req.method !== "HEAD") {
      return reply({ error: "method_not_allowed" }, 405, { allow: "GET" });
    }
    const jobId = url.searchParams.get("job_id") || "";
    if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(jobId)) return reply({ error: "invalid_job_id" }, 400);
    const rawCursor = url.searchParams.get("cursor");
    const cursor = rawCursor ? Number(rawCursor) : null;
    if (rawCursor && (!Number.isInteger(cursor) || (cursor as number) < 1)) {
      return reply({ error: "invalid_cursor" }, 400);
    }
    const res = await listAdminIndexJobEvents(env, jobId, cursor, 20);
    if (!res.ok) return reply({ error: res.error }, res.status);
    return reply(res.data);
  }

  if (req.method !== "POST") return reply({ error: "method_not_allowed" }, 405, { allow: "POST" });

  const csrf = await consoleCsrfToken(env, session);
  if (
    req.headers.get("Origin") !== new URL(req.url).origin ||
    !timingSafeEqual(req.headers.get("X-Sarn-CSRF") || "", csrf) ||
    req.headers.get("Content-Type")?.split(";")[0] !== "application/json"
  ) {
    return reply({ error: "origin_forbidden" }, 403);
  }

  const writeUntil = Math.min(session.exp, session.totp_at + 900_000);
  const needsFreshMfa = url.pathname !== "/api/admin/index/preview";
  if (needsFreshMfa && now >= writeUntil) {
    return reply({ error: "step_up_required" }, 401);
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

  const principal = { actor: session.sub, role: "human" as const };

  if (url.pathname === "/api/admin/index/preview") {
    const op = typeof body.operation === "string" ? body.operation : "";
    if (op === "vector_rebuild" && !isHumanOwner(env, session.sub)) {
      return reply({ error: "owner_required" }, 403);
    }
    const res = await previewAdminIndexJob(env, principal, {
      operation: op,
      prefix: typeof body.prefix === "string" ? body.prefix : undefined,
      max_documents: typeof body.max_documents === "number" ? body.max_documents : undefined,
      max_input_tokens: typeof body.max_input_tokens === "number" ? body.max_input_tokens : undefined,
      generation: typeof body.generation === "string" ? body.generation : undefined,
    });
    if (!res.ok) return reply({ error: res.error, message: res.message }, res.status);
    return reply(res.data);
  }

  if (url.pathname === "/api/admin/index/execute") {
    const res = await executeAdminIndexJob(env, principal, {
      approved_plan_id: typeof body.approved_plan_id === "string" ? body.approved_plan_id : "",
      idempotency_key: typeof body.idempotency_key === "string" ? body.idempotency_key : "",
    });
    if (!res.ok) return reply({ error: res.error, message: res.message }, res.status);
    const jobId = typeof res.data.job_id === "string" ? res.data.job_id : null;
    if (jobId && res.data.status === "queued" && !res.data.idempotent_replay && ctx) {
      ctx.waitUntil(stepIndexJobs(env, { jobId, maxItems: 5 }).catch(() => {}));
    }
    return reply(res.data);
  }

  if (url.pathname === "/api/admin/index/cancel") {
    const jobId = typeof body.job_id === "string" ? body.job_id : "";
    if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(jobId)) return reply({ error: "invalid_job_id" }, 400);
    const res = await cancelAdminIndexJob(env, principal, jobId);
    if (!res.ok) return reply({ error: res.error, message: res.message }, res.status);
    return reply(res.data);
  }

  if (url.pathname === "/api/admin/index/resume") {
    const jobId = typeof body.job_id === "string" ? body.job_id : "";
    if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(jobId)) return reply({ error: "invalid_job_id" }, 400);
    const res = await resumeAdminIndexJob(env, principal, jobId);
    if (!res.ok) return reply({ error: res.error, message: res.message }, res.status);
    if (ctx) {
      ctx.waitUntil(stepIndexJobs(env, { jobId, maxItems: 5 }).catch(() => {}));
    }
    return reply(res.data);
  }

  if (url.pathname === "/api/admin/index/auto-policy") {
    if (!isHumanOwner(env, session.sub)) return reply({ error: "owner_required" }, 403);
    if (!env.SEARCH_DB) return reply({ error: "search_db_not_bound" }, 503);
    const profile = await env.SEARCH_DB.prepare(
      "SELECT profile_id, auto_index, daily_token_budget FROM embedding_profiles WHERE profile_id = 'default'",
    ).first<{ profile_id: string; auto_index: number; daily_token_budget: number }>();
    if (!profile) return reply({ error: "profile_not_configured" }, 404);

    const nextAuto = typeof body.auto_index === "boolean" ? (body.auto_index ? 1 : 0) : profile.auto_index;
    const rawBudget = body.daily_token_budget;
    let nextBudget = profile.daily_token_budget;
    if (rawBudget !== undefined) {
      if (typeof rawBudget !== "number" || !Number.isInteger(rawBudget) || rawBudget < 1000 || rawBudget > 100_000_000) {
        return reply({ error: "invalid_daily_token_budget" }, 400);
      }
      nextBudget = rawBudget;
    }

    await env.SEARCH_DB.prepare(
      "UPDATE embedding_profiles SET auto_index = ?, daily_token_budget = ?, updated_by = ?, updated_at = ? WHERE profile_id = 'default'",
    )
      .bind(nextAuto, nextBudget, session.sub, now)
      .run();
    return reply({ ok: true, auto_index: Boolean(nextAuto), daily_token_budget: nextBudget });
  }

  return reply({ error: "not_found" }, 404);
}
