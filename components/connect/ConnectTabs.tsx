"use client";

import { useRef, useState } from "react";
import Icon, { type IconName } from "../Icon";
import s from "./ConnectTabs.module.css";

type TabId = "api" | "obsidian" | "cloudflare";

type Tab = {
  id: TabId;
  label: string;
  icon: IconName;
  kicker: string;
  title: string;
  description: string;
  steps: string[];
  codeLabel: string;
  code: string;
  note: string;
  link?: { href: string; label: string; external?: boolean };
};

const pluginUrl = "https://community.obsidian.md/plugins/karpathywiki";

const tabs: Tab[] = [
  {
    id: "api",
    label: "Agent API",
    icon: "worker",
    kicker: "สำหรับ agent และสคริปต์",
    title: "ให้ agent อ่านและเขียนผ่าน Worker API",
    description:
      "ทุกคำขอผ่าน Cloudflare Worker ซึ่งตรวจเซสชันก่อนแตะ R2 — agent เริ่มจาก index.md แล้วค่อยเจาะหน้าเฉพาะ เขียนกลับพร้อมอัปเดต log",
    steps: [
      "วาง AGENTS.md หรือ CLAUDE.md ไว้ที่ root ของโฟลเดอร์ wiki เพื่อบอก schema และ workflow",
      "ให้ agent เรียก GET /api/wiki/index ก่อน แล้วค่อยเจาะหน้าเฉพาะเมื่อจำเป็น",
      "เขียนกลับด้วย PUT /api/wiki/{path} พร้อมระบุแหล่งที่มาและ agent id",
      "ตรวจผลใน log.md และหน้า index.md ทุกครั้งหลังเขียน",
    ],
    codeLabel: "agent.env · ตัวอย่าง",
    code: `# ตัวอย่างการตั้งค่าฝั่ง agent (ต้อง deploy Worker และเปิด R2 ก่อน)
SARN_BASE_URL=https://sarn-memory.<subdomain>.workers.dev
SARN_AGENT_ID=research-01
SARN_AUTH=google-session

# endpoint ที่ Worker รองรับ
GET  /api/wiki/index
GET  /api/wiki/concepts/llm-wiki.md
PUT  /api/wiki/concepts/memory-layers.md
POST /api/memory/ingest
GET  /api/health`,
    note: "endpoint เหล่านี้มีอยู่ใน Worker แล้ว — ต้อง deploy, เปิด R2 และตั้งค่า secrets ก่อนเรียกใช้งานจริง",
    link: { href: "#auth", label: "ดูวิธีตรวจสิทธิ์ด้วย Google Auth" },
  },
  {
    id: "obsidian",
    label: "Obsidian Plugin",
    icon: "vault",
    kicker: "สำหรับอ่านและเขียนในเครื่อง",
    title: "ต่อกับ Karpathy LLM Wiki Plugin for Obsidian",
    description:
      "ปลั๊กอินชุมชนนี้ทำงานบน vault ของคุณโดยตรง และวางโครงสร้างในรูป raw/, wiki/, index.md และ log.md — รูปแบบเดียวกับที่ SARN ใช้ออกแบบ",
    steps: [
      "ติดตั้ง Karpathy LLM Wiki จาก Obsidian Community Plugins (plugin id: karpathywiki)",
      "เปิดโฟลเดอร์ wiki/ เป็น vault แยก หรือวางเป็น top-level folder ใน vault เดิม",
      "วางแหล่งข้อมูลต้นทางไว้ใน raw/ แล้วให้ปลั๊กอินสร้างหน้าใน wiki/",
      "หลัง deploy Worker + R2 ให้ซิงก์ vault กับ r2://sarn-memory-wiki/wiki ผ่าน connector หรือ Worker",
    ],
    codeLabel: "vault-mapping.yaml · แนวทาง",
    code: `# การแมปโฟลเดอร์ที่แนะนำ
# (ไม่ใช่ไฟล์ตั้งค่าจริงของปลั๊กอิน — ใช้เพื่อวางโครงสร้างให้ตรงกัน)
vault: ./sarn-wiki
wikiRoot: wiki
rawRoot: raw
index: wiki/index.md
log: wiki/log.md
remote: r2://sarn-memory-wiki/wiki
sync: pull-on-open, push-on-save`,
    note: "ปลั๊กอินนี้เป็นผลงานของชุมชนแยกจาก SARN — หน้านี้แนะนำวิธีจัดโฟลเดอร์ให้ตรงกัน และยังไม่มีการซิงก์อัตโนมัติในเดโม",
    link: { href: pluginUrl, label: "เปิดหน้า Karpathy LLM Wiki บน Obsidian Community", external: true },
  },
  {
    id: "cloudflare",
    label: "Worker + R2",
    icon: "cloud",
    kicker: "สำหรับ deploy จริง",
    title: "วางเว็บและ API ไว้บน Cloudflare Worker เดียวกัน",
    description:
      "เว็บนี้ build เป็น static export แล้วให้ Worker เสิร์ฟผ่าน Assets ส่วน R2 เก็บไฟล์วิกิ และ /api/* เป็นประตูอ่านเขียน Wiki Memory กับ Agent-to-Agent",
    steps: [
      "สร้างบัคเก็ต R2 ชื่อ sarn-memory-wiki แล้วผูก binding WIKI_BUCKET ใน Worker",
      "build เว็บด้วย next build ซึ่งจะสร้าง static export ไว้ที่โฟลเดอร์ out/",
      "deploy Worker ที่มีทั้ง assets และ R2 binding ด้วย Wrangler",
      "ตั้งค่า secrets ของ Google OAuth + TOTP และทดสอบ /api/health ก่อนเปิดใช้ /api/wiki",
    ],
    codeLabel: "cloudflare/deploy · พร้อม deploy",
    code: `# wrangler.jsonc (มีอยู่ในโปรเจกต์แล้ว)
{
  "name": "sarn-memory",
  "main": "cloudflare/worker.ts",
  "assets": { "directory": "./out", "binding": "ASSETS" },
  "r2_buckets": [
    { "binding": "WIKI_BUCKET", "bucket_name": "sarn-memory-wiki" }
  ]
}

# ขั้นตอน deploy (ยังไม่ได้รันในเดโมนี้)
pnpm install && pnpm build
npx wrangler r2 bucket create sarn-memory-wiki
npx wrangler deploy`,
    note: "ในโปรเจกต์มี cloudflare/worker.ts ที่ให้บริการ /api/* (Wiki/A2A + Google OAuth/TOTP) และเสิร์ฟหน้าเว็บจาก assets — ยังไม่ได้ deploy เข้าบัญชี Cloudflare และยังไม่ได้เปิด R2",
  },
];

export default function ConnectTabs() {
  const [active, setActive] = useState<TabId>("api");
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeTab = tabs.find((tab) => tab.id === active) ?? tabs[0];

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(activeTab.code);
      setCopied(true);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div>
      <div className={s.tabs} role="tablist" aria-label="วิธีเชื่อมต่อ SARN">
        {tabs.map((tab) => {
          const selected = tab.id === active;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              id={`connect-tab-${tab.id}`}
              aria-selected={selected}
              aria-controls={`connect-panel-${tab.id}`}
              className={`${s.tab} ${selected ? s.tabActive : ""}`}
              onClick={() => {
                setActive(tab.id);
                setCopied(false);
              }}
            >
              <Icon name={tab.icon} size={16} />
              {tab.label}
            </button>
          );
        })}
      </div>

      <div
        className={s.panelWrap}
        role="tabpanel"
        id={`connect-panel-${activeTab.id}`}
        aria-labelledby={`connect-tab-${activeTab.id}`}
      >
        <div className={s.panel}>
          <div>
            <span className={s.kicker}>{activeTab.kicker}</span>
            <h3 className={s.panelTitle}>{activeTab.title}</h3>
            <p className={s.panelDesc}>{activeTab.description}</p>

            <ol className={s.steps}>
              {activeTab.steps.map((step, index) => (
                <li key={step} className={s.step}>
                  <span className={s.stepNum}>{String(index + 1).padStart(2, "0")}</span>
                  <span>{step}</span>
                </li>
              ))}
            </ol>

            <p className={s.note}>
              <Icon name="info" size={14} />
              <span>{activeTab.note}</span>
            </p>

            {activeTab.link && (
              <a
                className={s.panelLink}
                href={activeTab.link.href}
                {...(activeTab.link.external
                  ? { target: "_blank", rel: "noreferrer" }
                  : {})}
              >
                {activeTab.link.label}
                <Icon name={activeTab.link.external ? "external" : "arrowRight"} size={13} />
              </a>
            )}
          </div>

          <div className={s.codeCard}>
            <div className={s.codeBar}>
              <div className={s.dots} aria-hidden="true">
                <i />
                <i />
                <i />
              </div>
              <span className={s.codeLabel}>{activeTab.codeLabel}</span>
              <button type="button" className={s.copyBtn} onClick={copyCode}>
                <Icon name={copied ? "check" : "copy"} size={13} />
                {copied ? "คัดลอกแล้ว" : "คัดลอก"}
              </button>
            </div>
            <pre className={s.codeBody}>
              <code>{activeTab.code}</code>
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
}
