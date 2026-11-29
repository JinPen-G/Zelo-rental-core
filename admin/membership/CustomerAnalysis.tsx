import { useRentalMembershipContext, useMembershipQueryIdentity } from "./page-context";
import type { CustomerProfileOverview, RentalCoreOrderStatus } from "@rental-os/rental-core";
import { formatRentalMoney } from "@rental-os/rental-core";
import { useLocale } from "@rental-os/platform-admin/locale";
import { useState } from "react";
import {
  ActionButton,
  AnimatedNumber,
  DataTableStatus,
  Empty,
  Segmented,
  Table,
} from "@rental-os/platform-admin/ui";
import {
  BusinessTimeline,
  BusinessTrend,
  InsightColumns,
  InsightSection,
} from "./MembershipInsights";
import { detailStatusLabels } from "../orders/orderDetailPresentation";
import { useQuery } from "@tanstack/react-query";
import { QueryState } from "@rental-os/platform-admin/ui";
import styles from "./MembershipInsights.module.css";

function orderStatusTone(status: string): "success" | "info" | "warning" | "neutral" {
  if (status === "completed") return "success";
  if (["renting", "ready_for_pickup"].includes(status)) return "info";
  if (["pickup_overdue", "no_show", "settling"].includes(status)) return "warning";
  return "neutral";
}

export function CustomerAnalysisReader({ customerId }: { customerId: string }) {
  const { customerApi } = useRentalMembershipContext();

  const scope = useMembershipQueryIdentity();
  const overview = useQuery({
    queryKey: ["customer-profile-overview", customerId, scope, "analysis"],
    queryFn: () => customerApi.profileOverview(customerId, { pageSize: 1 }),
    meta: { liveRefresh: false },
  });
  return (
    <QueryState
      transitionKey={`${customerId}:${scope}`}
      loading={overview.isLoading}
      error={overview.error}
      onRetry={() => overview.refetch({ throwOnError: true })}
    >
      {overview.data && (
        <CustomerAnalysis
          key={customerId}
          overview={overview.data}
          onRefresh={() => overview.refetch({ throwOnError: true })}
        />
      )}
    </QueryState>
  );
}

export function CustomerAnalysis({
  overview,
  onRefresh,
}: {
  overview: CustomerProfileOverview;
  onRefresh?: () => Promise<unknown>;
}) {
  const { t } = useLocale();
  const [period, setPeriod] = useState("6");
  const data = overview.insights;
  if (!data)
    return (
      <div className={styles.detailPanel}>
        <div className={styles.detailPanelBody}>
          <Empty compact description={t("客户分析暂不可用，请刷新后重试。")}>
            {onRefresh && (
              <ActionButton variant="secondary" label={t("刷新")} onAction={onRefresh} />
            )}
          </Empty>
        </div>
      </div>
    );
  const current = data.months.at(-1)?.orders ?? 0;
  const prior = data.months.at(-2)?.orders ?? 0;
  const rows = data.months.slice(-Number(period));
  const events = overview.statusHistory.slice(0, 6);
  const unit = t("单");

  return (
    <div className={styles.analysisStack}>
      {/* 顶部 4 列中性连通指标带 */}
      <div className={styles.analysisOverviewBar} aria-label={t("客户核心指标")}>
        {[
          {
            key: "total",
            label: t("关联订单"),
            value: data.totalOrders,
            hint: t("当前经营空间全部非草稿关联订单"),
          },
          {
            key: "active",
            label: t("履约中"),
            value: data.activeOrders,
            hint: t("预约、待领取、租赁或结算中"),
          },
          {
            key: "completed",
            label: t("已关闭"),
            value: data.completedOrders,
            hint: t("已完成结算并关闭的订单"),
          },
          {
            key: "month",
            label: t("本月新增订单"),
            value: current,
            hint: prior > 0 ? `${t("上月")} ${prior} ${unit}` : t("上月无新增记录"),
          },
        ].map((metric) => (
          <div key={metric.key} className={styles.analysisCell}>
            <span className={styles.analysisLabel}>{metric.label}</span>
            <div className={styles.analysisValueRow}>
              <span className={styles.analysisValue}>
                <AnimatedNumber value={metric.value} />
              </span>
              <span className={styles.analysisUnit}>{unit}</span>
            </div>
            <p className={styles.analysisHint}>{metric.hint}</p>
          </div>
        ))}
      </div>

      <InsightColumns>
        <InsightSection
          title={t("租赁活跃趋势")}
          description={t("当前经营空间的非草稿关联订单，按创建时间统计；当月尚未结束。")}
          extra={
            <Segmented
              value={period}
              onChange={(value) => setPeriod(String(value))}
              options={[
                { value: "6", label: t("近 6 个月") },
                { value: "12", label: t("近 12 个月") },
              ]}
            />
          }
        >
          <BusinessTrend
            data={rows.map((row) => ({ month: row.month, value: row.orders }))}
            label={t("新增订单")}
            unit={unit}
          />
          <p className={styles.trendFootnote}>
            {t("上月")} <AnimatedNumber value={prior} /> {unit} ·{" "}
            {prior > 0 ? (
              <>
                <AnimatedNumber value={((current - prior) / prior) * 100} decimals={1} suffix="%" />{" "}
                {t("较上月变化（当月累计）")}
              </>
            ) : (
              t("上月无订单，不计算增长率")
            )}
          </p>
        </InsightSection>
        <InsightSection title={t("客户动态")} description={t("会员状态的真实变更记录")}>
          <BusinessTimeline
            items={events.map((row) => ({
              id: row.id,
              at: row.at,
              title: t(
                (
                  {
                    activate: "激活",
                    suspend: "暂停",
                    restrict: "风险限制",
                    close: "注销",
                    exit: "退出",
                    reopen: "重新激活",
                    resume: "恢复",
                  } as Record<string, string>
                )[row.action] ?? row.action,
              ),
              detail: row.reason,
            }))}
            empty={t("暂无状态变更记录")}
          />
        </InsightSection>
      </InsightColumns>

      <InsightColumns>
        <InsightSection title={t("订单状态分布")}>
          <Table
            rowKey="status"
            onRefresh={null}
            pagination={false}
            dataSource={data.statusBreakdown}
            columns={[
              {
                title: t("状态"),
                dataIndex: "status",
                render: (value: string) => (
                  <DataTableStatus variant="soft" tone={orderStatusTone(value)}>
                    {t(detailStatusLabels[value as RentalCoreOrderStatus] ?? value)}
                  </DataTableStatus>
                ),
              },
              {
                title: t("订单数"),
                dataIndex: "count",
                align: "right",
                render: (value) => (
                  <span className={styles.tabular}>
                    <AnimatedNumber value={value} />
                  </span>
                ),
              },
            ]}
          />
        </InsightSection>
        <InsightSection
          title={t("订单应付汇总")}
          description={t(
            "按订单应付事实及币种分别汇总，不含草稿、取消与爽约订单；不代表实收收入。",
          )}
        >
          <Table
            rowKey="currency"
            onRefresh={null}
            pagination={false}
            dataSource={data.amounts}
            columns={[
              {
                title: t("币种"),
                dataIndex: "currency",
                render: (value: string) => <span className={styles.neutralChip}>{value}</span>,
              },
              {
                title: t("订单数"),
                dataIndex: "orders",
                align: "right",
                render: (value) => (
                  <span className={styles.tabular}>
                    <AnimatedNumber value={value} />
                  </span>
                ),
              },
              {
                title: t("应付金额"),
                dataIndex: "payableAmount",
                align: "right",
                render: (value, row) => (
                  <strong className={styles.tabular}>
                    {formatRentalMoney(value, row.currency)}
                  </strong>
                ),
              },
            ]}
          />
        </InsightSection>
      </InsightColumns>
    </div>
  );
}
