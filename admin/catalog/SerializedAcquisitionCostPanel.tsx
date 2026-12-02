import { useQuery } from "@tanstack/react-query";
import { QueryState } from "@rental-os/platform-admin/core";
import { useLocale } from "@rental-os/platform-admin/locale";
import { ListSection, RecordFacts } from "@rental-os/platform-admin/ui";
import type { RentalCatalogApi } from "./client";

const notices = {
  registration_missing: "未找到原单件登记事件，历史来源待核。",
  registration_conflict: "原单件登记来源冲突，请先核对历史记录。",
  unlinked: "原登记尚未关联取得凭证。",
  pending: "接收已关联，取得成本尚未确认。"
};
export function SerializedAcquisitionCostPanel({ api, scopeKey, assetId, registrationId, assertCurrent, formatTime }: {
  api: RentalCatalogApi; scopeKey: string; assetId: string; registrationId: string; assertCurrent(): void; formatTime(value: string): string;
}) {
  const { t, locale } = useLocale();
  const query = useQuery({ queryKey: ["rental-core","asset-detail",scopeKey,assetId,"acquisition-cost",registrationId], retry:false,
    staleTime:0, refetchOnMount:"always", queryFn: async ({signal}) => {
      assertCurrent(); const value = await api.serializedAcquisitionCost(assetId, {signal}); assertCurrent();
      if (signal.aborted || value.assetId !== assetId) throw new DOMException("Aborted","AbortError");
      if ("registrationId" in value && value.registrationId !== registrationId) throw new Error(t("单件已确认成本与原登记不一致"));
      return value;
    } });
  const value = query.isFetching || query.isError ? undefined : query.data;
  const money = (amount: number, currency: string) => new Intl.NumberFormat(locale, {style:"currency",currency,minimumFractionDigits:2,maximumFractionDigits:2}).format(amount);
  return <ListSection title={t("单件取得成本")}><QueryState loading={query.isLoading || query.isFetching} error={query.error} onRetry={() => query.refetch({throwOnError:true})}>
    {value && (value.status === "confirmed" ? <RecordFacts items={[
      {key:"total",label:t("实收份额金额"),value:money(value.amount,value.currency)},
      {key:"capital",label:t("资本化成本"),value:money(value.capital,value.currency)},
      {key:"expense",label:t("日常费用"),value:money(value.expense,value.currency)},
      {key:"source",label:t("原凭证与修订"),value:value.acquisitionId + " / " + value.acquisitionRevision},
      {key:"claim",label:t("接收关联标识"),value:value.claimId},
      {key:"revision",label:t("已确认成本修订"),value:value.costRevision},
      {key:"time",label:t("实际登记时间"),value:formatTime(value.recordedAt)}
    ]}/> : <p>{t(notices[value.status])}</p>)}
  </QueryState></ListSection>;
}
