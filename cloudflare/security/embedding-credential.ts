import type { Env } from "../types";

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

function encryptionOptions(iv: Uint8Array<ArrayBuffer>, baseUrl: string) {
  return { name: "AES-GCM", iv, additionalData: new TextEncoder().encode("sarn:9router:v1:" + baseUrl) };
}

export async function saveNineRouterKey(env: Env, baseUrl: string, value: string) {
  if (!env.SEARCH_DB || !env.NINEROUTER_CREDENTIAL_MASTER) throw new Error("credential_store_unavailable");
  const master = await importMaster(env.NINEROUTER_CREDENTIAL_MASTER);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(encryptionOptions(iv, baseUrl), master, new TextEncoder().encode(value));
  const sealed = "v1." + encode(iv) + "." + encode(new Uint8Array(encrypted));
  await env.SEARCH_DB.prepare(
    "INSERT INTO embedding_credentials (provider,sealed,updated_at) VALUES ('9router',?,?) " +
    "ON CONFLICT(provider) DO UPDATE SET sealed=excluded.sealed, updated_at=excluded.updated_at",
  ).bind(sealed, Date.now()).run();
}

export async function nineRouterKey(env: Env, baseUrl: string): Promise<string | undefined> {
  // Installations without the encrypted store may still use the existing binding.
  if (!env.NINEROUTER_CREDENTIAL_MASTER) return env.NINEROUTER_EMBEDDING_KEY;
  if (!env.SEARCH_DB) throw new Error("credential_store_unavailable");
  const row = await env.SEARCH_DB.prepare(
    "SELECT sealed FROM embedding_credentials WHERE provider='9router'",
  ).first<{sealed:string}>();
  if (!row) return env.NINEROUTER_EMBEDDING_KEY;
  const [version, nonce, sealed, extra] = row.sealed.split(".");
  if (version !== "v1" || !nonce || !sealed || extra !== undefined) throw new Error("credential_store_unavailable");
  const master = await importMaster(env.NINEROUTER_CREDENTIAL_MASTER);
  const result = await crypto.subtle.decrypt(encryptionOptions(decode(nonce), baseUrl), master, decode(sealed));
  return new TextDecoder("utf-8", {fatal:true}).decode(result);
}
