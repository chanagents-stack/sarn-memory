import type { Metadata } from "next";
import Link from "next/link";
import Brand from "@/components/Brand";
import Icon from "@/components/Icon";
import s from "./login.module.css";

export const metadata: Metadata = {
  title: "เข้าสู่ระบบด้วย Google",
  description:
    "หน้าจอตัวอย่างการเข้าสู่ระบบ SARN ด้วย Google Auth ซึ่งยังไม่เปิดใช้งานจริงในเดโมนี้",
};

const checklist = [
  "สร้าง OAuth 2.0 Client ID ใน Google Cloud Console สำหรับ Web application",
  "ลงทะเบียน Authorized redirect URI เป็น https://<worker-domain>/api/auth/google/callback",
  "ตั้งค่า GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET และ SESSION_SECRET บน Cloudflare Worker",
  "กำหนดรายการอีเมลที่อนุญาต (allowlist) และตรวจ ID token ทุกครั้งก่อนออกเซสชัน",
];

export default function LoginPage() {
  return (
    <main className={s.page}>
      <div className={s.wrap}>
        <div className={s.crumbs}>
          <Link href="/">หน้าแรก</Link>
          <span>/</span>
          <span>เข้าสู่ระบบ</span>
        </div>

        <div className={s.card}>
          <section className={s.authPanel} aria-labelledby="login-title">
            <div className={s.brandRow}>
              <Brand />
              <span className="tag tagAccent">แบบร่าง · ยังไม่ทำงาน</span>
            </div>

            <h1 id="login-title">เข้าสู่ระบบ SARN</h1>
            <p className={s.lead}>
              ในเวอร์ชันที่เปิดใช้งานจริง คุณจะเข้าสู่ระบบด้วยบัญชี Google
              เพื่ออ่านและเขียน memory ในวิกิของคุณ โดย SARN ไม่เก็บรหัสผ่านของผู้ใช้
            </p>

            <button type="button" className={s.googleBtn} disabled aria-disabled="true">
              <Icon name="google" size={20} />
              ดำเนินการต่อด้วย Google
            </button>
            <p className={s.googleNote}>
              <Icon name="info" size={15} />
              <span>
                ปุ่มนี้ยังไม่ทำงาน: เดโมยังไม่ได้ตั้งค่า Google OAuth Client
                และยังไม่มีระบบเซสชัน จึงไม่มีการส่งข้อมูลใด ๆ ไปยัง Google
                หรือบันทึกการเข้าสู่ระบบ
              </span>
            </p>

            <div className={s.divider}>หรือ</div>
            <Link href="/wiki/" className={s.guestLink}>
              <span>อ่าน Wiki เดโมโดยไม่ต้องเข้าสู่ระบบ</span>
              <Icon name="arrowRight" size={16} />
            </Link>

            <p className={s.privacy}>
              เมื่อเปิดใช้จริง ระบบจะขอเฉพาะข้อมูลพื้นฐานจาก Google (อีเมลและชื่อที่แสดง)
              แล้วออกเซสชันผ่าน HttpOnly cookie เท่านั้น
            </p>
          </section>

          <aside className={s.planPanel} aria-label="สิ่งที่ต้องตั้งค่าก่อนเปิดใช้ Google Auth">
            <div className={s.planHead}>
              <span>Google Auth · แผนติดตั้ง</span>
              <b>แบบร่าง</b>
            </div>
            <h2>กว่าจะกดปุ่มนี้ได้จริง ต้องมีอะไรบ้าง</h2>
            <p>
              หน้านี้เป็นหน้าจอตัวอย่างของ flow ที่ออกแบบไว้ — ไม่ใช่ระบบล็อกอินที่พร้อมใช้งาน
              การเปิดใช้จริงต้องเชื่อม OAuth กับ Worker และระบบบัญชีที่รองรับ
            </p>

            <ul className={s.planList}>
              {checklist.map((item) => (
                <li key={item}>
                  <Icon name="check" size={14} />
                  <span>{item}</span>
                </li>
              ))}
            </ul>

            <div className={s.codeBlock}>
              <div>
                <span className={s.codeKey}>GOOGLE_CLIENT_ID</span>=<span className={s.codeVal}>&lt;oauth-client-id&gt;</span>
              </div>
              <div>
                <span className={s.codeKey}>GOOGLE_CLIENT_SECRET</span>=<span className={s.codeVal}>&lt;secret&gt;</span>
              </div>
              <div>
                <span className={s.codeKey}>SESSION_SECRET</span>=<span className={s.codeVal}>&lt;random-32-bytes&gt;</span>
              </div>
              <div>
                <span className={s.codeKey}>ALLOWED_GOOGLE_EMAILS</span>=<span className={s.codeVal}>you@example.com</span>
              </div>
            </div>

            <p className={s.planFoot}>
              ดูลำดับการทำงานทั้งหมดได้ที่ <Link href="/connect/#auth">หน้าเชื่อมต่อ → Google Auth</Link>
            </p>
          </aside>
        </div>
      </div>
    </main>
  );
}
