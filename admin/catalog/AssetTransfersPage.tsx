/** 单车调拨页面消费原事实与动作，不计算库存。会话/快照失效停止派发，未知结果保留原引用。 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { corePageKey, resolveCorePageLocation } from "@rental-os/core-contracts";
import { CorePage, QueryState, useCorePageHost, type CoreAdminPageAction } from "@rental-os/platform-admin/core";
import { useLocale } from "@rental-os/platform-admin/locale";
import { ActionButton, Alert, App, Button, Checkbox, DataTableStatus, DataTableText, DatePicker, Drawer, Form, Input,
  ListFilterBar, ListFilterItem, ListSection, RecordFacts, SaveButton, Select, Table } from "@rental-os/platform-admin/ui";
import type { RentalAssetTransfer } from "@rental-os/rental-core";
import { businessDateBinding, businessInstantValid } from "../business-date";
import { useOrderEditor } from "../orders/useOrderEditor";
import { RENTAL_CATALOG_PAGES, rentalAssetLocation } from "./pages";
import type { RentalCatalogPageContext } from "./page-context";
import { createAssetTransferRecovery, type AssetTransferAction } from "./asset-transfer-operation";
import styles from "./AssetSchedulePage.module.css";

const names = { dispatch: "调出车辆", receive: "签收车辆", return_to_source: "确认已返源" };
const statuses = { in_transit: "在途", received: "已签收", returned: "已返源" };
interface Values { assetId: string; toLocationId: string; plannedArrivalAt?: string; reason: string; confirmed?: boolean }
type Editor = { key: number; action: AssetTransferAction; timeZone: string; transfer?: RentalAssetTransfer };
export function AssetTransfersPage(context: RentalCatalogPageContext) {
  return <TransfersBody key={context.scopeKey} {...context} />;
}
function TransfersBody(context: RentalCatalogPageContext) {
  const { api, scopeKey, currentScopeKey } = context, host = useCorePageHost(), { t, locale } = useLocale(), { message } = App.useApp();
  const client = useQueryClient(), [search, setSearch] = useSearchParams(), assetFilter = search.get("assetId") ?? undefined;
  const [status, setStatus] = useState<string>("in_transit"), [detailId, setDetailId] = useState(search.get("transferId") ?? undefined);
  const [editor, setEditor] = useState<Editor>(), [form] = Form.useForm<Values>(), sequence = useRef(0);
  const active = useRef(false), live = useRef({ host, scopeKey }); live.current = { host, scopeKey };
  useLayoutEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const canRead = () => Boolean(scopeKey && currentScopeKey() === scopeKey && live.current.scopeKey === scopeKey
    && live.current.host.canAccess("rental", RENTAL_CATALOG_PAGES.transfers.permissions));
  const assertRead = () => { if (!active.current || !canRead()) throw new DOMException(t("当前调拨页面已失效"), "AbortError"); };
  const canWrite = (action: AssetTransferAction) => canRead() && live.current.host.canAccess("rental", [
    { resource: "asset.transfer", action: action === "dispatch" ? "dispatch" : "receive" }]);
  const assertWrite = (action: AssetTransferAction) => { assertRead(); if (!canWrite(action)) throw new Error(t("当前操作不可用")); };
  const [, redraw] = useState(0), currentRead = useRef(assertRead); currentRead.current = assertRead;
  const recovery = useMemo(() => {
    let storage: Storage | undefined, locks: LockManager | undefined;
    try { storage = window.localStorage; locks = navigator.locks; } catch { /* 无可靠原键保存能力时不派发。 */ }
    return createAssetTransferRecovery({ scopeKey: context.operationScopeKey, storage, locks, api, assertCurrent: () => currentRead.current(),
      changed: () => { if (active.current && currentScopeKey() === scopeKey) redraw(n => n + 1); } });
  }, [api, context.operationScopeKey, currentScopeKey, scopeKey]);
  useEffect(() => { const listener = (event: StorageEvent) => { if (event.key === recovery.key || event.key === null) redraw(n => n + 1); };
    window.addEventListener("storage", listener); return () => window.removeEventListener("storage", listener); }, [recovery]);
  const operation = recovery.read(), blocked = Boolean(operation.blocked || operation.unavailable || operation.pending);
  const query = useQuery({ queryKey: ["rental-core", "asset-transfers", scopeKey, assetFilter], enabled: canRead(), retry: false,
    queryFn: async ({ signal }) => { assertRead(); const [transfers, options] = await Promise.all([
      api.assetTransfers(assetFilter, { signal }), api.assetTransferOptions({ signal })]); assertRead();
      if (signal.aborted) throw new DOMException("Aborted", "AbortError"); return { transfers, options }; } });
  const data = canRead() && !query.isError ? query.data : undefined, selected = data?.transfers.find(row => row.id === detailId);
  const snapshot = useRef(data); snapshot.current = query.isFetching ? undefined : data;
  const zone = data?.options.timeZone;
  const format = (value?: string) => value && zone ? new Intl.DateTimeFormat(locale, { timeZone: zone, dateStyle: "medium", timeStyle: "short" }).format(new Date(value)) : "—";
  const history = useQuery({ queryKey: ["rental-core", "asset-transfer-history", scopeKey, selected?.id, selected?.revision], enabled: Boolean(selected) && canRead(), retry: false,
    queryFn: async ({ signal }) => { assertRead(); const rows = await api.assetTransferHistory(selected!.id, { signal }); assertRead(); return rows; } });
  const refresh = async () => {
    assertRead(); const results = await Promise.allSettled([query.refetch({ throwOnError: true }),
      client.invalidateQueries({ queryKey: ["rental-core", "asset-transfers"], refetchType: "none", predicate: q => q.queryKey.includes(scopeKey) }),
      ...["asset-transfer-history", "asset-schedule", "asset-detail", "assets", "stocks", "asset-controls", "work-order-assets"].map(key =>
        client.invalidateQueries({ queryKey: ["rental-core", key], predicate: q => q.queryKey.includes(scopeKey) }, { throwOnError: true }))]);
    assertRead(); const failure = results.find((result): result is PromiseRejectedResult => result.status === "rejected"); if (failure) throw failure.reason;
  };
  const open = (action: AssetTransferAction, transfer?: RentalAssetTransfer) => {
    assertWrite(action); if (blocked || !data || snapshot.current !== data || transfer && !data.transfers.includes(transfer)) return;
    form.resetFields(); form.setFieldsValue({ assetId: transfer?.assetId ?? assetFilter });
    setEditor({ key: ++sequence.current, action, timeZone: data.options.timeZone, transfer });
  };
  const showError = (error: unknown) => { if (active.current && canRead()) message.error(error instanceof Error ? t(error.message) : t("操作失败")); };
  const edit = useOrderEditor({ form, identity: editor ? `${scopeKey}:${editor.key}` : undefined,
    disabled: !editor || !canWrite(editor.action) || blocked || !data || zone !== editor.timeZone, onError: showError,
    onSave: async values => {
      const original = editor; assertRead();
      if (!original || !data || original.timeZone !== zone || snapshot.current !== data) throw new Error(t("请重新读取当前调拨资料"));
      assertWrite(original.action);
      if (values.confirmed !== true) throw new Error(t("请确认车辆实际调出或到达"));
      if (!businessInstantValid(values.plannedArrivalAt)) throw new Error(t("该营业时点不存在或有夏令时歧义，请调整时点"));
      const asset = data.options.assets.find(row => row.id === values.assetId);
      if (original.action === "dispatch" && (!asset || !values.toLocationId || values.toLocationId === asset.locationId))
        throw new Error(t("请选择车辆和不同的目的地点"));
      const target = original.transfer?.id ?? values.assetId, expectedRevision = original.transfer?.revision ?? 0;
      const result = await recovery.execute(original.action, target, expectedRevision, () => assertWrite(original.action), operationId => {
        const command = { operationId, expectedRevision, reason: values.reason, confirmed: true as const };
        return original.action === "dispatch" ? api.dispatchAssetTransfer({ ...command, assetId: asset!.id,
          fromLocationId: asset!.locationId, toLocationId: values.toLocationId, plannedArrivalAt: values.plannedArrivalAt })
          : api.finishAssetTransfer(target, original.action, command);
      }).catch(async error => { assertRead(); try { await refresh(); } catch { assertRead(); message.warning(t("调拨相关资料刷新失败，请重新读取")); } throw error; });
      assertRead(); setEditor(undefined); if (result.status === "committed") setDetailId(result.objectId);
      await refresh(); message.success(t("已保存"));
    } });
  const boundForm = useMemo(() => ({ ...form, validateFields: edit.validate }), [form, edit.key]);
  const chosenAsset = Form.useWatch("assetId", form), asset = data?.options.assets.find(row => row.id === chosenAsset);
  const actions: CoreAdminPageAction<unknown>[] = [{ id: "refresh", kind: "command", intent: "refresh", slot: "tools", label: { default: t("刷新") },
    permissions: RENTAL_CATALOG_PAGES.transfers.permissions, execute: refresh, pending: query.isFetching }];
  if (canWrite("dispatch")) actions.push({ id: "dispatch", kind: "open", label: { default: t(names.dispatch) },
    permissions: [{ resource: "asset.transfer", action: "dispatch" }], disabled: blocked || !data || query.isFetching, open: () => open("dispatch") });
  const openAsset = (row: RentalAssetTransfer) => {
    assertRead(); if (!snapshot.current?.transfers.includes(row)) return;
    const target = rentalAssetLocation(row.assetId), page = live.current.host.pages.get(corePageKey(target.coreId, target.pageId));
    if (page && live.current.host.canAccess(target.coreId, page.definition.permissions)) live.current.host.navigate(resolveCorePageLocation(live.current.host.pages, target));
  };
  return <CorePage title={t("车辆调拨")} summary={zone} actions={actions}>
    {!canRead() ? <Alert type="warning" title={t("调拨读取受限")} /> : <div className={styles.workspace}>
      <Alert type="info" title={t("在途车辆持续阻租，签收后才迁移地点")}
        description={t("预计到达不自动释放；中止调拨须确认车辆已返回来源地点。其他管控及订单保持原规则。每个动作均须具备两端地点权限。")} />
      {(operation.blocked || operation.unavailable) && <Alert type="error" title={t("当前浏览器无法可靠保存调拨原操作")} />}
      {operation.pending && <Alert type="warning" title={t("请先核对原调拨操作")} description={t("未知结果不会自动重发。关闭或刷新页面后仍须核对原操作。")}
        action={<ActionButton label={t("核对原操作")} onAction={async () => { const result = await recovery.recover();
          if (result.status === "rejected") message.warning(t(result.message)); else setEditor(undefined); await refresh(); }} />} />}
      <QueryState loading={query.isLoading} error={query.error} onRetry={refresh} transitionKey={scopeKey}>
        {data && <ListSection title={t("调拨记录")}><ListFilterBar>
          <ListFilterItem><Select aria-label={t("车辆或资产")} placeholder={t("全部资产")} allowClear value={assetFilter}
            options={data.options.assets.map(row => ({ value: row.id, label: `${row.assetNo} · ${row.itemGroupName}` }))}
            onChange={id => setSearch(id ? { assetId: id } : {})} /></ListFilterItem>
          <ListFilterItem><Select aria-label={t("状态")} allowClear value={status} onChange={setStatus}
            options={Object.entries(statuses).map(([value, label]) => ({ value, label: t(label) }))} /></ListFilterItem>
        </ListFilterBar><Table rowKey="id" dataSource={data.transfers.filter(row => !status || row.status === status)} pagination={{ pageSize: 20 }} columns={[
          { title: t("车辆或资产"), render: (_value, row) => <DataTableText primary={row.assetNo} secondary={row.itemGroupName} /> },
          { title: t("调拨地点"), render: (_value, row) => <DataTableText primary={`${row.fromLocationName} → ${row.toLocationName}`} secondary={row.reason} /> },
          { title: t("状态"), render: (_value, row) => <DataTableStatus tone={row.status === "in_transit" ? "warning" : "neutral"}>{t(statuses[row.status])}</DataTableStatus> },
          { title: t("实际调出"), render: (_value, row) => format(row.dispatchedAt) },
          { title: t("预计到达"), render: (_value, row) => <DataTableText primary={format(row.plannedArrivalAt)}
            secondary={row.status === "in_transit" && row.plannedArrivalAt && Date.parse(row.plannedArrivalAt) < Date.now() ? t("逾期未签收") : undefined} /> },
          { title: t("操作"), render: (_value, row) => <div className={styles.controls}>
            <Button disabled={query.isFetching} onClick={() => { assertRead(); if (snapshot.current?.transfers.includes(row)) setDetailId(row.id); }}>{t("详情")}</Button>
            {row.status === "in_transit" && canWrite("receive") && <><Button disabled={blocked || query.isFetching} onClick={() => open("receive", row)}>{t("签收")}</Button>
              <Button disabled={blocked || query.isFetching} onClick={() => open("return_to_source", row)}>{t("确认已返源")}</Button></>}
          </div> }
        ]} /></ListSection>}
      </QueryState>
      <Drawer open={Boolean(selected)} onClose={() => setDetailId(undefined)} title={t("调拨详情")}>
        {selected && <div className={styles.workspace}><RecordFacts items={[
          { key: "asset", label: t("车辆或资产"), value: selected.assetNo }, { key: "from", label: t("来源地点"), value: selected.fromLocationName },
          { key: "to", label: t("目的地点"), value: selected.toLocationName }, { key: "status", label: t("状态"), value: t(statuses[selected.status]) },
          { key: "start", label: t("实际调出"), value: format(selected.dispatchedAt) }, { key: "plan", label: t("预计到达"), value: format(selected.plannedArrivalAt) },
          { key: "end", label: t("实际结束"), value: format(selected.endedAt) }, { key: "reason", label: t("调出原因"), value: selected.reason }
        ]} /><Button disabled={query.isFetching} onClick={() => openAsset(selected)}>{t("资产详情")}</Button>
          <ListSection title={t("操作历史")}><QueryState loading={history.isLoading} error={history.error} onRetry={() => history.refetch({ throwOnError: true })}>
            <Table rowKey="id" dataSource={history.data} pagination={{ pageSize: 10 }} columns={[
              { title: t("动作"), render: (_value, row) => t(names[row.action]) }, { title: t("原因"), dataIndex: "reason" },
              { title: t("操作者标识"), dataIndex: "actorUserId" }, { title: t("原操作号"), dataIndex: "operationId" },
              { title: t("修订"), dataIndex: "revision" }, { title: t("时间"), render: (_value, row) => format(row.createdAt) }
            ]} /></QueryState></ListSection><p className={styles.help}>{t("显示最近200条操作履历")}</p>
        </div>}
      </Drawer>
      <Drawer open={Boolean(editor)} onClose={() => edit.dismiss(() => setEditor(undefined))} title={editor ? t(names[editor.action]) : ""}
        footer={<SaveButton label={t("确认提交")} form={boundForm} pending={edit.busy} disabled={!editor || blocked || !canWrite(editor.action) || zone !== editor.timeZone} onSave={edit.submit} />}>
        <Form form={form} layout="vertical" {...edit.formProps} disabled={edit.busy || !editor || blocked || !canWrite(editor.action) || zone !== editor.timeZone}>
          {editor?.action === "dispatch" ? <><Form.Item name="assetId" label={t("车辆或资产")} rules={[{ required: true }]}>
            <Select showSearch optionFilterProp="label" options={data?.options.assets.map(row => ({ value: row.id, label: `${row.assetNo} · ${row.itemGroupName}` }))} /></Form.Item>
            <Form.Item label={t("来源地点")}><Input value={asset?.locationName ?? ""} readOnly /></Form.Item>
            <Form.Item name="toLocationId" label={t("目的地点")} rules={[{ required: true }]}><Select options={data?.options.locations
              .filter(row => row.id !== asset?.locationId).map(row => ({ value: row.id, label: row.name }))} /></Form.Item>
            <Form.Item name="plannedArrivalAt" label={t("预计到达")} {...businessDateBinding(editor.timeZone)}
              rules={[{ validator: async (_rule, value) => { if (!businessInstantValid(value)) throw new Error(t("该营业时点不存在或有夏令时歧义，请调整时点")); } }]}>
              <DatePicker needConfirm showTime={{ format: "HH:mm" }} format="YYYY-MM-DD HH:mm" showNow={false} /></Form.Item>
          </> : editor?.transfer && <RecordFacts items={[{ key: "asset", label: t("车辆或资产"), value: editor.transfer.assetNo },
            { key: "arrival", label: t("本次实收地点"), value: editor.action === "receive" ? editor.transfer.toLocationName : editor.transfer.fromLocationName }]} />}
          <Form.Item name="reason" label={t("操作原因")} rules={[{ required: true, whitespace: true, max: 500 }]}><Input.TextArea rows={3} maxLength={500} /></Form.Item>
          <Form.Item name="confirmed" valuePropName="checked" rules={[{ validator: async (_rule, value) => { if (value !== true) throw new Error(t("请确认车辆实际调出或到达")); } }]}>
            <Checkbox>{t(editor?.action === "dispatch" ? "确认车辆实际调出，来源地点库存将持续占用直至签收或确认返源。" : "确认车辆已实际到达本次实收地点；仅结束本条调拨，其他限制继续有效。")}</Checkbox>
          </Form.Item>
        </Form>
      </Drawer>
    </div>}
  </CorePage>;
}
