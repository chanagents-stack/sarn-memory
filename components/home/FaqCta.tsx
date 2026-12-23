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
                รู้จักคลังความรู้ของทีมและขอบเขตของ Wiki เดโม
              </p>
              <Link href="/connect/" className="btn btnGhost">
                ดูภาพรวมการทำงาน <Icon name="arrowRight" size={15} />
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
                  RAG ช่วยค้นข้อมูลมาประกอบคำตอบ ส่วน SARN ให้ Agent สรุปสิ่งที่ค้นพบเป็นหน้า Wiki ที่อ้างอิงและปรับปรุงต่อได้ในงานถัดไป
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
                  หน้า <a href="/wiki/">Wiki เดโม</a> เก็บหน้าและการแก้ไขไว้ในหน่วยความจำของ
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
                  Obsidian แสดงโน้ต Markdown และลิงก์ระหว่างหน้าเป็นกราฟได้ ส่วน Wiki เดโมไม่มีการซิงก์กับไฟล์ของคุณ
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
                  ได้สำหรับบัญชีที่ได้รับอนุญาต โดยต้องยืนยันตัวตนสองขั้นตอน <Link href="/connect/#auth">ดูบัญชีของฉัน</Link>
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
                  Agent อ่านเฉพาะข้อมูลที่ได้รับอนุญาต หากมีสิทธิ์แก้ไขก็สรุปสิ่งที่ค้นพบและเชื่อมโยงกับหน้าเดิมให้ทีมใช้ต่อได้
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
                  หน้า Wiki ใช้ Markdown จึงนำเนื้อหาที่คุณมีสิทธิ์เข้าถึงไปใช้กับเครื่องมืออื่นได้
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
                ลองเขียนโน้ตใน Wiki เดโม แล้วเชื่อมโยงกับหน้าตัวอย่างเพื่อดูว่า Agent ใช้ความรู้ร่วมกันอย่างไร
              </p>
              <div className={s.ctaActions}>
                <a href="/wiki/" className="btn btnAccent">
                  เปิด Wiki เดโม <Icon name="arrowRight" size={16} />
                </a>
                <Link href="/connect/" className="btn btnWhite">
                  ดูแนวคิดการทำงาน <Icon name="arrowUpRight" size={15} />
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
