"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { sessionChanged } from "@/components/Session";
import {
  formatThaiDateTime,
  JOB_STATUS_LABELS,
  type IndexJobSummary,
  type IndexJobsResponse,
} from "./console-types";
import s from "./IndexControlPlane.module.css";

export type ManualOperation = "catalog_scan" | "vector_stale" | "vector_rebuild";

export interface PreviewPlan {
  plan_id: string;
  operation: ManualOperation;
  scope_prefix: string;
  generation: string | null;
  expires_at: string;
  estimated_input_tokens: number;
  manifest_summary: {
    total_documents: number;
    oversized_skipped: number;
    sample_paths: string[];
  };
  warnings: string[];
}

export interface JobEventItem {
  event_id: string;
  seq: number;
  level: string;
  code: string;
  message: string;
  created_at: string;
}

const FILTER_STATUSES = [
  { value: "", label: "ทุกสถานะ" },
  { value: "running", label: "กำลังทำงาน" },
  { value: "pending", label: "รอคิว" },
  { value: "succeeded", label: "สำเร็จ" },
  { value: "partial", label: "สำเร็จบางส่วน" },
  { value: "failed", label: "ล้มเหลว" },
  { value: "cancelled", label: "ยกเลิกแล้ว" },
];

const ERROR_TEXT: Record<string, string> = {
  plan_drift: "เอกสารหรือโมเดลเปลี่ยนแปลงหลังสร้าง Preview (HTTP 409) — กรุณากด Preview ใหม่อีกครั้ง",
  invalid_or_expired_plan: "แผน Preview หมดอายุหรือถูกใช้งานไปแล้ว — กรุณากด Preview ใหม่",
  document_exceeds_token_budget: "เอกสารที่พบมีขนาดเกิน Token Budget ที่ตั้งไว้ — กรุณาเพิ่มเพดาน Token หรือจำกัด Prefix",
  vector_not_ready: "ยังไม่ได้เปิด SEARCH_VECTOR / WIKI_VECTORIZE หรือยังไม่มีโปรไฟล์ Embedding ที่เปิดใช้งาน",
  owner_required: "การ Rebuild generation สงวนไว้สำหรับสิทธิ์ Owner (L6) เท่านั้น",
  step_up_required: "สิทธิ์ยืนยัน 2FA หมดอายุ — กรุณากรอกรหัส 6 หลักเพื่อยืนยัน",
  origin_forbidden: "คำขอไม่ผ่านการตรวจความปลอดภัย (CSRF/Origin) — กรุณารีเฟรชหน้าแล้วลองใหม่",
};

function isTerminalStatus(status: unknown): boolean {
  const v = String(status || "");
  return v === "succeeded" || v === "partial" || v === "failed" || v === "cancelled";
}

export interface IndexJobsViewProps {
  role: "owner" | "admin";
  operation: ManualOperation;
  prefix: string;
  maxDocuments: number;
  maxTokens: number;
  preview: PreviewPlan | null;
  busy: boolean;
  needsMfa: boolean;
  mfaCode: string;
  actionNotice: string;
  actionError: string;
  jobs: IndexJobSummary[];
  loading: boolean;
  error: string;
  statusFilter: string;
  nextCursor: string | null;
  selectedJob: Record<string, unknown> | null;
  selectedEvents: JobEventItem[];
  detailError: string;
  onSelectOperation?: (op: ManualOperation) => void;
  onChangePrefix?: (v: string) => void;
  onChangeMaxDocuments?: (v: number) => void;
  onChangeMaxTokens?: (v: number) => void;
  onPreview?: () => void;
  onExecute?: () => void;
  onClearPreview?: () => void;
  onChangeMfaCode?: (v: string) => void;
  onSubmitMfa?: (e: FormEvent<HTMLFormElement>) => void;
  onFilterChange?: (status: string) => void;
  onRefresh?: () => void;
  onLoadMore?: () => void;
  onInspectJob?: (jobId: string) => void;
  onCancelJob?: (jobId: string) => void;
  onResumeJob?: (jobId: string) => void;
  onCloseDetail?: () => void;
}

export function IndexJobsView({
  role,
  operation,
  prefix,
  maxDocuments,
  maxTokens,
  preview,
  busy,
  needsMfa,
  mfaCode,
  actionNotice,
  actionError,
  jobs,
  loading,
  error,
  statusFilter,
  nextCursor,
  selectedJob,
  selectedEvents,
  detailError,
  onSelectOperation,
  onChangePrefix,
  onChangeMaxDocuments,
  onChangeMaxTokens,
  onPreview,
  onExecute,
  onClearPreview,
  onChangeMfaCode,
  onSubmitMfa,
  onFilterChange,
  onRefresh,
  onLoadMore,
  onInspectJob,
  onCancelJob,
  onResumeJob,
  onCloseDetail,
}: IndexJobsViewProps) {
  const isOwner = role === "owner";
  const selectedStatus = selectedJob ? String(selectedJob.status || "") : "";
  const canCancel = selectedJob && !isTerminalStatus(selectedStatus);
  const canResume = selectedJob && (selectedStatus === "partial" || selectedStatus === "failed");

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <section className={s.card} aria-labelledby="manual-actions-title">
        <div className={s.cardHead}>
          <h2 id="manual-actions-title">Manual Index (Preview → ยืนยัน + 2FA → Enqueue)</h2>
          <span className={`${s.badge} ${s.ok}`}>Safe Manifest Bound</span>
        </div>
        <p className={s.note}>
          เลือกโหมดและขอบเขต จากนั้นกด Preview เพื่อตรวจรายการไฟล์และ Token ก่อนยืนยันสั่งงาน การเปิดหรือรีเฟรชหน้านี้จะไม่สร้างงานอัตโนมัติ
        </p>

        <div className={s.actionGrid} role="radiogroup" aria-label="โหมด Manual Index">
          <button
            type="button"
            role="radio"
            aria-checked={operation === "catalog_scan"}
            className={`${s.actionCard} ${operation === "catalog_scan" ? s.actionCardActive : ""}`}
            onClick={() => onSelectOperation?.("catalog_scan")}
          >
            <h3>1. Scan missing catalog</h3>
            <p>ค้นหา Markdown ใน R2 ที่ยังไม่มีใน D1 (ไม่เรียก Embedding Provider และไม่แก้ไฟล์ใน R2)</p>
          </button>

          <button
            type="button"
            role="radio"
            aria-checked={operation === "vector_stale"}
            className={`${s.actionCard} ${operation === "vector_stale" ? s.actionCardActive : ""}`}
            onClick={() => onSelectOperation?.("vector_stale")}
          >
            <h3>2. Update stale/missing vectors</h3>
            <p>อัปเดตเวกเตอร์เฉพาะเอกสารที่ค้างหรือ Generation ไม่ตรง ภายใต้ขีดจำกัดที่กำหนด</p>
          </button>

          <button
            type="button"
            role="radio"
            aria-checked={operation === "vector_rebuild"}
            disabled={!isOwner}
            className={`${s.actionCard} ${operation === "vector_rebuild" ? s.actionCardActive : ""}`}
            onClick={() => onSelectOperation?.("vector_rebuild")}
          >
            <h3>3. Rebuild generation {!isOwner && "(Owner L6)"}</h3>
            <p>สร้างเวกเตอร์ใหม่ภายใต้ Generation ปัจจุบันโดยไม่ลบของเดิมก่อนผ่านการยืนยัน</p>
          </button>
        </div>

        <div className={s.formGrid}>
          <label className={s.field}>
            <span>ขอบเขตโฟลเดอร์ (Prefix, เว้นว่าง = ทั้งคลัง)</span>
            <input
              type="text"
              className={s.input}
              placeholder="เช่น notes/"
              value={prefix}
              onChange={e => onChangePrefix?.(e.target.value)}
            />
          </label>
          <label className={s.field}>
            <span>จำนวนเอกสารสูงสุด (1–200)</span>
            <input
              type="number"
              className={s.input}
              min={1}
              max={200}
              value={maxDocuments}
              onChange={e => onChangeMaxDocuments?.(Number(e.target.value))}
            />
          </label>
          <label className={s.field}>
            <span>เพดาน Token สูงสุด (100–500,000)</span>
            <input
              type="number"
              className={s.input}
              min={100}
              max={500000}
              step={1000}
              value={maxTokens}
              onChange={e => onChangeMaxTokens?.(Number(e.target.value))}
            />
          </label>
        </div>

        <div className={s.controls}>
          <button
            type="button"
            className={`${s.btn} ${s.btnPrimary}`}
            disabled={busy}
            onClick={onPreview}
          >
            {busy ? "กำลังดำเนินการ…" : "ตรวจสอบรายการ (Preview)"}
          </button>
          {preview && (
            <button type="button" className={s.btn} disabled={busy} onClick={onClearPreview}>
              ล้าง Preview
            </button>
          )}
        </div>

        {actionError && <div role="alert" className={s.alert}>{actionError}</div>}
        {actionNotice && <div role="status" className={s.callout}>{actionNotice}</div>}

        {preview && (
          <div className={s.previewBox} role="region" aria-label="ผลตรวจสอบ Preview">
            <div className={s.cardHead}>
              <h3>แผนที่ตรวจสอบแล้ว: <span className={s.mono}>{preview.plan_id}</span></h3>
              <span className={`${s.badge} ${s.warn}`}>หมดอายุ {formatThaiDateTime(preview.expires_at)}</span>
            </div>
            <dl className={s.kv}>
              <div className={s.kvRow}>
                <dt>โหมด / ขอบเขต</dt>
                <dd className={s.mono}>{`${preview.operation} · ${preview.scope_prefix || "(ทั้งหมด)"}`}</dd>
              </div>
              <div className={s.kvRow}>
                <dt>จำนวนเอกสารใน Manifest</dt>
                <dd className={s.mono}>
                  {preview.manifest_summary.total_documents} เอกสาร
                  {preview.manifest_summary.oversized_skipped > 0
                    ? ` (ข้ามขนาดเกินงบ ${preview.manifest_summary.oversized_skipped})`
                    : ""}
                </dd>
              </div>
              <div className={s.kvRow}>
                <dt>ประมาณการ Token / Generation</dt>
                <dd className={s.mono}>
                  {`${preview.estimated_input_tokens.toLocaleString()} tokens · ${preview.generation || "Catalog-only"}`}
                </dd>
              </div>
            </dl>
            {preview.manifest_summary.sample_paths.length > 0 && (
              <div>
                <div className={s.note}>ตัวอย่างไฟล์ใน Manifest:</div>
                <ul className={s.pathList}>
                  {preview.manifest_summary.sample_paths.map(p => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              </div>
            )}
            <div className={s.controls}>
              <button
                type="button"
                className={`${s.btn} ${s.btnPrimary}`}
                disabled={busy}
                onClick={onExecute}
              >
                ยืนยันและเข้าคิวงาน (Execute)
              </button>
            </div>
          </div>
        )}

        {needsMfa && (
          <form className={s.previewBox} onSubmit={onSubmitMfa}>
            <strong>ยืนยันตัวตน 2FA ก่อนดำเนินการ</strong>
            <div className={s.controls}>
              <input
                type="text"
                className={s.input}
                style={{ maxWidth: 180 }}
                aria-label="รหัส 2FA 6 หลัก"
                autoComplete="one-time-code"
                inputMode="numeric"
                pattern="[0-9]{6}"
                maxLength={6}
                required
                placeholder="รหัส 6 หลัก"
                value={mfaCode}
                onChange={e => onChangeMfaCode?.(e.target.value)}
              />
              <button type="submit" className={`${s.btn} ${s.btnPrimary}`} disabled={busy}>
                ยืนยัน 2FA
              </button>
            </div>
          </form>
        )}
      </section>

      <section className={s.card} aria-labelledby="jobs-list-title">
        <div className={s.toolbar}>
          <div>
            <h2 id="jobs-list-title" style={{ margin: 0, fontSize: 15, color: "var(--ink)" }}>
              รายการงาน Index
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
              <h3 style={{ margin: 0, fontSize: 14 }}>
                รายละเอียดงาน: <span className={s.mono}>{String(selectedJob.job_id || "")}</span>
              </h3>
              <div className={s.controls}>
                {canCancel && (
                  <button
                    type="button"
                    className={`${s.btn} ${s.btnDanger}`}
                    disabled={busy}
                    onClick={() => onCancelJob?.(String(selectedJob.job_id))}
                  >
                    ยกเลิกงาน
                  </button>
                )}
                {canResume && (
                  <button
                    type="button"
                    className={`${s.btn} ${s.btnPrimary}`}
                    disabled={busy}
                    onClick={() => onResumeJob?.(String(selectedJob.job_id))}
                  >
                    รันต่อเฉพาะรายการที่ล้มเหลว (Resume)
                  </button>
                )}
                <button type="button" className={s.btn} onClick={onCloseDetail}>
                  ปิด
                </button>
              </div>
            </div>
            <dl className={s.kv}>
              <div className={s.kvRow}>
                <dt>สถานะ / โหมด</dt>
                <dd className={s.mono}>
                  {`${JOB_STATUS_LABELS[selectedStatus] || selectedStatus} (${selectedStatus}) · ${String(selectedJob.operation || selectedJob.mode || "—")}`}
                </dd>
              </div>
              <div className={s.kvRow}>
                <dt>ความคืบหน้า (สำเร็จ / ทั้งหมด / ล้มเหลว)</dt>
                <dd className={s.mono}>
                  {`${String(selectedJob.processed_count ?? 0)} / ${
                    selectedJob.total_items !== undefined ? String(selectedJob.total_items) : "ยังไม่ทราบ"
                  } / ${String(selectedJob.failed_count ?? 0)}`}
                </dd>
              </div>
              {selectedJob.vector_accepted_count !== undefined && (
                <div className={s.kvRow}>
                  <dt>Vector (Accepted / Ready / Failed)</dt>
                  <dd className={s.mono}>
                    {`${String(selectedJob.vector_accepted_count)} / ${String(selectedJob.vector_ready_count ?? 0)} / ${String(selectedJob.vector_failed_count ?? 0)}`}
                  </dd>
                </div>
              )}
              <div className={s.kvRow}>
                <dt>Estimated Tokens</dt>
                <dd className={s.mono}>{String(selectedJob.estimated_tokens ?? 0)}</dd>
              </div>
              <div className={s.kvRow}>
                <dt>ข้อผิดพลาดที่คัดกรองแล้ว</dt>
                <dd className={s.mono}>{selectedJob.sanitized_error ? String(selectedJob.sanitized_error) : "ไม่มี"}</dd>
              </div>
            </dl>
            {selectedEvents.length > 0 && (
              <div>
                <div className={s.note}>บันทึกเหตุการณ์ล่าสุด ({selectedEvents.length})</div>
                <ul className={s.eventList}>
                  {selectedEvents.map(ev => (
                    <li key={ev.event_id} className={s.eventRow}>
                      <span className={s.mono}>{formatThaiDateTime(ev.created_at)}</span>
                      <span className={s.mono}>[{ev.code}]</span>
                      <span>{ev.message}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

export default function IndexJobsPanel() {
  const [role, setRole] = useState<"owner" | "admin">("admin");
  const csrfRef = useRef("");
  const writeUntilRef = useRef(0);
  const idemKeyRef = useRef("");

  const [operation, setOperation] = useState<ManualOperation>("catalog_scan");
  const [prefix, setPrefix] = useState("");
  const [maxDocuments, setMaxDocuments] = useState(50);
  const [maxTokens, setMaxTokens] = useState(100_000);
  const [preview, setPreview] = useState<PreviewPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [needsMfa, setNeedsMfa] = useState(false);
  const [mfaCode, setMfaCode] = useState("");
  const [actionNotice, setActionNotice] = useState("");
  const [actionError, setActionError] = useState("");

  const [jobs, setJobs] = useState<IndexJobSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [selectedJob, setSelectedJob] = useState<Record<string, unknown> | null>(null);
  const [selectedEvents, setSelectedEvents] = useState<JobEventItem[]>([]);
  const [detailError, setDetailError] = useState("");

  async function refreshMeta() {
    const res = await fetch("/api/admin/console/me", { cache: "no-store", credentials: "same-origin" });
    if (!res.ok) return;
    const data = (await res.json()) as { role?: "owner" | "admin"; csrf?: string; writeUntil?: number };
    if (data.role) setRole(data.role);
    if (data.csrf) csrfRef.current = data.csrf;
    if (typeof data.writeUntil === "number") writeUntilRef.current = data.writeUntil;
  }

  useEffect(() => {
    void refreshMeta();
  }, []);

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

  // Poll active non-terminal job only while tab is visible and online
  const activeJobId = selectedJob && !isTerminalStatus(selectedJob.status) ? String(selectedJob.job_id || "") : "";
  useEffect(() => {
    if (!activeJobId) return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      if (cancelled || document.visibilityState !== "visible" || navigator.onLine === false) return;
      void inspectJob(activeJobId);
    }, 3000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [activeJobId]);

  async function inspectJob(jobId: string) {
    setDetailError("");
    try {
      const [jobRes, evRes] = await Promise.all([
        fetch(`/api/admin/index/job?job_id=${encodeURIComponent(jobId)}`, { cache: "no-store", credentials: "same-origin" }),
        fetch(`/api/admin/index/events?job_id=${encodeURIComponent(jobId)}`, { cache: "no-store", credentials: "same-origin" }),
      ]);
      if (!jobRes.ok) {
        const data = await jobRes.json().catch(() => ({} as { error?: string }));
        throw new Error(data.error || `http_${jobRes.status}`);
      }
      const detail = (await jobRes.json()) as Record<string, unknown>;
      setSelectedJob(detail);
      if (evRes.ok) {
        const evData = (await evRes.json()) as { events?: JobEventItem[] };
        setSelectedEvents(Array.isArray(evData.events) ? evData.events : []);
      }
      if (isTerminalStatus(detail.status)) setReloadTick(t => t + 1);
    } catch (err) {
      const code = err instanceof Error ? err.message : "network_error";
      setDetailError(`โหลดรายละเอียดงานไม่สำเร็จ (${code})`);
    }
  }

  async function postJson(path: string, body: Record<string, unknown>) {
    if (!csrfRef.current) await refreshMeta();
    const res = await fetch(path, {
      method: "POST",
      cache: "no-store",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        "X-Sarn-CSRF": csrfRef.current,
      },
      body: JSON.stringify(body),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const code = typeof data.error === "string" ? data.error : `http_${res.status}`;
      throw new Error(code);
    }
    return data;
  }

  async function runPreview() {
    if (busy) return;
    setBusy(true);
    setActionError("");
    setActionNotice("");
    try {
      const data = await postJson("/api/admin/index/preview", {
        operation,
        prefix: prefix.trim() || undefined,
        max_documents: maxDocuments,
        max_input_tokens: maxTokens,
      });
      setPreview(data as unknown as PreviewPlan);
      idemKeyRef.current = `adm_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    } catch (err) {
      const code = err instanceof Error ? err.message : "preview_failed";
      setActionError(ERROR_TEXT[code] || `ตรวจสอบ Preview ไม่สำเร็จ (${code})`);
    } finally {
      setBusy(false);
    }
  }

  async function runExecute() {
    if (busy || !preview) return;
    if (Date.now() >= writeUntilRef.current) {
      setNeedsMfa(true);
      return;
    }
    setBusy(true);
    setActionError("");
    setActionNotice("");
    try {
      const data = await postJson("/api/admin/index/execute", {
        approved_plan_id: preview.plan_id,
        idempotency_key: idemKeyRef.current || `adm_${preview.plan_id}`,
      });
      const jobId = String(data.job_id || "");
      setPreview(null);
      setActionNotice(`สร้างคิวงานเรียบร้อย (${jobId})`);
      setReloadTick(t => t + 1);
      if (jobId) await inspectJob(jobId);
    } catch (err) {
      const code = err instanceof Error ? err.message : "execute_failed";
      if (code === "step_up_required") setNeedsMfa(true);
      setActionError(ERROR_TEXT[code] || `สั่งงานไม่สำเร็จ (${code})`);
    } finally {
      setBusy(false);
    }
  }

  async function runCancel(jobId: string) {
    if (busy) return;
    if (Date.now() >= writeUntilRef.current) {
      setNeedsMfa(true);
      return;
    }
    setBusy(true);
    setActionError("");
    try {
      await postJson("/api/admin/index/cancel", { job_id: jobId });
      setActionNotice(`ส่งคำขอยกเลิกงาน ${jobId} แล้ว`);
      await inspectJob(jobId);
      setReloadTick(t => t + 1);
    } catch (err) {
      const code = err instanceof Error ? err.message : "cancel_failed";
      if (code === "step_up_required") setNeedsMfa(true);
      setActionError(ERROR_TEXT[code] || `ยกเลิกงานไม่สำเร็จ (${code})`);
    } finally {
      setBusy(false);
    }
  }

  async function runResume(jobId: string) {
    if (busy) return;
    if (Date.now() >= writeUntilRef.current) {
      setNeedsMfa(true);
      return;
    }
    setBusy(true);
    setActionError("");
    try {
      await postJson("/api/admin/index/resume", { job_id: jobId });
      setActionNotice(`สั่งรันต่อรายการที่ล้มเหลวของงาน ${jobId} แล้ว`);
      await inspectJob(jobId);
      setReloadTick(t => t + 1);
    } catch (err) {
      const code = err instanceof Error ? err.message : "resume_failed";
      if (code === "step_up_required") setNeedsMfa(true);
      setActionError(ERROR_TEXT[code] || `สั่งรันต่อไม่สำเร็จ (${code})`);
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
      setActionNotice("ยืนยัน 2FA สำเร็จ กรุณากดยืนยันคำสั่งอีกครั้ง");
      sessionChanged();
    } catch {
      setActionError("ยืนยัน 2FA ไม่สำเร็จ กรุณาใช้รหัส 6 หลักล่าสุดจากแอป");
    } finally {
      setBusy(false);
    }
  }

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

  return (
    <IndexJobsView
      role={role}
      operation={operation}
      prefix={prefix}
      maxDocuments={maxDocuments}
      maxTokens={maxTokens}
      preview={preview}
      busy={busy}
      needsMfa={needsMfa}
      mfaCode={mfaCode}
      actionNotice={actionNotice}
      actionError={actionError}
      jobs={jobs}
      loading={loading}
      error={error}
      statusFilter={statusFilter}
      nextCursor={nextCursor}
      selectedJob={selectedJob}
      selectedEvents={selectedEvents}
      detailError={detailError}
      onSelectOperation={op => { setOperation(op); setPreview(null); setActionError(""); }}
      onChangePrefix={v => { setPrefix(v); setPreview(null); }}
      onChangeMaxDocuments={v => { setMaxDocuments(v); setPreview(null); }}
      onChangeMaxTokens={v => { setMaxTokens(v); setPreview(null); }}
      onPreview={() => void runPreview()}
      onExecute={() => void runExecute()}
      onClearPreview={() => setPreview(null)}
      onChangeMfaCode={setMfaCode}
      onSubmitMfa={e => void submitMfa(e)}
      onFilterChange={setStatusFilter}
      onRefresh={() => setReloadTick(t => t + 1)}
      onLoadMore={() => void loadMore()}
      onInspectJob={id => void inspectJob(id)}
      onCancelJob={id => void runCancel(id)}
      onResumeJob={id => void runResume(id)}
      onCloseDetail={() => { setSelectedJob(null); setSelectedEvents([]); }}
    />
  );
}
