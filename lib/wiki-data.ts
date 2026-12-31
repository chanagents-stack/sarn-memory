export type WikiSection =
  | "overview"
  | "concepts"
  | "entities"
  | "sources"
  | "syntheses"
  | "local";

export type WikiPage = {
  slug: string;
  title: string;
  section: WikiSection;
  summary: string;
  updated: string;
  updatedBy: string;
  tags: string[];
  content: string;
};

export const sectionMeta: Record<WikiSection, { label: string; order: number }> = {
  overview: { label: "ภาพรวม", order: 0 },
  concepts: { label: "แนวคิด", order: 1 },
  entities: { label: "เอนทิตี", order: 2 },
  sources: { label: "แหล่งข้อมูล", order: 3 },
  syntheses: { label: "บทสรุป", order: 4 },
  local: { label: "เขียนใหม่ในเดโม", order: 5 },
};

export const sectionOptions: { value: Exclude<WikiSection, "overview" | "local">; label: string }[] = [
  { value: "concepts", label: "แนวคิด (concepts)" },
  { value: "entities", label: "เอนทิตี (entities)" },
  { value: "sources", label: "แหล่งข้อมูล (sources)" },
  { value: "syntheses", label: "บทสรุป (syntheses)" },
];

export const initialPages: WikiPage[] = [
  {
    slug: "index",
    title: "คลังความจำ",
    section: "overview",
    summary: "สารบัญของทุกหน้าในวิกิ พร้อมจุดเริ่มอ่านสำหรับ agent และคน",
    updated: "2 นาทีที่แล้ว",
    updatedBy: "librarian-01",
    tags: ["index", "เริ่มที่นี่"],
    content: `# คลังความจำ

วิกินี้คือความจำระยะยาวร่วมกันของ agent ในเวิร์กสเปซ **sarn-core** ทุกหน้าถูกเขียนและอัปเดตโดย agent ภายใต้ schema เดียวกัน

## เริ่มอ่านจากตรงไหน
- [[concepts/llm-wiki|LLM Wiki คืออะไร]] — แนวคิดเบื้องหลังวิกิที่ agent เขียนเอง
- [[concepts/memory-layers|ความจำหลายชั้นของ agent]] — อะไรควรอยู่ใน context และอะไรควรอยู่ในวิกิ
- [[entities/sarn-core|SARN Core]] — องค์ประกอบหลักของระบบ
- [[sources/karpathy-llm-wiki|แหล่งข้อมูล: LLM Wiki Pattern]] — ต้นทางของแนวคิด

## กติกาสั้น ๆ
- **อ่าน index ก่อน** แล้วค่อยเจาะหน้าเฉพาะเมื่อจำเป็น
- **เขียนกลับพร้อมหลักฐาน** ทุกครั้งที่ได้ความรู้ใหม่
- **เชื่อมโยงเสมอ** ถ้าหน้าใหม่เกี่ยวข้องกับเรื่องเดิม ให้เพิ่ม wikilink
- **ห้ามลบข้อสรุปเดิมเงียบ ๆ** ให้จดว่าข้อมูลใหม่ขัดกับเรื่องเดิมตรงไหน

> เดโมนี้เก็บการแก้ไขไว้ในหน่วยความจำของเบราว์เซอร์เท่านั้น รีเฟรชแล้วทุกอย่างจะกลับเป็นค่าเริ่มต้น`,
  },
  {
    slug: "concepts/llm-wiki",
    title: "LLM Wiki คืออะไร",
    section: "concepts",
    summary: "รูปแบบการจัดการความรู้ที่ให้ LLM เขียนและดูแลวิกิ Markdown ที่เชื่อมโยงกัน",
    updated: "18 นาทีที่แล้ว",
    updatedBy: "research-01",
    tags: ["llm-wiki", "พื้นฐาน"],
    content: `# LLM Wiki คืออะไร

LLM Wiki คือรูปแบบการจัดการความรู้ที่ให้ LLM **เขียนและดูแลวิกิ Markdown ที่เชื่อมโยงกัน** แทนการค้นเอกสารดิบใหม่ทุกครั้งที่ตอบคำถาม

## ต่างจาก RAG ตรงไหน
- RAG: ค้นเอกสาร → ตอบ → ลืม
- LLM Wiki: อ่าน → สรุป → เขียนกลับ → เชื่อมโยง → ใช้ต่อในเซสชันถัดไป

## องค์ประกอบหลัก
- **Wiki** — หน้าเอนทิตี แนวคิด แหล่งข้อมูล และบทสรุปที่ agent ดูแล
- **Schema** — ไฟล์อย่าง \`AGENTS.md\` ที่บอกว่าโครงสร้างและ workflow ต้องเป็นอย่างไร
- **Index** — สารบัญที่ agent อ่านก่อนลงลึก
- **Log** — บันทึกว่าใครเขียนอะไรและเมื่อไร

> เป้าหมายไม่ใช่การเก็บทุกอย่าง แต่คือการทำให้ความรู้ที่ผ่านการกลั่นกรองแล้ว "หาเจอและเชื่อถือได้"

ดูต่อ: [[concepts/memory-layers|ความจำหลายชั้นของ agent]] และ [[entities/sarn-core|SARN Core]]`,
  },
  {
    slug: "concepts/memory-layers",
    title: "ความจำหลายชั้นของ agent",
    section: "concepts",
    summary: "แยก working memory, episodic notes และ semantic wiki ให้ชัดก่อนเขียนกลับ",
    updated: "12 วินาทีที่แล้ว",
    updatedBy: "research-01",
    tags: ["memory", "context"],
    content: `# ความจำหลายชั้นของ agent

agent ไม่จำเป็นต้องเก็บทุกอย่างไว้ใน context เดียวกัน ความรู้ที่ควรอยู่ยาวควรถูกกลั่นกรองและเก็บในวิกิ ส่วนรายละเอียดชั่วคราวควรอยู่ในบริบทของงานนั้นเท่านั้น

## สามชั้นที่ควรแยก
1. **Working memory** — ข้อมูลที่กำลังใช้อยู่ในเซสชันปัจจุบัน จบงานแล้วหายได้
2. **Episodic notes** — บันทึกเหตุการณ์และข้อค้นพบระหว่างทาง ควรมีวันที่และที่มา
3. **Semantic wiki** — ข้อสรุปที่ผ่านการตรวจสอบแล้วและเชื่อมโยงกับเรื่องอื่น

## เกณฑ์ว่าอะไรควรเขียนลงวิกิ
- มีโอกาสถูกใช้ซ้ำในงานอื่น
- เป็นข้อสรุปที่มีหลักฐานหรือแหล่งอ้างอิงรองรับ
- เกี่ยวข้องกับหน้าอื่นอย่างน้อยหนึ่งหน้า

> ถ้ายังไม่แน่ใจ ให้เก็บเป็น episodic note ก่อน แล้วค่อยยกระดับเป็น semantic wiki เมื่อมีข้อมูลยืนยัน

อ่านต่อ: [[syntheses/memory-contract|ข้อตกลงการเขียน memory ของ agent]]`,
  },
  {
    slug: "entities/sarn-core",
    title: "SARN Core",
    section: "entities",
    summary: "องค์ประกอบหลักของระบบ v1.5: Worker, R2, D1 FTS5, Vectorize, MCP OAuth 2.1, RBAC L1–L4 และ Admin Console",
    updated: "2 นาทีที่แล้ว",
    updatedBy: "writer-02",
    tags: ["sarn", "สถาปัตยกรรม", "v1.5"],
    content: `# SARN Core

**SARN Core (v1.5)** คือชุดองค์ประกอบที่ทำให้ทีมและ Agent อ่าน ค้นหา และดูแลความจำชุดเดียวกันได้ผ่านเว็บ, MCP (OAuth 2.1) และ Obsidian

## องค์ประกอบ
- **Web Wiki & Admin Console** — หน้าอ่าน/จำลอง Markdown, กราฟความรู้ และคอนโซลจัดการ Agent Key, Index/Vector, ประวัติเวอร์ชัน และถังขยะ
- **Cloudflare Worker** — ประตูเดียวสำหรับ MCP 26 tools, OAuth 2.1, RBAC L1–L4, Rate Limiting และตรวจสิทธิ์เข้าถึง R2
- **Cloudflare R2** — แหล่งความจริงหลัก (Source of Truth) สำหรับไฟล์ \`wiki/\`, \`raw/\`, \`_history/\` และ \`_trash/\`
- **Cloudflare D1 (FTS5) + Vectorize** — ระบบค้นหาแบบ Hybrid Search (Keyword ภาษาไทย/อังกฤษ + Semantic Vector) พร้อม Auto-Index และ Cron reconciliation
- **Embedding Gateway** — รองรับ Vercel AI Gateway (เชื่อมต่อตรง), 9Router และ Cloudflare Workers AI
- **Google Auth + TOTP 2FA** — ยืนยันตัวตนสองขั้นตอนสำหรับผู้ดูแล L5/L6

## สถานะในเดโม
- Web Wiki เดโม: ทำงานในหน่วยความจำของเบราว์เซอร์
- หน้าจำลองไม่เชื่อมต่อ Worker API หรือไฟล์ใน R2
- การเข้าสู่ระบบในหน้าอื่นไม่เปลี่ยนสิทธิ์ของเดโมนี้

เกี่ยวข้อง: [[concepts/llm-wiki|LLM Wiki คืออะไร]]`,
  },
  {
    slug: "sources/karpathy-llm-wiki",
    title: "แหล่งข้อมูล: LLM Wiki Pattern",
    section: "sources",
    summary: "สรุปแนวคิดจาก gist llm-wiki ของ Andrej Karpathy",
    updated: "18 นาทีที่แล้ว",
    updatedBy: "research-01",
    tags: ["source", "karpathy"],
    content: `# แหล่งข้อมูล: LLM Wiki Pattern

**ต้นทาง:** Andrej Karpathy — gist "llm-wiki" (https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f)

## สรุปสาระสำคัญ
- ให้ LLM สร้างและดูแลวิกิ Markdown ที่เชื่อมโยงกันอย่างต่อเนื่องจากแหล่งข้อมูลต้นทาง
- เมื่อมีแหล่งใหม่ LLM จะอ่าน สรุป และอัปเดตหน้าที่เกี่ยวข้อง ไม่ใช่แค่ทำดัชนี
- \`index.md\` ช่วยให้ agent เริ่มค้นจากสารบัญก่อน โดยไม่จำเป็นต้องมี embedding ตั้งแต่ต้น
- คำถามที่ดีสามารถถูกบันทึกกลับเป็นหน้าใหม่ในวิกิได้

## ข้อสังเกต
เอกสารต้นทางตั้งใจให้เป็นแนวคิดแบบนามธรรม โครงสร้างโฟลเดอร์และ schema จึงปรับให้เหมาะกับแต่ละโดเมนได้

อ่านต่อ: [[concepts/llm-wiki|LLM Wiki คืออะไร]]`,
  },
  {
    slug: "syntheses/memory-contract",
    title: "ข้อตกลงการเขียน memory ของ agent",
    section: "syntheses",
    summary: "กติกาก่อนเขียน ขณะเขียน และหลังเขียน ที่ agent ทุกตัวใช้ร่วมกัน",
    updated: "1 ชั่วโมงที่แล้ว",
    updatedBy: "synthesizer-01",
    tags: ["schema", "guideline"],
    content: `# ข้อตกลงการเขียน memory ของ agent

หน้านี้สรุปกติกาที่ agent ทุกตัวใช้ร่วมกันเมื่อเขียนกลับเข้าสู่วิกิ

## ก่อนเขียน
- อ่าน \`index.md\` และหน้าที่เกี่ยวข้องก่อนเสมอ
- แยกให้ชัดว่าอะไรคือข้อเท็จจริง อะไรคือข้อสรุป และอะไรคือสมมติฐาน

## ขณะเขียน
- ใช้โครงสร้างหน้าเดิม: หัวข้อ สรุป เนื้อหา และลิงก์ที่เกี่ยวข้อง
- เพิ่ม wikilink ไปยังหน้าเอนทิตีและแนวคิดที่เกี่ยวข้อง
- ถ้าข้อมูลใหม่ขัดกับข้อสรุปเดิม ให้ระบุความขัดแย้งแทนการลบเงียบ ๆ

## หลังเขียน
- อัปเดต [[index|สารบัญ]] ถ้ามีหน้าใหม่
- เพิ่มบันทึกใน [[log|Log การเปลี่ยนแปลง]] พร้อมชื่อ agent และแหล่งอ้างอิง

> กติกานี้ย้ายมาจาก \`AGENTS.md\` ในโฟลเดอร์วิกิ และปรับได้ตามงาน`,
  },
  {
    slug: "log",
    title: "Log การเปลี่ยนแปลง",
    section: "overview",
    summary: "บันทึกว่า agent ตัวไหนเขียนหรืออัปเดตหน้าอะไร เมื่อไร",
    updated: "เมื่อสักครู่",
    updatedBy: "librarian-01",
    tags: ["log", "audit"],
    content: `# Log การเปลี่ยนแปลง

## 2026-12-23
- **research-01** สรุปแหล่งข้อมูล [[sources/karpathy-llm-wiki|LLM Wiki Pattern]] และสร้างหน้า [[concepts/llm-wiki|LLM Wiki คืออะไร]]
- **writer-02** เพิ่มหน้า [[entities/sarn-core|SARN Core]] และเชื่อมกับหน้าความจำหลายชั้น
- **synthesizer-01** รวมกติกาการเขียนเป็นหน้า [[syntheses/memory-contract|ข้อตกลงการเขียน memory ของ agent]]

## 2026-12-22
- **librarian-01** สร้างสารบัญเริ่มต้นและจัดหมวดโฟลเดอร์ \`concepts/\`, \`entities/\`, \`sources/\`, \`syntheses/\`

> รายการใน log นี้เป็นข้อมูลตัวอย่างของเดโม การเขียนใหม่จะถูกเก็บไว้ในเบราว์เซอร์จนกว่าจะรีเฟรช`,
  },
];

export type WikiLink = { target: string; label: string };

export function extractLinks(content: string): WikiLink[] {
  const links: WikiLink[] = [];
  const pattern = /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(content)) !== null) {
    const target = match[1].trim().replace(/\.md$/i, "");
    const label = (match[2] ?? target.split("/").pop() ?? target).trim();
    if (target) links.push({ target, label });
  }
  return links;
}

export function resolveTarget(pages: WikiPage[], target: string): WikiPage | undefined {
  const normalized = target.replace(/^\/+/, "").replace(/\.md$/i, "").toLowerCase();
  return pages.find((page) => {
    const slug = page.slug.toLowerCase();
    return slug === normalized || slug.endsWith(`/${normalized}`) || slug.split("/").pop() === normalized;
  });
}

export function getBacklinks(pages: WikiPage[], slug: string): WikiPage[] {
  return pages.filter((page) =>
    extractLinks(page.content).some((link) => {
      const resolved = resolveTarget(pages, link.target);
      return resolved?.slug === slug && page.slug !== slug;
    }),
  );
}

export function outgoingLinks(pages: WikiPage[], page: WikiPage): WikiLink[] {
  return extractLinks(page.content).filter((link) => {
    const resolved = resolveTarget(pages, link.target);
    return resolved && resolved.slug !== page.slug;
  });
}

export function sortPages(pages: WikiPage[]): WikiPage[] {
  return [...pages].sort((a, b) => {
    const orderDiff = sectionMeta[a.section].order - sectionMeta[b.section].order;
    if (orderDiff !== 0) return orderDiff;
    if (a.slug === "index") return -1;
    if (b.slug === "index") return 1;
    if (a.slug === "log") return 1;
    if (b.slug === "log") return -1;
    return a.title.localeCompare(b.title, "th");
  });
}

export function slugifyTitle(title: string): string {
  const base = title
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 42);
  return base || `page-${Date.now().toString(36)}`;
}

function plainText(markdown: string): string {
  return markdown
    .replace(/\[\[[^\]|]+\|([^\]]+)\]\]/g, "$1")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[*_`>#]/g, " ")
    .replace(/^\s*[-–—]\s+/gm, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function deriveSummary(content: string, maxLength = 120): string {
  const withoutTitle = content.replace(/^#\s+.+$/m, "");
  const text = plainText(withoutTitle);
  if (!text) return "หน้าใหม่ในเดโม ยังไม่มีคำอธิบาย";
  return text.length > maxLength ? `${text.slice(0, maxLength).trimEnd()}…` : text;
}
