/** 单件资产调拨原事实。预计到达不释放库存，签收才迁移地点；不改订单、费用或人工管控。 */
export const ASSET_TRANSFER_READ_CODES = ["rental-core:asset:view", "rental-core:asset:manage",
  "rental-core:asset:transfer:dispatch", "rental-core:asset:transfer:receive"] as const;
export const ASSET_TRANSFER_ACTIONS = ["dispatch", "receive", "return_to_source"] as const;
export type AssetTransferAction = typeof ASSET_TRANSFER_ACTIONS[number];
export interface RentalAssetTransfer {
  id: string; tenantId: string; workspaceId: string; assetId: string; assetNo: string;
  itemGroupId: string; itemGroupName: string;
  fromLocationId: string; fromLocationName: string; toLocationId: string; toLocationName: string;
  status: "in_transit" | "received" | "returned";
  dispatchedAt: string; plannedArrivalAt?: string; endedAt?: string;
  reason: string; createdBy: string; revision: number; updatedAt: string;
}
export interface RentalAssetTransferCommand {
  operationId: string; expectedRevision: number; reason: string; confirmed: true;
}
export interface DispatchRentalAssetTransferRequest extends RentalAssetTransferCommand {
  assetId: string; fromLocationId: string; toLocationId: string; plannedArrivalAt?: string;
}
export interface RentalAssetTransferEvent {
  id: string; transferId: string; operationId: string; action: AssetTransferAction;
  revision: number; reason: string; actorUserId: string; createdAt: string;
  before?: RentalAssetTransfer; after: RentalAssetTransfer;
}
export type RentalAssetTransferReceipt = { status: "unknown" } | {
  status: "committed"; operationId: string; action: AssetTransferAction; objectId: string; revision: number;
} | { status: "rejected"; operationId: string; action: AssetTransferAction; targetId: string;
  expectedRevision: number; message: string };
export interface RentalAssetTransferOptions {
  timeZone: string;
  assets: Array<{ id: string; assetNo: string; itemGroupName: string; locationId: string; locationName: string; status: string }>;
  locations: Array<{ id: string; name: string }>;
}
