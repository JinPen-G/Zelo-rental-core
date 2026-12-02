import { useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { QueryState } from "@rental-os/platform-admin/core";
import { useLocale } from "@rental-os/platform-admin/locale";
import { Button, Table } from "@rental-os/platform-admin/ui";
import type { AssetAcquisition } from "@rental-os/rental-core";
import type { RentalCatalogApi } from "./client";

interface Props {
  record: AssetAcquisition;
  scopeKey: string;
  api: RentalCatalogApi;
  assertCurrent(): void;
  formatTime(value: string): string;
  openCost(claimId: string, amount: number | null): void;
}

export function AcquisitionCostBasisPanel({ record, scopeKey, api, assertCurrent, formatTime, openCost }: Props) {
  const { t, locale } = useLocale();
  const query = useQuery({
    queryKey: ["rental-core", "acquisition-cost-basis", scopeKey, record.id, record.revision],
    retry: false,
    staleTime: 0,
    refetchOnMount: "always",
    queryFn: async ({ signal }) => {
      assertCurrent();
      const result = await api.acquisitionCostBasis(record.id, record.revision, { signal });
      assertCurrent();
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");
      if (result.acquisitionId !== record.id || result.revision !== record.revision || result.currency !== record.fields.currency)
        throw new Error(t("取得成本依据与当前修订不一致"));
      return result;
    }
  });
  const format = new Intl.NumberFormat(locale, { style: "currency", currency: record.fields.currency,
    minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const amount = (value: number | null) => value === null ? t("待核实") : format.format(value);
  const basis = query.isFetching || query.isError ? undefined : query.data;

  const snapshot = useRef(basis); snapshot.current = basis;
  return <QueryState loading={query.isFetching || query.isLoading} error={query.error} onRetry={() => query.refetch({ throwOnError: true })}>
    {basis && <Table rowKey="lineId" dataSource={basis.lines} pagination={false} scroll={{ x: 700 }} columns={[
      { title: t("凭证行"), render: (_v, line) => record.linesContext.find(item => item.lineId === line.lineId)?.itemGroupName ?? line.itemGroupId },
      { title: t("计量单位"), render: (_v, line) => line.unit ?? t("历史单位待核") },
      { title: t("已关联数量"), dataIndex: "receivedQuantity" },
      { title: t("待收数量"), dataIndex: "outstandingQuantity" },
      { title: t("实收份额金额"), render: (_v, line) => amount(line.receivedAmount) },
      { title: t("待收份额金额"), render: (_v, line) => amount(line.outstandingAmount) }
    ]} expandable={{ rowExpandable: line => line.shares.length > 0, expandedRowRender: line =>
      <Table rowKey="claimId" dataSource={line.shares} pagination={{ pageSize: 10 }} scroll={{ x: 580 }} columns={[
        { title: t("原来源标识"), dataIndex: "receiptId" },
        { title: t("接收关联标识"), dataIndex: "claimId" },
        { title: t("原接收时间"), render: (_v, share) => formatTime(share.receivedAt) },
        { title: t("关联数量"), dataIndex: "quantity" },
        { title: t("实收份额金额"), render: (_v, share) => amount(share.amount) },
        { title: t("操作"), render: (_v, share) => <Button onClick={() => { assertCurrent();
          if (snapshot.current === basis && line.shares.includes(share)) openCost(share.claimId, share.amount);
        }}>{t("实收取得成本")}</Button> }
      ]}/>
    }}/>}
  </QueryState>;
}
