/** 调拨原文与索引共同核对，供当前授权读口和原库存事务消费。缺表/坏事实不能当作未占用。 */
import { ConflictException, ServiceUnavailableException } from "@nestjs/common";
import { sqltag as sql, join, empty } from "@prisma/client/runtime/library";
import type { RentalCoreFactTransaction } from "./core-fact-storage";
import type { RentalAssetTransfer } from "./asset-transfers";
import { ASSET_CONTROL_UNRELEASED_END } from "./asset-control-policy";
export interface AssetTransferRow {
  id: string; tenantId: string; workspaceId: string; assetId: string; activeAssetId: string | null;
  status: string; revision: number; dispatchedAt: Date; endedAt: Date | null; body: unknown;
}
export function decodeAssetTransfer(row: AssetTransferRow): RentalAssetTransfer {
  const body = (typeof row.body === "string" ? JSON.parse(row.body) : structuredClone(row.body)) as RentalAssetTransfer;
  if (!body || body.id !== row.id || body.tenantId !== row.tenantId || body.workspaceId !== row.workspaceId
    || body.assetId !== row.assetId || body.status !== row.status || body.revision !== row.revision
    || body.dispatchedAt !== row.dispatchedAt.toISOString() || (body.endedAt ?? null) !== (row.endedAt?.toISOString() ?? null)
    || !["in_transit", "received", "returned"].includes(body.status) || !Number.isSafeInteger(body.revision) || body.revision < 1
    || !body.fromLocationId || !body.toLocationId || body.fromLocationId === body.toLocationId
    || (body.status === "in_transit" ? Boolean(body.endedAt) || row.activeAssetId !== body.assetId : !body.endedAt || row.activeAssetId !== null)
    || body.endedAt && Date.parse(body.endedAt) < Date.parse(body.dispatchedAt)) throw new ConflictException("调拨原事实与索引不一致");
  return body;
}
export async function readAssetTransfers(client: Pick<RentalCoreFactTransaction, "$queryRaw">, tenantId: string, workspaceId: string,
  assetIds?: readonly string[], activeOnly = false): Promise<RentalAssetTransfer[]> {
  if (assetIds && !assetIds.length) return [];
  const rows = await client.$queryRaw<AssetTransferRow[]>(sql`SELECT * FROM rental_asset_transfers
    WHERE tenantId=${tenantId} AND workspaceId=${workspaceId}
    ${assetIds ? sql`AND assetId IN (${join([...assetIds])})` : empty}
    ${activeOnly ? sql`AND status='in_transit'` : empty} ORDER BY id LIMIT 10001`);
  if (rows.length > 10000) throw new ServiceUnavailableException("调拨事实超过读取上限，请缩小资产范围");
  if (rows.some(row => row.tenantId !== tenantId || row.workspaceId !== workspaceId || assetIds && !assetIds.includes(row.assetId)))
    throw new ConflictException("调拨事实不属于本次范围");
  return rows.map(decodeAssetTransfer);
}
export function assetTransferPeriods(transfers: readonly RentalAssetTransfer[]) {
  return transfers.map(row => ({ assetId: row.assetId, startAt: row.dispatchedAt,
    endAt: row.status === "in_transit" ? ASSET_CONTROL_UNRELEASED_END : row.endedAt! }));
}
