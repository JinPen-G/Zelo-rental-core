/** Confirm an existing exchange rent difference against actual possession.
 * This records operating attribution; it never posts a fee or a refund. */
import { z } from "zod";
import { assetProfileId } from "./asset-operating-profile";
import { RENTAL_CURRENCY_CODES } from "./contracts";
import type { ExchangeRentAdjustment } from "./exchange-rent-adjustment";
import { ASSET_RENT_PENDING, type AssetRentPreview } from "./order-asset-rent";
import { confirmedRentSchema, rentOperationId } from "./order-rent-confirmation";
import { sumMoney } from "./money";

export const EXCHANGE_RENT_METHOD = "applied-exchange-possession-ms-v1";
const instant = z.string().datetime({ offset: true });
const token = z.string().regex(/^[0-9a-f]{64}$/u);
const signedMoney = z.number().min(-9_999_999_999.99).max(9_999_999_999.99)
  .refine(value => Math.round(value * 100) / 100 === value);
const frozenShare = confirmedRentSchema.innerType().shape.assets.element;
export const EXCHANGE_ATTRIBUTION_PENDING = [
  "original_basis_unverified", "applied_charge_unverified", "mixed_review_unallocated", "fee_period_unverified",
  ...ASSET_RENT_PENDING
] as const;

export interface AppliedExchangeRentSource { id: string; orderLineId: string; appliedAt: string; diff: unknown }
export type ExchangeRentSource = Extract<ExchangeRentAdjustment, { status: "posted" }> & {
  feeStartAt: string; feeEndAt: string; sourceDigest: string;
};
export type ExchangeRentAttributionPreview = {
  orderId: string; orderUpdatedAt: string; exchangeId: string; quoteLine: number; currency: string;
} & (
  { status: "pending"; reason: typeof EXCHANGE_ATTRIBUTION_PENDING[number] }
  | { status: "awaiting_review" | "not_posted" | "not_required" }
  | { status: "preview"; method: typeof EXCHANGE_RENT_METHOD; previewToken: string; source: ExchangeRentSource;
      assets: z.infer<typeof frozenShare>[]; rentalDelta: number }
);

export const exchangeRentAttributionSchema = z.object({
  orderId: assetProfileId, quoteId: assetProfileId, quoteLine: z.number().int().min(1).max(200), orderLineId: assetProfileId,
  exchangeId: assetProfileId, orderUpdatedAt: instant,
  currency: z.string().refine(code => RENTAL_CURRENCY_CODES.some(value => value === code)),
  method: z.literal(EXCHANGE_RENT_METHOD), previewToken: token, sourceDigest: token,
  rentalDelta: signedMoney, serviceDelta: signedMoney, totalDelta: signedMoney,
  chargeCode: z.string().min(1).max(191).nullable(), reviewId: assetProfileId.nullable(),
  feeStartAt: instant, feeEndAt: instant, appliedAt: instant, feeRecordedAt: instant,
  assets: z.array(frozenShare.extend({ amount: signedMoney })).min(1).max(400),
  recordedAt: instant, actorId: assetProfileId, operationId: rentOperationId, reason: z.string().trim().min(1).max(500)
}).strict().refine(row => new Set(row.assets.map(asset => asset.assetId)).size === row.assets.length
  && sumMoney(row.assets.map(asset => asset.amount)) === row.rentalDelta
  && sumMoney([row.rentalDelta, row.serviceDelta]) === row.totalDelta
  && Date.parse(row.feeStartAt) === Date.parse(row.appliedAt) && Date.parse(row.feeEndAt) > Date.parse(row.feeStartAt)
  && Date.parse(row.feeRecordedAt) >= Date.parse(row.appliedAt) && Date.parse(row.recordedAt) >= Date.parse(row.feeRecordedAt)
  && row.assets.every(asset => asset.weightMillis === asset.slices.reduce((sum, slice) => sum + Date.parse(slice.endAt) - Date.parse(slice.startAt), 0)
    && asset.slices.every(slice => Date.parse(slice.startAt) >= Date.parse(row.feeStartAt)
      && Date.parse(slice.endAt) <= Date.parse(row.feeEndAt) && Date.parse(slice.endAt) > Date.parse(slice.startAt))
    && (row.rentalDelta < 0 ? asset.amount <= 0 : asset.amount >= 0)));
export type ConfirmedExchangeRentAttribution = z.infer<typeof exchangeRentAttributionSchema>;
export const confirmExchangeRentSchema = z.object({ previewToken: token, operationId: rentOperationId,
  reason: z.string().trim().min(1).max(500), confirmed: z.literal(true) }).strict();
export type ConfirmExchangeRentInput = z.infer<typeof confirmExchangeRentSchema>;
export const exchangeRentReceiptSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("unknown") }),
  z.object({ status: z.literal("committed"), orderId: assetProfileId, exchangeId: assetProfileId,
    operationId: rentOperationId, previewToken: token }),
  z.object({ status: z.literal("rejected"), orderId: assetProfileId, exchangeId: assetProfileId,
    operationId: rentOperationId, message: z.string().min(1).max(500) })
]);
export type ExchangeRentReceipt = z.infer<typeof exchangeRentReceiptSchema>;

export function signedExchangeShares(delta: number, preview: AssetRentPreview) {
  if (preview.status !== "preview" || preview.amount !== Math.abs(delta)) return null;
  const assets = preview.assets.map(asset => ({ ...asset, amount: delta < 0 ? -asset.amount : asset.amount }));
  return sumMoney(assets.map(asset => asset.amount)) === delta ? assets : null;
}
