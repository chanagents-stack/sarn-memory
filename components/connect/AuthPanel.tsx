"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import Icon from "../Icon";
import a from "./AuthPanel.module.css";

type Actor = {
  id: string;
  role: string;
  name?: string | null;
  picture?: string | null;
};

type MeResponse = {
  ok?: boolean;
  authenticated?: boolean;
  mfa_required?: boolean;
  mfa_verified?: boolean;
  actor?: Actor;
  redirect?: string;
  error?: string;
  message?: string;
  attempts_remaining?: number;
};

type ViewState =
  | { kind: "loading" }
  | { kind: "signed-out" }
  | { kind: "two-factor"; email: string; name?: string | null }
  | { kind: "signed-in"; actor: Actor; redirect?: string };

const ERROR_LABELS: Record<string, string> = {
  oauth_denied: "คุณยกเลิกการเข้าสู่ระบบ หรือ Google ปฏิเสธคำขอ",
  email_not_allowed: "บัญชี Google นี้ไม่อยู่ในรายการอีเมลที่อนุญาต (ALLOWED_EMAILS)",
  email_not_verified: "อีเมลของบัญชี Google นี้ยังไม่ผ่านการยืนยัน",
  oauth_state_mismatch: "เซสชันล็อกอินหมดอายุหรือไม่ถูกต้อง กรุณาลองใหม่",
  oauth_state_missing: "ไม่พบข้อมูลล็อกอินเดิม กรุณาลองใหม่",
  invalid_callback: "Google ส่งข้อมูลกลับมาไม่ครบ กรุณาลองใหม่",
  oauth_token_exchange_failed: "แลก token กับ Google ไม่สำเร็จ กรุณาลองใหม่",
  oauth_invalid_id_token: "Google ID token ไม่ถูกต้อง",
  oauth_invalid_audience: "Google Client ID ไม่ตรงกับ Worker",
  oauth_invalid_issuer: "ผู้ออก Google token ไม่ถูกต้อง",
  oauth_token_expired: "Google token หมดอายุ กรุณาลองใหม่",
  oauth_missing_id_token: "Google ไม่ได้ส่ง ID token กลับมา",
  totp_misconfigured: "TOTP_SECRET_BASE32 ใน Worker ไม่ถูกต้อง",
  oauth_redirect_uri_invalid: "GOOGLE_REDIRECT_URI ใน Worker ไม่ถูกต้อง ต้องเป็น https หรือ localhost",
};

function authErrorMessage(reason: string | null): string {
  if (!reason) return "เข้าสู่ระบบไม่สำเร็จ กรุณาลองใหม่อีกครั้ง";
  return ERROR_LABELS[reason] || "เข้าสู่ระบบไม่สำเร็จ กรุณาลองใหม่อีกครั้ง";
}

export default function AuthPanel() {
  const [view, setView] = useState<ViewState>({ kind: "loading" });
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

    let cancelled = false;
    async function loadSession() {
      try {
        const res = await fetch("/api/auth/me", {
          credentials: "include",
          cache: "no-store",
          headers: { Accept: "application/json" },
        });
        const data = (await res.json().catch(() => null)) as MeResponse | null;
        if (cancelled) return;
        if (res.ok && data?.authenticated) {
          if (data.mfa_required) {
            setView({
              kind: "two-factor",
              email: data.actor?.id || "",
              name: data.actor?.name ?? null,
            });
          } else {
            setView({
              kind: "signed-in",
              actor: data.actor || { id: "", role: "human" },
              redirect: typeof data.redirect === "string" ? data.redirect : undefined,
            });
          }
          return;
        }
        setView({ kind: "signed-out" });
      } catch {
        if (cancelled) return;
        setView({ kind: "signed-out" });
        setQueryMessage(
          "เชื่อมต่อ Worker ไม่ได้ — เปิดหน้านี้ผ่าน Worker URL หรือรัน wrangler dev เพื่อใช้งานล็อกอินจริง",
        );
      }
    }
    void loadSession();
    return () => {
      cancelled = true;
    };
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
          : "/connect/";
      window.location.assign(redirect);
    } catch {
      setError("เชื่อมต่อ Worker ไม่ได้ กรุณาลองใหม่อีกครั้ง");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    setError(null);
    try {
      await fetch("/api/auth/logout", {
        method: "POST",
        credentials: "include",
        headers: { Accept: "application/json" },
      });
    } catch {
      // Even if the request fails, return the panel to the signed-out view.
    } finally {
      setLoggingOut(false);
      setCode("");
      setQueryMessage(null);
      setView({ kind: "signed-out" });
      if (typeof window !== "undefined") {
        window.history.replaceState({}, "", "/connect/");
      }
    }
  }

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
    const displayName = view.actor.name || view.actor.id || "ผู้ใช้ SARN";
    const initial = displayName.trim().charAt(0).toUpperCase() || "S";
    const nextHref =
      view.redirect && view.redirect !== "/connect/" && view.redirect !== "/connect"
        ? view.redirect
        : "/wiki/";
    const nextLabel =
      view.redirect && view.redirect !== "/connect/" && view.redirect !== "/connect"
        ? "ไปหน้าที่ตั้งใจไว้"
        : "เปิด Wiki เดโม";

    return (
      <div className={a.body}>
        <span className={a.badgeOk}>
          <Icon name="check" size={12} /> เข้าสู่ระบบแล้ว
        </span>
        <div className={a.avatar} aria-hidden="true">
          {initial}
        </div>
        <h3 className={a.title}>สวัสดี {displayName}</h3>
        <p className={a.lead}>
          {view.actor.id} · ยืนยันตัวตนด้วยบัญชี Google เรียบร้อยแล้ว
        </p>
        <div className={a.metaRow}>
          <span className="tag tagOk">session verified</span>
          <span className="tag">
            {view.actor.role === "human" ? "human session" : `${view.actor.role} session`}
          </span>
        </div>
        <div className={a.signedInActions}>
          <Link href={nextHref} className={a.primaryLink}>
            {nextLabel}
            <Icon name="arrowRight" size={15} />
          </Link>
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
          เซสชันถูกเก็บใน HttpOnly cookie และจะหมดอายุภายใน 8 ชั่วโมง
        </p>
      </div>
    );
  }

  return (
    <div className={a.body}>
      <span className={a.badge}>
        <Icon name="lock" size={12} /> Google OAuth + TOTP 2FA
      </span>
      <h3 className={a.title}>เข้าสู่ระบบ SARN</h3>
      <p className={a.lead}>
        ใช้บัญชี Google เพื่ออ่านและเขียน memory ในวิกิของคุณ
        หาก Worker เปิดใช้ TOTP 2FA จะมีขั้นตอนกรอกรหัส 6 หลักจากแอป Authenticator
      </p>
      {queryMessage && (
        <p className={a.notice} role="alert">
          <Icon name="info" size={14} />
          <span>{queryMessage}</span>
        </p>
      )}
      <a
        className={a.googleBtn}
        href="/api/auth/google?next=%2Fconnect%2F"
        onClick={() => setQueryMessage(null)}
      >
        <Icon name="google" size={19} />
        ดำเนินการต่อด้วย Google
      </a>
      <p className={a.hint}>
        Worker ตรวจ ID token และรายการอีเมลที่อนุญาตก่อนออก session cookie
      </p>
      <div className={a.flow} aria-hidden="true">
        <span>Google OAuth + PKCE</span>
        <i>→</i>
        <span>6-digit TOTP</span>
        <i>→</i>
        <span>HttpOnly session</span>
      </div>
    </div>
  );
}
