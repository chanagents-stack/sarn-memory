"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { sessionChanged, useSession } from "@/components/Session";
import styles from "./embedding.module.css";

const endpoint = "/api/admin/embedding";
const emptyProfile = {
  provider: "9router", base_url: "", model_id: "", expected_dimensions: 1024,
  upstream_identity: "", enabled: false,
};
type Profile = typeof emptyProfile;
type Settings = {
  profile: Profile | null;
  approved_base_url: string | null;
  credential_configured: boolean;
  credential_store_ready: boolean;
  credential_error: boolean;
  workers_ai_bound: boolean;
  vectorize_bound: boolean;
  csrf: string;
  writeUntil: number;
};
type TestResult = {
  model: string; dimensions: number; latency_ms: number; consistency_cosine: number;
};
const messages: Record<string, string> = {
  search_db_not_bound: "ยังไม่ได้ผูก SEARCH_DB กับ Worker กรุณาตรวจการตั้งค่า Cloudflare",
  admin_required: "หน้านี้เปิดให้ผู้ดูแลระบบเท่านั้น",
  login_required: "กรุณาเข้าสู่ระบบก่อนจัดการโมเดล",
  step_up_required: "กรุณายืนยันด้วยรหัส 2FA อีกครั้ง",
  invalid_credential_input: "กรุณากรอกคีย์ 9Router ให้ครบ",
  credential_store_unavailable: "ระบบจัดเก็บคีย์เข้ารหัสยังไม่พร้อม กรุณาตรวจ Worker Secret และ D1",
  credential_missing: "ยังไม่ได้ตั้ง NINEROUTER_EMBEDDING_KEY ใน Worker Secrets",
  base_url_not_approved: "URL ในโปรไฟล์ไม่ตรงกับ NINEROUTER_BASE_URL ที่กำหนดบน Worker",
  workers_ai_not_bound: "ยังไม่ได้ผูก Workers AI กับ Worker",
  profile_not_configured: "กรุณาบันทึกโปรไฟล์ก่อนทดสอบ",
  embedding_dimension_mismatch: "จำนวนมิติจากผู้ให้บริการไม่ตรงกับค่าที่ตั้งไว้",
  provider_http_401: "ผู้ให้บริการปฏิเสธ API key ตรวจคีย์ใน Worker Secrets",
  provider_http_403: "ผู้ให้บริการปฏิเสธสิทธิ์เรียกโมเดล",
};

async function readResponse<T>(response: Response): Promise<T> {
  const data = await response.json();
  if (!response.ok || data.ok === false) throw new Error(data.error || "request_failed");
  return data as T;
}

export default function EmbeddingPage() {
  const session = useSession();
  const signedIn = session.kind === "signed-in";
  const actor = signedIn ? session.actor.id : null;
  const [settings, setSettings] = useState<Settings>();
  const [draft, setDraft] = useState<Profile>(emptyProfile);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [code, setCode] = useState("");
  const [needsMfa, setNeedsMfa] = useState(false);
  const [result, setResult] = useState<TestResult>();

  function fetchSettings(signal?: AbortSignal) {
    return fetch(endpoint + "/profile", {cache:"no-store", signal}).then(readResponse<Settings>);
  }

  useEffect(() => {
    const controller = new AbortController();
    setSettings(undefined);
    setDraft(emptyProfile);
    setResult(undefined);
    setDirty(false);
    setError("");
    setNotice("");
    setNeedsMfa(false);
    setCode("");
    if (actor) {
      void fetchSettings(controller.signal).then(data => {
        if (controller.signal.aborted) return;
        setSettings(data);
        setDraft(data.profile ? {
          ...data.profile,
          base_url: data.profile.base_url || data.approved_base_url || "",
          upstream_identity: data.profile.upstream_identity ?? "",
        } : {...emptyProfile, base_url:data.approved_base_url ?? ""});
      }).catch(err => {
        if (!controller.signal.aborted) setError(messages[err.message] || "โหลดโปรไฟล์ไม่สำเร็จ");
      });
    }
    return () => controller.abort();
  }, [actor]);

  function change<K extends keyof Profile>(field: K, value: Profile[K]) {
    setDraft(previous => ({...previous, [field]:value}));
    setDirty(true);
    setResult(undefined);
    setNotice("");
  }

  async function run(action: "profile" | "test") {
    if (!settings || busy) return;
    setError("");
    if (Date.now() >= settings.writeUntil) {
      setNeedsMfa(true);
      return;
    }
    setBusy(true);
    setNotice("");
    setResult(undefined);
    try {
      const data = {
        provider: draft.provider,
        base_url: draft.provider === "9router" ? draft.base_url : null,
        model_id: draft.model_id,
        expected_dimensions: draft.expected_dimensions,
        upstream_identity: draft.upstream_identity,
        enabled: draft.enabled,
      };
      const response = await fetch(endpoint + "/" + action, {
        method:"POST",
        cache:"no-store",
        headers:{"Content-Type":"application/json","X-Sarn-CSRF":settings.csrf},
        body:JSON.stringify(action === "profile" ? data : {}),
      });
      if (action === "profile") {
        await readResponse(response);
        const saved = await fetchSettings();
        setSettings(saved);
        if (saved.profile) setDraft({...saved.profile, base_url:saved.profile.base_url ?? "", upstream_identity:saved.profile.upstream_identity ?? ""});
        setDirty(false);
        setNotice("บันทึกโปรไฟล์เรียบร้อย");
      } else {
        setResult(await readResponse<TestResult>(response));
      }
    } catch (err) {
      const key = err instanceof Error ? err.message : "";
      if (key === "step_up_required") setNeedsMfa(true);
      setError(messages[key] || "ดำเนินการไม่สำเร็จ กรุณาตรวจการตั้งค่าแล้วลองใหม่");
    } finally {
      setBusy(false);
    }
  }

  async function saveCredential(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!settings || busy) return;
    if (Date.now() >= settings.writeUntil) {
      setNeedsMfa(true);
      return;
    }
    const form = event.currentTarget;
    const fields = new FormData(form);
    const payload = JSON.stringify({
      api_key: String(fields.get("api_key") ?? "").trim(),
    });
    form.reset();
    setBusy(true);
    setError("");
    setNotice("");
    setResult(undefined);
    try {
      await readResponse(await fetch(endpoint + "/credential", {
        method:"POST", cache:"no-store",
        headers:{"Content-Type":"application/json","X-Sarn-CSRF":settings.csrf},
        body:payload,
      }));
      setNotice("บันทึกคีย์ 9Router แบบเข้ารหัสแล้ว");
      setSettings(await fetchSettings());
    } catch (err) {
      const key = err instanceof Error ? err.message : "";
      if (key === "step_up_required") setNeedsMfa(true);
      setError(messages[key] || "ยืนยันผลบันทึกไม่ได้ กรุณารีเฟรชสถานะ");
    } finally {
      setBusy(false);
    }
  }

  async function confirmMfa(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await readResponse(await fetch("/api/auth/2fa/verify", {
        method:"POST",
        headers:{"Content-Type":"application/json","X-Sarn-Step-Up":"keys"},
        body:JSON.stringify({code}),
      }));
      setSettings(await fetchSettings());
      setNeedsMfa(false);
      setNotice("ยืนยัน 2FA แล้ว กรุณากดบันทึกหรือทดสอบ");
      sessionChanged();
    } catch {
      setError("ยืนยัน 2FA ไม่สำเร็จ กรุณาตรวจรหัสแล้วลองใหม่");
    } finally {
      setCode("");
      setBusy(false);
    }
  }

  const router = draft.provider === "9router";
  return <main className={styles.page}>
    <nav aria-label="ตำแหน่งหน้า"><Link href="/connect/keys/">จัดการ API Key</Link> / โมเดล Embedding</nav>
    <h1>จัดการโมเดล Embedding</h1>
    <p>ตั้งค่าโมเดลสำหรับค้นหาด้วยเวกเตอร์ และทดสอบด้วยข้อความจำลอง</p>
    {error && <p role="alert" className={styles.error}>{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {!signedIn && session.kind !== "loading" && <Link href="/connect/#auth">เข้าสู่ระบบผู้ดูแล</Link>}
    {(session.kind === "loading" || (signedIn && !settings && !error)) && <p role="status">กำลังตรวจการตั้งค่า…</p>}
    {signedIn && settings && <>
      <dl className={styles.status}>
        <div><dt>9Router API key</dt><dd>{settings.credential_configured ? "ตั้งค่าแล้ว" : settings.credential_error ? "อ่านคีย์ไม่ได้" : "ยังไม่ได้ตั้งค่า"}</dd></div>
        <div><dt>Workers AI</dt><dd>{settings.workers_ai_bound ? "เชื่อมแล้ว" : "ยังไม่เชื่อม"}</dd></div>
        <div><dt>Vectorize</dt><dd>{settings.vectorize_bound ? "เชื่อมแล้ว" : "ยังไม่เชื่อม"}</dd></div>
      </dl>
      <form className={styles.card} onSubmit={event => {event.preventDefault(); void run("profile");}}>
        <h2>โปรไฟล์โมเดล</h2>
        <fieldset disabled={busy}>
          <label>ผู้ให้บริการ<select value={draft.provider} onChange={event => change("provider",event.target.value)}>
            <option value="9router">9Router</option><option value="workers_ai">Cloudflare Workers AI</option>
          </select></label>
          {router && <label>9Router Embeddings URL
            <input required type="url" value={draft.base_url} onChange={event => change("base_url", event.target.value)}
              aria-describedby="embedding-url-help" />
            <small id="embedding-url-help">ใช้ URL ของ 9Router ที่ได้รับอนุญาต ลงท้ายด้วย /v1 หรือ /v1/embeddings</small>
          </label>}
          <div className={styles.fields}>
            <label>Model ID<input required maxLength={120} placeholder={router ? "bge-m3" : "@cf/baai/bge-m3"} value={draft.model_id} onChange={event => change("model_id",event.target.value)} /></label>
            <label>จำนวนมิติ<input required type="number" min={1} max={1536} value={Number.isNaN(draft.expected_dimensions) ? "" : draft.expected_dimensions} onChange={event => change("expected_dimensions",event.target.valueAsNumber)} /></label>
          </div>
          <label>ชื่ออ้างอิงผู้ให้บริการต้นทาง (ไม่บังคับ)<input maxLength={120} value={draft.upstream_identity} onChange={event => change("upstream_identity",event.target.value)} /></label>
          <label className={styles.checkbox}><input type="checkbox" checked={draft.enabled} onChange={event => change("enabled",event.target.checked)} /> ให้ระบบเลือกใช้โปรไฟล์นี้เมื่อเปิดการค้นหาด้วยเวกเตอร์</label>
          <div className={styles.actions}>
            <button type="submit" disabled={!dirty || (router && !settings.approved_base_url)}>บันทึกโปรไฟล์</button>
            <button type="button" disabled={!settings.profile || dirty} onClick={() => void run("test")}>ทดสอบโปรไฟล์ที่บันทึกแล้ว</button>
          </div>
        </fieldset>
      </form>
      {router && <form className={styles.card} onSubmit={saveCredential} autoComplete="off">
        <h2>{settings.credential_configured ? "เปลี่ยน API key ของ 9Router" : "ตั้ง API key ของ 9Router"}</h2>
        <p>ระบบเข้ารหัสคีย์ก่อนบันทึก โดยใช้คีย์หลักที่เก็บใน Cloudflare Worker Secrets</p>
        {!settings.credential_store_ready && <p role="status">ระบบจัดเก็บคีย์ยังไม่พร้อม</p>}
        <fieldset disabled={busy || !settings.credential_store_ready}>
          <label>9Router API key<input type="password" name="api_key" required maxLength={4096} autoComplete="new-password" /></label>
          <button type="submit">บันทึก API key</button>
          <button type="button" onClick={() => void fetchSettings().then(setSettings).catch(() => setError("โหลดสถานะ Secret ไม่สำเร็จ"))}>รีเฟรชสถานะ</button>
        </fieldset>
      </form>}
      {needsMfa && <form className={styles.card} onSubmit={confirmMfa}>
        <label>รหัส 2FA<input autoComplete="one-time-code" inputMode="numeric" value={code} onChange={event => setCode(event.target.value)} required pattern="[0-9]{6}" maxLength={6} /></label>
        <button disabled={busy}>ยืนยัน 2FA</button>
      </form>}
      {result && <section className={styles.card} aria-live="polite">
        <h2>ทดสอบการเชื่อมต่อสำเร็จ</h2>
        <p>{result.model} · {result.dimensions} มิติ · {result.latency_ms} ms · Cosine {result.consistency_cosine}</p>
      </section>}
    </>}
  </main>;
}
