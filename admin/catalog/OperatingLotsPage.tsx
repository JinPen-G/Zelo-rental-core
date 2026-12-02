/** 经营批次以原凭证接收为入口；拆并先读全部父批次，原键持久化后仅核原结果。 */
import { InputNumber } from "antd";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { corePageKey, resolveCorePageLocation } from "@rental-os/core-contracts";
import { CorePage, QueryState, useCorePageHost } from "@rental-os/platform-admin/core";
import { useLocale } from "@rental-os/platform-admin/locale";
import { ActionButton, Alert, App, Button, Checkbox, DatePicker, Drawer, Form, Input, ListSection, RecordDetailStack, RecordFacts, SaveButton, Select, Table } from "@rental-os/platform-admin/ui";
import { lotActionSchema, type OperatingLot, type OperatingLotView, type LotAction, type RegisterLot, type RestructureLot } from "@rental-os/rental-core";
import { useOrderEditor } from "../orders/useOrderEditor";
import { businessDateBinding, businessInstantValid } from "../business-date";
import { createLotRecovery } from "./operating-lot-operation";
import { RENTAL_CATALOG_PAGES } from "./pages";
import type { RentalCatalogPageContext } from "./page-context";
type Values = Partial<RegisterLot & RestructureLot>;
type Editor = { id: string; action: LotAction; revision: number; sequence: number; parents: OperatingLotView[]; timeZone: string };
export function OperatingLotsPage(context:RentalCatalogPageContext) {
  const {lotId=""}=useParams<{lotId:string}>();const [search]=useSearchParams(),acquisitionId=search.get("acquisitionId")??"";
  return <LotsBody key={JSON.stringify([context.scopeKey,lotId,acquisitionId])} {...context} lotId={lotId} acquisitionId={acquisitionId}/>;
}
function LotsBody(context:RentalCatalogPageContext&{lotId:string;acquisitionId:string}) {
  const {api,scopeKey,currentScopeKey,lotId,acquisitionId}=context,host=useCorePageHost(),{t,locale}=useLocale(),{message}=App.useApp();
  const active=useRef(false),live=useRef({host,scopeKey,lotId});live.current={host,scopeKey,lotId};
  useLayoutEffect(()=>{active.current=true;return()=>{active.current=false;};},[]);
  const canRead=()=>Boolean(scopeKey&&currentScopeKey()===scopeKey&&live.current.scopeKey===scopeKey&&live.current.lotId===lotId&&live.current.host.canAccess("rental",RENTAL_CATALOG_PAGES.operatingLots.permissions));
  const canWrite=()=>canRead()&&live.current.host.canAccess("rental",[{resource:"asset.batch",action:"manage"}]);
  const assertRead=()=>{if(!active.current||!canRead())throw new DOMException(t("经营批次页面已失效"),"AbortError");};
  const assertWrite=()=>{assertRead();if(!canWrite())throw new Error(t("经营批次操作受限"));};
  const [pages,setPages]=useState<Array<string|undefined>>([undefined]),after=pages.at(-1),[editor,setEditor]=useState<Editor>(),[form]=Form.useForm<Values>();
  const [parentsText,setParentsText]=useState(""),[prepared,setPrepared]=useState<OperatingLotView[]>(),[preparing,setPreparing]=useState(false);
  const preparation=useRef(0),latestParentsText=useRef(parentsText);latestParentsText.current=parentsText;
  const sequence=useRef(0),currentRead=useRef(assertRead);currentRead.current=assertRead;const [,redraw]=useState(0);
  const recovery=useMemo(()=>{let storage:Storage|undefined,locks:LockManager|undefined;try{storage=window.localStorage;locks=navigator.locks;}catch{}
    return createLotRecovery({scopeKey:context.operationScopeKey,storage,locks,api,assertCurrent:()=>currentRead.current(),changed:()=>{if(active.current&&currentScopeKey()===scopeKey)redraw(n=>n+1);}});
  },[api,context.operationScopeKey,currentScopeKey,scopeKey]);
  useEffect(()=>{const fn=(event:StorageEvent)=>{if(event.key===recovery.key||event.key===null)redraw(n=>n+1);};window.addEventListener("storage",fn);return()=>window.removeEventListener("storage",fn);},[recovery]);
  const operation=recovery.read(),blocked=Boolean(operation.pending||operation.blocked||operation.unavailable);
  const list=useQuery({queryKey:["rental-core","operating-lots",scopeKey,after,acquisitionId],enabled:canRead()&&!lotId,retry:false,queryFn:async({signal})=>{
    assertRead();const value=await api.operatingLots({after,acquisitionId:acquisitionId||undefined},{signal});assertRead();if(signal.aborted||value.after!==(after??null))throw new DOMException("Aborted","AbortError");return value;}});
  const detail=useQuery({queryKey:["rental-core","operating-lot",scopeKey,lotId],enabled:canRead()&&Boolean(lotId),retry:false,queryFn:async({signal})=>{
    assertRead();const value=await api.operatingLot(lotId,{signal});assertRead();if(signal.aborted)throw new DOMException("Aborted","AbortError");
    if(value.record.id!==lotId)throw new Error(t("经营批次与当前对象不一致"));return value;}});
  const acquisition=useQuery({queryKey:["rental-core","acquisition",scopeKey,acquisitionId],enabled:canWrite()&&Boolean(acquisitionId)&&!lotId&&host.canAccess("rental",RENTAL_CATALOG_PAGES.acquisitions.permissions),retry:false,queryFn:async({signal})=>{
    assertRead();const value=await api.acquisition(acquisitionId,{signal});assertRead();if(signal.aborted||value.record.id!==acquisitionId)throw new DOMException("Aborted","AbortError");return value;}});
  const data=canRead()&&!detail.isError?detail.data:undefined,rows=canRead()&&!list.isError?list.data:undefined,record=data?.record;
  const source=canRead()&&!acquisition.isError?acquisition.data:undefined,timeZone=data?.timeZone??rows?.timeZone??source?.timeZone;
  const snapshot=useRef(record);snapshot.current=detail.isFetching?undefined:record;
  const canReadCost = () => canRead() && live.current.host.canAccess("rental", [{resource:"asset.cost",action:"view"}])
    && live.current.host.canAccess("rental", RENTAL_CATALOG_PAGES.acquisitions.permissions);
  const costs = useQuery({ queryKey: ["rental-core","operating-lot-costs",scopeKey,lotId,record?.revision],
    enabled: canReadCost() && Boolean(record) && !detail.isFetching, retry:false, staleTime:0, refetchOnMount:"always",
    queryFn: async ({signal}) => {
      const current = () => { assertRead(); if (!record || snapshot.current !== record || !canReadCost()) throw new DOMException("Aborted","AbortError"); };
      current();
      const value = await api.operatingLotCosts(lotId, record!.revision, {signal});
      current();
      if (signal.aborted || value.lotId !== lotId || value.lotRevision !== record!.revision || value.currency !== record!.currency ||
          value.rows.length !== record!.portions.length || !record!.portions.every(part => value.rows.some(row => row.rootId === part.rootId && row.quantity === part.quantity)))
        throw new Error(t("批次成本来源谱系不一致"));
      return value;
    } });
  const currentCosts = canReadCost() && record && snapshot.current === record && !costs.isFetching && !costs.isError ? costs.data : undefined;
  const costAmount = (value:number|null) => value === null || !currentCosts ? t("取得成本待核") :
    new Intl.NumberFormat(locale,{style:"currency",currency:currentCosts.currency,minimumFractionDigits:2,maximumFractionDigits:2}).format(value);
  const sourceSnapshot=useRef(source);sourceSnapshot.current=acquisition.isFetching?undefined:source;
  const listSnapshot=useRef(rows);listSnapshot.current=list.isFetching?undefined:rows;
  const format=(value:string|null)=>value&&timeZone?new Intl.DateTimeFormat(locale,{timeZone,dateStyle:"medium",timeStyle:"short"}).format(new Date(value)):t("未结束");
  const navigate=(id?:string)=>{assertRead();const target=id?{coreId:"rental",pageId:RENTAL_CATALOG_PAGES.operatingLotDetail.id,params:{lotId:id}}:{coreId:"rental",pageId:RENTAL_CATALOG_PAGES.operatingLots.id};
    const page=live.current.host.pages.get(corePageKey(target.coreId,target.pageId));if(!page||!live.current.host.canAccess(target.coreId,page.definition.permissions))throw new Error(t("经营批次读取受限"));live.current.host.navigate(resolveCorePageLocation(live.current.host.pages,target));};
  const refresh=async()=>{assertRead();preparation.current++;setPrepared(undefined);const result=await Promise.allSettled([(lotId?detail:list).refetch({throwOnError:true}),...(source?[acquisition.refetch({throwOnError:true})]:[])]);assertRead();const failed=result.find((r):r is PromiseRejectedResult=>r.status==="rejected");if(failed)throw failed.reason;};
  const openRegister=()=>{assertWrite();if(blocked||!source||sourceSnapshot.current!==source||source.record.status!=="confirmed"||!timeZone)return;
    form.resetFields();form.setFieldsValue({quantity:1,owner:{kind:"unknown",name:null},acquisitionId,acquisitionRevision:source.record.revision});setEditor({id:crypto.randomUUID(),action:"register",revision:0,parents:[],timeZone,sequence:++sequence.current});};
  const prepare=async()=>{assertWrite();if(!record||snapshot.current!==record||record.effectiveTo!==null||preparing)return;
    const ids=[record.id,...parentsText.split(/[\s,，]+/u).filter(Boolean)];if(new Set(ids).size!==ids.length||ids.length>10||ids.some(id=>!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu.test(id)))throw new Error(t("请填写不重复的原批次标识，最多10项"));
    setPreparing(true);setPrepared(undefined);const original=record,text=parentsText,request=++preparation.current;
    try{const values=await Promise.all(ids.map(id=>api.operatingLot(id)));assertWrite();if(snapshot.current!==original||text!==latestParentsText.current||request!==preparation.current)throw new Error(t("经营批次已变化，请重新准备"));
      if(values.some((value,index)=>value.record.id!==ids[index]||value.record.effectiveTo!==null||value.timeZone!==timeZone))throw new Error(t("父批次不可拆并或营业时区已变化"));setPrepared(values);
    }finally{if(active.current&&canRead())setPreparing(false);}};
  const openRestructure=()=>{assertWrite();if(blocked||!record||snapshot.current!==record||!prepared||prepared[0].record.revision!==record.revision||!timeZone)return;
    form.resetFields();form.setFieldsValue({children:[{id:crypto.randomUUID(),label:"",portions:[]},{id:crypto.randomUUID(),label:"",portions:[]}]});
    setEditor({id:record.id,action:"restructure",revision:record.revision,parents:prepared,timeZone,sequence:++sequence.current});};
  const edit=useOrderEditor({form,identity:editor?`${scopeKey}:${editor.sequence}`:undefined,disabled:!editor||!canWrite()||blocked||detail.isFetching||list.isFetching||acquisition.isFetching,
    onError:error=>{if(active.current&&canRead())message.error(error instanceof Error?t(error.message):t("操作失败"));},onSave:async values=>{
      assertWrite();if(!editor||editor.timeZone!==timeZone||editor.action==="register"&&(!source||sourceSnapshot.current!==source||source.record.revision!==values.acquisitionRevision)
        ||editor.action==="restructure"&&(!record||snapshot.current!==record||record.revision!==editor.revision))throw new Error(t("经营批次已变化，请重新准备"));
      const request=editor.action==="register"?{acquisitionId:values.acquisitionId,acquisitionRevision:values.acquisitionRevision,claimId:values.claimId,
        label:values.label,quantity:values.quantity,effectiveFrom:values.effectiveFrom,evidenceReference:values.evidenceReference,reason:values.reason,confirmed:values.confirmed,
        owner:{kind:values.owner?.kind,name:values.owner?.kind==="external"?values.owner.name?.trim()||null:null}}:
        {reason:values.reason,confirmed:values.confirmed,evidenceReference:values.evidenceReference,parents:editor.parents.map(p=>({id:p.record.id,revision:p.record.revision})),children:values.children};
      const parsed=lotActionSchema(editor.action).safeParse({...request,operationId:"prepare",expectedRevision:editor.revision});if(!parsed.success)throw new Error(t("请检查批次依据、时间和来源数量"));
      const result=await recovery.execute(editor.id,editor.action,editor.revision,assertWrite,operationId=>api.operatingLotCommand(editor.id,editor.action,{...parsed.data,operationId}));assertRead();
      if(result.status==="rejected"){await refresh();throw new Error(t(result.message));}setEditor(undefined);await refresh();if(result.status==="committed")navigate(result.createdIds[0]);
    }});
  const boundForm=useMemo(()=>({...form,validateFields:edit.validate}),[form,edit.key]),ownerKind=Form.useWatch(["owner","kind"],form);
  const roots=editor?.parents.flatMap(value=>value.roots).filter((root,index,all)=>all.findIndex(row=>row.id===root.id)===index)??[];
  const facts=(lot:OperatingLot)=><RecordFacts items={[{key:"id",label:t("经营批次标识"),value:lot.id},{key:"name",label:t("批次名称"),value:lot.label},
    {key:"quantity",label:t("登记数量"),value:`${lot.quantity} ${lot.unit}`},{key:"owner",label:t("登记权属"),value:lot.owner.name??t(lot.owner.kind==="tenant"?"本租户":"权属待核")},
    {key:"start",label:t("经营生效时间"),value:format(lot.effectiveFrom)},{key:"end",label:t("经营结束时间"),value:format(lot.effectiveTo)},
    {key:"recorded",label:t("实际登记时间"),value:format(lot.recordedAt)},{key:"evidence",label:t("核对依据"),value:lot.evidenceReference}]}/>;
  if(!canRead())return <CorePage title={t("经营批次")}><Alert type="info" title={t("经营批次读取受限")}/></CorePage>;
  return <CorePage title={t(lotId?"经营批次详情":"经营批次")} summary={timeZone}><RecordDetailStack>
    <Alert type="info" showIcon title={t("经营批次与可租库存分别核定")} description={t("登记须有原接收份额与识别依据。拆并保留原来源数量及父子有效区间，不增加库存、不确认成本，也不证明当前实物批次余额。")}/>
    {(operation.blocked||operation.unavailable)&&<Alert type="error" title={t("当前浏览器无法可靠保存经营批次原操作")}/>}
    {operation.pending&&<Alert type="warning" title={t("请先核对经营批次原操作")} action={<ActionButton label={t("核对原操作")} onAction={async()=>{const result=await recovery.recover();assertRead();if(result.status==="committed"){setEditor(undefined);navigate(result.id);}else if(result.status==="rejected")message.warning(t(result.message));}}/>}/>}
    <ActionButton label={t("刷新")} onAction={refresh} pending={list.isFetching||detail.isFetching}/>
    {!lotId&&<><QueryState loading={list.isLoading} error={list.error} onRetry={refresh}>{rows&&<><Table<OperatingLot> rowKey="id" dataSource={rows.rows} pagination={false} scroll={{x:640}} columns={[
      {title:t("批次名称"),dataIndex:"label"},{title:t("登记数量"),render:(_v,row)=>`${row.quantity} ${row.unit}`},{title:t("经营生效时间"),render:(_v,row)=>format(row.effectiveFrom)},
      {title:t("状态"),render:(_v,row)=>t(row.effectiveTo?"已拆并结束":"有效经营批次")},{title:t("操作"),render:(_v,row)=><Button disabled={list.isFetching} onClick={()=>{assertRead();if(listSnapshot.current===rows&&rows.rows.includes(row))navigate(row.id);}}>{t("查看详情")}</Button>}]}/>
      <Button disabled={pages.length<2||list.isFetching} onClick={()=>{assertRead();setPages(p=>p.slice(0,-1));}}>{t("上一页")}</Button><Button disabled={!rows.nextAfter||list.isFetching} onClick={()=>{assertRead();if(listSnapshot.current===rows&&rows.nextAfter)setPages(p=>[...p,rows.nextAfter!]);}}>{t("下一页")}</Button></>}</QueryState>
      {acquisitionId?<QueryState loading={acquisition.isLoading} error={acquisition.error} onRetry={()=>acquisition.refetch({throwOnError:true})}>{source&&<Button disabled={blocked||!canWrite()||source.record.status!=="confirmed"||acquisition.isFetching} onClick={openRegister}>{t("从此凭证接收登记批次")}</Button>}</QueryState>
        :<p>{t("请从已确认取得凭证进入经营批次登记。")}</p>}</>}
    {lotId&&<QueryState loading={detail.isLoading} error={detail.error} onRetry={refresh}>{data&&record&&<>{facts(record)}
      <ListSection title={t("原来源份额")}><Table rowKey="rootId" dataSource={record.portions} pagination={false} scroll={{x:600}} columns={[
        {title:t("原根批次"),dataIndex:"rootId"},{title:t("份额数量"),dataIndex:"quantity"},{title:t("根登记数量"),render:(_v,row)=>data.roots.find(root=>root.id===row.rootId)?.quantity},
        {title:t("原接收流水"),render:(_v,row)=>data.roots.find(root=>root.id===row.rootId)?.source.receiptId},
        {title:t("原凭证与修订"),render:(_v,row)=>{const source=data.roots.find(root=>root.id===row.rootId)?.source;return source?`${source.acquisitionId} / ${source.acquisitionRevision}`:"—";}}
      ]}/></ListSection>
      {canReadCost() && !detail.isFetching && <ListSection title={t("批次取得成本")}>
        <QueryState loading={costs.isLoading || costs.isFetching} error={costs.error} onRetry={() => costs.refetch({throwOnError:true})}>
          {currentCosts && <><p>{t("按当前确认的成本修订展示本批次份额；父批次与后继批次的金额分别对应各自的有效期间。")}</p>
            <Table rowKey="rootId" dataSource={currentCosts.rows} pagination={false} scroll={{x:660}} columns={[
              {title:t("原根批次"),dataIndex:"rootId"},{title:t("接收关联标识"),dataIndex:"claimId"},
              {title:t("份额数量"),render:(_v,row)=>`${row.quantity} ${currentCosts.unit}`},
              {title:t("已确认成本修订"),render:(_v,row)=>row.confirmedCostRevision ?? t("取得成本待核")},
              {title:t("资本化成本"),render:(_v,row)=>costAmount(row.capital)},{title:t("日常费用"),render:(_v,row)=>costAmount(row.expense)}
            ]}/></>}
        </QueryState>
      </ListSection>}
      <ListSection title={t("父子批次")}>{[...record.parentIds,...record.childIds].map(id=><Button key={id} disabled={detail.isFetching} onClick={()=>{assertRead();if(snapshot.current===record)navigate(id);}}>{id}</Button>)}</ListSection>
      <ListSection title={t("原办理履历")}><Table rowKey={row=>row.after.revision} dataSource={data.history} pagination={false} columns={[
        {title:t("原操作号"),dataIndex:"operationId"},{title:t("动作"),render:(_v,row)=>t(row.action==="register"?"批次登记":"批次拆并")},{title:t("办理原因"),dataIndex:"reason"},
        {title:t("实际登记时间"),render:(_v,row)=>format(row.recordedAt)}]}/></ListSection>
      {canWrite()&&!record.effectiveTo&&<ListSection title={t("准备拆分或合并")}><Input.TextArea aria-label={t("其他父批次标识")} value={parentsText} disabled={preparing||blocked||detail.isFetching} onChange={event=>{preparation.current++;latestParentsText.current=event.target.value;setParentsText(event.target.value);setPrepared(undefined);}} placeholder={t("拆分本批次留空；合并时逐行填写其他批次标识")}/>
        <ActionButton label={t("读取并核对父批次")} pending={preparing} onAction={prepare}/>
        {prepared&&<>{prepared.map(value=><div key={value.record.id}>{facts(value.record)}</div>)}<Button disabled={blocked||preparing||detail.isFetching} onClick={openRestructure}>{t("填写子批次分配")}</Button></>}</ListSection>}</>}</QueryState>}
    </RecordDetailStack>
    <Drawer open={Boolean(editor)} onClose={()=>edit.dismiss(()=>setEditor(undefined))} title={t(editor?.action==="register"?"批次登记":"批次拆并")}
      footer={<SaveButton label={t("确认提交")} form={boundForm} pending={edit.busy} disabled={!editor||blocked||!canWrite()||detail.isFetching||acquisition.isFetching} onSave={edit.submit}/> }>
      <Form form={form} layout="vertical" {...edit.formProps} disabled={edit.busy||blocked||!canWrite()||detail.isFetching||acquisition.isFetching}>
        {editor?.action==="register"&&<><Form.Item name="acquisitionId" hidden><Input/></Form.Item><Form.Item name="acquisitionRevision" hidden><InputNumber/></Form.Item>
          <Form.Item name="claimId" label={t("原接收关联")} rules={[{required:true}]}><Select options={source?.record.links.filter(link=>link.status==="active"&&link.source.type==="stock_receive").map(link=>({value:link.id,label:`${link.source.label} · ${link.quantity} · ${link.id}`}))}/></Form.Item>
          <Form.Item name="label" label={t("批次名称")} rules={[{required:true,whitespace:true,max:200}]}><Input maxLength={200}/></Form.Item>
          <Form.Item name="quantity" label={t("本批登记数量")} rules={[{required:true}]}><InputNumber min={1} max={10000000} precision={0}/></Form.Item>
          <Form.Item name={["owner","kind"]} label={t("登记权属")} rules={[{required:true}]}><Select options={[{value:"tenant",label:t("本租户")},{value:"external",label:t("外部所有权人")},{value:"unknown",label:t("权属待核")} ]}/></Form.Item>
          {ownerKind==="external"&&<Form.Item name={["owner","name"]} label={t("外部所有权人")} rules={[{required:true,whitespace:true,max:200}]}><Input maxLength={200}/></Form.Item>}
          <Form.Item name="effectiveFrom" label={`${t("经营生效时间")} (${editor.timeZone})`} {...businessDateBinding(editor.timeZone)} rules={[{required:true},{validator:async(_rule,value)=>{if(!businessInstantValid(value))throw new Error(t("请填写明确时区的已发生时间"));}}]}><DatePicker needConfirm showTime={{format:"HH:mm"}} format="YYYY-MM-DD HH:mm" showNow={false}/></Form.Item></>}
        {editor?.action==="restructure"&&<Form.List name="children">{(children,{add,remove})=><>{children.map(child=><ListSection key={child.key} title={`${t("子批次")} ${child.name+1}`}>
          <Form.Item name={[child.name,"id"]} hidden><Input/></Form.Item><Form.Item name={[child.name,"label"]} label={t("批次名称")} rules={[{required:true,whitespace:true,max:200}]}><Input maxLength={200}/></Form.Item>
          <Form.List name={[child.name,"portions"]}>{(parts,operations)=><>{parts.map(part=><div key={part.key}><Form.Item name={[part.name,"rootId"]} label={t("原根批次")} rules={[{required:true}]}><Select options={roots.map(root=>({value:root.id,label:`${root.source.itemGroupName} · ${root.id}`}))}/></Form.Item>
            <Form.Item name={[part.name,"quantity"]} label={t("份额数量")} rules={[{required:true}]}><InputNumber min={1} max={10000000} precision={0}/></Form.Item><Button onClick={()=>operations.remove(part.name)}>{t("移除来源份额")}</Button></div>)}
            <Button disabled={parts.length>=30} onClick={()=>operations.add({quantity:1})}>{t("增加来源份额")}</Button></>}</Form.List>
          <Button disabled={children.length<=1} onClick={()=>remove(child.name)}>{t("移除子批次")}</Button></ListSection>)}<Button disabled={children.length>=10} onClick={()=>add({id:crypto.randomUUID(),label:"",portions:[]})}>{t("增加子批次")}</Button></>}</Form.List>}
        <Form.Item name="evidenceReference" label={t("批次识别与拆并依据")} rules={[{required:true,whitespace:true,max:1000}]}><Input.TextArea rows={3} maxLength={1000}/></Form.Item>
        <Form.Item name="reason" label={t("办理原因")} rules={[{required:true,whitespace:true,max:500}]}><Input.TextArea rows={2} maxLength={500}/></Form.Item>
        <Form.Item name="confirmed" valuePropName="checked" rules={[{validator:async(_r,value)=>{if(value!==true)throw new Error(t("请确认原来源与数量依据"));}}]}><Checkbox>{t("确认按原接收及识别依据登记，不将批次标签当作可租余额。")}</Checkbox></Form.Item>
      </Form>
    </Drawer>
  </CorePage>;
}
