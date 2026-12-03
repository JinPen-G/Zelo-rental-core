import { useQuery } from "@tanstack/react-query";
import { RENTAL_REVENUE_VIEW, RENT_CASH_FINANCE_READ, type RentalOrder } from "@rental-os/rental-core";
import { QueryState } from "@rental-os/platform-admin/core";
import { useLocale } from "@rental-os/platform-admin/locale";
import { Button, ListSection, RecordFacts, Table } from "@rental-os/platform-admin/ui";
import { rentalOrderSessionIdentity, useRentalOrderContext } from "./page-context";
import { OrderMoney } from "./OrderDetailSummary";
import { OrderRentCashReconciliation } from "./OrderRentCashReconciliation";

const pending = {
  cash_unverified: "原资金凭证待核对",
  original_line_unconfirmed: "尚未核齐原租金行的确认分摊",
  mixed_or_unlinked: "订单资金尚缺明确的租金费用行归属",
  cash_exceeds_original: "原实收或实退超出可核对的原租金范围",
  cash_allocation_conflict: "逐件实收和实退无法勾稽"
};

export function OrderRentCashPanel({ order, scopeKey, refreshOrder }: {
  order: RentalOrder; scopeKey: string; refreshOrder(): Promise<RentalOrder | undefined>;
}) {
  const { api, session, getSession, runtime } = useRentalOrderContext(), { t } = useLocale();
  const allowed = session.hasPermission(RENTAL_REVENUE_VIEW) && session.hasPermission("rental-os:order:view")
    && (session.hasPermission("rental-core:asset:view") || session.hasPermission("rental-core:asset:manage"))
    && RENT_CASH_FINANCE_READ.some(code => session.hasPermission(code));
  const query = useQuery({
    queryKey: ["rental-core", "order", order.id, "funding", "confirmed-rent-cash", scopeKey, order.updatedAt],
    enabled: allowed, retry: false, refetchOnMount: "always",
    queryFn: async ({ signal }) => {
      const result = await api.confirmedOriginalRentCash(order.id, { signal });
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");
      const current = getSession();
      if (!current.authenticated || !current.sessionVerified || rentalOrderSessionIdentity(current, runtime.currentSessionEpoch()) !== scopeKey
        || result.orderId !== order.id || result.orderUpdatedAt !== order.updatedAt || result.currency !== order.currency)
        throw new Error(t("订单范围已变化"));
      return result;
    }
  });
  if (!allowed) return null;
  const cash = query.isFetching || query.isError ? undefined : query.data;
  const money = (value: number) => <OrderMoney value={value} currency={cash?.currency} />;
  const refresh = async () => {
    const fresh = await refreshOrder();
    if (fresh?.id === order.id && fresh.updatedAt === order.updatedAt) await query.refetch({ throwOnError: true });
  };
  return <ListSection title={t("原租金实收与实退归属")} extra={<Button loading={query.isFetching}
    onClick={() => void refresh().catch(() => undefined)}>{t("刷新记录")}</Button>}>
    <QueryState loading={query.isLoading || query.isFetching} error={query.error} onRetry={refresh}>
      {cash && <>
        {cash.status === "pending" && <p role="status">{t(cash.reconciliation?.entries.length ? "已按原流水核对人工归属" : pending[cash.reason])}</p>}
        {cash.totals && <RecordFacts items={[
          { key: "receipt", label: t("订单租金与费用实收"), value: money(cash.totals.collected) },
          { key: "refund", label: t("订单租金与费用实退"), value: money(cash.totals.refunded) },
          { key: "net", label: t("订单净实收"), value: money(cash.totals.net) }
        ]} />}
        {cash.status === "attributed" && <Table rowKey="assetId" dataSource={cash.assets} pagination={false} scroll={{ x: 520 }} columns={[
          { title: t("资产编号"), render: (_, row) => row.assetNo ?? row.assetId },
          { title: t("实收归属"), render: (_, row) => money(row.collected) },
          { title: t("实退归属"), render: (_, row) => money(row.refunded) },
          { title: t("净实收归属"), render: (_, row) => money(row.net) }
        ]} />}
        {cash.sources.length > 0 && <details><summary>{t("核对原实收实退流水")}</summary>
          <Table rowKey="id" dataSource={cash.sources} pagination={{ pageSize: 10 }} scroll={{ x: 520 }} columns={[
            { title: t("原资金流水号"), dataIndex: "id" },
            { title: t("实收 / 实退"), render: (_, row) => t(row.action === "refund" ? "实退" : "实收") },
            { title: t("金额"), render: (_, row) => money(row.amount) },
            ...(cash.reconciliation ? [{ title: t("未归属金额"), render: (_: unknown, row: typeof cash.sources[number]) => {
              const source = cash.reconciliation?.events.find(event => event.id === row.id);
              return source ? money(source.remaining) : null;
            } }] : []),
            { title: t("时间"), dataIndex: "at" }
          ]} />
        </details>}
      </>}
    </QueryState>
    <OrderRentCashReconciliation key={`${scopeKey}:${order.id}`} orderId={order.id} scopeKey={scopeKey} cash={cash} refresh={refresh} />
  </ListSection>;
}
