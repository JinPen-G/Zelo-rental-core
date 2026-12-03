/** Attribute the original effective extension fee, keeping rental, service and
 * fulfillment separate. Confirmation does not charge, refund or extend an order. */
import { z } from "zod";
import { assetProfileId } from "./asset-operating-profile";
import { RENTAL_CURRENCY_CODES } from "./contracts";
import { ASSET_RENT_PENDING } from "./order-asset-rent";
import { confirmedRentSchema, rentOperationId } from "./order-rent-confirmation";
import { roundMoney, sumMoney } from "./money";

export const EXTENSION_RENT_METHOD = "effective-extension-possession-ms-v1";
export const EXTENSION_RENT_PENDING = ["original_basis_unverified", "applied_charge_unverified",
  "fee_period_unverified", ...ASSET_RENT_PENDING] as const;
const instant = z.string().datetime({ offset: true });
const token = z.string().regex(/^[0-9a-f]{64}$/u);
const money = z.number().min(-9_999_999_999.99).max(9_999_999_999.99).refine(value => roundMoney(value) === value);
const count = z.number().int().min(1).max(200);
const frozenShare = confirmedRentSchema.innerType().shape.assets.element.extend({ amount: money });
const sourceLine = z.object({ quoteLine: count, orderLineId: assetProfileId, amount: money.nullable(), timeBased: z.boolean() }).strict();
export const extensionRentSourceSchema = z.object({
  extensionId: assetProfileId, sequence: z.number().int().positive(), mode: z.enum(["incremental", "original_total"]),
  feeStartAt: instant, feeEndAt: instant, effectiveAt: instant, feeRecordedAt: instant,
  rentalDelta: money, serviceDelta: money, fulfillmentDelta: money, totalDelta: money,
  chargeCodes: z.array(z.string().min(1).max(191)).max(1000), lines: z.array(sourceLine).max(200)
}).strict().refine(row => Date.parse(row.feeEndAt) > Date.parse(row.feeStartAt)
  && Date.parse(row.feeRecordedAt) >= Date.parse(row.effectiveAt)
  && sumMoney([row.rentalDelta, row.serviceDelta, row.fulfillmentDelta]) === row.totalDelta
  && new Set(row.lines.map(line => line.quoteLine)).size === row.lines.length
  && new Set(row.lines.map(line => line.orderLineId)).size === row.lines.length
  && new Set(row.chargeCodes).size === row.chargeCodes.length
  && (row.lines.some(line => line.amount === null) || sumMoney(row.lines.map(line => line.amount!)) === row.rentalDelta));
export type ExtensionRentSource = z.infer<typeof extensionRentSourceSchema>;
export type ExtensionRentObservation = { extensionId: string; sequence: number } & (
  { status: "inactive"; originalStatus: "pending_payment" | "cancelled" | "expired" }
  | { status: "pending"; reason: typeof EXTENSION_RENT_PENDING[number] }
  | { status: "awaiting_review" | "not_posted" }
  | { status: "available"; source: ExtensionRentSource }
);
export interface OrderExtensionRentSources {
  orderId: string; orderUpdatedAt: string; currency: string; extensions: ExtensionRentObservation[];
}
const attributedLine = z.object({ quoteLine: count, orderLineId: assetProfileId, amount: money,
  assets: z.array(frozenShare).min(1).max(400) }).strict();
export type ExtensionRentAttributedLine = z.infer<typeof attributedLine>;
export type ExtensionRentAttributionPreview = {
  orderId: string; orderUpdatedAt: string; extensionId: string; currency: string;
} & (
  { status: "pending"; reason: typeof EXTENSION_RENT_PENDING[number] }
  | { status: "inactive" | "awaiting_review" | "not_posted" | "not_required" }
  | { status: "preview"; method: typeof EXTENSION_RENT_METHOD; previewToken: string; sourceDigest: string;
      source: ExtensionRentSource; lines: ExtensionRentAttributedLine[] }
);
export const extensionRentAttributionSchema = z.object({
  orderId: assetProfileId, quoteId: assetProfileId, orderUpdatedAt: instant,
  currency: z.string().refine(code => RENTAL_CURRENCY_CODES.some(value => value === code)),
  method: z.literal(EXTENSION_RENT_METHOD), previewToken: token, sourceDigest: token,
  source: extensionRentSourceSchema, lines: z.array(attributedLine).min(1).max(200),
  recordedAt: instant, actorId: assetProfileId, operationId: rentOperationId, reason: z.string().trim().min(1).max(500)
}).strict().refine(row => Date.parse(row.recordedAt) >= Date.parse(row.source.feeRecordedAt)
  && row.source.lines.every(line => line.amount !== null)
  && row.lines.length === row.source.lines.filter(line => line.amount !== 0).length
  && row.lines.reduce((sum, line) => sum + line.assets.length, 0) <= 400
  && new Set(row.lines.map(line => line.quoteLine)).size === row.lines.length
  && sumMoney(row.lines.map(line => line.amount)) === row.source.rentalDelta
  && row.lines.every(line => row.source.lines.some(source => source.quoteLine === line.quoteLine
    && source.orderLineId === line.orderLineId && source.amount === line.amount)
    && new Set(line.assets.map(asset => asset.assetId)).size === line.assets.length
    && sumMoney(line.assets.map(asset => asset.amount)) === line.amount
    && line.assets.every(asset => (line.amount < 0 ? asset.amount <= 0 : asset.amount >= 0)
      && asset.weightMillis === asset.slices.reduce((sum, slice) => sum + Date.parse(slice.endAt) - Date.parse(slice.startAt), 0)
      && asset.slices.every(slice => Date.parse(slice.startAt) >= Date.parse(row.source.feeStartAt)
        && Date.parse(slice.endAt) <= Date.parse(row.source.feeEndAt) && Date.parse(slice.endAt) > Date.parse(slice.startAt)))));
export type ConfirmedExtensionRentAttribution = z.infer<typeof extensionRentAttributionSchema>;
export const confirmExtensionRentSchema = z.object({ previewToken: token, operationId: rentOperationId,
  reason: z.string().trim().min(1).max(500), confirmed: z.literal(true) }).strict();
export type ConfirmExtensionRentInput = z.infer<typeof confirmExtensionRentSchema>;
export const extensionRentReceiptSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("unknown") }),
  z.object({ status: z.literal("committed"), orderId: assetProfileId, extensionId: assetProfileId,
    operationId: rentOperationId, previewToken: token }),
  z.object({ status: z.literal("rejected"), orderId: assetProfileId, extensionId: assetProfileId,
    operationId: rentOperationId, message: z.string().min(1).max(500) })
]);
export type ExtensionRentReceipt = z.infer<typeof extensionRentReceiptSchema>;
