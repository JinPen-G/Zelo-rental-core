import { MetricBand, ViewChoice, type MetricBandItem } from "./insights/OperationalCharts";
import insightStyles from "./insights/OperationalCharts.module.css";
import { ReportAnalysis } from "./insights/ReportAnalysis";
import { ContentTransition } from "@rental-os/platform-admin/ui";
import { DownloadOutlined, ReloadOutlined } from "@rental-os/platform-admin/ui";
import type {
  RentalWorkspaceCustomerBreakdownRow,
  RentalWorkspaceLocationBreakdownRow,
  RentalWorkspaceOperationReport,
  RentalWorkspaceReportFilter
} from "@rental-os/rental-core";
import { RentalCoreOrderStatus, formatRentalMoney, rentalCurrencySymbol } from "@rental-os/rental-core";
import { useQuery } from "@tanstack/react-query";
import { Col, Descriptions, Row, Space, Tag } from "antd";
import { ReceiptText, ShieldAlert, ShoppingBag, Wallet } from "lucide-react";
import { AnimatedNumber, DataTableMoney, DataTableText, Tabs } from "@rental-os/platform-admin/ui";
import { ListFilterBar, ListFilterItem, ListSection, App } from "@rental-os/platform-admin/ui";
import { Alert, DatePicker, Table, TableRefreshProvider } from "@rental-os/platform-admin/ui";
import { Input } from "@rental-os/platform-admin/ui";
import { Select } from "@rental-os/platform-admin/ui";
import { Button } from "@rental-os/platform-admin/ui";
import dayjs, { type Dayjs } from "dayjs";
import { useLayoutEffect, useRef, useState } from "react";
import { CorePage, CorePageActions, useCorePageHost } from "@rental-os/platform-admin/core";
import { useRentalOperationsContext } from "./page-context";
import { QueryState } from "@rental-os/platform-admin/core";
import { useLocale } from "@rental-os/platform-admin/locale";
import { orderStatusTagColor } from "../orders/orderStatusSemantics";

/**
 * REPORT-01A/01B：当前经营空间经营报表。
 *
 * 三条口径在这一层就固定：
 *   1. **指标定义不随品类变化**。页面标题用当前品类术语（器材/装备/车辆/设备），
 *      但「租赁收入」「应收金额」的算法四个品类完全一致，因此指标卡的标签
 *      是固定文案，不做术语替换——否则同一个数字在两个空间会被读成两种含义。
 *   2. **不展示任何车辆/履约地点专用字段**。车牌、门店、计费模式在非车辆品类里
 *      根本不存在；报表只显示 Rental Core 规范化事实。
 *   3. **库存与资产是当前快照，不是区间利用率**。库里没有资产状态历史，
 *      因此区间利用率在数据上不存在；页面必须把这一点显著标出来，
 *      否则运营会拿快照当区间利用率做决策。
 */
const statusLabels: Record<string, string> = {
  [RentalCoreOrderStatus.Reserved]: "已预订",
  [RentalCoreOrderStatus.PickupOverdue]: "待确认爽约",
  [RentalCoreOrderStatus.ReadyForPickup]: "待取",
  [RentalCoreOrderStatus.Renting]: "在租",
  [RentalCoreOrderStatus.ReturnInspection]: "归还检查",
  [RentalCoreOrderStatus.Settling]: "待结算",
  [RentalCoreOrderStatus.Completed]: "已关闭",
  [RentalCoreOrderStatus.Cancelled]: "已取消",
  [RentalCoreOrderStatus.NoShow]: "已爽约"
};

const exceptionLabels: Record<string, string> = {
  overdue: "逾期费用",
  damage: "损坏费用",
  cancellation: "取消费用"
};

const assetStatusLabels: Record<string, string> = {
  available: "可租", reserved: "已预占", rented: "在租",
  inspection: "检查中", maintenance: "维修中", disabled: "已停用"
};

const percent = (value: number) => `${(Number(value) * 100).toFixed(2)}%`;
export function WorkspaceOperationReportPage() {
  const { message } = App.useApp();
  const { t } = useLocale();
  const { api, queryScope: scope } = useRentalOperationsContext();
  const host = useCorePageHost();
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const isCurrent = () => active.current && host.canAccess(host.page.coreId, host.page.definition.permissions);
  const [range, setRange] = useState<[Dayjs | null, Dayjs | null] | null>(null);
  const [locationId, setLocationId] = useState<string>();
  const [customerId, setCustomerId] = useState<string>();
  const [customerType, setCustomerType] = useState<RentalWorkspaceReportFilter["customerType"]>();
  const [exporting, setExporting] = useState(false);

  const filter: RentalWorkspaceReportFilter = {
    from: range?.[0]?.startOf("day").toISOString(),
    to: range?.[1]?.endOf("day").toISOString(),
    locationId,
    customerId: customerId?.trim() || undefined,
    customerType
  };
  const profile = useQuery({ queryKey: ["rental-core", "profile", scope], queryFn: ({ signal }) => api.profile({ signal }) });
  const locations = useQuery({ queryKey: ["rental-core", "locations", scope], queryFn: ({ signal }) => api.locations({ signal }) });
  const report = useQuery({
    // 查询键必须包含全部筛选项，否则换了地点却命中上一次的缓存。
    queryKey: ["rental-core", "operation-report", scope, filter],
    queryFn: ({ signal }) => api.operationReport(filter, { signal }), placeholderData: (previous, previousQuery) => previousQuery?.queryKey[2] === scope ? previous : undefined
  });

  // 读取失败时清除旧金额展示，筛选占位只复用同一业务范围。
  const data = report.isError ? undefined : report.data;

  /**
   * 导出走同一组筛选。
   *
   * 刻意不用 `<a download>` 直链：那样绕过 axios 实例，也就绕过了鉴权头与
   * 令牌刷新，会出现「页面能看、点导出却 401」。这里取回文本再本地存盘。
   */
  async function exportCsv() {
    if (!isCurrent()) throw new DOMException("报表页面或权限已变化", "AbortError");
    setExporting(true);
    try {
      const csv = await api.exportOperationReport(filter);
      if (!isCurrent()) throw new DOMException("报表页面或权限已变化", "AbortError");
      const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `operation-report-${dayjs().format("YYYYMMDDHHmmss")}.csv`;
      anchor.click();
      URL.revokeObjectURL(url);
      message.success(t("报表已导出（口径、筛选与权限与页面一致）"));
    } catch (error) {
      if (isCurrent()) message.error((error as Error).message || t("导出失败"));
      throw error;
    } finally {
      if (isCurrent()) setExporting(false);
    }
  }
  return (
    <CorePage
        actions={[
          {
            id: "export-csv", kind: "command", label: t("导出 CSV"), slot: "content:view-tools",
            icon: <DownloadOutlined />, presentation: { control: "button" },
            pending: exporting, execute: exportCsv,
          },
          {
            id: "refresh", kind: "command", label: t("刷新经营报表"), slot: "content:view-tools",
            icon: <ReloadOutlined />, presentation: { control: "button", iconOnly: true },
            pending: report.isFetching, execute: () => report.refetch(),
          },
        ]}
        toolsPlacement="view" tools={<Space><CorePageActions slot="content:view-tools" /></Space>}
        view={
          <ListFilterBar>
            <ListFilterItem label={t("租期范围")} active={Boolean(range?.some(Boolean))} width="dateRange" priority>
            <DatePicker.RangePicker
              allowEmpty={[true, true]}
              value={range}
              onChange={(value) => setRange(value as [Dayjs | null, Dayjs | null] | null)}
              presets={[
                { label: t("本月"), value: [dayjs().startOf("month"), dayjs().endOf("month")] },
                { label: t("近 30 天"), value: [dayjs().add(-29, "day"), dayjs()] }
              ]}
            />
            </ListFilterItem>
            <ListFilterItem label={t("履约地点")} active={Boolean(locationId)}>
            <Select
              allowClear
              placeholder={t("履约地点")}
              aria-label={t("履约地点")}
              value={locationId}
              onChange={(value) => setLocationId(value)}
              options={(locations.data ?? []).map((row) => ({ value: row.id, label: row.name }))}
            />
            </ListFilterItem>
            <ListFilterItem label={t("客户类型")} collapsed active={Boolean(customerType)}>
            <Select
              allowClear
              placeholder={t("客户类型")}
              aria-label={t("客户类型")}
              value={customerType}
              onChange={(value) => setCustomerType(value)}
              options={[{ value: "personal", label: t("个人客户") }, { value: "corporate", label: t("企业客户") }]}
            />
            </ListFilterItem>
            <ListFilterItem label={t("客户 id")} collapsed active={Boolean(customerId)}>
            <Input
              allowClear
              placeholder={t("客户 id")}
              aria-label={t("客户 id")}
              value={customerId}
              onChange={(event) => setCustomerId(event.target.value)}
            />
            </ListFilterItem>
            {(range?.some(Boolean) || locationId || customerType || customerId) && <Button data-list-filter-reset type="text" onClick={() => { setRange(null); setLocationId(undefined); setCustomerType(undefined); setCustomerId(undefined); }}>{t("清除筛选")}</Button>}
          </ListFilterBar>
        }
        note={{
          title: t("口径说明"),
          description: t("订单量为非草稿订单数；租赁收入只含租金；优惠金额为方案优惠与券优惠合计；应收金额为调账后应收，税为价内税——「不含税应收」与「其中税额」是它的拆分，不要相加；异常费用取订单费用行中的逾期、损坏与取消。仅统计当前经营空间，不做跨空间汇总；导出与本页使用同一份数据与筛选。")
        }}
    >
      <QueryState loading={report.isLoading} error={report.error} onRetry={() => report.refetch({ throwOnError: true })}>
        <TableRefreshProvider onRefresh={() => report.refetch()} busy={report.isFetching}>{data && <ReportBody data={data} />}</TableRefreshProvider>
      </QueryState>
    </CorePage>
  );
}
function ReportBody({ data }: { data: RentalWorkspaceOperationReport }) {
  const { components: { CustomerPreview } } = useRentalOperationsContext();
  const { t, locale } = useLocale();
  const [view, setView] = useState("visual");
  const [detailTab, setDetailTab] = useState("customers");
  // 币种取报表自带的快照，而不是再去读一次业务设置：金额是按这个币种算出来的，
  // 两处各读一次就有机会显示成不一致的单位。
  const money = (value: number) => formatRentalMoney(Number(value), data.currency);
  const symbol = rentalCurrencySymbol(data.currency);
  // 空空间返回全零是服务端口径；页面如实显示 0，不显示「暂无数据」——
  // 「0 单」与「没查到」是两件事，后者会让人以为报表坏了。
  const detailCards = [
    { label: t("不含税应收"), value: data.netOfTaxTotal, prefix: symbol, precision: 2 },
    { label: t("其中税额"), value: data.taxTotal, prefix: symbol, precision: 2 },
    { label: t("优惠金额"), value: data.discountTotal, prefix: symbol, precision: 2 },
    { label: t("异常订单"), value: data.exceptionOrderCount, precision: 0 }
  ];
  const assets = data.utilization.serializedAssets;
  const stock = data.utilization.quantityStock;
  const occupancy = data.utilization.orderOccupancy;
  const hasException = data.exceptionFeeTotal > 0 || data.exceptionOrderCount > 0;

  const kpiItems: MetricBandItem[] = [
    {
      label: t("订单量"),
      value: data.orderCount,
      icon: <ShoppingBag size={14} />,
      detail: occupancy.totalHours > 0
        ? `${t("平均租期")} ${occupancy.averageHours} ${t("小时")} · ${occupancy.totalHours}h`
        : `${t("平均租期")} ${occupancy.averageHours} ${t("小时")}`,
    },
    {
      label: t("应收金额"),
      value: money(data.receivableTotal),
      icon: <ReceiptText size={14} />,
      detail: data.taxTotal > 0
        ? `${t("不含税应收")} ${money(data.netOfTaxTotal)} · ${t("其中税额")} ${money(data.taxTotal)}`
        : t("调账后应收"),
    },
    {
      label: t("租赁收入"),
      value: money(data.rentalRevenue),
      icon: <Wallet size={14} />,
      detail: data.discountTotal > 0 ? `${t("优惠金额")} ${money(data.discountTotal)}` : t("只含租金"),
    },
    {
      label: t("异常费用"),
      value: money(data.exceptionFeeTotal),
      icon: <ShieldAlert size={14} />,
      detail: hasException ? `${t("涉及订单")} ${data.exceptionOrderCount}` : t("无异常扣费"),
      badge: hasException
        ? <span className={insightStyles.microPill} data-tone="amber">{t("异常订单")} {data.exceptionOrderCount}</span>
        : undefined,
    },
  ];

  return (
    <ContentTransition value={view}>
      <div className={insightStyles.page}>
        <MetricBand items={kpiItems} />
        <div className={insightStyles.reportViewHeader}>
          <ViewChoice value={view} onChange={setView} options={[{ value: "visual", label: t("分析视图") }, { value: "details", label: t("明细视图") }]} />
          <span className={insightStyles.reportRangeHint}>
            {t("更新于 {time}", { time: new Date(data.generatedAt).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" }) })}
          </span>
        </div>
        <div hidden={view !== "visual"}><ReportAnalysis data={data} onDetails={dimension => { setDetailTab(dimension ?? "customers"); setView("details"); }} /></div>
      </div>
      <div hidden={view !== "details"} className={insightStyles.detailViews}>
        <dl className={insightStyles.snapshotFacts}>{detailCards.map(card => <div key={card.label}><dt>{card.label}</dt><dd>{card.precision ? money(card.value) : <AnimatedNumber value={card.value} />}</dd></div>)}</dl>
        <Tabs aria-label={t("报表明细")} activeKey={detailTab} onChange={setDetailTab} destroyOnHidden={false} items={[
          { key: "customers", label: t("客户维度"), children: <>
      <ListSection title={t("客户维度")}>
        <Table<RentalWorkspaceCustomerBreakdownRow>
          size="small"
          rowKey={(row) => row.customerId ?? `name:${row.customerName}`}
          dataSource={data.customerBreakdown}
          pagination={{ pageSize: 10, hideOnSinglePage: true }}
          locale={{ emptyText: t("当前筛选下没有订单") }}
          columns={[
            { title: t("客户"), render: (_: unknown, row) => <CustomerPreview customerId={row.customerId} name={row.customerName} type={row.customerType === "corporate" ? "corporate" : row.customerType === "personal" ? "personal" : undefined} snapshot presentation="list" /> },
            { title: t("类型"), render: (_: unknown, row) => <Tag color={row.customerType === "corporate" ? "purple" : "blue"}>{t(row.customerType === "corporate" ? "企业" : "个人")}</Tag> },
            { title: t("订单量"), align: "right", dataIndex: "orderCount", render: (value: number) => <AnimatedNumber value={value} /> },
            { title: t("租赁收入"), align: "right", render: (_: unknown, row) => <DataTableMoney formatted={money(row.rentalRevenue)} /> },
            { title: t("优惠金额"), align: "right", render: (_: unknown, row) => <DataTableMoney formatted={money(row.discountTotal)} /> },
            { title: t("应收金额"), align: "right", render: (_: unknown, row) => <DataTableMoney formatted={money(row.receivableTotal)} /> },
            { title: t("异常费用"), align: "right", render: (_: unknown, row) => <DataTableMoney formatted={money(row.exceptionFeeTotal)} /> }
          ]}
        />
        <div className="muted" >
          {t("只展示客户名与类型；手机号、证件号不进报表与导出——报表不是客户资料的第二个出口。")}
        </div>
      </ListSection>
          </> },
          { key: "locations", label: t("地点维度"), children: <>
      <ListSection title={t("地点维度")}>
        <Table<RentalWorkspaceLocationBreakdownRow>
          size="small"
          rowKey="locationId"
          dataSource={data.locationBreakdown}
          pagination={{ pageSize: 10, hideOnSinglePage: true }}
          locale={{ emptyText: t("当前筛选下没有订单") }}
          columns={[
            { title: t("履约地点"), render: (_: unknown, row) => <DataTableText primary={<span title={row.locationId}>{row.locationName}</span>} /> },
            { title: t("订单量"), align: "right", dataIndex: "orderCount", render: (value: number) => <AnimatedNumber value={value} /> },
            { title: t("租赁收入"), align: "right", render: (_: unknown, row) => <DataTableMoney formatted={money(row.rentalRevenue)} /> },
            { title: t("优惠金额"), align: "right", render: (_: unknown, row) => <DataTableMoney formatted={money(row.discountTotal)} /> },
            { title: t("应收金额"), align: "right", render: (_: unknown, row) => <DataTableMoney formatted={money(row.receivableTotal)} /> },
            { title: t("异常费用"), align: "right", render: (_: unknown, row) => <DataTableMoney formatted={money(row.exceptionFeeTotal)} /> }
          ]}
        />
        <div className="muted" >
          {t("地点名称取下单时快照；主档改名不改写历史订单，因此这里显示的是该地点订单最多的那个名称。逐行订单量与金额相加等于上方总量，可与订单明细对账。")}
        </div>
      </ListSection>
          </> },
          { key: "inventory", label: t("库存快照"), children: <>
      <ListSection title={t("库存与资产（当前快照）")}>
        <Alert
          type="warning"
          showIcon
          title={t("这一节是读取瞬间的快照，不是区间利用率")}
          description={t("缺少历史可用时长，暂不计算区间利用率。")}
          style={{ marginBottom: 12 }}
        />
        <Row gutter={[16, 16]}>
          <Col xs={24} xl={12}>
            <Descriptions
              size="small"
              column={1}
              title={`${t("序列化资产")} · ${new Date(assets.snapshotAt).toLocaleString(locale)}`}
              items={[
                { key: "total", label: t("在册资产数"), children: `${assets.totalCount}（${t("含停用")}）` },
                { key: "operable", label: t("可运营资产数（分母）"), children: `${assets.operableCount}　= ${t("在册")} - ${t("停用")}` },
                { key: "rented", label: t("在租资产数（分子）"), children: assets.rentedCount },
                { key: "ratio", label: t("在租占比"), children: percent(assets.rentedRatio) }
              ]}
            />
            <Space wrap style={{ marginTop: 8 }}>
              {assets.statusBreakdown.length
                ? assets.statusBreakdown.map((row) => (
                    <Tag key={row.status} color={row.status === "available" ? "success" : ["inspection", "maintenance"].includes(row.status) ? "warning" : row.status === "disabled" ? "default" : "processing"}>{t(assetStatusLabels[row.status] ?? row.status)}：<AnimatedNumber value={row.count} /></Tag>
                  ))
                : <span className="muted">{t("当前经营空间尚无序列化资产")}</span>}
            </Space>
          </Col>
          <Col xs={24} xl={12}>
            <Descriptions
              size="small"
              column={1}
              title={`${t("数量库存")} · ${new Date(stock.snapshotAt).toLocaleString(locale)}`}
              items={[
                { key: "onhand", label: t("在库总量（分母）"), children: stock.onHandTotal },
                { key: "reserved", label: t("已占用（分子）"), children: stock.reservedTotal },
                { key: "maintenance", label: t("维修占用"), children: `${stock.maintenanceTotal}　${t("既不可租也不算已出租")}` },
                { key: "available", label: t("可租余量"), children: `${stock.availableTotal}　= ${t("在库")} - ${t("已占用")} - ${t("维修")}` },
                { key: "ratio", label: t("占用比"), children: percent(stock.reservedRatio) }
              ]}
            />
            <Descriptions
              size="small"
              column={1}
              title={t("区间订单占用")}
              style={{ marginTop: 8 }}
              items={[
                { key: "hours", label: t("占用时长合计"), children: `${occupancy.totalHours} ${t("小时")}（${t("只有分子，不产出比率")}）` },
                { key: "avg", label: t("平均租期"), children: `${occupancy.averageHours} ${t("小时")}` }
              ]}
            />
          </Col>
        </Row>
      </ListSection>
          </> },
          { key: "exceptions", label: t("异常费用"), children: <>
      <ListSection title={t("异常费用构成")}>
        <Table
          size="small"
          rowKey="type"
          pagination={false}
          dataSource={data.exceptionFeeBreakdown}
          locale={{ emptyText: t("当前经营空间没有异常费用") }}
          columns={[
            { title: t("类型"), render: (_: unknown, row) => t(exceptionLabels[row.type] ?? row.type) },
            { title: t("金额"), align: "right", render: (_: unknown, row) => <DataTableMoney formatted={money(row.amount)} /> },
            { title: t("涉及订单"), align: "right", dataIndex: "orderCount", render: (value: number) => <AnimatedNumber value={value} /> }
          ]}
        />
        <div className="muted" >
          {t("一张订单同时逾期与损坏时，「异常订单」按去重后的订单计，因此可能小于各类型涉及订单之和。")}
        </div>
      </ListSection>
          </> },
          { key: "statuses", label: t("订单状态"), children: <>
      <ListSection title={t("订单量按状态")}>
        {data.statusBreakdown.length ? (
          <Space wrap>
            {data.statusBreakdown.map((row) => (
              <Tag key={row.status} color={orderStatusTagColor(row.status)}>
                {t(statusLabels[row.status] ?? row.status)}：<AnimatedNumber value={row.count} />
              </Tag>
            ))}
          </Space>
        ) : (
          <span className="muted">{t("当前经营空间尚无非草稿订单")}</span>
        )}
      </ListSection>
          </> },
        ]} />
      </div>
    </ContentTransition>
  );
}
