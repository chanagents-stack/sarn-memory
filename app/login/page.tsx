import type { Metadata } from "next";
import { AccountLink } from "@/components/Session";
import Link from "next/link";
import Brand from "@/components/Brand";
import Icon from "@/components/Icon";
import s from "./login.module.css";

export const metadata: Metadata = {
  title: "เข้าสู่ระบบด้วย Google",
  description:
    "เข้าสู่ระบบ SARN สำหรับบัญชีที่ได้รับอนุญาต",
};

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

            <h1 id="login-title">บัญชี SARN</h1>
            <p className={s.lead}>
              บัญชีที่ได้รับอนุญาตเข้าสู่พื้นที่ของทีมได้ด้วย Google และการยืนยันตัวตนสองขั้นตอน
            </p>

            <AccountLink><Link href="/connect/#auth" className={s.googleBtn}>
              <Icon name="google" size={20} />
              ไปที่แบบฟอร์มเข้าสู่ระบบ
            </Link></AccountLink>

            <div className={s.divider}>หรือ</div>
            <a href="/wiki/" className={s.guestLink}>
              <span>อ่าน Wiki เดโมโดยไม่ต้องเข้าสู่ระบบ</span>
              <Icon name="arrowRight" size={16} />
            </a>

            <p className={s.privacy}>
              SARN ไม่เก็บรหัสผ่าน Google ของคุณ
            </p>
          </section>

          <aside className={s.planPanel} aria-label="สิทธิ์การใช้งาน">
            <div className={s.planHead}><span>พื้นที่ของทีม</span></div>
            <h2>แยกคลังจริงจากพื้นที่ทดลอง</h2>
            <p>ทีมกำหนดสิทธิ์ให้แต่ละ Agent ตามหน้าที่ ส่วนผู้เยี่ยมชมทดลองเขียน Wiki ได้ด้วยข้อมูลตัวอย่าง</p>
            <p className={s.planFoot}><Link href="/connect/">ดูแนวคิดการทำงาน →</Link></p>
          </aside>
        </div>
      </div>
    </main>
  );
}
