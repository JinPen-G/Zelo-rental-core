// 公共UI入口尚无数字输入；沿原商品/营销表单显式使用AntD兼容字段。
import { InputNumber } from "antd";
/** 多行取得资料编辑，使用原Form域和营业时点；金额未知保留null，确认由外层原命令办理。 */
import { DatePicker, Form, Input, Select, Button, ListSection } from "@rental-os/platform-admin/ui";
import { useLocale } from "@rental-os/platform-admin/locale";
import { RENTAL_CURRENCY_CODES, type AcquisitionOptions, type AssetAcquisition, type AcquisitionEvidenceFile } from "@rental-os/rental-core";
import { businessDateBinding, businessInstantValid } from "../business-date";
export const acquisitionSources = { purchased: "自购", entrusted: "托管", leased: "租入", other: "其他来源" };
export const newAcquisitionLine = () => ({ id: crypto.randomUUID(), quantity: 1, amount: null, taxAmount: null, freightAmount: null, installationAmount: null, note: null });
export function AcquisitionFields({ options, original, evidence, evidenceUnavailable }: {
  options: AcquisitionOptions; original?: AssetAcquisition; evidence?: AcquisitionEvidenceFile[]; evidenceUnavailable?: boolean;
}) {
  const { t } = useLocale(), form = Form.useFormInstance();
  const lines = Form.useWatch(["fields", "lines"], form);
  const choice = (rows: Array<{ id: string; name: string }>) => rows.map(row => ({ value: row.id, label: row.name }));
  return <>
    <Form.Item name={["fields", "supplierName"]} label={t("来源方名称")} rules={[{ required: true, whitespace: true, max: 200 }]}><Input maxLength={200} /></Form.Item>
    <Form.Item name={["fields", "sourceReference"]} label={t("来源凭证编号")} rules={[{ required: true, whitespace: true, max: 200 }]}><Input maxLength={200} /></Form.Item>
    <Form.Item name={["fields", "source"]} label={t("资产来源")} rules={[{ required: true }]}><Select options={Object.entries(acquisitionSources).map(([value, label]) => ({ value, label: t(label) }))} /></Form.Item>
    <Form.Item name={["fields", "currency"]} label={t("币种")} rules={[{ required: true }]}><Select disabled={Boolean(original?.links.length)} options={RENTAL_CURRENCY_CODES.map(value => ({ value, label: value }))} /></Form.Item>
    <Form.Item name={["fields", "occurredAt"]} label={`${t("取得发生时间")} (${options.timeZone})`}
      {...businessDateBinding(options.timeZone, original?.fields.occurredAt ?? undefined)} rules={[{ validator: async (_rule, value) => {
        if (value && (!businessInstantValid(value) || Date.parse(value) > Date.now())) throw new Error(t("请填写已发生且无夏令时歧义的时间")); } }]}>
      <DatePicker needConfirm showTime={{ format: "HH:mm" }} format="YYYY-MM-DD HH:mm" showNow={false} /></Form.Item>
    <Form.Item name={["fields", "evidenceReference"]} label={t("核对依据")} extra={t("记录可核对的原凭证或线下材料编号；此处不上传文件，也不确认付款。")}
      rules={[{ max: 1000 }]}><Input.TextArea rows={2} maxLength={1000} /></Form.Item>
    {original ? <Form.Item name={["fields", "evidenceFileIds"]} label={t("选入本次凭证的附件")}
      extra={t("只可选择本凭证已完成附件；保存或更正时登记，确认后原修订保留。未选择不会删除文件。")}
      rules={[{ type: "array", max: 30 }]}>
      <Select mode="multiple" allowClear disabled={evidenceUnavailable || !evidence} options={[
        ...(evidence ?? []).map(file => ({ value: file.id, label: file.fileName })),
        ...(original.fields.evidenceFileIds ?? []).filter(id => !evidence?.some(file => file.id === id)).map(id => ({ value: id, label: `${t("附件缺失或不可读取")} · ${id}`, disabled: true }))
      ]} />
    </Form.Item> : <p>{t("先保存草稿，再从详情上传并选择凭证附件。")}</p>}
    {original && evidenceUnavailable && <p role="status">{t("附件列表尚不可用，保留原引用；请关闭编辑并刷新核对。")}</p>}
    <Form.Item name={["fields", "note"]} label={t("说明")} rules={[{ max: 1000 }]}><Input.TextArea rows={2} maxLength={1000} /></Form.Item>
    <p className="muted">{t("各行金额为含运装费用的总额；税额是其中税额。未知金额留空，提交核对前补齐总额。")}</p>
    <Form.List name={["fields", "lines"]}>{(rows, { add, remove }) => <>
      {rows.map((field, index) => {
        const originalLine = original?.fields.lines.find(line => line.id === lines?.[field.name]?.id);
        const linked = Boolean(originalLine && original?.links.some(link => link.lineId === originalLine.id));
        const currentUnit = options.groups.find(group => group.id === lines?.[field.name]?.itemGroupId)?.unit;
        return <ListSection key={field.key} title={`${t("凭证行")} ${index + 1}`} extra={<Button disabled={rows.length <= 1 || linked} onClick={() => remove(field.name)}>{t("移除此行")}</Button>}>
          <Form.Item name={[field.name, "id"]} hidden><Input /></Form.Item>
          <Form.Item name={[field.name, "itemGroupId"]} label={t("型号")} rules={[{ required: true }]}><Select showSearch optionFilterProp="label" disabled={linked} options={choice(options.groups)}
            onChange={(id: string) => form.setFieldValue(["fields", "lines", field.name, "unit"], options.groups.find(group => group.id === id)?.unit)} /></Form.Item>
          <Form.Item name={[field.name, "unit"]} label={t("计量单位")} rules={[{ required: true, whitespace: true }]}
            extra={t("单位随本次凭证登记保存，不折算数量；原接收未记录历史单位时不据此补造。")}>
            <Input readOnly />
          </Form.Item>
          {(!lines?.[field.name]?.unit || !linked && lines[field.name].unit !== currentUnit) && <Button disabled={!currentUnit}
            onClick={() => form.setFieldValue(["fields", "lines", field.name, "unit"], currentUnit)}>{t("核对当前型号单位")}</Button>}
          <Form.Item name={[field.name, "locationId"]} label={t("接收地点")} rules={[{ required: true }]}><Select showSearch optionFilterProp="label" disabled={linked} options={choice(options.locations)} /></Form.Item>
          <Form.Item name={[field.name, "quantity"]} label={t("凭证数量")} rules={[{ required: true }]}><InputNumber min={1} max={10_000_000} precision={0} /></Form.Item>
          {([["amount", "含费用总额"], ["taxAmount", "其中税额"], ["freightAmount", "其中运费"], ["installationAmount", "其中安装费"]] as const).map(([name, label]) =>
            <Form.Item key={name} name={[field.name, name]} label={t(label)}><InputNumber min={0} max={1_000_000_000} precision={2} /></Form.Item>)}
          <Form.Item name={[field.name, "note"]} label={t("行说明")} rules={[{ max: 500 }]}><Input.TextArea rows={2} maxLength={500} /></Form.Item>
        </ListSection>;
      })}
      <Button disabled={rows.length >= 30} onClick={() => add(newAcquisitionLine())}>{t("添加凭证行")}</Button>
    </>}</Form.List>
  </>;
}
