/** Inline exploration of report facts, built from the existing UIArc controls and number motion. */
import { useId, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import { ChevronDown, PackageCheck, ReceiptText, ShoppingBag, Wallet, X } from "lucide-react";
import { formatRentalMoney, type RentalWorkspaceOperationReport } from "@rental-os/rental-core";
import { AnimatedNumber, Button } from "@rental-os/platform-admin/ui";
import { AnimatedCountText } from "@rental-os/platform-admin/ui";
import { ContentTransition } from "@rental-os/platform-admin/ui";
import { useLocale } from "@rental-os/platform-admin/locale";
import { motionTokens } from "@rental-os/platform-admin/motion";
import { usePrefersReducedMotion } from "@rental-os/platform-admin/motion";
import { overviewOrderFacts } from "./workbenchPresentation";
import styles from "./WorkbenchOverview.module.css";

type MetricId = "orders" | "receivable" | "revenue" | "inventory";
type Metric = {
  id: MetricId;
  label: string;
  value: number | string;
  detail: string;
  icon: ReactNode;
  alertNote?: string;
  subRight?: string;
  progress?: number;
};

export function WorkbenchMetrics({ data, periodLabel, orders, assets, busy, onOpen }: {
  data: RentalWorkspaceOperationReport; periodLabel: string; orders: boolean; assets: boolean; busy: boolean;
  onOpen: (target: "orders" | "report" | "assets") => void;
}) {
  const { t } = useLocale();
  const id = useId();
  const [selected, setSelected] = useState<MetricId>();
  const triggers = useRef(new Map<string, HTMLButtonElement>());
  const money = (value: number) => formatRentalMoney(value, data.currency);
  const facts = overviewOrderFacts(data);
  const totalAvailable = facts.availableAssets + data.utilization.quantityStock.availableTotal;
  const totalOperable = data.utilization.serializedAssets.operableCount + data.utilization.quantityStock.onHandTotal;
  const occupancyRatio = totalOperable > 0
    ? Math.max(0, Math.min(1, (totalOperable - totalAvailable) / totalOperable))
    : 0;
  const items: Metric[] = [
    ...(orders ? [
      {
        id: "orders" as const,
        label: t("期间订单"),
        value: data.orderCount,
        detail: `${periodLabel} · ${t("非草稿")}`,
        icon: <ShoppingBag size={14} />,
        alertNote: data.exceptionOrderCount > 0 ? `${t("异常订单")} ${data.exceptionOrderCount}` : undefined,
        subRight: data.exceptionOrderCount === 0 && facts.active > 0 ? `${t("履约中")} ${facts.active}` : undefined,
      },
      {
        id: "receivable" as const,
        label: t("应收金额"),
        value: money(data.receivableTotal),
        detail: data.taxTotal > 0 ? `${t("其中税额")} ${money(data.taxTotal)}` : t("调账后应收"),
        icon: <ReceiptText size={14} />,
      },
      {
        id: "revenue" as const,
        label: t("租赁收入"),
        value: money(data.rentalRevenue),
        detail: data.discountTotal > 0 ? `${t("优惠金额")} ${money(data.discountTotal)}` : t("只含租金"),
        icon: <Wallet size={14} />,
      },
    ] : []),
    ...(assets ? [{
      id: "inventory" as const,
      label: t("可租库存"),
      value: totalAvailable,
      detail: totalOperable > 0
        ? `${t("在租占比")} ${(data.utilization.serializedAssets.rentedRatio * 100).toFixed(0)}%`
        : t("当前快照"),
      icon: <PackageCheck size={14} />,
      progress: totalOperable > 0 ? occupancyRatio : undefined,
      subRight: totalOperable > 0 ? `${totalAvailable} / ${totalOperable}` : undefined,
    }] : []),
  ];
  const metric = items.find(item => item.id === selected);
  const close = () => { setSelected(undefined); if (selected) triggers.current.get(selected)?.focus(); };

  return <section className={styles.metricPanel} aria-label={t("经营指标")} aria-busy={busy} onKeyDown={event => {
    if (event.key === "Escape" && selected) { event.preventDefault(); event.stopPropagation(); close(); }
  }}>
    <div className={styles.metricGrid}>
      {items.map(item => <Button key={item.id} type="text" className={`${styles.metricToggle} ${styles.wideControl}`}
        ref={node => { if (node) triggers.current.set(item.id, node); else triggers.current.delete(item.id); }}
        aria-label={t("{metric}：{value}，查看明细", { metric: item.label, value: item.value })}
        aria-expanded={selected === item.id} aria-controls={`${id}-detail`} data-selected={selected === item.id || undefined}
        onClick={() => setSelected(previous => previous === item.id ? undefined : item.id)}>
        <span className={styles.metricContent} data-copilot-record={`metric:${item.id}`} data-copilot-label={item.label}>
          <span className={styles.metricHeader}>
            <span className={styles.metricTitleGroup}>
              <span className={styles.metricIcon} aria-hidden="true">{item.icon}</span>
              <span className={styles.metricLabel}>{item.label}</span>
            </span>
            <ChevronDown size={14} className={styles.metricChevron} aria-hidden="true" />
          </span>
          <span className={styles.metricValue} data-copilot-field="amount">{typeof item.value === "number" ? <AnimatedNumber value={item.value} /> : <AnimatedCountText text={item.value} />}</span>
          {item.progress !== undefined && <span className={styles.metricProgressTrack} aria-hidden="true">
            <span className={styles.metricProgressFill} style={{ width: `${Math.round(item.progress * 100)}%` }} />
          </span>}
          <span className={styles.metricFooterRow}>
            <span className={styles.metricNote}>{item.detail}</span>
            {item.alertNote && <span className={styles.metricAlertText}>{item.alertNote}</span>}
            {!item.alertNote && item.subRight && <span className={styles.metricSubRight}>{item.subRight}</span>}
          </span>
        </span>
      </Button>)}
    </div>
    <AnimatePresence initial={false}>
      {metric && <MetricDetail key="detail" id={`${id}-detail`} metric={metric} data={data} onClose={close} onOpen={onOpen} busy={busy} />}
    </AnimatePresence>
  </section>;
}

function MetricDetail({ id, metric, data, onClose, onOpen, busy }: {
  id: string; metric: Metric; data: RentalWorkspaceOperationReport; onClose: () => void;
  onOpen: (target: "orders" | "report" | "assets") => void; busy: boolean;
}) {
  const { t } = useLocale();
  const reduced = usePrefersReducedMotion();
  const present = useIsPresent();
  const money = (value: number) => formatRentalMoney(value, data.currency);
  const facts = overviewOrderFacts(data);
  const rows = metric.id === "orders" ? [
    { label: t("履约中"), value: facts.active }, { label: t("已关闭"), value: facts.completed },
    { label: t("异常订单"), value: data.exceptionOrderCount }, { label: t("平均租期"), value: `${data.utilization.orderOccupancy.averageHours} ${t("小时")}` },
  ] : metric.id === "receivable" ? [
    { label: t("不含税应收"), value: money(data.netOfTaxTotal) }, { label: t("价内税"), value: money(data.taxTotal) },
  ] : metric.id === "revenue" ? [
    { label: t("租赁收入"), value: money(data.rentalRevenue) }, { label: t("优惠金额"), value: money(data.discountTotal) },
    { label: t("异常费用"), value: money(data.exceptionFeeTotal) },
  ] : [
    { label: t("可租独立资产"), value: facts.availableAssets }, { label: t("数量库存可租余量"), value: data.utilization.quantityStock.availableTotal },
  ];
  const descriptions: Record<MetricId, string> = {
    orders: "订单按起租时间归入所选期间。异常订单指产生过异常费用的订单。",
    receivable: "价内税已包含在应收中；应收金额不代表实际到账。",
    revenue: "租赁收入仅含租金；优惠与异常费用分别列示，不在此相加。",
    inventory: "独立资产与数量库存的当前可租量，库存快照不随报表日期变化。",
  };
  const target = metric.id === "orders" ? "orders" : metric.id === "inventory" ? "assets" : "report";
  return <motion.div id={id} role="region" aria-label={t("{metric}明细", { metric: metric.label })} inert={!present || undefined}
    className={styles.metricDetail} initial={{ height: reduced ? "auto" : 0, opacity: reduced ? 1 : 0 }}
    animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }}
    transition={reduced ? { duration: 0 } : motionTokens.spring.smooth}>
    <ContentTransition value={metric.id}>
      <div className={styles.metricDetailInner}>
        <div className={styles.detailHeading}><h2>{t("{metric}明细", { metric: metric.label })}</h2><Button type="text" size="small" icon={<X size={16} />} onClick={onClose} aria-label={t("收起指标明细")} /></div>
        <dl className={styles.detailFacts}>{rows.map(row => <div key={row.label}><dt>{row.label}</dt><dd>{typeof row.value === "number" ? <AnimatedNumber value={row.value} /> : row.value}</dd></div>)}</dl>
        <div className={styles.detailFooter}><p>{t(descriptions[metric.id])}</p><Button size="small" disabled={busy} onClick={() => onOpen(target)}>{t(target === "orders" ? "查看订单" : target === "assets" ? "资产与库存" : "经营报表")}</Button></div>
      </div>
    </ContentTransition>
  </motion.div>;
}
