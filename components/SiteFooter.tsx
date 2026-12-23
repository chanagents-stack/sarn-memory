import Link from "next/link";
import Brand from "./Brand";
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
              ที่เชื่อมโยงกัน — เก็บใน Cloudflare R2 และเปิดดูได้ทั้งบนเว็บกับ
              Obsidian
            </p>
            <div className={styles.status}>
              <span className={styles.dot} aria-hidden="true" />
              Wiki เดโมแยกจากข้อมูลจริงใน API
            </div>
          </div>

          <div className={styles.cols}>
            <div className={styles.col}>
              <h3>สำรวจ</h3>
              <Link href="/">หน้าแรก</Link>
              <Link href="/wiki/">Wiki เดโม</Link>
              <Link href="/connect/">เชื่อมต่อ &amp; Cloudflare</Link>
              <Link href="/login/">เข้าสู่ระบบด้วย Google</Link>
            </div>
            <div className={styles.col}>
              <h3>แนวคิด</h3>
              <a href={gistUrl} target="_blank" rel="noreferrer">
                LLM Wiki Pattern <Icon name="external" size={12} />
              </a>
              <a href={pluginUrl} target="_blank" rel="noreferrer">
                Karpathy LLM Wiki Plugin <Icon name="external" size={12} />
              </a>
              <Link href="/#security">ความปลอดภัย &amp; สถานะ</Link>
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
                <i className={styles.ok} /> Worker · R2 · D1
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
