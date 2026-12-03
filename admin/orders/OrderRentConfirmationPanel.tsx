import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RENTAL_REVENUE_CONFIRM, RENTAL_REVENUE_VIEW, type ConfirmedRent, type OrderRentBasis,
  type RentConfirmationReceipt } from "@rental-os/rental-core";
import { QueryState } from "@rental-os/platform-admin/core";
import { useLocale } from "@rental-os/platform-admin/locale";
import { Alert, Button, Input, ListSection, Modal, Select, Table } from "@rental-os/platform-admin/ui";
import { rentalOrderSessionIdentity, rentalOrderSessionScope, useRentalOrderContext } from "./page-context";
import { OrderMoney } from "./OrderDetailSummary";

type Reference = { orderId: string; quoteLine: number; operationId: string; previewToken: string };

export function OrderRentConfirmationPanel({ orderId, scopeKey, basis, refreshBasis }: {
  orderId: string; scopeKey: string; basis?: OrderRentBasis; refreshBasis(): Promise<unknown>;
}) {
  const context = useRentalOrderContext(), { session, api, runtime, references } = context, { t } = useLocale();
  const queryClient = useQueryClient();
  const canSeeAssets = session.hasPermission("rental-core:asset:view") || session.hasPermission("rental-core:asset:manage");
  const canRead = canSeeAssets && session.hasPermission(RENTAL_REVENUE_VIEW) && session.hasPermission("rental-os:order:view");
  const canConfirm = canRead && session.hasPermission(RENTAL_REVENUE_CONFIRM);
  const originalPath = `/rental/v1/orders/${encodeURIComponent(orderId)}/original-rent-attribution`;
  const browserScope = rentalOrderSessionScope(session);
  const journalKey = browserScope ? `rental:confirmed-rent:v1:${browserScope}:${orderId}` : "";
  const [target, setTarget] = useState<{ line: number; token: string }>();
  const [chosenLine, setChosenLine] = useState<number>();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState("");
  const [, changed] = useState(0);
  let storage: Storage | undefined;
  try { storage = globalThis.localStorage; } catch { storage = undefined; }
  const read = () => references.read(storage, journalKey, value => {
    const ref = value as Reference | undefined;
    return ref?.orderId === orderId && Number.isSafeInteger(ref.quoteLine) && ref.quoteLine > 0 && ref.quoteLine <= 200
      && typeof ref.operationId === "string" && /^[A-Za-z0-9_-]{1,128}$/u.test(ref.operationId)
      && typeof ref.previewToken === "string" && /^[0-9a-f]{64}$/u.test(ref.previewToken) ? ref : null;
  });
  const query = useQuery({
    queryKey: ["rental-core", "confirmed-rent", orderId, scopeKey],
    enabled: canRead, retry: false, refetchOnMount: "always",
    queryFn: async ({ signal }) => {
      const rows = await api.confirmedOriginalRent(orderId, { signal });
      if (signal.aborted || rows.some(row => row.orderId !== orderId)) throw new Error(t("订单范围已变化"));
      return rows;
    }
  });
  const assertCurrent = () => {
    const current = context.getSession();
    if (!current.authenticated || !current.sessionVerified || rentalOrderSessionIdentity(current, runtime.currentSessionEpoch()) !== scopeKey)
      throw new Error(t("订单范围已变化"));
  };
  const available = Boolean(journalKey && storage && globalThis.navigator?.locks);
  const pending = canRead && available ? read() : undefined;
  const rows = canRead && !query.isFetching && !query.isError ? query.data : undefined;
  const completed = new Set(rows?.map(row => row.quoteLine) ?? []);
  const options = Object.entries(basis?.previewTokens ?? {}).filter(([line]) => !completed.has(Number(line)));
  const selectedToken = options.find(([line]) => Number(line) === chosenLine)?.[1];
  const preview = basis?.assetAttributions.find(row => row.quoteLine === target?.line);
  const complete = (reference: Reference, result: RentConfirmationReceipt) => {
    assertCurrent();
    if (result.status === "unknown" || result.orderId !== reference.orderId || result.operationId !== reference.operationId
      || result.quoteLine !== reference.quoteLine || result.status === "committed" && result.previewToken !== reference.previewToken)
      throw new Error(t("原归集结果待核，请按原操作继续查询"));
    references.clear(storage, journalKey, reference);
    setNotice(result.status === "committed" ? t("原租金分摊已确认") : result.message);
  };
  const run = async (recover: boolean) => {
    if (!available || busy) return;
    setBusy(true); setNotice("");
    try {
      assertCurrent();
      await navigator.locks.request(journalKey, { ifAvailable: true }, async lock => {
        if (!lock) throw new Error(t("另一个页面正在办理原租金归集"));
        assertCurrent();
        const state = read();
        if (state.blocked) throw new Error(t("原归集引用无法核对"));
        if (recover) {
          if (!state.pending) return;
          complete(state.pending, await context.requestOriginal<RentConfirmationReceipt>(
            `${originalPath}/operations/${encodeURIComponent(state.pending.operationId)}`));
          return;
        }
        if (!canConfirm || state.pending || !target || !reason.trim() || !rows
          || basis?.previewTokens[target.line] !== target.token || completed.has(target.line)) return;
        const ref = { orderId, quoteLine: target.line, previewToken: target.token, operationId: crypto.randomUUID() };
        references.retain(storage, journalKey, ref);
        changed(value => value + 1);
        complete(ref, await context.requestOriginal<RentConfirmationReceipt>(`${originalPath}/confirm`, {
          method: "post", data: { quoteLine: ref.quoteLine, previewToken: ref.previewToken, operationId: ref.operationId,
            reason: reason.trim(), confirmed: true }
        }));
      });
      setTarget(undefined); setChosenLine(undefined); setReason("");
      await Promise.allSettled([query.refetch(), refreshBasis(),
        queryClient.invalidateQueries({ queryKey: ["rental-core", "order", orderId, "funding", "confirmed-rent-cash", scopeKey] }),
        queryClient.invalidateQueries({ queryKey: ["rental-core", "order", orderId, "exchange-rent-adjustments", scopeKey] })]);
    } catch (error) { setNotice(error instanceof Error ? error.message : t("原归集结果待核，请按原操作继续查询")); }
    finally { setBusy(false); changed(value => value + 1); }
  };
  if (!canRead) return null;
  return <ListSection title={t("已确认的原租金分摊")}>
    {notice && <p role="status">{notice}</p>}
    {pending?.pending && <Button loading={busy} onClick={() => void run(true)}>{t("核对原归集操作")}</Button>}
    {pending?.blocked && <Alert type="warning" title={t("原归集引用无法核对")} />}
    {canConfirm && !available && <Alert type="warning" title={t("当前浏览器无法可靠保留原归集操作")} />}
    <QueryState loading={query.isFetching} error={query.error} onRetry={() => query.refetch()}>
      {rows && <Table<ConfirmedRent> rowKey="quoteLine" dataSource={rows} pagination={false} scroll={{ x: 520 }} columns={[
        { title: t("报价行"), dataIndex: "quoteLine" },
        { title: t("原始净租金"), render: (_, row) => <OrderMoney value={row.amount} currency={row.currency} /> },
        { title: t("确认原因"), dataIndex: "reason" }
      ]} expandable={{ expandedRowRender: row => <Table rowKey="assetId" dataSource={row.assets} pagination={false} columns={[
        { title: t("资产编号"), render: (_, asset) => asset.assetNo ?? asset.assetId },
        { title: t("已确认归属"), render: (_, asset) => <OrderMoney value={asset.amount} currency={row.currency} /> }
      ]} /> }} />}
    </QueryState>
    {canConfirm && rows && options.length > 0 && <>
      <Select aria-label={t("选择报价行")} placeholder={t("选择报价行")} value={chosenLine} onChange={setChosenLine}
        options={options.map(([line]) => ({ label: `${t("报价行")} ${line}`, value: Number(line) }))} />
      <Button disabled={!available || busy || Boolean(pending?.pending || pending?.blocked) || !selectedToken}
        onClick={() => { if (chosenLine && selectedToken) { setReason(""); setTarget({ line: chosenLine, token: selectedToken }); } }}>
        {t("确认报价行分摊")}
      </Button>
    </>}
    <Modal open={Boolean(target)} title={t("确认原租金逐件分摊")} onCancel={() => { if (!busy) setTarget(undefined); }}
      onConfirm={() => run(false)} confirmLoading={busy} okButtonProps={{ disabled: !reason.trim() || Boolean(pending?.pending) }}
      cancelButtonProps={{ disabled: busy }} closable={!busy}>
      <p>{t("确认后保存该报价行的资产区间、金额和尾差。")}</p>
      {preview?.status === "preview" && <p>{t("报价行")} {preview.quoteLine} · <OrderMoney value={preview.amount} currency={basis?.currency} /></p>}
      <label>{t("确认原因")}<Input.TextArea value={reason} onChange={event => setReason(event.target.value)} maxLength={500} disabled={busy} /></label>
    </Modal>
  </ListSection>;
}
