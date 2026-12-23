# Deploy SARN บน Cloudflare Worker + R2

โปรเจกต์นี้ build เป็น **static export** (`out/`) และมี Worker โครงร่างที่ทำหน้าที่สองอย่าง:

1. เสิร์ฟไฟล์เว็บจาก binding `ASSETS`
2. ตอบ `503` สำหรับทุกเส้นทาง `/api/*` (ยกเว้น `/api/health` ที่ตอบสถานะโครงร่าง)

> สถานะ: ยังไม่ได้ deploy ออกจากเดโมนี้ และยังไม่มีระบบ Google Auth, session หรือ R2 API จริงในโค้ด

## สิ่งที่ต้องมี

- บัญชี Cloudflare ที่เปิดใช้งาน Workers และ R2 แล้ว
- Node.js 22+ และ pnpm
- OAuth 2.0 Client ID (Web application) จาก Google Cloud Console สำหรับขั้นถัดไป

## ขั้นตอน deploy

```bash
pnpm install
pnpm build

# ครั้งแรกเท่านั้น: สร้างบัคเก็ต R2
npx wrangler r2 bucket create sarn-memory-wiki

# deploy Worker + static assets
npx wrangler deploy
```

`wrangler.jsonc` ตั้งค่าไว้ดังนี้:

- Worker name: `sarn-memory`
- Assets: `./out` ผูกกับ `ASSETS`
- R2 binding: `WIKI_BUCKET` → บัคเก็ต `sarn-memory-wiki`
- Vars: `WIKI_PREFIX=wiki/`, `AUTH_MODE=google-draft`
- Route เริ่มต้น: `https://sarn-memory.<subdomain>.workers.dev`

## Google Auth (ขั้นถัดไป ยังไม่ implement)

เมื่อพร้อมเปิดใช้จริง ให้สร้าง OAuth Client ใน Google Cloud Console แล้วตั้งค่า:

| ชื่อ | ประเภท | ค่า |
| --- | --- | --- |
| `GOOGLE_CLIENT_ID` | Secret | Client ID จาก Google Cloud |
| `GOOGLE_CLIENT_SECRET` | Secret | Client Secret จาก Google Cloud |
| `SESSION_SECRET` | Secret | สุ่มอย่างน้อย 32 bytes |
| `ALLOWED_GOOGLE_EMAILS` | Var/Secret | รายการอีเมลคั่นด้วย comma |

Authorized redirect URI:

```text
https://sarn-memory.<subdomain>.workers.dev/api/auth/google/callback
```

ตั้ง secrets ด้วย Wrangler:

```bash
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
npx wrangler secret put SESSION_SECRET
```

ลำดับที่ต้องทำในโค้ดจริง:

1. `GET /api/auth/google` — สร้าง state + PKCE แล้ว redirect ไป Google
2. `GET /api/auth/google/callback` — แลก authorization code เป็น token, ตรวจ ID token
3. ตรวจ `email_verified` และอีเมลว่าอยู่ใน `ALLOWED_GOOGLE_EMAILS`
4. ออก session cookie แบบ `HttpOnly; Secure; SameSite=Lax`
5. เพิ่ม middleware ตรวจ session ก่อนให้ `/api/wiki/*` แตะ `WIKI_BUCKET`

## โครงสร้างไฟล์ที่แนะนำใน R2

```text
sarn-memory-wiki/
├── wiki/
│   ├── index.md
│   ├── log.md
│   ├── concepts/
│   ├── entities/
│   ├── sources/
│   └── syntheses/
└── raw/
    └── (แหล่งข้อมูลต้นทาง)
```

`cloudflare/worker.ts` เตรียม type ของ binding `WIKI_BUCKET` ไว้แล้ว แต่ยังไม่ได้เรียกใช้งาน

## เช็กลิสต์หลัง deploy

- [ ] เปิด `https://sarn-memory.<subdomain>.workers.dev/` แล้วหน้าแรกแสดงผล
- [ ] เปิด `/wiki/` และ `/connect/` ได้
- [ ] `GET /api/health` ตอบ `200` พร้อม `"api": "placeholder"`
- [ ] `GET /api/wiki/index` ตอบ `503` และมี `error: "not_enabled"`
- [ ] ยังไม่มีหน้าไหนเรียก Google OAuth หรือเขียนไฟล์ลง R2

## ข้อจำกัดที่ต้องรู้

- หน้าเว็บทั้งหมดเป็น static export — การแก้ไขในหน้า Wiki เดโมอยู่ในหน่วยความจำของเบราว์เซอร์เท่านั้น
- R2 ยังไม่มีข้อมูลและยังไม่มีการอ่าน/เขียนจริง
- Google Auth ในหน้านี้เป็นเพียงหน้าจอตัวอย่าง (ปุ่มถูกปิด)
- Karpathy LLM Wiki Plugin for Obsidian เป็นปลั๊กอินชุมชนแยกต่างหาก ยังไม่มีการซิงก์อัตโนมัติกับ Worker ในโค้ดชุดนี้
