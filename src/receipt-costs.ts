import { z } from "zod";
import { assetProfileId, ASSET_PROFILE_OPERATION_PATTERN } from "./asset-operating-profile";
import { sumMoney } from "./money";
import { acquisitionMoney } from "./asset-acquisitions";
import { RENTAL_CURRENCY_CODES } from "./contracts";

export const RECEIPT_COST_ACTIONS = ["save", "submit", "return_draft", "confirm", "correct"] as const;
export type ReceiptCostAction = typeof RECEIPT_COST_ACTIONS[number];
export const COST_MANAGE = "rental-core:asset:cost:manage";
export const COST_CONFIRM = "rental-core:asset:cost:confirm";
export const receiptCostWriteCode = (action: ReceiptCostAction) =>
  action === "save" || action === "submit" ? COST_MANAGE : COST_CONFIRM;

const note = (limit: number) => z.string().trim().min(1).max(limit);
const uuid = z.string().uuid();
const revision = z.number().int().positive().max(2_000_000_000);
const quantity = z.number().int().positive().max(10_000_000);
const instant = z.string().datetime({ offset: true });
const sourceRef = z.object({ acquisitionId: uuid, acquisitionRevision: revision, claimId: uuid }).strict();
const amountSplit = z.object({ classification: z.enum(["capital", "expense"]), amount: acquisitionMoney }).strict();
export const ReceiptCostFields = z.object({
  allocations: z.array(amountSplit).min(1).max(2), evidence: note(1000),
  serviceFrom: instant, serviceTo: instant
}).strict().superRefine((fields, ctx) => {
  if (new Set(fields.allocations.map(row => row.classification)).size !== fields.allocations.length)
    ctx.addIssue({ code: "custom", message: "成本分类重复" });
  if (Date.parse(fields.serviceFrom) > Date.parse(fields.serviceTo))
    ctx.addIssue({ code: "custom", message: "服务期间顺序无效" });
});
const command = z.object({ operationId: z.string().regex(new RegExp(ASSET_PROFILE_OPERATION_PATTERN)),
  expectedRevision: revision.or(z.literal(0)), source: sourceRef, reason: note(500), confirmed: z.literal(true) }).strict();
export function receiptCostCommandSchema(action: ReceiptCostAction) {
  return action === "save" || action === "correct" ? command.extend({ fields: ReceiptCostFields }) : command;
}
export const ReceiptCostSource = sourceRef.extend({
  lineId: uuid, receiptId: assetProfileId, receiptType: z.enum(["asset_onboarding", "stock_receive"]),
  assetId: assetProfileId.nullable(), groupId: assetProfileId, locationId: assetProfileId, unit: note(191),
  quantity, amount: acquisitionMoney, currency: z.string().refine(value => RENTAL_CURRENCY_CODES.some(code => code === value)), receivedAt: instant,
  method: z.literal("receipt_quantity_cumulative_v1")
});
export const ReceiptCostRecord = z.object({ id: uuid, tenantId: assetProfileId, workspaceId: assetProfileId,
  revision, source: ReceiptCostSource, fields: ReceiptCostFields, status: z.enum(["draft","pending_review","confirmed"]),
  createdBy: assetProfileId, recordedBy: assetProfileId, recordedAt: instant }).strict().refine(record => record.id === record.source.claimId
    && sumMoney(record.fields.allocations.map(row => row.amount)) === record.source.amount);
export type ReceiptCostSource = z.infer<typeof ReceiptCostSource>;
export type ReceiptCostRecord = z.infer<typeof ReceiptCostRecord>;
export type ReceiptCostFields = z.infer<typeof ReceiptCostFields>;
export type ReceiptCostCommand = z.infer<typeof command> & { fields?: ReceiptCostFields };
export interface ReceiptCostEvent { action: ReceiptCostAction; operationId: string; reason: string; before: ReceiptCostRecord | null; after: ReceiptCostRecord }
export interface ReceiptCostView { record: ReceiptCostRecord | null; history: ReceiptCostEvent[]; historyTruncated: boolean }
export type SerializedAcquisitionCost =
  | { assetId: string; status: "registration_missing" | "registration_conflict" }
  | { assetId: string; status: "unlinked"; registrationId: string }
  | { assetId: string; status: "pending"; registrationId: string; acquisitionId: string; claimId: string }
  | { assetId: string; status: "confirmed"; registrationId: string; acquisitionId: string; claimId: string;
      acquisitionRevision: number; costRevision: number; recordedAt: string; currency: string; amount: number; capital: number; expense: number };
export type ReceiptCostReceipt = { status: "unknown" } | { status: "committed"; id: string; operationId: string; action: ReceiptCostAction; revision: number }
  | { status: "rejected"; id: string; operationId: string; action: ReceiptCostAction; expectedRevision: number; message: string };

export function nextReceiptCostStatus(action: ReceiptCostAction, before?: ReceiptCostRecord["status"]) {
  if (action === "save" && (!before || before === "draft")) return "draft";
  if (action === "submit" && before === "draft") return "pending_review";
  if (action === "return_draft" && before === "pending_review") return "draft";
  if (action === "confirm" && before === "pending_review" || action === "correct" && before === "confirmed") return "confirmed";
  return null;
}
