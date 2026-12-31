"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Icon from "../Icon";
import a from "./AuthPanel.module.css";
import { accountName, useSession, sessionChanged } from "../Session";

type MeResponse = {
  ok?: boolean;
  redirect?: string;
  error?: string;
  message?: string;
  attempts_remaining?: number;
};

const ERROR_LABELS: Record<string, string> = {
  oauth_denied: "คุณยกเลิกการเข้าสู่ระบบ หรือ Google ปฏิเสธคำขอ",
  email_not_allowed: "บัญชีนี้ไม่ได้รับสิทธิ์เข้าใช้งาน",
  email_not_verified: "อีเมลของบัญชี Google นี้ยังไม่ผ่านการยืนยัน",
  oauth_state_mismatch: "เซสชันล็อกอินหมดอายุหรือไม่ถูกต้อง กรุณาลองใหม่",
  oauth_state_missing: "ไม่พบข้อมูลล็อกอินเดิม กรุณาลองใหม่",
  invalid_callback: "Google ส่งข้อมูลกลับมาไม่ครบ กรุณาลองใหม่",
  oauth_token_expired: "การยืนยันตัวตนหมดอายุ กรุณาลองใหม่",
};

function authErrorMessage(reason: string | null): string {
  if (!reason) return "เข้าสู่ระบบไม่สำเร็จ กรุณาลองใหม่อีกครั้ง";
  return ERROR_LABELS[reason] || "เข้าสู่ระบบไม่สำเร็จ กรุณาลองใหม่อีกครั้ง";
}

export function AccountIntro() {
  const view = useSession();
  if (view.kind === "signed-in") return <>
    <span className="eyebrow">พื้นที่ของทีม</span>
    <h2 id="auth-title">บัญชีของฉัน</h2>
    <p>เปิดกราฟเพื่ออ่านหน้า Wiki และสำรวจความเชื่อมโยงได้ทันที ผู้ดูแลสามารถจัดการระบบ Agent, Search &amp; Index และ API Key ได้จาก Admin Console</p>
    <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginTop: 22 }}>
      <a href="/connect/console/" className="btn btnPrimary">เปิด Admin Console</a>
      <a href="/connect/keys/" className="btn btnGhost">จัดการ Agent API Key</a>
    </div>
  </>;
  if (view.kind === "two-factor") return <>
    <span className="eyebrow">ยืนยันตัวตนสองขั้นตอน</span>
    <h2 id="auth-title">ยืนยันบัญชีของคุณ</h2>
    <p>กรอกรหัสจากแอปยืนยันตัวตนเพื่อเปิดพื้นที่ของทีม</p>
  </>;
  return <>
    <span className="eyebrow">สำหรับผู้มีสิทธิ์</span>
    <h2 id="auth-title">{view.kind === "signed-out" ? "เข้าสู่พื้นที่ของทีม" : "บัญชี SARN"}</h2>
    <p>ทีมใช้บัญชี Google และการยืนยันตัวตนสองขั้นตอนเพื่อเข้าถึงคลังความรู้</p>
  </>;
}

export default function AuthPanel() {
  const view = useSession();
  const [queryMessage, setQueryMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("auth") === "error") {
      setQueryMessage(authErrorMessage(params.get("reason")));
    }

  }, []);

  useEffect(() => {
    if (view.kind === "two-factor") inputRef.current?.focus();
  }, [view.kind]);

  function handleCodeChange(value: string) {
    setCode(value.replace(/\D/g, "").slice(0, 6));
    if (error) setError(null);
  }

  async function handleVerify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    if (!/^\d{6}$/.test(code)) {
      setError("กรุณากรอกรหัส 6 หลักจากแอป Authenticator");
      inputRef.current?.focus();
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/2fa/verify", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ code }),
      });
      const data = (await res.json().catch(() => null)) as MeResponse | null;
      if (!res.ok || !data?.ok) {
        if (data?.error === "too_many_attempts") {
          setError("ลองรหัสผิดหลายครั้งเกินไป กรุณารอสักครู่แล้วลองใหม่");
        } else if (typeof data?.attempts_remaining === "number") {
          setError(
            `${data.message || "รหัสไม่ถูกต้องหรือหมดอายุ"} (เหลือ ${data.attempts_remaining} ครั้ง)`,
          );
        } else {
          setError(data?.message || "ยืนยันรหัสไม่สำเร็จ กรุณาลองใหม่");
        }
        setCode("");
        inputRef.current?.focus();
        return;
      }
      const redirect =
        typeof data.redirect === "string" &&
        data.redirect.startsWith("/") &&
        !data.redirect.startsWith("//") &&
        !data.redirect.includes("\\")
          ? data.redirect
          : "/graph/";
      sessionChanged();
      window.location.replace(redirect === "/connect/" ? "/graph/" : redirect);
    } catch {
      setError("เชื่อมต่อระบบไม่ได้ กรุณาลองใหม่อีกครั้ง");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    setError(null);
    try {
      const response = await fetch("/api/auth/logout", {
        method: "POST",
        credentials: "include",
        headers: { Accept: "application/json" },
      });
      if (!response.ok) throw new Error();
      setCode("");
      setQueryMessage(null);
      window.history.replaceState({}, "", window.location.pathname + window.location.hash);
      sessionChanged();
    } catch {
      setError("ออกจากระบบไม่สำเร็จ กรุณาลองใหม่");
    } finally {
      setLoggingOut(false);
    }
  }

  if (view.kind === "error") return <button onClick={sessionChanged}>ตรวจสอบเซสชันอีกครั้ง</button>;
  if (view.kind === "loading") {
    return (
      <div className={a.loading} role="status" aria-live="polite">
        <span className={a.spinner} aria-hidden="true" />
        <span>กำลังตรวจสอบเซสชัน…</span>
      </div>
    );
  }

  if (view.kind === "two-factor") {
    return (
      <div className={a.body}>
        <span className={a.badge}>
          <Icon name="shield" size={12} /> ขั้นตอนที่ 2 · ยืนยันตัวตน
        </span>
        <h3 className={a.title}>กรอกรหัส 6 หลัก</h3>
        <p className={a.lead}>
          เปิดแอป Google Authenticator, Authy หรือ 1Password สำหรับ{" "}
          <strong>{view.name || view.email || "บัญชีของคุณ"}</strong> แล้วกรอกรหัสยืนยัน
        </p>
        <form className={a.form} onSubmit={handleVerify} noValidate>
          <label className={a.label} htmlFor="totp-code">
            รหัส TOTP (6 หลัก)
          </label>
          <input
            ref={inputRef}
            id="totp-code"
            name="totp"
            className={a.codeInput}
            value={code}
            onChange={(event) => handleCodeChange(event.target.value)}
            inputMode="numeric"
            pattern="[0-9]*"
            autoComplete="one-time-code"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            maxLength={6}
            placeholder="000000"
            aria-describedby={error ? "totp-error" : "totp-help"}
            aria-invalid={error ? true : undefined}
            disabled={submitting}
          />
          {error ? (
            <p id="totp-error" className={a.error} role="alert">
              {error}
            </p>
          ) : (
            <p id="totp-help" className={a.hint}>
              รหัสจะเปลี่ยนทุก 30 วินาที และใช้ได้ครั้งเดียว
            </p>
          )}
          <button
            type="submit"
            className={a.primaryBtn}
            disabled={submitting || code.length !== 6}
          >
            {submitting ? (
              <>
                <span className={a.spinnerDark} aria-hidden="true" />
                กำลังตรวจสอบ…
              </>
            ) : (
              <>
                <Icon name="shield" size={16} />
                ยืนยันรหัส
              </>
            )}
          </button>
        </form>
        <button
          type="button"
          className={a.textBtn}
          onClick={handleLogout}
          disabled={submitting || loggingOut}
        >
          {loggingOut ? "กำลังยกเลิก…" : "ยกเลิกและกลับไปหน้าเข้าสู่ระบบ"}
        </button>
      </div>
    );
  }

  if (view.kind === "signed-in") {
    const displayName = accountName(view.actor);
    const initial = displayName.trim().charAt(0).toUpperCase() || "S";
    const nextHref = "/graph/";
    const nextLabel = "เปิดกราฟความรู้";

    return (
      <div className={a.body}>
        <span className={a.badgeOk}>
          <Icon name="check" size={12} /> บัญชีที่ใช้งานอยู่
        </span>
        <div className={a.avatar} aria-hidden="true">
          {initial}
        </div>
        <h3 className={a.title}>{displayName}</h3>
        <p className={a.lead} style={{overflowWrap:"anywhere"}}>{view.actor.id}</p>
        <div className={a.signedInActions}>
          <a href={nextHref} className={a.primaryLink}>
            {nextLabel}
            <Icon name="arrowRight" size={15} />
          </a>
          <button
            type="button"
            className={a.secondaryBtn}
            onClick={handleLogout}
            disabled={loggingOut}
          >
            <Icon name="logout" size={15} />
            {loggingOut ? "กำลังออกจากระบบ…" : "ออกจากระบบ"}
          </button>
        </div>
        {error && (
          <p className={a.error} role="alert" style={{ marginTop: 12 }}>
            {error}
          </p>
        )}
        <p className={a.hint}>
          ออกจากระบบเมื่อใช้งานเสร็จ โดยเฉพาะเมื่อใช้เครื่องร่วมกับผู้อื่น
        </p>
      </div>
    );
  }

  return (
    <div className={a.body}>
      <span className={a.badge}>
        <Icon name="lock" size={12} /> ยืนยันตัวตนสองขั้นตอน
      </span>
      <h3 className={a.title}>เข้าสู่ระบบ SARN</h3>
      <p className={a.lead}>
        ใช้บัญชี Google ที่ได้รับอนุญาตจากทีม
      </p>
      {queryMessage && (
        <p className={a.notice} role="alert">
          <Icon name="info" size={14} />
          <span>{queryMessage}</span>
        </p>
      )}
      <a
        className={a.googleBtn}
        href="/api/auth/google?next=%2Fgraph%2F"
        onClick={() => setQueryMessage(null)}
      >
        <Icon name="google" size={19} />
        ดำเนินการต่อด้วย Google
      </a>
      <p className={a.hint}>
        SARN ไม่เก็บรหัสผ่าน Google ของคุณ
      </p>
    </div>
  );
}
