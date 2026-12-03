import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import { sqltag as sql } from "@prisma/client/runtime/library";
import { getRequestIdentity, getRequestLocationIds } from "@rental-os/platform-server/request-identity";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { RentalHttpApplications } from "./http-applications";
import { assetProfileId } from "./asset-operating-profile";
import { RENTAL_REVENUE_VIEW } from "./order-rent-basis";
import { rentOperationId } from "./order-rent-confirmation";
import { RENT_CASH_FINANCE_READ } from "./confirmed-rent-cash";
import { RENT_CASH_RECONCILE, rentCashCommandSchema, rentCashReceiptSchema, type RentCashReceipt } from "./rent-cash-reconciliation";

type RecordedReceipt = Exclude<RentCashReceipt, { status: "unknown" }>;
const action = "order.original_rent.reconcile_cash";

export class RentalRentCashReconciliationApplication {
  constructor(private readonly core: RentalHttpApplications["core"], private readonly idempotent: RentalHttpApplications["idempotent"]) {}

  private context(tenantId: string, actorId: string, orderId: string, operationId: string) {
    if (!assetProfileId.safeParse(orderId).success || !rentOperationId.safeParse(operationId).success)
      throw new BadRequestException("原资金归属操作引用无效");
    const identity = structuredClone(getRequestIdentity()), locations = structuredClone(getRequestLocationIds());
    const workspaceId = identity?.workspaceId;
    const current = (write = false) => {
      const has = (code: string) => identity?.permissions?.some(value => value === code || value === "*");
      if (!workspaceId || identity?.tenantId !== tenantId || identity.userId !== actorId || identity.isSaasAdmin
        || !["staff", "operator"].includes(identity.audience ?? "") || !has("rental-os:order:view") || !has(RENTAL_REVENUE_VIEW)
        || !RENT_CASH_FINANCE_READ.some(has) || !(has("rental-core:asset:view") || has("rental-core:asset:manage"))
        || write && !has(RENT_CASH_RECONCILE)
        || !isDeepStrictEqual(identity, getRequestIdentity()) || !isDeepStrictEqual(locations, getRequestLocationIds()))
        throw new ForbiddenException("原资金归属身份或范围不符");
    };
    current();
    const key = createHash("sha256").update(JSON.stringify([workspaceId, actorId, operationId])).digest("hex");
    const replay = async (value: unknown) => {
      current();
      const parsed = rentCashReceiptSchema.safeParse(value);
      if (!parsed.success || parsed.data.status === "unknown" || parsed.data.orderId !== orderId || parsed.data.operationId !== operationId)
        return undefined;
      const original = parsed.data;
      const found = await this.core.verifyRentCashReceipt(tenantId, orderId, original.status === "committed" ? original : undefined);
      current();
      return found ? original : undefined;
    };
    return { current, key, replay, workspaceId };
  }

  async execute(tenantId: string, actorId: string, orderId: string, value: unknown): Promise<RecordedReceipt> {
    const parsed = rentCashCommandSchema.safeParse(value);
    if (!parsed.success) throw new BadRequestException("原资金归属参数无效");
    const input = parsed.data, { kind, operationId } = input;
    const context = this.context(tenantId, actorId, orderId, operationId);
    context.current(true);
    return this.idempotent.execute<RecordedReceipt>({ tenantId, action, orderId, key: context.key, fallbackKey: context.key,
      request: { orderId, actorId, workspaceId: context.workspaceId, input }, replay: context.replay,
      run: async tx => {
        await tx.$executeRaw(sql`SAVEPOINT rental_reconcile_rent_cash`);
        try {
          context.current(true);
          const entryId = await this.core.reconcileOriginalRentCash(tenantId, orderId, input, tx);
          context.current(true);
          await tx.$executeRaw(sql`RELEASE SAVEPOINT rental_reconcile_rent_cash`);
          return { status: "committed", orderId, kind, operationId, entryId };
        } catch (error) {
          if (!(error instanceof ConflictException || error instanceof NotFoundException || error instanceof BadRequestException)) throw error;
          context.current(true);
          await tx.$executeRaw(sql`ROLLBACK TO SAVEPOINT rental_reconcile_rent_cash`);
          await tx.$executeRaw(sql`RELEASE SAVEPOINT rental_reconcile_rent_cash`);
          return { status: "rejected", orderId, kind, operationId, message: error.message.slice(0, 500) };
        }
      }
    });
  }

  async read(tenantId: string, actorId: string, orderId: string, operationId: string): Promise<RentCashReceipt> {
    const context = this.context(tenantId, actorId, orderId, operationId);
    await this.core.verifyRentCashReceipt(tenantId, orderId);
    const original = await this.idempotent.readReceipt({ tenantId, action, orderId, key: context.key, replay: context.replay });
    context.current();
    return original ?? { status: "unknown" };
  }
}
