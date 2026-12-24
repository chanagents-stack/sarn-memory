"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import Icon from "@/components/Icon";
import { useSession, sessionChanged } from "@/components/Session";
import s from "./keys.module.css";

const rights = { read: "อ่าน Wiki", edit: "อ่านและแก้ไข Wiki", ingest: "นำเข้าข้อมูล" };
type RecordKey = {
  id: string; agent: string; scope: keyof typeof rights; created_at: number;
  created_by: string; revoked_at: number | null; revoked_by: string | null;
  expires_at: number; last_used: number | null; replaces: string | null;
};
type Entry = Omit<RecordKey, "scope"> & { scope: string; last: string; expiry: string };
const endpoint = "/api/admin/keys";
const filters = ["ทั้งหมด", "ใช้งาน", "เพิกถอนแล้ว", "หมดอายุ"];
type Action = "create" | "rotate" | "revoke" | "reveal";
const labels = { create: "สร้าง API Key", rotate: "ออกคีย์ใหม่", revoke: "เพิกถอนคีย์", reveal: "เก็บคีย์ไว้ตอนนี้" };
const date = (t: number) => new Date(t).toLocaleString("th-TH", { dateStyle: "short", timeStyle: "short" });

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
      setKeys(data.keys.map(k => ({ ...k, scope: rights[k.scope], expiry: date(k.expires_at),
        last: k.last_used ? date(k.last_used) : "ยังไม่เคยใช้" })));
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
      const res = await fetch(endpoint, { method: "POST", credentials: "same-origin", cache: "no-store",
        headers: { "Content-Type": "application/json", "X-Sarn-CSRF": csrf.current },
        body: JSON.stringify({ action, id: target?.id, agent: data.get("agent"), scope: data.get("scope"), days: Number(data.get("days")) }) });
      if (res.status === 401 && (await res.json()).error === "step_up_required") {
        setStepUp(true); setNotice("กรุณายืนยัน 2FA ก่อนเปลี่ยนแปลงคีย์"); return;
      }
      if (res.status === 401 || res.status === 403) { dialog.current?.close(); sessionChanged(); return; }
      if (!res.ok) {
        setNotice(res.status === 409 ? "สถานะคีย์เปลี่ยนไปแล้ว ปิดหน้าต่างเพื่อโหลดใหม่" :
          res.status === 400 ? "ตรวจสอบชื่อ Agent และสิทธิ์อีกครั้ง" : "ดำเนินการไม่สำเร็จ ปิดหน้าต่างเพื่อตรวจสอบสถานะ");
        return;
      }
      if (action === "revoke") { dialog.current?.close(); return; }
      const result = await res.json();
      setFilter(0); setQuery(""); setSecret(result.secret); setAction("reveal");
    } catch { setNotice("การเชื่อมต่อขัดข้อง ปิดหน้าต่างแล้วตรวจรายการก่อนลองใหม่"); }
    finally { setBusy(false); }
  }

  if (access !== "ready") return <main className={s.page}>
    <nav><Link href="/connect/">แนวคิดการทำงาน</Link> / API Keys</nav>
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
    (k.agent + " " + k.id).toLowerCase().includes(query.trim().toLowerCase()));
  const events = keys.flatMap(k => [
    { at: k.created_at, text: k.created_by + (k.replaces ? " ออกคีย์แทน " + k.replaces : " สร้างคีย์") + " · " + k.agent + " · " + k.id },
    ...(k.revoked_at ? [{ at: k.revoked_at, text: k.revoked_by + " เพิกถอน " + k.agent + " · " + k.id }] : [])
  ]).sort((a,b) => b.at - a.at).map(e => date(e.at) + " · " + e.text);

  return <main className={s.page}>
    <nav aria-label="ตำแหน่งหน้า"><Link href="/connect/">แนวคิดการทำงาน</Link> / API Keys</nav>
    <div className={s.heading}>
      <div><h1>จัดการ API Key</h1><p>กำหนดว่าแต่ละ Agent เข้าถึงข้อมูลอะไรได้บ้าง</p></div>
      <button className={s.primary} onClick={() => open("create")}><Icon name="plus" /> สร้าง API Key</button>
    </div>
    <div className={s.banner}><Icon name="info" /><span><b>คีย์ที่จัดการผ่านเว็บ</b> ใช้คีย์แยกตาม Agent และสิทธิ์ที่กำหนด ปิดคีย์ร่วมแล้ว เวลาใช้ล่าสุดอาจคลาดเคลื่อนประมาณ 1 นาที</span></div>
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
          <div className={s.name}><span><Icon name="key" size={21}/></span><div><strong>{k.agent}</strong><code>•••• {k.id}</code></div></div>
          <span>{k.scope}</span><span><small>ใช้ล่าสุด </small>{k.last}</span>
          {status(k) !== 1 ? <span className={s.muted}>{filters[status(k)]}</span> : <span className={s.ok}><small>หมดอายุ </small>{k.expiry}</span>}
          <div className={s.actions}>{status(k) === 1 && <>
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
      <form key={action} onSubmit={e => { e.preventDefault(); submit(e.currentTarget); }}>
        <h2 id="key-action">{labels[action]}</h2>{action !== "reveal" && notice && <p role="alert" className={s.note}>{notice}</p>}
        {action === "create" && <>
          <label>Agent ID<input required name="agent" pattern="[a-zA-Z0-9][a-zA-Z0-9_\-]{0,63}" maxLength={64} placeholder="เช่น research-bot" onChange={e => e.target.setCustomValidity(e.target.value === "broadcast" ? "ชื่อนี้สงวนไว้สำหรับระบบ" : "")}/></label>
          <label>สิทธิ์<select name="scope"><option value="read">อ่าน Wiki</option><option value="edit">อ่านและแก้ไข Wiki</option><option value="ingest">นำเข้าข้อมูล</option></select></label>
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
