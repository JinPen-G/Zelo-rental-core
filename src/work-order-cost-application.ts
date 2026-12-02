/** 工单成本原键绑定本人/空间/动作；可解释拒绝留收据，授权变化整体回滚，unknown不重做。 */
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { sqltag as sql } from "@prisma/client/runtime/library";
import { getRequestIdentity, getRequestLocationIds } from "@rental-os/platform-server/request-identity";
import type { RentalHttpApplications } from "./http-applications";
import { RECEIPT_COST_ACTIONS, type ReceiptCostAction, type ReceiptCostReceipt } from "./receipt-costs";
import { assertWorkCostAuthority } from "./mysql-work-order-costs";
import { assetProfileId } from "./asset-operating-profile";
import { workCostCommandSchema } from "./work-order-costs";
interface Original { tenantId: string; workspaceId: string; actorId: string; id: string; receipt: Exclude<ReceiptCostReceipt, { status: "unknown" }> }
export class RentalWorkOrderCostApplication {
  constructor(private readonly core: RentalHttpApplications["core"], private readonly idempotent: RentalHttpApplications["idempotent"]) {}
  private context(tenantId: string, actorId: string, id: string, action: ReceiptCostAction, operationId: string, write: boolean) {
    if (!RECEIPT_COST_ACTIONS.includes(action) || !/^[A-Za-z0-9_-]{1,128}$/u.test(operationId)
      || !assetProfileId.safeParse(id).success) throw new BadRequestException("工单成本原操作引用无效");
    const identity = structuredClone(getRequestIdentity()), locations = structuredClone(getRequestLocationIds()), workspaceId = identity?.workspaceId ?? "";
    const current = () => { if (actorId !== identity?.userId || !isDeepStrictEqual(identity, getRequestIdentity()) || !isDeepStrictEqual(locations, getRequestLocationIds()))
      throw new ForbiddenException("工单成本身份或范围已变化"); assertWorkCostAuthority(getRequestIdentity(), tenantId, workspaceId, write ? action : undefined); };
    current(); return { tenantId, workspaceId, actorId, id, action, operationId, current,
      key: createHash("sha256").update(JSON.stringify([workspaceId, actorId, operationId])).digest("hex") };
  }
  private async replay(context: ReturnType<RentalWorkOrderCostApplication["context"]>, value: unknown): Promise<Original | undefined> {
    context.current(); const original = value as Original | undefined, receipt = original?.receipt;
    if (!original || original.tenantId !== context.tenantId || original.workspaceId !== context.workspaceId || original.actorId !== context.actorId
      || original.id !== context.id || !receipt || receipt.id !== context.id || receipt.action !== context.action || receipt.operationId !== context.operationId) return undefined;
    const revision = await this.core.workOrderCostRevision(context.tenantId, context.id, true,
      receipt.status === "committed" ? receipt.revision : undefined);
    if (receipt.status === "committed") {
      if (!Number.isSafeInteger(receipt.revision) || receipt.revision < 1 || revision === null || revision < receipt.revision) return undefined;
    } else if (receipt.status !== "rejected" || !Number.isSafeInteger(receipt.expectedRevision) || receipt.expectedRevision < 0
      || typeof receipt.message !== "string") return undefined;
    context.current(); return original;
  }
  async read(tenantId: string, actorId: string, id: string, action: ReceiptCostAction, operationId: string): Promise<ReceiptCostReceipt> {
    const context = this.context(tenantId, actorId, id, action, operationId, false);
    await this.core.workOrderCostRevision(tenantId, id, true); context.current();
    const result = await this.idempotent.readReceipt({ tenantId, action: `work_order_cost.${action}`, key: context.key, orderId: null,
      replay: value => this.replay(context, value) }); context.current(); return result?.receipt ?? { status: "unknown" };
  }
  async execute(tenantId: string, actorId: string, id: string, action: ReceiptCostAction, value: unknown): Promise<ReceiptCostReceipt> {
    if (!RECEIPT_COST_ACTIONS.includes(action)) throw new BadRequestException("工单成本动作无效");
    const parsed = workCostCommandSchema(action).safeParse(value);
    if (!parsed.success) throw new BadRequestException({ message: "工单成本字段无效", issues: parsed.error.issues.map(issue => ({ field: issue.path.join("."), message: issue.message })) });
    const input = parsed.data, context = this.context(tenantId, actorId, id, action, input.operationId, true);
    await this.core.workOrderCostRevision(tenantId, id, false); context.current();
    const original = await this.idempotent.execute<Original>({ tenantId, action: `work_order_cost.${action}`, key: context.key, fallbackKey: context.key,
      request: { tenantId, workspaceId: context.workspaceId, actorId, id, action, input }, replay: value => this.replay(context, value),
      run: async tx => {
        await tx.$executeRaw(sql`SAVEPOINT rental_work_order_cost`);
        try { context.current(); const record = await this.core.commandWorkOrderCost(tenantId, id, action, input, tx); context.current();
          await tx.$executeRaw(sql`RELEASE SAVEPOINT rental_work_order_cost`);
          return { tenantId, workspaceId: context.workspaceId, actorId, id,
            receipt: { status: "committed", operationId: input.operationId, action, id, revision: record.revision } };
        } catch (error) {
          if (!(error instanceof BadRequestException || error instanceof ConflictException || error instanceof NotFoundException)) throw error;
          context.current(); await tx.$executeRaw(sql`ROLLBACK TO SAVEPOINT rental_work_order_cost`); await tx.$executeRaw(sql`RELEASE SAVEPOINT rental_work_order_cost`);
          return { tenantId, workspaceId: context.workspaceId, actorId, id,
            receipt: { status: "rejected", operationId: input.operationId, action, id, expectedRevision: input.expectedRevision, message: error.message } };
        }
      } }); context.current(); return original.receipt;
  }
}
