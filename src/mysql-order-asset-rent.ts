import type { Prisma } from "@prisma/client";
import { join, sqltag as sql } from "@prisma/client/runtime/library";
import { z } from "zod";
import { assetProfileId } from "./asset-operating-profile";
import { allocationPickupReceiptSchema } from "./allocation-pickup-evidence";
import { assetPossession } from "./asset-possession";
import { shiftedCarrierDueAt } from "./carrier-shipment";
import type { RentalCoreFactTransaction } from "./core-fact-storage";
import { decodePossessionJson, readCarrierPossessionEvents } from "./mysql-asset-possession";
import { pendingAssetRent, previewAssetRent, type AssetRentAllocation, type AssetRentPreview } from "./order-asset-rent";
import type { RentBasisLine } from "./order-rent-basis";

const instant = z.string().datetime({ offset: true });
const feeTerm = z.object({ startAt: instant, endAt: instant, fulfillmentMode: z.string() });
const inventory = z.object({
  version: z.literal("rental-quote-inventory-1"), tenantId: assetProfileId, workspaceId: assetProfileId,
  groups: z.array(z.object({ id: assetProfileId, tenantId: assetProfileId, inventoryMode: z.string() })).max(1000)
});
const receipt = z.object({ batchId: z.string().min(1).max(191), returnedAt: instant, sourceAllocationId: assetProfileId,
  orderLineId: assetProfileId, quantity: z.literal(1) });
const meta = z.object({ pickupReceipt: allocationPickupReceiptSchema, returnReceipt: receipt.optional(), exchangeId: assetProfileId.optional() });
const noReceipts = z.object({ pickupReceipt: z.undefined(), returnReceipt: z.undefined() });
const rowShape = z.object({ id: assetProfileId, orderLineId: assetProfileId, assetId: assetProfileId.nullable(),
  assetNo: z.string().max(191).nullable(), quantity: z.number().int().positive(), status: z.string(), metadata: z.unknown(),
  hasMetadata: z.coerce.number().int().min(0).max(1) });
const exchangeShape = z.object({ id: assetProfileId, orderLineId: assetProfileId, appliedAt: z.date() });
const dispositionShape = z.object({ id: assetProfileId, allocationId: assetProfileId, receivedAt: z.date() });
const allocationLimit = 400;

export async function readOrderAssetRent<Tx extends RentalCoreFactTransaction>(
  tx: Tx, tenantId: string, workspaceId: string, order: { id: string; startAt: Date; endAt: Date;
    fulfillmentMode: string; actualRentalStartAt: Date | null; status: string;
    lines: { id: string; cancelledQuantity: number; inventoryMode: string }[] },
  lines: readonly RentBasisLine[], source: { term: unknown; inventory: unknown },
  assetWhere?: (tx: Tx, workspaceId: string) => Promise<Prisma.RentalAssetWhereInput>,
  feeOverride?: { startAt: string; endAt: string }
): Promise<AssetRentPreview[]> {
  const previews = new Map<number, AssetRentPreview>();
  const candidates = new Map<string, RentBasisLine>();
  const term = feeTerm.safeParse(decodePossessionJson(source.term));
  const frozen = inventory.safeParse(decodePossessionJson(source.inventory));
  const eligibleInventory = frozen.success && frozen.data.tenantId === tenantId && frozen.data.workspaceId === workspaceId
    && new Set(frozen.data.groups.map(row => row.id)).size === frozen.data.groups.length;
  const termMatches = term.success && Date.parse(term.data.startAt) === order.startAt.getTime()
    && Date.parse(term.data.endAt) === order.endAt.getTime() && term.data.fulfillmentMode === order.fulfillmentMode;
  const isCarrier = order.fulfillmentMode === "carrier_shipping";
  // A fee adjustment supplies its persisted billed period. It still uses the
  // original quote identity/inventory and the complete, authorized real roster.
  const originalFeeStart = isCarrier ? order.actualRentalStartAt?.toISOString() : term.data?.startAt;
  const originalFeeEnd = isCarrier && originalFeeStart && term.success
    ? shiftedCarrierDueAt({ fulfillmentMode: order.fulfillmentMode, startAt: term.data.startAt, endAt: term.data.endAt }, originalFeeStart)
    : term.data?.endAt;
  const feeStartAt = feeOverride?.startAt ?? originalFeeStart;
  const feeEndAt = feeOverride?.endAt ?? originalFeeEnd;
  const overrideValid = !feeOverride || instant.safeParse(feeOverride.startAt).success
    && instant.safeParse(feeOverride.endAt).success && Date.parse(feeOverride.endAt) > Date.parse(feeOverride.startAt)
    && originalFeeStart !== undefined && Date.parse(feeOverride.startAt) >= Date.parse(originalFeeStart);
  for (const line of lines) {
    const original = order.lines.find(row => row.id === line.originalOrderLineId);
    const group = eligibleInventory ? frozen.data?.groups.find(row => row.id === line.itemGroupId && row.tenantId === tenantId) : undefined;
    const reason = !line.originalOrderLineId ? "line_unlinked" : line.net === null ? "net_unresolved"
      : group?.inventoryMode !== "serialized" || original?.inventoryMode.toLowerCase() !== "serialized" ? "resource_unmapped"
      : original.cancelledQuantity ? "allocation_unverified" : !assetWhere ? "asset_scope_unavailable"
      : !["SETTLING", "COMPLETED"].includes(order.status.toUpperCase()) ? "fulfillment_pending"
      : !termMatches || !feeStartAt || !feeEndAt || !overrideValid ? "term_unverified" : undefined;
    if (reason) previews.set(line.quoteLine, pendingAssetRent(line.quoteLine, reason));
    else candidates.set(line.originalOrderLineId!, line);
  }
  const result = () => lines.map(line => previews.get(line.quoteLine) ?? pendingAssetRent(line.quoteLine, "allocation_unverified"));
  if (!candidates.size || !feeStartAt || !feeEndAt || !assetWhere) return result();
  const candidateIds = [...candidates.keys()];
  // Read the complete roster. Current authorization is applied after reading, before any asset details are projected.
  const rows = await tx.$queryRaw<unknown[]>(sql`
    SELECT a.id,a.orderLineId,a.assetId,a.assetNo,a.quantity,a.status,
      (a.metadata IS NOT NULL AND JSON_TYPE(a.metadata)<>'NULL') AS hasMetadata,
      CASE WHEN OCTET_LENGTH(CAST(a.metadata AS CHAR))<=16384 THEN a.metadata ELSE NULL END AS metadata
    FROM rental_allocations a JOIN rental_orders o ON o.id=a.orderId
    JOIN rental_order_lines l ON l.id=a.orderLineId AND l.orderId=o.id
    WHERE o.id=${order.id} AND o.tenantId=${tenantId} AND o.workspaceId=${workspaceId}
      AND a.orderLineId IN (${join(candidateIds)}) ORDER BY a.id LIMIT ${allocationLimit + 1}`);
  const roster = z.array(rowShape).max(allocationLimit).safeParse(rows);
  if (!roster.success || roster.data.some(row => !candidates.has(row.orderLineId))) return result();
  const changes = await tx.$queryRaw<unknown[]>(sql`
    SELECT id,JSON_UNQUOTE(JSON_EXTRACT(request,'$.orderLineId')) AS orderLineId,appliedAt
    FROM rental_order_changes WHERE tenantId=${tenantId} AND workspaceId=${workspaceId} AND orderId=${order.id}
      AND type='post_pickup_exchange' AND status='applied' ORDER BY sequence LIMIT ${allocationLimit + 1}`);
  const exchanges = z.array(exchangeShape).max(allocationLimit).safeParse(changes);
  if (!exchanges.success) return result();
  const carrierEvents = isCarrier ? await readCarrierPossessionEvents(tx, tenantId, workspaceId, order.id) : [];
  if (!carrierEvents) return result();

  const dispositionIds = roster.data.filter(row => !isCarrier && row.status === "returned" && row.assetId
    && meta.safeParse(decodePossessionJson(row.metadata)).data?.returnReceipt === undefined).map(row => row.id);
  const dispositions = dispositionIds.length ? await tx.$queryRaw<unknown[]>(sql`
    SELECT d.id,a.id AS allocationId,d.receivedAt
    FROM rental_stock_dispositions d JOIN rental_allocations a ON a.orderId=d.orderId AND a.assetId=d.assetId
    JOIN rental_reservations r ON r.orderId=a.orderId AND r.orderLineId=a.orderLineId AND r.itemGroupId=d.itemGroupId
      AND r.tenantId=d.tenantId AND r.workspaceId=d.workspaceId
      AND CAST(d.dedupeKey AS BINARY)=CAST(CONCAT(d.returnBatchKey,':',r.id,':',a.id) AS BINARY)
    WHERE d.tenantId=${tenantId} AND d.workspaceId=${workspaceId} AND d.orderId=${order.id}
      AND a.id IN (${join(dispositionIds)}) AND a.itemGroupId=d.itemGroupId AND d.quantity=1
      AND d.returnBatchKey NOT LIKE 'exchange:%' ORDER BY d.id LIMIT ${allocationLimit + 1}`) : [];
  const receipts = z.array(dispositionShape).max(allocationLimit).safeParse(dispositions);
  if (!receipts.success) return result();

  const assetIds = [...new Set(roster.data.flatMap(row => row.assetId ? [row.assetId] : []))];
  const visible = new Set((await tx.rentalAsset.findMany({
    where: { id: { in: assetIds }, tenantId, workspaceId, AND: [await assetWhere(tx, workspaceId)] },
    select: { id: true }, take: allocationLimit
  })).map(row => row.id));

  for (const [lineId, line] of candidates) {
    const assets: AssetRentAllocation[] = [];
    let pending: "allocation_unverified" | "asset_scope_unavailable" | undefined;
    for (const row of roster.data.filter(row => row.orderLineId === lineId)) {
      const metadata = decodePossessionJson(row.metadata);
      // Released before handover is not rent evidence. A released row with an
      // actual receipt instead signals an unexplained lifecycle transition.
      if (row.status === "released" && (!row.hasMetadata || noReceipts.safeParse(metadata).success)) continue;
      if (!row.assetId || row.quantity !== 1 || !["picked_up", "returned"].includes(row.status)) {
        pending = "allocation_unverified"; break;
      }
      if (!visible.has(row.assetId)) { pending = "asset_scope_unavailable"; break; }
      const proof = meta.safeParse(metadata);
      if (!proof.success) { pending = "allocation_unverified"; break; }
      const { pickupReceipt, returnReceipt, exchangeId } = proof.data;
      if (pickupReceipt.sourceAllocationId !== row.id || pickupReceipt.orderLineId !== lineId || pickupReceipt.quantity !== 1
        || returnReceipt && (returnReceipt.orderLineId !== lineId || row.status !== "returned")) {
        pending = "allocation_unverified"; break;
      }
      const fallbacks = !returnReceipt && !isCarrier ? receipts.data.filter(item => item.allocationId === row.id) : [];
      if (fallbacks.length > 1) { pending = "allocation_unverified"; break; }
      const disposition = fallbacks[0];
      const observedReturn = returnReceipt ?? (disposition ? { batchId: disposition.id, returnedAt: disposition.receivedAt.toISOString(),
        sourceAllocationId: row.id, orderLineId: lineId, quantity: 1 as const } : null);
      // Carrier signatures use the original rental start; a later fee window only clips the weighted duration.
      const possession = assetPossession({ id: row.id, orderLineId: lineId, itemGroupId: null, assetNo: row.assetNo, quantity: 1,
        status: row.status, current: true, assignedAt: null, exchangeId: exchangeId ?? null, pickupReceipt,
        returnReceipt: observedReturn }, isCarrier ? { orderStartAt: originalFeeStart ?? null, events: carrierEvents } : undefined);
      assets.push({ id: row.id, assetId: row.assetId, assetNo: row.assetNo, quantity: 1, pickupBatchId: pickupReceipt.batchId,
        exchangeIn: pickupReceipt.basis === "exchange" ? pickupReceipt.batchId : null,
        exchangeOut: exchangeId && returnReceipt?.batchId === `exchange:${exchangeId}` ? exchangeId : null,
        returnDispositionId: disposition?.id, possession });
    }
    const lineChanges = exchanges.data.filter(row => row.orderLineId === lineId);
    const changeMap = new Map(lineChanges.map(row => [row.id, row.appliedAt.toISOString()]));
    if (lineChanges.length !== changeMap.size) pending = "allocation_unverified";
    previews.set(line.quoteLine, pending ? pendingAssetRent(line.quoteLine, pending)
      : previewAssetRent(line, { startAt: feeStartAt, endAt: feeEndAt }, assets, changeMap));
  }
  return result();
}
