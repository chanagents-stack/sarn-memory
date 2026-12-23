import Link from "next/link";
import Icon from "../Icon";
import Reveal from "../Reveal";
import s from "./ObsidianSecurity.module.css";

const pluginUrl = "https://community.obsidian.md/plugins/karpathywiki";

export function ObsidianSection() {
  return (
    <section className={s.obsidian} id="obsidian">
      <div className="container">
        <Reveal>
          <div className={s.obsWrap}>
            <div className={s.obsGrid}>
              <div>
                <span className="eyebrow">Obsidian-native</span>
                <h2 className={s.obsTitle}>เปิด Obsidian ไว้ข้าง ๆ แล้วดู agent เขียนวิกิให้</h2>
                <p className={s.obsText}>
                  โฟลเดอร์ <span className="codeInline">wiki/</span> เป็น vault เดียวกับที่คุณใช้อยู่แล้ว
                  ส่วนปลั๊กอิน{" "}
                  <strong>Karpathy LLM Wiki Plugin for Obsidian</strong>{" "}
                  ก็ทำงานกับโครงสร้างโฟลเดอร์ตามแนวคิดนี้ — {" "}
                  <span className="codeInline">raw/</span>, <span className="codeInline">index.md</span>,{" "}
                  <span className="codeInline">log.md</span> และหน้าเอนทิตีกับแนวคิด
                </p>

                <ul className={s.obsList}>
                  <li>
                    <Icon name="check" size={15} />
                    <span>อ่านหน้า Wiki ในมุมมองเดียวกับโน้ตของคุณ พร้อมกราฟและ backlink</span>
                  </li>
                  <li>
                    <Icon name="check" size={15} />
                    <span>วางโฟลเดอร์ <span className="codeInline">wiki/</span> เป็น top-level folder หรือเปิดเป็น vault แยกก็ได้</span>
                  </li>
                  <li>
                    <Icon name="check" size={15} />
                    <span>เมื่อเชื่อม Worker + R2 แล้ว การเปลี่ยนแปลงจากเว็บและ Obsidian จะใช้ไฟล์ต้นทางชุดเดียวกัน</span>
                  </li>
                </ul>

                <div className={s.obsActions}>
                  <a className="btn btnPrimary" href={pluginUrl} target="_blank" rel="noreferrer">
                    ดูปลั๊กอินบน Obsidian Community <Icon name="external" size={15} />
                  </a>
                  <Link href="/connect/#obsidian" className="btn btnGhost">
                    อ่านวิธีเชื่อมต่อ <Icon name="arrowRight" size={15} />
                  </Link>
                </div>
                <p className={s.obsNote}>
                  ปลั๊กอินนี้เป็นผลงานของชุมชนแยกจาก SARN — หน้านี้อ้างอิงถึงเพื่ออธิบายการทำงานร่วมกัน
                  และยังไม่มีการเชื่อมบัญชีอัตโนมัติในเดโม
                </p>
              </div>

              <div className={s.vaultCard} aria-label="ตัวอย่างโครงสร้าง vault ใน Obsidian">
                <div className={s.vaultTop}>
                  <div className={s.vaultDots} aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </div>
                  <span className={s.vaultName}>sarn-wiki — Obsidian vault</span>
                </div>
                <div className={s.vaultBody}>
                  <div className={`${s.treeRow} ${s.treeRowActive}`}>
                    <span>▾</span> <b>sarn-wiki/</b>
                  </div>
                  <div className={`${s.treeRow} ${s.treeRowDim} ${s.treeIndent}`}>
                    <span>▸</span> .obsidian/
                  </div>
                  <div className={`${s.treeFile} ${s.treeIndent}`}>
                    <span>raw/</span>
                    <span style={{ color: "#6f7869" }}>แหล่งข้อมูลต้นทาง</span>
                  </div>
                  <div className={`${s.treeRow} ${s.treeRowActive} ${s.treeIndent}`}>
                    <span>▾</span> <b>wiki/</b>
                  </div>
                  <div className={`${s.treeFile} ${s.treeFileActive} ${s.treeIndentDeep}`}>
                    <span>◇</span> index.md
                  </div>
                  <div className={`${s.treeRow} ${s.treeIndentDeep}`}>
                    <span>▸</span> concepts/ <span style={{ color: "#6f7869" }}>24</span>
                  </div>
                  <div className={`${s.treeRow} ${s.treeIndentDeep}`}>
                    <span>▸</span> entities/ <span style={{ color: "#6f7869" }}>18</span>
                  </div>
                  <div className={`${s.treeRow} ${s.treeIndentDeep}`}>
                    <span>▸</span> sources/ <span style={{ color: "#6f7869" }}>128</span>
                  </div>
                  <div className={`${s.treeFile} ${s.treeIndentDeep}`}>
                    <span>≡</span> log.md
                  </div>
                  <div className={s.vaultSep} />
                  <div className={s.vaultConfig}>
                    <div>
                      <span className={s.configKey}>wikiRoot</span>:{" "}
                      <span className={s.configVal}>&quot;wiki&quot;</span>
                    </div>
                    <div>
                      <span className={s.configKey}>sync</span>:{" "}
                      <span className={s.configVal}>&quot;r2://sarn-memory-wiki/wiki&quot;</span>
                    </div>
                    <div>
                      <span className={s.configKey}>plugin</span>:{" "}
                      <span className={s.configVal}>&quot;karpathywiki&quot;</span>
                    </div>
                  </div>
                </div>
                <div className={s.vaultFoot}>
                  <span>● vault ตัวอย่าง</span>
                  <span>การซิงก์จริงต้อง deploy Worker + R2 ก่อน</span>
                </div>
              </div>
            </div>
          </div>
        </Reveal>
      </div>
    </section>
  );
}

export function SecuritySection() {
  return (
    <section className={s.security} id="security">
      <div className="container">
        <Reveal>
          <div className="sectionHead">
            <span className="eyebrow">ความปลอดภัย &amp; สถานะ</span>
            <h2>Google Auth + TOTP 2FA พร้อมใน Worker — รอ deploy</h2>
            <p>
              Worker รองรับการเข้าสู่ระบบด้วยบัญชี Google ผ่าน OAuth 2.0 (Authorization Code + PKCE)
              ตรวจ ID token และบังคับยืนยันรหัส TOTP 6 หลักก่อนออกเซสชันที่ลงนามด้วย HMAC
              โดยไม่เก็บรหัสผ่านของผู้ใช้ไว้ในระบบ
            </p>
          </div>
        </Reveal>

        <div className={s.secGrid}>
          <Reveal>
            <div>
              <div className={s.authFlow}>
                <div className={s.authStep}>
                  <span className={s.authNum}>
                    <Icon name="user" size={17} />
                  </span>
                  <div>
                    <h3 className={s.authTitle}>
                      เลือกบัญชี Google <span className="tag tagAccent">OAuth 2.0 + PKCE</span>
                    </h3>
                    <p className={s.authText}>
                      ผู้ใช้กด “ดำเนินการต่อด้วย Google” แล้วยืนยันตัวตนกับ Google โดยตรง
                      SARN ไม่เห็นรหัสผ่านและไม่ต้องเก็บรหัสผ่าน
                    </p>
                  </div>
                </div>
                <div className={s.authStep}>
                  <span className={s.authNum}>
                    <Icon name="shield" size={17} />
                  </span>
                  <div>
                    <h3 className={s.authTitle}>
                      Worker ตรวจ ID token <span className="tag tagOk">ตรวจอีเมล</span>
                    </h3>
                    <p className={s.authText}>
                      Worker ตรวจผู้ออก token วันหมดอายุ และอีเมลว่าอยู่ในรายการที่อนุญาต
                      จากนั้นให้กรอกรหัส TOTP 6 หลักจากแอป Authenticator
                    </p>
                  </div>
                </div>
                <div className={s.authStep}>
                  <span className={s.authNum}>
                    <Icon name="key" size={17} />
                  </span>
                  <div>
                    <h3 className={s.authTitle}>
                      เซสชันแบบ HttpOnly cookie <span className="tag tagOk">TOTP 2FA</span>
                    </h3>
                    <p className={s.authText}>
                      เว็บและ API ใช้เซสชันเดียวกันเพื่อตรวจสิทธิ์ก่อนอ่านหรือเขียนไฟล์ใน R2
                      โดยไม่เก็บ token ไว้ใน localStorage
                    </p>
                  </div>
                </div>
              </div>
              <p className={s.secFoot}>
                ต้องการรายละเอียด OAuth, TOTP และค่าที่ต้องตั้งบน Worker?{" "}
                <Link href="/connect/#auth">ดูในหน้าเชื่อมต่อ</Link>
              </p>
            </div>
          </Reveal>

          <Reveal delay={90}>
            <div className={s.statusCard}>
              <div className={s.statusHead}>
                <span>สถานะเว็บนี้</span>
                <b>เดโมสาธารณะ</b>
              </div>
              <div className={s.statusRow}>
                <span className={`${s.statusIcon} ${s.statusIconOk}`}>
                  <Icon name="book" size={16} />
                </span>
                <div>
                  <span className={s.statusLabel}>Wiki เดโม — อ่าน/เขียนได้</span>
                  <span className={s.statusDesc}>
                    ทำงานในหน่วยความจำของเบราว์เซอร์ ข้อมูลรีเซ็ตเมื่อรีเฟรช
                  </span>
                </div>
                <span className={`${s.statusBadge} ${s.statusBadgeOk}`}>พร้อมใช้</span>
              </div>
              <div className={s.statusRow}>
                <span className={s.statusIcon}>
                  <Icon name="cloud" size={16} />
                </span>
                <div>
                  <span className={s.statusLabel}>Cloudflare Worker + R2</span>
                  <span className={s.statusDesc}>
                    มี config และโครง Worker ในโปรเจกต์แล้ว แต่ยังไม่ได้ deploy เข้าบัญชี Cloudflare
                  </span>
                </div>
                <span className={s.statusBadge}>รอ deploy</span>
              </div>
              <div className={s.statusRow}>
                <span className={s.statusIcon}>
                  <Icon name="google" size={15} />
                </span>
                <div>
                  <span className={s.statusLabel}>Google Auth + TOTP 2FA</span>
                  <span className={s.statusDesc}>
                    OAuth 2.0 PKCE, session cookie ที่ลงนามด้วย HMAC และ TOTP 2FA พร้อมใน Worker
                    — ต้อง deploy และตั้งค่า secrets ก่อนใช้งานจริง
                  </span>
                </div>
                <span className={s.statusBadge}>รอ deploy</span>
              </div>
              <div className={s.statusFoot}>
                หน้าเว็บนี้ไม่ส่งอีเมล ไม่เก็บรหัสผ่าน และไม่บันทึกไฟล์ขึ้นเซิร์ฟเวอร์ —{" "}
                <Link href="/connect/">ดูสถาปัตยกรรมทั้งหมด</Link>
              </div>
            </div>
          </Reveal>
        </div>
      </div>
    </section>
  );
}
