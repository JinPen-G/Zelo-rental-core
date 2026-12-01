/** 取得凭证冻结商业依据并关联原接收；不确认成本/付款，不改资产、库存或经营授权。 */
import { z } from "zod";
import { RENTAL_CURRENCY_CODES, type RentalCurrency } from "./contracts";
import { assetProfileId, ASSET_PROFILE_OPERATION_PATTERN } from "./asset-operating-profile";
import { roundMoney, sumMoney } from "./money";
export const ACQUISITION_READ_CODES = ["rental-core:asset:acquisition:view", "rental-core:asset:acquisition:manage", "rental-core:asset:acquisition:confirm"] as const;
export const ACQUISITION_ACTIONS = ["save", "submit", "return_draft", "confirm", "cancel", "correct", "link", "void_link"] as const;
export type AcquisitionAction = typeof ACQUISITION_ACTIONS[number];
export const ACQUISITION_STATUSES = ["draft", "pending_review", "confirmed", "cancelled"] as const;
export const ACQUISITION_LIMITS = { lines: 30, links: 200, history: 50, page: 50 } as const;
const text = (max: number) => z.string().trim().min(1).max(max);
const instant = z.string().datetime({ offset: true });
export const acquisitionMoney = z.number().finite().min(0).max(1_000_000_000).refine(value => value === roundMoney(value), "金额须使用原两位小数精度");
export const AcquisitionLineSchema = z.object({ id: z.string().uuid(), itemGroupId: assetProfileId, locationId: assetProfileId,
  // 旧正文缺少单位时保留缺失；只有显式保存/更正才登记本次核对的型号单位。
  unit: text(191).optional(),
  quantity: z.number().int().min(1).max(10_000_000), amount: acquisitionMoney.nullable(), taxAmount: acquisitionMoney.nullable(),
  freightAmount: acquisitionMoney.nullable(), installationAmount: acquisitionMoney.nullable(), note: text(500).nullable()
}).strict().superRefine((line, ctx) => {
  if (line.amount !== null && (line.taxAmount !== null && line.taxAmount > line.amount
    || sumMoney([line.freightAmount ?? 0, line.installationAmount ?? 0]) > line.amount))
    ctx.addIssue({ code: "custom", path: ["amount"], message: "税额及运装拆分不能超过含费用总额" });
});
export const AcquisitionFieldsSchema = z.object({ supplierName: text(200), sourceReference: text(200),
  source: z.enum(["purchased", "entrusted", "leased", "other"]),
  occurredAt: instant.nullable(), currency: z.string().refine((value): value is RentalCurrency => RENTAL_CURRENCY_CODES.includes(value as RentalCurrency)),
  evidenceReference: text(1000).nullable(), note: text(1000).nullable(),
  // 旧凭证没有附件清单时保持缺失；显式空数组表示本次核对未选附件。
  evidenceFileIds: z.array(assetProfileId).max(30).refine(ids => new Set(ids).size === ids.length, "凭证附件引用重复").optional(),
  lines: z.array(AcquisitionLineSchema).min(1).max(ACQUISITION_LIMITS.lines)
}).strict().superRefine((value, ctx) => {
  if (new Set(value.lines.map(line => line.id)).size !== value.lines.length) ctx.addIssue({ code: "custom", path: ["lines"], message: "凭证行标识重复" });
});
export type AcquisitionFields = z.infer<typeof AcquisitionFieldsSchema>;
export const AcquisitionCommandSchema = z.object({ operationId: z.string().regex(new RegExp(ASSET_PROFILE_OPERATION_PATTERN)),
  expectedRevision: z.number().int().min(0).max(2_000_000_000), reason: text(500), confirmed: z.literal(true) }).strict();
export const SaveAcquisitionSchema = AcquisitionCommandSchema.extend({ fields: AcquisitionFieldsSchema });
export const LinkAcquisitionSchema = AcquisitionCommandSchema.extend({ lineId: z.string().uuid(), sourceType: z.enum(["asset_onboarding", "stock_receive"]),
  sourceId: assetProfileId, quantity: z.number().int().positive().max(10_000_000) });
export const VoidAcquisitionLinkSchema = AcquisitionCommandSchema.extend({ linkId: z.string().uuid() });
export type AcquisitionCommand = z.infer<typeof AcquisitionCommandSchema>;
export type SaveAcquisition = z.infer<typeof SaveAcquisitionSchema>;
export type LinkAcquisition = z.infer<typeof LinkAcquisitionSchema>;
export type VoidAcquisitionLink = z.infer<typeof VoidAcquisitionLinkSchema>;
export const AcquisitionSourceSchema = z.object({ type: z.enum(["asset_onboarding", "stock_receive"]), id: assetProfileId,
  scopeBasis: z.enum(["current_asset", "original_receipt"]),
  assetId: assetProfileId.nullable(), assetNo: text(191).nullable(), itemGroupId: assetProfileId, locationId: assetProfileId,
  recordedAt: instant, quantity: z.number().int().positive().max(2_147_483_647),
  operationId: assetProfileId.nullable(), label: text(300) }).strict();
export type AcquisitionSource = z.infer<typeof AcquisitionSourceSchema>;
export const AcquisitionLinkSchema = z.object({ id: z.string().uuid(), lineId: z.string().uuid(), quantity: z.number().int().positive(),
  source: AcquisitionSourceSchema, status: z.enum(["active", "voided"]), recordedAt: instant, recordedBy: assetProfileId,
  voidedAt: instant.nullable(), voidedBy: assetProfileId.nullable() }).strict();
export type AcquisitionLink = z.infer<typeof AcquisitionLinkSchema>;
export const AssetAcquisitionSchema = z.object({ id: z.string().uuid(), tenantId: assetProfileId, workspaceId: assetProfileId,
  revision: z.number().int().positive(), status: z.enum(ACQUISITION_STATUSES), fields: AcquisitionFieldsSchema,
  linesContext: z.array(z.object({ lineId: z.string().uuid(), itemGroupName: text(200), locationName: text(200) }).strict()),
  links: z.array(AcquisitionLinkSchema).max(ACQUISITION_LIMITS.links), createdAt: instant, createdBy: assetProfileId,
  updatedAt: instant, updatedBy: assetProfileId, confirmedAt: instant.nullable(), confirmedBy: assetProfileId.nullable()
}).strict().superRefine((record, ctx) => {
  const invalid = (message: string) => ctx.addIssue({ code: "custom", message });
  if (record.linesContext.length !== record.fields.lines.length || record.fields.lines.some(line => record.linesContext.filter(row => row.lineId === line.id).length !== 1)) invalid("凭证行来源不完整");
  if (new Set(record.links.map(link => link.id)).size !== record.links.length) invalid("接收关联标识重复");
  for (const link of record.links) {
    const line = record.fields.lines.find(row => row.id === link.lineId);
    if (!line || line.itemGroupId !== link.source.itemGroupId || line.locationId !== link.source.locationId || link.quantity > link.source.quantity
      || (link.status === "active" ? link.voidedAt !== null || link.voidedBy !== null : !link.voidedAt || !link.voidedBy)
      || (link.source.type === "asset_onboarding" ? link.source.scopeBasis !== "current_asset" || !link.source.assetId || link.source.quantity !== 1
        : link.source.scopeBasis !== "original_receipt" || link.source.assetId !== null || !link.source.operationId)) invalid("接收关联原事实不完整");
  }
  if (record.fields.lines.some(line => record.links.filter(link => link.lineId === line.id && link.status === "active").reduce((sum, link) => sum + link.quantity, 0) > line.quantity)) invalid("关联数量超过凭证行");
  if (record.status === "confirmed" ? !record.confirmedAt || !record.confirmedBy : record.confirmedAt !== null || record.confirmedBy !== null || record.links.length > 0) invalid("凭证确认事实不完整");
});
export type AssetAcquisition = z.infer<typeof AssetAcquisitionSchema>;
export interface AcquisitionEvent { action: AcquisitionAction; operationId: string; reason: string; before: AssetAcquisition | null; after: AssetAcquisition }
export interface AcquisitionView { record: AssetAcquisition; history: AcquisitionEvent[]; historyTruncated: boolean; timeZone: string }
export interface AcquisitionList { rows: AssetAcquisition[]; hasMore: boolean; offset: number; timeZone: string }
export interface AcquisitionOptions { groups: Array<{ id: string; name: string; unit: string }>; locations: Array<{ id: string; name: string }>;
  sources: AcquisitionSource[]; sourcesTruncated: boolean; sourceOffset: number; timeZone: string }
export type AcquisitionReceipt = { status: "unknown" } | { status: "committed"; operationId: string; action: AcquisitionAction; id: string; revision: number }
  | { status: "rejected"; operationId: string; action: AcquisitionAction; id: string; expectedRevision: number; message: string };
export function acquisitionActionSchema(action: AcquisitionAction) {
  return action === "save" || action === "correct" ? SaveAcquisitionSchema : action === "link" ? LinkAcquisitionSchema
    : action === "void_link" ? VoidAcquisitionLinkSchema : AcquisitionCommandSchema;
}
export function acquisitionWritePermission(action: AcquisitionAction) {
  return ["confirm", "return_draft", "correct"].includes(action) ? "rental-core:asset:acquisition:confirm" : "rental-core:asset:acquisition:manage";
}
/** 仅取得凭证金额观察，未知总额不补零；不代表确认成本或已付款。 */
export function acquisitionDeclaredAmount(record: AssetAcquisition): number | null {
  return record.fields.lines.some(line => line.amount === null) ? null : sumMoney(record.fields.lines.map(line => line.amount!));
}
