import { z } from "zod";
import { assetProfileId } from "./asset-operating-profile";
import { RENTAL_CURRENCY_CODES } from "./contracts";
import { roundMoney, sumMoney } from "./money";
import type { AssetRentPreview } from "./order-asset-rent";

export const RENTAL_REVENUE_VIEW = "rental-core:asset:revenue:view";
const money = z.number().min(0).max(9_999_999_999.99).refine(value => roundMoney(value) === value);
const text = z.string().min(1).max(191);
const amounts = z.record(assetProfileId, money).refine(value => Object.keys(value).length <= 200);
const target = z.enum(["rental", "service", "fulfillment"]);
const original = z.object({
  rentalAmount: money, discountAmount: money, couponAmount: money,
  lines: z.array(z.object({ itemGroupId: assetProfileId, pricingGroupId: assetProfileId.nullish(), quantity: z.number().int().positive().max(2_147_483_647) })).min(1).max(200),
  charges: z.array(z.object({ code: text, name: z.string().min(1).max(500).nullish(), type: text, amount: z.number().finite(), sourceId: text.nullish(), sourceVersion: text.nullish() })).max(1000),
  targetAmounts: amounts.nullish(),
  plans: z.array(z.object({ applied: z.boolean(), planId: text, planVersion: text, workspaceId: text, appliesTo: target,
    discountAmount: money, rentalAllocations: amounts.optional() })).max(200).nullish(),
  coupon: z.object({ couponId: text, templateVersion: text, appliesTo: target, discountAmount: money, rentalAllocations: amounts.optional() }).nullish(),
  members: z.array(z.object({ appliesTo: text, type: text, appliedAmount: money, planId: text, planVersionId: text, allocations: amounts.optional() })).max(200).nullish()
});
export interface RentBasisLine {
  quoteLine: number; itemGroupId: string; quantity: number; gross: number; net: number | null; originalOrderLineId: string | null;
}
export interface RentBasisGroup {
  targetId: string;
  label: string | null;
  gross: number;
  marketing: number;
  coupon: number;
  membership: number;
  net: number;
  lines: RentBasisLine[];
}
export interface OrderRentBasis {
  orderId: string; quoteId: string; quoteNo: string; currency: string; orderUpdatedAt: string;
  status: "available" | "source_missing" | "source_conflict"; gross: number | null; net: number | null; groups: RentBasisGroup[];
  lineLinkStatus: "available" | "source_missing" | "source_conflict";
  assetAttributions: AssetRentPreview[];
  previewTokens: Record<number, string>;
}

const orderChargeLink = z.object({ type: text, code: text, amount: z.number().finite(), originalOrderLineId: assetProfileId.optional() });
type OriginalRentalCharge = Pick<z.infer<typeof orderChargeLink>, "code" | "amount">;

function readOrderChargeLinks(quotedRent: readonly OriginalRentalCharge[], input: unknown,
  knownLineIds: readonly string[]): { status: OrderRentBasis["lineLinkStatus"]; ids: string[] } {
  if (input === undefined) return { status: "source_missing", ids: [] };
  const invalid = () => ({ status: "source_conflict" as const, ids: [] });
  const parsed = z.array(orderChargeLink).max(1000).safeParse(input);
  if (!parsed.success) return invalid();
  if (parsed.data.some(charge => charge.type !== "rental" && charge.originalOrderLineId !== undefined)) return invalid();
  const rent = parsed.data.filter(charge => charge.type === "rental");
  if (!rent.some(charge => charge.originalOrderLineId !== undefined)) return { status: "source_missing", ids: [] };
  if (rent.length !== quotedRent.length || rent.some((charge, index) =>
    charge.code !== quotedRent[index].code || charge.amount !== quotedRent[index].amount)) return invalid();
  const ids = rent.map(charge => charge.originalOrderLineId);
  const known = new Set(knownLineIds);
  if (!ids.every((id): id is string => id !== undefined && known.has(id)) || new Set(ids).size !== ids.length) return invalid();
  return { status: "available", ids };
}

export function originalRentBasis(workspaceId: string, header: Pick<OrderRentBasis,"orderId" | "quoteId" | "quoteNo" | "currency" | "orderUpdatedAt">,
  input: unknown, orderCharges?: unknown, orderLineIds: readonly string[] = []): OrderRentBasis {
  const unavailable = (status: "source_missing" | "source_conflict"): OrderRentBasis =>
    ({ ...header, status, lineLinkStatus: status, gross: null, net: null, groups: [], assetAttributions: [], previewTokens: {} });
  if (input == null) return unavailable("source_missing");
  const parsed = original.safeParse(input);
  if (!parsed.success || !RENTAL_CURRENCY_CODES.some(code => code === header.currency)) return unavailable("source_conflict");
  const source = parsed.data, rental = source.charges.filter(row => row.type === "rental");
  if (rental.length !== source.lines.length || rental.some(row => !row.code.startsWith("rental:") || !money.safeParse(row.amount).success)
    || sumMoney(rental.map(row => row.amount)) !== source.rentalAmount) return unavailable("source_conflict");
  const links = readOrderChargeLinks(rental, orderCharges, orderLineIds);
  // The original producer writes one rental charge per requested line in the same order.
  const groups = new Map<string, RentBasisGroup>();
  for (const [index, line] of source.lines.entries()) {
    const targetId = line.pricingGroupId ?? line.itemGroupId;
    const charge = rental[index];
    const group = groups.get(targetId) ?? {
      targetId, label: charge.name ?? null, gross: 0, marketing: 0, coupon: 0, membership: 0, net: 0, lines: []
    };
    const gross = charge.amount;
    if (charge.name && group.label !== charge.name) group.label = null;
    group.gross = sumMoney([group.gross, gross]);
    group.lines.push({ quoteLine: index + 1, itemGroupId: line.itemGroupId, quantity: line.quantity, gross, net: null,
      originalOrderLineId: links.ids[index] ?? null });
    groups.set(targetId, group);
  }
  const targetAmounts = source.targetAmounts;
  if (targetAmounts && (Object.keys(targetAmounts).length !== groups.size ||
    [...groups.values()].some(group => !Object.hasOwn(targetAmounts, group.targetId) || targetAmounts[group.targetId] !== group.gross)))
    return unavailable("source_conflict");
  const charges = source.charges.filter(line => ["discount","coupon"].includes(line.type));
  if (charges.some(line => !money.safeParse(-line.amount).success) ||
    sumMoney(charges.filter(line => line.type === "discount").map(line => -line.amount)) !== source.discountAmount ||
    sumMoney(charges.filter(line => line.type === "coupon").map(line => -line.amount)) !== source.couponAmount) return unavailable("source_conflict");
  const pending = new Set(charges);
  const apply = (id: string, version: string, type: "discount" | "coupon", category: "marketing" | "coupon" | "membership",
    scope: string, amount: number, allocations?: Record<string, number>) => {
    if (amount === 0) return true;
    const prefix = category === "marketing" ? "discount:" : category === "coupon" ? "coupon:"
      : scope === "rental" ? "membership:rental_discount:" : "membership:service_benefit:";
    const matches = [...pending].filter(line => line.type === type && line.sourceId === id && line.sourceVersion === version
      && line.amount === -amount && line.code.startsWith(prefix));
    if (matches.length !== 1) return false;
    pending.delete(matches[0]);
    if (scope !== "rental") return true;
    if (!allocations || sumMoney(Object.values(allocations)) !== amount) return false;
    for (const [targetId, reduction] of Object.entries(allocations)) {
      const group = groups.get(targetId);
      if (!group) return false;
      group[category] = sumMoney([group[category], reduction]);
    }
    return true;
  };
  for (const row of source.plans ?? []) {
    if (row.applied && (row.workspaceId !== workspaceId || !apply(row.planId,row.planVersion,"discount","marketing",row.appliesTo,row.discountAmount,row.rentalAllocations)))
      return unavailable("source_conflict");
  }
  if (source.coupon && !apply(source.coupon.couponId,source.coupon.templateVersion,"coupon","coupon",source.coupon.appliesTo,source.coupon.discountAmount,source.coupon.rentalAllocations))
    return unavailable("source_conflict");
  for (const row of source.members ?? []) {
    if (row.type !== "rental_discount" && row.type !== "service_benefit") continue;
    const scope = row.type === "rental_discount" ? "rental" : "service";
    if (row.appliesTo !== scope || !apply(row.planId, row.planVersionId, "discount", "membership", scope, row.appliedAmount, row.allocations))
      return unavailable("source_conflict");
  }
  if ([...pending].some(row => row.amount !== 0)) return unavailable("source_missing");
  for (const group of groups.values()) {
    group.net = sumMoney([group.gross, -group.marketing, -group.coupon, -group.membership]);
    if (group.net < 0) return unavailable("source_conflict");
    for (const row of group.lines) {
      if (group.lines.length === 1) row.net = group.net;
      else if (group.gross === group.net) row.net = row.gross;
      else if (row.gross === 0 || group.net === 0) row.net = 0;
    }
  }
  return { ...header, status: "available", lineLinkStatus: links.status, gross: source.rentalAmount,
    net: sumMoney([...groups.values()].map(group => group.net)), groups: [...groups.values()], assetAttributions: [], previewTokens: {} };
}
