import type { Metadata } from "next";
import Link from "next/link";
import Icon from "@/components/Icon";
import Reveal from "@/components/Reveal";
import ConnectTabs from "@/components/connect/ConnectTabs";
import s from "./connect.module.css";

export const metadata: Metadata = {
  title: "เชื่อมต่อ",
  description:
    "คู่มือเชื่อมต่อ SARN กับ Agent API, Karpathy LLM Wiki Plugin for Obsidian และ Cloudflare Worker + R2 พร้อมแผน Google Auth ที่ยังเป็นแบบร่าง",
};

export default function ConnectPage() {
  return (
    <main className={s.page}>
      <section className={s.hero} aria-labelledby="connect-title">
        <div className="container">
          <div className={s.crumbs}>
            <Link href="/">หน้าแรก</Link>
            <span>/</span>
            <span>เชื่อมต่อ</span>
          </div>

          <div className={s.heroGrid}>
            <div className={s.heroCopy}>
              <span className="eyebrow">พิมพ์เขียวการเชื่อมต่อ</span>
              <h1 id="connect-title">
                ต่อ agent, Obsidian และ Cloudflare เข้ากับ<span className={s.accent}>ความจำเดียว</span>
              </h1>
              <p>
                หน้านี้รวมแผนการเชื่อมต่อทั้งหมดของ SARN ไว้ในที่เดียว — agent อ่านและเขียนผ่าน
                Worker API, Obsidian เปิด vault เดียวกัน และไฟล์ทั้งหมดอยู่บน Cloudflare R2
                ส่วนการเข้าสู่ระบบใช้ Google Auth
              </p>
              <div className={s.heroActions}>
                <a href="#setup" className="btn btnPrimary">
                  เริ่มดูวิธีเชื่อมต่อ
                  <span className="btnArrow">
                    <Icon name="arrowDown" size={14} />
                  </span>
                </a>
                <Link href="/wiki/" className="btn btnGhost">
                  ลอง Wiki เดโม
                </Link>
              </div>
            </div>

            <div className={s.blueprint} aria-label="สรุปสถานะการเชื่อมต่อ">
              <div className={s.bpHead}>
                <span>Connection blueprint</span>
                <span className="tag tagAccent">ภาพรวม</span>
              </div>
              <div className={s.bpRow}>
                <span className={s.bpIcon}>
                  <Icon name="worker" size={17} />
                </span>
                <div className={s.bpBody}>
                  <strong>Cloudflare Worker + Assets</strong>
                  <small>
                    เสิร์ฟหน้าเว็บและ API เดียวกัน · สถานะ: <code>worker.ts</code>{" "}
                    พร้อมในโปรเจกต์
                  </small>
                </div>
                <span className={`tag tagOk ${s.bpTag}`}>config พร้อม</span>
              </div>
              <div className={s.bpRow}>
                <span className={s.bpIcon}>
                  <Icon name="cloud" size={17} />
                </span>
                <div className={s.bpBody}>
                  <strong>Cloudflare R2</strong>
                  <small>
                    bucket <code>sarn-memory-wiki</code> · เก็บ <code>wiki/</code>,{" "}
                    <code>raw/</code> และ <code>log.md</code>
                  </small>
                </div>
                <span className={`tag ${s.bpTag}`}>planned</span>
              </div>
              <div className={s.bpRow}>
                <span className={s.bpIcon}>
                  <Icon name="google" size={16} />
                </span>
                <div className={s.bpBody}>
                  <strong>Google Auth</strong>
                  <small>
                    OAuth 2.0 → ตรวจ ID token ที่ Worker → ออก HttpOnly session
                  </small>
                </div>
                <span className={`tag tagAccent ${s.bpTag}`}>แบบร่าง</span>
              </div>
              <div className={s.bpRow}>
                <span className={s.bpIcon}>
                  <Icon name="vault" size={17} />
                </span>
                <div className={s.bpBody}>
                  <strong>Karpathy LLM Wiki Plugin</strong>
                  <small>
                    ปลั๊กอินชุมชนสำหรับ Obsidian · ใช้โฟลเดอร์ <code>wiki/</code>{" "}
                    ชุดเดียวกัน
                  </small>
                </div>
                <span className={`tag ${s.bpTag}`}>ภายนอก</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className={s.archSection} id="architecture" aria-labelledby="arch-title">
        <div className="container">
          <Reveal>
            <div className="sectionHead">
              <span className="eyebrow">สถาปัตยกรรม</span>
              <h2 id="arch-title">ประตูเดียว ชุดไฟล์เดียว หลายทางเข้า</h2>
              <p>
                ไม่ว่า agent หรือคนจะเข้ามาจากทางไหน ทุกอย่างต้องผ่าน Worker
                และลงเอยที่ไฟล์ Markdown ชุดเดียวกันใน R2 — ทำให้ความจำไม่แตกเป็นหลายสำเนา
              </p>
            </div>
          </Reveal>

          <Reveal>
            <div className={s.archBoard}>
              <article className={s.archNode}>
                <span className={s.archIcon}>
                  <Icon name="layers" size={19} />
                </span>
                <div className={s.archKicker}>ต้นทาง</div>
                <h3 className={s.archTitle}>Agent · Obsidian · เว็บ</h3>
                <p className={s.archDesc}>
                  agent เรียก API, Obsidian เปิด vault เดียวกัน และคนอ่านผ่านหน้าเว็บ
                  โดยทุกฝ่ายเห็นหน้า Wiki ชุดเดียวกัน
                </p>
                <div className={s.archChips}>
                  <span className={s.archChip}>AGENTS.md</span>
                  <span className={s.archChip}>wiki/</span>
                  <span className={s.archChip}>raw/</span>
                </div>
              </article>

              <div className={s.archArrow} aria-hidden="true">
                <span>
                  <Icon name="arrowRight" size={16} />
                </span>
              </div>

              <article className={`${s.archNode} ${s.archNodeCore}`}>
                <span className={s.archIcon}>
                  <Icon name="worker" size={19} />
                </span>
                <div className={s.archKicker}>ประตูเดียว</div>
                <h3 className={s.archTitle}>Cloudflare Worker</h3>
                <p className={s.archDesc}>
                  เสิร์ฟหน้าเว็บ static export, ตรวจเซสชัน Google, อ่านและเขียนไฟล์ใน R2
                  และตอบ 503 สำหรับ /api/* ที่ยังไม่เปิดใช้งาน
                </p>
                <div className={s.archChips}>
                  <span className={s.archChip}>ASSETS</span>
                  <span className={s.archChip}>WIKI_BUCKET</span>
                  <span className={s.archChip}>/api/* → 503</span>
                </div>
              </article>

              <div className={s.archArrow} aria-hidden="true">
                <span>
                  <Icon name="arrowRight" size={16} />
                </span>
              </div>

              <article className={s.archNode}>
                <span className={s.archIcon}>
                  <Icon name="cloud" size={19} />
                </span>
                <div className={s.archKicker}>แหล่งความจริง</div>
                <h3 className={s.archTitle}>Cloudflare R2</h3>
                <p className={s.archDesc}>
                  บัคเก็ตเดียวเก็บไฟล์ Markdown ทั้งวิกิ แหล่งข้อมูลต้นทาง และ log
                  ของการเปลี่ยนแปลงทุกครั้ง
                </p>
                <div className={s.archChips}>
                  <span className={s.archChip}>wiki/index.md</span>
                  <span className={s.archChip}>wiki/concepts/*.md</span>
                  <span className={s.archChip}>raw/</span>
                </div>
              </article>
            </div>
          </Reveal>

          <Reveal delay={80}>
            <div className={s.gateRow}>
              <div className={s.gateCard}>
                <span className={s.gateIcon}>
                  <Icon name="google" size={17} />
                </span>
                <div className={s.gateBody}>
                  <strong>ด่านตรวจสิทธิ์: Google Auth</strong>
                  <p>
                    ผู้ใช้ยืนยันตัวตนกับ Google → Worker ตรวจ ID token และรายการอีเมลที่อนุญาต
                    → ออก HttpOnly session ให้เว็บและ agent ใช้ต่อ
                  </p>
                </div>
                <span className="tag tagAccent">แบบร่าง</span>
              </div>
              <div className={s.gateNote}>
                <Icon name="info" size={15} />
                <span>
                  สถานะปัจจุบัน: Worker ในโปรเจกต์ยังเป็นโครงที่ตอบ 503 สำหรับทุกเส้นทาง
                  <code className={s.inlineCode}>/api/*</code> และยังไม่ได้ deploy เข้าบัญชี Cloudflare
                  จึงยังไม่มีการอ่านเขียน R2 หรือออกเซสชันจริง
                </span>
              </div>
            </div>
          </Reveal>
        </div>
      </section>

      <section className={s.setupSection} id="setup" aria-labelledby="setup-title">
        <div className="container">
          <Reveal>
            <div className="sectionHead">
              <span className="eyebrow">วิธีเชื่อมต่อ</span>
              <h2 id="setup-title">เลือกทางที่คุณอยากเริ่มก่อน</h2>
              <p>
                ทั้งสามทางใช้ไฟล์และโครงสร้างชุดเดียวกัน — ตัวอย่างด้านล่างเป็นแนวทางตั้งค่าสำหรับ
                การ deploy จริง ไม่ใช่การเชื่อมต่อที่เกิดขึ้นแล้วในเดโมนี้
              </p>
            </div>
          </Reveal>
          <Reveal>
            <div id="obsidian" className={s.anchorTarget}>
              <ConnectTabs />
            </div>
          </Reveal>
        </div>
      </section>

      <section className={s.authSection} id="auth" aria-labelledby="auth-title">
        <div className="container">
          <div className={s.authGrid}>
            <Reveal>
              <div className={s.authCopy}>
                <span className="eyebrow">Google Auth</span>
                <h2 id="auth-title">ใช้ Google Auth แทนรหัสผ่านและ 2FA ทางอีเมล</h2>
                <p>
                  เราเปลี่ยนแนวทางการเข้าสู่ระบบมาใช้บัญชี Google เพื่อลดภาระการเก็บรหัสผ่าน
                  และไม่ต้องส่งรหัส OTP ทางอีเมลอีกต่อไป — ผู้ใช้ยืนยันตัวตนกับ Google โดยตรง
                  แล้ว Worker จึงออกเซสชันของ SARN ให้
                </p>

                <ol className={s.authSteps}>
                  <li className={s.authStep}>
                    <span className={s.authNum}>
                      <Icon name="user" size={17} />
                    </span>
                    <div>
                      <h3>
                        ผู้ใช้เลือกบัญชี Google <span className="tag tagAccent">แบบร่าง</span>
                      </h3>
                      <p>
                        หน้าเว็บพาไปที่ Google OAuth consent แล้วรับ authorization code
                        กลับมาที่ <span className="codeInline">/api/auth/google/callback</span>
                      </p>
                    </div>
                  </li>
                  <li className={s.authStep}>
                    <span className={s.authNum}>
                      <Icon name="shield" size={17} />
                    </span>
                    <div>
                      <h3>
                        Worker ตรวจ ID token <span className="tag tagAccent">แบบร่าง</span>
                      </h3>
                      <p>
                        ตรวจลายเซ็น ผู้ออก token วันหมดอายุ และอีเมลว่าอยู่ในรายการที่อนุญาต
                        ก่อนสร้างเซสชัน
                      </p>
                    </div>
                  </li>
                  <li className={s.authStep}>
                    <span className={s.authNum}>
                      <Icon name="key" size={17} />
                    </span>
                    <div>
                      <h3>
                        ออก HttpOnly session cookie <span className="tag tagAccent">แบบร่าง</span>
                      </h3>
                      <p>
                        เว็บและ API ใช้เซสชันเดียวกันโดยไม่เก็บ token ใน localStorage
                        และไม่เก็บรหัสผ่านของผู้ใช้ในระบบ
                      </p>
                    </div>
                  </li>
                </ol>

                <div className={s.authEnv} aria-label="ค่าที่ต้องตั้งบน Worker">
                  <span>GOOGLE_CLIENT_ID</span>
                  <span>GOOGLE_CLIENT_SECRET</span>
                  <span>SESSION_SECRET</span>
                  <span>ALLOWED_GOOGLE_EMAILS</span>
                </div>
              </div>
            </Reveal>

            <Reveal delay={90}>
              <div className={s.mockWrap}>
                <div className={s.mockWindow} aria-label="ตัวอย่างหน้าจอเข้าสู่ระบบด้วย Google ที่ยังไม่ทำงาน">
                  <div className={s.mockBar}>
                    <div className={s.mockDots} aria-hidden="true">
                      <i />
                      <i />
                      <i />
                    </div>
                    <span className={s.mockUrl}>sarn-memory.&lt;subdomain&gt;.workers.dev/login</span>
                  </div>
                  <div className={s.mockBody}>
                    <span className={s.mockBadge}>
                      <Icon name="info" size={12} /> ตัวอย่างหน้าจอ · ยังไม่ทำงาน
                    </span>
                    <h3>เข้าสู่ระบบ SARN</h3>
                    <p>
                      ใช้บัญชี Google เพื่ออ่านและเขียน memory ในวิกิของคุณ
                      โดยไม่ต้องสร้างรหัสผ่านใหม่
                    </p>
                    <button type="button" className={s.mockGoogle} disabled aria-disabled="true">
                      <Icon name="google" size={19} />
                      ดำเนินการต่อด้วย Google
                    </button>
                    <p className={s.mockHint}>
                      ปุ่มนี้ถูกปิดไว้ในเดโม — ไม่มีการเรียก Google OAuth หรือส่งข้อมูลออกจากหน้านี้
                    </p>
                    <div className={s.mockFlow} aria-hidden="true">
                      <span>Google ID token</span>
                      <i>→</i>
                      <span>Worker ตรวจสิทธิ์</span>
                      <i>→</i>
                      <span>HttpOnly session</span>
                    </div>
                    <p className={s.mockNotice}>
                      เมื่อพร้อม deploy จริง ให้สร้าง OAuth 2.0 Client ID ใน Google Cloud Console,
                      ลงทะเบียน redirect URI ของ Worker และตั้งค่า secrets ทั้งสี่รายการด้านบน
                      จากนั้นจึงเปลี่ยน Worker จากโครง 503 มาเป็นตัวตรวจเซสชันจริง
                    </p>
                  </div>
                </div>
              </div>
            </Reveal>
          </div>
        </div>
      </section>

      <section className={s.bottomCta}>
        <div className="container">
          <Reveal>
            <div className={s.bottomCard}>
              <div>
                <h2>ลองอ่าน Wiki เดโม หรือดูหน้าจอ Google Auth ก่อนได้</h2>
                <p>
                  เดโมทำงานในเบราว์เซอร์โดยไม่ต้องเข้าสู่ระบบ ส่วนหน้าจอ Google Auth
                  แสดงวิธีทำงานที่ออกแบบไว้และรายการค่าที่ต้องตั้งก่อนเปิดใช้จริง
                </p>
              </div>
              <div className={s.bottomActions}>
                <Link href="/wiki/" className="btn btnPrimary">
                  เปิด Wiki เดโม <Icon name="arrowRight" size={15} />
                </Link>
                <Link href="/login/" className="btn btnGhost">
                  ดูหน้าเข้าสู่ระบบ <Icon name="arrowUpRight" size={14} />
                </Link>
              </div>
            </div>
          </Reveal>
        </div>
      </section>
    </main>
  );
}
