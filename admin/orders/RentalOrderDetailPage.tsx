/** Rental 订单详情沿原状态、快照、资金和原操作收据办理，宿主提供当前身份与受控导航。 */
import { useRentalOrderContext, rentalOrderSessionScope, rentalOrderSessionIdentity } from "./page-context";
import { rentalOrderLocation } from "./pages";
import { RecordDisclosure } from "@rental-os/platform-admin/ui";
import { ListSection, SaveButton, Tabs } from "@rental-os/platform-admin/ui";
import { ArrowLeftOutlined, CheckCircleOutlined, MinusCircleOutlined, PlusOutlined, RetweetOutlined, SafetyCertificateOutlined, UploadOutlined } from "@rental-os/platform-admin/ui";
import { RentalCoreOrderStatus, formatRentalMoney, rentalCurrencySymbol, type AdjustRentalInspectionExceptionRequest, type ApplyRentalOrderChangeRequest, type CorrectRentalInspectionUsageRequest, type CreateRentalInspectionRequest, type PreviewRentalOrderChangeRequest, type RecordRentalInspectionExceptionCustomerResponseRequest, type RentalAllocation, type RentalDeliveryAddressSnapshot, type RentalFundingAction, type RentalFundingInstrument, type RentalInspectionTemplate, type RentalOfflinePaymentMethod, type RentalOrderExtension, type RentalOrderExtensionPreview, type RentalOrderFeeReview, type RentalOrderServiceOccurrence, type RentalReservation, type RentalServiceExecutionAction, type UpdateRentalServiceOccurrenceRequest, type RentalWorkOrder, type RentalStockDisposition, type RentalOrderChangePreview } from "@rental-os/rental-core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, Descriptions, InputNumber, Space, Typography } from "antd";
import { App, Modal } from "@rental-os/platform-admin/ui";
import { Checkbox } from "@rental-os/platform-admin/ui";
import { Form } from "@rental-os/platform-admin/ui";
import { Alert, DatePicker, Table, Upload } from "@rental-os/platform-admin/ui";
import { Input } from "@rental-os/platform-admin/ui";
import { ActionButton, Button, DataTableStatus, Select } from "@rental-os/platform-admin/ui";
import type { UploadFile, UploadProps } from "antd";
import dayjs, { type Dayjs } from "dayjs";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import { useLocale } from "@rental-os/platform-admin/locale";
import { CorePage, CorePageActions, type CoreAdminPageAction } from "@rental-os/platform-admin/core";
import { useOrderEditor } from "./useOrderEditor";
import { QueryState } from "@rental-os/platform-admin/ui";
import { ExchangeInspectionPreparationPanel } from "./ExchangeInspectionPreparationPanel";
import { ApprovedEnterpriseExchangePanel } from "./ApprovedEnterpriseExchangePanel";
import { OrderAllocationPanel } from "./OrderAllocationPanel";
import { OrderQuickActionNotice } from "./OrderQuickActionNotice";
import { OrderDocumentsPanel } from "./OrderDocumentsPanel";
import { TableRefreshProvider } from "@rental-os/platform-admin/ui";
import { CarrierShipmentPanel } from "./CarrierShipmentPanel";
import { FEE_REVIEW_TYPE_LABELS, feeReviewStatusText, feeReviewAmountCeiling, feeReviewAmountError, hasPendingFeeReview } from "./orderFeeReview";
import { OrderDetailSummary, OrderMoney } from "./OrderDetailSummary";
import { detailResourceLabels, detailChargeLabels, knownMoney } from "./orderDetailPresentation";
import { OrderFundingPanel } from "./OrderFundingPanel";
import detailStyles from "./OrderDetail.module.css";
import { serviceOccurrenceNetAmount, serviceOccurrenceOriginText } from "./orderServiceOccurrence";
import { createRentalServiceExecutionReferences, type ServiceExecutionReference } from "./service-execution-reference";
import { createRentalReturnReferences } from "./return-operation-reference";


function serviceReferenceStorage() {
  try { return window.sessionStorage; } catch { return undefined; }
}

type ServiceExecutionValues = { executedQuantity?: number; result?: string; reason?: string; customerConfirmed?: boolean;
  refundAmount?: number; compensationAmount?: number; evidenceAttachments?: string };
type ServiceExecutionCommand = { reference: ServiceExecutionReference; epoch: number; data: UpdateRentalServiceOccurrenceRequest; uncertain?: boolean };

type FundingOperation = {
  instrument: RentalFundingInstrument;
  action: RentalFundingAction;
  realDeposit?: boolean;
};

type ExceptionReviewValues = { decision: "approved" | "rejected"; approvedChargeAmount?: number; waiverDecision?: "covered" | "excluded"; liability?: "customer" | "normal_wear" | "lessor" | "third_party" | "undetermined"; incidentAt?: string; incidentBasis?: string; waiverOccurrenceId?: string; reason: string };

type PostPickupExchangeFormValues = {
  orderLineId: string;
  allocationId: string;
  replacementItemGroupId: string;
  replacementAssetId?: string;
  replacementPricingGroupId?: string;
  priceBasis: "original_order_price" | "replacement_current_price";
  originalDisposition: "return_to_warehouse" | "off_shelf";
  cancelServiceOccurrenceIds?: string[];
  services?: Array<{ serviceId: string; quantity: number; serviceLocationId: string; scheduledStartAt: Dayjs; scheduledEndAt: Dayjs }>;
  condition: string;
  pickupTemplateId?: string;
  pickupResults?: Record<string, unknown>;
  pickupAttachmentsText?: string;
  pickupCustomerConfirmed?: boolean;
  reason: string;
  customerConfirmed: boolean;
};

const exchangeServiceSelections = (values: PostPickupExchangeFormValues) => values.services?.map(row => ({
  serviceId: row.serviceId, quantity: row.quantity, serviceLocationId: row.serviceLocationId,
  scheduledStartAt: row.scheduledStartAt.toISOString(), scheduledEndAt: row.scheduledEndAt.toISOString()
}));

const FUNDING_ACTION_LABELS: Record<RentalFundingAction, string> = {
  initiate: "发起",
  append: "追加",
  capture: "抵扣",
  refund: "退款",
  release: "释放",
  fail: "记录失败"
};

const FUNDING_INSTRUMENT_LABELS: Record<RentalFundingInstrument, string> = {
  rental: "租金与费用",
  deposit: "押金",
  preauthorization: "预授权"
};

const MEMBERSHIP_BENEFIT_LABELS: Record<string, string> = {
  rental_discount: "租金减免",
  service_benefit: "服务减免",
  deposit_reduction: "押金减免",
  preauth_reduction: "预授权减免",
  priority_reservation: "配货优先",
  quote_validity_extension: "报价有效期"
};

const SERVICE_EXECUTION_STATUS_LABELS: Record<NonNullable<RentalOrderServiceOccurrence["executionStatus"]>, string> = {
  not_started: "未开始",
  in_progress: "执行中",
  completed: "已完成",
  cancelled: "已取消",
  failed: "执行失败",
  no_show: "未到场"
};

const OFFLINE_PAYMENT_METHOD_LABELS: Record<RentalOfflinePaymentMethod, string> = {
  offline_cash: "线下现金",
  offline_transfer: "线下转账",
};

const SERVICE_EXECUTION_ORDER_STATUSES = [
  RentalCoreOrderStatus.ReadyForPickup,
  RentalCoreOrderStatus.Renting,
  RentalCoreOrderStatus.Settling
];

const SERVICE_START_ORDER_STATUSES = [
  RentalCoreOrderStatus.ReadyForPickup,
  RentalCoreOrderStatus.Renting
];

// B13 页面装配仅保留入口；服务端能力交付前不得由本地页面开关启用。
// 该常量不是租户权限或授权依据，后续应由服务端能力投影替换。

const serviceOccurrenceTotalQuantity = (row: RentalOrderServiceOccurrence) => Number.isInteger(row.quantity) && row.quantity > 0 ? row.quantity : 1;
const serviceOccurrenceExecutedQuantity = (row: RentalOrderServiceOccurrence) => Math.min(
  serviceOccurrenceTotalQuantity(row),
  Number.isInteger(row.executedQuantity) && row.executedQuantity !== undefined && row.executedQuantity >= 0 ? row.executedQuantity : 0
);
const serviceOccurrenceRemainingQuantity = (row: RentalOrderServiceOccurrence) => Math.max(0, serviceOccurrenceTotalQuantity(row) - serviceOccurrenceExecutedQuantity(row));

export function RentalOrderDetailPage() {
  const { id = "" } = useParams();
  const { session, runtime } = useRentalOrderContext();
  // 路由复用时，订单与实际身份范围共同释放旧浮层和草稿。
  return <RentalOrderDetailContent key={JSON.stringify([id, rentalOrderSessionIdentity(session, runtime.currentSessionEpoch())])} />;
}

function RentalOrderDetailContent() {
  const { id = "" } = useParams();
  const context = useRentalOrderContext();
  const { api: rentalCoreApi, runtime, navigation } = context;
  const queryScope = rentalOrderSessionIdentity(context.session, context.runtime.currentSessionEpoch());
  const { OrderFactsEntry } = context.components;
  const { currentSessionEpoch } = runtime;
  const currentServiceExecutionScope = () => rentalOrderSessionScope(context.getSession());
  const { clearServiceExecutionReference, readServiceExecutionReference, retainServiceExecutionReference } =
    useMemo(() => createRentalServiceExecutionReferences(context.references), [context.references]);
  const { clearReturnOperation, readReturnOperation, retainReturnOperation } =
    useMemo(() => createRentalReturnReferences(context.references), [context.references]);
  const { message, modal } = App.useApp();
  const { t, locale } = useLocale();
  const queryClient = useQueryClient();
  const hasPermission = context.session.hasPermission;
  const canViewFunding = hasPermission("rental-os:order:view") || hasPermission("rental-os:order:settle");
  const canRevealSensitive = hasPermission("rental-os:customer:reveal-sensitive");
  const canSettleFunding = hasPermission("rental-os:order:settle");
  // ORDER-CLOSE-02：裁定「该收/该退多少」与实际动钱是两个权限。只有裁定权的人看得到
  // 审核按钮但看不到收退款按钮；只有资金权的人反之。两者都不给的账号只能查看。
  const WORK_ORDER_STATUS_LABELS: Record<string, { label: string; color: string }> = { pending: { label: "待处理", color: "default" }, in_progress: { label: "处理中", color: "processing" }, pending_review: { label: "待验收", color: "warning" }, completed: { label: "已完成", color: "success" }, rejected: { label: "验收驳回", color: "error" }, cancelled: { label: "已取消", color: "default" } };
  const canViewWorkOrders = hasPermission("rental-core:maintenance:view");
  const canViewDispositions = canViewWorkOrders || hasPermission("rental-core:asset:view") || hasPermission("rental-core:asset:manage");
  const canReviewFees = hasPermission("rental-os:order:fee-review");
  const canOperate = hasPermission("rental-os:order:operate");
  const canPickup = canOperate || hasPermission("rental-os:order:pickup");
  const canReturn = canOperate || hasPermission("rental-os:order:return");
  const canExtend = canOperate || hasPermission("rental-os:order:extend");
  const canCancel = canOperate || hasPermission("rental-os:order:cancel");
  const [detailView, setDetailView] = useState({ id, tab: "fulfillment" });
  const [operationSession, setOperationSession] = useState<{ id: string; token?: string }>();
  const operationToken = operationSession?.id === id ? operationSession.token : sessionStorage.getItem(`rental-operation:${id}`) ?? undefined;
  const setOperationToken = (token?: string) => { if (token) sessionStorage.setItem(`rental-operation:${id}`, token); else sessionStorage.removeItem(`rental-operation:${id}`); setOperationSession({ id, token }); };
  const [inspection, setInspection] = useState<RentalInspectionTemplate>();
  const [carrierEvidenceFiles, setCarrierEvidenceFiles] = useState<UploadFile<{ id: string; mimeType: string }>[]>([]);
  const [inspectionReturnItems, setInspectionReturnItems] = useState<Array<{ allocationId: string; quantity: number }>>();
  const [inspectionClosing, setInspectionClosing] = useState(false);
  const [inspectionPreparing, setInspectionPreparing] = useState(false);
  const previewRequests = useRef(new Map<string, Promise<unknown>>());
  function runPreview(editorKey: string, preview: () => Promise<unknown>) {
    if (previewRequests.current.has(editorKey)) return;
    // 原按钮保留原呈现，校验期间也共用本次编辑的试算，避免重复派发。
    const request = Promise.resolve().then(preview);
    previewRequests.current.set(editorKey, request);
    void request.catch(() => undefined).finally(() => {
      if (previewRequests.current.get(editorKey) === request) previewRequests.current.delete(editorKey);
    });
  }
  const inspectionPreparation = useRef<{ key: string; request: Promise<boolean> } | undefined>(undefined);
  const inspectionActive = useRef(true);
  const inspectionIsCurrent = () => inspectionActive.current
    && queryScope === rentalOrderSessionIdentity(context.getSession(), currentSessionEpoch());
  useLayoutEffect(() => {
    inspectionActive.current = true;
    return () => { inspectionActive.current = false; };
  }, []);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [noShowOpen, setNoShowOpen] = useState(false);
  const [substitution, setSubstitution] = useState<{ orderLineId: string; fromItemGroupId: string }>();
  const [partialReturnOpen, setPartialReturnOpen] = useState(false);
  const [fundingOperation, setFundingOperation] = useState<FundingOperation>();
  const [exceptionReview, setExceptionReview] = useState<{ inspectionId: string; exceptionIndex: number; description: string; suggested?: number }>();
  const [exceptionCustomerResponse, setExceptionCustomerResponse] = useState<{ inspectionId: string; exceptionIndex: number; description: string; status?: string }>();
  const [exceptionAdjustment, setExceptionAdjustment] = useState<{ inspectionId: string; exceptionIndex: number; description: string; current: number; suggested?: number }>();
  const [usageCorrection, setUsageCorrection] = useState<{ inspectionId: string; fieldCode: string; stage: "pickup" | "return"; current: number; baseline?: number }>();
  const [feeReview, setFeeReview] = useState<RentalOrderFeeReview>();
  const [feeReviewForm] = Form.useForm<{ decision: "approved" | "rejected"; amount?: number; reason: string }>();
  const [inspectionForm] = Form.useForm<Record<string, unknown> & { exceptionCode?: string; exceptionDescription?: string; exceptionChargeAmount?: number }>();
  const [cancelForm] = Form.useForm<{ reason: string }>();
  const [noShowForm] = Form.useForm<{ reason: string }>();
  const [substitutionForm] = Form.useForm<{ toItemGroupId: string }>();
  const [partialReturnForm] = Form.useForm<{ items: Array<{ allocationId: string; quantity: number }> }>();
  const [fundingForm] = Form.useForm<{ amount?: number; reason: string; failureCode?: string; paymentMethod?: RentalOfflinePaymentMethod; sourceEventId?: string; evidenceFileAssetId?: string; confirmed?: boolean }>();
  const [exceptionReviewForm] = Form.useForm<ExceptionReviewValues>();
  const [exceptionCustomerResponseForm] = Form.useForm<RecordRentalInspectionExceptionCustomerResponseRequest>();
  const [exceptionAdjustmentForm] = Form.useForm<AdjustRentalInspectionExceptionRequest>();
  const [usageCorrectionForm] = Form.useForm<{ correctedCurrent: number; reason: string; evidenceAttachments?: string }>();
  const [extensionOpen, setExtensionOpen] = useState(false);
  const [extensionRefundReview, setExtensionRefundReview] = useState<RentalOrderExtension>();
  const [partialCancelOpen, setPartialCancelOpen] = useState(false);
  const [partialCancelPreview, setPartialCancelPreview] = useState<Awaited<ReturnType<typeof rentalCoreApi.previewPartialLineCancellation>>>();
  const [postPickupExchangeOpen, setPostPickupExchangeOpen] = useState(false);
  const [postPickupExchangePreview, setPostPickupExchangePreview] = useState<RentalOrderChangePreview>();
  const [exchangeTarget, setExchangeTarget] = useState<{ exchangeOrderLineId: string; replacementItemGroupId: string }>();
  const serviceAuthUser = context.session.user;
  const serviceAuthWorkspace = context.session.currentWorkspaceId;
  const serviceAuthVerified = context.session.sessionVerified;
  const serviceScope = serviceAuthVerified && serviceAuthWorkspace && serviceAuthUser?.id ? currentServiceExecutionScope() : "";
  const serviceEpoch = currentSessionEpoch();
  const [serviceExecution, setServiceExecution] = useState<{ occurrence: RentalOrderServiceOccurrence; action: RentalServiceExecutionAction;
    orderId: string; operationKey: string; scope: string; epoch: number }>();
  const serviceExecutionCommand = useRef<ServiceExecutionCommand | undefined>(undefined);
  const [serviceReference, setServiceReference] = useState<{ scope: string; orderId: string; pending: ServiceExecutionReference | null; blocked: boolean }>();
  const serviceReferenceReady = serviceReference?.scope === serviceScope && serviceReference.orderId === id;
  const servicePendingReference = serviceReferenceReady ? serviceReference.pending : null;
  const serviceReferenceBlocked = !serviceReferenceReady || serviceReference.blocked;
  const serviceOwner = useRef({ id, scope: serviceScope, epoch: serviceEpoch });
  serviceOwner.current = { id, scope: serviceScope, epoch: serviceEpoch };
  const serviceCommandIsCurrent = (reference: Pick<ServiceExecutionReference, "orderId" | "scope">, epoch: number) => serviceOwner.current.id === reference.orderId
    && serviceOwner.current.scope === reference.scope && serviceOwner.current.epoch === epoch
    && currentSessionEpoch() === epoch && currentServiceExecutionScope() === reference.scope;
  useEffect(() => {
    serviceExecutionCommand.current = undefined;
    setServiceExecution(undefined);
    serviceOwner.current = { id, scope: serviceScope, epoch: serviceEpoch };
    setServiceReference({ scope: serviceScope, orderId: id, ...readServiceExecutionReference(serviceReferenceStorage(), serviceScope, id) });
    return () => { serviceOwner.current = { id: "", scope: "", epoch: -1 }; };
  }, [id, serviceScope, serviceEpoch, serviceAuthUser, serviceAuthWorkspace, serviceAuthVerified]);
  const [serviceRefund, setServiceRefund] = useState<RentalOrderServiceOccurrence>();
  const [revealedDeliveryAddress, setRevealedDeliveryAddress] = useState<{ orderId: string; snapshot: RentalDeliveryAddressSnapshot }>();
  const [extensionRefundForm] = Form.useForm<{ decision: "approved" | "rejected"; reason: string }>();
  const [partialCancelForm] = Form.useForm<ApplyRentalOrderChangeRequest>();
  const [postPickupExchangeForm] = Form.useForm<PostPickupExchangeFormValues>();
  // 试算结果单独存：金额要先摆给运营/客户确认，确认后才提交申请。
  const [extensionPreview, setExtensionPreview] = useState<RentalOrderExtensionPreview>();
  const [extensionForm] = Form.useForm<{ newEndAt: Dayjs; memo?: string }>();
  const [serviceExecutionForm] = Form.useForm<ServiceExecutionValues>();
  const [serviceRefundForm] = Form.useForm<{ reason: string; paymentMethod?: RentalOfflinePaymentMethod }>();
  const order = useQuery({ queryKey: ["rental-core", "order", id, queryScope], queryFn: ({ signal }) => rentalCoreApi.order(id, { signal }), enabled: Boolean(id) });
  useEffect(() => {
    if (!order.data || order.isFetching) return;
    for (const kind of ["partial", "inspection"] as const) {
      const reference = readReturnOperation(serviceReferenceStorage(), serviceScope, id, kind).pending;
      if (reference && order.data.allocations.some(row => row.status === "returned" && row.metadata?.returnReceipt?.batchId === reference.key)) {
        clearReturnOperation(serviceReferenceStorage(), reference);
        // A receipt discovered after a lost response ends that editor too;
        // keeping its old quantity visible would turn Retry into another batch.
        if (kind === "partial") { setPartialReturnOpen(false); partialReturnForm.resetFields(); }
        else { setInspection(undefined); setInspectionReturnItems(undefined); inspectionForm.resetFields(); }
      }
    }
  }, [order.data, order.isFetching, serviceScope, id, partialReturnForm, inspectionForm]);
  const profile = useQuery({ queryKey: ["rental-core", "profile", queryScope], queryFn: ({ signal }) => rentalCoreApi.profile({ signal }) });
  const templates = useQuery({ queryKey: ["rental-core", "templates", id, queryScope], queryFn: ({ signal }) => rentalCoreApi.inspectionTemplates(undefined, id, { signal }), enabled: Boolean(id) });
  const carrierShipment = useQuery({ queryKey: ["rental-core", "carrier-shipment", id, queryScope], queryFn: ({ signal }) => rentalCoreApi.carrierShipmentEvents(id, { signal }), enabled: Boolean(id && order.data?.fulfillmentMode === "carrier_shipping") });
  const groups = useQuery({ queryKey: ["rental-core", "groups", queryScope], queryFn: ({ signal }) => rentalCoreApi.itemGroups({ signal }) });
  const pricingGroups = useQuery({ queryKey: ["rental-core", "pricing-groups", queryScope], queryFn: ({ signal }) => rentalCoreApi.pricingGroups({ signal }), enabled: postPickupExchangeOpen });
  const exchangeAssetCandidates = useQuery({
    queryKey: ["rental-core", "order", id, "exchange-candidates", exchangeTarget, queryScope],
    queryFn: ({ signal }) => rentalCoreApi.allocationCandidates(id, exchangeTarget, { signal }),
    enabled: postPickupExchangeOpen && Boolean(exchangeTarget)
  });
  const exchangeServices = useQuery({ queryKey: ["rental-core", "order", id, "exchange-services", queryScope],
    queryFn: ({ signal }) => rentalCoreApi.exchangeServiceOptions(id, { signal }), enabled: postPickupExchangeOpen && canOperate });
  const businessSettings = useQuery({ queryKey: ["rental-core", "business-settings", queryScope], queryFn: ({ signal }) => rentalCoreApi.businessSettings({ signal }) });
  const offlinePaymentMethods = useMemo<RentalOfflinePaymentMethod[]>(() => businessSettings.data?.payment.enabledMethods?.filter((method): method is RentalOfflinePaymentMethod => method === "offline_cash" || method === "offline_transfer") ?? ["offline_cash", "offline_transfer"], [businessSettings.data?.payment.enabledMethods]);
  const funding = useQuery({ queryKey: ["rental-core", "order", id, "funding", queryScope], queryFn: ({ signal }) => rentalCoreApi.fundingEvents(id, { signal }), enabled: Boolean(id) && canViewFunding });
  const inspections = useQuery({ queryKey: ["rental-core", "order", id, "inspections", queryScope], queryFn: ({ signal }) => rentalCoreApi.inspections(id, { signal }), enabled: Boolean(id) });
  const extensions = useQuery({ queryKey: ["rental-core", "order", id, "extensions", queryScope], queryFn: ({ signal }) => rentalCoreApi.orderExtensions(id, { signal }), enabled: Boolean(id) });
  const changes = useQuery({ queryKey: ["rental-core", "order", id, "changes", queryScope], queryFn: ({ signal }) => rentalCoreApi.orderChanges(id, { signal }), enabled: Boolean(id) });
  const refresh = async () => { await Promise.all([queryClient.invalidateQueries({ queryKey: ["rental-core", "order", id] }), queryClient.invalidateQueries({ queryKey: ["rental-core", "orders"] })]); };
  useEffect(() => {
    // Modal 挂载后再清空表单，避免在 Form 尚未连接时 resetFields 产生运行时告警。
    if (inspection) {
      inspectionForm.resetFields();
      if (inspection.stage === "pickup" && order.data?.fulfillmentMode === "carrier_shipping") {
        inspectionForm.setFieldValue("carrierActualAt", dayjs());
      }
    }
  }, [inspection, inspectionForm, order.data?.fulfillmentMode]);
  useEffect(() => {
    // Form.List 所在的 Modal 是按需挂载的，必须等它打开后再写初始行，
    // 否则 Ant Design 会报 form instance 尚未连接到 Form。
    if (partialReturnOpen) partialReturnForm.setFieldsValue({ items: [{ allocationId: "", quantity: 1 }] });
  }, [partialReturnOpen, partialReturnForm]);
  useEffect(() => {
    if (fundingOperation) fundingForm.setFieldsValue({ paymentMethod: offlinePaymentMethods[0] ?? "offline_cash" });
  }, [fundingOperation, fundingForm, offlinePaymentMethods]);
  useEffect(() => {
    if (serviceRefund) serviceRefundForm.setFieldsValue({ paymentMethod: offlinePaymentMethods[0] ?? "offline_cash" });
  }, [serviceRefund, serviceRefundForm, offlinePaymentMethods]);
  const operationLock = useMutation({ mutationFn: (type: "acquire" | "release") => rentalCoreApi.operationLock(id, type, operationToken), onSuccess: async (result) => { setOperationToken(result.token); await refresh(); }, onError: (e: Error) => message.error(e.message) });
  const revealDeliveryAddress = useMutation({
    mutationFn: () => rentalCoreApi.revealOrderDeliveryAddress(id),
    onSuccess: (snapshot) => setRevealedDeliveryAddress({ orderId: id, snapshot }),
    onError: (error: Error) => message.error(error.message || t("查看完整收件电话失败"))
  });
  const closeInspection = async () => {
    if (inspectionClosing || inspect.isPending) return;
    setInspectionClosing(true);
    try {
      if (operationToken) {
        await rentalCoreApi.operationLock(id, "release", operationToken);
        setOperationToken(undefined);
        await refresh();
      } else {
        setOperationToken(undefined);
      }
      inspectionForm.resetFields();
      setInspection(undefined);
      setInspectionReturnItems(undefined);
      setCarrierEvidenceFiles([]);
    } catch (error) {
      // 释放失败时保留 token 和表单，避免界面关闭后订单仍被本账号锁住，
      // 也避免误导操作员以为已经结束办理。
      message.error((error as Error).message || t("结束办理失败，请重试"));
    } finally {
      setInspectionClosing(false);
    }
  };
  const beginInspection = (stage: "pickup" | "return", returnItems?: Array<{ allocationId: string; quantity: number }>): Promise<boolean> => {
    const key = JSON.stringify([stage, returnItems]);
    const pending = inspectionPreparation.current;
    if (pending) return pending.key === key ? pending.request : Promise.resolve(false);
    if (!inspectionIsCurrent()) return Promise.resolve(false);
    const allocationIds = returnItems?.map(item => item.allocationId) ?? (detail?.allocations ?? [])
      .filter(row => row.status === "picked_up" || row.status === "locked").map(row => row.id);
    const candidates = templates.data?.filter(item => item.stage === stage && item.enabled
      && (stage !== "return" || item.allocationIds === undefined
        || allocationIds.length > 0 && allocationIds.every(allocationId => item.allocationIds!.includes(allocationId)))) ?? [];
    if (candidates.length !== 1) {
      message.error(t(candidates.length ? "本批商品存在多个检查模板，请先核对检查依据" : "未配置唯一有效的交接检查模板；不同换货依据的商品请分批检查"));
      return Promise.resolve(false);
    }
    const template = candidates[0];
    // 同批检查共用准备请求，每个等待点复验当前页面身份。
    const request = Promise.resolve().then(async () => {
      if (!inspectionIsCurrent()) return false;
      try {
        const result = await rentalCoreApi.operationLock(id, "acquire", operationToken);
        if (!inspectionIsCurrent()) return false;
        setOperationToken(result.token);
        await refresh();
        if (!inspectionIsCurrent()) return false;
        setInspectionReturnItems(returnItems);
        setCarrierEvidenceFiles([]);
        setInspection(template);
        return true;
      } catch {
        if (inspectionIsCurrent()) message.error(t("其他人员正在办理，或订单状态已变化，请刷新后重试"));
        return false;
      }
    });
    inspectionPreparation.current = { key, request };
    setInspectionPreparing(true);
    void request.finally(() => {
      if (inspectionPreparation.current?.request === request) {
        inspectionPreparation.current = undefined;
        if (inspectionIsCurrent()) setInspectionPreparing(false);
      }
    }).catch(() => undefined);
    return request;
  };
  const action = useMutation({ mutationFn: (type: "confirm" | "allocate") => type === "confirm" ? rentalCoreApi.confirmOrder(id) : rentalCoreApi.allocateOrder(id), onSuccess: async () => { await refresh(); message.success(t("订单状态已更新")); }, onError: () => message.error(t("操作失败，请检查状态、库存或优惠券")) });
  const cancel = useMutation({ mutationFn: (values: { reason: string }) => rentalCoreApi.cancelOrder(id, values), onSuccess: async () => { setCancelOpen(false); cancelForm.resetFields(); await refresh(); message.success(t("订单已取消，费用和优惠券状态已更新")); }, onError: () => message.error(t("取消失败，请检查规则与订单状态")) });
  const expirePending = useMutation({ mutationFn: () => rentalCoreApi.expirePendingOrder(id), onSuccess: async () => { await refresh(); message.success(t("待支付占用已超时取消，库存、服务容量和优惠已释放")); }, onError: (error: Error) => message.error(error.message || t("处理失败：订单可能尚未全部到期或已被其他操作改变")) });
  const markPickupOverdue = useMutation({
    mutationFn: () => rentalCoreApi.markPickupOverdue(id),
    onSuccess: async () => { await refresh(); message.success(t("订单已进入待确认爽约")); },
    onError: (error: Error) => message.error(error.message || t("进入待确认爽约失败"))
  });
  const sendNoShowNotice = useMutation({
    mutationFn: () => rentalCoreApi.sendNoShowNotice(id),
    onSuccess: async () => { await refresh(); message.success(t("客户通知记录已保存")); },
    onError: (error: Error) => message.error(error.message || t("通知记录失败，请先配置待确认爽约通知模板"))
  });
  const confirmNoShow = useMutation({
    mutationFn: (values: { reason: string }) => rentalCoreApi.confirmNoShow(id, values),
    onSuccess: async () => { setNoShowOpen(false); noShowForm.resetFields(); await refresh(); message.success(t("订单已确认爽约，资源和优惠占用已释放")); },
    onError: (error: Error) => message.error(error.message || t("确认爽约失败"))
  });
  const resumePickup = useMutation({
    mutationFn: () => rentalCoreApi.resumePickup(id, { reason: "客户返回领取，恢复为待领取" }),
    onSuccess: async () => { await refresh(); message.success(t("订单已恢复为待领取")); },
    onError: (error: Error) => message.error(error.message || t("恢复领取失败，请检查资产与库存是否仍可用"))
  });
  const handover = useMutation({ mutationFn: async (stage: "pickup" | "return") => { const token = operationToken ?? (await rentalCoreApi.operationLock(id, "acquire")).token; setOperationToken(token); return rentalCoreApi.handoverOrder(id, stage, token); }, onSuccess: async () => { setOperationToken(undefined); await refresh(); message.success(t("交接已完成")); }, onError: () => message.error(t("当前规则要求检查，或订单状态不允许直接交接")) });
  const settle = useMutation({ mutationFn: () => rentalCoreApi.settleOrder(id), onSuccess: async () => { await refresh(); await queryClient.invalidateQueries({ queryKey: ["rental-core", "order", id, "funding"] }); message.success(t("订单已结算并关闭")); }, onError: () => message.error(t("结算失败，请先处理全部押金和预授权余额")) });
  const substitute = useMutation({ mutationFn: (values: { toItemGroupId: string }) => rentalCoreApi.substituteBundleComponent(id, { ...substitution!, toItemGroupId: values.toItemGroupId }), onSuccess: async () => { setSubstitution(undefined); substitutionForm.resetFields(); await refresh(); message.success(t("套装组成已替换并重新预占")); }, onError: () => message.error(t("替换失败，请检查替代组、订单状态和候选库存")) });
  // Clear only after the original server receipt; a lost response keeps the
  // same batch across manual retries, modal close and page reload.
  const partialReturn = useMutation({ mutationFn: async (input: { items: Array<{ allocationId: string; quantity: number }> }) => {
    const scope = currentServiceExecutionScope(), epoch = currentSessionEpoch();
    const reference = await retainReturnOperation(serviceReferenceStorage(), scope, id, "partial", input);
    if (!serviceCommandIsCurrent({ orderId: id, scope }, epoch)) throw new Error(t("订单或登录范围已变化，请核对原归还批次"));
    const result = await rentalCoreApi.partialReturnOrder(id, { ...input, batchNo: reference.key }, operationToken);
    clearReturnOperation(serviceReferenceStorage(), reference);
    return result;
  }, onSuccess: async () => { setPartialReturnOpen(false); setOperationToken(undefined); await refresh(); message.success(t("部分归还已完成，剩余项目继续在租")); }, onError: (error: Error) => message.error(error.message || t("部分归还结果待核对，请保留原批次内容重试")) });
  const inspect = useMutation({
    mutationFn: async (values: Record<string, unknown> & { attachments?: string[]; attachmentsText?: string; exceptions?: CreateRentalInspectionRequest["exceptions"]; carrierActualAt?: Dayjs }) => {
      const { attachments, attachmentsText, exceptions, carrierActualAt, ...results } = values;
      const typedAttachments = [
        ...(attachments ?? []),
        ...(attachmentsText?.split(/[\n,]/u).map((item) => item.trim()).filter(Boolean) ?? []),
        ...carrierEvidenceFiles.filter((file) => file.status === "done").map((file) => file.response?.id).filter((assetId): assetId is string => Boolean(assetId))
      ];
      const input = {
        templateId: inspection!.id, results, returnItems: inspectionReturnItems,
        attachments: [...new Set(typedAttachments)], exceptions,
        carrierActualAt: carrierActualAt?.toISOString()
      };
      const scope = currentServiceExecutionScope(), epoch = currentSessionEpoch();
      const reference = inspectionReturnItems?.length
        ? await retainReturnOperation(serviceReferenceStorage(), scope, id, "inspection", input) : undefined;
      if (reference && !serviceCommandIsCurrent(reference, epoch)) throw new Error(t("订单或登录范围已变化，请核对原归还批次"));
      const result = await rentalCoreApi.createInspection(id, { ...input, returnBatchNo: reference?.key }, operationToken);
      if (reference) clearReturnOperation(serviceReferenceStorage(), reference);
      return result;
    },
    onSuccess: async () => {
      const wasPartialReturn = Boolean(inspectionReturnItems?.length);
      inspectionForm.resetFields(); setInspection(undefined); setInspectionReturnItems(undefined); setCarrierEvidenceFiles([]); setOperationToken(undefined);
      await Promise.all([refresh(), queryClient.invalidateQueries({ queryKey: ["rental-core", "order", id, "inspections"] }), queryClient.invalidateQueries({ queryKey: ["rental-core", "work-orders", id] }), queryClient.invalidateQueries({ queryKey: ["rental-core", "stock-dispositions", id] }), queryClient.invalidateQueries({ queryKey: ["rental-core", "carrier-shipment", id] })]);
      message.success(wasPartialReturn ? t("本批归还检查已保存，剩余项目继续在租") : t("检查记录已保存；异常建议须由结算人员审核后才计费"));
    },
    onError: (error: Error) => message.error(error.message || t("检查提交失败"))
  });
  const carrierEvidenceUploadRequest: UploadProps["customRequest"] = async (options) => {
    try {
      const file = options.file as File;
      const session = await rentalCoreApi.createCarrierEvidenceUploadSession(id, { fileName: file.name, mimeType: file.type, sizeBytes: file.size, idempotencyKey: crypto.randomUUID() });
      if (session.mode === "provider") {
        if (!session.uploadUrl) throw new Error(t("文件平台未返回上传地址"));
        const uploaded = await fetch(session.uploadUrl, { method: "PUT", headers: session.uploadHeaders, body: file });
        if (!uploaded.ok) throw new Error(t("承运凭证上传失败"));
      }
      const asset = await rentalCoreApi.completeCarrierEvidenceUpload(id, session.sessionId);
      options.onSuccess?.({ id: asset.id, mimeType: asset.mimeType });
    } catch (error) {
      options.onError?.(error instanceof Error ? error : new Error(t("承运凭证上传失败")));
    }
  };
  const fundingAction = useMutation({
    mutationFn: async (values: { amount?: number; reason: string; failureCode?: string; paymentMethod?: RentalOfflinePaymentMethod; sourceEventId?: string; evidenceFileAssetId?: string; confirmed?: boolean }) => {
      const operation = fundingOperation!;
      if (operation.realDeposit) {
        if (!values.confirmed || !values.sourceEventId || !values.evidenceFileAssetId) throw new Error(t("须确认实际线下处置并填写原实收和凭证"));
        const input = { instrument: "deposit" as const, amount: Number(values.amount), reason: values.reason,
          paymentMethod: operation.action === "refund" ? values.paymentMethod : undefined,
          offlineDeposit: { sourceEventId: values.sourceEventId, evidenceFileAssetId: values.evidenceFileAssetId } };
        const scope = currentServiceExecutionScope(), epoch = currentSessionEpoch();
        const reference = await retainReturnOperation(serviceReferenceStorage(), scope, id, "deposit", { ...input, action: operation.action });
        if (!serviceCommandIsCurrent(reference, epoch)) throw new Error(t("登录或订单范围已变化"));
        const result = operation.action === "capture" ? await rentalCoreApi.captureFunding(id, { ...input, idempotencyKey: reference.key })
          : await rentalCoreApi.refundFunding(id, { ...input, idempotencyKey: reference.key });
        clearReturnOperation(serviceReferenceStorage(), reference);
        return result;
      }
      const idempotencyKey = crypto.randomUUID();
      if (operation.action === "initiate") return rentalCoreApi.initiateFunding(id, { instrument: operation.instrument, idempotencyKey, reason: values.reason, paymentMethod: values.paymentMethod });
      if (operation.action === "release") return rentalCoreApi.releaseFunding(id, { idempotencyKey, reason: values.reason });
      if (operation.action === "fail") return rentalCoreApi.failFunding(id, { instrument: operation.instrument, failureCode: values.failureCode!, idempotencyKey, reason: values.reason, paymentMethod: values.paymentMethod });
      const request = { instrument: operation.instrument, amount: Number(values.amount), idempotencyKey, reason: values.reason, paymentMethod: values.paymentMethod };
      if (operation.action === "append") return rentalCoreApi.appendFunding(id, request);
      if (operation.action === "capture") return rentalCoreApi.captureFunding(id, request);
      return rentalCoreApi.refundFunding(id, request);
    },
    onSuccess: async () => {
      const realDeposit = fundingOperation?.realDeposit;
      setFundingOperation(undefined);
      fundingForm.resetFields();
      await queryClient.invalidateQueries({ queryKey: ["rental-core", "order", id, "funding"] });
      message.success(t(realDeposit ? "线下押金处置及原凭证已记录" : "模拟资金事件已记录"));
    },
    onError: () => message.error(t("操作失败，请检查当前余额、动作顺序和订单范围"))
  });
  const refreshExtensions = async () => { await Promise.all([refresh(), queryClient.invalidateQueries({ queryKey: ["rental-core", "order", id, "extensions"] })]); };
  const refreshChanges = async () => { await Promise.all([refresh(), queryClient.invalidateQueries({ queryKey: ["rental-core", "order", id, "changes"] }), queryClient.invalidateQueries({ queryKey: ["rental-core", "order", id, "funding"] })]); };
  /**
   * 费用裁定。落账口径由服务端决定，这里只提交结论：
   * 已知建议额不能超额；待核定必须显式输入并受原快照上限约束，原因必填。
   * 成功后同时刷新订单与资金余额——裁定会改应收，但**不会**产生实际收退款。
   */
  const decideFeeReview = useMutation({
    mutationFn: (values: { decision: "approved" | "rejected"; amount?: number; reason: string }) =>
      rentalCoreApi.reviewOrderFeeReview(id, feeReview!.id, {
        decision: values.decision,
        reason: values.reason,
        amount: values.decision === "approved" && values.amount !== undefined ? Number(values.amount) : undefined
      }),
    onSuccess: async (_data, values) => {
      setFeeReview(undefined);
      feeReviewForm.resetFields();
      await Promise.all([refresh(), queryClient.invalidateQueries({ queryKey: ["rental-core", "order", id, "funding"] })]);
      // ORDER-CLOSE-02：批准只代表核定金额，不等于实际收退款；驳回也必须明确显示为驳回，
      // 不能复用“批准”文案让操作员误以为已经产生资金事件。
      message.success(t(values.decision === "approved"
        ? "费用已批准：应收/应退已按核定金额调整，实际收退款仍需在资金区单独办理"
        : "费用已驳回：该费用不按本次事项计入，实际收退款仍需按资金事件办理"));
    },
    onError: async (error: Error) => {
      // 冲突多半是已被他人裁定或被新续租替代：刷新到最新状态再让用户重新判断，
      // 不保留一个已经失效的表单。
      await refresh();
      message.error(error.message || t("裁定失败：该事项可能已被处理或已被新的续租替代，请查看最新状态"));
    }
  });
  const extensionPreviewGeneration = useRef(0);
  useEffect(() => () => { extensionPreviewGeneration.current += 1; }, []);
  const invalidateExtensionPreview = () => { extensionPreviewGeneration.current += 1; setExtensionPreview(undefined); };
  const previewExtension = useMutation({
    mutationFn: async (values: { newEndAt: Dayjs }) => {
      const generation = ++extensionPreviewGeneration.current;
      const newEndAt = values.newEndAt.toISOString();
      const data = await rentalCoreApi.previewOrderExtension(id, { newEndAt });
      return { data, generation, newEndAt };
    },
    onSuccess: ({ data, generation, newEndAt }) => {
      if (generation === extensionPreviewGeneration.current && extensionForm.getFieldValue("newEndAt")?.toISOString() === newEndAt) setExtensionPreview(data);
    },
    onError: () => message.error(t("试算失败：请检查新归还时间、后续占用及缓冲、原订单价格与优惠快照"))
  });
  const applyExtension = useMutation({
    mutationFn: (values: { newEndAt: Dayjs; memo?: string }) => {
      if (!extensionPreview || extensionPreview.newEndAt !== values.newEndAt.toISOString()) throw new Error(t("归还时间已变化，请重新试算"));
      return rentalCoreApi.requestOrderExtension(id, { newEndAt: values.newEndAt.toISOString(), memo: values.memo });
    },
    onSuccess: async (data) => {
      setExtensionOpen(false);
      setExtensionPreview(undefined);
      extensionForm.resetFields();
      await refreshExtensions();
      message.success(t(data.extension.status !== "effective" ? "续租申请已创建，补差价后生效" : data.extension.pricingSnapshot?.refundReview ? "续租已生效，负差额待退款审核" : data.extension.payableAmount === 0 ? "续租已生效，无需补款" : "续租已生效，差额记入月结"));
    },
    onError: () => message.error(t("续租失败：请检查订单状态、后续库存占用与规则上限"))
  });
  const payExtension = useMutation({
    mutationFn: (extensionId: string) => rentalCoreApi.payOrderExtension(id, extensionId),
    onSuccess: async () => { await refreshExtensions(); message.success(t("补款已确认，租期与占用已延长")); },
    onError: () => message.error(t("补款确认失败：请检查续租记录状态与订单当前归还时间"))
  });
  const reviewExtensionRefund = useMutation({
    mutationFn: (values: { decision: "approved" | "rejected"; reason: string }) => rentalCoreApi.reviewExtensionRefund(id, extensionRefundReview!.id, values),
    onSuccess: async () => { setExtensionRefundReview(undefined); extensionRefundForm.resetFields(); await refreshExtensions(); message.success(t("退款审核已记录；通过仅核减应收，不代表实际退款到账")); },
    onError: () => message.error(t("审核失败：记录可能已处理或被后续续租替代，请刷新后重试"))
  });
  const reviewException = useMutation({    mutationFn: (values: ExceptionReviewValues) => rentalCoreApi.reviewInspectionException(id, exceptionReview!.inspectionId, exceptionReview!.exceptionIndex, values),
    onSuccess: async () => {
      setExceptionReview(undefined);
      exceptionReviewForm.resetFields();
      await Promise.all([refresh(), queryClient.invalidateQueries({ queryKey: ["rental-core", "order", id, "inspections"] })]);
      message.success(t("检查异常已审核"));
    },
    onError: () => message.error(t("审核失败，请检查订单状态或该异常是否已处理"))
  });
  const previewPartialCancel = useMutation({
    mutationFn: async (values: PreviewRentalOrderChangeRequest) => {
      const editorKey = partialCancelEditor.key;
      const source = JSON.stringify(partialCancelForm.getFieldsValue(["items", "serviceOccurrenceIds", "serviceItems"]));
      const data = await rentalCoreApi.previewPartialLineCancellation(id, values);
      return { data, editorKey, source };
    },
    onSuccess: ({ data, editorKey, source }) => {
      if (partialCancelEditor.isCurrent(editorKey)
        && source === JSON.stringify(partialCancelForm.getFieldsValue(["items", "serviceOccurrenceIds", "serviceItems"])))
        setPartialCancelPreview(data);
    },
    onError: (error: Error) => message.error(error.message || t("部分取消试算失败，请检查订单状态、服务和已生效续租"))
  });
  const applyPartialCancel = useMutation({
    mutationFn: (values: ApplyRentalOrderChangeRequest) => {
      if (!partialCancelPreview) throw new Error(t("请先试算部分取消费用"));
      return rentalCoreApi.applyPartialLineCancellation(id, {
        type: values.serviceOccurrenceIds?.length || values.serviceItems?.length ? "service_cancel" : "partial_line_cancel",
        items: values.items,
        serviceOccurrenceIds: values.serviceOccurrenceIds,
        serviceItems: values.serviceItems,
        reason: values.reason,
        customerConfirmed: values.customerConfirmed,
        expectedUpdatedAt: partialCancelPreview.expectedUpdatedAt
      });
    },
    onSuccess: async () => {
      setPartialCancelOpen(false);
      setPartialCancelPreview(undefined);
      partialCancelForm.resetFields();
      await Promise.all([refresh(), refreshChanges()]);
      message.success(t("订单部分取消已生效，资源与差额记录已更新"));
    },
    onError: (error: Error) => message.error(error.message || t("部分取消失败，请刷新订单后重试"))
  });
  const previewPostPickupExchange = useMutation({
    mutationFn: async (values: PostPickupExchangeFormValues) => {
      const editorKey = postPickupExchangeEditor.key;
      const source = JSON.stringify(postPickupExchangeForm.getFieldsValue(["orderLineId", "allocationId", "replacementItemGroupId",
        "replacementAssetId", "replacementPricingGroupId", "priceBasis", "originalDisposition", "condition", "cancelServiceOccurrenceIds", "services"]));
      const data = await rentalCoreApi.previewPostPickupExchange(id, {
      type: "post_pickup_exchange",
      orderLineId: values.orderLineId,
      allocationId: values.allocationId,
      replacementItemGroupId: values.replacementItemGroupId,
      replacementAssetId: values.replacementAssetId,
      replacementPricingGroupId: values.replacementPricingGroupId,
      priceBasis: values.priceBasis,
      originalDisposition: values.originalDisposition,
      exchangeLocationId: detail?.fulfillmentLocationId,
      cancelServiceOccurrenceIds: values.cancelServiceOccurrenceIds,
      services: exchangeServiceSelections(values),
      inspectionSnapshot: { condition: values.condition.trim(), customerConfirmed: false }
      });
      return { data, editorKey, source };
    },
    onSuccess: ({ data, editorKey, source }) => {
      if (!postPickupExchangeEditor.isCurrent(editorKey)
        || source !== JSON.stringify(postPickupExchangeForm.getFieldsValue(["orderLineId", "allocationId", "replacementItemGroupId",
          "replacementAssetId", "replacementPricingGroupId", "priceBasis", "originalDisposition", "condition", "cancelServiceOccurrenceIds", "services"]))) return;
      postPickupExchangeForm.setFieldsValue({ pickupTemplateId: data.exchange?.pickupInspection?.templates.length === 1
        ? data.exchange.pickupInspection.templates[0].id : undefined, pickupResults: undefined,
        pickupAttachmentsText: undefined, pickupCustomerConfirmed: false });
      setPostPickupExchangePreview(data);
    },
    onError: (error: Error) => message.error(t(error.message || "换货试算失败，请检查订单状态、替换型号和可用资源"))
  });
  const applyPostPickupExchange = useMutation({
    mutationFn: (values: PostPickupExchangeFormValues) => {
      if (!postPickupExchangePreview) throw new Error(t("请先试算换货差额"));
      const requirements = postPickupExchangePreview.exchange?.pickupInspection;
      const template = requirements?.templates.find(row => row.id === values.pickupTemplateId);
      if (requirements?.required && !template) throw new Error(t("请选择新商品领取检查模板"));
      const replacementPickupInspection = template && requirements ? {
        templateId: template.id, templateVersion: template.version, confirmationHash: requirements.confirmationHash,
        results: Object.fromEntries(template.fields.map(field => [field.code, field.type === "photo"
          ? String(values.pickupResults?.[field.code] ?? "").split(/[\n,]/u).map(value => value.trim()).filter(Boolean)
          : values.pickupResults?.[field.code]])),
        attachments: values.pickupAttachmentsText?.split(/[\n,]/u).map(value => value.trim()).filter(Boolean),
        customerConfirmed: values.pickupCustomerConfirmed === true
      } : undefined;
      return rentalCoreApi.applyPostPickupExchange(id, {
        type: "post_pickup_exchange",
        orderLineId: values.orderLineId,
        allocationId: values.allocationId,
        replacementItemGroupId: values.replacementItemGroupId,
        replacementAssetId: values.replacementAssetId,
        replacementPricingGroupId: values.replacementPricingGroupId,
        priceBasis: values.priceBasis,
        originalDisposition: values.originalDisposition,
        exchangeLocationId: detail?.fulfillmentLocationId,
        cancelServiceOccurrenceIds: values.cancelServiceOccurrenceIds,
        services: exchangeServiceSelections(values),
        serviceConfirmationHash: postPickupExchangePreview.exchange?.serviceConfirmationHash,
        replacementPickupInspection,
        inspectionSnapshot: { condition: values.condition.trim(), customerConfirmed: true },
        reason: values.reason.trim(),
        customerConfirmed: true,
        expectedUpdatedAt: postPickupExchangePreview.expectedUpdatedAt
      });
    },
    onSuccess: async () => {
      setPostPickupExchangeOpen(false);
      setPostPickupExchangePreview(undefined);
      setExchangeTarget(undefined);
      postPickupExchangeForm.resetFields();
      await Promise.all([refreshChanges(), queryClient.invalidateQueries({ queryKey: ["rental-core", "templates", id] }),
        queryClient.invalidateQueries({ queryKey: ["rental-core", "order", id, "inspections"] })]);
      message.success(t("换货已生效：新商品已锁定，原商品按所选方式处理，差额进入订单结算"));
    },
    onError: async (error: Error) => {
      setPostPickupExchangePreview(undefined);
      await refresh();
      message.error(t(error.message || "换货失败：订单或替换资源已变化，请刷新并重新试算"));
    }
  });
  const recordExceptionCustomerResponse = useMutation({
    mutationFn: (values: RecordRentalInspectionExceptionCustomerResponseRequest) => rentalCoreApi.recordInspectionExceptionCustomerResponse(id, exceptionCustomerResponse!.inspectionId, exceptionCustomerResponse!.exceptionIndex, values, crypto.randomUUID()),
    onSuccess: async () => {
      setExceptionCustomerResponse(undefined);
      exceptionCustomerResponseForm.resetFields();
      await Promise.all([refresh(), queryClient.invalidateQueries({ queryKey: ["rental-core", "order", id, "inspections"] })]);
      message.success(t("客户确认/申诉记录已保存"));
    },
    onError: (error: Error) => message.error(error.message || t("客户确认/申诉记录失败，请刷新后重试"))
  });
  const adjustException = useMutation({
    mutationFn: (values: AdjustRentalInspectionExceptionRequest) => rentalCoreApi.reReviewInspectionException(
      id,
      exceptionAdjustment!.inspectionId,
      exceptionAdjustment!.exceptionIndex,
      values,
      crypto.randomUUID()
    ),
    onSuccess: async () => {
      setExceptionAdjustment(undefined);
      exceptionAdjustmentForm.resetFields();
      await Promise.all([refresh(), queryClient.invalidateQueries({ queryKey: ["rental-core", "order", id, "inspections"] })]);
      message.success(t("申诉金额已复核，等待客户重新确认"));
    },
    onError: (error: Error) => message.error(error.message || t("申诉金额复核失败，请刷新后重试"))
  });
  const correctUsage = useMutation({
    mutationFn: (values: { correctedCurrent: number; reason: string; evidenceAttachments?: string }) => {
      if (!usageCorrection) throw new Error(t("未选择要修正的使用量读数"));
      const data: CorrectRentalInspectionUsageRequest = {
        fieldCode: usageCorrection.fieldCode,
        correctedCurrent: Number(values.correctedCurrent),
        reason: values.reason,
        evidenceAttachments: values.evidenceAttachments?.split(/[\n,]/u).map((item) => item.trim()).filter(Boolean)
      };
      return rentalCoreApi.correctInspectionUsage(id, usageCorrection.inspectionId, data);
    },
    onSuccess: async () => {
      setUsageCorrection(undefined);
      usageCorrectionForm.resetFields();
      await queryClient.invalidateQueries({ queryKey: ["rental-core", "order", id, "inspections"] });
      message.success(t("使用量已修正，原始读数和修正记录均已保留"));
    },
    onError: (error: Error) => message.error(error.message || t("使用量修正失败，请刷新后重试"))
  });
  const finishServiceCommand = async (reference: ServiceExecutionReference, epoch: number) => {
    clearServiceExecutionReference(serviceReferenceStorage(), reference);
    if (!serviceCommandIsCurrent(reference, epoch)) return;
    serviceExecutionCommand.current = undefined;
    setServiceReference({ scope: reference.scope, orderId: reference.orderId, pending: null, blocked: false });
    setServiceExecution(undefined);
    serviceExecutionForm.resetFields();
    await Promise.all([queryClient.invalidateQueries({ queryKey: ["rental-core", "order", reference.orderId] }),
      queryClient.invalidateQueries({ queryKey: ["rental-core", "orders"] })]);
    if (serviceCommandIsCurrent(reference, epoch)) message.success(t("服务履约记录已保存；如产生退款，已进入费用审核"));
  };
  const executeService = useMutation({
    mutationFn: (command: ServiceExecutionCommand) => {
      if (!serviceCommandIsCurrent(command.reference, command.epoch) || !context.getSession().hasPermission("rental-os:order:operate")) {
        throw new Error(t("资料已变更，请刷新后重新选择"));
      }
      retainServiceExecutionReference(serviceReferenceStorage(), command.reference);
      return rentalCoreApi.updateServiceOccurrence(command.reference.orderId, command.reference.occurrenceId, command.data, command.reference.key);
    },
    onSuccess: async (result, command) => {
      if (result.order.id !== command.reference.orderId || result.occurrence.occurrenceId !== command.reference.occurrenceId) {
        throw new Error(t("资料已变更，请刷新后重新选择"));
      }
      await finishServiceCommand(command.reference, command.epoch);
    },
    onError: (error: Error, command) => {
      if (!serviceCommandIsCurrent(command.reference, command.epoch)) return;
      const failure = error as Error & { response?: { status?: number; data?: { serviceExecutionNotCommitted?: boolean } } };
      // Only an original validation refusal before any uncertain attempt can
      // reopen input. Later rejection does not prove the earlier attempt rolled back.
      if (!command.uncertain && failure.response?.status === 400 && failure.response.data?.serviceExecutionNotCommitted === true) {
        try {
          clearServiceExecutionReference(serviceReferenceStorage(), command.reference);
          serviceExecutionCommand.current = undefined;
          setServiceReference({ scope: command.reference.scope, orderId: command.reference.orderId, pending: null, blocked: false });
          setServiceExecution(previous => previous?.operationKey === command.reference.key ? { ...previous, operationKey: crypto.randomUUID() } : previous);
        } catch { setServiceReference({ scope: command.reference.scope, orderId: command.reference.orderId, pending: command.reference, blocked: true }); }
      } else command.uncertain = true;
      message.error(error.message || t("服务履约记录失败，请刷新后重试"));
    }
  });
  const recoverService = useMutation({
    mutationFn: ({ reference, epoch }: { reference: ServiceExecutionReference; epoch: number }) => {
      if (!serviceCommandIsCurrent(reference, epoch)) throw new Error(t("资料已变更，请刷新后重新选择"));
      return rentalCoreApi.serviceExecutionReceipt(reference.orderId, reference.occurrenceId, reference.key);
    },
    onSuccess: async (receipt, command) => {
      if (receipt.status === "unknown") {
        if (serviceCommandIsCurrent(command.reference, command.epoch)) message.warning(t("原操作结果仍未明确，请稍后再次读取收据；不要另行记录同一段服务。"));
        return;
      }
      if (receipt.order.id !== command.reference.orderId || receipt.occurrence.occurrenceId !== command.reference.occurrenceId) {
        throw new Error(t("资料已变更，请刷新后重新选择"));
      }
      await finishServiceCommand(command.reference, command.epoch);
    },
    onError: (error: Error, command) => {
      if (serviceCommandIsCurrent(command.reference, command.epoch)) message.error(error.message);
    }
  });
  const saveServiceExecution = async (values: ServiceExecutionValues) => {
    const selected = serviceExecution;
    if (!selected?.occurrence.occurrenceId || selected.orderId !== id || selected.scope !== serviceScope || selected.epoch !== serviceEpoch
      || serviceReferenceBlocked) throw new Error(t("资料已变更，请刷新后重新选择"));
    let command = serviceExecutionCommand.current;
    if (!command) {
      if (servicePendingReference) throw new Error(t("资料已变更，请刷新后重新选择"));
      command = { reference: { version: 1, scope: selected.scope, orderId: selected.orderId,
        occurrenceId: selected.occurrence.occurrenceId, key: selected.operationKey, action: selected.action }, epoch: selected.epoch,
        data: { action: selected.action, actualAt: new Date().toISOString(),
          executedQuantity: values.executedQuantity === undefined ? undefined : Number(values.executedQuantity),
          result: values.result, reason: values.reason, customerConfirmed: values.customerConfirmed,
          refundAmount: values.refundAmount === undefined ? undefined : Number(values.refundAmount),
          compensationAmount: values.compensationAmount === undefined ? undefined : Number(values.compensationAmount),
          evidenceAttachments: values.evidenceAttachments?.split(/[\n,]/u).map(item => item.trim()).filter(Boolean) } };
      // Persist the locator before dispatch; do not store results, notes or evidence locally.
      retainServiceExecutionReference(serviceReferenceStorage(), command.reference);
      serviceExecutionCommand.current = command;
      setServiceReference({ scope: serviceScope, orderId: id, pending: command.reference, blocked: false });
    }
    if (command.reference.key !== selected.operationKey) throw new Error(t("资料已变更，请刷新后重新选择"));
    return executeService.mutateAsync(command);
  };
  const refundService = useMutation({
    mutationFn: (values: { reason: string; paymentMethod?: RentalOfflinePaymentMethod }) => {
      const occurrence = serviceRefund;
      if (!occurrence?.occurrenceId || occurrence.refundAmount === undefined) throw new Error(t("服务退款事实不完整"));
      return rentalCoreApi.refundServiceOccurrence(id, occurrence.occurrenceId, {
        amount: Number(occurrence.refundAmount),
        idempotencyKey: crypto.randomUUID(),
        reason: values.reason,
        paymentMethod: values.paymentMethod
      });
    },
    onSuccess: async () => {
      setServiceRefund(undefined);
      serviceRefundForm.resetFields();
      await Promise.all([refresh(), queryClient.invalidateQueries({ queryKey: ["rental-core", "order", id, "funding"] })]);
      message.success(t("服务退款已登记，服务发生项已闭环"));
    },
    onError: (error: Error) => message.error(error.message || t("服务退款失败，请检查已批准金额和资金余额"))
  });
  const inspectionEditor = useOrderEditor({ form: inspectionForm,
    identity: inspection ? JSON.stringify([id, inspection.id, inspection.stage, inspectionReturnItems]) : undefined,
    disabled: inspectionClosing || !(inspection?.stage === "pickup" ? canPickup : canReturn),
    onSave: async values => {
      const { attachmentsText, exceptionCode, exceptionDescription, exceptionAllocationId, exceptionChargeAmount, ...results } = values as Record<string, unknown> & {
        attachmentsText?: string; exceptionCode?: string; exceptionDescription?: string;
        exceptionAllocationId?: string; exceptionChargeAmount?: number;
      };
      const textEvidence = attachmentsText?.split(/[\n,]/u).map(item => item.trim()).filter(Boolean) ?? [];
      const uploadedEvidence = carrierEvidenceFiles.filter(file => file.status === "done")
        .map(file => file.response?.id).filter((assetId): assetId is string => Boolean(assetId));
      if (order.data?.fulfillmentMode === "carrier_shipping" && uploadedEvidence.length === 0) {
        const error = t("承运订单必须上传本次签收或仓库验收凭证");
        message.error(error);
        throw new Error(error);
      }
      const attachments = [...new Set([...textEvidence, ...uploadedEvidence])];
      const exceptions = exceptionDescription ? [{ code: exceptionCode || "damage", description: exceptionDescription,
        allocationId: exceptionAllocationId, chargeAmount: Number(exceptionChargeAmount) || undefined,
        evidenceAttachments: attachments }] : undefined;
      return inspect.mutateAsync({ ...results, attachments, exceptions });
    }
  });
  const cancelEditor = useOrderEditor({ form: cancelForm, identity: cancelOpen ? id : undefined,
    disabled: !canCancel, onSave: values => cancel.mutateAsync(values) });
  const noShowEditor = useOrderEditor({ form: noShowForm, identity: noShowOpen ? id : undefined,
    disabled: !canOperate, onSave: values => confirmNoShow.mutateAsync(values) });
  const substitutionEditor = useOrderEditor({ form: substitutionForm,
    identity: substitution ? JSON.stringify([id, substitution.orderLineId, substitution.fromItemGroupId]) : undefined,
    disabled: !canOperate, onSave: values => substitute.mutateAsync(values) });
  const partialReturnEditor = useOrderEditor({ form: partialReturnForm, identity: partialReturnOpen ? id : undefined,
    disabled: !canReturn, onSave: async values => {
      if (order.data?.ruleSnapshot?.fulfillment?.returnInspectionRequired) {
        if (!await beginInspection("return", values.items)) throw new Error(t("本批归还检查尚未开始"));
        setPartialReturnOpen(false);
        return;
      }
      return partialReturn.mutateAsync(values);
    }
  });
  const fundingEditor = useOrderEditor({ form: fundingForm,
    identity: fundingOperation ? JSON.stringify([id, fundingOperation.instrument, fundingOperation.action, fundingOperation.realDeposit]) : undefined,
    disabled: !canSettleFunding, onSave: values => fundingAction.mutateAsync(values) });
  const exceptionReviewEditor = useOrderEditor({ form: exceptionReviewForm,
    identity: exceptionReview ? JSON.stringify([id, exceptionReview.inspectionId, exceptionReview.exceptionIndex]) : undefined,
    disabled: !canReviewFees, onSave: values => reviewException.mutateAsync(values) });
  const exceptionCustomerResponseEditor = useOrderEditor({ form: exceptionCustomerResponseForm,
    identity: exceptionCustomerResponse ? JSON.stringify([id, exceptionCustomerResponse.inspectionId, exceptionCustomerResponse.exceptionIndex]) : undefined,
    disabled: !canReviewFees, onSave: values => recordExceptionCustomerResponse.mutateAsync(values) });
  const exceptionAdjustmentEditor = useOrderEditor({ form: exceptionAdjustmentForm,
    identity: exceptionAdjustment ? JSON.stringify([id, exceptionAdjustment.inspectionId, exceptionAdjustment.exceptionIndex]) : undefined,
    disabled: !canReviewFees, onSave: values => adjustException.mutateAsync(values) });
  const usageCorrectionEditor = useOrderEditor({ form: usageCorrectionForm,
    identity: usageCorrection ? JSON.stringify([id, usageCorrection.inspectionId, usageCorrection.fieldCode]) : undefined,
    disabled: !canOperate, onSave: values => correctUsage.mutateAsync(values) });
  const extensionEditor = useOrderEditor({ form: extensionForm, identity: extensionOpen ? id : undefined,
    disabled: !canExtend || !extensionPreview, onSave: values => applyExtension.mutateAsync(values) });
  const extensionRefundEditor = useOrderEditor({ form: extensionRefundForm,
    identity: extensionRefundReview ? JSON.stringify([id, extensionRefundReview.id]) : undefined,
    disabled: !canReviewFees, onSave: values => reviewExtensionRefund.mutateAsync(values) });
  const partialCancelEditor = useOrderEditor({ form: partialCancelForm, identity: partialCancelOpen ? id : undefined,
    disabled: !canOperate || !partialCancelPreview, onSave: values => applyPartialCancel.mutateAsync(values) });
  const postPickupExchangeEditor = useOrderEditor({ form: postPickupExchangeForm, identity: postPickupExchangeOpen ? id : undefined,
    disabled: !canOperate || !postPickupExchangePreview, onSave: values => applyPostPickupExchange.mutateAsync(values) });
  const serviceExecutionEditor = useOrderEditor({ form: serviceExecutionForm,
    identity: serviceExecution ? JSON.stringify([serviceExecution.orderId, serviceExecution.scope, serviceExecution.epoch,
      serviceExecution.occurrence.occurrenceId, serviceExecution.action, serviceExecution.operationKey]) : undefined,
    disabled: !canOperate || recoverService.isPending || serviceReferenceBlocked,
    onSave: saveServiceExecution });
  const serviceRefundEditor = useOrderEditor({ form: serviceRefundForm,
    identity: serviceRefund ? JSON.stringify([id, serviceRefund.occurrenceId]) : undefined,
    disabled: !canSettleFunding, onSave: values => refundService.mutateAsync(values) });
  const feeReviewEditor = useOrderEditor({ form: feeReviewForm,
    identity: feeReview ? JSON.stringify([id, feeReview.id]) : undefined,
    disabled: !canReviewFees, onSave: values => decideFeeReview.mutateAsync(values) });
  const detail = order.data;
  const isCarrierShipping = detail?.fulfillmentMode === "carrier_shipping";
  const carrierSignedRecorded = carrierShipment.data?.some((event) => event.type === "customer_signed") ?? false;
  const carrierHandoffRecorded = carrierShipment.data?.some((event) => event.type === "customer_handoff") ?? false;
  const exchangeableAllocations = (detail?.status === RentalCoreOrderStatus.Renting ? detail.allocations : []).filter((allocation) => {
    if (allocation.status !== "picked_up") return false;
    const line = detail?.lines.find((row) => row.id === allocation.orderLineId);
    return Boolean(line && ["serialized", "quantity"].includes(line.inventoryMode) && allocation.quantity === line.quantity - (line.cancelledQuantity ?? 0));
  });
  const selectedExchangeAllocationId = Form.useWatch("allocationId", postPickupExchangeForm);
  const selectedExchangeAllocation = exchangeableAllocations.find((row) => row.id === selectedExchangeAllocationId);
  const selectedExchangeLine = detail?.lines.find((row) => row.id === selectedExchangeAllocation?.orderLineId);
  const selectedReplacementGroupId = Form.useWatch("replacementItemGroupId", postPickupExchangeForm);
  const selectedPickupTemplateId = Form.useWatch("pickupTemplateId", postPickupExchangeForm);
  const replacementPickupTemplate = postPickupExchangePreview?.exchange?.pickupInspection?.templates.find(row => row.id === selectedPickupTemplateId);
  const selectedExchangeCandidateRow = exchangeAssetCandidates.data?.reservations.find((row) => row.orderLineId === selectedExchangeLine?.id);
  const exchangeReplacementGroups = selectedExchangeLine ? groups.data?.filter((group) => group.status === "enabled" && group.inventoryMode === selectedExchangeLine.inventoryMode && group.id !== selectedExchangeLine.itemGroupId) ?? [] : [];
  const replacementPricingGroupOptions = pricingGroups.data?.filter((group) => group.status === "enabled" && group.memberItemGroupIds.includes(selectedReplacementGroupId ?? "")) ?? [];
  const cancelableServiceCount = (detail?.serviceSnapshots ?? []).filter((row) =>
    Boolean(row.occurrenceId) && (row.executionStatus ?? "not_started") === "not_started" && !row.requiredByRule
  ).length;
  // SHARED-WORK-01A：订单详情与养护工单联动——按订单过滤本空间的养护工单与归还处置。
  const relatedWorkOrders = useQuery({
    queryKey: ["rental-core", "work-orders", id, queryScope],
    queryFn: ({ signal }) => rentalCoreApi.workOrders(undefined, { signal }),
    enabled: Boolean(id) && canViewWorkOrders,
    select: (rows) => rows.filter((row) => row.orderId === id)
  });
  const relatedDispositions = useQuery({
    queryKey: ["rental-core", "stock-dispositions", id, queryScope],
    queryFn: ({ signal }) => rentalCoreApi.stockDispositions(id, { signal }),
    enabled: Boolean(id) && canViewDispositions
  });
  const feeReviews = detail?.feeReviews ?? [];
  const pendingFeeReviews = feeReviews.filter((row) => row.status === "pending");
  const pendingInspectionCount = (inspections.data ?? []).reduce((count, record) => count + record.exceptions.filter(row => row.reviewStatus === "pending" || row.reviewStatus === "approved" && Number(row.approvedChargeAmount ?? 0) > 0 && row.customerResponseStatus !== "confirmed").length, 0);
  const pendingExtensionRefundCount = (extensions.data ?? []).filter(row => row.pricingSnapshot?.refundReview?.status === "pending").length;
  const orderHasPendingFee = hasPendingFeeReview(detail ?? {});
  // 金额一律按**订单自己的**结算币种展示（需求 §948）：币种是下单时的快照，
  // 不能改读当前经营空间的设置——空间后来改了币种，历史单的金额含义不会跟着改。
  const money = (value: number | undefined) => knownMoney(value) ? formatRentalMoney(value, detail?.currency) : "—";
  const symbol = rentalCurrencySymbol(detail?.currency);
  // 续租不会改写原订单金额列，资金摘要返回包含已生效/待补续租的完整目标。
  // 这里优先消费服务端目标，旧响应缺字段时才回退到基础目标，避免页面自算漏掉已生效增量。
  const pendingDepositAmount = funding.data?.deposit.pendingExtensionAmount ?? 0;
  const pendingPreauthorizationAmount = funding.data?.preauthorization.pendingExtensionAmount ?? 0;
  const depositRequirement = funding.data?.deposit.requiredAmount ?? Number(detail?.depositAmount ?? 0) + pendingDepositAmount;
  const preauthorizationRequirement = funding.data?.preauthorization.requiredAmount ?? Number(detail?.preAuthAmount ?? 0) + pendingPreauthorizationAmount;
  // 服务端关单会同时检查费用审核、续租退款审核、检查异常和三本资金账。
  // 页面必须展示同一组阻断原因，否则按钮可点却必然 409，运营只能靠猜。
  const settleBlockers = [
    !funding.data ? (funding.isLoading ? "正在读取资金余额" : "资金余额读取失败") : undefined,
    extensions.isLoading || inspections.isLoading ? "正在读取结算审核状态" : undefined,
    orderHasPendingFee ? "有待裁定的费用事项" : undefined,
    (extensions.data ?? []).some((row) => row.status === "effective" && row.pricingSnapshot?.refundReview?.status === "pending")
      ? "有待审核的续租退款差额" : undefined,
    (inspections.data ?? []).some((row) => row.exceptions.some((exception) => exception.reviewStatus === "pending"))
      ? "有待审核的检查异常" : undefined,
    (inspections.data ?? []).some((row) => row.exceptions.some((exception) => exception.reviewStatus === "approved"
      && Number(exception.approvedChargeAmount ?? 0) > 0 && exception.customerResponseStatus !== "confirmed"))
      ? "有异常费用待客户确认或申诉处理" : undefined,
    // MKT-02D：只有带 occurrenceId 的新履约发生项进入状态机；旧订单服务快照
    // 没有实际履约字段，不能因缺省值而永久阻断历史订单结算。
    (detail?.serviceSnapshots ?? []).some((row) => Boolean(row.occurrenceId) && ["not_started", "in_progress"].includes(row.executionStatus ?? "not_started"))
      ? "有未收口的增值服务（需先完成、取消或记录失败）" : undefined,
    funding.data && funding.data.rental.balance > 0.005 ? "租金及费用尚未收齐" : undefined,
    funding.data && funding.data.rental.balance < -0.005 ? "仍有租金退款待办理" : undefined,
    funding.data && depositRequirement > 0 && funding.data.deposit.collected + 0.005 < depositRequirement
      ? "押金尚未足额收取" : undefined,
    funding.data && preauthorizationRequirement > 0 && funding.data.preauthorization.frozen + 0.005 < preauthorizationRequirement
      ? "预授权尚未足额冻结" : undefined,
    funding.data && funding.data.deposit.balance > 0.005 ? "仍有押金余额未处理" : undefined,
    funding.data && funding.data.preauthorization.balance > 0.005 ? "仍有预授权余额未处理" : undefined
  ].filter((row): row is string => Boolean(row));
  // 当前该还的时间：续租过就是新时间。约定归还（endAt）不因续租改写（需求 4.6.9）。
  const detailEndAt = detail?.effectiveEndAt ?? detail?.endAt ?? new Date().toISOString();
  const noShowRule = detail?.ruleSnapshot?.cancellation?.noShow;
  const pickupOverdueReady = Boolean(
    detail
      && [RentalCoreOrderStatus.Reserved, RentalCoreOrderStatus.ReadyForPickup].includes(detail.status)
      && noShowRule?.enabled === true
      && Date.parse(detail.startAt) + (noShowRule?.pickupGraceMinutes ?? 0) * 60_000 <= Date.now()
  );
  const noShowNoticeReady = Boolean(
    detail?.status === RentalCoreOrderStatus.PickupOverdue
      && detail.pickupOverdueAt
      && detail.noShowNoticeAt
  );
  const noShowFinalReady = noShowNoticeReady && Date.parse(detail!.pickupOverdueAt!) + (noShowRule?.finalizationMinutes ?? 60) * 60_000 <= Date.now();
  const substitutionLine = detail?.lines.find((line) => line.id === substitution?.orderLineId);
  const substitutionBundle = groups.data?.find((group) => group.id === substitutionLine?.itemGroupId);
  const substitutionSource = substitutionBundle?.bundleComponents.find((component) => component.itemGroupId === substitution?.fromItemGroupId);
  const substitutionOptions = substitutionBundle?.bundleComponents.filter((component) => component.substitutionGroup && component.substitutionGroup === substitutionSource?.substitutionGroup && component.itemGroupId !== substitutionSource?.itemGroupId).map((component) => ({ value: component.itemGroupId, label: `${component.itemGroupCode} · ${component.itemGroupName} × ${component.quantity}` })) ?? [];
  const canSubstituteReservation = (row: { orderLineId: string; itemGroupId: string }) => {
    const line = detail?.lines.find((item) => item.id === row.orderLineId);
    const bundle = groups.data?.find((group) => group.id === line?.itemGroupId);
    const component = bundle?.bundleComponents.find((item) => item.itemGroupId === row.itemGroupId);
    return Boolean(component?.substitutionGroup && bundle?.bundleComponents.some((item) => item.substitutionGroup === component.substitutionGroup && item.itemGroupId !== component.itemGroupId));
  };

  const pageActions: CoreAdminPageAction<Record<string, unknown>>[] = [{
    id: "back", kind: "navigate", slot: "navigation", label: { default: t("返回列表") },
    icon: <ArrowLeftOutlined />, to: rentalOrderLocation()
  }];
  if (detail?.status === RentalCoreOrderStatus.Draft && canOperate) {
    pageActions.push({
      id: "confirm", kind: "command", slot: "content:confirm", emphasis: "primary",
      label: { default: t("确认订单并核销优惠券") },
      permissions: [{ resource: "order", action: "operate" }],
      pending: action.isPending, execute: () => action.mutateAsync("confirm")
    });
  }
  if (detail?.status === RentalCoreOrderStatus.ReadyForPickup && canPickup) {
    const label = t(profile.data?.terminology.pickupLabel ?? "领取");
    const permission = canOperate ? "operate" : "pickup";
    if (isCarrierShipping || (detail.ruleSnapshot?.fulfillment?.pickupInspectionRequired ?? true)) {
      pageActions.push({
        id: "pickup", kind: "open", slot: "content:handover", emphasis: "primary",
        label: { default: `${label}${t("检查")}` }, icon: <SafetyCertificateOutlined />,
        permissions: [{ resource: "order", action: permission }],
        pending: inspectionPreparing, disabled: inspectionClosing || operationLock.isPending,
        open: () => beginInspection("pickup")
      });
    } else {
      pageActions.push({
        id: "pickup", kind: "command", slot: "content:handover", emphasis: "primary",
        presentation: { control: "button" },
        label: { default: `${t("直接完成")}${label}` },
        permissions: [{ resource: "order", action: permission }],
        pending: handover.isPending, execute: () => handover.mutateAsync("pickup")
      });
    }
  }
  if (detail?.status === RentalCoreOrderStatus.Renting && canReturn) {
    const label = t(profile.data?.terminology.returnLabel ?? "归还");
    const permission = canOperate ? "operate" : "return";
    if (isCarrierShipping || (detail.ruleSnapshot?.fulfillment?.returnInspectionRequired ?? true)) {
      pageActions.push({
        id: "return", kind: "open", slot: "content:handover", emphasis: "primary",
        label: { default: `${label}${t("检查")}` }, icon: <CheckCircleOutlined />,
        permissions: [{ resource: "order", action: permission }],
        pending: inspectionPreparing, disabled: inspectionClosing || operationLock.isPending,
        open: () => beginInspection("return")
      });
    } else {
      pageActions.push({
        id: "return", kind: "command", slot: "content:handover", emphasis: "primary",
        presentation: { control: "button" },
        label: { default: `${t("直接完成")}${label}` },
        permissions: [{ resource: "order", action: permission }],
        pending: handover.isPending, execute: () => handover.mutateAsync("return")
      });
    }
  }
  if (detail?.status === RentalCoreOrderStatus.Settling && canSettleFunding) {
    pageActions.push({
      id: "settle", kind: "command", slot: "content:settle", emphasis: "primary",
      presentation: { control: "button" },
      label: { default: t("结算并关闭订单") },
      permissions: [{ resource: "order", action: "settle" }],
      pending: settle.isPending, disabled: settleBlockers.length > 0,
      disabledReason: settleBlockers.length ? { default: `${t("服务端会拒绝关单：")}${settleBlockers.join(locale === "en-US" ? ", " : "、")}` } : undefined,
      execute: () => settle.mutateAsync()
    });
  }

  return <TableRefreshProvider onRefresh={() => order.refetch()} busy={order.isFetching}>
    <CorePage title={detail?.orderNo ?? t("订单详情")} actions={pageActions}>
    <QueryState loading={order.isLoading} error={order.error}>{detail && <div className={detailStyles.stack}>
  <OrderDetailSummary CustomerPreview={context.components.CustomerPreview} order={detail} funding={!funding.isError && canViewFunding ? funding.data : undefined} fundingState={!canViewFunding ? "restricted" : funding.isError ? "error" : funding.data ? "ready" : "loading"} pickupLabel={profile.data?.terminology.pickupLabel} deliveryAddress={detail.deliveryAddressSnapshot ? ((() => {
            const address = revealedDeliveryAddress?.orderId === detail.id ? revealedDeliveryAddress.snapshot : detail.deliveryAddressSnapshot!;
            const fullPhoneVisible = revealedDeliveryAddress?.orderId === detail.id;
            return <Space wrap>
              <span>{address.recipient} {fullPhoneVisible ? address.phone : address.phoneMasked} · {address.province}{address.city}{address.district ?? ""}{address.detail}</span>
              {canRevealSensitive && !fullPhoneVisible && <Button type="link" size="small" loading={revealDeliveryAddress.isPending} onClick={() => revealDeliveryAddress.mutate()}>{t("查看完整收件电话")}</Button>}
              {canRevealSensitive && fullPhoneVisible && <Button type="link" size="small" onClick={() => setRevealedDeliveryAddress(undefined)}>{t("隐藏完整收件电话")}</Button>}
            </Space>;
          })()) : undefined} />
  {serviceReferenceReady && (serviceReferenceBlocked || servicePendingReference) && <Alert type="warning" showIcon
    title={t("存在待核对的服务操作；原收据明确前不要另行记录同一段服务。")}
    description={serviceReferenceBlocked ? t("本地操作引用不可用，已停止新服务操作，请先核对原操作。") : undefined}
    action={servicePendingReference && <ActionButton label={t("读取原服务收据")} pending={recoverService.isPending} disabled={executeService.isPending}
      onAction={() => recoverService.mutateAsync({ reference: servicePendingReference, epoch: serviceEpoch })} />} />}
  <OrderQuickActionNotice orderId={id} ready={!order.isFetching && !order.isError} />
  <div className={detailStyles.actions} id="rental-order-operations" tabIndex={-1}>
        {canOperate && detail.status === RentalCoreOrderStatus.Draft && detail.reservations.some((row) => row.status === "soft" && row.expiresAt && Date.parse(row.expiresAt) < Date.now()) && <Button danger loading={expirePending.isPending} onClick={() => modal.confirm({ title: t("处理待支付超时？"), content: t("系统会取消该订单，并释放库存预占、服务容量和优惠券占用。"), okText: t("确认处理"), cancelText: t("暂不处理"), okButtonProps: { danger: true }, onOk: () => expirePending.mutateAsync() })}>{t("处理待支付超时")}</Button>}
        <CorePageActions slot="content:confirm" />
        {canOperate && pickupOverdueReady && <Button danger loading={markPickupOverdue.isPending} onClick={() => modal.confirm({ title: t("进入待确认爽约？"), content: t("订单将标记为领取超时，但不会立即释放资源或收取爽约费用；请先通知客户，达到最终时限后再确认爽约。"), okText: t("确认进入"), cancelText: t("暂不处理"), okButtonProps: { danger: true }, onOk: () => markPickupOverdue.mutateAsync() })}>{t("领取超时")}</Button>}
        {canOperate && detail.status === RentalCoreOrderStatus.PickupOverdue && !detail.noShowNoticeAt && <ActionButton label={t("通知客户")} successLabel={t("客户通知记录已保存")} pending={sendNoShowNotice.isPending} onAction={() => sendNoShowNotice.mutateAsync()} />}
        {canOperate && noShowNoticeReady && <Button danger loading={confirmNoShow.isPending} onClick={() => { noShowForm.resetFields(); setNoShowOpen(true); }}>{t(noShowFinalReady ? "确认爽约" : "提前确认爽约")}</Button>}
        {canOperate && detail.status === RentalCoreOrderStatus.PickupOverdue && <Button loading={resumePickup.isPending} onClick={() => modal.confirm({ title: t("恢复为待领取？"), content: t("客户返回领取时，将订单从待确认爽约恢复为待领取；系统会复核资产与库存仍可交付，不改动金额或资金。"), okText: t("确认恢复"), cancelText: t("暂不处理"), onOk: () => resumePickup.mutateAsync() })}>{t("恢复领取")}</Button>}
        {((canPickup && detail.status === RentalCoreOrderStatus.ReadyForPickup) || (canReturn && detail.status === RentalCoreOrderStatus.Renting)) && <Button loading={operationLock.isPending} disabled={inspectionPreparing || inspectionClosing} onClick={() => operationLock.mutate(operationToken ? "release" : "acquire")}>{t(operationToken ? "结束办理" : "开始 / 接手办理")}</Button>}
        <CorePageActions slot="content:handover" />
        {canReturn && !isCarrierShipping && detail.status === RentalCoreOrderStatus.Renting && (detail.allocations.filter((allocation) => allocation.status === "picked_up").length > 1 || detail.allocations.some((allocation) => allocation.status === "picked_up" && allocation.quantity > 1)) && <Button disabled={inspectionPreparing || inspectionClosing || operationLock.isPending} onClick={() => setPartialReturnOpen(true)}>{t(detail.ruleSnapshot?.fulfillment?.returnInspectionRequired ? "部分归还检查" : "部分归还")}</Button>}
        <CorePageActions slot="content:settle" />
        {canExtend && [RentalCoreOrderStatus.ReadyForPickup, RentalCoreOrderStatus.Renting].includes(detail.status) && (!isCarrierShipping || (detail.status === RentalCoreOrderStatus.Renting && carrierSignedRecorded && !carrierHandoffRecorded)) && <Button data-order-action="extend" icon={<RetweetOutlined />} onClick={() => { extensionForm.resetFields(); setExtensionPreview(undefined); extensionForm.setFieldsValue({ newEndAt: dayjs(detail.effectiveEndAt ?? detail.endAt).add(1, "day") }); setExtensionOpen(true); }}>{t("续租 / 延期")}</Button>}
        {canOperate && detail.status === RentalCoreOrderStatus.Renting && exchangeableAllocations.length > 0 && <Button onClick={() => { postPickupExchangeForm.resetFields(); postPickupExchangeForm.setFieldsValue({ priceBasis: "original_order_price", originalDisposition: "return_to_warehouse", customerConfirmed: false }); setPostPickupExchangePreview(undefined); setExchangeTarget(undefined); setPostPickupExchangeOpen(true); }}>{t("办理换货")}</Button>}
        {canOperate && [RentalCoreOrderStatus.Reserved, RentalCoreOrderStatus.ReadyForPickup].includes(detail.status) && (detail.lines.filter((line) => (line.cancelledQuantity ?? 0) < line.quantity).length > 1 || detail.lines.some((line) => ["quantity", "consumable"].includes(line.inventoryMode) && line.quantity - (line.cancelledQuantity ?? 0) > 1) || cancelableServiceCount > 0) && <Button onClick={() => { partialCancelForm.resetFields(); setPartialCancelPreview(undefined); setPartialCancelOpen(true); }}>{t("部分取消商品 / 服务")}</Button>}
        {canCancel && [RentalCoreOrderStatus.Draft, RentalCoreOrderStatus.Reserved, RentalCoreOrderStatus.ReadyForPickup].includes(detail.status) && <Button data-order-action="cancel" danger onClick={() => setCancelOpen(true)}>{t("取消并按规则计费")}</Button>}
      </div>
  <div className={detailStyles.attention}>
    {pendingFeeReviews.length > 0 && <button type="button" className={detailStyles.attentionBtn} onClick={() => setDetailView({ id, tab: "finance" })}><span>{t("待裁定费用")}</span><span className={detailStyles.attentionCount}>{pendingFeeReviews.length}</span><span aria-hidden="true">→</span></button>}
    {pendingInspectionCount > 0 && <button type="button" className={detailStyles.attentionBtn} onClick={() => setDetailView({ id, tab: "inspection" })}><span>{t("检查与客户响应待处理")}</span><span className={detailStyles.attentionCount}>{pendingInspectionCount}</span><span aria-hidden="true">→</span></button>}
    {pendingExtensionRefundCount > 0 && <button type="button" className={detailStyles.attentionBtn} onClick={() => setDetailView({ id, tab: "records" })}><span>{t("续租退款待审核")}</span><span className={detailStyles.attentionCount}>{pendingExtensionRefundCount}</span><span aria-hidden="true">→</span></button>}
  </div>
  {detail.assignment?.issue && <Alert type="error" showIcon title={detail.assignment.issue} />}
  {detail.status === RentalCoreOrderStatus.Settling && settleBlockers.length > 0 && <Alert type="warning" showIcon title={t("结算前还需处理")} description={<ul>{settleBlockers.map(reason => <li key={reason}>{t(reason)}</li>)}</ul>} />}
  <Tabs aria-label={t("订单详情分区")} activeKey={detailView.id === id ? detailView.tab : "fulfillment"} onChange={tab => setDetailView({ id, tab })} items={[
    { key: "fulfillment", label: t("履约与商品"), children: <div className={detailStyles.stack}>
      <div className={detailStyles.panelCard}><div className={detailStyles.panelBody}>
        <ListSection title={t("商品明细")}><Table rowKey="id" pagination={false} dataSource={detail.lines} columns={[{ title: t("商品"), dataIndex: "itemGroupName" }, { title: t("数量"), dataIndex: "quantity", render: (value, row) => <>{value}{row.cancelledQuantity ? <span className={detailStyles.neutralChip} style={{ marginLeft: 8 }}>{t("已取消")} {row.cancelledQuantity}</span> : null}</> }, { title: t("租金"), dataIndex: "amount", align: "right", render: (value) => <OrderMoney value={Number(value)} currency={detail.currency} /> }]} /></ListSection>
      </div></div>
      <div id="rental-order-allocation" tabIndex={-1} data-order-action={canOperate && [RentalCoreOrderStatus.Reserved, RentalCoreOrderStatus.ReadyForPickup].includes(detail.status) ? "allocation" : undefined}><OrderAllocationPanel key={detail.id} order={detail} /></div>
      <details className={detailStyles.disclosureCard}><summary>{t("资源拆分与归还记录")}</summary><div className={detailStyles.disclosureBody}><ListSection>{detail.allocations.length ? <Table<RentalAllocation> rowKey="id" pagination={false} dataSource={detail.allocations} columns={[
        { title: t("实际商品"), render: (_, row) => groups.data?.find((group) => group.id === row.itemGroupId)?.name ?? row.assetNo ?? t("历史分配") },
        { title: t("资产 / 数量"), render: (_, row) => row.assetNo ?? `${row.quantity} ${t("件")}` },
        { title: t("状态"), dataIndex: "status", render: (value) => <DataTableStatus variant="soft" tone={value === "picked_up" ? "info" : value === "returned" ? "success" : "neutral"}>{t(detailResourceLabels[String(value)] ?? String(value))}</DataTableStatus> }
      ]} /> : <Table<RentalReservation> rowKey="id" pagination={false} dataSource={detail.reservations} columns={[
        { title: t("实际预占商品"), render: (_, row) => groups.data?.find((group) => group.id === row.itemGroupId)?.name ?? row.itemGroupId },
        { title: t("数量"), render: (_, row) => `${Math.max(0, row.quantity - row.releasedQuantity)} / ${row.quantity}` },
        { title: t("状态"), dataIndex: "status", render: (value) => <DataTableStatus variant="soft" tone="neutral">{t(detailResourceLabels[String(value)] ?? String(value))}</DataTableStatus> },
        { title: t("操作"), render: (_, row) => detail.status === RentalCoreOrderStatus.Reserved && canSubstituteReservation(row) ? <Button type="link" icon={<RetweetOutlined />} onClick={() => setSubstitution({ orderLineId: row.orderLineId, fromItemGroupId: row.itemGroupId })}>{t("替换组成")}</Button> : "-" }
      ]} />}</ListSection></div></details>
      {Boolean(detail.serviceSnapshots?.length) && <div className={detailStyles.panelCard}><div className={detailStyles.panelBody}><ListSection title={t("增值服务与履约承诺")} extra={<span className={detailStyles.neutralChip}>{t("按发生次数分别记录")}</span>}>
        <Alert
          type="info"
          showIcon
          title={t("这里只展示已承诺的服务与计划时段；实际开始与完成另行记录，不能用计划时间当作已履约。")}

        />
        <Table<RentalOrderServiceOccurrence>
          rowKey={(row) => row.occurrenceId ?? `${row.serviceId}:${row.scheduledStartAt}`}
          size="small"
          pagination={false}
          dataSource={detail.serviceSnapshots}
          columns={[
            { title: t("来源"), width: 150, render: (_, row) => t(serviceOccurrenceOriginText(row)) },
            { title: t("服务"), render: (_, row) => <Space orientation="vertical" size={0}><span>{row.serviceName}</span><span style={{ color: "var(--text-secondary)" }}>{row.serviceCode} · {t("服务版本")} {row.serviceVersion} · {t("条款")} {row.termsVersion}</span></Space> },
            { title: t("计划时段"), render: (_, row) => `${new Date(row.scheduledStartAt).toLocaleString()} ～ ${new Date(row.scheduledEndAt).toLocaleString()}` },
            { title: t("数量 × 单位数 × 单价"), align: "right", render: (_, row) => `${row.quantity} × ${row.billingUnits} × ${money(row.unitPrice)}` },
            { title: t("原价"), align: "right", render: (_, row) => money(row.amount) },
            { title: t("减免"), align: "right", render: (_, row) => money(Number(row.discountAllocatedAmount ?? 0) + Number(row.couponAllocatedAmount ?? 0)) },
            { title: t("净额"), align: "right", render: (_, row) => money(serviceOccurrenceNetAmount(row)) },
            { title: t("实际履约"), width: 180, render: (_, row) => {
              const status = row.executionStatus ?? "not_started";
              const total = serviceOccurrenceTotalQuantity(row);
              const executed = serviceOccurrenceExecutedQuantity(row);
              const statusTone = status === "completed" ? "success" : status === "in_progress" ? "info" : status === "failed" ? "error" : status === "no_show" ? "warning" : "neutral";
              return <Space orientation="vertical" size={2}><DataTableStatus variant="soft" tone={statusTone}>{t(SERVICE_EXECUTION_STATUS_LABELS[status])}</DataTableStatus>{total > 1 && <span style={{ color: "var(--text-secondary)" }}>{t("已执行")} {executed} / {total}</span>}<span style={{ color: "var(--text-secondary)" }}>{row.actualStartAt ? `${t("开始")} ${new Date(row.actualStartAt).toLocaleString()}` : t("未记录实际开始")}</span>{row.actualEndAt && <span style={{ color: "var(--text-secondary)" }}>{t("结束")} {new Date(row.actualEndAt).toLocaleString()}</span>}</Space>;
            }},
            { title: t("退款"), width: 150, render: (_, row) => row.refundStatus && row.refundStatus !== "none"
              ? <DataTableStatus variant="soft" tone={row.refundStatus === "refunded" ? "success" : row.refundStatus === "included_in_order_change" ? "info" : ["pending_review", "approved_pending_refund"].includes(row.refundStatus) ? "warning" : "neutral"}>{row.refundStatus === "pending_review" ? `${t("待审核")} ${money(row.refundAmount)}` : row.refundStatus === "approved_pending_refund" ? `${t("已核减，待退款")} ${money(row.refundAmount)}` : row.refundStatus === "refunded" ? `${t("已退款")} ${money(row.refundAmount)}` : row.refundStatus === "included_in_order_change" ? `${t("已纳入订单变更")} ${money(row.refundAmount)}` : t("已驳回")}</DataTableStatus>
              : "-" },
            { title: t("容量"), width: 130, render: (_, row) => row.requiresCapacity
              ? <DataTableStatus variant="soft" tone={row.reservationKey ? "success" : "warning"}>{row.reservationKey ? `${t("已占")} ${row.capacityQuantity}` : t("无容量依据")}</DataTableStatus>
              : <span className={detailStyles.neutralChip}>{t("不需要容量")}</span> },
            { title: t("操作"), width: 260, render: (_, row) => {
              if (!row.occurrenceId) return <span style={{ color: "var(--text-secondary)" }}>{t("历史记录，无操作")}</span>;
              const status = row.executionStatus ?? "not_started";
              const canRecordForOrder = SERVICE_EXECUTION_ORDER_STATUSES.includes(detail.status);
              const canStartForOrder = SERVICE_START_ORDER_STATUSES.includes(detail.status);
              const actions: Array<{ action: RentalServiceExecutionAction; label: string; danger?: boolean }> = canRecordForOrder && status === "not_started"
                ? [
                    ...(canStartForOrder ? [{ action: "start" as const, label: t("开始") }] : []),
                    { action: "complete", label: t("直接完成") },
                    { action: "cancel", label: t("取消") },
                    { action: "no_show", label: t("未到场"), danger: true }
                  ]
                : canRecordForOrder && status === "in_progress"
                  ? [{ action: "complete", label: t("完成") }, { action: "fail", label: t("记录失败"), danger: true }]
                  : [];
              const terminalHint = !canRecordForOrder
                ? t("订单当前状态不允许履约")
                : status === "completed"
                  ? t("服务已完成")
                  : status === "cancelled"
                    ? t("服务已取消")
                    : status === "failed"
                      ? t("服务已记录失败")
                      : status === "no_show"
                        ? t("已记录未到场")
                        : t("暂无可用操作");
              return <Space wrap>
                {canOperate && actions.map((item) => <Button key={item.action} type={item.action === "complete" ? "primary" : "link"} danger={item.danger} size="small" disabled={serviceReferenceBlocked || Boolean(servicePendingReference) || executeService.isPending || recoverService.isPending} onClick={() => { if (serviceReferenceBlocked || servicePendingReference || serviceExecutionCommand.current) return; serviceExecutionForm.resetFields(); setServiceExecution({ occurrence: row, action: item.action, orderId: id, operationKey: crypto.randomUUID(), scope: serviceScope, epoch: serviceEpoch }); }}>{item.label}</Button>)}
                {canSettleFunding && row.refundStatus === "approved_pending_refund" && <Button key="refund" type="primary" size="small" onClick={() => { serviceRefundForm.resetFields(); setServiceRefund(row); }}>{t("办理退款")}</Button>}
                {canOperate && !actions.length && !(canSettleFunding && row.refundStatus === "approved_pending_refund") && <span style={{ color: "var(--text-secondary)" }}>{terminalHint}</span>}
                {!canOperate && !(canSettleFunding && row.refundStatus === "approved_pending_refund") && <span style={{ color: "var(--text-secondary)" }}>{t("无操作权限")}</span>}
              </Space>;
            } }
          ]}
        />
        {detail.serviceSnapshots?.some(service => service.terms?.trim()) && <RecordDisclosure key={detail.id + ':service-terms'} title={t("服务条款快照")} description={t("按本单冻结版本查看")}>
          <div className={detailStyles.stack}>{detail.serviceSnapshots.filter(service => service.terms?.trim()).map((service, index) => <section key={service.occurrenceId ?? service.serviceId + ':' + index}>
            <h4>{service.serviceName} · {t("条款版本")} {service.termsVersion}</h4>
            <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", margin: 0 }}>{service.terms}</p>
          </section>)}</div>
        </RecordDisclosure>}
      </ListSection></div></div>}{isCarrierShipping && <CarrierShipmentPanel order={detail} />}</div> },
    { key: "finance", label: <span>{t("费用与资金")}{pendingFeeReviews.length > 0 ? ' · ' + pendingFeeReviews.length : ''}</span>, children: <div className={detailStyles.stack}>
<section className={detailStyles.snapshot} aria-label={t("订单费用摘要")}><dl className={detailStyles.facts}>
    <div><dt>{t("原订单应付")}</dt><dd><OrderMoney value={detail.payableAmount} currency={detail.currency} /></dd></div>
    <div><dt>{t("订单应付")}</dt><dd><OrderMoney value={detail.finalPayableAmount ?? detail.payableAmount} currency={detail.currency} /></dd></div>
    <div><dt>{t("其中税额")}</dt><dd>{detail.taxRate ? <><OrderMoney value={detail.taxAmount} currency={detail.currency} /><span className={detailStyles.secondary}> · {t("含税价内")} {(detail.taxRate * 100).toFixed(2)}%</span></> : t("不计税")}</dd></div>
    <div><dt>{t("结算币种")}</dt><dd>{detail.currency ?? "CNY"}</dd></div>
  </dl></section>
<div className={detailStyles.panelCard}><div className={detailStyles.panelBody}><ListSection title={t("费用明细")}>
  <Table rowKey="code" pagination={false} dataSource={detail.chargeLines.filter(line => !["deposit", "preauthorization"].includes(line.type))} columns={[
    { title: t("费用项"), dataIndex: "name" },
    { title: t("计费依据"), render: (_, row) => <details className={detailStyles.inlineDisclosure}><summary>{t("查看依据")}</summary><div className={detailStyles.inlineDisclosureBody}><p className={detailStyles.note}>{t(detailChargeLabels[row.type] ?? String(row.type))} · {t("来源版本")} {row.sourceVersion ?? "—"}</p><p className={detailStyles.note}>{row.detail ?? "—"}</p></div></details> },
    { title: t("金额"), dataIndex: "amount", align: "right", render: value => <OrderMoney value={Number(value)} currency={detail.currency} /> },
  ]} />
</ListSection></div></div>
{Boolean(detail.membershipBenefitEvaluations?.length) && <div className={detailStyles.panelCard}><div className={detailStyles.panelBody}><ListSection title={t("会员权益应用快照")} extra={<span className={detailStyles.neutralChip}>{t("按下单时会员方案固化")}</span>}>
        <Table rowKey={(row) => `${row.planVersionId}:${row.type}:${row.appliesTo}`} pagination={false} size="small" dataSource={detail.membershipBenefitEvaluations} columns={[
          { title: t("权益来源"), render: (_, row) => <>{row.planName}<br /><span className="muted">{t(row.source === "corporate" ? "企业员工权益" : "个人会员权益")}</span></> },
          { title: t("权益"), dataIndex: "type", render: (value) => t(MEMBERSHIP_BENEFIT_LABELS[String(value)] ?? String(value)) },
          { title: t("配置"), render: (_, row) => `${t(row.calculation)} · ${row.configuredValue}` },
          { title: t("本次效果"), render: (_, row) => row.appliedAmount > 0 ? <DataTableStatus variant="soft" tone="success">{t("减免")} {money(row.appliedAmount)}</DataTableStatus> : <span className={detailStyles.secondary}>{row.skippedReason ? t(row.skippedReason) : t("未生效")}</span> },
          { title: t("说明"), dataIndex: "detail", render: (value) => value ? <details className={detailStyles.inlineDisclosure}><summary>{t("查看说明")}</summary><div className={detailStyles.inlineDisclosureBody}><p className={detailStyles.note}>{value}</p></div></details> : "—" }
        ]} />
      </ListSection></div></div>}
{detail.chargeLines.some(line => ["deposit", "preauthorization"].includes(line.type)) && <details className={detailStyles.disclosureCard}><summary>{t("原报价保证金要求")}</summary><div className={detailStyles.disclosureBody}><Table rowKey="code" pagination={false} dataSource={detail.chargeLines.filter(line => ["deposit", "preauthorization"].includes(line.type))} columns={[
    { title: t("项目"), dataIndex: "name" }, { title: t("说明"), dataIndex: "detail" }, { title: t("金额"), dataIndex: "amount", align: "right", render: value => <OrderMoney value={Number(value)} currency={detail.currency} /> },
  ]} /></div></details>}
{feeReviews.length > 0 && <div className={detailStyles.panelCard}><div className={detailStyles.panelBody}><ListSection title={t("待审费用与裁定历史")} extra={<DataTableStatus variant="soft" tone={pendingFeeReviews.length ? "warning" : "neutral"}>{pendingFeeReviews.length ? `${pendingFeeReviews.length} ${t("项待裁定")}` : t("无待办")}</DataTableStatus>}>
        <Alert
          type="info"
          showIcon
          title={t("裁定只决定应收金额；批准退款表示应收已核减、等待实际退款，实际收退款仍要在下方资金区按资金权限单独办理。")}

        />
        {feeReviews.length ? <Table<RentalOrderFeeReview> rowKey="id" size="small" pagination={false} onRefresh={() => order.refetch()} loading={order.isLoading} refreshing={order.isFetching} dataSource={feeReviews} columns={[
          { title: t("类型"), dataIndex: "type", render: (value) => t(FEE_REVIEW_TYPE_LABELS[value as RentalOrderFeeReview["type"]] ?? String(value)) },
          { title: t("来源"), render: () => t("订单费用审核") },
          { title: t("建议金额"), dataIndex: "suggestedAmount", render: (value) => value === null ? t("金额待核定") : money(Number(value)) },
          { title: t("依据"), dataIndex: "basis", render: (value) => <Space orientation="vertical" size={0}>{((value as string[]) ?? []).map((row) => <span key={row}>{t(row)}</span>)}</Space> },
          { title: t("状态"), render: (_, row) => <DataTableStatus variant="soft" tone={row.status === "approved" ? "success" : row.status === "pending" ? "warning" : "neutral"}>{t(feeReviewStatusText(row))}</DataTableStatus> },
          { title: t("裁定额"), dataIndex: "decidedAmount", render: (value, row) => row.status === "pending" ? "-" : money(Number(value ?? 0)) },
          { title: t("原因"), dataIndex: "reason", render: (value) => value ?? "-" },
          { title: t("操作者"), dataIndex: "reviewedBy", render: (value) => value ?? "-" },
          { title: t("时间"), render: (_, row) => new Date(row.reviewedAt ?? row.createdAt).toLocaleString() },
          {
            title: t("操作"),
            render: (_, row) => row.status !== "pending"
              ? "-"
              : canReviewFees
                ? <Button type="link" onClick={() => { setFeeReview(row); feeReviewForm.setFieldsValue({ decision: "approved", amount: row.suggestedAmount ?? undefined, reason: undefined }); }}>{t("裁定")}</Button>
                : <span style={{ color: "var(--text-secondary)" }}>{t("无费用裁定权限")}</span>
          }
        ]} /> : <span style={{ color: "var(--text-secondary)" }}>{t("当前订单没有需要人工裁定的费用事项。")}</span>}
      </ListSection></div></div>}
{canViewFunding ? <OrderFundingPanel order={detail} funding={funding.data} loading={funding.isFetching} error={funding.isError} refresh={() => funding.refetch()} depositRequirement={depositRequirement} preauthorizationRequirement={preauthorizationRequirement} actions={{
 rental: <>{canSettleFunding && funding.data?.simulationAllowed === true && <Space wrap>
            {funding.data.rental.balance + funding.data.rental.pendingExtensionAmount > 0 && <Button onClick={() => setFundingOperation({ instrument: "rental", action: "append" })}>{t("登记模拟收款／补款")}</Button>}
            {funding.data.rental.balance < 0 && <Button onClick={() => setFundingOperation({ instrument: "rental", action: "refund" })}>{t("办理模拟退款")}</Button>}
          </Space>}</>, deposit: <>{canSettleFunding && funding.data?.balanceBasis === "real" && funding.data.deposit.balance > 0 && funding.data.events.some(row => row.instrument === "deposit" && row.provider === "offline" && ["initiate", "append"].includes(row.action)) && <Space>
              <Button onClick={() => setFundingOperation({ instrument: "deposit", action: "refund", realDeposit: true })}>{t("确认线下退押")}</Button>
              <Button onClick={() => setFundingOperation({ instrument: "deposit", action: "capture", realDeposit: true })}>{t("确认押金抵扣")}</Button>
            </Space>}{canSettleFunding && funding.data?.simulationAllowed === true && <>{depositRequirement > 0 && !funding.data?.deposit.collected && <Button onClick={() => setFundingOperation({ instrument: "deposit", action: "initiate" })}>{t("模拟收取押金")}</Button>}
{(funding.data?.deposit.collected ?? 0) > 0 && <Button onClick={() => setFundingOperation({ instrument: "deposit", action: "append" })}>{t("追加押金")}</Button>}
{(funding.data?.deposit.balance ?? 0) > 0 && <Button onClick={() => setFundingOperation({ instrument: "deposit", action: "capture" })}>{t("押金抵扣")}</Button>}
{(funding.data?.deposit.balance ?? 0) > 0 && <Button onClick={() => setFundingOperation({ instrument: "deposit", action: "refund" })}>{t("押金退款")}</Button>}
{depositRequirement > 0 && <Button danger onClick={() => setFundingOperation({ instrument: "deposit", action: "fail" })}>{t("记录押金收取失败")}</Button>}</>}</>, preauthorization: <>{canSettleFunding && funding.data?.simulationAllowed === true && <>{preauthorizationRequirement > 0 && !funding.data?.preauthorization.frozen && <Button onClick={() => setFundingOperation({ instrument: "preauthorization", action: "initiate" })}>{t("模拟冻结预授权")}</Button>}
{(funding.data?.preauthorization.frozen ?? 0) > 0 && <Button onClick={() => setFundingOperation({ instrument: "preauthorization", action: "append" })}>{t("追加预授权")}</Button>}
{(funding.data?.preauthorization.balance ?? 0) > 0 && <Button onClick={() => setFundingOperation({ instrument: "preauthorization", action: "capture" })}>{t("预授权转扣")}</Button>}
{(funding.data?.preauthorization.balance ?? 0) > 0 && <Button onClick={() => setFundingOperation({ instrument: "preauthorization", action: "release" })}>{t("释放全部预授权")}</Button>}
{preauthorizationRequirement > 0 && <Button danger onClick={() => setFundingOperation({ instrument: "preauthorization", action: "fail" })}>{t("记录预授权冻结失败")}</Button>}</>}</>,
}} /> : <div className={detailStyles.panelCard}><div className={detailStyles.panelBody}><p className={detailStyles.note}>{t("当前账号无资金查看权限")}</p></div></div>}
</div> },
    { key: "inspection", label: <span>{t("检查与处置")}{pendingInspectionCount > 0 ? ' · ' + pendingInspectionCount : ''}</span>, children: <div className={detailStyles.stack}><ExchangeInspectionPreparationPanel order={detail} operationToken={operationToken} unavailable={order.isFetching || Boolean(order.error)} /><ApprovedEnterpriseExchangePanel order={detail} operationToken={operationToken} unavailable={order.isFetching || Boolean(order.error)} onApplied={async receipt => {
      const [currentOrder, currentChanges] = await Promise.all([order.refetch({ throwOnError: true }), changes.refetch({ throwOnError: true })]);
      if (currentOrder.data?.id !== receipt.orderId || !currentChanges.data?.some(change => change.id === receipt.changeId && change.orderId === receipt.orderId
        && change.workspaceId === receipt.workspaceId && change.type === "post_pickup_exchange" && change.status === "applied" && change.idempotencyKey === receipt.coreIdempotencyKey)) throw new Error(t("原换货变更刷新仍待核对"));
    }}/><QueryState loading={inspections.isLoading} error={inspections.error}>{inspections.data?.length ? <div className={detailStyles.panelCard}><div className={detailStyles.panelBody}><ListSection title={t("检查、使用量与异常审核")}><Space orientation="vertical" style={{ width: "100%" }} size={16}>
        {(inspections.data ?? []).some(record => Boolean(record.usageReadings?.length)) && <Table rowKey={(row) => `${row.inspectionId}:${row.fieldCode}`} size="small" pagination={false} onRefresh={() => inspections.refetch()} loading={inspections.isLoading} refreshing={inspections.isFetching} dataSource={(inspections.data ?? []).flatMap((record) => (record.usageReadings ?? []).map((reading) => ({ ...reading, inspectionId: record.id, stage: record.stage, corrections: (record.usageCorrections ?? []).filter((correction) => correction.fieldCode === reading.fieldCode) })))} columns={[
          { title: t("阶段"), dataIndex: "stage", render: (value) => value === "pickup" ? t("领取基线") : t("归还读数") },
          { title: t("读数字段"), dataIndex: "fieldCode" },
          { title: t("领取基线"), dataIndex: "baseline", render: (value) => value ?? "-" },
          { title: t("当前有效读数"), dataIndex: "current" },
          { title: t("使用量"), dataIndex: "delta", render: (value) => value ?? "-" },
          { title: t("修正记录"), render: (_, row) => {
             const latest = row.corrections?.at(-1);
             return latest ? <Typography.Text type="secondary">{t("原")} {latest.from} → {latest.to} · {latest.operator}<br />{latest.reason}</Typography.Text> : "-";
           } },
          { title: t("操作"), render: (_, row) => canOperate ? <Button type="link" size="small" onClick={() => {
             usageCorrectionForm.resetFields();
             usageCorrectionForm.setFieldsValue({ correctedCurrent: row.current });
             setUsageCorrection({ inspectionId: row.inspectionId, fieldCode: row.fieldCode, stage: row.stage, current: row.current, baseline: row.baseline });
           }}>{t("修正读数")}</Button> : "-" }
        ]} />}
        <Table rowKey="id" size="small" pagination={false} onRefresh={() => inspections.refetch()} loading={inspections.isLoading} refreshing={inspections.isFetching} dataSource={inspections.data ?? []} columns={[
          { title: t("检查记录"), render: (_, row) => <>{row.exchangeId ? t("换货") + " · " : ""}{row.stage === "pickup" ? t("领取检查") : t("归还检查")}<br /><Typography.Text type="secondary">{row.templateCode} · {row.templateVersion}</Typography.Text></> },
          { title: t("照片/证据引用"), dataIndex: "attachments", render: (value: string[]) => value?.length ? <Space size={[4, 4]} wrap>{value.map((ref) => <span className={detailStyles.neutralChip} key={ref}>{ref}</span>)}</Space> : <Typography.Text type="secondary">{t("未登记")}</Typography.Text> },
          { title: t("操作人"), dataIndex: "operator" },
          { title: t("时间"), dataIndex: "createdAt", render: (value) => new Date(value).toLocaleString() }
        ]} />
        {(inspections.data ?? []).some(record => record.exceptions.length > 0) && <Table rowKey={(row) => `${row.inspectionId}:${row.exceptionIndex}`} pagination={false} onRefresh={() => inspections.refetch()} loading={inspections.isLoading} refreshing={inspections.isFetching} dataSource={(inspections.data ?? []).flatMap((record) => record.exceptions.map((exception, exceptionIndex) => ({ ...exception, inspectionId: record.id, exceptionIndex, stage: record.stage, operator: record.operator })))} columns={[
          { title: t("阶段"), dataIndex: "stage", render: (value) => value === "pickup" ? t("领取") : t("归还") },
          { title: t("异常"), render: (_, row) => <>{row.code} · {row.description}<br /><Typography.Text type="secondary">{row.allocationId ? `${t("关联分配：")}${row.allocationId}` : t("本批全部归还资源")}</Typography.Text></> },
          { title: t("建议费用"), dataIndex: "suggestedChargeAmount", render: (value) => value === undefined ? "-" : money(Number(value)) },
          { title: t("审核"), dataIndex: "reviewStatus", render: (value) => <DataTableStatus variant="soft" tone={value === "approved" ? "success" : value === "rejected" ? "neutral" : "warning"}>{value === "approved" ? t("已通过") : value === "rejected" ? t("已驳回") : t("待审核")}</DataTableStatus> },
          { title: t("最终费用"), dataIndex: "approvedChargeAmount", render: (value) => value === undefined ? "-" : money(Number(value)) },
          { title: t("赔偿责任认定"), dataIndex: "liability", render: (value: string | undefined) => t(({ customer: "客户承担赔偿责任", normal_wear: "正常使用损耗", lessor: "出租方责任", third_party: "第三方责任，非客户承担", undetermined: "责任未明，暂不收费" } as Record<string, string>)[value ?? "undetermined"] ?? "责任未明，暂不收费") },
          { title: t("事故与免赔裁定依据"), render: (_, row) => <><Typography.Text>{row.incidentAt ? dayjs(row.incidentAt).format("YYYY-MM-DD HH:mm") : t("未登记")}</Typography.Text><br /><Typography.Text type="secondary">{row.incidentBasis ?? "-"}</Typography.Text>{row.waiverCustomerChargeCeiling !== undefined && <><br />{t("客户承担上限")}: {money(row.waiverCustomerChargeCeiling)}<br /><Typography.Text type="secondary">{row.waiverOccurrenceId ?? row.waiverServiceId} · {row.waiverTermsVersion}</Typography.Text></>}</> },
          { title: t("客户响应"), render: (_, row) => row.customerResponseStatus === "pending" ? <DataTableStatus variant="soft" tone="warning">{t("待确认/申诉")}</DataTableStatus> : row.customerResponseStatus === "confirmed" ? <DataTableStatus variant="soft" tone="success">{t("已确认")}</DataTableStatus> : row.customerResponseStatus === "disputed" ? <DataTableStatus variant="soft" tone="error">{t("已申诉")}</DataTableStatus> : row.customerResponseStatus === "not_required" ? <span className={detailStyles.neutralChip}>{t("无需确认")}</span> : "-" },
          { title: t("操作"), render: (_, row) => {
            const canReview = canReviewFees && row.reviewStatus === "pending";
            const canRecordResponse = canReviewFees && row.reviewStatus === "approved" && Number(row.approvedChargeAmount ?? 0) > 0 && row.customerResponseStatus !== "confirmed";
            const canAdjust = canReviewFees && row.reviewStatus === "approved" && row.customerResponseStatus === "disputed" && Number(row.approvedChargeAmount ?? 0) > 0;
            return <Space>
             {canReview && <Button type="link" onClick={() => { setExceptionReview({ inspectionId: row.inspectionId, exceptionIndex: row.exceptionIndex, description: row.description, suggested: row.suggestedChargeAmount }); exceptionReviewForm.setFieldsValue({ decision: "approved", approvedChargeAmount: row.suggestedChargeAmount }); }}>{t("审核")}</Button>}
             {canRecordResponse && <Button type="link" onClick={() => { setExceptionCustomerResponse({ inspectionId: row.inspectionId, exceptionIndex: row.exceptionIndex, description: row.description, status: row.customerResponseStatus }); exceptionCustomerResponseForm.setFieldsValue({ decision: "confirmed" }); }}>{t("记录客户响应")}</Button>}
             {canAdjust && <Button type="link" onClick={() => { setExceptionAdjustment({ inspectionId: row.inspectionId, exceptionIndex: row.exceptionIndex, description: row.description, current: Number(row.approvedChargeAmount), suggested: row.suggestedChargeAmount }); exceptionAdjustmentForm.setFieldsValue({ approvedChargeAmount: Number(row.approvedChargeAmount), reason: undefined }); }}>{t("复核金额")}</Button>}
            {!(canReview || canRecordResponse || canAdjust) && "-"}
          </Space>; } }
        ]} />}
      </Space></ListSection></div></div> : <div className={detailStyles.panelCard}><div className={detailStyles.panelBody}><ListSection title={t("检查记录")} extra={<Button onClick={() => void inspections.refetch()}>{t("刷新记录")}</Button>}><p className={detailStyles.note}>{t("尚未登记检查记录")}</p></ListSection></div></div>}</QueryState>{relatedWorkOrders.data?.length || relatedDispositions.data?.length ? (
        <div className={detailStyles.panelCard}><div className={detailStyles.panelBody}><ListSection title={t("归还处置与养护工单")}>
          {relatedWorkOrders.data?.length ? (
            <Table<RentalWorkOrder> rowKey="id" size="small" pagination={false} onRefresh={() => relatedWorkOrders.refetch()} loading={relatedWorkOrders.isLoading} refreshing={relatedWorkOrders.isFetching} dataSource={relatedWorkOrders.data} columns={[
              { title: t("工单号"), dataIndex: "workNo", width: 190 },
              { title: t("类型"), dataIndex: "type", width: 110, render: (value) => t(String(value)) },
              { title: t("状态"), dataIndex: "status", width: 110, render: (value) => { const status = WORK_ORDER_STATUS_LABELS[value] ?? { label: value, color: "default" }; const tone = status.color === "success" ? "success" : status.color === "warning" ? "warning" : status.color === "error" ? "error" : status.color === "processing" ? "info" : "neutral"; return <DataTableStatus variant="soft" tone={tone}>{t(status.label)}</DataTableStatus>; } },
              { title: t("处理人"), render: (_, row) => row.assigneeName || row.assigneeId || t("未派工") },
              { title: t("原因"), dataIndex: "reason", ellipsis: true }
            ]} />
          ) : (
            <Typography.Text type="secondary">{t("本订单暂无关联养护工单。")}</Typography.Text>
          )}
          {relatedDispositions.data?.length ? (
            <>
              <Typography.Paragraph type="secondary" style={{ margin: 0 }}>{t("归还处置（周转/隔离）：")}</Typography.Paragraph>
              <Table<RentalStockDisposition> rowKey="id" size="small" pagination={false} onRefresh={() => relatedDispositions.refetch()} loading={relatedDispositions.isLoading} refreshing={relatedDispositions.isFetching} dataSource={relatedDispositions.data} columns={[
                { title: t("归还批次"), dataIndex: "returnBatchKey", ellipsis: true },
                { title: t("数量"), dataIndex: "quantity", width: 70 },
                { title: t("状态"), dataIndex: "status", width: 110, render: (value) => ({ buffered: <DataTableStatus variant="soft" tone="warning">{t("周转缓冲")}</DataTableStatus>, blocked: <DataTableStatus variant="soft" tone="error">{t("异常隔离")}</DataTableStatus>, restored: <DataTableStatus variant="soft" tone="success">{t("已恢复")}</DataTableStatus>, written_off: <DataTableStatus variant="soft" tone="neutral">{t("已核销")}</DataTableStatus> }[value as string] ?? String(value)) },
                { title: t("阻断原因"), dataIndex: "blockReason", render: (value) => value ?? "-" },
                { title: t("预计恢复"), dataIndex: "bufferUntil", width: 170, render: (value) => new Date(value).toLocaleString() }
              ]} />
            </>
          ) : null}
          {canViewWorkOrders && <Button type="link" style={{ padding: 0 }} onClick={() => navigation.openWorkOrders()}>{t("前往养护工单管理")}</Button>}
        </ListSection></div></div>
      ) : null}</div> },
    { key: "records", label: t("记录与单据"), children: <div className={detailStyles.stack}>
      {Boolean(extensions.data?.length) && <div className={detailStyles.panelCard}><div className={detailStyles.panelBody}><ListSection title={t("续租记录")}>
        <Alert type="info" showIcon title={order.data.ruleSnapshot?.extension?.pricingMode === "original_total" ? t("按原价格重算完整租期，只补差价") : t("新增时段单独计费")} description={t("续租方式以本单规则快照为准；须检查后续占用及缓冲，原始账单保留。缓冲只占库存，不计租金。")}  />
        <Table<RentalOrderExtension> rowKey="id" size="small" pagination={false} onRefresh={() => extensions.refetch()} loading={extensions.isLoading} refreshing={extensions.isFetching} dataSource={extensions.data ?? []} columns={[
          { title: t("次序"), dataIndex: "sequence", width: 72 },
          { title: t("延长期间"), render: (_, row) => <>{dayjs(row.originalEndAt).format("YYYY-MM-DD HH:mm")} → {dayjs(row.newEndAt).format("YYYY-MM-DD HH:mm")}</> },
          { title: t("租金差额"), align: "right", render: (_, row) => money(row.rentalAmount) },
          { title: t("增值服务"), align: "right", render: (_, row) => money(row.serviceAmount) },
          { title: t("需补差价"), align: "right", render: (_, row) => <b>{money(row.payableAmount)}</b> },
          { title: t("退款审核"), render: (_, row) => row.pricingSnapshot?.refundReview ? <>{money(row.pricingSnapshot.refundReview.amount)} · {t({ pending: "待审核", approved: "已核减（实际退款另办）", rejected: "已拒绝", superseded: "已由后续重算替代" }[row.pricingSnapshot.refundReview.status])}</> : "—" },
          { title: t("结算方式"), render: (_, row) => <span className={detailStyles.neutralChip}>{t(row.settlementMode === "monthly" ? "企业月结" : "客户补款")}</span> },
          { title: t("状态"), render: (_, row) => <DataTableStatus variant="soft" tone={row.status === "effective" ? "success" : row.status === "pending_payment" ? "warning" : "neutral"}>{t({ pending_payment: "待补款", effective: "已生效", cancelled: "已取消", expired: "已过期" }[row.status])}</DataTableStatus> },
          { title: t("价格版本"), render: (_, row) => row.priceVersion ?? "—" },
          { title: t("操作"), align: "right", render: (_, row) => row.status === "pending_payment" ? <Button type="link" loading={payExtension.isPending} onClick={() => payExtension.mutate(row.id)}>{t("确认补款")}</Button> : row.pricingSnapshot?.refundReview?.status === "pending" && canReviewFees ? <Button type="link" onClick={() => { setExtensionRefundReview(row); extensionRefundForm.setFieldsValue({ decision: "approved", reason: "" }); }}>{t("审核退款差额")}</Button> : "—" }
        ]} />
      </ListSection></div></div>}{Boolean(changes.data?.length) && <div className={detailStyles.panelCard}><div className={detailStyles.panelBody}><ListSection title={t("订单变更记录")} extra={<span className={detailStyles.neutralChip}>{t("原订单与原报价快照保留")}</span>}>
        <Table rowKey="id" size="small" pagination={false} onRefresh={() => changes.refetch()} loading={changes.isLoading} refreshing={changes.isFetching} dataSource={changes.data ?? []} columns={[
          { title: t("时间"), dataIndex: "appliedAt", render: (value) => value ? dayjs(value).format("YYYY-MM-DD HH:mm") : "—" },
          { title: t("变更"), render: (_, row) => t(row.type === "resume_pickup" ? "待确认爽约恢复领取" : row.type === "post_pickup_exchange" ? "取货后换货" : row.type === "service_cancel" ? "取货前取消服务" : "取货前整行部分取消") },
          { title: t("取消商品"), render: (_, row) => (("lineIds" in row.request ? row.request.lineIds ?? [] : []).map((lineId) => detail.lines.find((line) => line.id === lineId)?.itemGroupName ?? lineId).join(locale === "en-US" ? ", " : "、")) },
          { title: t("退款差额"), align: "right", render: (_, row) => money(row.refundAmount) },
          { title: t("补款差额"), align: "right", render: (_, row) => money(row.additionalAmount) },
          { title: t("原因"), render: (_, row) => row.request.reason }
        ]} />
      </ListSection></div></div>}
      <div className={detailStyles.panelCard}><div className={detailStyles.panelBody}><ListSection title={t("订单资料")}><Descriptions column={{ xs: 1, md: 2, xl: 4 }} items={[{ key: "createdAt", label: t("创建时间"), children: detail.createdAt && dayjs(detail.createdAt).isValid() ? dayjs(detail.createdAt).format("YYYY-MM-DD HH:mm") : "—" },
{ key: "quote", label: t("报价"), children: detail.quoteNo },
{ key: "pricing", label: t("价格版本"), children: detail.pricingPlanVersion },
{ key: "rule", label: t("规则版本"), children: detail.ruleVersion },
{ key: "calendar", label: t("日历版本"), children: detail.calendarVersion ?? t("未发布") }]} /></ListSection></div></div>
      <OrderDocumentsPanel
        order={detail}
        inspections={inspections.data ?? []}
        templates={templates.data ?? []}
        funding={funding.data}
        terminology={profile.data?.terminology}
        money={money}
      />
      <details className={`${detailStyles.disclosureCard} ${detailStyles.assistant}`}><summary>{t("订单业务助手")}</summary><div className={detailStyles.disclosureBody}>{id && <OrderFactsEntry key={id} orderId={id} />}</div></details>
    </div> },
  ]} />
</div>}</QueryState>
     <Modal presentation="side" title={inspectionReturnItems?.length ? t("部分归还检查") : inspection?.name} open={Boolean(inspection)} onCancel={() => inspectionEditor.dismiss(closeInspection)} onConfirm={inspectionEditor.confirm} confirmLoading={inspectionEditor.busy || inspect.isPending || inspectionClosing} cancelButtonProps={{ loading: inspectionClosing, disabled: inspectionClosing || inspect.isPending || inspectionEditor.busy }} okButtonProps={{ disabled: inspectionClosing }} closable={!inspectionClosing && !inspect.isPending && !inspectionEditor.busy} destroyOnHidden>
      {inspection && <Form form={inspectionForm} disabled={inspectionEditor.busy} layout="vertical" {...inspectionEditor.formProps}>
        {inspectionReturnItems?.length ? <Alert type="info" showIcon title={`${t("本次检查并归还")} ${inspectionReturnItems.length}${t("个分配项")}`} description={t("只会释放本批实物；剩余项目继续在租。最后一批请使用整单归还，以统一结算逾期和提前归还。")} style={{ marginBottom: 16 }} /> : null}
        {inspection.fields.map((field) => <Form.Item key={field.code} name={field.code} label={field.label} rules={inspectionFieldRules(field, t)}>{field.type === "number" ? <InputNumber suffix={field.unit} style={{ width: "100%" }} /> : field.type === "boolean" ? <Select options={[{ value: true, label: t("是 / 正常") }, { value: false, label: t("否 / 异常") }]} /> : <Input />}</Form.Item>)}
        {isCarrierShipping && inspection.stage === "pickup" && <Form.Item name="carrierActualAt" label={t("客户实际签收时间（起租时间）")} rules={[{ required: true, message: t("请填写凭证对应的客户实际签收时间") }, { validator: async (_, value: Dayjs | undefined) => { if (value && value.isAfter(dayjs())) throw new Error(t("签收时间不能晚于当前时间")); } }]}><DatePicker showTime style={{ width: "100%" }} disabledDate={(date) => date.isAfter(dayjs(), "day")} /></Form.Item>}
        {isCarrierShipping ? <Form.Item label={t("签收 / 实物验收凭证")} required extra={t("请上传与登记时间相符的客户签收或仓库验收凭证；没有可靠凭证时不要提交。") }>
          <Upload accept="image/jpeg,image/png,image/webp,application/pdf" multiple maxCount={10} fileList={carrierEvidenceFiles} customRequest={carrierEvidenceUploadRequest} onChange={({ fileList }) => setCarrierEvidenceFiles(fileList as UploadFile<{ id: string; mimeType: string }>[])}>
            <Button icon={<UploadOutlined />}>{t("上传凭证（图片或 PDF）")}</Button>
          </Upload>
        </Form.Item> : <Form.Item name="attachmentsText" label={t("照片/证据引用")}><Input.TextArea rows={3} placeholder={t("每行填写一个文件服务返回的引用；不填写本地文件路径")} /></Form.Item>}
        {inspection.stage === "return" && <Card size="small" title={t("异常与损坏建议（可选)")}><Alert type="info" showIcon title={t("检查员只记录事实和建议损失额，不会直接向客户计费。")} style={{ marginBottom: 12 }} /><Form.Item name="exceptionCode" label={t("异常编码")}><Input placeholder="damage / missing_item / cleaning" /></Form.Item><Form.Item name="exceptionDescription" label={t("异常说明")}><Input.TextArea rows={2} /></Form.Item><Form.Item name="exceptionAllocationId" label={t("关联实物/分配项")} extra={t("不选择时按本批全部归还资源处理")}><Select allowClear placeholder={t("选择本次归还的具体资源")} options={(detail?.allocations ?? []).filter((allocation) => allocation.status === "picked_up" && (!inspectionReturnItems?.length || inspectionReturnItems.some((item) => item.allocationId === allocation.id))).map((allocation) => ({ value: allocation.id, label: `${allocation.assetNo ?? groups.data?.find((group) => group.id === allocation.itemGroupId)?.name ?? t("数量库存")} · ${allocation.id}` }))} /></Form.Item><Form.Item name="exceptionChargeAmount" label={t("建议损失金额")}><InputNumber min={0} precision={2} prefix={symbol} style={{ width: "100%" }} /></Form.Item></Card>}
      </Form>}
     </Modal>
     <Modal presentation="side" title={t("续租 / 延期")} open={extensionOpen} onCancel={() => extensionEditor.dismiss(() => { setExtensionOpen(false); invalidateExtensionPreview(); })} destroyOnHidden width={640}
      footer={[
        <Button key="cancel" onClick={() => extensionEditor.dismiss(() => { setExtensionOpen(false); invalidateExtensionPreview(); })}>{t("取消")}</Button>,
        <Button key="preview" loading={previewExtension.isPending} disabled={extensionEditor.busy || !canExtend}
          onClick={() => runPreview(extensionEditor.key, async () => previewExtension.mutateAsync(await extensionEditor.validate()))}>
          {t("试算费用")}
        </Button>,
        <Button key="submit" type="primary" disabled={!extensionPreview || extensionEditor.busy}
          loading={extensionEditor.busy || applyExtension.isPending}
          onClick={() => void extensionEditor.confirm().catch(() => undefined)}>
          {extensionPreview?.paymentRequired ? t("提交申请（待补款）") : t("提交并生效")}
        </Button>
      ]} cancelButtonProps={{ disabled: extensionEditor.busy }} closable={!extensionEditor.busy}>
      <Form form={extensionForm} disabled={extensionEditor.busy} {...extensionEditor.formProps} layout="vertical">
        <Alert type="info" showIcon title={t("先检查后续占用及缓冲，再计算续租费")} description={order.data?.ruleSnapshot?.extension?.pricingMode === "original_total" ? t("从原起租时间算到新归还时间，沿用原价格版本和原优惠规则，扣除此前已计金额；零差额无需补款，负差额另走退款审核。") : t("原租期费用不变，新增时段按申请续租时的价格单独计算，不追溯重算原订单优惠。")} style={{ marginBottom: 16 }} />
        <Form.Item label={t("当前归还时间")}>
          <Input disabled value={dayjs(detailEndAt).format("YYYY-MM-DD HH:mm")} />
        </Form.Item>
        <Form.Item name="newEndAt" label={t("新的归还时间")} rules={[{ required: true, message: t("请选择新的归还时间") }]}>
          {/* 换时间就作废上一次试算：让"金额"和"时间"不可能对不上。 */}
          <DatePicker showTime format="YYYY-MM-DD HH:mm" style={{ width: "100%" }} onChange={invalidateExtensionPreview} disabledDate={(current) => current.isBefore(dayjs(detailEndAt), "day")} />
        </Form.Item>
        <Form.Item name="memo" label={t("备注")}><Input.TextArea rows={2} placeholder={t("客户申请原因、沟通记录等")} /></Form.Item>
        {extensionPreview && <ListSection title={t("试算结果")}>
          <Descriptions column={2} size="small" items={[
            { key: "period", label: t("延长期间"), span: 2, children: `${dayjs(extensionPreview.originalEndAt).format("MM-DD HH:mm")} → ${dayjs(extensionPreview.newEndAt).format("MM-DD HH:mm")}` },
            { key: "units", label: t("计费单位数"), children: extensionPreview.billableUnits },
            ...(extensionPreview.pricingSnapshot ? [
              { key: "previous", label: t("此前已计应付"), children: money(extensionPreview.pricingSnapshot.previousPayableAmount) },
              { key: "recalculated", label: t("新租期重算应付"), children: money(extensionPreview.pricingSnapshot.recalculatedPayableAmount) },
            ] : []),
            { key: "rental", label: t("租金差额"), children: money(extensionPreview.rentalAmount) },
            { key: "service", label: t("新增服务费"), children: money(extensionPreview.serviceAmount) },
            { key: "deposit", label: t("押金差额"), children: money(extensionPreview.depositDelta) },
            { key: "preauth", label: t("预授权差额"), children: money(extensionPreview.preAuthDelta) },
            { key: "payable", label: t("本次需补差价"), children: <b>{money(extensionPreview.payableAmount)}</b> },
            { key: "refund", label: t("待审核退款差额"), children: money(extensionPreview.pricingSnapshot?.refundReview?.amount) },
            { key: "settlement", label: t("生效方式"), span: 2, children: extensionPreview.paymentRequired ? t("补差价后才延长租期与占用") : extensionPreview.payableAmount === 0 ? t("无需补款即可续租；若有负差额，另行审核退款") : t("企业月结：提交即生效，差额记入月结") },
            { key: "version", label: t("价格版本"), children: extensionPreview.priceVersion ?? "—" },
            { key: "rule", label: t("规则版本"), children: extensionPreview.ruleVersion }
          ]} />
          <Table size="small" pagination={false}  rowKey="code" onRefresh={null} dataSource={extensionPreview.chargeLines} columns={[
            { title: t("费用"), dataIndex: "name" },
            { title: t("金额"), align: "right", render: (_, row) => money(row.amount) },
            { title: t("计算说明"), dataIndex: "detail", render: (value) => <span className="muted">{value ?? "—"}</span> }
          ]} />
        </ListSection>}
      </Form>
    </Modal>
    <Modal presentation="side"
      title={t("办理取货后换货")}
      open={postPickupExchangeOpen}
      onCancel={() => postPickupExchangeEditor.dismiss(() => { setPostPickupExchangeOpen(false); setPostPickupExchangePreview(undefined); setExchangeTarget(undefined); postPickupExchangeForm.resetFields(); })}
      destroyOnHidden
      width={760}
      footer={[
        <Button key="cancel" onClick={() => postPickupExchangeEditor.dismiss(() => { setPostPickupExchangeOpen(false); setPostPickupExchangePreview(undefined); setExchangeTarget(undefined); postPickupExchangeForm.resetFields(); })}>{t("取消")}</Button>,
        <Button key="preview" loading={previewPostPickupExchange.isPending} disabled={postPickupExchangeEditor.busy || !canOperate}
          onClick={() => runPreview(postPickupExchangeEditor.key, async () => previewPostPickupExchange.mutateAsync(await postPickupExchangeEditor.validate(["orderLineId", "allocationId",
            "replacementItemGroupId", "replacementAssetId", "replacementPricingGroupId", "priceBasis", "originalDisposition", "condition", "cancelServiceOccurrenceIds", "services"])))}>
          {t("试算换货差额")}
        </Button>,
        <SaveButton key={postPickupExchangeEditor.key} disabled={!postPickupExchangePreview} label={t("确认换货")} form={postPickupExchangeForm} pending={postPickupExchangeEditor.busy || applyPostPickupExchange.isPending} onSave={postPickupExchangeEditor.submit} />
      ]} cancelButtonProps={{ disabled: postPickupExchangeEditor.busy }} closable={!postPickupExchangeEditor.busy}
    >
      <Form
        form={postPickupExchangeForm} disabled={postPickupExchangeEditor.busy} {...postPickupExchangeEditor.formProps}
        layout="vertical"
        initialValues={{ priceBasis: "original_order_price", originalDisposition: "return_to_warehouse", customerConfirmed: false }}
        onValuesChange={(changed, values) => {
          postPickupExchangeEditor.formProps.onValuesChange?.(changed, values);
          if (Object.keys(changed).some((key) => !["customerConfirmed", "reason", "pickupTemplateId", "pickupResults", "pickupAttachmentsText", "pickupCustomerConfirmed"].includes(key))) {
            setPostPickupExchangePreview(undefined);
            postPickupExchangeForm.setFieldsValue({ pickupTemplateId: undefined, pickupResults: undefined, pickupAttachmentsText: undefined, pickupCustomerConfirmed: false });
          }
          if (Object.prototype.hasOwnProperty.call(changed, "pickupTemplateId")) postPickupExchangeForm.setFieldsValue({ pickupResults: undefined, pickupCustomerConfirmed: false });
          if (Object.prototype.hasOwnProperty.call(changed, "allocationId")) {
            const allocation = exchangeableAllocations.find((row) => row.id === values.allocationId);
            postPickupExchangeForm.setFieldValue("orderLineId", allocation?.orderLineId);
            postPickupExchangeForm.setFieldValue("replacementItemGroupId", undefined);
            postPickupExchangeForm.setFieldValue("replacementAssetId", undefined);
            postPickupExchangeForm.setFieldValue("replacementPricingGroupId", undefined);
            setExchangeTarget(undefined);
          }
          if (Object.prototype.hasOwnProperty.call(changed, "replacementItemGroupId")) {
            postPickupExchangeForm.setFieldValue("replacementAssetId", undefined);
            postPickupExchangeForm.setFieldValue("replacementPricingGroupId", undefined);
            setExchangeTarget(values.orderLineId && values.replacementItemGroupId ? { exchangeOrderLineId: values.orderLineId, replacementItemGroupId: values.replacementItemGroupId } : undefined);
          }
        }}

      >
        <Alert type="info" showIcon title={t("仅支持租赁中的整行换货；新商品会立即锁定。原商品可返回仓库释放库存，或下架隔离。金额按所选价格依据重算，差额统一进入订单结算。")} style={{ marginBottom: 16 }} />
        <Form.Item name="orderLineId" hidden><Input /></Form.Item>
        <Form.Item name="allocationId" label={t("要换出的已领取商品")} rules={[{ required: true, message: t("请选择本次换货商品") }]}>
          <Select
            placeholder={t("选择一条完整领取的商品行")}
            options={exchangeableAllocations.map((allocation) => {
              const line = detail?.lines.find((row) => row.id === allocation.orderLineId);
              return { value: allocation.id, label: (line?.itemGroupName ?? t("商品")) + " × " + allocation.quantity + (allocation.assetNo ? " · " + allocation.assetNo : "") };
            })}
          />
        </Form.Item>
        <Form.Item name="replacementItemGroupId" label={t("替换后的商品型号")} rules={[{ required: true, message: t("请选择替换型号") }]}>
          <Select
            placeholder={selectedExchangeLine ? t("选择同库存方式的启用型号") : t("请先选择换出商品")}
            disabled={!selectedExchangeLine}
            options={exchangeReplacementGroups.map((group) => ({ value: group.id, label: group.name + "（" + group.code + "）" }))}
          />
        </Form.Item>
        {selectedExchangeLine?.inventoryMode === "serialized" && <Form.Item name="replacementAssetId" label={t("新商品资产")} rules={[{ required: true, message: t("请选择可用的新资产") }]}>
          <Select
            loading={exchangeAssetCandidates.isLoading}
            disabled={!selectedReplacementGroupId || exchangeAssetCandidates.isError}
            placeholder={exchangeAssetCandidates.isError ? t("无法读取候选资产，请刷新重试") : t("选择订单领取地点当前可用的资产")}
            options={(selectedExchangeCandidateRow?.candidates ?? []).map((candidate) => ({ value: candidate.assetId, disabled: !candidate.available, label: candidate.available ? candidate.assetNo : candidate.assetNo + " · " + t(candidate.reason ?? "不可用") }))}
          />
        </Form.Item>}
        {selectedExchangeLine?.pricingGroupId && selectedReplacementGroupId && !(
          selectedExchangeLine.pricingGroupMemberItemGroupIds?.includes(selectedReplacementGroupId)
          ?? pricingGroups.data?.find((group) => group.id === selectedExchangeLine.pricingGroupId)?.memberItemGroupIds.includes(selectedReplacementGroupId)
          ?? false
        ) && <Form.Item name="replacementPricingGroupId" label={t("新商品所属定价组")} rules={[{ required: true, message: t("新型号不在原定价组内，请选择一个包含该型号的定价组") }]}>
          <Select loading={pricingGroups.isLoading} placeholder={t("选择包含该型号的定价组")} options={replacementPricingGroupOptions.map((group) => ({ value: group.id, label: group.name + "（" + group.code + "）" }))} />
        </Form.Item>}
        <Form.Item name="priceBasis" label={t("换货计价方式")} rules={[{ required: true }]}>
          <Select options={[
            { value: "original_order_price", label: t("按原订单价格版本重算") },
            { value: "replacement_current_price", label: t("按新商品当前价格重算") }
          ]} />
        </Form.Item>
        <Form.Item name="originalDisposition" label={t("原商品处理方式")} rules={[{ required: true }]}>
          <Select options={[
            { value: "return_to_warehouse", label: t("返回仓库并释放库存") },
            { value: "off_shelf", label: t("下架隔离，不释放库存") }
          ]} />
        </Form.Item>
        <Form.Item name="cancelServiceOccurrenceIds" label={t("一并取消未开始的可选服务")}>
          <Select mode="multiple" allowClear placeholder={t("仅未开始服务；仍触发的强制服务须先重新选择替代承诺")} options={(detail?.serviceSnapshots ?? []).filter((row) => Boolean(row.occurrenceId) && (row.executionStatus ?? "not_started") === "not_started" && (!row.refundStatus || row.refundStatus === "none")).map((row) => ({ value: row.occurrenceId, label: row.serviceName + " × " + row.quantity + (row.requiredByRule ? " · " + t("业务规则要求") : "") }))} />
        </Form.Item>
        <Alert type="info" showIcon title={t("替换服务须重新选择地点、实际服务时段和数量。原已执行事实保留，新收费和条款经客户确认；预览不占容量，提交时原子预留。保障不得追溯原故障事件。")} />
        {exchangeServices.isError && <Alert type="error" showIcon title={t("当前服务选项读取失败，请重试；不能把失败当作无需服务")} />}
        <Form.List name="services">
          {(fields, { add, remove }) => <Space orientation="vertical" style={{ width: "100%" }}>
            {fields.map(field => <Card key={field.key} size="small" title={t("替换商品新增服务")} extra={<Button onClick={() => remove(field.name)}>{t("移除")}</Button>}>
              <Form.Item name={[field.name, "serviceId"]} label={t("服务")} rules={[{ required: true }]}>
                <Select loading={exchangeServices.isLoading} options={(exchangeServices.data ?? []).map(row => ({ value: row.id,
                  label: row.name + (row.selectionMode === "mandatory" ? " · " + t("业务规则要求") : "") }))} />
              </Form.Item>
              <Form.Item name={[field.name, "quantity"]} label={t("份数")} rules={[{ required: true }]}><InputNumber min={1} precision={0} /></Form.Item>
              <Form.Item name={[field.name, "serviceLocationId"]} label={t("服务地点")} rules={[{ required: true }]}>
                <Select options={[{ value: detail?.fulfillmentLocationId, label: detail?.fulfillmentLocationSnapshot?.name ?? t("订单领取地点") },
                  ...(detail?.returnLocationId && detail.returnLocationId !== detail.fulfillmentLocationId
                    ? [{ value: detail.returnLocationId, label: detail.returnLocationSnapshot?.name ?? t("订单归还地点") }] : [])]} />
              </Form.Item>
              <Form.Item name={[field.name, "scheduledStartAt"]} label={t("服务开始时间")} rules={[{ required: true }]}><DatePicker showTime /></Form.Item>
              <Form.Item name={[field.name, "scheduledEndAt"]} label={t("服务结束时间")} rules={[{ required: true }]}><DatePicker showTime /></Form.Item>
            </Card>)}
            <Button disabled={exchangeServices.isError || exchangeServices.isLoading} onClick={() => add({ quantity: 1, serviceLocationId: detail?.fulfillmentLocationId })}>{t("重新选择服务")}</Button>
          </Space>}
        </Form.List>
        <Form.Item name="condition" label={t("原商品检查情况")} rules={[{ required: true, whitespace: true, message: t("请记录原商品检查情况") }]}>
          <Input.TextArea rows={3} maxLength={500} placeholder={t("记录外观、配件、读数和异常；异常费用仍须另行审核")} />
        </Form.Item>
        {postPickupExchangePreview?.exchange?.pickupInspection && <ListSection title={t("新商品领取检查")}>
          {postPickupExchangePreview.exchange.pickupInspection.required && !postPickupExchangePreview.exchange.pickupInspection.templates.length
            ? <Alert type="error" showIcon title={t("替换商品要求领取检查，但缺少可用模板，暂不能交付")} />
            : <Form.Item name="pickupTemplateId" label={t("领取检查模板")} rules={[{ required: postPickupExchangePreview.exchange.pickupInspection.required }]}>
              <Select allowClear options={postPickupExchangePreview.exchange.pickupInspection.templates.map(row => ({ value: row.id, label: row.name + " · " + row.version }))} />
            </Form.Item>}
          {replacementPickupTemplate && <>
            {replacementPickupTemplate.fields.map(field => <Form.Item key={`${replacementPickupTemplate.id}:${field.code}`} preserve={false}
              name={["pickupResults", field.code]} label={field.label} rules={inspectionFieldRules(field, t)}>
              {field.type === "number" ? <InputNumber suffix={field.unit} /> : field.type === "boolean"
                ? <Select options={[{ value: true, label: t("是 / 正常") }, { value: false, label: t("否 / 异常") }]} />
                : field.type === "select" ? <Select options={field.options?.map(value => ({ value, label: value }))} />
                : field.type === "photo" ? <Input.TextArea placeholder={t("每行填写一个文件服务返回的引用；不填写本地文件路径")} /> : <Input />}
            </Form.Item>)}
            <Form.Item name="pickupAttachmentsText" label={t("新商品领取照片/证据引用")}><Input.TextArea rows={2} /></Form.Item>
            <Form.Item name="pickupCustomerConfirmed" valuePropName="checked" rules={[{ validator: (_, value) => value === true
              ? Promise.resolve() : Promise.reject(new Error(t("新商品领取检查须取得客户确认"))) }]}>
              <Checkbox>{t("客户已确认本次新商品领取检查结果")}</Checkbox>
            </Form.Item>
          </>}
        </ListSection>}
        <Form.Item name="reason" label={t("换货原因")} rules={[{ required: true, whitespace: true, message: t("请填写换货原因") }]}>
          <Input.TextArea rows={2} maxLength={500} placeholder={t("例如：原商品故障，经客户确认更换")} />
        </Form.Item>
        <Form.Item name="customerConfirmed" valuePropName="checked" rules={[{ validator: (_, value) => value ? Promise.resolve() : Promise.reject(new Error(t("办理换货前必须取得客户确认"))) }]}>
          <Checkbox>{t("客户已确认替换商品、计价方式、差额、原商品处理方式及本次新增服务价格和条款")}</Checkbox>
        </Form.Item>
        {postPickupExchangePreview?.exchange && <Card size="small" title={t("换货试算结果")}>
          <Descriptions column={2} size="small" items={[
            { key: "from", label: t("换出商品"), children: postPickupExchangePreview.exchange.originalItemGroupName + (postPickupExchangePreview.exchange.replacementAssetNo ? " · " + postPickupExchangePreview.exchange.replacementAssetNo : "") },
            { key: "to", label: t("替换商品"), children: postPickupExchangePreview.exchange.replacementItemGroupName + (postPickupExchangePreview.exchange.replacementAssetNo ? " · " + postPickupExchangePreview.exchange.replacementAssetNo : "") },
            { key: "basis", label: t("价格版本"), children: postPickupExchangePreview.exchange.priceBasis === "original_order_price" ? postPickupExchangePreview.exchange.originalPriceVersion ?? "—" : postPickupExchangePreview.exchange.replacementPriceVersion ?? "—" },
            { key: "rent", label: t("重算后应收"), children: money(postPickupExchangePreview.recalculatedPayableAmount) },
            { key: "difference", label: t("应补差价"), children: <b>{money(postPickupExchangePreview.additionalAmount)}</b> },
            { key: "refund", label: t("待统一结算退差"), children: money(postPickupExchangePreview.refundAmount) },
            { key: "deposit", label: t("押金差额"), children: money(postPickupExchangePreview.depositDelta) },
            { key: "preauth", label: t("预授权差额"), children: money(postPickupExchangePreview.preAuthDelta) }
          ]} />
          {(postPickupExchangePreview.exchange.serviceSnapshots ?? []).map(service => <ListSection key={service.serviceId} title={service.serviceName}>
            <Descriptions column={2} size="small" items={[
              { key: "amount", label: t("本次服务费"), children: money(service.amount) },
              { key: "formula", label: t("计算说明"), children: service.formula },
              { key: "version", label: t("服务 / 条款版本"), children: service.serviceVersion + " / " + service.termsVersion },
              { key: "period", label: t("服务时段"), children: service.scheduledStartAt + " → " + service.scheduledEndAt },
              { key: "terms", label: t("条款"), children: service.terms },
              { key: "capacity", label: t("容量"), children: t(service.requiresCapacity ? "提交时预留并确认；不代表已履约" : "无需预留容量") }
            ]} />
          </ListSection>)}
          {postPickupExchangePreview.warnings.map((warning) => <Alert key={warning} type="warning" showIcon title={t(warning)} style={{ marginTop: 12 }} />)}
        </Card>}
      </Form>
    </Modal>
    <Modal presentation="side"
      title={t("部分取消商品 / 服务")}
      open={partialCancelOpen}
      onCancel={() => partialCancelEditor.dismiss(() => { setPartialCancelOpen(false); setPartialCancelPreview(undefined); partialCancelForm.resetFields(); })}
      destroyOnHidden
      width={680}
      footer={[
        <Button key="cancel" onClick={() => partialCancelEditor.dismiss(() => { setPartialCancelOpen(false); setPartialCancelPreview(undefined); partialCancelForm.resetFields(); })}>{t("取消")}</Button>,
        <Button key="preview" loading={previewPartialCancel.isPending} disabled={partialCancelEditor.busy || !canOperate}
          onClick={() => runPreview(partialCancelEditor.key, async () => {
          const values = await partialCancelEditor.validate(["items", "serviceOccurrenceIds", "serviceItems"]);
          const items = values.items?.filter((item: { lineId?: string; quantity?: number }) => item?.lineId && item.quantity);
          const serviceOccurrenceIds = values.serviceOccurrenceIds?.filter(Boolean);
          const serviceItems = values.serviceItems?.filter((item: { occurrenceId?: string; quantity?: number }) => item?.occurrenceId && item.quantity);
          const hasServices = Boolean(serviceOccurrenceIds?.length) || Boolean(serviceItems?.length);
          if (Boolean(items?.length) === hasServices) {
            message.error(t("请选择商品取消项或未开始的增值服务，且两者只能选一种"));
            throw new Error(t("请选择商品取消项或未开始的增值服务，且两者只能选一种"));
          }
          if (serviceOccurrenceIds?.length && serviceItems?.length) {
            message.error(t("整项取消与按数量取消只能选择一种服务方式"));
            throw new Error(t("整项取消与按数量取消只能选择一种服务方式"));
          }
          return previewPartialCancel.mutateAsync({ type: hasServices ? "service_cancel" : "partial_line_cancel", items, serviceOccurrenceIds, serviceItems });
        })}>{t("试算差额")}</Button>,
        <SaveButton key={partialCancelEditor.key} disabled={!partialCancelPreview} label={t("确认并应用")} form={partialCancelForm} pending={partialCancelEditor.busy || applyPartialCancel.isPending} onSave={partialCancelEditor.submit} />
      ]} cancelButtonProps={{ disabled: partialCancelEditor.busy }} closable={!partialCancelEditor.busy}
    >
      <Form form={partialCancelForm} disabled={partialCancelEditor.busy} layout="vertical" {...partialCancelEditor.formProps} initialValues={{ customerConfirmed: false }}>
        <Alert type="info" showIcon title={t("仅支持取货前部分取消")} description={t("数量库存和一次性耗材可以按数量取消；序列化资产只能整行取消。未开始的可选增值服务可以单独取消，退款按订单快照中的客户净支付计算并释放服务容量。原订单与原报价不会被覆盖；商品与服务取消不能在同一次变更中混合。")} style={{ marginBottom: 16 }} />
        <Form.List name="items">
          {(fields, { add, remove }) => <Space orientation="vertical" style={{ width: "100%" }}>
            {fields.map((field) => <Space key={field.key} align="start" style={{ width: "100%" }}>
              <Form.Item name={[field.name, "lineId"]} rules={[{ required: true, message: t("请选择商品") }]} style={{ flex: 1 }}>
                <Select style={{ width: "var(--rental-control-width-wide)" }} placeholder={t("选择要取消的商品")} onChange={() => setPartialCancelPreview(undefined)} options={(detail?.lines ?? []).filter((line) => (line.cancelledQuantity ?? 0) < line.quantity).map((line) => ({ value: line.id, label: `${line.itemGroupName} · ${t("可取消")} ${line.quantity - (line.cancelledQuantity ?? 0)} ${t("件")}${["quantity", "consumable"].includes(line.inventoryMode) ? (line.inventoryMode === "consumable" ? `（${t("一次性耗材")}）` : `（${t("数量库存")}）`) : `（${t("序列化资产，仅整行")}）`}` }))} />
              </Form.Item>
              <Form.Item name={[field.name, "quantity"]} rules={[{ required: true, message: t("请输入数量") }]}>
                <InputNumber min={1} precision={0} style={{ width: "var(--rental-control-width-compact)" }} placeholder={t("数量")} onChange={() => setPartialCancelPreview(undefined)} />
              </Form.Item>
              <Button type="text" danger aria-label={t("移除取消项")} icon={<MinusCircleOutlined />} onClick={() => { remove(field.name); setPartialCancelPreview(undefined); }} />
            </Space>)}
            <Button type="dashed" icon={<PlusOutlined />} onClick={() => { add({ quantity: 1 }); setPartialCancelPreview(undefined); }}>{t("增加取消项")}</Button>
          </Space>}
        </Form.List>
        <Form.Item name="serviceOccurrenceIds" label={t("整项取消未开始的增值服务")} extra={t("业务规则要求的服务、已开始或已结束的服务不能从此处取消；如需只取消部分数量，请使用下方数量取消。")}>
          <Select
            mode="multiple"
            allowClear
            placeholder={t("可选；与商品取消二选一")}
            onChange={() => setPartialCancelPreview(undefined)}
            options={(detail?.serviceSnapshots ?? []).filter((row) => Boolean(row.occurrenceId) && (row.executionStatus ?? "not_started") === "not_started" && !row.requiredByRule).map((row) => ({
              value: row.occurrenceId,
              label: `${row.serviceName} · ${row.quantity} 份 · 可退 ${money(serviceOccurrenceNetAmount(row))}`
            }))}
          />
        </Form.Item>
        <Form.List name="serviceItems">
          {(fields, { add, remove }) => <Space orientation="vertical" style={{ width: "100%" }}>
            {fields.map((field) => <Space key={field.key} align="start" style={{ width: "100%" }}>
              <Form.Item name={[field.name, "occurrenceId"]} rules={[{ required: true, message: t("请选择服务") }]}>
                <Select style={{ width: "var(--rental-control-width-wide)" }} placeholder={t("选择按数量取消的服务")} onChange={() => setPartialCancelPreview(undefined)} options={(detail?.serviceSnapshots ?? []).filter((row) => Boolean(row.occurrenceId) && (row.executionStatus ?? "not_started") === "not_started" && !row.requiredByRule).map((row) => ({ value: row.occurrenceId, label: `${row.serviceName} · ${t("可取消")} ${row.quantity} ${t("份")}` }))} />
              </Form.Item>
              <Form.Item name={[field.name, "quantity"]} rules={[{ required: true, message: t("请输入数量") }]}>
                <InputNumber min={1} precision={0} style={{ width: "var(--rental-control-width-compact)" }} placeholder={t("数量")} onChange={() => setPartialCancelPreview(undefined)} />
              </Form.Item>
              <Button type="text" danger aria-label={t("移除取消项")} icon={<MinusCircleOutlined />} onClick={() => { remove(field.name); setPartialCancelPreview(undefined); }} />
            </Space>)}
            <Button type="dashed" icon={<PlusOutlined />} onClick={() => { add({ quantity: 1 }); setPartialCancelPreview(undefined); }}>{t("增加服务取消数量项")}</Button>
          </Space>}
        </Form.List>
        <Form.Item name="reason" label={t("变更原因")} rules={[{ required: true, whitespace: true, message: t("请填写变更原因") }]}><Input.TextArea rows={3} maxLength={500} placeholder={t("例如：客户减少租赁设备")} /></Form.Item>
        <Form.Item name="customerConfirmed" valuePropName="checked" rules={[{ validator: (_, value) => value ? Promise.resolve() : Promise.reject(new Error(t("必须取得客户确认"))) }]}><Checkbox>{t("我已取得客户对本次商品取消及金额变化的确认")}</Checkbox></Form.Item>
        {partialCancelPreview && <Card size="small" title={t("试算结果")}>
          <Descriptions column={2} size="small" items={[
            { key: "before", label: t("原最终应收"), children: money(partialCancelPreview.beforePayableAmount) },
            { key: "after", label: t("重算后应收"), children: money(partialCancelPreview.recalculatedPayableAmount) },
            { key: "difference", label: t("差额"), children: <b>{money(partialCancelPreview.differenceAmount)}</b> },
            { key: "deposit", label: t("押金差额"), children: money(partialCancelPreview.depositDelta) },
            { key: "preauth", label: t("预授权差额"), children: money(partialCancelPreview.preAuthDelta) },
            { key: "release", label: t("释放商品资源"), span: 2, children: partialCancelPreview.resourceRelease.length ? partialCancelPreview.resourceRelease.map((row) => `${row.itemGroupName} × ${row.quantity}`).join(locale === "en-US" ? ", " : "、") : "—" },
            { key: "serviceRelease", label: t("释放服务容量"), span: 2, children: partialCancelPreview.serviceResourceRelease.length ? partialCancelPreview.serviceResourceRelease.map((row) => `${row.serviceName} × ${row.quantity}`).join(locale === "en-US" ? ", " : "、") : "—" }
          ]} />
          {partialCancelPreview.warnings.map((warning) => <Alert key={warning} type="warning" showIcon title={warning} style={{ marginTop: 12 }} />)}
        </Card>}
      </Form>
    </Modal>
    <Modal title={t("续租价差退款审核")} open={Boolean(extensionRefundReview)} onCancel={() => extensionRefundEditor.dismiss(() => setExtensionRefundReview(undefined))} onConfirm={extensionRefundEditor.confirm} confirmLoading={extensionRefundEditor.busy || reviewExtensionRefund.isPending} destroyOnHidden cancelButtonProps={{ disabled: extensionRefundEditor.busy }} closable={!extensionRefundEditor.busy}>
      <Alert type="warning" showIcon title={`${t("待审核差额")} ${money(extensionRefundReview?.pricingSnapshot?.refundReview?.amount)}`} description={t("审核通过只核减订单应收，并不会自动向客户转账退款。实际退款需另行处理。")} />
      <Form form={extensionRefundForm} disabled={extensionRefundEditor.busy} layout="vertical" {...extensionRefundEditor.formProps}>
        <Form.Item name="decision" label={t("审核结果")} rules={[{ required: true }]}><Select options={[{ value: "approved", label: t("通过并核减应收") }, { value: "rejected", label: t("拒绝") }]} /></Form.Item>
        <Form.Item name="reason" label={t("审核原因")} rules={[{ required: true, whitespace: true }]}><Input.TextArea rows={3} maxLength={500} /></Form.Item>
      </Form>
    </Modal>
    <Modal title={t("取消租赁订单")} open={cancelOpen} onCancel={() => cancelEditor.dismiss(() => setCancelOpen(false))} onConfirm={cancelEditor.confirm} confirmLoading={cancelEditor.busy || cancel.isPending} destroyOnHidden cancelButtonProps={{ disabled: cancelEditor.busy }} closable={!cancelEditor.busy}><Form form={cancelForm} disabled={cancelEditor.busy} layout="vertical" {...cancelEditor.formProps}><Alert type="info" showIcon title={t("系统会撤销未履行租金，再按当前冻结规则计入取消费。")} description={t("天气等特殊豁免必须走审批，不可由本页面直接免除。")} style={{ marginBottom: 16 }} /><Form.Item name="reason" label={t("取消原因")} rules={[{ required: true }]}><Input.TextArea rows={3} /></Form.Item></Form></Modal>
    <Modal title={t("确认客户爽约")} open={noShowOpen} onCancel={() => noShowEditor.dismiss(() => { setNoShowOpen(false); noShowForm.resetFields(); })} onConfirm={noShowEditor.confirm} confirmLoading={noShowEditor.busy || confirmNoShow.isPending} destroyOnHidden cancelButtonProps={{ disabled: noShowEditor.busy }} closable={!noShowEditor.busy}>
      <Alert type="warning" showIcon title={t(noShowFinalReady ? "最终时限已到。确认后会释放库存、服务容量和优惠券占用；已支付金额按规则进入待退款/资金处理。" : "这是有权限人员的提前确认。请确认已通知客户并填写事实原因；确认后会释放库存、服务容量和优惠券占用。")} style={{ marginBottom: 16 }} />
      <Form form={noShowForm} disabled={noShowEditor.busy} layout="vertical" {...noShowEditor.formProps}>
        <Form.Item name="reason" label={t("爽约原因")} rules={[{ required: true, whitespace: true, message: t("请输入爽约原因") }]}>
          <Input.TextArea rows={3} maxLength={500} />
        </Form.Item>
      </Form>
    </Modal>
    <Modal title={t("替换套装组成")} open={Boolean(substitution)} onCancel={() => substitutionEditor.dismiss(() => setSubstitution(undefined))} onConfirm={substitutionEditor.confirm} confirmLoading={substitutionEditor.busy || substitute.isPending} destroyOnHidden cancelButtonProps={{ disabled: substitutionEditor.busy }} closable={!substitutionEditor.busy}><Form form={substitutionForm} disabled={substitutionEditor.busy} layout="vertical" {...substitutionEditor.formProps}><Form.Item label={t("当前组成")}><Input disabled value={groups.data?.find((group) => group.id === substitution?.fromItemGroupId)?.name} /></Form.Item><Form.Item name="toItemGroupId" label={t("替代商品")} rules={[{ required: true }]}><Select options={substitutionOptions} placeholder={t("选择同一替代组的候选商品")} /></Form.Item></Form></Modal>
    <Modal presentation="side" title={detail?.ruleSnapshot?.fulfillment?.returnInspectionRequired ? t("部分归还检查") : t("部分归还")} open={partialReturnOpen} onCancel={() => partialReturnEditor.dismiss(() => setPartialReturnOpen(false))} onConfirm={partialReturnEditor.confirm} confirmLoading={partialReturnEditor.busy || partialReturn.isPending} destroyOnHidden cancelButtonProps={{ disabled: partialReturnEditor.busy }} closable={!partialReturnEditor.busy}><Form form={partialReturnForm} disabled={partialReturnEditor.busy} layout="vertical" {...partialReturnEditor.formProps}><Alert type="info" showIcon title={detail?.ruleSnapshot?.fulfillment?.returnInspectionRequired ? t("选择本批归还项后，下一步填写归还检查。") : t("本批实物会直接释放；最后一批仍须使用整单归还。")} style={{ marginBottom: 16 }} /><Form.List name="items">{(fields, { add, remove }) => <Space orientation="vertical" style={{ width: "100%" }}>{fields.map((field) => <Space key={field.key} align="start"><Form.Item name={[field.name, "allocationId"]} rules={[{ required: true }]}><Select style={{ width: "var(--rental-control-width-wide)" }} placeholder={t("选择待归还资产或数量项")} options={detail?.allocations.filter((allocation) => allocation.status === "picked_up").map((allocation) => ({ value: allocation.id, label: allocation.assetNo ?? `${groups.data?.find((group) => group.id === allocation.itemGroupId)?.name ?? t("数量库存")} · ${t("剩余")} ${allocation.quantity}` }))} /></Form.Item><Form.Item name={[field.name, "quantity"]} rules={[{ required: true }]}><InputNumber min={1} precision={0} style={{ width: "var(--rental-control-width-compact)" }} /></Form.Item><Button type="text" danger aria-label={t("移除归还项")} icon={<MinusCircleOutlined />} onClick={() => remove(field.name)} /></Space>)}<Button type="dashed" icon={<PlusOutlined />} onClick={() => add({ quantity: 1 })}>{t("增加归还项")}</Button></Space>}</Form.List></Form></Modal>
    <Modal title={fundingOperation ? `${t(FUNDING_ACTION_LABELS[fundingOperation.action])}${t(FUNDING_INSTRUMENT_LABELS[fundingOperation.instrument])}（${t(fundingOperation.realDeposit ? "线下实款确认" : "模拟")}）` : t("模拟资金操作")} open={Boolean(fundingOperation)} onCancel={() => fundingEditor.dismiss(() => { setFundingOperation(undefined); fundingForm.resetFields(); })} onConfirm={fundingEditor.confirm} confirmLoading={fundingEditor.busy || fundingAction.isPending} destroyOnHidden cancelButtonProps={{ disabled: fundingEditor.busy }} closable={!fundingEditor.busy}>
      <Alert type="warning" showIcon title={t(fundingOperation?.realDeposit ? "仅在实际完成线下退押或核准抵扣后登记，须提供原实收和凭证；本入口不会代发线上退款。" : "本操作仅写入模拟资金流水，不会发起真实扣款或冻结。")} style={{ marginBottom: 16 }} />
      <Form form={fundingForm} disabled={fundingEditor.busy} layout="vertical" {...fundingEditor.formProps}>
        {fundingOperation && !["initiate", "release", "fail"].includes(fundingOperation.action) && <Form.Item name="amount" label={t("金额")} rules={[{ required: true }]}><InputNumber min={0.01} precision={2} prefix={symbol} style={{ width: "100%" }} /></Form.Item>}
        {fundingOperation && !["capture", "release"].includes(fundingOperation.action) && <Form.Item name="paymentMethod" label={t("收退款方式")} rules={[{ required: true, message: t("请选择收退款方式") }]}><Select options={offlinePaymentMethods.map((value) => ({ value, label: t(OFFLINE_PAYMENT_METHOD_LABELS[value]) }))} /></Form.Item>}
        {fundingOperation?.realDeposit && <>
          <Form.Item name="sourceEventId" label={t("原线下押金实收")} rules={[{ required: true }]}><Select options={(funding.data?.events ?? []).filter(row => row.instrument === "deposit" && row.provider === "offline" && ["initiate", "append"].includes(row.action)).map(row => ({ value: row.id, label: `${row.at} · ${money(row.amount)} · ${row.id}` }))} /></Form.Item>
          <Form.Item name="evidenceFileAssetId" label={t("已完成的本单线下凭证引用")} rules={[{ required: true }]}><Input /></Form.Item>
          <Form.Item name="confirmed" valuePropName="checked" rules={[{ validator: async (_, value) => { if (value !== true) throw new Error(t("请确认实际线下处置")); } }]}><Checkbox>{t("已核实实际退押或批准的应收抵扣，并核对本单凭证")}</Checkbox></Form.Item>
        </>}
        {fundingOperation?.action === "fail" && <Form.Item name="failureCode" label={t("失败原因码")} rules={[{ required: true }]}><Input placeholder={t("例如 provider_timeout")} /></Form.Item>}
        <Form.Item name="reason" label={t("操作原因")} rules={[{ required: true }]}><Input.TextArea rows={3} /></Form.Item>
      </Form>
    </Modal>
    <Modal presentation="side" title={t("审核检查异常")} open={Boolean(exceptionReview)} onCancel={() => exceptionReviewEditor.dismiss(() => { setExceptionReview(undefined); exceptionReviewForm.resetFields(); })} onConfirm={exceptionReviewEditor.confirm} confirmLoading={exceptionReviewEditor.busy || reviewException.isPending} destroyOnHidden cancelButtonProps={{ disabled: exceptionReviewEditor.busy }} closable={!exceptionReviewEditor.busy}>
      <Alert type="info" showIcon title={exceptionReview?.description} description={`${t("检查员建议费用：")}${exceptionReview?.suggested === undefined ? t("未填写") : money(exceptionReview.suggested)}。${t("最终费用由具备结算权限的人员确认。")}`} style={{ marginBottom: 16 }} />
      <Form form={exceptionReviewForm} disabled={exceptionReviewEditor.busy} layout="vertical" {...exceptionReviewEditor.formProps}>
        <Form.Item name="decision" label={t("审核结论")} rules={[{ required: true }]}><Select options={[{ value: "approved", label: t("通过并计费") }, { value: "rejected", label: t("驳回，不计费") }]} /></Form.Item>
        <Form.Item name="liability" label={t("赔偿责任认定")} rules={[{ required: true }]} extra={t("正数客户费用须有客户责任依据；正常损耗和责任未明不能收费。请在审核理由中记录证据与合同依据。")}><Select options={[{ value: "customer", label: t("客户承担赔偿责任") }, { value: "normal_wear", label: t("正常使用损耗") }, { value: "lessor", label: t("出租方责任") }, { value: "third_party", label: t("第三方责任，非客户承担") }, { value: "undetermined", label: t("责任未明，暂不收费") }]} /></Form.Item>
        <Form.Item noStyle shouldUpdate={(before, after) => before.decision !== after.decision}>{({ getFieldValue }) => getFieldValue("decision") === "approved" ? <Form.Item name="approvedChargeAmount" label={t("最终费用")} rules={[{ required: true }]}><InputNumber min={0} precision={2} prefix={symbol} style={{ width: "100%" }} /></Form.Item> : null}</Form.Item>
        {(detail?.serviceSnapshots ?? []).some((service) => service.serviceType === "damage_waiver") && <Form.Item noStyle shouldUpdate={(before, after) => before.decision !== after.decision}>{({ getFieldValue }) => getFieldValue("decision") === "approved" ? <Form.Item name="waiverDecision" label={t("损坏免赔适用性")} preserve={false} rules={[{ required: true }]} extra={t("请核对冻结条款、异常商品与责任范围，并在审核理由中说明依据。费用填写免赔计算前的裁定金额。")}><Select options={[{ value: "covered", label: t("符合免赔条款，按快照计算减免") }, { value: "excluded", label: t("不适用免赔，按裁定金额计费") }]} /></Form.Item> : null}</Form.Item>}
        {(detail?.serviceSnapshots ?? []).some((service) => service.serviceType === "damage_waiver") && <Form.Item noStyle shouldUpdate={(before, after) => before.decision !== after.decision || before.approvedChargeAmount !== after.approvedChargeAmount}>{({ getFieldValue }) => getFieldValue("decision") === "approved" && Number(getFieldValue("approvedChargeAmount")) > 0 ? <>
          <Form.Item name="incidentAt" label={t("实际事故时间")} preserve={false} rules={[{ required: true }]} getValueProps={(value: string | undefined) => ({ value: value ? dayjs(value) : null })} getValueFromEvent={(value: Dayjs | null) => value?.toISOString()} extra={t("按事故证据填写，不要以检查或审核时间代替。")}> <DatePicker showTime format="YYYY-MM-DD HH:mm" /></Form.Item>
          <Form.Item name="incidentBasis" label={t("事故时间核实依据")} preserve={false} rules={[{ required: true, whitespace: true }, { max: 1000 }]}><Input.TextArea rows={3} /></Form.Item>
          <Form.Item name="waiverOccurrenceId" label={t("指定冻结免赔发生项")} preserve={false} extra={t("可留空按可适用保障比较；不叠加不同发生项的额度。")}> <Select allowClear options={(detail?.serviceSnapshots ?? []).filter((service) => service.serviceType === "damage_waiver" && service.occurrenceId).map((service) => ({ value: service.occurrenceId!, label: `${service.serviceName} · ${service.termsVersion} · ${service.scheduledStartAt ?? "-"} → ${service.scheduledEndAt ?? "-"}` }))} /></Form.Item>
        </> : null}</Form.Item>}
        <Form.Item name="reason" label={t("审核理由")} rules={[{ required: true }]}><Input.TextArea rows={3} /></Form.Item>
      </Form>
    </Modal>
    <Modal title={t("记录客户确认 / 申诉")} open={Boolean(exceptionCustomerResponse)} onCancel={() => exceptionCustomerResponseEditor.dismiss(() => { setExceptionCustomerResponse(undefined); exceptionCustomerResponseForm.resetFields(); })} onConfirm={exceptionCustomerResponseEditor.confirm} confirmLoading={exceptionCustomerResponseEditor.busy || recordExceptionCustomerResponse.isPending} destroyOnHidden cancelButtonProps={{ disabled: exceptionCustomerResponseEditor.busy }} closable={!exceptionCustomerResponseEditor.busy}>
      <Alert
        type={exceptionCustomerResponse?.status === "disputed" ? "warning" : "info"}
        showIcon
        title={exceptionCustomerResponse?.description}
        description={t(exceptionCustomerResponse?.status === "disputed" ? "当前已有客户申诉；只有再次明确记录客户确认后，订单才可以继续结算。" : "审核通过的异常费用必须有客户确认或申诉记录；申诉会继续阻断结算，不会被当作已处理。")}
        style={{ marginBottom: 16 }}
      />
      <Form form={exceptionCustomerResponseForm} disabled={exceptionCustomerResponseEditor.busy} layout="vertical" {...exceptionCustomerResponseEditor.formProps}>
        <Form.Item name="decision" label={t("客户响应")} rules={[{ required: true }]}>
          <Select options={[{ value: "confirmed", label: t("客户已确认费用") }, { value: "disputed", label: t("客户提出申诉") }]} />
        </Form.Item>
        <Form.Item name="reason" label={t("响应记录")} rules={[{ required: true, whitespace: true, message: t("请记录客户确认或申诉的事实") }]}>
          <Input.TextArea rows={4} maxLength={1000} placeholder={t("记录确认方式、客户意见或申诉内容")} />
        </Form.Item>
      </Form>
    </Modal>
    <Modal title={t("复核客户申诉费用")} open={Boolean(exceptionAdjustment)} onCancel={() => exceptionAdjustmentEditor.dismiss(() => { setExceptionAdjustment(undefined); exceptionAdjustmentForm.resetFields(); })} onConfirm={exceptionAdjustmentEditor.confirm} confirmLoading={exceptionAdjustmentEditor.busy || adjustException.isPending} destroyOnHidden cancelButtonProps={{ disabled: exceptionAdjustmentEditor.busy }} closable={!exceptionAdjustmentEditor.busy}>
      <Alert
        type="warning"
        showIcon
        title={exceptionAdjustment?.description}
        description={`${t("当前已审核费用：")}${exceptionAdjustment ? money(exceptionAdjustment.current) : "-"}；${t("检查员建议费用：")}${exceptionAdjustment?.suggested === undefined ? t("未填写") : money(exceptionAdjustment.suggested)}。${t("复核后会保留原金额和申诉记录，并要求客户重新确认。")}`}
        style={{ marginBottom: 16 }}
      />
      <Form form={exceptionAdjustmentForm} disabled={exceptionAdjustmentEditor.busy} layout="vertical" {...exceptionAdjustmentEditor.formProps}>
        <Form.Item name="approvedChargeAmount" label={t("复核后最终费用")} rules={[{ required: true, message: t("请填写复核后的费用") }]}>
          <InputNumber min={0} precision={2} prefix={symbol} style={{ width: "100%" }} />
        </Form.Item>
        <Form.Item name="reason" label={t("复核理由")} rules={[{ required: true, whitespace: true, message: t("请填写金额调整原因") }]}>
          <Input.TextArea rows={4} maxLength={1000} placeholder={t("记录客户申诉依据、核减原因和复核结论")} />
        </Form.Item>
      </Form>
    </Modal>
    <Modal
      title={usageCorrection ? `${t("修正")}${t(usageCorrection.stage === "pickup" ? "领取" : "归还")}${t("使用量")}：${usageCorrection.fieldCode}` : t("修正使用量")}
      open={Boolean(usageCorrection)}
      onCancel={() => usageCorrectionEditor.dismiss(() => { setUsageCorrection(undefined); usageCorrectionForm.resetFields(); })}
      onConfirm={usageCorrectionEditor.confirm}
      confirmLoading={usageCorrectionEditor.busy || correctUsage.isPending}
      destroyOnHidden cancelButtonProps={{ disabled: usageCorrectionEditor.busy }} closable={!usageCorrectionEditor.busy}
    >
      <Alert
        type="warning"
        showIcon
        title={`${t("当前有效读数")}: ${usageCorrection?.current ?? "-"}`}
        description={t("原始检查结果不会被覆盖；修正只保存为追加记录，不会直接重算订单金额。")}
        style={{ marginBottom: 16 }}
      />
      <Form form={usageCorrectionForm} disabled={usageCorrectionEditor.busy} layout="vertical" {...usageCorrectionEditor.formProps}>
        <Form.Item name="correctedCurrent" label={t("修正后读数")} rules={[{ required: true, message: t("请输入修正后的读数") }]}>
          <InputNumber min={0} precision={2} style={{ width: "100%" }} />
        </Form.Item>
        <Form.Item name="reason" label={t("修正原因")} rules={[{ required: true, whitespace: true, message: t("请输入修正原因") }]}>
          <Input.TextArea rows={3} maxLength={1000} />
        </Form.Item>
        <Form.Item name="evidenceAttachments" label={t("证据引用")} extra={t("每行或用逗号填写一条照片、签名或附件引用。")}>
          <Input.TextArea rows={2} />
        </Form.Item>
      </Form>
    </Modal>
    <Modal
      title={serviceExecution ? `${t(serviceExecution.action === "start" ? "开始" : serviceExecution.action === "complete" ? "完成" : serviceExecution.action === "cancel" ? "取消" : serviceExecution.action === "no_show" ? "登记未到场" : "记录失败")}${t("服务")}：${serviceExecution.occurrence.serviceName}` : t("服务履约")}
      open={Boolean(serviceExecution && serviceExecution.orderId === id && serviceExecution.scope === serviceScope && serviceExecution.epoch === serviceEpoch)}
      onCancel={() => serviceExecutionEditor.dismiss(() => { if (executeService.isPending || recoverService.isPending) return; setServiceExecution(undefined); serviceExecutionForm.resetFields(); })}
      onConfirm={serviceExecutionEditor.confirm}
      okButtonProps={{ disabled: recoverService.isPending || serviceReferenceBlocked }}
      confirmLoading={serviceExecutionEditor.busy || executeService.isPending}
      destroyOnHidden cancelButtonProps={{ disabled: serviceExecutionEditor.busy }} closable={!serviceExecutionEditor.busy}
    >
      <Alert
        type={serviceExecution?.action === "complete" ? "info" : "warning"}
        showIcon
        title={t("实际时间由本次操作记录，计划时段不能自动证明服务已经履约。")}
          description={serviceExecution?.action === "complete" ? t("完成服务必须填写执行结果，并明确记录客户是否确认；数量服务可以分次记录，未执行部分仍会保持待处理。") : t("取消、失败或未到场会按未执行部分的净额生成待审核退款；批准后仍需到资金区办理实际退款。")}
        style={{ marginBottom: 16 }}
      />
      {servicePendingReference && <ActionButton label={t("读取原服务收据")} pending={recoverService.isPending} disabled={executeService.isPending}
        onAction={() => recoverService.mutateAsync({ reference: servicePendingReference, epoch: serviceEpoch })} />}
      <Form form={serviceExecutionForm} layout="vertical" disabled={executeService.isPending || Boolean(servicePendingReference) || serviceExecutionEditor.busy} {...serviceExecutionEditor.formProps}>
        {serviceExecution?.action === "start" && <span style={{ color: "var(--text-secondary)" }}>{t("点击确认后记录当前时间为实际开始时间。")}</span>}
        {serviceExecution?.action === "complete" && <>
          {serviceOccurrenceTotalQuantity(serviceExecution.occurrence) > 1 && <Form.Item name="executedQuantity" label={t("本次实际执行数量")} initialValue={serviceOccurrenceRemainingQuantity(serviceExecution.occurrence)} rules={[{ required: true, message: t("请输入本次实际执行数量") }]} extra={`${t("剩余可执行")} ${serviceOccurrenceRemainingQuantity(serviceExecution.occurrence)}${t("份；全部执行后才会结束该服务。")}`}><InputNumber min={1} max={serviceOccurrenceRemainingQuantity(serviceExecution.occurrence)} precision={0} style={{ width: "100%" }} /></Form.Item>}
          <Form.Item name="result" label={t("执行结果")} rules={[{ required: true, whitespace: true, message: t("请填写执行结果") }]}><Input.TextArea rows={3} placeholder={t("例如：服务已完成，客户现场确认")} /></Form.Item>
          <Form.Item name="customerConfirmed" label={t("客户确认")} rules={[{ required: true, message: t("请选择客户是否确认") }]}><Select options={[{ value: true, label: t("客户已确认") }, { value: false, label: t("客户未确认") }]} /></Form.Item>
        </>}
        {serviceExecution && ["cancel", "fail", "no_show"].includes(serviceExecution.action) && <>
          <Form.Item name="reason" label={t("处理原因")} rules={[{ required: true, whitespace: true, message: t("请填写处理原因") }]}><Input.TextArea rows={3} /></Form.Item>
          <Form.Item name="refundAmount" label={t("建议退款净额")} extra={`${t("留空按未执行部分的客户实际净支付")} ${money(serviceOccurrenceNetAmount(serviceExecution.occurrence) * serviceOccurrenceRemainingQuantity(serviceExecution.occurrence) / serviceOccurrenceTotalQuantity(serviceExecution.occurrence))} ${t("退款仍需审核。")}`}><InputNumber min={0} max={serviceOccurrenceNetAmount(serviceExecution.occurrence) * serviceOccurrenceRemainingQuantity(serviceExecution.occurrence) / serviceOccurrenceTotalQuantity(serviceExecution.occurrence)} precision={2} prefix={symbol} style={{ width: "100%" }} /></Form.Item>
          <Form.Item name="compensationAmount" label={t("补偿金额（记录用）")}><InputNumber min={0} precision={2} prefix={symbol} style={{ width: "100%" }} /></Form.Item>
        </>}
        {serviceExecution?.action !== "start" && <Form.Item name="evidenceAttachments" label={t("证据引用（可选）")} extra={t("每行或用逗号填写一条照片、签名或附件引用，不在本任务接入文件存储。")}><Input.TextArea rows={2} /></Form.Item>}
     </Form>
    </Modal>
    <Modal
      title={serviceRefund ? `${t("办理服务退款：")}${serviceRefund.serviceName}` : t("办理服务退款")}
      open={Boolean(serviceRefund)}
      onCancel={() => serviceRefundEditor.dismiss(() => { setServiceRefund(undefined); serviceRefundForm.resetFields(); })}
      onConfirm={serviceRefundEditor.confirm}
      confirmLoading={serviceRefundEditor.busy || refundService.isPending}
      destroyOnHidden cancelButtonProps={{ disabled: serviceRefundEditor.busy }} closable={!serviceRefundEditor.busy}
    >
      <Alert
        type="warning"
        showIcon
        title={`${t("本次将登记模拟退款")}${money(serviceRefund?.refundAmount)}`}
        description={t("金额必须与已批准的服务退款一致；资金事件与服务发生项状态会在同一事务内提交。")}
        style={{ marginBottom: 16 }}
      />
      <Form form={serviceRefundForm} disabled={serviceRefundEditor.busy} layout="vertical" {...serviceRefundEditor.formProps}>
        <Form.Item label={t("已批准金额")}><InputNumber disabled value={serviceRefund?.refundAmount} precision={2} prefix={symbol} style={{ width: "100%" }} /></Form.Item>
        <Form.Item name="paymentMethod" label={t("退款方式")} rules={[{ required: true, message: t("请选择退款方式") }]}>
          <Select options={offlinePaymentMethods.map((value) => ({ value, label: t(OFFLINE_PAYMENT_METHOD_LABELS[value]) }))} />
        </Form.Item>
        <Form.Item name="reason" label={t("退款办理原因")} rules={[{ required: true, whitespace: true, message: t("请填写退款办理原因") }]}>
          <Input.TextArea rows={3} placeholder={t("例如：服务退款审核已通过，现办理模拟退款")} />
        </Form.Item>
      </Form>
    </Modal>
    <Modal
      title={feeReview ? `${t("裁定")}${t(FEE_REVIEW_TYPE_LABELS[feeReview.type])}` : t("费用裁定")}
      open={Boolean(feeReview)}
      onCancel={() => feeReviewEditor.dismiss(() => { setFeeReview(undefined); feeReviewForm.resetFields(); })}
      onConfirm={feeReviewEditor.confirm}
      confirmLoading={feeReviewEditor.busy || decideFeeReview.isPending}
      okButtonProps={{ disabled: decideFeeReview.isPending }}
      destroyOnHidden cancelButtonProps={{ disabled: feeReviewEditor.busy }} closable={!feeReviewEditor.busy}
    >
      <Alert
        type="info"
        showIcon
        title={feeReview?.suggestedAmount === null ? t("金额待核定") : `${t("规则建议金额")} ${money(feeReview?.suggestedAmount)}`}
        description={<Space orientation="vertical" size={0}>
          {(feeReview?.basis ?? []).map((row) => <span key={row}>{row}</span>)}
          {feeReview?.suggestedAmount === null && <span>{t(feeReview.type === "overdue" ? "原规则费用上限" : "原快照最大核减额")} {feeReviewAmountCeiling(feeReview) === undefined ? t("不可用") : money(feeReviewAmountCeiling(feeReview))}</span>}
          <span>
            {feeReview?.type === "refund_due"
               ? t("批准只表示退款/释放已获认可，本单不动账；押金、预授权与多收租金的实际退款/释放要到资金区由具备资金权限的人员办理。")
               : feeReview?.type === "early_return_refund" || feeReview?.type === "service_refund"
                 ? t("批准后只核减应收并生成待退款；实际退款要到资金区由具备资金权限的人员办理。")
                 : t("批准后按认定额计入应收；实际收款要到资金区单独登记。")}
          </span>
        </Space>}
        style={{ marginBottom: 16 }}
      />
      <Form form={feeReviewForm} disabled={feeReviewEditor.busy} layout="vertical" {...feeReviewEditor.formProps}>
        <Form.Item name="decision" label={t("裁定结论")} rules={[{ required: true }]}>
          <Select options={[
            { value: "approved", label: t(["early_return_refund", "service_refund", "refund_due"].includes(feeReview?.type ?? "") ? "批准退款 / 释放" : "批准计费") },
            { value: "rejected", label: t(["early_return_refund", "service_refund", "refund_due"].includes(feeReview?.type ?? "") ? "驳回，不退款" : "驳回，不计费") }
          ]} />
        </Form.Item>
        <Form.Item noStyle shouldUpdate={(before, after) => before.decision !== after.decision}>
          {({ getFieldValue }) => getFieldValue("decision") === "approved"
            ? <Form.Item
                name="amount"
                label={t("认定金额")}
                extra={t(feeReview?.suggestedAmount === null
                  ? feeReview.type === "overdue"
                    ? "套装整单归还后，按原计价、实际组件和各批归还凭据统一填写认定额；不得超过原规则费用上限，确认零也须显式填写。"
                    : "金额尚待核定，必须按原计价、优惠及已核减记录填写认定额；不得超过原快照最大核减额，确认零也须显式填写。"
                  : "不填按建议金额。认定额不得超过建议额——超出部分属于另立一笔异常费用，须走检查异常流程并留下自己的依据。")}
                rules={[
                  { required: true, message: t("请填写认定金额") },
                  {
                    validator: (_rule, value) => {
                      const error = feeReviewAmountError(feeReview, value);
                      return error ? Promise.reject(new Error(t(error))) : Promise.resolve();
                    }
                  }
                ]}
              ><InputNumber min={0} precision={2} prefix={symbol} style={{ width: "100%" }} /></Form.Item>
            : null}
        </Form.Item>
        <Form.Item name="reason" label={t("裁定原因")} rules={[{ required: true, message: t("请填写裁定原因，客服要据此向客户解释") }]}>
          <Input.TextArea rows={3} />
        </Form.Item>
      </Form>
    </Modal>
  </CorePage></TableRefreshProvider>;
}

function inspectionFieldRules(field: RentalInspectionTemplate["fields"][number], translate: (value: string) => string = (value) => value) {
  if (!field.required) return undefined;
  if (field.type === "boolean") {
    return [{ validator: (_rule: unknown, value: unknown) => typeof value === "boolean" ? Promise.resolve() : Promise.reject(new Error(`${translate("请输入")}${field.label}`)) }];
  }
  return [{ required: true, message: `${translate("请输入")}${field.label}` }];
}
