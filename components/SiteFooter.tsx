import Brand from "./Brand";
import { AccountLink } from "./Session";
import Icon from "./Icon";
import styles from "./SiteFooter.module.css";

const gistUrl =
  "https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f";
const pluginUrl = "https://community.obsidian.md/plugins/karpathywiki";

export default function SiteFooter() {
  return (
    <footer className={styles.footer}>
      <div className="container">
        <div className={styles.top}>
          <div className={styles.brandCol}>
            <Brand inverted />
            <p>
              LLM Wiki กลางสำหรับให้ agent อ่านและเขียนความจำเป็น Markdown
              ที่เชื่อมโยงกัน ทีมจึงตามที่มาและต่อยอดความรู้เดิมได้
            </p>
            <div className={styles.status}>
              <span className={styles.dot} aria-hidden="true" />
              Wiki เดโมใช้ข้อมูลจำลองเท่านั้น
            </div>
          </div>

          <div className={styles.cols}>
            <div className={styles.col}>
              <h3>สำรวจ</h3>
              <a href="/">หน้าแรก</a>
              <a href="/wiki/">Wiki เดโม</a>
              <a href="/connect/">แนวคิดการทำงาน</a>
              <AccountLink><a href="/login/">บัญชีผู้ใช้</a></AccountLink>
            </div>
            <div className={styles.col}>
              <h3>แนวคิด</h3>
              <a href={gistUrl} target="_blank" rel="noreferrer">
                LLM Wiki Pattern <Icon name="external" size={12} />
              </a>
              <a href={pluginUrl} target="_blank" rel="noreferrer">
                Karpathy LLM Wiki Plugin <Icon name="external" size={12} />
              </a>
              <a href="/#security">ความปลอดภัย &amp; สถานะ</a>
            </div>
            <div className={styles.col}>
              <h3>สถานะ</h3>
              <span className={styles.stat}>
                <i className={styles.ok} /> Wiki เดโม พร้อมใช้งาน
              </span>
              <span className={styles.stat}>
                <i className={styles.ok} /> Google Auth + 2FA
              </span>
              <span className={styles.stat}>
                <i className={styles.ok} /> คลังทีม · จำกัดสิทธิ์
              </span>
            </div>
          </div>
        </div>

        <div className={styles.bottom}>
          <span>© 2026 SARN · สร้างตามแนวคิด LLM Wiki</span>
          <span>
            ไม่มีความเกี่ยวข้องกับ Obsidian, Google หรือ Cloudflare —
            เป็นการอ้างอิงถึงเครื่องมือที่ใช้เชื่อมต่อ
          </span>
        </div>
      </div>
    </footer>
  );
}
