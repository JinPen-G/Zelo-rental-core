/** 固定组合正式HTTP投影；请求仍由领域schema核关系，成员权威不由客户端提供。 */
import { COMPOSITION_ACTIONS, COMPOSITION_READ_CODES, type FixedComposition, type CompositionMemberSource } from "./fixed-compositions";
import { objectOf, ref, type SchemaObject, type ContractOperation } from "./http-openapi-contract";
const id:SchemaObject={type:"string",minLength:1,maxLength:191},uuid:SchemaObject={type:"string",format:"uuid"},instant:SchemaObject={type:"string",format:"date-time"};
const text=(maxLength:number):SchemaObject=>({type:"string",minLength:1,maxLength,pattern:"\\S"}),qty:SchemaObject={type:"integer",minimum:1,maximum:10000000};
const revision:SchemaObject={type:"integer",minimum:1,maximum:200},kind:SchemaObject={type:"string",enum:["asset","lot"]};
const obj=(fields:Record<string,SchemaObject>)=>objectOf(fields,Object.keys(fields),false),arr=(items:SchemaObject,maxItems:number):SchemaObject=>({type:"array",items,maxItems});
const source:Record<keyof CompositionMemberSource,SchemaObject>={kind,id,revision:{type:"integer",minimum:1,maximum:Number.MAX_SAFE_INTEGER},label:text(200),itemGroupId:id,locationId:id,unit:text(191),quantity:qty,effectiveFrom:instant,sourceRecordedAt:instant};
const member=obj({source:obj(source),quantity:qty}),members={...arr(obj({kind,id,revision:source.revision,quantity:qty}),30),minItems:1};
const record:Record<keyof FixedComposition,SchemaObject>={id:uuid,tenantId:id,workspaceId:id,revision,label:text(200),status:{type:"string",enum:["active","closed"]},members:{...arr(member,30),minItems:1},
  effectiveFrom:instant,effectiveTo:{...instant,nullable:true},evidenceReference:text(1000),createdAt:instant,createdBy:id,recordedAt:instant,recordedBy:id};
const operationId:SchemaObject={type:"string",pattern:"^[A-Za-z0-9_-]{1,128}$"},action:SchemaObject={type:"string",enum:[...COMPOSITION_ACTIONS]},expectedRevision={...revision,minimum:0};
const command={operationId,expectedRevision,reason:text(500),confirmed:{type:"boolean",enum:[true]} as SchemaObject};
export const RENTAL_COMPOSITION_SCHEMAS:Record<string,SchemaObject>={
  CompositionMemberSource:obj(source),FixedComposition:obj(record),
  CompositionCommand:{oneOf:[obj({...command,label:text(200),evidenceReference:text(1000),members,effectiveFrom:instant}),obj({...command,label:text(200),evidenceReference:text(1000),members}),obj(command)],
    description:"register显式成员/已发生生效点，revise在当前瞬间关闭旧成员区间并冻结新成员，close结束组合；同成员半开区间不能超量，原单件/批次读权同时成立。不改库存或原订单。"},
  FixedCompositionView:obj({record:ref("FixedComposition"),history:arr(obj({action,operationId,reason:text(500),before:{...obj(record),nullable:true},after:ref("FixedComposition")}),200),timeZone:text(100)}),
  FixedCompositionList:obj({rows:arr(ref("FixedComposition"),50),after:{...uuid,nullable:true},nextAfter:{...uuid,nullable:true},timeZone:text(100)}),
  CompositionReceipt:{oneOf:[obj({status:{type:"string",enum:["unknown"]}}),obj({status:{type:"string",enum:["committed"]},id:uuid,action,operationId,revision}),obj({status:{type:"string",enum:["rejected"]},id:uuid,action,operationId,expectedRevision,message:{type:"string"}})]}
};
const base="/api/rental/v1/fixed-compositions";
export const RENTAL_COMPOSITION_OPERATIONS:ContractOperation[]=[
  {method:"get",path:base,operationId:"readFixedCompositions",summary:"读取受权固定组合，不表示当前可租套装",tag:"RentalCore",permissions:[...COMPOSITION_READ_CODES],responseSchema:"FixedCompositionList",parameters:[{name:"after",in:"query",schema:uuid}]},
  {method:"get",path:`${base}/{id}`,operationId:"readFixedComposition",summary:"核所有历史成员当前范围后读取原组合区间及履历",tag:"RentalCore",permissions:[...COMPOSITION_READ_CODES],responseSchema:"FixedCompositionView"},
  {method:"get",path:"/api/rental/v1/fixed-composition-members/{kind}/{id}",operationId:"readFixedCompositionMember",summary:"准备成员需组合及原成员读取权与ALC权益，不预占库存",tag:"RentalCore",permissions:[...COMPOSITION_READ_CODES],responseSchema:"CompositionMemberSource",parameters:[{name:"kind",in:"path",required:true,schema:kind}]},
  {method:"post",path:`${base}/{id}/commands/{action}`,operationId:"commandFixedComposition",summary:"同原幂等事务核成员修订及区间容量后登记/重组/结束",tag:"RentalCore",permissions:["rental-core:asset:composition:manage"],requestSchema:"CompositionCommand",responseSchema:"CompositionReceipt",parameters:[{name:"action",in:"path",required:true,schema:action}]},
  {method:"get",path:`${base}/{id}/operations/{operationId}`,operationId:"readFixedCompositionReceipt",summary:"本人原键在当前原对象及成员范围核对；Pro关闭不阻断原收据，Core停用集合不扩大",tag:"RentalCore",permissions:[...COMPOSITION_READ_CODES],responseSchema:"CompositionReceipt",parameters:[{name:"action",in:"query",required:true,schema:action}]}
];
