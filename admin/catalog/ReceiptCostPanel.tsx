import { CostAsOf } from "./CostAsOf";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { InputNumber } from "antd";
import { QueryState } from "@rental-os/platform-admin/core";
import { useLocale } from "@rental-os/platform-admin/locale";
import { ActionButton, Alert, App, Button, Checkbox, DatePicker, Drawer, Form, Input, ListSection, RecordFacts, SaveButton, Table } from "@rental-os/platform-admin/ui";
import { nextReceiptCostStatus, RECEIPT_COST_ACTIONS, receiptCostCommandSchema, type ReceiptCostAction, type ReceiptCostRecord, type ReceiptCostView } from "@rental-os/rental-core";
import { useOrderEditor } from "../orders/useOrderEditor";
import { businessDateBinding } from "../business-date";
import { createReceiptCostRecovery } from "./receipt-cost-operation";
import type { RentalCatalogPageContext } from "./page-context";

export interface CostTarget {
  acquisitionId: string; acquisitionRevision: number; claimId: string;
  amount: number | null; currency: string; active: boolean; timeZone: string;
}
type Values = { capital?: number | null; expense?: number | null; serviceFrom?: string; serviceTo?: string; evidence?: string; reason: string; confirmed?: boolean };
const actions: Record<ReceiptCostAction, string> = { save: "保存成本草稿", submit: "提交核对", confirm: "确认实收成本", return_draft: "退回补件", correct: "追加成本更正" };
const statuses = { draft: "草稿", pending_review: "待核对", confirmed: "已确认" };

export function ReceiptCostPanel({ context, target, onClose, assertRead, assertTarget, canWrite }: {
  context: RentalCatalogPageContext; target?: CostTarget; onClose(): void; assertRead(): void; assertTarget(target: CostTarget): void; canWrite(action: ReceiptCostAction): boolean;
}) {
  const { t, locale } = useLocale(), { message } = App.useApp(), cache = useQueryClient();
  const { api, scopeKey, operationScopeKey } = context;
  const live = useRef({ target, assertRead, assertTarget, canWrite });
  live.current = { target, assertRead, assertTarget, canWrite };
  const mounted = useRef(false), [, redraw] = useState(0);
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const current = () => {
    if (!mounted.current) throw new DOMException("Aborted", "AbortError");
    live.current.assertRead();
  };
  const recovery = useMemo(() => {
    let storage: Storage | undefined, locks: LockManager | undefined;
    try { storage = window.localStorage; locks = navigator.locks; } catch { /* UI reports missing durable storage. */ }
    return createReceiptCostRecovery({ storage, locks, scopeKey: operationScopeKey, api, assertCurrent: current,
      changed: () => { if (mounted.current) redraw(value => value + 1); } });
  }, [api, scopeKey, operationScopeKey]);
  useEffect(() => {
    const changed = (event: StorageEvent) => { if (!event.key || event.key === recovery.key) redraw(value => value + 1); };
    window.addEventListener("storage", changed); return () => window.removeEventListener("storage", changed);
  }, [recovery]);
  const pending = recovery.read();
  const check = (original: CostTarget) => {
    current();
    if (live.current.target !== original) throw new DOMException("Aborted", "AbortError");
    live.current.assertTarget(original);
  };
  const key = ["rental-core", "receipt-cost", scopeKey, target?.claimId, target?.acquisitionRevision];
  const query = useQuery({ queryKey: key, enabled: Boolean(target), retry: false, staleTime: 0, refetchOnMount: "always",
    queryFn: async ({ signal }) => {
      if (!target) throw new DOMException("Aborted", "AbortError");
      check(target);
      const view = await api.receiptCost(target.claimId, { signal });
      check(target);
      if (signal.aborted || view.record && (view.record.id !== target.claimId || view.record.source.acquisitionId !== target.acquisitionId))
        throw new DOMException("Aborted", "AbortError");
      return view;
    } });
  const view = target && !query.isFetching && !query.isError ? query.data : undefined;
  const snapshot = useRef(view); snapshot.current = view;
  const [form] = Form.useForm<Values>(), [editing, setEditing] = useState<{ target: CostTarget; view: ReceiptCostView; action: ReceiptCostAction; serial: number }>();
  const serial = useRef(0);
  const editor = editing && editing.target === target && editing.view === view ? editing : undefined;
  const blocked = Boolean(pending.pending || pending.blocked || pending.unavailable);
  const allowed = (subject: CostTarget, original: ReceiptCostView, action: ReceiptCostAction) =>
    live.current.canWrite(action) && Boolean(nextReceiptCostStatus(action, original.record?.status))
    && (action === "return_draft" || subject.active && subject.amount !== null);
  const assertWrite = (subject: CostTarget, original: ReceiptCostView, action: ReceiptCostAction) => {
    check(subject);
    if (snapshot.current !== original || !allowed(subject, original, action)) throw new Error(t("实收成本或授权已变化，请重新核对"));
  };
  const refresh = () => cache.invalidateQueries({ queryKey: ["rental-core", "receipt-cost", scopeKey] }, { throwOnError: true });
  const reportError = (error: unknown) => { if (mounted.current) message.error(error instanceof Error ? t(error.message) : t("操作失败")); };
  const edit = useOrderEditor({ form, identity: editor ? JSON.stringify([scopeKey, editor.target.claimId, editor.serial]) : undefined,
    disabled: !editor || blocked || !canWrite(editor.action), onError: reportError, onSave: async values => {
      if (!editor) throw new Error(t("实收成本或授权已变化，请重新核对"));
      const { target: subject, view: original, action } = editor;
      assertWrite(subject, original, action);
      const allocations = (["capital", "expense"] as const).flatMap(classification => {
        const amount = values[classification]; return amount == null ? [] : [{ classification, amount }];
      });
      const expectedRevision = original.record?.revision ?? 0;
      const parsed = receiptCostCommandSchema(action).safeParse({ operationId: "prepare", expectedRevision,
        source: { acquisitionId: subject.acquisitionId, acquisitionRevision: subject.acquisitionRevision, claimId: subject.claimId },
        confirmed: values.confirmed, reason: values.reason,
        ...(action === "save" || action === "correct" ? { fields: { allocations, serviceFrom: values.serviceFrom, serviceTo: values.serviceTo, evidence: values.evidence } } : {}) });
      if (!parsed.success) throw new Error(t("请核对成本分类、服务期间及证据"));
      if ((action === "save" || action === "correct") && allocations.reduce((total, item) => total + Math.round(item.amount * 100), 0) !== Math.round(subject.amount! * 100))
        throw new Error(t("成本分类合计须等于原实收金额"));
      const result = await recovery.execute(subject.claimId, action, expectedRevision, () => assertWrite(subject, original, action),
        operationId => api.receiptCostCommand(subject.claimId, action, { ...parsed.data, operationId }));
      current(); setEditing(undefined);
      if (result.status === "rejected") message.error(t(result.message)); else message.success(t("实收成本已登记"));
      await refresh();
    } });
  const boundForm = useMemo(() => ({ ...form, validateFields: edit.validate }), [form, edit.key]);
  const open = (action: ReceiptCostAction) => {
    if (!target || !view || blocked) return;
    assertWrite(target, view, action);
    const fields = view.record?.fields;
    form.resetFields();
    form.setFieldsValue({ capital: fields?.allocations.find(row => row.classification === "capital")?.amount,
      expense: fields?.allocations.find(row => row.classification === "expense")?.amount, serviceFrom: fields?.serviceFrom,
      serviceTo: fields?.serviceTo, evidence: fields?.evidence });
    setEditing({ action, target, view, serial: ++serial.current });
  };
  const time = (value: string) => new Intl.DateTimeFormat(locale, { timeZone: target!.timeZone, dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
  const money = (amount: number, currency: string) => new Intl.NumberFormat(locale, { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount);
  const facts = (record: ReceiptCostRecord) => <RecordFacts items={[
    { key: "revision", label: t("原凭证修订"), value: record.source.acquisitionRevision },
    { key: "total", label: t("实收份额金额"), value: money(record.source.amount, record.source.currency) },
    ...record.fields.allocations.map(row => ({ key: row.classification, label: t(row.classification === "capital" ? "资本化成本" : "日常费用"), value: money(row.amount, record.source.currency) })),
    { key: "period", label: t("成本服务期间"), value: time(record.fields.serviceFrom) + " – " + time(record.fields.serviceTo) },
    { key: "reference", label: t("核对依据"), value: record.fields.evidence },
    { key: "actor", label: t("办理人"), value: record.recordedBy }, { key: "at", label: t("实际登记时间"), value: time(record.recordedAt) }
  ]}/>;
  return <>
    {(pending.blocked || pending.unavailable) && <Alert type="warning" title={t("当前浏览器无法可靠保存实收成本原操作")} />}
    {pending.pending && <Alert type="warning" title={t("实收成本原操作待核对")} description={pending.pending.operationId}
      action={<ActionButton label={t("核对原操作")} onAction={async () => { const result = await recovery.recover(); current();
        if (result.status === "rejected") message.error(t(result.message)); else message.success(t("实收成本已登记"));
        setEditing(undefined); await refresh(); }} />} />}
    <Drawer open={Boolean(target)} onClose={() => edit.dismiss(() => { setEditing(undefined); onClose(); })} title={t("实收取得成本")}>
      {target && <><p>{t("接收关联标识")} · {target.claimId}</p><p>{t("实收份额金额")} · {target.amount === null ? t("待核实") : money(target.amount, target.currency)}</p>
        <QueryState loading={query.isFetching || query.isLoading} error={query.error} onRetry={() => query.refetch({ throwOnError: true })}>
          {view && <><p>{view.record ? t(statuses[view.record.status]) : t("尚未登记成本")}</p>{view.record && facts(view.record)}
            <CostAsOf key={JSON.stringify(key)} queryKey={key} id={target.claimId} timeZone={target.timeZone} render={facts}
              read={async (at, signal) => { check(target); const result = await api.receiptCostAt(target.claimId, at, { signal }); check(target); return result; }} />
            {RECEIPT_COST_ACTIONS.filter(action => allowed(target, view, action)).map(action =>
              <Button key={action} disabled={blocked || Boolean(editor)} onClick={() => open(action)}>{t(actions[action])}</Button>)}
            {view.history.length > 0 && <Table rowKey={row => row.after.revision} dataSource={view.history} pagination={{ pageSize: 10 }} columns={[
              { title: t("修订"), render: (_v, row) => row.after.revision }, { title: t("动作"), render: (_v, row) => t(actions[row.action]) },
              { title: t("办理原因"), dataIndex: "reason" }]} expandable={{ expandedRowRender: row => <><p>{t("原操作号")} · {row.operationId}</p>
                <ListSection title={t("修订后")}>{facts(row.after)}</ListSection>{row.before && <ListSection title={t("修订前")}>{facts(row.before)}</ListSection>}</> }} />}
            {view.historyTruncated && <p>{t("仅显示最近50次修订，更早原记录仍保留。")}</p>}
          </>}
        </QueryState></>}
    </Drawer>
    <Drawer open={Boolean(editor)} title={editor && t(actions[editor.action])} onClose={() => edit.dismiss(() => setEditing(undefined))}
      footer={<SaveButton label={t("确认提交")} form={boundForm} pending={edit.busy} disabled={!editor || blocked || !canWrite(editor.action)} onSave={edit.submit} />}>
      {editor && <Form form={form} {...edit.formProps} layout="vertical" preserve={false}>
        {(editor.action === "save" || editor.action === "correct") && <>
          <p>{t("实收份额金额")} · {money(editor.target.amount!, editor.target.currency)}</p>
          {(["capital", "expense"] as const).map(name => <Form.Item key={name} name={name} label={t(name === "capital" ? "资本化成本" : "日常费用")}>
            <InputNumber min={0} max={editor.target.amount!} precision={2} /></Form.Item>)}
          {(["serviceFrom", "serviceTo"] as const).map(name => <Form.Item key={name} name={name} label={t(name === "serviceFrom" ? "服务开始" : "服务结束") + " (" + editor.target.timeZone + ")"}
            {...businessDateBinding(editor.target.timeZone, editor.view.record?.fields[name])} rules={[{ required: true }]}>
            <DatePicker needConfirm showTime={{ format: "HH:mm" }} format="YYYY-MM-DD HH:mm" showNow={false}/></Form.Item>)}
          <Form.Item name="evidence" label={t("核对依据")} rules={[{ required: true, whitespace: true }]}><Input.TextArea maxLength={1000} rows={2}/></Form.Item>
        </>}
        <Form.Item name="reason" label={t("办理原因")} rules={[{ required: true, whitespace: true }]}><Input.TextArea rows={2} maxLength={500}/></Form.Item>
        <Form.Item name="confirmed" valuePropName="checked" rules={[{ validator: async (_rule, value) => { if (value !== true) throw new Error(t("请确认本次办理")); } }]}>
          <Checkbox>{t("已核对本次内容与依据")}</Checkbox></Form.Item>
      </Form>}
    </Drawer>
  </>;
}
