"use client";

import { useEffect, useState } from "react";
import {
  formatThaiDateTime,
  JOB_STATUS_LABELS,
  type IndexJobSummary,
  type IndexJobsResponse,
} from "./console-types";
import s from "./IndexControlPlane.module.css";

const FILTER_STATUSES = [
  { value: "", label: "ทุกสถานะ" },
  { value: "running", label: "กำลังทำงาน" },
  { value: "queued", label: "รอคิว" },
  { value: "succeeded", label: "สำเร็จ" },
  { value: "partial", label: "สำเร็จบางส่วน" },
  { value: "failed", label: "ล้มเหลว" },
  { value: "cancelled", label: "ยกเลิกแล้ว" },
];

export interface IndexJobsViewProps {
  jobs: IndexJobSummary[];
  loading: boolean;
  error: string;
  statusFilter: string;
  nextCursor: string | null;
  selectedJob: Record<string, unknown> | null;
  detailError: string;
  onFilterChange?: (status: string) => void;
  onRefresh?: () => void;
  onLoadMore?: () => void;
  onInspectJob?: (jobId: string) => void;
  onCloseDetail?: () => void;
}

/**
 * Pure presentation component for the Manual Index & Jobs tab (Wave A: read-only jobs,
 * manual actions disabled until Wave B / T3 safe job service passes acceptance).
 */
export function IndexJobsView({
  jobs,
  loading,
  error,
  statusFilter,
  nextCursor,
  selectedJob,
  detailError,
  onFilterChange,
  onRefresh,
  onLoadMore,
  onInspectJob,
  onCloseDetail,
}: IndexJobsViewProps) {
  return (
    <div style={{ display: "grid", gap: 16 }}>
      <section className={s.card} aria-labelledby="manual-actions-title">
        <div className={s.cardHead}>
          <h2 id="manual-actions-title">Manual Index Actions (ยังไม่เปิดใช้งาน — รอขั้นตอน T3)</h2>
          <span className={`${s.badge} ${s.muted}`}>Wave B Gate</span>
        </div>
        <p className={s.note}>
          ปุ่มสั่งงานแบบ Manual ปิดไว้ชั่วคราวจนกว่าบริการคิวงานแบบผูก Manifest, ตรวจ Token Budget และยกเลิกกลางคัน (T3) จะผ่านการทดสอบ — การเปิดหน้านี้ไม่สร้างงานใดๆ โดยอัตโนมัติ
        </p>
        <div className={s.actionGrid}>
          <article className={s.actionCard}>
            <h3>1. Scan missing catalog</h3>
            <p>ค้นหาไฟล์ Markdown ใน R2 ที่ยังไม่มีใน D1 (ไม่เรียก Embedding Provider และไม่แก้ไฟล์ใน R2)</p>
            <button type="button" className={s.btn} disabled aria-disabled="true">
              ยังไม่เปิดใช้งาน (T3)
            </button>
          </article>
          <article className={s.actionCard}>
            <h3>2. Update stale/missing vectors</h3>
            <p>อัปเดตเวกเตอร์เฉพาะเอกสารที่อนุมัติภายใต้ขีดจำกัดจำนวนเอกสารและ Token Budget</p>
            <button type="button" className={s.btn} disabled aria-disabled="true">
              ยังไม่เปิดใช้งาน (T3)
            </button>
          </article>
          <article className={s.actionCard}>
            <h3>3. Rebuild generation</h3>
            <p>สร้าง Generation ใหม่พร้อมยืนยันสิทธิ์ Owner และไม่ลบ Generation เดิมก่อนผ่านการยืนยัน</p>
            <button type="button" className={s.btn} disabled aria-disabled="true">
              ยังไม่เปิดใช้งาน (T3)
            </button>
          </article>
        </div>
      </section>

      <section className={s.card} aria-labelledby="jobs-list-title">
        <div className={s.toolbar}>
          <div>
            <h2 id="jobs-list-title" style={{ margin: 0, fontSize: 15, color: "var(--ink)" }}>
              รายการงาน Index (อ่านอย่างเดียว)
            </h2>
            <p className={s.note}>แสดงงานล่าสุดจำกัดหน้าละไม่เกิน 20 รายการ พร้อมรหัสข้อผิดพลาดที่คัดกรองแล้ว</p>
          </div>
          <div className={s.controls}>
            <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13 }}>
              <span>สถานะ</span>
              <select
                className={s.select}
                aria-label="กรองตามสถานะงาน"
                value={statusFilter}
                onChange={e => onFilterChange?.(e.target.value)}
              >
                {FILTER_STATUSES.map(opt => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className={s.btn} disabled={loading} onClick={onRefresh}>
              {loading ? "กำลังโหลด…" : "รีเฟรช"}
            </button>
          </div>
        </div>

        {error && <div role="alert" className={s.alert}>{error}</div>}

        <div className={s.tableWrap}>
          {jobs.length === 0 ? (
            <div className={s.empty}>
              {loading ? "กำลังโหลดรายการงาน…" : "ยังไม่มีงาน Index ที่ตรงกับตัวกรอง"}
            </div>
          ) : (
            <table className={s.table}>
              <thead>
                <tr>
                  <th>รหัสงาน / โหมด</th>
                  <th>ขอบเขต</th>
                  <th>สถานะ</th>
                  <th>ความคืบหน้า (สำเร็จ / ล้มเหลว)</th>
                  <th>ผู้สั่งงาน</th>
                  <th>อัปเดตล่าสุด</th>
                  <th>รายละเอียด</th>
                </tr>
              </thead>
              <tbody>
                {jobs.map(job => {
                  const statusLabel = JOB_STATUS_LABELS[job.status] || job.status;
                  const badgeCls =
                    job.status === "succeeded"
                      ? s.ok
                      : job.status === "failed"
                        ? s.err
                        : job.status === "partial" || job.status === "running"
                          ? s.warn
                          : s.muted;
                  return (
                    <tr key={job.job_id}>
                      <td>
                        <div className={s.mono}>{job.job_id}</div>
                        <div className={s.note}>{job.mode}</div>
                      </td>
                      <td className={s.mono}>{job.scope_prefix || "(ทั้งหมด)"}</td>
                      <td>
                        <span className={`${s.badge} ${badgeCls}`}>{statusLabel}</span>
                        {job.sanitized_error && (
                          <div className={s.mono} style={{ marginTop: 4, color: "#a52e17" }}>
                            {job.sanitized_error}
                          </div>
                        )}
                      </td>
                      <td className={s.mono}>
                        {job.processed_count} / {job.failed_count}
                        <div className={s.note}>เพดาน {job.max_documents} เอกสาร</div>
                      </td>
                      <td>{job.requested_by}</td>
                      <td>{formatThaiDateTime(job.updated_at)}</td>
                      <td>
                        <button
                          type="button"
                          className={s.btn}
                          onClick={() => onInspectJob?.(job.job_id)}
                        >
                          ดูข้อมูล
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {nextCursor && (
          <div>
            <button type="button" className={s.btn} disabled={loading} onClick={onLoadMore}>
              โหลดรายการเพิ่มเติม
            </button>
          </div>
        )}

        {detailError && <div role="alert" className={s.alert}>{detailError}</div>}

        {selectedJob && (
          <div className={s.detailBox} role="region" aria-label="รายละเอียดงาน Index">
            <div className={s.cardHead}>
              <h3 style={{ margin: 0, fontSize: 14 }}>รายละเอียดงาน: {String(selectedJob.job_id || "")}</h3>
              <button type="button" className={s.btn} onClick={onCloseDetail}>
                ปิด
              </button>
            </div>
            <dl className={s.kv}>
              <div className={s.kvRow}>
                <dt>สถานะ / โหมด</dt>
                <dd className={s.mono}>{`${String(selectedJob.status || "—")} · ${String(selectedJob.mode || "—")}`}</dd>
              </div>
              <div className={s.kvRow}>
                <dt>Processed / Failed</dt>
                <dd className={s.mono}>{`${String(selectedJob.processed_count ?? 0)} / ${String(selectedJob.failed_count ?? 0)}`}</dd>
              </div>
              <div className={s.kvRow}>
                <dt>Estimated Tokens</dt>
                <dd className={s.mono}>{String(selectedJob.estimated_tokens ?? 0)}</dd>
              </div>
              <div className={s.kvRow}>
                <dt>ข้อผิดพลาดที่คัดกรองแล้ว</dt>
                <dd className={s.mono}>{selectedJob.sanitized_error ? String(selectedJob.sanitized_error) : "ไม่มี"}</dd>
              </div>
            </dl>
          </div>
        )}
      </section>
    </div>
  );
}

export default function IndexJobsPanel() {
  const [jobs, setJobs] = useState<IndexJobSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [selectedJob, setSelectedJob] = useState<Record<string, unknown> | null>(null);
  const [detailError, setDetailError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    const params = new URLSearchParams({ limit: "20" });
    if (statusFilter) params.set("status", statusFilter);
    void fetch(`/api/admin/index/jobs?${params.toString()}`, {
      cache: "no-store",
      credentials: "same-origin",
      signal: controller.signal,
    })
      .then(async res => {
        if (controller.signal.aborted) return;
        if (!res.ok) {
          const data = await res.json().catch(() => ({} as { error?: string }));
          throw new Error(data.error || `http_${res.status}`);
        }
        const data = (await res.json()) as IndexJobsResponse;
        if (controller.signal.aborted) return;
        setJobs(data.jobs);
        setNextCursor(data.next_cursor);
      })
      .catch(err => {
        if (!controller.signal.aborted) {
          const code = err instanceof Error ? err.message : "network_error";
          setError(`โหลดรายการงานไม่สำเร็จ (${code})`);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [statusFilter, reloadTick]);

  async function loadMore() {
    if (!nextCursor || loading) return;
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ limit: "20", cursor: nextCursor });
      if (statusFilter) params.set("status", statusFilter);
      const res = await fetch(`/api/admin/index/jobs?${params.toString()}`, {
        cache: "no-store",
        credentials: "same-origin",
      });
      if (!res.ok) throw new Error(`http_${res.status}`);
      const data = (await res.json()) as IndexJobsResponse;
      setJobs(prev => [...prev, ...data.jobs]);
      setNextCursor(data.next_cursor);
    } catch (err) {
      const code = err instanceof Error ? err.message : "network_error";
      setError(`โหลดรายการเพิ่มไม่สำเร็จ (${code})`);
    } finally {
      setLoading(false);
    }
  }

  async function inspectJob(jobId: string) {
    setDetailError("");
    try {
      const res = await fetch(`/api/admin/index/job?job_id=${encodeURIComponent(jobId)}`, {
        cache: "no-store",
        credentials: "same-origin",
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({} as { error?: string }));
        throw new Error(data.error || `http_${res.status}`);
      }
      setSelectedJob((await res.json()) as Record<string, unknown>);
    } catch (err) {
      const code = err instanceof Error ? err.message : "network_error";
      setDetailError(`โหลดรายละเอียดงานไม่สำเร็จ (${code})`);
    }
  }

  return (
    <IndexJobsView
      jobs={jobs}
      loading={loading}
      error={error}
      statusFilter={statusFilter}
      nextCursor={nextCursor}
      selectedJob={selectedJob}
      detailError={detailError}
      onFilterChange={setStatusFilter}
      onRefresh={() => setReloadTick(t => t + 1)}
      onLoadMore={() => void loadMore()}
      onInspectJob={id => void inspectJob(id)}
      onCloseDetail={() => setSelectedJob(null)}
    />
  );
}
