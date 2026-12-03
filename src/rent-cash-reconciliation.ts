
import { z } from "zod";
import { assetProfileId } from "./asset-operating-profile";
import type { ConfirmedRent } from "./order-rent-confirmation";
import { rentOperationId } from "./order-rent-confirmation";
import type { RentCashAsset, RentCashEvent } from "./confirmed-rent-cash";
import { apportionAssetRent } from "./order-asset-rent";

export const RENT_CASH_RECONCILE = "rental-os:finance:reconcile";
export const RENT_CASH_ENTRY_LIMIT = 400;
const quoteLine = z.number().int().min(1).max(200);
const instant = z.string().datetime({ offset: true });
const reason = z.string().trim().min(1).max(500);
const evidence = z.string().trim().min(1).max(191);
const amount = z.number().positive().max(9_999_999_999.99).refine(value => Math.round(value * 100) / 100 === value);
const reference = { operationId: rentOperationId, orderUpdatedAt: instant,
  expectedSequence: z.number().int().min(0).max(RENT_CASH_ENTRY_LIMIT), reason };
export const rentCashCommandSchema = z.discriminatedUnion("kind", [
  z.object({ ...reference, kind: z.literal("allocate"), eventId: assetProfileId, quoteLine, amount, evidence }).strict(),
  z.object({ ...reference, kind: z.literal("reverse"), allocationId: assetProfileId }).strict()
]);
export type RentCashCommand = z.infer<typeof rentCashCommandSchema>;

const entry = {
  id: assetProfileId, sequence: z.number().int().min(1).max(RENT_CASH_ENTRY_LIMIT), actorId: assetProfileId,
  operationId: rentOperationId, quoteLine, eventId: assetProfileId, amount, reason, recordedAt: instant
};
export const rentCashEntrySchema = z.discriminatedUnion("kind", [
  z.object({ ...entry, kind: z.literal("allocate"), evidence,
    action: z.enum(["initiate", "append", "refund"]), eventAt: instant, eventAmount: amount }).strict(),
  z.object({ ...entry, kind: z.literal("reverse"), allocationId: assetProfileId }).strict()
]);
export type RentCashEntry = z.infer<typeof rentCashEntrySchema>;

const receiptReference = { orderId: assetProfileId, operationId: rentOperationId, kind: z.enum(["allocate", "reverse"]) };
export const rentCashReceiptSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("unknown") }).strict(),
  z.object({ ...receiptReference, status: z.literal("committed"), entryId: assetProfileId }).strict(),
  z.object({ ...receiptReference, status: z.literal("rejected"), message: reason }).strict()
]);
export type RentCashReceipt = z.infer<typeof rentCashReceiptSchema>;

export interface RentCashReconciliation {
  canAllocate: boolean;
  canReverse: boolean;
  entries: RentCashEntry[];
  events: (RentCashEvent & { remaining: number })[];
  lines: { quoteLine: number; amount: number; collected: number; refunded: number; assets: RentCashAsset[] }[];
}

const cents = (value: number) => Math.round(value * 100);

/** Fold all entries in original order. Reversal restores availability without
 * mutating evidence or allowing a refund to outlive its line's collections. */
export function reconcileRentCash(frozen: readonly ConfirmedRent[], events: readonly RentCashEvent[],
  entries: readonly RentCashEntry[]): Omit<RentCashReconciliation, "canAllocate" | "canReverse"> | null {
  const lines = new Map(frozen.map(row => [row.quoteLine, {
    record: row, collected: 0, refunded: 0
  }]));
  const sources = new Map(events.map(event => [event.id, { event, remaining: cents(event.amount) }]));
  const active = new Map<string, Extract<RentCashEntry, { kind: "allocate" }>>();
  const ids = new Set<string>();
  if (lines.size !== frozen.length || sources.size !== events.length || entries.length > RENT_CASH_ENTRY_LIMIT) return null;
  for (const [index, entry] of entries.entries()) {
    if (ids.has(entry.id) || entry.sequence !== index + 1) return null;
    ids.add(entry.id);
    const line = lines.get(entry.quoteLine), source = sources.get(entry.eventId);
    if (!line || !source) return null;
    const value = cents(entry.amount);
    if (entry.kind === "allocate") {
      if (entry.action !== source.event.action || entry.eventAt !== source.event.at
        || entry.eventAmount !== source.event.amount || value > source.remaining) return null;
      active.set(entry.id, entry);
      source.remaining -= value;
    } else {
      const prior = active.get(entry.allocationId);
      if (!prior || prior.eventId !== entry.eventId || prior.quoteLine !== entry.quoteLine || prior.amount !== entry.amount) return null;
      active.delete(entry.allocationId);
      source.remaining += value;
    }
    const key = source.event.action === "refund" ? "refunded" : "collected";
    line[key] += entry.kind === "allocate" ? value : -value;
    if (line.refunded < 0 || line.refunded > line.collected || line.collected > cents(line.record.amount)) return null;
  }
  const attributed: RentCashReconciliation["lines"] = [];
  for (const { record, collected, refunded } of lines.values()) {
    if (!collected) {
      attributed.push({ quoteLine: record.quoteLine, amount: record.amount, collected: 0, refunded: 0, assets: [] });
      continue;
    }
    const receipts = apportionAssetRent(collected / 100, record.assets);
    const refunds = apportionAssetRent(refunded / 100, record.assets);
    if (!receipts || !refunds) return null;
    let excess = 0;
    const assets = record.assets.map(asset => {
      const received = receipts.get(asset.assetId)!.amount, returned = refunds.get(asset.assetId)!.amount;
      const credited = Math.min(cents(received), cents(returned));
      excess += cents(returned) - credited;
      return { assetId: asset.assetId, assetNo: asset.assetNo, collected: received, refunded: credited / 100,
        net: (cents(received) - credited) / 100 };
    });
    // Largest-remainder apportionment is not monotone. Move any refund tail
    // beyond an asset's receipts to available assets in stable identifier order.
    if (excess) {
      for (const asset of [...assets].sort((a, b) => a.assetId < b.assetId ? -1 : 1)) {
        const moved = Math.min(excess, cents(asset.net));
        asset.refunded = (cents(asset.refunded) + moved) / 100;
        asset.net = (cents(asset.net) - moved) / 100;
        excess -= moved;
      }
    }
    if (excess) return null;
    attributed.push({ quoteLine: record.quoteLine, amount: record.amount, collected: collected / 100,
      refunded: refunded / 100, assets });
  }
  return { entries: [...entries],
    events: [...sources.values()].map(({ event, remaining }) => ({ ...event, remaining: remaining / 100 })), lines: attributed };
}
