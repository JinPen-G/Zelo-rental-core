import { ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import type { RentalOrder } from "./contracts";
import { randomUUID } from "node:crypto";
import { hasOriginalRentalCurrency, sumMoney } from "./money";
import { exchangeRentAdjustment, type OrderExchangeRentAdjustments } from "./exchange-rent-adjustment";
import { join, sqltag as sql } from "@prisma/client/runtime/library";
import type { RentalCoreFactContacts, RentalCoreFactStorage, RentalCoreFactTransaction } from "./core-fact-storage";
import { requireRentalIndustryEntitlement, RENTAL_INDUSTRY_FEATURES } from "./industry-entitlements";
import { decodePossessionJson } from "./mysql-asset-possession";
import { orderRentScope, readOriginalOrderRentBasis } from "./mysql-order-rent-basis";
import { confirmedRentSchema, RENTAL_REVENUE_CONFIRM, type ConfirmedRent, type ConfirmRentInput } from "./order-rent-confirmation";
import { confirmedRentCash, RENT_CASH_FINANCE_READ, type OrderFundingCashSource } from "./confirmed-rent-cash";
import { readRentCashBases } from "./mysql-rent-cash-basis";

import { reconcileRentCash, RENT_CASH_ENTRY_LIMIT, RENT_CASH_RECONCILE, rentCashEntrySchema,
  rentCashTargetKey, type RentCashBasis, type RentCashCommand, type RentCashEntry, type RentCashReceipt } from "./rent-cash-reconciliation";

export type ReadOrderFunding<Tx> = (tenantId: string, workspaceId: string, orderId: string, tx: Tx) => Promise<OrderFundingCashSource>;
type ReadOrder<Tx> = (tenantId: string, orderId: string, tx: Tx) => Promise<RentalOrder | undefined>;

export class RentalOrderRentConfirmationRepository<Tx extends RentalCoreFactTransaction> {
  constructor(private readonly store: RentalCoreFactStorage<Tx>, private readonly contacts: RentalCoreFactContacts<Tx>,
    private readonly orderWhere: () => Prisma.RentalOrderWhereInput,
    private readonly assetWhere: (tx: Tx, workspaceId: string) => Promise<Prisma.RentalAssetWhereInput>,
    private readonly lockOrder: (tenantId: string, orderId: string, tx: Tx) => Promise<void>) {}

  private async assertOrder(tx: Tx, tenantId: string, workspaceId: string, orderId: string) {
    if (await this.contacts.resolveWorkspaceId(tx, tenantId) !== workspaceId) throw new ForbiddenException("租金归集经营空间已变化");
    const order = await tx.rentalOrder.findFirst({ where: { id: orderId, tenantId, workspaceId, AND: [this.orderWhere()] }, select: { id: true } });
    if (order?.id !== orderId) throw new NotFoundException("订单不存在或当前不可读");
  }

  private async load(tx: Tx, tenantId: string, workspaceId: string, orderId: string, only?: number) {
    const rows = await tx.$queryRaw<{ quoteLine: number | bigint; body: unknown }[]>(sql`
      SELECT quoteLine,CASE WHEN OCTET_LENGTH(CAST(body AS CHAR))<=262144 THEN body ELSE NULL END AS body
      FROM rental_confirmed_rent WHERE tenantId=${tenantId} AND workspaceId=${workspaceId} AND orderId=${orderId}
      ${only === undefined ? sql`` : sql`AND quoteLine=${only}`} ORDER BY quoteLine LIMIT 201`);
    if (rows.length > 200) throw new ServiceUnavailableException("原确认分摊行数不能核对");
    return rows.map(row => {
      const parsed = confirmedRentSchema.safeParse(decodePossessionJson(row.body));
      if (!parsed.success || parsed.data.orderId !== orderId || parsed.data.quoteLine !== Number(row.quoteLine))
        throw new ServiceUnavailableException("原确认分摊记录不能核对");
      return parsed.data;
    });
  }

  private async assetsVisible(tx: Tx, tenantId: string, workspaceId: string, record: Pick<ConfirmedRent, "assets">, lock = false) {
    const ids = record.assets.map(asset => asset.assetId).sort();
    if (lock) {
      const rows = await tx.$queryRaw<{ id: string }[]>(sql`
        SELECT id FROM rental_assets WHERE tenantId=${tenantId} AND workspaceId=${workspaceId}
          AND id IN (${join(ids)}) ORDER BY id FOR SHARE`);
      if (rows.length !== ids.length || rows.some(row => !ids.includes(row.id))) return false;
    }
    const visible = await this.visibleIds(tx, tenantId, workspaceId, ids);
    return ids.every(id => visible.has(id));
  }

  private async visibleIds(tx: Tx, tenantId: string, workspaceId: string, ids: string[]) {
    const visible = new Set<string>();
    if (ids.length === 0) return visible;
    const where = await this.assetWhere(tx, workspaceId);
    for (let offset = 0; offset < ids.length; offset += 400) {
      const batch = ids.slice(offset, offset + 400);
      const assets = await tx.rentalAsset.findMany({
        where: { tenantId, workspaceId, id: { in: batch }, AND: [where] }, select: { id: true }, take: batch.length
      });
      for (const asset of assets) visible.add(asset.id);
    }
    return visible;
  }

  async confirmed(tenantId: string, orderId: string, existingTx?: Tx): Promise<ConfirmedRent[]> {
    const scope = orderRentScope(this.contacts, tenantId, orderId);
    if (!scope.has("rental-core:asset:view") && !scope.has("rental-core:asset:manage")) throw scope.forbidden();
    const read = async (tx: Tx) => {
      await requireRentalIndustryEntitlement(this.contacts.industryEntitlement, tx, { tenantId, workspaceId: scope.workspaceId }, RENTAL_INDUSTRY_FEATURES.assetLifecycle);
      await this.assertOrder(tx, tenantId, scope.workspaceId, orderId);
      const { visible } = await this.visibleRecords(tx, tenantId, scope.workspaceId, orderId);
      scope.assertCurrent();
      return visible;
    };
    return existingTx ? read(existingTx) : this.store.$transaction(read, { isolationLevel: "RepeatableRead" });
  }

  private async visibleRecords(tx: Tx, tenantId: string, workspaceId: string, orderId: string) {
    const rows = await this.load(tx, tenantId, workspaceId, orderId);
    const ids = [...new Set(rows.flatMap(row => row.assets.map(asset => asset.assetId)))];
    const visibleIds = await this.visibleIds(tx, tenantId, workspaceId, ids);
    const visible = rows.filter(row => row.assets.every(asset => visibleIds.has(asset.assetId)));
    return { visible, complete: visible.length === rows.length };
  }

  async cash(tenantId: string, orderId: string,
    readFunding: ReadOrderFunding<Tx>, readOrder: ReadOrder<Tx>) {
    const scope = orderRentScope(this.contacts, tenantId, orderId), { workspaceId } = scope;
    if (!RENT_CASH_FINANCE_READ.some(scope.has) || (!scope.has("rental-core:asset:view") && !scope.has("rental-core:asset:manage")))
      throw scope.forbidden();
    return this.store.$transaction(async tx => {
      await requireRentalIndustryEntitlement(this.contacts.industryEntitlement, tx, { tenantId, workspaceId }, RENTAL_INDUSTRY_FEATURES.assetLifecycle);
      await this.assertOrder(tx, tenantId, workspaceId, orderId);
      const { originals, bases, complete } = await this.cashBases(tx, tenantId, workspaceId, orderId);
      const cash = await this.cashSnapshot(tx, tenantId, workspaceId, orderId, originals, bases, readFunding, readOrder, complete);
      scope.assertCurrent();
      return cash;
    }, { isolationLevel: "RepeatableRead" });
  }


  async exchangeAdjustments(tenantId: string, orderId: string, readOrder: ReadOrder<Tx>): Promise<OrderExchangeRentAdjustments> {
    const scope = orderRentScope(this.contacts, tenantId, orderId), { workspaceId } = scope;
    return this.store.$transaction(async tx => {
      const frozen = await this.confirmed(tenantId, orderId, tx);
      const order = await readOrder(tenantId, orderId, tx);
      if (!order || order.id !== orderId || order.tenantId !== tenantId) throw new NotFoundException("订单不存在或当前不可读");
      const currency = order.currency;
      if (!currency || !hasOriginalRentalCurrency(currency, currency)) throw new ConflictException("原换货费用的订单币种不可核对");
      const lines = new Map(frozen.map(row => [row.orderLineId, row]));
      if (lines.size !== frozen.length || frozen.some(row => row.currency !== currency || row.quoteId !== order.quoteId))
        throw new ConflictException("原换货费用和确认租金行无法核对");
      const rows = lines.size ? await tx.$queryRaw<{ id: string; orderLineId: string; appliedAt: Date | null; diff: unknown }[]>(sql`
        SELECT id, JSON_UNQUOTE(JSON_EXTRACT(request,'$.orderLineId')) AS orderLineId, appliedAt,
          CASE WHEN OCTET_LENGTH(CAST(diff AS CHAR))<=262144 THEN diff ELSE NULL END AS diff
        FROM rental_order_changes
        WHERE tenantId=${tenantId} AND workspaceId=${workspaceId} AND orderId=${orderId}
        AND type='post_pickup_exchange' AND status='applied' ORDER BY sequence LIMIT 101`) : [];
      if (rows.length > 100 || new Set(rows.map(row => row.id)).size !== rows.length)
        throw new ConflictException("原换货费用已超过完整读取范围");
      const adjustments = rows.flatMap(row => {
        const line = lines.get(row.orderLineId);
        if (!line) return [];
        return [{ quoteLine: line.quoteLine, ...exchangeRentAdjustment(order, { id: row.id, orderLineId: row.orderLineId,
          appliedAt: row.appliedAt?.toISOString() ?? "", diff: decodePossessionJson(row.diff) }) }];
      });
      scope.assertCurrent();
      return { orderId, orderUpdatedAt: order.updatedAt, currency, adjustments };
    }, { isolationLevel: "RepeatableRead" });
  }

  private async cashEntries(tx: Tx, tenantId: string, workspaceId: string, orderId: string, entryId?: string) {
    const rows = await tx.$queryRaw<{ sequence: number | bigint; entryId: string; quoteLine: number | bigint; body: unknown }[]>(sql`
      SELECT sequence,entryId,quoteLine,CASE WHEN OCTET_LENGTH(CAST(body AS CHAR))<=4096 THEN body ELSE NULL END AS body
      FROM rental_rent_cash_reconciliation WHERE tenantId=${tenantId} AND workspaceId=${workspaceId} AND orderId=${orderId}
      ${entryId === undefined ? sql`` : sql`AND entryId=${entryId}`}
      ORDER BY sequence LIMIT ${RENT_CASH_ENTRY_LIMIT + 1}`);
    if (rows.length > RENT_CASH_ENTRY_LIMIT) throw new ServiceUnavailableException("原现金归属履历超过核对范围");
    return rows.map(row => {
      const parsed = rentCashEntrySchema.safeParse(decodePossessionJson(row.body));
      if (!parsed.success || parsed.data.id !== row.entryId || parsed.data.sequence !== Number(row.sequence)
        || parsed.data.quoteLine !== Number(row.quoteLine)) throw new ServiceUnavailableException("原现金归属履历无法核对");
      return parsed.data;
    });
  }

  private async cashBases(tx: Tx, tenantId: string, workspaceId: string, orderId: string, lock = false) {
    const originals = await this.load(tx, tenantId, workspaceId, orderId);
    const bases = await readRentCashBases(tx, tenantId, workspaceId, orderId, originals);
    const ids = [...new Set(bases.flatMap(row => row.assets.map(asset => asset.assetId)))].sort();
    if (lock) for (let offset = 0; offset < ids.length; offset += 400) {
      const batch = ids.slice(offset, offset + 400);
      const rows = await tx.$queryRaw<{ id: string }[]>(sql`SELECT id FROM rental_assets
        WHERE tenantId=${tenantId} AND workspaceId=${workspaceId} AND id IN (${join(batch)}) ORDER BY id FOR SHARE`);
      if (rows.length !== batch.length || rows.some(row => !batch.includes(row.id))) throw new ForbiddenException("租金现金资产范围已变化");
    }
    const visible = await this.visibleIds(tx, tenantId, workspaceId, ids);
    const originalVisible = originals.filter(row => row.assets.every(asset => visible.has(asset.assetId)));
    const lines = new Set(originalVisible.map(row => row.quoteLine));
    const available = bases.filter(row => lines.has(row.quoteLine) && row.assets.every(asset => visible.has(asset.assetId)));
    return { originals: originalVisible, bases: available, complete: available.length === bases.length };
  }

  private async cashSnapshot(tx: Tx, tenantId: string, workspaceId: string, orderId: string, frozen: ConfirmedRent[],
    bases: RentCashBasis[], readFunding: ReadOrderFunding<Tx>, readOrder: ReadOrder<Tx>, complete = true) {
    const order = await readOrder(tenantId, orderId, tx);
    if (!order || order.id !== orderId || order.tenantId !== tenantId) throw new NotFoundException("订单不存在或当前不可读");
    const funding = await readFunding(tenantId, workspaceId, orderId, tx);
    if (frozen.some(row => row.quoteId !== order.quoteId || row.currency !== order.currency)
      || funding.tenantId !== tenantId || funding.workspaceId !== workspaceId || funding.orderId !== orderId
      || funding.currency !== order.currency || funding.sourceOrderUpdatedAt !== order.updatedAt)
      throw new ConflictException("原资金和归集的订单修订无法核对");
    const cash = confirmedRentCash(order, frozen, funding);
    const entries = await this.cashEntries(tx, tenantId, workspaceId, orderId);
    const direct = cash.totals && sumMoney(cash.sources.filter(row => row.action !== "refund").map(row => row.amount)) === cash.totals.collected
      && sumMoney(cash.sources.filter(row => row.action === "refund").map(row => row.amount)) === cash.totals.refunded
      && cash.totals.refunded <= cash.totals.collected && sumMoney([cash.totals.collected, -cash.totals.refunded]) === cash.totals.net;
    if (entries.length && entries.some(row => !bases.some(line => rentCashTargetKey(line) === rentCashTargetKey(row))))
      throw new ForbiddenException("原现金归属包含当前不可读取的资产");
    if (!direct || !frozen.length) {
      if (entries.length) throw new ConflictException("原资金依据暂无法核对，请刷新后核对原履历");
      return cash;
    }
    if (!entries.length && (cash.status === "attributed" && bases.every(row => !row.target) || !complete)) return cash;
    const reconciliation = reconcileRentCash(bases, cash.sources, entries);
    if (!reconciliation) throw new ConflictException("原现金归属金额与履历无法核对");
    return { orderId: cash.orderId, orderUpdatedAt: cash.orderUpdatedAt, observedAt: cash.observedAt, currency: cash.currency,
      sources: cash.sources, totals: cash.totals, status: "pending" as const,
      reason: cash.status === "pending" ? cash.reason : "mixed_or_unlinked" as const,
      reconciliation: { ...reconciliation, canAllocate: complete && entries.filter(row => row.kind === "allocate").length < RENT_CASH_ENTRY_LIMIT / 2,
        canReverse: complete } };
  }

  async reconcileCash(tenantId: string, orderId: string, input: RentCashCommand, tx: Tx,
    readFunding: ReadOrderFunding<Tx>, readOrder: ReadOrder<Tx>) {
    const scope = orderRentScope(this.contacts, tenantId, orderId), { workspaceId } = scope;
    if (!scope.has(RENT_CASH_RECONCILE) || (!scope.has("rental-core:asset:view") && !scope.has("rental-core:asset:manage"))) throw scope.forbidden();
    await requireRentalIndustryEntitlement(this.contacts.industryEntitlement, tx, { tenantId, workspaceId }, RENTAL_INDUSTRY_FEATURES.assetLifecycle);
    await this.lockOrder(tenantId, orderId, tx);
    await this.assertOrder(tx, tenantId, workspaceId, orderId);
    const { originals, bases, complete } = await this.cashBases(tx, tenantId, workspaceId, orderId, true);
    if (!complete) throw scope.forbidden();
    const cash = await this.cashSnapshot(tx, tenantId, workspaceId, orderId, originals, bases, readFunding, readOrder);
    const sheet = cash.reconciliation;
    if (!sheet || cash.orderUpdatedAt !== input.orderUpdatedAt || sheet.entries.length !== input.expectedSequence)
      throw new ConflictException("资金归属依据已变化，请刷新原订单");
    if (sheet.entries.length >= RENT_CASH_ENTRY_LIMIT || input.kind === "allocate"
      && sheet.entries.filter(row => row.kind === "allocate").length >= RENT_CASH_ENTRY_LIMIT / 2)
      throw new ConflictException("原资金归属履历已到核对上限");
    const common = { id: randomUUID(), sequence: sheet.entries.length + 1, actorId: scope.actorId,
      operationId: input.operationId, reason: input.reason, recordedAt: new Date().toISOString() };
    let entry: RentCashEntry;
    if (input.kind === "allocate") {
      const event = cash.sources.find(row => row.id === input.eventId);
      if (!event) throw new ConflictException("当前缺少可核对的原资金流水");
      entry = { ...common, kind: input.kind, quoteLine: input.quoteLine, eventId: event.id,
        ...(input.target ? { target: input.target } : {}),
        eventAt: event.at, eventAmount: event.amount, action: event.action, amount: input.amount, evidence: input.evidence };
    } else {
      const prior = sheet.entries.find(row => row.id === input.allocationId && row.kind === "allocate");
      if (!prior) throw new ConflictException("当前缺少可撤销的原归属");
      entry = { ...common, kind: input.kind, allocationId: prior.id, quoteLine: prior.quoteLine,
        ...(prior.target ? { target: prior.target } : {}),
        eventId: prior.eventId, amount: prior.amount };
    }
    if (!reconcileRentCash(bases, cash.sources, [...sheet.entries, entry]))
      throw new ConflictException("归属超出原流水、租金行或已归属实收，或原归属已经撤销");
    await this.assertOrder(tx, tenantId, workspaceId, orderId);
    scope.assertCurrent();
    const written = await tx.$executeRaw(sql`
      INSERT INTO rental_rent_cash_reconciliation (tenantId,workspaceId,orderId,sequence,entryId,quoteLine,body)
      VALUES (${tenantId},${workspaceId},${orderId},${entry.sequence},${entry.id},${entry.quoteLine},CAST(${JSON.stringify(entry)} AS JSON))`);
    if (Number(written) !== 1) throw new ServiceUnavailableException("原资金归属未保存");
    return entry.id;
  }

  async verifyCashReceipt(tenantId: string, orderId: string, receipt?: Extract<RentCashReceipt, { status: "committed" }>) {
    const scope = orderRentScope(this.contacts, tenantId, orderId), { workspaceId } = scope;
    if (!RENT_CASH_FINANCE_READ.some(scope.has) || (!scope.has("rental-core:asset:view") && !scope.has("rental-core:asset:manage")))
      throw scope.forbidden();
    return this.store.$transaction(async tx => {
      await this.assertOrder(tx, tenantId, workspaceId, orderId);
      if (receipt) {
        const [entry] = await this.cashEntries(tx, tenantId, workspaceId, orderId, receipt.entryId);
        if (!entry || entry.actorId !== scope.actorId || entry.operationId !== receipt.operationId || entry.kind !== receipt.kind) return false;
        const [frozen] = await this.load(tx, tenantId, workspaceId, orderId, entry.quoteLine);
        if (!frozen) return false;
        if (!await this.assetsVisible(tx, tenantId, workspaceId, frozen)) throw scope.forbidden();
        if (entry.target) {
          const bases = await readRentCashBases(tx, tenantId, workspaceId, orderId, [frozen], entry.target);
          const selected = bases.find(row => rentCashTargetKey(row) === rentCashTargetKey(entry));
          if (!selected) return false;
          if (!await this.assetsVisible(tx, tenantId, workspaceId, selected)) throw scope.forbidden();
        }
      }
      scope.assertCurrent();
      return true;
    }, { isolationLevel: "RepeatableRead" });
  }

  /** The caller already holds the original tenant fence and owns the original receipt transaction. */
  async confirm(tenantId: string, orderId: string, input: ConfirmRentInput, tx: Tx): Promise<void> {
    const scope = orderRentScope(this.contacts, tenantId, orderId), { workspaceId } = scope;
    if (!scope.has(RENTAL_REVENUE_CONFIRM)) throw scope.forbidden();
    await requireRentalIndustryEntitlement(this.contacts.industryEntitlement, tx, { tenantId, workspaceId }, RENTAL_INDUSTRY_FEATURES.assetLifecycle);
    await this.assertOrder(tx, tenantId, workspaceId, orderId);
    await this.lockOrder(tenantId, orderId, tx);
    if ((await this.load(tx, tenantId, workspaceId, orderId, input.quoteLine)).length)
      throw new ConflictException("此原费用行已确认，请查看原归集记录");
    const basis = await readOriginalOrderRentBasis(this.store, this.contacts, tenantId, orderId, this.orderWhere, this.assetWhere, tx);
    const preview = basis.assetAttributions.find(row => row.quoteLine === input.quoteLine);
    const line = basis.groups.flatMap(group => group.lines).find(row => row.quoteLine === input.quoteLine);
    if (preview?.status !== "preview" || !line?.originalOrderLineId || basis.previewTokens[input.quoteLine] !== input.previewToken)
      throw new ConflictException("试算依据已变，请重新查看");
    const { status: _status, ...frozen } = preview;
    const record = confirmedRentSchema.parse({ ...frozen, orderId, orderLineId: line.originalOrderLineId, quoteId: basis.quoteId,
      currency: basis.currency, orderUpdatedAt: basis.orderUpdatedAt, previewToken: input.previewToken,
      recordedAt: new Date().toISOString(), actorId: scope.actorId, reason: input.reason });
    if (!await this.assetsVisible(tx, tenantId, workspaceId, record, true)) throw scope.forbidden();
    await this.assertOrder(tx, tenantId, workspaceId, orderId);
    scope.assertCurrent();
    const body = JSON.stringify(record);
    if (Buffer.byteLength(body) > 262144) throw new ConflictException("原分摊来源超过可核对范围");
    const written = await tx.$executeRaw(sql`
      INSERT INTO rental_confirmed_rent (tenantId,workspaceId,orderId,quoteLine,body)
      VALUES (${tenantId},${workspaceId},${orderId},${input.quoteLine},CAST(${body} AS JSON))`);
    if (Number(written) !== 1) throw new ServiceUnavailableException("原租金归集未保存");
  }

  async verifyReceipt(tenantId: string, orderId: string, key?: { quoteLine: number; previewToken: string }) {
    const scope = orderRentScope(this.contacts, tenantId, orderId);
    return this.store.$transaction(async tx => {
      await this.assertOrder(tx, tenantId, scope.workspaceId, orderId);
      if (key) {
        if (!scope.has("rental-core:asset:view") && !scope.has("rental-core:asset:manage")) throw scope.forbidden();
        const [row] = await this.load(tx, tenantId, scope.workspaceId, orderId, key.quoteLine);
        if (!row || row.previewToken !== key.previewToken) return false;
        if (!await this.assetsVisible(tx, tenantId, scope.workspaceId, row)) throw scope.forbidden();
      }
      scope.assertCurrent();
      return true;
    }, { isolationLevel: "RepeatableRead" });
  }
}
