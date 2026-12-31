# คู่มืออัปเดต SARN Memory Web สำหรับ ChatGPT และ Dot Cloud

## สถานะที่ยืนยันแล้ว

SARN Production ใช้ Worker เวอร์ชัน 5c41a637-f0bd-4d90-a878-4e911479e88a จาก feat/mcp-upgrade-v1.5 ที่ commit fda201d ผลตรวจล่าสุดผ่าน OAuth discovery, metadata สำหรับ DCR, PKCE S256 และการเริ่มต้น MCP สำหรับ Agent เดิม ผลทดสอบผ่าน ChatGPT Web พบแอป SARN Memory Web และเลือกจากเมนูแชตได้ แต่หน้ารายละเอียดแจ้ง “No tools available for this app.” ทำให้ทั้ง wiki_index และ wiki_read ยังไม่มีผลการเรียกจาก Cloud

- [หน้าปลั๊กอิน SARN Memory Web](https://chatgpt.com/plugins/plugin_asdk_app_6b364ead312c81919d1b4ef5e1f4b65d)
- [ผลทดสอบบน ChatGPT](https://chatgpt.com/c/6b3682b2-80a8-83ee-ac78-f10b24636b07)

## ค่าที่ใช้ตั้งค่าแอป

| รายการ | ค่า |
|---|---|
| ชื่อที่แสดง | SARN Memory Web |
| Workspace plugin ID | plugin_asdk_app_6b364ead312c81919d1b4ef5e1f4b65d |
| App ID ที่ปลั๊กอินอ้างอิง | asdk_app_6b364ead312c81919d1b4ef5e1f4b65d |
| Transport | Streamable HTTP |
| MCP Server URL และ resource | https://sarn-memory.chan-agents.workers.dev/oauth/mcp |
| OAuth issuer | https://sarn-memory.chan-agents.workers.dev |
| Protected resource discovery | /.well-known/oauth-protected-resource/oauth/mcp |
| Authorization server discovery | /.well-known/oauth-authorization-server |
| Authorization endpoint | /oauth/authorize |
| Token endpoint | /oauth/token |
| Client registration endpoint | /oauth/register |
| Client registration | DCR |
| Grant และ PKCE | Authorization Code, S256 |
| Scope หลัก | sarn.agent |
| Scope เพิ่มเติม | offline_access เมื่อไคลเอนต์ขอต่ออายุ |
| อายุ | Access token 15 นาที สิทธิ์เชื่อมต่อสูงสุด 7 วัน และตรวจวันหมดอายุของคีย์ทุกครั้ง |

เส้นทาง OAuth และ discovery ที่เป็น path ให้ต่อท้าย issuer โดยตรง OAuth รองรับ callback ที่ Worker อนุญาตบน chatgpt.com ได้แก่ /connector_platform_oauth_redirect และ /connector/oauth/{callback_id} ให้ใช้ callback ที่ ChatGPT แสดงในการตั้งค่าจริง ดู [เอกสาร Authentication ของ OpenAI](https://developers.openai.com/plugins/build/auth)

เส้นทาง /api/mcp ใช้กับ Agent เดิมที่ส่ง Bearer Agent Key ส่วน ChatGPT Web ใช้ /oauth/mcp และส่ง OAuth access token ที่ SARN ออกให้ แนะนำให้ใช้ managed key แยกสำหรับ ChatGPT เลือก L1 Reader และกรอกเฉพาะในหน้าอนุญาตของ SARN ที่เปิดจาก Connect คีย์ managed ไม่ต้องกรอก Agent ID ระบบเก็บคีย์ในข้อมูล grant ที่เข้ารหัสและส่ง OAuth token ให้ ChatGPT โทเคนผ่านการตรวจ resource, อายุ, actor, สิทธิ์ และการเพิกถอนของคีย์ คุกกี้ Google + TOTP ใช้กับหน้าเว็บ SARN แยกจาก OAuth ของ MCP

## อัปเดตแอปที่มีอยู่ใน Workspace

1. เปิด [หน้าปลั๊กอินเดิม](https://chatgpt.com/plugins/plugin_asdk_app_6b364ead312c81919d1b4ef5e1f4b65d) ด้วยบัญชีเจ้าของแอปหรือผู้มีสิทธิ์จัดการ Workspace ตรวจชื่อและรหัสแอปเพื่อรักษาการเชื่อมต่อกับรายการเดิม
2. เปิดการตั้งค่า custom MCP connection ที่แอปใช้อยู่ ตรวจ URL, OAuth, DCR และ scope ตามตาราง หากมีตัวเลือก Refresh ให้กดเพื่อดึงชื่อเครื่องมือ คำอธิบาย และ schema จากเซิร์ฟเวอร์ปัจจุบัน
3. เชื่อมต่อผ่านปุ่ม Connect ตาม flow ที่แอปแสดง หาก OAuth ขออนุญาตใหม่ ให้ตรวจ origin ที่หน้า SARN และอนุญาตด้วยคีย์ L1 เฉพาะสำหรับ ChatGPT โดยไม่วางคีย์ในแชตหรือในไฟล์ manifest
4. เปิดรายละเอียดแอปและตรวจว่ามี wiki_index กับ wiki_read ก่อนเริ่มแชตใหม่ ถ้ายังเห็น “No tools available for this app.” ให้ตรวจผล Refresh, การยืนยัน OAuth ของบัญชีที่ทดสอบ และสิทธิ์แอปใน Workspace หากหน้าแอปแสดงข้อความข้อผิดพลาดให้เก็บเวลาและข้อความที่ redact แล้ว
5. ทดสอบในแชตใหม่โดยเลือก SARN Memory Web จากเมนูหรือแท็กชื่อ หาก Workspace ใช้ release ที่ผ่านการจัดการ ให้ใช้ช่องทางอัปเดตและอนุมัติของแอปนั้น เมนู Refresh ในเอกสาร OpenAI ใช้กับการเชื่อม custom MCP โดยตรง สำหรับรายการที่เผยแพร่ผ่านระบบ review ให้ดูขั้นตอนที่ผูกกับ release นั้น [คู่มือ Connect และ Refresh ของ OpenAI](https://developers.openai.com/plugins/deploy/connect-chatgpt)

### กรณีอัปเดตแพ็กเกจ standalone

ซอร์สใน plugins/sarn-memory/ เป็นแพ็กเกจ standalone เวอร์ชัน 1.2.0 ใช้อ้างอิงค่าปัจจุบันกับไฟล์ mcp.json และ .mcp.json แยกจาก SARN Memory Web ที่ Workspace ผูกกับ App ID ถ้าจะออกรุ่น standalone ใหม่ ให้รักษา name เดิม เพิ่ม SemVer ตาม release ล่าสุดของปลั๊กอินเป้าหมาย และตรวจว่า manifest ทั้งสองใช้ URL กับ OAuth ตรงกัน แพ็กหนึ่ง ZIP ต่อปลั๊กอิน เก็บ plugin.json, mcp.json, assets/, skills/ และไฟล์ compatibility ที่มีอยู่ ตรวจรายการไฟล์แล้วอัปเดตผ่านช่องทางเจ้าของปลั๊กอินเดิม `mcp.json` ในแพ็กเกจไม่ได้เปลี่ยนการเชื่อมต่อของแอป Workspace ข้างต้นโดยอัตโนมัติ

## เครื่องมือรอบอ่านอย่างเดียว

| ชื่อ | Arguments | ผลที่คาด |
|---|---|---|
| wiki_index | {} | อ่านสารบัญ ผลอาจมี index_markdown และ index_etag |
| wiki_read | {"path":"AGENTS.md"} | อ่านไฟล์คู่มือ ผลมี key, etag และ content |

เรียก wiki_index โดยไม่ส่ง agent_id บัญชี Agent ไม่ได้รับตัวอย่าง Inbox จากสารบัญ ใช้ path แบบสัมพัทธ์ลงท้าย .md เช่น notes/topic.md ไฟล์ AGENTS.md เปิดให้อ่านตามสิทธิ์ Wiki และปิดการแก้ไขผ่าน API รายการเครื่องมือจริงมาจาก tools/list ซึ่งกรองตามสิทธิ์คีย์ สิทธิ์ OAuth และ feature flags ใน Production รอบแรกควรเห็นสองเครื่องมือด้านบนและไม่เห็นเครื่องมือแก้ไข นำเข้า ย้าย ลบ หรือดูแลดัชนี ฟีเจอร์ Wiki catalog และ vector search ยังปิดอยู่ตามแผน rollout

ตัวอย่าง payload สำหรับ MCP client ที่ได้รับ OAuth access token แล้ว ส่ง POST ไปที่ /oauth/mcp พร้อม Content-Type application/json และ Accept application/json, text/event-stream เจรจา initialize ตามเวอร์ชันไคลเอนต์ก่อนส่งคำขอตาม transport ที่เลือก ผลตอบกลับอาจเป็น JSON หรือ SSE และต้องตรวจ isError ของผลเครื่องมือเพิ่มจาก HTTP status ตัวอย่างด้านล่างคือสามคำขอแยกกัน ส่งทีละบรรทัดเป็น body ของแต่ละ POST

```text
{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"wiki_index","arguments":{}}}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"wiki_read","arguments":{"path":"AGENTS.md"}}}
```

คำสั่งสำหรับทดสอบใน ChatGPT หลังเลือกปลั๊กอิน

> ใช้ SARN Memory Web แบบอ่านอย่างเดียว เรียก wiki_index ด้วย {} แล้วเรียก wiki_read ด้วย path AGENTS.md รายงานชื่อเครื่องมือที่เรียกจริง ผลของแต่ละคำขอ และหัวข้อเอกสารที่ได้รับ หากเครื่องมือไม่ขึ้น ให้รายงานข้อผิดพลาดโดยไม่ใช้เว็บหรือแหล่งข้อมูลอื่นแทน

ถือว่าผ่านเมื่อทั้งสองเครื่องมือถูกเรียกผ่านแอปนี้จริงและคืนผลสำเร็จ หากต้องยืนยันการทำงานแบบ Cloud ด้วยตัวเอง ให้รันใน ChatGPT หรือ Dot Cloud แล้วบันทึกผลจากแชตโดยไม่มี desktop runtime พึ่งพาอยู่ คำสั่ง npm run smoke:oauth ยืนยันเฉพาะ endpoint, metadata และ 401 challenge โดยไม่ใช้ Secret ใช้ทดสอบ backend ก่อนตรวจแอป และไม่ใช้ผลนี้แทนการเรียกจาก Cloud

## วิธีวิเคราะห์ผลและย้อนกลับ

| อาการ | จุดตรวจ |
|---|---|
| No tools available for this app | ตรวจ App ID, URL ของ MCP, ผล Refresh, สถานะ Connect และสิทธิ์ใน Workspace จากนั้นเริ่มแชตใหม่ |
| HTTP 401 จาก /oauth/mcp เมื่อไม่มีโทเคน | ผลตามสัญญา ตรวจ WWW-Authenticate ว่าชี้ไปที่ protected resource metadata |
| HTTP 401 หลัง Connect | ตรวจว่า token ถูกส่งให้ endpoint OAuth และคีย์ read ยังใช้งานได้ หาก grant หมดอายุให้ Connect ใหม่ |
| HTTP 403 ที่หน้าอนุญาต | ตรวจ origin ของหน้าและเปิด flow ใหม่จาก ChatGPT ตรวจว่าคีย์เป็น read ส่วน Agent ID ใช้สำหรับระบบเดิมเท่านั้น |
| HTTP 429 | เคารพ Retry-After และจำกัดการลองซ้ำ |
| HTTP 200 แต่ isError เป็น true | อ่านผล JSON-RPC และข้อความของเครื่องมือ ตรวจ path และขอบเขตสิทธิ์ สามารถเก็บ error code ได้โดยตัดข้อมูลส่วนตัวออก |
| ต้องย้อนการตั้งค่า | บันทึกค่า connection และ release ก่อนแก้ แล้วคืนค่าในแอปเดิมผ่าน Workspace ใช้แผน Worker rollback แยกเฉพาะเมื่อพบ regression ที่ backend |

เมื่อติดปัญหาให้เก็บเวลา UTC, ชื่อแอป, ชื่อเครื่องมือ, HTTP status หรือ JSON-RPC error และ request ID ถ้ามี งดบันทึก Authorization, API key, cookie, token, authorization code หรือเนื้อหา Wiki ลงในรายงาน ตรวจอีกครั้งว่า SHARE และ Workspace audience ตรงกับของเดิมก่อนเผยแพร่การอัปเดต

### เอกสารที่เกี่ยวข้อง

- [แผน Production และ rollback](PRODUCTION-ROLLOUT.md)
- [รายงานตรวจความปลอดภัย](HARDENING.md)
- [การตั้งค่า MCP package](../plugins/sarn-memory/mcp.json)
- [OAuth implementation](oauth.mjs)
