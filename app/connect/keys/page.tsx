"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import Icon from "@/components/Icon";
import s from "./keys.module.css";

type Entry = {
  id: string;
  agent: string;
  scope: string;
  expiry: string;
  last: string;
  revoked?: boolean;
  replaces?: string;
};
const initial: Entry[] = [
  { id: "A71C", agent: "wiki-editor", scope: "อ่านและแก้ไข Wiki", expiry: "อีก 28 วัน", last: "5 นาทีที่แล้ว" },
  { id: "B925", agent: "research-bot", scope: "อ่าน Wiki", expiry: "อีก 7 วัน", last: "เมื่อวาน" },
  { id: "D032", agent: "daily-sync", scope: "นำเข้าข้อมูล", expiry: "—", last: "เดือนที่แล้ว", revoked: true },
];
const filters = ["ทั้งหมด", "ใช้งาน", "เพิกถอนแล้ว"];
type Action = "create" | "rotate" | "revoke" | "reveal";
const labels = { create: "สร้าง API Key", rotate: "ออกคีย์ใหม่", revoke: "เพิกถอนคีย์", reveal: "เก็บคีย์ไว้ตอนนี้" };

export default function KeysDemo() {
  const [keys, setKeys] = useState(initial);
  const [events, setEvents] = useState<string[]>([]);
  const [filter, setFilter] = useState(0);
  const [query, setQuery] = useState("");
  const [action, setAction] = useState<Action>("create");
  const [target, setTarget] = useState<Entry>();
  const [secret, setSecret] = useState("");
  const [notice, setNotice] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const active = keys.filter(k => !k.revoked);
  const counts = [keys.length, active.length, keys.length - active.length];
  const visible = keys.filter(k => (!filter || (filter === 2) === !!k.revoked) &&
    (k.agent + " " + k.id).toLowerCase().includes(query.trim().toLowerCase()));

  function open(mode: Action, entry?: Entry) {
    setAction(mode);
    setTarget(entry);
    setNotice("");
    dialog.current?.showModal();
  }

  function record(message: string) {
    setEvents(old => [new Date().toLocaleTimeString("th-TH") + " · " + message, ...old]);
  }

  function submit(form: HTMLFormElement) {
    if (action === "reveal") return dialog.current?.close();
    if (action === "revoke" && target) {
      setKeys(keys.map(k => k.id === target.id ? { ...k, revoked: true } : k));
      record("เพิกถอน " + target.agent + " · " + target.id);
      return dialog.current?.close();
    }
    const data = new FormData(form);
    const id = "K" + (1000 + keys.length);
    const entry: Entry = {
      id, agent: target?.agent ?? String(data.get("agent")).trim(),
      scope: target?.scope ?? String(data.get("scope")),
      expiry: "อีก " + data.get("days") + " วัน", last: "ยังไม่เคยใช้", replaces: target?.id,
    };
    setKeys([entry, ...keys]);
    setFilter(0);
    setQuery("");
    record("สร้าง " + entry.agent + " · " + id + (target ? " เพื่อแทน " + target.id : ""));
    setSecret("DEMO_ONLY_" + id + "_" + crypto.randomUUID().slice(0, 12));
    setAction("reveal");
  }

  return <main className={s.page}>
    <nav aria-label="ตำแหน่งหน้า"><Link href="/connect/">เชื่อมต่อ</Link> / API Keys</nav>
    <div className={s.heading}>
      <div><h1>จัดการ API Key</h1><p>กำหนดว่าแต่ละ Agent เข้าถึงข้อมูลอะไรได้บ้าง</p></div>
      <button className={s.primary} onClick={() => open("create")}><Icon name="plus" /> สร้าง API Key</button>
    </div>
    <div className={s.banner}><Icon name="info" /><span><b>โหมดทดลอง</b> ใช้ข้อมูลจำลองทั้งหมด คีย์ใช้กับระบบจริงไม่ได้ รีเฟรชเพื่อเริ่มใหม่</span></div>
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
          {k.revoked ? <span className={s.muted}>เพิกถอนแล้ว</span> : <span className={s.ok}><small>หมดอายุ </small>{k.expiry}</span>}
          <div className={s.actions}>{!k.revoked && <>
            {!prior && !newer && <button onClick={() => open("rotate", k)}><Icon name="refresh" size={15}/> เปลี่ยนคีย์</button>}
            <button className={s.danger} onClick={() => open("revoke", k)}>{newer ? "เพิกถอนคีย์เก่า" : "เพิกถอน"}</button>
          </>}</div>
          {!k.revoked && prior && <p className={s.note}>ติดตั้งคีย์ใหม่ {k.id} แล้วทดสอบการเชื่อมต่อ ก่อนเพิกถอนคีย์เก่า {prior.id}</p>}
        </article>;
      })}
      {!visible.length && <p className={s.empty}>ไม่พบคีย์ที่ตรงกับเงื่อนไข</p>}
    </section>
    <section className={s.history} aria-live="polite"><h2><Icon name="clock"/> ประวัติการจัดการ</h2>
      {events.length ? events.map((e, i) => <p key={i}>{e}</p>) : <p>ยังไม่มีการเปลี่ยนแปลงในรอบทดลองนี้</p>}
    </section>
    <dialog ref={dialog} className={s.dialog} aria-labelledby="key-action" onClose={() => { setSecret(""); setTarget(undefined); setNotice(""); }}>
      <form key={action} onSubmit={e => { e.preventDefault(); submit(e.currentTarget); }}>
        <h2 id="key-action">{labels[action]}</h2>
        {action === "create" && <>
          <label>Agent ID<input required name="agent" pattern="[a-zA-Z0-9][a-zA-Z0-9_\-]{0,63}" maxLength={64} placeholder="เช่น research-bot" onChange={e => e.target.setCustomValidity(e.target.value === "broadcast" ? "ชื่อนี้สงวนไว้สำหรับระบบ" : "")}/></label>
          <label>สิทธิ์<select name="scope"><option>อ่าน Wiki</option><option>อ่านและแก้ไข Wiki</option><option>นำเข้าข้อมูล</option></select></label>
        </>}
        {action === "rotate" && <p>{target?.agent} · {target?.scope} <br/>คีย์เดิม {target?.id} ยังใช้ได้จนกว่าจะเพิกถอนหรือหมดอายุ</p>}
        {(action === "create" || action === "rotate") && <label>อายุคีย์<select name="days" defaultValue="30">{[7,30,90].map(n => <option key={n} value={n}>{n} วัน</option>)}</select></label>}
        {action === "revoke" && <p>Agent <b>{target?.agent}</b> จะใช้คีย์ <b>{target?.id}</b> ไม่ได้ทันที งานที่ยังใช้คีย์นี้อาจหยุดทำงาน</p>}
        {action === "reveal" && <>
          <p>คีย์จำลองจะแสดงครั้งเดียว เมื่อปิดหน้าต่างนี้จะดูค่าเดิมอีกไม่ได้</p>
          <input aria-label="คีย์จำลอง" readOnly value={secret} onFocus={e => e.target.select()} />
          <button type="button" onClick={async () => {
            try { await navigator.clipboard.writeText(secret); setNotice("คัดลอกแล้ว"); }
            catch { setNotice("เลือกข้อความในช่องแล้วคัดลอกด้วยตนเอง"); }
          }}><Icon name="copy" /> คัดลอกคีย์จำลอง</button>
          <span role="status">{notice}</span>
          {target && <p>ติดตั้งและทดสอบคีย์ใหม่ก่อนเพิกถอน {target.id}</p>}
        </>}
        <div className={s.actions}>
          {action !== "reveal" && <button type="button" onClick={() => dialog.current?.close()}>ยกเลิก</button>}
          <button className={action === "revoke" ? s.revoke : s.primary}>{action === "reveal" ? "ปิดหน้าต่าง" : labels[action]}</button>
        </div>
      </form>
    </dialog>
  </main>;
}
