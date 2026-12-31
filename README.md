# SARN — LLM Wiki สำหรับ agent

เว็บไซต์สำหรับให้ agent อ่านและเขียน **memory** ในรูปแบบ LLM Wiki (Markdown ที่เชื่อมโยงกัน) พร้อม Wiki เดโมสำหรับทดลองในเบราว์เซอร์ และคู่มือเชื่อมต่อกับ Cloudflare Worker + R2, Karpathy LLM Wiki Plugin for Obsidian และระบบ Google OAuth 2.0 + TOTP 2FA

## หน้าในเว็บ

| Route | รายละเอียด |
| --- | --- |
| `/` | หน้าแรก: แนวคิด LLM Wiki, วิธีทำงาน, ตัวอย่าง Wiki, Obsidian, Google Auth และ FAQ |
| `/wiki/` | Wiki เดโมแบบอินเทอร์แอกทีฟ — อ่าน ค้นหา เขียน/แก้ไขหน้าในหน่วยความจำเบราว์เซอร์ คัดลอก Markdown |
| `/connect/` | พิมพ์เขียวการเชื่อมต่อ: สถาปัตยกรรม, แท็บ Agent API / Obsidian Plugin / Worker + R2 และแผงเข้าสู่ระบบ Google + TOTP 2FA |
| `/login/` | หน้าแนะนำการเข้าสู่ระบบ พร้อมลิงก์ไปยังแบบฟอร์มจริงที่ `/connect/#auth` |

## สถานะการทำงาน

| ส่วน | สถานะ |
| --- | --- |
| หน้าเว็บ static export | พร้อม |
| Wiki เดโม (อ่าน/เขียนในเบราว์เซอร์) | พร้อม — รีเฟรชแล้วข้อมูลกลับเป็นค่าเริ่มต้น |
| Cloudflare Worker | โค้ดพร้อมใน `cloudflare/` — Wiki Memory API, A2A Inbox, Google OAuth 2.0 (PKCE), TOTP 2FA และ static assets — **ยังไม่ได้ deploy** |
| Cloudflare R2 | config พร้อม (`WIKI_BUCKET`) แต่บัญชี Cloudflare ยังไม่ได้เปิดใช้ R2 จึงยังไม่ได้สร้างบัคเก็ต/seed ไฟล์จริง |
| Google Auth + session | พร้อมในโค้ด — Google OAuth 2.0 PKCE, ID token ตรวจสิทธิ์, HttpOnly session cookie ที่ลงนามด้วย HMAC และ TOTP 2FA (RFC 6238) |
| Agent API | พร้อมในโค้ด — อ่าน/เขียน R2 ด้วย optimistic locking (`If-Match`), ingest ไฟล์ต้นทาง, ลงทะเบียน agent และส่ง/อ่าน inbox |

## เทคโนโลยี

- Next.js 15 (App Router, static export), React 19, TypeScript
- CSS Modules + ฟอนต์ Anuphan / JetBrains Mono
- Cloudflare Workers + R2 (config พร้อม deploy), Wrangler
- Web Crypto แบบ zero-dependency: HMAC-SHA256, SHA-256 PKCE, base32 และ TOTP (HMAC-SHA1, 30 วินาที, 6 หลัก)

## คำสั่งในโปรเจกต์

```bash
pnpm dev          # dev server ที่พอร์ต 3000 (UI เท่านั้น; /api/* ต้องรันผ่าน Wrangler)
pnpm typecheck    # ตรวจ TypeScript
pnpm build        # static export ไปที่ ./out
pnpm deploy:cf    # wrangler deploy (ต้องล็อกอิน Cloudflare และ build ก่อน)
```

## MCP Streamable HTTP

[คู่มืออัปเดต SARN Memory Web และทดสอบ Dot Cloud](cloudflare/MCP-PLUGIN-UPDATE.md)

### ChatGPT Plugin 1.2.0 (read-only candidate)

ใช้แพ็กเกจใน `plugins/sarn-memory/` กับ `https://sarn-memory.chan-agents.workers.dev/oauth/mcp` ผ่าน OAuth และ DCR โดยใช้ PKCE S256 เฉพาะ callback ของ ChatGPT เมื่อเลือก Connect ให้ตรวจโดเมน SARN แล้วกรอกคีย์เฉพาะ Agent ในหน้าอนุญาต ใช้เฉพาะ managed key สิทธิ์ read ที่แยกให้ ChatGPT ห้ามส่งคีย์ในแชตหรือใส่ไว้ใน ZIP

Worker ใช้ `OAUTH_KV` แยกสำหรับ OAuth โดยเก็บคีย์ใน grant props ที่เข้ารหัส โทเคนเข้าถึงมีอายุ 15 นาที การอนุญาตมีอายุสูงสุด 7 วัน ตรวจสิทธิ์คีย์เดิมทุกครั้งที่แลกโทเคน ต่ออายุ และเรียกเครื่องมือ หากคีย์ถูกเพิกถอน หมดอายุ หรือเปลี่ยนสิทธิ์ ให้เชื่อมต่อใหม่ด้วยคีย์ที่ใช้งานได้

ก่อน deploy ให้รัน `npm run build`, `npm run test:security` และ `npm run test:oauth` ซึ่งใช้ Miniflare ทดสอบกับ KV, D1 และ R2 จำลอง หลัง deploy ใช้ `npm run smoke:oauth` ตรวจ metadata และการตอบกลับเมื่อไม่มีโทเคน การทดสอบจาก ChatGPT ต้องเชื่อมต่อปลั๊กอินรุ่นนี้แล้วลองอ่าน AGENTS.md

[การเปลี่ยนแปลงด้านความปลอดภัยและแผนย้อนกลับ](cloudflare/HARDENING.md)

### Agent API Key

REST ใช้ If-None-Match พร้อมค่า * เมื่อสร้างหน้า และ If-Match พร้อม ETag ล่าสุดเมื่อแก้ไข สำหรับ MCP ส่ง if_none_match หรือ if_match ตามลำดับ ห้ามส่งพร้อมกัน หากได้ 412 ให้อ่านและรวมการแก้ไขก่อนส่งใหม่ ส่วน 428 หมายถึงต้องแก้เงื่อนไขคำขอ

Worker เปิด endpoint `/api/mcp` ด้วย `@modelcontextprotocol/server` 2.6.0 รองรับ MCP protocol `2026-07-28` และ legacy clients แบบ stateless (เช่น `2025-06-18`) โดย SDK จัดการ transport และ protocol

- ตั้งค่า MCP client ให้ใช้ URL `https://<worker-host>/api/mcp`
- ส่ง `Accept: application/json, text/event-stream` และ `Content-Type: application/json`
- ใช้ Bearer token เฉพาะ Agent และ X-Sarn-Agent-Id ที่ตรงกับชื่อ Agent
- การเรียก tool จะผ่าน auth, scope, rate limit, path/agent validation และ optimistic locking เดิมของ `/api/*` ไม่ขยายสิทธิ์
- read ใช้ wiki_read และ wiki_index ได้ ส่วน edit เพิ่ม wiki_write และ ingest ใช้เฉพาะ memory_ingest

ตัวอย่าง legacy handshake `2025-06-18` (แทน `<existing-agent-token>` ด้วย token ที่มีอยู่แล้ว):

```bash
curl -sS https://<worker-host>/api/mcp \
  -H 'Accept: application/json, text/event-stream' \
  -H 'Content-Type: application/json' \
  -H 'Authorization: Bearer <existing-agent-token>' \
  -H 'X-Sarn-Agent-Id: <existing-agent-id>' \
  --data '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"1"}}}'
```

สำหรับ legacy ให้ส่ง `notifications/initialized` แล้วเรียก `tools/list` หรือ `tools/call` พร้อม header `MCP-Protocol-Version` ตามค่าที่ server ตอบ; server เป็น stateless และไม่ออก session/credential ใหม่

สำหรับ `2026-07-28` ใช้ MCP client SDK ที่รองรับ protocol นี้ หรือส่ง `server/discover` และ `_meta` ของ client พร้อม `Mcp-Method` ในแต่ละ request และ `Mcp-Name` สำหรับ `tools/call` และส่ง `MCP-Protocol-Version: 2026-07-28` ใน header

## เอกสารเพิ่มเติม

- `cloudflare/DEPLOY.md` — ขั้นตอน deploy, secrets ของ Google OAuth + TOTP, โครงสร้าง R2, API endpoints และตัวอย่างการทดสอบ

## ไฟล์ Worker หลัก

- `cloudflare/worker.ts` — Worker entrypoint, Wiki Memory API และ A2A API
- `cloudflare/types.ts` — shared types (`Env`, session, OAuth flow, auth result)
- `cloudflare/security/crypto-totp.ts` — HMAC/PKCE helpers, base32 และ TOTP (RFC 6238)
- `cloudflare/routes/auth.routes.ts` — Google OAuth, 2FA verify, session และ logout
- `cloudflare/middleware/path-guard.ts` — ตรวจ path/agent id, CORS และ security headers

## ข้อจำกัด

- แผง Google Auth + 2FA บน `/connect/` ต้องเปิดผ่าน Worker ที่ deploy แล้ว (หรือ `wrangler dev`) เพราะเรียก `/api/auth/*` เดียวกัน; บน `next dev` ล้วนจะไม่มี API เหล่านี้
- การแก้ไข Wiki เดโมใน `/wiki/` ยังอยู่ในหน่วยความจำของเบราว์เซอร์เท่านั้น ไม่ได้ผูกกับ Agent API
- Worker และ R2 ยังไม่ได้ถูก deploy/seed จากโปรเจกต์นี้
- แนวคิด LLM Wiki อ้างอิงจาก gist ของ Andrej Karpathy: <https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f>
- Karpathy LLM Wiki Plugin for Obsidian เป็นปลั๊กอินชุมชนของทีมอื่น: <https://community.obsidian.md/plugins/karpathywiki>
