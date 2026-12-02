/** 当前资产经营登记与追加修订；同原资产详情范围，未知保存结果持久留原键，历史内容独立展示。 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { corePageKey, resolveCorePageLocation } from "@rental-os/core-contracts";
import { QueryState, useCorePageHost } from "@rental-os/platform-admin/core";
import { useLocale } from "@rental-os/platform-admin/locale";
import { ActionButton, Alert, App, Button, Checkbox, DatePicker, Drawer, Form, Input, ListSection, RecordDetailStack,
  RecordFacts, SaveButton, Select, Table } from "@rental-os/platform-admin/ui";
import { ASSET_PROFILE_LIMITS, RENTAL_CURRENCY_CODES, SaveAssetOperatingProfileSchema,
  type RentalAssetOperatingProfile, type RentalAssetOperatingProfileEvent, type RentalAssetOperatingProfileFields } from "@rental-os/rental-core";
import { useOrderEditor } from "../orders/useOrderEditor";
import { businessDateBinding, businessInstantValid } from "../business-date";
import type { RentalCatalogPageContext } from "./page-context";
import { createAssetProfileRecovery } from "./asset-profile-operation";
import { RENTAL_CATALOG_PAGES } from "./pages";
import { SerializedAcquisitionCostPanel } from "./SerializedAcquisitionCostPanel";
import { AssetRentalLineagePanel } from "./AssetRentalLineagePanel";
const sources = { purchased: "自购", entrusted: "托管", leased: "租入", other: "其他来源", unknown: "来源待核" };
const owners = { tenant: "本租户", external: "外部所有权人", unknown: "权属待核" };
type Values = RentalAssetOperatingProfileFields & { reason: string; confirmed?: boolean };
export function AssetOperatingProfilePanel(context: RentalCatalogPageContext & { assetId: string }) {
  const { api, assetId, scopeKey, currentScopeKey } = context, host = useCorePageHost(), { t, locale } = useLocale(), { message } = App.useApp();
  const active = useRef(false), live = useRef({ host, scopeKey, assetId }); live.current = { host, scopeKey, assetId };
  useLayoutEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const canRead = () => Boolean(scopeKey && currentScopeKey() === scopeKey && live.current.scopeKey === scopeKey && live.current.assetId === assetId
    && (live.current.host.canAccess("rental", [{ resource: "asset.profile", action: "view" }])
      || live.current.host.canAccess("rental", [{ resource: "asset.profile", action: "manage" }]))
    && (live.current.host.canAccess("rental", [{ resource: "asset", action: "view" }]) || live.current.host.canAccess("rental", [{ resource: "asset", action: "manage" }])));
  const canWrite = () => canRead() && live.current.host.canAccess("rental", [{ resource: "asset.profile", action: "manage" }]);
  const assertRead = () => { if (!active.current || !canRead()) throw new DOMException(t("当前经营档案页面已失效"), "AbortError"); };
  const assertWrite = () => { assertRead(); if (!canWrite()) throw new Error(t("经营档案修订受限")); };
  const canReadCost = () => canRead() && live.current.host.canAccess("rental", [{resource:"asset.cost",action:"view"}])
    && live.current.host.canAccess("rental", RENTAL_CATALOG_PAGES.acquisitions.permissions);
  const currentRead = useRef(assertRead); currentRead.current = assertRead;
  const [, redraw] = useState(0), [form] = Form.useForm<Values>(), [editor, setEditor] = useState<{ revision: number; timeZone: string; key: number }>();
  const [historyRevision, setHistoryRevision] = useState<number>(), sequence = useRef(0);
  const recovery = useMemo(() => {
    let storage: Storage | undefined, locks: LockManager | undefined;
    try { storage = window.localStorage; locks = navigator.locks; } catch { /* 无可持久化原键时禁止派发。 */ }
    return createAssetProfileRecovery({ scopeKey: context.operationScopeKey, assetId, storage, locks, api,
      assertCurrent: () => currentRead.current(), changed: () => { if (active.current && currentScopeKey() === scopeKey) redraw(n => n + 1); } });
  }, [api, context.operationScopeKey, assetId, scopeKey, currentScopeKey]);
  useEffect(() => { const listener = (event: StorageEvent) => { if (event.key === recovery.key || event.key === null) redraw(n => n + 1); };
    window.addEventListener("storage", listener); return () => window.removeEventListener("storage", listener); }, [recovery]);
  const operation = recovery.read(), blocked = Boolean(operation.pending || operation.blocked || operation.unavailable);
  const query = useQuery({ queryKey: ["rental-core", "asset-detail", scopeKey, assetId, "operating-profile"], enabled: canRead(), retry: false,
    queryFn: async ({ signal }) => { assertRead(); const value = await api.assetOperatingProfile(assetId, { signal }); assertRead();
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");
      if (value.assetId !== assetId || value.profile && value.profile.assetId !== assetId
        || value.history.some(row => row.after.assetId !== assetId)
        || value.registration?.status === "recorded" && value.registration.assetId !== assetId) throw new Error(t("经营档案与当前资产不一致"));
      return value; } });
  const data = canRead() && !query.isError ? query.data : undefined, snapshot = useRef(data); snapshot.current = query.isFetching ? undefined : data;
  const refresh = async () => { assertRead(); await query.refetch({ throwOnError: true }); assertRead(); };
  const format = (value: string | null | undefined) => value && data?.timeZone
    ? new Intl.DateTimeFormat(locale, { timeZone: data.timeZone, dateStyle: "medium", timeStyle: "short" }).format(new Date(value)) : t("待核实");
  const facts = (row: RentalAssetOperatingProfile) => [
    { key: "source", label: t("资产来源"), value: t(sources[row.source]) },
    { key: "owner", label: t("登记所有权人"), value: row.ownerName ?? t(owners[row.ownerKind]) },
    { key: "acquired", label: t("取得时间"), value: format(row.acquiredAt) }, { key: "activated", label: t("启用时间"), value: format(row.activatedAt) },
    { key: "effective", label: t("资料生效时间"), value: format(row.effectiveFrom) },
    { key: "currency", label: t("经营币种"), value: row.currency ?? t("待核实") }, { key: "reference", label: t("来源依据编号"), value: row.sourceReference ?? t("待核实") },
    { key: "note", label: t("经营资料说明"), value: row.note ?? "—" },
    { key: "recorded", label: t("实际登记时间"), value: format(row.recordedAt) }, { key: "by", label: t("登记人标识"), value: row.recordedBy }
  ];
  const open = () => {
    assertWrite(); if (!data || snapshot.current !== data || blocked) return;
    form.resetFields(); const row = data.profile;
    form.setFieldsValue(row ? { source: row.source, ownerKind: row.ownerKind, ownerName: row.ownerName, acquiredAt: row.acquiredAt,
      activatedAt: row.activatedAt, effectiveFrom: row.effectiveFrom, currency: row.currency, sourceReference: row.sourceReference, note: row.note }
      : { source: "unknown", ownerKind: "unknown", ownerName: null, acquiredAt: null, activatedAt: null, currency: null, sourceReference: null, note: null });
    setEditor({ revision: row?.revision ?? 0, timeZone: data.timeZone, key: ++sequence.current });
  };
  const edit = useOrderEditor({ form, identity: editor ? `${scopeKey}:${assetId}:${editor.key}` : undefined,
    disabled: !editor || !canWrite() || blocked || query.isFetching || !data || editor.timeZone !== data.timeZone,
    onError: error => { if (active.current && canRead()) message.error(error instanceof Error ? t(error.message) : t("操作失败")); },
    onSave: async values => {
      assertWrite(); if (!editor || !data || snapshot.current !== data || editor.timeZone !== data.timeZone || editor.revision !== (data.profile?.revision ?? 0))
        throw new Error(t("经营档案已变化，请重新打开编辑"));
      const nullable = (value: string | null | undefined) => value?.trim() || null;
      const parsed = SaveAssetOperatingProfileSchema.safeParse({ ...values, ownerName: values.ownerKind === "external" ? nullable(values.ownerName) : null,
        acquiredAt: values.acquiredAt || null, activatedAt: values.activatedAt || null, currency: values.currency || null,
        sourceReference: nullable(values.sourceReference), note: nullable(values.note), operationId: "prepare", expectedRevision: editor.revision });
      if (!parsed.success) { form.setFields(parsed.error.issues.map(issue => ({ name: issue.path[0] as keyof Values,
        errors: [t("请检查该字段的必填、长度和时间关系")] }))); throw new Error(t("请检查经营档案字段")); }
      const result = await recovery.execute(editor.revision, assertWrite, operationId => api.saveAssetOperatingProfile(assetId, { ...parsed.data, operationId }));
      assertRead(); if (result.status === "rejected") { await refresh(); throw new Error(t(result.message)); }
      setEditor(undefined); await refresh(); message.success(t("已保存"));
    } });
  const boundForm = useMemo(() => ({ ...form, validateFields: edit.validate }), [form, edit.key]);
  const ownerKind = Form.useWatch("ownerKind", form), selected = data?.history.find(row => row.after.revision === historyRevision);
  if (!canRead()) return <Alert type="info" showIcon title={t("经营档案读取受限")} />;
  return <RecordDetailStack>
    <Alert type="info" showIcon title={t("经营登记与库存、资金分别核定")}
      description={t("登记来源和权属不会自动入库、恢复可租或确认成本；历史补录保留实际登记时间。数量库存须先有真实批次来源。不要填写证件号、联系方式或银行资料。") } />
    {(operation.blocked || operation.unavailable) && <Alert type="error" title={t("当前浏览器无法可靠保存经营档案原操作")} />}
    {operation.pending && <Alert type="warning" showIcon title={t("请先核对经营档案原操作")}
      description={t("未知结果不会自动重发。关闭或刷新页面后仍须核对原操作。")}
      action={<ActionButton label={t("核对原操作")} onAction={async () => { const result = await recovery.recover(); assertRead();
        if (result.status === "rejected") message.warning(t(result.message)); else setEditor(undefined); await refresh(); }} />} />}
    <QueryState loading={query.isLoading} error={query.error} onRetry={refresh}>
      {data && <><ListSection title={t("资产经营档案")} extra={<>
        <ActionButton label={t("刷新")} onAction={refresh} pending={query.isFetching} />
        {canWrite() && <Button disabled={blocked || query.isFetching} onClick={open}>{t(data.profile ? "修订经营档案" : "登记经营档案")}</Button>}</>}>
        <p className="muted">{t("当前保管地点")}：{data.custody.locationName} · {data.timeZone}</p>
        {data.profile ? <RecordFacts items={facts(data.profile)} /> : <Alert type="info" title={t("尚未登记经营档案，来源与权属待核")} />}
      </ListSection><ListSection title={t("原始单件登记来源")}>
        {data.registration?.status === "recorded" ? <><RecordFacts items={[
          { key: "event", label: t("原登记事件号"), value: data.registration.eventId },
          { key: "number", label: t("登记时资产编号"), value: data.registration.assetNoAtRegistration },
          { key: "recorded", label: t("原记录时间"), value: format(data.registration.recordedAt) },
          { key: "quantity", label: t("登记数量"), value: data.registration.quantity }
        ]} /><p className="muted">{t("原登记事件没有历史型号或地点，不能用当前资料补填；登记时间不等于采购、取得或付款时间。")}</p>
          {host.canAccess("rental", RENTAL_CATALOG_PAGES.acquisitions.permissions) && <Button disabled={query.isFetching} onClick={() => {
            assertRead(); if (snapshot.current !== data || data.registration?.status !== "recorded") return;
            const target = { coreId: "rental", pageId: RENTAL_CATALOG_PAGES.acquisitions.id }, page = live.current.host.pages.get(corePageKey(target.coreId, target.pageId));
            if (!page || !live.current.host.canAccess(target.coreId, page.definition.permissions)) return;
            live.current.host.navigate(`${resolveCorePageLocation(live.current.host.pages, target)}?${new URLSearchParams({ sourceType: "asset_onboarding", sourceId: data.registration.eventId })}`);
          }}>{t("查看关联取得凭证")}</Button>}</>
          : <Alert type={data.registration?.status === "missing" ? "info" : "warning"} title={t(data.registration?.status === "missing"
            ? "未找到原单件登记事件，历史来源待核。" : data.registration?.status === "conflict"
              ? "原单件登记来源冲突，请先核对历史记录。" : "原单件登记来源尚未提供，请核对服务端版本。")} />}
      </ListSection>
      {canReadCost() && !query.isFetching && data.registration?.status === "recorded" &&
        <SerializedAcquisitionCostPanel api={api} assetId={assetId} scopeKey={scopeKey} registrationId={data.registration.eventId}
          formatTime={format} assertCurrent={() => {
            assertRead();
            if (!canReadCost() || snapshot.current !== data) throw new DOMException("Aborted", "AbortError");
          }}/>}
      <AssetRentalLineagePanel key={`${scopeKey}:${assetId}`} {...context} timeZone={data.timeZone} />
      <ListSection title={t("经营档案修订履历")}><Table<RentalAssetOperatingProfileEvent> rowKey={row => row.after.revision}
        dataSource={data.history} pagination={{ pageSize: 10 }} locale={{ emptyText: t("暂无经营档案修订") }} columns={[
          { title: t("修订"), render: (_value, row) => row.after.revision }, { title: t("实际登记时间"), render: (_value, row) => format(row.after.recordedAt) },
          { title: t("资料生效时间"), render: (_value, row) => format(row.after.effectiveFrom) }, { title: t("修订原因"), dataIndex: "reason" },
          { title: t("操作"), render: (_value, row) => <Button disabled={query.isFetching} onClick={() => { assertRead();
            if (snapshot.current?.history.includes(row)) setHistoryRevision(row.after.revision); }}>{t("查看原修订")}</Button> }
        ]} />{data.historyTruncated && <p className="muted">{t("仅显示最近200次修订，更早原记录仍保留。")}</p>}</ListSection></>}
    </QueryState>
    <Drawer open={Boolean(selected)} onClose={() => setHistoryRevision(undefined)} title={t("经营档案原修订")}>
      {selected && <RecordDetailStack><p>{t("原操作号")}：{selected.operationId}</p><p>{t("修订原因")}：{selected.reason}</p>
        <ListSection title={t("修订后")}><RecordFacts items={facts(selected.after)} /></ListSection>
        <ListSection title={t("修订前")}>{selected.before ? <RecordFacts items={facts(selected.before)} /> : <p>{t("首次登记，无前次经营档案")}</p>}</ListSection>
      </RecordDetailStack>}
    </Drawer>
    <Drawer open={Boolean(editor)} title={t("修订经营档案")} onClose={() => edit.dismiss(() => setEditor(undefined))}
      footer={<SaveButton label={t("确认提交")} form={boundForm} pending={edit.busy} disabled={!editor || blocked || !canWrite() || query.isFetching || !data || editor.timeZone !== data.timeZone} onSave={edit.submit} />}>
      <Form form={form} layout="vertical" {...edit.formProps} disabled={edit.busy || blocked || !canWrite() || query.isFetching || !data || editor?.timeZone !== data.timeZone}>
        <Form.Item name="source" label={t("资产来源")} rules={[{ required: true }]}><Select options={Object.entries(sources).map(([value, label]) => ({ value, label: t(label) }))} /></Form.Item>
        <Form.Item name="ownerKind" label={t("登记权属")} rules={[{ required: true }]}><Select options={Object.entries(owners).map(([value, label]) => ({ value, label: t(label) }))} /></Form.Item>
        {ownerKind === "external" && <Form.Item name="ownerName" label={t("外部所有权人")} rules={[{ required: true, whitespace: true, max: ASSET_PROFILE_LIMITS.owner }]}><Input maxLength={ASSET_PROFILE_LIMITS.owner} /></Form.Item>}
        {([['acquiredAt', '取得时间'], ['activatedAt', '启用时间'], ['effectiveFrom', '资料生效时间']] as const).map(([name, label]) => <Form.Item key={name} name={name}
          label={`${t(label)} (${editor?.timeZone ?? ''})`} {...businessDateBinding(editor?.timeZone, data?.profile?.[name] ?? undefined)}
          rules={[{ required: name === "effectiveFrom" }, { validator: async (_rule, value) => {
            if (value && (!businessInstantValid(value) || Date.parse(value) > Date.now())) throw new Error(t("请填写已发生且无夏令时歧义的时间")); } }]}>
          <DatePicker needConfirm showTime={{ format: "HH:mm" }} format="YYYY-MM-DD HH:mm" showNow={false} /></Form.Item>)}
        <Form.Item name="currency" label={t("经营币种")}><Select allowClear placeholder={t("待核实")} options={RENTAL_CURRENCY_CODES.map(value => ({ value, label: value }))} /></Form.Item>
        <Form.Item name="sourceReference" label={t("来源依据编号")} extra={t("填写原凭证编号或历史补录依据；文件和金额在后续取得凭证办理。")}
          rules={[{ max: ASSET_PROFILE_LIMITS.reference }]}><Input maxLength={ASSET_PROFILE_LIMITS.reference} /></Form.Item>
        <Form.Item name="note" label={t("经营资料说明")} rules={[{ max: ASSET_PROFILE_LIMITS.note }]}><Input.TextArea rows={3} maxLength={ASSET_PROFILE_LIMITS.note} /></Form.Item>
        <Form.Item name="reason" label={t("修订原因")} rules={[{ required: true, whitespace: true, max: ASSET_PROFILE_LIMITS.reason }]}><Input.TextArea rows={2} maxLength={ASSET_PROFILE_LIMITS.reason} /></Form.Item>
        <Form.Item name="confirmed" valuePropName="checked" rules={[{ validator: async (_rule, value) => { if (value !== true) throw new Error(t("请确认本次登记依据")); } }]}>
          <Checkbox>{t("确认按现有依据登记，未知字段保留待核实。")}</Checkbox>
        </Form.Item>
      </Form>
    </Drawer>
  </RecordDetailStack>;
}
