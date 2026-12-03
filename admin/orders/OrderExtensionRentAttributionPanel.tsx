/** Original extension fees, frozen asset attribution and original-key recovery.
 * Ordinary read failures never clear an unresolved operation reference. */
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RENTAL_REVENUE_CONFIRM, RENTAL_REVENUE_VIEW, type ExtensionRentAttributedLine,
  type ExtensionRentReceipt, type RentalOrder } from "@rental-os/rental-core";
import { QueryState } from "@rental-os/platform-admin/core";
import { useLocale } from "@rental-os/platform-admin/locale";
import { ActionButton, Alert, Button, Input, ListSection, Modal, Select, Table } from "@rental-os/platform-admin/ui";
import { rentalOrderSessionIdentity, rentalOrderSessionScope, useRentalOrderContext } from "./page-context";
import { OrderMoney } from "./OrderDetailSummary";

type Reference = { orderId: string; extensionId: string; operationId: string; previewToken: string };
const pendingLabels = {
  original_basis_unverified: "原续租计价依据尚未核实", applied_charge_unverified: "原续租入账依据尚未核实",
  fee_period_unverified: "原续租计租期间尚未核实", line_unlinked: "原报价行尚未关联", net_unresolved: "原租金净额尚未核实",
  resource_unmapped: "当前缺少逐件资源依据", fulfillment_pending: "实际交接尚未完成", term_unverified: "原计租期间尚未核实",
  allocation_unverified: "实际资产区间尚未核实", asset_scope_unavailable: "当前不能读取完整资产范围"
};
const statusLabels = { inactive: "原续租尚未生效", awaiting_review: "原核减仍待审核", not_posted: "原续租费用未入账", not_required: "原续租没有租金差额" };
const inactiveLabels = { pending_payment: "原续租待补款", cancelled: "原续租已取消", expired: "原续租已过期" };

export function OrderExtensionRentAttributionPanel({ order, scopeKey, refreshOrder }: {
  order: RentalOrder; scopeKey: string; refreshOrder(): Promise<RentalOrder | undefined>;
}) {
  const context = useRentalOrderContext(), { api, session, runtime, references } = context, { t } = useLocale();
  const client = useQueryClient(), latest = useRef({ orderId: order.id, revision: order.updatedAt, scopeKey });
  latest.current = { orderId: order.id, revision: order.updatedAt, scopeKey };
  const permitted = (write = false) => {
    const current = context.getSession();
    return current.authenticated && current.sessionVerified && latest.current.orderId === order.id
      && latest.current.revision === order.updatedAt && latest.current.scopeKey === scopeKey
      && rentalOrderSessionIdentity(current, runtime.currentSessionEpoch()) === scopeKey
      && current.hasPermission("rental-os:order:view") && current.hasPermission(RENTAL_REVENUE_VIEW)
      && (current.hasPermission("rental-core:asset:view") || current.hasPermission("rental-core:asset:manage"))
      && (!write || current.hasPermission(RENTAL_REVENUE_CONFIRM));
  };
  const assertCurrent = (write = false) => { if (!permitted(write)) throw new Error(t("订单范围已变化")); };
  const canRead = session.authenticated && session.sessionVerified && session.hasPermission(RENTAL_REVENUE_VIEW)
    && session.hasPermission("rental-os:order:view") && (session.hasPermission("rental-core:asset:view") || session.hasPermission("rental-core:asset:manage"));
  const canConfirm = canRead && session.hasPermission(RENTAL_REVENUE_CONFIRM);
  const browserScope = rentalOrderSessionScope(session), prefix = `/rental/v1/orders/${encodeURIComponent(order.id)}/original-rent-attribution/extension-attributions`;
  const journalKey = browserScope ? `rental:extension-rent:v1:${browserScope}:${order.id}` : "";
  let storage: Storage | undefined;
  try { storage = globalThis.localStorage; } catch { storage = undefined; }
  const available = Boolean(journalKey && storage && globalThis.navigator?.locks);
  const readReference = () => references.read(storage, journalKey, input => {
    const value = input as Reference | undefined;
    return value?.orderId === order.id && typeof value.extensionId === "string" && /^[A-Za-z0-9_-]{1,191}$/u.test(value.extensionId)
      && typeof value.operationId === "string" && /^[A-Za-z0-9_-]{1,128}$/u.test(value.operationId)
      && typeof value.previewToken === "string" && /^[0-9a-f]{64}$/u.test(value.previewToken) ? value : null;
  });
  const [chosen, choose] = useState<string>(), [modal, setModal] = useState(false), [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState("");
  const [, changed] = useState(0);
  useEffect(() => { choose(undefined); setModal(false); setReason(""); setNotice(""); }, [scopeKey, order.id, order.updatedAt]);
  const sources = useQuery({
    queryKey: ["rental-core", "order", order.id, "extension-rent-sources", scopeKey, order.updatedAt],
    enabled: canRead, retry: false, refetchOnMount: "always",
    queryFn: async ({ signal }) => {
      assertCurrent(); const value = await api.originalExtensionRentSources(order.id, { signal }); assertCurrent();
      if (signal.aborted || value.orderId !== order.id || value.orderUpdatedAt !== order.updatedAt || value.currency !== order.currency
        || value.extensions.some(row => row.status === "available" && row.source.extensionId !== row.extensionId)) throw new Error(t("订单范围已变化"));
      return value;
    }
  });
  const records = useQuery({
    queryKey: ["rental-core", "order", order.id, "extension-rent-attributions", scopeKey, order.updatedAt],
    enabled: canRead, retry: false, refetchOnMount: "always",
    queryFn: async ({ signal }) => {
      assertCurrent(); const rows = await api.confirmedExtensionRentAttributions(order.id, { signal }); assertCurrent();
      if (signal.aborted || rows.some(row => row.orderId !== order.id || row.currency !== order.currency)) throw new Error(t("订单范围已变化"));
      return rows;
    }
  });
  const preview = useQuery({
    queryKey: ["rental-core", "order", order.id, "extension-rent-preview", scopeKey, order.updatedAt, chosen],
    enabled: canRead && Boolean(chosen), retry: false, refetchOnMount: "always",
    queryFn: async ({ signal }) => {
      if (!chosen) throw new Error(t("请选择原续租"));
      assertCurrent(); const value = await api.previewExtensionRentAttribution(order.id, chosen, { signal }); assertCurrent();
      if (signal.aborted || value.orderId !== order.id || value.orderUpdatedAt !== order.updatedAt || value.extensionId !== chosen
        || value.currency !== order.currency || value.status === "preview" && value.source.extensionId !== chosen) throw new Error(t("订单范围已变化"));
      return value;
    }
  });
  const sourceRows = !permitted() || sources.isFetching || sources.isError ? undefined : sources.data?.extensions;
  const rows = !permitted() || records.isFetching || records.isError ? undefined : records.data;
  const prepared = !permitted() || preview.isFetching || preview.isError || preview.data?.extensionId !== chosen ? undefined : preview.data;
  const options = rows && sourceRows ? sourceRows.filter(row => row.status === "available" && row.source.lines.some(line => line.amount !== 0)
    && !rows.some(record => record.source.extensionId === row.extensionId)) : [];
  const pending = canRead && available ? readReference() : undefined;
  const finish = (reference: Reference, result: ExtensionRentReceipt) => {
    assertCurrent();
    if (result.status === "unknown" || result.orderId !== order.id || result.extensionId !== reference.extensionId
      || result.operationId !== reference.operationId || result.status === "committed" && result.previewToken !== reference.previewToken)
      throw new Error(t("原续租归属结果待核，请查询原操作"));
    references.clear(storage, journalKey, reference);
    if (result.status === "rejected") throw new Error(result.message);
    setNotice(t("续租租金逐件归属已确认"));
  };
  const refresh = async () => {
    assertCurrent(); const fresh = await refreshOrder(); assertCurrent();
    if (fresh?.id === order.id && fresh.updatedAt === order.updatedAt) {
      const results = await Promise.allSettled([sources.refetch({ throwOnError: true }), records.refetch({ throwOnError: true }),
        chosen ? preview.refetch({ throwOnError: true }) : Promise.resolve(),
        client.invalidateQueries({ queryKey: ["rental-core", "order", order.id, "rent-cash", scopeKey] })]);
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
        if (!lock) throw new Error(t("另一个页面正在办理续租费用归属"));
        assertCurrent(!recover);
        const state = readReference();
        if (state.blocked) throw new Error(t("原归集引用无法核对"));
        if (recover) {
          if (!state.pending) return;
          finish(state.pending, await context.requestOriginal<ExtensionRentReceipt>(`${prefix}/operations/${encodeURIComponent(state.pending.operationId)}`, { method: "get" }));
          return;
        }
        if (state.pending || !rows || !sourceRows || !chosen || !reason.trim() || prepared?.status !== "preview"
          || sources.isFetching || records.isFetching || preview.isFetching || !options.some(row => row.extensionId === chosen)) throw new Error(t("原费用依据已变化，请重新准备"));
        const reference = { orderId: order.id, extensionId: chosen, previewToken: prepared.previewToken, operationId: crypto.randomUUID() };
        references.retain(storage, journalKey, reference); changed(value => value + 1);
        finish(reference, await context.requestOriginal<ExtensionRentReceipt>(`${prefix}/${encodeURIComponent(chosen)}/confirm`, {
          method: "post", data: { previewToken: reference.previewToken, operationId: reference.operationId, reason: reason.trim(), confirmed: true }
        }));
      });
      setModal(false); setReason(""); await refresh();
    } catch (error) {
      const failure = permitted() ? error : new Error(t("订单范围已变化"));
      setNotice(failure instanceof Error ? failure.message : t("原续租归属结果待核，请查询原操作")); throw failure;
    } finally { setBusy(false); changed(value => value + 1); }
  };
  if (!canRead || !permitted()) return null;
  const money = (amount: number) => <OrderMoney value={amount} currency={order.currency} />;
  const renderLines = (lines: ExtensionRentAttributedLine[]) => <Table rowKey="quoteLine" dataSource={lines} pagination={false} columns={[
    { title: t("报价行"), dataIndex: "quoteLine" }, { title: t("租金调整"), render: (_, line) => money(line.amount) }
  ]} expandable={{ expandedRowRender: line => <Table rowKey="assetId" dataSource={line.assets} pagination={false} scroll={{ x: 500 }} columns={[
    { title: t("资产编号"), render: (_, asset) => asset.assetNo ?? asset.assetId },
    { title: t("实际计租小时"), render: (_, asset) => asset.weightMillis / 3_600_000 },
    { title: t("追加归属金额"), render: (_, asset) => money(asset.amount) }
  ]} /> }} />;
  return <ListSection title={t("续租原费用与逐件归属")}>
    {notice && <p role="status">{notice}</p>}
    {pending?.pending && <ActionButton intent="review" label={t("核对原续租归属操作")} disabled={busy} onAction={() => run(true)} />}
    {pending?.blocked && <Alert type="warning" title={t("原归集引用无法核对")} />}
    {canConfirm && !available && <Alert type="warning" title={t("当前浏览器无法可靠保留原归集操作")} />}
    <QueryState loading={sources.isFetching || sources.isLoading} error={sources.error} onRetry={refresh}>
      {sourceRows && <Table rowKey="extensionId" dataSource={sourceRows} pagination={{ pageSize: 10 }} scroll={{ x: 850 }} columns={[
        { title: t("原续租编号"), dataIndex: "extensionId" },
        { title: t("状态"), render: (_, row) => t(row.status === "available" ? "原续租费用已核实"
          : row.status === "pending" ? pendingLabels[row.reason] : row.status === "inactive" ? inactiveLabels[row.originalStatus] : statusLabels[row.status]) },
        { title: t("计价口径"), render: (_, row) => row.status === "available" ? t(row.source.mode === "incremental" ? "独立新增租期" : "原版本整单重算") : "—" },
        { title: t("租金调整"), render: (_, row) => row.status === "available" ? money(row.source.rentalDelta) : "—" },
        { title: t("服务调整"), render: (_, row) => row.status === "available" ? money(row.source.serviceDelta) : "—" },
        { title: t("履约费用调整"), render: (_, row) => row.status === "available" ? money(row.source.fulfillmentDelta) : "—" },
        { title: t("原费用期间"), render: (_, row) => row.status === "available" ? `${row.source.feeStartAt} → ${row.source.feeEndAt}` : "—" }
      ]} />}
    </QueryState>
    <QueryState loading={records.isFetching || records.isLoading} error={records.error} onRetry={refresh}>
      {rows && <Table rowKey={row => row.source.extensionId} dataSource={rows} pagination={{ pageSize: 10 }} scroll={{ x: 650 }} columns={[
        { title: t("已确认续租编号"), render: (_, row) => row.source.extensionId },
        { title: t("租金调整"), render: (_, row) => money(row.source.rentalDelta) }, { title: t("确认原因"), dataIndex: "reason" },
        { title: t("确认时间"), dataIndex: "recordedAt" }
      ]} expandable={{ expandedRowRender: row => renderLines(row.lines) }} />}
    </QueryState>
    {canConfirm && rows && sourceRows && options.length > 0 && <>
      <Select aria-label={t("选择原续租")} placeholder={t("选择原续租")} value={chosen} disabled={busy || Boolean(pending?.pending || pending?.blocked)}
        onChange={value => { assertCurrent(); choose(value); setModal(false); setReason(""); }} options={options.map(row => ({ label: row.extensionId, value: row.extensionId }))} />
      <Button disabled={busy || !available || prepared?.status !== "preview" || Boolean(pending?.pending || pending?.blocked)}
        onClick={() => { assertCurrent(true); setModal(true); }}>{t("确认续租逐件归属")}</Button>
    </>}
    {chosen && <QueryState loading={preview.isFetching || preview.isLoading} error={preview.error} onRetry={refresh}>
      {prepared && prepared.status !== "preview" && <Alert type="warning" title={t("原续租归属尚不能确认")}
        description={t(prepared.status === "pending" ? pendingLabels[prepared.reason] : statusLabels[prepared.status])} />}
    </QueryState>}
    <Modal open={modal} title={t("确认续租租金逐件归属")} onCancel={() => { if (!busy) setModal(false); }} onConfirm={() => run(false)}
      confirmLoading={busy} okButtonProps={{ disabled: !canConfirm || !reason.trim() || !rows || !sourceRows || sources.isFetching || records.isFetching || preview.isFetching
        || prepared?.status !== "preview" || !options.some(row => row.extensionId === chosen) || Boolean(pending?.pending || pending?.blocked) }}
      cancelButtonProps={{ disabled: busy }} closable={!busy}>
      <p>{t("只确认原已入账净租金的经营归属，服务与履约费用单列；不执行收费或退款。")}</p>
      {prepared?.status === "preview" && <><p>{prepared.source.feeStartAt} → {prepared.source.feeEndAt} · {money(prepared.source.rentalDelta)}</p>{renderLines(prepared.lines)}</>}
      <label>{t("确认原因")}<Input.TextArea value={reason} maxLength={500} disabled={busy} onChange={event => setReason(event.target.value)} /></label>
    </Modal>
  </ListSection>;
}
