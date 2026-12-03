/** Read and confirm original extension earnings in the original order transaction.
 * Current permissions and actual assets remain authoritative; the fee ledger is never rewritten. */
import { ConflictException, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { join, sqltag as sql } from "@prisma/client/runtime/library";
import { assetProfileId } from "./asset-operating-profile";
import type { RentalOrder, RentalOrderExtension } from "./contracts";
import type { RentalCoreFactContacts, RentalCoreFactStorage, RentalCoreFactTransaction } from "./core-fact-storage";
import { requireRentalIndustryEntitlement, RENTAL_INDUSTRY_FEATURES } from "./industry-entitlements";
import { decodePossessionJson } from "./mysql-asset-possession";
import { requestFingerprint } from "./mysql-idempotency";
import { readOrderAssetRent } from "./mysql-order-asset-rent";
import { orderRentScope, readOriginalOrderRentBasis } from "./mysql-order-rent-basis";
import { RENTAL_REVENUE_CONFIRM } from "./order-rent-confirmation";
import { EXTENSION_RENT_METHOD, extensionRentAttributionSchema, type ConfirmExtensionRentInput,
  type ConfirmedExtensionRentAttribution, type ExtensionRentAttributedLine, type ExtensionRentAttributionPreview,
  type ExtensionRentReceipt, type OrderExtensionRentSources } from "./extension-rent-attribution";
import { observeExtensionRent } from "./extension-rent-attribution-source";

type ReadOrder<Tx> = (tenantId: string, orderId: string, tx: Tx) => Promise<RentalOrder | undefined>;
export async function loadConfirmedExtensionRent<Tx extends RentalCoreFactTransaction>(tx: Tx, tenantId: string, workspaceId: string, orderId: string, extensionId?: string) {
  const rows = await tx.$queryRaw<{ extensionId: string; body: unknown }[]>(sql`SELECT extensionId,
    CASE WHEN OCTET_LENGTH(CAST(body AS CHAR))<=1048576 THEN body ELSE NULL END AS body
    FROM rental_extension_rent_attributions WHERE tenantId=${tenantId} AND workspaceId=${workspaceId} AND orderId=${orderId}
      ${extensionId === undefined ? sql`` : sql`AND extensionId=${extensionId}`} ORDER BY extensionId LIMIT 101`);
  if (rows.length > 100) throw new ServiceUnavailableException("原续租归属超过完整读取范围");
  return rows.map(row => {
    const parsed = extensionRentAttributionSchema.safeParse(decodePossessionJson(row.body));
    if (!parsed.success || parsed.data.orderId !== orderId || parsed.data.source.extensionId !== row.extensionId)
      throw new ServiceUnavailableException("原续租归属记录无法核对");
    return parsed.data;
  });
}

export class RentalExtensionRentAttributionRepository<Tx extends RentalCoreFactTransaction> {
  constructor(private readonly store: RentalCoreFactStorage<Tx>, private readonly contacts: RentalCoreFactContacts<Tx>,
    private readonly orderWhere: () => Prisma.RentalOrderWhereInput,
    private readonly assetWhere: (tx: Tx, workspaceId: string) => Promise<Prisma.RentalAssetWhereInput>,
    private readonly lockOrder: (tenantId: string, orderId: string, tx: Tx) => Promise<void>, private readonly readOrder: ReadOrder<Tx>) {}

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
  private async original(tx: Tx, tenantId: string, workspaceId: string, orderId: string) {
    const order = await this.readOrder(tenantId, orderId, tx);
    if (!order || order.id !== orderId || order.tenantId !== tenantId) throw new NotFoundException("订单不存在或当前不可读");
    const basis = await readOriginalOrderRentBasis(this.store, this.contacts, tenantId, orderId, this.orderWhere, undefined, tx);
    if (!order.currency || order.currency !== basis.currency) throw new ServiceUnavailableException("原续租币种无法核对");
    const snapshots = await tx.$queryRaw<{ origin: unknown; term: unknown; inventory: unknown }[]>(sql`
      SELECT CASE WHEN COALESCE(OCTET_LENGTH(CAST(JSON_EXTRACT(q.request,'$.lines') AS CHAR)),0)
        + COALESCE(OCTET_LENGTH(CAST(q.chargeLines AS CHAR)),0) + COALESCE(OCTET_LENGTH(CAST(q.discountEvaluations AS CHAR)),0)
        + COALESCE(OCTET_LENGTH(CAST(q.couponEvaluation AS CHAR)),0) + COALESCE(OCTET_LENGTH(CAST(q.membershipBenefitEvaluations AS CHAR)),0)
        + COALESCE(OCTET_LENGTH(CAST(q.rentalLineAmounts AS CHAR)),0)<=1048576
      THEN JSON_OBJECT('rentalAmount',q.rentalAmount,'serviceAmount',q.serviceAmount,'fulfillmentAmount',q.fulfillmentAmount,
        'discountAmount',q.discountAmount,'couponAmount',q.couponAmount,'payableAmount',q.payableAmount,
        'request',JSON_OBJECT('lines',JSON_EXTRACT(q.request,'$.lines')),'chargeLines',q.chargeLines,
        'rentalLineAmounts',q.rentalLineAmounts,'discountEvaluations',q.discountEvaluations,
        'couponEvaluation',q.couponEvaluation,'membershipBenefitEvaluations',q.membershipBenefitEvaluations) ELSE NULL END AS origin,
        JSON_OBJECT('startAt',JSON_EXTRACT(q.request,'$.startAt'),'endAt',JSON_EXTRACT(q.request,'$.endAt'),
          'fulfillmentMode',JSON_EXTRACT(q.request,'$.fulfillmentMode')) AS term,
        CASE WHEN OCTET_LENGTH(CAST(q.inventoryBasis AS CHAR))<=1048576 THEN q.inventoryBasis ELSE NULL END AS inventory
      FROM rental_quotes q WHERE q.id=${order.quoteId} AND q.tenantId=${tenantId} AND q.workspaceId=${workspaceId} LIMIT 1`);
    const raw = await tx.$queryRaw<Prisma.RentalOrderExtensionGetPayload<object>[]>(sql`
      SELECT id,tenantId,workspaceId,orderId,sequence,status,originalEndAt,newEndAt,billableUnits,rentalAmount,serviceAmount,
        depositDelta,preAuthDelta,payableAmount,currency,priceVersionId,priceVersion,ruleVersion,settlementMode,idempotencyKey,createdBy,createdAt,updatedAt,paidAt,effectiveAt,
        CASE WHEN OCTET_LENGTH(CAST(executionBasis AS CHAR))<=262144 THEN executionBasis ELSE NULL END AS executionBasis,
        CASE WHEN OCTET_LENGTH(CAST(pricingSnapshot AS CHAR))<=262144 THEN pricingSnapshot ELSE NULL END AS pricingSnapshot,
        CASE WHEN OCTET_LENGTH(CAST(rateSnapshot AS CHAR))<=131072 THEN rateSnapshot ELSE NULL END AS rateSnapshot,
        CASE WHEN OCTET_LENGTH(CAST(ruleSnapshot AS CHAR))<=65536 THEN ruleSnapshot ELSE NULL END AS ruleSnapshot,
        CASE WHEN OCTET_LENGTH(CAST(calendarSnapshot AS CHAR))<=131072 THEN calendarSnapshot ELSE NULL END AS calendarSnapshot
      FROM rental_order_extensions WHERE tenantId=${tenantId} AND workspaceId=${workspaceId} AND orderId=${orderId} ORDER BY sequence LIMIT 101`);
    if (raw.length > 100) throw new ServiceUnavailableException("原续租来源超过完整读取范围");
    const date = (value: Date | null) => value instanceof Date && Number.isFinite(value.getTime()) ? value.toISOString() : undefined;
    const number = (value: unknown) => value == null ? NaN : Number(value);
    const extensions: RentalOrderExtension[] = raw.map(row => ({ ...row, originalEndAt: date(row.originalEndAt) ?? "", newEndAt: date(row.newEndAt) ?? "",
      createdAt: date(row.createdAt) ?? "", paidAt: date(row.paidAt), effectiveAt: date(row.effectiveAt),
      status: row.status as RentalOrderExtension["status"], settlementMode: row.settlementMode as RentalOrderExtension["settlementMode"],
      billableUnits: number(row.billableUnits), rentalAmount: number(row.rentalAmount), serviceAmount: number(row.serviceAmount),
      depositDelta: number(row.depositDelta), preAuthDelta: number(row.preAuthDelta), payableAmount: number(row.payableAmount),
      priceVersionId: row.priceVersionId ?? undefined, priceVersion: row.priceVersion ?? undefined, memo: undefined, serviceSnapshots: undefined,
      executionBasis: decodePossessionJson(row.executionBasis) as RentalOrderExtension["executionBasis"],
      pricingSnapshot: decodePossessionJson(row.pricingSnapshot) as RentalOrderExtension["pricingSnapshot"],
      rateSnapshot: decodePossessionJson(row.rateSnapshot) as RentalOrderExtension["rateSnapshot"],
      ruleSnapshot: decodePossessionJson(row.ruleSnapshot) as RentalOrderExtension["ruleSnapshot"],
      calendarSnapshot: decodePossessionJson(row.calendarSnapshot) as RentalOrderExtension["calendarSnapshot"] }));
    // SQL NULL and JSON null both mean absence, never a valid pricing snapshot.
    for (const row of extensions) { row.pricingSnapshot ??= undefined; row.executionBasis ??= undefined; }
    const changes = await tx.$queryRaw<{ id: string; orderLineId: string }[]>(sql`SELECT id,
      JSON_UNQUOTE(JSON_EXTRACT(request,'$.orderLineId')) AS orderLineId
      FROM rental_order_changes WHERE tenantId=${tenantId} AND workspaceId=${workspaceId} AND orderId=${orderId}
        AND type='post_pickup_exchange' AND status='applied' ORDER BY sequence LIMIT 401`);
    if (changes.length > 400) throw new ServiceUnavailableException("原换货来源超过完整读取范围");
    const observed = observeExtensionRent(workspaceId, order, basis, snapshots.length === 1 ? decodePossessionJson(snapshots[0].origin) : undefined, extensions, changes);
    return { order, currency: order.currency, basis, snapshots, extensions, observed };
  }
  async sources(tenantId: string, orderId: string): Promise<OrderExtensionRentSources> {
    const scope = this.scope(tenantId, orderId), { workspaceId } = scope;
    return this.store.$transaction(async tx => {
      await requireRentalIndustryEntitlement(this.contacts.industryEntitlement, tx, { tenantId, workspaceId }, RENTAL_INDUSTRY_FEATURES.assetLifecycle);
      await this.parent(tx, tenantId, workspaceId, orderId);
      const { order, currency, observed } = await this.original(tx, tenantId, workspaceId, orderId);
      scope.assertCurrent();
      return { orderId, orderUpdatedAt: order.updatedAt, currency, extensions: observed };
    }, { isolationLevel: "RepeatableRead" });
  }
  async list(tenantId: string, orderId: string): Promise<ConfirmedExtensionRentAttribution[]> {
    const scope = this.scope(tenantId, orderId), { workspaceId } = scope;
    return this.store.$transaction(async tx => {
      await requireRentalIndustryEntitlement(this.contacts.industryEntitlement, tx, { tenantId, workspaceId }, RENTAL_INDUSTRY_FEATURES.assetLifecycle);
      await this.parent(tx, tenantId, workspaceId, orderId);
      const result = await loadConfirmedExtensionRent(tx, tenantId, workspaceId, orderId), order = await this.readOrder(tenantId, orderId, tx);
      for (const row of result) {
        if (!order || row.quoteId !== order.quoteId || row.currency !== order.currency) throw new ServiceUnavailableException("原续租归属与原订单依据无法核对");
        if (!await this.visible(tx, tenantId, workspaceId, row.lines.flatMap(line => line.assets.map(asset => asset.assetId)))) throw scope.forbidden();
      }
      scope.assertCurrent(); return result;
    }, { isolationLevel: "RepeatableRead" });
  }
  async preview(tenantId: string, orderId: string, extensionId: string, existingTx?: Tx): Promise<ExtensionRentAttributionPreview> {
    if (!assetProfileId.safeParse(extensionId).success) throw new NotFoundException("续租原引用无效");
    const scope = this.scope(tenantId, orderId), { workspaceId } = scope;
    const read = async (tx: Tx): Promise<ExtensionRentAttributionPreview> => {
      await requireRentalIndustryEntitlement(this.contacts.industryEntitlement, tx, { tenantId, workspaceId }, RENTAL_INDUSTRY_FEATURES.assetLifecycle);
      await this.parent(tx, tenantId, workspaceId, orderId);
      const { order, currency, basis, snapshots, extensions, observed } = await this.original(tx, tenantId, workspaceId, orderId);
      const selected = observed.find(row => row.extensionId === extensionId);
      if (!selected) throw new NotFoundException("原续租当前不可读");
      const header = { orderId, orderUpdatedAt: order.updatedAt, extensionId, currency };
      const pending = (reason: Extract<ExtensionRentAttributionPreview, { status: "pending" }>["reason"]): ExtensionRentAttributionPreview => {
        scope.assertCurrent(); return { ...header, status: "pending", reason };
      };
      scope.assertCurrent();
      if (selected.status !== "available") return selected.status === "pending" ? pending(selected.reason) : { ...header, status: selected.status };
      const source = selected.source;
      if (source.lines.some(line => line.amount === null)) return pending("net_unresolved");
      const active = source.lines.filter(line => line.amount !== 0);
      if (!active.length) return { ...header, status: "not_required" };
      if (active.some(line => !line.timeBased)) return pending("fee_period_unverified");
      if (snapshots.length !== 1 || basis.quoteId !== order.quoteId || basis.currency !== order.currency) return pending("original_basis_unverified");
      const originalLines = basis.groups.flatMap(group => group.lines);
      const matched = active.map(line => originalLines.find(original => original.quoteLine === line.quoteLine && original.originalOrderLineId === line.orderLineId));
      if (matched.some(line => !line)) return pending("line_unlinked");
      const allocation = await readOrderAssetRent(tx, tenantId, workspaceId, {
        id: orderId, startAt: new Date(order.startAt), endAt: new Date(order.endAt), status: order.status, fulfillmentMode: order.fulfillmentMode,
        actualRentalStartAt: order.actualRentalStartAt ? new Date(order.actualRentalStartAt) : null,
        lines: order.lines.map(line => ({ id: line.id!, inventoryMode: line.inventoryMode, cancelledQuantity: line.cancelledQuantity ?? 0 }))
      }, matched.map((line, index) => ({ ...line!, net: Math.abs(active[index].amount!) })), snapshots[0], this.assetWhere,
      { startAt: source.feeStartAt, endAt: source.feeEndAt });
      scope.assertCurrent();
      const lines: ExtensionRentAttributedLine[] = [];
      for (const line of active) {
        const preview = allocation.find(value => value.quoteLine === line.quoteLine);
        if (preview?.status !== "preview") return pending(preview?.reason ?? "allocation_unverified");
        lines.push({ quoteLine: line.quoteLine, orderLineId: line.orderLineId, amount: line.amount!,
          assets: preview.assets.map(asset => ({ ...asset, amount: line.amount! < 0 ? -asset.amount : asset.amount })) });
      }
      if (!await this.visible(tx, tenantId, workspaceId, lines.flatMap(line => line.assets.map(asset => asset.assetId)))) throw scope.forbidden();
      const sourceDigest = requestFingerprint({ source, extensions, quoteId: basis.quoteId, originalTerm: snapshots[0].term, originalInventory: snapshots[0].inventory });
      const previewToken = requestFingerprint({ tenantId, workspaceId, header, sourceDigest, source, lines, method: EXTENSION_RENT_METHOD });
      scope.assertCurrent();
      return { ...header, status: "preview", method: EXTENSION_RENT_METHOD, previewToken, sourceDigest, source, lines };
    };
    return existingTx ? read(existingTx) : this.store.$transaction(read, { isolationLevel: "RepeatableRead" });
  }
  async confirm(tenantId: string, orderId: string, extensionId: string, input: ConfirmExtensionRentInput, tx: Tx) {
    const scope = this.scope(tenantId, orderId), { workspaceId } = scope;
    if (!scope.has(RENTAL_REVENUE_CONFIRM)) throw scope.forbidden();
    await requireRentalIndustryEntitlement(this.contacts.industryEntitlement, tx, { tenantId, workspaceId }, RENTAL_INDUSTRY_FEATURES.assetLifecycle);
    await this.lockOrder(tenantId, orderId, tx);
    if ((await loadConfirmedExtensionRent(tx, tenantId, workspaceId, orderId, extensionId)).length) throw new ConflictException("此续租原费用已确认归属，请查看原记录");
    const preview = await this.preview(tenantId, orderId, extensionId, tx);
    if (preview.status !== "preview" || preview.previewToken !== input.previewToken) throw new ConflictException("原续租费用、资产区间或订单依据已变化，请重新准备");
    if (!await this.visible(tx, tenantId, workspaceId, preview.lines.flatMap(line => line.assets.map(asset => asset.assetId)), true)) throw scope.forbidden();
    const order = await this.readOrder(tenantId, orderId, tx);
    if (!order || order.id !== orderId || order.tenantId !== tenantId || order.updatedAt !== preview.orderUpdatedAt || order.currency !== preview.currency)
      throw new ConflictException("原订单依据已变化，请重新准备");
    const record = extensionRentAttributionSchema.parse({ orderId, quoteId: order.quoteId, orderUpdatedAt: preview.orderUpdatedAt,
      currency: preview.currency, method: EXTENSION_RENT_METHOD, previewToken: preview.previewToken, sourceDigest: preview.sourceDigest,
      source: preview.source, lines: preview.lines, recordedAt: new Date().toISOString(), actorId: scope.actorId, operationId: input.operationId, reason: input.reason });
    const body = JSON.stringify(record);
    if (Buffer.byteLength(body) > 1048576) throw new ConflictException("原续租归属超过可核对范围");
    await this.parent(tx, tenantId, workspaceId, orderId); scope.assertCurrent();
    const count = await tx.$executeRaw(sql`INSERT INTO rental_extension_rent_attributions (tenantId,workspaceId,orderId,extensionId,body)
      VALUES (${tenantId},${workspaceId},${orderId},${extensionId},CAST(${body} AS JSON))`);
    if (Number(count) !== 1) throw new ServiceUnavailableException("原续租费用归属未保存");
    scope.assertCurrent();
  }
  async verifyReceipt(tenantId: string, orderId: string, receipt?: Exclude<ExtensionRentReceipt, { status: "unknown" }>) {
    const scope = this.scope(tenantId, orderId), { workspaceId } = scope;
    return this.store.$transaction(async tx => {
      await this.parent(tx, tenantId, workspaceId, orderId);
      if (receipt) {
        const original = await tx.rentalOrderExtension.findMany({ where: { id: receipt.extensionId, orderId, tenantId, workspaceId }, select: { id: true }, take: 2 });
        if (original.length !== 1 || original[0].id !== receipt.extensionId) throw new NotFoundException("原续租当前不可读");
      }
      if (receipt?.status === "committed") {
        const [record] = await loadConfirmedExtensionRent(tx, tenantId, workspaceId, orderId, receipt.extensionId);
        if (!record || record.actorId !== scope.actorId || record.operationId !== receipt.operationId || record.previewToken !== receipt.previewToken) return false;
        const order = await this.readOrder(tenantId, orderId, tx);
        if (!order || order.quoteId !== record.quoteId || order.currency !== record.currency) return false;
        if (!await this.visible(tx, tenantId, workspaceId, record.lines.flatMap(line => line.assets.map(asset => asset.assetId)))) throw scope.forbidden();
      } else if (receipt?.status === "rejected") {
        const rows = await tx.$queryRaw<{ assetId: string | null }[]>(sql`SELECT a.assetId FROM rental_allocations a
          JOIN rental_orders o ON o.id=a.orderId WHERE o.id=${orderId} AND o.tenantId=${tenantId} AND o.workspaceId=${workspaceId} LIMIT 401`);
        if (rows.length > 400) throw new ServiceUnavailableException("原续租资产范围无法完整核对");
        const ids = rows.flatMap(row => row.assetId ? [row.assetId] : []);
        if (ids.length && !await this.visible(tx, tenantId, workspaceId, ids)) throw scope.forbidden();
      }
      scope.assertCurrent(); return true;
    }, { isolationLevel: "RepeatableRead" });
  }
}
