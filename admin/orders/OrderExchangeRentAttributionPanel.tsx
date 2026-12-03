/** Frozen exchange rent attribution and original-operation recovery in the
 * owning order view. Failed ordinary reads never discard a retained receipt key. */
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RENTAL_REVENUE_CONFIRM, RENTAL_REVENUE_VIEW, type ExchangeRentReceipt,
  type OrderExchangeRentAdjustments, type RentalOrder } from "@rental-os/rental-core";
import { QueryState } from "@rental-os/platform-admin/core";
import { useLocale } from "@rental-os/platform-admin/locale";
import { ActionButton, Alert, Button, Input, ListSection, Modal, Select, Table } from "@rental-os/platform-admin/ui";
import { rentalOrderSessionIdentity, rentalOrderSessionScope, useRentalOrderContext } from "./page-context";
import { OrderMoney } from "./OrderDetailSummary";

type Reference = { orderId: string; exchangeId: string; operationId: string; previewToken: string };
const pendingLabels = {
  original_basis_unverified: "原换货计价依据尚未核实", applied_charge_unverified: "原换货入账依据尚未核实",
  mixed_review_unallocated: "混合费用部分核减尚未明确租金归属", fee_period_unverified: "原换货计租期间尚未核实",
  line_unlinked: "原报价行尚未关联", net_unresolved: "原租金净额尚未核实", resource_unmapped: "当前缺少逐件资源依据",
  fulfillment_pending: "实际交接尚未完成", term_unverified: "原计租期间尚未核实", allocation_unverified: "实际资产区间尚未核实",
  asset_scope_unavailable: "当前不能读取完整资产范围"
};
const statusLabels = { awaiting_review: "原核减仍待审核", not_posted: "原换货费用未入账", not_required: "原换货没有租金差额" };

export function OrderExchangeRentAttributionPanel({ order, scopeKey, adjustments, refreshOrder }: {
  order: RentalOrder; scopeKey: string; adjustments?: OrderExchangeRentAdjustments;
  refreshOrder(): Promise<RentalOrder | undefined>;
}) {
  const context = useRentalOrderContext(), { api, session, runtime, references } = context, { t } = useLocale();
  const client = useQueryClient();
  const permitted = (write = false) => {
    const current = context.getSession();
    return current.authenticated && current.sessionVerified
      && rentalOrderSessionIdentity(current, runtime.currentSessionEpoch()) === scopeKey
      && current.hasPermission("rental-os:order:view") && current.hasPermission(RENTAL_REVENUE_VIEW)
      && (current.hasPermission("rental-core:asset:view") || current.hasPermission("rental-core:asset:manage"))
      && (!write || current.hasPermission(RENTAL_REVENUE_CONFIRM));
  };
  const assertCurrent = (write = false) => { if (!permitted(write)) throw new Error(t("订单范围已变化")); };
  const canRead = session.authenticated && session.sessionVerified && session.hasPermission(RENTAL_REVENUE_VIEW) && session.hasPermission("rental-os:order:view")
    && (session.hasPermission("rental-core:asset:view") || session.hasPermission("rental-core:asset:manage"));
  const canConfirm = canRead && session.hasPermission(RENTAL_REVENUE_CONFIRM);
  const browserScope = rentalOrderSessionScope(session), prefix = `/rental/v1/orders/${encodeURIComponent(order.id)}/original-rent-attribution/exchange-attributions`;
  const journalKey = browserScope ? `rental:exchange-rent:v1:${browserScope}:${order.id}` : "";
  let storage: Storage | undefined;
  try { storage = globalThis.localStorage; } catch { storage = undefined; }
  const available = Boolean(journalKey && storage && globalThis.navigator?.locks);
  const readReference = () => references.read(storage, journalKey, input => {
    const value = input as Reference | undefined;
    return value?.orderId === order.id && typeof value.exchangeId === "string" && /^[A-Za-z0-9_-]{1,191}$/u.test(value.exchangeId)
      && typeof value.operationId === "string" && /^[A-Za-z0-9_-]{1,128}$/u.test(value.operationId)
      && typeof value.previewToken === "string" && /^[0-9a-f]{64}$/u.test(value.previewToken) ? value : null;
  });
  const [chosen, choose] = useState<string>(), [modal, setModal] = useState(false), [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState("");
  const [, changed] = useState(0);
  useEffect(() => { choose(undefined); setModal(false); setReason(""); setNotice(""); }, [scopeKey, order.id, order.updatedAt]);
  const records = useQuery({
    queryKey: ["rental-core", "order", order.id, "exchange-rent-attributions", scopeKey, order.updatedAt],
    enabled: canRead, retry: false, refetchOnMount: "always",
    queryFn: async ({ signal }) => {
      assertCurrent();
      const rows = await api.confirmedExchangeRentAttributions(order.id, { signal });
      assertCurrent();
      if (signal.aborted || rows.some(row => row.orderId !== order.id || row.currency !== order.currency)) throw new Error(t("订单范围已变化"));
      return rows;
    }
  });
  const preview = useQuery({
    queryKey: ["rental-core", "order", order.id, "exchange-rent-preview", scopeKey, order.updatedAt, chosen],
    enabled: canRead && Boolean(chosen), retry: false, refetchOnMount: "always",
    queryFn: async ({ signal }) => {
      if (!chosen) throw new Error(t("请选择原换货"));
      assertCurrent();
      const value = await api.previewExchangeRentAttribution(order.id, chosen, { signal });
      assertCurrent();
      if (signal.aborted || value.orderId !== order.id || value.orderUpdatedAt !== order.updatedAt
        || value.exchangeId !== chosen || value.currency !== order.currency) throw new Error(t("订单范围已变化"));
      return value;
    }
  });
  const rows = !permitted() || records.isFetching || records.isError ? undefined : records.data;
  const prepared = !permitted() || preview.isFetching || preview.isError || preview.data?.exchangeId !== chosen ? undefined : preview.data;
  const sources = adjustments?.orderId === order.id && adjustments.orderUpdatedAt === order.updatedAt
    && adjustments.currency === order.currency ? adjustments.adjustments : [];
  const options = rows ? sources.filter(row => row.status === "posted" && row.rentalDelta !== 0 && !rows.some(value => value.exchangeId === row.exchangeId)) : [];
  const pending = canRead && available ? readReference() : undefined;
  const finish = (reference: Reference, result: ExchangeRentReceipt) => {
    assertCurrent();
    if (result.status === "unknown" || result.orderId !== order.id || result.exchangeId !== reference.exchangeId
      || result.operationId !== reference.operationId || result.status === "committed" && result.previewToken !== reference.previewToken)
      throw new Error(t("原换货归属结果待核，请查询原操作"));
    references.clear(storage, journalKey, reference);
    if (result.status === "rejected") throw new Error(result.message);
    setNotice(t("换货租金逐件归属已确认"));
  };
  const refresh = async () => {
    assertCurrent();
    const fresh = await refreshOrder();
    assertCurrent();
    if (fresh?.id === order.id && fresh.updatedAt === order.updatedAt) {
      const results = await Promise.allSettled([records.refetch({ throwOnError: true }), chosen ? preview.refetch({ throwOnError: true }) : Promise.resolve(),
        client.invalidateQueries({ queryKey: ["rental-core", "order", order.id, "exchange-rent-adjustments", scopeKey] })]);
      const failed = results.find(result => result.status === "rejected");
      if (failed?.status === "rejected") throw failed.reason;
    }
  };
  const run = async (recover: boolean) => {
    if (!available || busy) return;
    setBusy(true); setNotice("");
    try {
      assertCurrent(!recover);
      await navigator.locks.request(journalKey, { ifAvailable: true }, async lock => {
        if (!lock) throw new Error(t("另一个页面正在办理换货费用归属"));
        assertCurrent(!recover);
        const state = readReference();
        if (state.blocked) throw new Error(t("原归集引用无法核对"));
        if (recover) {
          if (!state.pending) return;
          finish(state.pending, await context.requestOriginal<ExchangeRentReceipt>(`${prefix}/operations/${encodeURIComponent(state.pending.operationId)}`));
          return;
        }
        if (!modal || !chosen || !rows || state.pending || !reason.trim() || prepared?.status !== "preview"
          || records.isFetching || preview.isFetching || !options.some(row => row.exchangeId === chosen)) throw new Error(t("原费用依据已变化，请重新准备"));
        const ref = { orderId: order.id, exchangeId: chosen, previewToken: prepared.previewToken, operationId: crypto.randomUUID() };
        references.retain(storage, journalKey, ref); changed(value => value + 1);
        finish(ref, await context.requestOriginal<ExchangeRentReceipt>(`${prefix}/${encodeURIComponent(chosen)}/confirm`, {
          method: "post", data: { previewToken: ref.previewToken, operationId: ref.operationId, reason: reason.trim(), confirmed: true }
        }));
      });
      setModal(false); setReason("");
      await refresh();
    } catch (error) {
      const failure = permitted() ? error : new Error(t("订单范围已变化"));
      setNotice(failure instanceof Error ? failure.message : t("原换货归属结果待核，请查询原操作"));
      throw failure;
    } finally { setBusy(false); changed(value => value + 1); }
  };
  if (!canRead || !permitted()) return null;
  const money = (amount: number) => <OrderMoney value={amount} currency={order.currency} />;
  return <ListSection title={t("换货租金逐件追加归属")}>
    {notice && <p role="status">{notice}</p>}
    {pending?.pending && <ActionButton intent="review" label={t("核对原换货归属操作")} disabled={busy} onAction={() => run(true)} />}
    {pending?.blocked && <Alert type="warning" title={t("原归集引用无法核对")} />}
    {canConfirm && !available && <Alert type="warning" title={t("当前浏览器无法可靠保留原归集操作")} />}
    <QueryState loading={records.isFetching || records.isLoading} error={records.error} onRetry={refresh}>
      {rows && <Table rowKey="exchangeId" dataSource={rows} pagination={{ pageSize: 10 }} scroll={{ x: 700 }} columns={[
        { title: t("原换货编号"), dataIndex: "exchangeId" }, { title: t("报价行"), dataIndex: "quoteLine" },
        { title: t("租金调整"), render: (_, row) => money(row.rentalDelta) },
        { title: t("原费用期间"), render: (_, row) => `${row.feeStartAt} → ${row.feeEndAt}` },
        { title: t("确认原因"), dataIndex: "reason" }
      ]} expandable={{ expandedRowRender: row => <Table rowKey="assetId" dataSource={row.assets} pagination={false} columns={[
        { title: t("资产编号"), render: (_, asset) => asset.assetNo ?? asset.assetId },
        { title: t("实际计租小时"), render: (_, asset) => asset.weightMillis / 3_600_000 },
        { title: t("追加归属金额"), render: (_, asset) => money(asset.amount) }
      ]} /> }} />}
    </QueryState>
    {canConfirm && rows && options.length > 0 && <>
      <Select aria-label={t("选择原换货")} placeholder={t("选择原换货")} value={chosen} disabled={busy || Boolean(pending?.pending || pending?.blocked)}
        onChange={value => { assertCurrent(); choose(value); setModal(false); setReason(""); }} options={options.map(row => ({ label: row.exchangeId, value: row.exchangeId }))} />
      <Button disabled={busy || !available || prepared?.status !== "preview" || Boolean(pending?.pending || pending?.blocked)}
        onClick={() => { assertCurrent(true); setModal(true); }}>{t("确认换货逐件归属")}</Button>
    </>}
    {chosen && <QueryState loading={preview.isFetching || preview.isLoading} error={preview.error} onRetry={refresh}>
      {prepared && prepared.status !== "preview" && <Alert type="warning" title={t("原换货归属尚不能确认")}
        description={t(prepared.status === "pending" ? pendingLabels[prepared.reason] : statusLabels[prepared.status])} />}
    </QueryState>}
    <Modal open={modal} title={t("确认换货租金逐件追加归属")} onCancel={() => { if (!busy) setModal(false); }} onConfirm={() => run(false)}
      confirmLoading={busy} okButtonProps={{ disabled: !canConfirm || !reason.trim() || !rows || records.isFetching || preview.isFetching
        || prepared?.status !== "preview" || !options.some(row => row.exchangeId === chosen) || Boolean(pending?.pending || pending?.blocked) }}
      cancelButtonProps={{ disabled: busy }} closable={!busy}>
      <p>{t("按原已入账租金差额和实际计租时长冻结归属；服务费单列，确认不执行退款。")}</p>
      {prepared?.status === "preview" && <>
        <p>{prepared.source.feeStartAt} → {prepared.source.feeEndAt} · {money(prepared.rentalDelta)}</p>
        <Table rowKey="assetId" dataSource={prepared.assets} pagination={false} columns={[
          { title: t("资产编号"), render: (_, asset) => asset.assetNo ?? asset.assetId },
          { title: t("实际计租小时"), render: (_, asset) => asset.weightMillis / 3_600_000 },
          { title: t("追加归属金额"), render: (_, asset) => money(asset.amount) }
        ]} />
      </>}
      <label>{t("确认原因")}<Input.TextArea value={reason} maxLength={500} disabled={busy} onChange={event => setReason(event.target.value)} /></label>
    </Modal>
  </ListSection>;
}
