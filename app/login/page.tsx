import type { Metadata } from "next";
import Link from "next/link";
import Brand from "@/components/Brand";
import Icon from "@/components/Icon";
import s from "./login.module.css";

export const metadata: Metadata = {
  title: "เข้าสู่ระบบด้วย Google",
  description:
    "เข้าสู่ระบบ SARN ด้วย Google OAuth + TOTP 2FA ผ่าน Worker — แผงล็อกอินจริงอยู่ที่หน้าเชื่อมต่อ",
};

const checklist = [
  "สร้าง OAuth 2.0 Client ID ใน Google Cloud Console สำหรับ Web application",
  "ลงทะเบียน Authorized redirect URI เป็น https://<worker-domain>/api/auth/google/callback",
  "ตั้งค่า GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REDIRECT_URI และ SESSION_SECRET บน Cloudflare Worker",
  "กำหนด ALLOWED_EMAILS และ TOTP_SECRET_BASE32 (base32) สำหรับ Google Authenticator",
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
              <span className="tag tagOk">Google OAuth + TOTP 2FA</span>
            </div>

            <h1 id="login-title">เข้าสู่ระบบ SARN</h1>
            <p className={s.lead}>
              ใช้บัญชี Google เพื่ออ่านและเขียน memory ในวิกิของคุณ
              แล้วยืนยันตัวตนขั้นที่สองด้วยรหัส TOTP 6 หลักจากแอป Authenticator
              โดย SARN ไม่เก็บรหัสผ่านของผู้ใช้
            </p>

            <Link href="/connect/#auth" className={s.googleBtn}>
              <Icon name="google" size={20} />
              ไปที่แบบฟอร์มเข้าสู่ระบบ
            </Link>
            <p className={s.googleNote}>
              <Icon name="info" size={15} />
              <span>
                แผงล็อกอินจริงอยู่ในหน้า <Link href="/connect/#auth">เชื่อมต่อ → Google Auth</Link>{" "}
                และจะเรียก <code>/api/auth/google</code> บน Worker ที่ deploy แล้ว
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
              <b>ในโค้ด</b>
            </div>
            <h2>กว่าจะกดปุ่มนี้ได้จริง ต้องมีอะไรบ้าง</h2>
            <p>
              Worker รองรับ Google OAuth 2.0 PKCE, session cookie ที่ลงนามด้วย HMAC
              และ TOTP 2FA (RFC 6238) แล้ว — สิ่งที่เหลือคือ deploy Worker
              และตั้งค่า secrets กับ redirect URI ให้ครบ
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
                <span className={s.codeKey}>GOOGLE_REDIRECT_URI</span>=<span className={s.codeVal}>https://&lt;worker-domain&gt;/api/auth/google/callback</span>
              </div>
              <div>
                <span className={s.codeKey}>SESSION_SECRET</span>=<span className={s.codeVal}>&lt;random-32-bytes&gt;</span>
              </div>
              <div>
                <span className={s.codeKey}>ALLOWED_EMAILS</span>=<span className={s.codeVal}>you@example.com</span>
              </div>
              <div>
                <span className={s.codeKey}>TOTP_SECRET_BASE32</span>=<span className={s.codeVal}>&lt;base32-secret&gt;</span>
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
