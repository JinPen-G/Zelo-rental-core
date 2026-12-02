/** 实收成本原引用按受信账号/空间保留；unknown仅查原收据，跨页锁不替代服务端事务。 */
import { clearSettingsReference, readSettingsReference, retainSettingsReference } from "@rental-os/platform-admin/forms";
import { RECEIPT_COST_ACTIONS, type ReceiptCostAction, type ReceiptCostReceipt } from "@rental-os/rental-core";
import type { RentalCatalogApi } from "./client";
interface Reference { id: string; action: ReceiptCostAction; operationId: string; expectedRevision: number }
export function createReceiptCostRecovery(input: { scopeKey?: string; storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  locks?: Pick<LockManager, "request">; api: Pick<RentalCatalogApi, "receiptCostReceipt">; assertCurrent(): void; changed(): void }) {
  const key = input.scopeKey ? `rental:receipt-cost:v1:${input.scopeKey}` : "";
  const read = () => readSettingsReference(input.storage, key, (value): Reference | null => {
    const row = value as Reference | undefined;
    return row && Object.keys(row).length === 4 && typeof row.id === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu.test(row.id)
      && RECEIPT_COST_ACTIONS.includes(row.action) && typeof row.operationId === "string" && /^[A-Za-z0-9_-]{1,128}$/u.test(row.operationId)
      && Number.isSafeInteger(row.expectedRevision) && row.expectedRevision >= 0 ? row : null;
  });
  const complete = (reference: Reference, result: ReceiptCostReceipt) => {
    if (result.status === "unknown" || result.id !== reference.id || result.action !== reference.action || result.operationId !== reference.operationId
      || (result.status === "committed" ? result.revision !== reference.expectedRevision + 1
        : result.status !== "rejected" || result.expectedRevision !== reference.expectedRevision || typeof result.message !== "string"))
      throw new Error("实收成本原操作尚未确认，请保留原键继续核对");
    input.assertCurrent(); clearSettingsReference(input.storage, key, reference); return result;
  };
  const exclusive = async <T,>(run: () => Promise<T>) => {
    input.assertCurrent();
    if (!key || !input.storage || !input.locks) throw new Error("当前浏览器无法可靠保存实收成本原操作");
    return input.locks.request(key, { ifAvailable: true }, async lock => {
      if (!lock) throw new Error("另一页面正在办理实收成本");
      input.assertCurrent(); try { return await run(); } finally { input.changed(); }
    });
  };
  return { key, read: () => ({ ...read(), unavailable: !key || !input.locks }),
    execute: (id: string, action: ReceiptCostAction, expectedRevision: number, assertWrite: () => void, send: (operationId: string) => Promise<ReceiptCostReceipt>) => exclusive(async () => {
      assertWrite(); const state = read(); if (state.blocked || state.pending) throw new Error("请先核对实收成本原操作");
      const reference = { id, action, operationId: crypto.randomUUID(), expectedRevision };
      retainSettingsReference(input.storage, key, reference); input.changed(); input.assertCurrent(); assertWrite();
      return complete(reference, await send(reference.operationId));
    }),
    recover: () => exclusive(async () => {
      const state = read(); if (state.blocked || !state.pending) throw new Error("实收成本原引用不可读取");
      return complete(state.pending, await input.api.receiptCostReceipt(state.pending.id, state.pending.action, state.pending.operationId));
    }) };
}
