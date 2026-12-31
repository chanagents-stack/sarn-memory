# SARN Memory • บันทึกตรวจความปลอดภัย 31 ธันวาคม 2026

สาขา security/sarn-hardening เริ่มที่ 2de8fb2 โดยมี 64bfdce เพิ่ม OAuth และ 2de8fb2 แก้ Origin หลังรุ่น 4290176 ในเอกสารเดิม ชุดนี้ยังไม่ได้ merge หรือ deploy ผลบนเครื่องไม่ใช่ผลรับรอง Production

## สิ่งที่ตรวจจากระบบจริง

Wrangler รายงาน 100% ที่ 672e5649-c11f-4098-b04d-7d6e7ff1d763 ไม่ได้พิสูจน์ความตรงกันของ bundle ทุกไบต์กับ Git การอ่านแบบ anonymous ผ่าน HTTPS ที่ / และ /connect/ ได้ 200 ส่วน /api/wiki/index, /api/graph, /api/auth/me ได้ 401 พร้อม no-store ทั้งหมด ไม่พบ HSTS ในเส้นทางที่ตรวจ หน้าแรก HTTP ยังได้ 200 เมื่อไม่ตาม redirect

Wrangler อ่านกฎ R2 ไม่สำเร็จ (10000) จึงตรวจ Settings ของ sarn-memory-wiki ผ่าน Dashboard พบ Public Development URL ปิด ไม่มี Custom Domain และไม่มี Bucket Lock ยังไม่ยืนยันสิทธิ์ของ credential ภายนอก การอ่านผ่าน Obsidian หรือระบบสำรองจริง ไม่ได้เปลี่ยนการตั้งค่าหรืออ่านไฟล์ส่วนตัว

## ภัยคุกคามและผลตรวจรับ

| หัวข้อ | กลไกที่ทดสอบในสาขา | ข้อจำกัดและงานก่อนเปิดใช้ |
|---|---|---|
| SEC-01 เขียนชนกัน | R2 onlyIf ตรวจพร้อมเขียน ทดสอบ Miniflare ได้ 200/412 ทั้งสร้างและอัปเดตพร้อมกัน ไฟล์นำเข้าชื่อซ้ำ 200/409 ตรวจการรวมและย้อนเนื้อหาด้วย ETag ใหม่ รวมถึง log/inbox พร้อมกัน | ยังไม่ได้ทดสอบ remote staging และไม่มี transaction ข้ามหลาย object |
| SEC-02 ผู้ถือคีย์เกินสิทธิ์ | Google + TOTP และ D1 ของเว็บอยู่แยกจาก OAuth ตรวจ state, redirect, PKCE S256, DCR, resource, code reuse, refresh, revoked key, scope และปฏิเสธ cookie บน MCP OAuth ให้สิทธิ์อ่านเป็นค่าเริ่มต้น ตัวเลือก edit และ curator ใน v1.5 ปิดไว้จนกว่าจะตั้ง flag | การยืนยันตัวตน OAuth ใช้ผู้ครอบครอง managed read key กับหน้า consent ไม่มีการผูก Google subject กับผู้มอบสิทธิ์ ยังต้องยืนยันเจ้าของและขอบเขต Dot จริง |
| SEC-03 ใช้โควตาร่วมกัน | แยก read/write ต่อ actor ที่ยืนยันแล้ว ทดสอบคำขอเกิน 20 ครั้งใน fixture ได้ 429 และอีก actor อ่านได้ ตัวนับ auth/admin ปฏิเสธเมื่อ binding ไม่พร้อม | ไม่มีข้อมูล p95 หรือค่าใช้จ่ายจริง ยังไม่เปิด enforce ราย actor |
| SEC-04 เนื้อหาไม่น่าเชื่อถือ | React escape ข้อความ HTML/URL ใน Markdown ทดสอบ CSP Report-Only แบบแฮชรายหน้าและ Permissions-Policy บน Wrangler local ครบหกหน้า API/หน้าบัญชี private no-store | ต้องทดสอบ Google callback, TOTP, โหมดมืดและกราฟหลังล็อกอินจริงก่อนบังคับ CSP ยังไม่มีปลายทางรวมรายงาน CSP |
| SEC-05 สูญหายหรือย้อนสถานะสิทธิ์ | จำลองกู้ 15 objects เทียบ SHA-256 และ 3 ตาราง D1 เทียบทุกแถวใน namespace แยก RTO ส่วน restore 257 ms และไม่สูญการเขียนใน snapshot ที่หยุดเขียนแล้ว | ตัวเลขเฉพาะ fixture ไม่ได้วัด RPO/RTO Production ยังไม่มี retention, schedule หรือ backup จริงในงานนี้ |
| SEC-06 ข้อมูลลับและ dependency | redacted scans, จำกัดรูปแบบ log, แก้ ws ที่ใช้ระหว่างพัฒนา ตรวจทั้ง prod และ dev | ต้องกำหนดผู้รับ alert และทดสอบการส่งแยกจาก Production |

MCP เดิม /api/mcp ใช้ Bearer ราย Agent ต่อไป คีย์เดิมไม่ได้ถูกหมุนหรือเพิกถอน เมื่อปิด flag สิทธิ์สูง OAuth จะรับเฉพาะ managed read key และปฏิเสธ grant edit หรือ curator เดิม แม้โทเคนยังมีอายุ ไม่ควรใช้คีย์ของ Hermes แทนการทดสอบ Dot คีย์แบบ read อ่าน Wiki ส่วนที่แชร์ทั้งหมดได้ ต้องตรวจข้อมูลที่จะให้ Dot เห็นก่อนมอบสิทธิ์

## วิธีทดสอบและหลักฐาน

เริ่มด้วย Node 26.14.0 และ pnpm 10.34.10 สำหรับติดตั้งตาม lockfile ใช้ npm scripts จาก root ของ repo ไม่ใช้ remote bindings ระหว่างทดสอบการเขียน

| คำสั่ง | Exit | ผล |
|---|---|---|
| npm run test:security และ npm run test:oauth ก่อนแก้ | 0 ทั้งคู่ | 40 + 1 ผ่าน |
| pnpm audit --json ก่อนแก้ | 1 | 4 high จาก Miniflare ผ่าน ws 8.23.1 |
| npx --yes pnpm@10.34.10 install --ignore-scripts --no-frozen-lockfile | 0 | เปลี่ยน override เฉพาะ miniflare>ws เป็น 8.23.4 |
| npm run build และ npm run typecheck | 0 ทั้งคู่ | build static และสร้าง hash ใหม่ |
| npm run test:hardening | 0 | 16 rate, 28 security/keys/MCP, 1 OAuth, 4 storage/UI รวม 49 |
| pnpm audit --json และ pnpm audit --prod --json | 0 ทั้งคู่ | ไม่มีรายการตามฐานข้อมูลขณะตรวจ |
| gitleaks git --redact=100 และ gitleaks dir --redact=100 out | 0 | ไม่พบรายการในประวัติ 34 commits หรือ static export |

Advisory ของ ws ที่แก้คือ GHSA-rx28-c24h-x234, GHSA-w7p6-25gg-jppr, GHSA-8862-65x6-997w และ GHSA-25qv-j4h4-x525 ไม่มีการยกเว้นรายการ ใช้ Next 15.5.29, React/React DOM 19.3.1, Wrangler 4.177.0, MCP server 2.6.0, OAuth provider 1.5.0 และ Zod 4.6.7

Edge local แสดงหน้าบัญชี จัดการคีย์ Graph และ Wiki จำลองได้โดยไม่ล็อกอิน ไม่มีข้อมูลจริงใน fixture ไม่ได้ทดสอบ login บัญชีจริง การตรวจเนื้อหา Markdown ครอบคลุม renderer ที่ใช้ในเดโมเท่านั้น

## แผนย้ายและย้อนกลับ

1. ก่อน deploy แจ้งผู้ใช้ API ให้รองรับ If-None-Match ที่มีค่า * เมื่อสร้าง และ If-Match ที่มี ETag เดียวเมื่อแก้ MCP ใช้ if_none_match หรือ if_match เช่นเดียวกัน หากได้ 428 แก้รูปแบบเงื่อนไข หากได้ 412 อ่านหน้าใหม่และรวมข้อมูลก่อนเขียน ห้ามเขียนทับอัตโนมัติ ไฟล์ raw และการลงทะเบียนชื่อเดิมได้ 409 เอกสาร wiki/AGENTS.md ใน repo เปลี่ยนแล้ว แต่ไม่ได้อัปโหลดไป R2
2. ใช้ staging แยก R2, D1, KV, secrets และอัปเดต issuer/host ให้ตรง staging ห้ามใช้ binding id ของ Production ทดสอบ Google + MFA, เบราว์เซอร์ และ Dot จาก cloud ด้วย managed read key แยก ตรวจ wiki_index และ wiki_read ของหน้าไม่อ่อนไหว ปิดเครื่อง desktop แล้วยืนยันซ้ำ ห้ามเปิด write ให้ Dot ในขั้นนี้ การพบปลั๊กอินในเครื่องไม่พิสูจน์ว่าใช้งานผ่าน cloud ได้
3. รัน npm run build ทุกครั้งเพื่อสร้าง CSP จาก Next export ใน out/_headers และทดสอบก่อนปล่อย ตั้ง run_worker_first เพื่อบังคับ HTTPS บนโฮสต์ SARN จริง เส้นทาง API บน HTTP ถูกปฏิเสธ ส่วนหน้าเว็บ GET/HEAD redirect 308 เริ่ม HSTS ที่ 1 วันเฉพาะโฮสต์ ไม่มี preload หรือ includeSubDomains ประเมินค่าใช้จ่าย Workers ของ static requests ที่เพิ่มขึ้น
4. RATE_MODE=auth บังคับ auth/admin ต่อ IP, ACTOR_MODE=observe เก็บผลต่อ actor ที่ 120 reads และ 20 writes ต่อนาที ตรวจข้อมูลจริงก่อน enforce แยกจาก BURST_MODE ที่จำกัดรวมต่อจุดบริการ อาจเกิดผลกระทบข้าม actor เมื่อถึงเพดานรวม เคารพ Retry-After ใช้ jitter และจำกัดจำนวน retry ห้าม retry การเขียนที่ไม่ทราบผลก่อนตรวจข้อมูลปลายทาง
5. log ที่ใช้ติดตามคือ security_result และ actor_result มีรหัสเหตุการณ์สุ่มคนละชั้นและเวลา actorId เป็นแฮชตัดสั้นของชื่อกับ role ยังถือเป็นข้อมูลที่ต้องจำกัดการเข้าถึง ห้ามบันทึกค่า key, token, cookie, OTP, URL query หรือเนื้อหา Wiki แจ้งเตือนเมื่อมี event_storage_failed, projection_pending, ตัวนับขัดข้อง หรือ 401/403/429 สูงกว่าค่าปกติ ตรวจ false positives ก่อนเปิด alert จริง
6. เก็บ snapshot ที่เข้ารหัสแยกจาก sync ด้วยสิทธิ์อ่านเฉพาะบักเก็ต สำรอง wiki/, raw/, _events/ และ D1 รวมสถานะเพิกถอนและ MFA แยก secrets ในระบบที่จำกัดการเข้าถึง กำหนด retention และ RPO/RTO กับเจ้าของก่อนเริ่มจริง ระงับ write ชั่วคราว เก็บ manifest พร้อม checksum กู้เข้า namespace ใหม่ ตรวจแฮชและสิทธิ์ ห้ามใช้ snapshot สิทธิ์เก่าทับรายการเพิกถอนใหม่ ระงับคีย์หรือเซสชันที่ตรวจไม่ได้ และขอ consent ใหม่แทนการคืน grant เก่า
7. บันทึกแต่ละ event ใต้ _events/ และลองปรับ log หรือ inbox ด้วย ETag สูงสุดหกครั้ง หากพบ projection_pending ตรวจ id เทียบ Markdown และเติมเฉพาะรายการที่ขาดด้วย ETag ล่าสุด หาก event_storage_failed หลังบันทึกหน้าแล้วให้ตรวจข้อมูลและกระทบยอดก่อน retry การเก็บไฟล์พร้อม event ไม่ใช่ธุรกรรมเดียว หลีกเลี่ยงการส่ง _events/ ไปยังผู้ไม่มีสิทธิ์ดู Inbox
8. หลังอนุมัติเท่านั้นจึงทยอยปล่อยและตรวจ smoke แบบอ่าน ดู error rate, latency, limiter, D1/R2/KV และ cost หากผิดปกติหยุด write ก่อนย้อนโค้ด ตรวจสิทธิ์ OAuth เพราะเวอร์ชันเก่าอาจให้สิทธิ์เขียนอีกครั้ง การ rollback Worker ไม่ย้อนข้อมูลหรือ HSTS ใช้ max-age=0 ผ่าน HTTPS หากต้องถอน HSTS แยกต่างหาก


## ตรวจซ้ำบน MCP v1.5

ตรวจที่ 24de87c บน feat/mcp-upgrade-v1.5 ด้วย npm run build และ npm run test:all ทั้งสองคำสั่งคืน 0 รวม 63 tests ผ่าน ครอบคลุม OAuth, สิทธิ์คีย์, R2, UI, catalog และ regression ของ v1.5 ผลดิบอยู่ที่ .wrangler/review/v15-build.log และ .wrangler/review/v15-all.log คู่มือ staging ใช้ Dot แบบอ่านอย่างเดียวสำหรับการเชื่อมต่อครั้งแรก และทดสอบ OAuth แบบแก้ไขกับข้อมูลจำลองใน Miniflare
