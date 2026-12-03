/** Project immutable, confirmed rental fees into cash targets in the caller's
 * order transaction. No current pricing, new fee, or payment is inferred here. */
import { ServiceUnavailableException } from "@nestjs/common";
import type { RentalCoreFactTransaction } from "./core-fact-storage";
import { loadConfirmedExchangeRent } from "./mysql-exchange-rent-attribution";
import { loadConfirmedExtensionRent } from "./mysql-extension-rent-attribution";
import type { ConfirmedRent } from "./order-rent-confirmation";
import { RENT_CASH_TARGET_LIMIT, rentCashTargetKey, type RentCashBasis, type RentCashTarget } from "./rent-cash-reconciliation";

export async function readRentCashBases<Tx extends RentalCoreFactTransaction>(tx: Tx, tenantId: string, workspaceId: string,
  orderId: string, originals: readonly ConfirmedRent[], only?: RentCashTarget): Promise<RentCashBasis[]> {
  const bases: RentCashBasis[] = [...originals];
  const original = new Map(originals.map(row => [row.quoteLine, row]));
  const exchange = only?.kind === "extension" ? [] : await loadConfirmedExchangeRent(tx, tenantId, workspaceId, orderId, only?.id);
  const extensions = only?.kind === "exchange" ? [] : await loadConfirmedExtensionRent(tx, tenantId, workspaceId, orderId, only?.id);
  const add = (row: { quoteId: string; currency: string }, line: { quoteLine: number; orderLineId: string }, basis: RentCashBasis) => {
    const base = original.get(line.quoteLine);
    // Cash reconciliation has always required the original confirmed line. A
    // later fee may be confirmed first, but it cannot invent that missing basis.
    if (!base) return;
    if (base.quoteId !== row.quoteId || base.currency !== row.currency || base.orderLineId !== line.orderLineId)
      throw new ServiceUnavailableException("后续租金与原确认费用行无法核对");
    if (basis.amount !== 0) bases.push(basis);
  };
  for (const row of exchange) add(row, row, { quoteLine: row.quoteLine, target: { kind: "exchange", id: row.exchangeId },
    amount: row.rentalDelta, assets: row.assets });
  for (const row of extensions) for (const line of row.lines) add(row, line, {
    quoteLine: line.quoteLine, target: { kind: "extension", id: row.source.extensionId }, amount: line.amount, assets: line.assets
  });
  if (bases.length > RENT_CASH_TARGET_LIMIT || new Set(bases.map(rentCashTargetKey)).size !== bases.length)
    throw new ServiceUnavailableException("租金现金来源超过完整核对范围或重复");
  return bases;
}
