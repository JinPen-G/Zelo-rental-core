/** 取得凭证附件每个运输步骤发送前保留原引用；重开页面只读原键，不重发PUT或完成。 */
import { clearSettingsReference, readSettingsReference, retainSettingsReference } from "@rental-os/platform-admin/forms";
import type { CreateAcquisitionEvidenceRequest } from "@rental-os/rental-core";
import { originalEvidencePutTarget } from "../orders/original-exchange-inspection-media";
import type { RentalCatalogApi } from "./client";
interface Reference { operationId: string; acquisitionId: string; descriptionHash: string }
const digest = async (value: BufferSource) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", value)), value => value.toString(16).padStart(2, "0")).join("");
export function createAcquisitionEvidenceRecovery(input: {
  scopeKey?: string; acquisitionId: string; storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">; locks?: Pick<LockManager, "request">;
  api: Pick<RentalCatalogApi, "createAcquisitionEvidence" | "completeAcquisitionEvidence" | "observeAcquisitionEvidence" | "reconcileAcquisitionEvidence">;
  assertCurrent(): void; assertWrite(): void; currentRevision(): number; assertManage(): void; changed(): void; signal: AbortSignal;
}) {
  const key = input.scopeKey ? `rental:acquisition-evidence:v1:${JSON.stringify([input.scopeKey, input.acquisitionId])}` : "";
  const read = () => readSettingsReference(input.storage, key, (value): Reference | null => {
    const row = value as Reference | undefined;
    return row && Object.keys(row).length === 3 && /^[A-Za-z0-9_-]{1,128}$/u.test(row.operationId) && row.acquisitionId === input.acquisitionId
      && /^[a-f0-9]{64}$/u.test(row.descriptionHash) ? row : null;
  });
  const exclusive = async <T,>(work: () => Promise<T>) => {
    input.assertCurrent();
    if (!key || !input.storage || !input.locks) throw new Error("当前浏览器无法可靠保存附件原操作");
    return input.locks.request(key, { ifAvailable: true }, async lock => {
      if (!lock) throw new Error("另一页面正在处理本条取得凭证附件");
      input.assertCurrent(); try { return await work(); } finally { input.changed(); }
    });
  };
  return { key, read: () => ({ ...read(), unavailable: !key || !input.locks }),
    upload: (file: File) => exclusive(async () => {
      input.assertWrite(); const expectedRevision = input.currentRevision(); const state = read();
      if (state.blocked || state.pending) throw new Error("请先核对原附件上传");
      if (!file.name.trim() || file.name.trim().length > 180 || !["image/jpeg", "image/png", "image/webp", "application/pdf"].includes(file.type)
        || file.size < 1 || file.size > 20 * 1024 * 1024) throw new Error("请选择20 MiB以内的图片或PDF");
      const contentHash = await digest(await file.arrayBuffer()); input.assertCurrent(); input.assertWrite();
      const description = { acquisitionId: input.acquisitionId, expectedRevision, contentHash, fileName: file.name.trim(), mimeType: file.type, sizeBytes: file.size };
      const descriptionHash = await digest(new TextEncoder().encode(JSON.stringify(Object.fromEntries(Object.keys(description).sort().map(key => [key, description[key as keyof typeof description]])))));
      const reference: Reference = { operationId: crypto.randomUUID(), acquisitionId: input.acquisitionId, descriptionHash };
      // 同一不可变引用跨三个步骤保留；公共引用工具拒绝覆盖另一条未决操作。
      const retain = () => { input.assertCurrent(); if (input.currentRevision() !== expectedRevision) throw new Error("取得凭证已变化，请重新读取后上传"); retainSettingsReference(input.storage, key, reference); input.changed(); };
      input.assertWrite(); retain();
      const request: CreateAcquisitionEvidenceRequest = { idempotencyKey: reference.operationId, expectedRevision, fileName: description.fileName,
        mimeType: file.type as CreateAcquisitionEvidenceRequest["mimeType"], sizeBytes: file.size, contentHash };
      const session = await input.api.createAcquisitionEvidence(input.acquisitionId, request, { signal: input.signal }); input.assertCurrent();
      if (session.mode !== "provider" || session.status !== "pending_upload" || !session.sessionId || !session.fileAssetId
        || !session.uploadUrl || !session.uploadHeaders || !Number.isFinite(Date.parse(session.expiresAt)) || Date.parse(session.expiresAt) <= Date.now())
        throw new Error("原附件上传状态待核对");
      const target = originalEvidencePutTarget(session.uploadUrl, session.uploadHeaders, file.type);
      input.assertWrite(); retain();
      const response = await fetch(target.url, { method: "PUT", headers: target.headers, body: file, signal: input.signal,
        credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" });
      input.assertCurrent(); if (!response.ok) throw new Error("原附件上传状态待核对");
      input.assertWrite(); retain();
      const result = await input.api.completeAcquisitionEvidence(input.acquisitionId, session.sessionId, contentHash, { signal: input.signal });
      input.assertCurrent();
      if (result.id !== session.fileAssetId || result.fileName !== description.fileName || result.mimeType !== file.type || result.sizeBytes !== file.size)
        throw new Error("原附件上传状态待核对");
      clearSettingsReference(input.storage, key, reference); return result;
    }),
    recover: (reconcile = false) => exclusive(async () => {
      const state = read(); if (state.blocked || !state.pending) throw new Error("原附件引用不可读取");
      const reference = state.pending;
      if (reconcile) input.assertManage();
      const result = reconcile ? await input.api.reconcileAcquisitionEvidence(input.acquisitionId, reference.operationId, { signal: input.signal })
        : await input.api.observeAcquisitionEvidence(input.acquisitionId, reference.operationId, { signal: input.signal });
      input.assertCurrent();
      if (result.operationId !== reference.operationId || result.retryable !== false || result.status !== "unknown" && result.descriptionHash !== reference.descriptionHash)
        throw new Error("原附件引用不可读取");
      if (result.status === "completed" && result.file?.id || result.status === "failed") clearSettingsReference(input.storage, key, reference);
      return result;
    }) };
}
