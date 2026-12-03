
import { z } from "zod";
import { assetProfileId } from "./asset-operating-profile";
import type { RentalOrder } from "./contracts";
import { sumMoney } from "./money";

const instant = z.string().datetime({ offset: true });
const money = z.number().min(-9_999_999_999.99).max(9_999_999_999.99)
  .refine(value => Math.round(value * 100) / 100 === value);
const nonnegative = money.refine(value => value >= 0);
const segment = z.object({
  orderLineId: assetProfileId, amount: nonnegative,
  membershipBenefit: z.unknown().optional(), couponBenefit: z.unknown().optional(),
  discountBenefit: z.unknown().optional(), discountLayers: z.unknown().optional()
});
const benefit = z.object({
  version: z.union([z.literal(1), z.literal(2)]), originalReduction: nonnegative, replacementReduction: nonnegative,
  originalNetAmount: nonnegative, replacementNetAmount: nonnegative
});
const exchangeBasis = z.object({
  effectiveFrom: instant,
  linePricing: z.object({
    version: z.literal(1), orderLineId: assetProfileId, originalAmount: nonnegative, replacementAmount: nonnegative,
    previousSegments: z.array(segment).min(1).max(400), segments: z.array(segment).min(1).max(400),
    membershipPricing: benefit.optional(), couponPricing: benefit.optional(), discountPricing: benefit.optional()
  })
});
const diffShape = z.object({
  differenceAmount: money,
  exchange: z.object({
    orderLineId: assetProfileId, originalAmount: nonnegative, replacementAmount: nonnegative, executionBasis: exchangeBasis
  }),
  addedServices: z.array(z.object({ occurrenceId: assetProfileId, exchangeId: assetProfileId, amount: nonnegative })).max(100),
  cancelledServices: z.array(z.object({ occurrenceId: assetProfileId, refundAmount: nonnegative })).max(100)
});

export interface OrderExchangeRentAdjustments {
  orderId: string;
  orderUpdatedAt: string;
  currency: string;
  adjustments: (ExchangeRentAdjustment & { quoteLine: number })[];
}

interface AppliedExchange {
  id: string;
  orderLineId: string;
  appliedAt: string;
  diff: unknown;
}
type ResultBase = { exchangeId: string; orderLineId: string };
export type ExchangeRentAdjustment = ResultBase & (
  { status: "unresolved"; reason: "original_basis_unverified" | "applied_charge_unverified" | "mixed_review_unallocated" }
  | { status: "awaiting_review" | "not_posted" }
  | { status: "posted"; rentalDelta: number; serviceDelta: number; totalDelta: number;
      appliedAt: string; recordedAt: string; chargeCode: string | null; reviewId: string | null }
);

/** Reconcile the structured, applied exchange and the original fee ledger.
 * A quote difference alone or a pending approval does not change earnings. */
export function exchangeRentAdjustment(order: Pick<RentalOrder, "id" | "chargeLines" | "feeReviews">,
  change: AppliedExchange): ExchangeRentAdjustment {
  const result = { exchangeId: change.id, orderLineId: change.orderLineId };
  const unresolved = (reason: Extract<ExchangeRentAdjustment, { status: "unresolved" }>["reason"]): ExchangeRentAdjustment =>
    ({ ...result, status: "unresolved", reason });
  const parsed = diffShape.safeParse(change.diff);
  if (!parsed.success || !instant.safeParse(change.appliedAt).success) return unresolved("original_basis_unverified");
  const { differenceAmount, exchange, addedServices, cancelledServices } = parsed.data;
  const { effectiveFrom, linePricing: price } = exchange.executionBasis;
  if (exchange.orderLineId !== change.orderLineId || price.orderLineId !== change.orderLineId
    || exchange.originalAmount !== price.originalAmount || exchange.replacementAmount !== price.replacementAmount
    || Date.parse(effectiveFrom) !== Date.parse(change.appliedAt)
    || addedServices.some(row => row.exchangeId !== change.id)
    || new Set([...addedServices, ...cancelledServices].map(row => row.occurrenceId)).size !== addedServices.length + cancelledServices.length)
    return unresolved("original_basis_unverified");
  const segments = [...price.previousSegments, ...price.segments];
  if (segments.some(row => row.orderLineId !== change.orderLineId)
    || sumMoney(price.previousSegments.map(row => row.amount)) !== price.originalAmount
    || sumMoney(price.segments.map(row => row.amount)) !== price.replacementAmount)
    return unresolved("original_basis_unverified");
  const reductions = [
    { receipt: price.membershipPricing, marked: segments.some(row => row.membershipBenefit !== undefined), allowsLayers: false },
    { receipt: price.couponPricing, marked: segments.some(row => row.couponBenefit !== undefined), allowsLayers: false },
    { receipt: price.discountPricing, marked: segments.some(row => row.discountBenefit !== undefined || row.discountLayers !== undefined), allowsLayers: true }
  ];
  if (reductions.some(({ receipt, marked, allowsLayers }) => receipt
    ? (!allowsLayers && receipt.version !== 1 || sumMoney([price.originalAmount, -receipt.originalReduction]) !== receipt.originalNetAmount
      || sumMoney([price.replacementAmount, -receipt.replacementReduction]) !== receipt.replacementNetAmount)
    : marked)) return unresolved("original_basis_unverified");
  const originalNet = sumMoney([price.originalAmount, ...reductions.map(({ receipt }) => -(receipt?.originalReduction ?? 0))]);
  const replacementNet = sumMoney([price.replacementAmount, ...reductions.map(({ receipt }) => -(receipt?.replacementReduction ?? 0))]);
  const rent = sumMoney([replacementNet, -originalNet]);
  const services = sumMoney([...addedServices.map(row => row.amount), ...cancelledServices.map(row => -row.refundAmount)]);
  if (originalNet < 0 || replacementNet < 0 || sumMoney([rent, services]) !== differenceAmount)
    return unresolved("original_basis_unverified");

  const increaseCode = `exchange:${change.id}`, decreaseCode = `early_return_refund:${order.id}:${change.id}`;
  const posted = order.chargeLines.filter(row => row.code === increaseCode || row.code === decreaseCode);
  const reviews = (order.feeReviews ?? []).filter(row => row.type === "early_return_refund" && row.sourceId === change.id);
  const view = (rentalDelta: number, serviceDelta: number, totalDelta: number, chargeCode: string | null,
    recordedAt: string, reviewId: string | null): ExchangeRentAdjustment =>
    ({ ...result, status: "posted", rentalDelta, serviceDelta, totalDelta, chargeCode, appliedAt: change.appliedAt, recordedAt, reviewId });

  if (differenceAmount >= 0) {
    if (reviews.length || (differenceAmount ? posted.length !== 1 || posted[0].code !== increaseCode
      || posted[0].type !== "order_change" || posted[0].amount !== differenceAmount : posted.length !== 0))
      return unresolved("applied_charge_unverified");
    return view(rent, services, differenceAmount, differenceAmount ? increaseCode : null, change.appliedAt, null);
  }

  const [review] = reviews;
  if (reviews.length !== 1 || review.suggestedAmount !== -differenceAmount || !assetProfileId.safeParse(review.id).success)
    return unresolved("applied_charge_unverified");
  if (review.status === "pending" || review.status === "rejected" || review.status === "approved" && review.decidedAmount === 0) {
    if (posted.length) return unresolved("applied_charge_unverified");
    return { ...result, status: review.status === "pending" ? "awaiting_review" : "not_posted" };
  }
  const amount = nonnegative.safeParse(review.decidedAmount), recordedAt = instant.safeParse(review.reviewedAt);
  if (review.status !== "approved" || !amount.success || amount.data <= 0 || amount.data > -differenceAmount
    || !recordedAt.success || Date.parse(recordedAt.data) < Date.parse(change.appliedAt) || posted.length !== 1
    || posted[0].code !== decreaseCode || posted[0].type !== "early_return_refund" || posted[0].amount !== -amount.data)
    return unresolved("applied_charge_unverified");
  if (amount.data === -differenceAmount) return view(rent, services, -amount.data, decreaseCode, recordedAt.data, review.id);
  // Part of a combined adjustment only has a posted total. No rent/service
  // breakdown survives a partial ruling unless the original difference was pure.
  if (services !== 0 || addedServices.length || cancelledServices.length) return unresolved("mixed_review_unallocated");
  return view(-amount.data, 0, -amount.data, decreaseCode, recordedAt.data, review.id);
}
