"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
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

export interface SystemSecurityViewProps {
  overview: SystemOverview | null;
  loading: boolean;
  error: string;
  activities: ActivityItem[];
  actLoading: boolean;
  actError: string;
  actionFilter: string;
  nextCursor: string | null;
  onRefresh?: () => void;
  onFilterAction?: (v: string) => void;
  onLoadMore?: () => void;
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
  onRefresh,
  onFilterAction,
  onLoadMore,
}: SystemSecurityViewProps) {
  return (
    <div style={{ display: "grid", gap: 16 }}>
      <div className={s.head}>
        <div>
          <h1 id="system-security-title">System &amp; Security</h1>
          <p className={s.sub}>
            สถานะความปลอดภัย โครงสร้างสิทธิ์ L5/L6 และบันทึกกิจกรรมที่คัดกรองแล้ว (ตรวจล่าสุด: {formatThaiDateTime(overview?.checked_at)})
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
              <h2>การแยกสิทธิ์ผู้ดูแล L5 (Admin) / L6 (Owner)</h2>
              <span className={`${s.badge} ${s.muted}`}>
                สิทธิ์ปัจจุบัน: {overview.role === "owner" ? "L6 Owner" : "L5 Admin"} · Owner {overview.rbac.owner_count} / Admin {overview.rbac.admin_count}
              </span>
            </div>
            <div className={s.actionGrid}>
              {overview.l6_scoped_operations.map(op => (
                <div key={op.id} className={s.actionCard} style={{ cursor: "default" }}>
                  <h3>{op.label}</h3>
                  <p>{op.available ? "พร้อมใช้งาน" : "ยังไม่เปิดใช้งานผ่านเว็บในเวอร์ชันนี้ (สงวนไว้สำหรับ Owner L6)"}</p>
                  <button type="button" className={s.btn} disabled aria-disabled="true">
                    ยังไม่เปิดใช้งาน
                  </button>
                </div>
              ))}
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
  const [overview, setOverview] = useState<SystemOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reloadTick, setReloadTick] = useState(0);

  const [activities, setActivities] = useState<ActivityItem[]>([]);
  const [actLoading, setActLoading] = useState(true);
  const [actError, setActError] = useState("");
  const [actionFilter, setActionFilter] = useState("");
  const [nextCursor, setNextCursor] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    void fetch("/api/admin/system/overview", { cache: "no-store", credentials: "same-origin", signal: controller.signal })
      .then(async res => {
        if (controller.signal.aborted) return;
        if (!res.ok) throw new Error(`http_${res.status}`);
        setOverview((await res.json()) as SystemOverview);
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
      onRefresh={() => setReloadTick(t => t + 1)}
      onFilterAction={setActionFilter}
      onLoadMore={() => void loadMore()}
    />
  );
}
