import type { ReactNode } from "react";
import type { RentalFundingBalance, RentalFundingEvent, RentalFundingInstrument, RentalFundingAction, RentalOrder, RentalOfflinePaymentMethod } from "@rental-os/rental-core";
import { useLocale } from "@rental-os/platform-admin/locale";
import { Alert, Button, ListSection, Table } from "@rental-os/platform-admin/ui";
import { OrderMoney } from "./OrderDetailSummary";
import { newestFundingEvents } from "./orderDetailPresentation";
import styles from "./OrderDetail.module.css";

const instruments: Record<RentalFundingInstrument, string> = { rental: "租金与费用", deposit: "押金", preauthorization: "预授权" };
const actionLabels: Record<RentalFundingAction, string> = { initiate: "发起", append: "追加", capture: "抵扣", refund: "退款", release: "释放", fail: "记录失败" };
const methods: Record<RentalOfflinePaymentMethod, string> = { offline_cash: "线下现金", offline_transfer: "线下转账" };

/** 三本独立服务端资金账本（租金与费用 / 押金 / 预授权）：每本账以独立卡片呈现，不重算应收或余额。 */
export function OrderFundingPanel({ order, funding, loading, error, refresh, depositRequirement, preauthorizationRequirement, actions }: {
  order: RentalOrder; funding?: RentalFundingBalance; loading: boolean; error: boolean; refresh: () => unknown;
  depositRequirement: number; preauthorizationRequirement: number; actions: Partial<Record<RentalFundingInstrument, ReactNode>>;
}) {
  const { t } = useLocale();
  if (error) return <Alert type="error" showIcon title={t("资金读取失败")} description={<Button onClick={() => void refresh()}>{t("重新读取资金")}</Button>} />;
  if (!funding) return <p className={styles.note} role="status">{t(loading ? "正在读取资金摘要" : "资金摘要暂不可用")}</p>;
  const accounts: Array<{
    key: RentalFundingInstrument;
    name: string;
    target: string;
    amount: number;
    values: Array<[string, number | undefined, boolean?]>;
  }> = [
    {
      key: "rental",
      name: "租金与费用",
      target: "当前应收",
      amount: funding.rental.payable,
      values: [
        ["当前待收", funding.rental.due, true],
        ["现金实收", funding.rental.collected],
        ["企业回款已核销", funding.rental.corporatePaid],
        ["保证金抵扣", funding.rental.securityCaptured],
        ["累计退款", funding.rental.refunded],
        ...(funding.rental.balance < 0 ? [["待退款", Math.abs(funding.rental.balance), true] as [string, number, boolean]] : []),
        ...(funding.rental.pendingExtensionAmount !== 0 ? [["续租待补", funding.rental.pendingExtensionAmount] as [string, number]] : []),
      ],
    },
    {
      key: "deposit",
      name: "押金",
      target: "应收押金",
      amount: depositRequirement,
      values: [
        ["押金余额", funding.deposit.balance, true],
        ["已收押金", funding.deposit.collected],
        ["已抵扣", funding.deposit.captured],
        ["已退押金", funding.deposit.refunded],
        ...(funding.deposit.pendingExtensionAmount !== 0 ? [["续租待补", funding.deposit.pendingExtensionAmount] as [string, number]] : []),
      ],
    },
    {
      key: "preauthorization",
      name: "预授权",
      target: "应冻结额度",
      amount: preauthorizationRequirement,
      values: [
        ["冻结余额", funding.preauthorization.balance, true],
        ["累计冻结", funding.preauthorization.frozen],
        ["已转扣", funding.preauthorization.captured],
        ["已释放", funding.preauthorization.released],
        ...(funding.preauthorization.pendingExtensionAmount !== 0 ? [["续租待补", funding.preauthorization.pendingExtensionAmount] as [string, number]] : []),
      ],
    },
  ];
  return (
    <div className={styles.stack}>
      <Alert
        type={funding.balanceBasis === "simulated" ? "warning" : "info"}
        showIcon
        title={t(funding.balanceBasis === "simulated" ? "以下余额及操作仅用于演练，不代表真实收款、冻结或退款。" : "余额只计实际资金；模拟历史不冲抵实款。实际收退款仍须走原支付或线下确认流程。")}
      />
      <section className={styles.ledgerGrid} aria-label={t("资金账户")}>
        {accounts.map(account => (
          <section key={account.key} className={styles.ledgerCard} aria-label={t(account.name)}>
            <header className={styles.ledgerHeader}>
              <h3 className={styles.accountName}>{t(account.name)}</h3>
              <span className={styles.ledgerTarget}>
                {t(account.target)}
                <strong><OrderMoney value={account.amount} currency={order.currency} /></strong>
              </span>
            </header>
            <dl className={styles.ledgerFacts}>
              {account.values.map(([label, value, emphasis]) => (
                <div key={String(label)} data-emphasis={emphasis ? "true" : undefined}>
                  <dt>{t(String(label))}</dt>
                  <dd><OrderMoney value={value} currency={order.currency} /></dd>
                </div>
              ))}
            </dl>
            {actions[account.key] && <div className={styles.accountActions}>{actions[account.key]}</div>}
          </section>
        ))}
      </section>
      <div className={styles.panelCard}>
        <div className={styles.panelBody}>
          <ListSection title={t("资金流水")}>
            <Table<RentalFundingEvent>
              rowKey="id"
              size="small"
              loading={loading}
              onRefresh={refresh}
              dataSource={newestFundingEvents(funding.events)}
              columns={[
                { title: t("发生时间"), dataIndex: "at", render: value => value && Number.isFinite(Date.parse(String(value))) ? new Date(String(value)).toLocaleString() : "—" },
                { title: t("账户"), dataIndex: "instrument", render: value => t(instruments[value as RentalFundingInstrument]) },
                { title: t("动作"), dataIndex: "action", render: (value, row) => t(row.instrument === "preauthorization" && value === "initiate" ? "冻结" : row.instrument === "preauthorization" && value === "capture" ? "转扣" : row.instrument === "deposit" && value === "initiate" ? "收取" : actionLabels[value as RentalFundingAction]) },
                { title: t("方式"), dataIndex: "paymentMethod", render: value => value ? t(methods[value as RentalOfflinePaymentMethod]) : "—" },
                { title: t("金额"), dataIndex: "amount", align: "right", render: value => <OrderMoney value={value} currency={order.currency} /> },
                { title: t("事件后余额"), dataIndex: "balanceAfter", align: "right", render: value => <OrderMoney value={value} currency={order.currency} /> },
                { title: t("原因"), dataIndex: "reason" },
                { title: t("来源"), dataIndex: "provider", render: value => t(({ mock: "模拟", offline: "线下确认", alipay: "支付宝", wechat_pay: "微信支付", stripe: "Stripe" } as Record<string, string>)[String(value)] ?? "待核对") },
                { title: t("状态"), render: (_, row) => row.action === "fail" ? <span>{t("失败")} · {row.failureCode ?? "—"}</span> : t(row.provider === "mock" ? "模拟记录" : "已记录") },
              ]}
            />
            <p className={styles.note}>{t("按发生时间倒序；押金和预授权仅在抵扣或转扣后计入已付。")}</p>
          </ListSection>
        </div>
      </div>
    </div>
  );
}
