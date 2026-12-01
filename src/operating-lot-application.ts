/** 经营批次原键绑定本人/空间/动作；可解释拒绝留收据，授权变化整体回滚，unknown不重做。 */
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { sqltag as sql } from "@prisma/client/runtime/library";
import { getRequestIdentity, getRequestLocationIds } from "@rental-os/platform-server/request-identity";
import type { RentalHttpApplications } from "./http-applications";
import { LOT_ACTIONS, lotActionSchema, type LotAction, type LotReceipt } from "./operating-lots";
import { assertLotAuthority } from "./mysql-operating-lots";
interface Original { tenantId: string; workspaceId: string; actorId: string; id: string; receipt: Exclude<LotReceipt, { status: "unknown" }> }
export class RentalOperatingLotApplication {
  constructor(private readonly core: RentalHttpApplications["core"], private readonly idempotent: RentalHttpApplications["idempotent"]) {}
  private context(tenantId: string, actorId: string, id: string, action: LotAction, operationId: string, write: boolean) {
    if (!LOT_ACTIONS.includes(action) || !/^[A-Za-z0-9_-]{1,128}$/u.test(operationId)
      || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu.test(id)) throw new BadRequestException("经营批次原操作引用无效");
    const identity = structuredClone(getRequestIdentity()), locations = structuredClone(getRequestLocationIds()), workspaceId = identity?.workspaceId ?? "";
    const current = () => { if (actorId !== identity?.userId || !isDeepStrictEqual(identity, getRequestIdentity()) || !isDeepStrictEqual(locations, getRequestLocationIds()))
      throw new ForbiddenException("经营批次身份或范围已变化"); assertLotAuthority(getRequestIdentity(), tenantId, workspaceId, write); };
    current(); return { tenantId, workspaceId, actorId, id, action, operationId, current,
      key: createHash("sha256").update(JSON.stringify([workspaceId, actorId, operationId])).digest("hex") };
  }
  private async replay(context: ReturnType<RentalOperatingLotApplication["context"]>, value: unknown): Promise<Original | undefined> {
    context.current(); const original = value as Original | undefined, receipt = original?.receipt;
    if (!original || original.tenantId !== context.tenantId || original.workspaceId !== context.workspaceId || original.actorId !== context.actorId
      || original.id !== context.id || !receipt || receipt.id !== context.id || receipt.action !== context.action || receipt.operationId !== context.operationId) return undefined;
    const revision = await this.core.operatingLotReceiptRevision(context.tenantId, context.id, true);
    if (receipt.status === "committed") {
      if (!Number.isSafeInteger(receipt.revision) || receipt.revision < 1 || revision === null || revision < receipt.revision || !Array.isArray(receipt.createdIds) || receipt.createdIds.length < 1 || receipt.createdIds.length > 10
        || new Set(receipt.createdIds).size !== receipt.createdIds.length
        || receipt.createdIds.some(id => typeof id !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu.test(id))
        || (context.action === "register" ? receipt.revision !== 1 || receipt.createdIds.length !== 1 || receipt.createdIds[0] !== context.id
          : receipt.revision !== 2 || receipt.createdIds.includes(context.id))) return undefined;
    } else if (receipt.status !== "rejected" || !Number.isSafeInteger(receipt.expectedRevision) || receipt.expectedRevision < 0
      || typeof receipt.message !== "string" || revision === null && (context.action !== "register" || receipt.expectedRevision !== 0)) return undefined;
    context.current(); return original;
  }
  async read(tenantId: string, actorId: string, id: string, action: LotAction, operationId: string): Promise<LotReceipt> {
    const context = this.context(tenantId, actorId, id, action, operationId, false);
    await this.core.operatingLotReceiptRevision(tenantId, id, action === "register"); context.current();
    const result = await this.idempotent.readReceipt({ tenantId, action: `operating_lot.${action}`, key: context.key, orderId: null,
      replay: value => this.replay(context, value) }); context.current(); return result?.receipt ?? { status: "unknown" };
  }
  async execute(tenantId: string, actorId: string, id: string, action: LotAction, value: unknown): Promise<LotReceipt> {
    if (!LOT_ACTIONS.includes(action)) throw new BadRequestException("经营批次动作无效");
    const parsed = lotActionSchema(action).safeParse(value);
    if (!parsed.success) throw new BadRequestException({ message: "经营批次字段无效", issues: parsed.error.issues.map(issue => ({ field: issue.path.join("."), message: issue.message })) });
    const input = parsed.data, context = this.context(tenantId, actorId, id, action, input.operationId, true);
    await this.core.operatingLot(tenantId, id, action === "register" && input.expectedRevision === 0); context.current();
    const original = await this.idempotent.execute<Original>({ tenantId, action: `operating_lot.${action}`, key: context.key, fallbackKey: context.key,
      request: { tenantId, workspaceId: context.workspaceId, actorId, id, action, input }, replay: value => this.replay(context, value),
      run: async tx => {
        await tx.$executeRaw(sql`SAVEPOINT rental_operating_lot_command`);
        try { context.current(); const result = await this.core.commandOperatingLot(tenantId, id, action, input, tx); context.current();
          await tx.$executeRaw(sql`RELEASE SAVEPOINT rental_operating_lot_command`);
          return { tenantId, workspaceId: context.workspaceId, actorId, id,
            receipt: { status: "committed", operationId: input.operationId, action, id, revision: result.revision, createdIds: result.createdIds } };
        } catch (error) {
          if (!(error instanceof BadRequestException || error instanceof ConflictException || error instanceof NotFoundException)) throw error;
          context.current(); await tx.$executeRaw(sql`ROLLBACK TO SAVEPOINT rental_operating_lot_command`); await tx.$executeRaw(sql`RELEASE SAVEPOINT rental_operating_lot_command`);
          return { tenantId, workspaceId: context.workspaceId, actorId, id,
            receipt: { status: "rejected", operationId: input.operationId, action, id, expectedRevision: input.expectedRevision, message: error.message } };
        }
      } }); context.current(); return original.receipt;
  }
}
