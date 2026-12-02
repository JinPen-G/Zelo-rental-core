/** 经营批次保存原接收谱系与有效区间；不替代库存余额、实物批次扫描或成本确认。 */
import { z } from "zod";
import { assetProfileId, ASSET_PROFILE_OPERATION_PATTERN } from "./asset-operating-profile";
export const LOT_READ_CODES = ["rental-core:asset:batch:view", "rental-core:asset:batch:manage"] as const;
export const LOT_ACTIONS = ["register", "restructure"] as const;
export type LotAction = typeof LOT_ACTIONS[number];
const uuid = z.string().uuid(), text = (max: number) => z.string().trim().min(1).max(max);
const instant = z.string().datetime({ offset: true }), quantity = z.number().int().min(1).max(10_000_000);
const revision = z.number().int().min(0).max(2_000_000_000);
export const LotOwnerSchema = z.object({ kind: z.enum(["tenant", "external", "unknown"]), name: text(200).nullable() }).strict()
  .refine(value => (value.kind === "external") === (value.name !== null), "外部权属须填写名称；其他权属不填写外部名称");
export const LotCommandSchema = z.object({ operationId: z.string().regex(new RegExp(ASSET_PROFILE_OPERATION_PATTERN)),
  expectedRevision: revision, reason: text(500), confirmed: z.literal(true) }).strict();
export const RegisterLotSchema = LotCommandSchema.extend({ acquisitionId: uuid, acquisitionRevision: revision.refine(value => value > 0),
  claimId: uuid, quantity, label: text(200), owner: LotOwnerSchema, effectiveFrom: instant, evidenceReference: text(1000) });
export const LotPortionSchema = z.object({ rootId: uuid, quantity }).strict();
export const RestructureLotSchema = LotCommandSchema.extend({
  parents: z.array(z.object({ id: uuid, revision: revision.refine(value => value > 0) }).strict()).min(1).max(10),
  children: z.array(z.object({ id: uuid, label: text(200), portions: z.array(LotPortionSchema).min(1).max(30) }).strict()).min(1).max(10),
  evidenceReference: text(1000)
}).superRefine((input, ctx) => {
  if (input.parents.length === 1 && input.children.length === 1) ctx.addIssue({ code: "custom", message: "拆分或合并须改变批次组合" });
  for (const rows of [input.parents, input.children]) if (new Set(rows.map(row => row.id)).size !== rows.length)
    ctx.addIssue({ code: "custom", message: "批次引用重复" });
  if (input.children.some(child => input.parents.some(parent => parent.id === child.id)
    || new Set(child.portions.map(part => part.rootId)).size !== child.portions.length)) ctx.addIssue({ code: "custom", message: "子批次或来源份额重复" });
});
export type RegisterLot = z.infer<typeof RegisterLotSchema>;
export type RestructureLot = z.infer<typeof RestructureLotSchema>;
export type LotCommand = RegisterLot | RestructureLot;
export const OperatingLotSourceSchema = z.object({ acquisitionId: uuid, acquisitionRevision: revision.refine(value => value > 0),
  claimId: uuid, lineId: uuid, receiptId: assetProfileId, receiptOperationId: assetProfileId, receiptRecordedAt: instant,
  receivedQuantity: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER), claimQuantity: quantity, itemGroupId: assetProfileId, locationId: assetProfileId,
  itemGroupName: text(200), locationName: text(200), unit: text(191), currency: text(8), source: z.enum(["purchased", "entrusted", "leased", "other"]) }).strict()
  .refine(row => row.claimQuantity <= row.receivedQuantity, "原关联份额不能超过实收数量");
export type OperatingLotSource = z.infer<typeof OperatingLotSourceSchema>;
export const OperatingLotRootSchema = z.object({ id: uuid, tenantId: assetProfileId, workspaceId: assetProfileId,
  quantity, claimOffset: z.number().int().min(0).max(9_999_999).optional(), source: OperatingLotSourceSchema, recordedAt: instant, recordedBy: assetProfileId }).strict()
  .refine(row => (row.claimOffset ?? 0) + row.quantity <= row.source.claimQuantity && Date.parse(row.recordedAt) >= Date.parse(row.source.receiptRecordedAt), "根登记数量或来源时间无效");
export type OperatingLotRoot = Omit<z.infer<typeof OperatingLotRootSchema>, "claimOffset">;
export const OperatingLotSchema = z.object({ id: uuid, tenantId: assetProfileId, workspaceId: assetProfileId,
  revision: z.number().int().min(1).max(2), label: text(200), owner: LotOwnerSchema, itemGroupId: assetProfileId, locationId: assetProfileId,
  unit: text(191), currency: text(8), quantity, portions: z.array(LotPortionSchema).min(1).max(30),
  parentIds: z.array(uuid).max(10), childIds: z.array(uuid).max(10), effectiveFrom: instant, effectiveTo: instant.nullable(),
  evidenceReference: text(1000), recordedAt: instant, recordedBy: assetProfileId, updatedAt: instant
}).strict().superRefine((row, ctx) => {
  if (row.quantity !== row.portions.reduce((sum, part) => sum + part.quantity, 0)
    || new Set(row.portions.map(part => part.rootId)).size !== row.portions.length
    || new Set(row.parentIds).size !== row.parentIds.length || new Set(row.childIds).size !== row.childIds.length
    || row.parentIds.includes(row.id) || row.childIds.includes(row.id)
    || (row.effectiveTo === null ? row.revision !== 1 || row.childIds.length > 0 : row.revision !== 2 || !row.childIds.length
      || Date.parse(row.effectiveTo) < Date.parse(row.effectiveFrom))) ctx.addIssue({ code: "custom", message: "经营批次谱系或有效区间不一致" });
});
export type OperatingLot = z.infer<typeof OperatingLotSchema>;
export const OperatingLotEventSchema = z.object({ operationId: z.string().regex(new RegExp(ASSET_PROFILE_OPERATION_PATTERN)), action: z.enum(LOT_ACTIONS),
  reason: text(500), before: OperatingLotSchema.nullable(), after: OperatingLotSchema, recordedAt: instant, recordedBy: assetProfileId }).strict();
export type OperatingLotEvent = z.infer<typeof OperatingLotEventSchema>;
export interface OperatingLotView { record: OperatingLot; roots: OperatingLotRoot[]; history: OperatingLotEvent[]; timeZone: string }
export interface OperatingLotList { rows: OperatingLot[]; after: string | null; nextAfter: string | null; timeZone: string }
export type LotReceipt = { status: "unknown" } | { status: "committed"; id: string; action: LotAction; operationId: string;
  revision: number; createdIds: string[] } | { status: "rejected"; id: string; action: LotAction; operationId: string; expectedRevision: number; message: string };
export function lotActionSchema(action: LotAction) { return action === "register" ? RegisterLotSchema : RestructureLotSchema; }
/** 来源数量的精确分配，不用比例浮点数或价格权重。成本消费者须用原分母与冻结尾差另行确认。 */
export function lotPortionTotals(rows: Array<{ portions: Array<{ rootId: string; quantity: number }> }>) {
  const totals = new Map<string, number>();
  for (const row of rows) for (const part of row.portions) {
    const value = (totals.get(part.rootId) ?? 0) + part.quantity;
    if (!Number.isSafeInteger(value) || value < 1 || value > 10_000_000) throw new Error("来源份额数量无效");
    totals.set(part.rootId, value);
  }
  return [...totals].sort(([a], [b]) => a.localeCompare(b));
}
