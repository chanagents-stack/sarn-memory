/**
 * SARN — Admin Wiki Management Routes (Wave C / T4)
 *
 * Human L5/L6 session only. Reuses existing catalog, history, and trash
 * services without duplicating logic. No irreversible purge or raw folder
 * mutations are exposed here.
 */

import type { Env, SessionPayload } from "../types";
import { BodyTooLarge, readBoundedJson } from "../middleware/body";
import { isFeatureEnabled } from "../policy/access";
import { isHumanAdmin } from "../policy/rbac";
import { timingSafeEqual } from "../security/crypto-totp";
import { listDocuments } from "../services/catalog";
import { diffVersions, listHistory, readVersion, restoreVersion } from "../services/history";
import { mkdirFolder, moveDocument, renameDocument } from "../services/structure";
import { listTrash, restoreTrash, trashDocument } from "../services/trash";
import { consoleCsrfToken } from "./index-admin.routes";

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

export async function handleWikiAdmin(
  req: Request,
  env: Env,
  session: SessionPayload | null,
  url: URL,
): Promise<Response> {
  if (req.headers.has("Authorization") || !session) return reply({ error: "login_required" }, 401);
  const now = Date.now();
  if (!session.mfa_verified || !session.totp_at || session.totp_at > now) {
    return reply({ error: "reauthenticate" }, 401);
  }
  if (!env.SESSION_SECRET || !session.google_sub || !isHumanAdmin(env, session.sub)) {
    return reply({ error: "admin_required" }, 403);
  }

  const principal = {
    actor: session.sub,
    role: "human" as const,
    label: session.name?.trim() || session.sub.split("@")[0] || "admin",
  };

  if (req.method === "GET" || req.method === "HEAD") {
    if (url.pathname === "/api/admin/wiki/documents") {
      if (!isFeatureEnabled(env.SEARCH_CATALOG)) return reply({ error: "feature_disabled" }, 503);
      const prefix = url.searchParams.get("prefix") || undefined;
      const limit = Number(url.searchParams.get("limit") || 50);
      const cursor = url.searchParams.get("cursor") || undefined;
      const res = await listDocuments(env, principal, {
        prefix,
        limit: Number.isFinite(limit) ? Math.max(1, Math.min(100, Math.trunc(limit))) : 50,
        cursor,
      });
      if (!res.ok) return reply({ error: res.error, message: res.message }, res.status);
      return reply(res.data);
    }

    if (url.pathname === "/api/admin/wiki/history") {
      if (!isFeatureEnabled(env.HISTORY_TOOLS)) return reply({ error: "feature_disabled" }, 503);
      const path = url.searchParams.get("path") || "";
      if (!path) return reply({ error: "invalid_path" }, 400);
      const limit = Number(url.searchParams.get("limit") || 20);
      const cursor = url.searchParams.get("cursor") || undefined;
      const res = await listHistory(env, principal, {
        path,
        limit: Number.isFinite(limit) ? Math.max(1, Math.min(50, Math.trunc(limit))) : 20,
        cursor,
      });
      if (!res.ok) return reply({ error: res.error, message: res.message }, res.status);
      return reply(res.data);
    }

    if (url.pathname === "/api/admin/wiki/version") {
      if (!isFeatureEnabled(env.HISTORY_TOOLS)) return reply({ error: "feature_disabled" }, 503);
      const path = url.searchParams.get("path") || "";
      const versionId = url.searchParams.get("version_id") || "";
      if (!path || !versionId) return reply({ error: "invalid_version_query" }, 400);
      const res = await readVersion(env, principal, { path, version_id: versionId });
      if (!res.ok) return reply({ error: res.error, message: res.message }, res.status);
      return reply(res.data);
    }

    if (url.pathname === "/api/admin/wiki/diff") {
      if (!isFeatureEnabled(env.HISTORY_TOOLS)) return reply({ error: "feature_disabled" }, 503);
      const path = url.searchParams.get("path") || "";
      const fromVersion = url.searchParams.get("from_version") || "";
      const toVersion = url.searchParams.get("to_version") || "";
      if (!path || !fromVersion || !toVersion) return reply({ error: "invalid_diff_query" }, 400);
      const res = await diffVersions(env, principal, { path, from_version: fromVersion, to_version: toVersion });
      if (!res.ok) return reply({ error: res.error, message: res.message }, res.status);
      return reply(res.data);
    }

    if (url.pathname === "/api/admin/wiki/trash") {
      if (!isFeatureEnabled(env.TRASH_TOOLS)) return reply({ error: "feature_disabled" }, 503);
      const prefix = url.searchParams.get("prefix") || undefined;
      const limit = Number(url.searchParams.get("limit") || 20);
      const cursor = url.searchParams.get("cursor") || undefined;
      const res = await listTrash(env, principal, {
        prefix,
        limit: Number.isFinite(limit) ? Math.max(1, Math.min(50, Math.trunc(limit))) : 20,
        cursor,
      });
      if (!res.ok) return reply({ error: res.error, message: res.message }, res.status);
      return reply(res.data);
    }

    return reply({ error: "not_found" }, 404);
  }

  if (req.method !== "POST") return reply({ error: "method_not_allowed" }, 405, { allow: "GET, POST" });

  const csrf = await consoleCsrfToken(env, session);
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

  const dryRun = body.dry_run !== false;
  const writeUntil = Math.min(session.exp, session.totp_at + 900_000);
  if (!dryRun && now >= writeUntil) {
    return reply({ error: "step_up_required" }, 401);
  }

  if (url.pathname === "/api/admin/wiki/restore-version") {
    if (!isFeatureEnabled(env.HISTORY_TOOLS)) return reply({ error: "feature_disabled" }, 503);
    const res = await restoreVersion(env, principal, {
      path: typeof body.path === "string" ? body.path : "",
      version_id: typeof body.version_id === "string" ? body.version_id : "",
      if_match: typeof body.if_match === "string" ? body.if_match : "",
      dry_run: dryRun,
      approved_plan_id: typeof body.approved_plan_id === "string" ? body.approved_plan_id : undefined,
      channel: "web",
    });
    if (!res.ok) return reply({ error: res.error, message: res.message }, res.status);
    return reply(res.data);
  }

  if (url.pathname === "/api/admin/wiki/restore-trash") {
    if (!isFeatureEnabled(env.TRASH_TOOLS)) return reply({ error: "feature_disabled" }, 503);
    const res = await restoreTrash(env, principal, {
      trash_id: typeof body.trash_id === "string" ? body.trash_id : "",
      destination: typeof body.destination === "string" && body.destination.trim() ? body.destination.trim() : undefined,
      dry_run: dryRun,
      approved_plan_id: typeof body.approved_plan_id === "string" ? body.approved_plan_id : undefined,
      channel: "web",
    });
    if (!res.ok) return reply({ error: res.error, message: res.message }, res.status);
    return reply(res.data);
  }

  if (url.pathname === "/api/admin/wiki/trash-doc") {
    if (!isFeatureEnabled(env.TRASH_TOOLS)) return reply({ error: "feature_disabled" }, 503);
    const res = await trashDocument(env, principal, {
      path: typeof body.path === "string" ? body.path : "",
      if_match: typeof body.if_match === "string" ? body.if_match : "",
      reason: typeof body.reason === "string" ? body.reason.slice(0, 200) : undefined,
      dry_run: dryRun,
      approved_plan_id: typeof body.approved_plan_id === "string" ? body.approved_plan_id : undefined,
      channel: "web",
    });
    if (!res.ok) return reply({ error: res.error, message: res.message }, res.status);
    return reply(res.data);
  }

  if (url.pathname === "/api/admin/wiki/mkdir") {
    if (!isFeatureEnabled(env.STRUCTURE_TOOLS)) return reply({ error: "feature_disabled" }, 503);
    if (now >= writeUntil) return reply({ error: "step_up_required" }, 401);
    const res = await mkdirFolder(env, principal, {
      path: typeof body.path === "string" ? body.path : (typeof body.prefix === "string" ? body.prefix : ""),
    });
    if (!res.ok) return reply({ error: res.error, message: res.message }, res.status);
    return reply(res.data);
  }

  if (url.pathname === "/api/admin/wiki/rename-doc") {
    if (!isFeatureEnabled(env.STRUCTURE_TOOLS)) return reply({ error: "feature_disabled" }, 503);
    const res = await renameDocument(env, principal, {
      path: typeof body.path === "string" ? body.path : "",
      new_name: typeof body.new_name === "string" ? body.new_name : "",
      if_match: typeof body.if_match === "string" ? body.if_match : "",
      dry_run: dryRun,
      approved_plan_id: typeof body.approved_plan_id === "string" ? body.approved_plan_id : undefined,
    });
    if (!res.ok) return reply({ error: res.error, message: res.message }, res.status);
    return reply(res.data);
  }

  if (url.pathname === "/api/admin/wiki/move-doc") {
    if (!isFeatureEnabled(env.STRUCTURE_TOOLS)) return reply({ error: "feature_disabled" }, 503);
    const res = await moveDocument(env, principal, {
      path: typeof body.path === "string" ? body.path : (typeof body.from === "string" ? body.from : ""),
      destination: typeof body.destination === "string" ? body.destination : (typeof body.to === "string" ? body.to : ""),
      if_match: typeof body.if_match === "string" ? body.if_match : "",
      dry_run: dryRun,
      approved_plan_id: typeof body.approved_plan_id === "string" ? body.approved_plan_id : undefined,
      channel: "web",
    });
    if (!res.ok) return reply({ error: res.error, message: res.message }, res.status);
    return reply(res.data);
  }

  return reply({ error: "not_found" }, 404);
}
