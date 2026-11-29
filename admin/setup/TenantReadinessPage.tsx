/** 开业页呈现服务端就绪事实和原报价阻塞项，下一入口使用当前受权的登记页面。 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowRight,
  CheckCircle2,
  CircleAlert,
  CircleDashed,
  CircleDot,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { corePageKey, resolveCorePageLocation } from "@rental-os/core-contracts";
import { CorePage, CorePageActions, useCorePageHost, type CoreAdminPageAction } from "@rental-os/platform-admin/core";
import {
  Alert,
  AnimatedIcon,
  Button,
  ContentTransition,
  DataTableStatus,
  EmptyScene,
  Segmented,
  Tooltip,
  useFeedback,
  type DataTableStatusTone,
} from "@rental-os/platform-admin/ui";
import { LoadingState } from "@rental-os/platform-admin/shell";
import { useLocale } from "@rental-os/platform-admin/locale";
import type { TenantReadinessItem, TenantReadinessStatus } from "@rental-os/rental-core";
import { useRentalSetupContext } from "./page-context";
import { rentalSetupItemTarget } from "./navigation";
import styles from "./TenantReadiness.module.css";

export type ReadinessFilter = "all" | "pending" | "done";

/** 与服务端 quoteBlockers 一一对应的硬闸门键；仅当服务端确实上报了 quoteBlockers 时才启用阻断标注。 */
const QUOTE_BLOCKING_KEYS = new Set<string>([
  "fulfillment_network",
  "business_rule",
  "item_groups",
  "pricing_groups_rates",
  "price_version",
]);

const STAGE_DEFINITIONS = [
  {
    id: "foundation",
    index: "01",
    title: "基础主体与履约",
    keys: new Set(["workspace_profile", "accounts_roles", "fulfillment_network"]),
  },
  {
    id: "rules_pricing",
    index: "02",
    title: "营业规则与商品定价",
    keys: new Set(["business_rule", "business_calendar", "item_groups", "pricing_groups_rates", "price_version"]),
  },
  {
    id: "optional",
    index: "03",
    title: "增长扩展（可暂缓）",
    keys: new Set(["membership_base"]),
  },
] as const;

interface ReadinessStageGroup {
  id: string;
  index: string;
  title: string;
  items: TenantReadinessItem[];
  doneCount: number;
}

function groupReadinessItems(items: TenantReadinessItem[]): ReadinessStageGroup[] {
  const buckets = new Map<string, TenantReadinessItem[]>();
  for (const stage of STAGE_DEFINITIONS) buckets.set(stage.id, []);
  const extraRequired: TenantReadinessItem[] = [];

  for (const item of items) {
    const matched = STAGE_DEFINITIONS.find(stage => stage.keys.has(item.key));
    if (matched) {
      buckets.get(matched.id)!.push(item);
    } else if (item.optional) {
      buckets.get("optional")!.push(item);
    } else {
      extraRequired.push(item);
    }
  }

  const groups: ReadinessStageGroup[] = STAGE_DEFINITIONS.map(stage => {
    const stageItems = buckets.get(stage.id) ?? [];
    return {
      id: stage.id,
      index: stage.index,
      title: stage.title,
      items: stageItems,
      doneCount: stageItems.filter(item => item.done).length,
    };
  }).filter(group => group.items.length > 0);

  if (extraRequired.length > 0) {
    groups.push({
      id: "other_required",
      index: String(groups.length + 1).padStart(2, "0"),
      title: "其他必做项",
      items: extraRequired,
      doneCount: extraRequired.filter(item => item.done).length,
    });
  }

  return groups;
}

export function TenantReadinessPage() {
  const { t } = useLocale();
  const { api, queryScope } = useRentalSetupContext();
  const [filter, setFilter] = useState<ReadinessFilter>("all");
  const readiness = useQuery({
    queryKey: ["rental-core", "tenant-readiness", queryScope],
    queryFn: ({ signal }) => api.tenantReadiness(signal),
  });

  const data = readiness.data;
  const totalCount = data?.items.length ?? 0;
  const doneCount = data ? data.items.filter(item => item.done).length : 0;
  const pendingCount = totalCount - doneCount;

  const pageActions: CoreAdminPageAction<Record<string, unknown>>[] = [{
    id: "refresh-readiness",
    kind: "command",
    label: t("刷新状态"),
    slot: "content:view-tools",
    icon: <AnimatedIcon name="refresh" busy={readiness.isFetching} />,
    presentation: { control: "button", type: "default" },
    pending: readiness.isFetching,
    execute: async () => {
      await readiness.refetch({ throwOnError: true });
    },
  }];

  const pageNote = {
    title: "开业检查说明",
    description: "所有状态实时读取当前经营空间的真实配置，仅必做项影响开业判定；报价与下单硬阻断由服务端独立校验。",
  };

  if (readiness.isLoading) {
    return (
      <CorePage note={pageNote}>
        <div className={styles.loadingWrap}>
          <LoadingState />
        </div>
      </CorePage>
    );
  }

  if (readiness.error || !data) {
    return (
      <CorePage note={pageNote}>
        <Alert
          type="error"
          showIcon
          title={t("数据暂不可用，请稍后重试")}
          action={<Button onClick={() => readiness.refetch()}>{t("重试")}</Button>}
        />
      </CorePage>
    );
  }

  return (
    <CorePage
      note={pageNote}
      actions={pageActions}
      toolsPlacement="view"
      tools={<CorePageActions slot="content:view-tools" />}
      view={
        <div className={styles.filterBar}>
          <Segmented
            aria-label={t("开业配置")}
            value={filter}
            onChange={value => setFilter(value as ReadinessFilter)}
            options={[
              { value: "all", label: `${t("全部")} ${totalCount}` },
              { value: "pending", label: `${t("待完成")} ${pendingCount}` },
              { value: "done", label: `${t("已完成")} ${doneCount}` },
            ]}
          />
        </div>
      }
    >
      <TenantReadinessBody
        data={data}
        filter={filter}
        onResetFilter={() => setFilter("all")}
        onRefresh={() => readiness.refetch()}
      />
    </CorePage>
  );
}

export function TenantReadinessBody({ data, onRefresh, filter = "all", onResetFilter }: {
  data: TenantReadinessStatus;
  onRefresh: () => void;
  filter?: ReadinessFilter;
  onResetFilter?: () => void;
}) {
  const { t } = useLocale();
  const { toast } = useFeedback();
  const host = useCorePageHost();
  const context = useRentalSetupContext();

  const requiredItems = data.items.filter(item => !item.optional);
  const requiredDone = requiredItems.filter(item => item.done).length;
  const requiredTotal = requiredItems.length;
  const blockingItems = requiredItems.filter(item => !item.done);
  const optionalMissing = data.items.filter(item => !item.done && item.optional && !item.unavailable);
  const hasServerQuoteBlockers = data.quoteBlockers.length > 0;

  const isQuoteBlockerItem = (item: TenantReadinessItem) =>
    !item.done && !item.unavailable && !item.optional && hasServerQuoteBlockers && QUOTE_BLOCKING_KEYS.has(item.key);

  const nonBlockingRequiredMissing = blockingItems.filter(item => !item.unavailable && !isQuoteBlockerItem(item));

  const canOpenItem = (item: TenantReadinessItem) => {
    const target = rentalSetupItemTarget(item);
    if (!target || !context.isCurrent()) return false;
    if (target.kind === "accounts") return Boolean(context.accounts?.canOpen());
    const page = host.pages.get(corePageKey(target.to.coreId, target.to.pageId));
    return Boolean(page && host.canAccess(page.coreId, page.definition.permissions));
  };

  const openItem = (item: TenantReadinessItem) => {
    try {
      const target = rentalSetupItemTarget(item);
      if (!target || !canOpenItem(item)) throw new Error("当前页面不可用");
      if (target.kind === "accounts") context.accounts!.open();
      else host.navigate(resolveCorePageLocation(host.pages, target.to));
    } catch {
      if (context.isCurrent()) toast({ type: "error", title: t("当前页面不可用") });
    }
  };

  // 优先推荐首个当前账号可进入的报价硬阻断项，其次推荐首个可进入的必做缺项。
  const recommendedNext =
    blockingItems.find(item => isQuoteBlockerItem(item) && canOpenItem(item))
    ?? blockingItems.find(item => !item.unavailable && canOpenItem(item));

  const filteredItems = data.items.filter(item => {
    if (filter === "pending") return !item.done;
    if (filter === "done") return item.done;
    return true;
  });
  const stageGroups = groupReadinessItems(filteredItems);

  // 右侧总览状态：彻底消除“开业配置配置中”叠字，准确映射服务端 ready / status。
  const summaryPill: { label: string; tone: DataTableStatusTone } =
    data.ready && data.status === "completed"
      ? { label: t("已完成"), tone: "success" }
      : data.ready
        ? { label: t("可开业"), tone: "success" }
        : data.status === "not_started"
          ? { label: t("未开始"), tone: "neutral" }
          : { label: t("准备中"), tone: "warning" };

  const summaryHeadline =
    data.ready && data.status === "completed"
      ? t("开业配置已全部完成")
      : data.ready
        ? t("已满足开业条件")
        : data.status === "not_started"
          ? t("尚未开始开业配置")
          : t("还有 {count} 项必做未完成", { count: blockingItems.length });

  const summaryDescription =
    data.ready && data.status === "completed"
      ? t("所有必做项与扩展配置均已就绪，可正常报价与接单。")
      : data.ready
        ? optionalMissing.length > 0
          ? t("全部必做项已就绪，可正常报价与接单；另有 {count} 项可暂缓配置可按需补齐。", { count: optionalMissing.length })
          : t("所有必做项与扩展配置均已就绪，可正常报价与接单。")
        : data.status === "not_started"
          ? t("共 {total} 项必做配置待完成，补齐报价阻断项后即可正常报价与接单。", { total: requiredTotal })
          : t("已完成 {done} / {total} 项必做配置，补齐报价阻断项后即可正常接单。", { done: requiredDone, total: requiredTotal });

  return (
    <div className={styles.root}>
      <div className={styles.layout}>
        <section className={styles.stagesColumn} aria-label={t("开业配置")}>
          <ContentTransition value={filter}>
            {stageGroups.length > 0 ? (
              <div className={styles.stagesColumn}>
                {stageGroups.map(group => (
                  <article key={group.id} className={styles.stageCard}>
                    <header className={styles.stageHeader}>
                      <div className={styles.stageTitleGroup}>
                        <span className={styles.stageIndex} aria-hidden="true">{group.index}</span>
                        <h2 className={styles.stageTitle}>{t(group.title)}</h2>
                      </div>
                      <span
                        className={styles.stageCount}
                        data-complete={group.doneCount === group.items.length ? "true" : undefined}
                      >
                        {group.doneCount} / {group.items.length}
                      </span>
                    </header>
                    <ul className={styles.checklist}>
                      {group.items.map(item => {
                        const blocker = isQuoteBlockerItem(item);
                        const accessible = item.unavailable || canOpenItem(item);
                        const indicatorTone = item.done
                          ? "done"
                          : item.unavailable
                            ? "unavailable"
                            : item.optional
                              ? "optional"
                              : blocker
                                ? "blocker"
                                : "pending";
                        const descriptionText = item.done ? item.summary : item.missing;
                        const actionLabel = item.unavailable
                          ? t("重试")
                          : item.done
                            ? t("查看")
                            : t("去配置");
                        const buttonType = !item.done && !item.optional ? "default" : "text";
                        const actionButton = (
                          <Button
                            type={buttonType}
                            className={buttonType === "text" ? styles.subtleAction : undefined}
                            disabled={!accessible}
                            onClick={() => (item.unavailable ? onRefresh() : openItem(item))}
                          >
                            <span className={styles.btnIconInline}>
                              <span>{actionLabel}</span>
                              {!item.unavailable && <ArrowRight size={13} aria-hidden="true" />}
                            </span>
                          </Button>
                        );

                        return (
                          <li
                            key={item.key}
                            className={styles.item}
                            data-done={item.done ? "true" : undefined}
                          >
                            <div className={styles.indicator} data-tone={indicatorTone}>
                              {item.done ? (
                                <CheckCircle2 size={17} strokeWidth={2} aria-label={t("已完成")} />
                              ) : item.unavailable || item.optional ? (
                                <CircleDashed size={17} strokeWidth={1.85} aria-label={item.unavailable ? t("待重试") : t("可暂缓")} />
                              ) : blocker ? (
                                <CircleAlert size={17} strokeWidth={1.9} aria-label={t("阻断报价")} />
                              ) : (
                                <CircleDot size={17} strokeWidth={1.85} aria-label={t("待完善")} />
                              )}
                            </div>

                            <div className={styles.copy}>
                              <div className={styles.titleRow}>
                                <span className={styles.itemTitle}>{t(item.title)}</span>
                                {!item.done && (
                                  <DataTableStatus
                                    variant={blocker ? "soft" : "outline"}
                                    tone={blocker ? "warning" : "neutral"}
                                  >
                                    {item.unavailable
                                      ? t("待重试")
                                      : item.optional
                                        ? t("可暂缓")
                                        : blocker
                                          ? t("阻断报价")
                                          : t("待完善")}
                                  </DataTableStatus>
                                )}
                              </div>
                              {descriptionText && (
                                <p className={styles.itemDescription}>{t(descriptionText)}</p>
                              )}
                            </div>

                            <div className={styles.rowAction}>
                              {accessible ? (
                                actionButton
                              ) : (
                                <Tooltip title={t("当前账号无权访问该配置页")}>
                                  <span tabIndex={0}>{actionButton}</span>
                                </Tooltip>
                              )}
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </article>
                ))}
              </div>
            ) : (
              <div className={styles.emptyCard}>
                <EmptyScene
                  scene="search"
                  compact
                  title={filter === "pending" ? t("全部检查项已完成") : t("暂无已完成的检查项")}
                  description={
                    filter === "pending"
                      ? t("当前筛选下没有待处理项，可切换查看全部检查项。")
                      : t("可先从右侧推荐步骤开始完成首项开业配置。")
                  }
                  action={
                    onResetFilter ? (
                      <Button onClick={onResetFilter}>{t("查看全部")}</Button>
                    ) : undefined
                  }
                />
              </div>
            )}
          </ContentTransition>
        </section>

        <aside className={styles.summaryRail} aria-label={t("必做完成进度")}>
          <div className={styles.summaryHero}>
            <div className={styles.summaryTop}>
              <DataTableStatus variant="soft" tone={summaryPill.tone}>
                {summaryPill.label}
              </DataTableStatus>
            </div>
            <h2 className={styles.summaryTitle}>{summaryHeadline}</h2>
            <p className={styles.summarySubtitle}>{summaryDescription}</p>

            {requiredTotal > 0 && (
              <div className={styles.progressBlock}>
                <div className={styles.progressHeader}>
                  <span className={styles.progressLabel}>{t("必做完成进度")}</span>
                  <span className={styles.progressFraction}>
                    {requiredDone} / {requiredTotal}
                  </span>
                </div>
                <div
                  className={styles.progressSegments}
                  role="progressbar"
                  aria-label={t("必做完成进度")}
                  aria-valuemin={0}
                  aria-valuemax={requiredTotal}
                  aria-valuenow={requiredDone}
                >
                  {Array.from({ length: requiredTotal }, (_, index) => (
                    <span
                      key={index}
                      className={styles.progressSegment}
                      data-filled={index < requiredDone ? "true" : undefined}
                    />
                  ))}
                </div>
              </div>
            )}

            {recommendedNext && (
              <div className={styles.nextStepBox}>
                <div className={styles.nextStepHint}>
                  <span>{t("建议下一步")}</span>
                  {isQuoteBlockerItem(recommendedNext) && <span>{t("优先解除报价阻断")}</span>}
                </div>
                <Button
                  type="primary"
                  block
                  onClick={() => openItem(recommendedNext)}
                >
                  <span className={styles.btnIconInline}>
                    <span>{t("去配置 {title}", { title: t(recommendedNext.title) })}</span>
                    <ArrowRight size={14} aria-hidden="true" />
                  </span>
                </Button>
              </div>
            )}
          </div>

          <div className={styles.summarySection}>
            <div className={styles.sectionHeader}>
              <span className={styles.sectionHeading}>
                {hasServerQuoteBlockers ? (
                  <ShieldAlert size={14} className={styles.sectionHeadingIcon} aria-hidden="true" />
                ) : (
                  <ShieldCheck
                    size={14}
                    className={styles.sectionHeadingIcon}
                    data-tone="success"
                    aria-hidden="true"
                  />
                )}
                <span>{t("报价与下单硬阻断")}</span>
              </span>
              {hasServerQuoteBlockers && (
                <span className={styles.sectionCount}>{data.quoteBlockers.length}</span>
              )}
            </div>

            {hasServerQuoteBlockers ? (
              <ul className={styles.blockerList}>
                {data.quoteBlockers.map(blocker => (
                  <li key={blocker} className={styles.blockerItem}>
                    <span className={styles.blockerDot} aria-hidden="true" />
                    <span>{t(blocker)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className={styles.readyGateNote}>
                {t("服务端报价与订单确认闸门已全部通过。")}
              </p>
            )}

            {nonBlockingRequiredMissing.length > 0 && (
              <p className={styles.quietNote}>
                {t("另 {count} 项必做（{items}）不硬拦截报价，将暂按默认规则处理。", {
                  count: nonBlockingRequiredMissing.length,
                  items: nonBlockingRequiredMissing.map(item => t(item.title)).join("、"),
                })}
              </p>
            )}
          </div>

          {optionalMissing.length > 0 && (
            <div className={styles.summarySection}>
              <p className={styles.quietNote}>
                {t("可暂缓项（{count}）：{items}，不影响开业与下单。", {
                  count: optionalMissing.length,
                  items: optionalMissing.map(item => t(item.title)).join("、"),
                })}
              </p>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
