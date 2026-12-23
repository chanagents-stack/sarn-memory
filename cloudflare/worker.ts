/**
 * SARN — Cloudflare Worker entry (placeholder)
 *
 * หน้านี้ทำหน้าที่สองอย่างในโครงร่างนี้:
 *   1. เสิร์ฟไฟล์ static export ของ Next.js จาก binding `ASSETS` (โฟลเดอร์ ./out)
 *   2. ตอบ 503 สำหรับทุกเส้นทาง /api/* เพราะระบบ Google Auth และการอ่าน/เขียน R2
 *      ยังไม่เปิดใช้งานจริง
 *
 * `WIKI_BUCKET` ถูกผูกไว้ใน wrangler.jsonc แล้ว แต่จะยังไม่ถูกเรียกใช้จนกว่า
 * จะเพิ่มระบบตรวจเซสชันและ API ในขั้นถัดไป
 */

interface Fetcher {
  fetch(request: Request): Promise<Response>;
}

interface R2Bucket {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): Promise<unknown>;
  delete(key: string): Promise<void>;
  list(options?: unknown): Promise<unknown>;
}

interface Env {
  ASSETS: Fetcher;
  WIKI_BUCKET?: R2Bucket;
  WIKI_PREFIX?: string;
  AUTH_MODE?: string;
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/api/health") {
      return json({
        ok: true,
        service: "sarn-memory",
        auth: env.AUTH_MODE ?? "google-draft",
        api: "placeholder",
        storage: env.WIKI_BUCKET ? "r2-bound-not-enabled" : "r2-not-bound",
        note: "Google Auth and R2 reads/writes are not enabled in this build.",
      });
    }

    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      return json(
        {
          error: "not_enabled",
          message:
            "SARN API is a placeholder. Google Auth, sessions and R2 reads/writes are not enabled in this build.",
          docs: "/connect/#auth",
        },
        503,
      );
    }

    return env.ASSETS.fetch(request);
  },
};
