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
                <h2 className={s.obsTitle}>มองเห็นความเชื่อมโยงของโน้ตใน Obsidian</h2>
                <p className={s.obsText}>
                  เมื่อเก็บความรู้เป็น Markdown คุณอ่านเนื้อหาและตามลิงก์ระหว่างหน้าได้ใน Obsidian เช่นเดียวกับโน้ตอื่น ๆ ของคุณ
                </p>

                <ul className={s.obsList}>
                  <li>
                    <Icon name="check" size={15} />
                    <span>อ่านหน้า Wiki ในมุมมองเดียวกับโน้ตของคุณ พร้อมกราฟและ backlink</span>
                  </li>
                  <li>
                    <Icon name="check" size={15} />
                    <span>ย้อนดูว่าหน้าไหนอ้างถึงแนวคิดเดียวกัน</span>
                  </li>
                  <li>
                    <Icon name="check" size={15} />
                    <span>สำรวจความสัมพันธ์ระหว่างแหล่งข้อมูลกับข้อสรุปของทีม</span>
                  </li>
                </ul>

                <div className={s.obsActions}>
                  <a className="btn btnPrimary" href={pluginUrl} target="_blank" rel="noreferrer">
                    ดูปลั๊กอินบน Obsidian Community <Icon name="external" size={15} />
                  </a>
                  <Link href="/connect/#obsidian" className="btn btnGhost">
                    ดูแนวคิดการทำงาน <Icon name="arrowRight" size={15} />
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
                </div>
                <div className={s.vaultFoot}>
                  <span>● vault ตัวอย่าง</span>
                  <span>เดโมไม่ซิงก์กับ Obsidian</span>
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
            <h2>เปิดให้ลองใช้ แยกคลังจริงไว้สำหรับผู้มีสิทธิ์</h2>
            <p>
              ทุกคนทดลองเขียน Wiki ได้ในเบราว์เซอร์ ส่วนคลังของทีมเปิดให้เฉพาะผู้ใช้และ Agent ที่ได้รับอนุญาตตามบทบาท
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
                      ยืนยันตัวตนสองขั้นตอน
                    </h3>
                    <p className={s.authText}>
                      บัญชีที่ได้รับอนุญาตใช้ Google และการยืนยันขั้นที่สองเพื่อเข้าสู่ระบบ
                    </p>
                  </div>
                </div>
                <div className={s.authStep}>
                  <span className={s.authNum}>
                    <Icon name="shield" size={17} />
                  </span>
                  <div>
                    <h3 className={s.authTitle}>
                      แยกสิทธิ์ของ Agent แต่ละตัว
                    </h3>
                    <p className={s.authText}>
                      ทีมกำหนดได้ว่า Agent ตัวไหนอ่าน แก้ไข หรือนำเข้าข้อมูลได้ และเพิกถอนสิทธิ์แยกกันได้
                    </p>
                  </div>
                </div>
                <div className={s.authStep}>
                  <span className={s.authNum}>
                    <Icon name="key" size={17} />
                  </span>
                  <div>
                    <h3 className={s.authTitle}>
                      ตรวจสอบที่มาของการแก้ไข
                    </h3>
                    <p className={s.authText}>
                      กฎของ Wiki ให้ระบุผู้เขียนต้นฉบับและผู้แก้ไขล่าสุด เพื่อให้ทีมตามที่มาของความรู้ได้
                    </p>
                  </div>
                </div>
              </div>
              <p className={s.secFoot}>
                <Link href="/connect/">ดูภาพรวมการทำงานของทีม</Link>
              </p>
            </div>
          </Reveal>

          <Reveal delay={90}>
            <div className={s.statusCard}>
              <div className={s.statusHead}>
                <span>สถานะบริการ</span>
                <b>เปิดใช้งานแล้ว</b>
              </div>
              <div className={s.statusRow}>
                <span className={`${s.statusIcon} ${s.statusIconOk}`}>
                  <Icon name="book" size={16} />
                </span>
                <div>
                  <span className={s.statusLabel}>Wiki สาธารณะ</span>
                  <span className={s.statusDesc}>
                    ใช้ข้อมูลจำลองเท่านั้น รีเฟรชแล้วกลับสู่ตัวอย่างเดิม
                  </span>
                </div>
                <span className={`${s.statusBadge} ${s.statusBadgeOk}`}>เดโม</span>
              </div>
              <div className={s.statusRow}>
                <span className={s.statusIcon}>
                  <Icon name="cloud" size={16} />
                </span>
                <div>
                  <span className={s.statusLabel}>คลังความรู้ของทีม</span>
                  <span className={s.statusDesc}>
                    อ่านและบันทึกข้อมูลจริงตามสิทธิ์ของแต่ละบัญชี
                  </span>
                </div>
                <span className={`${s.statusBadge} ${s.statusBadgeOk}`}>จำกัดสิทธิ์</span>
              </div>
              <div className={s.statusRow}>
                <span className={s.statusIcon}>
                  <Icon name="google" size={15} />
                </span>
                <div>
                  <span className={s.statusLabel}>การจัดการ Agent API Key</span>
                  <span className={s.statusDesc}>
                    ผู้ดูแลสร้าง เปลี่ยน และเพิกถอนคีย์ได้จากหน้าเว็บ
                  </span>
                </div>
                <span className={`${s.statusBadge} ${s.statusBadgeOk}`}>พร้อมใช้</span>
              </div>
              <div className={s.statusFoot}>
                แม้เข้าสู่ระบบแล้ว หน้า Wiki เดโมก็ยังแยกจากคลังจริง
              </div>
            </div>
          </Reveal>
        </div>
      </div>
    </section>
  );
}
