"use client";

import { useEffect, useRef, useState } from "react";
import Icon from "@/components/Icon";
import { sessionChanged } from "@/components/Session";
import MarkdownView from "../wiki/MarkdownView";
import s from "./reader.module.css";

type Props = {
  pages: string[];
  selected: number;
  onSelect: (index: number) => void;
  onClose: () => void;
};

export default function Reader({ pages, selected, onSelect, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [trail, setTrail] = useState<number[]>([]);
  const [version, setVersion] = useState(0);
  const [notice, setNotice] = useState("");
  const path = pages[selected];
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  function follow(target: string) {
    const name = target.split("#")[0].trim().replace(/^(?:wiki\/|\.\/)/, "").replace(/\.md$/i, "");
    const local = path.slice(0, path.lastIndexOf("/") + 1) + name;
    const matches = pages.filter(p => p.split("/").pop() === name);
    const index = pages.indexOf(pages.includes(name) ? name : pages.includes(local) ? local :
      matches.length === 1 ? matches[0] : "");
    if (index < 0) return setNotice("ไม่พบหน้าที่ลิงก์ในกราฟนี้");
    if (index === selected) return setNotice("ลิงก์นี้อ้างถึงหน้าปัจจุบัน");
    setNotice("");
    setTrail(t => [...t, selected]);
    onSelect(index);
  }
  return <dialog className={s.dialog} ref={dialog} aria-labelledby="page-name" onClose={onClose}>
    <header>
      {trail.length > 0 && <button aria-label="กลับหน้าเดิม" onClick={() => {
        setNotice("");
        onSelect(trail[trail.length-1]);
        setTrail(t => t.slice(0,-1));
      }}>←</button>}
      <div><small>Wiki ของทีม · อ่านอย่างเดียว</small><h2 id="page-name">{path}.md</h2></div>
      <button aria-label="โหลดเนื้อหาล่าสุด" title="โหลดเนื้อหาล่าสุด" onClick={() => {
        setNotice(""); setVersion(v => v+1);
      }}><Icon name="refresh"/></button>
      <button aria-label="ปิดหน้าอ่าน" title="กลับไปที่กราฟ" onClick={() => dialog.current?.close()}><Icon name="close"/></button>
    </header>
    {notice && <p role="status" className={s.message}>{notice}</p>}
    <Content key={path+":"+version} path={path} follow={follow}/>
  </dialog>;
}

function Content({ path, follow }: { path: string; follow: (target: string) => void }) {
  const [content, setContent] = useState<string>();
  const [error, setError] = useState("");
  const [raw, setRaw] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const res = await fetch("/api/graph/page?page=" + encodeURIComponent(path), {
        cache: "no-store", credentials: "same-origin", signal: controller.signal,
      });
      if (res.status === 401) return sessionChanged();
      if (!res.ok) {
        setError(res.status === 403 ? "บัญชีนี้ไม่มีสิทธิ์อ่านไฟล์ระบบ" :
          res.status === 404 ? "ไม่พบหน้านี้ในกราฟล่าสุด กรุณาโหลดกราฟใหม่" :
          res.status === 413 ? "ไฟล์มีขนาดเกิน 5 MB" : "โหลดเนื้อหาไม่สำเร็จ กรุณาลองอีกครั้ง");
        return;
      }
      const data = await res.json();
      if (typeof data.content !== "string") throw new Error();
      setContent(data.content);
    }
    load().catch(() => { if (!controller.signal.aborted) setError("โหลดเนื้อหาไม่สำเร็จ กรุณาลองอีกครั้ง"); });
    return () => controller.abort();
  }, [path]);
  if (content === undefined) return <p className={s.message} role="status">{error || "กำลังอ่านหน้า Wiki…"}</p>;
  const large = content.length > 100000 || /[^\n]{5000}/.test(content);
  return <>
    <nav aria-label="รูปแบบการอ่าน">
      {large ? <small>แสดงต้นฉบับสำหรับเอกสารขนาดใหญ่</small> : <>
        <button aria-pressed={!raw} onClick={() => setRaw(false)}>อ่าน</button>
        <button aria-pressed={raw} onClick={() => setRaw(true)}>Markdown</button>
      </>}
    </nav>
    <article className={s.body} tabIndex={0}>
      {!content.trim() ? "หน้านี้ยังไม่มีเนื้อหา" : raw || large ? <pre className={s.source}>{content}</pre> :
        <MarkdownView content={content} showTitle onWikiLink={follow}/>}
    </article>
  </>;
}
