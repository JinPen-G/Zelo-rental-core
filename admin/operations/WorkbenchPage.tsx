/** Tenant operations overview. Uses the existing report/todo APIs and their scope;
 * local exploration cannot settle money, alter inventory, or execute a todo. */
import { useLayoutEffect, useRef, useState } from "react";
import { resolveCorePageLocation, type CorePageLocation } from "@rental-os/core-contracts";
import { CorePage, CorePageActions, useCorePageHost, type CoreAdminPageAction } from "@rental-os/platform-admin/core";
import { rentalOrderLocation } from "../orders/pages";
import { rentalWorkOrderLocation } from "../work-orders/pages";
import { RENTAL_CATALOG_CORE_ID, RENTAL_CATALOG_PAGES } from "../catalog/pages";
import { useRentalOperationsContext } from "./page-context";
import { rentalOperationsLocation } from "./pages";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Activity, ArrowRight, Info, MapPin, Users } from "lucide-react";
import { formatRentalMoney, type RentalWorkbenchTodo, type RentalWorkspaceReportFilter } from "@rental-os/rental-core";
import { useLocale } from "@rental-os/platform-admin/locale";
import { QueryState } from "@rental-os/platform-admin/core";
import { Alert, AnimatedNumber, App, Button, DonutChart, InfoPopover, Segmented } from "@rental-os/platform-admin/ui";
import { AnimatedIcon } from "@rental-os/platform-admin/ui";
import { ContentTransition } from "@rental-os/platform-admin/ui";
import { InventoryOverview } from "./insights/InventoryOverview";
import { InsightPanel, RankedFacts, ViewChoice } from "./insights/OperationalCharts";
import { orderStatusChartColor } from "../orders/orderStatusSemantics";
import { WorkbenchMetrics } from "./WorkbenchMetrics";
import { WorkbenchTodoQueue } from "./WorkbenchTodoQueue";
import { overviewOrderFacts, overviewOrderLabels, overviewPeriodLabels, overviewPeriodStart, overviewTodoTarget, type OverviewPeriod } from "./workbenchPresentation";
import viewStyles from "./insights/OperationalCharts.module.css";
import styles from "./WorkbenchOverview.module.css";

export function WorkbenchPage() {
  const { queryScope: scope } = useRentalOperationsContext();
  return <WorkbenchContent key={scope} scope={scope} />;
}

function WorkbenchContent({ scope }: { scope: string }) {
  const { api, session, components: { CustomerPreview } } = useRentalOperationsContext();
  const [period, setPeriod] = useState<OverviewPeriod>("month");
  const [pulseTab, setPulseTab] = useState<"orders" | "inventory">("orders");
  const [activeStatus, setActiveStatus] = useState<string | null>(null);
  const [locationId, setLocationId] = useState<string>();
  const resolvedPeriod = useRef(period);
  const host = useCorePageHost();
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const canReportReconciliation = () => active.current && host.canAccess(host.page.coreId, [{ resource: "finance", action: "reconcile" }]);
  const navigate = (to: CorePageLocation) => host.navigate(resolveCorePageLocation(host.pages, to));
  const { message } = App.useApp();
  const { t, locale } = useLocale();
  const hasPermission = session.hasPermission;
  const canViewOrders = hasPermission("rental-os:order:view");
  const canViewAssets = hasPermission("rental-core:asset:view");
  const canViewWorkOrders = hasPermission("rental-core:maintenance:view");
  const canReconcilePayments = hasPermission("rental-os:finance:reconcile");
  const showMetrics = hasPermission("rental-os:report:view") && (canViewOrders || canViewAssets);
  const filter: RentalWorkspaceReportFilter = { from: overviewPeriodStart(period) };
  const report = useQuery({ queryKey: ["rental-core", "operation-report", scope, filter], queryFn: ({ signal }) => api.operationReport(filter, { signal }), enabled: showMetrics,
    placeholderData: (previous, previousQuery) => previousQuery?.queryKey[2] === scope ? previous : undefined });
  const todos = useQuery({ queryKey: ["rental-core", "workbench-todos", scope], queryFn: ({ signal }) => api.workbenchTodos({ signal }) });
  const reconcilePayments = useMutation({
    mutationFn: () => api.reconcilePayments(),
    onSuccess: result => {
      if (!canReportReconciliation()) return;
      if (result.failed > 0 || result.pending > 0) message.warning(t("已核对 {processed} 笔，{pending} 笔仍待核对，{failed} 笔需要人工处理", { processed: result.processed, pending: result.pending, failed: result.failed }));
      else message.success(t("支付对账完成，共处理 {processed} 笔", { processed: result.processed }));
    },
    onError: (error: Error) => { if (canReportReconciliation()) message.error(error.message || t("支付对账失败")); },
  });
  // Never display stale report money as a successful read after an error.
  const data = report.isError ? undefined : report.data;
  const money = (value: number) => data?.currency ? formatRentalMoney(value, data.currency)
    : t("{amount}（币种未提供）", { amount: new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value) });
  if (data && !report.isPlaceholderData) resolvedPeriod.current = period;
  const periodLabel = t(overviewPeriodLabels[report.isPlaceholderData ? resolvedPeriod.current : period]);
  const statusRows = (data?.statusBreakdown ?? []).filter(row => row.count > 0).map(row => ({ ...row, name: t(overviewOrderLabels[row.status] ?? row.status) }));
  const status = statusRows.find(row => row.status === activeStatus);
  const facts = data ? overviewOrderFacts(data) : undefined;
  const locations = [...(data?.locationBreakdown ?? [])].sort((a, b) => b.receivableTotal - a.receivableTotal);
  const selectedLocation = locations.find(row => row.locationId === locationId) ?? locations[0];
  const access = { orders: canViewOrders, workOrders: canViewWorkOrders };
  const openTodo = (item: RentalWorkbenchTodo) => {
    if (todos.isFetching || todos.isError) return;
    const target = overviewTodoTarget(item, access);
    if (target) navigate(target.route === "workOrderDetail"
      ? rentalWorkOrderLocation(target.id) : rentalOrderLocation(target.id));
  };
  const refresh = () => Promise.all([showMetrics ? report.refetch() : Promise.resolve(), todos.refetch()]);
  const effectivePulse = canViewOrders && canViewAssets ? pulseTab : canViewOrders ? "orders" : "inventory";

  const pageActions: CoreAdminPageAction<Record<string, unknown>>[] = [{
        id: "refresh", kind: "command", label: t("刷新经营概览"), slot: "content:view-tools",
        icon: <AnimatedIcon name="refresh" busy={report.isFetching || todos.isFetching} />,
        presentation: { control: "button", type: "text", iconOnly: true },
        pending: report.isFetching || todos.isFetching, execute: refresh,
      }];
  if (canReconcilePayments) pageActions.push({
        id: "reconcile-payments", kind: "command", label: t("核对支付与退款"),
        slot: "content:maintenance-tools", emphasis: "secondary",
        permissions: [{ resource: "finance", action: "reconcile" }], pending: reconcilePayments.isPending,
        execute: async () => {
          const result = await reconcilePayments.mutateAsync();
          if (result.failed > 0 || result.pending > 0) throw new Error("Reconciliation requires attention");
        },
      });

  return <CorePage description={data ? t("更新于 {time}", { time: new Date(data.generatedAt).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" }) }) : undefined}
      actions={pageActions}
      toolsPlacement="view" tools={<CorePageActions slot="content:view-tools" />}
      view={showMetrics ? <div className={styles.periodRow}>
        <Segmented aria-label={t("统计期间")} value={period} onChange={value => setPeriod(value as OverviewPeriod)} options={Object.entries(overviewPeriodLabels).map(([value, label]) => ({ value, label: t(label) }))} />
        <InfoPopover title={t("口径说明")} content={t("订单按起租时间统计，待办与库存为当前状态")}>
          <button type="button" className={viewStyles.infoTrigger} aria-label={t("口径说明")}>
            <Info size={14} aria-hidden="true" />
          </button>
        </InfoPopover>
        {report.isPlaceholderData && <span className={styles.periodCaption} role="status">{t("正在更新所选期间")}</span>}
      </div> : undefined}>
    <div className={styles.page}>
      {showMetrics ? <QueryState loading={report.isLoading} error={report.error} onRetry={() => report.refetch({ throwOnError: true })}>
        {data && <WorkbenchMetrics data={data} periodLabel={periodLabel} orders={canViewOrders} assets={canViewAssets} busy={report.isFetching}
          onOpen={target => navigate(target === "orders" ? rentalOrderLocation() : target === "assets" ? { coreId: RENTAL_CATALOG_CORE_ID, pageId: RENTAL_CATALOG_PAGES.assets.id } : rentalOperationsLocation("operationReport"))} />}
      </QueryState> : <Alert type="info" title={t("当前账号仅可查看工作台待办")} description={t("订单、库存和金额指标需要报表查看权限及相应的数据查看权限。")} />}

      <div className={showMetrics && data ? styles.cockpitGrid : styles.singleColumn}>
        <section className={styles.todoSection}>
          <QueryState loading={todos.isLoading} error={todos.error} onRetry={() => todos.refetch({ throwOnError: true })}>
            <WorkbenchTodoQueue items={todos.data?.items ?? []} busy={todos.isFetching || todos.isError} formatAmount={money} canOpen={item => Boolean(overviewTodoTarget(item, access))}
              onOpen={openTodo} onRefresh={() => todos.refetch({ throwOnError: true })} />
          </QueryState>
          {canReconcilePayments && <div className={styles.maintenanceTools}>
            <CorePageActions slot="content:maintenance-tools" />
          </div>}
        </section>

        {showMetrics && data && (canViewOrders || canViewAssets) && <InsightPanel
          title={t(effectivePulse === "orders" ? "订单履约状态" : "库存水位")}
          description={effectivePulse === "orders" ? `${periodLabel} · ${t("非草稿")}` : t("当前快照")}
          icon={<Activity size={14} />}
          info={effectivePulse === "inventory" ? { title: t("库存快照说明"), content: t("库存快照不随报表日期变化") } : undefined}
          actions={canViewOrders && canViewAssets
            ? <ViewChoice value={pulseTab} onChange={value => setPulseTab(value as "orders" | "inventory")} options={[{ value: "orders", label: t("订单") }, { value: "inventory", label: t("库存") }]} />
            : undefined}>
          <ContentTransition value={effectivePulse}>
            {effectivePulse === "orders" ? <div className={styles.pulseBody} aria-busy={report.isFetching}>
              {statusRows.length > 0 ? <div className={styles.orderChart}>
                <DonutChart data={statusRows.map(row => ({ key: row.status, label: row.name, value: row.count, color: orderStatusChartColor(row.status) }))}
                  label={t("订单状态")} unit={t("单")} totalLabel={t("期间订单")} size={160} thickness={18}
                  activeKey={status?.status ?? null} onActiveChange={setActiveStatus} legendAction="select" groupBelow={0} maxSegments={statusRows.length + 1}
                  otherLabel={t("其他")} emptyLabel={t("暂无订单")} formatValue={value => new Intl.NumberFormat(locale).format(value)} />
              </div> : <div className={viewStyles.compactEmpty}>{t("暂无订单")}</div>}
              <dl className={`${viewStyles.snapshotFacts} ${viewStyles.twoCol}`}>
                <div><dt>{t("履约中")}</dt><dd><AnimatedNumber value={facts!.active} /></dd></div>
                <div><dt>{t("已关闭")}</dt><dd><AnimatedNumber value={facts!.completed} /></dd></div>
                <div><dt>{t("异常订单")}</dt><dd><AnimatedNumber value={data.exceptionOrderCount} /></dd></div>
                <div><dt>{t("平均租期")}</dt><dd>{data.utilization.orderOccupancy.averageHours} <small>{t("小时")}</small></dd></div>
              </dl>
              <div className={styles.pulseFooter}>
                <span>{statusRows.length > 0 ? (status ? t("已固定查看：{status}", { status: status.name }) : t("悬停查看占比，点击保留选择")) : ""}</span>
                <div className={styles.pulseFooterActions}>
                  {status && <Button size="small" type="text" onClick={() => setActiveStatus(null)}>{t("清除选择")}</Button>}
                  <Button size="small" type="text" onClick={() => navigate(rentalOrderLocation())}>{t("订单管理")}<ArrowRight size={14} /></Button>
                </div>
              </div>
            </div> : <div className={styles.pulseBody} aria-busy={report.isFetching}>
              <InventoryOverview utilization={data.utilization} compact />
              <div className={styles.pulseFooter}>
                <span />
                <Button size="small" type="text" onClick={() => navigate({ coreId: RENTAL_CATALOG_CORE_ID, pageId: RENTAL_CATALOG_PAGES.assets.id })}>{t("资产与库存")}<ArrowRight size={14} /></Button>
              </div>
            </div>}
          </ContentTransition>
        </InsightPanel>}
      </div>

      {showMetrics && data && canViewOrders && <div className={styles.customerGrid}>
        <InsightPanel title={t("客户贡献")} icon={<Users size={14} />}
          description={data.customerBreakdown.length > 0 ? t("当前期间 {count} 位客户", { count: data.customerBreakdown.length }) : t("按当前筛选应收金额排序")}
          info={{ title: t("口径说明"), content: t("应收金额不代表实际到账") }}
          actions={<Button type="text" size="small" onClick={() => navigate(rentalOperationsLocation("operationReport"))}>{t("经营报表")}<ArrowRight size={14} /></Button>}>
          <RankedFacts rows={[...data.customerBreakdown].sort((a, b) => b.receivableTotal - a.receivableTotal).slice(0, 5).map((row, index) => ({
            id: `${row.customerType}:${row.customerId ?? index}`,
            label: <CustomerPreview customerId={row.customerId} name={row.customerName} type={row.customerType === "corporate" ? "corporate" : "personal"} snapshot presentation="list" secondary={t(row.orderCount === 1 ? "1 单" : "{count} 单", { count: row.orderCount })} />,
            value: row.receivableTotal,
          }))} format={money} empty={t("暂无订单")} />
        </InsightPanel>

        <InsightPanel title={t("履约地点贡献")} icon={<MapPin size={14} />}
          description={t("按当前筛选应收金额排序")}
          info={{ title: t("口径说明"), content: t("地点与客户名称沿用下单时资料") }}>
          <RankedFacts rows={locations.slice(0, 5).map(row => ({
            id: row.locationId,
            label: row.locationName,
            value: row.receivableTotal,
            note: t(row.orderCount === 1 ? "1 单" : "{count} 单", { count: row.orderCount }),
            active: locations.length > 1 && selectedLocation?.locationId === row.locationId,
            onOpen: locations.length > 1 ? () => setLocationId(row.locationId) : undefined,
          }))} format={money} empty={t("暂无订单")} />
          {selectedLocation && <ContentTransition value={selectedLocation.locationId}>
            <div className={styles.locationDetail} role="region" aria-label={t("地点经营明细")}>
              {locations.length > 1 && <p>{selectedLocation.locationName}</p>}
              <dl className={styles.locationFacts}>
                <div><dt>{t("订单量")}</dt><dd>{selectedLocation.orderCount}</dd></div>
                <div><dt>{t("租赁收入")}</dt><dd>{money(selectedLocation.rentalRevenue)}</dd></div>
                <div><dt>{t("优惠金额")}</dt><dd>{money(selectedLocation.discountTotal)}</dd></div>
                <div><dt>{t("异常费用")}</dt><dd>{money(selectedLocation.exceptionFeeTotal)}</dd></div>
              </dl>
            </div>
          </ContentTransition>}
        </InsightPanel>
      </div>}
    </div>
  </CorePage>;
}
