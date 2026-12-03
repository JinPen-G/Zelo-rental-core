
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
export const rentCashTargetSchema = z.object({ kind: z.enum(["exchange", "extension"]), id: assetProfileId }).strict();
export type RentCashTarget = z.infer<typeof rentCashTargetSchema>;
export const RENT_CASH_TARGET_LIMIT = 600;
export function rentCashTargetKey(row: { quoteLine: number; target?: RentCashTarget }) {
  return JSON.stringify([row.target?.kind ?? "quote", row.target?.id ?? "", row.quoteLine]);
}
export type RentCashBasis = Pick<ConfirmedRent, "quoteLine" | "amount" | "assets"> & { target?: RentCashTarget };
const amount = z.number().positive().max(9_999_999_999.99).refine(value => Math.round(value * 100) / 100 === value);
const reference = { operationId: rentOperationId, orderUpdatedAt: instant,
  expectedSequence: z.number().int().min(0).max(RENT_CASH_ENTRY_LIMIT), reason };
export const rentCashCommandSchema = z.discriminatedUnion("kind", [
  z.object({ ...reference, kind: z.literal("allocate"), eventId: assetProfileId, quoteLine, target: rentCashTargetSchema.optional(), amount, evidence }).strict(),
  z.object({ ...reference, kind: z.literal("reverse"), allocationId: assetProfileId }).strict()
]);
export type RentCashCommand = z.infer<typeof rentCashCommandSchema>;

const entry = {
  id: assetProfileId, sequence: z.number().int().min(1).max(RENT_CASH_ENTRY_LIMIT), actorId: assetProfileId,
  operationId: rentOperationId, quoteLine, target: rentCashTargetSchema.optional(), eventId: assetProfileId, amount, reason, recordedAt: instant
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
  lines: { quoteLine: number; target?: RentCashTarget; amount: number; collected: number; refunded: number;
    collectable: number; refundable: number; assets: RentCashAsset[] }[];
}

const cents = (value: number) => Math.round(value * 100);

/** Fold all entries in original order. Reversal restores availability without
 * mutating evidence or allowing a refund to outlive its line's collections. */
export function reconcileRentCash(frozen: readonly RentCashBasis[], events: readonly RentCashEvent[],
  entries: readonly RentCashEntry[]): Omit<RentCashReconciliation, "canAllocate" | "canReverse"> | null {
  const lines = new Map(frozen.map(row => [rentCashTargetKey(row), {
    record: row, collected: 0, refunded: 0
  }]));
  const sources = new Map(events.map(event => [event.id, { event, remaining: cents(event.amount) }]));
  const active = new Map<string, Extract<RentCashEntry, { kind: "allocate" }>>();
  const ids = new Set<string>();
  const lineBalances = new Map<number, number>();
  if (lines.size !== frozen.length || frozen.length > RENT_CASH_TARGET_LIMIT || sources.size !== events.length
    || entries.length > RENT_CASH_ENTRY_LIMIT || frozen.some(row => !Number.isSafeInteger(cents(row.amount))
      || row.amount < 0 && !row.target)) return null;
  for (const [index, entry] of entries.entries()) {
    if (ids.has(entry.id) || entry.sequence !== index + 1) return null;
    ids.add(entry.id);
    const line = lines.get(rentCashTargetKey(entry)), source = sources.get(entry.eventId);
    if (!line || !source) return null;
    const value = cents(entry.amount);
    if (entry.kind === "allocate") {
      if (entry.action !== source.event.action || entry.eventAt !== source.event.at
        || entry.eventAmount !== source.event.amount || value > source.remaining) return null;
      active.set(entry.id, entry);
      source.remaining -= value;
    } else {
      const prior = active.get(entry.allocationId);
      if (!prior || prior.eventId !== entry.eventId || rentCashTargetKey(prior) !== rentCashTargetKey(entry) || prior.amount !== entry.amount) return null;
      active.delete(entry.allocationId);
      source.remaining += value;
    }
    const key = source.event.action === "refund" ? "refunded" : "collected";
    const delta = entry.kind === "allocate" ? value : -value;
    line[key] += delta;
    const balance = (lineBalances.get(entry.quoteLine) ?? 0) + (key === "collected" ? delta : -delta);
    lineBalances.set(entry.quoteLine, balance);
    // A confirmed reduction is a refund target, not a new receipt. Its refunds
    // consume actual collections on the same original order line, including
    // later fees. This also prevents reversing cash that already funds a refund.
    if (balance < 0 || line.collected < 0 || line.refunded < 0
      || (line.record.amount < 0 ? line.collected !== 0 || line.refunded > -cents(line.record.amount)
        : line.refunded > line.collected || line.collected > cents(line.record.amount))) return null;
  }
  const attributed: RentCashReconciliation["lines"] = [];
  for (const { record, collected, refunded } of lines.values()) {
    const reference = { quoteLine: record.quoteLine, ...(record.target ? { target: record.target } : {}), amount: record.amount,
      collectable: Math.max(0, cents(record.amount) - collected) / 100,
      refundable: Math.min(lineBalances.get(record.quoteLine) ?? 0,
        record.amount < 0 ? -cents(record.amount) - refunded : collected - refunded) / 100 };
    if (!collected && !refunded) {
      attributed.push({ ...reference, collected: 0, refunded: 0, assets: [] });
      continue;
    }
    const receipts = apportionAssetRent(collected / 100, record.assets);
    const refunds = apportionAssetRent(refunded / 100, record.assets);
    if (!receipts || !refunds) return null;
    let excess = 0;
    const assets = record.assets.map(asset => {
      const received = receipts.get(asset.assetId)!.amount, returned = refunds.get(asset.assetId)!.amount;
      const credited = record.amount < 0 ? cents(returned) : Math.min(cents(received), cents(returned));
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
    attributed.push({ ...reference, collected: collected / 100,
      refunded: refunded / 100, assets });
  }
  return { entries: [...entries],
    events: [...sources.values()].map(({ event, remaining }) => ({ ...event, remaining: remaining / 100 })), lines: attributed };
}
