import Link from "next/link";
import Icon from "../Icon";
import Reveal from "../Reveal";
import s from "./BentoSection.module.css";

export default function BentoSection() {
  return (
    <section className={s.section} id="features">
      <div className="container">
        <Reveal>
          <div className="sectionHead">
            <span className="eyebrow">ทำไมต้อง LLM Wiki</span>
            <h2>ไม่ใช่แค่ RAG ที่ค้นแล้วลืม</h2>
            <p>
              แทนที่จะดึงเอกสารดิบมาใหม่ทุกครั้งที่ถาม LLM Wiki จะสรุปสิ่งที่เรียนรู้
              เขียนกลับเป็นหน้า Markdown ที่เชื่อมโยงกัน และค่อย ๆ อัปเดตความรู้ให้สดอยู่เสมอ
            </p>
          </div>
        </Reveal>

        <div className={s.grid}>
          <Reveal className={s.cellBig}>
            <article className={`${s.card} ${s.big}`}>
              <span className={s.iconBox}>
                <Icon name="spark" size={21} />
              </span>
              <div className={s.kicker}>จากแหล่งข้อมูล สู่ความจำระยะยาว</div>
              <h3 className={`${s.title} ${s.titleBig}`}>LLM เขียนวิกิให้เอง — คุณแค่ตั้งคำถามที่ดี</h3>
              <p className={s.text}>
                เมื่อมีแหล่งข้อมูลใหม่ agent จะอ่าน สรุป แล้วนำไปแทรกในหน้าเอนทิตี แนวคิด
                และบทสรุปที่เกี่ยวข้อง พร้อมจดว่าข้อมูลใหม่เสริมหรือขัดกับข้อสรุปเดิมตรงไหน
              </p>

              <div className={s.compare}>
                <div className={s.compareCol}>
                  <div className={s.compareHead}>
                    <span className={s.badgeBad}>RAG</span> ค้นใหม่ทุกครั้ง
                  </div>
                  <div className={s.compareFlow}>
                    <span>คำถาม</span>
                    <i className={s.flowArrow}>→</i>
                    <span>เอกสาร</span>
                    <i className={s.flowArrow}>→</i>
                    <span className={s.flowFade}>คำตอบที่หายไป</span>
                  </div>
                  <p className={s.compareText}>บริบทถูกประกอบใหม่ทุกเซสชัน ไม่มีการสะสมความรู้</p>
                </div>
                <div className={`${s.compareCol} ${s.compareGood}`}>
                  <div className={s.compareHead}>
                    <span className={s.badgeGood}>LLM WIKI</span> เขียนกลับและเชื่อมโยง
                  </div>
                  <div className={s.compareFlow}>
                    <span>แหล่งข้อมูล</span>
                    <i className={s.flowArrow}>→</i>
                    <span>หน้า Wiki</span>
                    <i className={s.flowArrow}>→</i>
                    <span>สารบัญ + กราฟ</span>
                  </div>
                  <p className={s.compareText}>ความรู้ถูกสรุป อัปเดต และเชื่อมกับหน้าเดิมอย่างต่อเนื่อง</p>
                </div>
              </div>
            </article>
          </Reveal>

          <Reveal className={s.cellAccent} delay={70}>
            <article className={`${s.card} ${s.accent}`}>
              <span className={s.iconBox}>
                <Icon name="clock" size={21} />
              </span>
              <div className={s.kicker}>ตรวจสอบย้อนหลังได้</div>
              <h3 className={s.title}>ทุกการเขียนมี log</h3>
              <p className={s.text}>
                รู้เสมอว่า agent ตัวไหนแก้หน้าไหน เมื่อไร และอ้างจากแหล่งใดมาก่อน
              </p>
              <div className={s.logLines}>
                <div className={s.logLine}>
                  <span className={s.logDot} /> research-01 → concepts/memory-layers.md
                </div>
                <div className={s.logLine}>
                  <span className={s.logDot} /> +3 wikilinks · +1 source
                </div>
              </div>
            </article>
          </Reveal>

          <Reveal className={s.cellHalf} delay={110}>
            <article className={s.card}>
              <span className={s.iconBox}>
                <Icon name="book" size={21} />
              </span>
              <div className={s.kicker}>Index-first</div>
              <h3 className={s.title}>สารบัญมาก่อน การค้นหาทีหลัง</h3>
              <p className={s.text}>
                <span className="codeInline">index.md</span> คือแผนที่ของทั้งวิกิ
                agent เริ่มอ่านจากตรงนี้แล้วค่อยเจาะหน้าเฉพาะเมื่อจำเป็น
              </p>
              <div className={s.storeRow}>
                <span className={s.storeChip}>index.md</span>
                <span className={s.storeChip}>→ 3 หน้า</span>
                <span className={s.storeChip}>→ 2 ลิงก์</span>
              </div>
            </article>
          </Reveal>

          <Reveal className={s.cellWide} delay={60}>
            <article className={s.card}>
              <span className={s.iconBox}>
                <Icon name="cloud" size={21} />
              </span>
              <div className={s.kicker}>Cloudflare-native</div>
              <h3 className={s.title}>เก็บไฟล์ใน R2 ขับเคลื่อนด้วย Worker</h3>
              <p className={s.text}>
                ไฟล์ Markdown อยู่ในบัคเก็ต R2 ส่วน Worker ทำหน้าที่เป็นประตูเดียวสำหรับ
                อ่าน เขียน และตรวจสิทธิ์ก่อนแตะข้อมูล
              </p>
              <div className={s.storeRow}>
                <span className={s.storeChip}>wiki/index.md</span>
                <span className={s.storeChip}>concepts/*.md</span>
                <span className={s.storeChip}>log.md</span>
              </div>
            </article>
          </Reveal>

          <Reveal className={s.cellWide} delay={100}>
            <article className={s.card}>
              <span className={s.iconBox}>
                <Icon name="vault" size={21} />
              </span>
              <div className={s.kicker}>Obsidian-native</div>
              <h3 className={s.title}>Obsidian เป็นหน้าต่างของคุณ</h3>
              <p className={s.text}>
                เปิดโฟลเดอร์ <span className="codeInline">wiki/</span> เป็น vault
                แล้วติดตามการเปลี่ยนแปลงผ่านกราฟและ backlink
                ขณะที่ agent ทำงานอยู่เบื้องหลัง
              </p>
              <Link href="/connect/#obsidian" className={s.cardLink}>
                ดูวิธีต่อกับ Karpathy LLM Wiki Plugin <Icon name="arrowRight" size={14} />
              </Link>
            </article>
          </Reveal>
        </div>
      </div>
    </section>
  );
}
