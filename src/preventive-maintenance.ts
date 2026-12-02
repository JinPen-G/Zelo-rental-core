/** 预防养护的对象、周期与来源合同。历史检查事实按原修订采用，不从库存或设置推导实际完成。 */
import { z } from "zod";
import { assetProfileId } from "./asset-operating-profile";

export const PM_VIEW = "rental-core:preventive-maintenance:view";
export const PM_MANAGE = "rental-core:preventive-maintenance:manage";
export const PM_READ_CODES = [PM_VIEW, PM_MANAGE] as const;

const instant = z.string().datetime({ offset: true });
const text = (max: number) => z.string().trim().min(1).max(max);
const revision = z.number().int().positive().max(2_000_000_000);
const quantity = z.number().int().positive().max(10_000_000);
const units = text(191);
const measuredValue = z.number().finite().min(0).max(Number.MAX_SAFE_INTEGER);
const id = assetProfileId;
const stockTarget = { id, quantity, unit: units };
export const MaintenanceSubjectSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("category"), id }).strict(),
  z.object({ kind: z.literal("model"), id, locationId: id }).strict(),
  z.object({ kind: z.literal("asset"), ...stockTarget, quantity: z.literal(1) }).strict(),
  z.object({ kind: z.literal("lot"), ...stockTarget }).strict()
]);
export type MaintenanceSubject = z.infer<typeof MaintenanceSubjectSchema>;

const calendarConditions = z.object({
  kind: z.literal("calendar"), unit: z.enum(["day", "month"]),
  interval: z.number().int().positive().max(36500), advanceDays: z.number().int().min(0).max(36500)
}).strict();
const rentalConditions = z.object({
  kind: z.literal("completed_rentals"), unit: z.literal("次"),
  interval: quantity, advance: z.number().int().min(0).max(10_000_000)
}).strict();
const meterConditions = z.object({
  kind: z.literal("meter"), fieldCode: id, unit: units,
  scale: z.number().int().min(0).max(6), interval: measuredValue.positive(), advance: measuredValue,
  maxAgeDays: z.number().int().positive().max(36500)
}).strict();
export const MaintenanceTriggerSchema = z.discriminatedUnion("kind", [calendarConditions, rentalConditions, meterConditions])
  .superRefine((value, context) => {
    if (value.kind === "calendar") {
      if (value.unit === "day" && value.advanceDays > value.interval)
        context.addIssue({ code: "custom", message: "提前天数不得超过按天周期" });
      return;
    }
    if (value.advance > value.interval || (value.kind === "meter"
      && [value.interval, value.advance].some(amount => maintenanceReadingTicks(amount, value.scale) === null)))
      context.addIssue({ code: "custom", message: "提前量不得超过周期，读数须符合声明精度" });
  });
export type MaintenanceTrigger = z.infer<typeof MaintenanceTriggerSchema>;

export const MaintenanceProjectSchema = z.object({
  id, name: text(200), inspectionItemCode: id.nullable(), acceptanceStandard: text(2000),
  requiredQualifications: z.array(text(200)).max(20), estimatedMinutes: z.number().int().positive().max(525600).nullable(),
  materialNotes: text(2000).nullable(), requiredEvidence: z.array(text(200)).max(20),
  mandatory: z.boolean(), triggers: z.array(MaintenanceTriggerSchema).min(1).max(12)
}).strict().refine(project => new Set(project.triggers.map(trigger =>
  trigger.kind === "meter" ? `meter/${trigger.fieldCode}` : trigger.kind === "calendar" ? `calendar/${trigger.unit}` : trigger.kind
)).size === project.triggers.length, "同项目触发条件重复");

export const MaintenancePlanDraftSchema = z.object({
  name: text(200), subject: MaintenanceSubjectSchema,
  responsibility: z.discriminatedUnion("kind", [z.object({ kind: z.literal("manual") }).strict(),
    z.object({ kind: z.literal("assignee"), userId: id }).strict()]),
  projects: z.array(MaintenanceProjectSchema).min(1).max(30)
}).strict().refine(plan => new Set(plan.projects.map(project => project.id)).size === plan.projects.length, "项目标识重复");
export type MaintenancePlanDraft = z.infer<typeof MaintenancePlanDraftSchema>;
export type MaintenanceProject = z.infer<typeof MaintenanceProjectSchema>;

export const MaintenanceSourceRefSchema = z.object({ id, revision, recordedAt: instant }).strict();
export const MaintenanceTrustedReadingSchema = z.object({
  assetId: id, fieldCode: id, unit: units, value: measuredValue,
  capturedAt: instant, receivedAt: instant,
  source: MaintenanceSourceRefSchema.extend({ kind: z.literal("inspection"), orderId: id,
    templateId: id, templateVersion: text(191), correctionId: id.nullable() })
}).strict();
export type MaintenanceTrustedReading = z.infer<typeof MaintenanceTrustedReadingSchema>;
export const MaintenanceBaselineSchema = z.object({
  cycleNumber: revision, effectiveAt: instant, quantity, unit: units,
  source: MaintenanceSourceRefSchema.extend({ kind: z.enum(["initial_inspection", "work_order_acceptance"]) }),
  readings: z.array(MaintenanceTrustedReadingSchema).max(12)
}).strict();
export type MaintenanceBaseline = z.infer<typeof MaintenanceBaselineSchema>;
export interface MaintenanceCycle {
  planId: string;
  planRevision: number;
  projectId: string;
  subject: Extract<MaintenanceSubject, { kind: "asset" | "lot" }>;
  baseline: MaintenanceBaseline;
}

export const PM_LEGACY_FIELDS = {
  maintenance: ["thresholdMileage", "thresholdMonths", "advanceKm", "advanceDays"],
  cleaning: ["thresholdCount", "thresholdDays", "advanceCount", "advanceDays"]
} as const;
export type MaintenanceLegacyKind = keyof typeof PM_LEGACY_FIELDS;
type LegacyField = typeof PM_LEGACY_FIELDS[MaintenanceLegacyKind][number];
export interface MaintenanceLegacySetting {
  kind: MaintenanceLegacyKind;
  status: "recorded" | "needs_review" | "missing";
  values: Partial<Record<LegacyField, number>>;
  missingFields: LegacyField[];
  invalidFields: LegacyField[];
  source: z.infer<typeof MaintenanceSourceRefSchema> | null;
}
export interface MaintenanceTargetPreview {
  kind: MaintenanceSubject["kind"];
  id: string;
  itemGroupId: string | null;
  locationId: string | null;
  quantity: number | null;
  unit: string | null;
  sourceRevision: number | null;
  status: "available" | "basis_insufficient";
}
export type MaintenanceReadingPreview =
  | { status: "recorded"; reading: MaintenanceTrustedReading }
  | { status: "basis_insufficient"; reason: "missing_reading" | "ambiguous_asset" | "missing_template" | "unverified_correction" | "stale_reading" | "missing_request" };
export interface MaintenanceBasisView {
  workspaceId: string;
  categoryCode: string;
  legacySettings: MaintenanceLegacySetting[];
  target: MaintenanceTargetPreview | null;
  reading: MaintenanceReadingPreview;
}

export const MaintenanceBasisQuerySchema = z.object({
  subjectKind: z.enum(["category", "model", "asset", "lot"]).optional(),
  subjectId: id.optional(), locationId: id.optional(), unit: units.optional(),
  quantity: z.string().regex(/^[1-9]\d{0,7}$/u).transform(Number).pipe(quantity).optional(),
  inspectionId: id.optional(), fieldCode: id.optional(),
  maxAgeDays: z.string().regex(/^[1-9]\d{0,4}$/u).transform(Number).pipe(z.number().max(36500)).optional()
}).strict().superRefine((value, context) => {
  const fields = (value.subjectId !== undefined && value.subjectKind !== undefined) || !value.subjectId && !value.subjectKind;
  const stock = value.subjectKind === "asset" || value.subjectKind === "lot";
  const inspection = Boolean(value.inspectionId || value.fieldCode || value.maxAgeDays);
  if (!fields || (value.subjectKind === "model") !== Boolean(value.locationId)
    || stock !== Boolean(value.quantity !== undefined && value.unit)
    || (!stock && (value.quantity !== undefined || value.unit !== undefined))
    || inspection && !(value.subjectKind === "asset" && value.inspectionId && value.fieldCode)
    || value.subjectKind === "asset" && value.quantity !== 1)
    context.addIssue({ code: "custom", message: "养护对象、数量单位或原读数引用不完整" });
});
export type MaintenanceBasisQuery = z.infer<typeof MaintenanceBasisQuerySchema>;

export function maintenanceReadingTicks(value: number, scale: number): number | null {
  if (!Number.isFinite(value) || value < 0 || !Number.isInteger(scale) || scale < 0 || scale > 6) return null;
  const ticks = Math.round(value * 10 ** scale);
  return Number.isSafeInteger(ticks) && ticks / 10 ** scale === value ? ticks : null;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export function mapMaintenanceLegacySettings(fleet: unknown, source: MaintenanceLegacySetting["source"]): MaintenanceLegacySetting[] {
  const root = record(fleet);
  return (Object.keys(PM_LEGACY_FIELDS) as MaintenanceLegacyKind[]).map(kind => {
    const block = record(root?.[kind]), values: MaintenanceLegacySetting["values"] = {};
    const missingFields: LegacyField[] = [], invalidFields: LegacyField[] = [];
    for (const field of PM_LEGACY_FIELDS[kind]) {
      const value = block?.[field];
      if (value === undefined || value === null) missingFields.push(field);
      else if (typeof value !== "number" || !Number.isFinite(value) || value < 0) invalidFields.push(field);
      else {
        values[field] = value;
        if (field.startsWith("threshold") && value === 0
          || /(?:Months|Days|Count)$/u.test(field) && !Number.isSafeInteger(value)) invalidFields.push(field);
      }
    }
    if (kind === "maintenance" && values.advanceKm !== undefined && values.thresholdMileage !== undefined
      && values.advanceKm > values.thresholdMileage) invalidFields.push("advanceKm");
    if (kind === "cleaning") {
      if (values.advanceCount !== undefined && values.thresholdCount !== undefined && values.advanceCount > values.thresholdCount
        && !invalidFields.includes("advanceCount")) invalidFields.push("advanceCount");
      if (values.advanceDays !== undefined && values.thresholdDays !== undefined && values.advanceDays > values.thresholdDays
        && !invalidFields.includes("advanceDays")) invalidFields.push("advanceDays");
    }
    const status = !block ? "missing" : !source || missingFields.length || invalidFields.length ? "needs_review" : "recorded";
    return { kind, status, source, values, missingFields, invalidFields };
  });
}

export function projectMaintenanceInspectionReading(input: {
  anchorAssetId: string; boundAssetIds: readonly string[]; fieldCode: string; snapshotFields: unknown; results: unknown;
  source: Omit<MaintenanceTrustedReading["source"], "correctionId" | "kind">;
  capturedAt: string; now: Date; maxAgeDays?: number;
}): MaintenanceReadingPreview {
  const insufficient = (reason: Extract<MaintenanceReadingPreview, { status: "basis_insufficient" }>["reason"]): MaintenanceReadingPreview =>
    ({ status: "basis_insufficient", reason });
  if (input.boundAssetIds.length !== 1 || input.boundAssetIds[0] !== input.anchorAssetId) return insufficient("ambiguous_asset");
  const fields = Array.isArray(input.snapshotFields) ? input.snapshotFields.filter(value => record(value)?.code === input.fieldCode) : [];
  const field = record(fields[0]);
  if (fields.length !== 1 || field?.usageMetric !== true || field.type !== "number" || !units.safeParse(field.unit).success)
    return insufficient("missing_template");
  const results = record(input.results);
  const meta = record(results?.__r1InspectionMeta);
  const readings = Array.isArray(meta?.usageReadings) ? meta.usageReadings.filter(value => record(value)?.fieldCode === input.fieldCode) : [];
  const reading = record(readings[0]), raw = results?.[input.fieldCode];
  if (readings.length !== 1 || !measuredValue.safeParse(raw).success || !measuredValue.safeParse(reading?.current).success)
    return insufficient("missing_reading");
  if (input.maxAgeDays !== undefined && input.now.valueOf() - Date.parse(input.capturedAt) > input.maxAgeDays * 86_400_000)
    return insufficient("stale_reading");
  if (Date.parse(input.capturedAt) > input.now.valueOf() || Date.parse(input.source.recordedAt) < Date.parse(input.capturedAt))
    return insufficient("missing_reading");

  // 原修正接口中的附件引用不代表养护基线已联合复核。
  if (raw !== reading?.current || meta?.usageCorrections !== undefined && !Array.isArray(meta.usageCorrections)
    || Array.isArray(meta?.usageCorrections) && meta.usageCorrections.some(value => record(value)?.fieldCode === input.fieldCode))
    return insufficient("unverified_correction");
  const projected = MaintenanceTrustedReadingSchema.safeParse({
    assetId: input.anchorAssetId, fieldCode: input.fieldCode, unit: field!.unit, value: raw, capturedAt: input.capturedAt,
    receivedAt: input.capturedAt, source: { ...input.source, kind: "inspection", correctionId: null }
  });
  return projected.success ? { status: "recorded", reading: projected.data } : insufficient("missing_reading");
}
