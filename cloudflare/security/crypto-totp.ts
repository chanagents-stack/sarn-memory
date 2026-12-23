/**
 * SARN — zero-dependency crypto helpers + RFC 6238 TOTP.
 *
 * Uses only Web Crypto and standard base32/base64url encoding so it runs
 * unchanged in Cloudflare Workers and Node-based tooling.
 */

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function fromBase64Url(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Constant-time comparison that also hides the length difference. */
export function timingSafeEqual(a: string, b: string): boolean {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  const max = Math.max(left.length, right.length);
  let diff = left.length ^ right.length;
  for (let i = 0; i < max; i++) diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  return diff === 0;
}

export async function hmacSign(value: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return toBase64Url(new Uint8Array(signature));
}

export async function signToken(payload: object, secret: string): Promise<string> {
  const body = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const signature = await hmacSign(body, secret);
  return `${body}.${signature}`;
}

type ExpiringToken = { exp: number };

export async function verifyToken<T extends ExpiringToken>(
  token: string,
  secret: string,
): Promise<T | null> {
  // Reject malformed or oversized cookies before allocation and HMAC work.
  if (token.length > 8192 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [body, signature] = parts;
  if (!body || !signature) return null;
  const expected = await hmacSign(body, secret);
  if (!timingSafeEqual(signature, expected)) return null;
  try {
    const payload = JSON.parse(new TextDecoder().decode(fromBase64Url(body))) as T;
    if (!payload || typeof payload !== "object") return null;
    if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp)) return null;
    if (payload.exp <= Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

export async function sha256Base64Url(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return toBase64Url(new Uint8Array(digest));
}

export function randomToken(bytes = 32): string {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  return toBase64Url(buffer);
}

/**
 * Decodes an RFC 4648 base32 string (spaces and dashes ignored, case-insensitive).
 * Returns null when the input contains invalid characters or yields no bytes.
 */
export function base32Decode(input: string): Uint8Array<ArrayBuffer> | null {
  const cleaned = input.trim().replace(/[\s-]/g, "").replace(/=+$/g, "").toUpperCase();
  if (!cleaned || !/^[A-Z2-7]+$/.test(cleaned)) return null;

  const out: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (let i = 0; i < cleaned.length; i++) {
    const index = BASE32_ALPHABET.indexOf(cleaned[i]);
    if (index === -1) return null;
    buffer = (buffer << 5) | index;
    bits += 5;
    while (bits >= 8) {
      bits -= 8;
      out.push((buffer >>> bits) & 0xff);
    }
    buffer &= bits === 0 ? 0 : (1 << bits) - 1;
  }
  return out.length > 0 ? new Uint8Array(out) : null;
}

/** A valid TOTP secret should decode to at least 80 bits (RFC 4226 recommends 160). */
export function isValidTotpSecret(secretBase32: string | undefined): boolean {
  if (!secretBase32) return false;
  const decoded = base32Decode(secretBase32);
  return Boolean(decoded && decoded.length >= 10);
}

function counterBytes(step: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(8);
  const view = new DataView(bytes.buffer);
  const high = Math.floor(step / 0x100000000);
  const low = step >>> 0;
  view.setUint32(0, high);
  view.setUint32(4, low);
  return bytes;
}

async function totpAtStep(
  secretBytes: Uint8Array,
  step: number,
  digits: number,
): Promise<string> {
  // Copy into a fresh ArrayBuffer-backed view for Web Crypto's BufferSource type.
  const keyBytes = new Uint8Array(secretBytes);
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, counterBytes(step)));
  const offset = mac[mac.length - 1] & 0x0f;
  const binary =
    ((mac[offset] & 0x7f) << 24) |
    ((mac[offset + 1] & 0xff) << 16) |
    ((mac[offset + 2] & 0xff) << 8) |
    (mac[offset + 3] & 0xff);
  const modulo = 10 ** digits;
  return String(binary % modulo).padStart(digits, "0");
}

export interface TotpOptions {
  /** Epoch milliseconds. */
  nowMs?: number;
  period?: number;
  digits?: number;
  /** Number of time steps accepted before/after the current step. Default 1. */
  window?: number;
}

export async function generateTotp(
  secretBase32: string,
  options: TotpOptions = {},
): Promise<string | null> {
  const secretBytes = base32Decode(secretBase32);
  if (!secretBytes) return null;
  const period = options.period ?? 30;
  const digits = options.digits ?? 6;
  const nowMs = options.nowMs ?? Date.now();
  const step = Math.floor(nowMs / 1000 / period);
  return totpAtStep(secretBytes, step, digits);
}

export interface TotpVerifyResult {
  valid: boolean;
  /** The matched 30-second step, used for replay protection. */
  step?: number;
  reason?: "invalid_code" | "invalid_secret" | "mismatch";
}

export async function verifyTotp(
  secretBase32: string,
  token: string | number,
  options: TotpOptions = {},
): Promise<TotpVerifyResult> {
  const period = options.period ?? 30;
  const digits = options.digits ?? 6;
  const window = options.window ?? 1;
  const nowMs = options.nowMs ?? Date.now();

  const secretBytes = base32Decode(secretBase32);
  if (!secretBytes) return { valid: false, reason: "invalid_secret" };

  const raw = typeof token === "number" ? String(token).padStart(digits, "0") : token.trim();
  const code = raw.replace(/\s+/g, "");
  if (!new RegExp(`^\\d{${digits}}$`).test(code)) {
    return { valid: false, reason: "invalid_code" };
  }

  const currentStep = Math.floor(nowMs / 1000 / period);
  for (let delta = -window; delta <= window; delta++) {
    const step = currentStep + delta;
    if (step < 0) continue;
    const candidate = await totpAtStep(secretBytes, step, digits);
    if (timingSafeEqual(code, candidate)) {
      return { valid: true, step };
    }
  }
  return { valid: false, reason: "mismatch" };
}
