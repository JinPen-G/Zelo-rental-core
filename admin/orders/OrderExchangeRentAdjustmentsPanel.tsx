
import { useQuery } from "@tanstack/react-query";
import { RENTAL_REVENUE_VIEW, type RentalOrder } from "@rental-os/rental-core";
import { QueryState } from "@rental-os/platform-admin/core";
import { useLocale } from "@rental-os/platform-admin/locale";
import { ListSection, Table } from "@rental-os/platform-admin/ui";
import { rentalOrderSessionIdentity, useRentalOrderContext } from "./page-context";
import { OrderMoney } from "./OrderDetailSummary";
import { OrderExchangeRentAttributionPanel } from "./OrderExchangeRentAttributionPanel";

const reasons = {
  original_basis_unverified: "换货原计价依据待核",
  applied_charge_unverified: "换货原入账依据待核",
  mixed_review_unallocated: "混合费用部分核减的归属待核"
};

export function OrderExchangeRentAdjustmentsPanel({ order, scopeKey, refreshOrder }: {
  order: RentalOrder; scopeKey: string; refreshOrder(): Promise<RentalOrder | undefined>;
}) {
  const { api, session, getSession, runtime } = useRentalOrderContext(), { t } = useLocale();
  const canRead = session.hasPermission(RENTAL_REVENUE_VIEW) && session.hasPermission("rental-os:order:view")
    && (session.hasPermission("rental-core:asset:view") || session.hasPermission("rental-core:asset:manage"));
  const query = useQuery({
    queryKey: ["rental-core", "order", order.id, "exchange-rent-adjustments", scopeKey, order.updatedAt],
    enabled: canRead, retry: false, refetchOnMount: "always",
    queryFn: async ({ signal }) => {
      const result = await api.originalExchangeRentAdjustments(order.id, { signal });
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");
      const current = getSession();
      if (!current.authenticated || !current.sessionVerified || rentalOrderSessionIdentity(current, runtime.currentSessionEpoch()) !== scopeKey
        || result.orderId !== order.id || result.orderUpdatedAt !== order.updatedAt || result.currency !== order.currency)
        throw new Error(t("订单范围已变化"));
      return result;
    }
  });
  if (!canRead) return null;
  const value = query.isFetching || query.isError ? undefined : query.data;
  const refresh = async () => {
    const fresh = await refreshOrder();
    if (fresh?.id === order.id && fresh.updatedAt === order.updatedAt) await query.refetch({ throwOnError: true });
  };
  const money = (amount: number) => <OrderMoney value={amount} currency={value?.currency} />;
  return <><ListSection title={t("换货后的租金与服务费调整")}>
    <QueryState loading={query.isFetching || query.isLoading} error={query.error} onRetry={refresh}>
      {value && <Table rowKey="exchangeId" dataSource={value.adjustments} pagination={{ pageSize: 10 }} scroll={{ x: 850 }} columns={[
        { title: t("原换货编号"), dataIndex: "exchangeId" },
        { title: t("报价行"), dataIndex: "quoteLine" },
        { title: t("租金调整"), render: (_, row) => row.status === "posted" ? money(row.rentalDelta) : "—" },
        { title: t("服务费调整"), render: (_, row) => row.status === "posted" ? money(row.serviceDelta) : "—" },
        { title: t("总费用调整"), render: (_, row) => row.status === "posted" ? money(row.totalDelta) : "—" },
        { title: t("状态"), render: (_, row) => t(row.status === "unresolved" ? reasons[row.reason]
          : row.status === "posted" ? row.chargeCode ? "换货费用已入账" : "租金与服务调整相抵"
          : row.status === "awaiting_review" ? "原费用仍待审核" : "原费用未入账") },
        { title: t("原费用行编码"), render: (_, row) => row.status === "posted" ? row.chargeCode ?? "—" : "—" },
        { title: t("费用确认时间"), render: (_, row) => row.status === "posted" ? row.recordedAt : "—" }
      ]} />}
    </QueryState>
  </ListSection><OrderExchangeRentAttributionPanel order={order} scopeKey={scopeKey} adjustments={value} refreshOrder={refreshOrder} /></>;
}
