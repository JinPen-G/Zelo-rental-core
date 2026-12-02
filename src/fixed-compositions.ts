/** 固定经营组合显式登记实际成员和区间；不从商品套装配置推造实物或成本。 */
import { z } from "zod";
import { assetProfileId, ASSET_PROFILE_OPERATION_PATTERN } from "./asset-operating-profile";
export const COMPOSITION_READ_CODES = ["rental-core:asset:composition:view", "rental-core:asset:composition:manage"] as const;
export const COMPOSITION_ACTIONS = ["register", "revise", "close"] as const;
export type CompositionAction = typeof COMPOSITION_ACTIONS[number];
const uuid=z.string().uuid(),text=(max:number)=>z.string().trim().min(1).max(max),instant=z.string().datetime({offset:true});
const quantity=z.number().int().min(1).max(10_000_000),revision=z.number().int().min(1).max(200);
export const CompositionMemberKindSchema=z.enum(["asset","lot"]);
export const CompositionMemberRefSchema=z.object({kind:CompositionMemberKindSchema,id:assetProfileId,
  revision:z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),quantity}).strict().superRefine((row,ctx)=>{
  if(row.kind==="asset"&&row.quantity!==1||row.kind==="lot"&&!uuid.safeParse(row.id).success)ctx.addIssue({code:"custom",message:"组合成员身份或数量无效"});
});
export type CompositionMemberRef=z.infer<typeof CompositionMemberRefSchema>;
export const CompositionMemberSourceSchema=z.object({kind:CompositionMemberKindSchema,id:assetProfileId,
  revision:z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),label:text(200),itemGroupId:assetProfileId,locationId:assetProfileId,
  unit:text(191),quantity,effectiveFrom:instant,sourceRecordedAt:instant}).strict();
export type CompositionMemberSource=z.infer<typeof CompositionMemberSourceSchema>;
export const CompositionMemberSchema=z.object({source:CompositionMemberSourceSchema,quantity}).strict()
  .refine(row=>row.quantity<=row.source.quantity&&(row.source.kind!=="asset"||row.quantity===1),"组合成员数量超过原来源");
const members=z.array(CompositionMemberRefSchema).min(1).max(30).refine(rows=>new Set(rows.map(row=>`${row.kind}:${row.id}`)).size===rows.length,"组合成员不可重复");
export const CompositionCommandSchema=z.object({operationId:z.string().regex(new RegExp(ASSET_PROFILE_OPERATION_PATTERN)),
  expectedRevision:z.number().int().min(0).max(200),reason:text(500),confirmed:z.literal(true)}).strict();
export const RegisterCompositionSchema=CompositionCommandSchema.extend({label:text(200),effectiveFrom:instant,evidenceReference:text(1000),members});
export const ReviseCompositionSchema=CompositionCommandSchema.extend({label:text(200),evidenceReference:text(1000),members});
export function compositionActionSchema(action:CompositionAction){return action==="register"?RegisterCompositionSchema:action==="revise"?ReviseCompositionSchema:CompositionCommandSchema;}
export type RegisterComposition=z.infer<typeof RegisterCompositionSchema>;
export type ReviseComposition=z.infer<typeof ReviseCompositionSchema>;
export const FixedCompositionSchema=z.object({id:uuid,tenantId:assetProfileId,workspaceId:assetProfileId,revision,
  label:text(200),status:z.enum(["active","closed"]),members:z.array(CompositionMemberSchema).min(1).max(30),
  effectiveFrom:instant,effectiveTo:instant.nullable(),evidenceReference:text(1000),createdAt:instant,createdBy:assetProfileId,
  recordedAt:instant,recordedBy:assetProfileId}).strict().superRefine((row,ctx)=>{
  if(new Set(row.members.map(m=>`${m.source.kind}:${m.source.id}`)).size!==row.members.length
    ||(row.status==="closed")!==(row.effectiveTo!==null)||row.effectiveTo&&Date.parse(row.effectiveTo)<Date.parse(row.effectiveFrom)
    ||Date.parse(row.effectiveFrom)>Date.parse(row.recordedAt)
    ||row.members.some(m=>Date.parse(m.source.effectiveFrom)>Date.parse(row.effectiveFrom)))ctx.addIssue({code:"custom",message:"固定组合成员或有效区间不一致"});
});
export type FixedComposition=z.infer<typeof FixedCompositionSchema>;
export const FixedCompositionEventSchema=z.object({action:z.enum(COMPOSITION_ACTIONS),operationId:z.string().regex(new RegExp(ASSET_PROFILE_OPERATION_PATTERN)),
  reason:text(500),before:FixedCompositionSchema.nullable(),after:FixedCompositionSchema}).strict();
export type FixedCompositionEvent=z.infer<typeof FixedCompositionEventSchema>;
export interface FixedCompositionView{record:FixedComposition;history:FixedCompositionEvent[];timeZone:string}
export interface FixedCompositionList{rows:FixedComposition[];after:string|null;nextAfter:string|null;timeZone:string}
export type CompositionReceipt={status:"unknown"}|{status:"committed";id:string;action:CompositionAction;operationId:string;revision:number}
  |{status:"rejected";id:string;action:CompositionAction;operationId:string;expectedRevision:number;message:string};
/** 原成员容量按半开区间求峰值；同一瞬间结束先于开始，不将历史各期重复相加。 */
export function compositionMemberPeak(rows:Array<{quantity:number;effectiveFrom:string;effectiveTo:string|null}>,from:string){
  const start=Date.parse(from);if(!Number.isFinite(start))throw new Error("组合成员区间无效");
  const points:Array<{at:number;delta:number}>=[];
  for(const row of rows){const a=Date.parse(row.effectiveFrom),b=row.effectiveTo?Date.parse(row.effectiveTo):Infinity;
    if(!Number.isSafeInteger(row.quantity)||row.quantity<1||!Number.isFinite(a)||b!==Infinity&&!Number.isFinite(b)||b<a)throw new Error("组合成员区间无效");
    if(b<=start||a===b)continue;points.push({at:Math.max(a,start),delta:row.quantity});if(b!==Infinity)points.push({at:b,delta:-row.quantity});}
  points.sort((a,b)=>a.at-b.at||a.delta-b.delta);let value=0,peak=0;
  for(const point of points){value+=point.delta;if(!Number.isSafeInteger(value))throw new Error("组合成员数量无效");peak=Math.max(peak,value);}return peak;
}
