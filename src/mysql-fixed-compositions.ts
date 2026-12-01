/** 固定组合、成员区间及前后像同事务提交。原单件/批次负责成员来源与当前授权；组合不写库存。 */
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { sqltag as sql, join } from "@prisma/client/runtime/library";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { RequestIdentity } from "@rental-os/platform-server/request-identity";
import type { RentalCoreFactContacts, RentalCoreFactStorage, RentalCoreFactTransaction } from "./core-fact-storage";
import { lockRentalBusinessTenant } from "./mysql-business-fence";
import { RENTAL_INDUSTRY_FEATURES, requireRentalIndustryEntitlement } from "./industry-entitlements";
import { COMPOSITION_ACTIONS, COMPOSITION_READ_CODES, compositionActionSchema, compositionMemberPeak, CompositionMemberSourceSchema,
  FixedCompositionSchema, FixedCompositionEventSchema, type CompositionAction, type CompositionMemberRef, type CompositionMemberSource,
  type FixedComposition, type FixedCompositionEvent, type FixedCompositionList, type FixedCompositionView, type RegisterComposition, type ReviseComposition } from "./fixed-compositions";
const uuid=z.string().uuid(),invalid=()=>new ServiceUnavailableException("固定组合原成员或履历不完整");
const decode=(value:unknown)=>{try{return typeof value==="string"?JSON.parse(value):value;}catch{throw invalid();}};
type Row={id:string;tenantId:string;workspaceId:string;revision:number;status:string;createdBy:string;body:unknown};
type Interval={compositionId:string;revision:number;kind:string;memberId:string;locationId:string;quantity:number;effectiveFrom:Date;effectiveTo:Date|null};
export function assertCompositionAuthority(identity:Partial<RequestIdentity>|undefined,tenantId:string,workspaceId:string,write=false){
  if(!identity?.userId||identity.tenantId!==tenantId||identity.workspaceId!==workspaceId||!workspaceId||identity.isSaasAdmin
    ||!["operator","staff"].includes(identity.audience??"")||!Array.isArray(identity.permissions)
    ||!(write?["rental-core:asset:composition:manage"]:COMPOSITION_READ_CODES).some(code=>identity.permissions!.includes(code))&&!identity.permissions.includes("*"))
    throw new ForbiddenException("当前身份缺少固定组合权限");return identity.userId;
}
export class RentalFixedCompositionRepository<Tx extends RentalCoreFactTransaction>{
  constructor(private readonly store:RentalCoreFactStorage<Tx>,private readonly contacts:RentalCoreFactContacts<Tx>,
    private readonly source:(tx:Tx,tenantId:string,kind:CompositionMemberRef["kind"],id:string,active:boolean,lock?:boolean)=>Promise<CompositionMemberSource>){}
  private scope(tx:Tx,tenantId:string,write=false){
    const identity=structuredClone(this.contacts.getRequestIdentity()) as Partial<RequestIdentity>|undefined,workspaceId=this.contacts.getRequestWorkspaceId()??"",
      locations=structuredClone(this.contacts.getRequestLocationIds()),dataScope=this.contacts.getRequestDataScope(),actor=assertCompositionAuthority(identity,tenantId,workspaceId,write);
    const current=async()=>{assertCompositionAuthority(this.contacts.getRequestIdentity() as Partial<RequestIdentity>,tenantId,workspaceId,write);
      if(!isDeepStrictEqual(identity,this.contacts.getRequestIdentity())||!isDeepStrictEqual(locations,this.contacts.getRequestLocationIds())
        ||dataScope!==this.contacts.getRequestDataScope()||actor!==this.contacts.getRequestUserId()
        ||await this.contacts.resolveWorkspaceId(tx,tenantId)!==workspaceId)throw new ForbiddenException("固定组合身份或范围已变化");};
    const visible=(record:FixedComposition)=>{if(record.tenantId!==tenantId||record.workspaceId!==workspaceId||dataScope==="own"&&record.createdBy!==actor
      ||locations!==undefined&&record.members.some(m=>!locations.includes(m.source.locationId)))throw new ForbiddenException("固定组合不在当前地点或本人范围");};
    return {tenantId,workspaceId,locations,dataScope,actor,current,visible};
  }
  private parse(row:Row){const result=FixedCompositionSchema.safeParse(decode(row.body));if(!result.success)throw invalid();const record=result.data;
    if(record.id!==row.id||record.tenantId!==row.tenantId||record.workspaceId!==row.workspaceId||record.revision!==row.revision
      ||record.status!==row.status||record.createdBy!==row.createdBy)throw invalid();return record;}
  private async load(tx:Tx,scope:ReturnType<RentalFixedCompositionRepository<Tx>["scope"]>,id:string,lock=false){
    if(!uuid.safeParse(id).success)throw new BadRequestException("固定组合标识无效");
    const rows=await tx.$queryRaw<Row[]>(sql`SELECT id,tenantId,workspaceId,revision,status,createdBy,body FROM rental_fixed_compositions
      WHERE tenantId=${scope.tenantId} AND workspaceId=${scope.workspaceId} AND id=${id} ${lock?sql`FOR UPDATE`:sql``}`);
    if(rows.length>1)throw invalid();if(!rows.length)return null;const record=this.parse(rows[0]);scope.visible(record);return record;
  }
  private async memberAccess(tx:Tx,tenantId:string,record:FixedComposition,lock=false){
    for(const member of record.members){const source=await this.source(tx,tenantId,member.source.kind,member.source.id,false,lock);
      if(source.id!==member.source.id||source.kind!==member.source.kind)throw invalid();}
  }
  private async history(tx:Tx,scope:ReturnType<RentalFixedCompositionRepository<Tx>["scope"]>,record:FixedComposition,lock=false){
    const rows=await tx.$queryRaw<Array<{revision:number;body:unknown}>>(sql`SELECT revision,body FROM rental_fixed_composition_events
      WHERE tenantId=${scope.tenantId} AND workspaceId=${scope.workspaceId} AND compositionId=${record.id} ORDER BY revision LIMIT 201`);
    if(rows.length!==record.revision)throw invalid();
    const events:FixedCompositionEvent[]=[];const expected:Interval[]=[];
    for(const [index,row] of rows.entries()){
      const result=FixedCompositionEventSchema.safeParse(decode(row.body));if(!result.success)throw invalid();const event=result.data,after=event.after;
      if(row.revision!==index+1||after.revision!==row.revision||after.id!==record.id||after.tenantId!==scope.tenantId||after.workspaceId!==scope.workspaceId
        ||after.createdBy!==record.createdBy||after.createdAt!==record.createdAt||index===0&&(event.action!=="register"||event.before!==null)
        ||index>0&&(!isDeepStrictEqual(event.before,events[index-1].after)||event.action==="register"||event.before?.status!=="active")
        ||(event.action==="close")!==(after.status==="closed"))throw invalid();
      scope.visible(after);await this.memberAccess(tx,scope.tenantId,after,lock);
      if(index>0){const before=event.before!;
        if(Date.parse(after.recordedAt)<Date.parse(before.recordedAt)||event.action==="revise"&&after.effectiveFrom!==after.recordedAt
          ||event.action==="close"&&(!isDeepStrictEqual(after.members,before.members)||after.effectiveFrom!==before.effectiveFrom||after.effectiveTo!==after.recordedAt))throw invalid();
        for(const interval of expected.filter(x=>x.revision===before.revision))interval.effectiveTo=new Date(after.recordedAt);
      }
      if(after.status==="active")for(const member of after.members)expected.push({compositionId:record.id,revision:after.revision,kind:member.source.kind,
        memberId:member.source.id,locationId:member.source.locationId,quantity:member.quantity,effectiveFrom:new Date(after.effectiveFrom),effectiveTo:null});
      events.push(event);
    }
    if(!isDeepStrictEqual(events.at(-1)!.after,record))throw invalid();
    const members=await tx.$queryRaw<Interval[]>(sql`SELECT compositionId,revision,kind,memberId,locationId,quantity,effectiveFrom,effectiveTo FROM rental_fixed_composition_members
      WHERE tenantId=${scope.tenantId} AND workspaceId=${scope.workspaceId} AND compositionId=${record.id} ORDER BY revision,kind,memberId LIMIT 6001`);
    const sort=(rows:Interval[])=>[...rows].sort((a,b)=>a.revision-b.revision||a.kind.localeCompare(b.kind)||a.memberId.localeCompare(b.memberId));
    if(!isDeepStrictEqual(sort(members),sort(expected)))throw invalid();return events;
  }
  async read(tenantId:string,id:string,allowMissing=false,receiptOnly=false):Promise<Omit<FixedCompositionView,"timeZone">|null>{
    return this.store.$transaction(async tx=>{const scope=this.scope(tx,tenantId);
      if(!receiptOnly)await requireRentalIndustryEntitlement(this.contacts.industryEntitlement,tx,scope,RENTAL_INDUSTRY_FEATURES.assetLifecycle);
      await scope.current();const record=await this.load(tx,scope,id);if(!record){await scope.current();if(allowMissing)return null;throw new NotFoundException("固定组合不在当前范围");}
      const history=await this.history(tx,scope,record);await scope.current();return {record,history};},{isolationLevel:"RepeatableRead"});
  }
  async list(tenantId:string,after?:string):Promise<Omit<FixedCompositionList,"timeZone">>{
    if(after&&!uuid.safeParse(after).success)throw new BadRequestException("固定组合分页引用无效");
    return this.store.$transaction(async tx=>{const scope=this.scope(tx,tenantId);
      await requireRentalIndustryEntitlement(this.contacts.industryEntitlement,tx,scope,RENTAL_INDUSTRY_FEATURES.assetLifecycle);await scope.current();
      const rows=await tx.$queryRaw<Row[]>(sql`SELECT c.id,c.tenantId,c.workspaceId,c.revision,c.status,c.createdBy,c.body FROM rental_fixed_compositions c
        WHERE c.tenantId=${tenantId} AND c.workspaceId=${scope.workspaceId} ${after?sql`AND c.id>${after}`:sql``}
        ${scope.dataScope==="own"?sql`AND c.createdBy=${scope.actor}`:sql``}
        ${scope.locations!==undefined?scope.locations.length?sql`AND NOT EXISTS(SELECT 1 FROM rental_fixed_composition_members m WHERE m.tenantId=c.tenantId
          AND m.workspaceId=c.workspaceId AND m.compositionId=c.id AND m.locationId NOT IN (${join(scope.locations)}))`:sql`AND 1=0`:sql``}
        ORDER BY c.id LIMIT 51`);
      if(rows.length>51)throw invalid();const records:FixedComposition[]=[];
      for(const row of rows.slice(0,50)){const record=this.parse(row);scope.visible(record);await this.memberAccess(tx,tenantId,record);records.push(record);}
      await scope.current();return {rows:records,after:after??null,nextAfter:rows.length>50?records.at(-1)!.id:null};},{isolationLevel:"RepeatableRead"});
  }
  async member(tenantId:string,kind:CompositionMemberRef["kind"],id:string){
    if(!["asset","lot"].includes(kind))throw new BadRequestException("组合成员类型无效");
    return this.store.$transaction(async tx=>{const scope=this.scope(tx,tenantId);
      await requireRentalIndustryEntitlement(this.contacts.industryEntitlement,tx,scope,RENTAL_INDUSTRY_FEATURES.assetLifecycle);await scope.current();
      const source=CompositionMemberSourceSchema.parse(await this.source(tx,tenantId,kind,id,true));await scope.current();return source;},{isolationLevel:"RepeatableRead"});
  }
  async command(tenantId:string,id:string,action:CompositionAction,value:unknown,tx:Tx){
    if(!COMPOSITION_ACTIONS.includes(action)||!uuid.safeParse(id).success)throw new BadRequestException("固定组合动作或标识无效");
    const parsed=compositionActionSchema(action).safeParse(structuredClone(value));if(!parsed.success)throw new BadRequestException("固定组合字段无效");
    const input=parsed.data,scope=this.scope(tx,tenantId,true);await lockRentalBusinessTenant(tx,tenantId);
    await requireRentalIndustryEntitlement(this.contacts.industryEntitlement,tx,scope,RENTAL_INDUSTRY_FEATURES.assetLifecycle);
    const spaces=await tx.$queryRaw<Array<{id:string}>>(sql`SELECT id FROM business_workspaces WHERE tenantId=${tenantId} AND id=${scope.workspaceId} FOR UPDATE`);
    if(spaces.length!==1)throw new ForbiddenException("固定组合经营空间已变化");await scope.current();
    const before=await this.load(tx,scope,id,true),now=new Date().toISOString();
    if((before?.revision??0)!==input.expectedRevision||(action==="register"?Boolean(before)||input.expectedRevision!==0:!before||before.status!=="active"))throw new ConflictException("固定组合已变化或已结束");
    if(before){await this.history(tx,scope,before,true);if(before.revision>=200||action==="revise"&&before.revision>=199)throw new ConflictException("固定组合修订已达上限，请结束后登记新组合");}
    let after:FixedComposition;
    if(action==="close")after={...before!,revision:before!.revision+1,status:"closed",effectiveTo:now,recordedAt:now,recordedBy:scope.actor};
    else{
      const change=input as RegisterComposition|ReviseComposition,from=action==="register"?(change as RegisterComposition).effectiveFrom:now;
      if(Date.parse(from)>Date.parse(now))throw new BadRequestException("固定组合生效时间不能在未来");
      const members:FixedComposition["members"]=[];
      for(const member of [...change.members].sort((a,b)=>a.kind.localeCompare(b.kind)||a.id.localeCompare(b.id))){
        const source=CompositionMemberSourceSchema.parse(await this.source(tx,tenantId,member.kind,member.id,true,true));
        if(source.id!==member.id||source.kind!==member.kind)throw invalid();
        if(source.revision!==member.revision||member.quantity>source.quantity||Date.parse(from)<Date.parse(source.effectiveFrom))throw new ConflictException("组合成员修订、数量或有效起点已变化");
        const intervals=await tx.$queryRaw<Array<{quantity:number;effectiveFrom:Date;effectiveTo:Date|null}>>(sql`SELECT quantity,effectiveFrom,effectiveTo FROM rental_fixed_composition_members
          WHERE tenantId=${tenantId} AND workspaceId=${scope.workspaceId} AND kind=${member.kind} AND memberId=${member.id} AND compositionId<>${id}
          AND (effectiveTo IS NULL OR effectiveTo>${new Date(from)}) ORDER BY effectiveFrom LIMIT 10001 FOR UPDATE`);
        if(intervals.length>10000)throw new ServiceUnavailableException("组合成员区间过多，须先核对原归属");
        let peak:number;try{peak=compositionMemberPeak(intervals.map(row=>({quantity:row.quantity,effectiveFrom:row.effectiveFrom.toISOString(),effectiveTo:row.effectiveTo?.toISOString()??null})),from);}catch{throw invalid();}
        if(peak+member.quantity>source.quantity)throw new ConflictException("组合成员在该区间已被占用或超过原数量");
        members.push({source,quantity:member.quantity});
      }
      after={id,tenantId,workspaceId:scope.workspaceId,revision:(before?.revision??0)+1,label:change.label,status:"active",members,effectiveFrom:new Date(from).toISOString(),effectiveTo:null,
        evidenceReference:change.evidenceReference,createdAt:before?.createdAt??now,createdBy:before?.createdBy??scope.actor,recordedAt:now,recordedBy:scope.actor};
    }
    if(!FixedCompositionSchema.safeParse(after).success)throw invalid();scope.visible(after);
    if(before){const count=await tx.$executeRaw(sql`UPDATE rental_fixed_compositions SET revision=${after.revision},status=${after.status},body=${JSON.stringify(after)}
      WHERE tenantId=${tenantId} AND workspaceId=${scope.workspaceId} AND id=${id} AND revision=${before.revision} AND status='active'`);
      if(count!==1)throw new ConflictException("固定组合已被其他操作改变");
      const closed=await tx.$executeRaw(sql`UPDATE rental_fixed_composition_members SET effectiveTo=${new Date(now)} WHERE tenantId=${tenantId}
        AND workspaceId=${scope.workspaceId} AND compositionId=${id} AND revision=${before.revision} AND effectiveTo IS NULL`);
      if(closed!==before.members.length)throw invalid();
    }else await tx.$executeRaw(sql`INSERT INTO rental_fixed_compositions (id,tenantId,workspaceId,revision,status,createdBy,body)
      VALUES (${id},${tenantId},${scope.workspaceId},1,'active',${scope.actor},${JSON.stringify(after)})`);
    if(after.status==="active")for(const member of after.members)await tx.$executeRaw(sql`INSERT INTO rental_fixed_composition_members
      (tenantId,workspaceId,compositionId,revision,kind,memberId,locationId,quantity,effectiveFrom,effectiveTo)
      VALUES (${tenantId},${scope.workspaceId},${id},${after.revision},${member.source.kind},${member.source.id},${member.source.locationId},${member.quantity},${new Date(after.effectiveFrom)},NULL)`);
    const event:FixedCompositionEvent={action,operationId:input.operationId,reason:input.reason,before,after};
    await tx.$executeRaw(sql`INSERT INTO rental_fixed_composition_events (tenantId,workspaceId,compositionId,revision,body)
      VALUES (${tenantId},${scope.workspaceId},${id},${after.revision},${JSON.stringify(event)})`);
    await scope.current();return {revision:after.revision};
  }
}
