/** 原数量接收来源浏览；每页独立复验当前范围，分页不暗示已取得全部历史或真实批次余额。 */
import { useLayoutEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { corePageKey, resolveCorePageLocation } from "@rental-os/core-contracts";
import { QueryState, useCorePageHost } from "@rental-os/platform-admin/core";
import { useLocale } from "@rental-os/platform-admin/locale";
import { ActionButton, Alert, Button, DataTableText, ListSection, RecordDetailStack, Table } from "@rental-os/platform-admin/ui";
import type { RentalStockReceivingSource } from "@rental-os/rental-core";
import { useRentalCatalogPageContext } from "./page-context";
import { RENTAL_CATALOG_PAGES } from "./pages";

export function StockReceivingSourcesPanel() {
  const { api, scopeKey, currentScopeKey } = useRentalCatalogPageContext(), host = useCorePageHost(), { t, locale } = useLocale();
  const active = useRef(false), live = useRef({ host, scopeKey }); live.current = { host, scopeKey };
  useLayoutEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const canRead = () => Boolean(scopeKey && currentScopeKey() === scopeKey && live.current.scopeKey === scopeKey
    && (live.current.host.canAccess("rental", [{ resource: "asset", action: "view" }])
      || live.current.host.canAccess("rental", [{ resource: "asset", action: "manage" }])));
  const assertRead = () => { if (!active.current || !canRead()) throw new DOMException(t("入库来源页面已失效"), "AbortError"); };
  const [cursors, setCursors] = useState<Array<string | undefined>>([undefined]), cursor = cursors.at(-1);
  const query = useQuery({ queryKey: ["rental-core", "stock-receiving-sources", scopeKey, cursor], enabled: canRead(), retry: false,
    queryFn: async ({ signal }) => { assertRead(); const value = await api.stockReceivingSources({ cursor }, { signal }); assertRead();
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");
      if (value.granularity !== "item_group_location" || value.filters.itemGroupId !== null || value.filters.locationId !== null
        || value.rows.some(row => row.sourceType !== "stock_receive")) throw new Error(t("入库来源响应与当前筛选不一致"));
      return value; } });
  const data = canRead() && !query.isError ? query.data : undefined, snapshot = useRef(data);
  snapshot.current = query.isFetching ? undefined : data;
  const format = (value: string) => data ? new Intl.DateTimeFormat(locale,
    { timeZone: data.timeZone, dateStyle: "medium", timeStyle: "short" }).format(new Date(value)) : "—";
  const refresh = async () => { assertRead(); await query.refetch({ throwOnError: true }); assertRead(); };
  if (!canRead()) return <Alert type="info" title={t("入库来源读取受限")} />;
  return <RecordDetailStack>
    <p className="muted">{t("这里只列实际入库流水。数量按型号和原地点记录；手工批次标签不能证明批次余额，单据编号尚未确认采购、成本或付款。")}</p>
    <QueryState loading={query.isLoading} error={query.error} onRetry={refresh}>
      {data && <ListSection title={t("原始入库来源")} extra={<ActionButton label={t("刷新本页")} pending={query.isFetching} onAction={refresh} />}>
        <p className="muted">{t("记录截止")}：{format(data.recordedThrough)} · {data.timeZone}</p>
        <Table<RentalStockReceivingSource> rowKey="entryId" dataSource={data.rows} pagination={false} refreshing={query.isFetching}
          locale={{ emptyText: t("当前范围内没有原始入库来源，不能据此推定取得成本为零。") }} columns={[
            { title: t("原记录时间"), render: (_value, row) => <time dateTime={row.recordedAt}>{format(row.recordedAt)}</time> },
            { title: t("型号（当前名称）"), render: (_value, row) => <DataTableText primary={row.currentItemGroupName} secondary={row.itemGroupId} /> },
            { title: t("入库地点（当前名称）"), render: (_value, row) => <DataTableText primary={row.currentLocationName} secondary={row.locationId} /> },
            { title: t("实收数量"), dataIndex: "receivedQuantity", align: "right" },
            { title: t("在手前后数量"), render: (_value, row) => `${row.onHandBefore} → ${row.onHandAfter}` },
            { title: t("手工批次标签"), render: (_value, row) => row.batchLabel ?? "—" },
            { title: t("原单据编号"), render: (_value, row) => row.sourceDocumentNo ?? t("待核实") },
            { title: t("原来源引用"), render: (_value, row) => <DataTableText primary={row.entryId} secondary={row.operationId} /> },
            { title: t("操作"), render: (_value, row) => host.canAccess("rental", RENTAL_CATALOG_PAGES.acquisitions.permissions)
              && <Button disabled={query.isFetching} onClick={() => {
                assertRead(); if (!snapshot.current?.rows.includes(row)) return;
                const target = { coreId: "rental", pageId: RENTAL_CATALOG_PAGES.acquisitions.id }, page = live.current.host.pages.get(corePageKey(target.coreId, target.pageId));
                if (!page || !live.current.host.canAccess(target.coreId, page.definition.permissions)) return;
                live.current.host.navigate(`${resolveCorePageLocation(live.current.host.pages, target)}?${new URLSearchParams({ sourceType: row.sourceType, sourceId: row.entryId })}`);
              }}>{t("查看关联取得凭证")}</Button> }
          ]} />
      </ListSection>}
    </QueryState>
    <div role="group" aria-label={t("入库来源分页")}>
      <Button disabled={cursors.length === 1 || query.isFetching} onClick={() => { assertRead(); setCursors([undefined]); }}>{t("返回最新记录")}</Button>
      <Button disabled={cursors.length === 1 || query.isFetching} onClick={() => { assertRead(); setCursors(values => values.slice(0, -1)); }}>{t("上一页")}</Button>
      <Button disabled={!data?.nextCursor || query.isFetching} onClick={() => { assertRead();
        if (data?.nextCursor && snapshot.current === data) setCursors(values => [...values, data.nextCursor!]); }}>{t("下一页")}</Button>
    </div>
    {data?.nextCursor && <p className="muted">{t("还有更早的原始入库记录，请继续翻页。")}</p>}
  </RecordDetailStack>;
}
