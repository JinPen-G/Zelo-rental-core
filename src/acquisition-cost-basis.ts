import type { AssetAcquisition, AcquisitionLink } from "./asset-acquisitions";

export const ACQUISITION_COST_VIEW = "rental-core:asset:cost:view";

export interface AcquisitionCostShare {
  claimId: string;
  receiptId: string;
  receiptType: AcquisitionLink["source"]["type"];
  assetId: string | null;
  receivedAt: string;
  quantity: number;
  amount: number | null;
}

export interface AcquisitionCostLineBasis {
  lineId: string;
  itemGroupId: string;
  locationId: string;
  unit: string | null;
  quantity: number;
  receivedQuantity: number;
  outstandingQuantity: number;
  declaredAmount: number | null;
  receivedAmount: number | null;
  outstandingAmount: number | null;
  shares: AcquisitionCostShare[];
}

export interface AcquisitionCostBasis {
  acquisitionId: string;
  revision: number;
  currency: AssetAcquisition["fields"]["currency"];
  method: "receipt_quantity_cumulative_v1";
  lines: AcquisitionCostLineBasis[];
}

// Round the cumulative share once in integer cents. The product can exceed
// Number.MAX_SAFE_INTEGER even when both the input and result are safe.
export function cumulativeCents(cents: number, quantity: number, totalQuantity: number): number {
  const numerator = BigInt(cents) * BigInt(quantity);
  const denominator = BigInt(totalQuantity);
  return Number((2n * numerator + denominator) / (2n * denominator));
}

/** Calculate only against one authorized, confirmed document revision. The
 * original append order resolves cent remainders between receipt claims. */
export function acquisitionCostBasis(record: AssetAcquisition): AcquisitionCostBasis {
  if (record.status !== "confirmed") throw new RangeError("取得成本依据需要已确认凭证");
  const lines = record.fields.lines.map(line => {
    const totalCents = line.amount === null ? null : Math.round(line.amount * 100);
    const measurable = totalCents !== null && Boolean(line.unit);
    let receivedQuantity = 0;
    let receivedCents = 0;
    const shares: AcquisitionCostShare[] = [];
    for (const link of record.links) {
      if (link.lineId !== line.id || link.status !== "active") continue;
      receivedQuantity += link.quantity;
      if (receivedQuantity > line.quantity) throw new RangeError("接收关联超过凭证行数量");
      const nextCents = measurable ? cumulativeCents(totalCents!, receivedQuantity, line.quantity) : 0;
      shares.push({ claimId: link.id, receiptId: link.source.id, receiptType: link.source.type,
        assetId: link.source.assetId, receivedAt: link.source.recordedAt, quantity: link.quantity,
        amount: measurable ? (nextCents - receivedCents) / 100 : null });
      receivedCents = nextCents;
    }
    return { lineId: line.id, itemGroupId: line.itemGroupId, locationId: line.locationId, unit: line.unit ?? null,
      quantity: line.quantity, receivedQuantity, outstandingQuantity: line.quantity - receivedQuantity,
      declaredAmount: line.amount, receivedAmount: measurable ? receivedCents / 100 : null,
      outstandingAmount: measurable ? (totalCents! - receivedCents) / 100 : null, shares };
  });
  return { acquisitionId: record.id, revision: record.revision, currency: record.fields.currency,
    method: "receipt_quantity_cumulative_v1", lines };
}
