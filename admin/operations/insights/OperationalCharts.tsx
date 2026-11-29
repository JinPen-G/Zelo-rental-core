/** Presentation of existing report facts. No forecasting, permission decisions or monetary recalculation. */
import type { ReactNode } from "react";
import { Info } from "lucide-react";
import { AnimatedNumber, DonutChart, InfoPopover, Segmented, type DonutChartDatum } from "@rental-os/platform-admin/ui";
import { AnimatedCountText } from "@rental-os/platform-admin/ui";
import { useLocale } from "@rental-os/platform-admin/locale";
import { ADMIN_INSIGHT_METRICS } from "@rental-os/platform-admin/ui";
import styles from "./OperationalCharts.module.css";

export type InsightTone = "accent" | "blue" | "emerald" | "violet" | "amber" | "rose" | "neutral";

export function InsightPanel({ title, description, icon, badge, info, actions, children, className = "" }: {
  title: string;
  description?: ReactNode;
  icon?: ReactNode;
  tone?: InsightTone;
  badge?: ReactNode;
  info?: { title: string; content: ReactNode };
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return <section className={`${styles.panel} ${className}`}>
    <header className={styles.heading}>
      <div className={styles.headingLead}>
        <div className={styles.headingCopy}>
          <div className={styles.headingTitleRow}>
            {icon && <span className={styles.panelIcon} aria-hidden="true">{icon}</span>}
            <h2>{title}</h2>
            {badge}
            {info && <InfoPopover title={info.title} content={info.content}>
              <button type="button" className={styles.infoTrigger} aria-label={info.title}>
                <Info size={13} aria-hidden="true" />
              </button>
            </InfoPopover>}
          </div>
          {description && <p>{description}</p>}
        </div>
      </div>
      {actions && <div className={styles.headingActions}>{actions}</div>}
    </header>
    <div className={styles.body}>{children}</div>
  </section>;
}

export interface MetricBandItem {
  label: string;
  value: number | string;
  detail: ReactNode;
  icon?: ReactNode;
  tone?: InsightTone;
  badge?: ReactNode;
  progress?: number;
}

export function MetricBand({ items }: { items: MetricBandItem[] }) {
  return <dl className={styles.metrics}>{items.map(item => <div key={item.label} className={styles.metricCell} data-copilot-record={`metric:${item.label}`} data-copilot-label={item.label}>
    <div className={styles.metricTop}>
      <dt>
        {item.icon && <span className={styles.metricIcon} aria-hidden="true">{item.icon}</span>}
        <span>{item.label}</span>
      </dt>
      {item.badge}
    </div>
    <dd data-copilot-field="amount">{typeof item.value === "number" ? <AnimatedNumber value={item.value} /> : <AnimatedCountText text={item.value} />}</dd>
    {item.progress !== undefined && <div className={styles.metricBarTrack} aria-hidden="true">
      <span className={styles.metricBarFill} style={{ width: `${Math.max(0, Math.min(100, item.progress * 100))}%` }} />
    </div>}
    <div className={styles.metricMeta}>
      <span className={styles.metricDetail}>{item.detail}</span>
    </div>
  </div>)}</dl>;
}

export function DistributionChart({ title, rows, unit, format, size = ADMIN_INSIGHT_METRICS.donutSize, thickness = ADMIN_INSIGHT_METRICS.donutThickness }: {
  title: string; rows: DonutChartDatum[]; unit?: string; format?: (value: number) => string; size?: number; thickness?: number;
}) {
  const { t, locale } = useLocale();
  return <div className={styles.distribution}><DonutChart data={rows} label={title} totalLabel={t("合计")} unit={unit} size={size}
    thickness={thickness} legendAction="select" otherLabel={t("其他")}
    groupBelow={0} maxSegments={rows.length + 1}
    emptyLabel={t("暂无数据")} formatValue={format ?? (value => new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(value))} /></div>;
}

export function RankedFacts({ rows, empty, format = String }: {
  rows: { id: string; label: ReactNode; value: number; note?: ReactNode; active?: boolean; onOpen?: () => void }[];
  empty: string;
  format?: (value: number) => string;
  tone?: InsightTone;
}) {
  const max = Math.max(0, ...rows.map(row => Math.max(0, row.value)));
  if (!rows.length) {
    return <div className={styles.compactEmpty} role="status">{empty}</div>;
  }
  return <ol className={styles.ranking}>{rows.map((row, index) => {
    const ratio = max > 0 ? Math.max(0, row.value) / max : 0;
    const widthPct = row.value > 0 ? Math.max(5, ratio * 100) : 0;
    return <li key={row.id} className={styles.rankItem} data-active={row.active || undefined}>
      <span className={styles.rankBadge}>{String(index + 1).padStart(2, "0")}</span>
      <div className={styles.rankBody}>
        <div className={styles.rankTitle}>
          <div className={styles.rankLabelWrap}>
            {row.onOpen ? <button type="button" onClick={row.onOpen}>{row.label}</button> : <span>{row.label}</span>}
            {row.note && <span className={styles.rankNote}>{row.note}</span>}
          </div>
          <strong>{format(row.value)}</strong>
        </div>
        <div className={styles.rankProgressTrack} aria-hidden="true">
          <span className={styles.rankProgressFill} data-rank={Math.min(index, 4)} style={{ width: `${widthPct}%` }} />
        </div>
      </div>
    </li>;
  })}</ol>;
}

export function ViewChoice({ value, onChange, options }: { value: string; onChange: (value: string) => void; options: { value: string; label: string }[] }) {
  return <Segmented size="small" value={value} onChange={value => onChange(String(value))} options={options} />;
}
