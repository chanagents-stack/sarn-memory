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

export default function WikiHistoryPanel() {
  const csrfRef = useRef("");
  const writeUntilRef = useRef(0);

  const [prefix, setPrefix] = useState("");
  const [docs, setDocs] = useState<DocItem[]>([]);
  const [docsLoading, setDocsLoading] = useState(true);
  const [docsError, setDocsError] = useState("");

  const [selectedDoc, setSelectedDoc] = useState<DocItem | null>(null);
  const [revisions, setRevisions] = useState<RevisionItem[]>([]);
  const [histLoading, setHistLoading] = useState(false);
  const [histError, setHistError] = useState("");

  const [previewVersion, setPreviewVersion] = useState<{ version_id: string; version: number; content: string } | null>(null);
  const [restorePlan, setRestorePlan] = useState<{ plan_id: string; version_id: string; version: number; if_match: string } | null>(null);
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

  async function selectDoc(doc: DocItem) {
    setSelectedDoc(doc);
    setRevisions([]);
    setPreviewVersion(null);
    setRestorePlan(null);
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

  async function previewRestore(rev: RevisionItem) {
    if (!selectedDoc || !selectedDoc.etag || busy) return;
    setBusy(true);
    setActionError("");
    setNotice("");
    try {
      if (!csrfRef.current) await refreshMeta();
      const res = await fetch("/api/admin/wiki/restore-version", {
        method: "POST",
        cache: "no-store",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", "X-Sarn-CSRF": csrfRef.current },
        body: JSON.stringify({
          path: selectedDoc.path,
          version_id: rev.revision_id,
          if_match: selectedDoc.etag,
          dry_run: true,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) throw new Error(typeof data.error === "string" ? data.error : `http_${res.status}`);
      setRestorePlan({
        plan_id: String(data.plan_id),
        version_id: rev.revision_id,
        version: rev.version,
        if_match: selectedDoc.etag,
      });
    } catch (err) {
      setActionError(`สร้างแผน Restore ไม่สำเร็จ (${err instanceof Error ? err.message : "error"})`);
    } finally {
      setBusy(false);
    }
  }

  async function confirmRestore() {
    if (!selectedDoc || !restorePlan || busy) return;
    if (Date.now() >= writeUntilRef.current) {
      setNeedsMfa(true);
      return;
    }
    setBusy(true);
    setActionError("");
    setNotice("");
    try {
      if (!csrfRef.current) await refreshMeta();
      const res = await fetch("/api/admin/wiki/restore-version", {
        method: "POST",
        cache: "no-store",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", "X-Sarn-CSRF": csrfRef.current },
        body: JSON.stringify({
          path: selectedDoc.path,
          version_id: restorePlan.version_id,
          if_match: restorePlan.if_match,
          dry_run: false,
          approved_plan_id: restorePlan.plan_id,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) {
        const code = typeof data.error === "string" ? data.error : `http_${res.status}`;
        if (code === "step_up_required") setNeedsMfa(true);
        throw new Error(code);
      }
      setNotice(`กู้คืน ${selectedDoc.path} ไปยังเวอร์ชัน v${restorePlan.version} เรียบร้อยแล้ว`);
      setRestorePlan(null);
      await loadDocs(prefix);
      await selectDoc({ ...selectedDoc, etag: typeof data.etag === "string" ? data.etag : selectedDoc.etag });
    } catch (err) {
      setActionError(`กู้คืนเวอร์ชันไม่สำเร็จ (${err instanceof Error ? err.message : "error"})`);
    } finally {
      setBusy(false);
    }
  }

  async function submitMfa(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setActionError("");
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
      setNotice("ยืนยัน 2FA สำเร็จ กรุณากดยืนยันกู้คืนอีกครั้ง");
      sessionChanged();
    } catch {
      setActionError("ยืนยัน 2FA ไม่สำเร็จ กรุณาใช้รหัส 6 หลักล่าสุด");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <div className={`${s.callout} ${s.calloutWarn}`}>
        การย้าย/ลบโฟลเดอร์แบบกลุ่มยังไม่เปิดใช้งานบนคลังจริงจนกว่าจะยืนยันพฤติกรรม Obsidian raw R2 sync — หน้านี้รองรับการตรวจโครงสร้าง ประวัติเวอร์ชัน และกู้คืนเวอร์ชันแบบมี ETag guard
      </div>

      <section className={s.card} aria-labelledby="wiki-struct-title">
        <div className={s.toolbar}>
          <div>
            <h2 id="wiki-struct-title" style={{ margin: 0, fontSize: 15, color: "var(--ink)" }}>
              โครงสร้างไฟล์ Wiki (อ่านอย่างเดียว)
            </h2>
            <p className={s.note}>เลือกไฟล์เพื่อดูประวัติการแก้ไขและเวอร์ชันที่บันทึกไว้</p>
          </div>
          <div className={s.controls}>
            <input
              type="text"
              className={s.input}
              style={{ width: 180 }}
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

        {docsError && <div role="alert" className={s.alert}>{docsError}</div>}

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
                        ดูประวัติ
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
            <h2 id="wiki-history-title">ประวัติเวอร์ชัน: <span className={s.mono}>{selectedDoc.path}</span></h2>
            <span className={`${s.badge} ${s.muted}`}>ETag: {selectedDoc.etag || "ยังไม่ทราบ"}</span>
          </div>

          {histError && <div role="alert" className={s.alert}>{histError}</div>}
          {actionError && <div role="alert" className={s.alert}>{actionError}</div>}
          {notice && <div role="status" className={s.callout}>{notice}</div>}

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
                  {revisions.map(rev => (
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

          {restorePlan && (
            <div className={s.previewBox} role="region" aria-label="ยืนยันการกู้คืนเวอร์ชัน">
              <strong>ยืนยันการกู้คืน {selectedDoc.path} ไปยังเวอร์ชัน v{restorePlan.version}</strong>
              <p className={s.note}>แผน: <code className={s.mono}>{restorePlan.plan_id}</code> · ตรวจสอบ ETag ปัจจุบัน: <code className={s.mono}>{restorePlan.if_match}</code></p>
              <div className={s.controls}>
                <button type="button" className={`${s.btn} ${s.btnPrimary}`} disabled={busy} onClick={() => void confirmRestore()}>
                  ยืนยันกู้คืนเวอร์ชัน (ต้องผ่าน 2FA)
                </button>
                <button type="button" className={s.btn} disabled={busy} onClick={() => setRestorePlan(null)}>
                  ยกเลิก
                </button>
              </div>
            </div>
          )}

          {needsMfa && (
            <form className={s.previewBox} onSubmit={e => void submitMfa(e)}>
              <strong>ยืนยัน 2FA ก่อนกู้คืนเวอร์ชัน</strong>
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
