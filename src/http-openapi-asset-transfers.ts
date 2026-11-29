/** 调拨HTTP文档与公开领域合同同源；当前两端范围及实际签收仍由服务端复核。 */
import { ASSET_TRANSFER_ACTIONS, ASSET_TRANSFER_READ_CODES } from "./asset-transfers";
import { objectOf, arrayOf, ref, type SchemaObject, type ContractOperation } from "./http-openapi-contract";
const text: SchemaObject = { type: "string" }, time: SchemaObject = { type: "string", format: "date-time" };
const revision: SchemaObject = { type: "integer", minimum: 0 };
const action: SchemaObject = { type: "string", enum: [...ASSET_TRANSFER_ACTIONS] };
const command = { operationId: { type: "string", pattern: "^[A-Za-z0-9_-]{1,128}$" } as SchemaObject,
  expectedRevision: revision, reason: { type: "string", maxLength: 500, pattern: "\\S" } as SchemaObject,
  confirmed: { type: "boolean", enum: [true] } as SchemaObject };
const fields = { id: text, tenantId: text, workspaceId: text, assetId: text, assetNo: text, itemGroupId: text, itemGroupName: text,
  fromLocationId: text, fromLocationName: text, toLocationId: text, toLocationName: text,
  status: { type: "string", enum: ["in_transit", "received", "returned"] } as SchemaObject,
  dispatchedAt: time, plannedArrivalAt: time, endedAt: time, reason: text, createdBy: text, revision, updatedAt: time };
export const RENTAL_ASSET_TRANSFER_SCHEMAS: Record<string, SchemaObject> = {
  RentalAssetTransfer: objectOf(fields, Object.keys(fields).filter(key => !["plannedArrivalAt", "endedAt"].includes(key)), false),
  RentalAssetTransferCommand: objectOf(command, Object.keys(command), false),
  DispatchRentalAssetTransferRequest: objectOf({ ...command, assetId: text, fromLocationId: text, toLocationId: text, plannedArrivalAt: time },
    [...Object.keys(command), "assetId", "fromLocationId", "toLocationId"], false),
  RentalAssetTransferReceipt: { oneOf: [objectOf({ status: { type: "string", enum: ["unknown"] } }, ["status"], false),
    objectOf({ status: { type: "string", enum: ["committed"] }, operationId: text, action, objectId: text, revision },
      ["status", "operationId", "action", "objectId", "revision"], false),
    objectOf({ status: { type: "string", enum: ["rejected"] }, operationId: text, action, targetId: text, expectedRevision: revision, message: text },
      ["status", "operationId", "action", "targetId", "expectedRevision", "message"], false)] },
  RentalAssetTransferEvent: objectOf({ id: text, transferId: text, operationId: text, action, revision, reason: text,
    actorUserId: text, createdAt: time, before: ref("RentalAssetTransfer"), after: ref("RentalAssetTransfer") },
    ["id", "transferId", "operationId", "action", "revision", "reason", "actorUserId", "createdAt", "after"], false),
  RentalAssetTransferOptions: objectOf({ timeZone: text, assets: arrayOf(objectOf({ id: text, assetNo: text, itemGroupName: text,
    locationId: text, locationName: text, status: text }, ["id", "assetNo", "itemGroupName", "locationId", "locationName", "status"], false)),
    locations: arrayOf(objectOf({ id: text, name: text }, ["id", "name"], false)) }, ["timeZone", "assets", "locations"], false)
};
const read = (path: string, operationId: string, responseSchema: string | SchemaObject): ContractOperation => ({ method: "get",
  path: `/api/rental/v1/${path}`, operationId, summary: "当前两端地点及原资产范围内读取调拨，原操作按本人键核对", tag: "RentalCore",
  permissions: [...ASSET_TRANSFER_READ_CODES], responseSchema });
export const RENTAL_ASSET_TRANSFER_OPERATIONS: ContractOperation[] = [
  read("asset-transfer-options", "readAssetTransferOptions", "RentalAssetTransferOptions"),
  { ...read("asset-transfers", "listAssetTransfers", arrayOf("RentalAssetTransfer")), parameters: [{ name: "assetId", in: "query", schema: text }] },
  read("asset-transfers/{id}/history", "readAssetTransferHistory", arrayOf("RentalAssetTransferEvent")),
  { ...read("asset-transfer-operations/{operationId}", "readAssetTransferReceipt", "RentalAssetTransferReceipt"),
    parameters: [{ name: "action", in: "query", required: true, schema: action }, { name: "targetId", in: "query", required: true, schema: text }] },
  ...([
    ["asset-transfers", "dispatchAssetTransfer", "dispatch", "DispatchRentalAssetTransferRequest"],
    ["asset-transfers/{id}/receive", "receiveAssetTransfer", "receive", "RentalAssetTransferCommand"],
    ["asset-transfers/{id}/return-to-source", "returnAssetTransfer", "receive", "RentalAssetTransferCommand"]
  ] as const).map(([path, operationId, permission, requestSchema]) => ({ method: "post" as const, path: `/api/rental/v1/${path}`, operationId,
    summary: "明确确认后在原幂等事务提交调出或实际到达；预计到达不释放；unknown只核原键", tag: "RentalCore",
    permissions: [`rental-core:asset:transfer:${permission}`], requestSchema, responseSchema: "RentalAssetTransferReceipt" }))
];
