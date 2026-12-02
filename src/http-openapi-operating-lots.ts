/** 经营批次公开合同；领域Zod执行输入核验，枚举与字段名受编译约束。 */
import { ACQUISITION_COST_VIEW } from "./acquisition-cost-basis";
import { LOT_ACTIONS, LOT_READ_CODES, type OperatingLot, type OperatingLotRoot, type OperatingLotSource } from "./operating-lots";
import { objectOf, ref, type SchemaObject, type ContractOperation } from "./http-openapi-contract";
const id:SchemaObject={type:"string",minLength:1,maxLength:191},uuid:SchemaObject={type:"string",format:"uuid"},instant:SchemaObject={type:"string",format:"date-time"};
const text=(maxLength:number):SchemaObject=>({type:"string",minLength:1,maxLength,pattern:"\\S"});
const qty:SchemaObject={type:"integer",minimum:1,maximum:10000000},rev:SchemaObject={type:"integer",minimum:0,maximum:2000000000};
const arr=(items:SchemaObject,maxItems:number):SchemaObject=>({type:"array",items,maxItems});
const obj=(fields:Record<string,SchemaObject>)=>objectOf(fields,Object.keys(fields),false);
const owner=obj({kind:{type:"string",enum:["tenant","external","unknown"]},name:{...text(200),nullable:true}});
const part=obj({rootId:uuid,quantity:qty}),operation:SchemaObject={type:"string",pattern:"^[A-Za-z0-9_-]{1,128}$"},action:SchemaObject={type:"string",enum:[...LOT_ACTIONS]};
const source:Record<keyof OperatingLotSource,SchemaObject>={acquisitionId:uuid,acquisitionRevision:{...rev,minimum:1},claimId:uuid,lineId:uuid,
  receiptId:id,receiptOperationId:id,receiptRecordedAt:instant,receivedQuantity:{type:"integer",minimum:1,maximum:Number.MAX_SAFE_INTEGER},claimQuantity:qty,itemGroupId:id,locationId:id,itemGroupName:text(200),locationName:text(200),unit:text(191),currency:text(8),source:{type:"string",enum:["purchased","entrusted","leased","other"]}};
const root:Record<keyof OperatingLotRoot,SchemaObject>={id:uuid,tenantId:id,workspaceId:id,quantity:qty,source:obj(source),recordedAt:instant,recordedBy:id};
const lot:Record<keyof OperatingLot,SchemaObject>={id:uuid,tenantId:id,workspaceId:id,revision:{type:"integer",enum:[1,2]},label:text(200),owner,itemGroupId:id,locationId:id,unit:text(191),currency:text(8),quantity:qty,
  portions:{...arr(part,30),minItems:1},parentIds:arr(uuid,10),childIds:arr(uuid,10),effectiveFrom:instant,effectiveTo:{...instant,nullable:true},evidenceReference:text(1000),recordedAt:instant,recordedBy:id,updatedAt:instant};
const command={operationId:operation,expectedRevision:rev,reason:text(500),confirmed:{type:"boolean",enum:[true]} as SchemaObject};
export const RENTAL_LOT_SCHEMAS:Record<string,SchemaObject>={
  OperatingLotCosts: obj({lotId:uuid,lotRevision:{type:"integer",enum:[1,2]},currency:text(8),unit:id,effectiveFrom:instant,
    effectiveTo:{...instant,nullable:true},method:{type:"string",enum:["root_quantity_transition_v1"]},rows:arr(obj({
      rootId:uuid,acquisitionId:uuid,claimId:uuid,quantity:qty,claimQuantity:qty,confirmedCostRevision:{...rev,minimum:1,nullable:true},
      capital:{type:"number",minimum:0,multipleOf:0.01,nullable:true},expense:{type:"number",minimum:0,multipleOf:0.01,nullable:true}
    }),30)}),
  OperatingLot:obj(lot),OperatingLotRoot:obj(root),
  LotCommand:{oneOf:[obj({...command,acquisitionId:uuid,acquisitionRevision:{...rev,minimum:1},claimId:uuid,quantity:qty,label:text(200),owner,effectiveFrom:instant,evidenceReference:text(1000)}),
    obj({...command,parents:{...arr(obj({id:uuid,revision:{...rev,minimum:1}}),10),minItems:1},children:{...arr(obj({id:uuid,label:text(200),portions:{...arr(part,30),minItems:1}}),10),minItems:1},evidenceReference:text(1000)})],
    description:"register登记原已确认数量接收份额，另外要求取得凭证读取权。restructure逐根数量守恒并同时结束父批次、启用子批次；禁止一进一出重命名及混合型号/地点/单位/币种/权属。不改变库存或确认成本。"},
  OperatingLotView:obj({record:ref("OperatingLot"),roots:arr(ref("OperatingLotRoot"),30),history:arr(obj({operationId:operation,action,reason:text(500),before:{...obj(lot),nullable:true},after:ref("OperatingLot"),recordedAt:instant,recordedBy:id}),2),timeZone:text(100)}),
  OperatingLotList:obj({rows:arr(ref("OperatingLot"),50),after:{...uuid,nullable:true},nextAfter:{...uuid,nullable:true},timeZone:text(100)}),
  LotReceipt:{oneOf:[obj({status:{type:"string",enum:["unknown"]}}),obj({status:{type:"string",enum:["committed"]},id:uuid,action,operationId:operation,revision:{type:"integer",enum:[1,2]},createdIds:arr(uuid,10)}),
    obj({status:{type:"string",enum:["rejected"]},id:uuid,action,operationId:operation,expectedRevision:rev,message:{type:"string"}})]}
};
const base="/api/rental/v1/operating-lots";
export const RENTAL_LOT_OPERATIONS:ContractOperation[]=[
  {method:"get",path:base+"/{id}/acquisition-costs",operationId:"readOperatingLotCosts",summary:"按当前已确认取得成本修订读取本批次的资本化与日常费用份额",
    tag:"RentalCore",permissions:[ACQUISITION_COST_VIEW],responseSchema:"OperatingLotCosts",parameters:[{name:"revision",in:"query",required:true,schema:{type:"integer",enum:[1,2]}}]},
  {method:"get",path:base,operationId:"readOperatingLots",summary:"分页读取当前范围经营批次，不代表当前可租库存",tag:"RentalCore",permissions:[...LOT_READ_CODES],responseSchema:"OperatingLotList",parameters:[{name:"after",in:"query",schema:uuid},{name:"acquisitionId",in:"query",schema:uuid}]},
  {method:"get",path:`${base}/{id}`,operationId:"readOperatingLot",summary:"读取原批次谱系、有效区间及原接收引用",tag:"RentalCore",permissions:[...LOT_READ_CODES],responseSchema:"OperatingLotView"},
  {method:"post",path:`${base}/{id}/commands/{action}`,operationId:"commandOperatingLot",summary:"原键登记或守恒拆并，当前ALC权益和目标权限同事务复核",tag:"RentalCore",permissions:["rental-core:asset:batch:manage"],requestSchema:"LotCommand",responseSchema:"LotReceipt",parameters:[{name:"action",in:"path",required:true,schema:action}]},
  {method:"get",path:`${base}/{id}/operations/{operationId}`,operationId:"readOperatingLotReceipt",summary:"只核本人原键和当前原对象范围；Pro未开通仍可核原结果，unknown不可重发，无Core停用额外放行",tag:"RentalCore",permissions:[...LOT_READ_CODES],responseSchema:"LotReceipt",parameters:[{name:"action",in:"query",required:true,schema:action}]}
];
