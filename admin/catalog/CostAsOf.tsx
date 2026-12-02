import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { QueryState } from "@rental-os/platform-admin/core";
import { useLocale } from "@rental-os/platform-admin/locale";
import { DatePicker, Form, ListSection } from "@rental-os/platform-admin/ui";
import { businessDateBinding, businessInstantValid } from "../business-date";

export function CostAsOf<T extends { id: string; status: string; recordedAt: string }>({ queryKey, id, timeZone, read, render }: {
  queryKey: readonly unknown[]; id: string; timeZone: string;
  read(at: string, signal: AbortSignal): Promise<{ knownAt: string; record: T | null }>; render(record: T): ReactNode;
}) {
  const { t } = useLocale(), [at, setAt] = useState<string>();
  const valid = Boolean(at && businessInstantValid(at) && Date.parse(at) <= Date.now());
  const history = useQuery({ queryKey: [...queryKey, "confirmed-at", at], enabled: valid, retry: false, staleTime: 0, refetchOnMount: "always",
    queryFn: async ({ signal }) => {
      const result = await read(at!, signal);
      if (signal.aborted || result.knownAt !== new Date(at!).toISOString() ||
        result.record && (result.record.id !== id || result.record.status !== "confirmed" || Date.parse(result.record.recordedAt) > Date.parse(at!)))
        throw new Error(t("历史成本结果与所选时点不符"));
      return result;
    } });
  const binding = businessDateBinding(timeZone, at);
  return <ListSection title={t("当时已确认的成本")}>
    <Form.Item label={t("截至时点") + " (" + timeZone + ")"} validateStatus={at && !valid ? "error" : undefined}
      help={at && !valid ? t("请选择已发生且含时区的核算时点") : undefined}>
      <DatePicker aria-label={t("截至时点")} {...binding.getValueProps(at)} onChange={value => setAt(binding.getValueFromEvent(value))}
        needConfirm showTime={{ format: "HH:mm:ss" }} format="YYYY-MM-DD HH:mm:ss" showNow={false} />
    </Form.Item>
    {valid && <QueryState loading={history.isLoading || history.isFetching} error={history.error} onRetry={() => history.refetch({ throwOnError: true })}>
      {!history.isFetching && !history.isError && history.data && (history.data.record ? render(history.data.record) : <p>{t("该时点尚无已确认成本")}</p>)}
    </QueryState>}
  </ListSection>;
}
