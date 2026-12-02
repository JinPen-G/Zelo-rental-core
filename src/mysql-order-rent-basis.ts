import { BadRequestException, ForbiddenException, NotFoundException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { sqltag as sql } from "@prisma/client/runtime/library";
import type { RequestIdentity } from "@rental-os/platform-server/request-identity";
import { isDeepStrictEqual } from "node:util";
import { assetProfileId } from "./asset-operating-profile";
import type { RentalCoreFactContacts, RentalCoreFactStorage, RentalCoreFactTransaction } from "./core-fact-storage";
import { requireRentalIndustryEntitlement, RENTAL_INDUSTRY_FEATURES } from "./industry-entitlements";
import { originalRentBasis, RENTAL_REVENUE_VIEW, type OrderRentBasis } from "./order-rent-basis";
import { readOrderAssetRent } from "./mysql-order-asset-rent";
import { requestFingerprint } from "./mysql-idempotency";

export function orderRentScope<Tx extends RentalCoreFactTransaction>(contacts: RentalCoreFactContacts<Tx>, tenantId: string, orderId: string) {
  if (!assetProfileId.safeParse(orderId).success) throw new BadRequestException("订单标识无效");
  const identity = structuredClone(contacts.getRequestIdentity()) as Partial<RequestIdentity> | undefined;
  const workspaceId = contacts.getRequestWorkspaceId();
  const has = (code: string) => identity?.permissions?.some(permission => permission === code || permission === "*");
  const forbidden = () => new ForbiddenException("原始租金依据的身份或范围不符");
  if (!identity?.userId || identity.userId !== contacts.getRequestUserId() || !workspaceId ||
    identity.tenantId !== tenantId || identity.workspaceId !== workspaceId || identity.isSaasAdmin ||
    (identity.audience !== "staff" && identity.audience !== "operator") || !has(RENTAL_REVENUE_VIEW) || !has("rental-os:order:view")) throw forbidden();

  const locations = structuredClone(contacts.getRequestLocationIds());
  const scope = contacts.getRequestDataScope();
  const assertCurrent = () => {
    if (!isDeepStrictEqual(identity, contacts.getRequestIdentity()) || !isDeepStrictEqual(locations, contacts.getRequestLocationIds())
      || scope !== contacts.getRequestDataScope() || workspaceId !== contacts.getRequestWorkspaceId()
      || identity.userId !== contacts.getRequestUserId()) throw forbidden();
  };
  return { actorId: identity.userId, workspaceId, has, assertCurrent, forbidden };
}

export async function readOriginalOrderRentBasis<Tx extends RentalCoreFactTransaction>(
  store: RentalCoreFactStorage<Tx>, contacts: RentalCoreFactContacts<Tx>, tenantId: string, orderId: string,
  orderWhere: () => Prisma.RentalOrderWhereInput,
  assetWhere?: (tx: Tx, workspaceId: string) => Promise<Prisma.RentalAssetWhereInput>, existingTx?: Tx
): Promise<OrderRentBasis> {
  const { workspaceId, has, assertCurrent, forbidden } = orderRentScope(contacts, tenantId, orderId);
  const read = async (tx: Tx) => {
    await requireRentalIndustryEntitlement(contacts.industryEntitlement, tx, { tenantId, workspaceId }, RENTAL_INDUSTRY_FEATURES.assetLifecycle);
    if (await contacts.resolveWorkspaceId(tx, tenantId) !== workspaceId) throw forbidden();
    const parent = await tx.rentalOrder.findFirst({
      where: { id: orderId, tenantId, workspaceId, AND: [orderWhere()] },
      select: { id: true, tenantId: true, workspaceId: true, quoteId: true, quoteNo: true, currency: true, updatedAt: true,
        startAt: true, endAt: true, status: true, fulfillmentMode: true, actualRentalStartAt: true,
        lines: { select: { id: true, cancelledQuantity: true, inventoryMode: true }, take: 201, orderBy: { id: "asc" } } }
    });
    if (!parent) throw new NotFoundException("订单不存在或不可读取原始租金依据");
    if (parent.id !== orderId || parent.tenantId !== tenantId || parent.workspaceId !== workspaceId) throw forbidden();

    const header = { orderId, quoteId: parent.quoteId, quoteNo: parent.quoteNo, currency: parent.currency,
      orderUpdatedAt: parent.updatedAt.toISOString() };
    // Bound historical JSON at the storage boundary and project only the pricing fields.
    const rows = await tx.$queryRaw<{ quoteId: string; quoteNo: string; currency: string; linked: number | bigint;
      rentalAmount: Prisma.Decimal; discountAmount: Prisma.Decimal; couponAmount: Prisma.Decimal; basis: unknown; orderCharges: unknown;
      originalTerm: unknown; originalInventory: unknown }[]>(sql`
      SELECT q.id AS quoteId, q.quoteNo, q.currency, q.rentalAmount, q.discountAmount, q.couponAmount,
        (q.categoryCode = o.categoryCode AND q.categoryVersionId <=> o.categoryVersionId
          AND q.createdAt <= o.createdAt) AS linked,
        CASE WHEN COALESCE(OCTET_LENGTH(CAST(JSON_EXTRACT(q.request, '$.lines') AS CHAR)), 0)
          + COALESCE(OCTET_LENGTH(CAST(q.chargeLines AS CHAR)), 0)
          + COALESCE(OCTET_LENGTH(CAST(q.rentalLineAmounts AS CHAR)), 0)
          + COALESCE(OCTET_LENGTH(CAST(q.discountEvaluations AS CHAR)), 0)
          + COALESCE(OCTET_LENGTH(CAST(q.couponEvaluation AS CHAR)), 0)
          + COALESCE(OCTET_LENGTH(CAST(q.membershipBenefitEvaluations AS CHAR)), 0) <= 1048576
        THEN JSON_OBJECT('lines', JSON_EXTRACT(q.request, '$.lines'), 'charges', q.chargeLines,
          'targetAmounts', q.rentalLineAmounts, 'plans', q.discountEvaluations,
          'coupon', q.couponEvaluation, 'members', q.membershipBenefitEvaluations)
        ELSE JSON_OBJECT() END AS basis,
        CASE WHEN OCTET_LENGTH(CAST(o.chargeLines AS CHAR)) <= 1048576 THEN o.chargeLines ELSE NULL END AS orderCharges,
        JSON_OBJECT('startAt',JSON_EXTRACT(q.request,'$.startAt'),'endAt',JSON_EXTRACT(q.request,'$.endAt'),
          'fulfillmentMode',JSON_EXTRACT(q.request,'$.fulfillmentMode')) AS originalTerm,
        CASE WHEN OCTET_LENGTH(CAST(q.inventoryBasis AS CHAR))<=1048576 THEN q.inventoryBasis ELSE NULL END AS originalInventory
      FROM rental_orders AS o
      JOIN rental_quotes AS q ON q.id = o.quoteId AND q.tenantId = o.tenantId AND q.workspaceId = o.workspaceId
      WHERE o.id = ${orderId} AND o.tenantId = ${tenantId} AND o.workspaceId = ${workspaceId}
        AND o.updatedAt = ${parent.updatedAt}
      LIMIT 1`);
    assertCurrent();

    if (!rows.length) return originalRentBasis(workspaceId, header, null);
    const [row] = rows;
    if (rows.length !== 1 || row.quoteId !== parent.quoteId || row.quoteNo !== parent.quoteNo ||
      row.currency !== parent.currency || Number(row.linked) !== 1) return originalRentBasis(workspaceId, header, {});

    let basis: unknown = row.basis;
    if (typeof basis === "string") {
      try { basis = JSON.parse(basis) as unknown; }
      catch { return originalRentBasis(workspaceId, header, {}); }
    }
    let orderCharges = row.orderCharges;
    if (typeof orderCharges === "string") {
      try { orderCharges = JSON.parse(orderCharges) as unknown; }
      catch { orderCharges = null; }
    }
    const result = originalRentBasis(workspaceId, header, {
      ...(basis && typeof basis === "object" ? basis : {}),
      rentalAmount: Number(row.rentalAmount), discountAmount: Number(row.discountAmount), couponAmount: Number(row.couponAmount)
    }, orderCharges, parent.lines.length <= 200 ? parent.lines.map(line => line.id) : []);
    if (result.status === "available") {
      const lines = result.groups.flatMap(group => group.lines);
      result.assetAttributions = await readOrderAssetRent(tx, tenantId, workspaceId, parent,
        lines, { term: row.originalTerm, inventory: row.originalInventory },
        has("rental-core:asset:view") || has("rental-core:asset:manage") ? assetWhere : undefined);
      for (const preview of result.assetAttributions) if (preview.status === "preview") {
        const sourceLine = lines.find(line => line.quoteLine === preview.quoteLine);
        result.previewTokens[preview.quoteLine] = requestFingerprint({ tenantId, workspaceId, header, sourceLine, preview });
      }
      assertCurrent();
    }
    return result;
  };
  return existingTx ? read(existingTx) : store.$transaction(read, { isolationLevel: "RepeatableRead" });
}
