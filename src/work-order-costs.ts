import { z } from "zod";
import { acquisitionMoney } from "./asset-acquisitions";
import { assetProfileId, ASSET_PROFILE_OPERATION_PATTERN } from "./asset-operating-profile";
import { RENTAL_CURRENCY_CODES, RENTAL_WORK_ORDER_TYPES } from "./contracts";
import { splitCostCents } from "./operating-lot-costs";
import { sumMoney } from "./money";
import { ReceiptCostFields, type ReceiptCostAction } from "./receipt-costs";

const reference = z.string().trim().min(1).max(191);
const instant = z.string().datetime({ offset: true });
const revision = z.number().int().min(1).max(2_000_000_000);
export const WorkCostSourceLine = z.object({
  issuer: reference, document: reference, line: reference,
  amount: acquisitionMoney, includedTax: acquisitionMoney.nullable()
}).strict().refine(row => row.includedTax === null || row.includedTax <= row.amount, "其中税额不可超过原行金额");

export const workCostSourceKey = (row: z.infer<typeof WorkCostSourceLine>) =>
  JSON.stringify([row.issuer, row.document, row.line].map(value => value.normalize("NFKC").trim().toLowerCase()));

const target = z.object({
  workOrderId: assetProfileId, updatedAt: instant, assetId: assetProfileId, locationId: assetProfileId,
  minutes: z.number().int().positive().max(10_000_000).nullable()
}).strict();
export const WorkCostDistribution = z.object({
  method: z.enum(["asset_count_v1", "service_minutes_v1"]), targets: z.array(target).min(2).max(30)
}).strict().superRefine(({ method, targets }, ctx) => {
  if (new Set(targets.map(row => row.workOrderId)).size !== targets.length || new Set(targets.map(row => row.assetId)).size !== targets.length)
    ctx.addIssue({ code: "custom", message: "每件资产和原工单只能参与一次分摊" });
  if (targets.some(row => (row.minutes === null) !== (method === "asset_count_v1")))
    ctx.addIssue({ code: "custom", message: "按工时分摊须逐件填写实际服务分钟数" });
});
export type WorkCostDistribution = z.infer<typeof WorkCostDistribution>;
export const WorkCostFields = z.object({
  currency: z.string().refine(code => RENTAL_CURRENCY_CODES.some(value => value === code)),
  lines: z.array(WorkCostSourceLine).min(1).max(30),
  distribution: WorkCostDistribution.nullable().optional(),
  classification: ReceiptCostFields
}).strict().superRefine((fields, context) => {
  if (new Set(fields.lines.map(workCostSourceKey)).size !== fields.lines.length)
    context.addIssue({ code: "custom", path: ["lines"], message: "结算凭证行重复" });
  if (sumMoney(fields.lines.map(row => row.amount)) !== sumMoney(fields.classification.allocations.map(row => row.amount)))
    context.addIssue({ code: "custom", path: ["classification", "allocations"], message: "成本分类合计须等于原结算凭证行总额" });
});
export const WorkCostSource = z.object({
  workOrderId: assetProfileId, workNo: reference, type: z.enum(RENTAL_WORK_ORDER_TYPES),
  assetId: assetProfileId.nullable(), itemGroupId: assetProfileId, locationId: assetProfileId,
  quantity: z.number().int().positive(), reviewedAt: instant, reviewedBy: assetProfileId, updatedAt: instant
}).strict();
const command = z.object({
  operationId: z.string().regex(new RegExp(ASSET_PROFILE_OPERATION_PATTERN)), expectedRevision: revision.or(z.literal(0)),
  workOrderUpdatedAt: instant, reason: z.string().trim().min(1).max(500), confirmed: z.literal(true)
}).strict();
export const workCostCommandSchema = (action: ReceiptCostAction) =>
  action === "save" || action === "correct" ? command.extend({ fields: WorkCostFields }) : command;
const costShare = z.object({ assetId: assetProfileId, weight: z.number().int().positive(), amount: z.number().nonnegative(),
  capital: z.number().nonnegative(), expense: z.number().nonnegative() }).strict();
export function workCostShares(fields: WorkCostFields): z.infer<typeof costShare>[] | undefined {
  const distribution = fields.distribution;
  if (!distribution) return undefined;
  // Stable ID order makes cent remainders independent of form order or locale.
  const targets = [...distribution.targets].sort((a,b) => a.assetId < b.assetId ? -1 : a.assetId > b.assetId ? 1 : 0);
  const weights = targets.map(row => distribution.method === "asset_count_v1" ? 1 : row.minutes!);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const amounts = { capital: 0, expense: 0 };
  for (const row of fields.classification.allocations) amounts[row.classification] = Math.round(row.amount * 100);
  let offset = 0;
  return targets.map((row,index) => {
    const weight = weights[index], portion = splitCostCents(amounts, offset, weight, total);
    offset += weight;
    return { assetId: row.assetId, weight, amount: (portion.capital + portion.expense) / 100,
      capital: portion.capital / 100, expense: portion.expense / 100 };
  });
}
export const WorkCostRecord = z.object({
  id: assetProfileId, tenantId: assetProfileId, workspaceId: assetProfileId, revision,
  status: z.enum(["draft", "pending_review", "confirmed"]), shares: z.array(costShare).min(2).max(30).optional(), source: WorkCostSource, fields: WorkCostFields,
  createdBy: assetProfileId, recordedBy: assetProfileId, recordedAt: instant
}).strict().refine(row => {
  if (row.source.workOrderId !== row.id) return false;
  const distribution = row.fields.distribution;
  if (!distribution) return row.shares === undefined;
  if (!distribution.targets.some(target => target.workOrderId === row.id && target.assetId === row.source.assetId &&
    target.locationId === row.source.locationId && target.updatedAt === row.source.updatedAt)) return false;
  const expected = workCostShares(row.fields)!;
  return row.shares?.length === expected.length && row.shares.every((share, i) => {
    const original = expected[i];
    return share.assetId === original.assetId && share.weight === original.weight && share.amount === original.amount &&
      share.capital === original.capital && share.expense === original.expense;
  });
});
export type WorkCostRecord = z.infer<typeof WorkCostRecord>;
export type WorkCostFields = z.infer<typeof WorkCostFields>;
export type WorkCostCommand = z.infer<typeof command> & { fields?: WorkCostFields };
export interface WorkCostEvent {
  action: ReceiptCostAction; operationId: string; reason: string; before: WorkCostRecord | null; after: WorkCostRecord;
}
export interface WorkCostView { record: WorkCostRecord | null; history: WorkCostEvent[]; historyTruncated: boolean }
