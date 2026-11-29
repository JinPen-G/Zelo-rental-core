/** 管控专用文件参加者：原主体/空间/资产范围在同一事务核对。
 * 公共文件应用独占会话、冻结和激活；本模块不派工、不验收、不释放库存或删除历史证据。 */
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import type { Prisma, PrismaClient } from "@prisma/client";
import { AsyncLocalStorage } from "node:async_hooks";
import type { SystemUserRow } from "@rental-os/platform-contracts";
import type { CompleteFileUploadRequest, FileAssetSummary } from "@rental-os/platform-contracts/files";
import { frozenFileContentHash } from "@rental-os/platform-contracts/file-content-binding";
import { requestFingerprint } from "@rental-os/platform-contracts/request-fingerprint";
import { FileStorageApplication, type FileStorageApplicationParticipants, type FileStorageAuthority, type FileStorageOwner, type FileAssetAuthorityContext } from "@rental-os/platform-server/files";
import { PlatformOperationLogService, type OperationLogInput } from "@rental-os/platform-server/operation-log";
import { getRequestIdentity, runWithRequestIdentity, type RequestIdentity } from "@rental-os/platform-server/request-identity";
import { prismaRuntime } from "@rental-os/platform-server/prisma-runtime";
import type { TenantIntegrationService } from "@rental-os/platform-server/tenant-integration";
import { resolveUserBusinessLocationScope } from "./business-location-scope";
import { assertRentalBusinessTenantAccessAfterLock, hasRentalBusinessTenantFence } from "./mysql-business-fence";
import { assertAssetControlAuthority } from "./mysql-asset-controls";
import type { RentalFileWorkspaceAuthority } from "./file-application-participant";
import type { RentalCoreFactRepository } from "./mysql-core-facts";
import { ASSET_CONTROL_EVIDENCE_BINDING as binding, type AssetControlEvidenceFile, type AssetControlEvidenceObservation,
  type CreateAssetControlEvidenceRequest } from "./asset-control-evidence";

export type AssetControlFileFacts = Pick<RentalCoreFactRepository<Prisma.TransactionClient>, "readFileAssetControl">;
type Store = Pick<PrismaClient, "$transaction" | "fileAsset" | "fileUploadSession">;
type Actor = RequestIdentity & { workspaceId: string; permissions: readonly string[];
  locationScope: { mode: "all" | "selected"; locationIds: string[] } };
const metadata = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const isBinding = (value: { businessModule: string; businessType: string; uploadScene: string }) =>
  value.businessModule === binding.businessModule && value.businessType === binding.businessType && value.uploadScene === binding.uploadScene;
const summary = (row: Pick<FileAssetSummary, "id" | "fileName" | "mimeType" | "sizeBytes" | "uploadedBy" | "createdAt">): AssetControlEvidenceFile => ({
  id: row.id, fileName: row.fileName, mimeType: row.mimeType, sizeBytes: row.sizeBytes, uploadedBy: row.uploadedBy, createdAt: row.createdAt
});
const originalKey = (key: string) => {
  if (typeof key !== "string" || !/^[A-Za-z0-9_-]{1,128}$/u.test(key)) throw new BadRequestException("管控附件原操作号无效");
  return key;
};
class ControlEvidenceStorage extends FileStorageApplication<FileStorageOwner, Prisma.TransactionClient> {
  constructor(participants: FileStorageApplicationParticipants<Prisma.TransactionClient>, authority: FileStorageAuthority<FileStorageOwner, Prisma.TransactionClient>,
    private readonly beforeDispatch: () => Promise<void>) { super(participants, [authority]); }
  protected override async objectRequest(url: string, init: RequestInit) {
    if (init.method === "PUT") await this.beforeDispatch();
    return super.objectRequest(url, init);
  }
}

export class RentalAssetControlFileApplication {
  private readonly active = new WeakMap<Prisma.TransactionClient, Actor>();
  private readonly completions = new AsyncLocalStorage<{ tenantId: string; controlId: string; resultOnly: boolean }>();
  private readonly files: FileStorageApplication<FileStorageOwner, Prisma.TransactionClient>;
  constructor(private readonly store: Store, private readonly auth: RentalFileWorkspaceAuthority,
    private readonly facts: AssetControlFileFacts,
    integrations: Pick<TenantIntegrationService, "runtimeConfig" | "assertEnabledInTransaction">) {
    const authority: FileStorageAuthority<FileStorageOwner, Prisma.TransactionClient> = {
      binding, authorityKey: tenantId => this.identityKey(this.actor(tenantId)), isTenantSharedBinding: () => false,
      assertUpload: (context, tx) => this.withActor(context.tenantId, tx, async (database, actor) => {
        this.owner(actor, context.request, context.owner, true);
        const control = await this.facts.readFileAssetControl(actor.tenantId, context.request.businessId, database);
        assertAssetControlAuthority(actor, actor.tenantId, actor.workspaceId, "manage");
        if (control.status !== "active") throw new ConflictException("已结束的管控不能新上传附件");
      }),
      assertAsset: (context, tx) => this.assertAsset(context, tx),
      assertReplay: (context, asset) => {
        if (metadata(asset.metadata).assetControlDescriptionHash !== context.request.metadata?.assetControlDescriptionHash)
          throw new ConflictException("原操作号已绑定其他附件内容");
      },
      beforeActivate: async (context, tx) => {
        if (!context.contentHash || context.contentHash !== metadata(context.asset.metadata).assetControlContentHash)
          throw new ConflictException("附件实际内容与原上传声明不一致");
        await this.assertAsset(context, tx);
      },
      afterActivate: (context, tx) => new PlatformOperationLogService(tx).record({ tenantId: context.tenantId,
        action: "rental.asset_control.evidence.attach", targetType: "rental_asset_control", targetId: context.asset.businessId!,
        userId: context.owner?.actorUserId, requireSuccess: true,
        detail: "保存管控原附件", metadata: { fileAssetId: context.asset.id, sessionId: context.session.id } }).then(() => undefined)
    };
    this.files = new ControlEvidenceStorage({ store, transaction: work => this.transaction(work),
      runtimeConfig: (tenantId, provider, options) => integrations.runtimeConfig("file", tenantId, provider as never, options),
      assertEnabled: (tx, tenantId, config) => integrations.assertEnabledInTransaction(tx, tenantId, "file", config.provider, { configRevision: config.revision }),
      allowSimulation: false, excludedUploadScene: undefined,
      isUniqueConflict: error => error instanceof prismaRuntime.PrismaClientKnownRequestError && error.code === "P2002",
      recordAudit: input => {
        if (!("targetId" in input)) throw new ServiceUnavailableException("管控附件清理由原宿主统一处理");
        return this.audit(input);
      }
    }, authority, async () => {
      const completion = this.completions.getStore();
      if (!completion || completion.resultOnly) throw new ConflictException("原附件结果核对不能再次派发文件");
      await this.withActor(completion.tenantId, undefined, async (tx, actor) => {
        assertAssetControlAuthority(actor, actor.tenantId, actor.workspaceId, "manage");
        const control = await this.facts.readFileAssetControl(actor.tenantId, completion.controlId, tx);
        if (control.status !== "active") throw new ConflictException("已结束的管控不能派发新附件");
      });
      // 原PUT一旦开始，后继只归档该冻结目标；失应答不赋予再次派发许可。
      completion.resultOnly = true;
    });
  }
  private actor(tenantId?: string): Actor {
    const value = getRequestIdentity();
    if (!value?.tenantId || tenantId && value.tenantId !== tenantId || !value.userId || !value.workspaceId || value.isSaasAdmin
      || !["operator", "staff"].includes(value.audience ?? "") || !value.dataScope || !Array.isArray(value.permissions)
      || !value.accessSession?.sessionId || !Number.isSafeInteger(value.accessSession.expiresAt)
      || value.accessSession.expiresAt <= Math.floor(Date.now() / 1000)
      || !value.locationScope || !["all", "selected"].includes(value.locationScope.mode) || !Array.isArray(value.locationScope.locationIds)
      || value.locationScope.mode === "selected" && !value.locationScope.locationIds.length)
      throw new ForbiddenException("管控附件当前会话或空间范围不可用");
    assertAssetControlAuthority(value, value.tenantId, value.workspaceId, "read");
    return structuredClone(value) as Actor;
  }
  private identityKey(value: Actor) {
    return requestFingerprint({ tenantId: value.tenantId, userId: value.userId, workspaceId: value.workspaceId,
      audience: value.audience, staffApi: value.staffApi, accessSession: value.accessSession, isSaasAdmin: value.isSaasAdmin,
      isPlatformAdmin: Boolean(value.isPlatformAdmin), permissions: [...value.permissions].sort(), dataScope: value.dataScope,
      organizationId: value.organizationId, locationScope: { mode: value.locationScope.mode, locationIds: [...value.locationScope.locationIds].sort() } });
  }
  private async current(user: SystemUserRow, tx: Prisma.TransactionClient, original: Actor) {
    if (!user.isActive || user.mustChangePassword || user.isSaasAdmin || user.id !== original.userId || user.tenantId !== original.tenantId)
      throw new ForbiddenException("管控附件主体已变化");
    const locationScope = await resolveUserBusinessLocationScope(user, original.workspaceId, user.locationScope ?? original.locationScope, tx);
    const value: Actor = { ...original, permissions: [...user.permissions], dataScope: user.dataScope,
      organizationId: user.organizationId, isPlatformAdmin: user.isPlatformAdmin, locationScope };
    if (this.identityKey(value) !== this.identityKey(original)) throw new ForbiddenException("管控附件当前授权已变化");
    return value;
  }
  private transaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    const original = this.actor();
    return this.store.$transaction(async tx => {
      const lease = await this.auth.lockRequestWorkspaceAccess(tx);
      await assertRentalBusinessTenantAccessAfterLock(tx, original.tenantId);
      const actor = await this.current(lease.user, tx, original); this.active.set(tx, actor);
      const consume = async () => {
        const result = await work(tx);
        await this.current(await lease.revalidate(), tx, original);
        await assertRentalBusinessTenantAccessAfterLock(tx, original.tenantId);
        if (this.identityKey(this.actor()) !== this.identityKey(original)) throw new ForbiddenException("管控附件请求身份已变化");
        return result;
      };
      try { return await (hasRentalBusinessTenantFence() ? consume() : runWithRequestIdentity(actor, consume)); }
      finally { this.active.delete(tx); }
    });
  }
  private withActor<T>(tenantId: string, tx: Prisma.TransactionClient | undefined, work: (tx: Prisma.TransactionClient, actor: Actor) => Promise<T>): Promise<T> {
    if (!tx) return this.transaction(database => this.withActor(tenantId, database, work));
    const actor = this.active.get(tx);
    if (!actor || this.identityKey(actor) !== this.identityKey(this.actor(tenantId))) throw new ForbiddenException("缺少管控附件同事务主体租约");
    return work(tx, actor);
  }
  private owner(actor: Actor, value: { businessModule: string; businessType: string; businessId?: string | null; uploadScene: string }, owner: FileStorageOwner | undefined, uploader: boolean) {
    if (!isBinding(value) || !owner || !value.businessId || value.businessId !== owner.businessId || owner.workspaceId !== actor.workspaceId
      || owner.businessType !== binding.businessType || owner.uploadScene !== binding.uploadScene || uploader && owner.actorUserId !== actor.userId)
      throw new ForbiddenException("管控附件原对象或上传者不匹配");
  }
  private assertAsset(context: FileAssetAuthorityContext<FileStorageOwner>, tx?: Prisma.TransactionClient) {
    return this.withActor(context.tenantId, tx, async (database, actor) => {
      this.owner(actor, context.asset, context.owner, context.operation !== "download");
      if (context.asset.tenantId !== actor.tenantId || metadata(context.asset.metadata).workspaceId !== actor.workspaceId
        || context.operation !== "download" && context.asset.uploadedBy !== actor.userId) throw new ForbiddenException("附件不属于当前管控范围");
      const control = await this.facts.readFileAssetControl(actor.tenantId, context.asset.businessId!, database);
      if (context.operation !== "download") {
        assertAssetControlAuthority(actor, actor.tenantId, actor.workspaceId, "manage");
        // 已冻结内容仅归档原结果；关闭管控不能把已派发的原结果变成新上传。
        if (control.status !== "active" && !(context.operation === "complete" && this.completions.getStore()?.resultOnly
          && (context.asset.status === "active" || frozenFileContentHash(context.asset))))
          throw new ConflictException("已结束的管控不能派发新附件");
      }
    });
  }
  private boundOwner(tenantId: string, controlId: string, uploader = true): FileStorageOwner {
    const actor = this.actor(tenantId);
    return { businessType: binding.businessType, businessId: controlId, uploadScene: binding.uploadScene,
      workspaceId: actor.workspaceId, ...(uploader ? { actorUserId: actor.userId } : {}) };
  }
  async create(tenantId: string, controlId: string, value: CreateAssetControlEvidenceRequest) {
    const input = structuredClone(value); originalKey(input.idempotencyKey);
    if (Object.keys(input).some(key => !["idempotencyKey", "fileName", "mimeType", "sizeBytes", "contentHash"].includes(key))
      || !/^[a-f0-9]{64}$/u.test(input.contentHash) || !["image/jpeg", "image/png", "image/webp", "application/pdf"].includes(input.mimeType))
      throw new BadRequestException("管控附件描述或内容摘要无效");
    const descriptionHash = requestFingerprint({ controlId, fileName: input.fileName.trim(), mimeType: input.mimeType,
      sizeBytes: input.sizeBytes, contentHash: input.contentHash });
    return this.files.createUploadSession(tenantId, { ...binding, businessId: controlId, fileName: input.fileName,
      mimeType: input.mimeType, sizeBytes: input.sizeBytes, idempotencyKey: input.idempotencyKey,
      metadata: { assetControlContentHash: input.contentHash, assetControlDescriptionHash: descriptionHash } }, this.boundOwner(tenantId, controlId));
  }
  async complete(tenantId: string, controlId: string, sessionId: string, input: CompleteFileUploadRequest) {
    if (!/^[a-f0-9]{64}$/u.test(input.checksum ?? "")) throw new BadRequestException("须提交原附件内容摘要");
    const owner = this.boundOwner(tenantId, controlId);
    const session = await this.store.fileUploadSession.findFirst({ where: { id: sessionId, tenantId } });
    return this.completions.run({ tenantId, controlId, resultOnly: session?.status === "freeze_pending" || session?.status === "completed" },
      async () => summary(await this.files.completeUpload(tenantId, sessionId, input, owner)));
  }
  async list(tenantId: string, controlId: string): Promise<AssetControlEvidenceFile[]> {
    return this.withActor(tenantId, undefined, async (tx, actor) => {
      await this.facts.readFileAssetControl(tenantId, controlId, tx);
      const rows = await tx.fileAsset.findMany({ where: { tenantId, ...binding, businessId: controlId, status: "active" }, orderBy: [{ createdAt: "desc" }, { id: "asc" }], take: 201 });
      if (rows.length > 200) throw new ServiceUnavailableException("管控附件超过读取上限");
      return rows.map(row => {
        if (metadata(row.metadata).workspaceId !== actor.workspaceId || !frozenFileContentHash(row)) throw new ConflictException("管控附件原范围或冻结内容缺失");
        return summary({ ...row, uploadedBy: row.uploadedBy ?? undefined, createdAt: row.createdAt.toISOString() });
      });
    });
  }
  async observe(tenantId: string, controlId: string, operationId: string): Promise<AssetControlEvidenceObservation> {
    originalKey(operationId);
    return this.withActor(tenantId, undefined, async (tx, actor) => {
      await this.facts.readFileAssetControl(tenantId, controlId, tx);
      const base = { operationId, retryable: false as const };
      const session = await tx.fileUploadSession.findFirst({ where: { tenantId, idempotencyKey: operationId } });
      if (!session) return { ...base, status: "unknown" };
      const asset = await tx.fileAsset.findFirst({ where: { tenantId, id: session.fileAssetId } });
      if (!asset || !isBinding(asset) || asset.businessId !== controlId || asset.uploadedBy !== actor.userId || metadata(asset.metadata).workspaceId !== actor.workspaceId)
        throw new NotFoundException("本人原管控上传不可读取");
      const descriptionHash = metadata(asset.metadata).assetControlDescriptionHash;
      if (session.provider !== asset.storageProvider || session.storageKey !== asset.storageKey || typeof descriptionHash !== "string"
        || !/^[a-f0-9]{64}$/u.test(descriptionHash)) throw new ConflictException("原管控上传绑定不一致");
      if (session.status === "completed" && asset.status === "active" && frozenFileContentHash(asset))
        return { ...base, status: "completed", descriptionHash, file: summary({ ...asset, uploadedBy: asset.uploadedBy ?? undefined, createdAt: asset.createdAt.toISOString() }) };
      if (["pending_upload", "freeze_pending"].includes(session.status) && asset.status === "pending_upload" || session.status === "failed" && ["failed", "deleted"].includes(asset.status))
        return { ...base, status: session.status as "pending_upload" | "freeze_pending" | "failed", descriptionHash };
      throw new ConflictException("原管控上传状态待核对");
    });
  }
  download(tenantId: string, controlId: string, fileId: string) {
    return this.files.downloadUrl(tenantId, fileId, this.boundOwner(tenantId, controlId, false));
  }
  /** 明确的原冻结结果核验动作。只允许公共内核读取已占用目标，不能生成新会话或PUT。 */
  async reconcile(tenantId: string, controlId: string, operationId: string): Promise<AssetControlEvidenceObservation> {
    originalKey(operationId);
    const original = await this.withActor(tenantId, undefined, async (tx, actor) => {
      assertAssetControlAuthority(actor, tenantId, actor.workspaceId, "manage");
      await this.facts.readFileAssetControl(tenantId, controlId, tx);
      const session = await tx.fileUploadSession.findFirst({ where: { tenantId, idempotencyKey: operationId } });
      const asset = session && await tx.fileAsset.findFirst({ where: { tenantId, id: session.fileAssetId } });
      if (!asset || !session || !isBinding(asset) || asset.businessId !== controlId || asset.uploadedBy !== actor.userId
        || metadata(asset.metadata).workspaceId !== actor.workspaceId) throw new NotFoundException("本人原管控上传不可读取");
      const checksum = frozenFileContentHash(asset);
      if (!checksum || !["freeze_pending", "completed"].includes(session.status)) throw new ConflictException("原上传没有可核验的冻结结果，不可重新派发");
      return { sessionId: session.id, checksum };
    });
    await this.complete(tenantId, controlId, original.sessionId, { checksum: original.checksum });
    return this.observe(tenantId, controlId, operationId);
  }
  private audit(input: OperationLogInput) {
    if (!input.tenantId) throw new ForbiddenException("管控附件审计缺少原租户");
    return this.withActor(input.tenantId, undefined, async (tx, actor) => {
      const asset = await tx.fileAsset.findFirst({ where: { tenantId: actor.tenantId, id: input.targetId, status: "active", ...binding } });
      if (!asset) throw new NotFoundException("管控附件原读取绑定已变化");
      await this.assertAsset({ tenantId: actor.tenantId, asset, owner: this.boundOwner(actor.tenantId, asset.businessId!, false), operation: "download" }, tx);
      await new PlatformOperationLogService(tx).record({ ...input, requireSuccess: true });
    });
  }
}
