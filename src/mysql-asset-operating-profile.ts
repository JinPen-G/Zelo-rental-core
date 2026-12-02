/** 经营资料独立版本链；沿原资产可见性和 Tenant/空间/资产锁提交，历史不会由当前资料回填。 */
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { sqltag as sql } from "@prisma/client/runtime/library";
import { isDeepStrictEqual } from "node:util";
import type { RequestIdentity } from "@rental-os/platform-server/request-identity";
import type { RentalCoreFactContacts, RentalCoreFactStorage, RentalCoreFactTransaction } from "./core-fact-storage";
import { lockRentalBusinessTenant } from "./mysql-business-fence";
import { RENTAL_INDUSTRY_FEATURES, requireRentalIndustryEntitlement } from "./industry-entitlements";
import { readAssetRegistrationSource } from "./mysql-asset-receiving-sources";
import { ACQUISITION_COST_VIEW } from "./acquisition-cost-basis";
import { ACQUISITION_READ_CODES } from "./asset-acquisitions";
import type { ReceiptCostRecord, SerializedAcquisitionCost } from "./receipt-costs";
import { readAssetRentalLineage } from "./mysql-asset-rental-lineage";
import { AssetRentalLineageQuerySchema, type RentalAssetRentalLineageQuery } from "./asset-rental-lineage";
import { ASSET_PROFILE_READ_CODES, AssetOperatingProfileSchema, AssetOperatingProfileEventSchema,
  SaveAssetOperatingProfileSchema, assetProfileId, type RentalAssetOperatingProfile,
  type RentalAssetOperatingProfileView, type SaveRentalAssetOperatingProfile } from "./asset-operating-profile";

export function assertAssetProfileAuthority(identity: Partial<RequestIdentity> | undefined, tenantId: string, workspaceId: string, write = false) {
  const codes: readonly string[] = write ? ["rental-core:asset:profile:manage"] : ASSET_PROFILE_READ_CODES;
  if (!identity?.userId || identity.tenantId !== tenantId || identity.workspaceId !== workspaceId || !workspaceId
    || identity.isSaasAdmin || !["operator", "staff"].includes(identity.audience ?? "") || !Array.isArray(identity.permissions)
    || !codes.some(code => identity.permissions!.includes(code)) && !identity.permissions.includes("*"))
    throw new ForbiddenException("当前身份缺少资产经营档案权限");
  return identity.userId;
}
type Row = { tenantId: string; workspaceId: string; assetId: string; revision: number; body: unknown };
const decode = (body: unknown) => typeof body === "string" ? JSON.parse(body) as unknown : body;
export class RentalAssetOperatingProfileRepository<Tx extends RentalCoreFactTransaction> {
  constructor(private readonly store: RentalCoreFactStorage<Tx>, private readonly contacts: RentalCoreFactContacts<Tx>,
    private readonly assetWhere: (tx: Tx, tenantId: string, workspaceId: string, assetId: string) => Promise<Prisma.RentalAssetWhereInput>) {}
  private scope(tx: Tx, tenantId: string, assetId: string, write: boolean) {
    if (!assetProfileId.safeParse(assetId).success) throw new BadRequestException("资产引用无效");
    const identity = structuredClone(this.contacts.getRequestIdentity()) as Partial<RequestIdentity> | undefined;
    const workspaceId = this.contacts.getRequestWorkspaceId() ?? "", locations = structuredClone(this.contacts.getRequestLocationIds());
    const actor = assertAssetProfileAuthority(identity, tenantId, workspaceId, write);
    const current = async () => {
      assertAssetProfileAuthority(this.contacts.getRequestIdentity() as Partial<RequestIdentity>, tenantId, workspaceId, write);
      if (!isDeepStrictEqual(identity, this.contacts.getRequestIdentity()) || !isDeepStrictEqual(locations, this.contacts.getRequestLocationIds())
        || await this.contacts.resolveWorkspaceId(tx, tenantId) !== workspaceId) throw new ForbiddenException("资产经营档案身份或范围已变化");
    };
    return { workspaceId, actor, current };
  }
  private async asset(tx: Tx, tenantId: string, workspaceId: string, assetId: string) {
    const asset = await tx.rentalAsset.findFirst({ where: { id: assetId, tenantId, workspaceId,
      AND: [await this.assetWhere(tx, tenantId, workspaceId, assetId)] },
      include: { itemGroup: { select: { inventoryMode: true } }, location: { select: { name: true } } } });
    if (!asset || asset.id !== assetId || asset.tenantId !== tenantId || asset.workspaceId !== workspaceId) throw new NotFoundException("资产不在当前经营档案范围");
    if (asset.itemGroup.inventoryMode !== "SERIALIZED") throw new ConflictException("经营档案当前仅支持有单件身份的资产，批次来源尚未接入");
    return asset;
  }
  private profile(row: Row, tenantId: string, workspaceId: string, assetId: string) {
    const result = AssetOperatingProfileSchema.safeParse(decode(row.body));
    if (!result.success || row.tenantId !== tenantId || row.workspaceId !== workspaceId || row.assetId !== assetId
      || result.data.tenantId !== tenantId || result.data.workspaceId !== workspaceId || result.data.assetId !== assetId
      || result.data.revision !== row.revision) throw new ServiceUnavailableException("经营档案原事实不完整");
    return result.data;
  }
  read(tenantId: string, assetId: string) {
    return this.readScoped(tenantId, assetId, true);
  }
  /** 固定组合复用调用方事务的原成员读取权和资产范围；当前名称/地点明确为登记快照。 */
  async compositionSource(tx: Tx, tenantId: string, assetId: string, lock = false): Promise<import("./fixed-compositions").CompositionMemberSource> {
    const scope=this.scope(tx,tenantId,assetId,false),identity=this.contacts.getRequestIdentity() as Partial<RequestIdentity>;
    if(!identity.permissions?.some(code=>["rental-core:asset:view","rental-core:asset:manage","*"].includes(code)))throw new ForbiddenException("组合成员需要当前资产读取权限");
    await scope.current();
    if(lock)await tx.$queryRaw(sql`SELECT id FROM rental_assets WHERE tenantId=${tenantId} AND workspaceId=${scope.workspaceId} AND id=${assetId} FOR UPDATE`);
    const asset=await this.asset(tx,tenantId,scope.workspaceId,assetId);
    const rows=await tx.$queryRaw<Row[]>(sql`SELECT tenantId,workspaceId,assetId,revision,body FROM rental_asset_operating_profiles
      WHERE tenantId=${tenantId} AND workspaceId=${scope.workspaceId} AND assetId=${assetId} ${lock?sql`FOR UPDATE`:sql``}`);
    if(rows.length!==1)throw new ConflictException("单件成员须先登记经营档案");
    const profile=this.profile(rows[0],tenantId,scope.workspaceId,assetId);
    const group=await tx.rentalItemGroup.findFirst({where:{id:asset.itemGroupId,tenantId,workspaceId:scope.workspaceId},select:{unit:true}});
    if(!group?.unit)throw new ConflictException("单件成员计量单位缺失");
    await scope.current();
    return {kind:"asset",id:assetId,revision:profile.revision,label:asset.assetNo,itemGroupId:asset.itemGroupId,locationId:asset.locationId,
      unit:group.unit,quantity:1,effectiveFrom:profile.effectiveFrom,sourceRecordedAt:profile.recordedAt};
  }
  acquisitionCost(tenantId: string, assetId: string, confirmed: (tx: Tx, claimId: string) => Promise<ReceiptCostRecord | null>): Promise<SerializedAcquisitionCost> {
    return this.store.$transaction(async tx => {
      const scope = this.scope(tx, tenantId, assetId, false), { workspaceId } = scope;
      const current = async () => {
        await scope.current();
        const identity = this.contacts.getRequestIdentity() as Partial<RequestIdentity>;
        const has = (codes: readonly string[]) => identity.permissions?.some(code => code === "*" || codes.includes(code));
        if (!has([ACQUISITION_COST_VIEW]) || !has(ACQUISITION_READ_CODES) || !has(["rental-core:asset:view", "rental-core:asset:manage"]))
          throw new ForbiddenException("单件取得成本需要资产、凭证及成本读取权限");
      };
      await current();
      await requireRentalIndustryEntitlement(this.contacts.industryEntitlement, tx, { tenantId, workspaceId }, RENTAL_INDUSTRY_FEATURES.assetLifecycle);
      await this.asset(tx, tenantId, workspaceId, assetId);
      const registration = await readAssetRegistrationSource(tx, tenantId, workspaceId, assetId);
      if (registration.status !== "recorded") {
        await current();
        return { assetId, status: registration.status === "missing" ? "registration_missing" : "registration_conflict" };
      }
      const registrationId = registration.eventId;
      const links = await tx.$queryRaw<Array<{ id: string; acquisitionId: string; quantity: number }>>(sql`SELECT id,acquisitionId,quantity
        FROM rental_asset_acquisition_claims WHERE tenantId=${tenantId} AND workspaceId=${workspaceId}
        AND sourceType='asset_onboarding' AND sourceId=${registrationId} AND status='active' LIMIT 2`);
      if (!links.length) { await current(); return { assetId, registrationId, status: "unlinked" }; }
      if (links.length !== 1 || links[0].quantity !== 1) throw new ServiceUnavailableException("原单件接收关联不唯一或数量不符");
      const { id: claimId, acquisitionId } = links[0];
      const cost = await confirmed(tx, claimId);
      await current();
      if (!cost) return { assetId, registrationId, acquisitionId, claimId, status: "pending" };
      if (cost.id !== claimId || cost.source.acquisitionId !== acquisitionId || cost.source.receiptType !== "asset_onboarding" ||
        cost.source.receiptId !== registrationId || cost.source.assetId !== assetId || cost.source.quantity !== 1)
        throw new ServiceUnavailableException("单件已确认成本与原登记不一致");
      const allocation = (kind: "capital" | "expense") => cost.fields.allocations.find(row => row.classification === kind)?.amount ?? 0;
      return { assetId, registrationId, acquisitionId, claimId, status: "confirmed", acquisitionRevision: cost.source.acquisitionRevision,
        costRevision: cost.revision, recordedAt: cost.recordedAt, currency: cost.source.currency, amount: cost.source.amount,
        capital: allocation("capital"), expense: allocation("expense") };
    }, { isolationLevel: "RepeatableRead" });
  }
  rentalLineage(tenantId: string, assetId: string, input: RentalAssetRentalLineageQuery, orderWhere: () => Prisma.RentalOrderWhereInput) {
    const query = AssetRentalLineageQuerySchema.safeParse(input);
    if (!query.success) throw new BadRequestException("资产租赁追溯分页引用无效");
    return this.store.$transaction(async tx => {
      const scope = this.scope(tx, tenantId, assetId, false), workspaceId = scope.workspaceId;
      const assertOrderRead = () => {
        const identity = this.contacts.getRequestIdentity() as Partial<RequestIdentity> | undefined;
        if (!identity?.permissions?.some(code => code === "rental-os:order:view" || code === "*"))
          throw new ForbiddenException("资产租赁追溯需要当前订单读取权限");
        if (!identity.permissions.some(code => ["rental-core:asset:view", "rental-core:asset:manage", "*"].includes(code)))
          throw new ForbiddenException("资产租赁追溯需要当前资产读取权限");
      };
      assertOrderRead();
      await requireRentalIndustryEntitlement(this.contacts.industryEntitlement, tx, { tenantId, workspaceId }, RENTAL_INDUSTRY_FEATURES.assetLifecycle);
      await scope.current();
      await this.asset(tx, tenantId, workspaceId, assetId);
      const originalOrderWhere = structuredClone(orderWhere());
      const value = await readAssetRentalLineage(tx, tenantId, workspaceId, assetId, query.data, originalOrderWhere);
      await scope.current(); assertOrderRead();
      if (!isDeepStrictEqual(originalOrderWhere, orderWhere())) throw new ForbiddenException("资产租赁追溯订单范围已变化");
      return value;
    }, { isolationLevel: "RepeatableRead" });
  }
  async receiptRevision(tenantId: string, assetId: string) {
    return (await this.readScoped(tenantId, assetId, false)).profile?.revision ?? null;
  }
  private async readScoped(tenantId: string, assetId: string, requireEntitlement: boolean): Promise<Omit<RentalAssetOperatingProfileView, "timeZone">> {
    return this.store.$transaction(async tx => {
      const scope = this.scope(tx, tenantId, assetId, false), workspaceId = scope.workspaceId;
      if (requireEntitlement) await requireRentalIndustryEntitlement(this.contacts.industryEntitlement, tx,
        { tenantId, workspaceId }, RENTAL_INDUSTRY_FEATURES.assetLifecycle);
      await scope.current();
      const asset = await this.asset(tx, tenantId, workspaceId, assetId);
      const registration = await readAssetRegistrationSource(tx, tenantId, workspaceId, assetId);
      const rows = await tx.$queryRaw<Row[]>(sql`SELECT tenantId,workspaceId,assetId,revision,body FROM rental_asset_operating_profiles
        WHERE tenantId=${tenantId} AND workspaceId=${workspaceId} AND assetId=${assetId}`);
      if (rows.length > 1) throw new ServiceUnavailableException("经营档案原事实不唯一");
      const profile = rows[0] ? this.profile(rows[0], tenantId, workspaceId, assetId) : null;
      const events = await tx.$queryRaw<Row[]>(sql`SELECT tenantId,workspaceId,assetId,revision,body FROM rental_asset_operating_profile_events
        WHERE tenantId=${tenantId} AND workspaceId=${workspaceId} AND assetId=${assetId} ORDER BY revision DESC LIMIT 201`);
      const history = events.slice(0, 200).map((row, index) => {
        const parsed = AssetOperatingProfileEventSchema.safeParse(decode(row.body));
        if (!parsed.success) throw new ServiceUnavailableException("经营档案履历不完整");
        const event = parsed.data;
        this.profile({ ...row, body: event.after }, tenantId, workspaceId, assetId);
        if (!profile || event.after.revision !== profile.revision - index
          || index === 0 && !isDeepStrictEqual(event.after, profile)
          || (event.after.revision === 1 ? event.before !== null : !event.before
            || event.before.assetId !== assetId || event.before.tenantId !== tenantId || event.before.workspaceId !== workspaceId
            || event.before.revision !== event.after.revision - 1)) throw new ServiceUnavailableException("经营档案修订链不一致");
        return event;
      });
      if (profile && history.length !== Math.min(profile.revision, 200)) throw new ServiceUnavailableException("经营档案缺少原修订记录");
      for (let i = 1; i < history.length; i++) if (!isDeepStrictEqual(history[i - 1].before, history[i].after))
        throw new ServiceUnavailableException("经营档案修订前像不一致");
      await scope.current();
      return { assetId, profile, registration, custody: { locationId: asset.locationId, locationName: asset.location.name }, history, historyTruncated: events.length > 200 };
    }, { isolationLevel: "RepeatableRead" });
  }
  async save(tenantId: string, assetId: string, value: SaveRentalAssetOperatingProfile, tx: Tx) {
    const parsed = SaveAssetOperatingProfileSchema.safeParse(structuredClone(value));
    if (!parsed.success) throw new BadRequestException("经营档案字段或时间关系无效");
    const input = parsed.data, scope = this.scope(tx, tenantId, assetId, true), workspaceId = scope.workspaceId;
    await scope.current();
    await lockRentalBusinessTenant(tx, tenantId);
    await requireRentalIndustryEntitlement(this.contacts.industryEntitlement, tx, { tenantId, workspaceId }, RENTAL_INDUSTRY_FEATURES.assetLifecycle);
    const workspace = await tx.$queryRaw<Array<{ id: string }>>(sql`SELECT id FROM business_workspaces WHERE tenantId=${tenantId} AND id=${workspaceId} FOR UPDATE`);
    if (workspace.length !== 1) throw new ConflictException("经营空间已变化");
    await tx.$queryRaw(sql`SELECT id FROM rental_assets WHERE tenantId=${tenantId} AND workspaceId=${workspaceId} AND id=${assetId} FOR UPDATE`);
    await this.asset(tx, tenantId, workspaceId, assetId);
    const rows = await tx.$queryRaw<Row[]>(sql`SELECT tenantId,workspaceId,assetId,revision,body FROM rental_asset_operating_profiles
      WHERE tenantId=${tenantId} AND workspaceId=${workspaceId} AND assetId=${assetId} FOR UPDATE`);
    const before = rows[0] ? this.profile(rows[0], tenantId, workspaceId, assetId) : null;
    if (rows.length > 1 || input.expectedRevision !== (before?.revision ?? 0)) throw new ConflictException("经营档案已修订，请重新读取后编辑");
    const recordedAt = new Date().toISOString();
    if ([input.effectiveFrom, input.acquiredAt, input.activatedAt].some(value => value && Date.parse(value) > Date.parse(recordedAt)))
      throw new BadRequestException("取得、启用和生效时间须为已发生事实，不能登记未来计划");
    const { operationId, expectedRevision, reason, confirmed: _confirmed, ...fields } = input;
    const after: RentalAssetOperatingProfile = { ...fields, tenantId, workspaceId, assetId, revision: expectedRevision + 1,
      recordedAt, recordedBy: scope.actor };
    await scope.current();
    if (before) {
      const count = await tx.$executeRaw(sql`UPDATE rental_asset_operating_profiles SET revision=${after.revision},body=${JSON.stringify(after)},updatedAt=${new Date(recordedAt)}
        WHERE tenantId=${tenantId} AND workspaceId=${workspaceId} AND assetId=${assetId} AND revision=${before.revision}`);
      if (count !== 1) throw new ConflictException("经营档案已被其他操作修订");
    } else await tx.$executeRaw(sql`INSERT INTO rental_asset_operating_profiles (tenantId,workspaceId,assetId,revision,body,updatedAt)
      VALUES (${tenantId},${workspaceId},${assetId},1,${JSON.stringify(after)},${new Date(recordedAt)})`);
    await tx.$executeRaw(sql`INSERT INTO rental_asset_operating_profile_events (tenantId,workspaceId,assetId,revision,body,createdAt)
      VALUES (${tenantId},${workspaceId},${assetId},${after.revision},${JSON.stringify({ operationId, reason, before, after })},${new Date(recordedAt)})`);
    await scope.current(); return after;
  }
}
