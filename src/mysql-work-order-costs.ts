import { BadRequestException, ConflictException, ForbiddenException, ServiceUnavailableException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { sqltag as sql } from "@prisma/client/runtime/library";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { RequestIdentity } from "@rental-os/platform-server/request-identity";
import { assetProfileId } from "./asset-operating-profile";
import type { RentalCoreFactContacts, RentalCoreFactStorage, RentalCoreFactTransaction } from "./core-fact-storage";
import { requireRentalIndustryEntitlement, RENTAL_INDUSTRY_FEATURES } from "./industry-entitlements";
import { confirmedCostAt } from "./mysql-cost-as-of";
import { lockRentalBusinessTenant } from "./mysql-business-fence";
import { assertReceiptCostAuthority } from "./mysql-receipt-costs";
import { RECEIPT_COST_ACTIONS, nextReceiptCostStatus, type ReceiptCostAction } from "./receipt-costs";
import { WorkCostRecord, WorkCostSource, workCostShares, workCostSourceKey, workCostCommandSchema,
  type WorkCostDistribution, type WorkCostCommand, type WorkCostFields, type WorkCostEvent, type WorkCostView } from "./work-order-costs";

const invalid = () => new ServiceUnavailableException("工单成本原记录不完整");
const forbidden = () => new ForbiddenException("原工单或资产不在当前受权范围");
const decode = (body: unknown) => {
  try { return typeof body === "string" ? JSON.parse(body) as unknown : body; }
  catch { throw invalid(); }
};

export function assertWorkCostAuthority(identity: Partial<RequestIdentity> | undefined, tenantId: string, workspaceId: string, action?: ReceiptCostAction) {
  const actor = assertReceiptCostAuthority(identity, tenantId, workspaceId, action);
  if (!identity?.permissions?.some(code => code === "*" || code === "rental-core:maintenance:view")) throw forbidden();
  return actor;
}

export class RentalWorkOrderCostRepository<Tx extends RentalCoreFactTransaction> {
  constructor(private readonly store: RentalCoreFactStorage<Tx>, private readonly contacts: RentalCoreFactContacts<Tx>,
    private readonly orderWhere: () => Prisma.RentalWorkOrderWhereInput,
    private readonly assetWhere: (tx: Tx, tenantId: string, workspaceId: string, id?: string) => Promise<Prisma.RentalAssetWhereInput>) {}

  private async verifyTargets(tx: Tx, tenantId: string, workspaceId: string, targets: WorkCostDistribution["targets"], writing = false) {
    if (!targets.length) return;
    const ids = [...new Set(targets.map(row => row.workOrderId))];
    const orders = await tx.rentalWorkOrder.findMany({ where: { tenantId, workspaceId, id: { in: ids }, AND: [this.orderWhere()] },
      select: { id: true, assetId: true, locationId: true, status: true, reviewedAt: true, reviewedBy: true, updatedAt: true, quantity: true } });
    const byId = new Map(orders.map(row => [row.id, row]));
    for (const target of targets) {
      const order = byId.get(target.workOrderId);
      if (!order || order.assetId !== target.assetId || order.locationId !== target.locationId) throw forbidden();
      if (writing && (order.updatedAt.toISOString() !== target.updatedAt || order.status !== "completed" ||
        !order.reviewedBy || !order.reviewedAt || order.quantity !== 1)) throw new ConflictException("受益工单的验收事实已变化");
    }
    const assetIds = [...new Set(targets.map(row => row.assetId))];
    const visible = await tx.rentalAsset.findMany({ where: { tenantId, workspaceId, id: { in: assetIds },
      AND: [await this.assetWhere(tx, tenantId, workspaceId)] }, select: { id: true } });
    if (visible.length !== assetIds.length) throw forbidden();
  }

  private async context(tx: Tx, tenantId: string, id: string, original: boolean, action?: ReceiptCostAction) {
    if (!assetProfileId.safeParse(id).success) throw new BadRequestException("工单标识无效");
    const identity = structuredClone(this.contacts.getRequestIdentity()) as Partial<RequestIdentity> | undefined;
    const workspaceId = this.contacts.getRequestWorkspaceId() ?? "";
    const actor = assertWorkCostAuthority(identity, tenantId, workspaceId, action);
    const locations = structuredClone(this.contacts.getRequestLocationIds()), scope = this.contacts.getRequestDataScope();
    const current = async () => {
      if (!isDeepStrictEqual(identity, this.contacts.getRequestIdentity()) || !isDeepStrictEqual(locations, this.contacts.getRequestLocationIds())
        || scope !== this.contacts.getRequestDataScope() || await this.contacts.resolveWorkspaceId(tx, tenantId) !== workspaceId) throw forbidden();
    };
    if (action) await lockRentalBusinessTenant(tx, tenantId);
    if (!original) await requireRentalIndustryEntitlement(this.contacts.industryEntitlement, tx, { tenantId, workspaceId }, RENTAL_INDUSTRY_FEATURES.assetLifecycle);
    if (action) {
      const locked = await tx.$queryRaw<{ id: string }[]>(sql`SELECT id FROM business_workspaces WHERE tenantId=${tenantId} AND id=${workspaceId} FOR UPDATE`);
      if (locked.length !== 1) throw forbidden();
      await tx.$queryRaw(sql`SELECT id FROM rental_work_orders WHERE tenantId=${tenantId} AND workspaceId=${workspaceId} AND id=${id} FOR UPDATE`);
    }
    const order = await tx.rentalWorkOrder.findFirst({ where: { tenantId, workspaceId, id, AND: [this.orderWhere()] } });
    if (!order || order.id !== id || order.tenantId !== tenantId || order.workspaceId !== workspaceId) throw forbidden();
    if (order.assetId) {
      const asset = await tx.rentalAsset.findFirst({ where: { tenantId, workspaceId, id: order.assetId,
        AND: [await this.assetWhere(tx, tenantId, workspaceId, order.assetId)] }, select: { id: true } });
      if (!asset || asset.id !== order.assetId) throw forbidden();
    }
    const rows = await tx.$queryRaw<{ revision: number; status: string; body: unknown }[]>(sql`SELECT revision,status,body FROM rental_work_order_costs
      WHERE tenantId=${tenantId} AND workspaceId=${workspaceId} AND id=${id} ${action ? sql`FOR UPDATE` : sql``}`);
    const parsed = rows.length ? WorkCostRecord.safeParse(decode(rows[0].body)) : null;
    if (rows.length > 1 || parsed && !parsed.success) throw invalid();
    const record = parsed?.data ?? null;
    if (record && (record.revision !== rows[0].revision || record.status !== rows[0].status || record.id !== id ||
      record.workspaceId !== workspaceId || record.tenantId !== tenantId)) throw invalid();
    if (record && scope === "own" && record.createdBy !== actor) throw forbidden();
    // A finalized work order is immutable. Never project archived fields for a different object or location.
    if (record && (record.source.locationId !== order.locationId || record.source.assetId !== order.assetId)) throw forbidden();
    await this.verifyTargets(tx, tenantId, workspaceId, record?.fields.distribution?.targets ?? []);
    await current();
    return { workspaceId, order, record, actor, current };
  }

  async read(tenantId: string, id: string): Promise<WorkCostView> {
    return this.store.$transaction(async tx => {
      const ctx = await this.context(tx, tenantId, id, false);
      const rows = await tx.$queryRaw<{ revision: number; body: unknown }[]>(sql`SELECT revision,body FROM rental_work_order_cost_events
        WHERE tenantId=${tenantId} AND workspaceId=${ctx.workspaceId} AND id=${id} ORDER BY revision DESC LIMIT 51`);
      if (rows.length !== Math.min(ctx.record?.revision ?? 0, 51)) throw invalid();
      let successor = ctx.record;
      const history: WorkCostEvent[] = [];
      for (const row of rows.slice(0, 50)) {
        const event = decode(row.body) as WorkCostEvent;
        if (!event || !successor || row.revision !== successor.revision || !isDeepStrictEqual(event.after, successor) ||
          !RECEIPT_COST_ACTIONS.includes(event.action) || !/^[\w-]{1,128}$/u.test(event.operationId) || !event.reason) throw invalid();
        const previous = event.before;
        if (row.revision === 1 ? previous !== null : !previous || !WorkCostRecord.safeParse(previous).success ||
          previous.id !== id || previous.tenantId !== tenantId || previous.workspaceId !== ctx.workspaceId || previous.createdBy !== successor.createdBy ||
          previous.revision !== row.revision - 1 || !isDeepStrictEqual(previous.source, successor.source)) throw invalid();
        if (nextReceiptCostStatus(event.action, previous?.status) !== successor.status) throw invalid();
        successor = previous;
        history.push(event);
      }
      await this.verifyTargets(tx, tenantId, ctx.workspaceId, history.flatMap(event => event.before?.fields.distribution?.targets ?? []));
      await ctx.current();
      return { record: ctx.record, history, historyTruncated: rows.length > 50 };
    }, { isolationLevel: "RepeatableRead" });
  }
  async readAt(tenantId: string, id: string, knownAt: string) {
    return this.store.$transaction(async tx => {
      const ctx = await this.context(tx, tenantId, id, false);
      const result = await confirmedCostAt(tx, "workOrder", tenantId, ctx.workspaceId, id, knownAt, ctx.record, value => WorkCostRecord.parse(value));
      const record = result.record;
      if (record) {
        if (!isDeepStrictEqual(record.source, ctx.record?.source)) throw forbidden();
        await this.verifyTargets(tx, tenantId, ctx.workspaceId, record.fields.distribution?.targets ?? []);
      }
      await ctx.current();
      return result;
    }, { isolationLevel: "RepeatableRead" });
  }
  async revision(tenantId: string, id: string, original: boolean, receiptRevision?: number) {
    return this.store.$transaction(async tx => {
      const ctx = await this.context(tx, tenantId, id, original);
      if (receiptRevision !== undefined) {
        const rows = await tx.$queryRaw<{ body: unknown }[]>(sql`SELECT body FROM rental_work_order_cost_events
          WHERE tenantId=${tenantId} AND workspaceId=${ctx.workspaceId} AND id=${id} AND revision=${receiptRevision}`);
        if (rows.length !== 1) throw invalid();
        const event = decode(rows[0].body) as WorkCostEvent;
        for (const record of [event.after, event.before].filter((row): row is WorkCostRecord => row !== null)) {
          if (!WorkCostRecord.safeParse(record).success || record.id !== id || record.tenantId !== tenantId || record.workspaceId !== ctx.workspaceId) throw invalid();
          await this.verifyTargets(tx, tenantId, ctx.workspaceId, record.fields.distribution?.targets ?? []);
        }
        if (event.after.revision !== receiptRevision) throw invalid();
      }
      await ctx.current();
      return ctx.record?.revision ?? null;
    }, { isolationLevel: "RepeatableRead" });
  }

  private async claimLines(tx: Tx, tenantId: string, workspaceId: string, id: string, fields: WorkCostFields) {
    for (const line of fields.lines) {
      const hash = createHash("sha256").update(workCostSourceKey(line)).digest("hex");
      const rows = await tx.$queryRaw<{ workOrderId: string }[]>(sql`SELECT workOrderId FROM rental_work_order_cost_sources
        WHERE tenantId=${tenantId} AND workspaceId=${workspaceId} AND sourceHash=${hash} FOR UPDATE`);
      if (rows.length && rows[0].workOrderId !== id) throw new ConflictException("该结算凭证行已有确认记录");
      // Bindings survive corrections to keep historically consumed lines from being claimed twice.
      if (!rows.length) await tx.$executeRaw(sql`INSERT INTO rental_work_order_cost_sources (tenantId,workspaceId,sourceHash,workOrderId)
        VALUES (${tenantId},${workspaceId},${hash},${id})`);
    }
  }
  async command(tenantId: string, id: string, action: ReceiptCostAction, value: unknown, tx: Tx) {
    if (!RECEIPT_COST_ACTIONS.includes(action)) throw new BadRequestException("工单成本动作无效");
    const parsed = workCostCommandSchema(action).safeParse(value);
    if (!parsed.success) throw new BadRequestException("工单成本字段无效");
    const input: WorkCostCommand = parsed.data;
    const { workspaceId, order, record: before, actor, current } = await this.context(tx, tenantId, id, false, action);
    if (order.status !== "completed" || !order.reviewedAt || !order.reviewedBy) throw new ConflictException("成本须关联已验收完成的工单");
    if (order.updatedAt.getTime() !== Date.parse(input.workOrderUpdatedAt) || (before?.revision ?? 0) !== input.expectedRevision)
      throw new ConflictException("工单或成本修订已变化");
    const source = WorkCostSource.parse({ workOrderId: id, workNo: order.workNo, type: order.type, quantity: order.quantity,
      assetId: order.assetId, itemGroupId: order.itemGroupId, locationId: order.locationId, reviewedAt: order.reviewedAt.toISOString(),
      reviewedBy: order.reviewedBy, updatedAt: order.updatedAt.toISOString() });
    if (before && !isDeepStrictEqual(source, before.source)) throw new ConflictException("原工单验收事实已变化");
    const status = nextReceiptCostStatus(action, before?.status);
    if (!status) throw new ConflictException("当前工单成本状态不支持该动作");
    const fields = input.fields ?? before?.fields;
    if (!fields) throw invalid();
    if (before?.fields.distribution && input.fields && input.fields.distribution === undefined)
      throw new ConflictException("请明确保留、调整或移除原成本分摊");
    if (fields.distribution) {
      if (!fields.distribution.targets.some(row => row.workOrderId === id && row.assetId === source.assetId))
        throw new BadRequestException("分摊须包含原工单的单件资产");
      await this.verifyTargets(tx, tenantId, workspaceId, fields.distribution.targets, true);
    }
    const now = new Date().toISOString();
    if (before && now < before.recordedAt) throw new ConflictException("登记时钟早于原修订，请稍后重试");
    if (Date.parse(fields.classification.serviceTo) > Date.parse(now)) throw new BadRequestException("成本服务期间须已发生");
    if (before?.status === "confirmed" && before.fields.currency !== fields.currency) throw new ConflictException("已确认成本须保留原币种");
    const after = WorkCostRecord.parse({ id, tenantId, workspaceId, revision: input.expectedRevision + 1, status, source, fields,
      ...(fields.distribution ? { shares: workCostShares(fields) } : {}),
      createdBy: before?.createdBy ?? actor, recordedBy: actor, recordedAt: now });
    if (before) {
      const count = await tx.$executeRaw(sql`UPDATE rental_work_order_costs SET revision=${after.revision},status=${status},body=${JSON.stringify(after)}
        WHERE tenantId=${tenantId} AND workspaceId=${workspaceId} AND id=${id} AND revision=${before.revision}`);
      if (count !== 1) throw new ConflictException("成本修订已变化");
    } else await tx.$executeRaw(sql`INSERT INTO rental_work_order_costs (id,tenantId,workspaceId,revision,status,body)
      VALUES (${id},${tenantId},${workspaceId},1,${status},${JSON.stringify(after)})`);
    if (status === "confirmed") await this.claimLines(tx, tenantId, workspaceId, id, fields);
    const event: WorkCostEvent = { before, after, action, operationId: input.operationId, reason: input.reason };
    await tx.$executeRaw(sql`INSERT INTO rental_work_order_cost_events (tenantId,workspaceId,id,revision,body)
      VALUES (${tenantId},${workspaceId},${id},${after.revision},${JSON.stringify(event)})`);
    await current();
    return { revision: after.revision };
  }
}
