/** Validate applied exchange pricing and its persisted fee period. No current
 * rate, membership or client input creates a historical pricing source. */
import { type RentalOrder, type RentalOrderExchangeExecutionBasis } from "./contracts";
import { assertExchangePricingSegments } from "./exchange-pricing-source";
import { assertExchangeMembershipPricing } from "./exchange-membership";
import { assertExchangeCouponPricing } from "./exchange-coupon";
import { assertExchangeDiscountPricing } from "./exchange-discount";
import { exchangeRentAdjustment } from "./exchange-rent-adjustment";
import { z } from "zod";
import type { AppliedExchangeRentSource } from "./exchange-rent-attribution";
const instant = z.string().datetime({ offset: true });

/** Validate the persisted period and all original reduction receipts. No
 * current rate or membership setting participates in this observation. */
export function exchangeRentPeriod(order: Pick<RentalOrder, "id" | "chargeLines" | "feeReviews">,
  change: AppliedExchangeRentSource, quantity: number) {
  const posted = exchangeRentAdjustment(order, change);
  if (posted.status !== "posted") return posted;
  const unavailable = () => ({ exchangeId: change.id, orderLineId: change.orderLineId,
    status: "unresolved" as const, reason: "fee_period_unverified" as const });
  try {
    const raw = change.diff as { exchange?: { executionBasis?: RentalOrderExchangeExecutionBasis } } | null;
    const pricing = raw?.exchange?.executionBasis?.linePricing;
    if (!pricing || !Array.isArray(pricing.previousSegments) || !Array.isArray(pricing.segments)
      || !pricing.previousSegments.length || !pricing.segments.length) return unavailable();
    const startAt = pricing.previousSegments[0].startAt, endAt = pricing.previousSegments.at(-1)!.endAt;
    assertExchangePricingSegments(pricing.previousSegments, change.orderLineId, quantity, startAt, endAt, pricing.originalAmount);
    assertExchangePricingSegments(pricing.segments, change.orderLineId, quantity, startAt, endAt, pricing.replacementAmount);
    assertExchangeDiscountPricing(pricing); assertExchangeCouponPricing(pricing); assertExchangeMembershipPricing(pricing);
    const tail = pricing.segments.at(-1)!;
    if (!instant.safeParse(tail.startAt).success || !instant.safeParse(tail.endAt).success
      || Date.parse(tail.startAt) !== Date.parse(change.appliedAt)
      || pricing.segments.slice(0, -1).some(segment => Date.parse(segment.endAt) > Date.parse(change.appliedAt))
      || ["usage", "package"].includes(tail.rate.unit)) return unavailable();
    return { ...posted, feeStartAt: change.appliedAt, feeEndAt: tail.endAt };
  } catch { return unavailable(); }
}
