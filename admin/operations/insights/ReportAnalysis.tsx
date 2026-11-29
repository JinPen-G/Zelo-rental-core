/** Rich read-only analysis of the approved report response. Details/export retain their existing contracts. */
import { useState } from "react";
import { PackageCheck, PieChart, ReceiptText, ShieldAlert } from "lucide-react";
import type { RentalWorkspaceOperationReport } from "@rental-os/rental-core";
import { formatRentalMoney } from "@rental-os/rental-core";
import { Button } from "@rental-os/platform-admin/ui";
import { useLocale } from "@rental-os/platform-admin/locale";
import { orderStatusChartColor } from "../../orders/orderStatusSemantics";
import { ContributionExplorer } from "./ContributionExplorer";
import { InventoryOverview } from "./InventoryOverview";
import { DistributionChart, InsightPanel } from "./OperationalCharts";
import { SplitBar } from "./split-bar/SplitBar";
import { retainedHiddenSegments } from "./chartVisibility";
import styles from "./OperationalCharts.module.css";

const statusLabels: Record<string, string> = { draft: "草稿", reserved: "已预订", pickup_overdue: "待确认爽约", ready_for_pickup: "待领取", renting: "在租", return_inspection: "归还检查", settling: "待结算", completed: "已关闭", cancelled: "已取消", no_show: "已爽约" };
const feeLabels: Record<string, string> = { overdue: "逾期费用", damage: "损坏费用", cancellation: "取消费用" };
/* Restrained monochrome-to-warm hierarchy for exception SplitBar */
const feeSegmentColors: Record<string, string> = {
  overdue: "var(--accent)",
  damage: "var(--rental-status-warning-ink)",
  cancellation: "var(--text-muted)",
};

export function ReportAnalysis({ data, onDetails }: { data: RentalWorkspaceOperationReport; onDetails: (dimension?: "customers" | "locations") => void }) {
  const { t, locale } = useLocale();
  const [feeSelection, setHiddenFees] = useState<readonly string[]>([]);
  const money = (value: number) => formatRentalMoney(value, data.currency);
  const fees = data.exceptionFeeBreakdown.filter(row => row.amount > 0).map(row => ({
    id: row.type,
    label: t(feeLabels[row.type] ?? row.type),
    value: row.amount,
    color: feeSegmentColors[row.type],
  }));
  const hiddenFees = retainedHiddenSegments(fees, feeSelection);
  const positiveNet = Math.max(0, data.netOfTaxTotal);
  const positiveTax = Math.max(0, data.taxTotal);
  const compositionTotal = positiveNet + positiveTax;
  const taxSharePct = compositionTotal > 0 ? ((positiveTax / compositionTotal) * 100).toFixed(1) : null;
  const hasException = data.exceptionFeeTotal > 0 || data.exceptionOrderCount > 0;
  const statusRows = data.statusBreakdown.filter(row => row.count > 0);

  return <div className={styles.page}>
    <div className={styles.analysisTopGrid}>
      <ContributionExplorer data={data} onDetails={onDetails} />

      <InsightPanel title={t("营收与应收构成")} description={t("调账后应收与价内税拆分")}
        icon={<ReceiptText size={14} />}
        info={{ title: t("价内税说明"), content: t("价内税已包含在应收中；应收金额不代表实际到账。") }}>
        <div className={styles.ledgerHeader}>
          <span>{t("调账后应收")}</span>
          <strong>{money(data.receivableTotal)}</strong>
        </div>
        <div className={styles.compositionBar} aria-hidden="true">
          {compositionTotal > 0 ? <>
            <span data-part="net" style={{ width: `${(positiveNet / compositionTotal) * 100}%` }} />
            {positiveTax > 0 && <span data-part="tax" style={{ width: `${(positiveTax / compositionTotal) * 100}%` }} />}
          </> : null}
        </div>
        <dl className={styles.ledgerRows}>
          <div>
            <dt>{t("租赁收入")}</dt>
            <dd>{money(data.rentalRevenue)}</dd>
          </div>
          <div>
            <dt>{t("优惠金额")}</dt>
            <dd data-muted={data.discountTotal > 0 || undefined}>{data.discountTotal > 0 ? `-${money(data.discountTotal)}` : money(0)}</dd>
          </div>
          <div>
            <dt>{t("异常费用")}</dt>
            <dd>{data.exceptionFeeTotal > 0 ? `+${money(data.exceptionFeeTotal)}` : money(0)}</dd>
          </div>
          <div className={styles.ledgerDividerRow}>
            <dt>{t("不含税应收")}</dt>
            <dd>{money(data.netOfTaxTotal)}</dd>
          </div>
          <div>
            <dt>
              {t("其中税额")}
              {taxSharePct && Number(taxSharePct) > 0 && <span className={styles.ledgerTaxTag}>({taxSharePct}%)</span>}
            </dt>
            <dd>{money(data.taxTotal)}</dd>
          </div>
        </dl>
      </InsightPanel>
    </div>

    <div className={styles.analysisBottomGrid}>
      <InsightPanel title={t("订单状态分布")} description={t("当前筛选范围的全部订单，不受分页影响")}
        icon={<PieChart size={14} />}>
        {statusRows.length > 0 ? <DistributionChart title={t("订单状态")} unit={t("单")} size={168} thickness={18}
          rows={statusRows.map(row => ({ key: row.status, label: t(statusLabels[row.status] ?? row.status), value: row.count, color: orderStatusChartColor(row.status) }))} />
          : <div className={styles.compactEmpty}>{t("当前筛选下没有订单")}</div>}
        <dl className={`${styles.snapshotFacts} ${styles.twoCol}`} style={{ marginTop: 14 }}>
          <div><dt>{t("平均租期")}</dt><dd>{data.utilization.orderOccupancy.averageHours} <small>{t("小时")}</small></dd></div>
          <div><dt>{t("占用时长合计")}</dt><dd>{data.utilization.orderOccupancy.totalHours} <small>{t("小时")}</small></dd></div>
        </dl>
      </InsightPanel>

      <InsightPanel title={t("库存与资产（当前快照）")} description={t("当前经营空间在册资产与库存分布")}
        icon={<PackageCheck size={14} />}
        info={{ title: t("这一节是读取瞬间的快照，不是区间利用率"), content: t("缺少历史可用时长，暂不计算区间利用率。") }}>
        <InventoryOverview utilization={data.utilization} compact />
      </InsightPanel>
    </div>

    <InsightPanel className={styles.widePanel} title={t("异常费用构成")} description={t("同一订单可能包含多种异常费用")}
      icon={<ShieldAlert size={14} />}
      badge={hasException
        ? <span className={styles.microPill} data-tone="amber">{t("异常订单")} {data.exceptionOrderCount} · {money(data.exceptionFeeTotal)}</span>
        : <span className={styles.microPill}>{t("无异常扣费")}</span>}>
      <div className={styles.feeAnalysis}>
        {fees.length > 0 && <>
          <SplitBar segments={fees} label={t("异常费用构成")} totalLabel={t("图中合计")} locale={locale} format={{ style: "currency", currency: data.currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }} hidden={hiddenFees} onHiddenChange={setHiddenFees} />
          {hiddenFees.length > 0 && <div className={styles.chartFilter}><span>{t("图例筛选仅影响图中占比")}</span><Button size="small" type="text" onClick={() => setHiddenFees([])}>{t("显示全部分类")}</Button></div>}
        </>}
        <dl className={styles.exceptionCards}>
          {data.exceptionFeeBreakdown.map(row => <div key={row.type} className={styles.exceptionCard} data-nonzero={row.amount > 0 || row.orderCount > 0 || undefined}>
            <dt>
              <span>{t(feeLabels[row.type] ?? row.type)}</span>
              <small>{t("涉及订单")} {row.orderCount}</small>
            </dt>
            <dd>{money(row.amount)}</dd>
          </div>)}
        </dl>
      </div>
    </InsightPanel>
  </div>;
}
