"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import Icon from "@/components/Icon";
import { useSession, sessionChanged } from "@/components/Session";
import s from "./keys.module.css";

const rights = { read: "อ่าน Wiki (Legacy)", edit: "อ่านและแก้ไข Wiki (Legacy)", ingest: "นำเข้าข้อมูล (Ingest)" };
const presetLabels: Record<string, string> = {
  L1: "L1 Reader · อ่านและค้นหา",
  L2: "L2 Contributor · อ่านและเขียน",
  L3: "L3 Curator · จัดระเบียบ/ย้ายไฟล์",
  L4: "L4 Maintainer · ประวัติ/ถังขยะ",
};
const addonOptions = [
  { id: "index.manage", label: "index.manage (สั่ง Reindex แบบจำกัดขอบเขต)" },
  { id: "history.read", label: "history.read (อ่านประวัติเวอร์ชัน)" },
  { id: "activity.read", label: "activity.read (อ่านไทม์ไลน์กิจกรรม)" },
  { id: "memory.ingest", label: "memory.ingest (นำเข้าไฟล์ต้นทาง)" },
  { id: "agent.register", label: "agent.register (ลงทะเบียน Agent ของตนเอง)" },
  { id: "agent.send", label: "agent.send (ส่งงานระหว่าง Agent)" },
  { id: "agent.inbox", label: "agent.inbox (อ่าน Inbox ของตนเองและ Broadcast)" },
];

type RecordKey = {
  id: string;
  agent: string;
  scope: keyof typeof rights;
  role_preset?: "L1" | "L2" | "L3" | "L4" | null;
  capabilities_json?: string | null;
  allowed_prefixes_json?: string | null;
  policy_version?: number;
  label?: string | null;
  created_at: number;
  created_by: string;
  revoked_at: number | null;
  revoked_by: string | null;
  expires_at: number;
  last_used: number | null;
  replaces: string | null;
};

type Entry = Omit<RecordKey, "scope"> & {
  rawScope: keyof typeof rights;
  scope: string;
  addons: string[];
  prefixes: string[];
  last: string;
  expiry: string;
};

const endpoint = "/api/admin/keys";
const filters = ["ทั้งหมด", "ใช้งาน", "เพิกถอนแล้ว", "หมดอายุ"];
type Action = "create" | "update" | "rotate" | "revoke" | "reveal";
const labels: Record<Action, string> = {
  create: "สร้าง API Key",
  update: "ปรับระดับสิทธิ์คีย์",
  rotate: "ออกคีย์ใหม่",
  revoke: "เพิกถอนคีย์",
  reveal: "เก็บคีย์ไว้ตอนนี้",
};
const keyErrorMessages: Record<string, string> = {
  invalid_request: "ข้อมูลไม่ครบถ้วน กรุณาตรวจสอบชื่อ Agent และระดับสิทธิ์อีกครั้ง",
  invalid_id: "รหัสคีย์ไม่ถูกต้อง กรุณาปิดหน้าต่างแล้วโหลดรายการใหม่",
  invalid_days: "อายุคีย์ต้องเป็น 7, 30 หรือ 90 วันเท่านั้น",
  invalid_role_preset: "ระดับสิทธิ์ที่เลือกไม่ถูกต้อง (Agent Key ใช้ได้เฉพาะ L1–L4 หรือ Ingest)",
  invalid_addons: "สิทธิ์เสริม (Add-ons) ที่เลือกไม่ถูกต้อง",
  invalid_allowed_prefixes: "ชื่อโฟลเดอร์ไม่ถูกต้อง (ใช้ตัวอักษรอังกฤษ ตัวเลข ขีด หรือทับ เช่น notes/ และห้ามระบุโฟลเดอร์ระบบ)",
  key_changed: "สถานะคีย์เปลี่ยนไปแล้ว (อาจถูกเพิกถอนหรือหมดอายุ) ปิดหน้าต่างเพื่อโหลดรายการใหม่",
  migration_required: "ฐานข้อมูลคีย์ยังเป็นเวอร์ชันเก่า กรุณารัน migration 0001 ก่อนปรับระดับเป็น L1–L4",
  database_unavailable: "เชื่อมต่อฐานข้อมูลคีย์ไม่ได้ชั่วคราว กรุณาลองใหม่ในอีกสักครู่",
  rate_limited: "ทำรายการถี่เกินไป กรุณารอสักครู่แล้วลองใหม่",
  origin_forbidden: "คำขอไม่ผ่านการตรวจสอบความปลอดภัย (CSRF/Origin) กรุณารีเฟรชหน้าเว็บแล้วลองใหม่",
};

const date = (t: number) => new Date(t).toLocaleString("th-TH", { dateStyle: "short", timeStyle: "short" });

function safeStringList(raw?: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function formatRight(k: RecordKey, addons: string[], prefixes: string[]): string {
  const base = k.role_preset && presetLabels[k.role_preset] ? presetLabels[k.role_preset] : rights[k.scope];
  const extras: string[] = [];
  if (addons.length) extras.push("+" + addons.join(", "));
  if (prefixes.length) extras.push("โฟลเดอร์: " + prefixes.join(", "));
  return extras.length ? `${base} (${extras.join(" · ")})` : base;
}

export default function KeysPage() {
  const session = useSession();
  if (session.kind !== "signed-in") return <main className={s.page}>
    <h1>จัดการ API Key</h1>
    {session.kind === "loading" ? <p>กำลังตรวจสอบเซสชัน…</p> :
      session.kind === "error" ? <button onClick={sessionChanged}>ตรวจสอบเซสชันอีกครั้ง</button> :
      session.kind === "two-factor" ? <a className="btn btnPrimary" href="/connect/#auth">ยืนยัน 2FA ต่อ</a> :
      <a className="btn btnPrimary" href="/api/auth/google?next=%2Fconnect%2Fkeys%2F">เข้าสู่ระบบผู้ดูแล</a>}
  </main>;
  return <KeyManager key={session.actor.id + session.expiresAt} />;
}

function KeyManager() {
  const [writeUntil, setWriteUntil] = useState(0);
  const [stepUp, setStepUp] = useState(false);
  const [keys, setKeys] = useState<Entry[]>([]);
  const [access, setAccess] = useState("loading");
  const [until, setUntil] = useState(0);
  const [now, setNow] = useState(0);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState(0);
  const [query, setQuery] = useState("");
  const [action, setAction] = useState<Action>("create");
  const [target, setTarget] = useState<Entry>();
  const [secret, setSecret] = useState("");
  const [notice, setNotice] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const csrf = useRef("");

  async function refresh() {
    try {
      const res = await fetch(endpoint, { cache: "no-store", credentials: "same-origin" });
      if (!res.ok) {
        setAccess(res.status === 401 ? "login" : res.status === 403 ? "denied" : "error");
        setKeys([]);
        return;
      }
      const data: { keys: RecordKey[]; csrf: string; validUntil: number; writeUntil: number } = await res.json();
      setKeys(data.keys.map(k => {
        const addons = safeStringList(k.capabilities_json);
        const prefixes = safeStringList(k.allowed_prefixes_json);
        return {
          ...k,
          rawScope: k.scope,
          addons,
          prefixes,
          scope: formatRight(k, addons, prefixes),
          expiry: date(k.expires_at),
          last: k.last_used ? date(k.last_used) : "ยังไม่เคยใช้",
        };
      }));
      csrf.current = data.csrf;
      setUntil(data.validUntil);
      setWriteUntil(data.writeUntil);
      setNow(Date.now());
      setAccess("ready");
      return true;
    } catch { setAccess("error"); }
  }
  useEffect(() => {
    void refresh();
    function hide() { setSecret(""); setKeys([]); setAccess("login"); }
    function restore(e: PageTransitionEvent) { if (e.persisted) void refresh(); }
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", restore);
    return () => { window.removeEventListener("pagehide", hide); window.removeEventListener("pageshow", restore); };
  }, []);
  useEffect(() => {
    if (!until) return;
    const timer = window.setTimeout(() => {
      setSecret(""); setKeys([]); setAccess("login");
    }, Math.max(0, until - Date.now()));
    const clock = window.setInterval(() => setNow(Date.now()), 30000);
    return () => { clearTimeout(timer); clearInterval(clock); };
  }, [until]);

  function open(mode: Action, entry?: Entry) {
    setStepUp(Date.now() >= writeUntil);
    setAction(mode); setTarget(entry); setNotice("");
    dialog.current?.showModal();
  }

  async function submit(form: HTMLFormElement) {
    if (busy) return;
    if (action === "reveal") return dialog.current?.close();
    const data = new FormData(form);
    setBusy(true); setNotice("");
    try {
      if (stepUp) {
        const check = await fetch("/api/auth/2fa/verify", {
          method: "POST", credentials: "same-origin", cache: "no-store",
          headers: { "Content-Type": "application/json", "X-Sarn-Step-Up": "keys" },
          body: JSON.stringify({ code: data.get("code") }),
        });
        const field = form.elements.namedItem("code");
        if (field instanceof HTMLInputElement) field.value = "";
        if (!check.ok) {
          setNotice(check.status === 429 ? "กรุณารอก่อนลองใหม่" : "ยืนยันไม่สำเร็จ กรุณาใช้รหัสใหม่จากแอป");
          return;
        }
        if (!await refresh()) return;
        setStepUp(false);
      }

      const payload: Record<string, unknown> = { action, id: target?.id };
      if (action === "create") payload.agent = data.get("agent");
      if (action === "create" || action === "rotate") payload.days = Number(data.get("days"));
      if (action === "create" || action === "update") {
        const roleChoice = String(data.get("role") || "L1");
        if (roleChoice === "ingest") {
          payload.scope = "ingest";
          payload.role_preset = null;
        } else {
          payload.role_preset = roleChoice;
        }
        payload.addons = data.getAll("addons").map(String);
        const rawPrefixes = String(data.get("allowed_prefixes") || "")
          .split(",")
          .map(p => p.trim())
          .filter(Boolean);
        payload.allowed_prefixes = rawPrefixes;
        const labelText = String(data.get("label") || "").trim();
        if (labelText) payload.label = labelText;
      }

      const res = await fetch(endpoint, {
        method: "POST", credentials: "same-origin", cache: "no-store",
        headers: { "Content-Type": "application/json", "X-Sarn-CSRF": csrf.current },
        body: JSON.stringify(payload),
      });
      if (res.status === 401 && (await res.json()).error === "step_up_required") {
        setStepUp(true); setNotice("กรุณายืนยัน 2FA ก่อนเปลี่ยนแปลงคีย์"); return;
      }
      if (res.status === 401 || res.status === 403) { dialog.current?.close(); sessionChanged(); return; }
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({} as { error?: string }));
        const code = typeof errBody?.error === "string" ? errBody.error : "";
        setNotice(
          keyErrorMessages[code] ||
          (res.status === 409 ? "สถานะคีย์เปลี่ยนไปแล้ว ปิดหน้าต่างเพื่อโหลดใหม่" :
          res.status === 400 ? "ตรวจสอบชื่อ Agent, ระดับสิทธิ์ และชื่อโฟลเดอร์อีกครั้ง" :
          `ดำเนินการไม่สำเร็จ${code ? ` (${code})` : ""} ปิดหน้าต่างเพื่อตรวจสอบสถานะ`),
        );
        return;
      }
      if (action === "revoke" || action === "update") { dialog.current?.close(); return; }
      const result = await res.json();
      setFilter(0); setQuery(""); setSecret(result.secret); setAction("reveal");
    } catch { setNotice("การเชื่อมต่อขัดข้อง ปิดหน้าต่างแล้วตรวจรายการก่อนลองใหม่"); }
    finally { setBusy(false); }
  }

  if (access !== "ready") return <main className={s.page}>
    <nav><Link href="/connect/">แนวคิดการทำงาน</Link> / API Keys · <Link href="/connect/embedding/">โมเดล Embedding</Link></nav>
    <div className={s.heading}><div><h1>จัดการ API Key</h1>
      <p role="status">{access === "loading" ? "กำลังตรวจสอบสิทธิ์…" : access === "error" ? "โหลดรายการไม่ได้ กรุณาลองใหม่" :
        access === "denied" ? "บัญชีนี้ไม่มีสิทธิ์จัดการคีย์" : "กรุณายืนยันตัวตนด้วยบัญชีผู้ดูแล"}</p></div>
      {access === "error" ? <button onClick={() => void refresh()}>ลองอีกครั้ง</button> :
        access !== "loading" && <a className="btn btnPrimary" href="/connect/#auth">ตรวจสอบบัญชี</a>}
    </div>
    <div className={s.banner}><Icon name="shield"/>ผู้ดูแลกำหนดและเพิกถอนสิทธิ์ของ Agent แต่ละตัวได้ที่นี่</div>
  </main>;

  const status = (k: Entry) => k.revoked_at ? 2 : k.expires_at <= now ? 3 : 1;
  const active = keys.filter(k => status(k) === 1);
  const counts = filters.map((_, i) => i ? keys.filter(k => status(k) === i).length : keys.length);
  const visible = keys.filter(k => (!filter || filter === status(k)) &&
    (k.agent + " " + k.id + " " + (k.label || "")).toLowerCase().includes(query.trim().toLowerCase()));
  const events = keys.flatMap(k => [
    { at: k.created_at, text: k.created_by + (k.replaces ? " ออกคีย์แทน " + k.replaces : " สร้างคีย์") + " · " + k.agent + " · " + k.id },
    ...(k.revoked_at ? [{ at: k.revoked_at, text: k.revoked_by + " เพิกถอน " + k.agent + " · " + k.id }] : [])
  ]).sort((a,b) => b.at - a.at).map(e => date(e.at) + " · " + e.text);

  const defaultRoleForTarget = target
    ? (target.role_preset || (target.rawScope === "ingest" ? "ingest" : target.rawScope === "edit" ? "L2" : "L1"))
    : "L1";

  return <main className={s.page}>
    <nav aria-label="ตำแหน่งหน้า"><Link href="/connect/">แนวคิดการทำงาน</Link> / API Keys · <Link href="/connect/embedding/">โมเดล Embedding</Link></nav>
    <div className={s.heading}>
      <div><h1>จัดการ API Key</h1><p>กำหนดและปรับระดับสิทธิ์ของแต่ละ Agent (L1–L4, Add-ons, และโฟลเดอร์ที่อนุญาต)</p></div>
      <button className={s.primary} onClick={() => open("create")}><Icon name="plus" /> สร้าง API Key</button>
    </div>
    <div className={s.banner}><Icon name="info" /><span><b>คีย์ที่จัดการผ่านเว็บ</b> ใช้คีย์แยกตาม Agent และปรับระดับสิทธิ์ของคีย์เก่าหรือคีย์ใหม่ได้ทันทีโดยไม่ต้องออกคีย์ใหม่ (สำหรับ OAuth หากเปลี่ยนระหว่าง read/edit ต้องเชื่อมต่อใหม่เพื่อยืนยันสิทธิ์)</span></div>
    <div className={s.bar}>
      <div className={s.tabs}>{filters.map((f, i) =>
        <button key={f} aria-pressed={filter === i} onClick={() => setFilter(i)}>{f} <span>{counts[i]}</span></button>)}</div>
      <label className={s.search}><Icon name="search" /><input type="search" aria-label="ค้นหา Agent หรือรหัสคีย์" placeholder="ค้นหา Agent หรือรหัสคีย์" value={query} onChange={e => setQuery(e.target.value)} /></label>
    </div>
    <section className={s.list} aria-label="รายการคีย์">
      <div className={s.columns}><span>Agent / รหัสคีย์</span><span>สิทธิ์</span><span>ใช้ล่าสุด</span><span>หมดอายุ</span><span>จัดการ</span></div>
      {visible.map(k => {
        const prior = active.find(a => a.id === k.replaces);
        const newer = active.find(a => a.replaces === k.id);
        return <article className={s.row} key={k.id} aria-label={k.agent + " " + k.id}>
          <div className={s.name}><span><Icon name="key" size={21}/></span><div><strong>{k.label ? `${k.agent} (${k.label})` : k.agent}</strong><code>•••• {k.id}</code></div></div>
          <span>{k.scope}</span><span><small>ใช้ล่าสุด </small>{k.last}</span>
          {status(k) !== 1 ? <span className={s.muted}>{filters[status(k)]}</span> : <span className={s.ok}><small>หมดอายุ </small>{k.expiry}</span>}
          <div className={s.actions}>{status(k) === 1 && <>
            <button onClick={() => open("update", k)}>ปรับสิทธิ์</button>
            {!prior && !newer && <button onClick={() => open("rotate", k)}><Icon name="refresh" size={15}/> เปลี่ยนคีย์</button>}
            <button className={s.danger} onClick={() => open("revoke", k)}>{newer ? "เพิกถอนคีย์เก่า" : "เพิกถอน"}</button>
          </>}</div>
          {status(k) === 1 && prior && <p className={s.note}>ติดตั้งคีย์ใหม่ {k.id} แล้วทดสอบการเชื่อมต่อ ก่อนเพิกถอนคีย์เก่า {prior.id}</p>}
        </article>;
      })}
      {!visible.length && <p className={s.empty}>{keys.length ? "ไม่พบคีย์ที่ตรงกับเงื่อนไข" : "ยังไม่มีคีย์ราย Agent เลือก สร้าง API Key เพื่อเริ่มต้น"}</p>}
    </section>
    <section className={s.history} aria-live="polite"><h2><Icon name="clock"/> ประวัติการจัดการ</h2>
      {events.length ? events.map((e, i) => <p key={i}>{e}</p>) : <p>ยังไม่มีการเปลี่ยนแปลง</p>}
    </section>
    <dialog ref={dialog} className={s.dialog} aria-labelledby="key-action" onCancel={e => { if (busy) e.preventDefault(); }} onClose={() => { setSecret(""); setTarget(undefined); setNotice(""); void refresh(); }}>
      <form key={action + (target?.id || "")} onSubmit={e => { e.preventDefault(); submit(e.currentTarget); }}>
        <h2 id="key-action">{labels[action]}</h2>{action !== "reveal" && notice && <p role="alert" className={s.note}>{notice}</p>}
        {action === "create" && <>
          <label>Agent ID<input required name="agent" pattern="[a-zA-Z0-9][a-zA-Z0-9_\-]{0,63}" maxLength={64} placeholder="เช่น Dot_moc หรือ research-bot" onChange={e => e.target.setCustomValidity(e.target.value === "broadcast" ? "ชื่อนี้สงวนไว้สำหรับระบบ" : "")}/></label>
        </>}
        {action === "update" && <p>Agent <b>{target?.agent}</b> (<code>{target?.id}</code>)<br/>การปรับสิทธิ์มีผลทันทีโดยไม่ต้องออกคีย์ใหม่ (หากใช้ผ่าน OAuth และเปลี่ยนระหว่าง read/edit ต้องเชื่อมต่อใหม่เพื่อยืนยันสิทธิ์)</p>}
        {(action === "create" || action === "update") && <>
          <label>ระดับสิทธิ์ (Preset)
            <select name="role" defaultValue={defaultRoleForTarget}>
              <option value="L1">L1 Reader — อ่านและค้นหา Wiki</option>
              <option value="L2">L2 Contributor — อ่าน ค้นหา และเขียนแก้ไข Wiki (แนะนำสำหรับ Dot)</option>
              <option value="L3">L3 Curator — L2 + จัดระเบียบโฟลเดอร์/ย้ายไฟล์</option>
              <option value="L4">L4 Maintainer — L3 + ประวัติเวอร์ชัน/ย้อนกลับ/ถังขยะ</option>
              <option value="ingest">นำเข้าข้อมูลเท่านั้น (Ingest-only)</option>
            </select>
          </label>
          <fieldset>
            <legend>สิทธิ์เสริม (Add-ons)</legend>
            {addonOptions.map(opt => (
              <label key={opt.id}>
                <input type="checkbox" name="addons" value={opt.id} defaultChecked={Boolean(target?.addons.includes(opt.id))} />{" "}
                {opt.label}
              </label>
            ))}
          </fieldset>
          <label>จำกัดโฟลเดอร์ที่เข้าถึง (เว้นว่าง = ทั้งหมด)<input name="allowed_prefixes" defaultValue={target?.prefixes.join(", ") || ""} placeholder="เช่น notes/, concepts/" /></label>
          <label>ชื่อแสดงผล (ไม่บังคับ)<input name="label" maxLength={80} defaultValue={target?.label || ""} placeholder="เช่น Dot (Work)" /></label>
        </>}
        {action === "rotate" && <p>{target?.agent} · {target?.scope} <br/>คีย์เดิม {target?.id} ยังใช้ได้จนกว่าจะเพิกถอนหรือหมดอายุ</p>}
        {(action === "create" || action === "rotate") && <label>อายุคีย์<select name="days" defaultValue="30">{[7,30,90].map(n => <option key={n} value={n}>{n} วัน</option>)}</select></label>}
        {action === "revoke" && <p>Agent <b>{target?.agent}</b> จะใช้คีย์ <b>{target?.id}</b> ไม่ได้ทันที งานที่ยังใช้คีย์นี้อาจหยุดทำงาน</p>}
        {stepUp && action !== "reveal" && <label>ยืนยันการเปลี่ยนแปลงด้วยรหัส 2FA
          <input required name="code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} autoComplete="one-time-code" placeholder="รหัส 6 หลัก" />
        </label>}
        {action === "reveal" && <>
          <p>คีย์จะแสดงครั้งเดียว เมื่อปิดหน้าต่างนี้จะดูค่าเดิมอีกไม่ได้</p>
          <input aria-label="คีย์" readOnly value={secret} onFocus={e => e.target.select()} />
          <button type="button" onClick={async () => {
            try { await navigator.clipboard.writeText(secret); setNotice("คัดลอกแล้ว"); }
            catch { setNotice("เลือกข้อความในช่องแล้วคัดลอกด้วยตนเอง"); }
          }}><Icon name="copy" /> คัดลอกคีย์</button>
          <span role="status">{notice}</span>
          {target && <p>ติดตั้งและทดสอบคีย์ใหม่ก่อนเพิกถอน {target.id}</p>}
        </>}
        <div className={s.actions}>
          {action !== "reveal" && <button disabled={busy} type="button" onClick={() => dialog.current?.close()}>ยกเลิก</button>}
          <button disabled={busy} className={action === "revoke" ? s.revoke : s.primary}>{action === "reveal" ? "ปิดหน้าต่าง" : labels[action]}</button>
        </div>
      </form>
    </dialog>
  </main>;
}
