/** 商品、资产与库存沿原API路径；JSON和图片共用宿主已认证的传输接点。 */
import type { AdminRequestOptions, AdminRuntime } from "@rental-os/platform-admin/runtime";
import type { FileUploadSessionSummary, FileDownloadUrlSummary } from "@rental-os/platform-contracts/files";
import type {
  SerializedAcquisitionCost, OperatingLotCosts, ReceiptCostView, ReceiptCostCommand, ReceiptCostAction, ReceiptCostReceipt,
  AcquisitionCostBasis, AcquisitionList, AcquisitionView, AcquisitionOptions, AcquisitionAction, AcquisitionReceipt, AcquisitionCommand, SaveAcquisition, LinkAcquisition, VoidAcquisitionLink,
  RentalAssetOperatingProfileView, SaveRentalAssetOperatingProfile, RentalAssetOperatingProfileReceipt,
  RentalAssetRentalLineageView, RentalAssetRentalLineageQuery,
  OperatingLotView, OperatingLotList, LotAction, LotCommand, LotReceipt,
  FixedCompositionView, FixedCompositionList, CompositionAction, CompositionReceipt, CompositionMemberSource,
  RegisterComposition, ReviseComposition,
  RentalStockReceivingSourcesQuery, RentalStockReceivingSourcesView,
  RentalAssetTransfer, RentalAssetTransferEvent, RentalAssetTransferReceipt, RentalAssetTransferOptions,
  DispatchRentalAssetTransferRequest, RentalAssetTransferCommand,
  RentalAsset,
  RentalAssetSchedule,
  RentalAssetScheduleQuery,
  RentalAssetStatusHistory,
  RentalItemGroup,
  RentalStockBalance,
  RentalStockLedgerEntry,
  RentalStockOperationRequest,
  RentalStockOperationResult,
  SaveRentalAssetRequest,
  SaveRentalItemGroupRequest,
  RentalAssetControl, RentalAssetControlType, RentalAssetControlOptions, RentalAssetControlReceipt, RentalAssetControlEvent,
  RentalAssetControlCommand, CreateRentalAssetControlRequest, EmergencyRentalAssetControlRequest,
  ExtendRentalAssetControlRequest, SaveRentalAssetControlTypeRequest, RentalWorkOrderAssignee,
  CreateAcquisitionEvidenceRequest, AcquisitionEvidenceFile, AcquisitionEvidenceObservation,
  CreateAssetControlEvidenceRequest, AssetControlEvidenceFile, AssetControlEvidenceObservation,
} from "@rental-os/rental-core";
import { createRentalOrderApi } from "../orders/client";
import { createRentalLocationApi } from "../locations/client";
import { createRentalWorkOrderApi } from "../work-orders/client";

type ReadOptions = Pick<AdminRequestOptions, "signal">;
export type RentalCatalogImageRequest = (path: string, options?: ReadOptions) => Promise<Blob>;

export function createRentalCatalogApi(
  request: AdminRuntime["request"],
  requestImage: RentalCatalogImageRequest,
) {
  const orders = createRentalOrderApi(request);
  const locations = createRentalLocationApi(request);
  const workOrders = createRentalWorkOrderApi(request);
  return {
    fixedCompositions: (params: { after?: string } = {}, options?: ReadOptions) => request<FixedCompositionList>("/rental/v1/fixed-compositions", { params, ...options }),
    fixedComposition: (id: string, options?: ReadOptions) => request<FixedCompositionView>(`/rental/v1/fixed-compositions/${encodeURIComponent(id)}`, options),
    fixedCompositionMember: (kind: "asset" | "lot", id: string, options?: ReadOptions) => request<CompositionMemberSource>(`/rental/v1/fixed-composition-members/${kind}/${encodeURIComponent(id)}`, options),
    fixedCompositionCommand: (id: string, action: CompositionAction, data: RegisterComposition | ReviseComposition | { operationId: string; expectedRevision: number; reason: string; confirmed: true }) => request<CompositionReceipt>(`/rental/v1/fixed-compositions/${encodeURIComponent(id)}/commands/${action}`, { method: "post", data }),
    fixedCompositionReceipt: (id: string, action: CompositionAction, operationId: string) => request<CompositionReceipt>(`/rental/v1/fixed-compositions/${encodeURIComponent(id)}/operations/${encodeURIComponent(operationId)}`, { params: { action } }),
    operatingLots: (params: { after?: string; acquisitionId?: string } = {}, options?: ReadOptions) => request<OperatingLotList>("/rental/v1/operating-lots", { params, ...options }),
    operatingLot: (id: string, options?: ReadOptions) => request<OperatingLotView>(`/rental/v1/operating-lots/${encodeURIComponent(id)}`, options),
    operatingLotCommand: (id: string, action: LotAction, data: LotCommand) => request<LotReceipt>(`/rental/v1/operating-lots/${encodeURIComponent(id)}/commands/${action}`, { method: "post", data }),
    operatingLotReceipt: (id: string, action: LotAction, operationId: string) => request<LotReceipt>(`/rental/v1/operating-lots/${encodeURIComponent(id)}/operations/${encodeURIComponent(operationId)}`, { params: { action } }),
    acquisitions: (params: { offset?: number; sourceType?: string; sourceId?: string } = {}, options?: ReadOptions) => request<AcquisitionList>("/rental/v1/asset-acquisitions", { params, ...options }),
    acquisition: (id: string, options?: ReadOptions) => request<AcquisitionView>(`/rental/v1/asset-acquisitions/${encodeURIComponent(id)}`, options),
    serializedAcquisitionCost: (id: string, options?: ReadOptions) => request<SerializedAcquisitionCost>(
      `/rental/v1/assets/${encodeURIComponent(id)}/operating-profile/acquisition-cost`, options),
    operatingLotCosts: (id: string, revision: number, options?: ReadOptions) =>
      request<OperatingLotCosts>(`/rental/v1/operating-lots/${encodeURIComponent(id)}/acquisition-costs`, { params: { revision }, ...options }),
    receiptCostAt: (id: string, knownAt: string, options?: ReadOptions) =>
      request<{ knownAt: string; record: ReceiptCostView["record"] }>(`/rental/v1/receipt-costs/${encodeURIComponent(id)}/confirmed-at`, { ...options, params: { knownAt } }),
    receiptCost: (id: string, options?: ReadOptions) => request<ReceiptCostView>(`/rental/v1/receipt-costs/${encodeURIComponent(id)}`, options),
    receiptCostCommand: (id: string, action: ReceiptCostAction, data: ReceiptCostCommand) =>
      request<ReceiptCostReceipt>(`/rental/v1/receipt-costs/${encodeURIComponent(id)}/commands/${action}`, { method: "post", data }),
    receiptCostReceipt: (id: string, action: ReceiptCostAction, operationId: string) =>
      request<ReceiptCostReceipt>(`/rental/v1/receipt-costs/${encodeURIComponent(id)}/operations/${encodeURIComponent(operationId)}`, { params: { action } }),
    acquisitionCostBasis: (id: string, revision: number, options?: ReadOptions) =>
      request<AcquisitionCostBasis>(`/rental/v1/asset-acquisitions/${encodeURIComponent(id)}/cost-basis`, { params: { revision }, ...options }),
    acquisitionOptions: (params: { itemGroupId?: string; locationId?: string; sourceOffset?: number } = {}, options?: ReadOptions) => request<AcquisitionOptions>("/rental/v1/asset-acquisition-options", { params, ...options }),
    acquisitionCommand: (id: string, action: AcquisitionAction, data: AcquisitionCommand | SaveAcquisition | LinkAcquisition | VoidAcquisitionLink) =>
      request<AcquisitionReceipt>(`/rental/v1/asset-acquisitions/${encodeURIComponent(id)}/commands/${action}`, { method: "post", data }),
    acquisitionReceipt: (id: string, action: AcquisitionAction, operationId: string) => request<AcquisitionReceipt>(`/rental/v1/asset-acquisitions/${encodeURIComponent(id)}/operations/${encodeURIComponent(operationId)}`, { params: { action } }),
    assetOperatingProfile: (assetId: string, options?: ReadOptions) => request<RentalAssetOperatingProfileView>(`/rental/v1/assets/${encodeURIComponent(assetId)}/operating-profile`, options),
    assetRentalLineage: (assetId: string, params: RentalAssetRentalLineageQuery = {}, options?: ReadOptions) =>
      request<RentalAssetRentalLineageView>(`/rental/v1/assets/${encodeURIComponent(assetId)}/operating-profile/rental-lineage`, { params, ...options }),
    stockReceivingSources: (params: RentalStockReceivingSourcesQuery = {}, options?: ReadOptions) =>
      request<RentalStockReceivingSourcesView>("/rental/v1/stock-receiving-sources", { params, ...options }),
    saveAssetOperatingProfile: (assetId: string, data: SaveRentalAssetOperatingProfile) => request<RentalAssetOperatingProfileReceipt>(`/rental/v1/assets/${encodeURIComponent(assetId)}/operating-profile`, { method: "post", data }),
    assetOperatingProfileReceipt: (assetId: string, operationId: string) => request<RentalAssetOperatingProfileReceipt>(`/rental/v1/assets/${encodeURIComponent(assetId)}/operating-profile/operations/${encodeURIComponent(operationId)}`),
    profile: orders.profile,
    itemGroups: orders.itemGroups,
    pricingGroups: orders.pricingGroups,
    locations: orders.locations,
    categories: locations.categories,
    saveItemGroup: (data: SaveRentalItemGroupRequest) =>
      request<RentalItemGroup>(data.id ? "/rental/v1/item-groups/" + data.id : "/rental/v1/item-groups", {
        method: data.id ? "put" : "post",
        data,
      }),
    uploadItemGroupImage: (id: string, file: File) => {
      const data = new FormData();
      data.append("file", file);
      return request<RentalItemGroup>("/rental/v1/item-groups/" + id + "/images", { method: "post", data });
    },
    removeItemGroupImage: (id: string, imageId: string) =>
      request<RentalItemGroup>("/rental/v1/item-groups/" + id + "/images/" + imageId, { method: "delete" }),
    itemGroupImageBlob: (id: string, imageId: string, options?: ReadOptions) =>
      requestImage("/rental/v1/item-groups/" + id + "/images/" + imageId, options),
    assets: (options?: ReadOptions) => request<RentalAsset[]>("/rental/v1/assets", options),
    assetTransfers: (assetId?: string, options?: ReadOptions) => request<RentalAssetTransfer[]>("/rental/v1/asset-transfers", { params: { assetId }, ...options }),
    assetTransferOptions: (options?: ReadOptions) => request<RentalAssetTransferOptions>("/rental/v1/asset-transfer-options", options),
    assetTransferHistory: (id: string, options?: ReadOptions) => request<RentalAssetTransferEvent[]>(`/rental/v1/asset-transfers/${encodeURIComponent(id)}/history`, options),
    assetTransferReceipt: (operationId: string, action: RentalAssetTransferEvent["action"], targetId: string) =>
      request<RentalAssetTransferReceipt>(`/rental/v1/asset-transfer-operations/${encodeURIComponent(operationId)}`, { params: { action, targetId } }),
    dispatchAssetTransfer: (data: DispatchRentalAssetTransferRequest) => request<RentalAssetTransferReceipt>("/rental/v1/asset-transfers", { method: "post", data }),
    finishAssetTransfer: (id: string, action: "receive" | "return_to_source", data: RentalAssetTransferCommand) =>
      request<RentalAssetTransferReceipt>(`/rental/v1/asset-transfers/${encodeURIComponent(id)}/${action === "receive" ? "receive" : "return-to-source"}`, { method: "post", data }),
    assetControls: (assetId?: string, options?: ReadOptions) => request<RentalAssetControl[]>("/rental/v1/asset-controls", { params: { assetId }, ...options }),
    acquisitionEvidence: (id: string, options?: ReadOptions) => request<AcquisitionEvidenceFile[]>(`/rental/v1/asset-acquisitions/${encodeURIComponent(id)}/evidence`, options),
    createAcquisitionEvidence: (id: string, data: CreateAcquisitionEvidenceRequest, options?: ReadOptions) => request<FileUploadSessionSummary>(`/rental/v1/asset-acquisitions/${encodeURIComponent(id)}/evidence/uploads`, { method: "post", data, ...options }),
    completeAcquisitionEvidence: (id: string, sessionId: string, checksum: string, options?: ReadOptions) => request<AcquisitionEvidenceFile>(`/rental/v1/asset-acquisitions/${encodeURIComponent(id)}/evidence/uploads/${encodeURIComponent(sessionId)}/complete`, { method: "post", data: { checksum }, ...options }),
    observeAcquisitionEvidence: (id: string, operationId: string, options?: ReadOptions) => request<AcquisitionEvidenceObservation>(`/rental/v1/asset-acquisitions/${encodeURIComponent(id)}/evidence/operations/${encodeURIComponent(operationId)}`, options),
    reconcileAcquisitionEvidence: (id: string, operationId: string, options?: ReadOptions) => request<AcquisitionEvidenceObservation>(`/rental/v1/asset-acquisitions/${encodeURIComponent(id)}/evidence/operations/${encodeURIComponent(operationId)}/reconcile`, { method: "post", ...options }),
    downloadAcquisitionEvidence: (id: string, fileId: string, options?: ReadOptions) => request<FileDownloadUrlSummary>(`/rental/v1/asset-acquisitions/${encodeURIComponent(id)}/evidence/${encodeURIComponent(fileId)}/download-url`, options),
    assetControlEvidence: (id: string, options?: ReadOptions) => request<AssetControlEvidenceFile[]>(`/rental/v1/asset-controls/${encodeURIComponent(id)}/evidence`, options),
    createControlEvidence: (id: string, data: CreateAssetControlEvidenceRequest, options?: ReadOptions) => request<FileUploadSessionSummary>(`/rental/v1/asset-controls/${encodeURIComponent(id)}/evidence/uploads`, { method: "post", data, ...options }),
    completeControlEvidence: (id: string, sessionId: string, checksum: string, options?: ReadOptions) => request<AssetControlEvidenceFile>(`/rental/v1/asset-controls/${encodeURIComponent(id)}/evidence/uploads/${encodeURIComponent(sessionId)}/complete`, { method: "post", data: { checksum }, ...options }),
    observeControlEvidence: (id: string, operationId: string, options?: ReadOptions) => request<AssetControlEvidenceObservation>(`/rental/v1/asset-controls/${encodeURIComponent(id)}/evidence/operations/${encodeURIComponent(operationId)}`, options),
    reconcileControlEvidence: (id: string, operationId: string, options?: ReadOptions) => request<AssetControlEvidenceObservation>(`/rental/v1/asset-controls/${encodeURIComponent(id)}/evidence/operations/${encodeURIComponent(operationId)}/reconcile`, { method: "post", ...options }),
    downloadControlEvidence: (id: string, fileId: string, options?: ReadOptions) => request<FileDownloadUrlSummary>(`/rental/v1/asset-controls/${encodeURIComponent(id)}/evidence/${encodeURIComponent(fileId)}/download-url`, options),
    assetControlTypes: (options?: ReadOptions) => request<RentalAssetControlType[]>("/rental/v1/asset-control-types", options),
    assetControlOptions: (options?: ReadOptions) => request<RentalAssetControlOptions>("/rental/v1/asset-control-options", options),
    assetControlAssignees: (locationId: string, options?: ReadOptions) => request<RentalWorkOrderAssignee[]>("/rental/v1/asset-control-assignees", { params: { locationId }, ...options }),
    assetControlHistory: (id: string, options?: ReadOptions) => request<RentalAssetControlEvent[]>(`/rental/v1/asset-controls/${encodeURIComponent(id)}/history`, options),
    assetControlConflicts: (id: string, options?: ReadOptions) => request<{ available: boolean; orders: Array<{ id: string; orderNo: string; status: string }> }>(`/rental/v1/asset-controls/${encodeURIComponent(id)}/conflicts`, options),
    assetControlReceipt: (operationId: string, action: RentalAssetControlEvent["action"] | "save_type", targetId: string) =>
      request<RentalAssetControlReceipt>(`/rental/v1/asset-control-operations/${encodeURIComponent(operationId)}`, { params: { action, targetId } }),
    createAssetControl: (data: CreateRentalAssetControlRequest) => request<RentalAssetControlReceipt>("/rental/v1/asset-controls", { method: "post", data }),
    emergencyAssetControl: (data: EmergencyRentalAssetControlRequest) => request<RentalAssetControlReceipt>("/rental/v1/asset-controls/emergency", { method: "post", data }),
    changeAssetControl: (id: string, action: "extend" | "cancel" | "release", data: RentalAssetControlCommand | ExtendRentalAssetControlRequest) =>
      request<RentalAssetControlReceipt>(`/rental/v1/asset-controls/${encodeURIComponent(id)}/${action}`, { method: "post", data }),
    saveAssetControlType: (data: SaveRentalAssetControlTypeRequest) => request<RentalAssetControlReceipt>("/rental/v1/asset-control-types", { method: "put", data }),
    assetSchedule: (params: RentalAssetScheduleQuery, options?: ReadOptions) =>
      request<RentalAssetSchedule>("/rental/v1/asset-schedule", { params: { ...params }, ...options }),
    assetStatusHistory: (assetId: string, options?: ReadOptions) =>
      request<RentalAssetStatusHistory[]>(
        "/rental/v1/assets/" + encodeURIComponent(assetId) + "/status-history",
        options,
      ),
    saveAsset: (data: SaveRentalAssetRequest) =>
      request<RentalAsset>(data.id ? "/rental/v1/assets/" + data.id : "/rental/v1/assets", {
        method: data.id ? "put" : "post",
        data,
      }),
    stockBalances: (options?: ReadOptions) =>
      request<RentalStockBalance[]>("/rental/v1/stock-balances", options),
    stockDispositions: workOrders.stockDispositions,
    workOrders: workOrders.workOrders,
    stockLedger: (
      params?: {
        itemGroupId?: string;
        locationId?: string;
        batchNo?: string;
        sourceDocumentNo?: string;
        limit?: number;
      },
      options?: ReadOptions,
    ) => request<RentalStockLedgerEntry[]>("/rental/v1/stock-ledger", { params, ...options }),
    applyStockOperation: (data: RentalStockOperationRequest) =>
      request<RentalStockOperationResult>("/rental/v1/stock-operations", { method: "post", data }),
  };
}
export type RentalCatalogApi = ReturnType<typeof createRentalCatalogApi>;
