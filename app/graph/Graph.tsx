"use client";

import { useEffect, useRef, useState, type PointerEvent } from "react";
import Icon from "@/components/Icon";
import Reader from "./Reader";
import { sessionChanged, useSession } from "@/components/Session";
import s from "./graph.module.css";

type Wiki = { pages: string[]; edges: [number, number][]; partial: boolean };
type Point = { x: number; y: number };
const center = { x: 480, y: 350 };
const initial = { x: 0, y: 0, scale: 1 };
const nameOf = (path: string) => path.split("/").pop() || path;

// Start from a spiral so that disconnected pages stay visible. Relax the
// spring layout once, then leave positions under the reader's control.
function layout({ pages, edges }: Wiki) {
  const points = pages.map((_, i) => ({
    x: center.x + 58 * Math.sqrt(i) * Math.cos(i * 2.4),
    y: center.y + 48 * Math.sqrt(i) * Math.sin(i * 2.4),
  }));
  for (let k = 0; k < 140; k++) {
    const force = points.map(p => ({ x: (480-p.x)*.035, y: (350-p.y)*.05 }));
    function pair(a: number, b: number, spring: boolean) {
      const dx = points[b].x - points[a].x, dy = points[b].y - points[a].y;
      const r = Math.max(1, Math.hypot(dx,dy));
      const spacing = pages.length <= 12 ? 170 : 110;
      const f = (spring ? (r-spacing-30)*.085 : -1800/(r*r) - Math.max(0, spacing-r)*.32) / r;
      force[a].x += f*dx; force[b].x -= f*dx;
      force[a].y += f*dy; force[b].y -= f*dy;
    }
    points.forEach((_,i) => { for (let j=0; j<i; j++) pair(i,j,false); });
    edges.forEach(([a,b]) => pair(a,b,true));
    points.forEach((p,i) => {
      p.x = Math.min(850,Math.max(110,p.x+force[i].x*.65));
      p.y = Math.min(636,Math.max(45,p.y+force[i].y*.65));
    });
  }
  return points;
}

export default function Graph() {
  const session = useSession();
  if (session.kind === "signed-in") return <Workspace key={session.actor.id+session.expiresAt} />;
  return <main className={s.empty}>
    <Icon name="graph" size={36}/><h1>กราฟความรู้ของทีม</h1>
    {session.kind === "loading" ? <p>กำลังตรวจสอบเซสชัน…</p> :
     session.kind === "error" ? <button onClick={sessionChanged}>ลองใหม่</button> :
     <><p>เข้าสู่ระบบเพื่อดูหน้า Wiki และความเชื่อมโยงในคลังของทีม</p>
       <a className="btn btnPrimary" href="/connect/#auth">{session.kind === "two-factor" ? "ยืนยัน 2FA ต่อ" : "เข้าสู่ระบบ"}</a>
       <a href="/wiki/">ทดลองใช้ Wiki เดโม</a></>}
  </main>;
}

function Workspace() {
  const [wiki, setWiki] = useState<Wiki>();
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const c = new AbortController();
    setError(""); setWiki(undefined);
    async function load() {
      const res = await fetch("/api/graph", { cache: "no-store", signal: c.signal });
      if (res.status === 401) return sessionChanged();
      if (!res.ok) throw new Error();
      const data = await res.json();
      if (!c.signal.aborted) setWiki(data);
    }
    load().catch(() => { if (!c.signal.aborted) setError("โหลดกราฟไม่สำเร็จ"); });
    return () => c.abort();
  }, [version]);
  const reload = () => setVersion(v => v+1);
  if (!wiki?.pages.length) return <main className={s.empty} role="status">
    <Icon name="graph" size={36}/>
    {error || (wiki ? "ยังไม่มีหน้า Wiki ที่แสดงได้" : "กำลังอ่านความเชื่อมโยง…")}
    {(error || wiki) && <button className="btn btnGhost" onClick={reload}>โหลดใหม่</button>}
  </main>;
  return <Explorer wiki={wiki} reload={reload}/>;
}

function Explorer({wiki,reload}: {wiki: Wiki; reload: () => void}) {
  const { pages, edges } = wiki;
  const [points, setPoints] = useState(() => layout(wiki));
  const [camera, setCamera] = useState(initial);
  const [selected, select] = useState(Math.max(0,pages.indexOf("index")));
  const [reading, setReading] = useState(false);
  const [query, setQuery] = useState("");
  const drag = useRef<{id: number; node: number; start: Point; origin: Point; moved: boolean} | null>(null);
  const incoming = edges.filter(([,b])=>b===selected).map(([a])=>a);
  const outgoing = edges.filter(([a])=>a===selected).map(([,b])=>b);
  const neighbors = new Set([...incoming,...outgoing,selected]);
  const visible = pages.map((_,i)=>i).filter(i=>pages[i].toLowerCase().includes(query.trim().toLowerCase()));
  const folders = [...new Set(visible.map(i=>pages[i].split("/").slice(0,-1).join("/")))];
  function focus(i: number) {
    select(i);
    setCamera(c=>({ ...c, x:(480-points[i].x)*c.scale, y:(350-points[i].y)*c.scale }));
  }
  function read(i: number) {
    select(i);
    setReading(true);
  }
  function zoom(factor: number) {
    setCamera(c=>{
      const scale = Math.max(.45,Math.min(3,c.scale*factor));
      return { x:c.x*scale/c.scale, y:c.y*scale/c.scale, scale };
    });
  }
  function position(e: PointerEvent<SVGSVGElement>) {
    const matrix = e.currentTarget.getScreenCTM()!;
    return new DOMPoint(e.clientX,e.clientY).matrixTransform(matrix.inverse());
  }
  function start(e: PointerEvent<SVGSVGElement>) {
    if (drag.current || e.button !== 0) return;
    const node = Number((e.target as Element).closest("[data-node]")?.getAttribute("data-node") ?? -1);
    if (node >= 0) select(node);
    drag.current = {id:e.pointerId,node,start:position(e),origin:node<0?camera:points[node],moved:false};
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function move(e: PointerEvent<SVGSVGElement>) {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const p = position(e), scale = d.node<0 ? 1 : camera.scale;
    if (!d.moved && Math.hypot(p.x-d.start.x,p.y-d.start.y)<6) return;
    d.moved = true;
    const next = {x:d.origin.x+(p.x-d.start.x)/scale,y:d.origin.y+(p.y-d.start.y)/scale};
    if (d.node<0) setCamera({...camera,...next});
    else setPoints(old=>old.map((v,i)=>i===d.node?next:v));
  }
  function finish(e: PointerEvent<SVGSVGElement>) {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    if (d.node >= 0 && !d.moved) read(d.node);
  }
  function row(i: number, full=false) {
    return <button key={i} className={s.row} title={pages[i]} aria-pressed={i===selected} onClick={()=>{focus(i);read(i);}}>
      <Icon name={full?"link":"file"} size={15}/><span>{full?pages[i]:nameOf(pages[i])}</span>
    </button>;
  }
  return <main className={s.workspace}>
    <div className={s.toolbar}>
      <Icon name="graph" size={21}/><h1>กราฟความรู้</h1>
      <small>{pages.length} หน้า · {edges.length} ลิงก์</small>
      <button onClick={reload} aria-label="โหลดกราฟใหม่"><Icon name="refresh" size={16}/></button>
    </div>
    {wiki.partial && <p className={s.notice}>แสดงข้อมูลบางส่วน สูงสุด 36 หน้า ไฟล์ขนาดใหญ่อาจไม่มีเส้นเชื่อม</p>}
    <div className={s.grid}>
      <aside className={s.files}>
        <label className={s.search}><Icon name="search" size={16}/>
          <input type="search" aria-label="ค้นหาหน้า Wiki" placeholder="ค้นหาหน้า Wiki" value={query} onChange={e=>setQuery(e.target.value)}/>
        </label>
        {folders.map(f=><details key={f} open>
          <summary>{f || "Wiki"}</summary>
          {visible.filter(i=>pages[i].split("/").slice(0,-1).join("/")===f).map(i=>row(i))}
        </details>)}
        {!visible.length && <p>ไม่พบหน้าที่ค้นหา</p>}
      </aside>
      <section className={s.map} aria-label="แผนผังความสัมพันธ์">
        <svg viewBox="0 0 960 700" onPointerDown={start} onPointerMove={move}
          onPointerUp={finish} onLostPointerCapture={()=>{drag.current=null;}}>
          <g transform={`translate(${480+camera.x} ${350+camera.y}) scale(${camera.scale}) translate(-480 -350)`}>
            {edges.map(([a,b])=><line key={a+"-"+b} x1={points[a].x} y1={points[a].y} x2={points[b].x} y2={points[b].y}
              stroke={a===selected||b===selected?"#ca8a68":"#c6cec6"} strokeWidth={1.5}/>)}
            {points.map(({x,y},i)=>{
              const active=i===selected;
              const label=nameOf(pages[i]);
              return <g key={pages[i]} data-node={i} transform={`translate(${x} ${y})`} role="button"
                aria-label={pages[i]} aria-pressed={active} tabIndex={0} onKeyDown={e=>{
                  if (e.key==="Enter"||e.key===" ") { e.preventDefault(); read(i); }
                }} opacity={visible.includes(i)?1:.22}>
                <title>{pages[i]}</title>
                <circle r="19" fill={active?"#ffdecd":"transparent"}/>
                <circle r={active?11:8} fill={active?"#dc511c":neighbors.has(i)?"#344836":"#869385"}/>
                <text y="39" textAnchor="middle" fontSize="17" fontWeight={active?700:500}
                  stroke="#fff" strokeWidth="5" paintOrder="stroke" fill="#263327">{label.length>20?label.slice(0,18)+"…":label}</text>
              </g>;
            })}
          </g>
        </svg>
        <div className={s.controls}>
          <button aria-label="ย่อ" onClick={()=>zoom(.8)}>−</button>
          <button title="จัดกราฟใหม่" aria-label={`จัดกราฟใหม่ ขณะนี้ ${Math.round(camera.scale*100)}%`} onClick={()=>{setCamera(initial);setPoints(layout(wiki));}}>{Math.round(camera.scale*100)}%</button>
          <button aria-label="ขยาย" onClick={()=>zoom(1.25)}>+</button>
        </div>
        <small>คลิกจุดเพื่ออ่าน · ลากเพื่อจัดมุมมอง</small>
      </section>
      <aside className={s.links} aria-live="polite">
        <small>หน้าที่เลือก</small><h2>{pages[selected]}</h2>
        <button className={s.read} onClick={()=>read(selected)}><Icon name="book" size={16}/> อ่านเนื้อหา</button>
        <h3>อ้างถึงหน้านี้ <span>{incoming.length}</span></h3>
        {incoming.length?incoming.map(i=>row(i,true)):<p>ยังไม่มีหน้าอ้างถึง</p>}
        <h3>ลิงก์จากหน้านี้ <span>{outgoing.length}</span></h3>
        {outgoing.length?outgoing.map(i=>row(i,true)):<p>ไม่มีลิงก์ไปหน้าอื่น</p>}
      </aside>
    </div>
    {reading && <Reader pages={pages} selected={selected} onSelect={select} onClose={()=>setReading(false)}/>}
  </main>;
}
