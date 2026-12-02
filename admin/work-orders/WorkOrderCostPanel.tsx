import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { InputNumber } from "antd";
import { QueryState } from "@rental-os/platform-admin/core";
import { useLocale } from "@rental-os/platform-admin/locale";
import { ActionButton, Alert, App, Button, Checkbox, Select, DatePicker, Drawer, Form, Input, ListSection, RecordFacts, SaveButton, Table } from "@rental-os/platform-admin/ui";
import { RENTAL_CURRENCY_CODES, type RentalWorkOrder, type WorkCostFields, nextReceiptCostStatus, RECEIPT_COST_ACTIONS, workCostCommandSchema, type ReceiptCostAction, type WorkCostRecord, type WorkCostView } from "@rental-os/rental-core";
import { useOrderEditor } from "../orders/useOrderEditor";
import { businessDateBinding } from "../business-date";
import { createWorkOrderCostRecovery } from "./work-order-cost-operation";
import type { RentalWorkOrderPageContext } from "./page-context";

type CostTarget = RentalWorkOrder;
type CostRead = WorkCostView & { timeZone: string };
type Values = { currency?: string; lines?: WorkCostFields["lines"]; capital?: number | null; expense?: number | null;
  serviceFrom?: string; serviceTo?: string; evidence?: string; reason: string; confirmed?: boolean };
const actions: Record<ReceiptCostAction, string> = { save: "保存成本草稿", submit: "提交核对", confirm: "确认工单成本", return_draft: "退回补件", correct: "追加成本更正" };
const statuses = { draft: "草稿", pending_review: "待核对", confirmed: "已确认" };

export function WorkOrderCostPanel({ context, target, onClose, assertRead, assertTarget, canWrite }: {
  context: Pick<RentalWorkOrderPageContext, "api" | "scopeKey" | "operationScopeKey">; target?: CostTarget; onClose(): void; assertRead(): void; assertTarget(target: CostTarget): void; canWrite(action: ReceiptCostAction): boolean;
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
    return createWorkOrderCostRecovery({ storage, locks, scopeKey: operationScopeKey, api, assertCurrent: current,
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
  const key = ["rental-core", "work-order-cost", scopeKey, target?.id, target?.updatedAt];
  const query = useQuery({ queryKey: key, enabled: Boolean(target), retry: false, staleTime: 0, refetchOnMount: "always",
    queryFn: async ({ signal }) => {
      if (!target) throw new DOMException("Aborted", "AbortError");
      check(target);
      const view = await api.workOrderCost(target.id, { signal });
      check(target);
      if (signal.aborted || view.record && (view.record.id !== target.id || view.record.source.updatedAt !== target.updatedAt))
        throw new DOMException("Aborted", "AbortError");
      return view;
    } });
  const view = target && !query.isFetching && !query.isError ? query.data : undefined;
  const snapshot = useRef(view); snapshot.current = view;
  const [form] = Form.useForm<Values>(), [editing, setEditing] = useState<{ target: CostTarget; view: CostRead; action: ReceiptCostAction; serial: number }>();
  const serial = useRef(0);
  const editor = editing && editing.target === target && editing.view === view ? editing : undefined;
  const blocked = Boolean(pending.pending || pending.blocked || pending.unavailable);
  const allowed = (subject: CostTarget, original: CostRead, action: ReceiptCostAction) =>
    live.current.canWrite(action) && Boolean(nextReceiptCostStatus(action, original.record?.status))
    && subject.status === "completed";
  const assertWrite = (subject: CostTarget, original: CostRead, action: ReceiptCostAction) => {
    check(subject);
    if (snapshot.current !== original || !allowed(subject, original, action)) throw new Error(t("工单成本或授权已变化，请重新核对"));
  };
  const refresh = () => cache.invalidateQueries({ queryKey: ["rental-core", "work-order-cost", scopeKey] }, { throwOnError: true });
  const reportError = (error: unknown) => { if (mounted.current) message.error(error instanceof Error ? t(error.message) : t("操作失败")); };
  const edit = useOrderEditor({ form, identity: editor ? JSON.stringify([scopeKey, editor.target.id, editor.serial]) : undefined,
    disabled: !editor || blocked || !canWrite(editor.action), onError: reportError, onSave: async values => {
      if (!editor) throw new Error(t("工单成本或授权已变化，请重新核对"));
      const { target: subject, view: original, action } = editor;
      assertWrite(subject, original, action);
      const allocations = (["capital", "expense"] as const).flatMap(classification => {
        const amount = values[classification]; return amount == null ? [] : [{ classification, amount }];
      });
      const expectedRevision = original.record?.revision ?? 0;
      const parsed = workCostCommandSchema(action).safeParse({ operationId: "prepare", expectedRevision,
        workOrderUpdatedAt: subject.updatedAt,
        confirmed: values.confirmed, reason: values.reason,
        ...(action === "save" || action === "correct" ? { fields: { currency: values.currency, lines: values.lines?.map(row => ({ ...row, includedTax: row.includedTax ?? null })), classification: { allocations, serviceFrom: values.serviceFrom, serviceTo: values.serviceTo, evidence: values.evidence } } } : {}) });
      if (!parsed.success) throw new Error(t("请核对结算凭证行、分类合计、服务期间及依据"));
      const result = await recovery.execute(subject.id, action, expectedRevision, () => assertWrite(subject, original, action),
        operationId => api.workOrderCostCommand(subject.id, action, { ...parsed.data, operationId }));
      current(); setEditing(undefined);
      if (result.status === "rejected") message.error(t(result.message)); else message.success(t("工单成本已登记"));
      await refresh();
    } });
  const boundForm = useMemo(() => ({ ...form, validateFields: edit.validate }), [form, edit.key]);
  const open = (action: ReceiptCostAction) => {
    if (!target || !view || blocked) return;
    assertWrite(target, view, action);
    const fields = view.record?.fields.classification;
    form.resetFields();
    form.setFieldsValue({ currency: view.record?.fields.currency, lines: view.record?.fields.lines ?? [], capital: fields?.allocations.find(row => row.classification === "capital")?.amount,
      expense: fields?.allocations.find(row => row.classification === "expense")?.amount, serviceFrom: fields?.serviceFrom,
      serviceTo: fields?.serviceTo, evidence: fields?.evidence });
    setEditing({ action, target, view, serial: ++serial.current });
  };
  const time = (value: string) => new Intl.DateTimeFormat(locale, { timeZone: view!.timeZone, dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
  const money = (amount: number, currency: string) => new Intl.NumberFormat(locale, { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount);
  const facts = (record: WorkCostRecord) => <><RecordFacts items={[
    { key: "order", label: t("工单号"), value: record.source.workNo },
    { key: "approval", label: t("验收人"), value: record.source.reviewedBy },
    { key: "approvedAt", label: t("验收时间"), value: time(record.source.reviewedAt) },
    ...record.fields.classification.allocations.map(row => ({ key: row.classification, label: t(row.classification === "capital" ? "资本化成本" : "日常费用"), value: money(row.amount, record.fields.currency) })),
    { key: "period", label: t("成本服务期间"), value: time(record.fields.classification.serviceFrom) + " – " + time(record.fields.classification.serviceTo) },
    { key: "reference", label: t("核对依据"), value: record.fields.classification.evidence },
    { key: "actor", label: t("办理人"), value: record.recordedBy }, { key: "at", label: t("实际登记时间"), value: time(record.recordedAt) }
  ]}/><Table dataSource={record.fields.lines} pagination={false} rowKey={row => JSON.stringify([row.issuer,row.document,row.line])}
    columns={[{ title: t("签发方"), dataIndex: "issuer" }, { title: t("结算凭证号"), dataIndex: "document" },
      { title: t("凭证行号"), dataIndex: "line" }, { title: t("原行金额"), render: (_, row) => money(row.amount, record.fields.currency) },
      { title: t("其中税额"), render: (_, row) => row.includedTax === null ? t("待核实") : money(row.includedTax, record.fields.currency) }]} /></>;
  return <>
    {(pending.blocked || pending.unavailable) && <Alert type="warning" title={t("当前浏览器无法可靠保存工单成本原操作")} />}
    {pending.pending && <Alert type="warning" title={t("工单成本原操作待核对")} description={pending.pending.operationId}
      action={<ActionButton label={t("核对原操作")} onAction={async () => { const result = await recovery.recover(); current();
        if (result.status === "rejected") message.error(t(result.message)); else message.success(t("工单成本已登记"));
        setEditing(undefined); await refresh(); }} />} />}
    <Drawer open={Boolean(target)} onClose={() => edit.dismiss(() => { setEditing(undefined); onClose(); })} title={t("养护工单成本")}>
      {target && <><p>{t("工单号")} · {target.workNo}</p>
        <QueryState loading={query.isFetching || query.isLoading} error={query.error} onRetry={() => query.refetch({ throwOnError: true })}>
          {view && <><p>{view.record ? t(statuses[view.record.status]) : t("尚未登记成本")}</p>{view.record && facts(view.record)}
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
          <Form.Item name="currency" label={t("币种")} rules={[{ required: true }]}>
            <Select disabled={editor.action === "correct"} options={RENTAL_CURRENCY_CODES.map(value => ({ value, label: value }))} />
          </Form.Item>
          <Form.List name="lines">{(rows, { add, remove }) => <>
            {rows.map(row => <ListSection key={row.key} title={t("结算凭证行")} extra={<Button onClick={() => remove(row.name)}>{t("移除此行")}</Button>}>
              {([["issuer","签发方"],["document","结算凭证号"],["line","凭证行号"]] as const).map(([field,label]) =>
                <Form.Item key={field} name={[row.name, field]} label={t(label)} rules={[{ required: true, whitespace: true }]}>
                  <Input maxLength={191} /></Form.Item>)}
              <Form.Item name={[row.name,"amount"]} label={t("原行金额")} rules={[{ required: true }]}><InputNumber min={0} precision={2} /></Form.Item>
              <Form.Item name={[row.name,"includedTax"]} label={t("其中税额")}><InputNumber min={0} precision={2} /></Form.Item>
            </ListSection>)}
            <Button disabled={rows.length >= 30} onClick={() => add({ includedTax: null })}>{t("添加凭证行")}</Button>
          </>}</Form.List>
          {(["capital", "expense"] as const).map(name => <Form.Item key={name} name={name} label={t(name === "capital" ? "资本化成本" : "日常费用")}>
            <InputNumber min={0} max={1_000_000_000} precision={2} /></Form.Item>)}
          {(["serviceFrom", "serviceTo"] as const).map(name => <Form.Item key={name} name={name} label={t(name === "serviceFrom" ? "服务开始" : "服务结束") + " (" + editor.view.timeZone + ")"}
            {...businessDateBinding(editor.view.timeZone, editor.view.record?.fields.classification[name])} rules={[{ required: true }]}>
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
