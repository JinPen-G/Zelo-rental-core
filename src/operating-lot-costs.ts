import { cumulativeCents } from "./acquisition-cost-basis";
import type { OperatingLot } from "./operating-lots";

export interface OperatingLotCostRow {
  rootId: string;
  acquisitionId: string;
  claimId: string;
  quantity: number;
  claimQuantity: number;
  confirmedCostRevision: number | null;
  capital: number | null;
  expense: number | null;
}
export interface OperatingLotCosts {
  lotId: string;
  lotRevision: number;
  unit: string;
  currency: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  method: "root_quantity_transition_v1";
  rows: OperatingLotCostRow[];
}
type Cents = { capital: number; expense: number };
export function splitCostCents(cost: Cents, offset: number, quantity: number, total: number): Cents {
  if (!Number.isSafeInteger(offset) || offset < 0 || quantity <= 0 || offset + quantity > total)
    throw new Error("批次成本份额越界");
  const totalCents = cost.capital + cost.expense;
  if (!totalCents) return { capital: 0, expense: 0 };
  const start = cumulativeCents(totalCents, offset, total);
  const end = cumulativeCents(totalCents, offset + quantity, total);
  const capital = cumulativeCents(cost.capital, end, totalCents) - cumulativeCents(cost.capital, start, totalCents);
  return { capital, expense: end - start - capital };
}

type QuantityRange = { offset: number; quantity: number };

/** Legacy roots fill the uncovered positions in original recording order. This
 * also handles a later legacy writer between two registrations with frozen offsets. */
export function legacyLotRanges(preceding: number, quantity: number, capacity: number, reserved: QuantityRange[]): QuantityRange[] {
  const result: QuantityRange[] = [];
  let cursor = 0, skipped = preceding, remaining = quantity;
  if (!Number.isSafeInteger(skipped) || skipped < 0) throw new Error("批次成本份额越界");
  for (const range of [...reserved, { offset: capacity, quantity: 0 }]) {
    if (!Number.isSafeInteger(range.offset) || !Number.isSafeInteger(range.quantity) || range.quantity < 0
      || range.offset < cursor || range.offset + range.quantity > capacity) throw new Error("批次成本份额越界");
    const gap = range.offset - cursor;
    const skip = Math.min(gap, skipped);
    skipped -= skip;
    const take = Math.min(gap - skip, remaining);
    if (take) result.push({ offset: cursor + skip, quantity: take });
    remaining -= take;
    cursor = range.offset + range.quantity;
  }
  if (remaining || skipped) throw new Error("批次成本份额越界");
  return result;
}

/** Conserve the total and both classifications at each split. Only parents participating in
 * this transition contribute. Child order comes from the original restructuring event. */
export async function inheritedLotCost(input: {
  lot: OperatingLot; rootId: string; rootQuantity: number; rootRanges: QuantityRange[]; claimQuantity: number;
  cents: Cents; readLots(ids: string[]): Promise<OperatingLot[]>;
}): Promise<Cents> {
  const { rootId, readLots } = input;
  const calculated = new Map<string, Cents>(), visiting = new Set<string>();
  const quantity = (lot: OperatingLot) => lot.portions.find(part => part.rootId === rootId)?.quantity ?? 0;
  const invalid = () => new Error("批次成本来源谱系不一致");
  const sameMembers = (left: string[], right: string[]) => left.length === right.length && left.every(id => right.includes(id));
  async function cost(lot: OperatingLot): Promise<Cents> {
    const known = calculated.get(lot.id);
    if (known) return known;
    if (visiting.has(lot.id) || !quantity(lot)) throw invalid();
    let result: Cents;
    if (!lot.parentIds.length) {
      if (lot.id !== rootId || lot.quantity !== input.rootQuantity || quantity(lot) !== input.rootQuantity) throw invalid();
      if (input.rootRanges.reduce((sum, range) => sum + range.quantity, 0) !== input.rootQuantity) throw invalid();
      result = { capital: 0, expense: 0 };
      for (const range of input.rootRanges) {
        const portion = splitCostCents(input.cents, range.offset, range.quantity, input.claimQuantity);
        result.capital += portion.capital;
        result.expense += portion.expense;
      }
    } else {
      visiting.add(lot.id);
      const parents = await readLots(lot.parentIds);
      const siblings = await readLots(parents[0].childIds);
      if (!siblings.some(row => row.id === lot.id) || parents.some(row => row.effectiveTo !== lot.effectiveFrom ||
          row.childIds.length !== siblings.length || row.childIds.some((id, index) => id !== siblings[index].id))
        || siblings.some(row => row.effectiveFrom !== lot.effectiveFrom || !sameMembers(row.parentIds, lot.parentIds))) throw invalid();
      const sourceQuantity = parents.reduce((sum, row) => sum + quantity(row), 0);
      if (siblings.reduce((sum, row) => sum + quantity(row), 0) !== sourceQuantity) throw invalid();
      const pool: Cents = { capital: 0, expense: 0 };
      for (const parent of parents) if (quantity(parent)) {
        const value = await cost(parent);
        pool.capital += value.capital;
        pool.expense += value.expense;
      }
      const offset = siblings.slice(0, siblings.findIndex(row => row.id === lot.id)).reduce((sum, row) => sum + quantity(row), 0);
      result = splitCostCents(pool, offset, quantity(lot), sourceQuantity);
      visiting.delete(lot.id);
    }
    calculated.set(lot.id, result);
    return result;
  }
  return cost(input.lot);
}
