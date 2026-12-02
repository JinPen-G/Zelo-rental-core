/** 经营档案内的原订单追溯；所有金额及实物动作仍回原订单。 */
import { useLayoutEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { corePageKey, resolveCorePageLocation } from "@rental-os/core-contracts";
import { QueryState, useCorePageHost } from "@rental-os/platform-admin/core";
import { useLocale } from "@rental-os/platform-admin/locale";
import { ActionButton, Alert, Button, Drawer, ListSection, RecordDetailStack, RecordFacts, Table } from "@rental-os/platform-admin/ui";
import type { RentalAssetRentalLineageOrder } from "@rental-os/rental-core";
import { rentalOrderLocation } from "../orders/pages";
import type { RentalCatalogPageContext } from "./page-context";
const statuses: Record<string, string> = { pre_assigned: "预分配", locked: "已锁定", allocated: "历史已配货", picked_up: "已领取",
  consumed: "已消耗", returned: "已归还", released: "已释放" };
const actions: Record<string, string> = { preassign: "预分配", lock: "锁定分配", unlock: "解锁分配", release: "释放分配", reassign: "重新分配",
  exception: "分配异常", exception_resolved: "分配异常解除", order_change_partial_cancel: "订单部分取消" };
const pickupBases: Record<string, string> = { direct_handover: "原直接交付", inspection: "原领取检查交付",
  carrier_signature: "原承运签收", exchange: "原换货交付" };
const possessionLabels = { missing: "待核实", conflict: "原持有记录冲突", open: "实际持有尚未结束", closed: "已核对实际持有区间" } as const;
export function AssetRentalLineagePanel(context: RentalCatalogPageContext & { assetId: string; timeZone: string }) {
  const { api, assetId, scopeKey, currentScopeKey, timeZone } = context, host = useCorePageHost(), { t, locale } = useLocale();
  const active = useRef(false), live = useRef({ host, assetId, scopeKey }); live.current = { host, assetId, scopeKey };
  useLayoutEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const canRead = () => Boolean(scopeKey && currentScopeKey() === scopeKey && live.current.assetId === assetId && live.current.scopeKey === scopeKey
    && live.current.host.canAccess("rental", [{ resource: "order", action: "view" }])
    && ["view", "manage"].some(action => live.current.host.canAccess("rental", [{ resource: "asset.profile", action }]))
    && ["view", "manage"].some(action => live.current.host.canAccess("rental", [{ resource: "asset", action }])));
  const assertRead = () => { if (!active.current || !canRead()) throw new DOMException(t("资产租赁追溯页面已失效"), "AbortError"); };
  const [pages, setPages] = useState<Array<string | undefined>>([undefined]), after = pages.at(-1);
  const [selected, setSelected] = useState<RentalAssetRentalLineageOrder>();
  const query = useQuery({ queryKey: ["rental-core", "asset-detail", scopeKey, assetId, "rental-lineage", after ?? ""], enabled: canRead(), retry: false,
    queryFn: async ({ signal }) => { assertRead(); const value = await api.assetRentalLineage(assetId, after ? { after } : {}, { signal }); assertRead();
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");
      if (value.assetId !== assetId || value.after !== (after ?? null)) throw new Error(t("资产租赁追溯与当前范围不一致"));
      return value; } });
  const data = canRead() && !query.isError ? query.data : undefined, snapshot = useRef(data); snapshot.current = query.isFetching ? undefined : data;
  const detail = selected && data?.orders.includes(selected) && snapshot.current === data ? selected : undefined;
  const format = (value: string | null) => value ? new Intl.DateTimeFormat(locale, { timeZone, dateStyle: "medium", timeStyle: "short" }).format(new Date(value)) : t("待核实");
  const refresh = async () => { assertRead(); setSelected(undefined); await query.refetch({ throwOnError: true }); assertRead(); };
  const original = (row: RentalAssetRentalLineageOrder) => {
    assertRead(); if (snapshot.current !== data || !data?.orders.includes(row)) return;
    const target = rentalOrderLocation(row.orderId), page = live.current.host.pages.get(corePageKey(target.coreId, target.pageId));
    if (!page || !live.current.host.canAccess(target.coreId, page.definition.permissions)) return;
    live.current.host.navigate(resolveCorePageLocation(live.current.host.pages, target));
  };
  if (!canRead()) return <Alert type="info" title={t("租赁追溯需要经营档案、资产和订单读取权限")} />;
  return <ListSection title={t("原分配与交接追溯")} extra={<ActionButton label={t("刷新本页")} pending={query.isFetching} onAction={refresh} />}>
    <p className="muted">{t("领取与归还时间沿原交付收据展示，登记时间单独保留。历史缺失不以计划、配货或检查时间补齐；这里的交接依据尚不等于已确认计租区间或收益。")}</p>
    <p className="muted">{t("按原订单标识分页。分页期间新增或变更的历史，可返回首页刷新重读。")}</p>
    <QueryState loading={query.isLoading} error={query.error} onRetry={refresh}>
      {data && <><Table<RentalAssetRentalLineageOrder> rowKey="orderId" dataSource={data.orders} pagination={false} scroll={{ x: 620 }}
        locale={{ emptyText: t("当前范围内没有可追溯的原订单；不能据此认定从未出租。") }} columns={[
          { title: t("订单编号"), dataIndex: "orderNo" },
          { title: t("约定租期"), render: (_value, row) => <>{format(row.plannedStartAt)} — {format(row.plannedEndAt)}</> },
          { title: t("原分配项"), render: (_value, row) => row.allocations.length },
          { title: t("操作"), render: (_value, row) => <Button disabled={query.isFetching} onClick={() => {
            assertRead(); if (snapshot.current === data && data.orders.includes(row)) setSelected(row);
          }}>{t("查看追溯依据")}</Button> }
        ]} /><nav aria-label={t("租赁追溯分页")}><Button disabled={pages.length < 2 || query.isFetching} onClick={() => {
          assertRead(); if (snapshot.current !== data) return; setSelected(undefined); setPages(previous => previous.slice(0, -1));
        }}>{t("上一页")}</Button><Button disabled={!data.nextAfter || query.isFetching} onClick={() => {
          assertRead(); if (snapshot.current !== data || !data.nextAfter) return; setSelected(undefined); setPages(previous => [...previous, data.nextAfter!]);
        }}>{t("下一页")}</Button></nav></>}
    </QueryState>
    <Drawer open={Boolean(detail)} onClose={() => setSelected(undefined)} title={detail?.orderNo}>
      {detail && <RecordDetailStack><Button onClick={() => original(detail)}>{t("查看原订单")}</Button>
        {detail.carrierRentalStartAt && <p>{t("订单级承运签收起租时间")}：{format(detail.carrierRentalStartAt)}</p>}
        <ListSection title={t("原分配项")}>{detail.allocations.map(row => <RecordFacts key={row.id} items={[
          { key: "id", label: t("原分配号"), value: row.id }, { key: "line", label: t("原订单行"), value: row.orderLineId },
          { key: "number", label: t("分配时资产编号"), value: row.assetNo ?? t("待核实") },
          { key: "status", label: t("分配状态"), value: t(statuses[row.status] ?? row.status) },
          { key: "current", label: t("分配来源"), value: t(row.current ? "原订单当前保留项" : "仅原分配履历保留") },
          { key: "assigned", label: t("原分配登记时间"), value: format(row.assignedAt) },
          { key: "pickup", label: t("原实际领取时间"), value: format(row.pickupReceipt?.pickedUpAt ?? null) },
          { key: "pickup-recorded", label: t("领取依据登记时间"), value: format(row.pickupReceipt?.recordedAt ?? null) },
          { key: "pickup-basis", label: t("领取时间依据"), value: row.pickupReceipt ? t(pickupBases[row.pickupReceipt.basis]) : t("待核实") },
          { key: "pickup-batch", label: t("原领取批次号"), value: row.pickupReceipt?.batchId ?? t("待核实") },
          { key: "exchange", label: t("原换货引用"), value: row.exchangeId ?? "—" },
          { key: "returned", label: t("原归还实收时间"), value: format(row.returnReceipt?.returnedAt ?? null) },
          { key: "batch", label: t("原归还批次号"), value: row.returnReceipt?.batchId ?? t("待核实") },
          { key: "possession", label: t("客户实际持有"), value: row.possession?.status === "closed"
            ? <>{format(row.possession.startAt)} — {format(row.possession.endAt)}</>
            : t(possessionLabels[row.possession?.status ?? "missing"]) },
          ...(row.possession?.endSource?.kind === "carrier_handoff" ? [
            { key: "possession-end", label: t("持有终点依据"), value: t("已核验的客户交寄") }
          ] : [])
        ]} />)}</ListSection>
        <ListSection title={t("原分配变更")}><Table rowKey="id" dataSource={detail.changes} pagination={{ pageSize: 10 }} scroll={{ x: 480 }} columns={[
          { title: t("原事件号"), dataIndex: "id" },
          { title: t("原记录时间"), render: (_value, row) => format(row.at) }, { title: t("原动作"), render: (_value, row) => t(actions[row.action] ?? "其他原分配动作") },
          { title: t("变更前"), render: (_value, row) => row.before.map(item => `${item.allocationId}: ${t(statuses[item.status] ?? item.status)}`).join("; ") || "—" },
          { title: t("变更后"), render: (_value, row) => row.after.map(item => `${item.allocationId}: ${t(statuses[item.status] ?? item.status)}`).join("; ") || "—" }
        ]} /></ListSection>
        <ListSection title={t("明确绑定的原检查")}><Table rowKey="id" dataSource={detail.inspections} pagination={{ pageSize: 10 }} scroll={{ x: 420 }} columns={[
          { title: t("原检查号"), dataIndex: "id" }, { title: t("阶段"), render: (_value, row) => t(row.stage === "pickup" ? "领取检查" : "归还检查") },
          { title: t("检查登记时间"), render: (_value, row) => format(row.recordedAt) }, { title: t("修订"), dataIndex: "revision" }
        ]} />{detail.unboundInspectionCount > 0 && <Alert type="info" title={t("另有原检查未明确绑定本资产，未用于本资产交接认定。")} />}</ListSection>
      </RecordDetailStack>}
    </Drawer>
  </ListSection>;
}
