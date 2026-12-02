import { BadRequestException, ConflictException, ForbiddenException, ServiceUnavailableException } from "@nestjs/common";
import { sqltag as sql } from "@prisma/client/runtime/library";
import { isDeepStrictEqual } from "node:util";
import type { RequestIdentity } from "@rental-os/platform-server/request-identity";
import { acquisitionCostBasis, ACQUISITION_COST_VIEW } from "./acquisition-cost-basis";
import type { AssetAcquisition } from "./asset-acquisitions";
import type { RentalCoreFactContacts, RentalCoreFactStorage, RentalCoreFactTransaction } from "./core-fact-storage";
import { requireRentalIndustryEntitlement, RENTAL_INDUSTRY_FEATURES } from "./industry-entitlements";
import { confirmedCostAt } from "./mysql-cost-as-of";
import { lockRentalBusinessTenant } from "./mysql-business-fence";
import type { RentalAssetAcquisitionRepository } from "./mysql-asset-acquisitions";
import { sumMoney } from "./money";
import { ReceiptCostRecord, ReceiptCostSource, COST_CONFIRM, nextReceiptCostStatus, receiptCostWriteCode,
  receiptCostCommandSchema, RECEIPT_COST_ACTIONS, type ReceiptCostAction, type ReceiptCostCommand,
  type ReceiptCostEvent, type ReceiptCostView } from "./receipt-costs";

const invalid = () => new ServiceUnavailableException("实收成本原记录或修订不完整");
const decode = (body: unknown) => {
  try { return typeof body === "string" ? JSON.parse(body) as unknown : body; }
  catch { throw invalid(); }
};
export function assertReceiptCostAuthority(identity: Partial<RequestIdentity> | undefined, tenantId: string, workspaceId: string, action?: ReceiptCostAction) {
  if (!identity?.userId || !workspaceId || identity.tenantId !== tenantId || identity.workspaceId !== workspaceId
    || identity.isSaasAdmin || !["staff","operator"].includes(identity.audience ?? "")) throw new ForbiddenException("实收成本身份或范围不符");
  const has = (code: string) => identity.permissions?.some(permission => permission === code || permission === "*");
  if (!has(ACQUISITION_COST_VIEW) || action && (!has(receiptCostWriteCode(action))
    || receiptCostWriteCode(action) === COST_CONFIRM && identity.audience !== "operator")) throw new ForbiddenException("缺少当前实收成本办理权限");
  return identity.userId;
}

function shareSource(document: AssetAcquisition, claimId: string): ReceiptCostSource {
  if (document.status !== "confirmed") throw new ConflictException("取得凭证须已确认");
  const basis = acquisitionCostBasis(document);
  for (const line of basis.lines) {
    const share = line.shares.find(row => row.claimId === claimId);
    if (!share) continue;
    if (share.amount === null || !line.unit) throw new ConflictException("实收成本的原金额或计量单位待核");
    return { acquisitionId: document.id, acquisitionRevision: document.revision, lineId: line.lineId, claimId,
      receiptId: share.receiptId, receiptType: share.receiptType, assetId: share.assetId, groupId: line.itemGroupId,
      locationId: line.locationId, unit: line.unit, quantity: share.quantity, amount: share.amount, currency: basis.currency,
      receivedAt: share.receivedAt, method: basis.method };
  }
  throw new ConflictException("实收关联已失效");
}

interface Row { id: string; acquisitionId: string; tenantId: string; workspaceId: string; revision: number; status: string; body: unknown }
function fromRow(row: Row): ReceiptCostRecord {
  const result = ReceiptCostRecord.safeParse(decode(row.body));
  if (!result.success) throw invalid();
  const record = result.data;
  if (record.id !== row.id || record.revision !== row.revision || record.status !== row.status || record.tenantId !== row.tenantId
    || record.workspaceId !== row.workspaceId || record.source.acquisitionId !== row.acquisitionId) throw invalid();
  return record;
}

/** Called by the original acquisition writer under the same workspace and document locks. */
export async function assertConfirmedReceiptCostsRetained(tx: RentalCoreFactTransaction, before: AssetAcquisition, after: AssetAcquisition) {
  const rows = await tx.$queryRaw<Row[]>(sql`SELECT id,acquisitionId,tenantId,workspaceId,revision,status,body FROM rental_receipt_costs
    WHERE tenantId=${before.tenantId} AND workspaceId=${before.workspaceId} AND acquisitionId=${before.id} AND status='confirmed' FOR UPDATE`);
  for (const row of rows) {
    const cost = fromRow(row);
    const next = shareSource(after, row.id);
    const previous = before.fields.lines.find(line => line.id === cost.source.lineId);
    const original = after.fields.lines.find(line => line.id === cost.source.lineId);
    const commercial = (doc: AssetAcquisition) => [doc.fields.supplierName, doc.fields.source, doc.fields.sourceReference, doc.fields.occurredAt];
    if (!previous || !original || !isDeepStrictEqual({ ...next, acquisitionRevision: cost.source.acquisitionRevision }, cost.source)
      || !isDeepStrictEqual({ ...previous, note: null }, { ...original, note: null }) || !isDeepStrictEqual(commercial(before), commercial(after)))
      throw new ConflictException("已确认成本引用该实收依据，请沿原成本调整办理");
  }
}

export class RentalReceiptCostRepository<Tx extends RentalCoreFactTransaction> {
  constructor(private readonly store: RentalCoreFactStorage<Tx>, private readonly contacts: RentalCoreFactContacts<Tx>,
    private readonly acquisitions: RentalAssetAcquisitionRepository<Tx>) {}

  private async context(tx: Tx, tenantId: string, id: string, original: boolean, action?: ReceiptCostAction) {
    const identity = structuredClone(this.contacts.getRequestIdentity()) as Partial<RequestIdentity> | undefined;
    const workspaceId = this.contacts.getRequestWorkspaceId() ?? "";
    const actor = assertReceiptCostAuthority(identity, tenantId, workspaceId, action);
    if (action) await lockRentalBusinessTenant(tx, tenantId);
    if (!original) await requireRentalIndustryEntitlement(this.contacts.industryEntitlement, tx, { tenantId, workspaceId }, RENTAL_INDUSTRY_FEATURES.assetLifecycle);
    if (action) {
      const rows = await tx.$queryRaw<Array<{ id: string }>>(sql`SELECT id FROM business_workspaces
        WHERE tenantId=${tenantId} AND id=${workspaceId} FOR UPDATE`);
      if (rows.length !== 1) throw new ForbiddenException("实收成本经营空间已变化");
    }
    const source = await this.acquisitions.receiptCostDocument(tx, tenantId, id, Boolean(action));
    const current = async () => {
      await source.assertCurrent();
      assertReceiptCostAuthority(this.contacts.getRequestIdentity() as Partial<RequestIdentity>, tenantId, workspaceId, action);
      if (!isDeepStrictEqual(identity, this.contacts.getRequestIdentity())) throw new ForbiddenException("实收成本身份已变化");
    };
    await current();
    const rows = await tx.$queryRaw<Row[]>(sql`SELECT id,acquisitionId,tenantId,workspaceId,revision,status,body FROM rental_receipt_costs
      WHERE tenantId=${tenantId} AND workspaceId=${workspaceId} AND id=${id} ${action ? sql`FOR UPDATE` : sql``}`);
    if (rows.length > 1) throw invalid();
    const record = rows[0] ? fromRow(rows[0]) : null;
    if (record && (record.tenantId !== tenantId || record.workspaceId !== workspaceId
      || record.source.acquisitionId !== source.record.id || record.id !== id)) throw invalid();
    if (record && this.contacts.getRequestDataScope() === "own" && record.createdBy !== actor) throw new ForbiddenException("成本记录不在本人范围");
    if (record) await source.assertRevisionVisible(record.source.acquisitionRevision);
    return { workspaceId, actor, record, document: source.record, claim: source.claim, current, assertRevisionVisible: source.assertRevisionVisible };
  }

  async confirmedSource(tx: Tx, tenantId: string, claimId: string) {
    const ctx = await this.context(tx, tenantId, claimId, false);
    if (!ctx.record || ctx.record.status !== "confirmed") return null;
    await this.acquisitions.verifyCostReceipt(tx, ctx.document, ctx.claim, false);
    const source = shareSource(ctx.document, claimId);
    if (!isDeepStrictEqual({ ...source, acquisitionRevision: ctx.record.source.acquisitionRevision }, ctx.record.source)) throw invalid();
    await ctx.current();
    return ctx.record;
  }
  async read(tenantId: string, id: string): Promise<ReceiptCostView> {
    return this.store.$transaction(async tx => {
      const ctx = await this.context(tx, tenantId, id, false);
      const rows = await tx.$queryRaw<Array<{ revision: number; body: unknown }>>(sql`SELECT revision,body FROM rental_receipt_cost_events
        WHERE tenantId=${tenantId} AND workspaceId=${ctx.workspaceId} AND id=${id} ORDER BY revision DESC LIMIT 51`);
      if (rows.length !== Math.min(ctx.record?.revision ?? 0, 51)) throw invalid();
      let successor = ctx.record;
      const history: ReceiptCostEvent[] = [];
      for (const row of rows.slice(0, 50)) {
        const event = decode(row.body) as ReceiptCostEvent;
        if (!successor || !event || !RECEIPT_COST_ACTIONS.includes(event.action) || !/^[\w-]{1,128}$/u.test(event.operationId)
          || !event.reason || row.revision !== successor.revision || !isDeepStrictEqual(event.after, successor)) throw invalid();
        if (row.revision === 1 ? event.before !== null : !ReceiptCostRecord.safeParse(event.before).success
          || event.before?.id !== id || event.before.tenantId !== tenantId || event.before.workspaceId !== ctx.workspaceId
          || event.before.source.acquisitionId !== ctx.document.id || event.before.revision !== row.revision - 1) throw invalid();
        if (nextReceiptCostStatus(event.action, event.before?.status) !== successor.status) throw invalid();
        if (event.before) {
          if (event.before.createdBy !== successor.createdBy || event.before.source.claimId !== id) throw invalid();
          await ctx.assertRevisionVisible(event.before.source.acquisitionRevision);
        }
        history.push(event);
        successor = event.before;
      }
      await ctx.current();
      return { record: ctx.record, history, historyTruncated: rows.length > 50 };
    }, { isolationLevel: "RepeatableRead" });
  }
  async readAt(tenantId: string, id: string, knownAt: string) {
    return this.store.$transaction(async tx => {
      const ctx = await this.context(tx, tenantId, id, false);
      const result = await confirmedCostAt(tx, "receipt", tenantId, ctx.workspaceId, id, knownAt, ctx.record, value => ReceiptCostRecord.parse(value));
      const record = result.record;
      if (record) {
        if (record.source.acquisitionId !== ctx.document.id) throw invalid();
        await ctx.assertRevisionVisible(record.source.acquisitionRevision);
      }
      await ctx.current();
      return result;
    }, { isolationLevel: "RepeatableRead" });
  }
  async revision(tenantId: string, id: string, original: boolean) {
    return this.store.$transaction(async tx => {
      const ctx = await this.context(tx, tenantId, id, original);
      await ctx.current(); return ctx.record?.revision ?? null;
    }, { isolationLevel: "RepeatableRead" });
  }
  async command(tenantId: string, id: string, action: ReceiptCostAction, value: unknown, tx: Tx) {
    if (!RECEIPT_COST_ACTIONS.includes(action)) throw new BadRequestException("实收成本动作无效");
    const parsed = receiptCostCommandSchema(action).safeParse(value);
    if (!parsed.success) throw new BadRequestException("实收成本字段无效");
    const input: ReceiptCostCommand = parsed.data;
    const ctx = await this.context(tx, tenantId, id, false, action), before = ctx.record;
    if (input.source.claimId !== id || input.source.acquisitionId !== ctx.document.id
      || input.source.acquisitionRevision !== ctx.document.revision || input.expectedRevision !== (before?.revision ?? 0))
      throw new ConflictException("凭证或实收成本修订已变化");
    const status = nextReceiptCostStatus(action, before?.status);
    if (!status) throw new ConflictException("当前实收成本状态不支持该动作");
    let source = before?.source;
    if (action !== "return_draft") {
      await this.acquisitions.verifyCostReceipt(tx, ctx.document, ctx.claim, true);
      const latest = shareSource(ctx.document, id);
      if (action === "save") source = latest;
      else if (!source || !isDeepStrictEqual(action === "correct" ? { ...latest, acquisitionRevision: source.acquisitionRevision } : latest, source))
        throw new ConflictException("成本来源已变化，请退回并重新核对");
    }
    const fields = input.fields ?? before?.fields;
    if (!source || !fields) throw invalid();
    if (sumMoney(fields.allocations.map(row => row.amount)) !== source.amount) throw new BadRequestException("成本分类合计须等于原实收金额");
    const now = new Date().toISOString();
    if (before && now < before.recordedAt) throw new ConflictException("登记时钟早于原修订，请稍后重试");
    if (Date.parse(fields.serviceTo) > Date.parse(now)) throw new BadRequestException("成本服务期间须已发生");
    const after = ReceiptCostRecord.parse({ id, tenantId, workspaceId: ctx.workspaceId, revision: input.expectedRevision + 1, status,
      source, fields, createdBy: before?.createdBy ?? ctx.actor, recordedBy: ctx.actor, recordedAt: now });
    if (before) {
      const count = await tx.$executeRaw(sql`UPDATE rental_receipt_costs SET revision=${after.revision},status=${status},body=${JSON.stringify(after)}
        WHERE tenantId=${tenantId} AND workspaceId=${ctx.workspaceId} AND id=${id} AND revision=${before.revision}`);
      if (count !== 1) throw new ConflictException("成本修订已变化");
    } else await tx.$executeRaw(sql`INSERT INTO rental_receipt_costs (id,tenantId,workspaceId,acquisitionId,revision,status,body)
      VALUES (${id},${tenantId},${ctx.workspaceId},${source.acquisitionId},1,${status},${JSON.stringify(after)})`);
    const event: ReceiptCostEvent = { before, after, action, operationId: input.operationId, reason: input.reason };
    await tx.$executeRaw(sql`INSERT INTO rental_receipt_cost_events (tenantId,workspaceId,id,revision,body)
      VALUES (${tenantId},${ctx.workspaceId},${id},${after.revision},${JSON.stringify(event)})`);
    await ctx.current();
    return { revision: after.revision };
  }
}
