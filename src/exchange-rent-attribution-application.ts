/** Same-key confirmation of the frozen, already applied exchange fee. Recovery
 * checks current original objects without requiring the Pro feature to remain enabled. */
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import { sqltag as sql } from "@prisma/client/runtime/library";
import { getRequestIdentity, getRequestLocationIds } from "@rental-os/platform-server/request-identity";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { RentalHttpApplications } from "./http-applications";
import { assetProfileId } from "./asset-operating-profile";
import { RENTAL_REVENUE_VIEW } from "./order-rent-basis";
import { RENTAL_REVENUE_CONFIRM, rentOperationId } from "./order-rent-confirmation";
import { confirmExchangeRentSchema, exchangeRentReceiptSchema, type ExchangeRentReceipt } from "./exchange-rent-attribution";

type RecordedReceipt = Exclude<ExchangeRentReceipt, { status: "unknown" }>;
const action = "order.original_rent.confirm_exchange";

export class RentalExchangeRentAttributionApplication {
  constructor(private readonly core: RentalHttpApplications["core"], private readonly idempotent: RentalHttpApplications["idempotent"]) {}

  private context(tenantId: string, actorId: string, orderId: string, operationId: string) {
    if (!assetProfileId.safeParse(orderId).success || !rentOperationId.safeParse(operationId).success)
      throw new BadRequestException("原归集操作引用无效");
    const identity = structuredClone(getRequestIdentity()), locations = structuredClone(getRequestLocationIds());
    const workspaceId = identity?.workspaceId;
    const current = (write = false) => {
      const has = (code: string) => identity?.permissions?.some(value => value === code || value === "*");
      if (!workspaceId || identity?.tenantId !== tenantId || identity.userId !== actorId || identity.isSaasAdmin
        || !["staff", "operator"].includes(identity.audience ?? "") || !has("rental-os:order:view") || !has(RENTAL_REVENUE_VIEW)
        || !(has("rental-core:asset:view") || has("rental-core:asset:manage")) || write && !has(RENTAL_REVENUE_CONFIRM)
        || !isDeepStrictEqual(identity, getRequestIdentity()) || !isDeepStrictEqual(locations, getRequestLocationIds()))
        throw new ForbiddenException("原归集身份或范围不符");
    };
    current();
    const key = createHash("sha256").update(JSON.stringify([workspaceId, actorId, operationId])).digest("hex");
    const replay = async (value: unknown) => {
      current();
      const parsed = exchangeRentReceiptSchema.safeParse(value);
      if (!parsed.success || parsed.data.status === "unknown" || parsed.data.orderId !== orderId || parsed.data.operationId !== operationId)
        return undefined;
      const original = parsed.data;
      const found = await this.core.verifyExchangeRentReceipt(tenantId, orderId, original);
      current();
      return found ? original : undefined;
    };
    return { current, key, replay, workspaceId };
  }

  async execute(tenantId: string, actorId: string, orderId: string, exchangeId: string, value: unknown): Promise<RecordedReceipt> {
    const parsed = confirmExchangeRentSchema.safeParse(value);
    if (!parsed.success || !assetProfileId.safeParse(exchangeId).success) throw new BadRequestException("换货费用归属参数无效");
    const input = parsed.data, { operationId, previewToken } = input;
    const context = this.context(tenantId, actorId, orderId, operationId);
    context.current(true);
    return this.idempotent.execute<RecordedReceipt>({ tenantId, action, orderId, key: context.key, fallbackKey: context.key,
      request: { orderId, exchangeId, actorId, workspaceId: context.workspaceId, input }, replay: context.replay,
      run: async tx => {
        await tx.$executeRaw(sql`SAVEPOINT rental_confirm_exchange_rent`);
        try {
          context.current(true);
          await this.core.confirmExchangeRentAttribution(tenantId, orderId, exchangeId, input, tx);
          context.current(true);
          await tx.$executeRaw(sql`RELEASE SAVEPOINT rental_confirm_exchange_rent`);
          return { status: "committed", orderId, exchangeId, operationId, previewToken };
        } catch (error) {
          if (!(error instanceof ConflictException || error instanceof NotFoundException || error instanceof BadRequestException)) throw error;
          context.current(true);
          await tx.$executeRaw(sql`ROLLBACK TO SAVEPOINT rental_confirm_exchange_rent`);
          await tx.$executeRaw(sql`RELEASE SAVEPOINT rental_confirm_exchange_rent`);
          return { status: "rejected", orderId, exchangeId, operationId, message: error.message.slice(0, 500) };
        }
      }
    });
  }

  async read(tenantId: string, actorId: string, orderId: string, operationId: string): Promise<ExchangeRentReceipt> {
    const context = this.context(tenantId, actorId, orderId, operationId);
    await this.core.verifyExchangeRentReceipt(tenantId, orderId);
    const original = await this.idempotent.readReceipt({ tenantId, action, orderId, key: context.key, replay: context.replay });
    context.current();
    return original ?? { status: "unknown" };
  }
}
