/** 取得凭证专用文件参加者：原主体/空间/资产范围在同一事务核对。
 * 公共文件应用独占会话、冻结和激活；本模块不选择凭证附件、不确认成本或付款，不删除历史证据。 */
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import type { Prisma, PrismaClient } from "@prisma/client";
import { sqltag as sql } from "@prisma/client/runtime/library";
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
import { assertAcquisitionAuthority } from "./mysql-asset-acquisitions";
import type { RentalFileWorkspaceAuthority } from "./file-application-participant";
import type { RentalCoreFactRepository } from "./mysql-core-facts";
import { ACQUISITION_EVIDENCE_BINDING as binding, type AcquisitionEvidenceFile, type AcquisitionEvidenceObservation,
  type CreateAcquisitionEvidenceRequest } from "./acquisition-evidence";

export type AcquisitionFileFacts = Pick<RentalCoreFactRepository<Prisma.TransactionClient>, "readFileAssetAcquisition">;
type Store = Pick<PrismaClient, "$transaction" | "fileAsset" | "fileUploadSession">;
type Actor = RequestIdentity & { workspaceId: string; permissions: readonly string[];
  locationScope: { mode: "all" | "selected"; locationIds: string[] } };
const metadata = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const isBinding = (value: { businessModule: string; businessType: string; uploadScene: string }) =>
  value.businessModule === binding.businessModule && value.businessType === binding.businessType && value.uploadScene === binding.uploadScene;
const summary = (row: Pick<FileAssetSummary, "id" | "fileName" | "mimeType" | "sizeBytes" | "uploadedBy" | "createdAt">): AcquisitionEvidenceFile => ({
  id: row.id, fileName: row.fileName, mimeType: row.mimeType, sizeBytes: row.sizeBytes, uploadedBy: row.uploadedBy, createdAt: row.createdAt
});
const originalKey = (key: string) => {
  if (typeof key !== "string" || !/^[A-Za-z0-9_-]{1,128}$/u.test(key)) throw new BadRequestException("取得凭证附件原操作号无效");
  return key;
};
class AcquisitionEvidenceStorage extends FileStorageApplication<FileStorageOwner, Prisma.TransactionClient> {
  constructor(participants: FileStorageApplicationParticipants<Prisma.TransactionClient>, authority: FileStorageAuthority<FileStorageOwner, Prisma.TransactionClient>,
    private readonly beforeDispatch: () => Promise<void>) { super(participants, [authority]); }
  protected override async objectRequest(url: string, init: RequestInit) {
    if (init.method === "PUT") await this.beforeDispatch();
    return super.objectRequest(url, init);
  }
}

export class RentalAcquisitionFileApplication {
  private readonly active = new WeakMap<Prisma.TransactionClient, Actor>();
  private readonly requests = new AsyncLocalStorage<{ tenantId: string; acquisitionId: string; purpose: "ordinary" | "original_result" }>();
  private readonly completions = new AsyncLocalStorage<{ tenantId: string; acquisitionId: string; expectedRevision: number; action: "save" | "correct"; resultOnly: boolean }>();
  private readonly files: FileStorageApplication<FileStorageOwner, Prisma.TransactionClient>;
  constructor(private readonly store: Store, private readonly auth: RentalFileWorkspaceAuthority,
    private readonly facts: AcquisitionFileFacts,
    integrations: Pick<TenantIntegrationService, "runtimeConfig" | "assertEnabledInTransaction">) {
    const authority: FileStorageAuthority<FileStorageOwner, Prisma.TransactionClient> = {
      binding, authorityKey: tenantId => this.identityKey(this.actor(tenantId)), isTenantSharedBinding: () => false,
      assertUpload: (context, tx) => this.withActor(context.tenantId, tx, async (database, actor) => {
        this.owner(actor, context.request, context.owner, true);
        const record = await this.facts.readFileAssetAcquisition(actor.tenantId, context.request.businessId, database, "ordinary");
        this.writeAuthority(actor, record, Number(context.request.metadata?.acquisitionRevision));
        const prior = await database.fileUploadSession.findFirst({ where: { tenantId: actor.tenantId, idempotencyKey: context.request.idempotencyKey } });
        if (!prior) {
          // 凭证父锁串行化新会话；使用当前锁定读，避免权益读取先建立的RR快照漏计并发上传。
          const files = await database.$queryRaw<Array<{ id: string }>>(sql`SELECT id FROM FileAsset WHERE tenantId=${actor.tenantId}
            AND businessModule=${binding.businessModule} AND businessType=${binding.businessType} AND businessId=${record.id}
            AND uploadScene=${binding.uploadScene} AND status IN ('active','pending_upload') LIMIT 201 LOCK IN SHARE MODE`);
          if (files.length >= 200) throw new ConflictException("本凭证附件已达200份上限");
        }
      }),
      assertAsset: (context, tx) => this.assertAsset(context, tx),
      assertReplay: (context, asset) => {
        if (metadata(asset.metadata).acquisitionDescriptionHash !== context.request.metadata?.acquisitionDescriptionHash)
          throw new ConflictException("原操作号已绑定其他附件内容");
      },
      beforeActivate: async (context, tx) => {
        if (!context.contentHash || context.contentHash !== metadata(context.asset.metadata).acquisitionContentHash)
          throw new ConflictException("附件实际内容与原上传声明不一致");
        await this.assertAsset(context, tx);
      },
      afterActivate: (context, tx) => new PlatformOperationLogService(tx).record({ tenantId: context.tenantId,
        action: "rental.asset_acquisition.evidence.attach", targetType: "rental_asset_acquisition", targetId: context.asset.businessId!,
        userId: context.owner?.actorUserId, requireSuccess: true,
        detail: "保存取得凭证原附件", metadata: { fileAssetId: context.asset.id, sessionId: context.session.id, acquisitionRevision: metadata(context.asset.metadata).acquisitionRevision } }).then(() => undefined)
    };
    this.files = new AcquisitionEvidenceStorage({ store, transaction: work => this.transaction(work),
      runtimeConfig: (tenantId, provider, options) => integrations.runtimeConfig("file", tenantId, provider as never, options),
      assertEnabled: (tx, tenantId, config) => integrations.assertEnabledInTransaction(tx, tenantId, "file", config.provider, { configRevision: config.revision }),
      allowSimulation: false, excludedUploadScene: undefined,
      isUniqueConflict: error => error instanceof prismaRuntime.PrismaClientKnownRequestError && error.code === "P2002",
      recordAudit: input => {
        if (!("targetId" in input)) throw new ServiceUnavailableException("取得凭证附件清理由原宿主统一处理");
        return this.audit(input);
      }
    }, authority, async () => {
      const completion = this.completions.getStore();
      if (!completion || completion.resultOnly) throw new ConflictException("原附件结果核对不能再次派发文件");
      await this.withActor(completion.tenantId, undefined, async (tx, actor) => {
        const record = await this.facts.readFileAssetAcquisition(actor.tenantId, completion.acquisitionId, tx, "ordinary", completion.expectedRevision);
        this.writeAuthority(actor, record, completion.expectedRevision, completion.action);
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
      throw new ForbiddenException("取得凭证附件当前会话或空间范围不可用");
    assertAcquisitionAuthority(value, value.tenantId, value.workspaceId);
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
      throw new ForbiddenException("取得凭证附件主体已变化");
    const locationScope = await resolveUserBusinessLocationScope(user, original.workspaceId, user.locationScope ?? original.locationScope, tx);
    const value: Actor = { ...original, permissions: [...user.permissions], dataScope: user.dataScope,
      organizationId: user.organizationId, isPlatformAdmin: user.isPlatformAdmin, locationScope };
    if (this.identityKey(value) !== this.identityKey(original)) throw new ForbiddenException("取得凭证附件当前授权已变化");
    return value;
  }
  private transaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    const original = this.actor();
    return this.store.$transaction(async tx => {
      const lease = await this.auth.lockRequestWorkspaceAccess(tx);
      await assertRentalBusinessTenantAccessAfterLock(tx, original.tenantId);
      const actor = await this.current(lease.user, tx, original); this.active.set(tx, actor);
      const consume = async () => {
        const target = this.requests.getStore();
        if (!target || target.tenantId !== actor.tenantId) throw new ForbiddenException("缺少原取得凭证文件目标");
        // 公共内核可能先锁存储配置；在进入它前固定Tenant/权益/空间/凭证顺序，
        // 与原凭证命令及清理的业务父锁一致，不在Config锁后首次取得凭证锁。
        await this.facts.readFileAssetAcquisition(actor.tenantId, target.acquisitionId, tx,
          this.completions.getStore()?.resultOnly ? "original_result" : target.purpose);
        const result = await work(tx);
        await this.current(await lease.revalidate(), tx, original);
        await assertRentalBusinessTenantAccessAfterLock(tx, original.tenantId);
        if (this.identityKey(this.actor()) !== this.identityKey(original)) throw new ForbiddenException("取得凭证附件请求身份已变化");
        return result;
      };
      try { return await (hasRentalBusinessTenantFence() ? consume() : runWithRequestIdentity(actor, consume)); }
      finally { this.active.delete(tx); }
    }, { isolationLevel: "ReadCommitted" });
  }
  private withActor<T>(tenantId: string, tx: Prisma.TransactionClient | undefined, work: (tx: Prisma.TransactionClient, actor: Actor) => Promise<T>): Promise<T> {
    if (!tx) return this.transaction(database => this.withActor(tenantId, database, work));
    const actor = this.active.get(tx);
    if (!actor || this.identityKey(actor) !== this.identityKey(this.actor(tenantId))) throw new ForbiddenException("缺少取得凭证附件同事务主体租约");
    return work(tx, actor);
  }
  private owner(actor: Actor, value: { businessModule: string; businessType: string; businessId?: string | null; uploadScene: string }, owner: FileStorageOwner | undefined, uploader: boolean) {
    if (!isBinding(value) || !owner || !value.businessId || value.businessId !== owner.businessId || owner.workspaceId !== actor.workspaceId
      || owner.businessType !== binding.businessType || owner.uploadScene !== binding.uploadScene || uploader && owner.actorUserId !== actor.userId)
      throw new ForbiddenException("取得凭证附件原对象或上传者不匹配");
  }
  private assertAsset(context: FileAssetAuthorityContext<FileStorageOwner>, tx?: Prisma.TransactionClient) {
    return this.withActor(context.tenantId, tx, async (database, actor) => {
      this.owner(actor, context.asset, context.owner, context.operation !== "download");
      if (context.asset.tenantId !== actor.tenantId || metadata(context.asset.metadata).workspaceId !== actor.workspaceId
        || context.operation !== "download" && context.asset.uploadedBy !== actor.userId) throw new ForbiddenException("附件不属于当前取得凭证范围");
      const meta = metadata(context.asset.metadata), revision = Number(meta.acquisitionRevision);
      if (context.operation === "download" && (!frozenFileContentHash(context.asset)
        || frozenFileContentHash(context.asset) !== meta.acquisitionContentHash)) throw new ConflictException("凭证附件冻结内容无效");
      const resultOnly = context.operation === "complete" && this.completions.getStore()?.resultOnly === true
        && Boolean(frozenFileContentHash(context.asset));
      const record = await this.facts.readFileAssetAcquisition(actor.tenantId, context.asset.businessId!, database,
        resultOnly ? "original_result" : "ordinary", revision);
      if (context.operation !== "download") {
        const action = meta.acquisitionAction;
        if (action !== "save" && action !== "correct") throw new ConflictException("附件原动作依据缺失");
        if (resultOnly) this.actionAuthority(actor, action);
        else this.writeAuthority(actor, record, revision, action);
      }
    });
  }
  private actionAuthority(actor: Actor, action: "save" | "correct") {
    assertAcquisitionAuthority(actor, actor.tenantId, actor.workspaceId, action);
    if (action === "correct" && (actor.audience !== "operator" || actor.staffApi)) throw new ForbiddenException("已确认凭证补件须营运端确认权限");
  }
  private writeAuthority(actor: Actor, record: { revision: number; status: string }, revision: number, originalAction?: "save" | "correct") {
    if (!Number.isSafeInteger(revision) || revision < 1 || revision !== record.revision) throw new ConflictException("取得凭证已变化，请重新读取后上传");
    const action = record.status === "draft" ? "save" : record.status === "confirmed" ? "correct" : undefined;
    if (!action || originalAction && originalAction !== action) throw new ConflictException("待核对或已取消凭证不能上传新附件");
    this.actionAuthority(actor, action); return action;
  }
  private boundOwner(tenantId: string, acquisitionId: string, uploader = true): FileStorageOwner {
    const actor = this.actor(tenantId);
    return { businessType: binding.businessType, businessId: acquisitionId, uploadScene: binding.uploadScene,
      workspaceId: actor.workspaceId, ...(uploader ? { actorUserId: actor.userId } : {}) };
  }
  create(tenantId: string, acquisitionId: string, value: CreateAcquisitionEvidenceRequest) {
    return this.requests.run({ tenantId, acquisitionId, purpose: "ordinary" }, () => this.createOriginal(tenantId, acquisitionId, value));
  }
  private async createOriginal(tenantId: string, acquisitionId: string, value: CreateAcquisitionEvidenceRequest) {
    const input = structuredClone(value); originalKey(input.idempotencyKey);
    if (Object.keys(input).some(key => !["idempotencyKey", "fileName", "mimeType", "sizeBytes", "contentHash", "expectedRevision"].includes(key))
      || typeof input.fileName !== "string" || !input.fileName.trim() || input.fileName.trim().length > 180
      || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1 || input.expectedRevision > 2_000_000_000
      || !Number.isSafeInteger(input.sizeBytes) || input.sizeBytes < 1 || input.sizeBytes > 20 * 1024 * 1024
      || !/^[a-f0-9]{64}$/u.test(input.contentHash) || !["image/jpeg", "image/png", "image/webp", "application/pdf"].includes(input.mimeType))
      throw new BadRequestException("取得凭证附件描述或内容摘要无效");
    const descriptionHash = requestFingerprint({ acquisitionId, expectedRevision: input.expectedRevision, fileName: input.fileName.trim(), mimeType: input.mimeType,
      sizeBytes: input.sizeBytes, contentHash: input.contentHash });
    const action = await this.withActor(tenantId, undefined, async (tx, actor) => {
      const record = await this.facts.readFileAssetAcquisition(tenantId, acquisitionId, tx, "ordinary");
      return this.writeAuthority(actor, record, input.expectedRevision);
    });
    return this.files.createUploadSession(tenantId, { ...binding, businessId: acquisitionId, fileName: input.fileName,
      mimeType: input.mimeType, sizeBytes: input.sizeBytes, idempotencyKey: input.idempotencyKey,
      metadata: { acquisitionRevision: input.expectedRevision, acquisitionAction: action, acquisitionContentHash: input.contentHash, acquisitionDescriptionHash: descriptionHash } }, this.boundOwner(tenantId, acquisitionId));
  }
  complete(tenantId: string, acquisitionId: string, sessionId: string, input: CompleteFileUploadRequest) {
    return this.requests.run({ tenantId, acquisitionId, purpose: "ordinary" }, () => this.completeOriginal(tenantId, acquisitionId, sessionId, input));
  }
  private async completeOriginal(tenantId: string, acquisitionId: string, sessionId: string, input: CompleteFileUploadRequest) {
    if (!/^[a-f0-9]{64}$/u.test(input.checksum ?? "")) throw new BadRequestException("须提交原附件内容摘要");
    const owner = this.boundOwner(tenantId, acquisitionId);
    const session = await this.store.fileUploadSession.findFirst({ where: { id: sessionId, tenantId } });
    const asset = session && await this.store.fileAsset.findFirst({ where: { id: session.fileAssetId, tenantId } });
    const meta = metadata(asset?.metadata);
    if (meta.acquisitionAction !== "save" && meta.acquisitionAction !== "correct") throw new ConflictException("附件原动作依据缺失");
    return this.completions.run({ tenantId, acquisitionId, expectedRevision: Number(meta.acquisitionRevision), action: meta.acquisitionAction,
      resultOnly: session?.status === "freeze_pending" || session?.status === "completed" },
      async () => summary(await this.files.completeUpload(tenantId, sessionId, input, owner)));
  }
  list(tenantId: string, acquisitionId: string): Promise<AcquisitionEvidenceFile[]> {
    return this.requests.run({ tenantId, acquisitionId, purpose: "ordinary" }, () => this.listOriginal(tenantId, acquisitionId));
  }
  private async listOriginal(tenantId: string, acquisitionId: string): Promise<AcquisitionEvidenceFile[]> {
    return this.withActor(tenantId, undefined, async (tx, actor) => {
      await this.facts.readFileAssetAcquisition(tenantId, acquisitionId, tx, "ordinary");
      const rows = await tx.fileAsset.findMany({ where: { tenantId, ...binding, businessId: acquisitionId, status: "active" }, orderBy: [{ createdAt: "desc" }, { id: "asc" }], take: 201 });
      if (rows.length > 200) throw new ServiceUnavailableException("取得凭证附件超过读取上限");
      return Promise.all(rows.map(async row => {
        if (metadata(row.metadata).workspaceId !== actor.workspaceId || !frozenFileContentHash(row)
          || frozenFileContentHash(row) !== metadata(row.metadata).acquisitionContentHash) throw new ConflictException("取得凭证附件原范围或冻结内容缺失");
        await this.facts.readFileAssetAcquisition(tenantId, acquisitionId, tx, "ordinary", Number(metadata(row.metadata).acquisitionRevision));
        return summary({ ...row, uploadedBy: row.uploadedBy ?? undefined, createdAt: row.createdAt.toISOString() });
      }));
    });
  }
  observe(tenantId: string, acquisitionId: string, operationId: string): Promise<AcquisitionEvidenceObservation> {
    return this.requests.run({ tenantId, acquisitionId, purpose: "original_result" }, () => this.observeOriginal(tenantId, acquisitionId, operationId));
  }
  private async observeOriginal(tenantId: string, acquisitionId: string, operationId: string): Promise<AcquisitionEvidenceObservation> {
    originalKey(operationId);
    return this.withActor(tenantId, undefined, async (tx, actor) => {
      await this.facts.readFileAssetAcquisition(tenantId, acquisitionId, tx, "original_result");
      const base = { operationId, retryable: false as const };
      const session = await tx.fileUploadSession.findFirst({ where: { tenantId, idempotencyKey: operationId } });
      if (!session) return { ...base, status: "unknown" };
      const asset = await tx.fileAsset.findFirst({ where: { tenantId, id: session.fileAssetId } });
      if (!asset || !isBinding(asset) || asset.businessId !== acquisitionId || asset.uploadedBy !== actor.userId || metadata(asset.metadata).workspaceId !== actor.workspaceId)
        throw new NotFoundException("本人原取得凭证上传不可读取");
      await this.facts.readFileAssetAcquisition(tenantId, acquisitionId, tx, "original_result", Number(metadata(asset.metadata).acquisitionRevision));
      const descriptionHash = metadata(asset.metadata).acquisitionDescriptionHash;
      if (session.provider !== asset.storageProvider || session.storageKey !== asset.storageKey || typeof descriptionHash !== "string"
        || !/^[a-f0-9]{64}$/u.test(descriptionHash)) throw new ConflictException("原取得凭证上传绑定不一致");
      if (session.status === "completed" && asset.status === "active" && frozenFileContentHash(asset))
        return { ...base, status: "completed", descriptionHash, file: summary({ ...asset, uploadedBy: asset.uploadedBy ?? undefined, createdAt: asset.createdAt.toISOString() }) };
      if (["pending_upload", "freeze_pending"].includes(session.status) && asset.status === "pending_upload" || session.status === "failed" && ["failed", "deleted"].includes(asset.status))
        return { ...base, status: session.status as "pending_upload" | "freeze_pending" | "failed", descriptionHash };
      throw new ConflictException("原取得凭证上传状态待核对");
    });
  }
  download(tenantId: string, acquisitionId: string, fileId: string) {
    return this.requests.run({ tenantId, acquisitionId, purpose: "ordinary" }, () => this.files.downloadUrl(tenantId, fileId, this.boundOwner(tenantId, acquisitionId, false)));
  }
  /** 明确的原冻结结果核验动作。只允许公共内核读取已占用目标，不能生成新会话或PUT。 */
  reconcile(tenantId: string, acquisitionId: string, operationId: string): Promise<AcquisitionEvidenceObservation> {
    return this.requests.run({ tenantId, acquisitionId, purpose: "original_result" }, () => this.reconcileOriginal(tenantId, acquisitionId, operationId));
  }
  private async reconcileOriginal(tenantId: string, acquisitionId: string, operationId: string): Promise<AcquisitionEvidenceObservation> {
    originalKey(operationId);
    const original = await this.withActor(tenantId, undefined, async (tx, actor) => {
      await this.facts.readFileAssetAcquisition(tenantId, acquisitionId, tx, "original_result");
      const session = await tx.fileUploadSession.findFirst({ where: { tenantId, idempotencyKey: operationId } });
      const asset = session && await tx.fileAsset.findFirst({ where: { tenantId, id: session.fileAssetId } });
      if (!asset || !session || !isBinding(asset) || asset.businessId !== acquisitionId || asset.uploadedBy !== actor.userId
        || metadata(asset.metadata).workspaceId !== actor.workspaceId) throw new NotFoundException("本人原取得凭证上传不可读取");
      const meta = metadata(asset.metadata);
      if (meta.acquisitionAction !== "save" && meta.acquisitionAction !== "correct") throw new ConflictException("附件原动作依据缺失");
      this.actionAuthority(actor, meta.acquisitionAction);
      await this.facts.readFileAssetAcquisition(tenantId, acquisitionId, tx, "original_result", Number(meta.acquisitionRevision));
      const checksum = frozenFileContentHash(asset);
      if (!checksum || !["freeze_pending", "completed"].includes(session.status)) throw new ConflictException("原上传没有可核验的冻结结果，不可重新派发");
      return { sessionId: session.id, checksum };
    });
    await this.complete(tenantId, acquisitionId, original.sessionId, { checksum: original.checksum });
    return this.observe(tenantId, acquisitionId, operationId);
  }
  private audit(input: OperationLogInput) {
    if (!input.tenantId) throw new ForbiddenException("取得凭证附件审计缺少原租户");
    return this.withActor(input.tenantId, undefined, async (tx, actor) => {
      const asset = await tx.fileAsset.findFirst({ where: { tenantId: actor.tenantId, id: input.targetId, status: "active", ...binding } });
      if (!asset) throw new NotFoundException("取得凭证附件原读取绑定已变化");
      await this.assertAsset({ tenantId: actor.tenantId, asset, owner: this.boundOwner(actor.tenantId, asset.businessId!, false), operation: "download" }, tx);
      await new PlatformOperationLogService(tx).record({ ...input, requireSuccess: true });
    });
  }
}
