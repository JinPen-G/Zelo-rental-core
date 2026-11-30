/** 档案修订复用原 Rental 幂等账；同键异参拒绝，原键读取核当前本人及资产范围，不重新提交。 */
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { sqltag as sql } from "@prisma/client/runtime/library";
import { getRequestIdentity, getRequestLocationIds } from "@rental-os/platform-server/request-identity";
import type { RentalHttpApplications } from "./http-applications";
import { assertAssetProfileAuthority } from "./mysql-asset-operating-profile";
import { SaveAssetOperatingProfileSchema, assetProfileId, ASSET_PROFILE_OPERATION_PATTERN, type RentalAssetOperatingProfileReceipt } from "./asset-operating-profile";
interface Original { tenantId: string; workspaceId: string; actorId: string; assetId: string; receipt: Exclude<RentalAssetOperatingProfileReceipt, { status: "unknown" }> }
export class RentalAssetOperatingProfileApplication {
  constructor(private readonly core: RentalHttpApplications["core"], private readonly idempotent: RentalHttpApplications["idempotent"]) {}
  private context(tenantId: string, actorId: string, assetId: string, operationId: string, write: boolean) {
    if (!assetProfileId.safeParse(assetId).success || !new RegExp(ASSET_PROFILE_OPERATION_PATTERN).test(operationId)) throw new BadRequestException("经营档案原引用无效");
    const identity = structuredClone(getRequestIdentity()), locations = structuredClone(getRequestLocationIds()), workspaceId = identity?.workspaceId ?? "";
    const current = () => {
      if (actorId !== identity?.userId || !isDeepStrictEqual(identity, getRequestIdentity()) || !isDeepStrictEqual(locations, getRequestLocationIds()))
        throw new ForbiddenException("经营档案身份或范围已变化");
      assertAssetProfileAuthority(getRequestIdentity(), tenantId, workspaceId, write);
    };
    current(); return { tenantId, actorId, workspaceId, assetId, current, key: createHash("sha256").update(JSON.stringify([workspaceId, actorId, operationId])).digest("hex") };
  }
  private async replay(context: ReturnType<RentalAssetOperatingProfileApplication["context"]>, operationId: string, value: unknown) {
    context.current(); const original = value as Original | undefined, receipt = original?.receipt;
    if (!original || original.tenantId !== context.tenantId || original.workspaceId !== context.workspaceId || original.actorId !== context.actorId
      || original.assetId !== context.assetId || !receipt || receipt.operationId !== operationId || receipt.assetId !== context.assetId) return undefined;
    const revision = await this.core.assetOperatingProfileReceiptRevision(context.tenantId, context.assetId);
    if (receipt.status === "committed") {
      if (!Number.isSafeInteger(receipt.revision) || receipt.revision < 1 || revision === null || revision < receipt.revision) return undefined;
    } else if (receipt.status !== "rejected" || !Number.isSafeInteger(receipt.expectedRevision) || receipt.expectedRevision < 0 || typeof receipt.message !== "string") return undefined;
    context.current(); return original;
  }
  async read(tenantId: string, actorId: string, assetId: string, operationId: string): Promise<RentalAssetOperatingProfileReceipt> {
    const context = this.context(tenantId, actorId, assetId, operationId, false);
    // 即使尚无收据，也核对原资产当前范围，不能将不存在和越权都返回unknown。
    await this.core.assetOperatingProfileReceiptRevision(tenantId, assetId); context.current();
    const original = await this.idempotent.readReceipt({ tenantId, action: "asset_operating_profile.save", key: context.key, orderId: null,
      replay: value => this.replay(context, operationId, value) });
    context.current(); return original?.receipt ?? { status: "unknown" };
  }
  async save(tenantId: string, actorId: string, assetId: string, value: unknown): Promise<RentalAssetOperatingProfileReceipt> {
    const parsed = SaveAssetOperatingProfileSchema.safeParse(value);
    if (!parsed.success) throw new BadRequestException({ message: "经营档案字段无效", issues: parsed.error.issues.map(issue => ({ field: issue.path.join("."), message: issue.message })) });
    const input = parsed.data, context = this.context(tenantId, actorId, assetId, input.operationId, true);
    // 越权和无效目标不能产生可回放的业务拒绝收据。
    await this.core.assetOperatingProfile(tenantId, assetId); context.current();
    const original = await this.idempotent.execute<Original>({ tenantId, action: "asset_operating_profile.save", key: context.key, fallbackKey: context.key,
      request: { tenantId, workspaceId: context.workspaceId, actorId, assetId, input },
      replay: value => this.replay(context, input.operationId, value), run: async tx => {
        await tx.$executeRaw(sql`SAVEPOINT rental_asset_operating_profile_command`);
        try {
          context.current(); const after = await this.core.saveAssetOperatingProfile(tenantId, assetId, input, tx); context.current();
          await tx.$executeRaw(sql`RELEASE SAVEPOINT rental_asset_operating_profile_command`);
          return { tenantId, workspaceId: context.workspaceId, actorId, assetId,
            receipt: { status: "committed", operationId: input.operationId, assetId, revision: after.revision } };
        } catch (error) {
          // 授权失效必须回滚整笔，不转成可持久化的资料拒绝。
          if (!(error instanceof BadRequestException || error instanceof ConflictException || error instanceof NotFoundException)) throw error;
          context.current();
          await tx.$executeRaw(sql`ROLLBACK TO SAVEPOINT rental_asset_operating_profile_command`);
          await tx.$executeRaw(sql`RELEASE SAVEPOINT rental_asset_operating_profile_command`);
          return { tenantId, workspaceId: context.workspaceId, actorId, assetId,
            receipt: { status: "rejected", operationId: input.operationId, assetId, expectedRevision: input.expectedRevision, message: error.message } };
        }
      } });
    context.current(); return original.receipt;
  }
}
