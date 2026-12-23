import Link from "next/link";
import Icon from "../Icon";
import Reveal from "../Reveal";
import s from "./FaqCta.module.css";

export function FaqSection() {
  return (
    <section className={s.faq} id="faq">
      <div className="container">
        <div className={s.faqGrid}>
          <Reveal>
            <div className={s.faqIntro}>
              <span className="eyebrow">คำถามที่พบบ่อย</span>
              <h2>อยากรู้ก่อนเริ่มใช้?</h2>
              <p>
                สรุปคำตอบสั้น ๆ เกี่ยวกับแนวคิด LLM Wiki, สิ่งที่ทำงานได้ในเดโมนี้
                และส่วนไหนที่ยังเป็นแผนสำหรับการ deploy จริง
              </p>
              <Link href="/connect/" className="btn btnGhost">
                ดูคู่มือเชื่อมต่อทั้งหมด <Icon name="arrowRight" size={15} />
              </Link>
            </div>
          </Reveal>

          <Reveal delay={80}>
            <div className={s.faqList}>
              <details className={s.faqItem} open>
                <summary className={s.faqQ}>
                  SARN ต่างจาก RAG อย่างไร?
                  <span className={s.faqPlus} aria-hidden="true">
                    <Icon name="plus" size={14} />
                  </span>
                </summary>
                <p className={s.faqA}>
                  RAG จะค้นเอกสารดิบใหม่ทุกครั้งที่ถาม แล้วประกอบคำตอบโดยไม่เก็บอะไรกลับไป
                  ส่วน SARN ใช้แนวคิด LLM Wiki: agent อ่านแหล่งข้อมูลแล้วสรุปเขียนกลับเป็นหน้า
                  Markdown ที่เชื่อมโยงกัน ความรู้จึงถูกสะสมและอัปเดตต่อเนื่อง —
                  ดูภาพรวมได้ที่ <Link href="/connect/#architecture">แผนสถาปัตยกรรม</Link>
                </p>
              </details>

              <details className={s.faqItem}>
                <summary className={s.faqQ}>
                  ข้อมูลในเดโมนี้ถูกเก็บไว้ที่ไหน?
                  <span className={s.faqPlus} aria-hidden="true">
                    <Icon name="plus" size={14} />
                  </span>
                </summary>
                <p className={s.faqA}>
                  หน้า <Link href="/wiki/">Wiki เดโม</Link> เก็บหน้าและการแก้ไขไว้ในหน่วยความจำของ
                  เบราว์เซอร์เท่านั้น ไม่มีการส่งไฟล์ไปยังเซิร์ฟเวอร์หรือ Cloudflare R2
                  เมื่อรีเฟรชหน้าจะกลับเป็นชุดข้อมูลตัวอย่างเริ่มต้น
                </p>
              </details>

              <details className={s.faqItem}>
                <summary className={s.faqQ}>
                  ใช้ร่วมกับ Obsidian ได้อย่างไร?
                  <span className={s.faqPlus} aria-hidden="true">
                    <Icon name="plus" size={14} />
                  </span>
                </summary>
                <p className={s.faqA}>
                  วางโฟลเดอร์ <span className="codeInline">wiki/</span> เป็น vault หรือโฟลเดอร์หลักใน
                  Obsidian แล้วใช้ร่วมกับ Karpathy LLM Wiki Plugin for Obsidian ที่ทำงานบนโครงสร้าง
                  โฟลเดอร์ตามแนวคิดนี้ — ขั้นตอนตั้งค่าและข้อจำกัดอยู่ใน{" "}
                  <Link href="/connect/#obsidian">หัวข้อ Obsidian</Link>
                </p>
              </details>

              <details className={s.faqItem}>
                <summary className={s.faqQ}>
                  ตอนนี้เข้าสู่ระบบด้วย Google ได้หรือยัง?
                  <span className={s.faqPlus} aria-hidden="true">
                    <Icon name="plus" size={14} />
                  </span>
                </summary>
                <p className={s.faqA}>
                  ยังครับ หน้า <Link href="/login/">เข้าสู่ระบบ</Link> แสดงหน้าจอ Google Auth
                  เป็นตัวอย่างเท่านั้น ยังไม่มีการเรียก Google OAuth หรือออกเซสชันจริง
                  การเปิดใช้ต้องตั้งค่า OAuth Client ID/Secret และระบบเซสชันบน Worker ก่อน —
                  รายละเอียดอยู่ใน <Link href="/connect/#auth">หัวข้อความปลอดภัย</Link>
                </p>
              </details>

              <details className={s.faqItem}>
                <summary className={s.faqQ}>
                  Agent จะอ่านและเขียน memory ได้อย่างไร?
                  <span className={s.faqPlus} aria-hidden="true">
                    <Icon name="plus" size={14} />
                  </span>
                </summary>
                <p className={s.faqA}>
                  ในแผนจริง agent เรียก API บน Cloudflare Worker เพื่ออ่านหน้าจาก R2
                  และเขียนกลับพร้อมตรวจ schema โดยทุกการเขียนจะอัปเดต{" "}
                  <span className="codeInline">index.md</span> และ{" "}
                  <span className="codeInline">log.md</span> ด้วย ในเดโมนี้คุณลองเขียนผ่าน
                  หน้าจอ Wiki ได้ แต่ไม่ได้เชื่อมต่อ API จริง
                </p>
              </details>

              <details className={s.faqItem}>
                <summary className={s.faqQ}>
                  ย้ายข้อมูลออกจาก SARN ได้ไหม?
                  <span className={s.faqPlus} aria-hidden="true">
                    <Icon name="plus" size={14} />
                  </span>
                </summary>
                <p className={s.faqA}>
                  ข้อมูลทั้งหมดออกแบบให้เป็นไฟล์ Markdown ธรรมดาใน R2 จึงคัดลอกหรือดาวน์โหลดทั้ง
                  โฟลเดอร์กลับไปใช้ต่อได้ทุกเมื่อ ในเดโมคุณคัดลอก Markdown ของแต่ละหน้าได้จาก
                  ปุ่มในหน้า Wiki
                </p>
              </details>
            </div>
          </Reveal>
        </div>
      </div>
    </section>
  );
}

export function CtaSection() {
  return (
    <section className={s.cta}>
      <div className="container">
        <Reveal>
          <div className={s.ctaCard}>
            <div className={s.ctaInner}>
              <span className={s.ctaKicker}>พร้อมสำหรับ agent ตัวแรกของคุณ</span>
              <h2 className={s.ctaTitle}>ให้ agent ตัวแรกของคุณเริ่มจำ</h2>
              <p className={s.ctaText}>
                ลองเดินดู Wiki เดโม อ่านหน้าแนวคิด และเขียน memory ของคุณเองในเบราว์เซอร์
                หรือไปดูแผนการเชื่อมต่อ Worker, R2 และ Google Auth ก่อนตัดสินใจ deploy
              </p>
              <div className={s.ctaActions}>
                <Link href="/wiki/" className="btn btnAccent">
                  เปิด Wiki เดโม <Icon name="arrowRight" size={16} />
                </Link>
                <Link href="/connect/" className="btn btnWhite">
                  วางแผนเชื่อมต่อ <Icon name="arrowUpRight" size={15} />
                </Link>
              </div>
              <p className={s.ctaNote}>
                เดโมนี้ไม่ต้องสมัครสมาชิกและไม่บันทึกข้อมูลลงเซิร์ฟเวอร์
              </p>
            </div>
          </div>
        </Reveal>
      </div>
    </section>
  );
}
