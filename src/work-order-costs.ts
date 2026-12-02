import { z } from "zod";
import { acquisitionMoney } from "./asset-acquisitions";
import { assetProfileId, ASSET_PROFILE_OPERATION_PATTERN } from "./asset-operating-profile";
import { RENTAL_CURRENCY_CODES, RENTAL_WORK_ORDER_TYPES } from "./contracts";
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

export const WorkCostFields = z.object({
  currency: z.string().refine(code => RENTAL_CURRENCY_CODES.some(value => value === code)),
  lines: z.array(WorkCostSourceLine).min(1).max(30),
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
export const WorkCostRecord = z.object({
  id: assetProfileId, tenantId: assetProfileId, workspaceId: assetProfileId, revision,
  status: z.enum(["draft", "pending_review", "confirmed"]), source: WorkCostSource, fields: WorkCostFields,
  createdBy: assetProfileId, recordedBy: assetProfileId, recordedAt: instant
}).strict().refine(row => row.source.workOrderId === row.id);
export type WorkCostRecord = z.infer<typeof WorkCostRecord>;
export type WorkCostFields = z.infer<typeof WorkCostFields>;
export type WorkCostCommand = z.infer<typeof command> & { fields?: WorkCostFields };
export interface WorkCostEvent {
  action: ReceiptCostAction; operationId: string; reason: string; before: WorkCostRecord | null; after: WorkCostRecord;
}
export interface WorkCostView { record: WorkCostRecord | null; history: WorkCostEvent[]; historyTruncated: boolean }
