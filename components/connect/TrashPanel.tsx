"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { sessionChanged } from "@/components/Session";
import { formatThaiDateTime } from "./console-types";
import s from "./IndexControlPlane.module.css";

export interface TrashEntry {
  trash_id: string;
  original_path: string;
  original_title: string;
  deleted_by: string;
  deleted_at: string;
  retention_until: string;
  reason?: string;
}

export default function TrashPanel() {
  const csrfRef = useRef("");
  const writeUntilRef = useRef(0);

  const [items, setItems] = useState<TrashEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [plan, setPlan] = useState<{ plan_id: string; trash_id: string; original_path: string } | null>(null);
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

  async function loadTrash() {
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/admin/wiki/trash?limit=20", { cache: "no-store", credentials: "same-origin" });
      if (!res.ok) throw new Error(`http_${res.status}`);
      const data = (await res.json()) as { items?: TrashEntry[] };
      setItems(Array.isArray(data.items) ? data.items : []);
    } catch (err) {
      setError(`โหลดรายการถังขยะไม่สำเร็จ (${err instanceof Error ? err.message : "error"})`);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refreshMeta();
    void loadTrash();
  }, []);

  async function previewRestore(item: TrashEntry) {
    if (busy) return;
    setBusy(true);
    setActionError("");
    setNotice("");
    try {
      if (!csrfRef.current) await refreshMeta();
      const res = await fetch("/api/admin/wiki/restore-trash", {
        method: "POST",
        cache: "no-store",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", "X-Sarn-CSRF": csrfRef.current },
        body: JSON.stringify({ trash_id: item.trash_id, dry_run: true }),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) throw new Error(typeof data.error === "string" ? data.error : `http_${res.status}`);
      setPlan({ plan_id: String(data.plan_id), trash_id: item.trash_id, original_path: item.original_path });
    } catch (err) {
      setActionError(`สร้างแผนกู้คืนไม่สำเร็จ (${err instanceof Error ? err.message : "error"})`);
    } finally {
      setBusy(false);
    }
  }

  async function confirmRestore() {
    if (!plan || busy) return;
    if (Date.now() >= writeUntilRef.current) {
      setNeedsMfa(true);
      return;
    }
    setBusy(true);
    setActionError("");
    setNotice("");
    try {
      if (!csrfRef.current) await refreshMeta();
      const res = await fetch("/api/admin/wiki/restore-trash", {
        method: "POST",
        cache: "no-store",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", "X-Sarn-CSRF": csrfRef.current },
        body: JSON.stringify({ trash_id: plan.trash_id, dry_run: false, approved_plan_id: plan.plan_id }),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) {
        const code = typeof data.error === "string" ? data.error : `http_${res.status}`;
        if (code === "step_up_required") setNeedsMfa(true);
        throw new Error(code);
      }
      setNotice(`กู้คืน ${plan.original_path} จากถังขยะเรียบร้อยแล้ว`);
      setPlan(null);
      await loadTrash();
    } catch (err) {
      setActionError(`กู้คืนจากถังขยะไม่สำเร็จ (${err instanceof Error ? err.message : "error"})`);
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
    <section className={s.card} aria-labelledby="trash-title">
      <div className={s.toolbar}>
        <div>
          <h2 id="trash-title" style={{ margin: 0, fontSize: 15, color: "var(--ink)" }}>
            ถังขยะและการกู้คืน (Logical Trash)
          </h2>
          <p className={s.note}>ไม่เปิดให้ลบถาวร (irreversible purge) จากหน้าเว็บ การกู้คืนต้องผ่าน Preview + ยืนยัน 2FA</p>
        </div>
        <button type="button" className={s.btn} disabled={loading} onClick={() => void loadTrash()}>
          {loading ? "กำลังโหลด…" : "รีเฟรช"}
        </button>
      </div>

      {error && <div role="alert" className={s.alert}>{error}</div>}
      {actionError && <div role="alert" className={s.alert}>{actionError}</div>}
      {notice && <div role="status" className={s.callout}>{notice}</div>}

      <div className={s.tableWrap}>
        {items.length === 0 ? (
          <div className={s.empty}>{loading ? "กำลังโหลดรายการถังขยะ…" : "ไม่มีไฟล์ในถังขยะ"}</div>
        ) : (
          <table className={s.table}>
            <thead>
              <tr>
                <th>เส้นทางเดิม</th>
                <th>ชื่อเรื่อง</th>
                <th>ผู้ลบ</th>
                <th>เวลาลบ / เก็บถึง</th>
                <th>กู้คืน</th>
              </tr>
            </thead>
            <tbody>
              {items.map(item => (
                <tr key={item.trash_id}>
                  <td className={s.mono}>{item.original_path}</td>
                  <td>{item.original_title}</td>
                  <td>{item.deleted_by}</td>
                  <td>
                    <div>{formatThaiDateTime(item.deleted_at)}</div>
                    <div className={s.note}>เก็บถึง {formatThaiDateTime(item.retention_until)}</div>
                  </td>
                  <td>
                    <button type="button" className={s.btn} disabled={busy} onClick={() => void previewRestore(item)}>
                      Preview กู้คืน
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {plan && (
        <div className={s.previewBox} role="region" aria-label="ยืนยันการกู้คืนจากถังขยะ">
          <strong>ยืนยันการกู้คืนไปยังเส้นทางเดิม: <span className={s.mono}>{plan.original_path}</span></strong>
          <p className={s.note}>แผน: <code className={s.mono}>{plan.plan_id}</code></p>
          <div className={s.controls}>
            <button type="button" className={`${s.btn} ${s.btnPrimary}`} disabled={busy} onClick={() => void confirmRestore()}>
              ยืนยันกู้คืนไฟล์ (ต้องผ่าน 2FA)
            </button>
            <button type="button" className={s.btn} disabled={busy} onClick={() => setPlan(null)}>
              ยกเลิก
            </button>
          </div>
        </div>
      )}

      {needsMfa && (
        <form className={s.previewBox} onSubmit={e => void submitMfa(e)}>
          <strong>ยืนยัน 2FA ก่อนกู้คืนไฟล์</strong>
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
    </section>
  );
}
