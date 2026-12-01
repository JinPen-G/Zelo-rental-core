/** 取得凭证原键绑定本人/空间/动作；可解释拒绝留收据，授权变化整体回滚，unknown不重做。 */
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { sqltag as sql } from "@prisma/client/runtime/library";
import { getRequestIdentity, getRequestLocationIds } from "@rental-os/platform-server/request-identity";
import type { RentalHttpApplications } from "./http-applications";
import { ACQUISITION_ACTIONS, acquisitionActionSchema, type AcquisitionAction, type AcquisitionReceipt } from "./asset-acquisitions";
import { assertAcquisitionAuthority } from "./mysql-asset-acquisitions";
interface Original { tenantId: string; workspaceId: string; actorId: string; id: string; receipt: Exclude<AcquisitionReceipt, { status: "unknown" }> }
export class RentalAssetAcquisitionApplication {
  constructor(private readonly core: RentalHttpApplications["core"], private readonly idempotent: RentalHttpApplications["idempotent"]) {}
  private context(tenantId: string, actorId: string, id: string, action: AcquisitionAction, operationId: string, write: boolean) {
    if (!ACQUISITION_ACTIONS.includes(action) || !/^[A-Za-z0-9_-]{1,128}$/u.test(operationId)
      || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu.test(id)) throw new BadRequestException("取得凭证原操作引用无效");
    const identity = structuredClone(getRequestIdentity()), locations = structuredClone(getRequestLocationIds()), workspaceId = identity?.workspaceId ?? "";
    const current = () => { if (actorId !== identity?.userId || !isDeepStrictEqual(identity, getRequestIdentity()) || !isDeepStrictEqual(locations, getRequestLocationIds()))
      throw new ForbiddenException("取得凭证身份或范围已变化"); assertAcquisitionAuthority(getRequestIdentity(), tenantId, workspaceId, write ? action : undefined); };
    current(); return { tenantId, workspaceId, actorId, id, action, operationId, current,
      key: createHash("sha256").update(JSON.stringify([workspaceId, actorId, operationId])).digest("hex") };
  }
  private async replay(context: ReturnType<RentalAssetAcquisitionApplication["context"]>, value: unknown): Promise<Original | undefined> {
    context.current(); const original = value as Original | undefined, receipt = original?.receipt;
    if (!original || original.tenantId !== context.tenantId || original.workspaceId !== context.workspaceId || original.actorId !== context.actorId
      || original.id !== context.id || !receipt || receipt.id !== context.id || receipt.action !== context.action || receipt.operationId !== context.operationId) return undefined;
    const revision = await this.core.assetAcquisitionReceiptRevision(context.tenantId, context.id, true);
    if (receipt.status === "committed") {
      if (!Number.isSafeInteger(receipt.revision) || receipt.revision < 1 || revision === null || revision < receipt.revision) return undefined;
    } else if (receipt.status !== "rejected" || !Number.isSafeInteger(receipt.expectedRevision) || receipt.expectedRevision < 0
      || typeof receipt.message !== "string" || revision === null && (context.action !== "save" || receipt.expectedRevision !== 0)) return undefined;
    context.current(); return original;
  }
  async read(tenantId: string, actorId: string, id: string, action: AcquisitionAction, operationId: string): Promise<AcquisitionReceipt> {
    const context = this.context(tenantId, actorId, id, action, operationId, false);
    await this.core.assetAcquisitionReceiptRevision(tenantId, id, action === "save"); context.current();
    const result = await this.idempotent.readReceipt({ tenantId, action: `asset_acquisition.${action}`, key: context.key, orderId: null,
      replay: value => this.replay(context, value) }); context.current(); return result?.receipt ?? { status: "unknown" };
  }
  async execute(tenantId: string, actorId: string, id: string, action: AcquisitionAction, value: unknown): Promise<AcquisitionReceipt> {
    if (!ACQUISITION_ACTIONS.includes(action)) throw new BadRequestException("取得凭证动作无效");
    const parsed = acquisitionActionSchema(action).safeParse(value);
    if (!parsed.success) throw new BadRequestException({ message: "取得凭证字段无效", issues: parsed.error.issues.map(issue => ({ field: issue.path.join("."), message: issue.message })) });
    const input = parsed.data, context = this.context(tenantId, actorId, id, action, input.operationId, true);
    await this.core.assetAcquisition(tenantId, id, action === "save" && input.expectedRevision === 0); context.current();
    const original = await this.idempotent.execute<Original>({ tenantId, action: `asset_acquisition.${action}`, key: context.key, fallbackKey: context.key,
      request: { tenantId, workspaceId: context.workspaceId, actorId, id, action, input }, replay: value => this.replay(context, value),
      run: async tx => {
        await tx.$executeRaw(sql`SAVEPOINT rental_acquisition_command`);
        try { context.current(); const record = await this.core.commandAssetAcquisition(tenantId, id, action, input, tx); context.current();
          await tx.$executeRaw(sql`RELEASE SAVEPOINT rental_acquisition_command`);
          return { tenantId, workspaceId: context.workspaceId, actorId, id,
            receipt: { status: "committed", operationId: input.operationId, action, id, revision: record.revision } };
        } catch (error) {
          if (!(error instanceof BadRequestException || error instanceof ConflictException || error instanceof NotFoundException)) throw error;
          context.current(); await tx.$executeRaw(sql`ROLLBACK TO SAVEPOINT rental_acquisition_command`); await tx.$executeRaw(sql`RELEASE SAVEPOINT rental_acquisition_command`);
          return { tenantId, workspaceId: context.workspaceId, actorId, id,
            receipt: { status: "rejected", operationId: input.operationId, action, id, expectedRevision: input.expectedRevision, message: error.message } };
        }
      } }); context.current(); return original.receipt;
  }
}
