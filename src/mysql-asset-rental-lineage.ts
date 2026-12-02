/** 由经营档案仓储在同一 RepeatableRead 和原资产/订单范围内调用；不加载客户、金额或检查正文。 */
import { ServiceUnavailableException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { sqltag as sql } from "@prisma/client/runtime/library";
import { z } from "zod";
import type { RentalCoreFactTransaction } from "./core-fact-storage";
import { assetProfileId } from "./asset-operating-profile";
import { allocationPickupReceiptSchema } from "./allocation-pickup-evidence";
import { assetPossession } from "./asset-possession";
import { ASSET_LINEAGE_PAGE_SIZE, type RentalAssetRentalLineageAllocation, type RentalAssetRentalLineageOrder,
  type RentalAssetRentalLineageQuery, type RentalAssetRentalLineageView } from "./asset-rental-lineage";

const instant = z.string().datetime({ offset: true });
const status = z.enum(["pre_assigned", "locked", "allocated", "picked_up", "consumed", "returned", "released"]);
const receipt = z.object({ batchId: z.string().min(1).max(191), returnedAt: instant,
  sourceAllocationId: assetProfileId, orderLineId: assetProfileId, quantity: z.literal(1) });
const allocation = z.object({ id: assetProfileId, orderId: assetProfileId, orderLineId: assetProfileId,
  assetId: assetProfileId.nullish(), itemGroupId: assetProfileId.nullish(), assetNo: z.string().max(191).nullish(),
  quantity: z.number().int().positive(), status,
  metadata: z.object({ assignedAt: instant.optional(), exchangeId: assetProfileId.optional(),
    pickupReceipt: allocationPickupReceiptSchema.optional(), returnReceipt: receipt.optional() }).nullish() });
const history = z.object({ history: z.array(z.object({ id: assetProfileId, at: instant, action: z.string().min(1).max(100),
  before: z.array(z.unknown()).max(200), after: z.array(z.unknown()).max(200) })).max(500) });
const inspectionMeta = z.object({ exchangeId: assetProfileId.optional(),
  pickupItems: z.array(z.object({ allocationId: assetProfileId, itemGroupId: assetProfileId,
    assetId: assetProfileId.optional(), quantity: z.number().int().positive() })).max(200).optional(),
  returnedItems: z.array(z.object({ allocationId: assetProfileId, quantity: z.number().int().positive() })).max(200).optional() });
const invalid = () => new ServiceUnavailableException("资产原分配或交接来源不完整、冲突或超过读取上限，请核对原订单");
const decode = (value: unknown) => { try { return typeof value === "string" ? JSON.parse(value) : value; } catch { throw invalid(); } };
const iso = (value: Date) => { if (!(value instanceof Date) || !Number.isFinite(value.getTime())) throw invalid(); return value.toISOString(); };
const carrierEventType = z.enum(["customer_signed", "customer_handoff"]);
const carrierProof = z.array(assetProfileId).min(1).max(50);

export async function readAssetRentalLineage(tx: RentalCoreFactTransaction, tenantId: string, workspaceId: string, assetId: string,
  query: RentalAssetRentalLineageQuery, visibility: Prisma.RentalOrderWhereInput): Promise<RentalAssetRentalLineageView> {
  // MySQL JSON_EXTRACT wildcard returns the original asset-id array. Prisma's
  // array_contains checks that array, not free-text JSON_SEARCH/asset-number matches.
  const parents = await tx.rentalOrder.findMany({ where: { tenantId, workspaceId, AND: [visibility,
    ...(query.after ? [{ id: { gt: query.after } }] : []), { OR: [
      { allocations: { some: { assetId } } },
      { assignment: { path: "$.history[*].before[*].assetId", array_contains: assetId } },
      { assignment: { path: "$.history[*].after[*].assetId", array_contains: assetId } }
    ] }] }, orderBy: { id: "asc" }, take: ASSET_LINEAGE_PAGE_SIZE + 1,
    select: { id: true, tenantId: true, workspaceId: true, orderNo: true, startAt: true, endAt: true,
      effectiveEndAt: true, actualRentalStartAt: true, fulfillmentMode: true } });
  if (parents.length > ASSET_LINEAGE_PAGE_SIZE + 1) throw invalid();
  const orders: RentalAssetRentalLineageOrder[] = [];
  for (const parent of parents.slice(0, ASSET_LINEAGE_PAGE_SIZE)) {
    if (parent.tenantId !== tenantId || parent.workspaceId !== workspaceId || !assetProfileId.safeParse(parent.id).success) throw invalid();
    const current = await tx.rentalAllocation.findMany({ where: { orderId: parent.id, assetId,
      order: { tenantId, workspaceId, AND: [visibility] } }, take: 201, orderBy: { id: "asc" },
      select: { id: true, orderId: true, orderLineId: true, itemGroupId: true, assetId: true, assetNo: true, quantity: true, status: true,
        orderLine: { select: { orderId: true } } } });
    if (current.length > 200 || current.some(row => row.orderLine.orderId !== parent.id)) throw invalid();
    const sources = await tx.$queryRaw<Array<{ assignment: unknown; available: number | bigint | boolean }>>(sql`
      SELECT CASE WHEN assignment IS NULL OR JSON_TYPE(assignment)='NULL' OR (JSON_TYPE(assignment)='OBJECT' AND OCTET_LENGTH(CAST(assignment AS CHAR))<=1048576)
        THEN assignment ELSE NULL END AS assignment,
        (assignment IS NULL OR JSON_TYPE(assignment)='NULL' OR (JSON_TYPE(assignment)='OBJECT' AND OCTET_LENGTH(CAST(assignment AS CHAR))<=1048576)) AS available
      FROM rental_orders WHERE tenantId=${tenantId} AND workspaceId=${workspaceId} AND id=${parent.id}`);
    if (sources.length !== 1 || ![true, 1, 1n].includes(sources[0].available)) throw invalid();
    const assignment = decode(sources[0].assignment), parsedHistory = assignment == null ? { history: [] } : history.safeParse(assignment);
    if ("success" in parsedHistory && !parsedHistory.success) throw invalid();
    const events = "success" in parsedHistory ? parsedHistory.data!.history : parsedHistory.history;
    type OriginalAllocation = Omit<RentalAssetRentalLineageAllocation, "possession">;
    const byId = new Map<string, OriginalAllocation>();
    const read = (value: unknown, isCurrent: boolean): OriginalAllocation | undefined => {
      if (!value || typeof value !== "object" || (value as { assetId?: unknown }).assetId !== assetId) return;
      const parsed = allocation.safeParse(value);
      if (!parsed.success || parsed.data.orderId !== parent.id || parsed.data.quantity !== 1) throw invalid();
      const row = parsed.data, proof = row.metadata?.returnReceipt ?? null;
      if (proof && (row.status !== "returned" || proof.orderLineId !== row.orderLineId)) throw invalid();
      const pickup = row.metadata?.pickupReceipt ?? null;
      if (pickup && (pickup.quantity !== 1 || pickup.orderLineId !== row.orderLineId || pickup.sourceAllocationId !== row.id
        || !["picked_up", "returned", "released"].includes(row.status)
        || proof && Date.parse(proof.returnedAt) < Date.parse(pickup.pickedUpAt))) throw invalid();
      const projected: OriginalAllocation = { id: row.id, orderLineId: row.orderLineId, itemGroupId: row.itemGroupId ?? null,
        assetNo: row.assetNo ?? null, quantity: 1, status: row.status, current: isCurrent, assignedAt: row.metadata?.assignedAt ?? null,
        exchangeId: row.metadata?.exchangeId ?? null, pickupReceipt: pickup, returnReceipt: proof };
      const before = byId.get(row.id);
      if (before && (before.orderLineId !== projected.orderLineId || before.itemGroupId !== null && projected.itemGroupId !== null && before.itemGroupId !== projected.itemGroupId
        || before.exchangeId !== projected.exchangeId && proof?.batchId !== `exchange:${projected.exchangeId}`
        || before.pickupReceipt && JSON.stringify(before.pickupReceipt) !== JSON.stringify(pickup))) throw invalid();
      byId.set(row.id, projected); return projected;
    };
    const changes: RentalAssetRentalLineageOrder["changes"] = [];
    const eventIds = new Set<string>();
    for (const event of events) {
      if (eventIds.has(event.id)) throw invalid(); eventIds.add(event.id);
      const project = (values: unknown[]) => values.flatMap(value => { const row = read(value, false);
        return row ? [{ allocationId: row.id, status: row.status }] : []; });
      const before = project(event.before), after = project(event.after);
      if (before.length || after.length) changes.push({ id: event.id, at: event.at, action: event.action, before, after });
    }
    const metadata = await tx.$queryRaw<Array<{ id: string; metadata: unknown; available: number | bigint | boolean }>>(sql`
      SELECT a.id,CASE WHEN a.metadata IS NULL OR OCTET_LENGTH(CAST(a.metadata AS CHAR))<=16384 THEN a.metadata ELSE NULL END AS metadata,
        (a.metadata IS NULL OR OCTET_LENGTH(CAST(a.metadata AS CHAR))<=16384) AS available
      FROM rental_allocations a JOIN rental_orders o ON o.id=a.orderId
      WHERE o.tenantId=${tenantId} AND o.workspaceId=${workspaceId} AND o.id=${parent.id} AND a.assetId=${assetId} ORDER BY a.id LIMIT 201`);
    if (metadata.length !== current.length || new Set(metadata.map(row => row.id)).size !== metadata.length) throw invalid();
    for (const row of current) {
      const source = metadata.find(item => item.id === row.id);
      if (!source || ![true, 1, 1n].includes(source.available) || !read({ ...row, metadata: decode(source.metadata) }, true)) throw invalid();
    }
    for (const row of byId.values()) if (row.returnReceipt && !byId.has(row.returnReceipt.sourceAllocationId)) throw invalid();
    if (!byId.size || byId.size > 200) throw invalid();
    const records = await tx.$queryRaw<Array<{ id: string; stage: string; createdAt: Date; revision: number | bigint; meta: unknown; available: number | bigint | boolean }>>(sql`
      SELECT id,stage,createdAt,revision,
        CASE WHEN JSON_EXTRACT(results,'$."__r1InspectionMeta"') IS NULL OR
          OCTET_LENGTH(CAST(JSON_EXTRACT(results,'$."__r1InspectionMeta"') AS CHAR))<=131072
          THEN JSON_EXTRACT(results,'$."__r1InspectionMeta"') ELSE NULL END AS meta,
        (JSON_EXTRACT(results,'$."__r1InspectionMeta"') IS NULL OR
          OCTET_LENGTH(CAST(JSON_EXTRACT(results,'$."__r1InspectionMeta"') AS CHAR))<=131072) AS available
      FROM rental_inspection_records WHERE tenantId=${tenantId} AND workspaceId=${workspaceId} AND orderId=${parent.id}
        AND stage IN ('pickup','return') ORDER BY createdAt,id LIMIT 201`);
    if (records.length > 200) throw invalid();
    const inspections: RentalAssetRentalLineageOrder["inspections"] = []; let unboundInspectionCount = 0;
    for (const record of records) {
      // MySQL raw UNSIGNED INT is bigint; expose a checked JSON-safe revision.
      const revision = typeof record.revision === "number" || typeof record.revision === "bigint" ? Number(record.revision) : NaN;
      if (![true, 1, 1n].includes(record.available) || !assetProfileId.safeParse(record.id).success
        || !Number.isSafeInteger(revision) || revision < 1 || revision > 4294967295 || !["pickup", "return"].includes(record.stage)) throw invalid();
      const parsed = inspectionMeta.safeParse(decode(record.meta) ?? {}); if (!parsed.success) throw invalid();
      const meta = parsed.data, bound: Array<{ allocationId: string; quantity: 1 }> = [];
      for (const item of record.stage === "pickup" ? meta.pickupItems ?? [] : meta.returnedItems ?? []) {
        const row = byId.get(item.allocationId); if (!row) continue;
        const pickupExchangeId = row.pickupReceipt ? row.pickupReceipt.basis === "exchange" ? row.pickupReceipt.batchId : null : row.exchangeId;
        if (item.quantity !== 1 || (record.stage === "pickup" || meta.exchangeId !== undefined)
            && (meta.exchangeId ?? null) !== (record.stage === "pickup" ? pickupExchangeId : row.exchangeId)
          || record.stage === "pickup" && (!("assetId" in item) || item.assetId !== assetId
            || !("itemGroupId" in item) || item.itemGroupId !== row.itemGroupId)
          || bound.some(previous => previous.allocationId === item.allocationId)) throw invalid();
        bound.push({ allocationId: item.allocationId, quantity: 1 });
      }
      if (!bound.length) { unboundInspectionCount++; continue; }
      inspections.push({ id: record.id, revision, stage: record.stage as "pickup" | "return",
        recordedAt: iso(record.createdAt), exchangeId: meta.exchangeId ?? null, allocations: bound });
    }
    const isCarrier = parent.fulfillmentMode === "carrier_shipping";
    const carrierRentalStartAt = isCarrier && parent.actualRentalStartAt ? iso(parent.actualRentalStartAt) : null;
    const shouldReadCarrier = isCarrier && [...byId.values()].some(row => row.pickupReceipt);
    const carrierRows = shouldReadCarrier ? await tx.$queryRaw<Array<{ id: string; type: string; at: Date; evidence: unknown }>>(sql`
      SELECT id,type,occurredAt AS at,
        CASE WHEN OCTET_LENGTH(CAST(evidenceFileAssetIds AS CHAR))<=16384 THEN evidenceFileAssetIds ELSE NULL END AS evidence
      FROM rental_carrier_shipment_events
      WHERE tenantId=${tenantId} AND workspaceId=${workspaceId} AND orderId=${parent.id}
        AND type IN ('customer_signed','customer_handoff') ORDER BY occurredAt,id LIMIT 3`) : [];
    const carrierEvents = carrierRows.map(row => {
      const type = carrierEventType.safeParse(row.type);
      if (!type.success || !assetProfileId.safeParse(row.id).success) throw invalid();
      return { id: row.id, type: type.data, at: iso(row.at), verified: carrierProof.safeParse(decode(row.evidence)).success };
    });
    const carrier = isCarrier ? { orderStartAt: carrierRentalStartAt, events: carrierEvents } : undefined;
    orders.push({ orderId: parent.id, orderNo: parent.orderNo, plannedStartAt: iso(parent.startAt),
      plannedEndAt: iso(parent.effectiveEndAt ?? parent.endAt), carrierRentalStartAt,
      allocations: [...byId.values()].map(row => ({ ...row, possession: assetPossession(row, carrier) })),
      changes, inspections, unboundInspectionCount });
  }
  return { assetId, after: query.after ?? null, nextAfter: parents.length > ASSET_LINEAGE_PAGE_SIZE ? orders.at(-1)!.orderId : null, orders };
}
