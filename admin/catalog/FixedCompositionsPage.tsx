/** 显式核对原成员后办理固定组合；跨范围旧响应失效，未知提交只回读原引用。 */
import { InputNumber } from "antd";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { corePageKey, resolveCorePageLocation, type CorePageLocation } from "@rental-os/core-contracts";
import { CorePage, QueryState, useCorePageHost } from "@rental-os/platform-admin/core";
import { useLocale } from "@rental-os/platform-admin/locale";
import { ActionButton, Alert, App, Button, Checkbox, DatePicker, Drawer, Form, Input, ListSection, RecordDetailStack, RecordFacts, SaveButton, Select, Table } from "@rental-os/platform-admin/ui";
import { CompositionMemberRefSchema, compositionActionSchema, type CompositionAction, type CompositionMemberSource, type FixedComposition } from "@rental-os/rental-core";
import { useOrderEditor } from "../orders/useOrderEditor";
import { businessDateBinding, businessInstantValid } from "../business-date";
import { createCompositionRecovery } from "./fixed-composition-operation";
import { RENTAL_CATALOG_PAGES } from "./pages";
import type { RentalCatalogPageContext } from "./page-context";
type MemberInput={kind:"asset"|"lot";id:string;quantity:number};
type Values={label:string;effectiveFrom:string;evidenceReference:string;reason:string;confirmed:true;members:MemberInput[]};
type Editor={id:string;action:CompositionAction;revision:number;sequence:number;timeZone:string};
export function FixedCompositionsPage(context:RentalCatalogPageContext){
  const {compositionId=""}=useParams<{compositionId:string}>();return <CompositionBody key={JSON.stringify([context.scopeKey,compositionId])} {...context} compositionId={compositionId}/>;
}
function CompositionBody(context:RentalCatalogPageContext&{compositionId:string}){
  const {api,scopeKey,currentScopeKey,compositionId}=context,host=useCorePageHost(),{t,locale}=useLocale(),{message}=App.useApp();
  const active=useRef(false),live=useRef({host,scopeKey,compositionId});live.current={host,scopeKey,compositionId};
  useLayoutEffect(()=>{active.current=true;return()=>{active.current=false;};},[]);
  const canRead=()=>Boolean(scopeKey&&currentScopeKey()===scopeKey&&live.current.scopeKey===scopeKey&&live.current.compositionId===compositionId&&live.current.host.canAccess("rental",RENTAL_CATALOG_PAGES.fixedCompositions.permissions));
  const canWrite=()=>canRead()&&live.current.host.canAccess("rental",[{resource:"asset.composition",action:"manage"}]);
  const assertRead=()=>{if(!active.current||!canRead())throw new DOMException(t("固定组合页面已失效"),"AbortError");};
  const assertWrite=()=>{assertRead();if(!canWrite())throw new Error(t("固定组合操作受限"));};
  const [pages,setPages]=useState<Array<string|undefined>>([undefined]),after=pages.at(-1),[editor,setEditor]=useState<Editor>(),[form]=Form.useForm<Values>();
  const [prepared,setPrepared]=useState<{key:string;sources:CompositionMemberSource[]}>(),[preparing,setPreparing]=useState(false);
  const sequence=useRef(0),preparation=useRef(0),editorRef=useRef(editor);editorRef.current=editor;
  const currentRead=useRef(assertRead);currentRead.current=assertRead;const [,redraw]=useState(0);
  const recovery=useMemo(()=>{let storage:Storage|undefined,locks:LockManager|undefined;try{storage=window.localStorage;locks=navigator.locks;}catch{}
    return createCompositionRecovery({scopeKey:context.operationScopeKey,storage,locks,api,assertCurrent:()=>currentRead.current(),changed:()=>{if(active.current&&currentScopeKey()===scopeKey)redraw(n=>n+1);}});
  },[api,context.operationScopeKey,currentScopeKey,scopeKey]);
  useEffect(()=>{const fn=(event:StorageEvent)=>{if(event.key===recovery.key||event.key===null)redraw(n=>n+1);};window.addEventListener("storage",fn);return()=>window.removeEventListener("storage",fn);},[recovery]);
  const operation=recovery.read(),blocked=Boolean(operation.pending||operation.blocked||operation.unavailable);
  const list=useQuery({queryKey:["rental-core","fixed-compositions",scopeKey,after],enabled:canRead()&&!compositionId,retry:false,queryFn:async({signal})=>{
    assertRead();const value=await api.fixedCompositions({after},{signal});assertRead();if(signal.aborted||value.after!==(after??null))throw new DOMException("Aborted","AbortError");return value;}});
  const detail=useQuery({queryKey:["rental-core","fixed-composition",scopeKey,compositionId],enabled:canRead()&&Boolean(compositionId),retry:false,queryFn:async({signal})=>{
    assertRead();const value=await api.fixedComposition(compositionId,{signal});assertRead();if(signal.aborted)throw new DOMException("Aborted","AbortError");
    if(value.record.id!==compositionId)throw new Error(t("固定组合与当前对象不一致"));return value;}});
  const data=canRead()&&!detail.isError?detail.data:undefined,rows=canRead()&&!list.isError?list.data:undefined,record=data?.record,timeZone=data?.timeZone??rows?.timeZone;
  const recordRef=useRef(record);recordRef.current=detail.isFetching?undefined:record;const rowsRef=useRef(rows);rowsRef.current=list.isFetching?undefined:rows;
  const format=(value:string|null)=>value&&timeZone?new Intl.DateTimeFormat(locale,{timeZone,dateStyle:"medium",timeStyle:"short"}).format(new Date(value)):t("未结束");
  const navigate=(id?:string)=>{assertRead();const target=id?{coreId:"rental",pageId:RENTAL_CATALOG_PAGES.fixedCompositionDetail.id,params:{compositionId:id}}:{coreId:"rental",pageId:RENTAL_CATALOG_PAGES.fixedCompositions.id};
    const page=live.current.host.pages.get(corePageKey(target.coreId,target.pageId));if(!page||!live.current.host.canAccess(target.coreId,page.definition.permissions))throw new Error(t("固定组合读取受限"));live.current.host.navigate(resolveCorePageLocation(live.current.host.pages,target));};
  const refresh=async()=>{assertRead();preparation.current++;setPrepared(undefined);await (compositionId?detail:list).refetch({throwOnError:true});assertRead();};
  const open=(action:CompositionAction)=>{assertWrite();if(blocked||!timeZone||(action==="register"? !rows||rowsRef.current!==rows : !record||recordRef.current!==record||record.status!=="active"))return;
    form.resetFields();form.setFieldsValue(action==="register"?{members:[{kind:"asset",id:"",quantity:1}]}:{label:record!.label,evidenceReference:record!.evidenceReference,members:record!.members.map(m=>({kind:m.source.kind,id:m.source.id,quantity:m.quantity}))});
    preparation.current++;setPrepared(undefined);setEditor({id:record?.id??crypto.randomUUID(),action,revision:action==="register"?0:record!.revision,timeZone:timeZone!,sequence:++sequence.current});};
  const memberKey=(values:MemberInput[])=>JSON.stringify(values.map(m=>[m.kind,m.id?.trim(),m.quantity]));
  const prepare=async()=>{assertWrite();const original=editorRef.current;if(!original||original.action==="close"||preparing||blocked)return;
    const values=form.getFieldsValue().members??[];if(!values.length||values.length>30||new Set(values.map(m=>`${m.kind}:${m.id?.trim()}`)).size!==values.length
      ||values.some(m=>!CompositionMemberRefSchema.safeParse({...m,id:m.id?.trim(),revision:1}).success))throw new Error(t("请填写不重复的成员及有效数量"));
    const key=memberKey(values),request=++preparation.current;setPreparing(true);setPrepared(undefined);
    try{const sources=await Promise.all(values.map(m=>api.fixedCompositionMember(m.kind,m.id.trim())));assertWrite();
      if(editorRef.current!==original||request!==preparation.current||memberKey(form.getFieldsValue().members??[])!==key)throw new Error(t("固定组合成员已变化，请重新核对"));
      if(sources.some((source,index)=>source.kind!==values[index].kind||source.id!==values[index].id.trim()||source.quantity<values[index].quantity))throw new Error(t("组合成员来源或数量不一致"));
      setPrepared({key,sources});
    }finally{if(active.current&&canRead())setPreparing(false);}};
  const edit=useOrderEditor({form,identity:editor?`${scopeKey}:${editor.sequence}`:undefined,disabled:!editor||!canWrite()||blocked||preparing||detail.isFetching||list.isFetching,
    onError:error=>{if(active.current&&canRead())message.error(error instanceof Error?t(error.message):t("操作失败"));},onSave:async values=>{
      assertWrite();if(!editor||editorRef.current!==editor||editor.timeZone!==timeZone||editor.action!=="register"&&(!record||recordRef.current!==record||record.revision!==editor.revision))throw new Error(t("固定组合已变化，请重新打开"));
      if(editor.action!=="close"&&(!prepared||prepared.key!==memberKey(values.members??[])))throw new Error(t("请先读取并核对全部成员"));
      const command={operationId:"prepare",expectedRevision:editor.revision,reason:values.reason,confirmed:values.confirmed};
      const fields=editor.action==="close"?{}:{label:values.label,evidenceReference:values.evidenceReference,members:values.members.map((m,index)=>({...m,id:m.id.trim(),revision:prepared!.sources[index].revision})),...(editor.action==="register"?{effectiveFrom:values.effectiveFrom}:{})};
      const parsed=compositionActionSchema(editor.action).safeParse({...command,...fields});if(!parsed.success)throw new Error(t("请检查组合成员、时间与办理依据"));
      const result=await recovery.execute(editor.id,editor.action,editor.revision,assertWrite,operationId=>api.fixedCompositionCommand(editor.id,editor.action,{...parsed.data,operationId}));assertRead();
      if(result.status==="rejected"){await refresh();throw new Error(t(result.message));}setEditor(undefined);await refresh();if(result.status==="committed")navigate(result.id);
    }});
  const boundForm=useMemo(()=>({...form,validateFields:edit.validate}),[form,edit.key]);
  const facts=(row:FixedComposition,closedAt?:string)=><RecordFacts items={[{key:"id",label:t("固定组合标识"),value:row.id},{key:"label",label:t("组合名称"),value:row.label},
    {key:"status",label:t("状态"),value:t(row.status==="active"?"有效组合":"已结束组合")},{key:"revision",label:t("修订"),value:row.revision},
    {key:"start",label:t("本次成员生效时间"),value:format(row.effectiveFrom)},{key:"end",label:t("经营结束时间"),value:format(row.effectiveTo??closedAt??null)},
    {key:"recorded",label:t("实际登记时间"),value:format(row.recordedAt)},{key:"reference",label:t("核对依据"),value:row.evidenceReference}]}/>;
  const memberLocation=(kind:"asset"|"lot",id:string):CorePageLocation=>({coreId:"rental",pageId:kind==="asset"?RENTAL_CATALOG_PAGES.assetDetail.id:RENTAL_CATALOG_PAGES.operatingLotDetail.id,params:kind==="asset"?{assetId:id}:{lotId:id}});
  const memberVisible=(kind:"asset"|"lot",id:string)=>{const currentHost=live.current.host,target=memberLocation(kind,id),page=currentHost.pages.get(corePageKey(target.coreId,target.pageId));return Boolean(page&&currentHost.canAccess(target.coreId,page.definition.permissions));};
  const memberTable=(row:FixedComposition)=><Table rowKey={m=>`${m.source.kind}:${m.source.id}`} dataSource={row.members} pagination={false} scroll={{x:700}} columns={[
    {title:t("成员类型"),render:(_v,m)=>t(m.source.kind==="asset"?"单件资产":"经营批次")},{title:t("原成员"),render:(_v,m)=>`${m.source.label} · ${m.source.id}`},
    {title:t("登记数量"),render:(_v,m)=>`${m.quantity} ${m.source.unit}`},{title:t("原修订"),render:(_v,m)=>m.source.revision},{title:t("登记地点"),render:(_v,m)=>m.source.locationId},
    {title:t("操作"),render:(_v,m)=>memberVisible(m.source.kind,m.source.id)&&<Button disabled={detail.isFetching} onClick={()=>{assertRead();if(!record||recordRef.current!==record||!data||!(row===record||data.history.some(event=>event.before===row||event.after===row))||!memberVisible(m.source.kind,m.source.id))return;const currentHost=live.current.host;currentHost.navigate(resolveCorePageLocation(currentHost.pages,memberLocation(m.source.kind,m.source.id)));}}>{t("查看原成员")}</Button>}]}/>;
  if(!canRead())return <CorePage title={t("固定组合")}><Alert type="info" title={t("固定组合读取受限")}/></CorePage>;
  return <CorePage title={t(compositionId?"固定组合详情":"固定组合")} summary={timeZone}><RecordDetailStack>
    <Alert type="info" showIcon title={t("固定组合登记实际成员及经营区间")} description={t("重组保留旧成员来源。组合不改变可租库存或订单，不确认成本；后续归集须在组合与成员之间选择一个层级。")}/>
    {(operation.blocked||operation.unavailable)&&<Alert type="error" title={t("当前浏览器无法可靠保存固定组合原操作")}/>}
    {operation.pending&&<Alert type="warning" title={t("请先核对固定组合原操作")} action={<ActionButton label={t("核对原操作")} onAction={async()=>{const result=await recovery.recover();assertRead();if(result.status==="committed"){setEditor(undefined);navigate(result.id);}else if(result.status==="rejected")message.warning(t(result.message));}}/>}/>}
    <ActionButton label={t("刷新")} pending={list.isFetching||detail.isFetching} onAction={refresh}/>
    {!compositionId?<QueryState loading={list.isLoading} error={list.error} onRetry={refresh}>{rows&&<>
      {canWrite()&&<Button disabled={blocked||list.isFetching} onClick={()=>open("register")}>{t("登记固定组合")}</Button>}
      <Table<FixedComposition> rowKey="id" dataSource={rows.rows} pagination={false} scroll={{x:600}} columns={[{title:t("组合名称"),dataIndex:"label"},{title:t("状态"),render:(_v,row)=>t(row.status==="active"?"有效组合":"已结束组合")},
        {title:t("本次成员生效时间"),render:(_v,row)=>format(row.effectiveFrom)},{title:t("操作"),render:(_v,row)=><Button disabled={list.isFetching} onClick={()=>{assertRead();if(rowsRef.current===rows&&rows.rows.includes(row))navigate(row.id);}}>{t("查看详情")}</Button>}]}/>
      <Button disabled={pages.length<2||list.isFetching} onClick={()=>{assertRead();setPages(p=>p.slice(0,-1));}}>{t("上一页")}</Button>
      <Button disabled={!rows.nextAfter||list.isFetching} onClick={()=>{assertRead();if(rowsRef.current===rows&&rows.nextAfter)setPages(p=>[...p,rows.nextAfter!]);}}>{t("下一页")}</Button>
    </>}</QueryState>:<QueryState loading={detail.isLoading} error={detail.error} onRetry={refresh}>{record&&data&&<>{facts(record)}
      <ListSection title={t("当前冻结成员")}>{memberTable(record)}</ListSection>
      {canWrite()&&record.status==="active"&&<><Button disabled={blocked||detail.isFetching||record.revision>=199} onClick={()=>open("revise")}>{t("重组成员")}</Button><Button disabled={blocked||detail.isFetching} onClick={()=>open("close")}>{t("结束组合")}</Button></>}
      <ListSection title={t("原成员区间履历")}><Table rowKey={row=>row.after.revision} dataSource={data.history} pagination={{pageSize:10}} scroll={{x:640}}
        columns={[{title:t("修订"),render:(_v,row)=>row.after.revision},{title:t("动作"),render:(_v,row)=>t(row.action==="register"?"登记固定组合":row.action==="revise"?"重组成员":"结束组合")},{title:t("办理原因"),dataIndex:"reason"},
          {title:t("原操作号"),dataIndex:"operationId"},{title:t("实际登记时间"),render:(_v,row)=>format(row.after.recordedAt)}]}
        expandable={{expandedRowRender:row=><>{row.before&&<ListSection title={t("变更前成员")}>{facts(row.before,row.after.recordedAt)}{memberTable(row.before)}</ListSection>}<ListSection title={t("变更后成员")}>{facts(row.after,data.history[data.history.indexOf(row)+1]?.after.recordedAt)}{memberTable(row.after)}</ListSection></>}}/></ListSection>
    </>}</QueryState>}
  </RecordDetailStack>
  <Drawer open={Boolean(editor)} onClose={()=>edit.dismiss(()=>{preparation.current++;setEditor(undefined);})} title={t(editor?.action==="register"?"登记固定组合":editor?.action==="revise"?"重组成员":"结束组合")}
    footer={<SaveButton label={t("确认提交")} form={boundForm} pending={edit.busy} disabled={!editor||!canWrite()||blocked||preparing||detail.isFetching||list.isFetching} onSave={edit.submit}/>}>
    <Form form={form} layout="vertical" {...edit.formProps} onValuesChange={(changed,values)=>{edit.formProps.onValuesChange?.(changed,values);if("members" in changed){preparation.current++;setPrepared(undefined);}}} disabled={edit.busy||blocked||preparing||!canWrite()||detail.isFetching||list.isFetching}>
      {editor?.action!=="close"&&<><Form.Item name="label" label={t("组合名称")} rules={[{required:true,whitespace:true,max:200}]}><Input maxLength={200}/></Form.Item>
        <Form.List name="members">{(fields,{add,remove})=><>{fields.map(field=><ListSection key={field.key} title={`${t("组合成员")} ${field.name+1}`}>
          <Form.Item name={[field.name,"kind"]} label={t("成员类型")} rules={[{required:true}]}><Select options={[{value:"asset",label:t("单件资产")},{value:"lot",label:t("经营批次")}]}/></Form.Item>
          <Form.Item name={[field.name,"id"]} label={t("原成员标识")} rules={[{required:true,whitespace:true,max:191}]}><Input maxLength={191}/></Form.Item>
          <Form.Item name={[field.name,"quantity"]} label={t("登记数量")} rules={[{required:true}]}><InputNumber min={1} max={10000000} precision={0}/></Form.Item>
          <Button disabled={fields.length<=1} onClick={()=>{remove(field.name);preparation.current++;setPrepared(undefined);}}>{t("移除成员")}</Button>
        </ListSection>)}<Button disabled={fields.length>=30} onClick={()=>{add({kind:"asset",id:"",quantity:1});preparation.current++;setPrepared(undefined);}}>{t("增加成员")}</Button></>}</Form.List>
        <ActionButton label={t("读取并核对全部成员")} pending={preparing} disabled={edit.busy||blocked} onAction={prepare}/>
        {prepared&&<Table rowKey={row=>`${row.kind}:${row.id}`} dataSource={prepared.sources} pagination={false} scroll={{x:480}} columns={[{title:t("原成员"),dataIndex:"label"},{title:t("原修订"),dataIndex:"revision"},{title:t("来源数量上限"),dataIndex:"quantity"},{title:t("登记地点"),dataIndex:"locationId"}]}/>}
        {editor?.action==="register"&&<Form.Item name="effectiveFrom" label={`${t("经营生效时间")} (${editor.timeZone})`} {...businessDateBinding(editor.timeZone)} rules={[{required:true},{validator:async(_r,value)=>{if(!businessInstantValid(value))throw new Error(t("请填写明确时区的已发生时间"));}}]}><DatePicker needConfirm showTime={{format:"HH:mm"}} format="YYYY-MM-DD HH:mm" showNow={false}/></Form.Item>}
        <Form.Item name="evidenceReference" label={t("实际成员核对依据")} rules={[{required:true,whitespace:true,max:1000}]}><Input.TextArea rows={3} maxLength={1000}/></Form.Item></>}
      <Form.Item name="reason" label={t("办理原因")} rules={[{required:true,whitespace:true,max:500}]}><Input.TextArea rows={2} maxLength={500}/></Form.Item>
      <Form.Item name="confirmed" valuePropName="checked" rules={[{validator:async(_r,value)=>{if(value!==true)throw new Error(t("请确认组合成员及办理依据"));}}]}><Checkbox>{t("确认依据实际成员办理；重组或结束不代表库存释放、成本确认或订单取消。")}</Checkbox></Form.Item>
    </Form>
  </Drawer></CorePage>;
}
