/** 原接收根份额、经营批次区间及拆并前后像；与原幂等账处于同一业务事务。 */
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { sqltag as sql, join } from "@prisma/client/runtime/library";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { RequestIdentity } from "@rental-os/platform-server/request-identity";
import type { RentalCoreFactContacts, RentalCoreFactStorage, RentalCoreFactTransaction } from "./core-fact-storage";
import { lockRentalBusinessTenant } from "./mysql-business-fence";
import { requireRentalIndustryEntitlement, RENTAL_INDUSTRY_FEATURES } from "./industry-entitlements";
import { inheritedLotCost, legacyLotRanges, type OperatingLotCosts, type OperatingLotCostRow } from "./operating-lot-costs";
import type { ReceiptCostRecord } from "./receipt-costs";
import { LOT_READ_CODES, LOT_ACTIONS, lotActionSchema, lotPortionTotals, OperatingLotSchema, OperatingLotEventSchema, OperatingLotRootSchema,
  OperatingLotSourceSchema, type OperatingLot, type OperatingLotSource, type OperatingLotEvent, type OperatingLotList,
  type OperatingLotView, type RegisterLot, type RestructureLot, type LotAction } from "./operating-lots";
export function assertLotAuthority(identity: Partial<RequestIdentity> | undefined, tenantId: string, workspaceId: string, write = false) {
  if (!identity?.userId || identity.tenantId !== tenantId || identity.workspaceId !== workspaceId || !workspaceId || identity.isSaasAdmin
    || !["operator", "staff"].includes(identity.audience ?? "") || !Array.isArray(identity.permissions)
    || !(write ? ["rental-core:asset:batch:manage"] : LOT_READ_CODES).some(code => identity.permissions!.includes(code)) && !identity.permissions.includes("*"))
    throw new ForbiddenException("当前身份缺少经营批次权限");
  return identity.userId;
}
const uuid = z.string().uuid(), invalid = () => new ServiceUnavailableException("经营批次原谱系不完整或来源冲突");
const decode = (value: unknown) => { try { return typeof value === "string" ? JSON.parse(value) : value; } catch { throw invalid(); } };
type Row = { id: string; tenantId: string; workspaceId: string; itemGroupId: string; locationId: string; revision: number;
  quantity: number; effectiveFrom: Date; effectiveTo: Date | null; createdBy: string; body: unknown };
export class RentalOperatingLotRepository<Tx extends RentalCoreFactTransaction> {
  constructor(private readonly store: RentalCoreFactStorage<Tx>, private readonly contacts: RentalCoreFactContacts<Tx>,
    private readonly source: (tx: Tx, tenantId: string, id: string, revision: number, claimId: string) => Promise<OperatingLotSource>) {}
  private scope(tx: Tx, tenantId: string, write = false) {
    const identity = structuredClone(this.contacts.getRequestIdentity()) as Partial<RequestIdentity> | undefined,
      workspaceId = this.contacts.getRequestWorkspaceId() ?? "", locations = structuredClone(this.contacts.getRequestLocationIds()),
      dataScope = this.contacts.getRequestDataScope(), actor = assertLotAuthority(identity, tenantId, workspaceId, write);
    const current = async () => {
      assertLotAuthority(this.contacts.getRequestIdentity() as Partial<RequestIdentity>, tenantId, workspaceId, write);
      if (!isDeepStrictEqual(identity, this.contacts.getRequestIdentity()) || !isDeepStrictEqual(locations, this.contacts.getRequestLocationIds())
        || dataScope !== this.contacts.getRequestDataScope() || actor !== this.contacts.getRequestUserId()
        || await this.contacts.resolveWorkspaceId(tx, tenantId) !== workspaceId) throw new ForbiddenException("经营批次身份或范围已变化");
    };
    const visible = (row: OperatingLot) => {
      if (row.tenantId !== tenantId || row.workspaceId !== workspaceId || locations !== undefined && !locations.includes(row.locationId)
        || dataScope === "own" && row.recordedBy !== actor) throw new ForbiddenException("经营批次不在当前地点或本人范围");
    };
    return { tenantId, workspaceId, locations, dataScope, actor, current, visible };
  }
  private parse(row: Row) {
    const value = OperatingLotSchema.safeParse(decode(row.body)); if (!value.success) throw invalid();
    const lot = value.data;
    if (lot.id !== row.id || lot.tenantId !== row.tenantId || lot.workspaceId !== row.workspaceId || lot.itemGroupId !== row.itemGroupId
      || lot.locationId !== row.locationId || lot.revision !== row.revision || lot.quantity !== row.quantity || lot.recordedBy !== row.createdBy
      || !(row.effectiveFrom instanceof Date) || row.effectiveFrom.toISOString() !== lot.effectiveFrom
      || (row.effectiveTo?.toISOString() ?? null) !== lot.effectiveTo) throw invalid();
    return lot;
  }
  private async load(tx: Tx, scope: ReturnType<RentalOperatingLotRepository<Tx>["scope"]>, id: string, lock = false) {
    if (!uuid.safeParse(id).success) throw new BadRequestException("经营批次标识无效");
    const rows = await tx.$queryRaw<Row[]>(sql`SELECT * FROM rental_operating_lots WHERE tenantId=${scope.tenantId}
      AND workspaceId=${scope.workspaceId} AND id=${id} ${lock ? sql`FOR UPDATE` : sql``}`);
    if (rows.length > 1) throw invalid(); if (!rows.length) return null;
    const record = this.parse(rows[0]); scope.visible(record);
    const portions = await tx.$queryRaw<Array<{ rootId: string; quantity: number }>>(sql`SELECT rootId,quantity FROM rental_operating_lot_portions
      WHERE tenantId=${scope.tenantId} AND workspaceId=${scope.workspaceId} AND lotId=${id} ORDER BY rootId`);
    if (!isDeepStrictEqual(portions, [...record.portions].sort((a,b) => a.rootId.localeCompare(b.rootId)))) throw invalid();
    return record;
  }
  private async roots(tx: Tx, scope: ReturnType<RentalOperatingLotRepository<Tx>["scope"]>, record: OperatingLot) {
    const roots = await tx.$queryRaw<Array<{ id: string; acquisitionId: string; claimId: string; quantity: number; body: unknown }>>(sql`
      SELECT id,acquisitionId,claimId,quantity,body FROM rental_operating_lot_roots WHERE tenantId=${scope.tenantId}
      AND workspaceId=${scope.workspaceId} AND id IN (${join(record.portions.map(part => part.rootId))}) ORDER BY id`);
    if (roots.length !== record.portions.length) throw invalid();
    return roots.map(row => {
      const parsed = OperatingLotRootSchema.safeParse(decode(row.body)); if (!parsed.success) throw invalid(); const root = parsed.data;
      if (row.id !== root.id || row.quantity !== root.quantity || row.acquisitionId !== root.source.acquisitionId || row.claimId !== root.source.claimId
        || root.tenantId !== scope.tenantId || root.workspaceId !== scope.workspaceId || root.source.itemGroupId !== record.itemGroupId
        || root.source.locationId !== record.locationId || root.source.unit !== record.unit || root.source.currency !== record.currency
        || record.portions.find(part => part.rootId === root.id)!.quantity > root.quantity) throw invalid();
      return root;
    });
  }
  /** 只在同租户/空间内部核数量与边界，不将相邻批次详情泄露给当前对象的读取者。 */
  private async lineage(tx: Tx, scope: ReturnType<RentalOperatingLotRepository<Tx>["scope"]>, record: OperatingLot) {
    const related = async (ids: string[]) => {
      const rows = await tx.$queryRaw<Row[]>(sql`SELECT * FROM rental_operating_lots WHERE tenantId=${scope.tenantId}
        AND workspaceId=${scope.workspaceId} AND id IN (${join(ids)}) ORDER BY id`);
      if (rows.length !== ids.length) throw invalid();
      const result = rows.map(row => this.parse(row));
      if (!isDeepStrictEqual(result.map(row => row.id).sort(), [...ids].sort())) throw invalid();
      return result;
    };
    const transition = async (parentIds: string[], childIds: string[]) => {
      const parents = await related(parentIds), children = await related(childIds), at = parents[0].effectiveTo;
      const basis = (row: OperatingLot) => [row.itemGroupId, row.locationId, row.unit, row.currency, row.owner];
      if (!at || parents.some(row => !isDeepStrictEqual([...row.childIds].sort(), [...childIds].sort()) || row.effectiveTo !== at)
        || children.some(row => !isDeepStrictEqual([...row.parentIds].sort(), [...parentIds].sort()) || row.effectiveFrom !== at)
        || [...parents, ...children].some(row => !isDeepStrictEqual(basis(row), basis(record)))) throw invalid();
      try { if (!isDeepStrictEqual(lotPortionTotals(parents), lotPortionTotals(children))) throw invalid(); } catch { throw invalid(); }
    };
    if (!record.parentIds.length) {
      if (record.portions.length !== 1 || record.portions[0].rootId !== record.id) throw invalid();
      const [root] = await this.roots(tx, scope, record);
      if (root.quantity !== record.quantity || root.recordedAt !== record.recordedAt || root.recordedBy !== record.recordedBy
        || Date.parse(record.effectiveFrom) < Date.parse(root.source.receiptRecordedAt)
        || Date.parse(record.effectiveFrom) > Date.parse(record.recordedAt)) throw invalid();
    } else {
      const parents = await related(record.parentIds);
      if (!parents[0].childIds.includes(record.id)) throw invalid();
      await transition(record.parentIds, parents[0].childIds);
    }
    if (record.childIds.length) {
      const children = await related(record.childIds);
      if (!children[0].parentIds.includes(record.id)) throw invalid();
      await transition(children[0].parentIds, record.childIds);
    }
  }
  async read(tenantId: string, id: string, allowMissing = false, receiptOnly = false): Promise<Omit<OperatingLotView,"timeZone"> | null> {
    return this.store.$transaction(async tx => {
      const scope = this.scope(tx, tenantId);
      if (!receiptOnly) await requireRentalIndustryEntitlement(this.contacts.industryEntitlement, tx, scope, RENTAL_INDUSTRY_FEATURES.assetLifecycle);
      await scope.current(); const record = await this.load(tx, scope, id);
      if (!record) { await scope.current(); if (allowMissing) return null; throw new NotFoundException("经营批次不在当前范围"); }
      const roots = await this.roots(tx, scope, record);
      await this.lineage(tx, scope, record);
      const rows = await tx.$queryRaw<Array<{ revision: number; body: unknown }>>(sql`SELECT revision,body FROM rental_operating_lot_events
        WHERE tenantId=${tenantId} AND workspaceId=${scope.workspaceId} AND lotId=${id} ORDER BY revision`);
      if (rows.length !== record.revision) throw invalid();
      const history = rows.map((row, index) => {
        const parsed = OperatingLotEventSchema.safeParse(decode(row.body)); if (!parsed.success) throw invalid(); const event=parsed.data;
        if (row.revision !== index+1 || event.after.revision !== row.revision || event.after.id !== id
          || event.action !== (index === 0 && record.parentIds.length === 0 ? "register" : "restructure")
          || event.recordedAt !== event.after.updatedAt || index === 0 && event.recordedBy !== event.after.recordedBy
          || event.after.tenantId !== tenantId || event.after.workspaceId !== scope.workspaceId) throw invalid();
        scope.visible(event.after); if (event.before) scope.visible(event.before); return event;
      });
      if (history[0].before !== null || !isDeepStrictEqual(history.at(-1)!.after, record)
        || history.length === 2 && !isDeepStrictEqual(history[1].before,history[0].after)) throw invalid();
      await scope.current(); return { record, roots: roots.map(({ claimOffset, ...publicRoot }) => publicRoot), history };
    }, { isolationLevel: "RepeatableRead" });
  }
  async costs(tenantId: string, id: string, revision: number, confirmed: (tx: Tx, claimId: string) => Promise<ReceiptCostRecord | null>): Promise<OperatingLotCosts> {
    if (!Number.isSafeInteger(revision) || revision < 1 || revision > 2) throw new BadRequestException("经营批次修订无效");
    return this.store.$transaction(async tx => {
      const scope = this.scope(tx, tenantId);
      await requireRentalIndustryEntitlement(this.contacts.industryEntitlement, tx, scope, RENTAL_INDUSTRY_FEATURES.assetLifecycle);
      await scope.current();
      const lot = await this.load(tx, scope, id);
      if (!lot) throw new NotFoundException("经营批次不在当前范围");
      if (lot.revision !== revision) throw new ConflictException("经营批次已变化，请重新准备");
      const roots = await this.roots(tx, scope, lot);
      await this.lineage(tx, scope, lot);
      const loaded = new Map([[lot.id, lot]]);
      const readLots = async (ids: string[]) => {
        const missing = ids.filter(key => !loaded.has(key));
        if (missing.length) {
          const rows = await tx.$queryRaw<Row[]>(sql`SELECT * FROM rental_operating_lots WHERE tenantId=${tenantId}
            AND workspaceId=${scope.workspaceId} AND id IN (${join(missing)})`);
          for (const row of rows) {
            const related = this.parse(row);
            if (related.tenantId !== tenantId || related.workspaceId !== scope.workspaceId || !missing.includes(related.id)
              || related.locationId !== lot.locationId || related.currency !== lot.currency || related.unit !== lot.unit
              || related.itemGroupId !== lot.itemGroupId || !isDeepStrictEqual(related.owner, lot.owner)) throw invalid();
            loaded.set(related.id, related);
          }
        }
        return ids.map(key => { const value = loaded.get(key); if (!value) throw invalid(); return value; });
      };
      const rows: OperatingLotCostRow[] = [];
      const claims = new Map<string, ReceiptCostRecord | null>();
      for (const root of roots) {
        const { claimId, acquisitionId, claimQuantity } = root.source;
        if (!claims.has(claimId)) claims.set(claimId, await confirmed(tx, claimId));
        const cost = claims.get(claimId);
        const row: OperatingLotCostRow = { rootId: root.id, acquisitionId, claimId, claimQuantity,
          quantity: lot.portions.find(part => part.rootId === root.id)!.quantity,
          confirmedCostRevision: cost?.revision ?? null, capital: null, expense: null };
        if (cost) {
          const source = cost.source;
          if (source.acquisitionId !== acquisitionId || source.claimId !== claimId || source.lineId !== root.source.lineId
            || source.receiptType !== "stock_receive" || source.receiptId !== root.source.receiptId
            || source.quantity !== claimQuantity || source.currency !== lot.currency || source.locationId !== lot.locationId
            || source.groupId !== lot.itemGroupId || source.unit !== lot.unit) throw invalid();
          let rootRanges;
          if (root.claimOffset === undefined) {
            // UUID breaks ties between legacy registrations with the same recorded instant.
            const totals = await tx.$queryRaw<Array<{ preceding: unknown }>>(sql`SELECT COALESCE(SUM(quantity),0) AS preceding
              FROM rental_operating_lot_roots WHERE tenantId=${tenantId} AND workspaceId=${scope.workspaceId}
              AND acquisitionId=${acquisitionId} AND claimId=${claimId} AND JSON_EXTRACT(body,'$.claimOffset') IS NULL
              AND (JSON_UNQUOTE(JSON_EXTRACT(body,'$.recordedAt')) < ${root.recordedAt}
                OR (JSON_UNQUOTE(JSON_EXTRACT(body,'$.recordedAt')) = ${root.recordedAt} AND id < ${root.id}))`);
            if (totals.length !== 1 || totals[0].preceding == null) throw invalid();
            const reserved = await tx.$queryRaw<Array<{ startOffset: unknown; quantity: number }>>(sql`SELECT
              CAST(JSON_UNQUOTE(JSON_EXTRACT(body,'$.claimOffset')) AS UNSIGNED) AS startOffset,quantity
              FROM rental_operating_lot_roots WHERE tenantId=${tenantId} AND workspaceId=${scope.workspaceId}
              AND acquisitionId=${acquisitionId} AND claimId=${claimId} AND JSON_EXTRACT(body,'$.claimOffset') IS NOT NULL ORDER BY startOffset`);
            rootRanges = legacyLotRanges(Number(totals[0].preceding), root.quantity, claimQuantity,
              reserved.map(row => ({ offset: Number(row.startOffset), quantity: row.quantity })));
          } else rootRanges = [{ offset: root.claimOffset, quantity: root.quantity }];
          const cents = { capital: 0, expense: 0 };
          for (const allocation of cost.fields.allocations) cents[allocation.classification] = Math.round(allocation.amount * 100);
          const value = await inheritedLotCost({ lot, rootId: root.id, rootQuantity: root.quantity,
            rootRanges, claimQuantity, cents, readLots });
          row.capital = value.capital / 100;
          row.expense = value.expense / 100;
        }
        rows.push(row);
      }
      await scope.current();
      return { lotId: lot.id, lotRevision: lot.revision, currency: lot.currency, unit: lot.unit,
        effectiveFrom: lot.effectiveFrom, effectiveTo: lot.effectiveTo, method: "root_quantity_transition_v1", rows };
    }, { isolationLevel: "RepeatableRead" });
  }
  async list(tenantId: string, after?: string, acquisitionId?: string): Promise<Omit<OperatingLotList,"timeZone">> {
    if (after && !uuid.safeParse(after).success || acquisitionId && !uuid.safeParse(acquisitionId).success) throw new BadRequestException("经营批次筛选无效");
    return this.store.$transaction(async tx => {
      const scope=this.scope(tx,tenantId);
      await requireRentalIndustryEntitlement(this.contacts.industryEntitlement,tx,scope,RENTAL_INDUSTRY_FEATURES.assetLifecycle); await scope.current();
      const rows=await tx.$queryRaw<Row[]>(sql`SELECT l.* FROM rental_operating_lots l WHERE l.tenantId=${tenantId} AND l.workspaceId=${scope.workspaceId}
        ${scope.locations !== undefined ? scope.locations.length ? sql`AND l.locationId IN (${join(scope.locations)})` : sql`AND 1=0` : sql``}
        ${scope.dataScope === "own" ? sql`AND l.createdBy=${scope.actor}` : sql``} ${after ? sql`AND l.id>${after}` : sql``}
        ${acquisitionId ? sql`AND EXISTS(SELECT 1 FROM rental_operating_lot_portions p JOIN rental_operating_lot_roots r ON r.id=p.rootId
          AND r.tenantId=p.tenantId AND r.workspaceId=p.workspaceId WHERE p.tenantId=l.tenantId AND p.workspaceId=l.workspaceId AND p.lotId=l.id AND r.acquisitionId=${acquisitionId})` : sql``}
        ORDER BY l.id LIMIT 51`);
      if(rows.length>51)throw invalid(); const records=rows.slice(0,50).map(row=>{const record=this.parse(row);scope.visible(record);return record;});
      await scope.current(); return { rows:records, after:after??null, nextAfter:rows.length>50?records.at(-1)!.id:null };
    },{isolationLevel:"RepeatableRead"});
  }
  /** 不另开事务；固定组合须同时拥有批次读取权及该批次地点/本人范围。 */
  async compositionSource(tx:Tx,tenantId:string,id:string,active:boolean,lock=false):Promise<import("./fixed-compositions").CompositionMemberSource>{
    const scope=this.scope(tx,tenantId);await scope.current();const record=await this.load(tx,scope,id,lock);
    if(!record)throw new NotFoundException("组合批次成员不在当前范围");
    if(active&&record.effectiveTo!==null)throw new ConflictException("组合不能采用已结束的批次");
    await this.roots(tx,scope,record);await this.lineage(tx,scope,record);await scope.current();
    return {kind:"lot",id,revision:record.revision,label:record.label,itemGroupId:record.itemGroupId,locationId:record.locationId,
      unit:record.unit,quantity:record.quantity,effectiveFrom:record.effectiveFrom,sourceRecordedAt:record.recordedAt};
  }
  private async persist(tx:Tx, before:OperatingLot|null, after:OperatingLot, event:Omit<OperatingLotEvent,"before"|"after">) {
    if(!OperatingLotSchema.safeParse(after).success)throw invalid();
    if(before){const count=await tx.$executeRaw(sql`UPDATE rental_operating_lots SET revision=${after.revision},effectiveTo=${new Date(after.effectiveTo!)},body=${JSON.stringify(after)}
      WHERE tenantId=${after.tenantId} AND workspaceId=${after.workspaceId} AND id=${after.id} AND revision=${before.revision} AND effectiveTo IS NULL`);
      if(count!==1)throw new ConflictException("经营批次已被其他操作拆分或合并");
    }else{
      await tx.$executeRaw(sql`INSERT INTO rental_operating_lots (id,tenantId,workspaceId,itemGroupId,locationId,revision,quantity,effectiveFrom,effectiveTo,createdBy,body)
        VALUES (${after.id},${after.tenantId},${after.workspaceId},${after.itemGroupId},${after.locationId},1,${after.quantity},${new Date(after.effectiveFrom)},NULL,${after.recordedBy},${JSON.stringify(after)})`);
      for(const part of after.portions)await tx.$executeRaw(sql`INSERT INTO rental_operating_lot_portions (tenantId,workspaceId,lotId,rootId,quantity)
        VALUES (${after.tenantId},${after.workspaceId},${after.id},${part.rootId},${part.quantity})`);
    }
    await tx.$executeRaw(sql`INSERT INTO rental_operating_lot_events (tenantId,workspaceId,lotId,revision,body)
      VALUES (${after.tenantId},${after.workspaceId},${after.id},${after.revision},${JSON.stringify({...event,before,after})})`);
  }
  async command(tenantId:string,id:string,action:LotAction,value:unknown,tx:Tx) {
    if(!LOT_ACTIONS.includes(action)||!uuid.safeParse(id).success)throw new BadRequestException("经营批次动作或标识无效");
    const parsed=lotActionSchema(action).safeParse(structuredClone(value));if(!parsed.success)throw new BadRequestException("经营批次字段无效");
    const input=parsed.data,scope=this.scope(tx,tenantId,true);await lockRentalBusinessTenant(tx,tenantId);
    await requireRentalIndustryEntitlement(this.contacts.industryEntitlement,tx,scope,RENTAL_INDUSTRY_FEATURES.assetLifecycle);
    const spaces=await tx.$queryRaw<Array<{id:string}>>(sql`SELECT id FROM business_workspaces WHERE tenantId=${tenantId} AND id=${scope.workspaceId} FOR UPDATE`);
    if(spaces.length!==1)throw new ForbiddenException("经营空间已变化"); await scope.current();
    const now=new Date().toISOString(),event={action,operationId:input.operationId,reason:input.reason,recordedAt:now,recordedBy:scope.actor};
    if(action==="register"){
      const create=input as RegisterLot;
      if(create.expectedRevision!==0 || await this.load(tx,scope,id,true))throw new ConflictException("经营批次已登记");
      const source=OperatingLotSourceSchema.parse(await this.source(tx,tenantId,create.acquisitionId,create.acquisitionRevision,create.claimId));
      if(Date.parse(create.effectiveFrom)>Date.parse(now)||Date.parse(create.effectiveFrom)<Date.parse(source.receiptRecordedAt))throw new BadRequestException("经营批次生效时间须在原接收登记之后且不在未来");
      const used=await tx.$queryRaw<Array<{quantity:number}>>(sql`SELECT quantity FROM rental_operating_lot_roots WHERE tenantId=${tenantId}
        AND workspaceId=${scope.workspaceId} AND acquisitionId=${create.acquisitionId} AND claimId=${create.claimId} FOR UPDATE`);
      const claimOffset = used.reduce((sum, row) => sum + row.quantity, 0);
      if(used.some(row=>!Number.isSafeInteger(row.quantity)||row.quantity<1)||claimOffset+create.quantity>source.claimQuantity)
        throw new ConflictException("原接收关联已被登记或本次超过可登记数量");
      const root: z.infer<typeof OperatingLotRootSchema> = {id,tenantId,workspaceId:scope.workspaceId,quantity:create.quantity,claimOffset,source,recordedAt:now,recordedBy:scope.actor};
      const record:OperatingLot={id,tenantId,workspaceId:scope.workspaceId,revision:1,label:create.label,owner:create.owner,
        itemGroupId:source.itemGroupId,locationId:source.locationId,unit:source.unit,currency:source.currency,quantity:create.quantity,
        portions:[{rootId:id,quantity:create.quantity}],parentIds:[],childIds:[],effectiveFrom:new Date(create.effectiveFrom).toISOString(),effectiveTo:null,
        evidenceReference:create.evidenceReference,recordedAt:now,recordedBy:scope.actor,updatedAt:now};
      scope.visible(record);if(!OperatingLotRootSchema.safeParse(root).success)throw invalid();
      await tx.$executeRaw(sql`INSERT INTO rental_operating_lot_roots (id,tenantId,workspaceId,acquisitionId,claimId,quantity,body)
        VALUES (${id},${tenantId},${scope.workspaceId},${source.acquisitionId},${source.claimId},${create.quantity},${JSON.stringify(root)})`);
      await this.persist(tx,null,record,event);await scope.current();return {revision:1,createdIds:[id]};
    }
    const change=input as RestructureLot;
    if(!change.parents.some(parent=>parent.id===id&&parent.revision===input.expectedRevision))throw new BadRequestException("拆并缺少原目标与修订");
    const parents:OperatingLot[]=[];
    for(const ref of [...change.parents].sort((a,b)=>a.id.localeCompare(b.id))){const parent=await this.load(tx,scope,ref.id,true);
      if(!parent)throw new NotFoundException("原批次不在当前范围");
      if(parent.revision!==ref.revision||parent.effectiveTo!==null||Date.parse(parent.effectiveFrom)>Date.parse(now))throw new ConflictException("原批次已变化或已结束");
      await this.roots(tx,scope,parent);await this.lineage(tx,scope,parent);parents.push(parent);
    }
    const basis=parents[0],same=(row:OperatingLot)=>({itemGroupId:row.itemGroupId,locationId:row.locationId,unit:row.unit,currency:row.currency,owner:row.owner});
    const composed=await tx.$queryRaw<Array<{memberId:string}>>(sql`SELECT memberId FROM rental_fixed_composition_members
      WHERE tenantId=${tenantId} AND workspaceId=${scope.workspaceId} AND kind='lot' AND memberId IN (${join(parents.map(row=>row.id))})
      AND effectiveTo IS NULL LIMIT 1 FOR UPDATE`);
    if(composed.length)throw new ConflictException("批次仍属于有效固定组合，请先沿原组合结束或重组");
    if(parents.some(row=>!isDeepStrictEqual(same(row),same(basis))))throw new ConflictException("只可合并相同型号、原地点、单位、币种及权属的批次");
    let conserved = false;
    try { conserved = isDeepStrictEqual(lotPortionTotals(parents),lotPortionTotals(change.children)); }
    catch { throw new BadRequestException("来源份额数量无效"); }
    if(!conserved)throw new ConflictException("拆并必须逐原来源保留全部数量，不能丢失或重复份额");
    const children:OperatingLot[]=change.children.map(child=>({...basis,id:child.id,revision:1,label:child.label,quantity:child.portions.reduce((sum,part)=>sum+part.quantity,0),
      portions:child.portions,parentIds:parents.map(row=>row.id),childIds:[],effectiveFrom:now,effectiveTo:null,evidenceReference:change.evidenceReference,
      recordedAt:now,recordedBy:scope.actor,updatedAt:now}));
    for(const child of children){scope.visible(child);if(!OperatingLotSchema.safeParse(child).success)throw new BadRequestException("子批次数量或来源超过上限");
      if(await this.load(tx,scope,child.id,true))throw new ConflictException("子批次标识已经存在");}
    for(const parent of parents)await this.persist(tx,parent,{...parent,revision:2,effectiveTo:now,childIds:children.map(child=>child.id),updatedAt:now},event);
    for(const child of children)await this.persist(tx,null,child,event);
    await scope.current();return {revision:2,createdIds:children.map(child=>child.id)};
  }
}
