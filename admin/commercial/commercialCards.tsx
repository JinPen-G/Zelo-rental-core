/** 商业卡片投影原已发布或已配置事实，附属型号资料缺失保留读取状态。
 * 价格、成员及规则由原受权对象提供，卡片不自行补齐或重算。 */
import {
  BadgeCheck,
  Check,
  Headset,
  Minus,
  Package,
  PackageOpen,
  ShieldCheck,
  Sparkles,
  Truck,
  UserRound,
  type LucideIcon,
} from "lucide-react";
import type {
  RentalDiscountPlan,
  RentalItemGroup,
  RentalPricingGroup,
  RentalPricingPlanV1,
  RentalValueAddedService,
} from "@rental-os/rental-core";
import { RENTAL_PRICING_UNIT_LABELS } from "@rental-os/rental-core";
import type { ListCard } from "@rental-os/platform-admin/ui";
import { Button } from "@rental-os/platform-admin/native-ui";
import {
  CardBadge,
  CardFacts,
  CardList,
  CardSecondary,
  CardSection,
} from "@rental-os/platform-admin/ui";
import { ModelTagList, PriceBoard } from "./commercialCardParts";
import styles from "./commercialCards.module.css";
type Translate = (key: string) => string;
type Money = (value: number) => string;
type CardRate = Pick<RentalPricingPlanV1["rates"][number], "itemGroupId" | "unit" | "baseAmount"> & {
  pricingGroupId?: string;
  depositAmount?: number | null;
  depositMultiple?: number | null;
  preAuthAmount?: number | null;
  preAuthMultiple?: number | null;
};

function formatSecurityHint(rate: CardRate, t: Translate, money: Money) {
  const parts: string[] = [];
  if (rate.depositAmount != null && rate.depositAmount > 0) {
    parts.push(`${t("押金")} ${money(rate.depositAmount)}`);
  } else if (rate.depositMultiple != null && rate.depositMultiple > 0) {
    parts.push(`${t("押金")} ${rate.depositMultiple}×`);
  }
  if (rate.preAuthAmount != null && rate.preAuthAmount > 0) {
    parts.push(`${t("预授权")} ${money(rate.preAuthAmount)}`);
  } else if (rate.preAuthMultiple != null && rate.preAuthMultiple > 0) {
    parts.push(`${t("预授权")} ${rate.preAuthMultiple}×`);
  }
  return parts.length ? parts.join(" · ") : undefined;
}

export function pricingGroupCards({
  t,
  rates,
  models,
  modelsUnavailableText,
  defaultUnit,
  money,
  canEditSecurity,
  canEdit = true,
  edit,
  security,
}: {
  t: Translate;
  rates: CardRate[];
  models: RentalItemGroup[] | undefined;
  modelsUnavailableText?: string;
  defaultUnit?: string;
  money: Money;
  canEditSecurity: boolean;
  canEdit?: boolean;
  edit: (row: RentalPricingGroup) => void;
  security: (row: RentalPricingGroup) => void;
}): ListCard<RentalPricingGroup> {
  const groupRates = (row: RentalPricingGroup) =>
    rates.filter((rate) => (rate.pricingGroupId ?? rate.itemGroupId) === row.id);
  const unitLabel = (value: string) =>
    t(RENTAL_PRICING_UNIT_LABELS[value as keyof typeof RENTAL_PRICING_UNIT_LABELS] ?? value);
  return {
    kind: "pricing",
    title: (row) => row.name,
    subtitle: (row) => row.code,
    status: (row) => {
      const active = row.status === "enabled";
      const unitText = row.defaultPricingUnit
        ? `${t("默认")} · ${unitLabel(row.defaultPricingUnit)}`
        : t("跟随全局配置");
      return (
        <div className={styles.pricingStatusBar}>
          <div className={styles.pricingStatusLeft}>
            <span className={styles.pricingStatusPill} data-active={active ? "true" : undefined}>
              <span className={styles.pricingStatusDot} aria-hidden="true" />
              <span>{t(active ? "已启用" : "已停用")}</span>
            </span>
            <span className={styles.pricingUnitChip}>{unitText}</span>
          </div>
          <span className={styles.pricingVersion}>v{row.version}</span>
        </div>
      );
    },
    body: (row) => {
      const list = groupRates(row),
        unit = row.defaultPricingUnit ?? defaultUnit,
        primary = unit ? list.find((rate) => rate.unit === unit) : list[0];
      const board = list
        .filter((rate, index) => list.findIndex((item) => item.unit === rate.unit) === index)
        .map((rate) => ({
          unit: rate.unit,
          label: unitLabel(rate.unit),
          amount: money(rate.baseAmount),
          securityHint: formatSecurityHint(rate, t, money),
        }));
      const inactive = row.status !== "enabled";
      return (
        <div className={styles.pricingContent} data-inactive={inactive ? "true" : undefined}>
          <PriceBoard
            rates={board}
            initial={unit ?? primary?.unit}
            label={t("当前基本价")}
            emptyText={t("当前单位未配置基本价")}
            tierCountLabel={board.length === 1 ? `${board.length} ${t("档计价")}` : undefined}
            inactive={inactive}
          />
          <p
            className={styles.pricingDesc}
            data-empty={row.description ? undefined : "true"}
            title={row.description || undefined}
          >
            {row.description || t("未填写分组说明")}
          </p>
          <div className={styles.modelsPanel}>
            <div className={styles.modelsHeader}>
              <span>{t("包含型号")}</span>
              <b>{`${row.members.length} ${t("个")}`}</b>
            </div>
            {models ? (
              <ModelTagList
                members={row.members}
                models={models}
                label={t("包含型号")}
                emptyText={t("未配置")}
              />
            ) : (
              <CardSecondary>{modelsUnavailableText ?? t("未能读取型号资料")}</CardSecondary>
            )}
          </div>
        </div>
      );
    },
    details: (row) => {
      const list = groupRates(row);
      return (
        <>
          <CardSection title={t("全部基本价")}>
            <CardFacts
              items={list.map((rate) => {
                const securityHint = formatSecurityHint(rate, t, money);
                return {
                  label: unitLabel(rate.unit),
                  value: securityHint ? `${money(rate.baseAmount)} · ${securityHint}` : money(rate.baseAmount),
                };
              })}
            />
            {!list.length && <CardSecondary>{t("当前单位未配置基本价")}</CardSecondary>}
          </CardSection>
          <CardSection title={t("分组档案")}>
            <CardFacts
              items={[
                { label: t("分组编码"), value: row.code },
                { label: t("版本"), value: `v${row.version}` },
                {
                  label: t("默认计价"),
                  value: row.defaultPricingUnit ? unitLabel(row.defaultPricingUnit) : t("跟随价格配置"),
                },
                { label: t("状态"), value: t(row.status === "enabled" ? "已启用" : "已停用") },
              ]}
            />
            {row.description ? <CardSecondary>{row.description}</CardSecondary> : null}
          </CardSection>
          <CardSection title={t("包含的型号")}>
            <CardList>
              {row.members.map((member) => (
                <li key={member.id}>
                  <PackageOpen aria-hidden="true" />
                  <div>
                    {member.name}
                    <CardSecondary>{member.code}</CardSecondary>
                  </div>
                </li>
              ))}
            </CardList>
          </CardSection>
        </>
      );
    },
    actions: (row, afterClose) => (
      <>
        <Button variant="secondary" size="sm" disabled={!canEdit} onClick={() => afterClose(() => edit(row))}>
          {t("编辑分组")}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={!canEditSecurity}
          onClick={() => afterClose(() => security(row))}
        >
          {t("押金/预授权")}
        </Button>
      </>
    ),
  };
}

export function discountCards({
  t,
  money,
  pricingGroups,
  customerLabel,
  edit,
}: {
  t: Translate;
  money: Money;
  pricingGroups: RentalPricingGroup[];
  customerLabel: (key: string) => string;
  edit: (row: RentalDiscountPlan) => void;
}): ListCard<RentalDiscountPlan> {
  const groups = (row: RentalDiscountPlan) =>
    row.applicablePricingGroupIds?.map(
      (id) => pricingGroups.find((group) => group.id === id)?.name ?? t("已删除分组"),
    ) ?? [];
  return {
    kind: "discount",
    title: (row) => row.name,
    subtitle: (row) => `${row.code} · v${row.version}`,
    status: (row) => (
      <CardBadge tone={row.status === "enabled" ? "positive" : undefined}>
        {t(row.status === "enabled" ? "已启用" : row.status === "draft" ? "草稿" : "已停用")}
      </CardBadge>
    ),
    body: (row) => {
      const stack = [
        {
          label: `${t("其他方案")}：${t(row.stackableWithOtherPlans ? "可叠加" : "不叠加")}`,
          on: row.stackableWithOtherPlans,
        },
        {
          label: t(row.stackableWithCoupon ? "可与优惠券叠加" : "不可与优惠券叠加"),
          on: row.stackableWithCoupon,
        },
      ];
      return (
        <>
          <div className={styles.offerBox} data-inactive={row.status !== "enabled" ? "" : undefined}>
            <div className={styles.offerHeader}>
              <strong className={styles.offerValue}>
                {row.discountType === "percentage" ? `${row.discountValue}%` : money(row.discountValue)}
              </strong>
              <span className={styles.offerKind}>
                {t(
                  row.discountType === "percentage"
                    ? "百分比优惠"
                    : row.discountType === "threshold_amount"
                      ? "满减优惠"
                      : "金额减免",
                )}
              </span>
            </div>
            <p className={styles.offerLead}>
              {row.discountType === "threshold_amount" ? (
                row.thresholdAmount == null ? (
                  t("未配置门槛")
                ) : (
                  <>
                    {t("消费满")} {money(row.thresholdAmount)}
                  </>
                )
              ) : (
                t("无门槛")
              )}
              {row.maximumDiscount != null ? (
                <>
                  {" · "}
                  {t("最高减免")} {money(row.maximumDiscount)}
                </>
              ) : null}
            </p>
            <dl className={styles.offerFacts}>
              <div>
                <dt>{t("适用客户")}</dt>
                <dd>{customerLabel(row.customerScope)}</dd>
              </div>
              <div>
                <dt>{t("适用范围")}</dt>
                <dd>{groups(row).length ? `${groups(row).length} ${t("定价分组")}` : t("全部定价分组")}</dd>
              </div>
            </dl>
          </div>
          <ul className={styles.stack}>
            {stack.map((item) => (
              <li key={item.label} data-off={item.on ? undefined : ""}>
                {item.on ? <Check aria-hidden="true" /> : <Minus aria-hidden="true" />}
                {item.label}
              </li>
            ))}
          </ul>
        </>
      );
    },
    details: (row) => (
      <>
        <CardSection title={t("适用范围")}>
          <CardSecondary>{groups(row).join(" · ") || t("全部定价分组")}</CardSecondary>
          {row.maximumDiscount != null && (
            <CardSecondary>
              {t("最高减免")} {money(row.maximumDiscount)}
            </CardSecondary>
          )}
        </CardSection>
        <CardSection title={t("互斥与叠加")}>
          <CardFacts
            items={[
              { label: t("互斥组"), value: row.exclusiveGroup || t("独立方案") },
              { label: t("其他方案"), value: t(row.stackableWithOtherPlans ? "可叠加" : "不叠加") },
              { label: t("优惠券"), value: t(row.stackableWithCoupon ? "可叠加" : "不叠加") },
            ]}
          />
        </CardSection>
      </>
    ),
    actions: (row, afterClose) => (
      <Button variant="secondary" size="sm" onClick={() => afterClose(() => edit(row))}>
        {t("编辑优惠方案")}
      </Button>
    ),
  };
}

const serviceIcons: Record<RentalValueAddedService["serviceType"], LucideIcon> = {
  insurance: ShieldCheck,
  damage_waiver: BadgeCheck,
  delivery: Truck,
  consumable: Package,
  operator: UserRound,
  support: Headset,
  other: Sparkles,
};

export function serviceCards({
  t,
  money,
  serviceLabel,
  billingLabel,
  edit,
  capacity,
}: {
  t: Translate;
  money: Money;
  serviceLabel: (key: string) => string;
  billingLabel: (key: string) => string;
  edit: (row: RentalValueAddedService) => void;
  capacity: (row: RentalValueAddedService) => void;
}): ListCard<RentalValueAddedService> {
  return {
    kind: "service",
    title: (row) => row.name,
    subtitle: (row) => `${row.code} · v${row.version}`,
    status: (row) => (
      <CardBadge tone={row.status === "enabled" ? "positive" : undefined}>
        {t(row.status === "enabled" ? "已启用" : "已停用")}
      </CardBadge>
    ),
    body: (row) => {
      const Icon = serviceIcons[row.serviceType] ?? Sparkles,
        rows: Array<{ label: string; value?: string }> = [
          ...(row.serviceType === "insurance" || row.coverageLimit != null
            ? [
                {
                  label: t("保障额度"),
                  value: row.coverageLimit == null ? undefined : money(row.coverageLimit),
                },
              ]
            : []),
          ...(row.serviceType === "insurance" || row.deductible != null
            ? [{ label: t("免赔额"), value: row.deductible == null ? undefined : money(row.deductible) }]
            : []),
          { label: t("容量"), value: t(row.requiresCapacity ? "需要预留容量" : "无容量限制") },
          { label: t("条款版本"), value: row.termsVersion || undefined },
        ];
      return (
        <div className={styles.plan} data-disabled={row.status === "enabled" ? undefined : ""}>
          <div className={styles.planTop}>
            <span className={styles.icon} data-type={row.serviceType}>
              <Icon aria-hidden="true" />
            </span>
            <div className={styles.planName}>
              <span>{serviceLabel(row.serviceType)}</span>
              <div
                className={styles.price}
                aria-label={`${t("服务价格")} ${money(row.price)} / ${billingLabel(row.billingUnit)}`}
              >
                <span className={styles.priceValue}>{money(row.price)}</span>
                <span className={styles.pricePeriod}>/ {billingLabel(row.billingUnit)}</span>
              </div>
            </div>
          </div>
          <ul className={styles.rows}>
            {rows.map((item) => (
              <li key={item.label} data-unset={item.value === undefined ? "" : undefined}>
                {item.value === undefined ? <Minus aria-hidden="true" /> : <Check aria-hidden="true" />}
                <span>{item.label}</span>
                <b>{item.value ?? t("未配置")}</b>
              </li>
            ))}
          </ul>
        </div>
      );
    },
    details: (row) => (
      <CardSection title={t("服务与保障")}>
        <CardFacts
          items={[
            { label: t("条款版本"), value: row.termsVersion || "—" },
            { label: t("计费方式"), value: billingLabel(row.billingUnit) },
            {
              label: t("保障额度"),
              value: row.coverageLimit == null ? t("未配置") : money(row.coverageLimit),
            },
            { label: t("免赔额"), value: row.deductible == null ? t("未配置") : money(row.deductible) },
          ]}
        />
      </CardSection>
    ),
    actions: (row, afterClose) => (
      <>
        <Button variant="secondary" size="sm" onClick={() => afterClose(() => edit(row))}>
          {t("编辑服务")}
        </Button>
        {row.requiresCapacity && (
          <Button variant="secondary" size="sm" onClick={() => afterClose(() => capacity(row))}>
            {t("容量窗口")}
          </Button>
        )}
      </>
    ),
  };
}
