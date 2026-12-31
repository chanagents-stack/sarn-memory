# SARN Memory

SARN คือ Wiki กลางสำหรับทีมและ AI agent เก็บความรู้เป็น Markdown ที่เชื่อมกันด้วย Wikilinks ให้คนและ agent อ่านและอัปเดตความรู้ตามสิทธิ์ของตน

[เปิด Production](https://sarn-memory.chan-agents.workers.dev/) · [คู่มือ MCP และการอัปเดตปลั๊กอิน](cloudflare/MCP-PLUGIN-UPDATE.md) · [คู่มือ Embedding](cloudflare/EMBEDDING-ADMIN.md)

## ใช้งานบนเว็บ

| หน้า | ใช้ทำอะไร |
| --- | --- |
| `/wiki/` | ทดลองอ่านและเขียนด้วยข้อมูลจำลองในเบราว์เซอร์ |
| `/login/` | บัญชีผู้ใช้และพื้นที่ของทีม หลังยืนยัน Google และ TOTP |
| `/graph/` | ดูกราฟความรู้และอ่านหน้าที่บัญชีมีสิทธิ์ |
| `/connect/console/` | ภาพรวมการดูแลระบบ |
| `/connect/keys/` | จัดการสิทธิ์ อายุ และการเพิกถอนคีย์ Agent |
| `/connect/embedding/` | ตั้งผู้ให้บริการ โมเดล จำนวนมิติ และทดสอบการเรียก Embedding |
| `/connect/index/` | ดูสถานะและจัดการงานจัดทำดัชนี |
| `/connect/wiki-admin/` | เครื่องมือดูแล Wiki |
| `/connect/system/` | ภาพรวมระบบและความปลอดภัย |

หน้าและการทำงานของผู้ดูแลขึ้นกับสิทธิ์บัญชีและการตั้งค่า Worker

## เชื่อมต่อ MCP

| ไคลเอนต์ | Endpoint | การยืนยันตัวตน |
| --- | --- | --- |
| [SARN Memory Web บน ChatGPT](https://chatgpt.com/plugins/plugin_asdk_app_6b364ead312c81919d1b4ef5e1f4b65d) และ Dot Cloud | `/oauth/mcp` | OAuth ผ่านหน้าอนุญาตของ SARN |
| Agent ที่จัดการคีย์เอง | `/api/mcp` | Bearer Agent Key ราย Agent |

ทั้งสองเส้นทางใช้ Streamable HTTP บนโฮสต์ Production รายการเครื่องมือและสิทธิ์จริงมาจาก `tools/list` และการตรวจสิทธิ์ใน Worker เริ่มการเชื่อม ChatGPT ด้วยคีย์ L1 Reader แยกจาก Agent ที่เขียน Wiki

ตรวจผ่าน SARN Memory Web บน Cloud แล้วว่า `wiki_index` และ `wiki_read` สำหรับ `AGENTS.md` คืนผลสำเร็จ สำหรับการเชื่อมครั้งใหม่ ให้เลือกปลั๊กอินในแชตและลองสองคำขอนี้อีกครั้ง

สำหรับ REST การสร้างหน้าใช้ `If-None-Match: *` และการแก้ไขใช้ `If-Match` กับ ETag ล่าสุด ใน MCP ใช้ `if_none_match` หรือ `if_match` ตามลำดับ หากได้ HTTP 412 ให้อ่านหน้าใหม่แล้วรวมการเปลี่ยนแปลงก่อนลองอีกครั้ง

## Embedding

ตั้งค่าที่ [หน้าจัดการโมเดล Embedding](https://sarn-memory.chan-agents.workers.dev/connect/embedding/) หน้าเว็บบันทึกโปรไฟล์ใน D1 และเข้ารหัสคีย์ 9Router ด้วย AES-GCM ก่อนบันทึก โดยเก็บคีย์หลักใน Cloudflare Worker Secrets การทดสอบจะส่งข้อความจำลองและตรวจจำนวนมิติที่ผู้ให้บริการคืนมา การบันทึกค่าเพียงอย่างเดียวยังไม่ยืนยันว่าผู้ให้บริการตอบได้หรือว่ามิติตรงกัน ควรทดสอบให้ผ่านก่อนใช้โปรไฟล์กับดัชนีจริง

## พัฒนาและตรวจสอบ

ใช้ Next.js, React และ TypeScript สำหรับหน้าเว็บ Cloudflare Workers ให้บริการ API และ MCP, R2 เก็บ Markdown, D1 เก็บสิทธิ์ โปรไฟล์ และข้อมูลดัชนี, KV รองรับ OAuth ส่วน Vectorize ใช้เมื่อเปิดการค้นหาเวกเตอร์

```bash
pnpm install --frozen-lockfile
pnpm dev
pnpm build
pnpm test:all
pnpm smoke:oauth
```

`pnpm dev` รัน UI ส่วน API ต้องใช้ Wrangler หรือ Worker ที่ deploy แล้ว `pnpm test:all` ใช้ข้อมูลจำลอง และ `pnpm smoke:oauth` ตรวจ OAuth discovery กับ MCP บน Production

- [การตั้งค่าและ deploy](cloudflare/DEPLOY.md)
- [ขั้นตอน Production และ rollback](cloudflare/PRODUCTION-ROLLOUT.md)
- [ทดสอบ Staging แบบแยกข้อมูล](cloudflare/STAGING-RUNBOOK.md)
- [บันทึกการตรวจความปลอดภัย](cloudflare/HARDENING.md)

แนวทาง LLM Wiki อ้างอิงจาก [Andrej Karpathy](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f) และเชื่อมกับ [Karpathy LLM Wiki Plugin for Obsidian](https://community.obsidian.md/plugins/karpathywiki) ซึ่งเป็นปลั๊กอินชุมชน
