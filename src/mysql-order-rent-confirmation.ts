import { ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import type { RentalOrder } from "./contracts";
import { join, sqltag as sql } from "@prisma/client/runtime/library";
import type { RentalCoreFactContacts, RentalCoreFactStorage, RentalCoreFactTransaction } from "./core-fact-storage";
import { requireRentalIndustryEntitlement, RENTAL_INDUSTRY_FEATURES } from "./industry-entitlements";
import { decodePossessionJson } from "./mysql-asset-possession";
import { orderRentScope, readOriginalOrderRentBasis } from "./mysql-order-rent-basis";
import { confirmedRentSchema, RENTAL_REVENUE_CONFIRM, type ConfirmedRent, type ConfirmRentInput } from "./order-rent-confirmation";
import { confirmedRentCash, RENT_CASH_FINANCE_READ, type OrderFundingCashSource } from "./confirmed-rent-cash";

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

  private async assetsVisible(tx: Tx, tenantId: string, workspaceId: string, record: ConfirmedRent, lock = false) {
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
      const rows = await this.load(tx, tenantId, scope.workspaceId, orderId);
      const ids = [...new Set(rows.flatMap(row => row.assets.map(asset => asset.assetId)))];
      const visible = await this.visibleIds(tx, tenantId, scope.workspaceId, ids);
      scope.assertCurrent();
      return rows.filter(row => row.assets.every(asset => visible.has(asset.assetId)));
    };
    return existingTx ? read(existingTx) : this.store.$transaction(read, { isolationLevel: "RepeatableRead" });
  }

  async cash(tenantId: string, orderId: string,
    readFunding: (tenantId: string, workspaceId: string, orderId: string, tx: Tx) => Promise<OrderFundingCashSource>,
    readOrder: (tenantId: string, orderId: string, tx: Tx) => Promise<RentalOrder | undefined>) {
    const scope = orderRentScope(this.contacts, tenantId, orderId), { workspaceId } = scope;
    if (!RENT_CASH_FINANCE_READ.some(scope.has)) throw scope.forbidden();
    return this.store.$transaction(async tx => {
      const frozen = await this.confirmed(tenantId, orderId, tx);
      const order = await readOrder(tenantId, orderId, tx);
      if (!order || order.id !== orderId || order.tenantId !== tenantId) throw new NotFoundException("订单不存在或当前不可读");
      const funding = await readFunding(tenantId, workspaceId, orderId, tx);
      if (funding.tenantId !== tenantId || funding.workspaceId !== workspaceId || funding.orderId !== orderId
        || funding.currency !== order.currency || funding.sourceOrderUpdatedAt !== order.updatedAt)
        throw new ConflictException("原资金和归集的订单修订无法核对");
      scope.assertCurrent();
      return confirmedRentCash(order, frozen, funding);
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
