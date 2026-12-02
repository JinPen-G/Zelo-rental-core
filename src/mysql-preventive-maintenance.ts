/** 养护准备读取原设置、实物及检查的同一快照，沿原资产、批次和订单数据范围。 */
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { sqltag as sql } from "@prisma/client/runtime/library";
import type { RequestIdentity } from "@rental-os/platform-server/request-identity";
import { isDeepStrictEqual } from "node:util";
import { readRentalCategoryCode } from "./category-identity";
import type { RentalCoreFactContacts, RentalCoreFactStorage, RentalCoreFactTransaction } from "./core-fact-storage";
import type { CompositionMemberSource } from "./fixed-compositions";
import { readFrozenInspectionTemplates } from "./inspection-template-snapshot";
import { requireRentalIndustryEntitlement, RENTAL_INDUSTRY_FEATURES } from "./industry-entitlements";
import { assertRentalBusinessTenantAccessAfterLock, hasRentalBusinessTenantFence, lockRentalBusinessTenant } from "./mysql-business-fence";
import {
  MaintenanceBasisQuerySchema, mapMaintenanceLegacySettings, PM_READ_CODES, projectMaintenanceInspectionReading,
  type MaintenanceBasisQuery, type MaintenanceBasisView, type MaintenanceReadingPreview, type MaintenanceTargetPreview
} from "./preventive-maintenance";
import { createRentalBootstrapSystemRules } from "./tenant-bootstrap-defaults";

function hasPermission(identity: Partial<RequestIdentity>, codes: readonly string[]) {
  return Array.isArray(identity.permissions) && identity.permissions.some(code => code === "*" || codes.includes(code));
}

export function assertMaintenanceAuthority(identity: Partial<RequestIdentity> | undefined,
  tenantId: string, workspaceId: string, codes: readonly string[] = PM_READ_CODES): string {
  if (!identity?.userId || !workspaceId || identity.tenantId !== tenantId || identity.workspaceId !== workspaceId
    || identity.audience !== "operator" || identity.isSaasAdmin || !hasPermission(identity, codes))
    throw new ForbiddenException("当前身份缺少预防养护权限");
  return identity.userId;
}

function body(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === "string") {
    try { value = JSON.parse(value) as unknown; } catch { return undefined; }
  }
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

type Scope = { tenantId: string; workspaceId: string; categoryCode: string; identity: Partial<RequestIdentity>;
  locations: string[] | undefined; dataScope: RequestIdentity["dataScope"]; current: () => Promise<void> };

export class RentalPreventiveMaintenanceRepository<Tx extends RentalCoreFactTransaction> {
  constructor(private readonly store: RentalCoreFactStorage<Tx>, private readonly contacts: RentalCoreFactContacts<Tx>,
    private readonly sources: {
      assetWhere(tx: Tx, tenantId: string, workspaceId: string, id: string): Promise<Prisma.RentalAssetWhereInput>;
      orderWhere(): Prisma.RentalOrderWhereInput;
      lot(tx: Tx, tenantId: string, id: string, lock?: boolean): Promise<CompositionMemberSource>;
    }) {}

  private async scope(tx: Tx, tenantId: string): Promise<Scope> {
    const identity = structuredClone(this.contacts.getRequestIdentity()) as Partial<RequestIdentity> | undefined;
    const workspaceId = this.contacts.getRequestWorkspaceId() ?? "";
    const actor = assertMaintenanceAuthority(identity, tenantId, workspaceId);
    const dataScope = this.contacts.getRequestDataScope(), locations = structuredClone(this.contacts.getRequestLocationIds());
    if (!hasRentalBusinessTenantFence() || !dataScope || (dataScope === "store" || dataScope === "organization") && locations === undefined)
      throw new ForbiddenException("预防养护缺少当前经营空间和资料范围");
    const current = async () => {
      await assertRentalBusinessTenantAccessAfterLock(tx, tenantId);
      if (actor !== this.contacts.getRequestUserId() || dataScope !== this.contacts.getRequestDataScope()
        || !isDeepStrictEqual(identity, this.contacts.getRequestIdentity()) || !isDeepStrictEqual(locations, this.contacts.getRequestLocationIds())
        || workspaceId !== await this.contacts.resolveWorkspaceId(tx, tenantId))
        throw new ForbiddenException("预防养护当前权限或经营范围已变化");
    };
    await lockRentalBusinessTenant(tx, tenantId);
    await requireRentalIndustryEntitlement(this.contacts.industryEntitlement, tx, { tenantId, workspaceId }, RENTAL_INDUSTRY_FEATURES.preventiveMaintenance);
    await current();
    const workspace = await tx.businessWorkspace.findFirst({ where: { tenantId, id: workspaceId, status: "ACTIVE" },
      select: { id: true, tenantId: true, categoryCode: true } });
    if (!workspace || workspace.id !== workspaceId || workspace.tenantId !== tenantId) throw new ForbiddenException("当前经营空间不可用");
    return { tenantId, workspaceId, categoryCode: readRentalCategoryCode(workspace.categoryCode),
      identity: identity!, locations, dataScope, current };
  }

  private async legacy(tx: Tx, tenantId: string) {
    const [row] = await tx.$queryRaw<Array<{ id: string; versionNo: number; updatedAt: Date; fleet: unknown }>>(sql`
      SELECT id,versionNo,updatedAt,JSON_EXTRACT(content, '$.fleet') AS fleet FROM SystemParameterSet
      WHERE tenantId=${tenantId} AND module='system-rules' AND status='EFFECTIVE' ORDER BY versionNo DESC LIMIT 1`);
    if (!row) return mapMaintenanceLegacySettings(createRentalBootstrapSystemRules().fleet, null);
    return mapMaintenanceLegacySettings(body(row.fleet), { id: row.id, revision: row.versionNo, recordedAt: row.updatedAt.toISOString() });
  }

  private async target(tx: Tx, scope: Scope, input: MaintenanceBasisQuery): Promise<MaintenanceTargetPreview | null> {
    const id = input.subjectId, kind = input.subjectKind;
    if (!id || !kind) return null;
    const { tenantId, workspaceId, categoryCode, identity, locations, dataScope } = scope;
    const hidden = () => new NotFoundException("养护对象不在当前资料范围");
    const visible = (locationId: string) => locations === undefined || locations.includes(locationId);
    const preview: MaintenanceTargetPreview = { kind, id, itemGroupId: null, locationId: null, unit: null, quantity: null,
      sourceRevision: null, status: "available" };
    if (kind === "category") {
      if (id !== categoryCode || dataScope !== "all" || locations !== undefined) throw hidden();
      return preview;
    }
    if (kind === "model") {
      if (!hasPermission(identity, ["rental-core:catalog:view", "rental-core:catalog:manage"]))
        throw new ForbiddenException("查验养护型号需具备原目录读取权");
      if (!input.locationId || !visible(input.locationId) || dataScope === "own") throw hidden();
      const location = await tx.rentalFulfillmentLocation.findFirst({ where: { id: input.locationId, tenantId, workspaceId }, select: { id: true } });
      const group = await tx.rentalItemGroup.findFirst({ where: { id, tenantId, workspaceId, status: "enabled" }, select: { id: true, categoryCode: true, unit: true } });
      if (location?.id !== input.locationId || group?.id !== id || readRentalCategoryCode(group.categoryCode) !== categoryCode) throw hidden();
      return { ...preview, itemGroupId: id, locationId: location.id, unit: group.unit };
    }
    if (kind === "lot") {
      await requireRentalIndustryEntitlement(this.contacts.industryEntitlement, tx, scope, RENTAL_INDUSTRY_FEATURES.assetLifecycle);
      const lot = await this.sources.lot(tx, tenantId, id);
      if (lot.id !== id || !visible(lot.locationId) || Date.parse(lot.effectiveFrom) > Date.now()) throw hidden();
      if (input.quantity! > lot.quantity || input.unit !== lot.unit) throw new BadRequestException("养护数量或单位与原实收经营批次不符");
      const group = await tx.rentalItemGroup.findFirst({ where: { id: lot.itemGroupId, tenantId, workspaceId }, select: { id: true, categoryCode: true } });
      if (!group || readRentalCategoryCode(group.categoryCode) !== categoryCode) throw hidden();
      return { ...preview, itemGroupId: lot.itemGroupId, locationId: lot.locationId, unit: lot.unit, quantity: lot.quantity, sourceRevision: lot.revision };
    }
    if (!hasPermission(identity, ["rental-core:asset:view", "rental-core:asset:manage"]))
      throw new ForbiddenException("查验单件养护对象需具备原资产读取权");
    const asset = await tx.rentalAsset.findFirst({ where: { tenantId, workspaceId, AND: [{ id }, await this.sources.assetWhere(tx, tenantId, workspaceId, id)] },
      select: { id: true, itemGroupId: true, locationId: true,
        itemGroup: { select: { tenantId: true, workspaceId: true, categoryCode: true, unit: true } } } });
    if (!asset || asset.id !== id || !visible(asset.locationId) || asset.itemGroup.tenantId !== tenantId
      || asset.itemGroup.workspaceId !== workspaceId || readRentalCategoryCode(asset.itemGroup.categoryCode) !== categoryCode) throw hidden();
    if (input.quantity !== 1 || input.unit !== asset.itemGroup.unit) throw new BadRequestException("单件养护数量须为1并沿用型号单位");
    return { ...preview, itemGroupId: asset.itemGroupId, locationId: asset.locationId, unit: asset.itemGroup.unit, quantity: 1 };
  }

  private async reading(tx: Tx, scope: Scope, input: MaintenanceBasisQuery, target: MaintenanceTargetPreview | null): Promise<MaintenanceReadingPreview> {
    if (!input.inspectionId || !input.fieldCode || !target || target.kind !== "asset")
      return { status: "basis_insufficient", reason: "missing_request" };
    const { tenantId, workspaceId, categoryCode, identity, locations } = scope;
    if (!hasPermission(identity, ["rental-os:order:view"]))
      throw new ForbiddenException("查验原检查读数需具备原订单读取权");
    const row = await tx.rentalInspectionRecord.findFirst({ where: { id: input.inspectionId, tenantId, workspaceId,
      order: { AND: [{ tenantId, workspaceId }, this.sources.orderWhere()] } },
      select: { id: true, stage: true, revision: true, createdAt: true, updatedAt: true, templateId: true,
        templateCode: true, templateVersion: true, orderId: true, results: true,
        order: { select: { id: true, categoryCode: true, fulfillmentLocationId: true, returnLocationId: true, inspectionTemplateSnapshots: true } } } });
    if (!row || row.id !== input.inspectionId || row.orderId !== row.order.id || readRentalCategoryCode(row.order.categoryCode) !== categoryCode)
      throw new NotFoundException("原检查不在当前资料范围");
    const locationId = row.stage === "return" ? row.order.returnLocationId ?? row.order.fulfillmentLocationId : row.order.fulfillmentLocationId;
    if (locations !== undefined && !locations.includes(locationId)) throw new NotFoundException("原检查不在当前地点");
    const meta = body(body(row.results)?.__r1InspectionMeta);
    const boundAssetIds: string[] = [];
    if (row.stage === "pickup" && Array.isArray(meta?.pickupItems) && meta.pickupItems.length === 1) {
      const item = body(meta.pickupItems[0]);
      if (item?.assetId === target.id && item.quantity === 1 && item.itemGroupId === target.itemGroupId) boundAssetIds.push(target.id);
    }
    if (row.stage === "return" && Array.isArray(meta?.returnedItems) && meta.returnedItems.length === 1) {
      const item = body(meta.returnedItems[0]);
      if (typeof item?.allocationId === "string" && item.quantity === 1) {
        const allocation = await tx.rentalAllocation.findFirst({ where: { id: item.allocationId, orderId: row.orderId, status: "returned",
          orderLine: { orderId: row.orderId } }, select: { id: true, assetId: true, itemGroupId: true, quantity: true, metadata: true } });
        if (allocation?.id === item.allocationId && allocation.assetId === target.id && allocation.quantity === 1
          && allocation.itemGroupId === target.itemGroupId && !body(allocation.metadata)?.exchangeId) boundAssetIds.push(target.id);
      }
    }
    let snapshotFields: unknown;
    if (!meta?.exchangeId) {
      try {
        const matches = readFrozenInspectionTemplates(row.order.inspectionTemplateSnapshots, tenantId, categoryCode)
          .filter(template => template.id === row.templateId && template.stage === row.stage
            && template.code === row.templateCode && template.version === row.templateVersion);
        if (matches.length === 1) snapshotFields = matches[0].fields;
      } catch (error) {
        if (!(error instanceof ConflictException)) throw error;
      }
    }
    return projectMaintenanceInspectionReading({ anchorAssetId: target.id, boundAssetIds, fieldCode: input.fieldCode, snapshotFields,
      results: row.results, source: { id: row.id, orderId: row.orderId, revision: row.revision, templateId: row.templateId,
        templateVersion: row.templateVersion, recordedAt: row.revision === 1 ? row.createdAt.toISOString() : row.updatedAt.toISOString() },
      capturedAt: row.createdAt.toISOString(), maxAgeDays: input.maxAgeDays, now: new Date() });
  }

  async basis(tenantId: string, value: unknown): Promise<MaintenanceBasisView> {
    const input = MaintenanceBasisQuerySchema.safeParse(value);
    if (!input.success) throw new BadRequestException("养护准备查询字段无效");
    return this.store.$transaction(async tx => {
      const scope = await this.scope(tx, tenantId);
      const legacySettings = await this.legacy(tx, tenantId);
      const target = await this.target(tx, scope, input.data);
      const reading = await this.reading(tx, scope, input.data, target);
      await scope.current();
      return { workspaceId: scope.workspaceId, categoryCode: scope.categoryCode, legacySettings, target, reading };
    }, { isolationLevel: "RepeatableRead" });
  }
}
