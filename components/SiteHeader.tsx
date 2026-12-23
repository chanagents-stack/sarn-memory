"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import Brand from "./Brand";
import Icon from "./Icon";
import styles from "./SiteHeader.module.css";

const navLinks = [
  { href: "/", label: "หน้าแรก" },
  { href: "/wiki/", label: "Wiki เดโม" },
  { href: "/connect/", label: "เชื่อมต่อ" },
  { href: "/#security", label: "ความปลอดภัย" },
];

function normalize(path: string) {
  return path !== "/" && path.endsWith("/") ? path.slice(0, -1) : path;
}

function activeFor(href: string, current: string) {
  if (href.includes("#")) return false;
  const target = normalize(href);
  if (target === "/") return current === "/";
  return current === target || current.startsWith(`${target}/`);
}

export default function SiteHeader() {
  const pathname = usePathname() ?? "/";
  const current = normalize(pathname);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  return (
    <header className={styles.header}>
      <div className={styles.announce}>
        <div className={styles.announceInner}>
          <span className={styles.dot} aria-hidden="true" />
          <span>เดโม Wiki พร้อมลองแล้ว</span>
          <span className={styles.sep} aria-hidden="true">
            ·
          </span>
          <span className={styles.announceMuted}>Worker + Google OAuth + TOTP 2FA พร้อมในโค้ด · รอ deploy</span>
          <Link href="/connect/#auth" className={styles.announceLink}>
            ดูสถานะ <Icon name="arrowRight" size={11} />
          </Link>
        </div>
      </div>

      <div className={styles.navWrap}>
        <nav className={styles.nav} aria-label="นำทางหลัก">
          <Brand />
          <div className={styles.links}>
            {navLinks.map((link) => (
              <Link
                key={link.href}
                href={link.href}
                className={`${styles.link} ${activeFor(link.href, current) ? styles.active : ""}`}
              >
                {link.label}
              </Link>
            ))}
          </div>

          <div className={styles.actions}>
            <Link
              href="/connect/#auth"
              className={`${styles.login} ${current === "/login" ? styles.loginActive : ""}`}
            >
              เข้าสู่ระบบ
            </Link>
            <Link href="/wiki/" className={`btn btnPrimary btnSm ${styles.cta}`}>
              เปิด Wiki
              <span className="btnArrow">
                <Icon name="arrowRight" size={13} />
              </span>
            </Link>
            <button
              type="button"
              className={styles.burger}
              aria-label={open ? "ปิดเมนู" : "เปิดเมนู"}
              aria-expanded={open}
              aria-controls="mobile-menu"
              onClick={() => setOpen((value) => !value)}
            >
              <Icon name={open ? "close" : "menu"} size={20} />
            </button>
          </div>
        </nav>

        {open && (
          <div id="mobile-menu" className={styles.mobilePanel}>
            <div className={styles.panelLinks}>
              {navLinks.map((link) => (
                <Link
                  key={link.href}
                  href={link.href}
                  className={`${styles.panelLink} ${activeFor(link.href, current) ? styles.panelActive : ""}`}
                  onClick={() => setOpen(false)}
                >
                  {link.label}
                  <Icon name="arrowUpRight" size={15} />
                </Link>
              ))}
              <Link
                href="/connect/#auth"
                className={styles.panelLink}
                onClick={() => setOpen(false)}
              >
                เข้าสู่ระบบด้วย Google
                <Icon name="user" size={16} />
              </Link>
            </div>
            <div className={styles.panelFoot}>
              <Link href="/wiki/" className="btn btnPrimary" onClick={() => setOpen(false)}>
                เปิด Wiki เดโม
                <Icon name="arrowRight" size={15} />
              </Link>
              <p>Google OAuth + TOTP 2FA พร้อมใน Worker — ต้อง deploy และตั้งค่า secrets ก่อนใช้งานจริง</p>
            </div>
          </div>
        )}
      </div>
    </header>
  );
}
