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
