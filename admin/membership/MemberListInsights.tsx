import { useMemo } from "react";
import { useLocale } from "@rental-os/platform-admin/locale";
import { BusinessTrend, InsightSection } from "./MembershipInsights";
import styles from "./MembershipInsights.module.css";

export interface MemberGrowthRow {
  customerId: string;
  name: string;
  createdAt: string;
}

/** 会员近 6 个月新增趋势内容面板，供个人/企业会员工具栏侧滑抽屉复用。 */
export function MemberGrowthPanel({
  rows,
  unitLabel,
}: {
  rows: MemberGrowthRow[];
  unitLabel?: string;
}) {
  const { t } = useLocale();
  const unit = unitLabel ?? t("位");
  const months = useMemo(() => {
    const at = new Date();
    return Array.from({ length: 6 }, (_, index) => {
      const month = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() - 5 + index, 1))
        .toISOString()
        .slice(0, 7);
      return { month, value: rows.filter((row) => row.createdAt.slice(0, 7) === month).length };
    });
  }, [rows]);
  const sixMonthTotal = months.reduce((sum, item) => sum + item.value, 0);
  const currentMonth = months[months.length - 1];

  return (
    <div className={styles.growthPanel}>
      <div className={styles.growthStats}>
        <div className={styles.growthStatCell}>
          <span className={styles.growthStatLabel}>{t("当前筛选总数")}</span>
          <div className={styles.growthStatValueRow}>
            <span className={styles.growthStatValue}>{rows.length}</span>
            <span className={styles.growthStatUnit}>{unit}</span>
          </div>
        </div>
        <div className={styles.growthStatCell}>
          <span className={styles.growthStatLabel}>{t("近 6 个月新增")}</span>
          <div className={styles.growthStatValueRow}>
            <span className={styles.growthStatValue}>{sixMonthTotal}</span>
            <span className={styles.growthStatUnit}>{unit}</span>
          </div>
        </div>
        <div className={styles.growthStatCell}>
          <span className={styles.growthStatLabel}>
            {currentMonth ? `${currentMonth.month} ${t("新增")}` : t("当月新增")}
          </span>
          <div className={styles.growthStatValueRow}>
            <span className={styles.growthStatValue}>{currentMonth?.value ?? 0}</span>
            <span className={styles.growthStatUnit}>{unit}</span>
          </div>
        </div>
      </div>
      <InsightSection
        title={t("近 6 个月新增走势")}
        description={t("当前筛选范围内的新建会员，按 UTC 月份分组；当月尚未结束。")}
      >
        <BusinessTrend data={months} label={t("新增会员")} unit={unit} />
      </InsightSection>
    </div>
  );
}

/** 保留向后兼容导出，外部单独引用时以克制圆角卡片折叠呈现。 */
export function MemberListInsights({ rows }: { rows: MemberGrowthRow[] }) {
  const { t } = useLocale();
  return (
    <details className={styles.growthDisclosure}>
      <summary>{t("会员增长")}</summary>
      <div className={styles.growthDisclosureBody}>
        <MemberGrowthPanel rows={rows} />
      </div>
    </details>
  );
}
