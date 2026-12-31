# ตั้งค่าโมเดล Embedding

เปิดหน้า /connect/embedding/ จากหน้าจัดการ API Key ด้วยบัญชีผู้ดูแลที่ยืนยัน TOTP แล้ว การบันทึกและการทดสอบต้องยืนยัน TOTP ภายใน 15 นาที

1. ผูก SEARCH_DB และสร้างตาราง embedding_profiles ตาม search-catalog.sql สำหรับ 9Router ให้ตั้ง NINEROUTER_BASE_URL เป็น HTTPS base URL ที่เชื่อถือได้ และเพิ่ม Worker Secret ชื่อ NINEROUTER_EMBEDDING_KEY ผ่าน Cloudflare Dashboard หากใช้ Workers AI ให้ผูก AI ตามสภาพแวดล้อม
2. เลือกผู้ให้บริการ กรอก 9Router URL แบบ /v1 หรือ /v1/embeddings ให้ตรงค่าที่อนุญาต แล้วกรอก Model ID และจำนวนมิติที่โมเดลคืนจริง ใส่ชื่ออ้างอิงต้นทางได้ถ้าต้องแยกรุ่นดัชนี บันทึกโปรไฟล์โดยปิดการใช้งานไว้ก่อนเพื่อทดสอบ
3. กดทดสอบโปรไฟล์ที่บันทึกแล้ว ระบบส่งเฉพาะข้อความจำลองและแสดงชื่อโมเดล มิติ เวลา และค่า cosine ตรวจให้มิติตรงกับ Vectorize index ก่อนเปิดใช้โปรไฟล์ การบันทึกโปรไฟล์ไม่เปิด SEARCH_VECTOR หรือเริ่ม reindex
4. เมื่อเปลี่ยนโมเดล ตรวจรุ่นดัชนีและทดสอบใน staging ก่อนใช้กับข้อมูลจริง โปรไฟล์ที่ปิดจะไม่เลือกโมเดลสำรองจากตัวแปร Worker

ค่า API key จริงอยู่ใน Worker Secrets เท่านั้น หน้า UI แสดงสถานะว่าตั้งค่าแล้วหรือยัง API บันทึกเฉพาะชื่ออ้างอิง NINEROUTER_EMBEDDING_KEY ลง D1 และปฏิเสธฟิลด์คีย์ที่ส่งมาใน payload Worker ตรวจให้ URL ที่บันทึกตรงกับค่าที่กำหนดฝั่งเซิร์ฟเวอร์ก่อนส่งคีย์ และปฏิเสธ HTTP redirect หากต้องย้ายปลายทาง ให้เปลี่ยน secret และ URL ใน Cloudflare ตามขั้นตอนของสภาพแวดล้อมก่อนอัปเดตโปรไฟล์

Production ใช้ sarn-search-catalog สำหรับโปรไฟล์ Embedding โดยสร้างเฉพาะตาราง embedding_profiles ก่อนเปิดใช้ฟีเจอร์ catalog ให้รัน schema ที่เหลือและตรวจ binding ของ Vectorize ตามแผน rollout
