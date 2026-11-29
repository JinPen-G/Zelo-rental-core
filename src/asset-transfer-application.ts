/** 调拨动作与原 Rental 幂等账同事务。本人原键核对不重做动作，unknown不证明可重发。 */
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Prisma } from "@prisma/client";
import { sqltag as sql } from "@prisma/client/runtime/library";
import { getRequestIdentity, getRequestLocationIds } from "@rental-os/platform-server/request-identity";
import type { RentalHttpApplications } from "./http-applications";
import { ASSET_TRANSFER_ACTIONS, type AssetTransferAction, type RentalAssetTransfer, type RentalAssetTransferCommand,
  type RentalAssetTransferReceipt } from "./asset-transfers";
import { assertAssetTransferAuthority } from "./mysql-asset-transfers";
import { assertAssetControlCommand } from "./asset-control-policy";
interface OriginalTransferReceipt {
  tenantId: string; workspaceId: string; actorUserId: string; targetId: string;
  /** 创建被拒也可能含地点名称；回读继续要求原两端当前权限。 */
  locationIds?: string[];
  receipt: Exclude<RentalAssetTransferReceipt, { status: "unknown" }>;
}
export class RentalAssetTransferApplication {
  constructor(private readonly core: RentalHttpApplications["core"], private readonly idempotent: RentalHttpApplications["idempotent"]) {}
  private context(tenantId: string, actorId: string, action: AssetTransferAction, operationId: string, targetId: string, write: boolean) {
    if (!ASSET_TRANSFER_ACTIONS.includes(action) || !/^[A-Za-z0-9_-]{1,128}$/u.test(operationId)
      || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,190}$/u.test(targetId)) throw new BadRequestException("调拨原操作引用无效");
    const identity = structuredClone(getRequestIdentity()), workspaceId = identity?.workspaceId ?? "";
    const current = () => {
      if (actorId !== identity?.userId || !isDeepStrictEqual(identity, getRequestIdentity())) throw new ForbiddenException("调拨身份已变化");
      assertAssetTransferAuthority(getRequestIdentity(), tenantId, workspaceId, write ? action === "dispatch" ? "dispatch" : "receive" : "read");
    };
    current(); return { tenantId, workspaceId, actorUserId: actorId, targetId, current,
      key: createHash("sha256").update(JSON.stringify([workspaceId, actorId, operationId])).digest("hex"), action: `asset_transfer.${action}` };
  }
  private async replay(context: ReturnType<RentalAssetTransferApplication["context"]>, action: AssetTransferAction, operationId: string, value: unknown) {
    context.current(); const original = value as OriginalTransferReceipt | undefined, receipt = original?.receipt;
    if (!original || original.tenantId !== context.tenantId || original.workspaceId !== context.workspaceId
      || original.actorUserId !== context.actorUserId || original.targetId !== context.targetId || !receipt
      || receipt.operationId !== operationId || receipt.action !== action) return undefined;
    if (action === "dispatch") {
      const locations = getRequestLocationIds();
      if (!Array.isArray(original.locationIds) || original.locationIds.length !== 2
        || locations !== undefined && original.locationIds.some(id => !locations.includes(id))) return undefined;
    }
    if (receipt.status === "rejected") {
      if (receipt.targetId !== context.targetId || !Number.isSafeInteger(receipt.expectedRevision) || receipt.expectedRevision < 0) return undefined;
      if (action === "dispatch") {
        if (!(await this.core.assetTransferOptions(context.tenantId)).assets.some(row => row.id === context.targetId)) return undefined;
      } else if (!(await this.core.listAssetTransfers(context.tenantId)).some(row => row.id === context.targetId)) return undefined;
    } else if (receipt.status === "committed") {
      const current = (await this.core.listAssetTransfers(context.tenantId, action === "dispatch" ? context.targetId : undefined))
        .find(row => row.id === receipt.objectId);
      if (!current || current.tenantId !== context.tenantId || current.workspaceId !== context.workspaceId
        || !Number.isSafeInteger(receipt.revision) || receipt.revision < 1 || current.revision < receipt.revision
        || action !== "dispatch" && current.id !== context.targetId) return undefined;
    } else return undefined;
    context.current(); return receipt;
  }
  async read(tenantId: string, actorId: string, action: AssetTransferAction, operationId: string, targetId: string): Promise<RentalAssetTransferReceipt> {
    const context = this.context(tenantId, actorId, action, operationId, targetId, false);
    const result = await this.idempotent.readReceipt({ tenantId, action: context.action, key: context.key, orderId: null,
      replay: response => this.replay(context, action, operationId, response) });
    context.current(); return result ?? { status: "unknown" };
  }
  async execute(tenantId: string, actorId: string, action: AssetTransferAction, targetId: string, value: RentalAssetTransferCommand,
    run: (tx: Prisma.TransactionClient) => Promise<RentalAssetTransfer>): Promise<RentalAssetTransferReceipt> {
    const input = structuredClone(value), context = this.context(tenantId, actorId, action, input.operationId, targetId, true);
    assertAssetControlCommand(input, input.expectedRevision);
    const dispatch = input as RentalAssetTransferCommand & { fromLocationId?: string; toLocationId?: string };
    const locationIds = action === "dispatch" ? [dispatch.fromLocationId, dispatch.toLocationId] : undefined;
    if (locationIds?.some(id => typeof id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,190}$/u.test(id)))
      throw new BadRequestException("调拨来源与目的地点无效");
    const result = await this.idempotent.execute<OriginalTransferReceipt>({ tenantId, action: context.action, key: context.key,
      fallbackKey: context.key, request: { tenantId, workspaceId: context.workspaceId, actorId, action, targetId, input },
      run: async tx => {
        await tx.$executeRaw(sql`SAVEPOINT rental_asset_transfer_command`);
        try {
          context.current(); const after = await run(tx); context.current();
          await tx.$executeRaw(sql`RELEASE SAVEPOINT rental_asset_transfer_command`);
          return { tenantId, workspaceId: context.workspaceId, actorUserId: actorId, targetId, locationIds: locationIds as string[] | undefined,
            receipt: { status: "committed", operationId: input.operationId, action, objectId: after.id, revision: after.revision } };
        } catch (error) {
          if (!(error instanceof BadRequestException || error instanceof ConflictException || error instanceof ForbiddenException || error instanceof NotFoundException)) throw error;
          await tx.$executeRaw(sql`ROLLBACK TO SAVEPOINT rental_asset_transfer_command`);
          await tx.$executeRaw(sql`RELEASE SAVEPOINT rental_asset_transfer_command`);
          return { tenantId, workspaceId: context.workspaceId, actorUserId: actorId, targetId, locationIds: locationIds as string[] | undefined,
            receipt: { status: "rejected", operationId: input.operationId, action, targetId, expectedRevision: input.expectedRevision, message: error.message } };
        }
      }, replay: async response => await this.replay(context, action, input.operationId, response) ? response as OriginalTransferReceipt : undefined });
    context.current();
    if (result.receipt.status === "rejected") throw new ConflictException({ code: "rental_asset_transfer_write_rejected",
      operationId: input.operationId, message: result.receipt.message });
    return result.receipt;
  }
}
