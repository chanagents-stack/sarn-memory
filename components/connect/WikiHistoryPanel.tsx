"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { sessionChanged } from "@/components/Session";
import { formatThaiDateTime } from "./console-types";
import s from "./IndexControlPlane.module.css";

interface DocItem {
  path: string;
  title: string;
  etag?: string | null;
  updated_at?: string | null;
  index_state?: string;
}

interface RevisionItem {
  revision_id: string;
  version: number;
  path_at_commit: string;
  actor_label: string;
  action: string;
  channel: string;
  etag: string | null;
  created_at: string;
}

type PendingPlan =
  | { kind: "restore"; plan_id: string; version_id: string; version: number; if_match: string }
  | { kind: "move"; plan_id: string; destination: string; if_match: string }
  | { kind: "trash"; plan_id: string; reason: string; if_match: string };

export default function WikiHistoryPanel() {
  const csrfRef = useRef("");
  const writeUntilRef = useRef(0);

  const [prefix, setPrefix] = useState("");
  const [newFolder, setNewFolder] = useState("");
  const [docs, setDocs] = useState<DocItem[]>([]);
  const [docsLoading, setDocsLoading] = useState(true);
  const [docsError, setDocsError] = useState("");

  const [selectedDoc, setSelectedDoc] = useState<DocItem | null>(null);
  const [moveDest, setMoveDest] = useState("");
  const [trashReason, setTrashReason] = useState("");
  const [revisions, setRevisions] = useState<RevisionItem[]>([]);
  const [histLoading, setHistLoading] = useState(false);
  const [histError, setHistError] = useState("");

  const [previewVersion, setPreviewVersion] = useState<{ version_id: string; version: number; content: string } | null>(null);
  const [diffView, setDiffView] = useState<{ from: number; to: number; lines: Array<{ op: string; text: string }> } | null>(null);
  const [pendingPlan, setPendingPlan] = useState<PendingPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [needsMfa, setNeedsMfa] = useState(false);
  const [mfaCode, setMfaCode] = useState("");
  const [notice, setNotice] = useState("");
  const [actionError, setActionError] = useState("");

  async function refreshMeta() {
    const res = await fetch("/api/admin/console/me", { cache: "no-store", credentials: "same-origin" });
    if (!res.ok) return;
    const data = (await res.json()) as { csrf?: string; writeUntil?: number };
    if (data.csrf) csrfRef.current = data.csrf;
    if (typeof data.writeUntil === "number") writeUntilRef.current = data.writeUntil;
  }

  useEffect(() => { void refreshMeta(); }, []);

  async function postWiki(path: string, body: Record<string, unknown>) {
    if (!csrfRef.current) await refreshMeta();
    const res = await fetch(path, {
      method: "POST",
      cache: "no-store",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", "X-Sarn-CSRF": csrfRef.current },
      body: JSON.stringify(body),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const code = typeof data.error === "string" ? data.error : `http_${res.status}`;
      if (code === "step_up_required") setNeedsMfa(true);
      throw new Error(code);
    }
    return data;
  }

  async function loadDocs(nextPrefix = prefix) {
    setDocsLoading(true);
    setDocsError("");
    try {
      const params = new URLSearchParams({ limit: "50" });
      if (nextPrefix.trim()) params.set("prefix", nextPrefix.trim());
      const res = await fetch(`/api/admin/wiki/documents?${params.toString()}`, { cache: "no-store", credentials: "same-origin" });
      if (!res.ok) throw new Error(`http_${res.status}`);
      const data = (await res.json()) as { items?: DocItem[] };
      setDocs(Array.isArray(data.items) ? data.items : []);
    } catch (err) {
      setDocsError(`โหลดรายการไฟล์ไม่สำเร็จ (${err instanceof Error ? err.message : "error"})`);
    } finally {
      setDocsLoading(false);
    }
  }

  useEffect(() => { void loadDocs(""); }, []);

  async function createFolder(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!newFolder.trim() || busy) return;
    if (Date.now() >= writeUntilRef.current) { setNeedsMfa(true); return; }
    setBusy(true);
    setActionError("");
    setNotice("");
    try {
      const data = await postWiki("/api/admin/wiki/mkdir", { path: newFolder.trim() });
      setNotice(`สร้างโฟลเดอร์ ${String(data.prefix || newFolder.trim())} เรียบร้อยแล้ว`);
      setNewFolder("");
    } catch (err) {
      setActionError(`สร้างโฟลเดอร์ไม่สำเร็จ (${err instanceof Error ? err.message : "error"})`);
    } finally {
      setBusy(false);
    }
  }

  async function selectDoc(doc: DocItem) {
    setSelectedDoc(doc);
    setMoveDest(doc.path);
    setTrashReason("");
    setRevisions([]);
    setPreviewVersion(null);
    setDiffView(null);
    setPendingPlan(null);
    setHistError("");
    setNotice("");
    setActionError("");
    setHistLoading(true);
    try {
      const res = await fetch(`/api/admin/wiki/history?path=${encodeURIComponent(doc.path)}&limit=20`, {
        cache: "no-store",
        credentials: "same-origin",
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({} as { error?: string }));
        throw new Error(d.error || `http_${res.status}`);
      }
      const data = (await res.json()) as { revisions?: RevisionItem[] };
      setRevisions(Array.isArray(data.revisions) ? data.revisions : []);
    } catch (err) {
      setHistError(`โหลดประวัติไม่สำเร็จ (${err instanceof Error ? err.message : "error"})`);
    } finally {
      setHistLoading(false);
    }
  }

  async function inspectVersion(rev: RevisionItem) {
    if (!selectedDoc) return;
    setActionError("");
    try {
      const res = await fetch(
        `/api/admin/wiki/version?path=${encodeURIComponent(selectedDoc.path)}&version_id=${encodeURIComponent(rev.revision_id)}`,
        { cache: "no-store", credentials: "same-origin" },
      );
      if (!res.ok) throw new Error(`http_${res.status}`);
      const data = (await res.json()) as { content?: string };
      setPreviewVersion({ version_id: rev.revision_id, version: rev.version, content: data.content || "" });
    } catch (err) {
      setActionError(`อ่านเนื้อหาเวอร์ชันไม่สำเร็จ (${err instanceof Error ? err.message : "error"})`);
    }
  }

  async function compareWithPrev(rev: RevisionItem, idx: number) {
    if (!selectedDoc || idx + 1 >= revisions.length) return;
    const prev = revisions[idx + 1];
    setActionError("");
    try {
      const res = await fetch(
        `/api/admin/wiki/diff?path=${encodeURIComponent(selectedDoc.path)}&from_version=${encodeURIComponent(prev.revision_id)}&to_version=${encodeURIComponent(rev.revision_id)}`,
        { cache: "no-store", credentials: "same-origin" },
      );
      if (!res.ok) throw new Error(`http_${res.status}`);
      const data = (await res.json()) as { lines?: Array<{ op: string; text: string }> };
      setDiffView({ from: prev.version, to: rev.version, lines: Array.isArray(data.lines) ? data.lines : [] });
    } catch (err) {
      setActionError(`เปรียบเทียบเวอร์ชันไม่สำเร็จ (${err instanceof Error ? err.message : "error"})`);
    }
  }

  async function previewRestore(rev: RevisionItem) {
    if (!selectedDoc || !selectedDoc.etag || busy) return;
    setBusy(true); setActionError(""); setNotice("");
    try {
      const data = await postWiki("/api/admin/wiki/restore-version", {
        path: selectedDoc.path, version_id: rev.revision_id, if_match: selectedDoc.etag, dry_run: true,
      });
      setPendingPlan({ kind: "restore", plan_id: String(data.plan_id), version_id: rev.revision_id, version: rev.version, if_match: selectedDoc.etag });
    } catch (err) {
      setActionError(`สร้างแผน Restore ไม่สำเร็จ (${err instanceof Error ? err.message : "error"})`);
    } finally { setBusy(false); }
  }

  async function previewMove() {
    if (!selectedDoc || !selectedDoc.etag || !moveDest.trim() || busy) return;
    setBusy(true); setActionError(""); setNotice("");
    try {
      const data = await postWiki("/api/admin/wiki/move-doc", {
        path: selectedDoc.path, destination: moveDest.trim(), if_match: selectedDoc.etag, dry_run: true,
      });
      setPendingPlan({ kind: "move", plan_id: String(data.plan_id), destination: moveDest.trim(), if_match: selectedDoc.etag });
    } catch (err) {
      setActionError(`สร้างแผนย้าย/เปลี่ยนชื่อไม่สำเร็จ (${err instanceof Error ? err.message : "error"})`);
    } finally { setBusy(false); }
  }

  async function previewTrash() {
    if (!selectedDoc || !selectedDoc.etag || busy) return;
    setBusy(true); setActionError(""); setNotice("");
    try {
      const data = await postWiki("/api/admin/wiki/trash-doc", {
        path: selectedDoc.path, if_match: selectedDoc.etag, reason: trashReason.trim() || "admin_console", dry_run: true,
      });
      setPendingPlan({ kind: "trash", plan_id: String(data.plan_id), reason: trashReason.trim() || "admin_console", if_match: selectedDoc.etag });
    } catch (err) {
      setActionError(`สร้างแผนย้ายลงถังขยะไม่สำเร็จ (${err instanceof Error ? err.message : "error"})`);
    } finally { setBusy(false); }
  }

  async function confirmPlan() {
    if (!selectedDoc || !pendingPlan || busy) return;
    if (Date.now() >= writeUntilRef.current) { setNeedsMfa(true); return; }
    setBusy(true); setActionError(""); setNotice("");
    try {
      if (pendingPlan.kind === "restore") {
        const data = await postWiki("/api/admin/wiki/restore-version", {
          path: selectedDoc.path, version_id: pendingPlan.version_id, if_match: pendingPlan.if_match, dry_run: false, approved_plan_id: pendingPlan.plan_id,
        });
        setNotice(`กู้คืน ${selectedDoc.path} ไปยังเวอร์ชัน v${pendingPlan.version} เรียบร้อยแล้ว`);
        setPendingPlan(null);
        await loadDocs(prefix);
        await selectDoc({ ...selectedDoc, etag: typeof data.etag === "string" ? data.etag : selectedDoc.etag });
      } else if (pendingPlan.kind === "move") {
        await postWiki("/api/admin/wiki/move-doc", {
          path: selectedDoc.path, destination: pendingPlan.destination, if_match: pendingPlan.if_match, dry_run: false, approved_plan_id: pendingPlan.plan_id,
        });
        setNotice(`ย้าย/เปลี่ยนชื่อไฟล์ไปยัง ${pendingPlan.destination} เรียบร้อยแล้ว`);
        setPendingPlan(null);
        setSelectedDoc(null);
        await loadDocs(prefix);
      } else if (pendingPlan.kind === "trash") {
        await postWiki("/api/admin/wiki/trash-doc", {
          path: selectedDoc.path, if_match: pendingPlan.if_match, reason: pendingPlan.reason, dry_run: false, approved_plan_id: pendingPlan.plan_id,
        });
        setNotice(`ย้าย ${selectedDoc.path} ลงถังขยะ (Logical Trash) เรียบร้อยแล้ว`);
        setPendingPlan(null);
        setSelectedDoc(null);
        await loadDocs(prefix);
      }
    } catch (err) {
      setActionError(`ดำเนินการไม่สำเร็จ (${err instanceof Error ? err.message : "error"})`);
    } finally { setBusy(false); }
  }

  async function submitMfa(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setActionError("");
    try {
      const res = await fetch("/api/auth/2fa/verify", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", "X-Sarn-Step-Up": "keys" },
        body: JSON.stringify({ code: mfaCode }),
      });
      if (!res.ok) throw new Error("mfa_failed");
      await refreshMeta();
      setNeedsMfa(false);
      setMfaCode("");
      setNotice("ยืนยัน 2FA สำเร็จ กรุณากดยืนยันคำสั่งอีกครั้ง");
      sessionChanged();
    } catch {
      setActionError("ยืนยัน 2FA ไม่สำเร็จ กรุณาใช้รหัส 6 หลักล่าสุด");
    } finally { setBusy(false); }
  }

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <section className={s.card} aria-labelledby="wiki-struct-title">
        <div className={s.toolbar}>
          <div>
            <h2 id="wiki-struct-title" style={{ margin: 0, fontSize: 15, color: "var(--ink)" }}>
              โครงสร้างไฟล์ Wiki และสร้างโฟลเดอร์
            </h2>
            <p className={s.note}>เลือกไฟล์เพื่อดูประวัติ เปรียบเทียบ Diff กู้คืนเวอร์ชัน ย้าย/เปลี่ยนชื่อ หรือย้ายลงถังขยะ</p>
          </div>
          <div className={s.controls}>
            <input
              type="text"
              className={s.input}
              style={{ width: 170 }}
              aria-label="กรองโฟลเดอร์ Prefix"
              placeholder="กรอง prefix เช่น notes/"
              value={prefix}
              onChange={e => setPrefix(e.target.value)}
            />
            <button type="button" className={s.btn} disabled={docsLoading} onClick={() => void loadDocs(prefix)}>
              {docsLoading ? "กำลังโหลด…" : "ค้นหา"}
            </button>
          </div>
        </div>

        <form className={s.controls} onSubmit={e => void createFolder(e)}>
          <input
            type="text"
            className={s.input}
            style={{ maxWidth: 260 }}
            aria-label="สร้างโฟลเดอร์ใหม่"
            placeholder="สร้างโฟลเดอร์ใหม่ เช่น projects/q1/"
            value={newFolder}
            onChange={e => setNewFolder(e.target.value)}
          />
          <button type="submit" className={s.btn} disabled={busy || !newFolder.trim()}>
            สร้างโฟลเดอร์ (mkdir)
          </button>
        </form>

        {docsError && <div role="alert" className={s.alert}>{docsError}</div>}
        {!selectedDoc && actionError && <div role="alert" className={s.alert}>{actionError}</div>}
        {!selectedDoc && notice && <div role="status" className={s.callout}>{notice}</div>}

        <div className={s.tableWrap}>
          {docs.length === 0 ? (
            <div className={s.empty}>{docsLoading ? "กำลังโหลดรายการไฟล์…" : "ไม่พบไฟล์ในขอบเขตที่เลือก"}</div>
          ) : (
            <table className={s.table}>
              <thead>
                <tr>
                  <th>เส้นทางไฟล์</th>
                  <th>ชื่อเรื่อง</th>
                  <th>อัปเดตล่าสุด</th>
                  <th>จัดการ</th>
                </tr>
              </thead>
              <tbody>
                {docs.map(doc => (
                  <tr key={doc.path}>
                    <td className={s.mono}>{doc.path}</td>
                    <td>{doc.title}</td>
                    <td>{formatThaiDateTime(doc.updated_at)}</td>
                    <td>
                      <button type="button" className={s.btn} onClick={() => void selectDoc(doc)}>
                        จัดการ / ประวัติ
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      {selectedDoc && (
        <section className={s.card} aria-labelledby="wiki-history-title">
          <div className={s.cardHead}>
            <h2 id="wiki-history-title">จัดการไฟล์: <span className={s.mono}>{selectedDoc.path}</span></h2>
            <span className={`${s.badge} ${s.muted}`}>ETag: {selectedDoc.etag || "ยังไม่ทราบ"}</span>
          </div>

          <div className={s.grid}>
            <div className={s.previewBox}>
              <strong>ย้าย / เปลี่ยนชื่อไฟล์ (พร้อมอัปเดต Wikilinks)</strong>
              <input
                type="text"
                className={s.input}
                aria-label="เส้นทางปลายทางใหม่"
                value={moveDest}
                onChange={e => setMoveDest(e.target.value)}
                placeholder="เช่น notes/new-name.md"
              />
              <button
                type="button"
                className={s.btn}
                disabled={busy || !selectedDoc.etag || !moveDest.trim() || moveDest.trim() === selectedDoc.path}
                onClick={() => void previewMove()}
              >
                Preview ย้าย / เปลี่ยนชื่อ
              </button>
            </div>

            <div className={s.previewBox}>
              <strong>ย้ายลงถังขยะ (Logical Trash — กู้คืนได้)</strong>
              <input
                type="text"
                className={s.input}
                aria-label="เหตุผลในการย้ายลงถังขยะ"
                value={trashReason}
                onChange={e => setTrashReason(e.target.value)}
                placeholder="เหตุผล (ไม่บังคับ)"
              />
              <button
                type="button"
                className={`${s.btn} ${s.btnDanger}`}
                disabled={busy || !selectedDoc.etag}
                onClick={() => void previewTrash()}
              >
                Preview ย้ายลงถังขยะ
              </button>
            </div>
          </div>

          {histError && <div role="alert" className={s.alert}>{histError}</div>}
          {actionError && <div role="alert" className={s.alert}>{actionError}</div>}
          {notice && <div role="status" className={s.callout}>{notice}</div>}

          {pendingPlan && (
            <div className={s.previewBox} role="region" aria-label="ยืนยันการดำเนินการ">
              <strong>
                {pendingPlan.kind === "restore"
                  ? `ยืนยันกู้คืน ${selectedDoc.path} ไปยังเวอร์ชัน v${pendingPlan.version}`
                  : pendingPlan.kind === "move"
                    ? `ยืนยันย้าย ${selectedDoc.path} → ${pendingPlan.destination}`
                    : `ยืนยันย้าย ${selectedDoc.path} ลงถังขยะ`}
              </strong>
              <p className={s.note}>แผน: <code className={s.mono}>{pendingPlan.plan_id}</code> · ETag: <code className={s.mono}>{pendingPlan.if_match}</code></p>
              <div className={s.controls}>
                <button type="button" className={`${s.btn} ${s.btnPrimary}`} disabled={busy} onClick={() => void confirmPlan()}>
                  ยืนยันดำเนินการ (ต้องผ่าน 2FA)
                </button>
                <button type="button" className={s.btn} disabled={busy} onClick={() => setPendingPlan(null)}>
                  ยกเลิก
                </button>
              </div>
            </div>
          )}

          {needsMfa && (
            <form className={s.previewBox} onSubmit={e => void submitMfa(e)}>
              <strong>ยืนยัน 2FA ก่อนดำเนินการ</strong>
              <div className={s.controls}>
                <input
                  type="text"
                  className={s.input}
                  style={{ maxWidth: 180 }}
                  inputMode="numeric"
                  pattern="[0-9]{6}"
                  maxLength={6}
                  required
                  placeholder="รหัส 6 หลัก"
                  value={mfaCode}
                  onChange={e => setMfaCode(e.target.value)}
                />
                <button type="submit" className={`${s.btn} ${s.btnPrimary}`} disabled={busy}>ยืนยัน 2FA</button>
              </div>
            </form>
          )}

          <div className={s.tableWrap}>
            {revisions.length === 0 ? (
              <div className={s.empty}>{histLoading ? "กำลังโหลดประวัติ…" : "ยังไม่มีประวัติเวอร์ชันที่บันทึกไว้สำหรับไฟล์นี้"}</div>
            ) : (
              <table className={s.table}>
                <thead>
                  <tr>
                    <th>เวอร์ชัน</th>
                    <th>การกระทำ</th>
                    <th>ผู้แก้ไข / ช่องทาง</th>
                    <th>เวลา</th>
                    <th>ตรวจสอบ / กู้คืน</th>
                  </tr>
                </thead>
                <tbody>
                  {revisions.map((rev, idx) => (
                    <tr key={rev.revision_id}>
                      <td className={s.mono}>v{rev.version}</td>
                      <td>{rev.action}</td>
                      <td>{rev.actor_label} ({rev.channel})</td>
                      <td>{formatThaiDateTime(rev.created_at)}</td>
                      <td>
                        <div className={s.controls}>
                          <button type="button" className={s.btn} onClick={() => void inspectVersion(rev)}>
                            ดูเนื้อหา
                          </button>
                          {idx + 1 < revisions.length && (
                            <button type="button" className={s.btn} onClick={() => void compareWithPrev(rev, idx)}>
                              Diff
                            </button>
                          )}
                          <button
                            type="button"
                            className={s.btn}
                            disabled={busy || !selectedDoc.etag}
                            onClick={() => void previewRestore(rev)}
                          >
                            Preview กู้คืน
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {diffView && (
            <div className={s.detailBox}>
              <div className={s.cardHead}>
                <h3 style={{ margin: 0, fontSize: 14 }}>Diff: v{diffView.from} → v{diffView.to}</h3>
                <button type="button" className={s.btn} onClick={() => setDiffView(null)}>ปิด</button>
              </div>
              <pre style={{ margin: 0, whiteSpace: "pre-wrap", fontSize: 12, fontFamily: "var(--mono)", maxHeight: 280, overflow: "auto" }}>
                {diffView.lines.map((l, i) => `${l.op === "add" ? "+" : l.op === "remove" ? "-" : " "} ${l.text}`).join("\n")}
              </pre>
            </div>
          )}

          {previewVersion && (
            <div className={s.detailBox}>
              <div className={s.cardHead}>
                <h3 style={{ margin: 0, fontSize: 14 }}>เนื้อหาเวอร์ชัน v{previewVersion.version}</h3>
                <button type="button" className={s.btn} onClick={() => setPreviewVersion(null)}>ปิด</button>
              </div>
              <pre style={{ margin: 0, whiteSpace: "pre-wrap", fontSize: 12, fontFamily: "var(--mono)", maxHeight: 280, overflow: "auto" }}>
                {previewVersion.content}
              </pre>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
