"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { sessionChanged } from "@/components/Session";
import { formatThaiDateTime } from "./console-types";
import s from "./IndexControlPlane.module.css";

export interface SystemOverview {
  checked_at: string;
  role: "owner" | "admin";
  auth: {
    mode: string;
    rate_mode: string;
    mfa_enforced: boolean;
    universal_admin_bearer: boolean;
  };
  bindings: {
    key_db: boolean;
    search_db: boolean;
    wiki_bucket: boolean;
    wiki_vectorize: boolean;
    workers_ai: boolean;
    credential_store: boolean;
  };
  flags: Record<string, boolean>;
  rbac: {
    current_role: "owner" | "admin";
    owner_count: number;
    admin_count: number;
  };
  policies?: {
    cron_retention_days: number;
    default_max_documents: number;
    default_max_input_tokens: number;
  };
  keys_summary: {
    available: boolean;
    total: number;
    active: number;
    revoked: number;
    expired: number;
    expiring_within_7d: number;
    allowed_expiry_days: number[];
  };
  l6_scoped_operations: Array<{
    id: string;
    label: string;
    available: boolean;
    reason: string;
  }>;
}

export interface ActivityItem {
  event_id: string;
  path: string;
  actor_label: string;
  actor_type: string;
  channel: string;
  action: string;
  version_num?: number | null;
  summary: string;
  created_at: string;
}

export interface RoleDelegation {
  id: string;
  masked_email: string;
  role: string;
  active: boolean;
  granted_at: string;
  revoked_at: string | null;
}

export interface BackupEntry {
  backup_id: string;
  created_at: string;
  summary: { active_documents?: number; has_profile?: boolean };
  restored_at: string | null;
}

export interface SystemSecurityViewProps {
  overview: SystemOverview | null;
  loading: boolean;
  error: string;
  activities: ActivityItem[];
  actLoading: boolean;
  actError: string;
  actionFilter: string;
  nextCursor: string | null;
  retentionDays?: number;
  defaultMaxDocs?: number;
  defaultMaxTokens?: number;
  delegations?: RoleDelegation[];
  delegateEmail?: string;
  backups?: BackupEntry[];
  busy?: boolean;
  needsMfa?: boolean;
  mfaCode?: string;
  l6Notice?: string;
  l6Error?: string;
  onRefresh?: () => void;
  onFilterAction?: (v: string) => void;
  onLoadMore?: () => void;
  onChangeRetention?: (v: number) => void;
  onChangeDefaultDocs?: (v: number) => void;
  onChangeDefaultTokens?: (v: number) => void;
  onSavePolicy?: (e: FormEvent<HTMLFormElement>) => void;
  onChangeDelegateEmail?: (v: string) => void;
  onGrantRole?: (e: FormEvent<HTMLFormElement>) => void;
  onRevokeRole?: (email: string) => void;
  onCreateBackup?: () => void;
  onRestoreBackup?: (backupId: string) => void;
  onChangeMfaCode?: (v: string) => void;
  onSubmitMfa?: (e: FormEvent<HTMLFormElement>) => void;
}

export function SystemSecurityView({
  overview,
  loading,
  error,
  activities,
  actLoading,
  actError,
  actionFilter,
  nextCursor,
  retentionDays = 30,
  defaultMaxDocs = 50,
  defaultMaxTokens = 100000,
  delegations = [],
  delegateEmail = "",
  backups = [],
  busy = false,
  needsMfa = false,
  mfaCode = "",
  l6Notice = "",
  l6Error = "",
  onRefresh,
  onFilterAction,
  onLoadMore,
  onChangeRetention,
  onChangeDefaultDocs,
  onChangeDefaultTokens,
  onSavePolicy,
  onChangeDelegateEmail,
  onGrantRole,
  onRevokeRole,
  onCreateBackup,
  onRestoreBackup,
  onChangeMfaCode,
  onSubmitMfa,
}: SystemSecurityViewProps) {
  const isOwner = overview?.role === "owner";

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <div className={s.head}>
        <div>
          <h1 id="system-security-title">System &amp; Security</h1>
          <p className={s.sub}>
            สถานะความปลอดภัย โครงสร้างสิทธิ์ L5/L6 การจัดการนโยบาย/สำรองข้อมูล และบันทึกกิจกรรม (ตรวจล่าสุด: {formatThaiDateTime(overview?.checked_at)})
          </p>
        </div>
        <button type="button" className={s.btn} disabled={loading} onClick={onRefresh}>
          {loading ? "กำลังตรวจ…" : "รีเฟรชสถานะ"}
        </button>
      </div>

      {error && <div role="alert" className={s.alert}>{error}</div>}

      {overview && (
        <div className={s.grid}>
          <article className={s.card}>
            <div className={s.cardHead}>
              <h2>Authentication &amp; Bindings</h2>
              <span className={`${s.badge} ${s.ok}`}>MFA Enforced</span>
            </div>
            <dl className={s.kv}>
              <div className={s.kvRow}>
                <dt>Auth Mode / Rate Mode</dt>
                <dd className={s.mono}>{`${overview.auth.mode} · ${overview.auth.rate_mode}`}</dd>
              </div>
              <div className={s.kvRow}>
                <dt>Universal Admin Bearer</dt>
                <dd>{overview.auth.universal_admin_bearer ? "เปิด" : "ปิด (Human L5/L6 เท่านั้น)"}</dd>
              </div>
              <div className={s.kvRow}>
                <dt>KEY_DB / SEARCH_DB / WIKI_BUCKET</dt>
                <dd className={s.mono}>
                  {`${overview.bindings.key_db ? "OK" : "OFF"} / ${overview.bindings.search_db ? "OK" : "OFF"} / ${overview.bindings.wiki_bucket ? "OK" : "OFF"}`}
                </dd>
              </div>
              <div className={s.kvRow}>
                <dt>WIKI_VECTORIZE / Credential Store</dt>
                <dd className={s.mono}>
                  {`${overview.bindings.wiki_vectorize ? "OK" : "OFF"} / ${overview.bindings.credential_store ? "OK" : "OFF"}`}
                </dd>
              </div>
            </dl>
          </article>

          <article className={s.card}>
            <div className={s.cardHead}>
              <h2>Agent Key Lifecycle (7 / 30 / 90 วัน)</h2>
              <Link href="/connect/keys/" className={s.btn}>จัดการคีย์</Link>
            </div>
            <dl className={s.kv}>
              <div className={s.kvRow}>
                <dt>คีย์ใช้งานอยู่ / ทั้งหมด</dt>
                <dd className={s.mono}>
                  {overview.keys_summary.available ? `${overview.keys_summary.active} / ${overview.keys_summary.total}` : "ไม่พร้อมใช้งาน"}
                </dd>
              </div>
              <div className={s.kvRow}>
                <dt>ใกล้หมดอายุใน 7 วัน</dt>
                <dd className={s.mono}>{overview.keys_summary.available ? overview.keys_summary.expiring_within_7d : "—"}</dd>
              </div>
              <div className={s.kvRow}>
                <dt>เพิกถอนแล้ว / หมดอายุแล้ว</dt>
                <dd className={s.mono}>
                  {overview.keys_summary.available ? `${overview.keys_summary.revoked} / ${overview.keys_summary.expired}` : "—"}
                </dd>
              </div>
              <div className={s.kvRow}>
                <dt>นโยบายอายุคีย์</dt>
                <dd className={s.mono}>7 / 30 / 90 วัน (ไม่มีคีย์ไม่หมดอายุ)</dd>
              </div>
            </dl>
          </article>

          <article className={`${s.card} ${s.cardFull}`}>
            <div className={s.cardHead}>
              <h2>การควบคุมระดับ Owner (L6 Scoped Operations + 2FA)</h2>
              <span className={`${s.badge} ${isOwner ? s.ok : s.muted}`}>
                สิทธิ์ปัจจุบัน: {isOwner ? "L6 Owner" : "L5 Admin"} · Owner {overview.rbac.owner_count} / Admin {overview.rbac.admin_count}
              </span>
            </div>

            {l6Error && <div role="alert" className={s.alert}>{l6Error}</div>}
            {l6Notice && <div role="status" className={s.callout}>{l6Notice}</div>}

            {needsMfa && (
              <form className={s.previewBox} onSubmit={onSubmitMfa}>
                <strong>ยืนยัน 2FA ก่อนเปลี่ยนแปลงการตั้งค่าระดับ L6</strong>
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
                    onChange={e => onChangeMfaCode?.(e.target.value)}
                  />
                  <button type="submit" className={`${s.btn} ${s.btnPrimary}`} disabled={busy}>ยืนยัน 2FA</button>
                </div>
              </form>
            )}

            <div className={s.actionGrid}>
              <form className={s.previewBox} onSubmit={onSavePolicy}>
                <h3>1. นโยบายส่วนกลาง (Policy)</h3>
                <label className={s.field}>
                  <span>เก็บ Log Cron (7–90 วัน)</span>
                  <input type="number" className={s.input} min={7} max={90} disabled={!isOwner || busy} value={retentionDays} onChange={e => onChangeRetention?.(Number(e.target.value))} />
                </label>
                <label className={s.field}>
                  <span>ค่าเริ่มต้นเอกสาร/งาน (1–200)</span>
                  <input type="number" className={s.input} min={1} max={200} disabled={!isOwner || busy} value={defaultMaxDocs} onChange={e => onChangeDefaultDocs?.(Number(e.target.value))} />
                </label>
                <label className={s.field}>
                  <span>ค่าเริ่มต้น Token Budget</span>
                  <input type="number" className={s.input} min={1000} max={500000} step={1000} disabled={!isOwner || busy} value={defaultMaxTokens} onChange={e => onChangeDefaultTokens?.(Number(e.target.value))} />
                </label>
                <button type="submit" className={`${s.btn} ${s.btnPrimary}`} disabled={!isOwner || busy}>
                  {isOwner ? "บันทึกนโยบาย" : "สงวนไว้สำหรับ Owner L6"}
                </button>
              </form>

              <div className={s.previewBox}>
                <h3>2. สิทธิ์ผู้ดูแล L5 (Role Delegation)</h3>
                <form className={s.controls} onSubmit={onGrantRole}>
                  <input
                    type="email"
                    className={s.input}
                    placeholder="email@domain.com"
                    disabled={!isOwner || busy}
                    value={delegateEmail}
                    onChange={e => onChangeDelegateEmail?.(e.target.value)}
                    required
                  />
                  <button type="submit" className={`${s.btn} ${s.btnPrimary}`} disabled={!isOwner || busy}>
                    มอบสิทธิ์ L5
                  </button>
                </form>
                {delegations.length === 0 ? (
                  <p className={s.note}>ยังไม่มีการมอบสิทธิ์ L5 เพิ่มเติมนอกเหนือจาก ENV</p>
                ) : (
                  <ul className={s.eventList}>
                    {delegations.map(d => (
                      <li key={d.id} className={s.eventRow} style={{ justifyContent: "space-between", alignItems: "center" }}>
                        <span className={s.mono}>{d.masked_email} ({d.active ? "active" : "revoked"})</span>
                        {d.active && isOwner && (
                          <button type="button" className={`${s.btn} ${s.btnDanger}`} disabled={busy} onClick={() => onRevokeRole?.(d.id)}>
                            เพิกถอน
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className={s.previewBox}>
                <h3>3. สำรอง &amp; กู้คืน Metadata Backup</h3>
                <p className={s.note}>เก็บใน R2 `_backups/` ส่วนตัว (ไม่รวมคีย์ลับและไม่แก้ไฟล์ Wiki)</p>
                <button type="button" className={`${s.btn} ${s.btnPrimary}`} disabled={!isOwner || busy} onClick={onCreateBackup}>
                  {isOwner ? "สร้าง Snapshot สำรองข้อมูล" : "สงวนไว้สำหรับ Owner L6"}
                </button>
                {backups.length === 0 ? (
                  <p className={s.note}>ยังไม่มี Snapshot สำรองข้อมูล</p>
                ) : (
                  <ul className={s.eventList}>
                    {backups.slice(0, 5).map(b => (
                      <li key={b.backup_id} className={s.eventRow} style={{ justifyContent: "space-between", alignItems: "center" }}>
                        <div>
                          <div className={s.mono}>{b.backup_id}</div>
                          <div className={s.note}>{formatThaiDateTime(b.created_at)}</div>
                        </div>
                        {isOwner && (
                          <button type="button" className={s.btn} disabled={busy} onClick={() => onRestoreBackup?.(b.backup_id)}>
                            กู้คืน Policy
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </article>
        </div>
      )}

      <section className={s.card} aria-labelledby="audit-activity-title">
        <div className={s.toolbar}>
          <div>
            <h2 id="audit-activity-title" style={{ margin: 0, fontSize: 15, color: "var(--ink)" }}>
              บันทึกกิจกรรมระบบ (Sanitized Activity Audit)
            </h2>
            <p className={s.note}>แสดงเฉพาะเหตุการณ์ที่คัดกรองแล้ว ไม่มีคีย์ลับหรือ OAuth token ดิบ</p>
          </div>
          <div className={s.controls}>
            <select
              className={s.select}
              aria-label="กรองประเภทกิจกรรม"
              value={actionFilter}
              onChange={e => onFilterAction?.(e.target.value)}
            >
              <option value="">ทุกกิจกรรม</option>
              <option value="create">create</option>
              <option value="update">update</option>
              <option value="move">move</option>
              <option value="restore">restore</option>
              <option value="trash">trash</option>
            </select>
          </div>
        </div>

        {actError && <div role="alert" className={s.alert}>{actError}</div>}

        <div className={s.tableWrap}>
          {activities.length === 0 ? (
            <div className={s.empty}>{actLoading ? "กำลังโหลดกิจกรรม…" : "ยังไม่มีบันทึกกิจกรรมในตัวกรองนี้"}</div>
          ) : (
            <table className={s.table}>
              <thead>
                <tr>
                  <th>เวลา</th>
                  <th>การกระทำ</th>
                  <th>ผู้กระทำ / ช่องทาง</th>
                  <th>เส้นทาง</th>
                  <th>สรุป</th>
                </tr>
              </thead>
              <tbody>
                {activities.map(ev => (
                  <tr key={ev.event_id}>
                    <td>{formatThaiDateTime(ev.created_at)}</td>
                    <td className={s.mono}>{ev.action}</td>
                    <td>{ev.actor_label} ({ev.channel})</td>
                    <td className={s.mono}>{ev.path}</td>
                    <td>{ev.summary || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {nextCursor && (
          <div>
            <button type="button" className={s.btn} disabled={actLoading} onClick={onLoadMore}>
              โหลดรายการเพิ่มเติม
            </button>
          </div>
        )}
      </section>
    </div>
  );
}

export default function SystemSecurityPanel() {
  const csrfRef = useRef("");
  const writeUntilRef = useRef(0);

  const [overview, setOverview] = useState<SystemOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reloadTick, setReloadTick] = useState(0);

  const [retentionDays, setRetentionDays] = useState(30);
  const [defaultMaxDocs, setDefaultMaxDocs] = useState(50);
  const [defaultMaxTokens, setDefaultMaxTokens] = useState(100_000);
  const [delegations, setDelegations] = useState<RoleDelegation[]>([]);
  const [delegateEmail, setDelegateEmail] = useState("");
  const [backups, setBackups] = useState<BackupEntry[]>([]);

  const [busy, setBusy] = useState(false);
  const [needsMfa, setNeedsMfa] = useState(false);
  const [mfaCode, setMfaCode] = useState("");
  const [l6Notice, setL6Notice] = useState("");
  const [l6Error, setL6Error] = useState("");

  const [activities, setActivities] = useState<ActivityItem[]>([]);
  const [actLoading, setActLoading] = useState(true);
  const [actError, setActError] = useState("");
  const [actionFilter, setActionFilter] = useState("");
  const [nextCursor, setNextCursor] = useState<string | null>(null);

  async function refreshMeta() {
    const res = await fetch("/api/admin/console/me", { cache: "no-store", credentials: "same-origin" });
    if (!res.ok) return;
    const data = (await res.json()) as { csrf?: string; writeUntil?: number };
    if (data.csrf) csrfRef.current = data.csrf;
    if (typeof data.writeUntil === "number") writeUntilRef.current = data.writeUntil;
  }

  useEffect(() => { void refreshMeta(); }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    void fetch("/api/admin/system/overview", { cache: "no-store", credentials: "same-origin", signal: controller.signal })
      .then(async res => {
        if (controller.signal.aborted) return;
        if (!res.ok) throw new Error(`http_${res.status}`);
        const ov = (await res.json()) as SystemOverview;
        setOverview(ov);
        if (ov.policies) {
          setRetentionDays(ov.policies.cron_retention_days);
          setDefaultMaxDocs(ov.policies.default_max_documents);
          setDefaultMaxTokens(ov.policies.default_max_input_tokens);
        }
        if (ov.role === "owner") {
          const [rRes, bRes] = await Promise.all([
            fetch("/api/admin/system/roles", { cache: "no-store", credentials: "same-origin", signal: controller.signal }),
            fetch("/api/admin/system/backups", { cache: "no-store", credentials: "same-origin", signal: controller.signal }),
          ]);
          if (rRes.ok) {
            const rData = (await rRes.json()) as { delegations?: RoleDelegation[] };
            setDelegations(Array.isArray(rData.delegations) ? rData.delegations : []);
          }
          if (bRes.ok) {
            const bData = (await bRes.json()) as { backups?: BackupEntry[] };
            setBackups(Array.isArray(bData.backups) ? bData.backups : []);
          }
        }
      })
      .catch(err => {
        if (!controller.signal.aborted) setError(`โหลดสถานะระบบไม่สำเร็จ (${err instanceof Error ? err.message : "error"})`);
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [reloadTick]);

  useEffect(() => {
    const controller = new AbortController();
    setActLoading(true);
    setActError("");
    const params = new URLSearchParams({ limit: "20" });
    if (actionFilter) params.set("action", actionFilter);
    void fetch(`/api/admin/system/activity?${params.toString()}`, { cache: "no-store", credentials: "same-origin", signal: controller.signal })
      .then(async res => {
        if (controller.signal.aborted) return;
        if (!res.ok) throw new Error(`http_${res.status}`);
        const data = (await res.json()) as { events?: ActivityItem[]; next_cursor?: string | null };
        setActivities(Array.isArray(data.events) ? data.events : []);
        setNextCursor(data.next_cursor ?? null);
      })
      .catch(err => {
        if (!controller.signal.aborted) setActError(`โหลดบันทึกกิจกรรมไม่สำเร็จ (${err instanceof Error ? err.message : "error"})`);
      })
      .finally(() => { if (!controller.signal.aborted) setActLoading(false); });
    return () => controller.abort();
  }, [actionFilter, reloadTick]);

  async function postSystem(path: string, body: Record<string, unknown>) {
    if (!csrfRef.current) await refreshMeta();
    if (Date.now() >= writeUntilRef.current) {
      setNeedsMfa(true);
      throw new Error("step_up_required");
    }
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

  async function savePolicy(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setL6Error(""); setL6Notice("");
    try {
      await postSystem("/api/admin/system/policy", {
        cron_retention_days: retentionDays,
        default_max_documents: defaultMaxDocs,
        default_max_input_tokens: defaultMaxTokens,
      });
      setL6Notice("บันทึกนโยบายส่วนกลางเรียบร้อยแล้ว");
      setReloadTick(t => t + 1);
    } catch (err) {
      setL6Error(`บันทึกนโยบายไม่สำเร็จ (${err instanceof Error ? err.message : "error"})`);
    } finally { setBusy(false); }
  }

  async function grantRole(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || !delegateEmail.trim()) return;
    setBusy(true); setL6Error(""); setL6Notice("");
    try {
      await postSystem("/api/admin/system/roles", { action: "grant", email: delegateEmail.trim() });
      setDelegateEmail("");
      setL6Notice("มอบสิทธิ์ผู้ดูแล L5 เรียบร้อยแล้ว");
      setReloadTick(t => t + 1);
    } catch (err) {
      setL6Error(`มอบสิทธิ์ไม่สำเร็จ (${err instanceof Error ? err.message : "error"})`);
    } finally { setBusy(false); }
  }

  async function revokeRole(email: string) {
    if (busy) return;
    setBusy(true); setL6Error(""); setL6Notice("");
    try {
      await postSystem("/api/admin/system/roles", { action: "revoke", email });
      setL6Notice("เพิกถอนสิทธิ์ผู้ดูแล L5 เรียบร้อยแล้ว");
      setReloadTick(t => t + 1);
    } catch (err) {
      setL6Error(`เพิกถอนสิทธิ์ไม่สำเร็จ (${err instanceof Error ? err.message : "error"})`);
    } finally { setBusy(false); }
  }

  async function createBackup() {
    if (busy) return;
    setBusy(true); setL6Error(""); setL6Notice("");
    try {
      const data = await postSystem("/api/admin/system/backups", { action: "create" });
      setL6Notice(`สร้าง Snapshot สำรองข้อมูล ${String(data.backup_id || "")} เรียบร้อยแล้ว`);
      setReloadTick(t => t + 1);
    } catch (err) {
      setL6Error(`สร้าง Backup ไม่สำเร็จ (${err instanceof Error ? err.message : "error"})`);
    } finally { setBusy(false); }
  }

  async function restoreBackup(backupId: string) {
    if (busy) return;
    setBusy(true); setL6Error(""); setL6Notice("");
    try {
      await postSystem("/api/admin/system/backups", { action: "restore", backup_id: backupId });
      setL6Notice(`กู้คืนนโยบายจาก ${backupId} เรียบร้อยแล้ว`);
      setReloadTick(t => t + 1);
    } catch (err) {
      setL6Error(`กู้คืน Backup ไม่สำเร็จ (${err instanceof Error ? err.message : "error"})`);
    } finally { setBusy(false); }
  }

  async function submitMfa(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setL6Error("");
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
      setL6Notice("ยืนยัน 2FA สำเร็จ กรุณากดคำสั่งอีกครั้ง");
      sessionChanged();
    } catch {
      setL6Error("ยืนยัน 2FA ไม่สำเร็จ กรุณาใช้รหัส 6 หลักล่าสุด");
    } finally { setBusy(false); }
  }

  async function loadMore() {
    if (!nextCursor || actLoading) return;
    setActLoading(true);
    try {
      const params = new URLSearchParams({ limit: "20", cursor: nextCursor });
      if (actionFilter) params.set("action", actionFilter);
      const res = await fetch(`/api/admin/system/activity?${params.toString()}`, { cache: "no-store", credentials: "same-origin" });
      if (!res.ok) throw new Error(`http_${res.status}`);
      const data = (await res.json()) as { events?: ActivityItem[]; next_cursor?: string | null };
      setActivities(prev => [...prev, ...(Array.isArray(data.events) ? data.events : [])]);
      setNextCursor(data.next_cursor ?? null);
    } catch (err) {
      setActError(`โหลดเพิ่มเติมไม่สำเร็จ (${err instanceof Error ? err.message : "error"})`);
    } finally {
      setActLoading(false);
    }
  }

  return (
    <SystemSecurityView
      overview={overview}
      loading={loading}
      error={error}
      activities={activities}
      actLoading={actLoading}
      actError={actError}
      actionFilter={actionFilter}
      nextCursor={nextCursor}
      retentionDays={retentionDays}
      defaultMaxDocs={defaultMaxDocs}
      defaultMaxTokens={defaultMaxTokens}
      delegations={delegations}
      delegateEmail={delegateEmail}
      backups={backups}
      busy={busy}
      needsMfa={needsMfa}
      mfaCode={mfaCode}
      l6Notice={l6Notice}
      l6Error={l6Error}
      onRefresh={() => setReloadTick(t => t + 1)}
      onFilterAction={setActionFilter}
      onLoadMore={() => void loadMore()}
      onChangeRetention={setRetentionDays}
      onChangeDefaultDocs={setDefaultMaxDocs}
      onChangeDefaultTokens={setDefaultMaxTokens}
      onSavePolicy={e => void savePolicy(e)}
      onChangeDelegateEmail={setDelegateEmail}
      onGrantRole={e => void grantRole(e)}
      onRevokeRole={email => void revokeRole(email)}
      onCreateBackup={() => void createBackup()}
      onRestoreBackup={id => void restoreBackup(id)}
      onChangeMfaCode={setMfaCode}
      onSubmitMfa={e => void submitMfa(e)}
    />
  );
}
