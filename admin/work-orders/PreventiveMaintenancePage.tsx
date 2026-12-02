import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CorePage, QueryState, useCoreForm, useCorePageHost } from "@rental-os/platform-admin/core";
import { useLocale } from "@rental-os/platform-admin/locale";
import { Alert, Form, Input, ListSection, RecordFacts, SaveButton, Select } from "@rental-os/platform-admin/ui";
import type { MaintenanceBasisView, MaintenanceSubject } from "@rental-os/rental-core";
import type { RentalWorkOrderPageContext } from "./page-context";
import { RENTAL_WORK_ORDER_PAGES } from "./pages";

type Fields = { subjectKind: MaintenanceSubject["kind"]; subjectId?: string; locationId?: string; unit?: string;
  quantity?: string; inspectionId?: string; fieldCode?: string; maxAgeDays?: string };
const legacyLabels = {
  thresholdMileage: "周期里程（公里）", thresholdMonths: "周期月数", advanceKm: "提前里程（公里）", advanceDays: "提前天数",
  thresholdCount: "周期次数", thresholdDays: "周期天数", advanceCount: "提前次数"
} as const;
const readingLabels = {
  missing_request: "尚未选定原检查读数", missing_reading: "原检查缺少可用读数", ambiguous_asset: "原检查无法唯一关联该资产",
  missing_template: "缺少有效的冻结检查模板", unverified_correction: "读数更正依据待核对", stale_reading: "原读数已超过查验时限"
} as const;

export function PreventiveMaintenancePage(context: RentalWorkOrderPageContext) {
  return <Basis key={context.scopeKey} context={context} />;
}

function Basis({ context }: { context: RentalWorkOrderPageContext }) {
  const { t } = useLocale(), host = useCorePageHost(), [form] = Form.useForm<Fields>();
  const kind = Form.useWatch("subjectKind", form);
  const [verified, setVerified] = useState<MaintenanceBasisView>();
  const definition = RENTAL_WORK_ORDER_PAGES.preventiveMaintenance;
  const current = () => Boolean(context.scopeKey && context.currentScopeKey() === context.scopeKey
    && host.canAccess("rental", definition.permissions));
  const assertCurrent = () => { if (!current()) throw new DOMException(t("当前操作不可用"), "AbortError"); };
  const basis = useQuery({ queryKey: ["rental-core", "preventive-maintenance-basis", context.scopeKey],
    enabled: current(), retry: false, refetchOnMount: "always",
    queryFn: async ({ signal }) => {
      assertCurrent();
      const result = await context.api.preventiveMaintenanceBasis({}, { signal });
      assertCurrent();
      return result;
    } });
  const data = current() && !basis.isFetching && !basis.isError ? basis.data : undefined;
  const editor = useCoreForm({ form, disabled: !data, async onSave(values) {
    assertCurrent();
    setVerified(undefined);
    const params = { subjectKind: values.subjectKind,
      subjectId: values.subjectKind === "category" ? data?.categoryCode : values.subjectId,
      locationId: values.subjectKind === "model" ? values.locationId : undefined,
      quantity: values.subjectKind === "asset" ? "1" : values.subjectKind === "lot" ? values.quantity : undefined,
      unit: values.subjectKind === "asset" || values.subjectKind === "lot" ? values.unit : undefined,
      inspectionId: values.subjectKind === "asset" ? values.inspectionId : undefined,
      fieldCode: values.subjectKind === "asset" ? values.fieldCode : undefined,
      maxAgeDays: values.subjectKind === "asset" ? values.maxAgeDays : undefined };
    const response = await context.api.preventiveMaintenanceBasis(params);
    assertCurrent();
    if (!response.target || response.target.kind !== params.subjectKind || response.target.id !== params.subjectId
      || response.workspaceId !== data?.workspaceId) throw new Error(t("核对结果与当前养护对象不一致"));
    setVerified(response);
  } });
  const required = [{ required: true }];
  const legacyStatus = { recorded: "已有记录", needs_review: "待人工核对", missing: "原参数缺失" } as const;
  return <CorePage title={t("预防养护")}>
    <QueryState loading={basis.isLoading || basis.isFetching} error={basis.error} onRetry={() => basis.refetch({ throwOnError: true })}>
      {data && <>
        <ListSection title={t("原养护设置")}>
          {data.legacySettings.map(setting => <RecordFacts key={setting.kind} items={[
            { key: setting.kind, label: t(setting.kind === "maintenance" ? "车辆养护" : "清洁周转"), value: t(legacyStatus[setting.status]) },
            ...Object.entries(setting.values).map(([field, value]) => ({
              key: field, label: t(legacyLabels[field as keyof typeof legacyLabels]),
              value: setting.invalidFields.includes(field as keyof typeof legacyLabels) ? `${value} · ${t("待人工核对")}` : String(value)
            })),
            ...setting.missingFields.map(field => ({ key: field, label: t(legacyLabels[field]), value: t("缺失") })),
            ...setting.invalidFields.filter(field => !(field in setting.values)).map(field => ({ key: field, label: t(legacyLabels[field]), value: t("待人工核对") })),
            { key: "source", label: t("原设置来源"), value: setting.source
              ? `${setting.source.id} · ${t("修订")} ${setting.source.revision} · ${setting.source.recordedAt}`
              : t("无已保存来源") }
          ]} />)}
        </ListSection>
        <ListSection title={t("养护对象核对")}>
          <Form form={form} layout="vertical" disabled={editor.busy} initialValues={{ subjectKind: "asset" }} {...editor.formProps}
            onValuesChange={(changed, values) => { setVerified(undefined); editor.formProps.onValuesChange?.(changed, values); }}>
            <Form.Item name="subjectKind" label={t("适用对象")} rules={required}>
              <Select options={[
                { value: "category", label: t("当前经营品类") }, { value: "model", label: t("型号") },
                { value: "asset", label: t("单件资产") }, { value: "lot", label: t("经营批次") }
              ]} />
            </Form.Item>
            {kind !== "category" && <Form.Item name="subjectId" label={t("原对象标识")} rules={required}><Input /></Form.Item>}
            {kind === "model" && <Form.Item name="locationId" label={t("原地点标识")} rules={required}><Input /></Form.Item>}
            {kind === "lot" && <Form.Item name="quantity" label={t("养护数量")} rules={required}><Input inputMode="numeric" /></Form.Item>}
            {(kind === "asset" || kind === "lot") && <Form.Item name="unit" label={t("原计量单位")} rules={required}><Input /></Form.Item>}
            {kind === "asset" && <>
              <Form.Item name="inspectionId" label={t("原检查标识")}><Input /></Form.Item>
              <Form.Item name="fieldCode" label={t("读数字段编码")}><Input /></Form.Item>
              <Form.Item name="maxAgeDays" label={t("读数最长有效天数")}><Input inputMode="numeric" /></Form.Item>
            </>}
            <SaveButton form={form} onSave={editor.submit} disabled={false} pending={editor.busy} label="核对来源" pendingLabel={t("核对中")} successLabel={t("已核对")} />
          </Form>
          {editor.error instanceof Error && <Alert type="error" title={editor.error.message} />}
        </ListSection>
        {verified?.target && <ListSection title={t("核对结果")}>
          <RecordFacts items={[
            { key: "id", label: t("原对象标识"), value: verified.target.id },
            ...(verified.target.quantity !== null ? [{ key: "quantity", label: t("原对象数量"), value: `${verified.target.quantity} ${verified.target.unit}` }] : []),
            ...(verified.target.sourceRevision ? [{ key: "revision", label: t("原对象修订"), value: String(verified.target.sourceRevision) }] : [])
          ]} />
          {verified.reading.status === "recorded" ? <RecordFacts items={[
            { key: "reading", label: t("原检查读数"), value: `${verified.reading.reading.value} ${verified.reading.reading.unit}` },
            { key: "source", label: t("读取来源"), value: `${verified.reading.reading.source.id} · ${t("修订")} ${verified.reading.reading.source.revision}` },
            { key: "capturedAt", label: t("原检查记录时间"), value: verified.reading.reading.capturedAt }
          ]} /> : <Alert type="info" title={t("养护依据不足")} description={t(readingLabels[verified.reading.reason])} />}
        </ListSection>}
      </>}
    </QueryState>
  </CorePage>;
}
