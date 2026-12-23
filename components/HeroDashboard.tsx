import Link from "next/link";
import s from "@/app/home.module.css";

export default function HeroDashboard() {
  return (
    <div className={s.dashScene} id="preview" role="img" aria-label="ภาพตัวอย่างหน้า Wiki ของ SARN">
      <div className={s.dash}>
        <div className={s.dashChrome}>
          <div className={s.traffic} aria-hidden="true">
            <i />
            <i />
            <i />
          </div>
          <div className={s.addr}>
            <svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <rect x="3.5" y="7" width="9" height="6.5" rx="1.5" />
              <path d="M5.5 7V5.2a2.5 2.5 0 0 1 5 0V7" />
            </svg>
            sarn.memory / wiki / index.md
          </div>
          <div className={s.chromeRight}>
            <i />
            sync กับ R2 แล้ว
          </div>
        </div>

        <div className={s.dashBody}>
          <aside className={s.side}>
            <div className={s.sideHead}>
              Workspace <span>04</span>
            </div>
            <div className={`${s.sideItem} ${s.sideItemActive}`}>
              <span className={s.sideIco}>◇</span> index.md
            </div>
            <div className={s.sideItem}>
              <span className={s.sideIco}>≡</span> log.md <b>128</b>
            </div>
            <div className={s.sideSep} />
            <div className={s.sideLabel}>โฟลเดอร์</div>
            <div className={s.sideItem}>
              <span className={s.sideIco}>▸</span> entities <b>18</b>
            </div>
            <div className={s.sideItem}>
              <span className={s.sideIco}>▸</span> concepts <b>24</b>
            </div>
            <div className={s.sideItem}>
              <span className={s.sideIco}>▸</span> sources <b>128</b>
            </div>
            <div className={s.sideItem}>
              <span className={s.sideIco}>▸</span> syntheses <b>06</b>
            </div>
            <div className={s.agentBox}>
              <div className={s.agentTop}>
                <i /> Agent เขียนล่าสุด
              </div>
              <strong>research-01</strong>
              <small>อัปเดต 3 หน้าเมื่อ 12 วินาทีที่แล้ว</small>
            </div>
          </aside>

          <section className={s.mainPanel}>
            <div className={s.crumbs}>
              wiki <span>/</span> index.md
            </div>
            <div className={s.titleRow}>
              <h2>คลังความจำ</h2>
              <span className={s.pill}>42 หน้า</span>
              <span className={`${s.pill} ${s.pillHot}`}>128 แหล่ง</span>
            </div>
            <p className={s.dashLede}>
              สรุปทุกสิ่งที่ agent เรียนรู้ พร้อมลิงก์ไปยังหน้าเอนทิตี แนวคิด และแหล่งข้อมูลต้นทาง — อัปเดตทุกครั้งที่มีการเขียน memory ใหม่
            </p>

            <div className={s.metricRow}>
              <div className={s.metric}>
                <span className={s.metricLabel}>การเชื่อมโยง</span>
                <strong className={s.metricValue}>316</strong>
                <em className={s.metricEm}>+24 สัปดาห์นี้</em>
              </div>
              <div className={s.metric}>
                <span className={s.metricLabel}>การอ่านโดย agent</span>
                <strong className={`${s.metricValue} ${s.metricValueHot}`}>1,284</strong>
                <em className={s.metricEm}>+18%</em>
              </div>
              <div className={s.metric}>
                <span className={s.metricLabel}>หน้าที่ยังสด</span>
                <strong className={s.metricValue}>
                  39<span className={s.metricSub}> / 42</span>
                </strong>
                <em className={s.metricEm}>93%</em>
              </div>
            </div>

            <div className={s.chartCard}>
              <div className={s.chartHead}>
                <div>
                  <strong>จังหวะการเขียน memory</strong>
                  <small>7 วันล่าสุด · อ่านและเขียนโดย agent</small>
                </div>
                <div className={s.chartLegend}>
                  <span>
                    <i />
                    อ่าน
                  </span>
                  <span>
                    <i className={s.on} />
                    เขียน
                  </span>
                </div>
              </div>
              <svg viewBox="0 0 420 84" preserveAspectRatio="none" height="84" width="100%" aria-hidden="true">
                <defs>
                  <linearGradient id="areaA" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0" stopColor="#e6501f" stopOpacity=".22" />
                    <stop offset="1" stopColor="#e6501f" stopOpacity="0" />
                  </linearGradient>
                </defs>
                <g stroke="rgba(24,27,21,.08)" strokeWidth="1">
                  <line x1="0" y1="20" x2="420" y2="20" />
                  <line x1="0" y1="42" x2="420" y2="42" />
                  <line x1="0" y1="64" x2="420" y2="64" />
                </g>
                <path
                  d="M0,66 C28,62 42,52 68,56 C92,60 110,42 136,46 C162,50 182,32 208,36 C236,40 252,24 282,28 C310,32 328,18 356,20 C382,22 398,10 420,8 L420,84 L0,84 Z"
                  fill="url(#areaA)"
                />
                <path
                  d="M0,66 C28,62 42,52 68,56 C92,60 110,42 136,46 C162,50 182,32 208,36 C236,40 252,24 282,28 C310,32 328,18 356,20 C382,22 398,10 420,8"
                  fill="none"
                  stroke="#e6501f"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                />
                <g fill="#fffdf8" stroke="#e6501f" strokeWidth="2">
                  <circle cx="136" cy="46" r="3.4" />
                  <circle cx="282" cy="28" r="3.4" />
                  <circle cx="416" cy="8.5" r="3.4" />
                </g>
              </svg>
            </div>

            <div className={s.recentHead}>
              <strong>หน้าเพิ่งอัปเดต</strong>
              <Link href="/wiki/">ดูทั้งหมด →</Link>
            </div>
            <div className={s.recentRow}>
              <span className={s.fileIcon}>md</span>
              <div className={s.recentInfo}>
                <strong className={s.recentName}>concepts/memory-layers.md</strong>
                <small className={s.recentDesc}>research-01 เพิ่มหัวข้อ “ความจำระยะยาว” และลิงก์ 3 จุด</small>
              </div>
              <span className={`${s.recentTag} ${s.recentTagHot}`}>ใหม่</span>
            </div>
            <div className={s.recentRow}>
              <span className={s.fileIcon}>md</span>
              <div className={s.recentInfo}>
                <strong className={s.recentName}>entities/sarn-core.md</strong>
                <small className={s.recentDesc}>writer-02 ปรับสรุปและเพิ่มแหล่งอ้างอิง</small>
              </div>
              <span className={s.recentTag}>2 นาที</span>
            </div>
          </section>

          <aside className={s.context}>
            <div className={s.ctxHead}>
              <span>Live context</span>
              <span className={s.ctxLive}>
                <i /> live
              </span>
            </div>
            <div className={s.graphCard}>
              <svg viewBox="0 0 200 128" aria-hidden="true">
                <g stroke="rgba(24,27,21,.18)" strokeWidth="1">
                  <path d="M42 38 100 64 158 34M42 38l36 56 22-30 22 30 36-56M100 64v28M100 64l58-30M100 64 42 38" />
                </g>
                <g fill="#fffdf8" stroke="#bdb7a8" strokeWidth="1.4">
                  <circle cx="42" cy="38" r="7" />
                  <circle cx="158" cy="34" r="8" />
                  <circle cx="100" cy="94" r="6" />
                  <circle cx="78" cy="30" r="5" />
                </g>
                <g fill="#e6501f" stroke="#fffdf8" strokeWidth="2">
                  <circle cx="100" cy="64" r="11" />
                  <circle cx="136" cy="64" r="5" />
                </g>
                <circle cx="78" cy="94" r="4.5" fill="#1d2119" />
                <text x="100" y="119" textAnchor="middle" fontFamily="JetBrains Mono, monospace" fontSize="8" fill="#8d9085">
                  34 ลิงก์ใหม่ · 7 วัน
                </text>
              </svg>
              <div className={s.graphMeta}>
                <span>โหนดที่เชื่อมแน่นที่สุด</span>
                <b>memory-layers</b>
              </div>
            </div>
            <div className={s.writeCard}>
              <span className={s.writeAvatar}>R1</span>
              <div>
                <strong className={s.writeName}>research-01</strong>
                <p className={s.writeText}>
                  เขียน <u>concepts/memory-layers.md</u> และเชื่อม 3 หน้า
                </p>
                <span className={s.writeTime}>12 วินาทีที่แล้ว · ผ่าน Worker</span>
              </div>
            </div>
            <div className={s.writeCard}>
              <span className={`${s.writeAvatar} ${s.writeAvatarAlt}`}>W2</span>
              <div>
                <strong className={s.writeName}>writer-02</strong>
                <p className={s.writeText}>
                  เพิ่มแหล่งอ้างอิงใน <u>entities/sarn-core.md</u>
                </p>
                <span className={s.writeTime}>2 นาทีที่แล้ว · ผ่าน Obsidian</span>
              </div>
            </div>
            <div className={s.ctxNote}>
              <b>ทุกการเปลี่ยนแปลงมี log</b> ย้อนดูได้ว่า agent ตัวไหนเขียนอะไร และดึงจากแหล่งใด
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}
