"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { sessionChanged, useSession } from "@/components/Session";
import styles from "@/app/connect/embedding/embedding.module.css";

const endpoint = "/api/admin/embedding";
const emptyProfile = {
  provider: "9router", base_url: "", model_id: "", expected_dimensions: 1024,
  upstream_identity: "", enabled: false,
};
type Profile = typeof emptyProfile;
type Settings = {
  profile: Profile | null;
  approved_base_url: string | null;
  vercel_base_url?: string;
  credential_configured: boolean;
  cf_access_configured?: boolean;
  vercel_credential_configured?: boolean;
  credential_store_ready: boolean;
  credential_error: boolean;
  workers_ai_bound: boolean;
  vectorize_bound: boolean;
  csrf: string;
  writeUntil: number;
};
type ServerStep = {
  ts?: number;
  at_ms: number;
  stage: string;
  status: "ok" | "warn" | "error";
  detail: string;
};
type LogEntry = {
  id: number;
  time: string;
  source: "client" | "worker";
  level: "info" | "ok" | "warn" | "error";
  text: string;
};
type TestResult = {
  model: string;
  dimensions: number;
  latency_ms: number;
  consistency_cosine: number;
  generation?: string;
  discovered_models?: Array<{ id: string }> | null;
  steps?: ServerStep[];
};
type TestState =
  | { kind: "idle" }
  | { kind: "running"; elapsedMs: number }
  | { kind: "success"; data: TestResult; elapsedMs: number }
  | { kind: "error"; code: string; httpStatus?: number; message: string; elapsedMs: number };

const messages: Record<string, string> = {
  search_db_not_bound: "ยังไม่ได้ผูกฐานข้อมูล SEARCH_DB กับ Worker กรุณาตรวจการตั้งค่า Cloudflare",
  admin_required: "หน้านี้เปิดให้เฉพาะผู้ดูแลระบบเท่านั้น",
  login_required: "เซสชันหมดอายุหรือยังไม่ได้เข้าสู่ระบบ กรุณาเข้าสู่ระบบใหม่",
  reauthenticate: "กรุณายืนยันตัวตนด้วย Google + 2FA ใหม่อีกครั้ง",
  step_up_required: "สิทธิ์ยืนยัน 2FA หมดอายุแล้ว กรุณากรอกรหัส 6 หลักจากแอปยืนยันตัวตนอีกครั้ง",
  origin_forbidden: "คำขอไม่ผ่านการตรวจสอบความปลอดภัย (CSRF/Origin) กรุณารีเฟรชหน้าเว็บแล้วลองใหม่",
  rate_limited: "ทำรายการถี่เกินไป กรุณารอประมาณ 1 นาทีแล้วลองใหม่",
  invalid_credential_input: "กรุณากรอก 9Router API Key ให้ถูกต้อง (ห้ามเว้นว่างหรือมีช่องว่าง)",
  invalid_cf_access_input: "กรุณากรอกทั้ง CF-Access-Client-Id และ CF-Access-Client-Secret ให้ครบทั้งสองช่อง",
  credential_store_unavailable: "ระบบจัดเก็บคีย์เข้ารหัสยังไม่พร้อม กรุณาตรวจ NINEROUTER_CREDENTIAL_MASTER ใน Worker Secrets และ SEARCH_DB",
  credential_missing: "ยังไม่ได้บันทึก 9Router API Key กรุณาบันทึกคีย์ด้านล่างก่อนเปิดใช้งานหรือทดสอบ",
  base_url_not_approved: "URL ที่กรอกไม่ตรงกับ NINEROUTER_BASE_URL ที่อนุญาตไว้บน Worker",
  invalid_base_url: "รูปแบบ URL ไม่ถูกต้อง ต้องขึ้นต้นด้วย https:// และไม่ชี้ไปยัง IP ภายใน",
  invalid_model_id: "กรุณาระบุชื่อ Model ID ให้ถูกต้อง",
  invalid_dimensions: "จำนวนมิติต้องเป็นเลขจำนวนเต็มระหว่าง 1 ถึง 1536 (ตามข้อจำกัดของ Vectorize)",
  workers_ai_not_bound: "ยังไม่ได้ผูก Cloudflare Workers AI (env.AI) กับ Worker",
  profile_not_configured: "ยังไม่มีโปรไฟล์ที่บันทึกไว้ กรุณากด 'บันทึกโปรไฟล์' ก่อนทดสอบ",
  embedding_dimension_mismatch: "จำนวนมิติที่ผู้ให้บริการส่งกลับมาไม่ตรงกับ 'จำนวนมิติ' ที่ตั้งไว้ กรุณาตรวจค่ามิติของโมเดล",
  embedding_cardinality_mismatch: "จำนวนเวกเตอร์ที่ได้รับไม่ตรงกับจำนวนข้อความทดสอบ",
  embedding_non_finite_value: "ผู้ให้บริการส่งค่าเวกเตอร์ไม่สมบูรณ์ (พบค่า NaN หรือ Infinity)",
  embedding_dimensions_unsupported: "จำนวนมิติเกินขีดจำกัดที่ Vectorize รองรับ (สูงสุด 1536 มิติ)",
  invalid_embedding_response: "คำตอบจาก 9Router ไม่ใช่รูปแบบ OpenAI Embeddings JSON ที่ถูกต้อง (ตรวจ URL ว่าลงท้ายด้วย /v1 และเลือกโมเดล Embedding จริง)",
  invalid_embedding_index: "ลำดับ index ในคำตอบของ 9Router ไม่ถูกต้อง",
  provider_redirect_blocked: "ปลายทาง 9Router ส่ง Redirect กลับมา (มักเกิดจากติด Cloudflare Access) — กรุณาใส่ CF-Access-Client-Id และ CF-Access-Client-Secret ด้านล่างแล้วลองทดสอบใหม่",
  provider_timeout: "เชื่อมต่อ 9Router เกินเวลาที่กำหนด (15 วินาที) กรุณาตรวจว่าเซิร์ฟเวอร์ปลายทางทำงานอยู่และตอบกลับได้",
  provider_unreachable: "Worker เชื่อมต่อไปยัง 9Router ไม่สำเร็จ กรุณาตรวจชื่อโดเมน, SSL/TLS, หรือ Cloudflare Tunnel",
  provider_http_400: "9Router ปฏิเสธคำขอ (HTTP 400) กรุณาตรวจชื่อ Model ID หรือพารามิเตอร์ dimensions ว่าโมเดลนี้รองรับหรือไม่",
  provider_http_401: "9Router ปฏิเสธ API Key (HTTP 401) กรุณาตรวจและบันทึก 9Router API Key ใหม่",
  provider_http_403: "ถูกปฏิเสธสิทธิ์ (HTTP 403) กรุณาตรวจ API Key, CF-Access Token หรือ WAF/Bot Fight Mode",
  provider_http_403_cf_waf: "ถูกบล็อกโดย Cloudflare WAF / Bot Fight Mode (HTTP 403) บนโดเมนต้นทาง — แนะนำปิด Bot Fight Mode หรือใช้ Vercel AI Gateway เชื่อมต่อตรงแทน",
  provider_http_403_cf_access: "ถูกปฏิเสธโดย Cloudflare Access Policy (HTTP 403) กรุณาตรวจ Service Token และเงื่อนไขประเทศ/Path บน Cloudflare Access",
  provider_http_403_api: "ถูกปฏิเสธสิทธิ์จาก API ต้นทาง (HTTP 403) กรุณาตรวจ API Key หรือสิทธิ์ใช้งานโมเดลนี้",
  provider_http_404: "ไม่พบเส้นทางหรือโมเดลบน 9Router (HTTP 404) กรุณาตรวจ Base URL (/v1) และชื่อ Model ID",
  provider_http_429: "ถูกจำกัดโควตา/อัตราเรียกใช้งานจาก 9Router หรือต้นทาง (HTTP 429) กรุณารอสักครู่แล้วลองใหม่",
  provider_http_500: "เซิร์ฟเวอร์ 9Router หรือโมเดลต้นทางเกิดข้อผิดพลาดภายใน (HTTP 500)",
  provider_http_502: "9Router เชื่อมต่อโมเดลต้นทางไม่สำเร็จ (HTTP 502 Bad Gateway)",
  provider_http_503: "บริการ 9Router หรือโมเดลต้นทางไม่พร้อมใช้งานชั่วคราว (HTTP 503)",
  provider_http_504: "9Router รอคำตอบจากโมเดลต้นทางนานเกินไป (HTTP 504 Gateway Timeout)",
};

function formatError(code: string, fallback: string): string {
  if (messages[code]) return messages[code];
  if (/^provider_http_\d{3}(?:_[a-z_]+)?$/.test(code)) {
    return `ผู้ให้บริการตอบกลับด้วยข้อผิดพลาด (${code.replace("provider_http_", "HTTP ")}) กรุณาตรวจการตั้งค่าและสิทธิ์ API`;
  }
  return code ? `${fallback} (รหัส: ${code})` : fallback;
}

class ApiError extends Error {
  status: number;
  steps?: ServerStep[];
  constructor(code: string, status: number, steps?: ServerStep[]) {
    super(code);
    this.status = status;
    this.steps = steps;
  }
}

function formatTimestamp(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number, len = 2) => String(n).padStart(len, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

async function readResponse<T>(response: Response): Promise<T> {
  const data = await response.json().catch(() => ({} as Record<string, unknown>));
  if (!response.ok || data.ok === false) {
    const steps = Array.isArray(data.steps) ? (data.steps as ServerStep[]) : undefined;
    throw new ApiError(typeof data.error === "string" ? data.error : "request_failed", response.status, steps);
  }
  return data as T;
}

export default function EmbeddingPanel({ embedded = false }: { embedded?: boolean }) {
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
  const [testState, setTestState] = useState<TestState>({ kind: "idle" });
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const logSeq = useRef(0);
  const logEndRef = useRef<HTMLOListElement>(null);

  function pushLog(source: "client" | "worker", level: "info" | "ok" | "warn" | "error", text: string, timestampMs?: number) {
    const label = formatTimestamp(timestampMs ?? Date.now());
    logSeq.current += 1;
    setLogs(prev => [...prev.slice(-49), { id: logSeq.current, time: label, source, level, text }]);
  }

  useEffect(() => {
    const el = logEndRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [logs]);

  function fetchSettings(signal?: AbortSignal) {
    return fetch(endpoint + "/profile", { cache: "no-store", signal }).then(readResponse<Settings>);
  }

  useEffect(() => {
    const controller = new AbortController();
    setSettings(undefined);
    setDraft(emptyProfile);
    setTestState({ kind: "idle" });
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
        } : { ...emptyProfile, base_url: data.approved_base_url ?? "" });
      }).catch(err => {
        if (!controller.signal.aborted) setError(messages[err.message] || "โหลดโปรไฟล์ไม่สำเร็จ");
      });
    }
    return () => controller.abort();
  }, [actor]);

  function change<K extends keyof Profile>(field: K, value: Profile[K]) {
    setDraft(previous => {
      const next = { ...previous, [field]: value };
      if (field === "provider" && value === "vercel_ai_gateway") {
        next.base_url = settings?.vercel_base_url || "https://ai-gateway.vercel.sh/v1";
        if (next.model_id.startsWith("vercel/")) {
          next.model_id = next.model_id.slice("vercel/".length);
        }
      } else if (field === "provider" && value === "9router" && settings?.approved_base_url) {
        next.base_url = settings.approved_base_url;
      }
      return next;
    });
    setDirty(true);
    setTestState({ kind: "idle" });
    setNotice("");
  }

  async function run(action: "profile" | "test") {
    if (!settings || busy) return;
    setError("");
    if (action !== "test" && Date.now() >= settings.writeUntil) {
      setNeedsMfa(true);
      return;
    }
    setBusy(true);
    setNotice("");
    const startedAt = Date.now();
    let timer: number | undefined;
    let nextHeartbeat = 2000;
    if (action === "test") {
      setLogs([]);
      setTestState({ kind: "running", elapsedMs: 0 });
      const providerLabel =
        draft.provider === "9router"
          ? "9Router"
          : draft.provider === "vercel_ai_gateway"
            ? "Vercel AI Gateway"
            : "Workers AI";
      pushLog("client", "info", `เริ่มทดสอบโปรไฟล์ ${providerLabel} (${draft.model_id || "-"}, ${draft.expected_dimensions} มิติ)`, startedAt);
      if (draft.provider === "9router") {
        pushLog(
          "client",
          settings.credential_configured && settings.cf_access_configured ? "ok" : "warn",
          `ตรวจสถานะเบื้องต้น: API Key (${settings.credential_configured ? "ตั้งค่าแล้ว" : "ยังไม่ตั้งค่า"}) · CF Access (${settings.cf_access_configured ? "ตั้งค่าแล้ว" : "ยังไม่ตั้งค่า"})`,
        );
      } else if (draft.provider === "vercel_ai_gateway") {
        pushLog(
          "client",
          settings.vercel_credential_configured ? "ok" : "warn",
          `ตรวจสถานะเบื้องต้น: Vercel AI Gateway API Key (${settings.vercel_credential_configured ? "ตั้งค่าแล้ว" : "ยังไม่ตั้งค่า"})`,
        );
      }
      pushLog("client", "info", "ส่งคำขอ POST /api/admin/embedding/test ไปยัง Cloudflare Worker…");
      timer = window.setInterval(() => {
        const elapsed = Date.now() - startedAt;
        setTestState({ kind: "running", elapsedMs: elapsed });
        if (elapsed >= nextHeartbeat) {
          pushLog("client", "info", `กำลังรอการตอบกลับจากปลายทาง… (${(elapsed / 1000).toFixed(1)}s / timeout 15s)`);
          nextHeartbeat += 3000;
        }
      }, 100);
    } else {
      setTestState({ kind: "idle" });
    }
    try {
      const data = {
        provider: draft.provider,
        base_url:
          draft.provider === "9router"
            ? draft.base_url
            : draft.provider === "vercel_ai_gateway"
              ? (settings.vercel_base_url || "https://ai-gateway.vercel.sh/v1")
              : null,
        model_id: draft.model_id,
        expected_dimensions: draft.expected_dimensions,
        upstream_identity: draft.upstream_identity,
        enabled: draft.enabled,
      };
      const response = await fetch(endpoint + "/" + action, {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json", "X-Sarn-CSRF": settings.csrf },
        body: JSON.stringify(action === "profile" ? data : {}),
      });
      if (action === "profile") {
        await readResponse(response);
        const saved = await fetchSettings();
        setSettings(saved);
        if (saved.profile) setDraft({ ...saved.profile, base_url: saved.profile.base_url ?? "", upstream_identity: saved.profile.upstream_identity ?? "" });
        setDirty(false);
        setNotice("บันทึกโปรไฟล์เรียบร้อย");
      } else {
        const resData = await readResponse<TestResult>(response);
        if (Array.isArray(resData.steps)) {
          for (const st of resData.steps) {
            pushLog("worker", st.status, `[${st.stage}] ${st.detail}`, st.ts ?? (startedAt + st.at_ms));
          }
        }
        const totalMs = Date.now() - startedAt;
        pushLog("client", "ok", `เสร็จสิ้น: เชื่อมต่อสำเร็จ (${resData.dimensions} มิติ · ${resData.latency_ms} ms)`);
        setTestState({ kind: "success", data: resData, elapsedMs: totalMs });
      }
    } catch (err) {
      const key = err instanceof Error ? err.message : "";
      const httpStatus = err instanceof ApiError ? err.status : undefined;
      const serverSteps = err instanceof ApiError ? err.steps : undefined;
      if (key === "step_up_required") setNeedsMfa(true);
      const formatted = formatError(key, "ดำเนินการไม่สำเร็จ กรุณาตรวจการตั้งค่าแล้วลองใหม่");
      if (action === "test") {
        if (Array.isArray(serverSteps)) {
          for (const st of serverSteps) {
            pushLog("worker", st.status, `[${st.stage}] ${st.detail}`, st.ts ?? (startedAt + st.at_ms));
          }
        }
        const totalMs = Date.now() - startedAt;
        pushLog("client", "error", `สิ้นสุดด้วยข้อผิดพลาด${httpStatus ? ` (HTTP ${httpStatus})` : ""}: ${key || "network_error"}`);
        setTestState({ kind: "error", code: key || "network_error", httpStatus, message: formatted, elapsedMs: totalMs });
      } else {
        setError(formatted);
      }
    } finally {
      if (timer !== undefined) window.clearInterval(timer);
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
    setTestState({ kind: "idle" });
    try {
      await readResponse(await fetch(endpoint + "/credential", {
        method: "POST", cache: "no-store",
        headers: { "Content-Type": "application/json", "X-Sarn-CSRF": settings.csrf },
        body: payload,
      }));
      setNotice("บันทึกคีย์ 9Router แบบเข้ารหัสแล้ว");
      setSettings(await fetchSettings());
    } catch (err) {
      const key = err instanceof Error ? err.message : "";
      if (key === "step_up_required") setNeedsMfa(true);
      setError(formatError(key, "บันทึก API Key ไม่สำเร็จ กรุณารีเฟรชสถานะแล้วลองใหม่"));
    } finally {
      setBusy(false);
    }
  }

  async function saveCfAccess(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!settings || busy) return;
    if (Date.now() >= settings.writeUntil) {
      setNeedsMfa(true);
      return;
    }
    const form = event.currentTarget;
    const fields = new FormData(form);
    const payload = JSON.stringify({
      cf_access_client_id: String(fields.get("cf_access_client_id") ?? "").trim(),
      cf_access_client_secret: String(fields.get("cf_access_client_secret") ?? "").trim(),
    });
    form.reset();
    setBusy(true);
    setError("");
    setNotice("");
    setTestState({ kind: "idle" });
    try {
      await readResponse(await fetch(endpoint + "/credential", {
        method: "POST", cache: "no-store",
        headers: { "Content-Type": "application/json", "X-Sarn-CSRF": settings.csrf },
        body: payload,
      }));
      setNotice("บันทึก Cloudflare Access Service Token แบบเข้ารหัสแล้ว");
      setSettings(await fetchSettings());
    } catch (err) {
      const key = err instanceof Error ? err.message : "";
      if (key === "step_up_required") setNeedsMfa(true);
      setError(formatError(key, "บันทึก CF Access Token ไม่สำเร็จ กรุณาลองใหม่"));
    } finally {
      setBusy(false);
    }
  }

  async function clearCfAccess() {
    if (!settings || busy) return;
    if (Date.now() >= settings.writeUntil) {
      setNeedsMfa(true);
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    setTestState({ kind: "idle" });
    try {
      await readResponse(await fetch(endpoint + "/credential", {
        method: "POST", cache: "no-store",
        headers: { "Content-Type": "application/json", "X-Sarn-CSRF": settings.csrf },
        body: JSON.stringify({ clear_cf_access: true }),
      }));
      setNotice("ล้าง Cloudflare Access Service Token แล้ว");
      setSettings(await fetchSettings());
    } catch (err) {
      const key = err instanceof Error ? err.message : "";
      if (key === "step_up_required") setNeedsMfa(true);
      setError(formatError(key, "ล้าง CF Access Token ไม่สำเร็จ"));
    } finally {
      setBusy(false);
    }
  }

  async function saveVercelKey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!settings || busy) return;
    if (Date.now() >= settings.writeUntil) {
      setNeedsMfa(true);
      return;
    }
    const form = event.currentTarget;
    const fields = new FormData(form);
    const payload = JSON.stringify({
      vercel_api_key: String(fields.get("vercel_api_key") ?? "").trim(),
    });
    form.reset();
    setBusy(true);
    setError("");
    setNotice("");
    setTestState({ kind: "idle" });
    try {
      await readResponse(await fetch(endpoint + "/credential", {
        method: "POST", cache: "no-store",
        headers: { "Content-Type": "application/json", "X-Sarn-CSRF": settings.csrf },
        body: payload,
      }));
      setNotice("บันทึก Vercel AI Gateway API Key แบบเข้ารหัสแล้ว");
      setSettings(await fetchSettings());
    } catch (err) {
      const key = err instanceof Error ? err.message : "";
      if (key === "step_up_required") setNeedsMfa(true);
      setError(formatError(key, "บันทึก Vercel AI Gateway API Key ไม่สำเร็จ กรุณาลองใหม่"));
    } finally {
      setBusy(false);
    }
  }

  async function clearVercelKey() {
    if (!settings || busy) return;
    if (Date.now() >= settings.writeUntil) {
      setNeedsMfa(true);
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    setTestState({ kind: "idle" });
    try {
      await readResponse(await fetch(endpoint + "/credential", {
        method: "POST", cache: "no-store",
        headers: { "Content-Type": "application/json", "X-Sarn-CSRF": settings.csrf },
        body: JSON.stringify({ clear_vercel_api_key: true }),
      }));
      setNotice("ล้าง Vercel AI Gateway API Key แล้ว");
      setSettings(await fetchSettings());
    } catch (err) {
      const key = err instanceof Error ? err.message : "";
      if (key === "step_up_required") setNeedsMfa(true);
      setError(formatError(key, "ล้าง Vercel AI Gateway API Key ไม่สำเร็จ"));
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
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Sarn-Step-Up": "keys" },
        body: JSON.stringify({ code }),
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
  const vercel = draft.provider === "vercel_ai_gateway";
  const providerDisplay = router ? "9Router" : vercel ? "Vercel AI Gateway" : "Workers AI";
  return (
    <div className={embedded ? styles.embedded : styles.page}>
      {!embedded && (
        <>
          <h1>จัดการโมเดล Embedding</h1>
          <p>ตั้งค่าโมเดลสำหรับค้นหาด้วยเวกเตอร์ และทดสอบด้วยข้อความจำลอง</p>
        </>
      )}
      {error && <p role="alert" className={styles.error}>{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {!signedIn && session.kind !== "loading" && <Link href="/connect/#auth">เข้าสู่ระบบผู้ดูแล</Link>}
      {(session.kind === "loading" || (signedIn && !settings && !error)) && <p role="status">กำลังตรวจการตั้งค่า…</p>}
      {signedIn && settings && <>
        <dl className={styles.status}>
          <div><dt>9Router API key</dt><dd>{settings.credential_configured ? "ตั้งค่าแล้ว" : settings.credential_error ? "อ่านคีย์ไม่ได้" : "ยังไม่ได้ตั้งค่า"}</dd></div>
          <div><dt>Cloudflare Access</dt><dd>{settings.cf_access_configured ? "ตั้งค่าแล้ว" : "ยังไม่ได้ตั้งค่า"}</dd></div>
          <div><dt>Vercel AI Gateway</dt><dd>{settings.vercel_credential_configured ? "ตั้งค่าแล้ว" : "ยังไม่ได้ตั้งค่า"}</dd></div>
          <div><dt>Vectorize</dt><dd>{settings.vectorize_bound ? "เชื่อมแล้ว" : "ยังไม่เชื่อม"}</dd></div>
        </dl>
        <form className={styles.card} onSubmit={event => { event.preventDefault(); void run("profile"); }}>
          <h2>โปรไฟล์โมเดล</h2>
          <fieldset disabled={busy}>
            <label>ผู้ให้บริการ<select value={draft.provider} onChange={event => change("provider", event.target.value)}>
              <option value="vercel_ai_gateway">Vercel AI Gateway (เชื่อมต่อตรง · แนะนำ)</option>
              <option value="9router">9Router</option>
              <option value="workers_ai">Cloudflare Workers AI</option>
            </select></label>
            {router && <label>9Router Embeddings URL
              <input required type="url" value={draft.base_url} onChange={event => change("base_url", event.target.value)}
                aria-describedby="embedding-url-help" />
              <small id="embedding-url-help">ใช้ URL ของ 9Router ที่ได้รับอนุญาต ลงท้ายด้วย /v1 หรือ /v1/embeddings</small>
            </label>}
            {vercel && <label>Vercel AI Gateway Endpoint
              <input readOnly type="url" value={settings.vercel_base_url || "https://ai-gateway.vercel.sh/v1"} />
              <small>เชื่อมต่อตรงไปยัง Vercel AI Gateway (ไม่ผ่าน Cloudflare Tunnel / Access)</small>
            </label>}
            <div className={styles.fields}>
              <label>Model ID<input required maxLength={120} placeholder={vercel ? "alibaba/qwen3-embedding-8b" : router ? "vercel/alibaba/qwen3-embedding-8b" : "@cf/baai/bge-m3"} value={draft.model_id} onChange={event => change("model_id", event.target.value)} /></label>
              <label>จำนวนมิติ<input required type="number" min={1} max={1536} value={Number.isNaN(draft.expected_dimensions) ? "" : draft.expected_dimensions} onChange={event => change("expected_dimensions", event.target.valueAsNumber)} /></label>
            </div>
            <label>ชื่ออ้างอิงผู้ให้บริการต้นทาง (ไม่บังคับ)<input maxLength={120} value={draft.upstream_identity} onChange={event => change("upstream_identity", event.target.value)} /></label>
            <label className={styles.checkbox}><input type="checkbox" checked={draft.enabled} onChange={event => change("enabled", event.target.checked)} /> ให้ระบบเลือกใช้โปรไฟล์นี้เมื่อเปิดการค้นหาด้วยเวกเตอร์</label>
            <div className={styles.actions}>
              <button type="submit" disabled={!dirty || (router && !settings.approved_base_url)}>บันทึกโปรไฟล์</button>
            </div>
          </fieldset>
        </form>
        <section className={styles.card} aria-live="polite">
          <h2>ทดสอบการเชื่อมต่อเบื้องต้น (Embedding Test)</h2>
          <p>ส่งคำขอทดสอบด้วยข้อความจำลอง (ไม่ใช้ข้อมูล Wiki จริง) เพื่อตรวจการเชื่อมต่อ, สิทธิ์ API Key และจำนวนมิติของเวกเตอร์</p>
          <pre className={styles.preview}>{router
            ? `POST ${(draft.base_url || settings.approved_base_url || "https://.../v1").replace(/\/+$/, "")}/embeddings\nAuthorization: Bearer ${settings.credential_configured ? "•••• (ตั้งค่าแล้ว)" : "(ยังไม่ได้ตั้งค่า)"}\nCF-Access-Client-Id / Secret: ${settings.cf_access_configured ? "ตั้งค่าแล้ว" : "ยังไม่ได้ตั้งค่า"}\nBody: ${JSON.stringify({ model: draft.model_id || "<model_id>", input: ["SARN synthetic connection test", "SARN synthetic connection test"], dimensions: Number.isFinite(draft.expected_dimensions) ? draft.expected_dimensions : 1024, encoding_format: "float" })}`
            : vercel
              ? `POST ${(settings.vercel_base_url || "https://ai-gateway.vercel.sh/v1")}/embeddings\nAuthorization: Bearer ${settings.vercel_credential_configured ? "•••• (ตั้งค่าแล้ว)" : "(ยังไม่ได้ตั้งค่า)"}\nBody: ${JSON.stringify({ model: draft.model_id || "alibaba/qwen3-embedding-8b", input: ["SARN synthetic connection test", "SARN synthetic connection test"], dimensions: Number.isFinite(draft.expected_dimensions) ? draft.expected_dimensions : 1024, encoding_format: "float" })}`
              : `Workers AI: env.AI.run(${JSON.stringify(draft.model_id || "@cf/baai/bge-m3")}, { text: ["SARN synthetic connection test", "SARN synthetic connection test"] })\nExpected dimensions: ${Number.isFinite(draft.expected_dimensions) ? draft.expected_dimensions : 1024}`}</pre>
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.primaryBtn}
              disabled={!settings.profile || dirty || busy}
              onClick={() => void run("test")}
            >
              {testState.kind === "running" && <span className={styles.spinner} aria-hidden="true" />}
              {testState.kind === "running"
                ? `กำลังทดสอบ… (${(testState.elapsedMs / 1000).toFixed(1)}s)`
                : "ทดสอบการเชื่อมต่อ (Test Embedding)"}
            </button>
          </div>
          {(!settings.profile || dirty) && (
            <p className={styles.hint}>
              {!settings.profile ? "กรุณากด 'บันทึกโปรไฟล์' ด้านบนก่อนเริ่มทดสอบ" : "มีการแก้ไขโปรไฟล์ที่ยังไม่บันทึก กรุณากด 'บันทึกโปรไฟล์' ก่อนทดสอบ"}
            </p>
          )}
          {testState.kind === "running" && (
            <div className={`${styles.resultBox} ${styles.resultWait}`} role="status">
              <span className={styles.spinner} aria-hidden="true" />
              <span>กำลังส่งคำขอทดสอบไปยัง {providerDisplay} และรอผลลัพธ์… ({(testState.elapsedMs / 1000).toFixed(1)} วินาที)</span>
            </div>
          )}
          {testState.kind === "success" && (
            <div className={`${styles.resultBox} ${styles.resultOk}`} role="status">
              <div className={styles.resultHead}>
                <span>ทดสอบการเชื่อมต่อสำเร็จ</span>
                <span className={styles.badge}>HTTP 200 · {testState.data.latency_ms} ms</span>
              </div>
              <dl className={styles.metrics}>
                <div><dt>โมเดล</dt><dd>{testState.data.model}</dd></div>
                <div><dt>มิติเวกเตอร์</dt><dd>{testState.data.dimensions} มิติ</dd></div>
                <div><dt>ความสม่ำเสมอ (Cosine)</dt><dd>{testState.data.consistency_cosine}</dd></div>
                {testState.data.generation && <div><dt>Generation</dt><dd>{testState.data.generation}</dd></div>}
                {Array.isArray(testState.data.discovered_models) && (
                  <div><dt>โมเดลที่ค้นพบ</dt><dd>{testState.data.discovered_models.length} โมเดล</dd></div>
                )}
              </dl>
            </div>
          )}
          {testState.kind === "error" && (
            <div className={`${styles.resultBox} ${styles.resultErr}`} role="alert">
              <div className={styles.resultHead}>
                <span>ทดสอบการเชื่อมต่อไม่สำเร็จ</span>
                <span className={styles.badge}>
                  {testState.httpStatus ? `HTTP ${testState.httpStatus} · ` : ""}{testState.code} · {(testState.elapsedMs / 1000).toFixed(1)}s
                </span>
              </div>
              <p>{testState.message}</p>
            </div>
          )}
          {logs.length > 0 && (
            <div className={styles.logBox}>
              <div className={styles.logHead}>
                <span>Log การทำงานแบบ Real-time ({logs.length} รายการ)</span>
                <button type="button" className={styles.logClear} disabled={busy} onClick={() => setLogs([])}>ล้าง Log</button>
              </div>
              <ol ref={logEndRef} className={styles.logList} aria-label="Log การทดสอบ Embedding">
                {logs.map(entry => {
                  const levelClass = entry.level === "ok"
                    ? styles.logOk
                    : entry.level === "warn"
                      ? styles.logWarn
                      : entry.level === "error"
                        ? styles.logErr
                        : styles.logInfo;
                  return (
                    <li key={entry.id} className={`${styles.logRow} ${levelClass}`}>
                      <span className={styles.logTime}>{entry.time}</span>
                      <span className={styles.logTag}>{entry.source}</span>
                      <span>{entry.text}</span>
                    </li>
                  );
                })}
              </ol>
            </div>
          )}
        </section>
        {vercel && <form className={styles.card} onSubmit={saveVercelKey} autoComplete="off">
          <h2>{settings.vercel_credential_configured ? "เปลี่ยน Vercel AI Gateway API Key" : "ตั้ง Vercel AI Gateway API Key"}</h2>
          <p>สร้างคีย์จาก Vercel Dashboard → AI Gateway → API Keys ระบบเข้ารหัสด้วย AES-GCM ก่อนบันทึก และไม่แสดงค่าซ้ำ</p>
          {!settings.credential_store_ready && <p role="status">ระบบจัดเก็บคีย์ยังไม่พร้อม</p>}
          <fieldset disabled={busy || !settings.credential_store_ready}>
            <label>AI_GATEWAY_API_KEY<input type="password" name="vercel_api_key" required maxLength={4096} autoComplete="new-password" placeholder="vck_..." /></label>
            <div className={styles.actions}>
              <button type="submit">บันทึก Vercel API Key</button>
              {settings.vercel_credential_configured && <button type="button" onClick={() => void clearVercelKey()}>ล้าง Vercel API Key</button>}
            </div>
          </fieldset>
        </form>}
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
        {router && <form className={styles.card} onSubmit={saveCfAccess} autoComplete="off">
          <h2>{settings.cf_access_configured ? "แก้ไข Cloudflare Access Service Token" : "เพิ่ม Cloudflare Access Service Token (ไม่บังคับ)"}</h2>
          <p>ใช้เมื่อ 9Router อยู่หลัง Cloudflare Access ระบบเข้ารหัสด้วยคีย์หลักก่อนบันทึก และไม่แสดงค่าซ้ำ</p>
          <fieldset disabled={busy || !settings.credential_store_ready}>
            <label>CF-Access-Client-Id<input type="password" name="cf_access_client_id" required maxLength={512} autoComplete="new-password" /></label>
            <label>CF-Access-Client-Secret<input type="password" name="cf_access_client_secret" required maxLength={4096} autoComplete="new-password" /></label>
            <div className={styles.actions}>
              <button type="submit">บันทึก CF Access Token</button>
              {settings.cf_access_configured && <button type="button" onClick={() => void clearCfAccess()}>ล้าง CF Access Token</button>}
            </div>
          </fieldset>
        </form>}
        {needsMfa && <form className={styles.card} onSubmit={confirmMfa}>
          <label>รหัส 2FA<input autoComplete="one-time-code" inputMode="numeric" value={code} onChange={event => setCode(event.target.value)} required pattern="[0-9]{6}" maxLength={6} /></label>
          <button disabled={busy}>ยืนยัน 2FA</button>
        </form>}
      </>}
    </div>
  );
}
