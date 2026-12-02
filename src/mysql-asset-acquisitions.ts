/** 取得凭证与接收数量关联；Tenant→空间→原来源锁，凭证/来源占用/履历和调用方原收据同事务。 */
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import type { RequestIdentity } from "@rental-os/platform-server/request-identity";
import { sqltag as sql, join } from "@prisma/client/runtime/library";
import { assertConfirmedReceiptCostsRetained } from "./mysql-receipt-costs";
import { ACQUISITION_COST_VIEW, acquisitionCostBasis } from "./acquisition-cost-basis";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { frozenFileContentHash } from "@rental-os/platform-contracts/file-content-binding";
import { ACQUISITION_EVIDENCE_BINDING } from "./acquisition-evidence";
import type { RentalCoreFactContacts, RentalCoreFactStorage, RentalCoreFactTransaction } from "./core-fact-storage";
import { lockRentalBusinessTenant } from "./mysql-business-fence";
import { RENTAL_INDUSTRY_FEATURES, requireRentalIndustryEntitlement } from "./industry-entitlements";
import { readAssetRegistrationSource } from "./mysql-asset-receiving-sources";
import { OperatingLotRootSchema, type OperatingLotSource } from "./operating-lots";
import { ACQUISITION_ACTIONS, ACQUISITION_LIMITS, ACQUISITION_READ_CODES, AssetAcquisitionSchema, AcquisitionSourceSchema,
  acquisitionActionSchema, acquisitionWritePermission, type AcquisitionAction, type AcquisitionCommand, type AcquisitionEvent,
  type AcquisitionFields, type AcquisitionOptions, type AcquisitionSource, type AcquisitionView,
  type AssetAcquisition, type LinkAcquisition, type SaveAcquisition, type VoidAcquisitionLink } from "./asset-acquisitions";

export function assertAcquisitionAuthority(identity: Partial<RequestIdentity> | undefined, tenantId: string, workspaceId: string, action?: AcquisitionAction) {
  const codes: readonly string[] = action ? [acquisitionWritePermission(action)] : ACQUISITION_READ_CODES;
  if (!identity?.userId || identity.tenantId !== tenantId || identity.workspaceId !== workspaceId || !workspaceId || identity.isSaasAdmin
    || !["operator", "staff"].includes(identity.audience ?? "") || !Array.isArray(identity.permissions)
    || !codes.some(code => identity.permissions!.includes(code)) && !identity.permissions.includes("*"))
    throw new ForbiddenException("当前身份缺少取得凭证权限");
  return identity.userId;
}
type Row = { id: string; tenantId: string; workspaceId: string; revision: number; status: string; body: unknown };
type Claim = { id: string; acquisitionId: string; lineId: string; sourceType: string; sourceId: string; quantity: number; status: string };
const decode = (body: unknown) => { try { return typeof body === "string" ? JSON.parse(body) as unknown : body; }
  catch { throw new ServiceUnavailableException("取得凭证原文不可读取"); } };
const idSchema = z.string().uuid();
export class RentalAssetAcquisitionRepository<Tx extends RentalCoreFactTransaction> {
  constructor(private readonly store: RentalCoreFactStorage<Tx>, private readonly contacts: RentalCoreFactContacts<Tx>,
    private readonly assetWhere: (tx: Tx, tenantId: string, workspaceId: string, assetId?: string) => Promise<Prisma.RentalAssetWhereInput>) {}
  private scope(tx: Tx, tenantId: string, action?: AcquisitionAction) {
    const identity = structuredClone(this.contacts.getRequestIdentity()) as Partial<RequestIdentity> | undefined;
    const workspaceId = this.contacts.getRequestWorkspaceId() ?? "", locations = structuredClone(this.contacts.getRequestLocationIds());
    const dataScope = this.contacts.getRequestDataScope(), actor = assertAcquisitionAuthority(identity, tenantId, workspaceId, action);
    const current = async () => {
      assertAcquisitionAuthority(this.contacts.getRequestIdentity() as Partial<RequestIdentity>, tenantId, workspaceId, action);
      if (!isDeepStrictEqual(identity, this.contacts.getRequestIdentity()) || !isDeepStrictEqual(locations, this.contacts.getRequestLocationIds())
        || dataScope !== this.contacts.getRequestDataScope() || actor !== this.contacts.getRequestUserId()
        || await this.contacts.resolveWorkspaceId(tx, tenantId) !== workspaceId) throw new ForbiddenException("取得凭证身份或范围已变化");
    };
    const location = (id: string) => { if (locations !== undefined && !locations.includes(id)) throw new ForbiddenException("取得凭证地点不在当前范围"); };
    return { workspaceId, actor, locations, dataScope, current, location };
  }
  private parse(row: Row, tenantId: string, workspaceId: string): AssetAcquisition {
    const result = AssetAcquisitionSchema.safeParse(decode(row.body));
    if (!result.success || row.tenantId !== tenantId || row.workspaceId !== workspaceId || result.data.tenantId !== tenantId
      || result.data.workspaceId !== workspaceId || row.id !== result.data.id || row.revision !== result.data.revision || row.status !== result.data.status)
      throw new ServiceUnavailableException("取得凭证原事实不完整");
    const record = result.data;
    if (new Set(record.links.map(link => link.id)).size !== record.links.length
      || record.linesContext.length !== record.fields.lines.length || record.fields.lines.some(line => record.linesContext.filter(x => x.lineId === line.id).length !== 1)
      || record.links.some(link => !record.fields.lines.some(line => line.id === link.lineId) || link.status === "active" && (link.voidedAt !== null || link.voidedBy !== null)))
      throw new ServiceUnavailableException("取得凭证原来源链不完整");
    return record;
  }
  private async load(tx: Tx, tenantId: string, workspaceId: string, id: string, locked = false) {
    if (!idSchema.safeParse(id).success) throw new BadRequestException("取得凭证标识无效");
    const rows = await tx.$queryRaw<Row[]>(sql`SELECT id,tenantId,workspaceId,revision,status,body FROM rental_asset_acquisitions
      WHERE tenantId=${tenantId} AND workspaceId=${workspaceId} AND id=${id} ${locked ? sql`FOR UPDATE` : sql``}`);
    if (rows.length > 1) throw new ServiceUnavailableException("取得凭证不唯一");
    return rows[0] ? this.parse(rows[0], tenantId, workspaceId) : null;
  }
  private async visible(tx: Tx, scope: ReturnType<RentalAssetAcquisitionRepository<Tx>["scope"]>, record: AssetAcquisition) {
    if (scope.dataScope === "own" && record.createdBy !== scope.actor) throw new ForbiddenException("取得凭证不在本人范围");
    record.fields.lines.forEach(line => scope.location(line.locationId));
    for (const assetId of [...new Set(record.links.map(link => link.source.assetId).filter((id): id is string => id !== null))]) {
      const row = await tx.rentalAsset.findFirst({ where: { id: assetId, tenantId: record.tenantId, workspaceId: scope.workspaceId,
        AND: [await this.assetWhere(tx, record.tenantId, scope.workspaceId, assetId)] }, select: { id: true } });
      if (!row || row.id !== assetId) throw new ForbiddenException("取得凭证关联资产不在当前范围");
    }
  }
  private async claims(tx: Tx, record: AssetAcquisition) {
    const claims = await tx.$queryRaw<Claim[]>(sql`SELECT id,acquisitionId,lineId,sourceType,sourceId,quantity,status FROM rental_asset_acquisition_claims
      WHERE tenantId=${record.tenantId} AND workspaceId=${record.workspaceId} AND acquisitionId=${record.id} ORDER BY id`);
    const expected = record.links.map(link => ({ id: link.id, acquisitionId: record.id, lineId: link.lineId, sourceType: link.source.type,
      sourceId: link.source.id, quantity: link.quantity, status: link.status })).sort((a, b) => a.id.localeCompare(b.id));
    if (!isDeepStrictEqual(claims, expected)) throw new ServiceUnavailableException("取得凭证与原来源关联账不一致");
  }
  /** 文件原修订也须在当前范围，后继正文改地点不能开放旧范围的证据。 */
  private async visibleDocumentRevision(tx: Tx, scope: ReturnType<RentalAssetAcquisitionRepository<Tx>["scope"]>, record: AssetAcquisition, revision: number) {
    if (!Number.isSafeInteger(revision) || revision < 1 || revision > record.revision) throw new ConflictException("原凭证修订无效");
    const rows = await tx.$queryRaw<Array<{ body: unknown }>>(sql`SELECT body FROM rental_asset_acquisition_events
      WHERE tenantId=${record.tenantId} AND workspaceId=${record.workspaceId} AND acquisitionId=${record.id} AND revision=${revision}`);
    const event = rows.length === 1 ? decode(rows[0].body) as AcquisitionEvent : undefined;
    const parsed = AssetAcquisitionSchema.safeParse(event?.after);
    if (!parsed.success || parsed.data.id !== record.id || parsed.data.tenantId !== record.tenantId || parsed.data.workspaceId !== record.workspaceId
      || parsed.data.revision !== revision) throw new ServiceUnavailableException("缺少原凭证修订");
    await this.visible(tx, scope, parsed.data);
  }
  /** 只供文件参加者复用调用方事务；original_result仅放行原操作观察/冻结归档，不能返回凭证正文。 */
  async fileReference(tenantId: string, id: string, tx: Tx, purpose: "ordinary" | "original_result", revision?: number) {
    const scope = this.scope(tx, tenantId);
    await lockRentalBusinessTenant(tx, tenantId);
    if (purpose === "ordinary") await requireRentalIndustryEntitlement(this.contacts.industryEntitlement, tx,
      { tenantId, workspaceId: scope.workspaceId }, RENTAL_INDUSTRY_FEATURES.assetLifecycle);
    const spaces = await tx.$queryRaw<Array<{ id: string }>>(sql`SELECT id FROM business_workspaces WHERE tenantId=${tenantId} AND id=${scope.workspaceId} LOCK IN SHARE MODE`);
    if (spaces.length !== 1) throw new ForbiddenException("取得凭证经营空间已变化");
    const record = await this.load(tx, tenantId, scope.workspaceId, id, true);
    if (!record) throw new NotFoundException("取得凭证不在当前范围");
    await this.visible(tx, scope, record); await this.claims(tx, record);
    if (revision !== undefined) await this.visibleDocumentRevision(tx, scope, record, revision);
    await scope.current(); return { id: record.id, revision: record.revision, status: record.status };
  }
  private async assertEvidence(tx: Tx, scope: ReturnType<RentalAssetAcquisitionRepository<Tx>["scope"]>, record: AssetAcquisition) {
    const ids = record.fields.evidenceFileIds;
    if (!ids?.length) return;
    type File = Pick<Prisma.FileAssetGetPayload<{}>, "id" | "tenantId" | "businessModule" | "businessType" | "businessId" | "uploadScene"
      | "status" | "storageProvider" | "storageKey" | "checksum" | "metadata">;
    const rows = await tx.$queryRaw<File[]>(sql`SELECT id,tenantId,businessModule,businessType,businessId,uploadScene,status,storageProvider,storageKey,checksum,metadata
      FROM FileAsset WHERE tenantId=${record.tenantId} AND id IN (${join([...ids].sort())}) ORDER BY id LOCK IN SHARE MODE`);
    if (rows.length !== ids.length) throw new ConflictException("凭证附件缺失或尚未完成");
    for (const row of rows) {
      row.metadata = decode(row.metadata) as File["metadata"];
      const meta = row.metadata as Record<string, unknown> | null;
      if (!ids.includes(row.id) || row.tenantId !== record.tenantId || row.businessModule !== ACQUISITION_EVIDENCE_BINDING.businessModule
        || row.businessType !== ACQUISITION_EVIDENCE_BINDING.businessType || row.uploadScene !== ACQUISITION_EVIDENCE_BINDING.uploadScene
        || row.businessId !== record.id || row.status !== "active" || meta?.workspaceId !== record.workspaceId
        || !frozenFileContentHash(row) || meta.acquisitionContentHash !== frozenFileContentHash(row)) throw new ConflictException("凭证附件绑定或冻结内容无效");
      await this.visibleDocumentRevision(tx, scope, record, Number(meta.acquisitionRevision));
    }
  }
  read(tenantId: string, id: string, allowMissing = false) {
    return this.readScoped(tenantId, id, allowMissing, true);
  }
  /** Cost participant uses the caller's original business transaction and object ACL. */
  async receiptCostDocument(tx: Tx, tenantId: string, claimId: string, lock: boolean) {
    const scope = this.scope(tx, tenantId);
    if (!idSchema.safeParse(claimId).success) throw new BadRequestException("接收关联标识无效");
    const refs = await tx.$queryRaw<Array<{ acquisitionId: string }>>(sql`SELECT acquisitionId FROM rental_asset_acquisition_claims
      WHERE tenantId=${tenantId} AND workspaceId=${scope.workspaceId} AND id=${claimId}`);
    if (refs.length !== 1) throw new NotFoundException("原实收关联不在当前范围");
    const record = await this.load(tx, tenantId, scope.workspaceId, refs[0].acquisitionId, lock);
    if (!record) throw new NotFoundException("取得凭证不在当前范围");
    await this.visible(tx, scope, record);
    await this.claims(tx, record);
    const claim = record.links.find(link => link.id === claimId);
    if (!claim) throw new ServiceUnavailableException("取得凭证与原来源关联账不一致");
    await scope.current();
    const checked = new Set([record.revision]);
    const assertRevisionVisible = async (revision: number) => {
      if (!checked.has(revision)) {
        await this.visibleDocumentRevision(tx, scope, record, revision);
        checked.add(revision);
      }
    };
    return { record, claim, assertCurrent: scope.current, assertRevisionVisible };
  }
  async verifyCostReceipt(tx: Tx, record: AssetAcquisition, claim: AssetAcquisition["links"][number], lock: boolean) {
    const original = await this.source(tx, record.tenantId, record.workspaceId, claim.source.type, claim.source.id, lock);
    if (original.id !== claim.source.id || original.assetId !== claim.source.assetId
      || original.operationId !== claim.source.operationId || original.recordedAt !== claim.source.recordedAt
      || original.quantity !== claim.source.quantity || (original.type === "stock_receive" &&
        (original.itemGroupId !== claim.source.itemGroupId || original.locationId !== claim.source.locationId)))
      throw new ConflictException("原接收依据已变化");
  }
  async costBasis(tenantId: string, id: string, revision: number) {
    if (!Number.isSafeInteger(revision) || revision < 1) throw new BadRequestException("取得凭证修订无效");
    return this.store.$transaction(async tx => {
      const scope = this.scope(tx, tenantId);
      const identity = this.contacts.getRequestIdentity() as Partial<RequestIdentity>;
      if (!identity.permissions?.some(code => code === ACQUISITION_COST_VIEW || code === "*"))
        throw new ForbiddenException("当前身份缺少资产成本查看权限");
      await requireRentalIndustryEntitlement(this.contacts.industryEntitlement, tx,
        { tenantId, workspaceId: scope.workspaceId }, RENTAL_INDUSTRY_FEATURES.assetLifecycle);
      await scope.current();
      const record = await this.load(tx, tenantId, scope.workspaceId, id);
      if (!record) throw new NotFoundException("取得凭证不在当前范围");
      await this.visible(tx, scope, record);
      if (record.revision !== revision || record.status !== "confirmed") throw new ConflictException("取得凭证确认版本已变化");
      await this.claims(tx, record);
      for (const claim of record.links.filter(link => link.status === "active")) {
        await this.verifyCostReceipt(tx, record, claim, false);
      }
      await scope.current();
      return acquisitionCostBasis(record);
    }, { isolationLevel: "RepeatableRead" });
  }
  /** 批次登记仅消费原确认版本及有效接收份额；调用方已持Tenant/空间锁，禁止独立事务。 */
  async operatingLotSource(tx: Tx, tenantId: string, id: string, revision: number, claimId: string): Promise<OperatingLotSource> {
    const scope = this.scope(tx, tenantId), record = await this.load(tx, tenantId, scope.workspaceId, id, true);
    if (!record) throw new NotFoundException("取得凭证不在当前范围");
    await this.visible(tx, scope, record); await this.claims(tx, record);
    if (record.status !== "confirmed" || record.revision !== revision) throw new ConflictException("取得凭证确认版本已变化");
    const claim = record.links.find(link => link.id === claimId), line = record.fields.lines.find(line => line.id === claim?.lineId);
    if (!claim || claim.status !== "active" || claim.source.type !== "stock_receive" || !line?.unit) throw new ConflictException("经营批次须有有效的原数量接收关联及计量单位");
    const source = await this.source(tx, tenantId, scope.workspaceId, "stock_receive", claim.source.id, true);
    if (!isDeepStrictEqual({ ...source, label: claim.source.label }, claim.source)) throw new ConflictException("原数量接收来源已变化");
    const group = await tx.rentalItemGroup.findFirst({ where: { id: line.itemGroupId, tenantId, workspaceId: scope.workspaceId },
      select: { inventoryMode: true, unit: true } });
    if (group?.inventoryMode !== "QUANTITY" || group.unit !== line.unit) throw new ConflictException("当前仅数量型原单位可登记经营批次");
    const names = record.linesContext.find(row => row.lineId === line.id)!;
    await scope.current();
    return { acquisitionId: id, acquisitionRevision: record.revision, claimId, lineId: line.id, receiptId: source.id,
      receiptOperationId: source.operationId!, receiptRecordedAt: source.recordedAt, receivedQuantity: source.quantity, claimQuantity: claim.quantity,
      itemGroupId: line.itemGroupId, locationId: line.locationId, itemGroupName: names.itemGroupName, locationName: names.locationName,
      unit: line.unit, currency: record.fields.currency, source: record.fields.source };
  }
  private async assertLotSourcesRetained(tx: Tx, before: AssetAcquisition, after: AssetAcquisition) {
    const rows = await tx.$queryRaw<Array<{ id: string; claimId: string; body: unknown }>>(sql`SELECT id,claimId,body FROM rental_operating_lot_roots
      WHERE tenantId=${before.tenantId} AND workspaceId=${before.workspaceId} AND acquisitionId=${before.id} ORDER BY id FOR UPDATE`);
    for (const row of rows) {
      const parsed = OperatingLotRootSchema.safeParse(decode(row.body));
      if (!parsed.success || parsed.data.id !== row.id || parsed.data.source.claimId !== row.claimId
        || parsed.data.tenantId !== before.tenantId || parsed.data.workspaceId !== before.workspaceId || parsed.data.source.acquisitionId !== before.id)
        throw new ServiceUnavailableException("经营批次原来源不可核验");
      const claim = after.links.find(link => link.id === row.claimId), original = before.links.find(link => link.id === row.claimId);
      if (!claim || !original || !isDeepStrictEqual(claim, original) || claim.status !== "active") throw new ConflictException("原接收已登记经营批次，不能撤销来源关联");
      const line = after.fields.lines.find(line => line.id === original.lineId), previous = before.fields.lines.find(line => line.id === original.lineId)!;
      const financialFields = (value: AssetAcquisition) => ({ supplierName: value.fields.supplierName, sourceReference: value.fields.sourceReference,
        source: value.fields.source, occurredAt: value.fields.occurredAt, currency: value.fields.currency });
      if (!line || !isDeepStrictEqual({ ...line, note: null }, { ...previous, note: null }) || !isDeepStrictEqual(financialFields(before), financialFields(after)))
        throw new ConflictException("原来源已用于经营批次，数量、金额及取得依据须沿后续来源调整办理，不能覆盖");
    }
  }
  async receiptRevision(tenantId: string, id: string, allowMissing: boolean) {
    return (await this.readScoped(tenantId, id, allowMissing, false))?.record.revision ?? null;
  }
  private async readScoped(tenantId: string, id: string, allowMissing: boolean, requireEntitlement: boolean): Promise<Omit<AcquisitionView, "timeZone"> | null> {
    return this.store.$transaction(async tx => {
      const scope = this.scope(tx, tenantId);
      if (requireEntitlement) await requireRentalIndustryEntitlement(this.contacts.industryEntitlement, tx,
        { tenantId, workspaceId: scope.workspaceId }, RENTAL_INDUSTRY_FEATURES.assetLifecycle);
      await scope.current(); const record = await this.load(tx, tenantId, scope.workspaceId, id);
      if (!record) { await scope.current(); if (allowMissing) return null; throw new NotFoundException("取得凭证不在当前范围"); }
      await this.visible(tx, scope, record); await this.claims(tx, record);
      const rows = await tx.$queryRaw<Array<{ revision: number; body: unknown }>>(sql`SELECT revision,body FROM rental_asset_acquisition_events
        WHERE tenantId=${tenantId} AND workspaceId=${scope.workspaceId} AND acquisitionId=${id} ORDER BY revision DESC LIMIT 51`);
      const history = rows.slice(0, ACQUISITION_LIMITS.history).map((row, index) => {
        const event = decode(row.body) as AcquisitionEvent;
        if (!event || !ACQUISITION_ACTIONS.includes(event.action) || typeof event.operationId !== "string" || typeof event.reason !== "string"
          || row.revision !== record.revision - index || !AssetAcquisitionSchema.safeParse(event.after).success
          || event.after.id !== id || event.after.tenantId !== tenantId || event.after.workspaceId !== scope.workspaceId || event.after.revision !== row.revision
          || index === 0 && !isDeepStrictEqual(event.after, record)
          || (row.revision === 1 ? event.before !== null : !AssetAcquisitionSchema.safeParse(event.before).success
            || event.before?.id !== id || event.before?.tenantId !== tenantId || event.before?.workspaceId !== scope.workspaceId
            || event.before?.revision !== row.revision - 1)) throw new ServiceUnavailableException("取得凭证履历不完整");
        return event;
      });
      if (history.length !== Math.min(record.revision, ACQUISITION_LIMITS.history)) throw new ServiceUnavailableException("取得凭证缺少原修订");
      for (let i = 1; i < history.length; i++) if (!isDeepStrictEqual(history[i - 1].before, history[i].after)) throw new ServiceUnavailableException("取得凭证修订前像不一致");
      // 历史前像可能属于后来已撤销的地点，不能仅按当前正文开放历史金额。
      for (const event of history) { await this.visible(tx, scope, event.after); if (event.before) await this.visible(tx, scope, event.before); }
      await scope.current(); return { record, history, historyTruncated: rows.length > ACQUISITION_LIMITS.history };
    }, { isolationLevel: "RepeatableRead" });
  }
  async list(tenantId: string, offset: number, sourceType?: string, sourceId?: string) {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100_000) throw new BadRequestException("取得凭证分页无效");
    if (Boolean(sourceType) !== Boolean(sourceId) || sourceType && !AcquisitionSourceSchema.shape.type.safeParse(sourceType).success
      || sourceId && !AcquisitionSourceSchema.shape.id.safeParse(sourceId).success) throw new BadRequestException("取得凭证来源筛选无效");
    return this.store.$transaction(async tx => {
      const scope = this.scope(tx, tenantId);
      await requireRentalIndustryEntitlement(this.contacts.industryEntitlement, tx,
        { tenantId, workspaceId: scope.workspaceId }, RENTAL_INDUSTRY_FEATURES.assetLifecycle);
      await scope.current();
      const locationClause = scope.locations === undefined ? sql`` : scope.locations.length ? sql`AND NOT EXISTS (
        SELECT 1 FROM rental_asset_acquisition_lines AS l WHERE l.acquisitionId=a.id AND l.locationId NOT IN (${join(scope.locations)}))` : sql`AND 1=0`;
      const rows = await tx.$queryRaw<Row[]>(sql`SELECT a.id,a.tenantId,a.workspaceId,a.revision,a.status,a.body FROM rental_asset_acquisitions AS a
        WHERE a.tenantId=${tenantId} AND a.workspaceId=${scope.workspaceId} ${scope.dataScope === "own" ? sql`AND a.createdBy=${scope.actor}` : sql``}
        ${locationClause} ${sourceType ? sql`AND EXISTS (SELECT 1 FROM rental_asset_acquisition_claims c
          WHERE c.tenantId=a.tenantId AND c.workspaceId=a.workspaceId AND c.acquisitionId=a.id AND c.sourceType=${sourceType} AND c.sourceId=${sourceId})` : sql``}
        ORDER BY a.createdAt DESC,a.id DESC LIMIT 51 OFFSET ${offset}`);
      const visible: AssetAcquisition[] = [];
      for (const row of rows.slice(0, ACQUISITION_LIMITS.page)) {
        const record = this.parse(row, tenantId, scope.workspaceId);
        try { await this.visible(tx, scope, record); await this.claims(tx, record); visible.push(record); } catch (error) { if (!(error instanceof ForbiddenException)) throw error; }
      }
      await scope.current(); return { rows: visible, hasMore: rows.length > ACQUISITION_LIMITS.page, offset };
    }, { isolationLevel: "RepeatableRead" });
  }
  private async source(tx: Tx, tenantId: string, workspaceId: string, type: AcquisitionSource["type"], id: string, locked: boolean): Promise<AcquisitionSource> {
    if (type === "asset_onboarding") {
      const events = await tx.rentalAssetStatusHistory.findMany({ where: { id, tenantId, workspaceId, source: "onboarding" }, take: 2 });
      const event = events[0]; if (events.length !== 1 || !event) throw new ConflictException("原单件登记来源不存在或不唯一");
      if (locked) await tx.$queryRaw(sql`SELECT id FROM rental_assets WHERE tenantId=${tenantId} AND workspaceId=${workspaceId} AND id=${event.assetId} FOR UPDATE`);
      const asset = await tx.rentalAsset.findFirst({ where: { id: event.assetId, tenantId, workspaceId,
        AND: [await this.assetWhere(tx, tenantId, workspaceId, event.assetId)] }, include: { itemGroup: { select: { inventoryMode: true } } } });
      if (!asset || asset.itemGroup.inventoryMode !== "SERIALIZED") throw new ForbiddenException("原单件接收资产不在当前范围");
      const original = await readAssetRegistrationSource(tx, tenantId, workspaceId, asset.id);
      if (original.status !== "recorded" || original.eventId !== id) throw new ConflictException("原单件登记来源不完整");
      return { type, id, scopeBasis: "current_asset", assetId: asset.id, assetNo: original.assetNoAtRegistration, itemGroupId: asset.itemGroupId,
        locationId: asset.locationId, recordedAt: original.recordedAt, quantity: 1, operationId: null, label: original.assetNoAtRegistration };
    }
    if (locked) await tx.$queryRaw(sql`SELECT id FROM rental_stock_ledger_entries WHERE tenantId=${tenantId} AND workspaceId=${workspaceId} AND id=${id} FOR UPDATE`);
    const row = await tx.rentalStockLedgerEntry.findFirst({ where: { id, tenantId, workspaceId, operationType: "receive" },
      include: { itemGroup: { select: { tenantId: true, workspaceId: true, name: true } }, location: { select: { tenantId: true, workspaceId: true } } } });
    if (!row || row.id !== id || row.tenantId !== tenantId || row.workspaceId !== workspaceId || row.entryKind !== "single"
      || row.itemGroup.tenantId !== tenantId || row.itemGroup.workspaceId !== workspaceId || row.location.tenantId !== tenantId || row.location.workspaceId !== workspaceId
      || ![row.quantityDelta, row.onHandBefore, row.onHandAfter, row.maintenanceDelta, row.maintenanceQuantity, row.reservedQuantity].every(Number.isSafeInteger)
      || row.quantityDelta <= 0 || row.onHandBefore < 0 || row.onHandAfter !== row.onHandBefore + row.quantityDelta || row.maintenanceDelta !== 0
      || row.maintenanceQuantity < 0 || row.reservedQuantity < 0 || row.onHandAfter < row.maintenanceQuantity + row.reservedQuantity
      || !(row.createdAt instanceof Date) || !Number.isFinite(row.createdAt.getTime()) || !row.operationId || !row.idempotencyKey || !/^[a-f\d]{64}$/u.test(row.requestFingerprint) || row.sourceOrderId || row.sourceInspectionId || row.sourceDispositionId)
      throw new ConflictException("原数量接收流水不完整");
    const locations = this.contacts.getRequestLocationIds(); if (locations && !locations.includes(row.locationId)) throw new ForbiddenException("原接收地点不在当前范围");
    return { type, id, scopeBasis: "original_receipt", assetId: null, assetNo: null, itemGroupId: row.itemGroupId, locationId: row.locationId,
      recordedAt: row.createdAt.toISOString(), quantity: row.quantityDelta, operationId: row.operationId, label: row.itemGroup.name };
  }
  async options(tenantId: string, itemGroupId?: string, locationId?: string, sourceOffset = 0): Promise<Omit<AcquisitionOptions, "timeZone">> {
    if (!Number.isSafeInteger(sourceOffset) || sourceOffset < 0 || sourceOffset > 100_000 || Boolean(itemGroupId) !== Boolean(locationId)) throw new BadRequestException("原接收来源筛选或分页无效");
    return this.store.$transaction(async tx => {
      const scope = this.scope(tx, tenantId);
      await requireRentalIndustryEntitlement(this.contacts.industryEntitlement, tx,
        { tenantId, workspaceId: scope.workspaceId }, RENTAL_INDUSTRY_FEATURES.assetLifecycle);
      await scope.current();
      const groups = await tx.rentalItemGroup.findMany({ where: { tenantId, workspaceId: scope.workspaceId }, select: { id: true, name: true, unit: true, inventoryMode: true }, take: 1001, orderBy: { id: "asc" } });
      const locations = await tx.rentalFulfillmentLocation.findMany({ where: { tenantId, workspaceId: scope.workspaceId,
        ...(scope.locations ? { id: { in: scope.locations } } : {}) }, select: { id: true, name: true }, take: 1001, orderBy: { id: "asc" } });
      if (groups.length > 1000 || locations.length > 1000) throw new ServiceUnavailableException("取得凭证引用选项超过读取上限");
      const sources: AcquisitionSource[] = []; let sourcesTruncated = false;
      if (itemGroupId && locationId) {
        scope.location(locationId);
        if (!groups.some(g => g.id === itemGroupId) || !locations.some(l => l.id === locationId)) throw new NotFoundException("取得凭证引用不在当前范围");
        if (groups.find(group => group.id === itemGroupId)!.inventoryMode === "SERIALIZED") {
          const assets = await tx.rentalAsset.findMany({ where: { tenantId, workspaceId: scope.workspaceId, itemGroupId, locationId,
            AND: [await this.assetWhere(tx, tenantId, scope.workspaceId)] }, select: { id: true }, take: 51, skip: sourceOffset, orderBy: { id: "asc" } });
          for (const asset of assets.slice(0, 50)) { const registration = await readAssetRegistrationSource(tx, tenantId, scope.workspaceId, asset.id);
            if (registration.status === "recorded") sources.push(await this.source(tx, tenantId, scope.workspaceId, "asset_onboarding", registration.eventId, false)); }
          sourcesTruncated = assets.length > 50;
        } else {
          const entries = await tx.rentalStockLedgerEntry.findMany({ where: { tenantId, workspaceId: scope.workspaceId, itemGroupId, locationId, operationType: "receive" },
            select: { id: true }, take: 51, skip: sourceOffset, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
          for (const entry of entries.slice(0, 50)) sources.push(await this.source(tx, tenantId, scope.workspaceId, "stock_receive", entry.id, false));
          sourcesTruncated = entries.length > 50;
        }
      }
      if (groups.some(group => !group.unit?.trim() || group.unit !== group.unit.trim() || group.unit.length > 191))
        throw new ServiceUnavailableException("型号计量单位不可读取");
      await scope.current(); return { groups: groups.map(({ id, name, unit }) => ({ id, name, unit })), locations, sources, sourcesTruncated, sourceOffset };
    }, { isolationLevel: "RepeatableRead" });
  }
  private async lineContext(tx: Tx, scope: ReturnType<RentalAssetAcquisitionRepository<Tx>["scope"]>, tenantId: string, fields: AcquisitionFields) {
    const result: AssetAcquisition["linesContext"] = [];
    for (const line of fields.lines) {
      scope.location(line.locationId);
      const group = await tx.rentalItemGroup.findFirst({ where: { id: line.itemGroupId, tenantId, workspaceId: scope.workspaceId }, select: { id: true, name: true } });
      const location = await tx.rentalFulfillmentLocation.findFirst({ where: { id: line.locationId, tenantId, workspaceId: scope.workspaceId }, select: { id: true, name: true } });
      if (!group || !location) throw new NotFoundException("取得凭证型号或地点不存在");
      result.push({ lineId: line.id, itemGroupName: group.name, locationName: location.name });
    }
    return result;
  }
  private async assertUnits(tx: Tx, tenantId: string, workspaceId: string, fields: AcquisitionFields, before?: AssetAcquisition | null) {
    for (const line of fields.lines) {
      if (!line.unit) throw new BadRequestException("请核对并登记凭证行计量单位");
      const original = before?.fields.lines.find(row => row.id === line.id);
      // 已关联行的既有单位不随现行型号改名；金额更正不重写原数量口径。
      if (original?.unit && before?.links.some(link => link.lineId === line.id)) {
        if (line.unit !== original.unit) throw new ConflictException("已有接收历史的计量单位不可改写");
        continue;
      }
      const group = await tx.rentalItemGroup.findFirst({ where: { id: line.itemGroupId, tenantId, workspaceId }, select: { unit: true } });
      if (!group || group.unit !== line.unit) throw new ConflictException("型号计量单位已变化，请重新核对凭证行");
    }
  }
  async command(tenantId: string, id: string, action: AcquisitionAction, value: unknown, tx: Tx): Promise<AssetAcquisition> {
    if (!idSchema.safeParse(id).success || !ACQUISITION_ACTIONS.includes(action)) throw new BadRequestException("取得凭证操作无效");
    const parsed = acquisitionActionSchema(action).safeParse(structuredClone(value)); if (!parsed.success) throw new BadRequestException("取得凭证输入无效");
    const input = parsed.data as AcquisitionCommand, scope = this.scope(tx, tenantId, action); await scope.current();
    await lockRentalBusinessTenant(tx, tenantId);
    await requireRentalIndustryEntitlement(this.contacts.industryEntitlement, tx,
      { tenantId, workspaceId: scope.workspaceId }, RENTAL_INDUSTRY_FEATURES.assetLifecycle);
    const spaces = await tx.$queryRaw<Array<{ id: string }>>(sql`SELECT id FROM business_workspaces WHERE tenantId=${tenantId} AND id=${scope.workspaceId} FOR UPDATE`);
    if (spaces.length !== 1) throw new ForbiddenException("取得凭证经营空间已变化");
    const before = await this.load(tx, tenantId, scope.workspaceId, id, true);
    if (before) { await this.visible(tx, scope, before); await this.claims(tx, before); }
    if (input.expectedRevision !== (before?.revision ?? 0)) throw new ConflictException("取得凭证已修订，请重新读取");
    if (!before && action !== "save") throw new NotFoundException("取得凭证不存在");
    const now = new Date().toISOString(); let after: AssetAcquisition;
    if (action === "save" || action === "correct") {
      if (action === "save" && before && before.status !== "draft" || action === "correct" && before?.status !== "confirmed") throw new ConflictException("当前凭证状态不能修改正文");
      const fields = (parsed.data as SaveAcquisition).fields;
      // 老客户端未携带新增字段时保留原清单；删除须显式提交清单并记录更正前像。
      if (fields.evidenceFileIds === undefined && before?.fields.evidenceFileIds !== undefined) fields.evidenceFileIds = [...before.fields.evidenceFileIds];
      await this.assertUnits(tx, tenantId, scope.workspaceId, fields, before);
      if (fields.occurredAt && Date.parse(fields.occurredAt) > Date.parse(now)) throw new BadRequestException("取得发生时间不能在未来");
      if (before?.links.length && (fields.currency !== before.fields.currency || before.links.some(link => {
        const old = before.fields.lines.find(line => line.id === link.lineId)!, next = fields.lines.find(line => line.id === link.lineId);
        return !next || next.itemGroupId !== old.itemGroupId || next.locationId !== old.locationId;
      }))) throw new ConflictException("已有接收关联的币种和行目标不可改写");
      after = { id, tenantId, workspaceId: scope.workspaceId, revision: input.expectedRevision + 1, status: before?.status ?? "draft", fields,
        linesContext: await this.lineContext(tx, scope, tenantId, fields), links: before?.links ?? [], createdAt: before?.createdAt ?? now,
        createdBy: before?.createdBy ?? scope.actor, updatedAt: now, updatedBy: scope.actor,
        confirmedAt: before?.confirmedAt ?? null, confirmedBy: before?.confirmedBy ?? null };
    } else {
      after = structuredClone(before!); after.revision++; after.updatedAt = now; after.updatedBy = scope.actor;
      if (action === "submit") { if (after.status !== "draft") throw new ConflictException("只有草稿可以提交核对"); after.status = "pending_review"; }
      if (action === "return_draft") { if (after.status !== "pending_review") throw new ConflictException("只有待核凭证可以退回补件"); after.status = "draft"; }
      if (action === "confirm") { if (after.status !== "pending_review") throw new ConflictException("只有待核凭证可以确认");
        after.status = "confirmed"; after.confirmedAt = now; after.confirmedBy = scope.actor; }
      if (action === "cancel") { if (!["draft", "pending_review"].includes(after.status)) throw new ConflictException("已确认凭证只能追加更正，不能取消"); after.status = "cancelled"; }
      if (action === "link") {
        if (after.status !== "confirmed") throw new ConflictException("请先确认取得凭证");
        if (after.links.length >= ACQUISITION_LIMITS.links) throw new ConflictException("原接收关联超过当前凭证上限");
        const link = parsed.data as LinkAcquisition, line = after.fields.lines.find(row => row.id === link.lineId);
        if (!line) throw new BadRequestException("取得凭证行不存在");
        await this.assertUnits(tx, tenantId, scope.workspaceId, { ...after.fields, lines: [line] });
        const source = await this.source(tx, tenantId, scope.workspaceId, link.sourceType, link.sourceId, true); scope.location(source.locationId);
        if (source.itemGroupId !== line.itemGroupId || source.locationId !== line.locationId) throw new ConflictException("原接收来源与凭证行目标不一致");
        const occupied = await tx.$queryRaw<Array<{ quantity: number }>>(sql`SELECT quantity FROM rental_asset_acquisition_claims
          WHERE tenantId=${tenantId} AND workspaceId=${scope.workspaceId} AND sourceType=${source.type} AND sourceId=${source.id} AND status='active' FOR UPDATE`);
        const used = occupied.reduce((sum, row) => sum + row.quantity, 0);
        if (occupied.some(row => !Number.isSafeInteger(row.quantity) || row.quantity <= 0) || !Number.isSafeInteger(used) || used < 0 || used + link.quantity > source.quantity) throw new ConflictException("原接收数量已关联或本次超过原实收数量");
        after.links.push({ id: randomUUID(), lineId: line.id, quantity: link.quantity, source, status: "active", recordedAt: now,
          recordedBy: scope.actor, voidedAt: null, voidedBy: null });
      }
      if (action === "void_link") {
        if (after.status !== "confirmed") throw new ConflictException("当前凭证不能撤销接收关联");
        const link = after.links.find(row => row.id === (parsed.data as VoidAcquisitionLink).linkId);
        if (!link || link.status !== "active") throw new ConflictException("接收关联已变化");
        await this.source(tx, tenantId, scope.workspaceId, link.source.type, link.source.id, true);
        link.status = "voided"; link.voidedAt = now; link.voidedBy = scope.actor;
      }
    }
    await this.lineContext(tx, scope, tenantId, after.fields);
    if (action === "submit" || action === "confirm") await this.assertUnits(tx, tenantId, scope.workspaceId, after.fields);
    if (["save", "correct", "submit", "confirm"].includes(action)) await this.assertEvidence(tx, scope, after);
    if (["pending_review", "confirmed"].includes(after.status) && ((!after.fields.evidenceReference && !after.fields.evidenceFileIds?.length) || after.fields.lines.some(line => line.amount === null)))
      throw new BadRequestException("提交及确认须有核对依据与各行总额，未知拆分继续保留待核");
    for (const line of after.fields.lines) if (after.links.filter(link => link.lineId === line.id && link.status === "active").reduce((sum, link) => sum + link.quantity, 0) > line.quantity)
      throw new ConflictException("已关联接收数量超过取得凭证行数量");
    if (!AssetAcquisitionSchema.safeParse(after).success) throw new ServiceUnavailableException("取得凭证结果不完整");
    if (before && (action === "correct" || action === "void_link")) {
      await this.assertLotSourcesRetained(tx, before, after);
      await assertConfirmedReceiptCostsRetained(tx, before, after);
    }
    await this.visible(tx, scope, after); await scope.current();
    if (before) {
      const count = await tx.$executeRaw(sql`UPDATE rental_asset_acquisitions SET revision=${after.revision},status=${after.status},body=${JSON.stringify(after)},updatedAt=${new Date(now)}
        WHERE tenantId=${tenantId} AND workspaceId=${scope.workspaceId} AND id=${id} AND revision=${before.revision}`);
      if (count !== 1) throw new ConflictException("取得凭证已被其他操作修订");
    } else await tx.$executeRaw(sql`INSERT INTO rental_asset_acquisitions (id,tenantId,workspaceId,revision,status,createdBy,createdAt,updatedAt,body)
      VALUES (${id},${tenantId},${scope.workspaceId},${after.revision},${after.status},${scope.actor},${new Date(now)},${new Date(now)},${JSON.stringify(after)})`);
    if (action === "save" || action === "correct") {
      await tx.$executeRaw(sql`DELETE FROM rental_asset_acquisition_lines WHERE acquisitionId=${id} AND tenantId=${tenantId} AND workspaceId=${scope.workspaceId}`);
      for (const line of after.fields.lines) await tx.$executeRaw(sql`INSERT INTO rental_asset_acquisition_lines (acquisitionId,lineId,tenantId,workspaceId,itemGroupId,locationId)
        VALUES (${id},${line.id},${tenantId},${scope.workspaceId},${line.itemGroupId},${line.locationId})`);
    }
    if (action === "link") { const link = after.links.at(-1)!;
      await tx.$executeRaw(sql`INSERT INTO rental_asset_acquisition_claims (id,tenantId,workspaceId,acquisitionId,lineId,sourceType,sourceId,quantity,status)
        VALUES (${link.id},${tenantId},${scope.workspaceId},${id},${link.lineId},${link.source.type},${link.source.id},${link.quantity},'active')`); }
    if (action === "void_link") {
      const count = await tx.$executeRaw(sql`UPDATE rental_asset_acquisition_claims SET status='voided' WHERE tenantId=${tenantId} AND workspaceId=${scope.workspaceId}
        AND acquisitionId=${id} AND id=${(parsed.data as VoidAcquisitionLink).linkId} AND status='active'`);
      if (count !== 1) throw new ConflictException("原接收关联已变化");
    }
    const event: AcquisitionEvent = { action, operationId: input.operationId, reason: input.reason, before, after };
    await tx.$executeRaw(sql`INSERT INTO rental_asset_acquisition_events (tenantId,workspaceId,acquisitionId,revision,body,createdAt)
      VALUES (${tenantId},${scope.workspaceId},${id},${after.revision},${JSON.stringify(event)},${new Date(now)})`);
    await scope.current(); return after;
  }
}
