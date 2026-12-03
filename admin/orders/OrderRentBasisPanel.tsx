import { useQuery } from "@tanstack/react-query";
import type { RentalOrder, RentBasisGroup, RentBasisLine } from "@rental-os/rental-core";
import { RENTAL_REVENUE_VIEW } from "@rental-os/rental-core";
import { QueryState } from "@rental-os/platform-admin/core";
import { useLocale } from "@rental-os/platform-admin/locale";
import { ListSection, RecordFacts, Table } from "@rental-os/platform-admin/ui";
import { useRentalOrderContext } from "./page-context";
import { OrderMoney } from "./OrderDetailSummary";
import styles from "./OrderDetail.module.css";
import { OrderRentConfirmationPanel } from "./OrderRentConfirmationPanel";
import { OrderRentCashPanel } from "./OrderRentCashPanel";
import { OrderExchangeRentAdjustmentsPanel } from "./OrderExchangeRentAdjustmentsPanel";
import { OrderExtensionRentAttributionPanel } from "./OrderExtensionRentAttributionPanel";

const pendingAttribution: Record<string, string> = {
  line_unlinked: "原订单行关联待核",
  net_unresolved: "原行净租金待核",
  resource_unmapped: "原资源缺少可核对的单件归属",
  fulfillment_pending: "实际履约区间尚未结束",
  term_unverified: "原费用期间待核",
  allocation_unverified: "原分配、换货或交接记录待核",
  asset_scope_unavailable: "当前无法核齐参与资产的授权范围"
};

export function OrderRentBasisPanel({ order, scopeKey, refreshOrder }: {
  order: RentalOrder; scopeKey: string; refreshOrder(): Promise<RentalOrder | undefined>;
}) {
  const { api, session } = useRentalOrderContext();
  const { t, locale } = useLocale();
  const allowed = session.hasPermission("rental-os:order:view") && session.hasPermission(RENTAL_REVENUE_VIEW);
  const query = useQuery({
    queryKey: ["rental-core", "order", order.id, "original-rent-basis", scopeKey, order.updatedAt],
    enabled: allowed, retry: false, refetchOnMount: "always",
    queryFn: async ({ signal }) => {
      const result = await api.orderRentBasis(order.id, { signal });
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");
      if (result.orderId !== order.id || result.orderUpdatedAt !== order.updatedAt ||
          result.quoteId !== order.quoteId || result.quoteNo !== order.quoteNo || result.currency !== order.currency)
        throw new Error(t("订单已变化，请刷新订单后核对原始净租金。"));
      return result;
    }
  });
  if (!allowed) return null;
  const basis = query.isFetching || query.isError ? undefined : query.data;
  const money = (amount: number | null) => amount === null
    ? t("待归集") : <OrderMoney value={amount} currency={basis?.currency} />;

  return <ListSection title={t("原始净租金")}>
    <QueryState loading={query.isLoading || query.isFetching} error={query.error} onRetry={async () => {
      const current = await refreshOrder();
      if (current?.id === order.id && current.updatedAt === order.updatedAt) await query.refetch({ throwOnError: true });
    }}>
      {basis?.status === "available" ? <>
        <RecordFacts items={[
          { key: "quote", label: t("报价单"), value: basis.quoteNo },
          { key: "gross", label: t("订单原始租金"), value: money(basis.gross) },
          { key: "net", label: t("原始净租金"), value: money(basis.net) }
        ]} />
        <p className={styles.note}>{t("依据原报价，后续变更和实际收退款见本页其他明细。")}</p>
        {basis.lineLinkStatus === "source_conflict" && <p role="status">{t("原订单行关联不一致，暂无法确认行归属。")}</p>}
        <p className={styles.note}>{t("逐件金额为原始净租金试算，确认归集后才计入资产经营金额。")}</p>
        <Table<RentBasisGroup> rowKey="targetId" dataSource={basis.groups} scroll={{ x: 680 }}
          expandable={{ expandedRowRender: group => <Table<RentBasisLine> rowKey="quoteLine" dataSource={group.lines}
            pagination={false} scroll={{ x: 600 }} expandable={{
              rowExpandable: line => Boolean(basis.assetAttributions?.find(item => item.quoteLine === line.quoteLine)),
              expandedRowRender: line => {
                const attribution = basis.assetAttributions?.find(item => item.quoteLine === line.quoteLine);
                if (!attribution) return null;
                if (attribution.status === "pending") return <p role="status">{t(pendingAttribution[attribution.reason] ?? "待归集")}</p>;
                return <Table rowKey="assetId" dataSource={attribution.assets} pagination={false} scroll={{ x: 450 }} columns={[
                  { title: t("资产编号"), render: (_, share) => share.assetNo ?? share.assetId },
                  { title: t("计租内实际持有小时"), render: (_, share) =>
                    new Intl.NumberFormat(locale, { maximumFractionDigits: 6 }).format(share.weightMillis / 3_600_000) },
                  { title: t("净租金试算"), render: (_, share) => money(share.amount) },
                  { title: t("舍入尾差"), render: (_, share) => share.roundingCent ? money(0.01) : "—" }
                ]} />;
              }
            }} columns={[
              { title: t("报价行"), dataIndex: "quoteLine" },
              { title: t("原关联订单行"), render: (_, line) => line.originalOrderLineId ?? t("待核实") },
              { title: t("数量"), dataIndex: "quantity" },
              { title: t("订单原始租金"), render: (_, line) => money(line.gross) },
              { title: t("原始净租金"), render: (_, line) => money(line.net) }
            ]} /> }}
          columns={[
            { title: t("定价对象"), render: (_, group) => group.label ?? group.targetId },
            { title: t("订单原始租金"), render: (_, group) => money(group.gross) },
            { title: t("营销减免"), render: (_, group) => money(group.marketing) },
            { title: t("券减免"), render: (_, group) => money(group.coupon) },
            { title: t("会员减免"), render: (_, group) => money(group.membership) },
            { title: t("原始净租金"), render: (_, group) => money(group.net) }
          ]} />
      </> : basis && <p role="status">{t(basis.status === "source_missing"
        ? "原报价或减免记录缺失，净租金依据待核。" : "原报价费用与减免依据无法核对。")}</p>}
    </QueryState>
    <OrderRentConfirmationPanel key={scopeKey + order.id} orderId={order.id} scopeKey={scopeKey} basis={basis}
      refreshBasis={() => query.refetch()} />
    <OrderExchangeRentAdjustmentsPanel order={order} scopeKey={scopeKey} refreshOrder={refreshOrder} />
    <OrderExtensionRentAttributionPanel order={order} scopeKey={scopeKey} refreshOrder={refreshOrder} />
    <OrderRentCashPanel order={order} scopeKey={scopeKey} refreshOrder={refreshOrder} />
  </ListSection>;
}
