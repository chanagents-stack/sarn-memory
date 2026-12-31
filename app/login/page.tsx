import type { Metadata } from "next";
import AuthPanel from "@/components/connect/AuthPanel";
import Link from "next/link";
import Brand from "@/components/Brand";
import Icon from "@/components/Icon";
import s from "./login.module.css";
import TeamOptions from "./TeamOptions";

export const metadata: Metadata = {
  title: "บัญชีผู้ใช้",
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
          <span>บัญชีผู้ใช้</span>
        </div>

        <div className={s.card}>
          <section className={s.authPanel} aria-labelledby="login-title">
            <div className={s.brandRow}>
              <Brand />
              <span className="tag tagOk">Google OAuth + TOTP 2FA</span>
            </div>

            <h1 id="login-title">บัญชี SARN</h1>
            <AuthPanel />

            <div className={s.divider}>หรือ</div>
            <a href="/wiki/" className={s.guestLink}>
              <span>เปิด Wiki เดโม</span>
              <Icon name="arrowRight" size={16} />
            </a>

          </section>

          <aside className={s.planPanel} aria-label="สิทธิ์การใช้งาน">
            <div className={s.planHead}><span>พื้นที่ของทีม</span></div>
            <h2>แยกคลังจริงจากพื้นที่ทดลอง</h2>
            <p>ทีมกำหนดสิทธิ์ให้แต่ละ Agent ตามหน้าที่ ส่วนผู้เยี่ยมชมทดลองเขียน Wiki ได้ด้วยข้อมูลตัวอย่าง</p>
            <TeamOptions />
            <p className={s.planFoot}><Link href="/connect/">ดูแนวคิดการทำงาน →</Link></p>
          </aside>
        </div>
      </div>
    </main>
  );
}
