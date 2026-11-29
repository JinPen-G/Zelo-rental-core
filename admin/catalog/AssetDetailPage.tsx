/** 单车/资产详情组合原受权资产、人工管控、状态历史与工单读取。
 * 路由仅定位对象；每项读取和导航复核当前会话及原权限，库存释放仍走原工单流程。 */
import { useLayoutEffect, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { corePageKey, resolveCorePageLocation, type CorePageLocation } from "@rental-os/core-contracts";
import { CorePage, QueryState, useCorePageHost, type CoreAdminPageAction } from "@rental-os/platform-admin/core";
import { useLocale } from "@rental-os/platform-admin/locale";
import { ActionButton, Alert, ArrowLeftOutlined, Button, DataTableStatus, DataTableText, ListSection, RecordDetailLayout,
  RecordDetailStack, Table, Tabs } from "@rental-os/platform-admin/ui";
import type { RentalAssetControl, RentalAssetStatusHistory, RentalWorkOrder, RentalWorkOrderType } from "@rental-os/rental-core";
import type { RentalCatalogPageContext } from "./page-context";
import { rentalAssetLocation, RENTAL_CATALOG_PAGES } from "./pages";
import { AssetOperatingProfilePanel } from "./AssetOperatingProfilePanel";
import { rentalWorkOrderLocation } from "../work-orders/pages";

const statusLabels: Record<string, string> = { available: "可用", reserved: "已预占", rented: "租赁中",
  inspection: "检查中", maintenance: "维护中", disabled: "停用" };
const sourceLabels: Record<RentalAssetStatusHistory["source"], string> = {
  onboarding: "资产登记", manual: "资料维护", order: "订单流程", disposition: "归还处置"
};
const workTypes: Record<RentalWorkOrderType, string> = { cleaning: "清洁", restock: "补货/缺件", calibration: "校准", repair: "维修" };
const workStatuses: Record<string, string> = { pending: "待处理", in_progress: "处理中", pending_review: "待验收",
  completed: "已完成", rejected: "验收驳回", cancelled: "已取消" };
const controlStatuses = { active: "未解除", cancelled: "已取消", released: "已解除" };
// 原接口未供给营业时区，不用浏览器时区重解释历史；保留事实自带的偏移。
const recordedTime = (value: string) => <time dateTime={value}>{value.replace("T", " ").replace(/Z$/u, " UTC")}</time>;

export function AssetDetailPage(context: RentalCatalogPageContext) {
  const { assetId = "" } = useParams<{ assetId: string }>();
  return <AssetDetailBody key={JSON.stringify([context.scopeKey, assetId])} {...context} assetId={assetId} />;
}

function AssetDetailBody({ api, scopeKey, currentScopeKey, operationScopeKey, assetId }: RentalCatalogPageContext & { assetId: string }) {
  const host = useCorePageHost(), { t } = useLocale();
  const [tab, setTab] = useState("history");
  const active = useRef(false), live = useRef({ host, scopeKey, assetId });
  live.current = { host, scopeKey, assetId };
  useLayoutEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const sameScope = () => Boolean(scopeKey) && currentScopeKey() === scopeKey
    && live.current.scopeKey === scopeKey && live.current.assetId === assetId;
  const canRead = () => sameScope() && (
    live.current.host.canAccess("rental", [{ resource: "asset", action: "view" }])
    || live.current.host.canAccess("rental", [{ resource: "asset", action: "manage" }]));
  const canReadWork = () => canRead() && live.current.host.canAccess("rental", [{ resource: "maintenance", action: "view" }]);
  const assertRead = (work = false) => {
    if (!active.current || !(work ? canReadWork() : canRead())) throw new DOMException(t("当前资产页面已失效"), "AbortError");
  };
  const asset = useQuery({ queryKey: ["rental-core", "asset-detail", scopeKey, assetId], enabled: Boolean(assetId) && canRead(), retry: false,
    queryFn: async ({ signal }) => { assertRead(); const rows = await api.assets({ signal }); assertRead(); return rows.find(row => row.id === assetId) ?? null; } });
  const current = canRead() && !asset.isError && asset.data?.id === assetId ? asset.data : undefined;
  const visibleAsset = useRef(current); visibleAsset.current = current;
  // 管控不改写原资产状态，必须单独读取；沿 asset-detail 前缀参与原管控提交后的缓存失效。
  const controlQuery = useQuery({ queryKey: ["rental-core", "asset-detail", scopeKey, assetId, "controls"],
    enabled: Boolean(current), retry: false,
    queryFn: async ({ signal }) => {
      assertRead(); const rows = await api.assetControls(assetId, { signal }); assertRead();
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");
      if (rows.some(row => row.assetId !== assetId)) throw new Error(t("管控资料与当前资产不一致，请重新读取"));
      return rows;
    } });
  const controlRows = current && !controlQuery.isError ? controlQuery.data : undefined;
  const visibleControls = useRef(controlRows); visibleControls.current = controlQuery.isFetching ? undefined : controlRows;
  const unreleased = controlRows?.filter(row => row.status === "active");
  const refreshControls = async () => { assertRead(); await controlQuery.refetch({ throwOnError: true }); assertRead(); };
  const history = useQuery({ queryKey: ["rental-core", "asset-status-history", assetId, scopeKey],
    enabled: Boolean(current) && tab === "history", retry: false,
    queryFn: async ({ signal }) => { assertRead(); const rows = await api.assetStatusHistory(assetId, { signal }); assertRead(); return rows; } });
  const workOrders = useQuery({ queryKey: ["rental-core", "asset-work-orders", scopeKey, assetId],
    enabled: Boolean(current) && canReadWork() && tab === "work", retry: false,
    queryFn: async ({ signal }) => { assertRead(true); const rows = await api.workOrders(undefined, { signal }); assertRead(true); return rows.filter(row => row.assetId === assetId); } });
  const canOpen = (target: CorePageLocation) => {
    const page = live.current.host.pages.get(corePageKey(target.coreId, target.pageId));
    return Boolean(page && live.current.host.canAccess(target.coreId, page.definition.permissions));
  };
  const navigate = (target: CorePageLocation, selectedAsset = false, controlId?: string) => {
    if (!active.current || !canRead() || !canOpen(target) || selectedAsset && !visibleAsset.current) return;
    const path = resolveCorePageLocation(live.current.host.pages, target);
    live.current.host.navigate(selectedAsset ? `${path}?${new URLSearchParams({ assetId, ...(controlId ? { controlId } : {}) })}` : path);
  };
  const actions: CoreAdminPageAction<unknown>[] = [{ id: "back-assets", kind: "open", slot: "navigation", label: { default: t("返回列表") },
    permissions: RENTAL_CATALOG_PAGES.assets.permissions, icon: <ArrowLeftOutlined />, open: () => navigate(rentalAssetLocation()) }];
  if (canRead()) actions.push({ id: "refresh-asset", kind: "command", slot: "tools", label: { default: t("刷新") }, intent: "refresh",
    permissions: RENTAL_CATALOG_PAGES.assetDetail.permissions, pending: asset.isFetching || controlQuery.isFetching || history.isFetching || workOrders.isFetching,
    execute: async () => {
      assertRead(); const result = await asset.refetch({ throwOnError: true }); assertRead();
      if (!result.data) return;
      const results = await Promise.allSettled([refreshControls(),
        ...(tab === "history" ? [history.refetch({ throwOnError: true })] : []),
        ...(tab === "work" && canReadWork() ? [workOrders.refetch({ throwOnError: true })] : [])]);
      assertRead();
      const failure = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
      if (failure) throw failure.reason;
    } });
  const schedule = { coreId: "rental", pageId: RENTAL_CATALOG_PAGES.schedule.id };
  if (current && canOpen(schedule)) actions.push({ id: "asset-schedule", kind: "open", label: { default: t("查看排班") },
    permissions: RENTAL_CATALOG_PAGES.schedule.permissions, open: () => navigate(schedule, true) });
  if (current && canReadWork() && canOpen(rentalWorkOrderLocation())) actions.push({ id: "asset-maintenance", kind: "open",
    label: { default: t("养护管控") }, permissions: [{ resource: "maintenance", action: "view" }], open: () => navigate(rentalWorkOrderLocation(), true) });
  const controls = { coreId: "rental", pageId: RENTAL_CATALOG_PAGES.controls.id };
  const openControl = (row: RentalAssetControl) => {
    if (!visibleControls.current?.includes(row)) return;
    navigate(controls, true, row.id);
  };
  if (current && canOpen(controls)) actions.push({ id: "asset-controls", kind: "open", label: { default: t("人工管控中心") },
    permissions: RENTAL_CATALOG_PAGES.controls.permissions, open: () => navigate(controls, true) });
  const transfers = { coreId: "rental", pageId: RENTAL_CATALOG_PAGES.transfers.id };
  if (current && canOpen(transfers)) actions.push({ id: "asset-transfers", kind: "open", label: { default: t("车辆调拨") },
    permissions: RENTAL_CATALOG_PAGES.transfers.permissions, open: () => navigate(transfers, true) });
  const title = current?.assetNo ?? t("资产详情");
  return <RecordDetailLayout title={title} onBack={() => navigate(rentalAssetLocation())}
    header={<CorePage title={title} actions={actions}>{null}</CorePage>}
    status={current && <DataTableStatus tone={current.status === "maintenance" || current.status === "inspection" ? "warning" : "neutral"}>
      {t(statusLabels[current.status] ?? current.status)}</DataTableStatus>}
    facts={current ? [{ key: "model", label: t("型号"), value: current.itemGroupName }, { key: "location", label: t("地点"), value: current.locationName },
      { key: "serial", label: t("序列号"), value: current.serialNo || t("未登记序列号") },
      { key: "updated", label: t("更新时间"), value: recordedTime(current.updatedAt) }] : undefined}>
    {!canRead() ? <Alert type="warning" showIcon title={t("资产读取受限")} /> : <QueryState loading={asset.isLoading} error={asset.error}
      onRetry={() => { assertRead(); return asset.refetch({ throwOnError: true }); }} transitionKey={`${scopeKey}:${assetId}`}>
      {!current ? <Alert type="warning" showIcon title={t("未找到当前范围内的资产")} /> : <RecordDetailStack>
        {current.transfer && <Alert type="warning" showIcon title={t("车辆正在调拨，当前不可出租")}
          description={<>{t("实际调出")}：{recordedTime(current.transfer.dispatchedAt)} · {t("预计到达")}：{current.transfer.plannedArrivalAt ? recordedTime(current.transfer.plannedArrivalAt) : "—"}</>} />}
        {(current.status === "maintenance" || current.status === "inspection" || current.status === "disabled") && <Alert type="warning" showIcon
          title={t("该资产当前存在库存限制")} description={t("工单完成或计划时间到达不等于恢复可租，请以原验收和库存结果为准。")} />}
        {controlQuery.isError ? tab !== "controls" && <Alert type="warning" showIcon title={t("人工管控读取失败，当前限制尚未核明")}
          action={<ActionButton label={t("重新读取管控")} pending={controlQuery.isFetching} onAction={refreshControls} />} />
          : controlQuery.isLoading ? tab !== "controls" && <Alert type="info" showIcon title={t("正在读取该资产的人工管控")} />
          : Boolean(unreleased?.length) && <Alert type={unreleased!.some(row => row.policy.blocksRental) ? "warning" : "info"} showIcon
            title={t("存在 {count} 条未解除人工管控", { count: unreleased!.length })}
            description={t("未来管控从开始时点影响库存；计划结束不自动释放，请查看各条管控的出租限制。")}
            action={<Button onClick={() => { assertRead(); setTab("controls"); }}>{t("查看管控记录")}</Button>} />}
        <Tabs aria-label={t("资产详情")} activeKey={tab} onChange={setTab} items={[
          { key: "operating", label: t("经营档案"), children: tab === "operating" && <AssetOperatingProfilePanel key={`${scopeKey}:${assetId}`} api={api} scopeKey={scopeKey}
            currentScopeKey={currentScopeKey} operationScopeKey={operationScopeKey} assetId={assetId} /> },
          { key: "controls", label: t("人工管控"), children: <ListSection>
            <QueryState loading={controlQuery.isLoading} error={controlQuery.error} onRetry={refreshControls}>
              <Table<RentalAssetControl> rowKey="id" dataSource={controlRows} pagination={{ pageSize: 10 }}
                refreshing={controlQuery.isFetching} onRefresh={refreshControls}
                locale={{ emptyText: t("当前范围内没有该资产的管控记录") }} columns={[
                  { title: t("管控类型"), render: (_: unknown, row) => <DataTableText primary={row.policy.name} secondary={row.reason} /> },
                  { title: t("状态"), render: (_: unknown, row) => t(controlStatuses[row.status]) },
                  { title: t("开始时间"), dataIndex: "startAt", render: recordedTime },
                  { title: t("计划结束"), render: (_: unknown, row) => row.plannedEndAt ? recordedTime(row.plannedEndAt) : t("结束未定") },
                  { title: t("实际结束"), render: (_: unknown, row) => row.endedAt ? recordedTime(row.endedAt) : t("未解除") },
                  { title: t("阻止出租"), render: (_: unknown, row) => t(row.policy.blocksRental ? "是" : "否") },
                  { title: t("解除须验收"), render: (_: unknown, row) => t(row.policy.releaseRequiresAcceptance ? "是" : "否") },
                  { title: t("操作"), render: (_: unknown, row) => canOpen(controls)
                    ? <Button onClick={() => openControl(row)}>{t("管控详情")}</Button> : t("来源读取受限") }
                ]} />
            </QueryState>
          </ListSection> },
          { key: "history", label: t("状态历史"), children: <ListSection>
            <QueryState loading={history.isLoading} error={history.error} onRetry={() => { assertRead(); return history.refetch({ throwOnError: true }); }}>
              <Table<RentalAssetStatusHistory> rowKey="id" dataSource={history.isError ? undefined : history.data} pagination={{ pageSize: 10 }}
                refreshing={history.isFetching} onRefresh={() => { assertRead(); return history.refetch({ throwOnError: true }); }}
                locale={{ emptyText: t("暂无已登记的状态历史") }} columns={[
                  { title: t("时间"), dataIndex: "createdAt", render: recordedTime },
                  { title: t("状态变化"), render: (_: unknown, row) => `${row.fromStatus ? t(statusLabels[row.fromStatus] ?? row.fromStatus) : "—"} → ${t(statusLabels[row.toStatus] ?? row.toStatus)}` },
                  { title: t("来源"), dataIndex: "source", render: (value: RentalAssetStatusHistory["source"]) => t(sourceLabels[value]) },
                  { title: t("原因"), dataIndex: "reason" }, { title: t("操作人"), dataIndex: "operator" }
                ]} />
              <p className="muted">{t("显示最近200条原状态记录；记录缺失不代表过去没有限制。")}</p>
            </QueryState>
          </ListSection> },
          { key: "work", label: t("养护工单"), children: !canReadWork() ? <Alert type="info" showIcon title={t("养护记录读取受限")} /> : <ListSection>
            <QueryState loading={workOrders.isLoading} error={workOrders.error} onRetry={() => { assertRead(true); return workOrders.refetch({ throwOnError: true }); }}>
              <Table<RentalWorkOrder> rowKey="id" dataSource={workOrders.isError ? undefined : workOrders.data} pagination={{ pageSize: 10 }}
                refreshing={workOrders.isFetching} onRefresh={() => { assertRead(true); return workOrders.refetch({ throwOnError: true }); }}
                locale={{ emptyText: t("当前范围内没有该资产的养护工单") }} columns={[
                  { title: t("工单号"), dataIndex: "workNo", render: (value: string, row) => <DataTableText primary={value} secondary={t(workTypes[row.type])} /> },
                  { title: t("状态"), dataIndex: "status", render: (value: string) => t(workStatuses[value] ?? value) },
                  { title: t("处理原因"), dataIndex: "reason" },
                  { title: t("负责人"), render: (_: unknown, row) => row.assigneeName || t("未派工") },
                  { title: t("更新时间"), dataIndex: "updatedAt", render: recordedTime },
                  { title: t("操作"), render: (_: unknown, row) => canOpen(rentalWorkOrderLocation(row.id))
                    ? <Button onClick={() => { assertRead(true); navigate(rentalWorkOrderLocation(row.id), true); }}>{t("查看工单")}</Button> : t("来源读取受限") }
                ]} />
            </QueryState>
          </ListSection> }
        ]} />
      </RecordDetailStack>}
    </QueryState>}
  </RecordDetailLayout>;
}
