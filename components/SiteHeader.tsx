"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import Brand from "./Brand";
import { accountName, useSession } from "./Session";
import Icon from "./Icon";
import styles from "./SiteHeader.module.css";

const navLinks = [
  { href: "/", label: "หน้าแรก" },
  { href: "/wiki/", label: "Wiki เดโม" },
  { href: "/connect/", label: "แนวคิดการทำงาน" },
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
  const view = useSession();
  const signed = view.kind === "signed-in";
  const account = signed ? accountName(view.actor) : view.kind === "two-factor" ? "ยืนยัน 2FA" :
    view.kind === "loading" ? "…" : view.kind === "signed-out" ? "เข้าสู่ระบบ" : "บัญชี";
  const graphLink = signed || view.kind === "demo";
  const destination = graphLink ? "/graph/" : "/wiki/";
  const [open, setOpen] = useState(false);

  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  return (
    <header className={styles.header}>
      <div className={styles.announce}>
        <div className={styles.announceInner}>
          <span className={styles.dot} aria-hidden="true" />
          <span>Agent API</span>
          <span className={styles.sep} aria-hidden="true">
            ·
          </span>
          <span className={styles.announceMuted}>จัดการสิทธิ์ Agent, Search &amp; Index และสถานะระบบ</span>
          <a href="/connect/console/" className={styles.announceLink}>
            Admin Console <Icon name="arrowRight" size={11} />
          </a>
        </div>
      </div>

      <div className={styles.navWrap}>
        <nav className={styles.nav} aria-label="นำทางหลัก">
          <Brand />
          <div className={styles.links}>
            {navLinks.map((link) => (
              <a
                key={link.href}
                href={link.href}
                className={`${styles.link} ${activeFor(link.href, current) ? styles.active : ""}`}
              >
                {link.label}
              </a>
            ))}
          </div>

          <div className={styles.actions}>
            <a
              href="/connect/#auth"
              className={`${styles.login} ${signed ? styles.profile : current === "/login" ? styles.loginActive : ""}`}
              aria-label={signed ? `บัญชีของฉัน · ${account}` : undefined}
              title={signed ? account : undefined}
            >
              {signed ? <>
                <span className={styles.initial} aria-hidden="true">{account.charAt(0).toUpperCase()}</span>
                <span className={styles.username}>{account}</span>
              </> : account}
            </a>
            <a href={destination} className={`btn btnPrimary btnSm ${styles.cta}`}>
              {graphLink ? "กราฟความรู้" : "เปิด Wiki"}
              <span className="btnArrow">
                <Icon name="arrowRight" size={13} />
              </span>
            </a>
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
                <a
                  key={link.href}
                  href={link.href}
                  className={`${styles.panelLink} ${activeFor(link.href, current) ? styles.panelActive : ""}`}
                  onClick={() => setOpen(false)}
                >
                  {link.label}
                  <Icon name="arrowUpRight" size={15} />
                </a>
              ))}
              <a
                href="/connect/#auth"
                className={styles.panelLink}
                onClick={() => setOpen(false)}
              >
                <span className={styles.username}>{account}</span>
                <Icon name="user" size={16} />
              </a>
            </div>
            <div className={styles.panelFoot}>
              <a href={destination} className="btn btnPrimary" onClick={() => setOpen(false)}>
                {graphLink ? "กราฟความรู้" : "เปิด Wiki เดโม"}
                <Icon name="arrowRight" size={15} />
              </a>
              <p>{signed ? "เลือกชื่อของคุณเพื่อดูบัญชีหรือออกจากระบบ" : "การจัดการคีย์สงวนไว้สำหรับผู้ดูแล"}</p>
            </div>
          </div>
        )}
      </div>
    </header>
  );
}
