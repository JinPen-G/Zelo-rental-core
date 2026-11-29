/**
 * 负责：优惠方案的等高企业卡片目录、列表视图与侧滑详情抽屉（本地演示数据态）。
 * 不负责：任何服务端写入；发布/停用只改当前页面内存，刷新后恢复。
 * 接入后端时保留本组件的 rows 结构，替换数据来源和按钮回调即可。
 */
import { useMemo, useState } from "react";
import {
  ArrowRight,
  CalendarRange,
  History,
  Info,
  LayoutGrid,
  List,
  PencilLine,
  Power,
  Send,
  ShieldCheck,
} from "lucide-react";
import { useLocale } from "@rental-os/platform-admin/locale";
import {
  Accordion,
  App,
  Button,
  DataTableStatus,
  DataTableText,
  Drawer,
  EmptyScene,
  SearchField,
  Segmented,
  Table,
  type DataTableStatusTone,
} from "@rental-os/platform-admin/ui";
import {
  DISCOUNT_PLAN_DEMO_ROWS,
  type DiscountPlanRow,
  type DiscountPlanRule,
  type DiscountPlanStatus,
  type DiscountRulePricing,
} from "./discountPlanDemo";
import styles from "./discountPlanShowcase.module.css";

type Translate = ReturnType<typeof useLocale>["t"];
type Money = (value: number | undefined) => string;
type DiscountFilterStatus = "all" | DiscountPlanStatus;
type DiscountDisplayMode = "cards" | "table";

const STATUS_META: Record<
  DiscountPlanStatus,
  { label: string; tone: DataTableStatusTone; variant: "soft" | "outline" }
> = {
  enabled: { label: "已启用", tone: "success", variant: "soft" },
  draft: { label: "草稿", tone: "warning", variant: "soft" },
  disabled: { label: "已停用", tone: "neutral", variant: "outline" },
};

function rateLabel(rate: number, english: boolean, t: Translate) {
  if (english) return `${100 - rate}% off`;
  return t("{value} 折", { value: Number((rate / 10).toFixed(2)) });
}

function pricingHeadline(pricing: DiscountRulePricing, money: Money, english: boolean, t: Translate) {
  if (pricing.mode === "discount") return rateLabel(pricing.rate, english, t);
  if (pricing.mode === "minus") return `${t("减")} ${money(pricing.amount)}`;
  if (pricing.mode === "fixed") return t("{price}/天", { price: money(pricing.dailyPrice) });
  return `${t("平日")} ${rateLabel(pricing.weekdayRate, english, t)} · ${t("假日")} ${rateLabel(pricing.holidayRate, english, t)}`;
}

function pricingModeLabel(pricing: DiscountRulePricing, t: Translate) {
  if (pricing.mode === "discount") return t("折扣");
  if (pricing.mode === "minus") return t("直减");
  if (pricing.mode === "fixed") return t("一口价");
  return t("平假分开");
}

function rentalDaysLabel(days: DiscountPlanRule["rentalDays"], t: Translate) {
  if (!days) return undefined;
  if (days.minimum !== undefined && days.maximum !== undefined)
    return t("{minimum}–{maximum} 天", { minimum: days.minimum, maximum: days.maximum });
  if (days.minimum !== undefined) return t("{minimum} 天起", { minimum: days.minimum });
  return days.maximum !== undefined ? t("最多 {maximum} 天", { maximum: days.maximum }) : undefined;
}

function ruleConditions(rule: DiscountPlanRule, t: Translate) {
  const unlimited = t("不限");
  return [
    {
      key: "order",
      label: t("下单时间"),
      value: rule.orderWindow,
      chip: rule.orderWindow && t("下单 {value}", { value: rule.orderWindow }),
    },
    {
      key: "use",
      label: t("用车时间"),
      value: rule.useWindow,
      chip: rule.useWindow && t("用车 {value}", { value: rule.useWindow }),
    },
    {
      key: "advance",
      label: t("提前预订"),
      value: rule.advanceDays === undefined ? undefined : t("提前 {days} 天", { days: rule.advanceDays }),
      chip: rule.advanceDays === undefined ? undefined : t("提前 {days} 天", { days: rule.advanceDays }),
    },
    {
      key: "rental",
      label: t("租期"),
      value: rentalDaysLabel(rule.rentalDays, t),
      chip:
        rentalDaysLabel(rule.rentalDays, t) &&
        t("租期 {value}", { value: rentalDaysLabel(rule.rentalDays, t) ?? "" }),
    },
    {
      key: "group",
      label: t("型号组"),
      value: rule.modelGroups.join("、"),
      chip: rule.modelGroups.join("、"),
    },
    {
      key: "pickup",
      label: t("取车地点"),
      value: rule.pickupLocations.join("、"),
      chip: rule.pickupLocations.length
        ? t("{value} 取车", { value: rule.pickupLocations.join("、") })
        : undefined,
    },
    { key: "return", label: t("还车地点"), value: rule.returnLocations.join("、"), chip: undefined },
    {
      key: "member",
      label: t("会员资格"),
      value: rule.membership.join("、"),
      chip: rule.membership.join("、") || undefined,
    },
  ].map((item) => ({ ...item, value: item.value || unlimited }));
}

function ruleBriefLine(rule: DiscountPlanRule, money: Money, t: Translate) {
  const chips = ruleConditions(rule, t).flatMap((item) => (item.chip ? [item.chip] : []));
  const cap =
    (rule.pricing.mode === "discount" || rule.pricing.mode === "split") &&
    rule.pricing.maximumDiscount !== undefined
      ? `${t("抵扣上限")} ${money(rule.pricing.maximumDiscount)}`
      : undefined;
  return [rule.name, ...chips.slice(0, 2), ...(cap ? [cap] : [])].join(" · ");
}

function pricingDetail(pricing: DiscountRulePricing, money: Money, english: boolean, t: Translate) {
  const cap = pricing.mode === "discount" || pricing.mode === "split" ? pricing.maximumDiscount : undefined;
  const capRow = cap === undefined ? [] : [{ label: t("抵扣上限"), value: money(cap) }];
  if (pricing.mode === "discount")
    return [
      { label: t("优惠类型"), value: t("折扣") },
      { label: t("定价模式"), value: t("统一价") },
      { label: t("折扣力度"), value: rateLabel(pricing.rate, english, t) },
      ...capRow,
    ];
  if (pricing.mode === "minus")
    return [
      { label: t("优惠类型"), value: t("直减") },
      { label: t("定价模式"), value: t("统一价") },
      { label: t("立减金额"), value: money(pricing.amount) },
    ];
  if (pricing.mode === "fixed")
    return [
      { label: t("优惠类型"), value: t("一口价") },
      { label: t("定价模式"), value: t("统一价") },
      { label: t("日租价"), value: t("{price}/天", { price: money(pricing.dailyPrice) }) },
    ];
  return [
    { label: t("优惠类型"), value: t("折扣") },
    { label: t("定价模式"), value: t("平假分开") },
    { label: t("平日（周一至周四）"), value: rateLabel(pricing.weekdayRate, english, t) },
    { label: t("假日（周五至周日）"), value: rateLabel(pricing.holidayRate, english, t) },
    ...(pricing.statutoryRate === undefined
      ? []
      : [{ label: t("法定节假日"), value: rateLabel(pricing.statutoryRate, english, t) }]),
    ...capRow,
  ];
}

function compactPeriod(from: string, to: string) {
  const short = (value: string) => (value.length >= 10 ? value.slice(5, 10).replace("-", "/") : value);
  return `${short(from)} ~ ${short(to)}`;
}

function DiscountStatusBadge({ status, t }: { status: DiscountPlanStatus; t: Translate }) {
  const meta = STATUS_META[status];
  return (
    <DataTableStatus tone={meta.tone} variant={meta.variant}>
      {t(meta.label)}
    </DataTableStatus>
  );
}

function DiscountPlanCard({
  plan,
  money,
  english,
  t,
  onInspect,
  onStatus,
}: {
  plan: DiscountPlanRow;
  money: Money;
  english: boolean;
  t: Translate;
  onInspect: (plan: DiscountPlanRow) => void;
  onStatus: (plan: DiscountPlanRow, status: DiscountPlanStatus) => void;
}) {
  const [ruleIndex, setRuleIndex] = useState(0);
  const currentRule = plan.rules[ruleIndex] ?? plan.rules[0];
  const latestVersion = plan.versions[0]?.version;
  const muted = plan.status === "disabled";
  const nextStatus: DiscountPlanStatus = plan.status === "enabled" ? "disabled" : "enabled";
  const toggleLabel =
    plan.status === "enabled" ? t("停用") : plan.status === "draft" ? t("发布") : t("重新启用");

  return (
    <article className={styles.card} data-muted={muted ? "true" : undefined}>
      <div className={styles.cardBody}>
        <div className={styles.cardHeader}>
          <div className={styles.cardTitleGroup}>
            <button
              type="button"
              className={styles.cardTitleButton}
              onClick={() => onInspect(plan)}
            >
              {plan.name}
            </button>
            <div className={styles.cardSubtitle}>
              <span>{plan.displayName}</span>
              <span>·</span>
              <span className={styles.cardCode}>{plan.code}</span>
              {latestVersion ? (
                <>
                  <span>·</span>
                  <span>{latestVersion}</span>
                </>
              ) : null}
            </div>
          </div>
          <DiscountStatusBadge status={plan.status} t={t} />
        </div>

        {currentRule ? (
          <div className={styles.offerPanel}>
            <div className={styles.offerTop}>
              <div className={styles.offerValueBlock}>
                <strong
                  className={styles.offerHeadline}
                  data-split={currentRule.pricing.mode === "split" ? "true" : undefined}
                >
                  {pricingHeadline(currentRule.pricing, money, english, t)}
                </strong>
                <span className={styles.offerRuleDesc} title={ruleBriefLine(currentRule, money, t)}>
                  {ruleBriefLine(currentRule, money, t)}
                </span>
              </div>
              <span className={styles.offerRuleBadge}>{pricingModeLabel(currentRule.pricing, t)}</span>
            </div>

            {plan.rules.length > 1 ? (
              <div className={styles.ruleTabs} role="group" aria-label={t("规则明细")}>
                {plan.rules.map((rule, index) => (
                  <button
                    key={rule.id}
                    type="button"
                    className={styles.ruleTabBtn}
                    aria-pressed={index === ruleIndex}
                    onClick={() => setRuleIndex(index)}
                  >
                    {rule.name}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        <div className={styles.factsGrid}>
          <div className={styles.factCell}>
            <span className={styles.factLabel}>{t("有效期")}</span>
            <span className={styles.factValue} title={`${plan.validFrom} ~ ${plan.validTo}`}>
              {compactPeriod(plan.validFrom, plan.validTo)}
            </span>
          </div>
          <div className={styles.factCell}>
            <span className={styles.factLabel}>{t("优先级")}</span>
            <span className={styles.factValue}>
              P{plan.priority} · {t("共 {count} 条规则", { count: plan.rules.length })}
            </span>
          </div>
          <div className={styles.factCell}>
            <span className={styles.factLabel}>{t("客户群体")}</span>
            <span className={styles.factValue} title={plan.customerGroups.join("、")}>
              {plan.customerGroups.join("、")}
            </span>
          </div>
        </div>
      </div>

      <div className={styles.cardFooter}>
        <span
          className={styles.footerNote}
          data-verify={plan.onsiteVerification ? "true" : undefined}
          title={
            plan.onsiteVerification
              ? t("取车时需现场核验：{qualification}（{proof}）", plan.onsiteVerification)
              : plan.businessLines.join("、")
          }
        >
          {plan.onsiteVerification ? (
            <>
              <ShieldCheck size={13} aria-hidden="true" />
              {t("需现场核验")} · {plan.onsiteVerification.qualification}
            </>
          ) : (
            plan.businessLines.join(" · ")
          )}
        </span>
        <div className={styles.footerActions}>
          <Button
            type="text"
            size="small"
            className={styles.subtleBtn}
            onClick={() => onStatus(plan, nextStatus)}
          >
            {toggleLabel}
          </Button>
          <Button size="small" onClick={() => onInspect(plan)}>
            <span className={styles.btnInline}>
              {t("查看详情")}
              <ArrowRight size={13} aria-hidden="true" />
            </span>
          </Button>
        </div>
      </div>
    </article>
  );
}

export function DiscountPlanShowcase({ money }: { money: Money }) {
  const { locale, t } = useLocale();
  const { message } = App.useApp();
  const [rows, setRows] = useState(DISCOUNT_PLAN_DEMO_ROWS);
  const [keyword, setKeyword] = useState("");
  const [statusFilter, setStatusFilter] = useState<DiscountFilterStatus>("all");
  const [displayMode, setDisplayMode] = useState<DiscountDisplayMode>("cards");
  const [selectedId, setSelectedId] = useState<string>();
  const english = locale === "en-US";

  const counts = useMemo(() => {
    const enabled = rows.filter((row) => row.status === "enabled").length;
    const draft = rows.filter((row) => row.status === "draft").length;
    const disabled = rows.filter((row) => row.status === "disabled").length;
    const totalRules = rows.reduce((sum, row) => sum + row.rules.length, 0);
    return { all: rows.length, enabled, draft, disabled, totalRules };
  }, [rows]);

  const filtered = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    return rows.filter((row) => {
      if (statusFilter !== "all" && row.status !== statusFilter) return false;
      if (!query) return true;
      return `${row.name} ${row.displayName} ${row.code}`.toLowerCase().includes(query);
    });
  }, [rows, keyword, statusFilter]);

  const selectedPlan = useMemo(
    () => rows.find((row) => row.id === selectedId),
    [rows, selectedId],
  );

  const showEditNotice = () => message.info(t("演示版：多规则编辑待后端接入，未保存任何内容"));
  const changeStatus = (plan: DiscountPlanRow, status: DiscountPlanStatus) => {
    setRows((current) => current.map((row) => (row.id === plan.id ? { ...row, status } : row)));
    message.info(t("演示状态已切换，未写入服务端，刷新后恢复"));
  };

  return (
    <div className={styles.root}>
      <div className={styles.overviewBar} role="group" aria-label={t("优惠方案")}>
        <button
          type="button"
          className={styles.overviewCell}
          data-active={statusFilter === "all" ? "true" : undefined}
          onClick={() => setStatusFilter("all")}
        >
          <span className={styles.overviewLabel}>{t("全部方案")}</span>
          <div className={styles.overviewMetricRow}>
            <span className={styles.overviewValue}>{counts.all}</span>
            <span className={styles.overviewUnit}>{t("个")}</span>
          </div>
          <p className={styles.overviewHint}>
            {t("共 {count} 条规则", { count: counts.totalRules })}
          </p>
        </button>

        <button
          type="button"
          className={styles.overviewCell}
          data-active={statusFilter === "enabled" ? "true" : undefined}
          onClick={() => setStatusFilter("enabled")}
        >
          <span className={styles.overviewLabel}>{t("已启用")}</span>
          <div className={styles.overviewMetricRow}>
            <span className={styles.overviewValue}>{counts.enabled}</span>
            <span className={styles.overviewUnit}>{t("个")}</span>
          </div>
          <p className={styles.overviewHint}>{t("参与报价自动匹配")}</p>
        </button>

        <button
          type="button"
          className={styles.overviewCell}
          data-active={statusFilter === "draft" ? "true" : undefined}
          onClick={() => setStatusFilter("draft")}
        >
          <span className={styles.overviewLabel}>{t("草稿")}</span>
          <div className={styles.overviewMetricRow}>
            <span className={styles.overviewValue}>{counts.draft}</span>
            <span className={styles.overviewUnit}>{t("个")}</span>
          </div>
          <p className={styles.overviewHint}>{t("待确认后发布生效")}</p>
        </button>

        <button
          type="button"
          className={styles.overviewCell}
          data-active={statusFilter === "disabled" ? "true" : undefined}
          onClick={() => setStatusFilter("disabled")}
        >
          <span className={styles.overviewLabel}>{t("已停用")}</span>
          <div className={styles.overviewMetricRow}>
            <span className={styles.overviewValue}>{counts.disabled}</span>
            <span className={styles.overviewUnit}>{t("个")}</span>
          </div>
          <p className={styles.overviewHint}>{t("已归档或活动结束")}</p>
        </button>
      </div>

      <div className={styles.toolbar}>
        <div className={styles.toolbarLeft}>
          <div className={styles.searchWrap}>
            <SearchField
              value={keyword}
              onValueChange={setKeyword}
              placeholder={t("优惠名称或编码")}
            />
          </div>
          <Segmented<DiscountFilterStatus>
            value={statusFilter}
            onChange={setStatusFilter}
            options={[
              { value: "all", label: `${t("全部")} ${counts.all}` },
              { value: "enabled", label: `${t("已启用")} ${counts.enabled}` },
              { value: "draft", label: `${t("草稿")} ${counts.draft}` },
              { value: "disabled", label: `${t("已停用")} ${counts.disabled}` },
            ]}
          />
        </div>
        <div className={styles.toolbarRight}>
          <span className={styles.demoPill}>
            <Info size={13} aria-hidden="true" />
            {t("演示数据，未接入后端")}
          </span>
          <div className={styles.viewSwitch} role="group" aria-label={t("显示方式")}>
            <button
              type="button"
              className={styles.viewSwitchBtn}
              aria-pressed={displayMode === "cards"}
              title={t("卡片视图")}
              onClick={() => setDisplayMode("cards")}
            >
              <LayoutGrid size={15} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={styles.viewSwitchBtn}
              aria-pressed={displayMode === "table"}
              title={t("列表视图")}
              onClick={() => setDisplayMode("table")}
            >
              <List size={15} aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>

      {!filtered.length ? (
        <div className={styles.emptyCard}>
          <EmptyScene
            scene="search"
            compact
            title={t("没有符合条件的优惠方案")}
            description={t("可清空关键词或切换顶部状态筛选查看其他方案。")}
            action={
              keyword || statusFilter !== "all" ? (
                <Button
                  size="small"
                  onClick={() => {
                    setKeyword("");
                    setStatusFilter("all");
                  }}
                >
                  {t("重置筛选")}
                </Button>
              ) : undefined
            }
          />
        </div>
      ) : displayMode === "cards" ? (
        <div className={styles.cardGrid}>
          {filtered.map((plan) => (
            <DiscountPlanCard
              key={plan.id}
              plan={plan}
              money={money}
              english={english}
              t={t}
              onInspect={(row) => setSelectedId(row.id)}
              onStatus={changeStatus}
            />
          ))}
        </div>
      ) : (
        <div className={styles.panelCard}>
          <div className={styles.tableWrap}>
            <Table<DiscountPlanRow>
              rowKey="id"
              pagination={false}
              dataSource={filtered}
              columns={[
                {
                  title: t("方案"),
                  dataIndex: "name",
                  render: (_, row) => (
                    <DataTableText
                      primary={row.name}
                      secondary={`${row.displayName} · ${row.code} · ${row.versions[0]?.version ?? "—"}`}
                    />
                  ),
                },
                {
                  title: t("主规则优惠"),
                  render: (_, row) => {
                    const first = row.rules[0];
                    return first ? (
                      <DataTableText
                        primary={pricingHeadline(first.pricing, money, english, t)}
                        secondary={t("共 {count} 条规则", { count: row.rules.length })}
                      />
                    ) : (
                      "—"
                    );
                  },
                },
                {
                  title: t("有效期"),
                  render: (_, row) => (
                    <span className={styles.tableSubtle}>
                      {row.validFrom} ~ {row.validTo}
                    </span>
                  ),
                },
                {
                  title: t("适用范围"),
                  render: (_, row) => (
                    <DataTableText
                      primary={row.customerGroups.join("、")}
                      secondary={row.businessLines.join("、")}
                    />
                  ),
                },
                {
                  title: t("优先级"),
                  dataIndex: "priority",
                  align: "right",
                  render: (value: number) => `P${value}`,
                },
                {
                  title: t("状态"),
                  dataIndex: "status",
                  render: (value: DiscountPlanStatus) => <DiscountStatusBadge status={value} t={t} />,
                },
                {
                  title: t("操作"),
                  render: (_, row) => (
                    <div className={styles.inlineActions}>
                      <Button type="link" size="small" onClick={() => setSelectedId(row.id)}>
                        {t("查看详情")}
                      </Button>
                      <Button
                        type="link"
                        size="small"
                        onClick={() =>
                          changeStatus(row, row.status === "enabled" ? "disabled" : "enabled")
                        }
                      >
                        {row.status === "enabled"
                          ? t("停用")
                          : row.status === "draft"
                            ? t("发布")
                            : t("重新启用")}
                      </Button>
                    </div>
                  ),
                },
              ]}
            />
          </div>
        </div>
      )}

      <Drawer
        title={selectedPlan ? `${selectedPlan.name} · ${selectedPlan.displayName}` : t("优惠方案")}
        size={640}
        open={Boolean(selectedPlan)}
        destroyOnHidden
        onClose={() => setSelectedId(undefined)}
      >
        {selectedPlan ? (
          <div className={styles.drawerBody}>
            <div className={styles.drawerMetaBar}>
              <div className={styles.drawerMetaLeft}>
                <DiscountStatusBadge status={selectedPlan.status} t={t} />
                <span className={styles.drawerCode}>
                  {selectedPlan.code} · {selectedPlan.versions[0]?.version}
                </span>
              </div>
              <div className={styles.drawerActions}>
                <Button size="small" onClick={showEditNotice}>
                  <span className={styles.btnInline}>
                    <PencilLine size={14} aria-hidden="true" />
                    {t("编辑")}
                  </span>
                </Button>
                <Button
                  size="small"
                  type={selectedPlan.status === "enabled" ? "default" : "primary"}
                  onClick={() =>
                    changeStatus(
                      selectedPlan,
                      selectedPlan.status === "enabled" ? "disabled" : "enabled",
                    )
                  }
                >
                  <span className={styles.btnInline}>
                    {selectedPlan.status === "enabled" ? (
                      <Power size={14} aria-hidden="true" />
                    ) : (
                      <Send size={14} aria-hidden="true" />
                    )}
                    {selectedPlan.status === "enabled"
                      ? t("停用")
                      : selectedPlan.status === "draft"
                        ? t("发布")
                        : t("重新启用")}
                  </span>
                </Button>
              </div>
            </div>

            <dl className={styles.facts}>
              <div>
                <dt>{t("展示名称")}</dt>
                <dd>{selectedPlan.displayName}</dd>
              </div>
              <div>
                <dt>{t("有效期")}</dt>
                <dd>
                  {selectedPlan.validFrom} ~ {selectedPlan.validTo}
                </dd>
              </div>
              <div>
                <dt>{t("优先级")}</dt>
                <dd>P{selectedPlan.priority}</dd>
              </div>
              <div>
                <dt>{t("业务线")}</dt>
                <dd>{selectedPlan.businessLines.join("、")}</dd>
              </div>
              <div>
                <dt>{t("客户群体")}</dt>
                <dd>{selectedPlan.customerGroups.join("、")}</dd>
              </div>
              <div>
                <dt>{t("支付卡种")}</dt>
                <dd>{selectedPlan.cardSchemes.join("、")}</dd>
              </div>
            </dl>

            {selectedPlan.onsiteVerification ? (
              <p className={styles.verification}>
                <ShieldCheck size={16} aria-hidden="true" />
                {t("取车时需现场核验：{qualification}（{proof}）", selectedPlan.onsiteVerification)}
              </p>
            ) : null}

            <section className={styles.detailSection}>
              <h4>
                {t("规则明细")}
                <span>{selectedPlan.rules.length}</span>
              </h4>
              <Accordion
                defaultOpen={0}
                items={selectedPlan.rules.map((rule, index) => ({
                  key: rule.id,
                  title: (
                    <span className={styles.accordionTitle}>
                      <em>{t("规则 {index}", { index: index + 1 })}</em>
                      <span>{rule.name}</span>
                      <strong>{pricingHeadline(rule.pricing, money, english, t)}</strong>
                    </span>
                  ),
                  content: (
                    <div className={styles.ruleBody}>
                      <div>
                        <h5>{t("触发条件")}</h5>
                        <dl className={styles.ruleConditionGrid}>
                          {ruleConditions(rule, t).map((item) => (
                            <div key={item.key}>
                              <dt>{item.label}</dt>
                              <dd>{item.value}</dd>
                            </div>
                          ))}
                        </dl>
                      </div>
                      <div className={styles.ruleOutcome}>
                        <h5>{t("优惠动作")}</h5>
                        <dl className={styles.ruleConditionGrid}>
                          {pricingDetail(rule.pricing, money, english, t).map((item) => (
                            <div key={item.label}>
                              <dt>{item.label}</dt>
                              <dd>{item.value}</dd>
                            </div>
                          ))}
                        </dl>
                      </div>
                    </div>
                  ),
                }))}
              />
            </section>

            <section className={styles.detailSection}>
              <h4>
                <History size={14} aria-hidden="true" />
                {t("历史版本")}
                <span>{selectedPlan.versions.length}</span>
              </h4>
              <ol className={styles.versions}>
                {selectedPlan.versions.map((version) => (
                  <li key={version.version}>
                    <strong>{version.version}</strong>
                    <span>{version.note}</span>
                    {version.current ? <em>{t("当前")}</em> : null}
                    <time>
                      <CalendarRange size={12} aria-hidden="true" />
                      {version.savedAt} · {version.savedBy}
                    </time>
                  </li>
                ))}
              </ol>
            </section>

            <p className={styles.matchNote}>
              {t("默认不叠加：按优先级匹配，相同优先级取优惠力度最大的方案，客户可手动改选。")}
            </p>
          </div>
        ) : null}
      </Drawer>
    </div>
  );
}
