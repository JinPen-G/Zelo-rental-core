/** Rental订单、资产、库存、检查、工单及续租事实的唯一MySQL仓储。
 * 保留原聚合/锁/事务与历史依据；当前权限及外部执行由原宿主和领域服务裁定。 */
import { readRentalCategoryCode, rentalCategoryStorageCode } from "./category-identity";
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";
import { lockRentalBusinessTenant, assertRentalBusinessOrderAccessAfterLock } from "./mysql-business-fence";
import { usageDelta } from "./usage-reading";
import { isDeepStrictEqual } from "node:util";
import type { Prisma, $Enums } from "@prisma/client";
import { Decimal, sqltag as sql, join, empty, objectEnumValues, PrismaClientKnownRequestError } from "@prisma/client/runtime/library";
import type { RentalUniqueAttributeClaim } from "./configuration-basis";
import {
  RentalAssetStatus,
  RentalCoreOrderStatus,
  RENTAL_FULFILLMENT_MODES,
  RENTAL_CURRENCY_CODES,
  RENTAL_STOCK_OPERATION_TYPES,
  type RentalCurrency,
  RentalInventoryMode,
  RentalReservationStatus,
  type RentalAllocation,
  type RentalAsset,
  type RentalAssetStatusHistory,
  type RentalAssetStatusHistorySource,
  type RentalCategoryCode,
  type RentalFulfillmentLocationSnapshot,
  type RentalFulfillmentMode,
  type RentalInspectionRecord,
  type CorrectRentalInspectionUsageRequest,
  type RentalOrder,
  type RentalOrderListQuery,
  type RentalOrderListSummary,
  type RentalOrderChange,
  type RentalOrderExtension,
  type RentalOrderLine,
  type RentalQuoteChargeLine,
  type RentalReservation,
  type RentalRuleConfig,
  type RentalStockBalance,
  type RentalStockLedgerEntry,
  type RentalStockLedgerOperationType,
  type RentalStockOperationRequest,
  type RentalStockOperationType,
  type RentalStockDisposition,
  type RentalWorkOrder,
  type RentalWorkOrderAssignee,
  type RentalWorkOrderHistoryEntry,
  type RentalWorkOrderStatus
} from "./contracts";
import { readOrderInspectionBasisInput } from "./mysql-order-inspection-basis";
import { readOriginalOrderRentBasis } from "./mysql-order-rent-basis";
import { RentalOrderRentConfirmationRepository } from "./mysql-order-rent-confirmation";
import { RentalExchangeRentAttributionRepository } from "./mysql-exchange-rent-attribution";
import { RentalExtensionRentAttributionRepository } from "./mysql-extension-rent-attribution";
import type { ConfirmRentInput } from "./order-rent-confirmation";
import type { ReadOrderFunding } from "./mysql-order-rent-confirmation";
import type { RentCashCommand, RentCashReceipt } from "./rent-cash-reconciliation";
import { readAllocationPickupInput } from "./mysql-order-allocation-pickup";
import { RentalOperatingLotRepository } from "./mysql-operating-lots";
import { RentalWorkOrderCostRepository } from "./mysql-work-order-costs";
import { RentalReceiptCostRepository } from "./mysql-receipt-costs";
import type { ReceiptCostAction } from "./receipt-costs";
import { RentalFixedCompositionRepository } from "./mysql-fixed-compositions";
import { lockActiveCategoryBinding, replaceCategoryUniqueClaims, validateActiveCategoryWrite, type CategoryWriteBinding } from "./mysql-category-write";
import { readRentalFulfillmentAdmission } from "./mysql-fulfillment-admission";
import { bufferedRentalPeriod, peakReservedQuantity, reservedRentalPeriod } from "./occupancy";
import type { RentalAssetSchedule, RentalAssetScheduleQuery } from "./asset-schedule";
import { readRentalAssetSchedule } from "./mysql-asset-schedule";
import { RentalAssetOperatingProfileRepository } from "./mysql-asset-operating-profile";
import type { SaveRentalAssetOperatingProfile } from "./asset-operating-profile";
import { readStockReceivingSources } from "./mysql-asset-receiving-sources";
import type { RentalStockReceivingSourcesQuery } from "./asset-receiving-sources";
import { RentalAssetAcquisitionRepository } from "./mysql-asset-acquisitions";
import type { AcquisitionAction } from "./asset-acquisitions";
import { RentalAssetTransferRepository } from "./mysql-asset-transfers";
import { readAssetTransfers } from "./mysql-asset-transfer-read";
import type { DispatchRentalAssetTransferRequest, RentalAssetTransferCommand } from "./asset-transfers";
import { RentalAssetControlRepository } from "./mysql-asset-controls";
import { readAssetControlReservations, readAssetControls, readWorkOrderControlSources } from "./mysql-asset-control-read";
import type { CreateRentalAssetControlRequest, EmergencyRentalAssetControlRequest, ExtendRentalAssetControlRequest,
  RentalAssetControlCommand, SaveRentalAssetControlTypeRequest } from "./asset-controls";
import { rentalOrderDueAt } from "./carrier-shipment";
import { rentalOrderListSort } from "./mysql-order-list-sort";
import { allocateRentalOrderNumber } from "./mysql-order-number";
import { effectiveUnpaidHoldRule } from "./rule-defaults";
import {
  assigneeCanAccessLocation,
  assigneeScopesOverlap,
  resolveAssigneeLocationIds,
  resolveWorkspaceMemberDataScope
} from "./work-order-assignee-scope";
import type { RentalFactRequestContext } from "./fact-request-context";
import type { RentalCoreFactTransaction, RentalCoreFactStorage, RentalCoreFactContacts } from "./core-fact-storage";
export type { RentalCoreFactTransaction, RentalCoreFactStorage, RentalCoreFactContacts } from "./core-fact-storage";

// 所选客户端导出同一runtime空值单例，只对齐生成类型的私有标记，不加载生成Client。
const DbNull = objectEnumValues.instances.DbNull as unknown as typeof Prisma.DbNull;
const JsonNull = objectEnumValues.instances.JsonNull as unknown as typeof Prisma.JsonNull;


/** 参与可用量计算的预占。表上直接带 startAt/endAt，因此不必回连订单。 */
export interface ActiveReservationRow {
  source?: "asset_control";
  orderId?: string;
  assetIds?: string[];
  itemGroupId: string;
  locationId: string;
  quantity: number;
  startAt: string;
  endAt: string;
}

/** Bounded read facts for Core availability arithmetic; no asset attributes,
 * allocation bodies, inventory reservation or initialization writes. */
export interface RentalAvailabilitySnapshot {
  reservations: ActiveReservationRow[];
  assets: Array<Pick<RentalAsset, 'itemGroupId' | 'locationId' | 'status'>>;
  stocks: Array<Pick<RentalStockBalance, 'itemGroupId' | 'locationId' | 'onHandQuantity' | 'maintenanceQuantity'>>;
}
export interface RentalAvailabilitySnapshotQuery { locationId: string; itemGroupIds: string[]; }
const AVAILABILITY_FACT_LIMIT = 10000;

/** Internal current/order-bound history projection. No lines, customer identity,
 * payment evidence, current configuration or mutable aggregate is loaded. */
export type RentalOrderReadFacts = Pick<RentalOrder, 'id' | 'tenantId' | 'orderNo' | 'status'
  | 'startAt' | 'endAt' | 'effectiveEndAt' | 'updatedAt' | 'currency' | 'rentalAmount'
  | 'serviceAmount' | 'discountAmount' | 'couponAmount' | 'depositAmount' | 'preAuthAmount'
  | 'finalPayableAmount' | 'quoteId' | 'ruleVersion' | 'pricingPlanVersion'
  | 'priceVersionId' | 'priceVersion' | 'calendarVersion' | 'fulfillmentMode'
  | 'actualRentalStartAt' | 'carrierRentalDueAt'> & {
    workspaceId: string; ruleSnapshot?: unknown; inspectionTemplateSnapshots?: unknown; calendarFacts?: unknown;
  };

/** The existing order/detail/export predicate, reused by linked historical
 * quote reads. This supplies no tenant/workspace grant independently of ALS. */
export function requestRentalOrderVisibilityWhere(request: Pick<RentalFactRequestContext, "getRequestLocationIds" | "getRequestDataScope" | "getRequestUserId">): Prisma.RentalOrderWhereInput {
  const clauses: Prisma.RentalOrderWhereInput[] = [];
  const locationIds = request.getRequestLocationIds();
  if (locationIds !== undefined) {
    const safeIds = locationIds.length ? locationIds : ["__no_authorized_location__"];
    clauses.push({ OR: [
      { fulfillmentLocationId: { in: safeIds } },
      { returnLocationId: { in: safeIds } }
    ] });
  }
  if (request.getRequestDataScope() === "own") {
    const userId = request.getRequestUserId();
    clauses.push(userId ? { OR: [
      { createdBy: userId },
      { workOrders: { some: { OR: [{ createdBy: userId }, { assigneeId: userId }] } } }
    ] } : { id: "__no_current_user__" });
  }
  return clauses.length ? { AND: clauses } : {};
}

/** 资产状态变更随订单聚合一起提交，避免出现"订单已推进、资产状态没跟上"的中间态。 */
export interface AssetStatusChange {
  assetId: string;
  status: RentalAssetStatus;
  /** 归还实收地点；换地点时与状态推进同事务更新。 */
  locationId?: string;
  reason?: string;
  operator?: string;
}

interface AssetStatusHistoryInput {
  tenantId: string;
  workspaceId: string;
  assetId: string;
  assetNo: string;
  fromStatus?: string | null;
  toStatus: RentalAssetStatus;
  source: RentalAssetStatusHistorySource;
  sourceId?: string;
  reason: string;
  operator?: string;
  recordUnchanged?: boolean;
}

/**
 * 数量库存的隔离变更，同样随订单聚合一起提交。
 *
 * 数量库存没有"单件状态"可以像序列化资产那样转成 maintenance：它只有
 * 在库/已占用/维修三个数量。异常归还时若只释放预占，那批货会直接回到可用池，
 * 下一单就能把坏的租出去。因此必须把数量记进 `maintenanceQuantity` 隔离。
 */
export interface StockQuarantineChange {
  itemGroupId: string;
  locationId: string;
  /** 转入维修隔离的数量，正数。 */
  quantity: number;
  idempotencyKey: string;
  sourceOrderId: string;
  sourceOrderNo: string;
  sourceInspectionId?: string;
  sourceDispositionId?: string;
  batchNo: string;
  reason: string;
  operator: string;
}

/** 租赁归还跨地点时，在订单释放预占的同一事务中转移数量库存。 */
export interface StockReturnTransfer {
  itemGroupId: string;
  fromLocationId: string;
  toLocationId: string;
  quantity: number;
  idempotencyKey: string;
  sourceOrderId: string;
  sourceOrderNo: string;
  sourceInspectionId?: string;
  batchNo: string;
  reason: string;
  operator: string;
}

/**
 * 盘点写入的入参。`maintenanceQuantity` 省略表示"本次不动维修量"，不是 0。
 *
 * `id` 只在余额行还不存在时用得上；已存在时沿用库里的 id，避免同一个
 * (商品, 网点) 因为调用方每次生成新 id 而 upsert 出第二行。
 */
export interface StockCountInput {
  id: string;
  tenantId: string;
  itemGroupId: string;
  locationId: string;
  onHandQuantity: number;
  maintenanceQuantity?: number;
  /** Public balance registration may only create or confirm an unchanged row. */
  initialOnly?: boolean;
}

export interface StockOperationInput extends RentalStockOperationRequest {
  tenantId: string;
  operator: string;
}

export interface AppliedStockOperation {
  operationId: string;
  operationType: RentalStockOperationType;
  idempotent: boolean;
  entries: RentalStockLedgerEntry[];
  /** 原作业事务内确认的余额投影，提交后不再开启当前配置准入。 */
  balances: RentalStockBalance[];
}

/** 领取时一次性消耗的库存。必须与订单写入放在同一事务中。 */
export interface ConsumableStockConsumption {
  itemGroupId: string;
  locationId: string;
  quantity: number;
}

export type RentalFactTx = RentalCoreFactTransaction;

/** Internal bounded read port; not a replacement for the existing manual list. */
export interface RentalInspectionPageQuery { limit: number; cursor?: string; }
export interface RentalInspectionPage {
  items: RentalInspectionRecord[]; nextCursor: string | null; coverage: 'page_not_total';
}
export type RentalInspectionReadFacts = Pick<RentalInspectionRecord, 'id' | 'tenantId' | 'orderId'
  | 'stage' | 'templateId' | 'templateCode' | 'templateVersion' | 'exchangeId' | 'baselineInspectionId' | 'createdAt'> & { exceptions: unknown };
export interface RentalInspectionFactsPage {
  items: RentalInspectionReadFacts[]; nextCursor: string | null; coverage: 'page_not_total';
}
export function parseRentalInspectionPageQuery(value: RentalInspectionPageQuery): RentalInspectionPageQuery {
  const input = structuredClone(value);
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || Object.keys(input).some(key => !['limit', 'cursor'].includes(key))
    || !Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 50
    || (input.cursor !== undefined && (typeof input.cursor !== 'string'
      || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,190}$/u.test(input.cursor)))) {
    throw new BadRequestException('检查记录分页参数无效');
  }
  return input;
}

export interface InventoryLockTarget {
  itemGroupId: string;
  inventoryMode: RentalInventoryMode;
}

export type { RentalUniqueAttributeClaim } from "./configuration-basis";

export interface AssetStatusHistoryMetadata {
  reason?: string;
  operator?: string;
}

/** 原到期worker调用内的候选位置。期限、资金和执行收据仍由原Core核定。 */
export interface RentalExpiredDraftOrderScan {
  after?: { createdAt: Date; id: string };
}

/** 领取逾期/爽约worker调用内的位置，时间字段由对应原队列决定。 */
export interface RentalPickupOrderScan {
  after?: { at: Date; id: string };
}

export type RentalPickupOrderCandidate = Pick<RentalOrder,
  "id" | "status" | "startAt" | "pickupOverdueAt" | "noShowNoticeAt" | "ruleSnapshot">;

/** 原服务消费的事实端口；事务由宿主选择，租户/空间、库侧约束和恢复仍按正式业务核验。 */
export interface RentalCoreFactStore<TTransaction extends RentalCoreFactTransaction = RentalCoreFactTransaction> {
  listOrders(tenantId: string): Promise<RentalOrder[]>;
  /** 仅有界读取原领取逾期/爽约事实，规则期限与执行继续由Core核定。 */
  listPickupOrderCandidates(tenantId: string, kind: "overdue" | "no_show", take: number, scan: RentalPickupOrderScan): Promise<RentalPickupOrderCandidate[]>;
  /** 读取订单承运里程碑类型；取消、改配等资源释放动作在同一事务内复核它。 */
  listCarrierShipmentEventTypes(tenantId: string, orderId: string, tx?: TTransaction): Promise<string[]>;
  /**
   * ORDER-LIST-01：按筛选条件在数据库里分页查订单。`take` 缺省表示不分页（只筛选）。
   * 租户与空间范围与 `listOrders` 完全一致。
   */
  queryOrders(tenantId: string, query: RentalOrderListQuery & { skip?: number; take?: number }): Promise<{ items: RentalOrder[]; total: number; summary?: RentalOrderListSummary }>;
  /** 原软预占/无预占草稿候选；可选scan只安排有界读取，逐单到期与资金由Core核验。 */
  listExpiredDraftOrderIds(tenantId: string, expiredBefore: string, take?: number, scan?: RentalExpiredDraftOrderScan): Promise<string[]>;
  findOrder(tenantId: string, orderId: string, tx?: TTransaction): Promise<RentalOrder | undefined>;
  readOrderFacts?(tenantId: string, workspaceId: string, orderId: string): Promise<RentalOrderReadFacts | undefined>;
  readOrderExplanationState?: RentalCoreFactRepository<TTransaction>['readOrderExplanationState'];
  readOrderInspectionBasis?: RentalCoreFactRepository<TTransaction>['readOrderInspectionBasis'];
  readOrderAllocationPickupBasis?: RentalCoreFactRepository<TTransaction>['readOrderAllocationPickupBasis'];
  readQuotedInspectionTemplates?: RentalCoreFactRepository<TTransaction>['readQuotedInspectionTemplates'];
  /**
   * 对订单行加排他锁，供状态推进动作在读取聚合前调用。
   * 不加锁时确认、配货、取消会各读一份聚合副本、各跑状态机、各整体写回，
   * 后提交者把先提交者的状态覆盖掉（丢失更新），两个动作都返回成功。
   */
  lockOrder(tenantId: string, orderId: string, tx: TTransaction): Promise<void>;
  countOrders(tenantId: string): Promise<number>;
  allocateOrderNumber(tenantId: string, createdAt: string, timeZone: string | undefined, tx: TTransaction): Promise<string>;
  saveOrderAggregate(order: RentalOrder, assetChanges?: AssetStatusChange[], tx?: TTransaction, stockQuarantines?: StockQuarantineChange[], stockTransfers?: StockReturnTransfer[]): Promise<void>;
  lockInventoryTargets(tenantId: string, locationId: string, targets: InventoryLockTarget[], tx: TTransaction): Promise<void>;
  activeReservations(tenantId: string, tx?: TTransaction): Promise<ActiveReservationRow[]>;
  readAssetSchedule?: RentalCoreFactRepository<TTransaction>["readAssetSchedule"];
  assetOperatingProfile?: RentalCoreFactRepository<TTransaction>["assetOperatingProfile"];
  operatingLot?: RentalCoreFactRepository<TTransaction>["operatingLot"];
  fixedComposition?: RentalCoreFactRepository<TTransaction>["fixedComposition"];
  fixedCompositionReceiptRevision?: RentalCoreFactRepository<TTransaction>["fixedCompositionReceiptRevision"];
  fixedCompositions?: RentalCoreFactRepository<TTransaction>["fixedCompositions"];
  fixedCompositionMember?: RentalCoreFactRepository<TTransaction>["fixedCompositionMember"];
  commandFixedComposition?: RentalCoreFactRepository<TTransaction>["commandFixedComposition"];
  operatingLotReceiptRevision?: RentalCoreFactRepository<TTransaction>["operatingLotReceiptRevision"];
  operatingLots?: RentalCoreFactRepository<TTransaction>["operatingLots"];
  commandOperatingLot?: RentalCoreFactRepository<TTransaction>["commandOperatingLot"];
  assetRentalLineage?: RentalCoreFactRepository<TTransaction>["assetRentalLineage"];
  assetOperatingProfileReceiptRevision?: RentalCoreFactRepository<TTransaction>["assetOperatingProfileReceiptRevision"];
  saveAssetOperatingProfile?: RentalCoreFactRepository<TTransaction>["saveAssetOperatingProfile"];
  stockReceivingSources?: RentalCoreFactRepository<TTransaction>["stockReceivingSources"];
  assetAcquisition?: RentalCoreFactRepository<TTransaction>["assetAcquisition"];
  assetAcquisitionReceiptRevision?: RentalCoreFactRepository<TTransaction>["assetAcquisitionReceiptRevision"];
  assetAcquisitions?: RentalCoreFactRepository<TTransaction>["assetAcquisitions"];
  serializedAcquisitionCost?: RentalCoreFactRepository<TTransaction>["serializedAcquisitionCost"];
  operatingLotCosts?: RentalCoreFactRepository<TTransaction>["operatingLotCosts"];
  receiptCost?: RentalCoreFactRepository<TTransaction>["receiptCost"];
  receiptCostAt?: RentalCoreFactRepository<TTransaction>["receiptCostAt"];
  receiptCostRevision?: RentalCoreFactRepository<TTransaction>["receiptCostRevision"];
  commandReceiptCost?: RentalCoreFactRepository<TTransaction>["commandReceiptCost"];
  workOrderCost?: RentalCoreFactRepository<TTransaction>["workOrderCost"];
  workOrderCostAt?: RentalCoreFactRepository<TTransaction>["workOrderCostAt"];
  orderRentBasis?: RentalCoreFactRepository<TTransaction>["orderRentBasis"];
  confirmedOriginalRent?: RentalCoreFactRepository<TTransaction>["confirmedOriginalRent"];
  confirmedOriginalRentCash?: RentalCoreFactRepository<TTransaction>["confirmedOriginalRentCash"];
  originalExchangeRentAdjustments?: RentalCoreFactRepository<TTransaction>["originalExchangeRentAdjustments"];
  confirmedExchangeRentAttributions?: RentalCoreFactRepository<TTransaction>["confirmedExchangeRentAttributions"];
  previewExchangeRentAttribution?: RentalCoreFactRepository<TTransaction>["previewExchangeRentAttribution"];
  confirmExchangeRentAttribution?: RentalCoreFactRepository<TTransaction>["confirmExchangeRentAttribution"];
  verifyExchangeRentReceipt?: RentalCoreFactRepository<TTransaction>["verifyExchangeRentReceipt"];
  originalExtensionRentSources?: RentalCoreFactRepository<TTransaction>["originalExtensionRentSources"];
  confirmedExtensionRentAttributions?: RentalCoreFactRepository<TTransaction>["confirmedExtensionRentAttributions"];
  previewExtensionRentAttribution?: RentalCoreFactRepository<TTransaction>["previewExtensionRentAttribution"];
  confirmExtensionRentAttribution?: RentalCoreFactRepository<TTransaction>["confirmExtensionRentAttribution"];
  verifyExtensionRentReceipt?: RentalCoreFactRepository<TTransaction>["verifyExtensionRentReceipt"];
  reconcileOriginalRentCash?: RentalCoreFactRepository<TTransaction>["reconcileOriginalRentCash"];
  verifyRentCashReceipt?: RentalCoreFactRepository<TTransaction>["verifyRentCashReceipt"];
  confirmOriginalRent?: RentalCoreFactRepository<TTransaction>["confirmOriginalRent"];
  verifyRentConfirmationReceipt?: RentalCoreFactRepository<TTransaction>["verifyRentConfirmationReceipt"];
  workOrderCostRevision?: RentalCoreFactRepository<TTransaction>["workOrderCostRevision"];
  commandWorkOrderCost?: RentalCoreFactRepository<TTransaction>["commandWorkOrderCost"];
  acquisitionCostBasis?: RentalCoreFactRepository<TTransaction>["acquisitionCostBasis"];
  assetAcquisitionOptions?: RentalCoreFactRepository<TTransaction>["assetAcquisitionOptions"];
  commandAssetAcquisition?: RentalCoreFactRepository<TTransaction>["commandAssetAcquisition"];
  assetTransferOptions?: RentalCoreFactRepository<TTransaction>["assetTransferOptions"];
  listAssetTransfers?: RentalCoreFactRepository<TTransaction>["listAssetTransfers"];
  assetTransferHistory?: RentalCoreFactRepository<TTransaction>["assetTransferHistory"];
  dispatchAssetTransfer?: RentalCoreFactRepository<TTransaction>["dispatchAssetTransfer"];
  finishAssetTransfer?: RentalCoreFactRepository<TTransaction>["finishAssetTransfer"];
  assetControlTypes?: RentalCoreFactRepository<TTransaction>["assetControlTypes"];
  saveAssetControlType?: RentalCoreFactRepository<TTransaction>["saveAssetControlType"];
  listAssetControls?: RentalCoreFactRepository<TTransaction>["listAssetControls"];
  assetControlHistory?: RentalCoreFactRepository<TTransaction>["assetControlHistory"];
  assetControlConflicts?: RentalCoreFactRepository<TTransaction>["assetControlConflicts"];
  createAssetControl?: RentalCoreFactRepository<TTransaction>["createAssetControl"];
  changeAssetControl?: RentalCoreFactRepository<TTransaction>["changeAssetControl"];
  readAvailabilitySnapshot?(tenantId: string, workspaceId: string, query: RentalAvailabilitySnapshotQuery, tx?: TTransaction): Promise<RentalAvailabilitySnapshot>;
  /**
   * 对该地点下某商品组的资产行加排他锁，供配货使用。
   *
   * 与 lockInventoryTargets 同理：拿到锁后再读资产与既有分配，才能让同一资源的
   * 并发配货串行。缺这一步时两张订单锁的是各自的订单行、互不争锁，
   * 双方都读到"资产可用且无占用分配"，各自挑中同一台资产并提交。
   */
  lockAssetsForAllocation(tenantId: string, itemGroupId: string, locationId: string, tx: TTransaction): Promise<void>;
  /**
   * 已被有效分配占住的资产 id。
   *
   * 必须支持 tx：配货在事务内挑资产，若这里走独立连接的 autocommit 读，
   * 就看不到并发事务已提交但本连接快照之外的分配。
   */
  allocatedAssetIds(tenantId: string, tx?: TTransaction, excludeOrderId?: string): Promise<Set<string>>;
  listAssets(tenantId: string, tx?: TTransaction): Promise<RentalAsset[]>;
  listAssetStatusHistory(tenantId: string, assetId: string, tx?: TTransaction): Promise<RentalAssetStatusHistory[]>;
  upsertAsset(asset: RentalAsset, uniqueAttributes?: RentalUniqueAttributeClaim[], statusChange?: AssetStatusHistoryMetadata, expectedBinding?: CategoryWriteBinding): Promise<void>;
  listStockBalances(tenantId: string, tx?: TTransaction): Promise<RentalStockBalance[]>;
  upsertStockBalance(balance: RentalStockBalance): Promise<void>;
  /**
   * 盘点写入。与 `upsertStockBalance`（只用于建样例数据）分开，因为它必须锁行：
   * `maintenanceQuantity` 现在有第二个写者，见 `saveOrderAggregate` 的异常隔离。
   */
  applyStockCount(input: StockCountInput): Promise<RentalStockBalance>;
  listStockLedger(tenantId: string, filters?: { itemGroupId?: string; locationId?: string; limit?: number }, tx?: TTransaction): Promise<RentalStockLedgerEntry[]>;
  applyStockOperation(input: StockOperationInput): Promise<AppliedStockOperation>;
  /** 锁余额、扣在手、追加 consume 流水；调用方随后在同一事务内保存订单领取事实。 */
  consumeStockForOrder(tenantId: string, orderId: string, lines: ConsumableStockConsumption[], operator: string, tx: TTransaction): Promise<void>;
  listStockDispositions(tenantId: string, orderId?: string, tx?: TTransaction): Promise<RentalStockDisposition[]>;
  upsertStockDisposition(disposition: RentalStockDisposition, tx?: TTransaction): Promise<RentalStockDisposition>;
  restoreStockDisposition(tenantId: string, dispositionId: string, operator: string, tx?: TTransaction): Promise<RentalStockDisposition>;
  writeOffStockDisposition(tenantId: string, dispositionId: string, reason: string, operator: string, tx?: TTransaction): Promise<RentalStockDisposition>;
  listWorkOrders(tenantId: string, status?: RentalWorkOrderStatus, tx?: TTransaction): Promise<RentalWorkOrder[]>;
  listWorkOrderAssignees(tenantId: string, locationId?: string, tx?: TTransaction): Promise<RentalWorkOrderAssignee[]>;
  listWorkOrderHistory(tenantId: string, workOrderId: string, tx?: TTransaction): Promise<RentalWorkOrderHistoryEntry[]>;
  upsertWorkOrder(workOrder: RentalWorkOrder, tx?: TTransaction): Promise<RentalWorkOrder>;
  assignWorkOrder(tenantId: string, workOrderId: string, assigneeId?: string, assigneeName?: string, tx?: TTransaction): Promise<RentalWorkOrder>;
  transitionWorkOrder(tenantId: string, workOrderId: string, action: "start" | "submit" | "review" | "cancel", operator: string, input?: { result?: string; attachments?: string[]; decision?: "approved" | "rejected"; reason?: string }, tx?: TTransaction): Promise<RentalWorkOrder>;
  listInspections(tenantId: string, orderId: string, tx?: TTransaction): Promise<RentalInspectionRecord[]>;
  listInspectionsPage?(tenantId: string, orderId: string, query: RentalInspectionPageQuery, tx?: TTransaction): Promise<RentalInspectionPage>;
  readInspectionFactsPage?(tenantId: string, workspaceId: string, orderId: string, query: RentalInspectionPageQuery): Promise<RentalInspectionFactsPage>;
  insertInspection(record: RentalInspectionRecord, tx?: TTransaction): Promise<void>;
  correctInspectionUsage(
    tenantId: string,
    orderId: string,
    inspectionId: string,
    input: CorrectRentalInspectionUsageRequest,
    operator: string,
    tx?: TTransaction
  ): Promise<RentalInspectionRecord>;
  /** 续租记录（需求 4.6.9）。只追加与改状态，不改金额——金额是申请时固化的事实。 */
  listExtensions(tenantId: string, orderId: string, tx?: TTransaction): Promise<RentalOrderExtension[]>;
  listOrderChanges(tenantId: string, orderId: string, tx?: TTransaction): Promise<RentalOrderChange[]>;
  insertExtension(extension: RentalOrderExtension, tx?: TTransaction): Promise<void>;
  insertOrderChange(change: RentalOrderChange, tx?: TTransaction): Promise<void>;
  markExtensionEffective(
    tenantId: string,
    extensionId: string,
    at: string,
    paidAt: string | undefined,
    tx?: TTransaction
  ): Promise<void>;
  cancelExtensions(tenantId: string, extensionIds: string[], tx?: TTransaction): Promise<void>;
  updateExtensionPricingSnapshot(tenantId: string, orderId: string, extensionId: string, snapshot: NonNullable<RentalOrderExtension["pricingSnapshot"]>, tx: TTransaction): Promise<void>;
}

const ACTIVE_RESERVATION_STATES: $Enums.RentalReservationState[] = ["SOFT", "CONFIRMED", "FULFILLED"];
const IN_USE_ALLOCATION_STATES = ["pre_assigned", "locked", "allocated", "picked_up"];

function iso(value: Date): string {
  return value.toISOString();
}

function optionalIso(value: Date | null): string | undefined {
  return value ? value.toISOString() : undefined;
}

function num(value: Decimal): number {
  return Number(value);
}

function lower<T extends string>(value: string): T {
  return value.toLowerCase() as T;
}

function upper<T extends string>(value: string): T {
  return value.toUpperCase() as T;
}

/** Raw SQL returns mapped database enum values; a generic type cannot decode them. */
function assetStateFromSql(value: string): $Enums.RentalAssetState {
  if (!Object.values(RentalAssetStatus).some(status => status === value)) {
    throw new ConflictException("资产数据库状态无效，不能猜测可租限制");
  }
  return upper<$Enums.RentalAssetState>(value);
}

async function appendAssetStatusHistory(client: RentalFactTx, input: AssetStatusHistoryInput) {
  const fromStatus = input.fromStatus ? upper<$Enums.RentalAssetState>(input.fromStatus) : null;
  const toStatus = upper<$Enums.RentalAssetState>(input.toStatus);
  if (fromStatus === toStatus && !input.recordUnchanged) return;
  await client.rentalAssetStatusHistory.create({
    data: {
      id: randomUUID(),
      tenantId: input.tenantId,
      workspaceId: input.workspaceId,
      assetId: input.assetId,
      assetNo: input.assetNo,
      fromStatus,
      toStatus,
      source: input.source,
      sourceId: input.sourceId ?? null,
      reason: input.reason.trim().slice(0, 500),
      operator: (input.operator ?? "系统").trim().slice(0, 191) || "系统"
    }
  });
}

function toAssetStatusHistory(row: Prisma.RentalAssetStatusHistoryGetPayload<{}>): RentalAssetStatusHistory {
  return {
    id: row.id,
    tenantId: row.tenantId,
    workspaceId: row.workspaceId,
    assetId: row.assetId,
    assetNo: row.assetNo,
    fromStatus: row.fromStatus ? lower<RentalAssetStatus>(row.fromStatus) : undefined,
    toStatus: lower<RentalAssetStatus>(row.toStatus),
    source: row.source as RentalAssetStatusHistorySource,
    sourceId: row.sourceId ?? undefined,
    reason: row.reason,
    operator: row.operator,
    createdAt: row.createdAt.toISOString()
  };
}

function toStockDisposition(row: Prisma.RentalStockDispositionGetPayload<{}>): RentalStockDisposition {
  return {
    id: row.id,
    tenantId: row.tenantId,
    workspaceId: row.workspaceId,
    orderId: row.orderId,
    inspectionId: row.inspectionId ?? undefined,
    returnBatchKey: row.returnBatchKey,
    dedupeKey: row.dedupeKey,
    itemGroupId: row.itemGroupId,
    locationId: row.locationId,
    assetId: row.assetId ?? undefined,
    quantity: row.quantity,
    receivedAt: row.receivedAt.toISOString(),
    bufferUntil: row.bufferUntil.toISOString(),
    status: row.status as RentalStockDisposition["status"],
    blockReason: row.blockReason ?? undefined,
    restoredQuantity: row.restoredQuantity,
    restoredAt: row.restoredAt?.toISOString(),
    restoredBy: row.restoredBy ?? undefined,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  };
}

function toStockLedgerEntry(row: Prisma.RentalStockLedgerEntryGetPayload<{
  include: { itemGroup: { select: { code: true; name: true } }; location: { select: { name: true } } };
}>): RentalStockLedgerEntry {
  return {
    id: row.id,
    tenantId: row.tenantId,
    workspaceId: row.workspaceId,
    operationId: row.operationId,
    entryKind: row.entryKind as RentalStockLedgerEntry["entryKind"],
    operationType: row.operationType as RentalStockLedgerEntry["operationType"],
    itemGroupId: row.itemGroupId,
    itemGroupCode: row.itemGroup?.code ?? "",
    itemGroupName: row.itemGroup?.name ?? "",
    locationId: row.locationId,
    locationName: row.location?.name ?? "",
    quantityDelta: row.quantityDelta,
    onHandBefore: row.onHandBefore,
    onHandAfter: row.onHandAfter,
    maintenanceDelta: row.maintenanceDelta ?? 0,
    reservedQuantity: row.reservedQuantity,
    maintenanceQuantity: row.maintenanceQuantity,
    reason: row.reason,
    batchNo: row.batchNo ?? undefined,
    sourceDocumentNo: row.sourceDocumentNo ?? undefined,
    sourceOrderId: row.sourceOrderId ?? undefined,
    sourceInspectionId: row.sourceInspectionId ?? undefined,
    sourceDispositionId: row.sourceDispositionId ?? undefined,
    idempotencyKey: row.idempotencyKey,
    operator: row.operator,
    createdAt: row.createdAt.toISOString()
  };
}

function toWorkOrder(row: Prisma.RentalWorkOrderGetPayload<{}>): RentalWorkOrder {
  return {
    id: row.id,
    tenantId: row.tenantId,
    workspaceId: row.workspaceId,
    workNo: row.workNo,
    type: row.type as RentalWorkOrder["type"],
    status: row.status as RentalWorkOrderStatus,
    dispositionId: row.dispositionId ?? undefined,
    orderId: row.orderId ?? undefined,
    inspectionId: row.inspectionId ?? undefined,
    itemGroupId: row.itemGroupId,
    locationId: row.locationId,
    assetId: row.assetId ?? undefined,
    quantity: row.quantity,
    assigneeId: row.assigneeId ?? undefined,
    assigneeName: row.assigneeName ?? undefined,
    reason: row.reason,
    result: row.result ?? undefined,
    attachments: (row.attachments ?? []) as string[],
    startedAt: row.startedAt?.toISOString(),
    submittedAt: row.submittedAt?.toISOString(),
    reviewedAt: row.reviewedAt?.toISOString(),
    reviewedBy: row.reviewedBy ?? undefined,
    reviewReason: row.reviewReason ?? undefined,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString()
  };
}

/** 原聚合读写在同一调用方事务提交。当前身份/范围、组织算法与检查事件由宿主供给。 */
export class RentalCoreFactRepository<TTransaction extends RentalCoreFactTransaction = RentalCoreFactTransaction> implements RentalCoreFactStore<TTransaction> {
  constructor(private readonly store: RentalCoreFactStorage<TTransaction>,
    private readonly contacts: RentalCoreFactContacts<TTransaction>) {}

  private operatingProfileRepository() {
    return new RentalAssetOperatingProfileRepository(this.store, this.contacts,
      (tx, tenantId, workspaceId, assetId) => this.assetVisibilityWhere(tx, tenantId, workspaceId, assetId));
  }
  private lotRepository() { return new RentalOperatingLotRepository(this.store, this.contacts,
    (tx, tenantId, id, revision, claimId) => this.acquisitionRepository().operatingLotSource(tx, tenantId, id, revision, claimId)); }
  private compositionRepository() { return new RentalFixedCompositionRepository(this.store, this.contacts,
    (tx, tenantId, kind, id, active, lock) => kind === "asset" ? this.operatingProfileRepository().compositionSource(tx, tenantId, id, lock)
      : this.lotRepository().compositionSource(tx, tenantId, id, active, lock)); }
  fixedComposition(tenantId: string, id: string, allowMissing = false) { return this.compositionRepository().read(tenantId, id, allowMissing); }
  async fixedCompositionReceiptRevision(tenantId: string, id: string, allowMissing: boolean) { return (await this.compositionRepository().read(tenantId, id, allowMissing, true))?.record.revision ?? null; }
  fixedCompositions(tenantId: string, after?: string) { return this.compositionRepository().list(tenantId, after); }
  fixedCompositionMember(tenantId: string, kind: import("./fixed-compositions").CompositionMemberRef["kind"], id: string) { return this.compositionRepository().member(tenantId, kind, id); }
  commandFixedComposition(tenantId: string, id: string, action: import("./fixed-compositions").CompositionAction, input: unknown, tx: TTransaction) {
    return this.compositionRepository().command(tenantId, id, action, input, tx);
  }
  operatingLot(tenantId: string, id: string, allowMissing = false) { return this.lotRepository().read(tenantId, id, allowMissing); }
  async operatingLotReceiptRevision(tenantId: string, id: string, allowMissing: boolean) { return (await this.lotRepository().read(tenantId, id, allowMissing, true))?.record.revision ?? null; }
  operatingLots(tenantId: string, after?: string, acquisitionId?: string) { return this.lotRepository().list(tenantId, after, acquisitionId); }
  commandOperatingLot(tenantId: string, id: string, action: import("./operating-lots").LotAction, input: unknown, tx: TTransaction) {
    return this.lotRepository().command(tenantId, id, action, input, tx);
  }
  private acquisitionRepository() { return new RentalAssetAcquisitionRepository(this.store, this.contacts,
    (tx, tenantId, workspaceId, assetId) => this.assetVisibilityWhere(tx, tenantId, workspaceId, assetId)); }
  assetAcquisition(tenantId: string, id: string, allowMissing = false) { return this.acquisitionRepository().read(tenantId, id, allowMissing); }
  assetAcquisitionReceiptRevision(tenantId: string, id: string, allowMissing: boolean) { return this.acquisitionRepository().receiptRevision(tenantId, id, allowMissing); }
  readFileAssetAcquisition(tenantId: string, id: string, tx: TTransaction, purpose: "ordinary" | "original_result", revision?: number) {
    return this.acquisitionRepository().fileReference(tenantId, id, tx, purpose, revision);
  }
  assetAcquisitions(tenantId: string, offset: number, sourceType?: string, sourceId?: string) { return this.acquisitionRepository().list(tenantId, offset, sourceType, sourceId); }
  private receiptCosts() { return new RentalReceiptCostRepository(this.store, this.contacts, this.acquisitionRepository()); }
  serializedAcquisitionCost(tenantId: string, assetId: string) {
    const costs = this.receiptCosts();
    return this.operatingProfileRepository().acquisitionCost(tenantId, assetId, (tx, id) => costs.confirmedSource(tx, tenantId, id));
  }
  operatingLotCosts(tenantId: string, id: string, revision: number) {
    const costs = this.receiptCosts();
    return this.lotRepository().costs(tenantId, id, revision, (tx, claimId) => costs.confirmedSource(tx, tenantId, claimId));
  }
  receiptCostAt(tenantId: string, id: string, knownAt: string) { return this.receiptCosts().readAt(tenantId, id, knownAt); }
  receiptCost(tenantId: string, id: string) { return this.receiptCosts().read(tenantId, id); }
  receiptCostRevision(tenantId: string, id: string, original: boolean) { return this.receiptCosts().revision(tenantId, id, original); }
  commandReceiptCost(tenantId: string, id: string, action: ReceiptCostAction, input: unknown, tx: TTransaction) {
    return this.receiptCosts().command(tenantId, id, action, input, tx);
  }
  private workOrderCosts() {
    return new RentalWorkOrderCostRepository(this.store, this.contacts, () => this.workOrderVisibilityWhere(),
      (tx, tenantId, workspaceId, id) => this.assetVisibilityWhere(tx, tenantId, workspaceId, id));
  }
  workOrderCostAt(tenantId: string, id: string, knownAt: string) { return this.workOrderCosts().readAt(tenantId, id, knownAt); }
  orderRentBasis(tenantId: string, id: string) {
    return readOriginalOrderRentBasis(this.store, this.contacts, tenantId, id, () => this.requestOrderVisibilityWhere(),
      (tx, workspaceId) => this.assetVisibilityWhere(tx, tenantId, workspaceId));
  }
  private rentConfirmation(tenantId: string) {
    return new RentalOrderRentConfirmationRepository(this.store, this.contacts, () => this.requestOrderVisibilityWhere(),
      (tx, workspaceId) => this.assetVisibilityWhere(tx, tenantId, workspaceId),
      (tenantId, id, tx) => this.lockOrder(tenantId, id, tx));
  }
  private extensionRentAttribution(tenantId: string) {
    return new RentalExtensionRentAttributionRepository(this.store, this.contacts, () => this.requestOrderVisibilityWhere(),
      (tx, workspaceId) => this.assetVisibilityWhere(tx, tenantId, workspaceId),
      (tenant, id, tx) => this.lockOrder(tenant, id, tx), (tenant, id, tx) => this.findOrder(tenant, id, tx));
  }
  originalExtensionRentSources(tenantId: string, id: string) { return this.extensionRentAttribution(tenantId).sources(tenantId, id); }
  confirmedExtensionRentAttributions(tenantId: string, id: string) { return this.extensionRentAttribution(tenantId).list(tenantId, id); }
  previewExtensionRentAttribution(tenantId: string, id: string, extensionId: string) {
    return this.extensionRentAttribution(tenantId).preview(tenantId, id, extensionId);
  }
  confirmExtensionRentAttribution(tenantId: string, id: string, extensionId: string,
    input: import("./extension-rent-attribution").ConfirmExtensionRentInput, tx: TTransaction) {
    return this.extensionRentAttribution(tenantId).confirm(tenantId, id, extensionId, input, tx);
  }
  verifyExtensionRentReceipt(tenantId: string, id: string, receipt?: Exclude<import("./extension-rent-attribution").ExtensionRentReceipt, { status: "unknown" }>) {
    return this.extensionRentAttribution(tenantId).verifyReceipt(tenantId, id, receipt);
  }
  private exchangeRentAttribution(tenantId: string) {
    const original = this.rentConfirmation(tenantId);
    return new RentalExchangeRentAttributionRepository(this.store, this.contacts, () => this.requestOrderVisibilityWhere(),
      (tx, workspaceId) => this.assetVisibilityWhere(tx, tenantId, workspaceId),
      (tenant, id, tx) => this.lockOrder(tenant, id, tx), (tenant, id, tx) => this.findOrder(tenant, id, tx),
      (tenant, id, tx) => original.confirmed(tenant, id, tx));
  }
  confirmedExchangeRentAttributions(tenantId: string, id: string) { return this.exchangeRentAttribution(tenantId).list(tenantId, id); }
  previewExchangeRentAttribution(tenantId: string, id: string, exchangeId: string) {
    return this.exchangeRentAttribution(tenantId).preview(tenantId, id, exchangeId);
  }
  confirmExchangeRentAttribution(tenantId: string, id: string, exchangeId: string,
    input: import("./exchange-rent-attribution").ConfirmExchangeRentInput, tx: TTransaction) {
    return this.exchangeRentAttribution(tenantId).confirm(tenantId, id, exchangeId, input, tx);
  }
  verifyExchangeRentReceipt(tenantId: string, id: string, receipt?: Exclude<import("./exchange-rent-attribution").ExchangeRentReceipt, { status: "unknown" }>) {
    return this.exchangeRentAttribution(tenantId).verifyReceipt(tenantId, id, receipt);
  }
  confirmedOriginalRent(tenantId: string, id: string) { return this.rentConfirmation(tenantId).confirmed(tenantId, id); }
  confirmedOriginalRentCash(tenantId: string, id: string,
    funding: ReadOrderFunding<TTransaction>) {
    return this.rentConfirmation(tenantId).cash(tenantId, id, funding, (tenant, order, tx) => this.findOrder(tenant, order, tx));
  }
  originalExchangeRentAdjustments(tenantId: string, id: string) {
    return this.rentConfirmation(tenantId).exchangeAdjustments(tenantId, id, (tenant, order, tx) => this.findOrder(tenant, order, tx));
  }
  reconcileOriginalRentCash(tenantId: string, id: string, input: RentCashCommand, tx: TTransaction, funding: ReadOrderFunding<TTransaction>) {
    return this.rentConfirmation(tenantId).reconcileCash(tenantId, id, input, tx, funding, (tenant, order, sourceTx) => this.findOrder(tenant, order, sourceTx));
  }
  verifyRentCashReceipt(tenantId: string, id: string, receipt?: Extract<RentCashReceipt, { status: "committed" }>) {
    return this.rentConfirmation(tenantId).verifyCashReceipt(tenantId, id, receipt);
  }
  confirmOriginalRent(tenantId: string, id: string, input: ConfirmRentInput, tx: TTransaction) {
    return this.rentConfirmation(tenantId).confirm(tenantId, id, input, tx);
  }
  verifyRentConfirmationReceipt(tenantId: string, id: string, key?: { quoteLine: number; previewToken: string }) {
    return this.rentConfirmation(tenantId).verifyReceipt(tenantId, id, key);
  }
  workOrderCost(tenantId: string, id: string) { return this.workOrderCosts().read(tenantId, id); }
  workOrderCostRevision(tenantId: string, id: string, original: boolean, receiptRevision?: number) { return this.workOrderCosts().revision(tenantId, id, original, receiptRevision); }
  commandWorkOrderCost(tenantId: string, id: string, action: ReceiptCostAction, input: unknown, tx: TTransaction) {
    return this.workOrderCosts().command(tenantId, id, action, input, tx);
  }
  acquisitionCostBasis(tenantId: string, id: string, revision: number) {
    return this.acquisitionRepository().costBasis(tenantId, id, revision);
  }
  assetAcquisitionOptions(tenantId: string, itemGroupId?: string, locationId?: string, sourceOffset = 0) { return this.acquisitionRepository().options(tenantId, itemGroupId, locationId, sourceOffset); }
  commandAssetAcquisition(tenantId: string, id: string, action: AcquisitionAction, input: unknown, tx: TTransaction) {
    return this.acquisitionRepository().command(tenantId, id, action, input, tx);
  }
  stockReceivingSources(tenantId: string, query: RentalStockReceivingSourcesQuery) {
    return readStockReceivingSources(this.store, this.contacts, tenantId, query, () => this.staffLocationWhere());
  }
  assetOperatingProfile(tenantId: string, assetId: string) { return this.operatingProfileRepository().read(tenantId, assetId); }
  assetRentalLineage(tenantId: string, assetId: string, query: import("./asset-rental-lineage").RentalAssetRentalLineageQuery) {
    return this.operatingProfileRepository().rentalLineage(tenantId, assetId, query, () => this.requestOrderVisibilityWhere());
  }
  assetOperatingProfileReceiptRevision(tenantId: string, assetId: string) { return this.operatingProfileRepository().receiptRevision(tenantId, assetId); }
  saveAssetOperatingProfile(tenantId: string, assetId: string, input: SaveRentalAssetOperatingProfile, tx: TTransaction) {
    return this.operatingProfileRepository().save(tenantId, assetId, input, tx);
  }

  private transferRepository() {
    return new RentalAssetTransferRepository(this.store, this.contacts, {
      assetWhere: (tx, tenantId, workspaceId, assetId) => this.assetVisibilityWhere(tx, tenantId, workspaceId, assetId),
      lockInventory: (tenantId, locationId, targets, tx) => this.lockInventoryTargets(tenantId, locationId, targets, tx),
      reservations: (tenantId, tx) => this.activeReservations(tenantId, tx)
    });
  }
  assetTransferOptions(tenantId: string) { return this.transferRepository().options(tenantId); }
  listAssetTransfers(tenantId: string, assetId?: string) { return this.transferRepository().list(tenantId, assetId); }
  assetTransferHistory(tenantId: string, id: string) { return this.transferRepository().history(tenantId, id); }
  dispatchAssetTransfer(tenantId: string, input: DispatchRentalAssetTransferRequest, tx: TTransaction) { return this.transferRepository().dispatch(tenantId, input, tx); }
  finishAssetTransfer(tenantId: string, id: string, action: "receive" | "return_to_source", input: RentalAssetTransferCommand, tx: TTransaction) {
    return this.transferRepository().finish(tenantId, id, action, input, tx);
  }

  private controlRepository() {
    return new RentalAssetControlRepository(this.store, this.contacts, {
      assetWhere: (tx, tenantId, workspaceId, assetId) => this.assetVisibilityWhere(tx, tenantId, workspaceId, assetId),
      orderWhere: () => this.requestOrderVisibilityWhere(),
      lockInventory: (tenantId, locationId, targets, tx) => this.lockInventoryTargets(tenantId, locationId, targets, tx),
      reservations: (tenantId, tx) => this.activeReservations(tenantId, tx),
      assignees: (tenantId, locationId, tx) => this.listWorkOrderAssignees(tenantId, locationId, tx),
      createWork: (work, tx, controlId) => this.upsertWorkOrder(work, tx, controlId)
    });
  }
  assetControlTypes(tenantId: string) { return this.controlRepository().types(tenantId); }
  saveAssetControlType(tenantId: string, input: SaveRentalAssetControlTypeRequest, tx: TTransaction) { return this.controlRepository().saveType(tenantId, input, tx); }
  listAssetControls(tenantId: string, assetId?: string) { return this.controlRepository().list(tenantId, assetId); }
  assetControlHistory(tenantId: string, id: string) { return this.controlRepository().history(tenantId, id); }
  assetControlConflicts(tenantId: string, id: string) { return this.controlRepository().conflicts(tenantId, id); }
  readFileAssetControl(tenantId: string, id: string, tx: TTransaction) { return this.controlRepository().fileReference(tenantId, id, tx); }
  createAssetControl(tenantId: string, input: CreateRentalAssetControlRequest | EmergencyRentalAssetControlRequest, emergency: boolean, tx: TTransaction) {
    return this.controlRepository().create(tenantId, input, emergency, tx);
  }
  changeAssetControl(tenantId: string, id: string, action: "extend" | "cancel" | "release", input: RentalAssetControlCommand | ExtendRentalAssetControlRequest, tx: TTransaction) {
    return this.controlRepository().change(tenantId, id, action, input, tx);
  }

  /** Separate frozen inspection reference transport, with the same original
   * parent visibility. Missing history never falls back to mutable templates. */
  async readOrderInspectionBasis(tenantId: string, workspaceId: string, orderId: string) {
    return readOrderInspectionBasisInput(this.store, tenantId, workspaceId, orderId,
      () => this.requestOrderVisibilityWhere(), this.contacts);
  }

  /** One explicit allocation/asset only; reuse the original order and asset
   * predicates without enumerating owned assets or reading current checks. */
  async readOrderAllocationPickupBasis(tenantId: string, workspaceId: string, orderId: string, allocationId: string) {
    return readAllocationPickupInput(this.store, tenantId, workspaceId, orderId, allocationId,
      () => this.requestOrderVisibilityWhere(), assetId => this.assetVisibilityWhere(this.store, tenantId, workspaceId, assetId), this.contacts);
  }

  /** Recover only the original linked quote's frozen checks, under the original
   * order visibility. Never read current tenant templates or create history. */
  async readQuotedInspectionTemplates(tenantId: string, orderId: string, tx?: TTransaction) {
    const client = tx ?? this.store, workspaceId = await this.contacts.resolveWorkspaceId(client, tenantId);
    const parent = await client.rentalOrder.findFirst({
      where: { id: orderId, tenantId, workspaceId, ...this.requestOrderVisibilityWhere() },
      select: { id: true, tenantId: true, workspaceId: true, quoteId: true, categoryCode: true, categoryVersionId: true, updatedAt: true }
    });
    if (!parent) throw new NotFoundException("订单不存在或不可读取原检查依据");
    if (parent.id !== orderId || parent.tenantId !== tenantId || parent.workspaceId !== workspaceId)
      throw new ForbiddenException("原检查依据订单不属于当前读取范围");
    if (!(parent.updatedAt instanceof Date) || !Number.isFinite(parent.updatedAt.getTime()))
      throw new ConflictException("原检查依据订单修订不可核对");
    if (!parent.quoteId) return undefined;
    const rows = await client.$queryRaw<Array<{ orderId: string; tenantId: string; workspaceId: string; quoteId: string;
      categoryCode: string; categoryVersionId: string | null; templates: unknown }>>(sql`
      SELECT o.id AS orderId, o.tenantId, o.workspaceId, q.id AS quoteId, q.categoryCode, q.categoryVersionId,
        CASE WHEN JSON_TYPE(q.inspectionTemplateSnapshots) IS NULL OR JSON_TYPE(q.inspectionTemplateSnapshots) = 'NULL' THEN NULL
          WHEN JSON_TYPE(q.inspectionTemplateSnapshots) = 'ARRAY' AND JSON_LENGTH(q.inspectionTemplateSnapshots) <= 200
            AND OCTET_LENGTH(CAST(q.inspectionTemplateSnapshots AS CHAR)) <= 1048576 THEN q.inspectionTemplateSnapshots
          ELSE JSON_OBJECT('readLimitExceeded', TRUE) END AS templates
      FROM rental_orders AS o JOIN rental_quotes AS q ON q.id = o.quoteId AND q.tenantId = o.tenantId AND q.workspaceId = o.workspaceId
        AND q.categoryCode = o.categoryCode AND q.categoryVersionId <=> o.categoryVersionId
      WHERE o.id = ${orderId} AND o.tenantId = ${tenantId} AND o.workspaceId = ${workspaceId}
        AND o.quoteId = ${parent.quoteId} AND o.updatedAt = ${parent.updatedAt} LIMIT 1`);
    const row = rows[0];
    if (rows.length !== 1 || row.orderId !== parent.id || row.tenantId !== tenantId || row.workspaceId !== workspaceId
      || row.quoteId !== parent.quoteId || readRentalCategoryCode(row.categoryCode) !== readRentalCategoryCode(parent.categoryCode)
      || row.categoryVersionId !== parent.categoryVersionId) throw new ConflictException("原报价检查依据关联缺失或读取期间变化");
    if (row.templates === null || row.templates === undefined) return undefined;
    let templates = row.templates;
    if (typeof templates === "string") {
      try { templates = JSON.parse(templates); } catch { throw new ConflictException("原报价检查快照JSON不可读"); }
    }
    return { quoteId: row.quoteId, categoryCode: readRentalCategoryCode(row.categoryCode), categoryVersionId: row.categoryVersionId ?? undefined, templates };
  }

  /** Bounded explanation metadata only; no allocations' asset/contact JSON,
   * change request/diff, pricing snapshots or financial receipt inference. */
  async readOrderExplanationState(tenantId: string, workspaceId: string, orderId: string) {
    if (await this.contacts.resolveWorkspaceId(this.store, tenantId) !== workspaceId) throw new ForbiddenException('解释事实空间变化');
    const where = () => ({ id: orderId, tenantId, workspaceId, ...this.requestOrderVisibilityWhere() });
    const before = await this.store.rentalOrder.findFirst({ where: where(), select: { id: true, updatedAt: true } });
    if (!before) throw new NotFoundException('解释事实关联订单不可读');
    const allocations = await this.store.rentalAllocation.findMany({ where: { orderId, order: where() }, take: 201,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { id: true, orderId: true, status: true, quantity: true } });
    if (allocations.length > 200) throw new ServiceUnavailableException('解释分配事实超过上限');
    const changes = await this.store.rentalOrderChange.findMany({ where: { tenantId, workspaceId, orderId }, take: 51,
      orderBy: [{ sequence: 'asc' }, { id: 'asc' }], select: { id: true, tenantId: true, workspaceId: true, orderId: true,
        type: true, status: true, requestedAt: true, appliedAt: true } });
    const extensions = await this.store.rentalOrderExtension.findMany({ where: { tenantId, workspaceId, orderId }, take: 51,
      orderBy: [{ sequence: 'asc' }, { id: 'asc' }], select: { id: true, tenantId: true, workspaceId: true, orderId: true,
        status: true, originalEndAt: true, newEndAt: true } });
    const after = await this.store.rentalOrder.findFirst({ where: where(), select: { id: true, updatedAt: true } });
    if (!after || after.updatedAt.getTime() !== before.updatedAt.getTime()
      || await this.contacts.resolveWorkspaceId(this.store, tenantId) !== workspaceId) throw new ConflictException('解释事实读取期间订单或范围变化');
    if (allocations.some(row => row.orderId !== orderId) || [...changes, ...extensions].some(row => row.tenantId !== tenantId
      || row.workspaceId !== workspaceId || row.orderId !== orderId)) throw new ConflictException('解释事实来源绑定无效');
    return { orderId, tenantId, workspaceId, sourceOrderUpdatedAt: iso(before.updatedAt),
      allocations: allocations.map(({ orderId: _order, ...row }) => row),
      changes: changes.slice(0, 50).map(row => ({ id: row.id, type: row.type, status: row.status,
        requestedAt: iso(row.requestedAt), appliedAt: optionalIso(row.appliedAt) })),
      extensions: extensions.slice(0, 50).map(row => ({ id: row.id, status: row.status,
        originalEndAt: iso(row.originalEndAt), newEndAt: iso(row.newEndAt) })),
      truncated: { changes: changes.length > 50, extensions: extensions.length > 50 },
      semantics: 'recorded_lifecycle_not_financial_or_action_eligibility' as const };
  }

  /* ---------- 订单聚合 ---------- */

  private orderInclude = {
    lines: { orderBy: { createdAt: "asc" } },
    reservations: { orderBy: { createdAt: "asc" } },
    allocations: { orderBy: { createdAt: "asc" } }
  } as const;

  /** 订单、明细与导出共用的会话可见范围；过滤必须在数据库层完成。 */
  private requestOrderVisibilityWhere(): Prisma.RentalOrderWhereInput {
    return requestRentalOrderVisibilityWhere(this.contacts);
  }

  /** Persistent R0 projection. Snapshot metadata is projected before transport;
   * a missing snapshot differs from an explicitly saved empty template list. */
  async readOrderFacts(tenantId: string, workspaceId: string, orderId: string): Promise<RentalOrderReadFacts | undefined> {
    if (await this.contacts.resolveWorkspaceId(this.store, tenantId) !== workspaceId) throw new ForbiddenException('订单事实空间变化');
    const where = () => ({ id: orderId, tenantId, workspaceId, ...this.requestOrderVisibilityWhere() });
    const row = await this.store.rentalOrder.findFirst({ where: where(), select: {
      id: true, tenantId: true, workspaceId: true, orderNo: true, status: true,
      startAt: true, endAt: true, effectiveEndAt: true, actualRentalStartAt: true,
      carrierRentalDueAt: true, fulfillmentMode: true, updatedAt: true, currency: true,
      rentalAmount: true, serviceAmount: true, discountAmount: true, couponAmount: true,
      depositAmount: true, preAuthAmount: true, finalPayableAmount: true,
      quoteId: true, ruleVersion: true, pricingPlanVersion: true, priceVersionId: true,
      priceVersion: true, calendarVersion: true
    } });
    if (!row) return undefined;
    if (!(RENTAL_CURRENCY_CODES as readonly string[]).includes(row.currency)
      || !(RENTAL_FULFILLMENT_MODES as readonly string[]).includes(row.fulfillmentMode)) throw new ConflictException('订单快照币种或履约方式无效');
    const snapshots = await this.store.$queryRaw<Array<{ ruleType: string | null; rule: unknown;
      templatesType: string | null; templateCount: bigint | number | null; templates: unknown;
      calendarType: string | null; calendarCount: bigint | number | null; calendar: unknown }>>(sql`
      SELECT JSON_TYPE(o.ruleSnapshot) AS ruleType,
        CASE WHEN JSON_TYPE(o.ruleSnapshot) = 'OBJECT' THEN JSON_OBJECT('fulfillment', JSON_OBJECT(
          'pickupInspectionRequired', CASE WHEN JSON_TYPE(JSON_EXTRACT(o.ruleSnapshot, '$.fulfillment.pickupInspectionRequired')) = 'BOOLEAN'
            THEN JSON_EXTRACT(o.ruleSnapshot, '$.fulfillment.pickupInspectionRequired') ELSE NULL END,
          'returnInspectionRequired', CASE WHEN JSON_TYPE(JSON_EXTRACT(o.ruleSnapshot, '$.fulfillment.returnInspectionRequired')) = 'BOOLEAN'
            THEN JSON_EXTRACT(o.ruleSnapshot, '$.fulfillment.returnInspectionRequired') ELSE NULL END)) ELSE NULL END AS rule,
        JSON_TYPE(o.inspectionTemplateSnapshots) AS templatesType,
        JSON_LENGTH(o.inspectionTemplateSnapshots) AS templateCount,
        (SELECT JSON_ARRAYAGG(JSON_OBJECT('id', CASE WHEN JSON_TYPE(JSON_EXTRACT(o.inspectionTemplateSnapshots, CONCAT('$[', j.ordinality - 1, '].id'))) = 'STRING' THEN j.templateId ELSE NULL END,
          'tenantId', CASE WHEN JSON_TYPE(JSON_EXTRACT(o.inspectionTemplateSnapshots, CONCAT('$[', j.ordinality - 1, '].tenantId'))) = 'STRING' THEN j.templateTenantId ELSE NULL END,
          'code', CASE WHEN JSON_TYPE(JSON_EXTRACT(o.inspectionTemplateSnapshots, CONCAT('$[', j.ordinality - 1, '].code'))) = 'STRING' THEN j.templateCode ELSE NULL END,
          'stage', CASE WHEN JSON_TYPE(JSON_EXTRACT(o.inspectionTemplateSnapshots, CONCAT('$[', j.ordinality - 1, '].stage'))) = 'STRING' THEN j.templateStage ELSE NULL END,
          'version', CASE WHEN JSON_TYPE(JSON_EXTRACT(o.inspectionTemplateSnapshots, CONCAT('$[', j.ordinality - 1, '].version'))) = 'STRING' THEN j.templateVersion ELSE NULL END))
          FROM JSON_TABLE(CASE WHEN JSON_TYPE(o.inspectionTemplateSnapshots) = 'ARRAY'
            AND JSON_LENGTH(o.inspectionTemplateSnapshots) <= 50 THEN o.inspectionTemplateSnapshots ELSE JSON_ARRAY() END,
            '$[*]' COLUMNS(ordinality FOR ORDINALITY, templateId VARCHAR(192) PATH '$.id', templateTenantId VARCHAR(192) PATH '$.tenantId',
              templateCode VARCHAR(192) PATH '$.code', templateStage VARCHAR(16) PATH '$.stage',
              templateVersion VARCHAR(192) PATH '$.version')) AS j) AS templates,
        JSON_TYPE(o.calendarSnapshot) AS calendarType, JSON_LENGTH(o.calendarSnapshot) AS calendarCount,
        (SELECT JSON_ARRAYAGG(JSON_OBJECT('ordinality', j.ordinality,
          'date', CASE WHEN JSON_TYPE(JSON_EXTRACT(j.entry, '$.date')) = 'STRING' THEN LEFT(JSON_UNQUOTE(JSON_EXTRACT(j.entry, '$.date')), 11) ELSE NULL END,
          'year', CASE WHEN JSON_TYPE(JSON_EXTRACT(j.entry, '$.year')) = 'INTEGER' THEN JSON_EXTRACT(j.entry, '$.year') ELSE NULL END,
          'dayType', CASE WHEN JSON_TYPE(JSON_EXTRACT(j.entry, '$.dayType')) = 'STRING' THEN LEFT(JSON_UNQUOTE(JSON_EXTRACT(j.entry, '$.dayType')), 32) ELSE NULL END,
          'businessStatus', CASE WHEN JSON_TYPE(JSON_EXTRACT(j.entry, '$.businessStatus')) = 'STRING' THEN LEFT(JSON_UNQUOTE(JSON_EXTRACT(j.entry, '$.businessStatus')), 32) ELSE NULL END,
          'source', CASE WHEN JSON_TYPE(JSON_EXTRACT(j.entry, '$.source')) = 'STRING' THEN LEFT(JSON_UNQUOTE(JSON_EXTRACT(j.entry, '$.source')), 32) ELSE NULL END,
          'calendarVersion', CASE WHEN JSON_TYPE(JSON_EXTRACT(j.entry, '$.calendarVersion')) = 'STRING' THEN LEFT(JSON_UNQUOTE(JSON_EXTRACT(j.entry, '$.calendarVersion')), 192) ELSE NULL END,
          'itemGroupId', CASE WHEN JSON_TYPE(JSON_EXTRACT(j.entry, '$.itemGroupId')) = 'STRING' THEN LEFT(JSON_UNQUOTE(JSON_EXTRACT(j.entry, '$.itemGroupId')), 192) ELSE NULL END,
          'unitCount', CASE WHEN JSON_TYPE(JSON_EXTRACT(j.entry, '$.unitCount')) IN ('INTEGER', 'DOUBLE') THEN JSON_EXTRACT(j.entry, '$.unitCount') ELSE NULL END,
          'unitAmount', CASE WHEN JSON_TYPE(JSON_EXTRACT(j.entry, '$.unitAmount')) IN ('INTEGER', 'DOUBLE') THEN JSON_EXTRACT(j.entry, '$.unitAmount') ELSE NULL END,
          'multiplier', CASE WHEN JSON_TYPE(JSON_EXTRACT(j.entry, '$.multiplier')) IN ('INTEGER', 'DOUBLE') THEN JSON_EXTRACT(j.entry, '$.multiplier') ELSE NULL END,
          'amount', CASE WHEN JSON_TYPE(JSON_EXTRACT(j.entry, '$.amount')) IN ('INTEGER', 'DOUBLE') THEN JSON_EXTRACT(j.entry, '$.amount') ELSE NULL END,
          'priceAt', CASE WHEN JSON_TYPE(JSON_EXTRACT(j.entry, '$.priceAt')) = 'STRING' THEN LEFT(JSON_UNQUOTE(JSON_EXTRACT(j.entry, '$.priceAt')), 41)
            WHEN JSON_TYPE(JSON_EXTRACT(j.entry, '$.priceAt')) IS NULL THEN NULL ELSE '!' END,
          'hitLayer', CASE WHEN JSON_TYPE(JSON_EXTRACT(j.entry, '$.hitLayer')) = 'STRING' THEN LEFT(JSON_UNQUOTE(JSON_EXTRACT(j.entry, '$.hitLayer')), 32)
            WHEN JSON_TYPE(JSON_EXTRACT(j.entry, '$.hitLayer')) IS NULL THEN NULL ELSE '!' END,
          'pricingPlanVersion', CASE WHEN JSON_TYPE(JSON_EXTRACT(j.entry, '$.pricingPlanVersion')) = 'STRING' THEN LEFT(JSON_UNQUOTE(JSON_EXTRACT(j.entry, '$.pricingPlanVersion')), 192)
            WHEN JSON_TYPE(JSON_EXTRACT(j.entry, '$.pricingPlanVersion')) IS NULL THEN NULL ELSE '!' END))
          FROM JSON_TABLE(CASE WHEN JSON_TYPE(o.calendarSnapshot) = 'ARRAY' AND JSON_LENGTH(o.calendarSnapshot) <= 200
            THEN o.calendarSnapshot ELSE JSON_ARRAY() END, '$[*]' COLUMNS(ordinality FOR ORDINALITY, entry JSON PATH '$')) AS j) AS calendar
      FROM rental_orders AS o WHERE o.id = ${orderId} AND o.tenantId = ${tenantId}
        AND o.workspaceId = ${workspaceId} AND o.updatedAt = ${row.updatedAt} LIMIT 1`);
    if (snapshots.length !== 1) throw new ConflictException('订单历史读取期间来源变化');
    const snapshot = snapshots[0];
    const absent = (type: string | null) => type === null || type === 'NULL';
    if (!absent(snapshot.ruleType) && snapshot.ruleType !== 'OBJECT') throw new ConflictException('订单历史规则格式无效');
    if (!absent(snapshot.templatesType) && snapshot.templatesType !== 'ARRAY') throw new ConflictException('订单历史模板格式无效');
    const count = snapshot.templatesType === 'ARRAY' ? Number(snapshot.templateCount) : 0;
    if (!Number.isSafeInteger(count) || count < 0 || count > 50) throw new ServiceUnavailableException('订单历史模板超过只读上限');
    const templates = snapshot.templatesType === 'ARRAY' ? (count === 0 ? [] : snapshot.templates) : undefined;
    if (templates !== undefined && (!Array.isArray(templates) || templates.length !== count)) throw new ConflictException('订单历史模板投影不完整');
    // This optional history must not break an otherwise usable status/amount
    // read. Refuse oversized or malformed coverage rather than slice it to empty.
    const calendarCount = Number(snapshot.calendarCount);
    const calendarRows = calendarCount === 0 ? [] : snapshot.calendar;
    const calendarFacts = snapshot.calendarType == null || snapshot.calendarType === 'NULL' ? { status: 'missing' as const }
      : snapshot.calendarType !== 'ARRAY' || !Number.isSafeInteger(calendarCount) || calendarCount < 0 || calendarCount > 200
        || !Array.isArray(calendarRows) || calendarRows.length !== calendarCount ? { status: 'unavailable' as const }
        : { status: 'available' as const, rows: calendarRows.sort((left, right) => Number((left as Record<string, unknown>).ordinality) - Number((right as Record<string, unknown>).ordinality)).map(value => {
          const { ordinality: _ordinality, ...day } = value as Record<string, unknown>;
          return { ...day, priceAt: day.priceAt === null ? undefined : day.priceAt,
            hitLayer: day.hitLayer === null ? undefined : day.hitLayer,
            pricingPlanVersion: day.pricingPlanVersion === null ? undefined : day.pricingPlanVersion };
        }) };
    const after = await this.store.rentalOrder.findFirst({ where: where(), select: { id: true, updatedAt: true, quoteId: true } });
    if (!after || after.updatedAt.getTime() !== row.updatedAt.getTime() || after.quoteId !== row.quoteId
      || await this.contacts.resolveWorkspaceId(this.store, tenantId) !== workspaceId) throw new ConflictException('订单事实读取期间范围或版本变化');
    return { ...row, currency: row.currency as RentalCurrency, fulfillmentMode: row.fulfillmentMode as RentalFulfillmentMode,
      status: lower<RentalCoreOrderStatus>(row.status), startAt: iso(row.startAt), endAt: iso(row.endAt),
      effectiveEndAt: optionalIso(row.effectiveEndAt), actualRentalStartAt: optionalIso(row.actualRentalStartAt),
      carrierRentalDueAt: optionalIso(row.carrierRentalDueAt), updatedAt: iso(row.updatedAt),
      rentalAmount: num(row.rentalAmount), serviceAmount: num(row.serviceAmount), discountAmount: num(row.discountAmount),
      couponAmount: num(row.couponAmount), depositAmount: num(row.depositAmount), preAuthAmount: num(row.preAuthAmount), finalPayableAmount: num(row.finalPayableAmount),
      priceVersionId: row.priceVersionId ?? undefined, priceVersion: row.priceVersion ?? undefined, calendarVersion: row.calendarVersion ?? undefined,
      ruleSnapshot: absent(snapshot.ruleType) ? undefined : snapshot.rule,
      inspectionTemplateSnapshots: templates, calendarFacts
    };
  }

  /** 文件读取与订单详情共用原范围；凭证额外限定实际取/还阶段地点。 */
  async assertFileOrderReadAccess(tenantId: string, orderId: string, stage?: "pickup" | "return", tx?: TTransaction) {
    const client = tx ?? this.store;
    const workspaceId = await this.contacts.resolveWorkspaceId(client, tenantId);
    const locationIds = this.contacts.getRequestLocationIds();
    const stageWhere = stage && locationIds !== undefined
      ? stage === "pickup" ? { fulfillmentLocationId: { in: locationIds } }
        : { OR: [{ returnLocationId: { in: locationIds } }, { returnLocationId: null, fulfillmentLocationId: { in: locationIds } }] }
      : {};
    const row = await client.rentalOrder.findFirst({ where: { id: orderId, tenantId, workspaceId,
      AND: [this.requestOrderVisibilityWhere(), stageWhere] }, select: { id: true } });
    if (!row) throw new NotFoundException("文件关联订单不在当前业务范围内");
  }

  async assertFileWorkOrderReadAccess(tenantId: string, workOrderId: string, tx?: TTransaction) {
    const client = tx ?? this.store;
    const workspaceId = await this.contacts.resolveWorkspaceId(client, tenantId);
    const row = await client.rentalWorkOrder.findFirst({ where: { id: workOrderId, tenantId, workspaceId,
      ...this.workOrderVisibilityWhere() }, select: { id: true } });
    if (!row) throw new NotFoundException("文件关联工单不在当前业务范围内");
  }

  async assertFileAssetReadAccess(tenantId: string, assetId: string, tx?: TTransaction) {
    const client = tx ?? this.store;
    const workspaceId = await this.contacts.resolveWorkspaceId(client, tenantId);
    const row = await client.rentalAsset.findFirst({ where: { id: assetId, tenantId, workspaceId,
      AND: [await this.assetVisibilityWhere(client, tenantId, workspaceId)] }, select: { id: true } });
    if (!row) throw new NotFoundException("文件关联资产不在当前业务范围内");
  }

  async listOrders(tenantId: string): Promise<RentalOrder[]> {
    const workspaceId = await this.contacts.resolveWorkspaceId(this.store, tenantId);
    const rows = await this.store.rentalOrder.findMany({
      where: { tenantId, workspaceId, ...this.requestOrderVisibilityWhere() },
      include: this.orderInclude,
      orderBy: { createdAt: "desc" }
    });
    return rows.map((row) => this.toDomainOrder(row));
  }

  /** 按原业务时间/ID续读，不用调度位置替代原范围或通知事实。 */
  async listPickupOrderCandidates(tenantId: string, kind: "overdue" | "no_show", take: number,
    scan: RentalPickupOrderScan): Promise<RentalPickupOrderCandidate[]> {
    const workspaceId = await this.contacts.resolveWorkspaceId(this.store, tenantId);
    const noShow = kind === "no_show";
    const candidates: Prisma.RentalOrderWhereInput = noShow
      ? { status: "PICKUP_OVERDUE", pickupOverdueAt: { not: null }, noShowNoticeAt: { not: null } }
      : { OR: [
        { status: { in: ["RESERVED", "READY_FOR_PICKUP"] } },
        { status: "PICKUP_OVERDUE", noShowNoticeAt: null }
      ] };
    const orderBy: Prisma.RentalOrderOrderByWithRelationInput[] = noShow
      ? [{ pickupOverdueAt: "asc" }, { id: "asc" }]
      : [{ startAt: "asc" }, { id: "asc" }];
    const read = (after?: RentalPickupOrderScan["after"]) => {
      const successor: Prisma.RentalOrderWhereInput = after ? (noShow
        ? { OR: [{ pickupOverdueAt: { gt: after.at } }, { pickupOverdueAt: after.at, id: { gt: after.id } }] }
        : { OR: [{ startAt: { gt: after.at } }, { startAt: after.at, id: { gt: after.id } }] }) : {};
      return this.store.rentalOrder.findMany({
        where: { tenantId, workspaceId, AND: [this.requestOrderVisibilityWhere(), candidates, successor] },
        select: { id: true, status: true, startAt: true, pickupOverdueAt: true, noShowNoticeAt: true, ruleSnapshot: true },
        orderBy, take: Math.min(Math.max(1, take), 200)
      });
    };
    let rows = await read(scan.after);
    if (!rows.length && scan.after) rows = await read();
    return rows.map(row => ({ id: row.id, status: lower<RentalCoreOrderStatus>(row.status),
      startAt: iso(row.startAt), pickupOverdueAt: optionalIso(row.pickupOverdueAt), noShowNoticeAt: optionalIso(row.noShowNoticeAt),
      ruleSnapshot: row.ruleSnapshot as unknown as RentalRuleConfig }));
  }

  /**
   * ORDER-LIST-01：筛选 + 计数 + 分页全部在 MySQL 里做。
   *
   * 用一条参数化 SQL 取「命中的订单 id 页」与总数，再用 Prisma 按 id 取聚合：
   * 关键词要查会员快照里的企业名、待审费用要查 JSON 数组、分配进度要按
   * 预占与分配数量求和比较——这些 Prisma 的 where 表达不了（或在 MySQL 上语义不确定），
   * 而在内存里过滤整张表正是这条改动要去掉的东西。
   * 分配进度的判据必须与共享契约的 `rentalAllocationProgress` 逐字对应，改一处必须改另一处。
   */
  async queryOrders(tenantId: string, query: RentalOrderListQuery & { skip?: number; take?: number }): Promise<{ items: RentalOrder[]; total: number; summary?: RentalOrderListSummary }> {
    const workspaceId = await this.contacts.resolveWorkspaceId(this.store, tenantId);
    const conditions: Prisma.Sql[] = [sql`o.\`tenantId\` = ${tenantId}`, sql`o.\`workspaceId\` = ${workspaceId}`];
    const locationIds = this.contacts.getRequestLocationIds();
    if (locationIds !== undefined) {
      if (!locationIds.length) conditions.push(sql`1 = 0`);
      else conditions.push(sql`(o.\`fulfillmentLocationId\` IN (${join(locationIds)}) OR o.\`returnLocationId\` IN (${join(locationIds)}))`);
    }
    if (this.contacts.getRequestDataScope() === "own") {
      const userId = this.contacts.getRequestUserId();
      if (!userId) conditions.push(sql`1 = 0`);
      else conditions.push(sql`(
        o.\`createdBy\` = ${userId}
        OR EXISTS (
          SELECT 1 FROM \`rental_work_orders\` wo
          WHERE wo.\`tenantId\` = ${tenantId} AND wo.\`workspaceId\` = ${workspaceId}
            AND wo.\`orderId\` = o.\`id\` AND (wo.\`createdBy\` = ${userId} OR wo.\`assigneeId\` = ${userId})
        )
      )`);
    }
    if (query.status) conditions.push(sql`o.\`status\` = ${query.status}`);
    if (query.locationId) conditions.push(sql`(o.\`fulfillmentLocationId\` = ${query.locationId} OR o.\`returnLocationId\` = ${query.locationId})`);
    const keyword = query.keyword?.trim();
    if (keyword) {
      const pattern = `%${keyword.replace(/[\\%_]/g, "\\$&")}%`;
      conditions.push(sql`(
        o.\`orderNo\` LIKE ${pattern}
        OR o.\`customerName\` LIKE ${pattern}
        OR o.\`payerSubjectCustomerId\` LIKE ${pattern}
        OR JSON_UNQUOTE(JSON_EXTRACT(o.\`membershipSnapshot\`, '$.corporateCustomerName')) LIKE ${pattern}
      )`);
    }
    // 区间按**当前**归还时间：续租过的订单实际占用到 effectiveEndAt。
    if (query.from) conditions.push(sql`COALESCE(o.\`effectiveEndAt\`, o.\`endAt\`) > ${new Date(query.from)}`);
    if (query.to) conditions.push(sql`o.\`startAt\` < ${new Date(query.to)}`);
    if (query.pendingFeeOnly) conditions.push(sql`JSON_CONTAINS(o.\`feeReviews\`, '[{"status":"pending"}]') = 1`);

    let joins = empty;
    if (query.assignment === "issue") {
      conditions.push(sql`JSON_EXTRACT(o.\`assignment\`, '$.issue') IS NOT NULL`);
    } else if (query.assignment) {
      // 派生表先按本租户/本空间收窄再聚合，否则 MySQL 会先对全平台的预占/分配做 GROUP BY 再来 JOIN。
      // 预占表自带 tenantId + workspaceId；分配表没有，只能经订单表收窄。
      const scopedOrderIds = sql`SELECT \`id\` FROM \`rental_orders\`
          WHERE \`tenantId\` = ${tenantId} AND \`workspaceId\` = ${workspaceId} AND \`status\` IN ('reserved', 'ready_for_pickup')`;
      joins = sql`
        LEFT JOIN (
          SELECT \`orderId\`, SUM(GREATEST(\`quantity\` - \`releasedQuantity\`, 0)) AS required_qty
          FROM \`rental_reservations\`
          WHERE \`tenantId\` = ${tenantId} AND \`workspaceId\` = ${workspaceId}
            AND \`status\` NOT IN ('released', 'expired', 'cancelled')
          GROUP BY \`orderId\`
        ) r ON r.\`orderId\` = o.\`id\`
        LEFT JOIN (
          SELECT \`orderId\`,
            SUM(\`quantity\`) AS assigned_qty,
            SUM(CASE WHEN \`status\` <> 'pre_assigned' THEN \`quantity\` ELSE 0 END) AS locked_qty
          FROM \`rental_allocations\`
          WHERE \`orderId\` IN (${scopedOrderIds})
            AND \`status\` IN ('pre_assigned', 'locked', 'allocated', 'picked_up')
          GROUP BY \`orderId\`
        ) a ON a.\`orderId\` = o.\`id\``;
      conditions.push(sql`o.\`status\` IN ('reserved', 'ready_for_pickup')`);
      const required = sql`COALESCE(r.required_qty, 0)`;
      const assigned = sql`COALESCE(a.assigned_qty, 0)`;
      const locked = sql`COALESCE(a.locked_qty, 0)`;
      if (query.assignment === "pending") conditions.push(sql`${assigned} = 0`);
      else if (query.assignment === "partial") conditions.push(sql`${assigned} > 0 AND ${assigned} < ${required}`);
      else if (query.assignment === "unlocked") conditions.push(sql`${assigned} > 0 AND ${assigned} >= ${required} AND ${locked} < ${required}`);
      else if (query.assignment === "locked") conditions.push(sql`${assigned} > 0 AND ${assigned} >= ${required} AND ${locked} >= ${required}`);
    }

    const where = join(conditions, " AND ");
    const paging = query.take !== undefined ? sql`LIMIT ${query.take} OFFSET ${query.skip ?? 0}` : empty;
    const orderBy = rentalOrderListSort(query);
    const [countRows, idRows, groups] = await Promise.all([
      this.store.$queryRaw<Array<{ total: bigint | number }>>(sql`SELECT COUNT(*) AS total FROM \`rental_orders\` o ${joins} WHERE ${where}`),
      this.store.$queryRaw<Array<{ id: string }>>(sql`SELECT o.\`id\` FROM \`rental_orders\` o ${joins} WHERE ${where} ORDER BY ${orderBy} ${paging}`),
      this.store.$queryRaw<Array<{ status: string; count: bigint | number; pendingFeeCount: bigint | number }>>(sql`SELECT o.\`status\` AS status, COUNT(*) AS count,
        SUM(CASE WHEN JSON_CONTAINS(o.\`feeReviews\`, '[{"status":"pending"}]') = 1 THEN 1 ELSE 0 END) AS pendingFeeCount
        FROM \`rental_orders\` o ${joins} WHERE ${where} GROUP BY o.\`status\``)
    ]);
    const total = Number(countRows[0]?.total ?? 0);
    const summary = { statusBreakdown: groups.map(row => ({ status: row.status as RentalCoreOrderStatus, count: Number(row.count) })), pendingFeeCount: groups.reduce((sum, row) => sum + Number(row.pendingFeeCount), 0) };
    const ids = idRows.map((row) => row.id);
    if (!ids.length) return { items: [], total, summary };
    const rows = await this.store.rentalOrder.findMany({
      where: { id: { in: ids }, tenantId, workspaceId, ...this.requestOrderVisibilityWhere() },
      include: this.orderInclude
    });
    const position = new Map(ids.map((id, index) => [id, index]));
    rows.sort((left, right) => (position.get(left.id) ?? 0) - (position.get(right.id) ?? 0));
    return { items: rows.map((row) => this.toDomainOrder(row)), total, summary };
  }

  async listExpiredDraftOrderIds(tenantId: string, expiredBefore: string, take = 50, scan?: RentalExpiredDraftOrderScan): Promise<string[]> {
    const workspaceId = await this.contacts.resolveWorkspaceId(this.store, tenantId);
    const cutoff = new Date(expiredBefore);
    const cap = Math.min(Math.max(1, take), 200);
    if (scan) {
      // 按原两类候选的并集先取有界窗口，未到期或资金待核的前排仍推进调度位置。
      // 当前范围嵌入AND，避免续读条件覆盖原地点/本人范围中的AND。
      const read = (after?: RentalExpiredDraftOrderScan["after"]) => this.store.rentalOrder.findMany({
        where: {
          tenantId, workspaceId, status: "DRAFT",
          AND: [
            this.requestOrderVisibilityWhere(),
            { OR: [
              { reservations: { some: { status: "SOFT", expiresAt: { lt: cutoff } } } },
              { reservations: { none: {} } }
            ] },
            ...(after ? [{ OR: [
              { createdAt: { gt: after.createdAt } },
              { createdAt: after.createdAt, id: { gt: after.id } }
            ] }] : [])
          ]
        },
        select: { id: true, createdAt: true, ruleSnapshot: true, reservations: { select: { id: true }, take: 1 } },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: cap
      });
      let rows = await read(scan.after);
      if (!rows.length && scan.after) rows = await read();
      const cutoffMs = cutoff.getTime();
      const ids = rows.filter(row => row.reservations.length > 0
        || row.createdAt.getTime() + effectiveUnpaidHoldRule(row.ruleSnapshot as unknown as RentalRuleConfig).unpaidHoldMinutes * 60_000 <= cutoffMs)
        .map(row => row.id);
      // 查询和快照判定都成功后才推进；短批次下轮回绕，尾空当轮回读起点。
      const last = rows[rows.length - 1];
      scan.after = rows.length === cap ? { createdAt: new Date(last.createdAt.getTime()), id: last.id } : undefined;
      return ids;
    }
    // 1) 至少一条软预占已到期的草稿候选，全部到期由Core在订单锁内核验。
    const withSoftExpired = await this.store.rentalOrder.findMany({
      where: {
        tenantId,
        workspaceId,
        status: "DRAFT",
        ...this.requestOrderVisibilityWhere(),
        reservations: {
          some: { status: "SOFT", expiresAt: { lt: cutoff } }
        }
      },
      select: { id: true, createdAt: true },
      orderBy: { createdAt: "asc" },
      take: cap
    });
    // 2) 无任何预占的草稿单（例如纯增值服务单）：没有软预占可判到期，改按
    //    createdAt + 待支付保留时长（读订单快照的 unpaidHoldMinutes，缺省 = 现行行为）判定。
    //    保留时长是逐单快照值，无法在 SQL 里表达，因此先取候选再在内存过滤。
    const withoutReservations = await this.store.rentalOrder.findMany({
      where: {
        tenantId,
        workspaceId,
        status: "DRAFT",
        ...this.requestOrderVisibilityWhere(),
        reservations: { none: {} }
      },
      select: { id: true, createdAt: true, ruleSnapshot: true },
      orderBy: { createdAt: "asc" },
      take: cap
    });
    const cutoffMs = cutoff.getTime();
    const holdExpired = withoutReservations.filter((row) => {
      const minutes = effectiveUnpaidHoldRule(row.ruleSnapshot as unknown as RentalRuleConfig).unpaidHoldMinutes;
      return row.createdAt.getTime() + minutes * 60_000 <= cutoffMs;
    });
    // 合并、去重，按 createdAt 升序，截到 cap。
    const merged = new Map<string, Date>();
    for (const row of [...withSoftExpired, ...holdExpired]) merged.set(row.id, row.createdAt);
    return [...merged.entries()]
      .sort(([, a], [, b]) => a.getTime() - b.getTime())
      .slice(0, cap)
      .map(([id]) => id);
  }

  async findOrder(tenantId: string, orderId: string, tx?: TTransaction): Promise<RentalOrder | undefined> {
    const client = tx ?? this.store;
    const workspaceId = await this.contacts.resolveWorkspaceId(client, tenantId);
    const row = await client.rentalOrder.findFirst({
      where: { id: orderId, tenantId, workspaceId, ...this.requestOrderVisibilityWhere() },
      include: this.orderInclude
    });
    return row ? this.toDomainOrder(row) : undefined;
  }

  async listCarrierShipmentEventTypes(tenantId: string, orderId: string, tx?: TTransaction): Promise<string[]> {
    const client = tx ?? this.store;
    const workspaceId = await this.contacts.resolveWorkspaceId(client, tenantId);
    const rows = await client.rentalCarrierShipmentEvent.findMany({
      where: { tenantId, workspaceId, orderId },
      select: { type: true }
    });
    return rows.map((row) => row.type);
  }

  /**
   * 锁只加在订单行上，子表（行、预占、分配）随聚合一起由同一事务写回，
   * 拿到订单锁即可串行同一订单的状态推进，不同订单仍并行。
   */
  async lockOrder(tenantId: string, orderId: string, tx: TTransaction): Promise<void> {
    /**
     * 共享租户锁和这条 FOR UPDATE 必须先于任何普通读；共享锁不建立旧快照。
     *
     * MySQL 默认是 REPEATABLE READ；如果先调用 resolveScopeWorkspaceId，
     * 它的普通 SELECT 会建立旧快照。之后即使 FOR UPDATE 等到了续租事务并
     * 拿到最新行锁，findOrder 的普通查询仍可能读到快照中的旧 effectiveEndAt，
     * 归还就会按旧租期计算逾时费。这里直接把会话空间放进锁查询条件，并从
     * 锁定结果取得空间；没有会话的 seed/恢复路径则先锁订单，再确认它属于
     * 目标租户的默认空间，不提前做任何普通查询。
     */
    await lockRentalBusinessTenant(tx, tenantId);
    const sessionWorkspaceId = this.contacts.getRequestWorkspaceId();
    const rows = sessionWorkspaceId
      ? await tx.$queryRaw<Array<{ id: string; workspaceId: string }>>(sql`
          SELECT \`id\`, \`workspaceId\` FROM \`rental_orders\`
          WHERE \`tenantId\` = ${tenantId}
            AND \`workspaceId\` = ${sessionWorkspaceId}
            AND \`id\` = ${orderId}
          FOR UPDATE
        `)
      : await tx.$queryRaw<Array<{ id: string; workspaceId: string }>>(sql`
          SELECT \`id\`, \`workspaceId\` FROM \`rental_orders\`
          WHERE \`tenantId\` = ${tenantId}
            AND \`id\` = ${orderId}
          FOR UPDATE
        `);

    if (!sessionWorkspaceId && rows[0]) {
      const defaultWorkspace = await tx.businessWorkspace.findFirst({
        where: { id: rows[0].workspaceId, tenantId, defaultMarker: "default" },
        select: { id: true }
      });
      if (!defaultWorkspace) {
        throw new ConflictException("订单不属于租户默认经营空间，拒绝在无会话路径锁定");
      }
    }
    if (rows[0]) {
      await assertRentalBusinessOrderAccessAfterLock(tx, tenantId, rows[0].workspaceId, orderId);
      // 历史换货分配仍有资产外键：在任何处置/工单写入前也锁这些资产，
      // 否则返库晚写历史分配会与另一事务的资产→处置当前读形成锁环。
      const references = await tx.$queryRaw<Array<{ assetId: string }>>(sql`
        SELECT assetId FROM rental_allocations WHERE orderId = ${orderId} AND assetId IS NOT NULL
        ORDER BY assetId FOR UPDATE`);
      await this.lockAssetRows(tx, tenantId, rows[0].workspaceId, references.map(row => row.assetId));
    }
  }

  private async lockAssetRows(client: TTransaction, tenantId: string, workspaceId: string, assetIds: string[]) {
    const assets = new Map<string, { id: string; assetNo: string; status: $Enums.RentalAssetState; locationId: string }>();
    // Point locks use the primary key, so a later sort cannot disguise an earlier
    // range scan's lock order. Every writer takes referenced assets before holds.
    for (const assetId of [...new Set(assetIds)].sort()) {
      const row = (await client.$queryRaw<Array<{ id: string; assetNo: string; status: string; locationId: string }>>(sql`
        SELECT id, assetNo, status, locationId FROM rental_assets
        WHERE id = ${assetId} AND tenantId = ${tenantId} AND workspaceId = ${workspaceId} FOR UPDATE`))[0];
      if (!row) throw new ConflictException("关联资产不存在或已不属于当前经营空间");
      assets.set(assetId, { ...row, status: assetStateFromSql(row.status) });
    }
    return assets;
  }

  async countOrders(tenantId: string): Promise<number> {
    const workspaceId = await this.contacts.resolveWorkspaceId(this.store, tenantId);
    return this.store.rentalOrder.count({ where: { tenantId, workspaceId } });
  }

  async allocateOrderNumber(tenantId: string, createdAt: string, timeZone: string | undefined, tx: TTransaction): Promise<string> {
    const workspaceId = await this.contacts.resolveWorkspaceId(tx, tenantId);
    return allocateRentalOrderNumber(tx, tenantId, workspaceId, createdAt, timeZone);
  }

  /**
   * 写回订单聚合。行与预占按 id upsert，分配整表替换（配货会重算整组分配），
   * 资产状态变更一并进入同一事务。
   */
  async saveOrderAggregate(
    order: RentalOrder,
    assetChanges: AssetStatusChange[] = [],
    tx?: TTransaction,
    stockQuarantines: StockQuarantineChange[] = [],
    stockTransfers: StockReturnTransfer[] = []
  ): Promise<void> {
    const orderData = {
      tenantId: order.tenantId,
      orderNo: order.orderNo,
      assignment: order.assignment ? order.assignment as unknown as Prisma.InputJsonValue : JsonNull,
      categoryCode: rentalCategoryStorageCode(order.categoryCode),
      categoryVersionId: order.categoryVersionId ?? null,
      inspectionTemplateSnapshots: order.inspectionTemplateSnapshots === undefined ? DbNull : order.inspectionTemplateSnapshots as unknown as Prisma.InputJsonValue,
      status: upper<$Enums.RentalOrderV1Status>(order.status),
      customerType: order.customerType,
      customerId: order.customerId ?? null,
      customerName: order.customerName,
      contactPhone: order.contactPhone ?? null,
      membershipSnapshot: (order.membershipSnapshot ?? null) as unknown as Prisma.InputJsonValue,
      membershipBenefitEvaluations: (order.membershipBenefitEvaluations ?? null) as unknown as Prisma.InputJsonValue,
      fulfillmentMode: order.fulfillmentMode,
      fulfillmentLocationId: order.fulfillmentLocationId,
      fulfillmentLocationName: order.fulfillmentLocationName,
      fulfillmentLocationSnapshot: order.fulfillmentLocationSnapshot as unknown as Prisma.InputJsonValue,
      returnLocationId: order.returnLocationId ?? null,
      returnLocationName: order.returnLocationName ?? null,
      returnLocationSnapshot: order.returnLocationSnapshot as unknown as Prisma.InputJsonValue,
      deliveryAddressSnapshot: (order.deliveryAddressSnapshot ?? null) as unknown as Prisma.InputJsonValue,
      startAt: new Date(order.startAt),
      actualRentalStartAt: order.actualRentalStartAt ? new Date(order.actualRentalStartAt) : null,
      endAt: new Date(order.endAt),
      // 续租只推进 effectiveEndAt，endAt 保持原始约定（需求 4.6.9）。
      effectiveEndAt: order.effectiveEndAt ? new Date(order.effectiveEndAt) : null,
      carrierRentalDueAt: order.carrierRentalDueAt ? new Date(order.carrierRentalDueAt) : null,
      quoteId: order.quoteId,
      quoteNo: order.quoteNo,
      pricingPlanVersion: order.pricingPlanVersion,
      priceVersionId: order.priceVersionId ?? null,
      priceVersion: order.priceVersion ?? null,
      ruleVersion: order.ruleVersion,
      ruleSnapshot: order.ruleSnapshot as unknown as Prisma.InputJsonValue,
      calendarVersion: order.calendarVersion ?? null,
      calendarSnapshot: (order.calendarSnapshot ?? null) as unknown as Prisma.InputJsonValue,
      // CORE-EXT-02D：能力版本快照随订单固化，在途环节的 Hook 判定都用它。
      capabilitySnapshot: (order.capabilitySnapshot ?? null) as unknown as Prisma.InputJsonValue,
      capabilityRequirementsSnapshot: (order.capabilityRequirementsSnapshot ?? null) as unknown as Prisma.InputJsonValue,
      capabilityDecisions: (order.capabilityDecisions ?? null) as unknown as Prisma.InputJsonValue,
      capabilityExceptions: (order.capabilityExceptions ?? null) as unknown as Prisma.InputJsonValue,
      serviceSnapshots: (order.serviceSnapshots ?? null) as unknown as Prisma.InputJsonValue,
      // CUSTOMER-01C：订单四类主体。id 列可反查，快照固化下单当时的名称与授权范围。
      // 全部可空：存量订单与未指定主体的订单保持原语义（读取侧回落到 customerId）。
      contractSubjectCustomerId: order.contractSubjectCustomerId ?? null,
      payerSubjectCustomerId: order.payerSubjectCustomerId ?? null,
      userSubjectCustomerId: order.userSubjectCustomerId ?? null,
      agentId: order.agentId ?? null,
      subjectSnapshot: (order.subjectSnapshot ?? null) as unknown as Prisma.InputJsonValue,
      chargeLines: order.chargeLines as unknown as Prisma.InputJsonValue,
      // 待人工裁定的费用审核单。空数组也写 null，避免历史订单与「审完清空」两种状态混淆。
      feeReviews: (order.feeReviews?.length ? order.feeReviews : null) as unknown as Prisma.InputJsonValue,
      rentalAmount: new Decimal(order.rentalAmount),
      discountAmount: new Decimal(order.discountAmount),
      couponAmount: new Decimal(order.couponAmount),
      serviceAmount: new Decimal(order.serviceAmount),
      fulfillmentAmount: new Decimal(order.fulfillmentAmount),
      depositAmount: new Decimal(order.depositAmount),
      preAuthAmount: new Decimal(order.preAuthAmount),
      payableAmount: new Decimal(order.payableAmount),
      adjustmentAmount: new Decimal(order.adjustmentAmount),
      finalPayableAmount: new Decimal(order.finalPayableAmount),
      taxRate: new Decimal(order.taxRate ?? 0),
      taxAmount: new Decimal(order.taxAmount ?? 0),
      currency: order.currency ?? "CNY",
      totalAmount: new Decimal(order.totalAmount),
      cancellationReason: order.cancellationReason ?? null,
      cancelledAt: order.cancelledAt ? new Date(order.cancelledAt) : null,
      pickupOverdueAt: order.pickupOverdueAt ? new Date(order.pickupOverdueAt) : null,
      noShowNoticeAt: order.noShowNoticeAt ? new Date(order.noShowNoticeAt) : null,
      noShowAt: order.noShowAt ? new Date(order.noShowAt) : null,
      noShowReason: order.noShowReason ?? null,
      completedAt: order.completedAt ? new Date(order.completedAt) : null,
      createdBy: order.createdBy
    };

    const write = async (client: TTransaction) => {
      const workspaceId = await this.contacts.resolveWorkspaceId(client, order.tenantId);
      const existingOrder = await client.rentalOrder.findUnique({
        where: { id: order.id },
        select: { tenantId: true, workspaceId: true, categoryVersionId: true, inspectionTemplateSnapshots: true,
          capabilityRequirementsSnapshot: true, capabilitySnapshot: true }
      });
      if (existingOrder && (existingOrder.tenantId !== order.tenantId || existingOrder.workspaceId !== workspaceId)) {
        throw new ConflictException("订单事实已属于其他租户或经营空间，拒绝覆盖");
      }
      if (existingOrder && (existingOrder.categoryVersionId ?? null) !== (order.categoryVersionId ?? null)) {
        throw new ConflictException("已有订单的品类版本依据不可改写");
      }
      if (existingOrder && !isDeepStrictEqual(existingOrder.inspectionTemplateSnapshots ?? null, order.inspectionTemplateSnapshots ?? null)) {
        throw new ConflictException("已有订单的检查模板快照不可改写");
      }
      if (existingOrder) await this.lockOrder(order.tenantId, order.id, client);
      const currentAssetStatus = await this.lockAssetRows(client, order.tenantId, workspaceId,
        [...assetChanges.map(change => change.assetId), ...order.allocations.flatMap(allocation => allocation.assetId ? [allocation.assetId] : [])]);
      if (existingOrder) {
        await client.rentalOrder.update({ where: { id: order.id }, data: orderData });
      } else {
        await client.rentalOrder.create({
          data: { workspaceId, id: order.id, ...orderData, createdAt: new Date(order.createdAt) }
        });
      }

      for (const line of order.lines) {
        const lineData = {
          orderId: order.id,
          pricingGroupId: line.pricingGroupId ?? null,
          pricingGroupCode: line.pricingGroupCode ?? null,
          pricingGroupName: line.pricingGroupName ?? null,
          reservationPrecision: line.reservationPrecision ?? "group",
          pricingGroupMemberItemGroupIds: (line.pricingGroupMemberItemGroupIds ?? null) as Prisma.InputJsonValue,
          itemGroupId: line.itemGroupId,
          itemGroupCode: line.itemGroupCode,
          itemGroupName: line.itemGroupName,
          inventoryMode: upper<$Enums.RentalInventoryMode>(line.inventoryMode),
          quantity: line.quantity,
          cancelledQuantity: line.cancelledQuantity ?? 0,
          unitPrice: new Decimal(line.unitPrice),
          amount: new Decimal(line.amount),
          note: line.note ?? null
        };
        const existingLine = await client.rentalOrderLine.findUnique({ where: { id: line.id }, select: { orderId: true } });
        if (existingLine && existingLine.orderId !== order.id) {
          throw new ConflictException("订单明细已属于其他订单，拒绝覆盖");
        }
        if (existingLine) {
          await client.rentalOrderLine.update({ where: { id: line.id }, data: lineData });
        } else {
          await client.rentalOrderLine.create({ data: { id: line.id, ...lineData } });
        }
      }

      for (const reservation of order.reservations) {
        const reservationData = {
          tenantId: order.tenantId,
          orderId: order.id,
          orderLineId: reservation.orderLineId,
          itemGroupId: reservation.itemGroupId,
          locationId: reservation.locationId,
          quantity: reservation.quantity,
          releasedQuantity: reservation.releasedQuantity,
          // 预占自带期间，使可用量查询不必回连订单表。
          // 结束端用 effectiveEndAt：续租后占用必须跟着延长，否则同一资产在延长出来的
          // 那段时间里对可用量查询是"空闲"的，会被另一张订单同时占走。
          startAt: new Date(order.allocations.some(allocation => allocation.metadata?.reservationId === reservation.id && allocation.metadata.exchangeId)
            ? reservation.createdAt
            : order.fulfillmentMode === "carrier_shipping" ? (order.actualRentalStartAt ?? order.startAt) : order.startAt),
          endAt: new Date(rentalOrderDueAt(order)),
          status: upper<$Enums.RentalReservationState>(reservation.status),
          expiresAt: reservation.expiresAt ? new Date(reservation.expiresAt) : null
        };
        const existingReservation = await client.rentalReservation.findUnique({
          where: { id: reservation.id },
          select: { tenantId: true, workspaceId: true, orderId: true }
        });
        if (existingReservation && (
          existingReservation.tenantId !== order.tenantId ||
          existingReservation.workspaceId !== workspaceId ||
          existingReservation.orderId !== order.id
        )) {
          throw new ConflictException("订单预占已属于其他租户、经营空间或订单，拒绝覆盖");
        }
        if (existingReservation) {
          await client.rentalReservation.update({ where: { id: reservation.id }, data: reservationData });
        } else {
          await client.rentalReservation.create({
            data: { workspaceId, id: reservation.id, ...reservationData, createdAt: new Date(reservation.createdAt) }
          });
        }
      }

      // 配货会重算整组分配，整表替换比逐条对齐更不容易留下孤立行。
      const activeAssetIds = order.allocations.filter(row => IN_USE_ALLOCATION_STATES.includes(row.status))
        .flatMap(row => row.assetId ? [row.assetId] : []);
      if ((await readAssetTransfers(client, order.tenantId, workspaceId, activeAssetIds, true)).length)
        throw new ConflictException("车辆正在调拨，不能保存新的在用分配");
      await client.rentalAllocation.deleteMany({ where: { orderId: order.id } });
      for (const allocation of order.allocations) {
        const existingAllocation = await client.rentalAllocation.findUnique({ where: { id: allocation.id }, select: { orderId: true } });
        if (existingAllocation && existingAllocation.orderId !== order.id) {
          throw new ConflictException("订单分配已属于其他订单，拒绝覆盖");
        }
        await client.rentalAllocation.create({
          data: {
            id: allocation.id,
            orderId: order.id,
            orderLineId: allocation.orderLineId,
            itemGroupId: allocation.itemGroupId ?? null,
            assetId: allocation.assetId ?? null,
            assetNo: allocation.assetNo ?? null,
            quantity: allocation.quantity,
            status: allocation.status,
            metadata: (allocation.metadata ?? JsonNull) as Prisma.InputJsonValue
          }
        });
      }

      for (const change of assetChanges) {
        if ((await readAssetTransfers(client, order.tenantId, workspaceId, [change.assetId], true)).length)
          throw new ConflictException("车辆正在调拨，不能推进该车辆履约或迁移地点");
        let targetStatus = upper<$Enums.RentalAssetState>(change.status);
        const before = currentAssetStatus.get(change.assetId);
        if (!before) throw new ConflictException("订单关联资产不存在或已不属于当前经营空间");
        // A return changes physical custody, not an independent availability hold.
        // Order writes cannot release maintenance or manual inspection; preserve
        // their original history even when this order asks to quarantine it again.
        if (["DISABLED", "MAINTENANCE", "INSPECTION"].includes(before.status)) {
          if (!["AVAILABLE", "MAINTENANCE", "INSPECTION", "DISABLED"].includes(targetStatus)) {
            throw new ConflictException("资产仍有独立停用或维护限制，不能推进新分配/领取");
          }
          if (targetStatus !== "DISABLED") targetStatus = before.status;
        }
        if (targetStatus === "AVAILABLE") {
          const [dispositions, workOrders] = await Promise.all([
            client.$queryRaw<Array<{ id: string }>>(sql`SELECT id FROM rental_stock_dispositions
              FORCE INDEX (rental_stock_dispositions_asset_status_idx)
              WHERE workspaceId = ${workspaceId} AND assetId = ${change.assetId} AND tenantId = ${order.tenantId}
                AND status IN ('blocked', 'buffered') FOR UPDATE`),
            client.$queryRaw<Array<{ id: string }>>(sql`SELECT id FROM rental_work_orders
              FORCE INDEX (rental_work_orders_asset_status_idx)
              WHERE workspaceId = ${workspaceId} AND assetId = ${change.assetId} AND tenantId = ${order.tenantId}
                AND status IN ('pending', 'in_progress', 'pending_review') FOR UPDATE`)
          ]);
          const controls = await readAssetControls(client, order.tenantId, workspaceId, [change.assetId]);
          if (dispositions.length || workOrders.some(work => !controls.some(control => control.workOrderId === work.id))) targetStatus = "MAINTENANCE";
        }
        const updated = await client.rentalAsset.updateMany({
          where: { id: change.assetId, tenantId: order.tenantId, workspaceId, status: before.status },
          data: { status: targetStatus, ...(change.locationId ? { locationId: change.locationId } : {}) }
        });
        if (updated.count !== 1) throw new ConflictException("订单关联资产状态已变化，不能覆盖原可租限制");
        if (updated.count === 1 && before && before.status !== targetStatus) {
          await appendAssetStatusHistory(client, {
            tenantId: order.tenantId,
            workspaceId,
            assetId: change.assetId,
            assetNo: before.assetNo,
            fromStatus: before.status,
            toStatus: lower<RentalAssetStatus>(targetStatus),
            source: "order",
            sourceId: order.id,
            reason: change.reason ?? `订单 ${order.orderNo} 状态推进`,
            operator: change.operator ?? order.createdBy
          });
        }
        if (updated.count === 1 && before) currentAssetStatus.set(change.assetId, { ...before, status: targetStatus });
      }

      // 先把异地归还的数量库存从预占地点转到实收地点，再进行隔离；两者与订单、预占同事务。
      for (const transfer of stockTransfers) {
        if (transfer.quantity <= 0 || transfer.fromLocationId === transfer.toLocationId) continue;
        await this.applyReturnStockTransfer(client, order, workspaceId, transfer);
      }

      // 数量库存的异常隔离：以维修量流水代替无来源的直接增减。
      // 与订单、预占及资产状态变更同一事务，任一写入失败时整批回滚。
      for (const quarantine of stockQuarantines) {
        if (quarantine.quantity <= 0) continue;
        await this.applyStockMaintenanceDelta(client, order.tenantId, workspaceId, quarantine, quarantine.quantity, "maintenance_quarantine");
      }
    };

    if (tx) {
      await write(tx);
      return;
    }
    await this.store.$transaction(write, { isolationLevel: "ReadCommitted" });
  }

  private async applyReturnStockTransfer(client: TTransaction, order: RentalOrder, workspaceId: string, transfer: StockReturnTransfer) {
    if (!Number.isInteger(transfer.quantity) || transfer.quantity <= 0) throw new BadRequestException("归还调拨数量必须是正整数");
    const fingerprint = createHash("sha256").update(JSON.stringify({
      type: "return_transfer", itemGroupId: transfer.itemGroupId, fromLocationId: transfer.fromLocationId,
      toLocationId: transfer.toLocationId, quantity: transfer.quantity, sourceOrderId: transfer.sourceOrderId,
      sourceInspectionId: transfer.sourceInspectionId ?? null, batchNo: transfer.batchNo, reason: transfer.reason
    })).digest("hex");
    const existing = await client.rentalStockLedgerEntry.findMany({
      where: { tenantId: order.tenantId, workspaceId, idempotencyKey: transfer.idempotencyKey },
      select: { entryKind: true, requestFingerprint: true }
    });
    if (existing.length) {
      if (existing.length === 2 && existing.every((entry) => entry.requestFingerprint === fingerprint)
        && new Set(existing.map((entry) => entry.entryKind)).size === 2
        && existing.some((entry) => entry.entryKind === "out") && existing.some((entry) => entry.entryKind === "in")) return;
      throw new ConflictException("归还调拨流水不完整或幂等键冲突，请先核对库存台账");
    }

    const [group, locations] = await Promise.all([
      client.rentalItemGroup.findFirst({ where: { id: transfer.itemGroupId, tenantId: order.tenantId, workspaceId }, select: { inventoryMode: true } }),
      client.rentalFulfillmentLocation.findMany({
        where: { id: { in: [transfer.fromLocationId, transfer.toLocationId] }, tenantId: order.tenantId, workspaceId },
        select: { id: true }
      })
    ]);
    if (!group || !["QUANTITY", "BUNDLE"].includes(group.inventoryMode)) throw new ConflictException("只有数量库存或套装库存允许进行归还地点调拨");
    if (locations.length !== 2) throw new ConflictException("归还调拨地点不存在或不属于当前租户经营空间");

    // 目的地点可能尚无余额行，先以 0 建立；来源行必须已存在，否则不能凭空制造入库。
    await client.rentalStockBalance.upsert({
      where: { workspaceId_itemGroupId_locationId: { workspaceId, itemGroupId: transfer.itemGroupId, locationId: transfer.toLocationId } },
      create: { id: randomUUID(), tenantId: order.tenantId, workspaceId, itemGroupId: transfer.itemGroupId, locationId: transfer.toLocationId, onHandQuantity: 0, reservedQuantity: 0, maintenanceQuantity: 0 },
      update: {}
    });
    const locationIds = [transfer.fromLocationId, transfer.toLocationId].sort();
    const locked = await client.$queryRaw<Array<{ id: string; locationId: string; onHandQuantity: number; maintenanceQuantity: number }>>(sql`
      SELECT \`id\`, \`locationId\`, \`onHandQuantity\`, \`maintenanceQuantity\`
      FROM \`rental_stock_balances\`
      WHERE \`tenantId\` = ${order.tenantId} AND \`workspaceId\` = ${workspaceId}
        AND \`itemGroupId\` = ${transfer.itemGroupId} AND \`locationId\` IN (${join(locationIds)})
      ORDER BY \`locationId\` FOR UPDATE
    `);
    const byLocation = new Map(locked.map((row) => [row.locationId, row]));
    const source = byLocation.get(transfer.fromLocationId);
    const destination = byLocation.get(transfer.toLocationId);
    if (!source || !destination) throw new ConflictException("归还调拨库存台账不完整，不能确认实物转移");
    const reservations = await this.activeReservations(order.tenantId, client);
    const reservedAtSource = peakReservedQuantity(reservations
      .filter(row => row.itemGroupId === transfer.itemGroupId && row.locationId === transfer.fromLocationId),
      new Date().toISOString(), "9999-12-31T00:00:00.000Z");
    const sourceAfter = source.onHandQuantity - transfer.quantity;
    const destinationAfter = destination.onHandQuantity + transfer.quantity;
    // 实际返还转移不因未来预约不足而拒记；未来承诺由分配异常核对，不能把它当现在的实物。
    if (sourceAfter < source.maintenanceQuantity) {
      throw new ConflictException("来源地点实物库存不足，不能完成异地归还调拨；请先核对在途和库存账");
    }
    const sourceUpdated = await client.rentalStockBalance.updateMany({
      where: { id: source.id, tenantId: order.tenantId, workspaceId, onHandQuantity: source.onHandQuantity },
      data: { onHandQuantity: sourceAfter }
    });
    if (sourceUpdated.count !== 1) throw new ConflictException("来源地点库存已变化，请刷新后重试");
    const destinationUpdated = await client.rentalStockBalance.updateMany({
      where: { id: destination.id, tenantId: order.tenantId, workspaceId, onHandQuantity: destination.onHandQuantity },
      data: { onHandQuantity: destinationAfter }
    });
    if (destinationUpdated.count !== 1) throw new ConflictException("实收地点库存已变化，请刷新后重试");

    const operationId = `return_${fingerprint.slice(0, 32)}`;
    const rows = [
      { kind: "out" as const, locationId: transfer.fromLocationId, before: source.onHandQuantity, after: sourceAfter, reserved: reservedAtSource },
      { kind: "in" as const, locationId: transfer.toLocationId, before: destination.onHandQuantity, after: destinationAfter,
        reserved: peakReservedQuantity(reservations.filter(row => row.itemGroupId === transfer.itemGroupId && row.locationId === transfer.toLocationId),
          new Date().toISOString(), "9999-12-31T00:00:00.000Z") }
    ];
    for (const entry of rows) {
      await client.rentalStockLedgerEntry.create({ data: {
        id: randomUUID(), tenantId: order.tenantId, workspaceId, operationId, entryKind: entry.kind,
        operationType: "return_transfer", itemGroupId: transfer.itemGroupId, locationId: entry.locationId,
        quantityDelta: entry.kind === "out" ? -transfer.quantity : transfer.quantity,
        onHandBefore: entry.before, onHandAfter: entry.after, maintenanceDelta: 0,
        reservedQuantity: entry.reserved, maintenanceQuantity: entry.kind === "out" ? source.maintenanceQuantity : destination.maintenanceQuantity,
        reason: transfer.reason, batchNo: transfer.batchNo, sourceDocumentNo: order.orderNo,
        sourceOrderId: transfer.sourceOrderId, sourceInspectionId: transfer.sourceInspectionId ?? null,
        idempotencyKey: transfer.idempotencyKey, requestFingerprint: fingerprint, operator: transfer.operator
      } });
    }
  }

  private async applyStockMaintenanceDelta(
    client: TTransaction,
    tenantId: string,
    workspaceId: string,
    change: StockQuarantineChange,
    delta: number,
    operationType: "maintenance_quarantine" | "maintenance_release"
  ) {
    if (!Number.isInteger(delta) || delta === 0) throw new BadRequestException("维修隔离量变更必须是非零整数");
    const fingerprint = createHash("sha256").update(JSON.stringify({
    operationType, itemGroupId: change.itemGroupId, locationId: change.locationId, delta,
    sourceOrderId: change.sourceOrderId, sourceInspectionId: change.sourceInspectionId ?? null,
    sourceDispositionId: change.sourceDispositionId ?? null,
    batchNo: change.batchNo, reason: change.reason
    })).digest("hex");
    const existing = await client.rentalStockLedgerEntry.findFirst({
      where: { tenantId, workspaceId, idempotencyKey: change.idempotencyKey, entryKind: "single" },
      select: { requestFingerprint: true }
    });
    if (existing) {
      if (existing.requestFingerprint === fingerprint) return;
      throw new ConflictException("维修隔离流水幂等键冲突，请核对处置记录");
    }
    const rows = await client.$queryRaw<Array<{ id: string; onHandQuantity: number; maintenanceQuantity: number }>>(sql`
      SELECT \`id\`, \`onHandQuantity\`, \`maintenanceQuantity\` FROM \`rental_stock_balances\`
      WHERE \`tenantId\` = ${tenantId} AND \`workspaceId\` = ${workspaceId}
        AND \`itemGroupId\` = ${change.itemGroupId} AND \`locationId\` = ${change.locationId}
      FOR UPDATE
    `);
    const balance = rows[0];
    if (!balance) throw new ConflictException(`商品 ${change.itemGroupId} 在网点 ${change.locationId} 没有库存台账，无法记录维修隔离变更`);
    const reservations = await this.activeReservations(tenantId, client);
    const reservedQuantity = peakReservedQuantity(reservations
      .filter(row => row.itemGroupId === change.itemGroupId && row.locationId === change.locationId),
      new Date().toISOString(), "9999-12-31T00:00:00.000Z");
    const nextMaintenance = balance.maintenanceQuantity + delta;
    if (nextMaintenance < 0) throw new ConflictException("库存维修隔离量不足，不能恢复可租数量");
    // 坏货已实际归还，未来预占冲突不能使本次检查/隔离回滚为仍在租。
    if (nextMaintenance > balance.onHandQuantity) throw new ConflictException("维修隔离量不能超过实际在手库存");
    const updated = await client.rentalStockBalance.updateMany({
      where: { id: balance.id, tenantId, workspaceId, maintenanceQuantity: balance.maintenanceQuantity },
      data: { maintenanceQuantity: nextMaintenance }
    });
    if (updated.count !== 1) throw new ConflictException("库存维修隔离量已变化，请刷新后重试");
    await client.rentalStockLedgerEntry.create({ data: {
      id: randomUUID(), tenantId, workspaceId, operationId: `maintenance_${fingerprint.slice(0, 32)}`,
      entryKind: "single", operationType, itemGroupId: change.itemGroupId, locationId: change.locationId,
      quantityDelta: 0, onHandBefore: balance.onHandQuantity, onHandAfter: balance.onHandQuantity,
      maintenanceDelta: delta, reservedQuantity, maintenanceQuantity: nextMaintenance,
      reason: change.reason, batchNo: change.batchNo, sourceDocumentNo: change.sourceOrderNo,
      sourceOrderId: change.sourceOrderId, sourceInspectionId: change.sourceInspectionId ?? null,
      sourceDispositionId: change.sourceDispositionId ?? null,
      idempotencyKey: change.idempotencyKey, requestFingerprint: fingerprint, operator: change.operator
    } });
  }

  /* ---------- 可用量与分配 ---------- */

  /**
   * 对本次下单实际依赖的基础库存行加排他锁。调用方必须先展开套装并按稳定顺序传入：
   * 序列化库存锁定地点下的资产行，数量库存锁定唯一余额行。拿到锁后再查预占，
   * 可确保同一资源的并发下单串行重算，而不同地点仍可并行。
   */
  async lockInventoryTargets(tenantId: string, locationId: string, targets: InventoryLockTarget[], tx: TTransaction): Promise<void> {
    await lockRentalBusinessTenant(tx, tenantId);
    const workspaceId = await this.contacts.resolveWorkspaceId(tx, tenantId);
    const ordered = [...targets].sort((left, right) =>
      `${left.itemGroupId}:${left.inventoryMode}`.localeCompare(`${right.itemGroupId}:${right.inventoryMode}`)
    );
    for (const target of ordered) {
      if (target.inventoryMode === RentalInventoryMode.Serialized) {
        await tx.$queryRaw<Array<{ id: string }>>(sql`
          SELECT \`id\` FROM \`rental_assets\`
          WHERE \`tenantId\` = ${tenantId}
            AND \`workspaceId\` = ${workspaceId}
            AND \`itemGroupId\` = ${target.itemGroupId}
            AND \`locationId\` = ${locationId}
          ORDER BY \`id\` FOR UPDATE
        `);
      } else if ([RentalInventoryMode.Quantity, RentalInventoryMode.Consumable].includes(target.inventoryMode)) {
        await tx.$queryRaw<Array<{ id: string }>>(sql`
          SELECT \`id\` FROM \`rental_stock_balances\`
          WHERE \`tenantId\` = ${tenantId}
            AND \`workspaceId\` = ${workspaceId}
            AND \`itemGroupId\` = ${target.itemGroupId}
            AND \`locationId\` = ${locationId}
          ORDER BY \`id\` FOR UPDATE
        `);
      }
    }
  }

  /**
   * 参与占用的预占。软预占过期的行不计入，与内存实现的判定保持一致。
   */
  async activeReservations(tenantId: string, tx?: TTransaction): Promise<ActiveReservationRow[]> {
    const now = new Date();
    const client = tx ?? this.store;
    const workspaceId = await this.contacts.resolveWorkspaceId(client, tenantId);
    const rows = await client.rentalReservation.findMany({
      where: {
        tenantId,
        workspaceId,
        status: { in: ACTIVE_RESERVATION_STATES },
        OR: [{ expiresAt: null }, { expiresAt: { gte: now } }]
      },
      select: {
        orderId: true, orderLineId: true, itemGroupId: true, locationId: true,
        quantity: true, releasedQuantity: true, startAt: true, endAt: true, status: true,
        order: { select: {
          ruleSnapshot: true,
          allocations: { where: { status: { in: IN_USE_ALLOCATION_STATES } }, select: { orderLineId: true, itemGroupId: true, assetId: true } }
        } }
      }
    });
    const reservations: ActiveReservationRow[] = rows.map((row) => ({
      orderId: row.orderId,
      assetIds: row.order.allocations
        .filter((allocation) => allocation.orderLineId === row.orderLineId && (!allocation.itemGroupId || allocation.itemGroupId === row.itemGroupId))
        .map((allocation) => allocation.assetId).filter((assetId): assetId is string => Boolean(assetId)),
      itemGroupId: row.itemGroupId,
      locationId: row.locationId,
      quantity: Math.max(0, row.quantity - row.releasedQuantity),
      ...reservedRentalPeriod(iso(row.startAt), iso(row.endAt), row.status, row.order.ruleSnapshot as unknown as RentalRuleConfig, now)
    }));
    return [...reservations, ...await readAssetControlReservations(client, tenantId, workspaceId)];
  }

  /** Availability needs complete facts, not a silently truncated inventory.
   * Read one requested location/dependency set, include a sentinel and refuse
   * overflow. The original expiry/buffer/overdue rules remain unchanged. */
  async readAvailabilitySnapshot(tenantId: string, workspaceId: string, value: RentalAvailabilitySnapshotQuery, tx?: TTransaction): Promise<RentalAvailabilitySnapshot> {
    if (tx !== undefined && (!tx || '$transaction' in tx)) throw new ServiceUnavailableException('库存事务读取不可用');
    const client = tx ?? this.store;
    const query = structuredClone(value), id = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,190}$/u;
    if (!query || typeof query !== 'object' || Array.isArray(query)
      || Object.keys(query).length !== 2 || typeof query.locationId !== 'string' || !id.test(query.locationId)
      || !Array.isArray(query.itemGroupIds) || !query.itemGroupIds.length || query.itemGroupIds.length > 100
      || Array.from(query.itemGroupIds).some(value => typeof value !== 'string' || !id.test(value))
      || new Set(query.itemGroupIds).size !== query.itemGroupIds.length) throw new BadRequestException('库存只读查询参数无效');
    const identity = structuredClone(this.contacts.getRequestIdentity());
    // Original Guard uses isPlatformAdmin for a tenant administrator. It is not
    // SaaS and supplies no scope on its own; all current scope checks still apply.
    if (!identity?.userId || identity.tenantId !== tenantId || identity.isSaasAdmin
      || identity.workspaceId !== workspaceId || await this.contacts.resolveWorkspaceId(client, tenantId) !== workspaceId)
      throw new ForbiddenException('库存读取缺少当前经营空间');
    const locations = this.contacts.getRequestLocationIds();
    if (locations !== undefined && !locations.includes(query.locationId)) throw new ForbiddenException('库存地点不可访问');
    const where = { tenantId, workspaceId, locationId: query.locationId, itemGroupId: { in: query.itemGroupIds } };
    const at = new Date();
    const [reservations, currentAssets, stocks] = await Promise.all([
      client.rentalReservation.findMany({ where: { ...where, status: { in: ACTIVE_RESERVATION_STATES },
        OR: [{ expiresAt: null }, { expiresAt: { gte: at } }] },
        select: { tenantId: true, workspaceId: true, itemGroupId: true, locationId: true, quantity: true, releasedQuantity: true,
          startAt: true, endAt: true, status: true, order: { select: { tenantId: true, workspaceId: true, ruleSnapshot: true } } },
        orderBy: { id: 'asc' }, take: AVAILABILITY_FACT_LIMIT + 1 }),
      client.rentalAsset.findMany({ where,
        select: { id: true, tenantId: true, workspaceId: true, itemGroupId: true, locationId: true, status: true },
        orderBy: { id: 'asc' }, take: AVAILABILITY_FACT_LIMIT + 1 }),
      client.rentalStockBalance.findMany({ where,
        select: { tenantId: true, workspaceId: true, itemGroupId: true, locationId: true, onHandQuantity: true, maintenanceQuantity: true },
        orderBy: { id: 'asc' }, take: AVAILABILITY_FACT_LIMIT + 1 })
    ]);
    if ([reservations, currentAssets, stocks].some(rows => rows.length > AVAILABILITY_FACT_LIMIT))
      throw new ServiceUnavailableException('库存事实超出只读上限，不能按部分事实计算可用量');
    const inScope = (row: { tenantId: string; workspaceId: string; locationId: string; itemGroupId: string }) => row.tenantId === tenantId && row.workspaceId === workspaceId
      && row.locationId === query.locationId && query.itemGroupIds.includes(row.itemGroupId);
    if (!currentAssets.every(inScope) || !stocks.every(inScope) || !reservations.every(row => inScope(row)
      && row.order.tenantId === tenantId && row.order.workspaceId === workspaceId)) throw new ConflictException('库存事实来源变化');
    let assets = currentAssets;
    if (identity.dataScope === 'own' && currentAssets.length) {
      // A return can move an asset without rewriting its historical work orders.
      // Bound ownership by CURRENT candidate ids, not the work order's old site/group.
      const candidateIds = currentAssets.map(row => row.id), candidateSet = new Set(candidateIds);
      if (candidateIds.some(value => typeof value !== 'string' || !id.test(value)) || candidateSet.size !== candidateIds.length)
        throw new ConflictException('库存资产来源无效');
      if (!isDeepStrictEqual(identity, this.contacts.getRequestIdentity())) throw new ForbiddenException('库存读取身份或范围变化');
      const rows = await client.rentalWorkOrder.findMany({
        where: { tenantId, workspaceId, assetId: { in: candidateIds },
          OR: [{ createdBy: identity.userId }, { assigneeId: identity.userId }] },
        select: { tenantId: true, workspaceId: true, assetId: true },
        distinct: ['assetId'], take: AVAILABILITY_FACT_LIMIT + 1, orderBy: { assetId: 'asc' }
      });
      if (rows.length > AVAILABILITY_FACT_LIMIT) throw new ServiceUnavailableException('本人库存读取超出上限');
      if (!rows.every(row => row.tenantId === tenantId && row.workspaceId === workspaceId
        && row.assetId !== null && candidateSet.has(row.assetId))) throw new ConflictException('本人库存事实来源变化');
      const ownedIds = new Set(rows.map(row => row.assetId));
      assets = currentAssets.filter(row => ownedIds.has(row.id));
    }
    if (!isDeepStrictEqual(identity, this.contacts.getRequestIdentity()) || await this.contacts.resolveWorkspaceId(client, tenantId) !== workspaceId)
      throw new ForbiddenException('库存读取身份或范围变化');
    const controls = await readAssetControlReservations(client, tenantId, workspaceId, assets.map(row => row.id));
    if (!isDeepStrictEqual(identity, this.contacts.getRequestIdentity()) || await this.contacts.resolveWorkspaceId(client, tenantId) !== workspaceId)
      throw new ForbiddenException('库存读取身份或范围变化');
    return { reservations: [...reservations.map(row => ({ itemGroupId: row.itemGroupId, locationId: row.locationId,
      quantity: Math.max(0, row.quantity - row.releasedQuantity),
      ...reservedRentalPeriod(iso(row.startAt), iso(row.endAt), row.status, row.order.ruleSnapshot as unknown as RentalRuleConfig, at) })), ...controls],
      assets: assets.map(row => ({ itemGroupId: row.itemGroupId, locationId: row.locationId, status: lower<RentalAssetStatus>(row.status) })),
      stocks: stocks.map(row => ({ itemGroupId: row.itemGroupId, locationId: row.locationId,
        onHandQuantity: row.onHandQuantity, maintenanceQuantity: row.maintenanceQuantity })) };
  }

  /** 已被有效分配占住的资产 id，用于配货时排除。 */
  /**
   * 配货前对候选资产行加排他锁。
   *
   * 锁的粒度是「租户 + 商品组 + 地点」下的全部资产行，与 lockInventoryTargets
   * 的序列化分支一致：同一资源的并发配货因此串行，不同地点或不同商品组仍可并行。
   * 按 id 排序取锁，避免与其他按同序取锁的路径互相死锁。
   */
  async lockAssetsForAllocation(
    tenantId: string,
    itemGroupId: string,
    locationId: string,
    tx: TTransaction
  ): Promise<void> {
    const workspaceId = await this.contacts.resolveWorkspaceId(tx, tenantId);
    await tx.$queryRaw<Array<{ id: string }>>(sql`
      SELECT \`id\` FROM \`rental_assets\`
      WHERE \`tenantId\` = ${tenantId}
        AND \`workspaceId\` = ${workspaceId}
        AND \`itemGroupId\` = ${itemGroupId}
        AND \`locationId\` = ${locationId}
      ORDER BY \`id\` FOR UPDATE
    `);
  }

  async allocatedAssetIds(tenantId: string, tx?: TTransaction, excludeOrderId?: string): Promise<Set<string>> {
    const client = tx ?? this.store;
    // 分配表没有 workspaceId（它是订单子表），通过父订单的空间条件过滤。
    const workspaceId = await this.contacts.resolveWorkspaceId(client, tenantId);
    const rows = await client.rentalAllocation.findMany({
      where: {
        status: { in: IN_USE_ALLOCATION_STATES },
        assetId: { not: null },
        order: { tenantId, workspaceId, ...(excludeOrderId ? { id: { not: excludeOrderId } } : {}) }
      },
      select: { assetId: true }
    });
    return new Set(rows.map((row) => row.assetId).filter((value): value is string => Boolean(value)));
  }

  /* ---------- 资产 ---------- */

  async readAssetSchedule(tenantId: string, workspaceId: string, query: RentalAssetScheduleQuery,
    access: { readOrders: boolean; readWorkOrders: boolean }): Promise<Omit<RentalAssetSchedule, "timeZone">> {
    query = structuredClone(query);
    access = { ...access };
    const identity = structuredClone(this.contacts.getRequestIdentity());
    const locationIds = structuredClone(this.contacts.getRequestLocationIds());
    const assertCurrentScope = () => {
      if (!isDeepStrictEqual(identity, this.contacts.getRequestIdentity())
        || !isDeepStrictEqual(locationIds, this.contacts.getRequestLocationIds()))
        throw new ForbiddenException("排班读取期间身份或经营范围已变化");
    };
    // 配车/归还/养护会在同一提交中改变多张表。所有权、资产、预占与分配
    // 必须来自同一快照；逐项 autocommit 可能把旧可用资产和新释放预占拼成空闲。
    const result = await this.store.$transaction(async tx => {
      assertCurrentScope();
      const assets = await this.assetVisibilityWhere(tx, tenantId, workspaceId);
      assertCurrentScope();
      return readRentalAssetSchedule(tx, this.contacts, tenantId, workspaceId, query, {
        assets, orders: requestRentalOrderVisibilityWhere(this.contacts), workOrders: this.workOrderVisibilityWhere(), ...access
      });
    }, { isolationLevel: "RepeatableRead" });
    assertCurrentScope();
    return result;
  }

  private async assetVisibilityWhere(client: TTransaction, tenantId: string, workspaceId: string, assetId?: string): Promise<Prisma.RentalAssetWhereInput> {
    const ownScope = this.contacts.getRequestDataScope() === "own";
    const userId = this.contacts.getRequestUserId();
    if (ownScope && assetId) {
      const owned = userId ? await client.rentalWorkOrder.findFirst({
        where: { tenantId, workspaceId, assetId, OR: [{ createdBy: userId }, { assigneeId: userId }] }, select: { id: true }
      }) : null;
      return { ...this.staffLocationWhere(), id: owned ? assetId : "__no_owned_asset__" };
    }
    const ownAssetIds = ownScope && userId
      ? (await client.rentalWorkOrder.findMany({
          where: { tenantId, workspaceId, assetId: { not: null }, OR: [{ createdBy: userId }, { assigneeId: userId }] },
          select: { assetId: true },
          distinct: ["assetId"]
        })).map((row) => row.assetId).filter((id): id is string => Boolean(id))
      : undefined;
    return { ...this.staffLocationWhere(),
      ...(ownScope ? { id: { in: ownAssetIds?.length ? ownAssetIds : ["__no_owned_asset__"] } } : {}) };
  }

  async listAssets(tenantId: string, tx?: TTransaction): Promise<RentalAsset[]> {
    // 签收会同时迁移地点并结束在途；资产与限制须来自同一快照，避免拼出旧地点的空闲车辆。
    if (!tx) return this.store.$transaction(client => this.listAssets(tenantId, client), { isolationLevel: "RepeatableRead" });
    const client = tx ?? this.store;
    const workspaceId = await this.contacts.resolveWorkspaceId(client, tenantId);
    const rows = await client.rentalAsset.findMany({
      where: { tenantId, workspaceId, ...await this.assetVisibilityWhere(client, tenantId, workspaceId) },
      include: { itemGroup: { select: { code: true, name: true } }, location: { select: { name: true } } },
      orderBy: { createdAt: "desc" }
    });
    const transfers = await readAssetTransfers(client, tenantId, workspaceId, rows.map(row => row.id), true);
    return rows.map((row) => ({
      ...(() => { const transfer = transfers.find(value => value.assetId === row.id); return transfer ? {
        transfer: { status: "in_transit" as const, dispatchedAt: transfer.dispatchedAt, plannedArrivalAt: transfer.plannedArrivalAt }
      } : {}; })(),
      id: row.id,
      tenantId: row.tenantId,
      itemGroupId: row.itemGroupId,
      itemGroupCode: row.itemGroup.code,
      itemGroupName: row.itemGroup.name,
      assetNo: row.assetNo,
      serialNo: row.serialNo ?? undefined,
      locationId: row.locationId,
      locationName: row.location.name,
      status: lower<RentalAssetStatus>(row.status),
      attributes: (row.attributes ?? {}) as Record<string, unknown>,
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt)
    }));
  }

  async listAssetStatusHistory(tenantId: string, assetId: string, tx?: TTransaction): Promise<RentalAssetStatusHistory[]> {
    const client = tx ?? this.store;
    const workspaceId = await this.contacts.resolveWorkspaceId(client, tenantId);
    const asset = (await this.listAssets(tenantId, tx)).find((row) => row.id === assetId);
    if (!asset) throw new NotFoundException("资产不存在或不属于当前经营空间");
    const rows = await client.rentalAssetStatusHistory.findMany({
      where: { tenantId, workspaceId, assetId },
      orderBy: { createdAt: "desc" },
      take: 200
    });
    return rows.map(toAssetStatusHistory);
  }

  async findAssetByNo(tenantId: string, assetNo: string): Promise<{ id: string } | null> {
    const workspaceId = await this.contacts.resolveWorkspaceId(this.store, tenantId);
    return this.store.rentalAsset.findFirst({ where: { tenantId, workspaceId, assetNo }, select: { id: true } });
  }

  async upsertAsset(
    asset: RentalAsset,
    uniqueAttributes: RentalUniqueAttributeClaim[] = [],
    statusChange?: AssetStatusHistoryMetadata,
    expectedBinding?: CategoryWriteBinding
  ): Promise<void> {
    asset = structuredClone(asset);
    uniqueAttributes = structuredClone(uniqueAttributes);
    statusChange = statusChange && { ...statusChange };
    expectedBinding = expectedBinding && { ...expectedBinding };
    const data = {
      tenantId: asset.tenantId,
      itemGroupId: asset.itemGroupId,
      assetNo: asset.assetNo,
      serialNo: asset.serialNo ?? null,
      locationId: asset.locationId,
      status: upper<$Enums.RentalAssetState>(asset.status),
      attributes: asset.attributes as Prisma.InputJsonValue
    };
    try {
      await this.store.$transaction(async (tx) => {
        const workspaceId = await this.contacts.resolveWorkspaceId(tx, asset.tenantId);
        const { definition } = await lockActiveCategoryBinding(tx, asset.tenantId, workspaceId, expectedBinding);
        // The editor may have waited for a hook or this lock after checking its
        // model/location. Recheck their actual facts before claims or asset writes.
        const groups = await tx.$queryRaw<Array<{ id: string; inventoryMode: string; categoryCode: string }>>(sql`
          SELECT id, inventoryMode, categoryCode FROM rental_item_groups
          WHERE id = ${asset.itemGroupId} AND tenantId = ${asset.tenantId} AND workspaceId = ${workspaceId} FOR UPDATE
        `);
        if (groups.length !== 1 || typeof groups[0]?.inventoryMode !== "string" || groups[0].inventoryMode.toLowerCase() !== RentalInventoryMode.Serialized
          || readRentalCategoryCode(groups[0].categoryCode) !== definition.code) {
          throw new ConflictException("资产型号已变化，须为当前经营空间和品类下的序列化型号");
        }
        await readRentalFulfillmentAdmission(tx, asset.tenantId, workspaceId, [{ locationId: asset.locationId, capability: "storage" }]);
        const activeWrite = await validateActiveCategoryWrite(tx, asset.tenantId, workspaceId, {
          id: asset.id, scope: "asset", attributes: asset.attributes, serialNo: asset.serialNo,
          inventoryMode: RentalInventoryMode.Serialized, categoryCode: definition.code
        }, expectedBinding);
        await replaceCategoryUniqueClaims(tx, asset.tenantId, workspaceId, "asset", asset.id, activeWrite.claims);
        const existing = await tx.rentalAsset.findUnique({
          where: { id: asset.id },
          select: { tenantId: true, workspaceId: true, status: true, assetNo: true }
        });
        if (existing && (existing.tenantId !== asset.tenantId || existing.workspaceId !== workspaceId)) {
          throw new ConflictException("资产事实已属于其他租户或经营空间，拒绝覆盖");
        }
        if (existing) {
          const current = (await this.lockAssetRows(tx, asset.tenantId, workspaceId, [asset.id])).get(asset.id)!;
          existing.status = current.status;
          if ((await readAssetTransfers(tx, asset.tenantId, workspaceId, [asset.id], true)).length)
            throw new ConflictException("车辆正在调拨，请先沿原调拨签收或确认返源，不能以资料维护改写在途事实");
          if (data.status === "AVAILABLE") {
            const dispositions = await tx.$queryRaw<Array<{ id: string }>>(sql`SELECT id FROM rental_stock_dispositions
              FORCE INDEX (rental_stock_dispositions_asset_status_idx)
              WHERE workspaceId = ${workspaceId} AND assetId = ${asset.id} AND tenantId = ${asset.tenantId}
                AND status IN ('blocked', 'buffered') FOR UPDATE`);
            const workOrders = await tx.$queryRaw<Array<{ id: string }>>(sql`SELECT id FROM rental_work_orders
              FORCE INDEX (rental_work_orders_asset_status_idx)
              WHERE workspaceId = ${workspaceId} AND assetId = ${asset.id} AND tenantId = ${asset.tenantId}
                AND status IN ('pending', 'in_progress', 'pending_review') FOR UPDATE`);
            const controls = await readAssetControls(tx, asset.tenantId, workspaceId, [asset.id]);
            if (dispositions.length || workOrders.some(work => !controls.some(control => control.workOrderId === work.id)))
              throw new ConflictException("资产仍有未完成的归还处置或养护工单，不能通过资料维护恢复可租");
          }
          await tx.rentalAsset.update({ where: { id: asset.id }, data: { ...data, attributes: activeWrite.attributes as Prisma.InputJsonValue, serialNo: activeWrite.serialNo ?? null } });
        } else {
          await tx.rentalAsset.create({
            data: { workspaceId, id: asset.id, ...data, attributes: activeWrite.attributes as Prisma.InputJsonValue, serialNo: activeWrite.serialNo ?? null, createdAt: new Date(asset.createdAt) }
          });
        }
        await appendAssetStatusHistory(tx, {
          tenantId: asset.tenantId,
          workspaceId,
          assetId: asset.id,
          assetNo: asset.assetNo,
          fromStatus: existing?.status,
          toStatus: asset.status,
          source: existing ? "manual" : "onboarding",
          reason: statusChange?.reason ?? (existing ? "资产资料维护" : "资产登记"),
          operator: statusChange?.operator,
          recordUnchanged: Boolean(existing && ["MAINTENANCE", "DISABLED", "INSPECTION"].includes(data.status))
        });
      }, { isolationLevel: "ReadCommitted" });
    } catch (error) {
      // MySQL 在多个请求同时争抢同一唯一键时可能以死锁/写冲突结束事务，
      // Prisma 映射为 P2034。唯一约束已经保证不会双写，这里只把技术性 500
      // 转成稳定的业务冲突；不自动重试写请求，避免调用方误判副作用次数。
      if (error instanceof PrismaClientKnownRequestError && error.code === "P2034") {
        throw new ConflictException(`${uniqueAttributes[0]?.label ?? "唯一字段"}已存在`);
      }
      throw error;
    }
  }

  /* ---------- 数量库存 ---------- */

  /** 返回在手/维护量原值；预占与可用量由服务层结合 activeReservations 计算。 */
  async listStockBalances(tenantId: string, tx?: TTransaction): Promise<RentalStockBalance[]> {
    const client = tx ?? this.store;
    const workspaceId = await this.contacts.resolveWorkspaceId(client, tenantId);
    const rows = await client.rentalStockBalance.findMany({
      where: { tenantId, workspaceId, ...this.staffLocationWhere() },
      include: { itemGroup: { select: { code: true, name: true } }, location: { select: { name: true } } },
      orderBy: { updatedAt: "desc" }
    });
    return rows.map((row) => ({
      id: row.id,
      tenantId: row.tenantId,
      itemGroupId: row.itemGroupId,
      itemGroupCode: row.itemGroup.code,
      itemGroupName: row.itemGroup.name,
      locationId: row.locationId,
      locationName: row.location.name,
      onHandQuantity: row.onHandQuantity,
      reservedQuantity: row.reservedQuantity,
      maintenanceQuantity: row.maintenanceQuantity,
      availableQuantity: Math.max(0, row.onHandQuantity - row.maintenanceQuantity - row.reservedQuantity),
      updatedAt: iso(row.updatedAt)
    }));
  }

  /**
   * 盘点只维护在手量；维修隔离量只能由归还处置的隔离、恢复或核销流水改变。
   * 省略 maintenanceQuantity 表示沿用现值；显式提交不同值必须拒绝，避免绕过来源流水。
   */
  private async stockBalanceResults(tenantId: string, itemGroupId: string, locationIds: readonly string[], tx: TTransaction): Promise<RentalStockBalance[]> {
    // 与原列表使用相同的当前有效预占量，仍按原地点范围过滤；只读发生在
    // 原写事务内，缺少响应依据时回滚，不在提交之后重新读取配置或判定权限。
    const [balances, reservations] = await Promise.all([
      this.listStockBalances(tenantId, tx), this.activeReservations(tenantId, tx)
    ]);
    const targets = balances.filter(row => row.itemGroupId === itemGroupId && locationIds.includes(row.locationId));
    if (locationIds.some(locationId => !targets.some(row => row.locationId === locationId))) {
      throw new ConflictException("库存作业响应缺少原范围的余额依据");
    }
    return targets.map(row => {
      const reservedQuantity = reservations.filter(reservation => reservation.itemGroupId === itemGroupId
        && reservation.locationId === row.locationId).reduce((sum, reservation) => sum + reservation.quantity, 0);
      return { ...row, reservedQuantity,
        availableQuantity: Math.max(0, row.onHandQuantity - row.maintenanceQuantity - reservedQuantity) };
    });
  }

  async applyStockCount(input: StockCountInput): Promise<RentalStockBalance> {
    input = structuredClone(input);
    return this.store.$transaction(async (tx) => {
      await lockRentalBusinessTenant(tx, input.tenantId);
      const workspaceId = await this.contacts.resolveWorkspaceId(tx, input.tenantId);
      const inventoryMode = await this.lockStockWriteAdmission(tx, input.tenantId, workspaceId, input.itemGroupId, [input.locationId]);
      await this.lockInventoryTargets(
        input.tenantId,
        input.locationId,
        [{ itemGroupId: input.itemGroupId, inventoryMode }],
        tx
      );
      const existing = await tx.rentalStockBalance.findFirst({
        where: { tenantId: input.tenantId, workspaceId, itemGroupId: input.itemGroupId, locationId: input.locationId },
        select: { id: true, onHandQuantity: true, maintenanceQuantity: true }
      });
      if (input.initialOnly && existing && existing.onHandQuantity !== input.onHandQuantity) {
        throw new ConflictException("已有库存不能直接覆盖余额，请使用库存作业并填写来源");
      }
      const maintenanceQuantity = existing?.maintenanceQuantity ?? 0;
      if (input.maintenanceQuantity !== undefined && input.maintenanceQuantity !== maintenanceQuantity) {
        throw new ConflictException("维修隔离量不能通过盘点直接修改，请在归还处置中完成恢复或核销");
      }
      // 在手数量兜不住维修量时明确拒绝，而不是把维修量截断——截断会静默释放隔离。
      if (maintenanceQuantity > input.onHandQuantity) {
        throw new ConflictException(
          `维修隔离数量 ${maintenanceQuantity} 超过在手数量 ${input.onHandQuantity}，请先处理隔离中的商品再下调库存`
        );
      }
      const id = existing?.id ?? input.id;
      const data = {
        tenantId: input.tenantId,
        itemGroupId: input.itemGroupId,
        locationId: input.locationId,
        onHandQuantity: input.onHandQuantity,
        maintenanceQuantity
      };
      const existingById = await tx.rentalStockBalance.findUnique({
        where: { id },
        select: { tenantId: true, workspaceId: true }
      });
      if (existingById && (existingById.tenantId !== input.tenantId || existingById.workspaceId !== workspaceId)) {
        throw new ConflictException("库存台账已属于其他租户或经营空间，拒绝覆盖");
      }
      if (existingById) {
        await tx.rentalStockBalance.update({ where: { id }, data });
      } else {
        await tx.rentalStockBalance.create({ data: { workspaceId, id, ...data } });
      }
      const saved = (await this.stockBalanceResults(input.tenantId, input.itemGroupId, [input.locationId], tx)).find(row => row.id === id);
      if (!saved) throw new ConflictException("库存盘点结果不在原读取范围，不能确认本次写入");
      return saved;
    }, { isolationLevel: "ReadCommitted" });
  }

  async listStockLedger(
    tenantId: string,
    filters: { itemGroupId?: string; locationId?: string; batchNo?: string; sourceDocumentNo?: string; limit?: number } = {},
    tx?: TTransaction
  ): Promise<RentalStockLedgerEntry[]> {
    const client = tx ?? this.store;
    const workspaceId = await this.contacts.resolveWorkspaceId(client, tenantId);
    const take = Math.min(Math.max(Math.trunc(filters.limit ?? 100), 1), 200);
    const rows = await client.rentalStockLedgerEntry.findMany({
      where: {
        tenantId,
        workspaceId,
        ...this.staffLocationWhere(),
        ...(filters.itemGroupId ? { itemGroupId: filters.itemGroupId } : {}),
        ...(filters.locationId ? { locationId: filters.locationId } : {}),
        ...(filters.batchNo ? { batchNo: filters.batchNo } : {}),
        ...(filters.sourceDocumentNo ? { sourceDocumentNo: filters.sourceDocumentNo } : {})
      },
      include: { itemGroup: { select: { code: true, name: true } }, location: { select: { name: true } } },
      orderBy: { createdAt: "desc" },
      take
    });
    return rows.map(toStockLedgerEntry);
  }

  /**
   * 通过单事务写入数量与一次性耗材库存作业和追加流水。
   *
   * 先确保目标余额行存在，再按地点排序锁行；所有减少库存的动作都必须留下
   * `reserved + maintenance`，因此盘点/报损/退出不能把正在租赁或隔离中的数量
   * 直接抹掉。相同幂等键只回放第一次结果，业务参数变化则明确冲突。
   */
  async applyStockOperation(input: StockOperationInput): Promise<AppliedStockOperation> {
    input = structuredClone(input);
    if (typeof input.idempotencyKey !== "string" || !input.idempotencyKey.trim() || input.idempotencyKey.length > 191) {
      throw new BadRequestException("库存作业缺少有效的原操作标识");
    }
    const batchNo = input.batchNo?.trim() || undefined;
    const sourceDocumentNo = input.sourceDocumentNo?.trim() || undefined;
    const requestFingerprint = createHash("sha256").update(JSON.stringify({
      type: input.type,
      itemGroupId: input.itemGroupId,
      locationId: input.locationId ?? null,
      fromLocationId: input.fromLocationId ?? null,
      toLocationId: input.toLocationId ?? null,
      quantity: input.quantity ?? null,
      actualOnHandQuantity: input.actualOnHandQuantity ?? null,
      reason: input.reason,
      batchNo: batchNo ?? null,
      sourceDocumentNo: sourceDocumentNo ?? null
    })).digest("hex");

    return this.store.$transaction(async (tx) => {
      await lockRentalBusinessTenant(tx, input.tenantId);
      const workspaceId = await this.contacts.resolveWorkspaceId(tx, input.tenantId);
      // Serialize original-key reads before new-business admission. A previous
      // result remains readable after the model, location or category changes.
      const spaces = await tx.$queryRaw<Array<{ id: string }>>(sql`
        SELECT id FROM business_workspaces WHERE tenantId = ${input.tenantId} AND id = ${workspaceId} FOR UPDATE
      `);
      if (spaces.length !== 1 || spaces[0].id !== workspaceId) throw new ConflictException("库存作业所属经营空间不可用");
      const existing = await tx.rentalStockLedgerEntry.findMany({
        where: { tenantId: input.tenantId, workspaceId, idempotencyKey: input.idempotencyKey },
        include: { itemGroup: { select: { tenantId: true, workspaceId: true, code: true, name: true } },
          location: { select: { tenantId: true, workspaceId: true, name: true } } },
        orderBy: { createdAt: "asc" }
      });
      if (existing.length) {
        if (existing.some((row) => row.requestFingerprint !== requestFingerprint)) {
          throw new ConflictException("同一幂等键已用于另一笔库存作业，请更换幂等键");
        }
        const kinds = input.type === "transfer" ? ["out", "in"] : [input.type === "consume" ? "out" : "single"];
        if (existing.length !== kinds.length || new Set(existing.map(row => row.entryKind)).size !== kinds.length
          || existing.some(row => !kinds.includes(row.entryKind) || row.operationId !== existing[0].operationId
            || row.operationType !== input.type || row.itemGroup.tenantId !== input.tenantId || row.itemGroup.workspaceId !== workspaceId
            || row.location.tenantId !== input.tenantId || row.location.workspaceId !== workspaceId)) {
          throw new ConflictException("库存原流水不完整或引用范围变化，请核对原操作，不能重新执行");
        }
        return {
          operationId: existing[0].operationId,
          operationType: existing[0].operationType as RentalStockOperationType,
          idempotent: true,
          entries: existing.map(toStockLedgerEntry),
          balances: await this.stockBalanceResults(input.tenantId, input.itemGroupId, existing.map(row => row.locationId), tx)
        };
      }

      if (!RENTAL_STOCK_OPERATION_TYPES.includes(input.type)) throw new BadRequestException("库存作业类型无效");
      if (!input.reason?.trim()) throw new BadRequestException("库存作业必须填写原因或来源说明");
      if (input.batchNo !== undefined && (!input.batchNo.trim() || input.batchNo.trim().length > 100)) throw new BadRequestException("批次号不能为空且不能超过100个字符");
      if (input.sourceDocumentNo !== undefined && (!input.sourceDocumentNo.trim() || input.sourceDocumentNo.trim().length > 100)) throw new BadRequestException("来源单据号不能为空且不能超过100个字符");
      const isTransfer = input.type === "transfer";
      const targetLocationIds = isTransfer
        ? [input.fromLocationId, input.toLocationId]
        : [input.locationId];
      const locationIds = [...new Set(targetLocationIds.filter((value): value is string => Boolean(value)))].sort();
      if (isTransfer && (locationIds.length !== 2 || input.fromLocationId === input.toLocationId)) {
        throw new BadRequestException("调拨必须选择两个不同的履约地点");
      }
      if (!isTransfer && locationIds.length !== 1) {
        throw new BadRequestException("该库存作业必须选择履约地点");
      }
      await this.lockStockWriteAdmission(tx, input.tenantId, workspaceId, input.itemGroupId, locationIds, input.type === "consume");

      for (const locationId of locationIds) {
        await tx.rentalStockBalance.upsert({
          where: { workspaceId_itemGroupId_locationId: { workspaceId, itemGroupId: input.itemGroupId, locationId } },
          create: {
            id: randomUUID(), tenantId: input.tenantId, workspaceId, itemGroupId: input.itemGroupId, locationId,
            onHandQuantity: 0, reservedQuantity: 0, maintenanceQuantity: 0
          },
          update: {}
        });
      }

      const lockedRows = await tx.$queryRaw<Array<{
        id: string;
        locationId: string;
        onHandQuantity: number;
        maintenanceQuantity: number;
      }>>(sql`
        SELECT \`id\`, \`locationId\`, \`onHandQuantity\`, \`maintenanceQuantity\`
        FROM \`rental_stock_balances\`
        WHERE \`tenantId\` = ${input.tenantId}
          AND \`workspaceId\` = ${workspaceId}
          AND \`itemGroupId\` = ${input.itemGroupId}
          AND \`locationId\` IN (${join(locationIds)})
        ORDER BY \`locationId\` FOR UPDATE
      `);
      if (lockedRows.length !== locationIds.length) throw new ConflictException("库存余额行未能完整锁定，请刷新后重试");

      const reservations = await this.activeReservations(input.tenantId, tx);
      const reservedByLocation = new Map<string, number>();
      for (const reservation of reservations) {
        if (reservation.itemGroupId !== input.itemGroupId || !locationIds.includes(reservation.locationId)) continue;
        reservedByLocation.set(reservation.locationId, (reservedByLocation.get(reservation.locationId) ?? 0) + reservation.quantity);
      }
      const rowsByLocation = new Map(lockedRows.map((row) => [row.locationId, row]));
      const operationId = randomUUID();
      const entries: RentalStockLedgerEntry[] = [];
      const deltas = new Map<string, { delta: number; entryKind: "single" | "out" | "in" }>();
      const quantity = input.quantity ?? 0;

      if (input.type === "count_adjustment") {
        const actualOnHandQuantity = input.actualOnHandQuantity;
        if (typeof actualOnHandQuantity !== "number" || !Number.isInteger(actualOnHandQuantity) || actualOnHandQuantity < 0) throw new BadRequestException("盘点实数必须是非负整数");
        const row = rowsByLocation.get(input.locationId!);
        if (!row) throw new ConflictException("盘点库存余额不存在");
        deltas.set(input.locationId!, { delta: actualOnHandQuantity - row.onHandQuantity, entryKind: "single" });
      } else {
        if (!Number.isInteger(quantity) || quantity <= 0) throw new BadRequestException("库存作业数量必须是正整数");
        if (input.type === "transfer") {
          deltas.set(input.fromLocationId!, { delta: -quantity, entryKind: "out" });
          deltas.set(input.toLocationId!, { delta: quantity, entryKind: "in" });
        } else {
          deltas.set(input.locationId!, {
            delta: input.type === "receive" ? quantity : -quantity,
            entryKind: input.type === "consume" ? "out" : "single"
          });
        }
      }

      for (const [locationId, change] of deltas) {
        const row = rowsByLocation.get(locationId)!;
        const reservedQuantity = reservedByLocation.get(locationId) ?? 0;
        const nextOnHand = row.onHandQuantity + change.delta;
        if (nextOnHand < reservedQuantity + row.maintenanceQuantity) {
          throw new ConflictException(`${locationId === input.fromLocationId ? "调出" : "调整"}数量会低于已预占或维护隔离数量，当前可操作在手数量为 ${Math.max(0, row.onHandQuantity - reservedQuantity - row.maintenanceQuantity)}`);
        }
        const updated = await tx.rentalStockBalance.updateMany({
          where: { id: row.id, tenantId: input.tenantId, workspaceId, onHandQuantity: row.onHandQuantity },
          data: { onHandQuantity: nextOnHand }
        });
        if (updated.count !== 1) throw new ConflictException("库存余额已被其他操作修改，请刷新后重试");
        const ledgerRow = await tx.rentalStockLedgerEntry.create({
          data: {
            id: randomUUID(), tenantId: input.tenantId, workspaceId, operationId,
            entryKind: change.entryKind, operationType: input.type, itemGroupId: input.itemGroupId, locationId,
            quantityDelta: change.delta, onHandBefore: row.onHandQuantity, onHandAfter: nextOnHand,
            reservedQuantity, maintenanceQuantity: row.maintenanceQuantity, reason: input.reason.trim(),
            batchNo, sourceDocumentNo,
            idempotencyKey: input.idempotencyKey, requestFingerprint, operator: input.operator
          },
          include: { itemGroup: { select: { code: true, name: true } }, location: { select: { name: true } } }
        });
        entries.push(toStockLedgerEntry(ledgerRow));
      }
      const balances = await this.stockBalanceResults(input.tenantId, input.itemGroupId, locationIds, tx);
      return { operationId, operationType: input.type, idempotent: false, entries, balances };
    }, { isolationLevel: "ReadCommitted" });
  }

  /** Current stock registration/operations only. Historical order consumption,
   * physical returns and original receipts retain their own frozen basis. */
  private async lockStockWriteAdmission(
    tx: TTransaction, tenantId: string, workspaceId: string, itemGroupId: string, locationIds: string[], consumableOnly = false
  ): Promise<RentalInventoryMode> {
    const { definition } = await lockActiveCategoryBinding(tx, tenantId, workspaceId);
    const groups = await tx.$queryRaw<Array<{ inventoryMode: string; categoryCode: string }>>(sql`
      SELECT inventoryMode, categoryCode FROM rental_item_groups
      WHERE id = ${itemGroupId} AND tenantId = ${tenantId} AND workspaceId = ${workspaceId} FOR UPDATE
    `);
    const mode = typeof groups[0]?.inventoryMode === "string" ? groups[0].inventoryMode.toLowerCase() as RentalInventoryMode : undefined;
    if (groups.length !== 1 || !mode || ![RentalInventoryMode.Quantity, RentalInventoryMode.Consumable].includes(mode)
      || readRentalCategoryCode(groups[0].categoryCode) !== definition.code || !definition.supportedInventoryModes.includes(mode)) {
      throw new ConflictException("库存型号已变化，须为当前空间及品类支持的数量型或耗材型号");
    }
    if (consumableOnly && mode !== RentalInventoryMode.Consumable) throw new BadRequestException("消耗作业只适用于一次性耗材库存");
    await readRentalFulfillmentAdmission(tx, tenantId, workspaceId, locationIds.map(locationId => ({ locationId, capability: "storage" })));
    return mode;
  }

  /**
   * 领取时消耗一次性库存。
   *
   * 耗材不能沿用“归还后释放预占”的数量库存语义：领取成功即减少在手，
   * 后续归还不能把它重新放回可用池。这里排除当前订单的预占后再检查其它
   * 订单，避免把本单已经锁住的数量重复算进库存不足判断；订单聚合与本方法
   * 必须共用同一事务，保证不能出现“订单已领取但库存未扣”或反过来的半事实。
   */
  async consumeStockForOrder(
    tenantId: string,
    orderId: string,
    lines: ConsumableStockConsumption[],
    operator: string,
    tx: TTransaction
  ): Promise<void> {
    if (!lines.length) return;
    const workspaceId = await this.contacts.resolveWorkspaceId(tx, tenantId);
    const grouped = new Map<string, ConsumableStockConsumption>();
    for (const line of lines) {
      if (!Number.isInteger(line.quantity) || line.quantity <= 0) {
        throw new BadRequestException("耗材领取数量必须是正整数");
      }
      const key = `${line.itemGroupId}:${line.locationId}`;
      const current = grouped.get(key);
      if (current) current.quantity += line.quantity;
      else grouped.set(key, { ...line });
    }

    for (const line of [...grouped.values()].sort((a, b) => `${a.locationId}:${a.itemGroupId}`.localeCompare(`${b.locationId}:${b.itemGroupId}`))) {
      const group = await tx.rentalItemGroup.findFirst({
        where: { id: line.itemGroupId, tenantId, workspaceId },
        select: { inventoryMode: true }
      });
      if (!group) throw new NotFoundException("耗材商品不存在或不属于当前经营空间");
      if (group.inventoryMode !== "CONSUMABLE") throw new ConflictException("只有一次性耗材可以在领取时消耗库存");

      const idempotencyKey = `consume:${orderId}:${line.itemGroupId}:${line.locationId}`;
      const operationId = `consume:${orderId}`;
      const requestFingerprint = createHash("sha256").update(JSON.stringify({
        operationId,
        itemGroupId: line.itemGroupId,
        locationId: line.locationId,
        quantity: line.quantity
      })).digest("hex");
      const existing = await tx.rentalStockLedgerEntry.findFirst({
        where: { tenantId, workspaceId, idempotencyKey, entryKind: "out" },
        select: { id: true, requestFingerprint: true }
      });
      if (existing) {
        if (existing.requestFingerprint !== requestFingerprint) {
          throw new ConflictException("同一耗材领取幂等键已用于另一笔消耗，请刷新后重试");
        }
        continue;
      }

      const rows = await tx.$queryRaw<Array<{
        id: string;
        onHandQuantity: number;
        maintenanceQuantity: number;
      }>>(sql`
        SELECT \`id\`, \`onHandQuantity\`, \`maintenanceQuantity\`
        FROM \`rental_stock_balances\`
        WHERE \`tenantId\` = ${tenantId}
          AND \`workspaceId\` = ${workspaceId}
          AND \`itemGroupId\` = ${line.itemGroupId}
          AND \`locationId\` = ${line.locationId}
        FOR UPDATE
      `);
      const balance = rows[0];
      if (!balance) throw new ConflictException("耗材没有库存台账，不能领取");

      const now = new Date();
      const otherReservations = await tx.rentalReservation.findMany({
        where: {
          tenantId,
          workspaceId,
          orderId: { not: orderId },
          itemGroupId: line.itemGroupId,
          locationId: line.locationId,
          status: { in: ACTIVE_RESERVATION_STATES },
          OR: [{ expiresAt: null }, { expiresAt: { gte: now } }]
        },
        select: { quantity: true, releasedQuantity: true }
      });
      const reservedByOthers = otherReservations.reduce(
        (sum, reservation) => sum + Math.max(0, reservation.quantity - reservation.releasedQuantity),
        0
      );
      const available = balance.onHandQuantity - balance.maintenanceQuantity - reservedByOthers;
      if (available < line.quantity) {
        throw new ConflictException(`耗材库存不足，当前可领取 ${Math.max(0, available)}，需要 ${line.quantity}`);
      }

      const updated = await tx.rentalStockBalance.updateMany({
        where: { id: balance.id, tenantId, workspaceId, onHandQuantity: balance.onHandQuantity },
        data: { onHandQuantity: { decrement: line.quantity } }
      });
      if (updated.count !== 1) throw new ConflictException("耗材库存已被其他操作修改，请刷新后重试");

      await tx.rentalStockLedgerEntry.create({
        data: {
          id: randomUUID(),
          tenantId,
          workspaceId,
          operationId,
          entryKind: "out",
          operationType: "consume",
          itemGroupId: line.itemGroupId,
          locationId: line.locationId,
          quantityDelta: -line.quantity,
          onHandBefore: balance.onHandQuantity,
          onHandAfter: balance.onHandQuantity - line.quantity,
          reservedQuantity: reservedByOthers,
          maintenanceQuantity: balance.maintenanceQuantity,
          reason: `订单 ${orderId} 领取消耗`,
          idempotencyKey,
          requestFingerprint,
          operator: operator || "系统"
        }
      });
    }
  }

  async findStockBalance(tenantId: string, itemGroupId: string, locationId: string) {
    return this.store.rentalStockBalance.findFirst({
      where: { tenantId, workspaceId: await this.contacts.resolveWorkspaceId(this.store, tenantId), itemGroupId, locationId },
      select: { id: true }
    });
  }

  async upsertStockBalance(balance: RentalStockBalance): Promise<void> {
    balance = structuredClone(balance);
    const data = {
      tenantId: balance.tenantId,
      itemGroupId: balance.itemGroupId,
      locationId: balance.locationId,
      onHandQuantity: balance.onHandQuantity,
      maintenanceQuantity: balance.maintenanceQuantity
    };
    await this.store.$transaction(async (tx) => {
      const workspaceId = await this.contacts.resolveWorkspaceId(tx, balance.tenantId);
      await this.lockStockWriteAdmission(tx, balance.tenantId, workspaceId, balance.itemGroupId, [balance.locationId]);
      const existing = await tx.rentalStockBalance.findUnique({
        where: { id: balance.id }, select: { tenantId: true, workspaceId: true, itemGroupId: true, locationId: true }
      });
      if (existing && (existing.tenantId !== balance.tenantId || existing.workspaceId !== workspaceId
        || existing.itemGroupId !== balance.itemGroupId || existing.locationId !== balance.locationId)) {
        throw new ConflictException("库存台账已有其他归属，拒绝用样本覆盖");
      }
      // Sample initialization only fills a missing balance; a concurrent real
      // operation or another instance may already have created the actual row.
      if (existing || await tx.rentalStockBalance.findFirst({
        where: { tenantId: balance.tenantId, workspaceId, itemGroupId: balance.itemGroupId, locationId: balance.locationId }, select: { id: true }
      })) return;
      await tx.rentalStockBalance.create({ data: { workspaceId, id: balance.id, ...data } });
    }, { isolationLevel: "ReadCommitted" });
  }

  async listStockDispositions(tenantId: string, orderId?: string, tx?: TTransaction): Promise<RentalStockDisposition[]> {
    const client = tx ?? this.store;
    const workspaceId = await this.contacts.resolveWorkspaceId(client, tenantId);
    const rows = await client.rentalStockDisposition.findMany({
      where: {
        tenantId, workspaceId, ...(orderId ? { orderId } : {}),
        ...this.stockDispositionVisibilityWhere()
      }, orderBy: { createdAt: "asc" }
    });
    return rows.map(toStockDisposition);
  }

  async upsertStockDisposition(disposition: RentalStockDisposition, tx?: TTransaction): Promise<RentalStockDisposition> {
    if (!tx) return this.store.$transaction(client => this.upsertStockDisposition(disposition, client), { isolationLevel: "ReadCommitted" });
    const client = tx;
    await this.lockOrder(disposition.tenantId, disposition.orderId, client);
    const workspaceId = await this.contacts.resolveWorkspaceId(client, disposition.tenantId);
    if (disposition.assetId) await this.lockAssetRows(client, disposition.tenantId, workspaceId, [disposition.assetId]);
    const existing = (await client.$queryRaw<Prisma.RentalStockDispositionGetPayload<{}>[]>(sql`
      SELECT * FROM rental_stock_dispositions
      WHERE workspaceId = ${workspaceId} AND dedupeKey = ${disposition.dedupeKey} FOR UPDATE`))[0];
    if (existing && (existing.tenantId !== disposition.tenantId || existing.orderId !== disposition.orderId
      || (existing.assetId ?? undefined) !== disposition.assetId || existing.itemGroupId !== disposition.itemGroupId
      || existing.locationId !== disposition.locationId || (existing.inspectionId ?? undefined) !== disposition.inspectionId
      || existing.returnBatchKey !== disposition.returnBatchKey || existing.quantity !== disposition.quantity)) {
      throw new ConflictException("库存处置幂等来源与原记录不一致");
    }
    if (existing?.status === "restored" || existing?.status === "written_off") return toStockDisposition(existing);
    const row = await client.rentalStockDisposition.upsert({
      where: { workspaceId_dedupeKey: { workspaceId, dedupeKey: disposition.dedupeKey } },
      create: {
        id: disposition.id,
        tenantId: disposition.tenantId,
        workspaceId,
        orderId: disposition.orderId,
        inspectionId: disposition.inspectionId ?? null,
        returnBatchKey: disposition.returnBatchKey,
        dedupeKey: disposition.dedupeKey,
        itemGroupId: disposition.itemGroupId,
        locationId: disposition.locationId,
        assetId: disposition.assetId ?? null,
        quantity: disposition.quantity,
        receivedAt: new Date(disposition.receivedAt),
        bufferUntil: new Date(disposition.bufferUntil),
        status: disposition.status,
        blockReason: disposition.blockReason ?? null,
        restoredQuantity: disposition.restoredQuantity,
        restoredAt: disposition.restoredAt ? new Date(disposition.restoredAt) : null,
        restoredBy: disposition.restoredBy ?? null,
        createdAt: new Date(disposition.createdAt),
        updatedAt: new Date(disposition.updatedAt)
      },
      update: {
        orderId: disposition.orderId,
        inspectionId: disposition.inspectionId ?? null,
        returnBatchKey: disposition.returnBatchKey,
        itemGroupId: disposition.itemGroupId,
        locationId: disposition.locationId,
        assetId: disposition.assetId ?? null,
        quantity: disposition.quantity,
        receivedAt: new Date(disposition.receivedAt),
        bufferUntil: new Date(disposition.bufferUntil),
        status: disposition.status,
        blockReason: disposition.blockReason ?? null,
        restoredQuantity: disposition.restoredQuantity,
        restoredAt: disposition.restoredAt ? new Date(disposition.restoredAt) : null,
        restoredBy: disposition.restoredBy ?? null
      }
    });
    return toStockDisposition(row);
  }

  async restoreStockDisposition(tenantId: string, dispositionId: string, operator: string, tx?: TTransaction): Promise<RentalStockDisposition> {
    const run = (client: TTransaction) => this.restoreStockDispositionInClient(client, tenantId, dispositionId, operator);
    return tx ? run(tx) : this.store.$transaction(run, { isolationLevel: "ReadCommitted" });
  }

  async writeOffStockDisposition(
    tenantId: string,
    dispositionId: string,
    reason: string,
    operator: string,
    tx?: TTransaction
  ): Promise<RentalStockDisposition> {
    const run = async (client: TTransaction) => {
      await lockRentalBusinessTenant(client, tenantId);
      const workspaceId = await this.contacts.resolveWorkspaceId(client, tenantId);
      const normalizedReason = reason.trim();
      if (!normalizedReason) throw new BadRequestException("核销必须填写原因");
      if (normalizedReason.length > 500) throw new BadRequestException("核销原因不能超过 500 个字符");
      const row = await client.rentalStockDisposition.findFirst({
        where: { id: dispositionId, tenantId, workspaceId, ...this.stockDispositionVisibilityWhere() }
      });
      if (!row) throw new NotFoundException("库存处置不存在或不属于当前经营空间");
      if (row.status === "written_off") {
        const fingerprint = this.stockDispositionWriteOffFingerprint(row, normalizedReason);
        const existing = await client.rentalStockLedgerEntry.findFirst({
          where: { tenantId, workspaceId, idempotencyKey: `disposition:${row.id}:maintenance-write-off`, entryKind: "single" },
          select: { requestFingerprint: true }
        });
        if (existing?.requestFingerprint === fingerprint) return toStockDisposition(row);
        throw new ConflictException("该归还处置已核销，不能再次改变核销记录");
      }
      if (row.status === "restored") throw new ConflictException("已恢复可用的归还处置不能再核销");
      if (row.status !== "blocked") throw new ConflictException("仅异常隔离中的数量库存可以核销");
      if (row.assetId) throw new ConflictException("序列化资产请在资产管理中办理报废，不能按数量库存核销");
      const remaining = row.quantity - row.restoredQuantity;
      if (remaining <= 0) throw new ConflictException("该归还处置没有可核销的剩余数量");
      const activeWorkOrders = await client.rentalWorkOrder.count({
        where: { tenantId, workspaceId, dispositionId: row.id, status: { in: ["pending", "in_progress", "pending_review"] } }
      });
      if (activeWorkOrders > 0) throw new ConflictException("关联养护工单尚未完成处理，不能核销");
      const sourceOrder = await client.rentalOrder.findFirst({ where: { id: row.orderId, tenantId, workspaceId }, select: { orderNo: true } });
      if (!sourceOrder) throw new ConflictException("归还处置关联订单不存在，无法记录库存核销流水");

      await this.applyStockDispositionWriteOff(client, tenantId, workspaceId, row, sourceOrder.orderNo, normalizedReason, operator);
      const updated = await client.rentalStockDisposition.updateMany({
        where: { id: row.id, tenantId, workspaceId, status: row.status, restoredQuantity: row.restoredQuantity },
        data: { status: "written_off" }
      });
      if (updated.count !== 1) throw new ConflictException("归还处置已被其他操作修改，请刷新后重试");
      const refreshed = await client.rentalStockDisposition.findFirst({ where: { id: row.id, tenantId, workspaceId } });
      if (!refreshed) throw new NotFoundException("库存核销后无法读取归还处置");
      return toStockDisposition(refreshed);
    };
    return tx ? run(tx) : this.store.$transaction(run, { isolationLevel: "ReadCommitted" });
  }

  private stockDispositionWriteOffFingerprint(row: {
    id: string; itemGroupId: string; locationId: string; quantity: number; restoredQuantity: number;
    orderId: string; inspectionId: string | null; returnBatchKey: string;
  }, reason: string) {
    return createHash("sha256").update(JSON.stringify({
      operationType: "maintenance_write_off", dispositionId: row.id, itemGroupId: row.itemGroupId,
      locationId: row.locationId, quantity: row.quantity - row.restoredQuantity, sourceOrderId: row.orderId,
      sourceInspectionId: row.inspectionId, batchNo: row.returnBatchKey, reason
    })).digest("hex");
  }

  private async applyStockDispositionWriteOff(
    client: TTransaction,
    tenantId: string,
    workspaceId: string,
    row: {
      id: string; itemGroupId: string; locationId: string; quantity: number; restoredQuantity: number;
      orderId: string; inspectionId: string | null; returnBatchKey: string;
    },
    orderNo: string,
    reason: string,
    operator: string
  ) {
    const quantity = row.quantity - row.restoredQuantity;
    const requestFingerprint = this.stockDispositionWriteOffFingerprint(row, reason);
    const idempotencyKey = `disposition:${row.id}:maintenance-write-off`;
    const existing = await client.rentalStockLedgerEntry.findFirst({
      where: { tenantId, workspaceId, idempotencyKey, entryKind: "single" },
      select: { requestFingerprint: true }
    });
    if (existing) {
      if (existing.requestFingerprint === requestFingerprint) return;
      throw new ConflictException("库存核销流水幂等键冲突，请核对归还处置");
    }
    const rows = await client.$queryRaw<Array<{ id: string; onHandQuantity: number; maintenanceQuantity: number }>>(sql`
      SELECT \`id\`, \`onHandQuantity\`, \`maintenanceQuantity\` FROM \`rental_stock_balances\`
      WHERE \`tenantId\` = ${tenantId} AND \`workspaceId\` = ${workspaceId}
        AND \`itemGroupId\` = ${row.itemGroupId} AND \`locationId\` = ${row.locationId}
      FOR UPDATE
    `);
    const balance = rows[0];
    if (!balance || balance.maintenanceQuantity < quantity || balance.onHandQuantity < quantity) {
      throw new ConflictException("维修隔离量或在手量不足，无法安全核销；请先核对库存台账");
    }
    const reservations = await this.activeReservations(tenantId, client);
    const reservedQuantity = reservations
      .filter((item) => item.itemGroupId === row.itemGroupId && item.locationId === row.locationId)
      .reduce((sum, item) => sum + item.quantity, 0);
    const onHandAfter = balance.onHandQuantity - quantity;
    const maintenanceAfter = balance.maintenanceQuantity - quantity;
    const updated = await client.rentalStockBalance.updateMany({
      where: { id: balance.id, tenantId, workspaceId, onHandQuantity: balance.onHandQuantity, maintenanceQuantity: balance.maintenanceQuantity },
      data: { onHandQuantity: onHandAfter, maintenanceQuantity: maintenanceAfter }
    });
    if (updated.count !== 1) throw new ConflictException("库存余额已变化，请刷新后重试");
    await client.rentalStockLedgerEntry.create({ data: {
      id: randomUUID(), tenantId, workspaceId, operationId: `maintenance_write_off_${requestFingerprint.slice(0, 24)}`,
      entryKind: "single", operationType: "maintenance_write_off", itemGroupId: row.itemGroupId, locationId: row.locationId,
      quantityDelta: -quantity, onHandBefore: balance.onHandQuantity, onHandAfter,
      maintenanceDelta: -quantity, reservedQuantity, maintenanceQuantity: maintenanceAfter,
      reason, batchNo: row.returnBatchKey, sourceDocumentNo: orderNo, sourceOrderId: row.orderId,
      sourceInspectionId: row.inspectionId, sourceDispositionId: row.id,
      idempotencyKey, requestFingerprint, operator
    } });
  }

  private async restoreStockDispositionInClient(client: TTransaction, tenantId: string, dispositionId: string, operator: string) {
    await lockRentalBusinessTenant(client, tenantId);
    const workspaceId = await this.contacts.resolveWorkspaceId(client, tenantId);
    const visible = await client.rentalStockDisposition.findFirst({
      where: { id: dispositionId, tenantId, workspaceId, ...this.stockDispositionVisibilityWhere() }
    });
    if (!visible) throw new NotFoundException("库存处置不存在或不属于当前经营空间");
    await this.lockOrder(tenantId, visible.orderId, client);
    const assets = await this.lockAssetRows(client, tenantId, workspaceId, visible.assetId ? [visible.assetId] : []);
    const row = (await client.$queryRaw<Prisma.RentalStockDispositionGetPayload<{}>[]>(sql`
      SELECT * FROM rental_stock_dispositions
      WHERE id = ${dispositionId} AND tenantId = ${tenantId} AND workspaceId = ${workspaceId} FOR UPDATE`))[0];
    if (!row || row.orderId !== visible.orderId || row.assetId !== visible.assetId
      || row.locationId !== visible.locationId || row.itemGroupId !== visible.itemGroupId) {
      throw new ConflictException("库存处置来源已变化，请重新读取后处理");
    }
    if (row.status === "written_off") throw new ConflictException("已核销的归还处置不能恢复可用");
    if (row.status === "blocked") throw new ConflictException("该处置仍有异常阻断，须先完成关联工单验收");
    if (new Date() < row.bufferUntil) throw new ConflictException("归还后周转缓冲尚未结束，暂不能恢复可租");
    const remaining = row.quantity - row.restoredQuantity;
    if (remaining <= 0) throw new ConflictException("该处置已经恢复，不能重复恢复");
    const activeWorkOrders = await client.$queryRaw<Array<{ id: string }>>(sql`
      SELECT id FROM rental_work_orders FORCE INDEX (rental_work_orders_disp_type_key)
      WHERE tenantId = ${tenantId} AND workspaceId = ${workspaceId}
        AND dispositionId = ${row.id} AND status IN ('pending', 'in_progress', 'pending_review') FOR UPDATE`);
    if (activeWorkOrders.length > 0) throw new ConflictException("关联养护工单尚未完成验收，不能恢复可用");
    if (!row.assetId) {
      const sourceOrder = await client.rentalOrder.findFirst({ where: { id: row.orderId, tenantId, workspaceId }, select: { orderNo: true } });
      if (!sourceOrder) throw new ConflictException("归还处置关联订单不存在，无法记录维修恢复流水");
      await this.applyStockMaintenanceDelta(client, tenantId, workspaceId, {
        itemGroupId: row.itemGroupId,
        locationId: row.locationId,
        quantity: remaining,
        idempotencyKey: `disposition:${row.id}:maintenance-release`,
        sourceOrderId: row.orderId,
        sourceOrderNo: sourceOrder.orderNo,
        sourceInspectionId: row.inspectionId ?? undefined,
        sourceDispositionId: row.id,
        batchNo: row.returnBatchKey,
        reason: `归还处置 ${row.id} 完成养护，恢复可租数量`,
        operator
      }, -remaining, "maintenance_release");
    }
    const assetBefore = row.assetId ? assets.get(row.assetId) : undefined;
    const restoredAt = new Date();
    let remainingBlocks: Array<{ id: string }> = [];
    if (row.assetId) {
      // Current reads after the asset mutex: an earlier RR snapshot must not
      // hide another hold committed while this restoration waited for the asset.
      const [blocks, independentWork] = await Promise.all([
        client.$queryRaw<Array<{ id: string }>>(sql`SELECT id FROM rental_stock_dispositions
          FORCE INDEX (rental_stock_dispositions_asset_status_idx)
          WHERE tenantId = ${tenantId} AND workspaceId = ${workspaceId} AND assetId = ${row.assetId}
            AND id <> ${row.id} AND status IN ('buffered', 'blocked') FOR UPDATE`),
        client.$queryRaw<Array<{ id: string }>>(sql`SELECT id FROM rental_work_orders
          FORCE INDEX (rental_work_orders_asset_status_idx)
          WHERE tenantId = ${tenantId} AND workspaceId = ${workspaceId} AND assetId = ${row.assetId}
            AND status IN ('pending', 'in_progress', 'pending_review') FOR UPDATE`)
      ]);
      const controls = await readAssetControls(client, tenantId, workspaceId, [row.assetId]);
      if (independentWork.some(work => !controls.some(control => control.workOrderId === work.id)))
        throw new ConflictException("该资产仍有独立养护工单，不能结束最后恢复入口");
      remainingBlocks = blocks;
    }
    const updatedCount = await client.rentalStockDisposition.updateMany({
      where: { id: row.id, tenantId, workspaceId, restoredQuantity: { lt: row.quantity }, status: "buffered" },
      data: { status: "restored", restoredQuantity: row.quantity, restoredAt, restoredBy: operator }
    });
    if (updatedCount.count === 0) throw new ConflictException("库存处置已被其他操作恢复，请刷新后重试");
    if (row.assetId && remainingBlocks.length === 0) {
      const latestStatus = (await client.$queryRaw<Array<{ source: string; sourceId: string | null; toStatus: string }>>(sql`
        SELECT source, sourceId, toStatus FROM rental_asset_status_history WHERE tenantId = ${tenantId}
          AND workspaceId = ${workspaceId} AND assetId = ${row.assetId}
        ORDER BY createdAt DESC, id DESC LIMIT 1 FOR UPDATE`))[0];
      // The final disposition may belong to a later order. The unchanged
      // maintenance source must still identify an already-restored disposition
      // of this asset; never adopt a manual hold or an unrelated order's history.
      const sourceClosed = latestStatus?.source === "order" && latestStatus.sourceId && latestStatus.sourceId !== row.orderId
        ? (await client.$queryRaw<Array<{ id: string }>>(sql`SELECT id FROM rental_stock_dispositions
          FORCE INDEX (rental_stock_dispositions_asset_status_idx)
          WHERE tenantId = ${tenantId} AND workspaceId = ${workspaceId} AND assetId = ${row.assetId}
            AND orderId = ${latestStatus.sourceId} AND status = 'restored' LIMIT 1 FOR UPDATE`)).length > 0
        : latestStatus?.sourceId === row.orderId;
      const ownHold = assetBefore?.status === "MAINTENANCE" && latestStatus?.source === "order"
        && sourceClosed && assetStateFromSql(latestStatus.toStatus) === "MAINTENANCE";
      const updatedAsset = ownHold ? await client.rentalAsset.updateMany({
        where: { id: row.assetId, tenantId, workspaceId, status: "MAINTENANCE" }, data: { status: "AVAILABLE" }
      }) : { count: 0 };
      if (updatedAsset.count === 1 && assetBefore && assetBefore.status !== "AVAILABLE") {
        await appendAssetStatusHistory(client, {
          tenantId,
          workspaceId,
          assetId: row.assetId,
          assetNo: assetBefore.assetNo,
          fromStatus: assetBefore.status,
          toStatus: RentalAssetStatus.Available,
          source: "disposition",
          sourceId: row.id,
          reason: "归还处置与养护工单已完成，恢复可用",
          operator
        });
      }
    }
    // 返回锁内当前事实及本次提交值，不再次普通读到恢复前的RR快照。
    return toStockDisposition({ ...row, status: "restored", restoredQuantity: row.quantity, restoredAt, restoredBy: operator, updatedAt: restoredAt });
  }

  async listWorkOrders(tenantId: string, status?: RentalWorkOrderStatus, tx?: TTransaction): Promise<RentalWorkOrder[]> {
    const client = tx ?? this.store;
    const identity = structuredClone(this.contacts.getRequestIdentity()), locations = structuredClone(this.contacts.getRequestLocationIds());
    const workspaceId = await this.contacts.resolveWorkspaceId(client, tenantId);
    const rows = await client.rentalWorkOrder.findMany({
      where: { tenantId, workspaceId, ...(status ? { status } : {}), ...this.workOrderVisibilityWhere() },
      orderBy: { createdAt: "desc" }
    });
    const result = rows.map(toWorkOrder), sources = await readWorkOrderControlSources(client, tenantId, workspaceId, result);
    if (!isDeepStrictEqual(identity, this.contacts.getRequestIdentity()) || !isDeepStrictEqual(locations, this.contacts.getRequestLocationIds())
      || await this.contacts.resolveWorkspaceId(client, tenantId) !== workspaceId) throw new ForbiddenException("工单读取身份或范围已变化");
    return result.map(work => sources.has(work.id) ? { ...work, assetControl: sources.get(work.id) } : work);
  }

  private workOrderVisibilityWhere(): Prisma.RentalWorkOrderWhereInput {
    const userId = this.contacts.getRequestUserId();
    return { ...this.staffLocationWhere(),
      ...(this.contacts.getRequestDataScope() === "own" ? { OR: userId ? [{ createdBy: userId }, { assigneeId: userId }] : [{ id: "__no_current_user__" }] } : {}) };
  }

  private staffLocationWhere() {
    const ids = this.contacts.getRequestLocationIds();
    return ids === undefined ? {} : { locationId: { in: ids.length ? ids : ["__no_authorized_location__"] } };
  }

  private stockDispositionVisibilityWhere(): Prisma.RentalStockDispositionWhereInput {
    const clauses: Prisma.RentalStockDispositionWhereInput[] = [];
    const locationIds = this.contacts.getRequestLocationIds();
    if (locationIds !== undefined) {
      clauses.push({ locationId: { in: locationIds.length ? locationIds : ["__no_authorized_location__"] } });
    }
    if (this.contacts.getRequestDataScope() === "own") {
      const userId = this.contacts.getRequestUserId();
      clauses.push({ order: { is: { OR: userId ? [
        { createdBy: userId },
        { workOrders: { some: { OR: [{ createdBy: userId }, { assigneeId: userId }] } } }
      ] : [{ id: "__no_current_user__" }] } } });
    }
    return clauses.length ? { AND: clauses } : {};
  }

  async listWorkOrderAssignees(tenantId: string, locationId?: string, tx?: TTransaction): Promise<RentalWorkOrderAssignee[]> {
    const client = tx ?? this.store;
    const workspaceId = await this.contacts.resolveWorkspaceId(client, tenantId);
    const ownScope = this.contacts.getRequestDataScope() === "own";
    const userId = this.contacts.getRequestUserId();
    const rows = await client.workspaceMember.findMany({
      where: {
        tenantId,
        workspaceId,
        isActive: true,
        user: { isActive: true, isSaasAdmin: false, ...(ownScope ? { id: userId ?? "__no_current_user__" } : {}) }
      },
      include: {
        role: { select: { isActive: true, fixedAllPermissions: true, dataScope: true } },
        user: { select: {
          id: true,
          account: true,
          displayName: true,
          organizationId: true,
          isPlatformAdmin: true,
          role: { select: { isActive: true, fixedAllPermissions: true, dataScope: true } },
          roleAssignments: { select: { role: { select: { isActive: true, fixedAllPermissions: true, dataScope: true } } } }
        } }
      },
      orderBy: { createdAt: "asc" }
    });
    const scopedRows = rows.flatMap((row) => {
      const dataScope = resolveWorkspaceMemberDataScope({
        isPlatformAdmin: row.user.isPlatformAdmin,
        memberDataScope: row.dataScope,
        memberRoleId: row.roleId,
        memberRole: row.role,
        userRole: row.user.role,
        userRoleAssignments: row.user.roleAssignments.map((assignment) => assignment.role)
      });
      return dataScope ? [{ row, dataScope }] : [];
    });

    const organizationIds = new Set<string>();
    let organizations: Array<{ id: string; parentId: string | null; status: string }> = [];
    if (scopedRows.some((item) => item.dataScope === "organization")) {
      organizations = await client.organizationUnit.findMany({
        where: { tenantId },
        select: { id: true, parentId: true, status: true }
      });
      for (const { row, dataScope } of scopedRows) {
        if (dataScope !== "organization" || !row.user.organizationId) continue;
        for (const id of this.contacts.enabledOrganizationSubtreeIds(organizations, row.user.organizationId)) organizationIds.add(id);
      }
    }
    const locationsByOrganization = new Map<string, string[]>();
    if (organizationIds.size) {
      const locations = await client.rentalFulfillmentLocation.findMany({
        where: { tenantId, workspaceId, organizationId: { in: [...organizationIds] } },
        select: { id: true, organizationId: true }
      });
      for (const location of locations) {
        if (!location.organizationId) continue;
        const ids = locationsByOrganization.get(location.organizationId) ?? [];
        ids.push(location.id);
        locationsByOrganization.set(location.organizationId, ids);
      }
    }

    if (locationId) {
      const location = await client.rentalFulfillmentLocation.findFirst({
        where: { tenantId, workspaceId, id: locationId },
        select: { id: true }
      });
      if (!location) return [];
    }
    const callerLocationIds = this.contacts.getRequestLocationIds();
    return scopedRows.flatMap(({ row, dataScope }) => {
      const organizationLocationIds = dataScope === "organization" && row.user.organizationId
        ? this.contacts.enabledOrganizationSubtreeIds(
            organizations,
            row.user.organizationId
          ).flatMap((id) => locationsByOrganization.get(id) ?? [])
        : [];
      const locationIds = resolveAssigneeLocationIds(
        dataScope,
        row.locationScope,
        organizationLocationIds
      );
      const eligible = locationId
        ? assigneeCanAccessLocation(locationIds, locationId)
        : callerLocationIds === undefined
          ? locationIds === undefined || locationIds.length > 0
          : assigneeScopesOverlap(locationIds, callerLocationIds);
      return eligible ? [{ id: row.user.id, account: row.user.account, displayName: row.user.displayName }] : [];
    });
  }

  async listWorkOrderHistory(tenantId: string, workOrderId: string, tx?: TTransaction): Promise<RentalWorkOrderHistoryEntry[]> {
    const client = tx ?? this.store;
    const workspaceId = await this.contacts.resolveWorkspaceId(client, tenantId);
    const rows = await client.operationLog.findMany({
      // 先限定原工单再截取最近记录，其他工单的活动不能挤掉本工单履历。
      where: { tenantId, workspaceId, action: { startsWith: "rental.work_order." },
        detail: { path: "$.workOrderId", equals: workOrderId } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 200
    });
    return rows
      .filter((row) => String((row.detail as { workOrderId?: unknown })?.workOrderId ?? "") === workOrderId)
      .map((row) => {
        const detail = row.detail as { operator?: unknown; reason?: unknown };
        return {
          id: row.id,
          action: row.action,
          operator: String(detail.operator ?? "系统"),
          detail: String(detail.reason ?? ""),
          createdAt: iso(row.createdAt)
        };
      });
  }

  async upsertWorkOrder(workOrder: RentalWorkOrder, tx?: TTransaction, controlId?: string): Promise<RentalWorkOrder> {
    if (controlId && !tx) throw new ConflictException("管控工单必须沿创建管控的同一事务提交");
    if (!tx) return this.store.$transaction(client => this.upsertWorkOrder(workOrder, client), { isolationLevel: "ReadCommitted" });
    const client = tx;
    // 独立养护工单没有关联订单，仍须在资产/处置锁之前取得同一父门禁。
    // 有订单时保留原 lockOrder 内的父锁及订单→资产→处置顺序。
    if (!workOrder.orderId) await lockRentalBusinessTenant(client, workOrder.tenantId);
    if (workOrder.orderId) await this.lockOrder(workOrder.tenantId, workOrder.orderId, client);
    const workspaceId = await this.contacts.resolveWorkspaceId(client, workOrder.tenantId);
    const control = controlId ? (await readAssetControls(client, workOrder.tenantId, workspaceId, workOrder.assetId ? [workOrder.assetId] : [])).find(row => row.id === controlId) : undefined;
    if (controlId && (!control || control.workOrderId !== workOrder.id || control.assetId !== workOrder.assetId
      || control.itemGroupId !== workOrder.itemGroupId || control.locationId !== workOrder.locationId || control.status !== "active"
      || !control.policy.requiresWorkOrder || control.policy.workOrderType !== workOrder.type || workOrder.orderId || workOrder.dispositionId
      || workOrder.status !== "pending" || control.createdBy !== workOrder.createdBy)) throw new ConflictException("管控原工单关联无效");
    if (!workOrder.orderId && !workOrder.dispositionId) {
      // 普通独立养护与新订单共用空间→型号资产锁，避免容量检查与新预占交错。
      const scope = await client.$queryRaw<Array<{ id: string }>>(sql`SELECT id FROM business_workspaces
        WHERE tenantId = ${workOrder.tenantId} AND id = ${workspaceId} FOR UPDATE`);
      if (!scope.length) throw new ConflictException("经营空间已变化");
      await this.lockInventoryTargets(workOrder.tenantId, workOrder.locationId,
        [{ itemGroupId: workOrder.itemGroupId, inventoryMode: RentalInventoryMode.Serialized }], client);
    }
    const assets = await this.lockAssetRows(client, workOrder.tenantId, workspaceId, workOrder.assetId ? [workOrder.assetId] : []);
    if (!workOrder.orderId && !workOrder.dispositionId && !control) {
      if (!workOrder.assetId || workOrder.quantity !== 1 || workOrder.status !== "pending"
        || workOrder.workspaceId !== workspaceId || workOrder.createdBy !== this.contacts.getRequestUserId()) {
        throw new ConflictException("独立养护的资产、状态或当前账号来源不一致");
      }
      const current = await client.rentalAsset.findFirst({ where: {
        tenantId: workOrder.tenantId, workspaceId,
        AND: [{ id: workOrder.assetId }, await this.assetVisibilityWhere(client, workOrder.tenantId, workspaceId, workOrder.assetId)]
      } });
      if (!current || current.itemGroupId !== workOrder.itemGroupId || current.locationId !== workOrder.locationId) {
        throw new ConflictException("独立养护的资产或地点范围已变化，请重新读取");
      }
      if (!["AVAILABLE", "MAINTENANCE"].includes(current.status)) throw new ConflictException("当前资产状态不能发起普通独立养护，请先处理原占用或限制");
      const allocations = await client.rentalAllocation.findMany({ where: {
        assetId: current.id, status: { in: IN_USE_ALLOCATION_STATES }, order: { tenantId: workOrder.tenantId, workspaceId }
      }, select: { id: true } });
      if (allocations.length) throw new ConflictException("资产已有有效分配，须先经原订单流程处理；普通养护不能覆盖在途订单");
      if (current.status === "AVAILABLE") {
        const [inventory, reservations] = await Promise.all([
          client.rentalAsset.findMany({ where: { tenantId: workOrder.tenantId, workspaceId,
            itemGroupId: current.itemGroupId, locationId: current.locationId,
            status: { notIn: ["MAINTENANCE", "DISABLED"] } }, select: { id: true } }),
          this.activeReservations(workOrder.tenantId, client)
        ]);
        const reserved = peakReservedQuantity(reservations.filter(row => row.itemGroupId === current.itemGroupId
          && row.locationId === current.locationId), new Date().toISOString(), "9999-12-30T00:00:00.000Z");
        if (reserved > inventory.length - 1) throw new ConflictException("独立养护将影响既有预约容量，须先处理订单冲突");
      }
      const assignee = workOrder.assigneeId
        ? (await this.listWorkOrderAssignees(workOrder.tenantId, current.locationId, client)).find(row => row.id === workOrder.assigneeId)
        : undefined;
      if (workOrder.assigneeId && !assignee) throw new ConflictException("处理人范围已变化，请重新选择");
      workOrder = { ...workOrder, assigneeName: assignee?.displayName };
    }
    if (workOrder.dispositionId) {
      const disposition = (await client.$queryRaw<Array<{ orderId: string; assetId: string | null; itemGroupId: string; locationId: string; status: string }>>(sql`
        SELECT orderId, assetId, itemGroupId, locationId, status FROM rental_stock_dispositions
        WHERE id = ${workOrder.dispositionId} AND tenantId = ${workOrder.tenantId} AND workspaceId = ${workspaceId} FOR UPDATE`))[0];
      if (!disposition || disposition.orderId !== workOrder.orderId || (disposition.assetId ?? undefined) !== workOrder.assetId
        || disposition.itemGroupId !== workOrder.itemGroupId || disposition.locationId !== workOrder.locationId) {
        throw new ConflictException("养护工单来源与原库存处置不一致");
      }
      if (!["blocked", "buffered"].includes(disposition.status)) throw new ConflictException("已结束的库存处置不能再建养护工单");
    }
    const existing = workOrder.dispositionId
      ? (await client.$queryRaw<Prisma.RentalWorkOrderGetPayload<{}>[]>(sql`
          SELECT * FROM rental_work_orders WHERE workspaceId = ${workspaceId}
            AND dispositionId = ${workOrder.dispositionId} AND type = ${workOrder.type} FOR UPDATE`))[0]
      : undefined;
    if (existing && (existing.tenantId !== workOrder.tenantId || existing.orderId !== (workOrder.orderId ?? null)
      || existing.assetId !== (workOrder.assetId ?? null) || existing.itemGroupId !== workOrder.itemGroupId
      || existing.locationId !== workOrder.locationId || existing.inspectionId !== (workOrder.inspectionId ?? null)
      || existing.quantity !== workOrder.quantity)) throw new ConflictException("养护工单幂等来源与原记录不一致");
    if (existing) return toWorkOrder(existing);
    const row = await client.rentalWorkOrder.create({
      data: {
        id: workOrder.id,
        tenantId: workOrder.tenantId,
        workspaceId,
        workNo: workOrder.workNo,
        type: workOrder.type,
        status: workOrder.status,
        dispositionId: workOrder.dispositionId ?? null,
        orderId: workOrder.orderId ?? null,
        inspectionId: workOrder.inspectionId ?? null,
        itemGroupId: workOrder.itemGroupId,
        locationId: workOrder.locationId,
        assetId: workOrder.assetId ?? null,
        quantity: workOrder.quantity,
        assigneeId: workOrder.assigneeId ?? null,
        assigneeName: workOrder.assigneeName ?? null,
        reason: workOrder.reason,
        result: workOrder.result ?? null,
        attachments: workOrder.attachments as unknown as Prisma.InputJsonValue,
        startedAt: workOrder.startedAt ? new Date(workOrder.startedAt) : null,
        submittedAt: workOrder.submittedAt ? new Date(workOrder.submittedAt) : null,
        reviewedAt: workOrder.reviewedAt ? new Date(workOrder.reviewedAt) : null,
        reviewedBy: workOrder.reviewedBy ?? null,
        reviewReason: workOrder.reviewReason ?? null,
        createdBy: workOrder.createdBy,
        createdAt: new Date(workOrder.createdAt),
        updatedAt: new Date(workOrder.updatedAt)
      }
    });
    const asset = workOrder.assetId ? assets.get(workOrder.assetId) : undefined;
    if (!control && asset && !["DISABLED", "MAINTENANCE", "INSPECTION"].includes(asset.status)
      && ["pending", "in_progress", "pending_review"].includes(workOrder.status)) {
      const updated = await client.rentalAsset.updateMany({ where: { id: asset.id, tenantId: workOrder.tenantId,
        workspaceId, status: asset.status }, data: { status: "MAINTENANCE" } });
      if (updated.count !== 1) throw new ConflictException("养护资产状态已变化，不能提交失去可租限制的工单");
      await appendAssetStatusHistory(client, { tenantId: workOrder.tenantId, workspaceId, assetId: asset.id,
        assetNo: asset.assetNo, fromStatus: asset.status, toStatus: RentalAssetStatus.Maintenance,
        source: workOrder.orderId ? "order" : "manual", sourceId: workOrder.orderId ?? workOrder.id,
        reason: workOrder.reason, operator: workOrder.createdBy });
    }
    if (!control && asset?.status === "MAINTENANCE" && !workOrder.orderId && !workOrder.dispositionId
      && await this.independentWorkOrderOwnsAssetHold(client, workOrder.tenantId, workspaceId, asset.id)) {
      // 后续独立养护可接手同一工单来源的隔离；不能接管资料维护或归还处置施加的限制。
      await appendAssetStatusHistory(client, { tenantId: workOrder.tenantId, workspaceId, assetId: asset.id,
        assetNo: asset.assetNo, fromStatus: asset.status, toStatus: RentalAssetStatus.Maintenance,
        source: "manual", sourceId: workOrder.id, reason: workOrder.reason,
        operator: workOrder.createdBy, recordUnchanged: true });
    }
    if (!workOrder.orderId && !workOrder.dispositionId) await client.operationLog.create({ data: {
      tenantId: workOrder.tenantId, workspaceId, action: "rental.work_order.create",
      detail: { workOrderId: row.id, workNo: row.workNo, assetId: row.assetId,
        operator: workOrder.createdBy, reason: workOrder.reason, source: "manual_asset" } as Prisma.InputJsonValue
    } });
    return toWorkOrder(row);
  }

  private async independentWorkOrderOwnsAssetHold(client: TTransaction, tenantId: string, workspaceId: string, assetId: string,
    completedOnly = false): Promise<boolean> {
    const history = await client.$queryRaw<Array<{ source: string; sourceId: string | null; toStatus: string; createdAt: Date }>>(sql`
      SELECT source, sourceId, toStatus, createdAt FROM rental_asset_status_history
      WHERE tenantId = ${tenantId} AND workspaceId = ${workspaceId} AND assetId = ${assetId}
      ORDER BY createdAt DESC, id DESC LIMIT 2 FOR UPDATE`);
    // UUID 不表示事件先后；同毫秒存在两条记录时不能猜测哪个限制最后生效。
    if (history.length > 1 && history[0].createdAt.getTime() === history[1].createdAt.getTime()) return false;
    const latest = history[0];
    if (latest?.source !== "manual" || !latest.sourceId || assetStateFromSql(latest.toStatus) !== "MAINTENANCE") return false;
    return Boolean(await client.rentalWorkOrder.findFirst({ where: {
      id: latest.sourceId, tenantId, workspaceId, assetId, orderId: null, dispositionId: null,
      ...(completedOnly ? { status: "completed" } : {})
    }, select: { id: true } }));
  }

  private async restoreIndependentWorkOrderAsset(client: TTransaction, row: Prisma.RentalWorkOrderGetPayload<{}>, operator: string) {
    if (!row.assetId || row.orderId || row.dispositionId) return;
    const { tenantId, workspaceId, assetId } = row;
    // 管控工单只提供验收事实，释放由原管控动作单独提交，不能接管其他养护的状态限制。
    const controls = await readAssetControls(client, tenantId, workspaceId, [assetId]);
    if (controls.some(control => control.workOrderId === row.id)) return;
    const asset = (await this.lockAssetRows(client, tenantId, workspaceId, [assetId])).get(assetId)!;
    if (asset.status !== "MAINTENANCE") return;
    const [work, dispositions, allocations] = await Promise.all([
      client.$queryRaw<Array<{ id: string }>>(sql`SELECT id FROM rental_work_orders
        FORCE INDEX (rental_work_orders_asset_status_idx)
        WHERE tenantId = ${tenantId} AND workspaceId = ${workspaceId} AND assetId = ${assetId}
          AND status IN ('pending', 'in_progress', 'pending_review') FOR UPDATE`),
      client.$queryRaw<Array<{ id: string }>>(sql`SELECT id FROM rental_stock_dispositions
        FORCE INDEX (rental_stock_dispositions_asset_status_idx)
        WHERE tenantId = ${tenantId} AND workspaceId = ${workspaceId} AND assetId = ${assetId}
          AND status IN ('blocked', 'buffered') FOR UPDATE`),
      client.rentalAllocation.findMany({ where: { assetId, status: { in: IN_USE_ALLOCATION_STATES },
        order: { tenantId, workspaceId } }, select: { id: true } })
    ]);
    // 管控工单的阻租独立于资产状态；不能使已验收的旧养护隔离永远无法解除。
    if (work.some(work => !controls.some(control => control.workOrderId === work.id)) || dispositions.length || allocations.length
      || !await this.independentWorkOrderOwnsAssetHold(client, tenantId, workspaceId, assetId, true)) return;
    const changed = await client.rentalAsset.updateMany({ where: { id: assetId, tenantId, workspaceId, status: "MAINTENANCE" }, data: { status: "AVAILABLE" } });
    if (changed.count !== 1) throw new ConflictException("独立养护验收时资产状态已变化");
    await appendAssetStatusHistory(client, { tenantId, workspaceId, assetId, assetNo: asset.assetNo,
      fromStatus: asset.status, toStatus: RentalAssetStatus.Available, source: "manual", sourceId: row.id,
      reason: "独立养护验收完成，原工单隔离已解除", operator });
  }

  async assignWorkOrder(tenantId: string, workOrderId: string, assigneeId?: string, assigneeName?: string, tx?: TTransaction): Promise<RentalWorkOrder> {
    if (!tx) return this.store.$transaction(client => this.assignWorkOrder(tenantId, workOrderId, assigneeId, assigneeName, client), { isolationLevel: "ReadCommitted" });
    const client = tx;
    await lockRentalBusinessTenant(client, tenantId);
    const workspaceId = await this.contacts.resolveWorkspaceId(client, tenantId);
    const row = await client.rentalWorkOrder.findFirst({ where: { id: workOrderId, tenantId, workspaceId, ...this.workOrderVisibilityWhere() } });
    if (!row) throw new NotFoundException("养护工单不存在或不属于当前经营空间");
    if (!["pending", "in_progress"].includes(row.status)) throw new ConflictException("当前工单状态不能派工");
    const assignee = assigneeId ? (await this.listWorkOrderAssignees(tenantId, row.locationId, client)).find(item => item.id === assigneeId) : undefined;
    if (assigneeId && !assignee) throw new ConflictException("处理人范围已变化，请重新选择");
    const updated = await client.rentalWorkOrder.updateMany({
      where: { id: row.id, tenantId, workspaceId, status: row.status, updatedAt: row.updatedAt },
      data: { assigneeId: assigneeId ?? null, assigneeName: assignee?.displayName ?? null }
    });
    if (updated.count !== 1) throw new ConflictException("养护工单已被其他人修改，请刷新后重试");
    const refreshed = await client.rentalWorkOrder.findFirst({ where: { id: row.id, tenantId, workspaceId } });
    if (!refreshed) throw new NotFoundException("养护工单更新后无法读取");
    return toWorkOrder(refreshed);
  }

  async transitionWorkOrder(
    tenantId: string,
    workOrderId: string,
    action: "start" | "submit" | "review" | "cancel",
    operator: string,
    input: { result?: string; attachments?: string[]; decision?: "approved" | "rejected"; reason?: string } = {},
    tx?: TTransaction
  ): Promise<RentalWorkOrder> {
    const run = async (client: TTransaction) => {
      await lockRentalBusinessTenant(client, tenantId);
      const workspaceId = await this.contacts.resolveWorkspaceId(client, tenantId);
      const visible = await client.rentalWorkOrder.findFirst({ where: { id: workOrderId, tenantId, workspaceId, ...this.workOrderVisibilityWhere() } });
      if (!visible) throw new NotFoundException("养护工单不存在或不属于当前经营空间");
      if (visible.orderId) await this.lockOrder(tenantId, visible.orderId, client);
      await this.lockAssetRows(client, tenantId, workspaceId, visible.assetId ? [visible.assetId] : []);
      if (visible.dispositionId) {
        const disposition = (await client.$queryRaw<Array<{ id: string; status: string }>>(sql`
          SELECT id, status FROM rental_stock_dispositions
          WHERE id = ${visible.dispositionId} AND tenantId = ${tenantId} AND workspaceId = ${workspaceId} FOR UPDATE`))[0];
        if (!disposition || !["blocked", "buffered"].includes(disposition.status)) {
          throw new ConflictException("原库存处置已结束或不可处理，不能继续推进工单");
        }
      }
      const row = (await client.$queryRaw<Prisma.RentalWorkOrderGetPayload<{}>[]>(sql`
        SELECT * FROM rental_work_orders
        WHERE id = ${workOrderId} AND tenantId = ${tenantId} AND workspaceId = ${workspaceId} FOR UPDATE`))[0];
      if (!row || row.orderId !== visible.orderId || row.dispositionId !== visible.dispositionId || row.assetId !== visible.assetId) {
        throw new ConflictException("养护工单来源已变化，请重新读取后处理");
      }
      const now = new Date();
      const linkedControls = row.assetId ? await readAssetControls(client, tenantId, workspaceId, [row.assetId], true) : [];
      if (action === "start" && linkedControls.some(control => control.workOrderId === row.id && Date.parse(control.startAt) > now.getTime()))
        throw new ConflictException("未来管控尚未开始，不能提前进入处理并影响原车辆履约");
      let from = row.status;
      let to: string;
      const data: Record<string, unknown> = {};
      if (action === "start") {
        if (row.status !== "pending") throw new ConflictException("只有待处理工单可以开始");
        to = "in_progress";
        data.startedAt = now;
      } else if (action === "submit") {
        if (row.status !== "in_progress") throw new ConflictException("只有处理中工单可以提交验收");
        if (!input.result?.trim()) throw new ConflictException("提交验收必须填写处理结果");
        to = "pending_review";
        data.result = input.result.trim();
        data.attachments = (input.attachments ?? []) as unknown as Prisma.InputJsonValue;
        data.submittedAt = now;
      } else if (action === "review") {
        if (row.status !== "pending_review") throw new ConflictException("只有待验收工单可以审核");
        if (!input.decision || !input.reason?.trim()) throw new ConflictException("工单审核必须提供结论和原因");
        to = input.decision === "approved" ? "completed" : "in_progress";
        data.reviewedAt = now;
        data.reviewedBy = operator;
        data.reviewReason = input.reason.trim();
        if (input.decision === "approved" && row.dispositionId) {
          await client.rentalStockDisposition.updateMany({
            where: { id: row.dispositionId, tenantId, workspaceId, status: "blocked" },
            data: { status: "buffered", blockReason: null }
          });
        } else if (input.decision === "rejected" && row.dispositionId) {
          await client.rentalStockDisposition.updateMany({
            where: { id: row.dispositionId, tenantId, workspaceId },
            data: { status: "blocked", blockReason: input.reason.trim() }
          });
        }
      } else {
        if (!["pending", "in_progress", "pending_review"].includes(row.status)) throw new ConflictException("当前工单状态不能取消");
        if (!input.reason?.trim()) throw new ConflictException("取消工单必须填写原因");
        if (linkedControls.some(control => control.workOrderId === row.id && control.policy.releaseRequiresAcceptance))
          throw new ConflictException("此工单承担管控原验收；未来管控从原取消入口处理，已生效管控须完成验收后解除");
        to = "cancelled";
        data.reviewedAt = now;
        data.reviewedBy = operator;
        data.reviewReason = input.reason.trim();
        if (row.dispositionId) {
          await client.rentalStockDisposition.updateMany({
            where: { id: row.dispositionId, tenantId, workspaceId },
            data: { status: "blocked", blockReason: `工单已取消：${input.reason.trim()}` }
          });
        }
      }
      const updatedCount = await client.rentalWorkOrder.updateMany({ where: { id: row.id, tenantId, workspaceId, status: from }, data: { ...data, status: to } });
      if (updatedCount.count === 0) throw new ConflictException("工单已被其他人推进，请刷新后重试");
      if (action === "review" && to === "completed") await this.restoreIndependentWorkOrderAsset(client, row, operator);
      await client.operationLog.create({
        data: {
          tenantId,
          workspaceId,
          action: `rental.work_order.${action}`,
          detail: { workOrderId: row.id, workNo: row.workNo, from, to, operator, reason: input.reason ?? input.result ?? null } as Prisma.InputJsonValue
        }
      });
      return toWorkOrder({ ...row, ...data, status: to, updatedAt: now });
    };
    return tx ? run(tx) : this.store.$transaction(run, { isolationLevel: "ReadCommitted" });
  }

  /* ---------- 检查记录 ---------- */
  private toInspectionRecord(row: Prisma.RentalInspectionRecordGetPayload<{}>): RentalInspectionRecord {
    const results = structuredClone((row.results ?? {}) as Record<string, unknown>);
    const meta = results.__r1InspectionMeta as
      | Pick<RentalInspectionRecord, "exchangeId" | "pickupItems" | "customerConfirmedAt" | "baselineInspectionId" | "comparisons" | "usageReadings" | "usageCorrections" | "returnedItems">
      | undefined;
    delete results.__r1InspectionMeta;
    return {
      id: row.id,
      tenantId: row.tenantId,
      orderId: row.orderId,
      stage: row.stage as "pickup" | "return",
      templateId: row.templateId,
      templateCode: row.templateCode,
      templateVersion: row.templateVersion,
      exchangeId: meta?.exchangeId,
      pickupItems: meta?.pickupItems,
      customerConfirmedAt: meta?.customerConfirmedAt,
      results,
      baselineInspectionId: meta?.baselineInspectionId,
      comparisons: meta?.comparisons,
      usageReadings: meta?.usageReadings,
      usageCorrections: meta?.usageCorrections,
      returnedItems: meta?.returnedItems,
      exceptions: (row.exceptions ?? []) as RentalInspectionRecord["exceptions"],
      attachments: (row.attachments ?? []) as string[],
      operator: row.operator,
      createdAt: iso(row.createdAt)
    };
  }

  async listInspections(tenantId: string, orderId: string, tx?: TTransaction): Promise<RentalInspectionRecord[]> {
    const client = tx ?? this.store;
    const workspaceId = await this.contacts.resolveWorkspaceId(client, tenantId);
    const rows = await client.rentalInspectionRecord.findMany({
      where: { tenantId, workspaceId, orderId },
      orderBy: { createdAt: "desc" }
    });
    return rows.map((row) => this.toInspectionRecord(row));
  }

  async listInspectionsPage(tenantId: string, orderId: string, value: RentalInspectionPageQuery, tx?: TTransaction): Promise<RentalInspectionPage> {
    const query = parseRentalInspectionPageQuery(value), client = tx ?? this.store;
    const workspaceId = await this.contacts.resolveWorkspaceId(client, tenantId);
    const where = { tenantId, workspaceId, orderId };
    if (query.cursor) {
      const cursor = await client.rentalInspectionRecord.findFirst({ where: { ...where, id: query.cursor }, select: { id: true } });
      if (!cursor || cursor.id !== query.cursor) throw new BadRequestException('检查记录分页游标不属于当前订单');
    }
    const rows = await client.rentalInspectionRecord.findMany({ where: { ...where,
      ...(query.cursor ? { id: { gt: query.cursor } } : {}) }, orderBy: { id: 'asc' }, take: query.limit + 1 });
    if (rows.length > query.limit + 1 || rows.some(row => row.tenantId !== tenantId
      || row.workspaceId !== workspaceId || row.orderId !== orderId)
      || new Set(rows.map(row => row.id)).size !== rows.length) throw new ConflictException('检查记录分页来源不一致');
    const items = rows.slice(0, query.limit).map(row => this.toInspectionRecord(row));
    return { items, nextCursor: rows.length > query.limit ? items[items.length - 1].id : null, coverage: 'page_not_total' };
  }

  /** R0 page over original records, not current templates or result/attachment
   * bodies. Keep original scoped cursor and record revisions; bound JSON before
   * transport rather than letting an output slice mask an aggregate query. */
  async readInspectionFactsPage(tenantId: string, workspaceId: string, orderId: string, value: RentalInspectionPageQuery): Promise<RentalInspectionFactsPage> {
    const query = parseRentalInspectionPageQuery(value);
    const assertScope = async () => {
      if (this.contacts.getRequestWorkspaceId() !== workspaceId || this.contacts.getRequestIdentity()?.tenantId !== tenantId
        || await this.contacts.resolveWorkspaceId(this.store, tenantId) !== workspaceId) throw new ForbiddenException('检查事实读取空间变化');
    };
    await assertScope();
    const parentWhere = () => ({ id: orderId, tenantId, workspaceId, ...this.requestOrderVisibilityWhere() });
    const parent = await this.store.rentalOrder.findFirst({ where: parentWhere(), select: { id: true, updatedAt: true } });
    if (!parent) throw new NotFoundException('检查事实关联订单不可读');
    const where = { tenantId, workspaceId, orderId };
    if (query.cursor) {
      const cursor = await this.store.rentalInspectionRecord.findFirst({ where: { ...where, id: query.cursor }, select: { id: true } });
      if (!cursor) throw new BadRequestException('检查记录分页游标不属于当前订单');
    }
    const rows = await this.store.rentalInspectionRecord.findMany({ where: { ...where,
      ...(query.cursor ? { id: { gt: query.cursor } } : {}) }, orderBy: { id: 'asc' }, take: query.limit + 1,
      select: { id: true, tenantId: true, workspaceId: true, orderId: true, stage: true, templateId: true,
        templateCode: true, templateVersion: true, createdAt: true, updatedAt: true, revision: true } });
    if (rows.length > query.limit + 1 || rows.some(row => row.tenantId !== tenantId || row.workspaceId !== workspaceId || row.orderId !== orderId)
      || new Set(rows.map(row => row.id)).size !== rows.length) throw new ConflictException('检查事实分页来源不一致');
    const selected = rows.slice(0, query.limit), ids = selected.map(row => row.id);
    // All JSON paths are closed code-owned projections. Required bad/missing
    // scalar types stay null; optional missing values stay absent, not forged IDs.
    const text = (document: Prisma.Sql, path: Prisma.Sql, cap: number, optional = false) => sql`CASE
      WHEN JSON_TYPE(JSON_EXTRACT(${document}, ${path})) = 'STRING'
        THEN LEFT(JSON_UNQUOTE(JSON_EXTRACT(${document}, ${path})), ${cap})
      WHEN JSON_TYPE(JSON_EXTRACT(${document}, ${path})) IS NULL THEN NULL
      ELSE ${optional ? '!' : null} END`;
    const exceptionPath = (field: string) => sql`CONCAT('$[', j.ordinality - 1, ${`].${field}`})`;
    type Projection = { id: string; revision: number | bigint; updatedAt: Date; exchangeId: string | null; baselineInspectionId: string | null;
      exceptionsType: string | null; exceptionCount: bigint | number | null; exceptions: unknown };
    const projected = ids.length ? await this.store.$queryRaw<Projection[]>(sql`
      SELECT p.id, p.revision, p.updatedAt, p.exchangeId, p.baselineInspectionId, p.exceptionsType, p.exceptionCount,
        CASE WHEN OCTET_LENGTH(CAST(p.projectedExceptions AS CHAR)) <= 32768 THEN p.projectedExceptions
          ELSE JSON_OBJECT('readLimitExceeded', TRUE) END AS exceptions
      FROM (SELECT i.id, i.revision, i.updatedAt,
        ${text(sql`i.results`, sql`'$.\"__r1InspectionMeta\".exchangeId'`, 192, true)} AS exchangeId,
        ${text(sql`i.results`, sql`'$.\"__r1InspectionMeta\".baselineInspectionId'`, 192, true)} AS baselineInspectionId,
        JSON_TYPE(i.exceptions) AS exceptionsType, JSON_LENGTH(i.exceptions) AS exceptionCount,
        (SELECT JSON_ARRAYAGG(JSON_OBJECT(
          'code', ${text(sql`i.exceptions`, exceptionPath('code'), 192)},
          'description', ${text(sql`i.exceptions`, exceptionPath('description'), 2001)},
          'allocationId', ${text(sql`i.exceptions`, exceptionPath('allocationId'), 192, true)},
          'reviewStatus', ${text(sql`i.exceptions`, exceptionPath('reviewStatus'), 16)},
          'customerResponseStatus', ${text(sql`i.exceptions`, exceptionPath('customerResponseStatus'), 32, true)}))
          FROM JSON_TABLE(CASE WHEN JSON_TYPE(i.exceptions) = 'ARRAY' AND JSON_LENGTH(i.exceptions) <= 50
            THEN i.exceptions ELSE JSON_ARRAY() END, '$[*]' COLUMNS(ordinality FOR ORDINALITY)) AS j) AS projectedExceptions
        FROM rental_inspection_records AS i WHERE i.tenantId = ${tenantId} AND i.workspaceId = ${workspaceId}
          AND i.orderId = ${orderId} AND i.id IN (${join(ids)}) ORDER BY i.id LIMIT ${query.limit}) AS p`) : [];
    if (projected.length !== selected.length || new Set(projected.map(row => row.id)).size !== projected.length) throw new ConflictException('检查事实投影不完整');
    const items = selected.map(row => {
      const saved = projected.find(candidate => candidate.id === row.id), count = Number(saved?.exceptionCount);
      // MySQL raw UNSIGNED INT is bigint while Prisma's scalar read is number.
      // Normalize only the original persisted range; never accept strings or
      // truncate a changed revision to make a stale observation appear current.
      const revision = typeof saved?.revision === 'number' || typeof saved?.revision === 'bigint' ? Number(saved.revision) : NaN;
      if (!saved || !Number.isSafeInteger(revision) || revision < 1 || revision > 4294967295
        || revision !== row.revision || saved.updatedAt.getTime() !== row.updatedAt.getTime()) throw new ConflictException('检查记录读取期间修订变化');
      if (saved.exceptionsType !== 'ARRAY' || !Number.isSafeInteger(count) || count < 0 || count > 50) throw new ServiceUnavailableException('检查异常事实不可用或超过上限');
      const exceptions = count === 0 ? [] : saved.exceptions;
      if (!Array.isArray(exceptions) || exceptions.length !== count) throw new ServiceUnavailableException('检查异常投影超过字节上限或不完整');
      return { id: row.id, tenantId: row.tenantId, orderId: row.orderId, stage: row.stage as 'pickup' | 'return',
        templateId: row.templateId, templateCode: row.templateCode, templateVersion: row.templateVersion, createdAt: iso(row.createdAt),
        exchangeId: saved.exchangeId ?? undefined, baselineInspectionId: saved.baselineInspectionId ?? undefined,
        exceptions: exceptions.map(value => { const item = value as Record<string, unknown>;
          return { ...item, allocationId: item.allocationId === null ? undefined : item.allocationId,
            customerResponseStatus: item.customerResponseStatus === null ? undefined : item.customerResponseStatus }; }) };
    });
    const after = await this.store.rentalOrder.findFirst({ where: parentWhere(), select: { id: true, updatedAt: true } });
    const current = ids.length ? await this.store.rentalInspectionRecord.findMany({ where: { ...where, id: { in: ids } },
      select: { id: true, revision: true, updatedAt: true }, take: query.limit + 1 }) : [];
    if (!after || after.updatedAt.getTime() !== parent.updatedAt.getTime() || current.length !== ids.length
      || selected.some(row => !current.some(now => now.id === row.id && now.revision === row.revision && now.updatedAt.getTime() === row.updatedAt.getTime())))
      throw new ConflictException('检查事实读取期间范围或记录变化');
    await assertScope();
    return { items, nextCursor: rows.length > query.limit ? items.at(-1)!.id : null, coverage: 'page_not_total' };
  }

  async insertInspection(record: RentalInspectionRecord, tx?: TTransaction): Promise<void> {
    if (!tx) return this.store.$transaction(client => this.insertInspection(record, client), { isolationLevel: "ReadCommitted" });
    const workspaceId = await this.contacts.resolveWorkspaceId(tx, record.tenantId);
    await (tx ?? this.store).rentalInspectionRecord.create({
      data: {
        id: record.id,
        tenantId: record.tenantId,
        workspaceId,
        orderId: record.orderId,
        stage: record.stage,
        templateId: record.templateId,
        templateCode: record.templateCode,
        templateVersion: record.templateVersion,
        results: {
          ...record.results,
          __r1InspectionMeta: {
            exchangeId: record.exchangeId,
            pickupItems: record.pickupItems ?? [],
            customerConfirmedAt: record.customerConfirmedAt,
            baselineInspectionId: record.baselineInspectionId,
            comparisons: record.comparisons ?? [],
            usageReadings: record.usageReadings ?? [],
            usageCorrections: record.usageCorrections ?? [],
            returnedItems: record.returnedItems ?? []
          }
        } as Prisma.InputJsonValue,
        exceptions: record.exceptions as unknown as Prisma.InputJsonValue,
        attachments: record.attachments as unknown as Prisma.InputJsonValue,
        operator: record.operator,
        createdAt: new Date(record.createdAt)
      }
    });
    await this.contacts.events?.inspection?.(tx, { tenantId: record.tenantId, workspaceId }, record.id);
  }

  async correctInspectionUsage(
    tenantId: string,
    orderId: string,
    inspectionId: string,
    input: CorrectRentalInspectionUsageRequest,
    operator: string,
    tx?: TTransaction
  ): Promise<RentalInspectionRecord> {
    if (!tx) return this.store.$transaction(client => this.correctInspectionUsage(tenantId, orderId, inspectionId, input, operator, client), { isolationLevel: "ReadCommitted" });
    const client = tx;
    const workspaceId = await this.contacts.resolveWorkspaceId(client, tenantId);
    const row = await client.rentalInspectionRecord.findFirst({ where: { id: inspectionId, tenantId, workspaceId, orderId } });
    if (!row) throw new NotFoundException("检查记录不存在或不属于当前订单");
    const results = structuredClone((row.results ?? {}) as Record<string, unknown>);
    const meta = (results.__r1InspectionMeta ?? {}) as {
      baselineInspectionId?: string;
      comparisons?: RentalInspectionRecord["comparisons"];
      usageReadings?: RentalInspectionRecord["usageReadings"];
      usageCorrections?: RentalInspectionRecord["usageCorrections"];
      returnedItems?: RentalInspectionRecord["returnedItems"];
    };
    const usageReadings = [...(meta.usageReadings ?? [])];
    const index = usageReadings.findIndex((reading) => reading.fieldCode === input.fieldCode);
    if (index < 0) throw new NotFoundException("检查记录中没有这个使用量读数");
    if (!Number.isFinite(input.correctedCurrent) || input.correctedCurrent < 0) throw new BadRequestException("修正后的读数必须是非负数字");
    if (!input.reason.trim()) throw new BadRequestException("使用量修正必须填写原因");
    const previous = usageReadings[index];
    if (previous.current === input.correctedCurrent) throw new ConflictException("修正后的读数与当前有效读数相同");
    const correctedDelta = usageDelta(input.correctedCurrent, previous.baseline);
    if (row.stage === "pickup") {
      const returns = await client.rentalInspectionRecord.findMany({ where: { tenantId, workspaceId, orderId, stage: "return" } });
      const hasDependent = returns.some((record) => {
        const stored = record.results as Record<string, unknown> | null;
        const dependency = stored?.__r1InspectionMeta as { baselineInspectionId?: string } | undefined;
        return dependency?.baselineInspectionId === inspectionId;
      });
      if (hasDependent) throw new ConflictException("该领取基线已有归还记录引用，不能单独修正；须同步复核关联读数与费用");
    }
    usageReadings[index] = {
      ...previous,
      current: input.correctedCurrent,
      delta: correctedDelta
    };
    const correction = {
      id: randomUUID(),
      fieldCode: input.fieldCode,
      from: previous.current,
      to: input.correctedCurrent,
      reason: input.reason.trim(),
      evidenceAttachments: input.evidenceAttachments ?? [],
      operator,
      correctedAt: new Date().toISOString()
    };
    results.__r1InspectionMeta = {
      ...meta,
      usageReadings,
      usageCorrections: [...(meta.usageCorrections ?? []), correction]
    };
    const updated = await client.rentalInspectionRecord.update({
      where: { id: inspectionId, tenantId, workspaceId, orderId, revision: row.revision },
      data: { results: results as Prisma.InputJsonValue, revision: { increment: 1 } }
    });
    await this.contacts.events?.inspection?.(client, { tenantId, workspaceId }, inspectionId);
    return this.toInspectionRecord(updated);
  }

  /* ---------- 续租记录（需求 4.6.9） ---------- */

  async listExtensions(tenantId: string, orderId: string, tx?: TTransaction): Promise<RentalOrderExtension[]> {
    const client = tx ?? this.store;
    const workspaceId = await this.contacts.resolveWorkspaceId(client, tenantId);
    const rows = await client.rentalOrderExtension.findMany({
      where: { tenantId, workspaceId, orderId },
      orderBy: { sequence: "asc" }
    });
    return rows.map((row) => this.toDomainExtension(row));
  }

  async insertExtension(extension: RentalOrderExtension, tx?: TTransaction): Promise<void> {
    const client = tx ?? this.store;
    const workspaceId = await this.contacts.resolveWorkspaceId(client, extension.tenantId);
    await client.rentalOrderExtension.create({
      data: {
        id: extension.id,
        tenantId: extension.tenantId,
        workspaceId,
        orderId: extension.orderId,
        sequence: extension.sequence,
        status: extension.status,
        originalEndAt: new Date(extension.originalEndAt),
        newEndAt: new Date(extension.newEndAt),
        billableUnits: new Decimal(extension.billableUnits),
        rentalAmount: new Decimal(extension.rentalAmount),
        serviceAmount: new Decimal(extension.serviceAmount),
        depositDelta: new Decimal(extension.depositDelta),
        preAuthDelta: new Decimal(extension.preAuthDelta),
        payableAmount: new Decimal(extension.payableAmount),
        currency: extension.currency,
        priceVersionId: extension.priceVersionId ?? null,
        priceVersion: extension.priceVersion ?? null,
        ruleVersion: extension.ruleVersion,
        executionBasis: extension.executionBasis ? extension.executionBasis as unknown as Prisma.InputJsonValue : DbNull,
        rateSnapshot: extension.rateSnapshot as unknown as Prisma.InputJsonValue,
        ruleSnapshot: extension.ruleSnapshot as unknown as Prisma.InputJsonValue,
        calendarSnapshot: extension.calendarSnapshot as unknown as Prisma.InputJsonValue,
        // A newly resolved empty array is complete evidence of no additions.
        // Legacy absence remains missing; it is never backfilled from amount.
        serviceSnapshots: extension.serviceSnapshots == null ? DbNull : extension.serviceSnapshots as unknown as Prisma.InputJsonValue,
        pricingSnapshot: extension.pricingSnapshot ? extension.pricingSnapshot as unknown as Prisma.InputJsonValue : DbNull,
        settlementMode: extension.settlementMode,
        idempotencyKey: extension.idempotencyKey,
        memo: extension.memo ?? null,
        paidAt: extension.paidAt ? new Date(extension.paidAt) : null,
        effectiveAt: extension.effectiveAt ? new Date(extension.effectiveAt) : null,
        createdBy: extension.createdBy,
        createdAt: new Date(extension.createdAt)
      }
    });
  }

  /* ---------- 订单变更（ORDER-CHANGE-01A） ---------- */

  async listOrderChanges(tenantId: string, orderId: string, tx?: TTransaction): Promise<RentalOrderChange[]> {
    const client = tx ?? this.store;
    const workspaceId = await this.contacts.resolveWorkspaceId(client, tenantId);
    const rows = await client.rentalOrderChange.findMany({
      where: { tenantId, workspaceId, orderId },
      orderBy: { sequence: "asc" }
    });
    return rows.map((row) => this.toDomainOrderChange(row));
  }

  async insertOrderChange(change: RentalOrderChange, tx?: TTransaction): Promise<void> {
    const client = tx ?? this.store;
    const workspaceId = await this.contacts.resolveWorkspaceId(client, change.tenantId);
    if (change.workspaceId !== workspaceId) {
      throw new ConflictException("订单变更不属于当前经营空间，拒绝写入");
    }
    await client.rentalOrderChange.create({
      data: {
        id: change.id,
        tenantId: change.tenantId,
        workspaceId,
        orderId: change.orderId,
        sequence: change.sequence,
        type: change.type,
        status: change.status,
        request: change.request as unknown as Prisma.InputJsonValue,
        beforeSnapshot: change.beforeSnapshot as unknown as Prisma.InputJsonValue,
        afterSnapshot: change.afterSnapshot as unknown as Prisma.InputJsonValue,
        diff: change.diff as unknown as Prisma.InputJsonValue,
        refundAmount: new Decimal(change.refundAmount),
        additionalAmount: new Decimal(change.additionalAmount),
        depositDelta: new Decimal(change.depositDelta),
        preAuthDelta: new Decimal(change.preAuthDelta),
        idempotencyKey: change.idempotencyKey,
        requestedBy: change.requestedBy,
        appliedBy: change.appliedBy ?? null,
        requestedAt: new Date(change.requestedAt),
        appliedAt: change.appliedAt ? new Date(change.appliedAt) : null,
        createdAt: new Date(change.createdAt)
      }
    });
  }

  /**
   * 只推进状态与两个时间戳，金额一律不动——金额是申请时固化的事实，
   * 生效时再改一次就等于事后改账。
   */
  async markExtensionEffective(
    tenantId: string,
    extensionId: string,
    at: string,
    paidAt: string | undefined,
    tx?: TTransaction
  ): Promise<void> {
    const client = tx ?? this.store;
    const workspaceId = await this.contacts.resolveWorkspaceId(client, tenantId);
    const updated = await client.rentalOrderExtension.updateMany({
      where: { id: extensionId, tenantId, workspaceId },
      data: {
        status: "effective",
        effectiveAt: new Date(at),
        ...(paidAt ? { paidAt: new Date(paidAt) } : {})
      }
    });
    if (updated.count !== 1) throw new NotFoundException("续租记录不存在或不属于当前经营空间");
  }

  /**
   * 把一批待补款的续租作废。
   *
   * 存在的理由：`pending_payment` 没有任何自然终态，不作废就会永远停在"可补款"上——
   * 客户改了主意重新申请之后，旧那条仍然挂在订单上，界面也仍然给出补款按钮。
   * 只推状态，金额与时间戳不动：作废的是意向，不是已经固化的报价事实。
   * 作废时刻由 `updatedAt` 记录，不再单开一列——`status` 已经说明了发生过什么。
   */
  async cancelExtensions(tenantId: string, extensionIds: string[], tx?: TTransaction): Promise<void> {
    if (!extensionIds.length) return;
    const client = tx ?? this.store;
    const workspaceId = await this.contacts.resolveWorkspaceId(client, tenantId);
    await client.rentalOrderExtension.updateMany({
      where: { id: { in: extensionIds }, tenantId, workspaceId, status: "pending_payment" },
      data: { status: "cancelled" }
    });
  }

  private toDomainExtension(row: Prisma.RentalOrderExtensionGetPayload<object>): RentalOrderExtension {
    return {
      id: row.id,
      tenantId: row.tenantId,
      workspaceId: row.workspaceId,
      orderId: row.orderId,
      sequence: row.sequence,
      status: row.status as RentalOrderExtension["status"],
      originalEndAt: iso(row.originalEndAt),
      newEndAt: iso(row.newEndAt),
      billableUnits: num(row.billableUnits),
      rentalAmount: num(row.rentalAmount),
      serviceAmount: num(row.serviceAmount),
      depositDelta: num(row.depositDelta),
      preAuthDelta: num(row.preAuthDelta),
      payableAmount: num(row.payableAmount),
      currency: row.currency,
      priceVersionId: row.priceVersionId ?? undefined,
      priceVersion: row.priceVersion ?? undefined,
      ruleVersion: row.ruleVersion,
      rateSnapshot: row.rateSnapshot as unknown as RentalOrderExtension["rateSnapshot"],
      executionBasis: row.executionBasis ? row.executionBasis as unknown as RentalOrderExtension["executionBasis"] : undefined,
      ruleSnapshot: row.ruleSnapshot as unknown as RentalOrderExtension["ruleSnapshot"],
      calendarSnapshot: row.calendarSnapshot as unknown as RentalOrderExtension["calendarSnapshot"],
      serviceSnapshots: row.serviceSnapshots ? row.serviceSnapshots as unknown as RentalOrderExtension["serviceSnapshots"] : undefined,
      pricingSnapshot: row.pricingSnapshot ? row.pricingSnapshot as unknown as RentalOrderExtension["pricingSnapshot"] : undefined,
      settlementMode: row.settlementMode as RentalOrderExtension["settlementMode"],
      memo: row.memo ?? undefined,
      paidAt: optionalIso(row.paidAt),
      effectiveAt: optionalIso(row.effectiveAt),
      idempotencyKey: row.idempotencyKey,
      createdBy: row.createdBy,
      createdAt: iso(row.createdAt)
    };
  }

  async updateExtensionPricingSnapshot(tenantId: string, orderId: string, extensionId: string, snapshot: NonNullable<RentalOrderExtension["pricingSnapshot"]>, tx: TTransaction) {
    const workspaceId = await this.contacts.resolveWorkspaceId(tx, tenantId);
    await tx.rentalOrderExtension.updateMany({ where: { id: extensionId, orderId, tenantId, workspaceId }, data: {
      pricingSnapshot: snapshot as unknown as Prisma.InputJsonValue
    } });
  }

  /* ---------- 行 → 领域对象 ---------- */

  private toDomainOrder(row: Prisma.RentalOrderGetPayload<{
    include: { lines: true; reservations: true; allocations: true };
  }>): RentalOrder {
    const lines: RentalOrderLine[] = row.lines.map((line) => ({
      id: line.id,
      pricingGroupId: line.pricingGroupId ?? undefined,
      pricingGroupCode: line.pricingGroupCode ?? undefined,
      pricingGroupName: line.pricingGroupName ?? undefined,
      reservationPrecision: line.reservationPrecision === "exact_model" ? "exact_model" : "group",
      pricingGroupMemberItemGroupIds: (line.pricingGroupMemberItemGroupIds ?? undefined) as string[] | undefined,
      itemGroupId: line.itemGroupId,
      itemGroupCode: line.itemGroupCode,
      itemGroupName: line.itemGroupName,
      inventoryMode: lower<RentalInventoryMode>(line.inventoryMode),
      quantity: line.quantity,
      cancelledQuantity: line.cancelledQuantity || undefined,
      unitPrice: num(line.unitPrice),
      amount: num(line.amount),
      note: line.note ?? undefined
    }));
    const reservations: RentalReservation[] = row.reservations.map((reservation) => ({
      id: reservation.id,
      orderId: reservation.orderId,
      orderLineId: reservation.orderLineId,
      itemGroupId: reservation.itemGroupId,
      locationId: reservation.locationId,
      quantity: reservation.quantity,
      releasedQuantity: reservation.releasedQuantity,
      status: lower<RentalReservationStatus>(reservation.status),
      expiresAt: optionalIso(reservation.expiresAt),
      createdAt: iso(reservation.createdAt)
    }));
    const allocations: RentalAllocation[] = row.allocations.map((allocation) => ({
      id: allocation.id,
      orderId: allocation.orderId,
      orderLineId: allocation.orderLineId,
      itemGroupId: allocation.itemGroupId ?? undefined,
      assetId: allocation.assetId ?? undefined,
      assetNo: allocation.assetNo ?? undefined,
      quantity: allocation.quantity,
      status: allocation.status as RentalAllocation["status"],
      metadata: allocation.metadata ? allocation.metadata as unknown as RentalAllocation["metadata"] : undefined
    }));
    return {
      id: row.id,
      tenantId: row.tenantId,
      orderNo: row.orderNo,
      // 旧所选Client的空值品牌错配会将未配货状态落成普通{}。
      // 只还原这个确切空状态，非空状态仍由原revision/CAS核定。
      assignment: row.assignment && !isDeepStrictEqual(row.assignment, {})
        ? row.assignment as unknown as RentalOrder["assignment"]
        : undefined,
      categoryCode: lower<RentalCategoryCode>(row.categoryCode),
      categoryVersionId: row.categoryVersionId ?? undefined,
      inspectionTemplateSnapshots: row.inspectionTemplateSnapshots === null ? undefined : row.inspectionTemplateSnapshots as unknown as RentalOrder["inspectionTemplateSnapshots"],
      status: lower<RentalCoreOrderStatus>(row.status),
      customerType: row.customerType as RentalOrder["customerType"],
      customerId: row.customerId ?? undefined,
      customerName: row.customerName,
      contactPhone: row.contactPhone ?? undefined,
      membershipSnapshot: (row.membershipSnapshot ?? undefined) as RentalOrder["membershipSnapshot"],
      membershipBenefitEvaluations: (row.membershipBenefitEvaluations ?? undefined) as RentalOrder["membershipBenefitEvaluations"],
      fulfillmentMode: row.fulfillmentMode as RentalFulfillmentMode,
      fulfillmentLocationId: row.fulfillmentLocationId,
      fulfillmentLocationName: row.fulfillmentLocationName,
      fulfillmentLocationSnapshot: (row.fulfillmentLocationSnapshot ?? {
        id: row.fulfillmentLocationId, code: "", name: row.fulfillmentLocationName, type: "store", capabilities: [],
        operator: { id: "", code: "", name: "", type: "self_operated" }
      }) as unknown as RentalFulfillmentLocationSnapshot,
      returnLocationId: row.returnLocationId ?? undefined,
      returnLocationName: row.returnLocationName ?? undefined,
      returnLocationSnapshot: (row.returnLocationSnapshot ?? row.fulfillmentLocationSnapshot ?? {
        id: row.returnLocationId ?? row.fulfillmentLocationId, code: "", name: row.returnLocationName ?? row.fulfillmentLocationName,
        type: "store", capabilities: [], operator: { id: "", code: "", name: "", type: "self_operated" }
      }) as unknown as RentalFulfillmentLocationSnapshot,
      deliveryAddressSnapshot: (row.deliveryAddressSnapshot ?? undefined) as RentalOrder["deliveryAddressSnapshot"],
      startAt: iso(row.startAt),
      actualRentalStartAt: optionalIso(row.actualRentalStartAt),
      endAt: iso(row.endAt),
      effectiveEndAt: optionalIso(row.effectiveEndAt),
      carrierRentalDueAt: optionalIso(row.carrierRentalDueAt),
      quoteId: row.quoteId,
      quoteNo: row.quoteNo,
      pricingPlanVersion: row.pricingPlanVersion,
      priceVersionId: row.priceVersionId ?? undefined,
      priceVersion: row.priceVersion ?? undefined,
      ruleVersion: row.ruleVersion,
      ruleSnapshot: row.ruleSnapshot as unknown as RentalRuleConfig,
      calendarVersion: row.calendarVersion ?? undefined,
      calendarSnapshot: (row.calendarSnapshot ?? undefined) as unknown as RentalOrder["calendarSnapshot"],
      capabilitySnapshot: (row.capabilitySnapshot ?? undefined) as unknown as RentalOrder["capabilitySnapshot"],
      capabilityRequirementsSnapshot: (row.capabilityRequirementsSnapshot ?? undefined) as unknown as RentalOrder["capabilityRequirementsSnapshot"],
      capabilityDecisions: (row.capabilityDecisions ?? undefined) as unknown as RentalOrder["capabilityDecisions"],
      capabilityExceptions: (row.capabilityExceptions ?? undefined) as unknown as RentalOrder["capabilityExceptions"],
      serviceSnapshots: (row.serviceSnapshots ?? undefined) as unknown as RentalOrder["serviceSnapshots"],
      // CUSTOMER-01C：主体 id 与快照。存量订单为空，读取侧据此回落到 customerId。
      contractSubjectCustomerId: row.contractSubjectCustomerId ?? undefined,
      payerSubjectCustomerId: row.payerSubjectCustomerId ?? undefined,
      userSubjectCustomerId: row.userSubjectCustomerId ?? undefined,
      agentId: row.agentId ?? undefined,
      subjectSnapshot: (row.subjectSnapshot ?? undefined) as unknown as RentalOrder["subjectSnapshot"],
      // Review P1-10：NULL 快照明确解释为 legacy empty，不回退到当前已启用能力。
      capabilityPolicy: row.capabilitySnapshot ? "snapshot" : "legacy_empty",
      chargeLines: (row.chargeLines ?? []) as unknown as RentalQuoteChargeLine[],
      feeReviews: (row.feeReviews ?? undefined) as unknown as RentalOrder["feeReviews"],
      rentalAmount: num(row.rentalAmount),
      discountAmount: num(row.discountAmount),
      couponAmount: num(row.couponAmount),
      serviceAmount: num(row.serviceAmount),
      fulfillmentAmount: num(row.fulfillmentAmount),
      depositAmount: num(row.depositAmount),
      preAuthAmount: num(row.preAuthAmount),
      payableAmount: num(row.payableAmount),
      adjustmentAmount: num(row.adjustmentAmount),
      finalPayableAmount: num(row.finalPayableAmount),
      taxRate: num(row.taxRate),
      taxAmount: num(row.taxAmount),
      currency: row.currency as RentalOrder["currency"],
      totalAmount: num(row.totalAmount),
      cancellationReason: row.cancellationReason ?? undefined,
      cancelledAt: optionalIso(row.cancelledAt),
      pickupOverdueAt: optionalIso(row.pickupOverdueAt),
      noShowNoticeAt: optionalIso(row.noShowNoticeAt),
      noShowAt: optionalIso(row.noShowAt),
      noShowReason: row.noShowReason ?? undefined,
      completedAt: optionalIso(row.completedAt),
      lines,
      reservations,
      allocations,
      createdBy: row.createdBy,
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt)
    };
  }

  private toDomainOrderChange(row: Prisma.RentalOrderChangeGetPayload<object>): RentalOrderChange {
    return {
      id: row.id,
      tenantId: row.tenantId,
      workspaceId: row.workspaceId,
      orderId: row.orderId,
      sequence: row.sequence,
      type: row.type as RentalOrderChange["type"],
      status: row.status as RentalOrderChange["status"],
      request: row.request as unknown as RentalOrderChange["request"],
      beforeSnapshot: row.beforeSnapshot as unknown as Record<string, unknown>,
      afterSnapshot: row.afterSnapshot as unknown as Record<string, unknown>,
      diff: row.diff as unknown as Record<string, unknown>,
      refundAmount: Number(row.refundAmount),
      additionalAmount: Number(row.additionalAmount),
      depositDelta: Number(row.depositDelta),
      preAuthDelta: Number(row.preAuthDelta),
      idempotencyKey: row.idempotencyKey,
      requestedBy: row.requestedBy,
      appliedBy: row.appliedBy ?? undefined,
      requestedAt: row.requestedAt.toISOString(),
      appliedAt: row.appliedAt?.toISOString(),
      createdAt: row.createdAt.toISOString()
    };
  }
}
