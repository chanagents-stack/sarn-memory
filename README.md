# SARN — LLM Wiki สำหรับ agent

เว็บไซต์สำหรับให้ agent อ่านและเขียน **memory** ในรูปแบบ LLM Wiki (Markdown ที่เชื่อมโยงกัน) พร้อม Wiki เดโมสำหรับทดลองในเบราว์เซอร์ และคู่มือเชื่อมต่อกับ Cloudflare Worker + R2, Karpathy LLM Wiki Plugin for Obsidian และ Google Auth (แบบร่าง)

## หน้าในเว็บ

| Route | รายละเอียด |
| --- | --- |
| `/` | หน้าแรก: แนวคิด LLM Wiki, วิธีทำงาน, ตัวอย่าง Wiki, Obsidian, Google Auth และ FAQ |
| `/wiki/` | Wiki เดโมแบบอินเทอร์แอกทีฟ — อ่าน ค้นหา เขียน/แก้ไขหน้าในหน่วยความจำเบราว์เซอร์ คัดลอก Markdown |
| `/connect/` | พิมพ์เขียวการเชื่อมต่อ: สถาปัตยกรรม, แท็บ Agent API / Obsidian Plugin / Worker + R2, Google Auth |
| `/login/` | หน้าจอตัวอย่าง Google Auth (ปุ่มถูกปิด ยังไม่ทำงานจริง) |

## สถานะการทำงาน

| ส่วน | สถานะ |
| --- | --- |
| หน้าเว็บ static export | พร้อม |
| Wiki เดโม (อ่าน/เขียนในเบราว์เซอร์) | พร้อม — รีเฟรชแล้วข้อมูลกลับเป็นค่าเริ่มต้น |
| Cloudflare Worker + R2 | มี `wrangler.jsonc`, `cloudflare/worker.ts` (ตอบ 503 สำหรับ `/api/*`) และ `cloudflare/DEPLOY.md` — **ยังไม่ได้ deploy** |
| Google Auth + session | **แบบร่าง** — แสดงหน้าจอและแผนเท่านั้น ยังไม่มีการเรียก OAuth หรือออกเซสชัน |
| Agent API | **แบบร่าง** — ยังไม่มีการอ่าน/เขียน R2 |

## เทคโนโลยี

- Next.js 15 (App Router, static export), React 19, TypeScript
- CSS Modules + ฟอนต์ Anuphan / JetBrains Mono
- Cloudflare Workers + R2 (config พร้อม deploy), Wrangler

## คำสั่งในโปรเจกต์

```bash
pnpm dev          # dev server ที่พอร์ต 3000
pnpm typecheck    # ตรวจ TypeScript
pnpm build        # static export ไปที่ ./out
pnpm deploy:cf    # wrangler deploy (ต้องล็อกอิน Cloudflare และ build ก่อน)
```

## เอกสารเพิ่มเติม

- `cloudflare/DEPLOY.md` — ขั้นตอน deploy, ค่า Google OAuth ที่ต้องตั้ง, โครงสร้าง R2 และสิ่งที่ยังไม่ implement

## ข้อจำกัด

- Google Auth ในเว็บนี้ยังไม่ทำงานจริง ปุ่มและหน้าจอทั้งหมดเป็นตัวอย่าง
- ไม่มีการเก็บข้อมูลผู้ใช้ รหัสผ่าน อีเมล หรือไฟล์ลงเซิร์ฟเวอร์ในเดโมนี้
- Worker และ R2 ยังไม่ได้ถูก deploy จากโปรเจกต์นี้
- แนวคิด LLM Wiki อ้างอิงจาก gist ของ Andrej Karpathy: <https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f>
- Karpathy LLM Wiki Plugin for Obsidian เป็นปลั๊กอินชุมชนของทีมอื่น: <https://community.obsidian.md/plugins/karpathywiki>
