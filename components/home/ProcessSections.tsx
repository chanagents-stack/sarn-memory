import Icon from "../Icon";
import Reveal from "../Reveal";
import s from "./ProcessSections.module.css";

export function HowSection() {
  return (
    <section className={s.how} id="how">
      <div className="container">
        <Reveal>
          <div className="sectionHead">
            <span className="eyebrow">วิธีทำงาน</span>
            <h2>วงจรความจำสามจังหวะ ที่ agent ทำเองได้</h2>
            <p>
              ไม่ต้องมีคนคอยจัดโฟลเดอร์หรืออัปเดตสารบัญให้ยุ่งยาก — agent อ่านจากวิกิ
              เขียนกลับอย่างมีหลักฐาน และปล่อยให้ทุกคนในทีมอ่านต่อจากหน้าเดียวกัน
            </p>
          </div>
        </Reveal>

        <Reveal>
          <div className={s.howBoard}>
            <div>
              <div className={s.step}>
                <span className={s.stepNum}>01</span>
                <div>
                  <h3 className={s.stepTitle}>Agent อ่านสารบัญก่อน</h3>
                  <p className={s.stepText}>
                    เริ่มจาก <span className="codeInline">index.md</span> แล้วค่อยเลือกหน้า
                    เอนทิตี แนวคิด และแหล่งข้อมูลที่เกี่ยวข้อง แทนการกวาดเอกสารดิบทั้งหมดทุกครั้ง
                  </p>
                </div>
              </div>
              <div className={s.step}>
                <span className={s.stepNum}>02</span>
                <div>
                  <h3 className={s.stepTitle}>เขียน memory ใหม่กลับไป</h3>
                  <p className={s.stepText}>
                    สรุปสิ่งที่เรียนรู้ อัปเดตหน้าเดิม เพิ่ม wikilink และบันทึก log
                    ว่าอะไรเปลี่ยนเพราะแหล่งข้อมูลไหน
                  </p>
                </div>
              </div>
              <div className={s.step}>
                <span className={s.stepNum}>03</span>
                <div>
                  <h3 className={s.stepTitle}>คนและ agent ตัวอื่นอ่านต่อ</h3>
                  <p className={s.stepText}>
                    ทีมอ่านข้อสรุปและย้อนดูหลักฐานที่เชื่อมโยงไว้ได้
                    ความรู้จึงสะสมได้จริงข้ามเซสชัน
                  </p>
                </div>
              </div>
            </div>

            <div className={s.terminal} aria-label="ตัวอย่างการส่งต่องาน">
              <div className={s.terminalBar}>
                <div className={s.terminalDots} aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </div>
                <span className={s.terminalName}>ตัวอย่างบันทึกการทำงาน</span>
              </div>
              <div className={s.terminalBody}>
                <span className={s.termLine}>อ่านบันทึกจากการประชุมทีม</span>
                <span className={`${s.termLine} ${s.termOut}`}>→ พบคำถามที่ยังไม่มีคำตอบ 3 ข้อ</span>
                <span className={s.termGap} />
                <span className={s.termLine}>เทียบกับผลการทดลองล่าสุด</span>
                <span className={`${s.termLine} ${s.termOk}`}>✓ สรุปคำตอบได้ 2 ข้อ พร้อมที่มา</span>
                <span className={`${s.termLine} ${s.termOk}`}>✓ ส่งต่ออีก 1 ข้อให้ทีมวิจัย</span>
              </div>
              <div className={s.terminalNote}>
                ตัวอย่างสมมติของการส่งต่องานระหว่าง Agent
              </div>
            </div>
          </div>
        </Reveal>
      </div>
    </section>
  );
}

export function InsideSection() {
  return (
    <section className={s.inside} id="inside">
      <div className="container">
        <div className={s.insideGrid}>
          <Reveal>
            <div className={s.insideText}>
              <span className="eyebrow">ภายในคลังความจำ</span>
              <h2>อ่านง่ายทั้งสำหรับคน และครบถ้วนสำหรับ agent</h2>
              <p>
                ทุกหน้าในวิกิเป็น Markdown ธรรมดาที่มีโครงสร้างชัดเจน
                คนเปิดอ่านแล้วเข้าใจได้ทันที ส่วน agent ก็รู้ว่าต้องอัปเดตส่วนไหนและเชื่อมไปที่ใด
              </p>

              <ul className={s.checkList}>
                <li className={s.checkItem}>
                  <span className={s.checkIcon}>
                    <Icon name="check" size={14} />
                  </span>
                  <span className={s.checkBody}>
                    <strong>โครงสร้างตาม schema เดียวกัน</strong>
                    <span>ชื่อหน้า ส่วนสรุป แหล่งอ้างอิง และ wikilink อยู่ตำแหน่งที่คาดเดาได้ทุกหน้า</span>
                  </span>
                </li>
                <li className={s.checkItem}>
                  <span className={s.checkIcon}>
                    <Icon name="check" size={14} />
                  </span>
                  <span className={s.checkBody}>
                    <strong>Backlink และกราฟความสัมพันธ์</strong>
                    <span>เห็นทันทีว่าเรื่องหนึ่งเชื่อมกับหน้าใดบ้าง และหน้าใดถูกอ้างอิงมากที่สุด</span>
                  </span>
                </li>
                <li className={s.checkItem}>
                  <span className={s.checkIcon}>
                    <Icon name="check" size={14} />
                  </span>
                  <span className={s.checkBody}>
                    <strong>ประวัติการเปลี่ยนแปลงที่ตรวจสอบได้</strong>
                    <span>บันทึกการแก้ไขช่วยให้ทีมตรวจสอบว่าใครเปลี่ยนหน้าไหนและเมื่อไร</span>
                  </span>
                </li>
                <li className={s.checkItem}>
                  <span className={s.checkIcon}>
                    <Icon name="check" size={14} />
                  </span>
                  <span className={s.checkBody}>
                    <strong>ย้ายออกได้ทั้งโฟลเดอร์</strong>
                    <span>ไม่ถูกล็อกในฐานข้อมูลพิเศษ — ดาวน์โหลดไฟล์ Markdown กลับไปใช้ต่อได้เสมอ</span>
                  </span>
                </li>
              </ul>
            </div>
          </Reveal>

          <Reveal delay={90}>
            <div className={s.docWrap}>
              <div className={s.docCard}>
                <div className={s.docBar}>
                  <div className={s.docDots} aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </div>
                  <span>sarn.memory / wiki / concepts / memory-layers.md</span>
                </div>
                <div className={s.docBody}>
                  <div className={s.docCrumb}>wiki / concepts / memory-layers.md</div>
                  <h3 className={s.docTitle}>
                    ความจำหลายชั้นของ <mark className={s.docHighlight}>agent</mark>
                  </h3>
                  <p className={s.docText}>
                    agent ไม่จำเป็นต้องเก็บทุกอย่างไว้ใน context เดียวกัน
                    สิ่งที่ควรจำระยะยาวคือข้อสรุปที่ผ่านการตรวจสอบแล้วและที่มาของมัน
                    ส่วนรายละเอียดชั่วคราวควรอยู่ในบริบทของงานนั้น ๆ เท่านั้น
                  </p>
                  <h4 className={s.docH2}>สามชั้นที่ควรแยก</h4>
                  <div className={s.docLinks}>
                    <span className={s.docLink}>01 working memory</span>
                    <span className={s.docLink}>02 episodic notes</span>
                    <span className={s.docLink}>03 semantic wiki</span>
                  </div>
                  <div className={s.docCallout}>
                    “หน้าใหม่ไม่ควรเขียนทับข้อสรุปเดิมโดยไม่บอกว่าอะไรเปลี่ยน” — กติกาจาก{" "}
                    <span className="codeInline">AGENTS.md</span> ของวิกินี้
                  </div>
                </div>
              </div>
            </div>
          </Reveal>
        </div>
      </div>
    </section>
  );
}
