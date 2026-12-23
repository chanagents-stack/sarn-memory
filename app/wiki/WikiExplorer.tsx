"use client";

import { useMemo, useRef, useState } from "react";
import Icon from "@/components/Icon";
import MarkdownView from "./MarkdownView";
import {
  deriveSummary,
  getBacklinks,
  initialPages,
  outgoingLinks,
  resolveTarget,
  sectionMeta,
  sectionOptions,
  slugifyTitle,
  sortPages,
  type WikiPage,
  type WikiSection,
} from "@/lib/wiki-data";
import s from "./wiki.module.css";

type ComposerSection = (typeof sectionOptions)[number]["value"];

type Draft = {
  slug: string | null;
  title: string;
  section: ComposerSection;
  content: string;
};

const emptyDraft = (): Draft => ({
  slug: null,
  title: "",
  section: "concepts",
  content: "",
});

function withTitleLine(content: string, title: string) {
  const trimmed = content.trim();
  if (/^#\s+/m.test(trimmed)) return trimmed.replace(/^#\s+.+$/m, `# ${title}`);
  return `# ${title}\n\n${trimmed || "ยังไม่มีรายละเอียดสำหรับหน้านี้"}`;
}

export default function WikiExplorer() {
  const [pages, setPages] = useState<WikiPage[]>(initialPages);
  const [activeSlug, setActiveSlug] = useState("index");
  const [query, setQuery] = useState("");
  const [composerOpen, setComposerOpen] = useState(false);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [toast, setToast] = useState("");
  const [copied, setCopied] = useState(false);
  const [logEntries, setLogEntries] = useState<string[]>([]);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const sorted = useMemo(() => sortPages(pages), [pages]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return sorted;
    return sorted.filter((page) =>
      [page.title, page.summary, page.slug, page.tags.join(" "), page.content]
        .join(" ")
        .toLowerCase()
        .includes(q),
    );
  }, [query, sorted]);

  const grouped = useMemo(() => {
    const groups = new Map<WikiSection, WikiPage[]>();
    filtered.forEach((page) => {
      const list = groups.get(page.section) ?? [];
      list.push(page);
      groups.set(page.section, list);
    });
    return Array.from(groups.entries()).sort(
      (a, b) => sectionMeta[a[0]].order - sectionMeta[b[0]].order,
    );
  }, [filtered]);

  const active = pages.find((page) => page.slug === activeSlug) ?? pages[0];

  const backlinks = useMemo(
    () => (active ? getBacklinks(pages, active.slug) : []),
    [pages, active],
  );

  const outgoing = useMemo(
    () => (active ? outgoingLinks(pages, active) : []),
    [pages, active],
  );

  const linkedPages = useMemo(() => {
    if (!active) return [];
    const map = new Map<string, WikiPage>();
    outgoing.forEach((link) => {
      const target = resolveTarget(pages, link.target);
      if (target && target.slug !== active.slug) map.set(target.slug, target);
    });
    backlinks.forEach((page) => {
      if (page.slug !== active.slug) map.set(page.slug, page);
    });
    return Array.from(map.values()).slice(0, 7);
  }, [active, backlinks, outgoing, pages]);

  function showToast(message: string) {
    setToast(message);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(""), 2800);
  }

  function revealReader(force = false) {
    window.setTimeout(() => {
      if (force || window.innerWidth < 980) {
        document
          .getElementById("wiki-reader")
          ?.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }, 70);
  }

  function selectPage(slug: string) {
    setActiveSlug(slug);
    setCopied(false);
    revealReader();
  }

  function handleWikiLink(target: string) {
    const resolved = resolveTarget(pages, target);
    if (resolved) {
      selectPage(resolved.slug);
    } else {
      showToast(`ไม่พบหน้า “${target}” ในเดโมนี้`);
    }
  }

  function openCreate() {
    if (!active) return;
    setDraft(emptyDraft());
    setComposerOpen(true);
    revealReader(true);
    window.setTimeout(() => {
      (document.getElementById("composer-title") as HTMLInputElement | null)?.focus();
    }, 140);
  }

  function openEdit() {
    if (!active) return;
    const section: ComposerSection =
      active.section === "overview" || active.section === "local"
        ? "concepts"
        : active.section;
    setDraft({
      slug: active.slug,
      title: active.title,
      section,
      content: active.content,
    });
    setComposerOpen(true);
    revealReader(true);
    window.setTimeout(() => {
      (document.getElementById("composer-title") as HTMLInputElement | null)?.focus();
    }, 140);
  }

  function closeComposer() {
    setComposerOpen(false);
    setDraft(emptyDraft());
  }

  function handleSave() {
    const title = draft.title.trim();
    if (!title) {
      showToast("ใส่ชื่อหน้าก่อนนะครับ");
      return;
    }

    const normalizedContent = withTitleLine(draft.content, title);
    const summary = deriveSummary(normalizedContent);

    if (draft.slug) {
      const slug = draft.slug;
      setPages((previous) =>
        previous.map((page) =>
          page.slug === slug
            ? {
                ...page,
                title,
                section: draft.section,
                summary,
                content: normalizedContent,
                updated: "เมื่อสักครู่",
                updatedBy: "คุณ (เดโม)",
              }
            : page,
        ),
      );
      setActiveSlug(slug);
      setLogEntries((previous) =>
        [`อัปเดต ${slug}.md — ${title}`, ...previous].slice(0, 5),
      );
      showToast("บันทึกการแก้ไขไว้ในเดโมแล้ว");
    } else {
      const base = `local/${slugifyTitle(title)}`;
      let unique = base;
      let counter = 2;
      while (pages.some((page) => page.slug === unique)) {
        unique = `${base}-${counter}`;
        counter += 1;
      }
      const newPage: WikiPage = {
        slug: unique,
        title,
        section: draft.section,
        summary,
        updated: "เมื่อสักครู่",
        updatedBy: "คุณ (เดโม)",
        tags: ["local", "เขียนใหม่"],
        content: normalizedContent,
      };
      setPages((previous) => [newPage, ...previous]);
      setActiveSlug(unique);
      setLogEntries((previous) => [`สร้าง ${unique}.md — ${title}`, ...previous].slice(0, 5));
      showToast("สร้างหน้าใหม่ในเดโมแล้ว — รีเฟรชแล้วจะหายไป");
    }

    closeComposer();
    revealReader(true);
  }

  function handleDeleteLocal() {
    if (!active?.slug.startsWith("local/")) return;
    const slug = active.slug;
    setPages((previous) => previous.filter((page) => page.slug !== slug));
    setActiveSlug("index");
    setLogEntries((previous) => [`ลบ ${slug}.md ออกจากเดโม`, ...previous].slice(0, 5));
    showToast("ลบหน้าออกจากเดโมแล้ว");
  }

  async function handleCopy() {
    if (!active) return;
    try {
      await navigator.clipboard.writeText(active.content);
      setCopied(true);
      showToast("คัดลอก Markdown ของหน้าแล้ว");
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      showToast("คัดลอกอัตโนมัติไม่สำเร็จ — ลองเลือกข้อความแล้วคัดลอกเอง");
    }
  }

  if (!active) return null;

  const activeIndex = sorted.findIndex((page) => page.slug === active.slug);
  const wordCount = active.content.trim().split(/\s+/).filter(Boolean).length;
  const graphNodes = linkedPages.map((page, index) => {
    const angle = (-90 + index * (360 / Math.max(linkedPages.length, 1))) * (Math.PI / 180);
    return {
      page,
      x: 118 + Math.cos(angle) * 86,
      y: 74 + Math.sin(angle) * 50,
    };
  });

  return (
    <main className={s.page}>
      <div className={s.wrap}>
        <header className={s.intro}>
          <div>
            <span className="eyebrow">SARN · Wiki Simulator</span>
            <h1>ทดลองใช้ Wiki ด้วยข้อมูลจำลอง</h1>
            <p>
              ลองสร้าง แก้ไข และเชื่อมโยงหน้าตัวอย่างได้ในแท็บนี้
              การเปลี่ยนแปลงจะหายไปเมื่อรีเฟรช หน้านี้ไม่อ่านหรือเขียนไฟล์จริง แม้เข้าสู่ระบบแล้ว
            </p>
          </div>
          <div className={s.introMeta}>
            <span className="tag tagOk">
              <i className="tagDot" /> โหมดจำลอง
            </span>
            <button type="button" className={s.toolButton} onClick={() => {
              if ((logEntries.length || composerOpen) && !window.confirm("ล้างการเปลี่ยนแปลงในแท็บนี้และกลับไปใช้ข้อมูลตัวอย่าง?")) return;
              setPages(initialPages);
              setQuery("");
              setLogEntries([]);
              closeComposer();
              selectPage("index");
              showToast("คืนค่าข้อมูลตัวอย่างแล้ว");
            }}><Icon name="refresh" size={14} /> เริ่มจำลองใหม่</button>
          </div>
        </header>

        <div className={s.workspace}>
          <aside className={s.sidebar} aria-label="สารบัญวิกิ">
            <div className={s.workspaceSwitch}>
              <span className={s.wsIcon}>
                <Icon name="layers" size={16} />
              </span>
              <div>
                <strong>Wiki ตัวอย่าง</strong>
                <small>ข้อมูลชั่วคราวในแท็บนี้</small>
              </div>
              <span className={s.wsBadge}>DEMO</span>
            </div>

            <button type="button" className={`btn btnAccent ${s.newButton}`} onClick={openCreate}>
              <Icon name="plus" size={15} />
              สร้างหน้าจำลอง
            </button>

            <label className={s.searchBox}>
              <span className="srOnly">ค้นหาในวิกิ</span>
              <Icon name="search" size={15} />
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="ค้นหาในวิกิ..."
              />
              {query && (
                <button
                  type="button"
                  className={s.clearSearch}
                  aria-label="ล้างคำค้นหา"
                  onClick={() => setQuery("")}
                >
                  <Icon name="close" size={12} />
                </button>
              )}
            </label>

            <nav className={s.pageList} aria-label="รายการหน้า">
              {grouped.length === 0 ? (
                <p className={s.emptySearch}>
                  ไม่พบหน้าที่ตรงกับ “{query}” — ลองคำอื่น หรือล้างคำค้นหา
                </p>
              ) : (
                grouped.map(([section, sectionPages]) => (
                  <div className={s.pageGroup} key={section}>
                    <div className={s.groupLabel}>
                      {sectionMeta[section].label}
                      <span>{sectionPages.length}</span>
                    </div>
                    {sectionPages.map((page) => {
                      const isActive = page.slug === active.slug;
                      return (
                        <button
                          key={page.slug}
                          type="button"
                          className={`${s.pageLink} ${isActive ? s.pageLinkActive : ""}`}
                          onClick={() => selectPage(page.slug)}
                          aria-current={isActive ? "page" : undefined}
                        >
                          <span className={s.pageLinkIcon}>
                            <Icon name={page.section === "local" ? "edit" : "file"} size={14} />
                          </span>
                          <span className={s.pageLinkText}>
                            <strong>{page.title}</strong>
                            <small>{page.slug}.md</small>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ))
              )}
            </nav>

            <div className={s.sideFoot}>
              <i aria-hidden="true" /> เดโมในเบราว์เซอร์ · ไม่ซิงก์ R2
            </div>
          </aside>

          <section className={s.reader} id="wiki-reader" aria-label="เนื้อหาหน้า Wiki">
            {composerOpen && (
              <form
                className={s.composer}
                onSubmit={(event) => {
                  event.preventDefault();
                  handleSave();
                }}
              >
                <div className={s.composerHead}>
                  <div>
                    <span className={s.composerKicker}>
                      <Icon name="edit" size={13} />
                      {draft.slug ? "กำลังแก้ไขหน้าเดิม" : "หน้าใหม่ในเดโม"}
                    </span>
                    <h2>{draft.slug ? "แก้ไขหน้าจำลอง" : "สร้างหน้าจำลอง"}</h2>
                  </div>
                  <button
                    type="button"
                    className={s.iconButton}
                    onClick={closeComposer}
                    aria-label="ปิดหน้าต่างเขียน"
                  >
                    <Icon name="close" size={17} />
                  </button>
                </div>

                <div className={s.formRow}>
                  <label className={s.field}>
                    <span>ชื่อหน้า</span>
                    <input
                      id="composer-title"
                      type="text"
                      value={draft.title}
                      onChange={(event) =>
                        setDraft((previous) => ({ ...previous, title: event.target.value }))
                      }
                      placeholder="เช่น หลักการออกแบบ workflow ของ agent"
                      maxLength={90}
                    />
                  </label>
                  <label className={`${s.field} ${s.fieldSmall}`}>
                    <span>หมวด</span>
                    <select
                      value={draft.section}
                      onChange={(event) =>
                        setDraft((previous) => ({
                          ...previous,
                          section: event.target.value as ComposerSection,
                        }))
                      }
                    >
                      {sectionOptions.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <label className={s.field}>
                  <span>เนื้อหา Markdown</span>
                  <textarea
                    value={draft.content}
                    onChange={(event) =>
                      setDraft((previous) => ({ ...previous, content: event.target.value }))
                    }
                    rows={11}
                    placeholder={"## สรุป\n- ความรู้ที่ได้จากงานนี้\n- หลักฐานหรือแหล่งอ้างอิง\n\n[[concepts/llm-wiki|ลิงก์ไปยังหน้าแนวคิด]]"}
                  />
                </label>

                <div className={s.formHints}>
                  <span>
                    ใช้ <code>##</code> สำหรับหัวข้อ, <code>-</code> สำหรับรายการ,{" "}
                    <code>**ข้อความ**</code> สำหรับตัวหนา และ{" "}
                    <code>[[slug|label]]</code> สำหรับ wikilink
                  </span>
                </div>
                <p className={s.formNotice}>
                  <Icon name="info" size={14} />
                  หน้านี้จะถูกเก็บไว้ในหน่วยความจำของเบราว์เซอร์เท่านั้น รีเฟรชแล้วจะหายไป
                  และไม่มีการส่งข้อมูลไปยัง Worker หรือ R2
                </p>
                <div className={s.formActions}>
                  <button
                    type="submit"
                    className="btn btnAccent btnSm"
                    disabled={!draft.title.trim()}
                  >
                    <Icon name="save" size={14} />
                    {draft.slug ? "บันทึกในเดโม" : "เพิ่มหน้าในเดโม"}
                  </button>
                  <button type="button" className="btn btnGhost btnSm" onClick={closeComposer}>
                    ยกเลิก
                  </button>
                </div>
              </form>
            )}

            <div className={s.readerTop}>
              <div className={s.crumbs}>
                demo <span>/</span> {active.slug}.md
              </div>
              <div className={s.toolbar}>
                <button type="button" className={s.toolButton} onClick={handleCopy}>
                  <Icon name={copied ? "check" : "copy"} size={14} />
                  {copied ? "คัดลอกแล้ว" : "คัดลอก Markdown"}
                </button>
                <button type="button" className={s.toolButton} onClick={openEdit}>
                  <Icon name="edit" size={14} />
                  แก้ไขหน้า
                </button>
                {active.slug.startsWith("local/") && (
                  <button
                    type="button"
                    className={`${s.toolButton} ${s.toolDanger}`}
                    onClick={handleDeleteLocal}
                    aria-label="ลบหน้าที่สร้างในเดโม"
                    title="ลบหน้าที่สร้างในเดโม"
                  >
                    <Icon name="close" size={13} />
                    ลบ
                  </button>
                )}
              </div>
            </div>

            <div className={s.titleArea}>
              <div className={s.pageTags}>
                {active.tags.map((tag) => (
                  <span key={tag} className={s.pageTag}>
                    #{tag}
                  </span>
                ))}
              </div>
              <h1>{active.title}</h1>
              <p className={s.summary}>{active.summary}</p>
              <div className={s.byline}>
                <span>
                  <Icon name="user" size={13} /> {active.updatedBy}
                </span>
                <span>
                  <Icon name="clock" size={13} /> {active.updated}
                </span>
                <span className={s.bylineMono}>{active.slug}.md</span>
              </div>
            </div>

            <div className={s.readerBody}>
              <MarkdownView content={active.content} onWikiLink={handleWikiLink} />
            </div>

            <div className={s.readerFoot}>
              <span>
                หน้า {activeIndex + 1} จาก {sorted.length} ในเดโม
              </span>
              <a href="/connect/" className={s.readerFootLink}>
                ดูคู่มือ Agent API <Icon name="arrowRight" size={13} />
              </a>
            </div>
          </section>

          <aside className={s.context} aria-label="ข้อมูลประกอบหน้า">
            <div className={s.ctxCard}>
              <div className={s.ctxHead}>
                <span>ภาพรวมหน้า</span>
                <span className={s.ctxMini}>live</span>
              </div>
              <div className={s.ctxStats}>
                <div>
                  <strong>{outgoing.length}</strong>
                  <span>ลิงก์ออก</span>
                </div>
                <div>
                  <strong>{backlinks.length}</strong>
                  <span>backlink</span>
                </div>
                <div>
                  <strong>{wordCount}</strong>
                  <span>คำ</span>
                </div>
              </div>
            </div>

            <div className={s.ctxCard}>
              <div className={s.ctxHead}>
                <span>แผนที่ความเชื่อมโยง</span>
                <span className={s.ctxMini}>เดโม</span>
              </div>
              <div className={s.graphBox}>
                <svg viewBox="0 0 236 150" className={s.graph} aria-hidden="true">
                  {graphNodes.map(({ page, x, y }) => (
                    <line
                      key={`line-${page.slug}`}
                      x1="118"
                      y1="74"
                      x2={x}
                      y2={y}
                      stroke="rgba(24,27,21,.18)"
                      strokeWidth="1"
                    />
                  ))}
                  {graphNodes.map(({ page, x, y }, index) => (
                    <g key={`node-${page.slug}`}>
                      <circle
                        cx={x}
                        cy={y}
                        r="9"
                        fill="#fffdf8"
                        stroke={page.section === "local" ? "#e6501f" : "#bdb7a8"}
                        strokeWidth="1.5"
                      />
                      <text
                        x={x}
                        y={y + 2.6}
                        textAnchor="middle"
                        fontFamily="JetBrains Mono, monospace"
                        fontSize="7"
                        fill="#676b60"
                      >
                        {String(index + 1).padStart(2, "0")}
                      </text>
                    </g>
                  ))}
                  <circle cx="118" cy="74" r="16" fill="#181b15" stroke="#fffdf8" strokeWidth="3" />
                  <text
                    x="118"
                    y="77"
                    textAnchor="middle"
                    fontFamily="Anuphan, sans-serif"
                    fontSize="7.5"
                    fontWeight="600"
                    fill="#ffd9c8"
                  >
                    หน้านี้
                  </text>
                </svg>
              </div>
              <p className={s.graphCaption}>
                {linkedPages.length > 0
                  ? `หน้านี้เชื่อมกับอีก ${linkedPages.length} หน้าในเดโม — จุดสีส้มคือหน้าที่คุณสร้างเอง`
                  : "ยังไม่มีหน้าอื่นลิงก์ถึงหรือถูกลิงก์จากหน้านี้"}
              </p>
            </div>

            <div className={s.ctxCard}>
              <div className={s.ctxHead}>
                <span>Backlinks</span>
                <span className={s.ctxMini}>{backlinks.length}</span>
              </div>
              {backlinks.length > 0 ? (
                <div className={s.linkList}>
                  {backlinks.slice(0, 4).map((page) => (
                    <button
                      key={page.slug}
                      type="button"
                      className={s.backlink}
                      onClick={() => selectPage(page.slug)}
                    >
                      <Icon name="link" size={13} />
                      <span>
                        <strong>{page.title}</strong>
                        <small>{page.slug}.md</small>
                      </span>
                    </button>
                  ))}
                </div>
              ) : (
                <p className={s.ctxEmpty}>ยังไม่มีหน้าอื่นลิงก์มาที่นี่</p>
              )}
            </div>

            <div className={s.ctxCard}>
              <div className={s.ctxHead}>
                <span>ลิงก์ที่ออกไป</span>
                <span className={s.ctxMini}>{outgoing.length}</span>
              </div>
              {outgoing.length > 0 ? (
                <div className={s.outChips}>
                  {outgoing.slice(0, 6).map((link, index) => {
                    const target = resolveTarget(pages, link.target);
                    return (
                      <button
                        key={`${link.target}-${index}`}
                        type="button"
                        className={s.outChip}
                        onClick={() => target && selectPage(target.slug)}
                        disabled={!target}
                        title={target ? `เปิดหน้า ${target.title}` : "ไม่พบหน้าในเดโม"}
                      >
                        {link.label}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <p className={s.ctxEmpty}>หน้านี้ยังไม่มี wikilink</p>
              )}
            </div>

            {logEntries.length > 0 && (
              <div className={s.ctxCard}>
                <div className={s.ctxHead}>
                  <span>การแก้ไขล่าสุด</span>
                  <span className={s.ctxMini}>เดโม</span>
                </div>
                <ul className={s.logList}>
                  {logEntries.map((entry, index) => (
                    <li key={`${entry}-${index}`}>{entry}</li>
                  ))}
                </ul>
              </div>
            )}

            <div className={s.loginCard}>
              <span className={s.loginIcon}>
                <Icon name="shield" size={17} />
              </span>
              <div>
                <strong>แยกจากข้อมูลจริง</strong>
                <p>
                  ทุกคนเห็นเฉพาะข้อมูลตัวอย่างที่มาพร้อมหน้าเว็บ การแก้ไขไม่ส่งไปยัง Agent หรือ R2
                  โปรดใช้ข้อมูลสมมติและอย่าวางรหัสผ่านหรือ API Key ในหน้านี้
                </p>
              </div>
            </div>
          </aside>
        </div>
      </div>

      {toast && (
        <div className={s.toast} role="status" aria-live="polite">
          <Icon name="check" size={14} />
          {toast}
        </div>
      )}
    </main>
  );
}
