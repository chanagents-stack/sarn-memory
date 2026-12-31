import type { Env } from "../types";

export interface NineRouterCfAccessToken {
  clientId: string;
  clientSecret: string;
}

interface SealedBundle {
  apiKey?: string;
  cfAccess?: NineRouterCfAccessToken;
  vercelApiKey?: string;
}

function encode(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function decode(value: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(value), character => character.charCodeAt(0));
}

async function importMaster(secret: string) {
  const bytes = decode(secret);
  if (bytes.length !== 32) throw new Error("credential_store_unavailable");
  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
}

function encryptionOptions(iv: Uint8Array<ArrayBuffer>, baseUrl: string, version: "v1" | "v2") {
  return {
    name: "AES-GCM",
    iv,
    additionalData: new TextEncoder().encode(`sarn:9router:${version}:${baseUrl}`),
  };
}

async function readNineRouterBundle(env: Env, baseUrl: string): Promise<SealedBundle | null> {
  if (!env.NINEROUTER_CREDENTIAL_MASTER) return null;
  if (!env.SEARCH_DB) throw new Error("credential_store_unavailable");
  const row = await env.SEARCH_DB.prepare(
    "SELECT sealed FROM embedding_credentials WHERE provider='9router'",
  ).first<{ sealed: string }>();
  if (!row) return null;
  const [version, nonce, sealed, extra] = row.sealed.split(".");
  if ((version !== "v1" && version !== "v2") || !nonce || !sealed || extra !== undefined) {
    throw new Error("credential_store_unavailable");
  }
  const master = await importMaster(env.NINEROUTER_CREDENTIAL_MASTER);
  const result = await crypto.subtle.decrypt(
    encryptionOptions(decode(nonce), baseUrl, version),
    master,
    decode(sealed),
  );
  const text = new TextDecoder("utf-8", { fatal: true }).decode(result);
  if (version === "v1") {
    return { apiKey: text };
  }
  const parsed = JSON.parse(text) as {
    apiKey?: unknown;
    cfAccess?: { clientId?: unknown; clientSecret?: unknown } | null;
    vercelApiKey?: unknown;
  };
  const bundle: SealedBundle = {};
  if (typeof parsed.apiKey === "string" && parsed.apiKey.length > 0) {
    bundle.apiKey = parsed.apiKey;
  }
  if (typeof parsed.vercelApiKey === "string" && parsed.vercelApiKey.length > 0) {
    bundle.vercelApiKey = parsed.vercelApiKey;
  }
  if (
    parsed.cfAccess &&
    typeof parsed.cfAccess.clientId === "string" &&
    typeof parsed.cfAccess.clientSecret === "string" &&
    parsed.cfAccess.clientId.length > 0 &&
    parsed.cfAccess.clientSecret.length > 0
  ) {
    bundle.cfAccess = {
      clientId: parsed.cfAccess.clientId,
      clientSecret: parsed.cfAccess.clientSecret,
    };
  }
  return bundle;
}

async function writeNineRouterBundle(env: Env, baseUrl: string, bundle: SealedBundle) {
  if (!env.SEARCH_DB || !env.NINEROUTER_CREDENTIAL_MASTER) {
    throw new Error("credential_store_unavailable");
  }
  if (!bundle.apiKey && !bundle.cfAccess && !bundle.vercelApiKey) {
    await env.SEARCH_DB.prepare("DELETE FROM embedding_credentials WHERE provider='9router'").run();
    return;
  }
  const master = await importMaster(env.NINEROUTER_CREDENTIAL_MASTER);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    encryptionOptions(iv, baseUrl, "v2"),
    master,
    new TextEncoder().encode(JSON.stringify(bundle)),
  );
  const sealed = "v2." + encode(iv) + "." + encode(new Uint8Array(encrypted));
  await env.SEARCH_DB.prepare(
    "INSERT INTO embedding_credentials (provider,sealed,updated_at) VALUES ('9router',?,?) " +
      "ON CONFLICT(provider) DO UPDATE SET sealed=excluded.sealed, updated_at=excluded.updated_at",
  )
    .bind(sealed, Date.now())
    .run();
}

export async function saveNineRouterKey(env: Env, baseUrl: string, value: string) {
  const existing = (await readNineRouterBundle(env, baseUrl).catch(() => null)) ?? {};
  await writeNineRouterBundle(env, baseUrl, {
    ...existing,
    apiKey: value,
  });
}

export async function nineRouterKey(env: Env, baseUrl: string): Promise<string | undefined> {
  // Installations without the encrypted store may still use the existing binding.
  if (!env.NINEROUTER_CREDENTIAL_MASTER) return env.NINEROUTER_EMBEDDING_KEY;
  const bundle = await readNineRouterBundle(env, baseUrl);
  return bundle?.apiKey ?? env.NINEROUTER_EMBEDDING_KEY;
}

export async function saveNineRouterCfAccess(
  env: Env,
  baseUrl: string,
  token: NineRouterCfAccessToken,
) {
  const existing = (await readNineRouterBundle(env, baseUrl).catch(() => null)) ?? {};
  await writeNineRouterBundle(env, baseUrl, {
    ...existing,
    cfAccess: { clientId: token.clientId, clientSecret: token.clientSecret },
  });
}

export async function clearNineRouterCfAccess(env: Env, baseUrl?: string) {
  if (!env.SEARCH_DB) throw new Error("credential_store_unavailable");
  if (!baseUrl || !env.NINEROUTER_CREDENTIAL_MASTER) return;
  const existing = await readNineRouterBundle(env, baseUrl).catch(() => null);
  if (!existing) return;
  const next: SealedBundle = {};
  if (existing.apiKey) next.apiKey = existing.apiKey;
  if (existing.vercelApiKey) next.vercelApiKey = existing.vercelApiKey;
  await writeNineRouterBundle(env, baseUrl, next);
}

export async function saveVercelAiGatewayKey(env: Env, baseUrl: string, value: string) {
  const existing = (await readNineRouterBundle(env, baseUrl).catch(() => null)) ?? {};
  await writeNineRouterBundle(env, baseUrl, {
    ...existing,
    vercelApiKey: value,
  });
}

export async function clearVercelAiGatewayKey(env: Env, baseUrl?: string) {
  if (!env.SEARCH_DB) throw new Error("credential_store_unavailable");
  if (!baseUrl || !env.NINEROUTER_CREDENTIAL_MASTER) return;
  const existing = await readNineRouterBundle(env, baseUrl).catch(() => null);
  if (!existing) return;
  const next: SealedBundle = {};
  if (existing.apiKey) next.apiKey = existing.apiKey;
  if (existing.cfAccess) next.cfAccess = existing.cfAccess;
  await writeNineRouterBundle(env, baseUrl, next);
}

export async function vercelAiGatewayKey(env: Env, baseUrl: string): Promise<string | undefined> {
  if (!env.NINEROUTER_CREDENTIAL_MASTER) return env.VERCEL_AI_GATEWAY_API_KEY;
  const bundle = await readNineRouterBundle(env, baseUrl);
  return bundle?.vercelApiKey ?? env.VERCEL_AI_GATEWAY_API_KEY;
}

export async function nineRouterCfAccess(
  env: Env,
  baseUrl: string,
): Promise<NineRouterCfAccessToken | undefined> {
  const fromEnv =
    env.NINEROUTER_CF_ACCESS_CLIENT_ID && env.NINEROUTER_CF_ACCESS_CLIENT_SECRET
      ? { clientId: env.NINEROUTER_CF_ACCESS_CLIENT_ID, clientSecret: env.NINEROUTER_CF_ACCESS_CLIENT_SECRET }
      : undefined;
  if (!env.NINEROUTER_CREDENTIAL_MASTER) return fromEnv;
  const bundle = await readNineRouterBundle(env, baseUrl);
  return bundle?.cfAccess ?? fromEnv;
}
