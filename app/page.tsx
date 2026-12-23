import type { Metadata } from "next";
import Link from "next/link";
import HeroDashboard from "@/components/HeroDashboard";
import Icon from "@/components/Icon";
import BentoSection from "@/components/home/BentoSection";
import { HowSection, InsideSection } from "@/components/home/ProcessSections";
import { ObsidianSection, SecuritySection } from "@/components/home/ObsidianSecurity";
import { FaqSection, CtaSection } from "@/components/home/FaqCta";
import s from "./home.module.css";

export const metadata: Metadata = {
  title: "SARN — ความจำของ agent ข้ามทุกเซสชัน",
  description:
    "SARN คือ LLM Wiki สำหรับให้ agent อ่านและเขียนความจำเป็น Markdown เก็บบน Cloudflare R2 และเปิดดูผ่านเว็บกับ Obsidian",
};

const stackItems = [
  "Markdown",
  "LLM Wiki Pattern",
  "Cloudflare Workers",
  "Cloudflare R2",
  "Obsidian",
  "Google Auth",
];

export default function HomePage() {
  return (
    <main className={s.page}>
      <section className={s.hero} aria-label="แนะนำ SARN">
        <div className={s.heroInner}>
          <div className={`${s.tile} ${s.tile1}`} aria-hidden="true">
            <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.6">
              <path d="M16 4.5 27 11v10L16 27.5 5 21V11z" />
              <path d="M5 11l11 6.2L27 11M16 17.2v10.3" />
            </svg>
            <span>Vault</span>
          </div>
          <div className={`${s.tile} ${s.tile2}`} aria-hidden="true">
            <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.6">
              <ellipse cx="16" cy="8" rx="9" ry="3.6" />
              <path d="M7 8v7c0 2 4 3.6 9 3.6s9-1.6 9-3.6V8M7 15v7c0 2 4 3.6 9 3.6s9-1.6 9-3.6v-7" />
            </svg>
            <span>R2</span>
          </div>
          <div className={`${s.tile} ${s.tile3}`} aria-hidden="true">
            <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.6">
              <path d="M17.5 4 7 17.5h7L12.5 28 25 13h-7.5z" strokeLinejoin="round" />
            </svg>
            <span>Worker</span>
          </div>
          <div className={`${s.tile} ${s.tile4}`} aria-hidden="true">
            <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.6">
              <rect x="6" y="14" width="20" height="13" rx="3" />
              <path d="M10.5 14V10a5.5 5.5 0 0 1 11 0v4M16 19v3.5" />
            </svg>
            <span>Auth</span>
          </div>

          <div className={s.proof}>
            <span className={s.proofAvatars} aria-hidden="true">
              <span>A1</span>
              <span>O2</span>
              <span>+</span>
            </span>
            <span>ออกแบบสำหรับ agent และทีมที่ใช้</span>
            <span className={s.microSep} aria-hidden="true">
              ·
            </span>
            <span className={s.proofNames}>Claude Code / Codex / Cursor / Obsidian</span>
          </div>

          <h1 className={s.heroTitle}>
            ให้ agent <span className={s.scribble}>จำได้</span>
            <br />
            ข้ามทุกเซสชัน
          </h1>
          <p className={s.lede}>
            <strong>SARN</strong> คือ LLM Wiki กลางที่ให้ agent อ่านและเขียน memory เป็น
            Markdown ที่เชื่อมโยงกัน — เก็บไว้บน Cloudflare R2 ผ่าน Worker
            และเปิดดูได้ทั้งบนเว็บและ Obsidian
          </p>

          <div className={s.actions}>
            <Link href="/wiki/" className="btn btnPrimary">
              เปิด Wiki เดโม
              <span className="btnArrow">
                <Icon name="arrowRight" size={14} />
              </span>
            </Link>
            <Link href="/connect/" className="btn btnGhost">
              ดูวิธีเชื่อม agent
            </Link>
          </div>
          <div className={s.micro}>
            <span className={s.microBold}>Markdown ล้วน</span>
            <span className={s.microSep}>·</span>
            <span className={s.microBold}>Google Auth แบบร่าง</span>
            <span className={s.microSep}>·</span>
            <span className={s.microBold}>เก็บจริงบน R2 เมื่อ deploy</span>
          </div>
        </div>

        <HeroDashboard />
      </section>

      <div className={s.strip} aria-label="เทคโนโลยีที่วางแผนให้รองรับ">
        <div className={s.stripInner}>
          <span className={s.stripLabel}>เข้ากับวิธีทำงานที่มีอยู่</span>
          {stackItems.map((item) => (
            <span key={item} className={s.stripItem}>
              <i aria-hidden="true" />
              {item}
            </span>
          ))}
        </div>
      </div>

      <BentoSection />
      <HowSection />
      <InsideSection />
      <ObsidianSection />
      <SecuritySection />
      <FaqSection />
      <CtaSection />
    </main>
  );
}
