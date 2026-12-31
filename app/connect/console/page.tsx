"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import Icon from "@/components/Icon";
import AdminConsoleShell from "@/components/connect/AdminConsoleShell";
import {
  CRON_ERROR_HINTS,
  CRON_STATUS_LABELS,
  formatThaiDateTime,
  type ConsoleStatus,
} from "@/components/connect/console-types";
import s from "./console.module.css";

function OverviewBody() {
  const [status, setStatus] = useState<ConsoleStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    void fetch("/api/admin/console/status", {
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
        const data = (await res.json()) as ConsoleStatus;
        if (controller.signal.aborted) return;
        setStatus(data);
      })
      .catch(err => {
        if (!controller.signal.aborted) {
          const code = err instanceof Error ? err.message : "network_error";
          setError(`โหลดสถานะระบบไม่สำเร็จ (${code}) — กดรีเฟรชเพื่อลองใหม่`);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [reloadTick]);

  const catalogBadge = !status
    ? { cls: s.badgeMuted, text: "ยังไม่ทราบ" }
    : !status.catalog.available
      ? { cls: s.badgeErr, text: "ไม่พร้อมใช้งาน" }
      : status.catalog.counts && status.catalog.counts.total === 0
        ? { cls: s.badgeWarn, text: "ว่าง (0 เอกสาร)" }
        : status.catalog.complete === true
          ? { cls: s.badgeOk, text: "COMPLETE" }
          : status.catalog.complete === false
            ? { cls: s.badgeWarn, text: "INCOMPLETE" }
            : { cls: s.badgeMuted, text: "ยังไม่ทราบ" };

  const vectorBadge = !status
    ? { cls: s.badgeMuted, text: "ยังไม่ทราบ" }
    : !status.vector.enabled
      ? { cls: s.badgeMuted, text: "ยังไม่เปิดใช้" }
      : status.vector.counts && status.vector.counts.ready > 0
        ? { cls: s.badgeOk, text: `พร้อมค้น ${status.vector.counts.ready}` }
        : status.vector.counts && status.vector.counts.accepted > 0
          ? { cls: s.badgeWarn, text: `รอเผยแพร่ ${status.vector.counts.accepted}` }
          : { cls: s.badgeWarn, text: "ยังไม่มีเวกเตอร์พร้อมค้น" };

  const providerBadge = !status
    ? { cls: s.badgeMuted, text: "ยังไม่ทราบ" }
    : !status.provider.configured
      ? { cls: s.badgeMuted, text: "ยังไม่ตั้งค่า" }
      : status.provider.enabled
        ? { cls: s.badgeOk, text: "ตั้งค่าแล้ว (ยังไม่ทดสอบล่าสุด)" }
        : { cls: s.badgeWarn, text: "ตั้งค่าแล้ว (ปิดใช้งาน)" };

  const cronRun = status?.cron_last_run ?? null;
  const cronBadge = !cronRun
    ? { cls: s.badgeMuted, text: "ยังไม่พบรอบทำงาน" }
    : cronRun.status === "succeeded"
      ? { cls: s.badgeOk, text: CRON_STATUS_LABELS[cronRun.status] }
      : cronRun.status === "partial" || cronRun.status === "skipped"
        ? { cls: s.badgeWarn, text: CRON_STATUS_LABELS[cronRun.status] }
        : cronRun.status === "failed"
          ? { cls: s.badgeErr, text: CRON_STATUS_LABELS[cronRun.status] }
          : { cls: s.badgeMuted, text: CRON_STATUS_LABELS[cronRun.status] || cronRun.status };

  return (
    <section aria-labelledby="overview-title">
      <div className={s.header}>
        <div>
          <h1 id="overview-title">ภาพรวมระบบ SARN</h1>
          <p className={s.subtitle}>
            สถานะการทำงานจริงจาก Worker และฐานข้อมูล (อ่านอย่างเดียว — ไม่มีการสร้างงานอัตโนมัติเมื่อเปิดหน้านี้)
          </p>
        </div>
        <div className={s.metaBar}>
          <span>ตรวจล่าสุด: {formatThaiDateTime(status?.checked_at)}</span>
          <button
            type="button"
            className={s.refreshBtn}
            disabled={loading}
            onClick={() => setReloadTick(t => t + 1)}
          >
            <Icon name="refresh" size={14} />
            <span>{loading ? "กำลังตรวจ…" : "รีเฟรชสถานะ"}</span>
          </button>
        </div>
      </div>

      {error && <div role="alert" className={s.alert}>{error}</div>}

      <div className={s.grid}>
        <article className={s.card}>
          <div className={s.cardHead}>
            <h2 className={s.cardTitle}><Icon name="book" size={16} /> Document Catalog</h2>
            <span className={`${s.badge} ${catalogBadge.cls}`}>{catalogBadge.text}</span>
          </div>
          <div className={s.metricRow}>
            <span className={s.bigNum}>
              {status?.catalog.counts ? status.catalog.counts.total : "—"}
            </span>
            <span className={s.note}>เอกสารที่ใช้งานอยู่ (shared active)</span>
          </div>
          <dl className={s.detailList}>
            <div className={s.detailItem}>
              <dt>Ready / Pending / Stale / Failed</dt>
              <dd className={s.mono}>
                {status?.catalog.counts
                  ? `${status.catalog.counts.ready} / ${status.catalog.counts.pending} / ${status.catalog.counts.stale} / ${status.catalog.counts.failed}`
                  : "ยังไม่ทราบ"}
              </dd>
            </div>
            <div className={s.detailItem}>
              <dt>Reconcile ล่าสุด</dt>
              <dd>{formatThaiDateTime(status?.catalog.last_reconciled_at)}</dd>
            </div>
          </dl>
        </article>

        <article className={s.card}>
          <div className={s.cardHead}>
            <h2 className={s.cardTitle}><Icon name="search" size={16} /> Vector Index</h2>
            <span className={`${s.badge} ${vectorBadge.cls}`}>{vectorBadge.text}</span>
          </div>
          <div className={s.metricRow}>
            <span className={s.bigNum}>
              {status?.vector.counts ? status.vector.counts.ready : "—"}
            </span>
            <span className={s.note}>เอกสารที่มีเวกเตอร์พร้อมค้น (verified ready)</span>
          </div>
          <dl className={s.detailList}>
            <div className={s.detailItem}>
              <dt>None / Pending / Accepted / Failed</dt>
              <dd className={s.mono}>
                {status?.vector.counts
                  ? `${status.vector.counts.none} / ${status.vector.counts.pending} / ${status.vector.counts.accepted} / ${status.vector.counts.failed}`
                  : "ยังไม่ทราบ"}
              </dd>
            </div>
            <div className={s.detailItem}>
              <dt>Active Generation</dt>
              <dd className={s.mono}>{status?.vector.active_generation || "ยังไม่มี"}</dd>
            </div>
          </dl>
        </article>

        <article className={s.card}>
          <div className={s.cardHead}>
            <h2 className={s.cardTitle}><Icon name="clock" size={16} /> Last Cron &amp; Outbox</h2>
            <span className={`${s.badge} ${cronBadge.cls}`}>{cronBadge.text}</span>
          </div>
          <dl className={s.detailList}>
            <div className={s.detailItem}>
              <dt>รอบ Cron ล่าสุด</dt>
              <dd>{formatThaiDateTime(cronRun?.started_at)}</dd>
            </div>
            <div className={s.detailItem}>
              <dt>Outbox ค้างอยู่ (Pending / DLQ)</dt>
              <dd className={s.mono}>
                {status?.outbox ? `${status.outbox.pending} / ${status.outbox.dlq}` : "ยังไม่ทราบ"}
              </dd>
            </div>
            <div className={s.detailItem}>
              <dt>Auto Vector Embed Gate</dt>
              <dd>{cronRun ? (cronRun.vector_embed_allowed ? "เปิดอนุญาต" : "ปิด (Catalog-only)") : "ยังไม่ทราบ"}</dd>
            </div>
          </dl>
          {(cronRun?.error_code || cronRun?.skip_reason) && (
            <p className={s.note}>
              {CRON_ERROR_HINTS[cronRun.error_code || cronRun.skip_reason || ""] ||
                `รหัสสถานะ: ${cronRun.error_code || cronRun.skip_reason}`}
            </p>
          )}
        </article>

        <article className={s.card}>
          <div className={s.cardHead}>
            <h2 className={s.cardTitle}><Icon name="cloud" size={16} /> Embedding Provider</h2>
            <span className={`${s.badge} ${providerBadge.cls}`}>{providerBadge.text}</span>
          </div>
          <dl className={s.detailList}>
            <div className={s.detailItem}>
              <dt>ผู้ให้บริการ / โมเดล</dt>
              <dd className={s.mono}>
                {status?.provider.configured
                  ? `${status.provider.provider} · ${status.provider.model_id}`
                  : "ยังไม่ตั้งค่า"}
              </dd>
            </div>
            <div className={s.detailItem}>
              <dt>มิติ / Vectorize Binding</dt>
              <dd className={s.mono}>
                {status?.provider.configured ? `${status.provider.dimensions}d` : "—"} ·{" "}
                {status ? (status.bindings_status.wiki_vectorize ? "ผูกแล้ว" : "ยังไม่ผูก") : "ยังไม่ทราบ"}
              </dd>
            </div>
            <div className={s.detailItem}>
              <dt>Synthetic Test ล่าสุด</dt>
              <dd>{status?.provider_test?.tested_at ? formatThaiDateTime(status.provider_test.tested_at) : "ยังไม่ทราบ (ทดสอบได้ที่แท็บ Embedding)"}</dd>
            </div>
          </dl>
        </article>
      </div>

      <div className={s.actionsCard}>
        <p className={s.note}>เลือกส่วนงานเพื่อตรวจสอบรายละเอียดเพิ่มเติมหรือจัดการสิทธิ์ Agent</p>
        <div className={s.actionsRow}>
          <Link href="/connect/index/" className="btn btnPrimary btnSm">
            ตรวจสอบ Search &amp; Index
          </Link>
          <Link href="/connect/index/?tab=jobs" className="btn btnGhost btnSm">
            ดูรายการงาน (Jobs)
          </Link>
          <Link href="/connect/keys/" className="btn btnGhost btnSm">
            จัดการ Agents &amp; Keys
          </Link>
        </div>
      </div>
    </section>
  );
}

export default function ConsoleOverviewPage() {
  return (
    <AdminConsoleShell
      activeSection="overview"
      pageTitle="ภาพรวมระบบ"
      nextPath="/connect/console/"
    >
      <OverviewBody />
    </AdminConsoleShell>
  );
}
