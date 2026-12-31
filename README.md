# SARN Memory

SARN คือ Wiki กลางสำหรับทีมและ AI agent เก็บความรู้เป็น Markdown และให้แต่ละบัญชีอ่านหรือแก้ไขตามสิทธิ์ของตน

[เปิดเว็บไซต์ Production](https://sarn-memory.chan-agents.workers.dev/) · [README ของสาย MCP v1.5](https://github.com/chanagents-stack/sarn-memory/blob/feat/mcp-upgrade-v1.5/README.md)

## ใช้งาน

- [พื้นที่ของทีม](https://sarn-memory.chan-agents.workers.dev/login/) ใช้ Google และ TOTP สำหรับเข้าสู่ระบบ
- [Wiki เดโม](https://sarn-memory.chan-agents.workers.dev/wiki/) ใช้ข้อมูลจำลองในเบราว์เซอร์
- [จัดการคีย์ Agent](https://sarn-memory.chan-agents.workers.dev/connect/keys/) สำหรับผู้ดูแล
- [จัดการโมเดล Embedding](https://sarn-memory.chan-agents.workers.dev/connect/embedding/) ใช้ตั้งโมเดลและทดสอบจำนวนมิติ
- [SARN Memory Web](https://chatgpt.com/plugins/plugin_asdk_app_6b364ead312c81919d1b4ef5e1f4b65d) เชื่อม MCP ผ่าน OAuth และเปิดให้เรียกเครื่องมือตามสิทธิ์

Production ใช้ Cloudflare Workers, R2, D1 และ KV ตรวจผ่าน SARN Memory Web แล้วว่า `wiki_index` และการอ่าน `AGENTS.md` คืนผลสำเร็จ

## เอกสารรุ่น Production

- [อัปเดตปลั๊กอินและทดสอบ Dot Cloud](https://github.com/chanagents-stack/sarn-memory/blob/feat/mcp-upgrade-v1.5/cloudflare/MCP-PLUGIN-UPDATE.md)
- [ตั้งค่า Embedding และจัดเก็บคีย์](https://github.com/chanagents-stack/sarn-memory/blob/feat/mcp-upgrade-v1.5/cloudflare/EMBEDDING-ADMIN.md)
- [แผน deploy และ rollback](https://github.com/chanagents-stack/sarn-memory/blob/feat/mcp-upgrade-v1.5/cloudflare/PRODUCTION-ROLLOUT.md)

โค้ดและคู่มือ MCP v1.5 อยู่บนสาขา `feat/mcp-upgrade-v1.5` ตรวจสาขาและไฟล์ตั้งค่าของสภาพแวดล้อมก่อน deploy
