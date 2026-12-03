
import { useRef, useState } from "react";
import { RENT_CASH_RECONCILE, rentCashTargetKey, type RentCashTarget, type ConfirmedRentCash, type RentCashCommand, type RentCashReceipt } from "@rental-os/rental-core";
import { useLocale } from "@rental-os/platform-admin/locale";
import { Alert, Button, Input, Modal, Select, Table } from "@rental-os/platform-admin/ui";
import { rentalOrderSessionIdentity, rentalOrderSessionScope, useRentalOrderContext } from "./page-context";
import { OrderMoney } from "./OrderDetailSummary";

type Reference = { orderId: string; operationId: string; kind: RentCashCommand["kind"] };
type Target = { kind: "allocate" } | { kind: "reverse"; allocationId: string };

export function OrderRentCashReconciliation({ orderId, scopeKey, cash, refresh }: {
  orderId: string; scopeKey: string; cash?: ConfirmedRentCash; refresh(): Promise<void>;
}) {
  const context = useRentalOrderContext(), { session, runtime, references } = context, { t } = useLocale();
  const canWrite = session.hasPermission(RENT_CASH_RECONCILE);
  const scope = rentalOrderSessionScope(session);
  const key = scope ? `rental:rent-cash:v1:${scope}:${orderId}` : "";
  const path = `/rental/v1/orders/${encodeURIComponent(orderId)}/original-rent-attribution/cash`;
  const latest = useRef(cash);
  latest.current = cash;
  const [dialog, setDialog] = useState<{ target: Target; basis: ConfirmedRentCash }>();
  const [eventId, setEventId] = useState<string>(), [targetKey, setTargetKey] = useState<string>();
  const [amount, setAmount] = useState(""), [evidence, setEvidence] = useState(""), [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState("");
  const [, rerender] = useState(0);
  let storage: Storage | undefined;
  try { storage = globalThis.localStorage; } catch { storage = undefined; }
  const available = Boolean(key && storage && globalThis.navigator?.locks);
  const read = () => references.read(storage, key, value => {
    const ref = value as Reference | undefined;
    return ref?.orderId === orderId && (ref.kind === "allocate" || ref.kind === "reverse")
      && typeof ref.operationId === "string" && /^[A-Za-z0-9_-]{1,128}$/u.test(ref.operationId) ? ref : null;
  });
  const pending = available ? read() : undefined;
  const sheet = cash?.reconciliation;
  const options = sheet?.events.filter(row => row.remaining > 0) ?? [];
  const reversed = new Set(sheet?.entries.flatMap(row => row.kind === "reverse" ? [row.allocationId] : []));
  const source = options.find(row => row.id === eventId);
  const line = sheet?.lines.find(row => rentCashTargetKey(row) === targetKey);
  const value = /^\d{1,10}(?:\.\d{1,2})?$/u.test(amount.trim()) ? Number(amount) : 0;
  const limit = source && line ? Math.min(source.remaining, source.action === "refund" ? line.refundable : line.collectable) : 0;
  const valid = Boolean(dialog && dialog.basis === cash && reason.trim() && (dialog.target.kind === "reverse"
    || (eventId && line && value > 0 && value <= limit && evidence.trim())));
  const targetLabel = (row: { quoteLine: number; target?: RentCashTarget }) =>
    `${t(row.target?.kind === "exchange" ? "换货租金" : row.target?.kind === "extension" ? "续租租金" : "原报价租金")}${row.target ? ` ${row.target.id}` : ""} · ${t("报价行")} ${row.quoteLine}`;

  const assertCurrent = () => {
    const current = context.getSession();
    if (!current.authenticated || !current.sessionVerified
      || rentalOrderSessionIdentity(current, runtime.currentSessionEpoch()) !== scopeKey)
      throw new Error(t("订单范围已变化"));
    return current;
  };
  const complete = (ref: Reference, result: RentCashReceipt) => {
    assertCurrent();
    if (result.status === "unknown" || result.orderId !== ref.orderId || result.operationId !== ref.operationId || result.kind !== ref.kind)
      throw new Error(t("原资金归属结果待核，请查询原操作"));
    references.clear(storage, key, ref);
    setNotice(result.status === "committed" ? t("原资金归属已记账") : result.message);
  };
  const run = async (recover: boolean) => {
    if (!available || busy) return;
    setBusy(true); setNotice("");
    try {
      await navigator.locks.request(key, { ifAvailable: true }, async lock => {
        if (!lock) throw new Error(t("另一个页面正在办理原资金归属"));
        const current = assertCurrent(), state = read();
        if (state.blocked) throw new Error(t("原资金归属引用无法核对"));
        if (recover) {
          if (state.pending) complete(state.pending, await context.requestOriginal<RentCashReceipt>(
            `${path}/operations/${encodeURIComponent(state.pending.operationId)}`));
          return;
        }
        if (!current.hasPermission(RENT_CASH_RECONCILE) || state.pending || !valid || !dialog || !sheet || latest.current !== dialog.basis)
          throw new Error(t("资金归属依据已变化，请刷新原订单"));
        const { target, basis } = dialog;
        const ref: Reference = { orderId, kind: target.kind, operationId: crypto.randomUUID() };
        const common = { orderUpdatedAt: basis.orderUpdatedAt, expectedSequence: sheet.entries.length,
          operationId: ref.operationId, reason: reason.trim() };
        const data: RentCashCommand = target.kind === "reverse"
          ? { ...common, kind: "reverse", allocationId: target.allocationId }
          : { ...common, kind: "allocate", eventId: eventId!, quoteLine: line!.quoteLine,
              ...(line!.target ? { target: line!.target } : {}), amount: value, evidence: evidence.trim() };
        references.retain(storage, key, ref);
        rerender(v => v + 1);
        complete(ref, await context.requestOriginal<RentCashReceipt>(`${path}/commands`, { method: "post", data }));
      });
      setDialog(undefined);
      await refresh();
    } catch (error) { setNotice(error instanceof Error ? error.message : t("原资金归属结果待核，请查询原操作")); }
    finally { setBusy(false); rerender(v => v + 1); }
  };
  const open = (target: Target) => {
    if (!cash || !available || pending?.pending || pending?.blocked) return;
    setEventId(undefined); setTargetKey(undefined); setAmount(""); setEvidence(""); setReason("");
    setDialog({ target, basis: cash });
  };
  const money = (value: number) => <OrderMoney value={value} currency={cash?.currency} />;
  return <>
    {notice && <p role="status">{notice}</p>}
    {pending?.pending && <Button loading={busy} onClick={() => void run(true)}>{t("核对原资金归属操作")}</Button>}
    {pending?.blocked && <Alert type="warning" title={t("原资金归属引用无法核对")} />}
    {sheet && <>
      {canWrite && !available && <Alert type="warning" title={t("当前浏览器无法可靠保留原归集操作")} />}
      {canWrite && sheet.canAllocate && options.length > 0 && <Button
        disabled={!available || busy || Boolean(pending?.pending || pending?.blocked)}
        onClick={() => open({ kind: "allocate" })}>{t("登记现金归属")}</Button>}
      <p>{t("现金归属只采用已确认租金；服务费、保证金和未归属余额单独保留。")}</p>
      <Table rowKey={rentCashTargetKey} dataSource={sheet.lines} pagination={{ pageSize: 10 }} scroll={{ x: 720 }} columns={[
        { title: t("租金来源"), render: (_, row) => targetLabel(row) },
        { title: t("确认租金金额"), render: (_, row) => money(row.amount) },
        { title: t("实收归属"), render: (_, row) => money(row.collected) },
        { title: t("实退归属"), render: (_, row) => money(row.refunded) }
      ]} expandable={{ rowExpandable: row => row.assets.length > 0, expandedRowRender: row =>
        <Table rowKey="assetId" dataSource={row.assets} pagination={false} scroll={{ x: 440 }} columns={[
          { title: t("资产编号"), render: (_, asset) => asset.assetNo ?? asset.assetId },
          { title: t("实收归属"), render: (_, asset) => money(asset.collected) },
          { title: t("实退归属"), render: (_, asset) => money(asset.refunded) },
          { title: t("净实收归属"), render: (_, asset) => money(asset.net) }
        ]} /> }} />
      {sheet.entries.length > 0 && <details><summary>{t("现金归属履历")}</summary>
        <Table rowKey="id" dataSource={[...sheet.entries].reverse()} pagination={{ pageSize: 10 }} scroll={{ x: 900 }} columns={[
          { title: t("归属记录号"), dataIndex: "id" },
          { title: t("原资金流水号"), dataIndex: "eventId" },
          { title: t("租金来源"), render: (_, row) => targetLabel(row) },
          { title: t("金额"), render: (_, row) => money(row.amount) },
          { title: t("凭证依据"), render: (_, row) => row.kind === "allocate" ? row.evidence : row.allocationId },
          { title: t("确认原因"), dataIndex: "reason" },
          { title: t("时间"), dataIndex: "recordedAt" },
          { title: t("操作"), render: (_, row) => row.kind === "reverse" ? t("追加撤销")
            : reversed.has(row.id) ? t("已撤销") : canWrite && sheet.canReverse ? <Button
              disabled={!available || busy || Boolean(pending?.pending || pending?.blocked)}
              onClick={() => open({ kind: "reverse", allocationId: row.id })}>{t("撤销归属")}</Button> : null }
        ]} />
      </details>}
    </>}
    {dialog && <Modal open title={t(dialog.target.kind === "reverse" ? "撤销归属" : "登记现金归属")}
      closable={!busy} onCancel={() => { if (!busy) setDialog(undefined); }} onConfirm={() => run(false)}
      confirmLoading={busy} okButtonProps={{ disabled: !valid || Boolean(pending?.pending || pending?.blocked) }}
      cancelButtonProps={{ disabled: busy }}>
      {dialog.basis !== cash && <Alert type="warning" title={t("资金归属依据已变化，请刷新原订单")} />}
      {dialog.target.kind === "allocate" ? <>
        <p><Select aria-label={t("原资金流水号")} placeholder={t("原资金流水号")} value={eventId} onChange={setEventId}
          disabled={busy} options={options.map(row => ({ value: row.id,
            label: `${row.id} · ${t(row.action === "refund" ? "实退" : "实收")} · ${row.remaining.toFixed(2)} ${cash?.currency}` }))} /></p>
        <p><Select aria-label={t("选择租金来源")} placeholder={t("选择租金来源")} value={targetKey} onChange={setTargetKey}
          disabled={busy} options={sheet?.lines.map(row => ({ value: rentCashTargetKey(row), label: targetLabel(row),
            disabled: Boolean(source && (source.action === "refund" ? row.refundable : row.collectable) <= 0) }))} /></p>
        {line && line.amount < 0 && <p>{t("租金核减仅可关联原实退，实际退款仍由原资金流程办理。")}</p>}
        {source && line && <p>{t("本次可归属金额")} {money(limit)}</p>}
        <label>{t("金额")}<Input inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} maxLength={13} disabled={busy} /></label>
        <label>{t("凭证依据")}<Input value={evidence} onChange={event => setEvidence(event.target.value)} maxLength={191} disabled={busy} /></label>
      </> : <p>{t("本次只撤销现金归属，保留原流水和办理记录。")}</p>}
      <label>{t("确认原因")}<Input.TextArea value={reason} onChange={event => setReason(event.target.value)} maxLength={500} disabled={busy} /></label>
    </Modal>}
  </>;
}
