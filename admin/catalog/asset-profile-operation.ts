/** 按受信账号/空间与资产保存最小原引用；不保存权属内容，unknown只回读，跨页锁不替代服务端幂等。 */
import { clearSettingsReference, readSettingsReference, retainSettingsReference } from "@rental-os/platform-admin/forms";
import type { RentalAssetOperatingProfileReceipt } from "@rental-os/rental-core";
import type { RentalCatalogApi } from "./client";
interface Reference { operationId: string; expectedRevision: number }
export function createAssetProfileRecovery(input: {
  scopeKey?: string; assetId: string; storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">; locks?: Pick<LockManager, "request">;
  api: Pick<RentalCatalogApi, "assetOperatingProfileReceipt">; assertCurrent(): void; changed(): void;
}) {
  const key = input.scopeKey ? `rental:asset-profile:v1:${JSON.stringify([input.scopeKey, input.assetId])}` : "";
  const read = () => readSettingsReference(input.storage, key, (value): Reference | null => {
    const row = value as Reference | undefined;
    return row && Object.keys(row).length === 2 && typeof row.operationId === "string" && /^[A-Za-z0-9_-]{1,128}$/u.test(row.operationId)
      && Number.isSafeInteger(row.expectedRevision) && row.expectedRevision >= 0 ? row : null;
  });
  const complete = (reference: Reference, result: RentalAssetOperatingProfileReceipt) => {
    if (result.status === "unknown" || result.operationId !== reference.operationId || result.assetId !== input.assetId
      || (result.status === "committed" ? result.revision !== reference.expectedRevision + 1
        : result.status !== "rejected" || result.expectedRevision !== reference.expectedRevision || typeof result.message !== "string"))
      throw new Error("经营档案原操作尚未确认，请保留原键继续核对");
    input.assertCurrent(); clearSettingsReference(input.storage, key, reference); return result;
  };
  const exclusive = async <T,>(run: () => Promise<T>) => {
    input.assertCurrent();
    if (!key || !input.storage || !input.locks) throw new Error("当前浏览器无法可靠保存经营档案原操作");
    return input.locks.request(key, { ifAvailable: true }, async lock => {
      if (!lock) throw new Error("另一页面正在处理经营档案原操作");
      input.assertCurrent(); try { return await run(); } finally { input.changed(); }
    });
  };
  return { key, read: () => ({ ...read(), unavailable: !key || !input.locks }),
    execute: (expectedRevision: number, assertWrite: () => void, send: (operationId: string) => Promise<RentalAssetOperatingProfileReceipt>) => exclusive(async () => {
      assertWrite(); const state = read(); if (state.blocked || state.pending) throw new Error("请先核对经营档案原操作");
      const reference = { operationId: crypto.randomUUID(), expectedRevision };
      retainSettingsReference(input.storage, key, reference); input.changed();
      input.assertCurrent(); assertWrite(); return complete(reference, await send(reference.operationId));
    }),
    recover: () => exclusive(async () => {
      const state = read(); if (state.blocked || !state.pending) throw new Error("经营档案原操作引用不可读取");
      return complete(state.pending, await input.api.assetOperatingProfileReceipt(input.assetId, state.pending.operationId));
    }) };
}
