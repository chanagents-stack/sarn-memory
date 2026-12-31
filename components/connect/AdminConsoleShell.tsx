"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import Icon, { type IconName } from "@/components/Icon";
import { accountName, sessionChanged, useSession } from "@/components/Session";
import s from "./AdminConsoleShell.module.css";

export type ConsoleSection = "overview" | "keys" | "index" | "wiki_admin" | "system";
export type ConsoleRole = "owner" | "admin";

export interface ConsoleSections {
  overview: boolean;
  keys: boolean;
  index: boolean;
  embedding?: boolean;
  wiki_admin: boolean;
  system: boolean;
}

export interface ConsoleMeResponse {
  role: ConsoleRole;
  sections: ConsoleSections;
}

export type ConsoleAccessState = "loading" | "login" | "denied" | "error" | "ready";

interface NavItem {
  id: ConsoleSection;
  href: string;
  label: string;
  icon: IconName;
}

const NAV_ITEMS: readonly NavItem[] = [
  { id: "overview", href: "/connect/console/", label: "ภาพรวมระบบ", icon: "layers" },
  { id: "keys", href: "/connect/keys/", label: "Agents & API Keys", icon: "key" },
  { id: "index", href: "/connect/index/", label: "Search & Index", icon: "search" },
  { id: "wiki_admin", href: "/connect/wiki-admin/", label: "Wiki Management", icon: "book" },
  { id: "system", href: "/connect/system/", label: "System & Security", icon: "shield" },
];

export interface AdminConsoleViewProps {
  activeSection: ConsoleSection;
  pageTitle: string;
  breadcrumbTrail?: Array<{ label: string; href?: string }>;
  nextPath: string;
  sessionKind: "loading" | "signed-out" | "demo" | "error" | "two-factor" | "signed-in";
  actorLabel?: string;
  access: ConsoleAccessState;
  role?: ConsoleRole;
  sections?: ConsoleSections;
  drawerOpen?: boolean;
  loggingOut?: boolean;
  onToggleDrawer?: (open: boolean) => void;
  onRetrySession?: () => void;
  onRetryAccess?: () => void;
  onLogout?: () => void;
  children: ReactNode;
}

/**
 * Pure presentation component for the Admin Console shell.
 * Separated so unit tests can verify every auth/role/navigation state directly.
 */
export function AdminConsoleView({
  activeSection,
  pageTitle,
  breadcrumbTrail,
  nextPath,
  sessionKind,
  actorLabel,
  access,
  role,
  sections,
  drawerOpen = false,
  loggingOut = false,
  onToggleDrawer,
  onRetrySession,
  onRetryAccess,
  onLogout,
  children,
}: AdminConsoleViewProps) {
  if (sessionKind !== "signed-in") {
    return (
      <main className={s.shell}>
        <section className={s.gateCard} aria-labelledby="console-gate-title">
          <h1 id="console-gate-title">{pageTitle}</h1>
          {sessionKind === "loading" && <p role="status">กำลังตรวจสอบเซสชันผู้ดูแล…</p>}
          {sessionKind === "error" && (
            <>
              <p role="alert">ไม่สามารถตรวจสอบสถานะเซสชันได้ในขณะนี้ กรุณาลองอีกครั้ง</p>
              <div className={s.gateActions}>
                <button type="button" className="btn btnPrimary" onClick={onRetrySession}>
                  ตรวจสอบเซสชันอีกครั้ง
                </button>
              </div>
            </>
          )}
          {sessionKind === "two-factor" && (
            <>
              <p>บัญชีนี้ต้องยืนยันตัวตนสองขั้นตอน (2FA) ก่อนเข้าถึง Admin Console</p>
              <div className={s.gateActions}>
                <a className="btn btnPrimary" href="/connect/#auth">
                  ยืนยัน 2FA ต่อ
                </a>
              </div>
            </>
          )}
          {(sessionKind === "signed-out" || sessionKind === "demo") && (
            <>
              <p>พื้นที่นี้สงวนไว้สำหรับผู้ดูแลระบบ SARN ที่ยืนยันตัวตนด้วยบัญชี Google และ 2FA แล้วเท่านั้น</p>
              <div className={s.gateActions}>
                <a
                  className="btn btnPrimary"
                  href={`/api/auth/google?next=${encodeURIComponent(nextPath)}`}
                >
                  เข้าสู่ระบบผู้ดูแล
                </a>
                <Link className="btn btnGhost" href="/connect/">
                  กลับไปหน้าแนวคิดการทำงาน
                </Link>
              </div>
            </>
          )}
        </section>
      </main>
    );
  }

  if (access !== "ready" || !role || !sections) {
    return (
      <main className={s.shell}>
        <section className={s.gateCard} aria-labelledby="console-access-title">
          <h1 id="console-access-title">{pageTitle}</h1>
          <p role={access === "denied" || access === "error" ? "alert" : "status"}>
            {access === "loading"
              ? "กำลังตรวจสอบสิทธิ์ผู้ดูแลระบบ…"
              : access === "denied"
                ? "บัญชีนี้ไม่มีสิทธิ์เข้าถึง SARN Admin Console (ต้องเป็นสิทธิ์ผู้ดูแลระดับ L5/L6)"
                : access === "error"
                  ? "โหลดข้อมูลสิทธิ์ไม่สำเร็จ กรุณาลองใหม่อีกครั้ง"
                  : "เซสชันผู้ดูแลหมดอายุ กรุณายืนยันตัวตนอีกครั้ง"}
          </p>
          <div className={s.gateActions}>
            {access === "error" && (
              <button type="button" className="btn btnPrimary" onClick={onRetryAccess}>
                ลองอีกครั้ง
              </button>
            )}
            {access === "login" && (
              <a
                className="btn btnPrimary"
                href={`/api/auth/google?next=${encodeURIComponent(nextPath)}`}
              >
                เข้าสู่ระบบใหม่
              </a>
            )}
            {access === "denied" && (
              <Link className="btn btnGhost" href="/connect/">
                กลับไปหน้าบัญชี SARN
              </Link>
            )}
          </div>
        </section>
      </main>
    );
  }

  const visibleNav = NAV_ITEMS.filter(item => Boolean(sections[item.id]));
  const roleBadge = role === "owner" ? "L6 Owner" : "L5 Admin";

  return (
    <main className={s.shell}>
      <header className={s.topbar} aria-label="แถบสถานะ Admin Console">
        <div className={s.topLeft}>
          <button
            type="button"
            className={s.menuBtn}
            aria-label={drawerOpen ? "ปิดเมนูผู้ดูแล" : "เปิดเมนูผู้ดูแล"}
            aria-expanded={drawerOpen}
            aria-controls="admin-console-nav"
            onClick={() => onToggleDrawer?.(!drawerOpen)}
          >
            <Icon name={drawerOpen ? "close" : "menu"} size={18} />
          </button>
          <nav className={s.breadcrumb} aria-label="ตำแหน่งหน้า">
            <Link href="/connect/console/">SARN Admin Console</Link>
            {breadcrumbTrail && breadcrumbTrail.length > 0 ? (
              breadcrumbTrail.map((crumb, idx) => (
                <span key={`${crumb.label}-${idx}`} style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  <span aria-hidden="true">/</span>
                  {crumb.href ? (
                    <Link href={crumb.href}>{crumb.label}</Link>
                  ) : (
                    <span className={s.breadcrumbCurrent}>{crumb.label}</span>
                  )}
                </span>
              ))
            ) : (
              <>
                <span aria-hidden="true">/</span>
                <span className={s.breadcrumbCurrent}>{pageTitle}</span>
              </>
            )}
          </nav>
        </div>

        <div className={s.topRight}>
          <span className={s.accountPill}>
            <Icon name="user" size={14} />
            <span>{actorLabel || "ผู้ดูแลระบบ"}</span>
            <span className={s.roleTag}>{roleBadge}</span>
          </span>
          <button
            type="button"
            className={s.logoutBtn}
            disabled={loggingOut}
            onClick={onLogout}
          >
            <Icon name="logout" size={14} />
            <span>{loggingOut ? "กำลังออก…" : "ออกจากระบบ"}</span>
          </button>
        </div>
      </header>

      {drawerOpen && (
        <button
          type="button"
          className={s.backdrop}
          aria-label="ปิดเมนูด้านข้าง"
          onClick={() => onToggleDrawer?.(false)}
        />
      )}

      <div className={s.frame}>
        <aside
          id="admin-console-nav"
          aria-label="เมนูผู้ดูแลระบบ"
          className={`${s.sidebar} ${drawerOpen ? s.sidebarOpen : ""}`}
        >
          <div className={s.sidebarHead}>
            <span className={s.sidebarTitle}>Admin Console</span>
            <button
              type="button"
              className={s.closeBtn}
              aria-label="ปิดเมนู"
              onClick={() => onToggleDrawer?.(false)}
            >
              <Icon name="close" size={16} />
            </button>
          </div>
          <nav aria-label="ส่วนงานผู้ดูแล">
            <ul className={s.navList}>
              {visibleNav.map(item => {
                const active = item.id === activeSection;
                return (
                  <li key={item.id}>
                    <Link
                      href={item.href}
                      className={`${s.navLink} ${active ? s.navLinkActive : ""}`}
                      aria-current={active ? "page" : undefined}
                      onClick={() => onToggleDrawer?.(false)}
                    >
                      <Icon name={item.icon} size={16} />
                      <span>{item.label}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </nav>
          <div className={s.sidebarFoot}>
            <Link href="/graph/" className={s.footLink}>
              <Icon name="graph" size={15} />
              <span>กราฟความรู้</span>
            </Link>
            <Link href="/connect/" className={s.footLink}>
              <Icon name="user" size={15} />
              <span>หน้าบัญชี SARN</span>
            </Link>
          </div>
        </aside>

        <div className={s.content}>{children}</div>
      </div>
    </main>
  );
}

export interface AdminConsoleShellProps {
  activeSection: ConsoleSection;
  pageTitle: string;
  breadcrumbTrail?: Array<{ label: string; href?: string }>;
  nextPath: string;
  children: ReactNode;
}

export default function AdminConsoleShell({
  activeSection,
  pageTitle,
  breadcrumbTrail,
  nextPath,
  children,
}: AdminConsoleShellProps) {
  const session = useSession();
  const signedIn = session.kind === "signed-in";
  const actorId = signedIn ? session.actor.id : null;
  const [access, setAccess] = useState<ConsoleAccessState>("loading");
  const [me, setMe] = useState<ConsoleMeResponse | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [retryKey, setRetryKey] = useState(0);

  useEffect(() => {
    if (!actorId) {
      setMe(null);
      setAccess("loading");
      return;
    }
    const controller = new AbortController();
    setAccess("loading");
    void fetch("/api/admin/console/me", {
      cache: "no-store",
      credentials: "same-origin",
      signal: controller.signal,
    })
      .then(async res => {
        if (controller.signal.aborted) return;
        if (res.status === 401) {
          setMe(null);
          setAccess("login");
          return;
        }
        if (res.status === 403) {
          setMe(null);
          setAccess("denied");
          return;
        }
        if (!res.ok) {
          setMe(null);
          setAccess("error");
          return;
        }
        const data = (await res.json()) as ConsoleMeResponse;
        if (controller.signal.aborted) return;
        setMe(data);
        setAccess("ready");
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setMe(null);
          setAccess("error");
        }
      });
    return () => controller.abort();
  }, [actorId, retryKey]);

  useEffect(() => {
    if (!drawerOpen) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setDrawerOpen(false);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [drawerOpen]);

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await fetch("/api/auth/logout", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
      });
    } finally {
      setLoggingOut(false);
      sessionChanged();
      window.location.href = "/connect/#auth";
    }
  }

  return (
    <AdminConsoleView
      activeSection={activeSection}
      pageTitle={pageTitle}
      breadcrumbTrail={breadcrumbTrail}
      nextPath={nextPath}
      sessionKind={session.kind}
      actorLabel={signedIn ? accountName(session.actor) : undefined}
      access={access}
      role={me?.role}
      sections={me?.sections}
      drawerOpen={drawerOpen}
      loggingOut={loggingOut}
      onToggleDrawer={setDrawerOpen}
      onRetrySession={sessionChanged}
      onRetryAccess={() => setRetryKey(k => k + 1)}
      onLogout={() => void handleLogout()}
    >
      {children}
    </AdminConsoleView>
  );
}
