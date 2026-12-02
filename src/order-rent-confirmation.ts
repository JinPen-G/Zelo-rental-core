import { z } from "zod";
import { assetProfileId } from "./asset-operating-profile";
import { RENTAL_CURRENCY_CODES } from "./contracts";
import { ASSET_RENT_METHOD } from "./order-asset-rent";

export const RENTAL_REVENUE_CONFIRM = "rental-core:asset:revenue:confirm";
export const rentOperationId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/u);
const token = z.string().regex(/^[0-9a-f]{64}$/u);
const quoteLine = z.number().int().min(1).max(200);
const instant = z.string().datetime({ offset: true });
const money = z.number().min(0).max(9_999_999_999.99).refine(value => Math.round(value * 100) / 100 === value);

const share = z.object({
  assetId: assetProfileId, assetNo: z.string().max(191).nullable(),
  weightMillis: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  amount: money, roundingCent: z.union([z.literal(0), z.literal(1)]),
  slices: z.array(z.object({
    allocationId: assetProfileId, startAt: instant, endAt: instant, quantity: z.literal(1),
    pickupBatchId: assetProfileId, returnId: z.string().min(1).max(191),
    returnKind: z.enum(["return_receipt", "carrier_handoff", "return_disposition"])
  }).strict()).min(1).max(400)
}).strict();

export const confirmedRentSchema = z.object({
  orderId: assetProfileId, orderLineId: assetProfileId, quoteId: assetProfileId, quoteLine,
  orderUpdatedAt: instant, previewToken: token,
  currency: z.string().refine(code => RENTAL_CURRENCY_CODES.some(value => value === code)),
  method: z.literal(ASSET_RENT_METHOD), amount: money, feeStartAt: instant, feeEndAt: instant,
  assets: z.array(share).min(1).max(400),
  recordedAt: instant, actorId: assetProfileId, reason: z.string().trim().min(1).max(500)
}).strict().refine(record => new Set(record.assets.map(asset => asset.assetId)).size === record.assets.length
  && record.assets.reduce((sum, asset) => sum + Math.round(asset.amount * 100), 0) === Math.round(record.amount * 100));
export type ConfirmedRent = z.infer<typeof confirmedRentSchema>;

export const confirmRentSchema = z.object({ quoteLine, previewToken: token, operationId: rentOperationId,
  reason: z.string().trim().min(1).max(500), confirmed: z.literal(true) }).strict();
export type ConfirmRentInput = z.infer<typeof confirmRentSchema>;
export const rentConfirmationReceiptSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("unknown") }),
  z.object({ status: z.literal("committed"), orderId: assetProfileId, quoteLine, operationId: rentOperationId, previewToken: token }),
  z.object({ status: z.literal("rejected"), orderId: assetProfileId, quoteLine, operationId: rentOperationId, message: z.string().min(1).max(500) })
]);
export type RentConfirmationReceipt = z.infer<typeof rentConfirmationReceiptSchema>;
