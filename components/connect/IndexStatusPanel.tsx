"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { sessionChanged } from "@/components/Session";
import {
  CRON_ERROR_HINTS,
  CRON_STATUS_LABELS,
  formatThaiDateTime,
  type ConsoleStatus,
} from "./console-types";
import s from "./IndexControlPlane.module.css";

export interface IndexStatusPanelProps {
  mode: "overview" | "auto";
  status: ConsoleStatus | null;
  loading?: boolean;
  onOpenEmbeddingTab?: () => void;
  onRefreshStatus?: () => void;
}

export default function IndexStatusPanel({
  mode,
  status,
  loading = false,
  onOpenEmbeddingTab,
  onRefreshStatus,
}: IndexStatusPanelProps) {
  const csrfRef = useRef("");
  const writeUntilRef = useRef(0);
  const [autoIndexDraft, setAutoIndexDraft] = useState(false);
  const [budgetDraft, setBudgetDraft] = useState(500_000);
  const [busy, setBusy] = useState(false);
  const [needsMfa, setNeedsMfa] = useState(false);
  const [mfaCode, setMfaCode] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (status?.provider.configured) {
      setAutoIndexDraft(status.provider.auto_index);
      setBudgetDraft(status.provider.daily_token_budget);
    }
  }, [status?.provider.configured ? status.provider.auto_index : null, status?.provider.configured ? status.provider.daily_token_budget : null]);

  async function refreshMeta() {
    const res = await fetch("/api/admin/console/me", { cache: "no-store", credentials: "same-origin" });
    if (!res.ok) return;
    const data = (await res.json()) as { csrf?: string; writeUntil?: number };
    if (data.csrf) csrfRef.current = data.csrf;
    if (typeof data.writeUntil === "number") writeUntilRef.current = data.writeUntil;
  }

  async function saveAutoPolicy(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    setError("");
    setNotice("");
    if (!csrfRef.current) await refreshMeta();
    if (Date.now() >= writeUntilRef.current) {
      setNeedsMfa(true);
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/admin/index/auto-policy", {
        method: "POST",
        cache: "no-store",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", "X-Sarn-CSRF": csrfRef.current },
        body: JSON.stringify({ auto_index: autoIndexDraft, daily_token_budget: budgetDraft }),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) {
        const code = typeof data.error === "string" ? data.error : `http_${res.status}`;
        if (code === "step_up_required") setNeedsMfa(true);
        throw new Error(code);
      }
      setNotice("บันทึกนโยบาย Auto Vector Index เรียบร้อยแล้ว");
      onRefreshStatus?.();
    } catch (err) {
      setError(`บันทึกนโยบายไม่สำเร็จ (${err instanceof Error ? err.message : "error"})`);
    } finally {
      setBusy(false);
    }
  }

  async function submitMfa(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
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
      setNotice("ยืนยัน 2FA สำเร็จ กรุณากดบันทึกอีกครั้ง");
      sessionChanged();
    } catch {
      setError("ยืนยัน 2FA ไม่สำเร็จ กรุณาใช้รหัส 6 หลักล่าสุด");
    } finally {
      setBusy(false);
    }
  }

  if (!status) {
    return (
      <div className={s.card}>
        <p role="status" className={s.note}>
          {loading ? "กำลังโหลดสถานะ Search & Index…" : "ยังไม่มีข้อมูลสถานะจาก Worker"}
        </p>
      </div>
    );
  }

  if (mode === "auto") {
    const run = status.cron_last_run;
    const providerConfigured = status.provider.configured;
    const autoVectorGate = providerConfigured && status.provider.auto_index;
    const hintKey = run?.error_code || run?.skip_reason || "";
    const isOwner = status.role === "owner";

    return (
      <div className={s.grid}>
        <article className={s.card}>
          <div className={s.cardHead}>
            <h2>การควบคุม Auto Index และ Feature Flags</h2>
            <span className={`${s.badge} ${status.flags.AUTO_INDEX ? s.ok : s.muted}`}>
              AUTO_INDEX: {status.flags.AUTO_INDEX ? "เปิดใน Worker" : "ปิดใน Worker"}
            </span>
          </div>
          <p className={s.note}>
            หมายเหตุ: การเปิด Flag ใน Worker ไม่เท่ากับว่างานทำงานสำเร็จแล้ว และ Cron รอบ 15 นาทีจะไม่สร้างเวกเตอร์ทั้งคลังอัตโนมัติจนกว่า{" "}
            <code className={s.mono}>profile.auto_index</code> จะได้รับอนุมัติ
          </p>
          <dl className={s.kv}>
            <div className={s.kvRow}>
              <dt>Worker AUTO_INDEX (อ่านอย่างเดียว)</dt>
              <dd className={s.mono}>{String(status.flags.AUTO_INDEX)}</dd>
            </div>
            <div className={s.kvRow}>
              <dt>profile.auto_index (Embedding Gate)</dt>
              <dd>{providerConfigured ? (autoVectorGate ? "เปิดอนุญาต" : "ปิด (Catalog-only)") : "ยังไม่ตั้งค่าโปรไฟล์"}</dd>
            </div>
            <div className={s.kvRow}>
              <dt>Worker SEARCH_VECTOR (อ่านอย่างเดียว)</dt>
              <dd className={s.mono}>{String(status.flags.SEARCH_VECTOR)}</dd>
            </div>
            <div className={s.kvRow}>
              <dt>WIKI_VECTORIZE Binding (อ่านอย่างเดียว)</dt>
              <dd>{status.bindings_status.wiki_vectorize ? "ผูกแล้ว" : "ยังไม่ผูก"}</dd>
            </div>
            <div className={s.kvRow}>
              <dt>ตารางเวลา Cron</dt>
              <dd className={s.mono}>{status.cron_schedule}</dd>
            </div>
          </dl>

          {providerConfigured && (
            <form className={s.previewBox} onSubmit={e => void saveAutoPolicy(e)}>
              <strong>ตั้งค่านโยบาย Auto Vector Embedding (Owner L6 + 2FA)</strong>
              <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
                <input
                  type="checkbox"
                  checked={autoIndexDraft}
                  disabled={!isOwner || busy}
                  onChange={e => setAutoIndexDraft(e.target.checked)}
                />
                <span>อนุญาตให้ Cron สร้าง/อัปเดตเวกเตอร์อัตโนมัติ (profile.auto_index)</span>
              </label>
              <label className={s.field}>
                <span>งบ Token รายวัน (1,000 – 100,000,000)</span>
                <input
                  type="number"
                  className={s.input}
                  min={1000}
                  max={100000000}
                  step={10000}
                  disabled={!isOwner || busy}
                  value={budgetDraft}
                  onChange={e => setBudgetDraft(Number(e.target.value))}
                />
              </label>
              {error && <div role="alert" className={s.alert}>{error}</div>}
              {notice && <div role="status" className={s.callout}>{notice}</div>}
              <div className={s.controls}>
                <button type="submit" className={`${s.btn} ${s.btnPrimary}`} disabled={!isOwner || busy}>
                  {busy ? "กำลังบันทึก…" : "บันทึกนโยบาย Auto Index"}
                </button>
              </div>
            </form>
          )}

          {needsMfa && (
            <form className={s.previewBox} onSubmit={e => void submitMfa(e)}>
              <strong>ยืนยัน 2FA ก่อนปรับนโยบาย Auto Index</strong>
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
        </article>

        <article className={s.card}>
          <div className={s.cardHead}>
            <h2>ผลการรัน Cron ล่าสุด</h2>
            <span
              className={`${s.badge} ${
                !run
                  ? s.muted
                  : run.status === "succeeded"
                    ? s.ok
                    : run.status === "failed"
                      ? s.err
                      : s.warn
              }`}
            >
              {run ? CRON_STATUS_LABELS[run.status] || run.status : "ยังไม่พบรอบทำงาน"}
            </span>
          </div>
          {!run ? (
            <p className={s.note}>
              ยังไม่มีบันทึกการรัน Cron ในฐานข้อมูล (หรือยังไม่ได้รัน migration <code className={s.mono}>0003_console_cron_runs.sql</code>)
            </p>
          ) : (
            <>
              <dl className={s.kv}>
                <div className={s.kvRow}>
                  <dt>เริ่มรัน</dt>
                  <dd>{formatThaiDateTime(run.started_at)}</dd>
                </div>
                <div className={s.kvRow}>
                  <dt>ระยะเวลา</dt>
                  <dd className={s.mono}>{run.duration_ms !== null ? `${run.duration_ms} ms` : "ยังไม่ทราบ"}</dd>
                </div>
                <div className={s.kvRow}>
                  <dt>Outbox (สำเร็จ / ล้มเหลว / DLQ)</dt>
                  <dd className={s.mono}>
                    {run.outbox.processed} / {run.outbox.failed} / {run.outbox.dlq}
                  </dd>
                </div>
                <div className={s.kvRow}>
                  <dt>Reconcile (สแกน / อัปเดต / ลบ)</dt>
                  <dd className={s.mono}>
                    {run.reconcile.scanned} / {run.reconcile.indexed} / {run.reconcile.deleted}
                  </dd>
                </div>
                <div className={s.kvRow}>
                  <dt>Vector Promotion (ตรวจ / พร้อมค้น)</dt>
                  <dd className={s.mono}>
                    {run.vectors.checked} / {run.vectors.promoted}
                  </dd>
                </div>
                <div className={s.kvRow}>
                  <dt>Vector Embed Gate ในรอบนี้</dt>
                  <dd>{run.vector_embed_allowed ? "อนุญาต" : "ปิด (Catalog-only)"}</dd>
                </div>
              </dl>
              {hintKey && (
                <div className={`${s.callout} ${s.calloutWarn}`}>
                  <strong>รหัสสถานะ: {hintKey}</strong>
                  <div>{CRON_ERROR_HINTS[hintKey] || "ตรวจสอบสถานะ Worker และ bindings ที่เกี่ยวข้อง"}</div>
                </div>
              )}
            </>
          )}
        </article>
      </div>
    );
  }

  // Overview mode
  const catalogCounts = status.catalog.counts;
  const vectorCounts = status.vector.counts;
  const catalogZero = status.catalog.available && catalogCounts !== null && catalogCounts.total === 0;
  const acceptedOnly = vectorCounts !== null && vectorCounts.accepted > 0 && vectorCounts.ready === 0;
  const ptest = status.provider_test;

  return (
    <div className={s.grid}>
      <article className={s.card}>
        <div className={s.cardHead}>
          <h2>Document Catalog (คำหลัก / FTS)</h2>
          <span
            className={`${s.badge} ${
              !status.catalog.available
                ? s.err
                : catalogZero
                  ? s.warn
                  : status.catalog.complete === true
                    ? s.ok
                    : status.catalog.complete === false
                      ? s.warn
                      : s.muted
            }`}
          >
            {!status.catalog.available
              ? "ไม่พร้อมใช้งาน"
              : catalogZero
                ? "Catalog ว่าง (0 เอกสาร)"
                : status.catalog.complete === true
                  ? "COMPLETE"
                  : status.catalog.complete === false
                    ? "INCOMPLETE"
                    : "ยังไม่ทราบ"}
          </span>
        </div>
        {catalogZero && (
          <div className={`${s.callout} ${s.calloutWarn}`}>
            Catalog ยังไม่มีเอกสารใน D1 (0 รายการ) — ใช้คำสั่ง Scan missing catalog ในแท็บ Manual Index เพื่อเติม Catalog โดยไม่เรียกโมเดล
          </div>
        )}
        <dl className={s.kv}>
          <div className={s.kvRow}>
            <dt>เอกสารทั้งหมด (Active)</dt>
            <dd className={s.mono}>{catalogCounts ? catalogCounts.total : "ยังไม่ทราบ"}</dd>
          </div>
          <div className={s.kvRow}>
            <dt>Ready / Pending / Stale / Partial / Failed</dt>
            <dd className={s.mono}>
              {catalogCounts
                ? `${catalogCounts.ready} / ${catalogCounts.pending} / ${catalogCounts.stale} / ${catalogCounts.partial} / ${catalogCounts.failed}`
                : "ยังไม่ทราบ"}
            </dd>
          </div>
          <div className={s.kvRow}>
            <dt>Reconcile ล่าสุด</dt>
            <dd>{formatThaiDateTime(status.catalog.last_reconciled_at)}</dd>
          </div>
        </dl>
      </article>

      <article className={s.card}>
        <div className={s.cardHead}>
          <h2>Vector Index (Semantic / Hybrid)</h2>
          <span
            className={`${s.badge} ${
              !status.vector.enabled
                ? s.muted
                : vectorCounts && vectorCounts.ready > 0
                  ? s.ok
                  : s.warn
            }`}
          >
            {!status.vector.enabled
              ? "ยังไม่เปิดใช้"
              : vectorCounts && vectorCounts.ready > 0
                ? `พร้อมค้น ${vectorCounts.ready} รายการ`
                : acceptedOnly
                  ? "Accepted (ยังไม่ยืนยันการค้นพบ)"
                  : "ยังไม่มีเวกเตอร์พร้อมค้น"}
          </span>
        </div>
        {acceptedOnly && (
          <div className={`${s.callout} ${s.calloutWarn}`}>
            สถานะ <strong>Accepted</strong> หมายถึง Vectorize รับคำขออัปโหลดแล้ว แต่ยังต้องรอการยืนยัน query visibility จึงจะเปลี่ยนเป็น <strong>Ready</strong>
          </div>
        )}
        <dl className={s.kv}>
          <div className={s.kvRow}>
            <dt>WIKI_VECTORIZE Binding</dt>
            <dd>{status.bindings_status.wiki_vectorize ? "ผูกแล้ว" : "ยังไม่ผูก"}</dd>
          </div>
          <div className={s.kvRow}>
            <dt>Active Generation</dt>
            <dd className={s.mono}>{status.vector.active_generation || "ยังไม่มี"}</dd>
          </div>
          <div className={s.kvRow}>
            <dt>None / Pending / Accepted / Ready / Failed</dt>
            <dd className={s.mono}>
              {vectorCounts
                ? `${vectorCounts.none} / ${vectorCounts.pending} / ${vectorCounts.accepted} / ${vectorCounts.ready} / ${vectorCounts.failed}`
                : "ยังไม่ทราบ"}
            </dd>
          </div>
        </dl>
      </article>

      <article className={s.card}>
        <div className={s.cardHead}>
          <h2>Embedding Provider</h2>
          <span
            className={`${s.badge} ${
              !status.provider.configured
                ? s.muted
                : ptest?.status === "passed"
                  ? s.ok
                  : ptest?.status === "failed"
                    ? s.err
                    : status.provider.enabled
                      ? s.ok
                      : s.warn
            }`}
          >
            {!status.provider.configured
              ? "ยังไม่ตั้งค่า"
              : ptest?.status === "passed"
                ? `ทดสอบผ่าน (${ptest.latency_ms ?? 0} ms)`
                : ptest?.status === "failed"
                  ? `ทดสอบไม่ผ่าน (${ptest.error_code || "error"})`
                  : status.provider.enabled
                    ? "ตั้งค่าแล้ว"
                    : "ปิดใช้งาน"}
          </span>
        </div>
        <dl className={s.kv}>
          <div className={s.kvRow}>
            <dt>ผู้ให้บริการ / โมเดล</dt>
            <dd className={s.mono}>
              {status.provider.configured
                ? `${status.provider.provider} · ${status.provider.model_id}`
                : "ยังไม่ตั้งค่า"}
            </dd>
          </div>
          <div className={s.kvRow}>
            <dt>มิติ / Generation</dt>
            <dd className={s.mono}>
              {status.provider.configured
                ? `${status.provider.dimensions}d · ${status.provider.generation}`
                : "—"}
            </dd>
          </div>
          <div className={s.kvRow}>
            <dt>Synthetic Test ล่าสุด</dt>
            <dd>
              {ptest?.tested_at
                ? `${formatThaiDateTime(ptest.tested_at)} · ${ptest.status === "passed" ? `ผ่าน (${ptest.latency_ms ?? 0} ms)` : `ล้มเหลว (${ptest.error_code || "error"})`}`
                : "ยังไม่ทราบ"}
            </dd>
          </div>
        </dl>
        {onOpenEmbeddingTab && (
          <div>
            <button type="button" className={s.btn} onClick={onOpenEmbeddingTab}>
              ไปที่แท็บโมเดล Embedding เพื่อทดสอบ
            </button>
          </div>
        )}
      </article>

      <article className={s.card}>
        <div className={s.cardHead}>
          <h2>Worker Flags &amp; Outbox</h2>
          <span className={`${s.badge} ${status.outbox && status.outbox.dlq > 0 ? s.err : s.muted}`}>
            {status.outbox ? `Pending ${status.outbox.pending} · DLQ ${status.outbox.dlq}` : "ไม่พร้อมใช้งาน"}
          </span>
        </div>
        <dl className={s.kv}>
          <div className={s.kvRow}>
            <dt>SEARCH_CATALOG / AUTO_INDEX / SEARCH_VECTOR</dt>
            <dd className={s.mono}>
              {`${status.flags.SEARCH_CATALOG ? "ON" : "OFF"} / ${status.flags.AUTO_INDEX ? "ON" : "OFF"} / ${status.flags.SEARCH_VECTOR ? "ON" : "OFF"}`}
            </dd>
          </div>
          <div className={s.kvRow}>
            <dt>Outbox Pending / Processing / Failed / DLQ</dt>
            <dd className={s.mono}>
              {status.outbox
                ? `${status.outbox.pending} / ${status.outbox.processing} / ${status.outbox.failed} / ${status.outbox.dlq}`
                : "ยังไม่ทราบ"}
            </dd>
          </div>
          <div className={s.kvRow}>
            <dt>รายการค้างเก่าสุด</dt>
            <dd>{formatThaiDateTime(status.outbox?.oldest_pending_at)}</dd>
          </div>
        </dl>
      </article>
    </div>
  );
}
