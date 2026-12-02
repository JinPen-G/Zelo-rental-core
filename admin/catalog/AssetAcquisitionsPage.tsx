// 公共UI入口尚无数字输入；沿原商品/营销表单显式使用AntD兼容字段。
import { InputNumber } from "antd";
/** 取得凭证列表与登记详情复用原会话/表单；每个命令固定修订与原键，未知结果仅回读。 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { corePageKey, resolveCorePageLocation } from "@rental-os/core-contracts";
import { CorePage, QueryState, useCorePageHost, type CoreAdminPageAction } from "@rental-os/platform-admin/core";
import { useLocale } from "@rental-os/platform-admin/locale";
import { ActionButton, Alert, App, Button, Checkbox, Drawer, Form, Input, ListSection, RecordDetailLayout,
  RecordDetailStack, RecordFacts, SaveButton, Select, Table, Tabs } from "@rental-os/platform-admin/ui";
import { acquisitionActionSchema, acquisitionDeclaredAmount, type AcquisitionAction, type AcquisitionEvent,
  type AcquisitionFields as Fields, type AssetAcquisition } from "@rental-os/rental-core";
import { useOrderEditor } from "../orders/useOrderEditor";
import { RENTAL_CATALOG_PAGES } from "./pages";
import type { RentalCatalogPageContext } from "./page-context";
import { AcquisitionFields, acquisitionSources, newAcquisitionLine } from "./AcquisitionFields";
import { ReceiptCostPanel, type CostTarget } from "./ReceiptCostPanel";
import { AcquisitionCostBasisPanel } from "./AcquisitionCostBasisPanel";
import { AcquisitionEvidencePanel } from "./AcquisitionEvidencePanel";
import { createAcquisitionRecovery } from "./asset-acquisition-operation";
const statusNames = { draft: "草稿", pending_review: "待核对", confirmed: "已确认", cancelled: "已取消" };
const actionNames: Record<AcquisitionAction, string> = { save: "保存草稿", submit: "提交核对", return_draft: "退回补件", confirm: "确认凭证",
  cancel: "取消凭证", correct: "追加更正", link: "关联原接收", void_link: "撤销接收关联" };
type Values = { fields?: Fields; reason: string; confirmed?: boolean; lineId?: string; sourceKey?: string; quantity?: number };
type Editor = { id: string; action: AcquisitionAction; revision: number; timeZone: string; sequence: number; original?: AssetAcquisition; linkId?: string };
export function AssetAcquisitionsPage(context: RentalCatalogPageContext) {
  const { acquisitionId = "" } = useParams<{ acquisitionId: string }>();
  return <AcquisitionsBody key={JSON.stringify([context.scopeKey, acquisitionId])} {...context} acquisitionId={acquisitionId} />;
}
function AcquisitionsBody(context: RentalCatalogPageContext & { acquisitionId: string }) {
  const { api, scopeKey, currentScopeKey, acquisitionId } = context, host = useCorePageHost(), { t, locale } = useLocale(), { message } = App.useApp();
  const queryClient = useQueryClient(), [search] = useSearchParams(), sourceType = search.get("sourceType") ?? undefined, sourceId = search.get("sourceId") ?? undefined;
  const [offset, setOffset] = useState(0), [sourceOffset, setSourceOffset] = useState(0), [editor, setEditor] = useState<Editor>();
  const [costTarget, setCostTarget] = useState<CostTarget>();
  const [tab, setTab] = useState("lines"), [selectedHistory, setSelectedHistory] = useState<AcquisitionEvent>(), [form] = Form.useForm<Values>();
  const sequence = useRef(0), active = useRef(false), live = useRef({ host, scopeKey, acquisitionId }); live.current = { host, scopeKey, acquisitionId };
  useLayoutEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const canRead = () => Boolean(scopeKey && currentScopeKey() === scopeKey && live.current.scopeKey === scopeKey && live.current.acquisitionId === acquisitionId
    && live.current.host.canAccess("rental", RENTAL_CATALOG_PAGES.acquisitions.permissions));
  const assertRead = () => { if (!active.current || !canRead()) throw new DOMException(t("当前取得凭证页面已失效"), "AbortError"); };
  const permission = (action: AcquisitionAction) => ({ resource: "asset.acquisition", action: ["confirm", "return_draft", "correct"].includes(action) ? "confirm" : "manage" });
  const canWrite = (action: AcquisitionAction) => canRead() && live.current.host.canAccess("rental", [permission(action)]);
  const assertWrite = (action: AcquisitionAction) => { assertRead(); if (!canWrite(action)) throw new Error(t("取得凭证操作受限")); };
  const currentRead = useRef(assertRead); currentRead.current = assertRead;
  const [, redraw] = useState(0);
  const recovery = useMemo(() => {
    let storage: Storage | undefined, locks: LockManager | undefined;
    try { storage = window.localStorage; locks = navigator.locks; } catch { /* 缺原引用持久化能力不派发。 */ }
    return createAcquisitionRecovery({ scopeKey: context.operationScopeKey, storage, locks, api, assertCurrent: () => currentRead.current(),
      changed: () => { if (active.current && currentScopeKey() === scopeKey) redraw(value => value + 1); } });
  }, [api, context.operationScopeKey, currentScopeKey, scopeKey]);
  useEffect(() => { const listener = (event: StorageEvent) => { if (event.key === recovery.key || event.key === null) redraw(value => value + 1); };
    window.addEventListener("storage", listener); return () => window.removeEventListener("storage", listener); }, [recovery]);
  const operation = recovery.read(), blocked = Boolean(operation.pending || operation.blocked || operation.unavailable);
  const list = useQuery({ queryKey: ["rental-core", "acquisitions", scopeKey, offset, sourceType, sourceId], enabled: canRead() && !acquisitionId, retry: false,
    queryFn: async ({ signal }) => { assertRead(); const value = await api.acquisitions({ offset, sourceType, sourceId }, { signal }); assertRead();
      if (signal.aborted || value.offset !== offset) throw new DOMException("Aborted", "AbortError"); return value; } });
  const detail = useQuery({ queryKey: ["rental-core", "acquisition", scopeKey, acquisitionId], enabled: canRead() && Boolean(acquisitionId), retry: false,
    queryFn: async ({ signal }) => { assertRead(); const value = await api.acquisition(acquisitionId, { signal }); assertRead();
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");
      if (value.record.id !== acquisitionId || value.history.some(row => row.after.id !== acquisitionId)) throw new Error(t("取得凭证与当前对象不一致")); return value; } });
  const optionsQuery = useQuery({ queryKey: ["rental-core", "acquisition-options", scopeKey], enabled: canRead(), retry: false,
    queryFn: async ({ signal }) => { assertRead(); const value = await api.acquisitionOptions({}, { signal }); assertRead();
      if (signal.aborted) throw new DOMException("Aborted", "AbortError"); return value; } });
  const rows = canRead() && !list.isError ? list.data : undefined, data = canRead() && !detail.isError ? detail.data : undefined;
  const options = canRead() && !optionsQuery.isError ? optionsQuery.data : undefined, record = data?.record;
  const evidence = useQuery({ queryKey: ["rental-core", "acquisition-evidence", scopeKey, acquisitionId], enabled: canRead() && Boolean(record), retry: false,
    queryFn: async ({ signal }) => { assertRead(); const value = await api.acquisitionEvidence(acquisitionId, { signal }); assertRead();
      if (signal.aborted) throw new DOMException("Aborted", "AbortError"); return value; } });
  const snapshot = useRef(record); snapshot.current = detail.isFetching ? undefined : record;
  const canReadCost = () => canRead() && live.current.host.canAccess("rental", [{ resource: "asset.cost", action: "view" }]);
  const listSnapshot = useRef(rows); listSnapshot.current = list.isFetching ? undefined : rows;
  const timeZone = data?.timeZone ?? rows?.timeZone ?? options?.timeZone;
  const openCost = (claimId: string, amount: number | null) => {
    assertRead();
    const claim = record?.links.find(link => link.id === claimId);
    if (!record || snapshot.current !== record || !canReadCost() || !timeZone || !claim) return;
    setCostTarget({ claimId, acquisitionId: record.id, acquisitionRevision: record.revision, currency: record.fields.currency,
      amount, active: claim.status === "active", timeZone });
  };
  const currentCostTarget = costTarget && snapshot.current === record && record && record.id === costTarget.acquisitionId
    && record.revision === costTarget.acquisitionRevision && timeZone === costTarget.timeZone ? costTarget : undefined;
  const lineId = Form.useWatch("lineId", form), line = record?.fields.lines.find(row => row.id === lineId);
  const sources = useQuery({ queryKey: ["rental-core", "acquisition-sources", scopeKey, line?.itemGroupId, line?.locationId, sourceOffset],
    enabled: canRead() && editor?.action === "link" && Boolean(line), retry: false,
    queryFn: async ({ signal }) => { assertRead(); const value = await api.acquisitionOptions({ itemGroupId: line!.itemGroupId, locationId: line!.locationId, sourceOffset }, { signal }); assertRead();
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");
      if (value.sources.some(row => row.itemGroupId !== line!.itemGroupId || row.locationId !== line!.locationId)) throw new Error(t("原接收来源与当前行不一致")); return value; } });
  const sourceData = canRead() && !sources.isError ? sources.data : undefined;
  const sourceSnapshot = useRef(sourceData); sourceSnapshot.current = sources.isFetching ? undefined : sourceData;
  const format = (value: string | null) => value && timeZone ? new Intl.DateTimeFormat(locale, { timeZone, dateStyle: "medium", timeStyle: "short" }).format(new Date(value)) : t("待核实");
  const money = (value: number | null, currency: string) => value === null ? t("待核实") : new Intl.NumberFormat(locale, { style: "currency", currency }).format(value);
  const navigate = (id?: string) => {
    assertRead(); const target = id ? { coreId: "rental", pageId: "asset-acquisition-detail", params: { acquisitionId: id } }
      : { coreId: "rental", pageId: "asset-acquisitions" };
    const page = live.current.host.pages.get(corePageKey(target.coreId, target.pageId));
    if (!page || !live.current.host.canAccess(target.coreId, page.definition.permissions)) throw new Error(t("取得凭证读取受限"));
    live.current.host.navigate(resolveCorePageLocation(live.current.host.pages, target));
  };
  const refresh = async () => {
    assertRead(); const results = await Promise.allSettled([(acquisitionId ? detail : list).refetch({ throwOnError: true }), optionsQuery.refetch({ throwOnError: true }),
      ...["acquisitions", "acquisition", "acquisition-options", "acquisition-sources"].map(key => queryClient.invalidateQueries({ queryKey: ["rental-core", key],
        predicate: query => query.queryKey.includes(scopeKey), refetchType: "none" }))]);
    assertRead(); const failure = results.find((result): result is PromiseRejectedResult => result.status === "rejected"); if (failure) throw failure.reason;
  };
  const open = (action: AcquisitionAction, linkId?: string) => {
    assertWrite(action); if (blocked || !options || optionsQuery.isFetching || timeZone !== options.timeZone || acquisitionId && (!record || snapshot.current !== record)) return;
    form.resetFields(); setSourceOffset(0);
    form.setFieldsValue({ fields: record ? structuredClone(record.fields) : { source: "purchased", occurredAt: null, evidenceReference: null, note: null, lines: [newAcquisitionLine()] },
      lineId: record?.fields.lines[0]?.id, quantity: 1 });
    setEditor({ id: record?.id ?? crypto.randomUUID(), action, revision: record?.revision ?? 0, timeZone: options.timeZone, sequence: ++sequence.current, original: record, linkId });
  };
  const showError = (error: unknown) => { if (active.current && canRead()) message.error(error instanceof Error ? t(error.message) : t("操作失败")); };
  const edit = useOrderEditor({ form, identity: editor ? `${scopeKey}:${editor.sequence}` : undefined,
    disabled: !editor || !canWrite(editor.action) || blocked || !options || optionsQuery.isFetching || (acquisitionId ? detail.isFetching || !record : list.isFetching), onError: showError,
    onSave: async values => {
      const original = editor; assertRead();
      if (!original || !options || options.timeZone !== original.timeZone || timeZone !== original.timeZone
        || acquisitionId && (!record || snapshot.current !== record || record.revision !== original.revision)) throw new Error(t("取得凭证已变化，请重新打开办理"));
      assertWrite(original.action); const nullable = (value: string | null | undefined) => value?.trim() || null;
      const source = sourceData?.sources.find(row => `${row.type}:${row.id}` === values.sourceKey);
      if (original.action === "link" && (!source || sourceSnapshot.current !== sourceData || sources.isFetching)) throw new Error(t("请重新选择原接收来源"));
      const fields = values.fields ? { ...values.fields, occurredAt: values.fields.occurredAt || null, evidenceReference: nullable(values.fields.evidenceReference), note: nullable(values.fields.note),
        lines: values.fields.lines.map(row => ({ ...row, amount: row.amount ?? null, taxAmount: row.taxAmount ?? null,
          freightAmount: row.freightAmount ?? null, installationAmount: row.installationAmount ?? null, note: nullable(row.note) })) } : undefined;
      const prepared = acquisitionActionSchema(original.action).safeParse({ operationId: "prepare", expectedRevision: original.revision, reason: values.reason, confirmed: values.confirmed,
        ...(["save", "correct"].includes(original.action) ? { fields } : original.action === "link"
          ? { lineId: values.lineId, sourceType: source?.type, sourceId: source?.id, quantity: values.quantity } : original.action === "void_link" ? { linkId: original.linkId } : {}) });
      if (!prepared.success) throw new Error(t("请检查取得凭证字段、金额与数量"));
      const result = await recovery.execute(original.id, original.action, original.revision, () => assertWrite(original.action),
        operationId => api.acquisitionCommand(original.id, original.action, { ...prepared.data, operationId }));
      assertRead(); if (result.status === "rejected") { await refresh(); throw new Error(t(result.message)); }
      setEditor(undefined);
      try { await refresh(); } catch (error) { assertRead(); if (!acquisitionId) navigate(result.id); throw error; }
      message.success(t("已保存")); if (!acquisitionId) navigate(result.id);
    } });
  const boundForm = useMemo(() => ({ ...form, validateFields: edit.validate }), [form, edit.key]);
  const actions: CoreAdminPageAction<unknown>[] = [{ id: "refresh", kind: "command", intent: "refresh", slot: "tools", label: { default: t("刷新") },
    permissions: RENTAL_CATALOG_PAGES.acquisitions.permissions, execute: refresh, pending: list.isFetching || detail.isFetching || optionsQuery.isFetching }];
  if (!acquisitionId && canWrite("save")) actions.push({ id: "create", kind: "open", label: { default: t("新建取得凭证") }, permissions: [permission("save")],
    disabled: blocked || !options || list.isFetching || optionsQuery.isFetching, open: () => open("save") });
  const allowed: AcquisitionAction[] = !record ? [] : record.status === "draft" ? ["save", "submit", "cancel"] : record.status === "pending_review"
    ? ["return_draft", "confirm", "cancel"] : record.status === "confirmed" ? ["correct", "link"] : [];
  for (const action of allowed.filter(canWrite)) actions.push({ id: action, kind: "open", label: { default: t(actionNames[action]) }, permissions: [permission(action)],
    disabled: blocked || !options || detail.isFetching || optionsQuery.isFetching, open: () => open(action) });
  const lineTable = (value: AssetAcquisition) => <Table rowKey="id" dataSource={value.fields.lines} pagination={false} columns={[
    { title: t("型号"), render: (_value, row) => value.linesContext.find(item => item.lineId === row.id)?.itemGroupName },
    { title: t("接收地点"), render: (_value, row) => value.linesContext.find(item => item.lineId === row.id)?.locationName },
    { title: t("计量单位"), render: (_value, row) => row.unit ?? t("历史单位待核") },
    { title: t("凭证数量"), dataIndex: "quantity" }, { title: t("已关联数量"), render: (_value, row) => value.links.filter(link => link.lineId === row.id && link.status === "active").reduce((sum, link) => sum + link.quantity, 0) },
    ...([["amount", "含费用总额"], ["taxAmount", "其中税额"], ["freightAmount", "其中运费"], ["installationAmount", "其中安装费"]] as const).map(([name, label]) =>
      ({ title: t(label), render: (_value: unknown, row: Fields["lines"][number]) => money(row[name], value.fields.currency) })),
    { title: t("行说明"), dataIndex: "note" }
  ]} />;
  const facts = (value: AssetAcquisition) => <RecordFacts items={[
    { key: "supplier", label: t("来源方名称"), value: value.fields.supplierName }, { key: "reference", label: t("来源凭证编号"), value: value.fields.sourceReference },
    { key: "status", label: t("状态"), value: t(statusNames[value.status]) }, { key: "source", label: t("资产来源"), value: t(acquisitionSources[value.fields.source]) },
    { key: "amount", label: t("凭证总额"), value: money(acquisitionDeclaredAmount(value), value.fields.currency) },
    { key: "occurred", label: t("取得发生时间"), value: format(value.fields.occurredAt) }, { key: "evidence", label: t("核对依据"), value: value.fields.evidenceReference ?? t("待核实") },
    { key: "files", label: t("本修订附件引用"), value: value.fields.evidenceFileIds === undefined ? t("此修订未记录附件清单")
      : value.fields.evidenceFileIds.length ? value.fields.evidenceFileIds.join("、") : t("本修订未选择附件") },
    { key: "confirmed", label: t("确认时间"), value: format(value.confirmedAt) }, { key: "confirmedBy", label: t("确认人标识"), value: value.confirmedBy ?? "—" },
    { key: "updated", label: t("实际登记时间"), value: format(value.updatedAt) }, { key: "revision", label: t("修订"), value: value.revision },
    { key: "note", label: t("说明"), value: value.fields.note ?? "—" }
  ]} />;
  if (!canRead()) return <CorePage title={t("取得凭证")}><Alert type="info" title={t("取得凭证读取受限")} /></CorePage>;
  return <CorePage title={t(acquisitionId ? "取得凭证详情" : "取得凭证")} summary={timeZone} actions={actions}>
    <RecordDetailStack>
      <Alert type="info" showIcon title={t("取得凭证、实收、成本和付款分别核定")}
        description={t("确认凭证后可分批关联原接收。未收到部分不增加库存，关联与更正不代表成本已确认或款项已支付。")}/>
      {(operation.blocked || operation.unavailable) && <Alert type="error" title={t("当前浏览器无法可靠保存取得凭证原操作")} />}
      {operation.pending && <Alert type="warning" showIcon title={t("请先核对取得凭证原操作")} description={t("未知结果不会自动重发。关闭或刷新页面后仍须核对原操作。")}
        action={<ActionButton label={t("核对原操作")} onAction={async () => { const result = await recovery.recover(); assertRead();
          if (result.status === "rejected") message.warning(t(result.message)); else setEditor(undefined); await refresh(); if (result.status === "committed" && result.id !== acquisitionId) navigate(result.id); }} />} />}
      {optionsQuery.isError && <Alert type="error" title={t("取得凭证选项读取失败，请刷新重试")} />}
      {!acquisitionId ? <QueryState loading={list.isLoading} error={list.error} onRetry={refresh}>
        {rows && <ListSection title={t("取得凭证")}>
          {sourceType && <p>{t("当前仅显示所选原接收来源关联的受权凭证")}</p>}
          <Table<AssetAcquisition> rowKey="id" dataSource={rows.rows} pagination={false} locale={{ emptyText: t("当前范围没有取得凭证") }} columns={[
            { title: t("来源凭证编号"), dataIndex: ["fields", "sourceReference"] }, { title: t("来源方名称"), dataIndex: ["fields", "supplierName"] },
            { title: t("状态"), render: (_value, row) => t(statusNames[row.status]) }, { title: t("凭证总额"), render: (_value, row) => money(acquisitionDeclaredAmount(row), row.fields.currency) },
            { title: t("实际登记时间"), render: (_value, row) => format(row.createdAt) },
            { title: t("操作"), render: (_value, row) => <Button disabled={list.isFetching} onClick={() => { assertRead(); if (listSnapshot.current?.rows.includes(row)) navigate(row.id); }}>{t("查看详情")}</Button> }
          ]} />
          <Button disabled={list.isFetching || offset === 0} onClick={() => { assertRead(); setOffset(value => Math.max(0, value - 50)); }}>{t("上一页")}</Button>
          <Button disabled={list.isFetching || !rows.hasMore || offset >= 100_000} onClick={() => { assertRead(); setOffset(value => value + 50); }}>{t("下一页")}</Button>
        </ListSection>}
      </QueryState> : <QueryState loading={detail.isLoading} error={detail.error} onRetry={refresh}>
        {record && <RecordDetailLayout title={record.fields.sourceReference} onBack={() => navigate()}>
          {facts(record)}
          {record.status === "confirmed" && host.canAccess("rental", RENTAL_CATALOG_PAGES.operatingLots.permissions) && <Button disabled={detail.isFetching} onClick={() => {
            assertRead(); if (snapshot.current !== record) return;
            const target = { coreId: "rental", pageId: RENTAL_CATALOG_PAGES.operatingLots.id }, page = live.current.host.pages.get(corePageKey(target.coreId, target.pageId));
            if (!page || !live.current.host.canAccess(target.coreId, page.definition.permissions)) return;
            live.current.host.navigate(`${resolveCorePageLocation(live.current.host.pages, target)}?${new URLSearchParams({ acquisitionId: record.id })}`);
          }}>{t("查看或登记经营批次")}</Button>}
          <Tabs activeKey={tab} onChange={setTab} items={[
            { key: "lines", label: t("凭证行"), children: lineTable(record) },
            { key: "links", label: t("原接收关联"), children: <Table rowKey="id" dataSource={record.links} pagination={{ pageSize: 10 }} columns={[
              { title: t("原接收来源"), render: (_value, row) => row.source.assetNo ?? row.source.label },
              { title: t("来源口径"), render: (_value, row) => t(row.source.scopeBasis === "current_asset" ? "原单件登记；型号地点为关联时范围" : "原数量接收流水") },
              { title: t("原接收时间"), render: (_value, row) => format(row.source.recordedAt) }, { title: t("原实收数量"), render: (_value, row) => row.source.quantity },
              { title: t("关联数量"), dataIndex: "quantity" }, { title: t("状态"), render: (_value, row) => t(row.status === "active" ? "有效" : "已撤销") },
              { title: t("原来源标识"), render: (_value, row) => row.source.id },
              { title: t("实收取得成本"), render: (_value, row) => row.status === "voided" && canReadCost() &&
                <Button disabled={detail.isFetching} onClick={() => openCost(row.id, null)}>{t("查看详情")}</Button> },
              { title: t("操作"), render: (_value, row) => row.status === "active" && canWrite("void_link") && <Button disabled={blocked || detail.isFetching} onClick={() => {
                assertRead(); if (snapshot.current?.links.includes(row)) open("void_link", row.id); }}>{t("撤销接收关联")}</Button> }
            ]} /> },
            ...(record.status === "confirmed" && canReadCost() ? [{
              key: "costBasis", label: t("取得成本依据"), children: tab === "costBasis" && !detail.isFetching &&
                <AcquisitionCostBasisPanel key={record.revision} record={record} api={api} scopeKey={scopeKey} formatTime={format} openCost={openCost}
                  assertCurrent={() => {
                    assertRead();
                    if (!canReadCost() || snapshot.current !== record) throw new DOMException(t("取得成本依据与当前修订不一致"), "AbortError");
                  }} />
            }] : []),
            { key: "history", label: t("修订履历"), children: <><Table<AcquisitionEvent> rowKey={row => row.after.revision} dataSource={data.history} pagination={{ pageSize: 10 }} columns={[
              { title: t("修订"), render: (_value, row) => row.after.revision }, { title: t("动作"), render: (_value, row) => t(actionNames[row.action]) },
              { title: t("实际登记时间"), render: (_value, row) => format(row.after.updatedAt) }, { title: t("办理原因"), dataIndex: "reason" },
              { title: t("操作"), render: (_value, row) => <Button disabled={detail.isFetching} onClick={() => { assertRead(); if (snapshot.current === record && data.history.includes(row)) setSelectedHistory(row); }}>{t("查看原修订")}</Button> }
            ]} />{data.historyTruncated && <p>{t("仅显示最近50次修订，更早原记录仍保留。")}</p>}</> }
          ]} />
        </RecordDetailLayout>}
      </QueryState>}
      {canReadCost() && <ReceiptCostPanel context={context} target={currentCostTarget} onClose={() => setCostTarget(undefined)}
        assertRead={() => { assertRead(); if (!canReadCost()) throw new DOMException("Aborted", "AbortError"); }}
        assertTarget={subject => { if (!snapshot.current || snapshot.current.id !== subject.acquisitionId || snapshot.current.revision !== subject.acquisitionRevision)
          throw new DOMException("Aborted", "AbortError"); }}
        canWrite={action => canReadCost() && live.current.host.canAccess("rental", [{ resource: "asset.cost", action: action === "save" || action === "submit" ? "manage" : "confirm" }])} />}
      {acquisitionId && <AcquisitionEvidencePanel context={context} acquisitionId={acquisitionId} record={record}
        refreshing={detail.isFetching} canWrite={canWrite} assertRead={assertRead} format={format} />}
    </RecordDetailStack>
    <Drawer open={Boolean(selectedHistory && data && data.history.includes(selectedHistory))} onClose={() => setSelectedHistory(undefined)} title={t("取得凭证原修订")}>
      {selectedHistory && data?.history.includes(selectedHistory) && <RecordDetailStack><p>{t("原操作号")}：{selectedHistory.operationId}</p><p>{t("办理原因")}：{selectedHistory.reason}</p>
        <ListSection title={t("修订后")}>{facts(selectedHistory.after)}{lineTable(selectedHistory.after)}</ListSection>
        <ListSection title={t("修订前")}>{selectedHistory.before ? <>{facts(selectedHistory.before)}{lineTable(selectedHistory.before)}</> : <p>{t("首次登记")}</p>}</ListSection>
      </RecordDetailStack>}
    </Drawer>
    <Drawer open={Boolean(editor)} title={editor ? t(actionNames[editor.action]) : ""} onClose={() => edit.dismiss(() => setEditor(undefined))}
      footer={<SaveButton label={t("确认提交")} form={boundForm} pending={edit.busy} disabled={blocked || !editor || !canWrite(editor.action) || !options || detail.isFetching || optionsQuery.isFetching} onSave={edit.submit} />}>
      <Form form={form} layout="vertical" {...edit.formProps} disabled={edit.busy || blocked || !editor || !canWrite(editor.action) || !options || detail.isFetching || optionsQuery.isFetching}>
        {editor && ["save", "correct"].includes(editor.action) && options && <AcquisitionFields options={options} original={editor.original} evidence={!evidence.isError ? evidence.data : undefined} evidenceUnavailable={evidence.isFetching || evidence.isError} />}
        {editor?.action === "link" && <>
          <Form.Item name="lineId" label={t("凭证行")} rules={[{ required: true }]}><Select options={record?.fields.lines.map(row => ({ value: row.id,
            label: `${record.linesContext.find(item => item.lineId === row.id)?.itemGroupName} · ${record.linesContext.find(item => item.lineId === row.id)?.locationName}` }))}
            onChange={() => { form.setFieldValue("sourceKey", undefined); setSourceOffset(0); }} /></Form.Item>
          <QueryState loading={sources.isLoading || sources.isFetching} error={sources.error} onRetry={() => sources.refetch({ throwOnError: true })}>
            <Form.Item name="sourceKey" label={t("原接收来源")} rules={[{ required: true }]}><Select disabled={sources.isFetching || !sourceData} showSearch optionFilterProp="label"
              options={sourceData?.sources.map(row => ({ value: `${row.type}:${row.id}`, label: `${row.assetNo ?? row.label} · ${format(row.recordedAt)} · ${row.quantity}` }))} /></Form.Item>
            {!sourceData?.sources.length && <p>{t("本页没有完整的原接收来源")}</p>}
            <Button disabled={sources.isFetching || sourceOffset === 0} onClick={() => { assertRead(); form.setFieldValue("sourceKey", undefined); setSourceOffset(value => Math.max(0, value - 50)); }}>{t("上一页")}</Button>
            <Button disabled={sources.isFetching || !sourceData?.sourcesTruncated || sourceOffset >= 100_000} onClick={() => { assertRead(); form.setFieldValue("sourceKey", undefined); setSourceOffset(value => value + 50); }}>{t("下一页")}</Button>
          </QueryState>
          <Form.Item name="quantity" label={t("本次关联数量")} rules={[{ required: true }]}><InputNumber min={1} max={10_000_000} precision={0} /></Form.Item>
          <p className="muted">{t("提交时复核凭证行余量与原实收余量；单件按原登记关联，型号和地点仅表示关联时范围。")}</p>
        </>}
        {editor && !["save", "correct", "link"].includes(editor.action) && <Alert type="info" title={t(actionNames[editor.action])}
          description={t("本次办理追加原修订与原因。撤销接收关联不代表退货、库存减少或款项退回。")}/>}
        <Form.Item name="reason" label={t("办理原因")} rules={[{ required: true, whitespace: true, max: 500 }]}><Input.TextArea rows={2} maxLength={500} /></Form.Item>
        <Form.Item name="confirmed" valuePropName="checked" rules={[{ validator: async (_rule, value) => { if (value !== true) throw new Error(t("请确认本次办理")); } }]}>
          <Checkbox>{t("已核对本次内容与依据")}</Checkbox></Form.Item>
      </Form>
    </Drawer>
  </CorePage>;
}
