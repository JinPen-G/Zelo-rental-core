/** 原接收来源公开读合同；字段与领域投影一致，身份/地点范围由原Guard及仓储复验。 */
import { ASSET_PROFILE_ID_PATTERN } from "./asset-operating-profile";
import { STOCK_RECEIVING_PAGE_LIMIT, STOCK_RECEIVING_READ_CODES, type RentalStockReceivingSource } from "./asset-receiving-sources";
import { objectOf, arrayOf, ref, type SchemaObject, type ContractOperation } from "./http-openapi-contract";
const id: SchemaObject = { type: "string", pattern: ASSET_PROFILE_ID_PATTERN };
const instant: SchemaObject = { type: "string", format: "date-time" };
const nullableText: SchemaObject = { type: "string", nullable: true };
const fields: Record<keyof RentalStockReceivingSource, SchemaObject> = {
  sourceType: { type: "string", enum: ["stock_receive"] }, entryId: id, operationId: id, recordedAt: instant,
  itemGroupId: id, locationId: id, receivedQuantity: { type: "integer", minimum: 1 },
  onHandBefore: { type: "integer", minimum: 0 }, onHandAfter: { type: "integer", minimum: 1 },
  batchLabel: { ...nullableText, description: "原手工批次标签，不是可追踪批次身份或批次余额" }, sourceDocumentNo: nullableText,
  currentItemGroupName: { type: "string" }, currentLocationName: { type: "string" }
};
export const RENTAL_RECEIVING_SOURCE_SCHEMAS: Record<string, SchemaObject> = {
  RentalAssetRegistrationSource: { oneOf: [objectOf({ status: { type: "string", enum: ["missing", "conflict"] } }, ["status"], false),
    objectOf({ status: { type: "string", enum: ["recorded"] }, sourceType: { type: "string", enum: ["asset_onboarding"] },
      eventId: id, assetId: id, assetNoAtRegistration: { type: "string" }, recordedAt: instant, quantity: { type: "integer", enum: [1] },
      itemGroupIdAtRegistration: { type: "string", nullable: true, enum: [null] },
      locationIdAtRegistration: { type: "string", nullable: true, enum: [null] } },
    ["status", "sourceType", "eventId", "assetId", "assetNoAtRegistration", "recordedAt", "quantity", "itemGroupIdAtRegistration", "locationIdAtRegistration"], false)] },
  RentalStockReceivingSource: objectOf(fields, Object.keys(fields), false),
  RentalStockReceivingSourcesView: objectOf({ observedAt: instant, recordedThrough: instant, timeZone: { type: "string" },
    filters: objectOf({ itemGroupId: { ...id, nullable: true }, locationId: { ...id, nullable: true } }, ["itemGroupId", "locationId"], false),
    granularity: { type: "string", enum: ["item_group_location"] }, rows: { ...arrayOf(ref("RentalStockReceivingSource")), maxItems: STOCK_RECEIVING_PAGE_LIMIT },
    nextCursor: { type: "string", nullable: true, maxLength: 2048 } },
    ["observedAt", "recordedThrough", "timeZone", "filters", "granularity", "rows", "nextCursor"], false)
};
export const RENTAL_RECEIVING_SOURCE_OPERATIONS: ContractOperation[] = [{ method: "get", path: "/api/rental/v1/stock-receiving-sources",
  operationId: "readStockReceivingSources", summary: "分页读取当前地点范围的原数量入库来源，不确认采购、付款或批次余额", tag: "RentalCore",
  permissions: [...STOCK_RECEIVING_READ_CODES], responseSchema: "RentalStockReceivingSourcesView", parameters: [
    { name: "itemGroupId", in: "query", schema: id }, { name: "locationId", in: "query", schema: id },
    { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: STOCK_RECEIVING_PAGE_LIMIT, default: 50 } },
    { name: "cursor", in: "query", schema: { type: "string", maxLength: 2048, pattern: "^[A-Za-z0-9_-]+$" },
      description: "沿原筛选使用服务端返回的游标。分页截止为记录时点，非采购发生时点；每页仍复核当前授权，不保存跨请求长事务。" }
  ] }];
