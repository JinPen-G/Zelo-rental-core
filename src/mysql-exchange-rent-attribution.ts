/** Exchange operating attribution shares the caller's original transaction,
 * order locks and current object predicates. Original fee/cash ledgers stay authoritative. */
import { ConflictException, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { join, sqltag as sql } from "@prisma/client/runtime/library";
import { assetProfileId } from "./asset-operating-profile";
import type { RentalOrder } from "./contracts";
import type { RentalCoreFactContacts, RentalCoreFactStorage, RentalCoreFactTransaction } from "./core-fact-storage";
import { requireRentalIndustryEntitlement, RENTAL_INDUSTRY_FEATURES } from "./industry-entitlements";
import { decodePossessionJson } from "./mysql-asset-possession";
import { requestFingerprint } from "./mysql-idempotency";
import { readOrderAssetRent } from "./mysql-order-asset-rent";
import { orderRentScope, readOriginalOrderRentBasis } from "./mysql-order-rent-basis";
import { confirmedRentSchema, RENTAL_REVENUE_CONFIRM, type ConfirmedRent } from "./order-rent-confirmation";
import { EXCHANGE_RENT_METHOD, exchangeRentAttributionSchema, signedExchangeShares,
  type ConfirmExchangeRentInput, type ConfirmedExchangeRentAttribution, type ExchangeRentAttributionPreview,
  type ExchangeRentReceipt } from "./exchange-rent-attribution";
import { exchangeRentPeriod } from "./exchange-rent-attribution-source";

type ReadOrder<Tx> = (tenantId: string, orderId: string, tx: Tx) => Promise<RentalOrder | undefined>;
type ReadConfirmed<Tx> = (tenantId: string, orderId: string, tx: Tx) => Promise<ConfirmedRent[]>;

export async function loadConfirmedExchangeRent<Tx extends RentalCoreFactTransaction>(tx: Tx, tenantId: string, workspaceId: string, orderId: string, exchangeId?: string) {
  const rows = await tx.$queryRaw<{ exchangeId: string; quoteLine: number | bigint; body: unknown }[]>(sql`
    SELECT exchangeId,quoteLine,CASE WHEN OCTET_LENGTH(CAST(body AS CHAR))<=262144 THEN body ELSE NULL END AS body
    FROM rental_exchange_rent_attributions WHERE tenantId=${tenantId} AND workspaceId=${workspaceId} AND orderId=${orderId}
    ${exchangeId === undefined ? sql`` : sql`AND exchangeId=${exchangeId}`} ORDER BY exchangeId LIMIT 101`);
  if (rows.length > 100) throw new ServiceUnavailableException("原换货归属超过完整读取范围");
  return rows.map(row => {
    const result = exchangeRentAttributionSchema.safeParse(decodePossessionJson(row.body));
    if (!result.success || result.data.orderId !== orderId || result.data.exchangeId !== row.exchangeId || result.data.quoteLine !== Number(row.quoteLine))
      throw new ServiceUnavailableException("原换货归属记录无法核对");
    return result.data;
  });
}

export class RentalExchangeRentAttributionRepository<Tx extends RentalCoreFactTransaction> {
  constructor(private readonly store: RentalCoreFactStorage<Tx>, private readonly contacts: RentalCoreFactContacts<Tx>,
    private readonly orderWhere: () => Prisma.RentalOrderWhereInput,
    private readonly assetWhere: (tx: Tx, workspaceId: string) => Promise<Prisma.RentalAssetWhereInput>,
    private readonly lockOrder: (tenantId: string, orderId: string, tx: Tx) => Promise<void>,
    private readonly readOrder: ReadOrder<Tx>, private readonly readConfirmed: ReadConfirmed<Tx>) {}

  private scope(tenantId: string, orderId: string) {
    const scope = orderRentScope(this.contacts, tenantId, orderId);
    if (!scope.has("rental-core:asset:view") && !scope.has("rental-core:asset:manage")) throw scope.forbidden();
    return scope;
  }
  private async parent(tx: Tx, tenantId: string, workspaceId: string, orderId: string) {
    if (await this.contacts.resolveWorkspaceId(tx, tenantId) !== workspaceId) throw this.scope(tenantId, orderId).forbidden();
    const found = await tx.rentalOrder.findFirst({ where: { id: orderId, tenantId, workspaceId, AND: [this.orderWhere()] }, select: { id: true } });
    if (found?.id !== orderId) throw new NotFoundException("订单不存在或当前不可读");
  }
  private async visible(tx: Tx, tenantId: string, workspaceId: string, ids: string[], lock = false) {
    const unique = [...new Set(ids)].sort();
    if (!unique.length || unique.length > 400) return false;
    if (lock) {
      const rows = await tx.$queryRaw<{ id: string }[]>(sql`SELECT id FROM rental_assets
        WHERE tenantId=${tenantId} AND workspaceId=${workspaceId} AND id IN (${join(unique)}) ORDER BY id FOR SHARE`);
      if (rows.length !== unique.length || rows.some(row => !unique.includes(row.id))) return false;
    }
    const rows = await tx.rentalAsset.findMany({ where: { tenantId, workspaceId, id: { in: unique }, AND: [await this.assetWhere(tx, workspaceId)] },
      select: { id: true }, take: unique.length });
    const found = new Set(rows.map(row => row.id));
    return unique.every(id => found.has(id));
  }
  async list(tenantId: string, orderId: string): Promise<ConfirmedExchangeRentAttribution[]> {
    const scope = this.scope(tenantId, orderId), { workspaceId } = scope;
    return this.store.$transaction(async tx => {
      await requireRentalIndustryEntitlement(this.contacts.industryEntitlement, tx, { tenantId, workspaceId }, RENTAL_INDUSTRY_FEATURES.assetLifecycle);
      await this.parent(tx, tenantId, workspaceId, orderId);
      const bases = await this.readConfirmed(tenantId, orderId, tx), result: ConfirmedExchangeRentAttribution[] = [];
      for (const row of await loadConfirmedExchangeRent(tx, tenantId, workspaceId, orderId)) {
        const base = bases.find(value => value.quoteLine === row.quoteLine && value.orderLineId === row.orderLineId && value.quoteId === row.quoteId);
        if (base && await this.visible(tx, tenantId, workspaceId, [...base.assets, ...row.assets].map(asset => asset.assetId))) result.push(row);
      }
      scope.assertCurrent();
      return result;
    }, { isolationLevel: "RepeatableRead" });
  }
  async preview(tenantId: string, orderId: string, exchangeId: string, existingTx?: Tx): Promise<ExchangeRentAttributionPreview> {
    if (!assetProfileId.safeParse(exchangeId).success) throw new NotFoundException("换货原引用无效");
    const scope = this.scope(tenantId, orderId), { workspaceId } = scope;
    const read = async (tx: Tx): Promise<ExchangeRentAttributionPreview> => {
      await requireRentalIndustryEntitlement(this.contacts.industryEntitlement, tx, { tenantId, workspaceId }, RENTAL_INDUSTRY_FEATURES.assetLifecycle);
      await this.parent(tx, tenantId, workspaceId, orderId);
      const order = await this.readOrder(tenantId, orderId, tx);
      if (!order || order.id !== orderId || order.tenantId !== tenantId) throw new NotFoundException("订单不存在或当前不可读");
      const rows = await tx.$queryRaw<{ id: string; orderLineId: string; appliedAt: Date | null; diff: unknown }[]>(sql`
        SELECT id,JSON_UNQUOTE(JSON_EXTRACT(request,'$.orderLineId')) AS orderLineId,appliedAt,
          CASE WHEN OCTET_LENGTH(CAST(diff AS CHAR))<=262144 THEN diff ELSE NULL END AS diff
        FROM rental_order_changes WHERE tenantId=${tenantId} AND workspaceId=${workspaceId} AND orderId=${orderId}
          AND id=${exchangeId} AND type='post_pickup_exchange' AND status='applied' LIMIT 1`);
      const change = rows[0];
      const bases = await this.readConfirmed(tenantId, orderId, tx);
      const base = change && bases.find(row => row.orderLineId === change.orderLineId);
      if (rows.length !== 1 || change.id !== exchangeId || !base) throw new NotFoundException("原换货或其确认租金行当前不可读");
      // This read verifies the original quote/line. The separate real roster below
      // uses the persisted adjustment period, so no original preview is needed.
      const basis = await readOriginalOrderRentBasis(this.store, this.contacts, tenantId, orderId, this.orderWhere, undefined, tx);
      const line = basis.groups.flatMap(group => group.lines).find(row => row.quoteLine === base.quoteLine && row.originalOrderLineId === base.orderLineId);
      const header = { orderId, orderUpdatedAt: order.updatedAt, exchangeId, quoteLine: base.quoteLine, currency: base.currency };
      const pending = (reason: Extract<ExchangeRentAttributionPreview, { status: "pending" }>["reason"]): ExchangeRentAttributionPreview => {
        scope.assertCurrent(); return { ...header, status: "pending", reason };
      };
      if (!line || basis.quoteId !== base.quoteId || order.quoteId !== base.quoteId || order.currency !== base.currency)
        return pending("original_basis_unverified");
      const original = { id: change.id, orderLineId: change.orderLineId, appliedAt: change.appliedAt?.toISOString() ?? "", diff: decodePossessionJson(change.diff) };
      const observed = exchangeRentPeriod(order, original, line.quantity);
      scope.assertCurrent();
      if (observed.status === "unresolved") return pending(observed.reason);
      if (observed.status !== "posted") return { ...header, status: observed.status };
      if (!observed.rentalDelta) return { ...header, status: "not_required" };
      const snapshots = await tx.$queryRaw<{ term: unknown; inventory: unknown }[]>(sql`
        SELECT JSON_OBJECT('startAt',JSON_EXTRACT(q.request,'$.startAt'),'endAt',JSON_EXTRACT(q.request,'$.endAt'),
          'fulfillmentMode',JSON_EXTRACT(q.request,'$.fulfillmentMode')) AS term,
          CASE WHEN OCTET_LENGTH(CAST(q.inventoryBasis AS CHAR))<=1048576 THEN q.inventoryBasis ELSE NULL END AS inventory
        FROM rental_quotes q WHERE q.id=${base.quoteId} AND q.tenantId=${tenantId} AND q.workspaceId=${workspaceId} LIMIT 1`);
      if (snapshots.length !== 1) return pending("original_basis_unverified");
      const [allocation] = await readOrderAssetRent(tx, tenantId, workspaceId, {
        id: orderId, startAt: new Date(order.startAt), endAt: new Date(order.endAt), status: order.status,
        fulfillmentMode: order.fulfillmentMode, actualRentalStartAt: order.actualRentalStartAt ? new Date(order.actualRentalStartAt) : null,
        lines: order.lines.map(row => ({ id: row.id!, inventoryMode: row.inventoryMode, cancelledQuantity: row.cancelledQuantity ?? 0 }))
      }, [{ ...line, net: Math.abs(observed.rentalDelta) }], snapshots[0], this.assetWhere,
      { startAt: observed.feeStartAt, endAt: observed.feeEndAt });
      scope.assertCurrent();
      if (!allocation || allocation.status !== "preview") return pending(allocation?.reason ?? "allocation_unverified");
      const assets = signedExchangeShares(observed.rentalDelta, allocation);
      if (!assets || !await this.visible(tx, tenantId, workspaceId, [...base.assets, ...assets].map(asset => asset.assetId))) throw scope.forbidden();
      const source = { ...observed, sourceDigest: requestFingerprint({ original, observed, baseToken: base.previewToken, quoteId: base.quoteId }) };
      const previewToken = requestFingerprint({ tenantId, workspaceId, header, source, assets, method: EXCHANGE_RENT_METHOD });
      scope.assertCurrent();
      return { ...header, status: "preview", method: EXCHANGE_RENT_METHOD, previewToken, source, assets, rentalDelta: observed.rentalDelta };
    };
    return existingTx ? read(existingTx) : this.store.$transaction(read, { isolationLevel: "RepeatableRead" });
  }
  async confirm(tenantId: string, orderId: string, exchangeId: string, input: ConfirmExchangeRentInput, tx: Tx) {
    const scope = this.scope(tenantId, orderId), { workspaceId } = scope;
    if (!scope.has(RENTAL_REVENUE_CONFIRM)) throw scope.forbidden();
    await requireRentalIndustryEntitlement(this.contacts.industryEntitlement, tx, { tenantId, workspaceId }, RENTAL_INDUSTRY_FEATURES.assetLifecycle);
    await this.lockOrder(tenantId, orderId, tx);
    if ((await loadConfirmedExchangeRent(tx, tenantId, workspaceId, orderId, exchangeId)).length) throw new ConflictException("此换货原费用已确认归属，请查看原记录");
    const preview = await this.preview(tenantId, orderId, exchangeId, tx);
    if (preview.status !== "preview" || preview.previewToken !== input.previewToken) throw new ConflictException("原费用、资产区间或订单依据已变化，请重新准备");
    const bases = await this.readConfirmed(tenantId, orderId, tx), base = bases.find(row => row.quoteLine === preview.quoteLine);
    if (!base || !await this.visible(tx, tenantId, workspaceId, [...base.assets, ...preview.assets].map(asset => asset.assetId), true)) throw scope.forbidden();
    const source = preview.source;
    const record = exchangeRentAttributionSchema.parse({ orderId, quoteId: base.quoteId, quoteLine: base.quoteLine,
      orderLineId: base.orderLineId, exchangeId, orderUpdatedAt: preview.orderUpdatedAt, currency: preview.currency,
      method: EXCHANGE_RENT_METHOD, previewToken: preview.previewToken, sourceDigest: source.sourceDigest,
      rentalDelta: source.rentalDelta, serviceDelta: source.serviceDelta, totalDelta: source.totalDelta,
      chargeCode: source.chargeCode, reviewId: source.reviewId, feeStartAt: source.feeStartAt, feeEndAt: source.feeEndAt,
      appliedAt: source.appliedAt, feeRecordedAt: source.recordedAt, assets: preview.assets,
      recordedAt: new Date().toISOString(), actorId: scope.actorId, operationId: input.operationId, reason: input.reason });
    const body = JSON.stringify(record);
    if (Buffer.byteLength(body) > 262144) throw new ConflictException("原换货归属超过可核对范围");
    await this.parent(tx, tenantId, workspaceId, orderId); scope.assertCurrent();
    const written = await tx.$executeRaw(sql`INSERT INTO rental_exchange_rent_attributions
      (tenantId,workspaceId,orderId,exchangeId,quoteLine,body)
      VALUES (${tenantId},${workspaceId},${orderId},${exchangeId},${base.quoteLine},CAST(${body} AS JSON))`);
    if (Number(written) !== 1) throw new ServiceUnavailableException("原换货费用归属未保存");
    scope.assertCurrent();
  }
  async verifyReceipt(tenantId: string, orderId: string, receipt?: Exclude<ExchangeRentReceipt, { status: "unknown" }>) {
    const scope = this.scope(tenantId, orderId), { workspaceId } = scope;
    // Receipt recovery needs current object/read authority, independently of Pro.
    return this.store.$transaction(async tx => {
      await this.parent(tx, tenantId, workspaceId, orderId);
      if (receipt?.status === "committed") {
        const [record] = await loadConfirmedExchangeRent(tx, tenantId, workspaceId, orderId, receipt.exchangeId);
        if (!record || record.actorId !== scope.actorId || record.operationId !== receipt.operationId || record.previewToken !== receipt.previewToken) return false;
        const bases = await tx.$queryRaw<{ body: unknown }[]>(sql`SELECT
          CASE WHEN OCTET_LENGTH(CAST(body AS CHAR))<=262144 THEN body ELSE NULL END AS body
          FROM rental_confirmed_rent WHERE tenantId=${tenantId} AND workspaceId=${workspaceId} AND orderId=${orderId}
            AND quoteLine=${record.quoteLine} LIMIT 1`);
        const base = confirmedRentSchema.safeParse(decodePossessionJson(bases[0]?.body));
        if (bases.length !== 1 || !base.success || base.data.orderId !== orderId || base.data.orderLineId !== record.orderLineId
          || base.data.quoteId !== record.quoteId || base.data.quoteLine !== record.quoteLine) return false;
        if (!await this.visible(tx, tenantId, workspaceId, [...base.data.assets, ...record.assets].map(asset => asset.assetId))) throw scope.forbidden();
      } else if (receipt?.status === "rejected") {
        const assets = await tx.$queryRaw<{ assetId: string | null }[]>(sql`
          SELECT a.assetId FROM rental_order_changes c JOIN rental_allocations a ON a.orderId=c.orderId
            AND a.orderLineId=JSON_UNQUOTE(JSON_EXTRACT(c.request,'$.orderLineId'))
          WHERE c.tenantId=${tenantId} AND c.workspaceId=${workspaceId} AND c.orderId=${orderId}
            AND c.id=${receipt.exchangeId} AND c.type='post_pickup_exchange' AND c.status='applied' LIMIT 401`);
        if (!assets.length || assets.length > 400 || assets.some(row => !row.assetId)) return false;
        if (!await this.visible(tx, tenantId, workspaceId, assets.map(row => row.assetId!))) throw scope.forbidden();
      }
      scope.assertCurrent(); return true;
    }, { isolationLevel: "RepeatableRead" });
  }
}
