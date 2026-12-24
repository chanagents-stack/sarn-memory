import type { Env, SessionPayload } from "../types";
import { base32Decode, hmacSign, isValidTotpSecret } from "./crypto-totp";

// The pre-migration seed belongs to exactly one explicitly named account.
// A map, when supplied, replaces it entirely. Never fall back on malformed input.
export function accountTotp(env: Env, email: string): string | undefined {
  const owner = env.TOTP_ACCOUNT_EMAIL?.trim().toLowerCase();
  if (env.TOTP_SECRETS_JSON === undefined) {
    return owner && owner === email.toLowerCase() && isValidTotpSecret(env.TOTP_SECRET_BASE32)
      ? env.TOTP_SECRET_BASE32?.trim() : undefined;
  }
  try {
    const map = JSON.parse(env.TOTP_SECRETS_JSON);
    if (!map || Array.isArray(map) || typeof map !== "object") return;
    const accounts = new Map<string, string>();
    const seeds = new Set<string>();
    for (const [key, value] of Object.entries(map)) {
      const name = key.trim().toLowerCase();
      if (!name || accounts.has(name) || typeof value !== "string" || !isValidTotpSecret(value)) return;
      const seed = base32Decode(value)!.join(",");
      if (seeds.has(seed)) return;
      seeds.add(seed);
      accounts.set(name, value);
    }
    return accounts.get(email.toLowerCase());
  } catch { return; }
}

export async function factorId(secret: string, env: Env) {
  return hmacSign("factor:" + secret, env.SESSION_SECRET!);
}

type DB = NonNullable<Env["KEY_DB"]>;
function authDb(env: Env): DB {
  if (!env.KEY_DB) throw new Error("auth_store_unavailable");
  return env.KEY_DB;
}

// Preserve identity across step-up and existing 2FA sessions during migration.
export async function sessionId(session: SessionPayload, env: Env) {
  return session.sid || hmacSign(JSON.stringify(["session",session.sub,session.google_sub,session.iat,session.exp]),env.SESSION_SECRET!);
}

export async function revoked(session: SessionPayload, env: Env) {
  const db = authDb(env);
  return Boolean(await db.prepare("SELECT 1 AS revoked FROM revoked_sessions WHERE id=?")
    .bind(await sessionId(session,env)).first());
}

export async function revoke(session: SessionPayload, env: Env) {
  const db = authDb(env);
  const result = await db.prepare("INSERT OR IGNORE INTO revoked_sessions (id,expires_at) VALUES (?,?)")
    .bind(await sessionId(session,env),session.exp).run();
  await db.prepare("DELETE FROM revoked_sessions WHERE expires_at<=?").bind(Date.now()).run();
  return result.meta.changes === 1;
}

export const maxAttempts = 8;
const windowMs = 5 * 60 * 1000;

// Reserve an attempt before verification so simultaneous requests cannot
// each pass a separate read/check. D1 serializes the conditional upsert.
export async function reserveAttempt(env: Env, email: string, now: number) {
  const db = authDb(env);
  const account = await hmacSign("mfa:" + email, env.SESSION_SECRET!);
  const row = await db.prepare(`INSERT INTO auth_mfa(account,attempts,reset_at) VALUES (?,1,?)
    ON CONFLICT(account) DO UPDATE SET
      attempts=CASE WHEN reset_at<=? THEN 1 ELSE attempts+1 END,
      reset_at=CASE WHEN reset_at<=? THEN excluded.reset_at ELSE reset_at END
    WHERE reset_at<=? OR attempts<?
    RETURNING attempts`).bind(account,now+windowMs,now,now,now,maxAttempts).first<{attempts:number}>();
  if (row) return { account, attempts:row.attempts, retryAfter:0 };
  const limit = await db.prepare("SELECT reset_at FROM auth_mfa WHERE account=?").bind(account).first<{reset_at:number}>();
  return {account, attempts:maxAttempts, retryAfter:Math.max(1,Math.ceil(((limit?.reset_at ?? now)-now)/1000))};
}

export async function consumeStep(env: Env, account: string, step: number) {
  const db = authDb(env);
  const result = await db.prepare(`UPDATE auth_mfa SET attempts=0,reset_at=0,last_step=?
    WHERE account=? AND (last_step IS NULL OR last_step<?)`).bind(step,account,step).run();
  return result.meta.changes === 1;
}
