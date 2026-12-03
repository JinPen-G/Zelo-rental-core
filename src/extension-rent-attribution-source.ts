/** Observe original extension receipts and their actual fee journal. No current
 * price or discount is evaluated. Approved-reduction ids carry historical causality. */
import { z } from "zod";
import { assetProfileId } from "./asset-operating-profile";
import { shiftedCarrierDueAt } from "./carrier-shipment";
import { RENTAL_PRICING_UNIT_CODES, type RentalOrder, type RentalOrderExtension, type RentalQuoteSnapshotV1 } from "./contracts";
import { assertIncrementalPricingSnapshot } from "./exchange-pricing-source";
import { extensionRentSourceSchema, type ExtensionRentObservation, type ExtensionRentSource } from "./extension-rent-attribution";
import { roundMoney, sumMoney } from "./money";
import { originalRentBasis, type OrderRentBasis } from "./order-rent-basis";
import { assertOriginalTotalExtensionLedger, assertOriginalTotalExtensionReceipts } from "./repricing-context";

const amount = z.number().min(0).max(9_999_999_999.99).refine(value => roundMoney(value) === value);
const instant = z.string().datetime({ offset: true });
const originSchema = z.object({
  rentalAmount: amount, serviceAmount: amount, fulfillmentAmount: amount, discountAmount: amount, couponAmount: amount, payableAmount: amount,
  request: z.object({ lines: z.array(z.object({ itemGroupId: assetProfileId, pricingGroupId: assetProfileId.nullish(),
    quantity: z.number().int().positive() })).min(1).max(200) }),
  chargeLines: z.array(z.unknown()).max(1000), rentalLineAmounts: z.unknown().optional(),
  discountEvaluations: z.array(z.unknown()).max(200).nullish(), couponEvaluation: z.unknown().optional(),
  membershipBenefitEvaluations: z.array(z.unknown()).max(200).nullish()
});
const deductions = z.object({
  plans: z.array(z.object({ applied: z.boolean(), planId: assetProfileId, planVersion: z.string().min(1).max(191),
    appliesTo: z.enum(["rental", "service", "fulfillment"]), discountAmount: amount })).max(200).nullish(),
  coupon: z.object({ couponId: assetProfileId, templateVersion: z.string().min(1).max(191),
    appliesTo: z.enum(["rental", "service", "fulfillment"]), discountAmount: amount }).nullish(),
  members: z.array(z.object({ type: z.string(), appliesTo: z.string(), appliedAmount: amount,
    planId: assetProfileId, planVersionId: z.string().min(1).max(191) })).max(200).nullish()
});
type Origin = z.infer<typeof originSchema>;
type NetSnapshot = { basis: OrderRentBasis; service: number; fulfillment: number };

function netSnapshot(workspaceId: string, header: OrderRentBasis, value: Origin, extension?: { addedServiceAmount: number }): NetSnapshot | undefined {
  const input = { rentalAmount: value.rentalAmount, discountAmount: value.discountAmount, couponAmount: value.couponAmount,
    lines: value.request.lines, charges: value.chargeLines, targetAmounts: value.rentalLineAmounts,
    plans: value.discountEvaluations, coupon: value.couponEvaluation, members: value.membershipBenefitEvaluations };
  const parsed = deductions.safeParse(input);
  if (!parsed.success) return;
  const charges = z.array(z.object({ type: z.string(), amount: z.number().finite() })).max(1000).safeParse(value.chargeLines);
  if (!charges.success) return;
  if (extension) {
    // The original full-period producer stores all rental lines but only this
    // extension's new service lines here. Frozen evaluations and aggregate
    // amounts describe the other fees; the original receipt chain checks them.
    // Adapt those evaluations for the shared net-rent validator, without
    // pretending these derived deduction rows are persisted journal entries.
    if (charges.data.some(row => !["rental", "service"].includes(row.type))
      || sumMoney(charges.data.filter(row => row.type === "service").map(row => row.amount)) !== extension.addedServiceAmount) return;
    const derived: { code: string; type: string; amount: number; sourceId: string; sourceVersion: string }[] = [];
    const append = (prefix: string, type: string, amount: number, sourceId: string, sourceVersion: string) => {
      if (amount) derived.push({ code: `${prefix}${sourceId}`, type, amount: -amount, sourceId, sourceVersion });
    };
    for (const row of parsed.data.plans ?? []) if (row.applied) append("discount:", "discount", row.discountAmount, row.planId, row.planVersion);
    const coupon = parsed.data.coupon;
    if (coupon) append("coupon:", "coupon", coupon.discountAmount, coupon.couponId, coupon.templateVersion);
    for (const row of parsed.data.members ?? []) if (["rental_discount", "service_benefit"].includes(row.type))
      append(`membership:${row.type}:`, "discount", row.appliedAmount, row.planId, row.planVersionId);
    input.charges = [...value.chargeLines, ...derived];
  } else if (sumMoney(charges.data.filter(row => row.type === "service").map(row => row.amount)) !== value.serviceAmount
    || sumMoney(charges.data.filter(row => row.type === "fulfillment").map(row => row.amount)) !== value.fulfillmentAmount) return;
  const basis = originalRentBasis(workspaceId, header, input);
  if (basis.status !== "available") return;
  const data = parsed.data;
  const reduction = (target: "service" | "fulfillment") => sumMoney([
    ...(data.plans ?? []).filter(row => row.applied && row.appliesTo === target).map(row => row.discountAmount),
    data.coupon?.appliesTo === target ? data.coupon.discountAmount : 0,
    ...(data.members ?? []).filter(row => row.type === "service_benefit" && row.appliesTo === target).map(row => row.appliedAmount)
  ]);
  const service = sumMoney([value.serviceAmount, -reduction("service")]), fulfillment = sumMoney([value.fulfillmentAmount, -reduction("fulfillment")]);
  if (service < 0 || fulfillment < 0 || sumMoney([basis.net!, service, fulfillment]) !== value.payableAmount) return;
  return { basis, service, fulfillment };
}

/** A full-period repricing difference acts over its original full billed period;
 * an incremental receipt acts only over its newly billed period. Neither is cash. */
export function observeExtensionRent(workspaceId: string, order: RentalOrder, base: OrderRentBasis, originalValue: unknown,
  rows: readonly RentalOrderExtension[], appliedExchanges: readonly { id: string; orderLineId: string }[] = []): ExtensionRentObservation[] {
  const pending = (row: RentalOrderExtension, reason: Extract<ExtensionRentObservation, { status: "pending" }>["reason"] = "original_basis_unverified"):
    ExtensionRentObservation => ({ extensionId: row.id, sequence: row.sequence, status: "pending", reason });
  const origin = originSchema.safeParse(originalValue);
  const initial = origin.success ? netSnapshot(workspaceId, base, origin.data) : undefined;
  const effective = rows.filter(row => row.status === "effective");
  const validHeader = rows.length <= 100 && new Set(rows.map(row => row.id)).size === rows.length
    && new Set(rows.map(row => row.sequence)).size === rows.length && rows.every(row => assetProfileId.safeParse(row.id).success
      && row.orderId === order.id && row.tenantId === order.tenantId && row.workspaceId === workspaceId
      && Number.isInteger(row.sequence) && row.sequence > 0 && row.currency === order.currency);
  const inactive = (row: RentalOrderExtension): ExtensionRentObservation => row.status === "pending_payment" || row.status === "cancelled" || row.status === "expired"
    ? { extensionId: row.id, sequence: row.sequence, status: "inactive", originalStatus: row.status } : pending(row);
  if (!validHeader || !origin.success || !initial || base.status !== "available" || base.lineLinkStatus !== "available"
    || base.quoteId !== order.quoteId || initial.basis.net !== base.net) return rows.map(row => row.status === "effective" ? pending(row) : inactive(row));
  const quotedLines = base.groups.flatMap(group => group.lines).sort((a, b) => a.quoteLine - b.quoteLine);
  const initialLines = initial.basis.groups.flatMap(group => group.lines).sort((a, b) => a.quoteLine - b.quoteLine);
  if (quotedLines.length !== initialLines.length || quotedLines.some((line, index) => line.itemGroupId !== initialLines[index].itemGroupId
    || line.quantity !== initialLines[index].quantity || line.gross !== initialLines[index].gross || line.net !== initialLines[index].net))
    return rows.map(row => row.status === "effective" ? pending(row) : inactive(row));
  const fullMode = effective.every(row => row.pricingSnapshot !== undefined);
  const incrementalMode = effective.every(row => row.pricingSnapshot === undefined);
  const feeOrigin = order.fulfillmentMode === "carrier_shipping" ? order.actualRentalStartAt : order.startAt;
  const originalDue = order.fulfillmentMode === "carrier_shipping" && feeOrigin
    ? shiftedCarrierDueAt(order, feeOrigin) : order.endAt;
  if (!feeOrigin || !instant.safeParse(feeOrigin).success || !originalDue || !instant.safeParse(originalDue).success)
    return rows.map(row => row.status === "effective" ? pending(row, "fee_period_unverified") : inactive(row));
  try {
    if (!fullMode && !incrementalMode || !feeOrigin || !instant.safeParse(feeOrigin).success) throw new Error("Unverified pricing mode");
    if (Date.parse(effective.at(-1)?.newEndAt ?? originalDue) !== Date.parse(order.effectiveEndAt ?? originalDue))
      throw new Error("Missing effective successor");
    const balance = fullMode ? assertOriginalTotalExtensionReceipts(order.tenantId, workspaceId,
      { id: order.id, endAt: originalDue }, order.effectiveEndAt ?? originalDue, order.currency, effective,
      origin.data as unknown as Pick<RentalQuoteSnapshotV1, "rentalAmount" | "serviceAmount" | "fulfillmentAmount" | "payableAmount" | "request">)
      : sumMoney([order.payableAmount, ...effective.map(row => row.payableAmount)]);
    assertOriginalTotalExtensionLedger(order, effective, balance);
  } catch { return rows.map(row => row.status === "effective" ? pending(row, "applied_charge_unverified") : inactive(row)); }

  const computed = new Map<string, ExtensionRentSource>();
  let cursor = Date.parse(originalDue);
  return rows.map(row => {
    if (row.status !== "effective") return inactive(row);
    try {
      if (!instant.safeParse(row.originalEndAt).success || !instant.safeParse(row.newEndAt).success || Date.parse(row.originalEndAt) !== cursor
        || Date.parse(row.newEndAt) <= cursor || !instant.safeParse(row.effectiveAt).success || !instant.safeParse(row.createdAt).success
        || Date.parse(row.effectiveAt!) < Date.parse(row.createdAt)) throw new Error("Unverified effective period");
      cursor = Date.parse(row.newEndAt);
      const prefix = `extension:${row.sequence}:`, charges = order.chargeLines.filter(charge => charge.code.startsWith(prefix));
      let source: ExtensionRentSource;
      if (row.pricingSnapshot) {
        const snapshot = row.pricingSnapshot;
        const repriced = netSnapshot(workspaceId, base, { ...origin.data, rentalAmount: snapshot.recalculatedRentalAmount,
          serviceAmount: snapshot.recalculatedServiceAmount, discountAmount: snapshot.recalculatedDiscountAmount,
          couponAmount: snapshot.recalculatedCouponAmount, payableAmount: snapshot.recalculatedPayableAmount,
          chargeLines: snapshot.fullChargeLines, rentalLineAmounts: snapshot.rentalLineAmounts,
          discountEvaluations: snapshot.discountEvaluations, couponEvaluation: snapshot.couponEvaluation,
          membershipBenefitEvaluations: snapshot.membershipBenefitEvaluations }, { addedServiceAmount: row.serviceAmount });
        if (!repriced || !instant.safeParse(feeOrigin).success) throw new Error("Unverified net repricing");
        const consumed = new Set(snapshot.balanceBasis?.approvedReductionExtensionIds ?? []);
        const prior = effective.filter(previous => previous.sequence < row.sequence
          && (previous.pricingSnapshot!.differenceAmount >= 0 || consumed.has(previous.id))).map(previous => computed.get(previous.id));
        if (prior.some(value => !value)) throw new Error("Missing causal predecessor");
        // Null per-line attribution cannot be repaired with an arbitrary split,
        // including when a previous repricing shares a pricing-group discount.
        const lines = quotedLines.map(line => {
          const full = repriced.basis.groups.flatMap(group => group.lines).find(value => value.quoteLine === line.quoteLine);
          const earlier = prior.map(value => value!.lines.find(value => value.quoteLine === line.quoteLine)?.amount);
          const unresolved = line.net === null || full?.net === null || !full || earlier.some(value => value === null || value === undefined);
          const target = base.groups.find(group => group.lines.some(value => value.quoteLine === line.quoteLine))?.targetId;
          const rates = row.rateSnapshot.filter(rate => (rate.pricingGroupId ?? rate.itemGroupId) === target);
          return { quoteLine: line.quoteLine, orderLineId: line.originalOrderLineId!,
            amount: unresolved ? null : sumMoney([full.net!, -line.net!, ...earlier.map(value => -value!)]),
            timeBased: rates.length > 0 && rates.every(rate => RENTAL_PRICING_UNIT_CODES.includes(rate.unit) && !["usage", "package"].includes(rate.unit)) };
        });
        const rentalDelta = sumMoney([repriced.basis.net!, -initial.basis.net!, ...prior.map(value => -value!.rentalDelta)]);
        const serviceDelta = sumMoney([repriced.service, -initial.service, ...prior.map(value => -value!.serviceDelta)]);
        const fulfillmentDelta = sumMoney([repriced.fulfillment, -initial.fulfillment, ...prior.map(value => -value!.fulfillmentDelta)]);
        const totalDelta = snapshot.differenceAmount;
        source = extensionRentSourceSchema.parse({ extensionId: row.id, sequence: row.sequence, mode: "original_total",
          feeStartAt: feeOrigin, feeEndAt: row.newEndAt, effectiveAt: row.effectiveAt, feeRecordedAt: snapshot.refundReview?.status === "approved"
            ? snapshot.refundReview.reviewedAt : row.effectiveAt, rentalDelta, serviceDelta, fulfillmentDelta, totalDelta,
          chargeCodes: charges.map(charge => charge.code), lines });
        computed.set(row.id, source);
        if (totalDelta < 0 && snapshot.refundReview?.status !== "approved") return { extensionId: row.id, sequence: row.sequence,
          status: snapshot.refundReview?.status === "pending" ? "awaiting_review" : "not_posted" };
      } else {
        const pricing = row.executionBasis?.incrementalPricing;
        if (row.executionBasis?.pricingMode !== "incremental" || !pricing) return pending(row);
        assertIncrementalPricingSnapshot(pricing, row.rentalAmount, row.billableUnits);
        if (pricing.startAt !== row.originalEndAt || pricing.endAt !== row.newEndAt || pricing.context.calendars.some(calendar => calendar.tenantId !== order.tenantId))
          throw new Error("Unverified incremental scope");
        const lines = pricing.lines.map(line => {
          const original = quotedLines.find(value => value.originalOrderLineId === line.orderLineId);
          if (!original || line.quantity !== original.quantity) throw new Error("Unlinked original fee line");
          if (line.exchangeId !== undefined && !appliedExchanges.some(change => change.id === line.exchangeId && change.orderLineId === line.orderLineId)
            || line.itemGroupId !== original.itemGroupId && line.exchangeId === undefined) throw new Error("Unverified exchange pricing reference");
          const rates = row.rateSnapshot.filter(rate => (rate.pricingGroupId ?? rate.itemGroupId) === (line.pricingGroupId ?? line.itemGroupId)
            && rate.unit === line.pricingUnit);
          if (rates.length !== 1) throw new Error("Unverified original rate reference");
          return { quoteLine: original.quoteLine, orderLineId: line.orderLineId!, amount: line.amount,
            timeBased: !["usage", "package"].includes(line.pricingUnit) };
        });
        source = extensionRentSourceSchema.parse({ extensionId: row.id, sequence: row.sequence, mode: "incremental",
          feeStartAt: row.originalEndAt, feeEndAt: row.newEndAt, effectiveAt: row.effectiveAt, feeRecordedAt: row.effectiveAt,
          rentalDelta: row.rentalAmount, serviceDelta: row.serviceAmount, fulfillmentDelta: 0, totalDelta: row.payableAmount,
          chargeCodes: charges.map(charge => charge.code), lines });
        computed.set(row.id, source);
      }
      return { extensionId: row.id, sequence: row.sequence, status: "available", source };
    } catch { return pending(row); }
  });
}
