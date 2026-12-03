import type { RentalAssetPossession } from "./asset-rental-lineage";
import type { RentBasisLine } from "./order-rent-basis";

export const ASSET_RENT_METHOD = "original-rent-possession-ms-v1";
export const ASSET_RENT_PENDING = [
  "line_unlinked", "net_unresolved", "resource_unmapped", "fulfillment_pending", "term_unverified",
  "allocation_unverified", "asset_scope_unavailable"
] as const;
type Pending = typeof ASSET_RENT_PENDING[number];
export type AssetRentAllocation = {
  id: string; assetId: string; assetNo: string | null; quantity: 1;
  pickupBatchId: string; exchangeIn: string | null; exchangeOut: string | null; returnDispositionId?: string;
  possession: RentalAssetPossession;
};
export interface AssetRentSlice {
  allocationId: string; startAt: string; endAt: string; quantity: 1;
  pickupBatchId: string; returnId: string; returnKind: "return_receipt" | "carrier_handoff" | "return_disposition";
}
export interface AssetRentShare {
  assetId: string; assetNo: string | null; weightMillis: number; amount: number; roundingCent: 0 | 1;
  slices: AssetRentSlice[];
}
export type AssetRentPreview =
  | { quoteLine: number; status: "pending"; reason: Pending }
  | { quoteLine: number; status: "preview"; method: typeof ASSET_RENT_METHOD; amount: number;
      feeStartAt: string; feeEndAt: string; assets: AssetRentShare[] };

export const pendingAssetRent = (quoteLine: number, reason: Pending): AssetRentPreview => ({ quoteLine, status: "pending", reason });

function ordered(a: string, b: string) { return a < b ? -1 : a > b ? 1 : 0; }

export function apportionAssetRent(amount: number, weights: readonly { assetId: string; weightMillis: number }[]) {
  const cents = Math.round(amount * 100);
  if (!Number.isSafeInteger(cents) || cents < 0 || cents / 100 !== amount || !weights.length
    || new Set(weights.map(row => row.assetId)).size !== weights.length
    || weights.some(row => !Number.isSafeInteger(row.weightMillis) || row.weightMillis <= 0)) return null;
  const total = BigInt(cents), totalWeight = weights.reduce((sum, row) => sum + BigInt(row.weightMillis), 0n);
  const portions = weights.map(row => {
    const weighted = total * BigInt(row.weightMillis);
    return { assetId: row.assetId, cents: weighted / totalWeight, remainder: weighted % totalWeight, roundingCent: 0 as 0 | 1 };
  });
  let tail = total - portions.reduce((sum, portion) => sum + portion.cents, 0n);
  for (const portion of [...portions].sort((a, b) => a.remainder === b.remainder
    ? ordered(a.assetId, b.assetId) : a.remainder > b.remainder ? -1 : 1)) {
    if (tail > 0n) {
      portion.cents++; portion.roundingCent = 1; tail--;
    }
  }
  return new Map(portions.map(row => [row.assetId, { amount: Number(row.cents) / 100, roundingCent: row.roundingCent }]));
}

/** Reconcile the entire serialized roster before allocating a single cent. */
export function previewAssetRent(line: RentBasisLine, fee: { startAt: string; endAt: string },
  allocations: readonly AssetRentAllocation[], changes: ReadonlyMap<string, string>): AssetRentPreview {
  const pending = (reason: Pending) => pendingAssetRent(line.quoteLine, reason);
  if (!line.originalOrderLineId) return pending("line_unlinked");
  if (line.net === null) return pending("net_unresolved");
  const feeStart = Date.parse(fee.startAt), feeEnd = Date.parse(fee.endAt);
  if (!Number.isFinite(feeStart) || !Number.isFinite(feeEnd) || feeEnd <= feeStart) return pending("term_unverified");
  if (!allocations.length || new Set(allocations.map(row => row.id)).size !== allocations.length
    || allocations.filter(row => row.exchangeIn === null).length !== line.quantity) return pending("allocation_unverified");

  const incoming = new Map<string, AssetRentAllocation>(), outgoing = new Map<string, AssetRentAllocation>();
  const byAsset = new Map<string, AssetRentAllocation[]>();
  for (const row of allocations) {
    if (row.possession.status === "open") return pending("fulfillment_pending");
    if (row.possession.status !== "closed" || row.quantity !== 1) return pending("allocation_unverified");
    if (row.exchangeIn) {
      if (incoming.has(row.exchangeIn)) return pending("allocation_unverified");
      incoming.set(row.exchangeIn, row);
    }
    if (row.exchangeOut) {
      if (outgoing.has(row.exchangeOut)) return pending("allocation_unverified");
      outgoing.set(row.exchangeOut, row);
    }
    const group = byAsset.get(row.assetId) ?? [];
    group.push(row); byAsset.set(row.assetId, group);
  }
  if (incoming.size !== changes.size || outgoing.size !== changes.size) return pending("allocation_unverified");
  for (const [id, at] of changes) {
    const stamp = Date.parse(at), from = outgoing.get(id), to = incoming.get(id);
    if (from?.possession.status !== "closed" || to?.possession.status !== "closed"
      || from.assetId === to.assetId || Date.parse(from.possession.endAt) !== stamp
      || Date.parse(to.possession.startAt) !== stamp) return pending("allocation_unverified");
  }

  const shares: AssetRentShare[] = [];
  for (const [assetId, rows] of [...byAsset].sort(([a], [b]) => ordered(a, b))) {
    let previousEnd = -Infinity, weightMillis = 0;
    const slices: AssetRentSlice[] = [];
    for (const row of [...rows].sort((a, b) => Date.parse(a.possession.startAt!) - Date.parse(b.possession.startAt!) || ordered(a.id, b.id))) {
      const span = row.possession;
      if (span.status !== "closed") return pending("allocation_unverified");
      const start = Date.parse(span.startAt), end = Date.parse(span.endAt);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || start < previousEnd) return pending("allocation_unverified");
      previousEnd = end;
      const clippedStart = Math.max(start, feeStart), clippedEnd = Math.min(end, feeEnd);
      if (clippedEnd <= clippedStart) continue;
      weightMillis += clippedEnd - clippedStart;
      if (!Number.isSafeInteger(weightMillis)) return pending("allocation_unverified");
      slices.push({ allocationId: row.id, startAt: new Date(clippedStart).toISOString(), endAt: new Date(clippedEnd).toISOString(),
        quantity: row.quantity, pickupBatchId: row.pickupBatchId, returnId: row.returnDispositionId ?? span.endSource.id,
        returnKind: row.returnDispositionId ? "return_disposition" : span.endSource.kind });
    }
    if (weightMillis) shares.push({ assetId, assetNo: rows[0].assetNo, weightMillis, amount: 0, roundingCent: 0, slices });
  }
  const portions = apportionAssetRent(line.net, shares);
  if (!portions) return pending("allocation_unverified");
  for (const share of shares) Object.assign(share, portions.get(share.assetId));
  return { quoteLine: line.quoteLine, status: "preview", method: ASSET_RENT_METHOD, amount: line.net,
    feeStartAt: fee.startAt, feeEndAt: fee.endAt, assets: shares };
}
