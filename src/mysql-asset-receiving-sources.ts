/** 来源只读同一数据库快照；数量沿原地点围栏，单件沿调用方已核资产范围，不建立第二套库存账。 */
import { BadRequestException, ForbiddenException, ServiceUnavailableException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import type { RequestIdentity } from "@rental-os/platform-server/request-identity";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { RentalCoreFactContacts, RentalCoreFactStorage, RentalCoreFactTransaction } from "./core-fact-storage";
import { RENTAL_INDUSTRY_FEATURES, requireRentalIndustryEntitlement } from "./industry-entitlements";
import { assetProfileId } from "./asset-operating-profile";
import { STOCK_RECEIVING_READ_CODES, StockReceivingSourcesQuerySchema, type RentalAssetRegistrationSource,
  type RentalStockReceivingSource, type RentalStockReceivingSourcesQuery, type RentalStockReceivingSourcesView } from "./asset-receiving-sources";

/** 调用方先在同一tx核原资产可见性；不能拿首次状态变更冒充首次登记。 */
export async function readAssetRegistrationSource(tx: RentalCoreFactTransaction, tenantId: string,
  workspaceId: string, assetId: string): Promise<RentalAssetRegistrationSource> {
  const rows = await tx.rentalAssetStatusHistory.findMany({ where: { tenantId, workspaceId, assetId, source: "onboarding" },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 2 });
  if (!rows.length) return { status: "missing" };
  const row = rows[0];
  if (rows.length !== 1 || row.tenantId !== tenantId || row.workspaceId !== workspaceId || row.assetId !== assetId
    || row.source !== "onboarding" || row.fromStatus !== null || !assetProfileId.safeParse(row.id).success
    || !row.assetNo?.trim() || !(row.createdAt instanceof Date) || !Number.isFinite(row.createdAt.getTime()))
    return { status: "conflict" };
  return { status: "recorded", sourceType: "asset_onboarding", eventId: row.id, assetId,
    assetNoAtRegistration: row.assetNo, recordedAt: row.createdAt.toISOString(), quantity: 1,
    itemGroupIdAtRegistration: null, locationIdAtRegistration: null };
}
const instant = z.string().datetime({ offset: true });
const CursorSchema = z.object({ version: z.literal(1), tenantId: assetProfileId, workspaceId: assetProfileId,
  itemGroupId: assetProfileId.nullable(), locationId: assetProfileId.nullable(),
  recordedThrough: instant, createdAt: instant, id: assetProfileId }).strict();

export async function readStockReceivingSources<Tx extends RentalCoreFactTransaction>(store: RentalCoreFactStorage<Tx>,
  contacts: RentalCoreFactContacts<Tx>, tenantId: string, value: RentalStockReceivingSourcesQuery,
  locationWhere: () => Prisma.RentalStockLedgerEntryWhereInput): Promise<Omit<RentalStockReceivingSourcesView, "timeZone">> {
  const parsed = StockReceivingSourcesQuerySchema.safeParse(structuredClone(value));
  if (!parsed.success) throw new BadRequestException("入库来源筛选或分页引用无效");
  const input = parsed.data, identity = structuredClone(contacts.getRequestIdentity()) as Partial<RequestIdentity> | undefined;
  const workspaceId = contacts.getRequestWorkspaceId() ?? "", locations = structuredClone(contacts.getRequestLocationIds());
  const dataScope = contacts.getRequestDataScope(), userId = contacts.getRequestUserId();
  const assertCurrent = () => {
    if (!identity?.userId || userId !== identity.userId || identity.tenantId !== tenantId || identity.workspaceId !== workspaceId || !workspaceId
      || identity.isSaasAdmin || !["operator", "staff"].includes(identity.audience ?? "") || !Array.isArray(identity.permissions)
      || !STOCK_RECEIVING_READ_CODES.some(code => identity.permissions!.includes(code)) && !identity.permissions.includes("*")
      || !isDeepStrictEqual(identity, contacts.getRequestIdentity()) || !isDeepStrictEqual(locations, contacts.getRequestLocationIds())
      || dataScope !== contacts.getRequestDataScope() || userId !== contacts.getRequestUserId() || workspaceId !== contacts.getRequestWorkspaceId())
      throw new ForbiddenException("入库来源身份或当前范围已变化");
    if (input.locationId && locations !== undefined && !locations.includes(input.locationId))
      throw new ForbiddenException("入库来源地点不在当前范围");
  };
  assertCurrent();
  let cursor: z.infer<typeof CursorSchema> | undefined;
  if (input.cursor) {
    try { cursor = CursorSchema.parse(JSON.parse(Buffer.from(input.cursor, "base64url").toString("utf8"))); }
    catch { throw new BadRequestException("入库来源分页引用无效，请重新读取"); }
    if (cursor.tenantId !== tenantId || cursor.workspaceId !== workspaceId || cursor.itemGroupId !== (input.itemGroupId ?? null)
      || cursor.locationId !== (input.locationId ?? null) || Date.parse(cursor.createdAt) > Date.parse(cursor.recordedThrough))
      throw new BadRequestException("入库来源分页范围与筛选不一致");
  }
  const observedAt = new Date().toISOString(), recordedThrough = cursor?.recordedThrough ?? observedAt;
  if (Date.parse(recordedThrough) > Date.parse(observedAt)) throw new BadRequestException("入库来源截止时间不能在未来");
  const result = await store.$transaction(async tx => {
    assertCurrent();
    await requireRentalIndustryEntitlement(contacts.industryEntitlement, tx, { tenantId, workspaceId }, RENTAL_INDUSTRY_FEATURES.assetLifecycle);
    if (await contacts.resolveWorkspaceId(tx, tenantId) !== workspaceId) throw new ForbiddenException("入库来源经营空间已变化");
    // 筛选只能收窄原地点围栏，不能用用户locationId覆盖它。own继续原数量流水范围，不按可改姓名猜操作者身份。
    const where: Prisma.RentalStockLedgerEntryWhereInput = { tenantId, workspaceId, operationType: "receive",
      ...(input.itemGroupId ? { itemGroupId: input.itemGroupId } : {}), ...(input.locationId ? { locationId: input.locationId } : {}),
      AND: [locationWhere(), { createdAt: { lte: new Date(recordedThrough) } }, ...(cursor ? [{ OR: [
        { createdAt: { lt: new Date(cursor.createdAt) } }, { createdAt: new Date(cursor.createdAt), id: { lt: cursor.id } }
      ] }] : [])] };
    const original = await tx.rentalStockLedgerEntry.findMany({ where,
      include: { itemGroup: { select: { id: true, tenantId: true, workspaceId: true, name: true } },
        location: { select: { id: true, tenantId: true, workspaceId: true, name: true } } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: input.limit + 1 });
    const rows = original.slice(0, input.limit).map((row): RentalStockReceivingSource => {
      if (row.tenantId !== tenantId || row.workspaceId !== workspaceId || row.operationType !== "receive" || row.entryKind !== "single"
        || !assetProfileId.safeParse(row.id).success || !assetProfileId.safeParse(row.operationId).success
        || row.itemGroup.id !== row.itemGroupId || row.itemGroup.tenantId !== tenantId || row.itemGroup.workspaceId !== workspaceId
        || row.location.id !== row.locationId || row.location.tenantId !== tenantId || row.location.workspaceId !== workspaceId
        || locations !== undefined && !locations.includes(row.locationId)
        || input.locationId && input.locationId !== row.locationId || input.itemGroupId && input.itemGroupId !== row.itemGroupId
        || ![row.quantityDelta, row.onHandBefore, row.onHandAfter, row.maintenanceDelta, row.maintenanceQuantity, row.reservedQuantity].every(Number.isSafeInteger)
        || row.quantityDelta <= 0 || row.onHandBefore < 0 || row.onHandAfter !== row.onHandBefore + row.quantityDelta
        || row.maintenanceDelta !== 0 || row.maintenanceQuantity < 0 || row.reservedQuantity < 0
        || row.onHandAfter < row.maintenanceQuantity + row.reservedQuantity || !row.idempotencyKey || !/^[a-f\d]{64}$/u.test(row.requestFingerprint)
        || !(row.createdAt instanceof Date) || !Number.isFinite(row.createdAt.getTime()) || row.createdAt.getTime() > Date.parse(recordedThrough)
        || row.sourceOrderId !== null || row.sourceInspectionId !== null || row.sourceDispositionId !== null)
        throw new ServiceUnavailableException("原入库流水不完整，不能确认接收来源");
      return { sourceType: "stock_receive", entryId: row.id, operationId: row.operationId, recordedAt: row.createdAt.toISOString(),
        itemGroupId: row.itemGroupId, locationId: row.locationId, receivedQuantity: row.quantityDelta,
        onHandBefore: row.onHandBefore, onHandAfter: row.onHandAfter, batchLabel: row.batchNo, sourceDocumentNo: row.sourceDocumentNo,
        currentItemGroupName: row.itemGroup.name, currentLocationName: row.location.name };
    });
    const last = rows.at(-1), filters = { itemGroupId: input.itemGroupId ?? null, locationId: input.locationId ?? null };
    const nextCursor = original.length > input.limit && last ? Buffer.from(JSON.stringify({ version: 1, tenantId, workspaceId, ...filters,
      recordedThrough, createdAt: last.recordedAt, id: last.entryId })).toString("base64url") : null;
    assertCurrent();
    if (await contacts.resolveWorkspaceId(tx, tenantId) !== workspaceId) throw new ForbiddenException("入库来源经营空间已变化");
    return { observedAt, recordedThrough, filters, granularity: "item_group_location" as const, rows, nextCursor };
  }, { isolationLevel: "RepeatableRead" });
  assertCurrent(); return result;
}
