import type { ReactNode, ComponentType } from "react";
import dayjs from "dayjs";
import { ArrowRight, Check, MapPin, Truck } from "lucide-react";
import { formatRentalMoney, type RentalFundingBalance, type RentalOrder } from "@rental-os/rental-core";
import { useLocale } from "@rental-os/platform-admin/locale";
import { DataTableStatus } from "@rental-os/platform-admin/ui";
import { plannedReturnAt } from "./orderListPresentation";
import { detailFulfillmentLabels, detailStatusLabels, knownMoney } from "./orderDetailPresentation";
import styles from "./OrderDetail.module.css";
import type { RentalOrderCustomerPreviewProps } from "./page-context";

const LIFECYCLE_STEPS = [
  { key: "draft", label: "草稿确认" },
  { key: "reserved", label: "预约配货" },
  { key: "ready_for_pickup", label: "待领取" },
  { key: "renting", label: "租赁中" },
  { key: "settling", label: "结算中" },
  { key: "completed", label: "已完成" },
] as const;

function resolveStepperState(status: string): {
  currentIndex: number;
  allDone: boolean;
  exceptionText?: string;
  exceptionTone?: "warning" | "neutral";
} {
  switch (status) {
    case "draft":
      return { currentIndex: 0, allDone: false };
    case "reserved":
      return { currentIndex: 1, allDone: false };
    case "ready_for_pickup":
      return { currentIndex: 2, allDone: false };
    case "pickup_overdue":
      return { currentIndex: 2, allDone: false, exceptionText: "待确认爽约", exceptionTone: "warning" };
    case "no_show":
      return { currentIndex: 2, allDone: false, exceptionText: "已爽约终止", exceptionTone: "warning" };
    case "renting":
      return { currentIndex: 3, allDone: false };
    case "settling":
      return { currentIndex: 4, allDone: false };
    case "completed":
      return { currentIndex: 5, allDone: true };
    case "cancelled":
      return { currentIndex: 1, allDone: false, exceptionText: "订单已取消", exceptionTone: "neutral" };
    default:
      return { currentIndex: 0, allDone: false };
  }
}

function formatDurationSpan(startAt: string | undefined, endAt: string | undefined, t: (key: string) => string) {
  if (!startAt || !endAt) return undefined;
  const start = dayjs(startAt);
  const end = dayjs(endAt);
  if (!start.isValid() || !end.isValid()) return undefined;
  const diffMinutes = end.diff(start, "minute");
  if (diffMinutes <= 0) return undefined;
  const days = Math.floor(diffMinutes / (60 * 24));
  const hours = Math.floor((diffMinutes % (60 * 24)) / 60);
  if (days > 0 && hours > 0) return `${days}${t("天")}${hours}${t("小时")}`;
  if (days > 0) return `${days}${t("天")}`;
  if (hours > 0) return `${hours}${t("小时")}`;
  return `${diffMinutes}${t("分钟")}`;
}

export function OrderMoney({ value, currency, prominent = false }: { value?: number; currency?: string; prominent?: boolean }) {
  return <span className={[styles.money, prominent && styles.heroMoney].filter(Boolean).join(" ")}>
    {knownMoney(value) ? formatRentalMoney(value, currency) : "—"}
  </span>;
}

export function OrderDetailSummary({ order, funding, fundingState, deliveryAddress, pickupLabel, CustomerPreview }: {
  order: RentalOrder; funding?: RentalFundingBalance;
  CustomerPreview: ComponentType<RentalOrderCustomerPreviewProps>;
  fundingState: "ready" | "loading" | "error" | "restricted"; deliveryAddress?: ReactNode; pickupLabel?: string;
}) {
  const { t } = useLocale();
  const tone = order.status === "completed" ? "success" : ["pickup_overdue", "no_show"].includes(order.status) ? "warning"
    : ["renting", "ready_for_pickup"].includes(order.status) ? "info" : "neutral";
  const date = (at?: string) => at && dayjs(at).isValid() ? dayjs(at).format("YYYY-MM-DD HH:mm") : "—";
  const end = plannedReturnAt(order);
  const durationText = formatDurationSpan(order.startAt, end, t);
  const pickup = order.fulfillmentLocationSnapshot, returned = order.returnLocationSnapshot;
  const sameLocation = Boolean(pickup.id && pickup.id === returned.id && pickup.name === returned.name
    && pickup.operator.id === returned.operator.id && pickup.operator.name === returned.operator.name);
  const stepper = resolveStepperState(order.status);

  return (
    <section
      className={styles.heroCard}
      data-copilot-detail=""
      data-copilot-record={order.id}
      data-copilot-id={order.id}
      data-copilot-label={order.orderNo}
      aria-label={t("订单概览")}
    >
      {/* 顶部 6 阶段履约生命周期进度条 */}
      <div className={styles.stepperBar} aria-label={t("履约进度")}>
        <ol className={styles.stepperTrack}>
          {LIFECYCLE_STEPS.map((step, index) => {
            const state = stepper.allDone || index < stepper.currentIndex
              ? "done"
              : index === stepper.currentIndex
                ? stepper.exceptionText
                  ? "exception"
                  : "current"
                : "upcoming";
            return (
              <li key={step.key} className={styles.stepItem} data-state={state}>
                <span className={styles.stepNode}>
                  <span className={styles.stepDot} aria-hidden="true">
                    {state === "done" ? <Check /> : index + 1}
                  </span>
                  <span className={styles.stepLabel}>{t(step.label)}</span>
                </span>
                {index < LIFECYCLE_STEPS.length - 1 ? <span className={styles.stepConnector} aria-hidden="true" /> : null}
              </li>
            );
          })}
        </ol>
        {stepper.exceptionText ? (
          <span className={styles.stepperExceptionTag} data-tone={stepper.exceptionTone}>
            {t(stepper.exceptionText)}
          </span>
        ) : null}
      </div>

      {/* 主体左右两栏：左侧订单履约事实，右侧资金应收摘要 */}
      <div className={styles.overview}>
        <div className={styles.heroBody}>
          <div className={styles.identity}>
            <span data-copilot-field="status" data-copilot-label={t("状态")}>
              <DataTableStatus variant="soft" tone={tone}>
                {t(detailStatusLabels[order.status])}
              </DataTableStatus>
            </span>
            <span className={styles.customer}>
              <CustomerPreview customerId={order.customerId} name={order.customerName} type={order.customerType} snapshot />
            </span>
            <span className={styles.neutralChip}>
              {t(order.customerType === "corporate" ? "企业客户" : "个人客户")}
            </span>
            <span className={styles.neutralChip}>
              {t(detailFulfillmentLabels[order.fulfillmentMode] ?? order.fulfillmentMode)}
            </span>
          </div>

          {order.subjectSnapshot && order.subjectSnapshot.some(subject => subject.name !== order.customerName) && (
            <dl className={styles.subjectsBox}>
              {order.subjectSnapshot.map(subject => (
                <div key={subject.role}>
                  <dt>{t({ contract: "签约主体", payer: "付款主体", user: "使用主体", agent: "经办人" }[subject.role])}</dt>
                  <dd>
                    <CustomerPreview
                      customerId={subject.customerId}
                      name={subject.name}
                      type={subject.customerType}
                      phoneMasked={subject.phoneMasked}
                      companyName={subject.corporateName}
                      snapshot
                    />
                  </dd>
                </div>
              ))}
            </dl>
          )}

          {/* 取件 ↔ 归还双联对照卡 */}
          <div className={styles.plan}>
            <div className={styles.planItem}>
              <span className={styles.label}>{t("计划{action}", { action: t(pickupLabel ?? "领取") })}</span>
              <strong className={styles.date} data-copilot-field="startAt" data-copilot-label={t("计划{action}", { action: t(pickupLabel ?? "领取") })}>
                {date(order.startAt)}
              </strong>
              {!sameLocation && (
                <>
                  <span className={styles.location}>{order.fulfillmentLocationSnapshot.name}</span>
                  <span className={styles.secondary}>{order.fulfillmentLocationSnapshot.operator.name}</span>
                </>
              )}
              {order.actualRentalStartAt && (
                <span className={styles.secondary}>{t("实际签收")} · {date(order.actualRentalStartAt)}</span>
              )}
            </div>

            <div className={styles.planConnector} aria-hidden="true">
              {durationText ? <span className={styles.planDuration}>{durationText}</span> : null}
              <ArrowRight size={14} />
            </div>

            <div className={styles.planItem}>
              <span className={styles.label}>{t("当前应还时间")}</span>
              <strong className={styles.date} data-copilot-field="endAt" data-copilot-label={t("当前应还时间")}>
                {date(end)}
              </strong>
              {!sameLocation && (
                <>
                  <span className={styles.location}>{order.returnLocationSnapshot.name}</span>
                  <span className={styles.secondary}>{order.returnLocationSnapshot.operator.name}</span>
                </>
              )}
              {end !== order.endAt && (
                <span className={styles.secondary}>{t("原约定归还")} · {date(order.endAt)}</span>
              )}
            </div>
          </div>

          {(sameLocation || deliveryAddress) && (
            <div className={styles.metaStrips}>
              {sameLocation && (
                <div className={styles.address}>
                  <span className={styles.addressIcon} aria-hidden="true"><MapPin /></span>
                  <span className={styles.label}>{t("取还地点")}</span>
                  <span>{pickup.name}</span>
                  <span className={styles.secondary}>· {pickup.operator.name}</span>
                </div>
              )}
              {deliveryAddress && (
                <div className={styles.address}>
                  <span className={styles.addressIcon} aria-hidden="true"><Truck /></span>
                  <span className={styles.label}>{t("收货地址")}</span>
                  <div>{deliveryAddress}</div>
                </div>
              )}
            </div>
          )}
        </div>

        <aside className={styles.balance} aria-label={t("租金与费用摘要")}>
          <div className={styles.balanceTop}>
            <span className={styles.label}>{t("当前待收")}</span>
            {fundingState === "ready" && funding?.balanceBasis === "simulated" && (
              <span className={styles.simBadge}>{t("模拟资金")}</span>
            )}
          </div>
          <span data-copilot-field="due" data-copilot-label={t("当前待收")}>
            <OrderMoney value={fundingState === "ready" ? funding?.rental.due : undefined} currency={order.currency} prominent />
          </span>
          {fundingState === "ready" && knownMoney(funding?.rental.pendingExtensionAmount) && funding!.rental.pendingExtensionAmount > 0 && (
            <span className={styles.secondary}>
              {t("含续租待补")} · <OrderMoney value={funding!.rental.pendingExtensionAmount} currency={order.currency} />
            </span>
          )}
          {fundingState === "ready" ? (
            <dl className={styles.balanceFacts}>
              <div><dt>{t("当前应收")}</dt><dd><OrderMoney value={funding?.rental.payable} currency={order.currency} /></dd></div>
              <div><dt>{t("现金实收")}</dt><dd><OrderMoney value={funding?.rental.collected} currency={order.currency} /></dd></div>
              <div><dt>{t("企业回款已核销")}</dt><dd><OrderMoney value={funding?.rental.corporatePaid} currency={order.currency} /></dd></div>
              {knownMoney(funding?.rental.balance) && funding!.rental.balance < 0 && (
                <div><dt>{t("待退款")}</dt><dd><OrderMoney value={Math.abs(funding!.rental.balance)} currency={order.currency} /></dd></div>
              )}
            </dl>
          ) : (
            <p className={styles.note}>
              {t(fundingState === "restricted" ? "当前账号无资金查看权限" : fundingState === "error" ? "资金读取失败，请在费用与资金中重试" : "正在读取资金摘要")}
            </p>
          )}
          {fundingState !== "ready" && (
            <span className={styles.secondary}>
              {t("订单应付")} · <OrderMoney value={order.finalPayableAmount ?? order.payableAmount} currency={order.currency} />
            </span>
          )}
        </aside>
      </div>
    </section>
  );
}
