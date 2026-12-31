"use client";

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
}

export default function IndexStatusPanel({
  mode,
  status,
  loading = false,
  onOpenEmbeddingTab,
}: IndexStatusPanelProps) {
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
          <div className={s.callout}>
            การเปลี่ยนแปลง Worker flags หรือ Cloudflare bindings ต้องทำผ่าน{" "}
            <code className={s.mono}>wrangler.jsonc</code> หรือ Cloudflare Dashboard เท่านั้น — แม้โมเดล Embedding ล่ม การค้นหาคำหลัก (Catalog/FTS) ยังทำงานได้ตามปกติ
          </div>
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
            Catalog ยังไม่มีเอกสารใน D1 (0 รายการ) — รอ Cron รอบถัดไป หรือใช้คำสั่ง Scan missing catalog เมื่อเปิดใช้งาน Wave B (T3)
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
                : status.provider.enabled
                  ? s.ok
                  : s.warn
            }`}
          >
            {!status.provider.configured
              ? "ยังไม่ตั้งค่า"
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
              {status.provider_test?.tested_at
                ? formatThaiDateTime(status.provider_test.tested_at)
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
