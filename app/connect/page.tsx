import type { Metadata } from "next";
import Link from "next/link";
import Icon from "@/components/Icon";
import Reveal from "@/components/Reveal";
import AuthPanel from "@/components/connect/AuthPanel";
import s from "./connect.module.css";

export const metadata: Metadata = {
  title: "แนวคิดการทำงาน",
  description: "ทีมและ Agent ใช้ Wiki ร่วมกันอย่างไร ตั้งแต่ค้นข้อมูลไปจนถึงส่งต่อความรู้",
};

export default function ConnectPage() {
  return (
    <main className={s.page}>
      <section className={s.hero} aria-labelledby="connect-title">
        <div className="container">
          <div className={s.crumbs}>
            <Link href="/">หน้าแรก</Link>
            <span>/</span>
            <span>แนวคิดการทำงาน</span>
          </div>

          <div className={s.heroGrid}>
            <div className={s.heroCopy}>
              <span className="eyebrow">แนวคิดการทำงาน</span>
              <h1 id="connect-title">ให้ทีมและ Agent <span className={s.accent}>จำเรื่องเดียวกัน</span></h1>
              <p>เมื่อ Agent ตัวหนึ่งค้นพบคำตอบ ทีมเก็บข้อสรุปและที่มาไว้ใน Wiki เพื่อให้อีกคนเริ่มงานต่อได้โดยไม่ต้องอ่านบทสนทนาทั้งหมด</p>
              <div className={s.heroActions}>
                <a href="/wiki/" className="btn btnPrimary">ลองใช้ Wiki เดโม</a>
                <a href="#auth" className="btn btnGhost">บัญชีของฉัน</a>
              </div>
            </div>
            <div className={s.blueprint} aria-label="บทบาทในคลังความรู้">
              <div className={s.bpHead}>ใครทำอะไรได้บ้าง</div>
              {([
                ["user", "ทีม", "กำหนดหัวข้อและตัดสินใจว่าจะเก็บความรู้อะไรไว้"],
                ["book", "Agent", "ค้น อ่าน และปรับปรุงหน้า Wiki ตามสิทธิ์ที่ได้รับ"],
                ["shield", "ผู้ดูแล", "กำหนดขอบเขตงานและจัดการสิทธิ์ราย Agent"],
                ["vault", "ผู้เยี่ยมชม", "สำรวจข้อมูลจำลองได้โดยไม่แตะคลังจริง"],
              ] as const).map(([icon, role, description]) => (
                <div className={s.bpRow} key={role}>
                  <span className={s.bpIcon}><Icon name={icon} size={18} /></span>
                  <div className={s.bpBody}><strong>{role}</strong><small>{description}</small></div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      <section className={s.archSection} id="architecture" aria-labelledby="arch-title">
        <div className="container">
          <Reveal>
            <div className="sectionHead">
              <span className="eyebrow" id="setup">ตัวอย่างงานของทีม</span>
              <h2 id="arch-title">จากคำถามหนึ่งข้อ สู่ความรู้ที่ใช้ซ้ำได้</h2>
              <p>สมมติว่าทีมอยากรู้ว่าทำไมลูกค้าถึงขอเปลี่ยนสินค้า</p>
            </div>
          </Reveal>

          <Reveal>
            <div className={s.archBoard}>
              <article className={s.archNode}>
                <span className={s.archIcon}>
                  <Icon name="layers" size={19} />
                </span>
                <div className={s.archKicker}>01 · ค้นหา</div>
                <h3 className={s.archTitle}>อ่านสิ่งที่ทีมรู้แล้ว</h3>
                <p className={s.archDesc}>Agent อ่านบันทึกที่ได้รับอนุญาต แล้วเทียบเหตุผลที่ลูกค้าให้ไว้กับข้อสรุปเดิม</p>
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
                <div className={s.archKicker}>02 · สรุป</div>
                <h3 className={s.archTitle}>เชื่อมข้อค้นพบกับที่มา</h3>
                <p className={s.archDesc}>ถ้าลูกค้าหลายคนเลือกขนาดผิด ผู้เขียนก็เพิ่มข้อสังเกตใน Wiki พร้อมลิงก์ไปยังหลักฐานและชื่อผู้เขียน</p>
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
                <div className={s.archKicker}>03 · ส่งต่อ</div>
                <h3 className={s.archTitle}>นำไปปรับปรุงงาน</h3>
                <p className={s.archDesc}>ทีมสินค้าใช้ข้อสรุปนั้นปรับตารางขนาด แล้วกลับมาบันทึกผลให้ทีมอื่นเรียนรู้ต่อ</p>
              </article>
            </div>
          </Reveal>

          <div id="obsidian" className={s.gateRow}>
            <div className={s.gateCard}>
              <span className={s.gateIcon}><Icon name="vault" size={18} /></span>
              <div className={s.gateBody}>
                <strong>มองความสัมพันธ์ผ่าน Obsidian</strong>
                <p>หน้า Wiki เป็น Markdown จึงอ่านเป็นโน้ตและตามลิงก์ระหว่างแนวคิดได้</p>
              </div>
            </div>
            <div className={s.gateNote}>Wiki เดโมใช้ข้อมูลชั่วคราวในแท็บนี้เท่านั้น ไม่มีการซิงก์กับคลังจริงหรือ Obsidian</div>
          </div>
        </div>
      </section>

      <section className={s.authSection} id="auth" aria-labelledby="auth-title">
        <div className="container">
          <div className={s.authGrid}>
            <Reveal>
              <div className={s.authCopy}>
                <span className="eyebrow">สำหรับผู้มีสิทธิ์</span>
                <h2 id="auth-title">เข้าสู่พื้นที่ของทีม</h2>
                <p>บัญชีที่ได้รับอนุญาตใช้การยืนยันตัวตนสองขั้นตอน ผู้ดูแลจัดการสิทธิ์ของ Agent แต่ละตัวได้จากหน้าเดียว</p>
                <Link href="/connect/keys/" className="btn btnGhost">จัดการ Agent API Key</Link>
              </div>
            </Reveal>

            <Reveal delay={90}>
              <div className={s.mockWrap}>
                <div className={s.mockWindow} aria-label="เข้าสู่ระบบ SARN ด้วย Google และ TOTP 2FA">
                  <div className={s.mockBar}>
                    <div className={s.mockDots} aria-hidden="true">
                      <i />
                      <i />
                      <i />
                    </div>
                    <span className={s.mockUrl}>SARN · บัญชีผู้ใช้</span>
                  </div>
                  <AuthPanel />
                </div>
              </div>
            </Reveal>
          </div>
        </div>
      </section>
    </main>
  );
}
