/** Current server inventory snapshots. Chart exploration never changes inventory or the complete facts. */
import { useState } from "react";
import type { RentalAssetStatus, RentalWorkspaceUtilization } from "@rental-os/rental-core";
import { AnimatedNumber, Button, Segmented } from "@rental-os/platform-admin/ui";
import { useLocale } from "@rental-os/platform-admin/locale";
import { SplitBar } from "./split-bar/SplitBar";
import { retainedHiddenSegments } from "./chartVisibility";
import styles from "./OperationalCharts.module.css";

const assetLabels: Record<RentalAssetStatus, string> = {
  available: "可用", reserved: "已预占", rented: "在租", inspection: "检查中", maintenance: "维护中", disabled: "已停用",
};
/* Restrained cohesive palette: emerald available, brand accent rented, soft accent reserved, muted amber maintenance, neutral slate disabled */
const assetColors: Record<RentalAssetStatus, string> = {
  available: "var(--rental-status-success-ink)",
  rented: "var(--accent)",
  reserved: "color-mix(in oklab, var(--accent) 52%, var(--foreground))",
  inspection: "var(--rental-status-warning-ink)",
  maintenance: "color-mix(in oklab, var(--rental-status-warning-ink) 72%, var(--text-muted))",
  disabled: "var(--text-muted)",
};

export function InventoryOverview({ utilization, compact = false }: { utilization: RentalWorkspaceUtilization; compact?: boolean }) {
  const { t, locale } = useLocale();
  const assets = utilization.serializedAssets, stock = utilization.quantityStock;
  const [choice, setChoice] = useState<string>();
  const [hiddenAssets, setHiddenAssets] = useState<readonly string[]>([]);
  const [hiddenStock, setHiddenStock] = useState<readonly string[]>([]);
  const mode = choice ?? (assets.totalCount > 0 ? "assets" : stock.onHandTotal > 0 ? "stock" : "assets");
  const serialized = mode === "assets";
  const segments = serialized
    ? assets.statusBreakdown.filter(row => row.count > 0).map(row => ({ id: row.status, label: t(assetLabels[row.status]), value: row.count, color: assetColors[row.status] }))
    : [
      { id: "available", label: t("可用"), value: stock.availableTotal, color: "var(--rental-status-success-ink)" },
      { id: "reserved", label: t("已预占"), value: stock.reservedTotal, color: "var(--accent)" },
      { id: "maintenance", label: t("维护/清洁"), value: stock.maintenanceTotal, color: "var(--rental-status-warning-ink)" },
    ].filter(row => row.value > 0);
  const hidden = retainedHiddenSegments(segments, serialized ? hiddenAssets : hiddenStock);
  const updateHidden = serialized ? setHiddenAssets : setHiddenStock;
  const facts: { label: string; value: number | string }[] = serialized ? [
    { label: t("可租独立资产"), value: assets.statusBreakdown.find(row => row.status === "available")?.count ?? 0 },
    { label: t("在租资产数"), value: assets.rentedCount },
    { label: t("可运营资产数"), value: assets.operableCount },
    { label: t("在租占比"), value: `${(assets.rentedRatio * 100).toFixed(1)}%` },
  ] : [
    { label: t("可租余量"), value: stock.availableTotal },
    { label: t("已预占"), value: stock.reservedTotal },
    { label: t("维护/清洁"), value: stock.maintenanceTotal },
    { label: t("在手"), value: stock.onHandTotal },
  ];
  const snapshotTime = new Date(serialized ? assets.snapshotAt : stock.snapshotAt).toLocaleString(locale, { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  return <div className={styles.inventory}>
    <div className={styles.inventoryTop}>
      <Segmented size="small" aria-label={t("库存视图")} value={mode} onChange={value => setChoice(String(value))} options={[
        { value: "assets", label: t("序列化资产") }, { value: "stock", label: t("数量库存") },
      ]} />
      <span className={styles.snapshotTime}>{t("当前快照")} · {snapshotTime}</span>
    </div>
    {segments.length ? <SplitBar key={mode} segments={segments} locale={locale} title={t(serialized ? "资产状态分布" : "库存数量分布")}
      totalLabel={t("图中合计")} hidden={hidden} onHiddenChange={updateHidden} />
      : <div className={styles.compactEmpty}>{t(serialized ? "当前经营空间尚无序列化资产" : "当前经营空间尚无数量库存")}</div>}
    {hidden.length > 0 && <div className={styles.chartFilter}><span>{t("图例筛选仅影响图中占比")}</span><Button size="small" type="text" onClick={() => updateHidden([])}>{t("显示全部分类")}</Button></div>}
    <dl className={`${styles.snapshotFacts} ${compact ? styles.twoCol : ""}`}>{facts.map(item => <div key={item.label}>
      <dt>{item.label}</dt>
      <dd>{typeof item.value === "number" ? <AnimatedNumber value={item.value} /> : item.value}</dd>
    </div>)}</dl>
    {!serialized && stock.reservedTotal + stock.maintenanceTotal > stock.onHandTotal && <p className={styles.warning}>{t("已预占")} + {t("维护/清洁")} &gt; {t("在手")}</p>}
  </div>;
}
