import type { RentalAssetPossession, RentalAssetRentalLineageAllocation } from "./asset-rental-lineage";
import { carrierBillableWindow } from "./carrier-shipment";

export interface CarrierPossessionEvent { id: string; type: "customer_signed" | "customer_handoff"; at: string; verified: boolean }

export function assetPossession(allocation: Omit<RentalAssetRentalLineageAllocation, "possession">, carrier?: {
  orderStartAt: string | null; events: readonly CarrierPossessionEvent[];
}): RentalAssetPossession {
  const unresolved = (status: "missing" | "conflict"): RentalAssetPossession =>
    ({ status, startAt: null, endAt: null, endSource: null });
  const pickup = allocation.pickupReceipt;
  if (!pickup) return unresolved("missing");
  const startAt = pickup.pickedUpAt;
  const close = (endAt: string, kind: "return_receipt" | "carrier_handoff", id: string): RentalAssetPossession => {
    const interval = carrierBillableWindow({ signedAt: startAt, handoffAt: endAt });
    return interval ? { status: "closed", startAt: interval.startAt, endAt: interval.endAt, endSource: { kind, id } }
      : unresolved("conflict");
  };
  const open = (): RentalAssetPossession => allocation.current && allocation.status === "picked_up"
    ? { status: "open", startAt, endAt: null, endSource: null } : unresolved("missing");
  const receipt = allocation.returnReceipt;
  if (receipt && receipt.sourceAllocationId !== allocation.id) return unresolved("conflict");
  if (!receipt && (!allocation.current || allocation.status !== "picked_up" && allocation.status !== "returned"))
    return unresolved("missing");
  if (!carrier) {
    if (pickup.basis === "carrier_signature") return unresolved("conflict");
    return receipt ? close(receipt.returnedAt, "return_receipt", receipt.batchId) : open();
  }
  const signed = carrier.events.filter(event => event.type === "customer_signed");
  const handoff = carrier.events.filter(event => event.type === "customer_handoff");
  if (signed.length > 1 || handoff.length > 1 || [...signed, ...handoff].some(event => !event.verified)) return unresolved("conflict");
  if (!signed.length || !carrier.orderStartAt) return unresolved("missing");
  if (Date.parse(signed[0].at) !== Date.parse(carrier.orderStartAt)) return unresolved("conflict");
  if (pickup.basis === "carrier_signature") {
    if (Date.parse(signed[0].at) !== Date.parse(startAt)) return unresolved("conflict");
  } else if (pickup.basis !== "exchange" || Date.parse(startAt) < Date.parse(signed[0].at)) {
    return unresolved("conflict");
  }
  // 换货正式收回旧物结束该分配；其余承运标的以客户交寄为终点。
  const fromExchange = receipt && allocation.exchangeId !== null && receipt.batchId === `exchange:${allocation.exchangeId}`;
  if (fromExchange) {
    if (handoff.length && Date.parse(receipt.returnedAt) > Date.parse(handoff[0].at)) return unresolved("conflict");
    return close(receipt.returnedAt, "return_receipt", receipt.batchId);
  }
  if (!handoff.length) return receipt ? unresolved("missing") : open();
  if (receipt && Date.parse(receipt.returnedAt) < Date.parse(handoff[0].at)) return unresolved("conflict");
  return close(handoff[0].at, "carrier_handoff", handoff[0].id);
}
