/**
 * Rental 养护工单列表、看板、详情与原操作表单的单源页面。
 * 宿主供给当前权限、经营空间和唯一 API，公共 CorePage 承载声明操作，服务端裁定库存与流转。
 */
import { WorkOrderCostPanel } from "./WorkOrderCostPanel";
import { WorkOrderBoard } from "./WorkOrderBoard";
import type { WorkOrderBoardAction } from "./workOrderBoardPolicy";
import { useParams, useSearchParams } from "react-router-dom";
import { corePageKey, resolveCorePageLocation } from "@rental-os/core-contracts";
import { CorePage, CorePageActions, useCoreForm, useCorePageHost, type CoreAdminPageAction } from "@rental-os/platform-admin/core";
import type {
  CreateRentalWorkOrderRequest,
  CancelRentalWorkOrderRequest,
  RentalStockDisposition,
  RentalWorkOrder,
  RentalWorkOrderType,
  ReviewRentalWorkOrderRequest,
  SubmitRentalWorkOrderRequest
} from "@rental-os/rental-core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Descriptions, Space, Tag, Typography, type FormInstance } from "antd";
import {
  ActionButton, Alert, AnimatedNumber, App, ArrowLeftOutlined, Button, ContentTransition, DataTableRowActions,
  DataTableStatus, DataTableText, Empty, Form, Input, ListFilterItem, ListSection, Modal,
  PlusOutlined, QueryState, RecordDetailLayout, RecordDetailStack, RecordDisclosure, RecordFacts,
  SearchField, Segmented, Select, Table, Tabs, useModalDismissal, type DataTableRowAction
} from "@rental-os/platform-admin/ui";
import { ClipboardCheck, Columns3, FileText, History, List, Play, UserRoundPen, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useServerFormSync } from "@rental-os/platform-admin/forms";
import { useLocale } from "@rental-os/platform-admin/locale";
import type { RentalWorkOrderPageContext } from "./page-context";
import { rentalWorkOrderLocation } from "./pages";
import { rentalAssetLocation, RENTAL_CATALOG_PAGES } from "../catalog/pages";
import { UNASSIGNED_WORK_ORDER } from "./workOrderBoardPolicy";
import { createManualWorkOrderRecovery } from "./manual-creation";
import styles from "./WorkOrderBoard.module.css";

const WORK_ORDER_TYPE_LABELS: Record<RentalWorkOrderType, string> = {
  cleaning: "清洁",
  restock: "补货/缺件",
  calibration: "校准",
  repair: "维修"
};

const WORK_ORDER_STATUS_LABELS: Record<string, { label: string; color: string }> = {
  pending: { label: "待处理", color: "default" },
  in_progress: { label: "处理中", color: "processing" },
  pending_review: { label: "待验收", color: "warning" },
  completed: { label: "已完成", color: "success" },
  rejected: { label: "验收驳回", color: "error" },
  cancelled: { label: "已取消", color: "default" }
};

const DISPOSITION_STATUS_LABELS: Record<string, { label: string; color: string }> = {
  buffered: { label: "周转缓冲", color: "processing" },
  blocked: { label: "异常隔离", color: "error" },
  restored: { label: "已恢复可用", color: "success" },
  written_off: { label: "已核销", color: "default" }
};

type DialogKind = "create" | "assign" | "submit" | "review" | "cancel" | "history" | "detail" | "writeoff";
type SubmitFormValues = SubmitRentalWorkOrderRequest & { attachmentsText?: string };

function dateTime(value: string | undefined, locale: "zh-CN" | "en-US") {
  if (!value) return "-";
  return new Date(value).toLocaleString(locale, { hour12: false });
}
function dateCell(value: string | undefined, locale: "zh-CN" | "en-US") {
  return value ? <DataTableText primary={new Date(value).toLocaleDateString(locale)} secondary={new Date(value).toLocaleTimeString(locale, { hour12: false })} /> : "—";
}

export function MaintenanceWorkOrdersPage({
  api: rentalCoreApi, permissions, scopeKey: boardScope, currentScopeKey, operationScopeKey, openOrder
}: RentalWorkOrderPageContext) {
  const { message } = App.useApp();
  const { locale, t } = useLocale();
  const queryClient = useQueryClient();
  const canManage = permissions.manage;
  const canReview = permissions.review;
  const canViewOrders = permissions.viewOrders;
  const canRestore = permissions.restore;
  const host = useCorePageHost();
  const [dialog, setDialog] = useState<DialogKind>();
  const [actionWorkOrder, setActiveWorkOrder] = useState<RentalWorkOrder>();
  const [boardAssignment, setBoardAssignment] = useState<{ workOrderId: string; assigneeId?: string }>();
  const { workOrderId } = useParams<{ workOrderId: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  // The route only narrows already authorized facts; it never supplies an
  // asset candidate or permission for the independent creation command.
  const assetFilter = searchParams.get("assetId") ?? undefined;
  const clearAssetFilter = () => setSearchParams(previous => {
    const next = new URLSearchParams(previous); next.delete("assetId"); return next;
  }, { replace: true });
  const detailTab = searchParams.get("tab") === "history" ? "history" : "detail";
  const [createForm] = Form.useForm<CreateRentalWorkOrderRequest>();
  const [createSource, setCreateSource] = useState<"return" | "asset">("return");
  const createOperationId = useRef("");
  const activePage = useRef(true), liveScope = useRef(boardScope);
  liveScope.current = boardScope;
  useLayoutEffect(() => {
    activePage.current = true;
    return () => { activePage.current = false; };
  }, []);
  const [, updateRecovery] = useState(0);
  const manualRecovery = useMemo(() => {
    let storage: Storage | undefined, locks: LockManager | undefined;
    try { storage = window.localStorage; locks = navigator.locks; } catch { /* 表单须在保存引用前失败。 */ }
    const current = () => activePage.current && Boolean(boardScope)
      && liveScope.current === boardScope && currentScopeKey() === boardScope;
    return createManualWorkOrderRecovery({ scopeKey: operationScopeKey, storage, locks, api: rentalCoreApi,
      assertCurrent: () => { if (!current()) throw new DOMException("当前工单会话已变化", "AbortError"); },
      changed: () => { if (current()) updateRecovery(value => value + 1); }
    });
  }, [boardScope, currentScopeKey, operationScopeKey, rentalCoreApi]);
  const manualState = manualRecovery.read();
  const manualBlocked = manualState.blocked || manualState.unavailable || Boolean(manualState.pending);
  useEffect(() => {
    const changed = (event: StorageEvent) => {
      if (event.key === null || event.key === manualRecovery.key) updateRecovery(value => value + 1);
    };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, [manualRecovery]);
  const [assignForm] = Form.useForm<{ assigneeId?: string }>();
  const [submitForm] = Form.useForm<SubmitFormValues>();
  const [reviewForm] = Form.useForm<ReviewRentalWorkOrderRequest>();
  const [cancelForm] = Form.useForm<CancelRentalWorkOrderRequest>();
  const [writeOffForm] = Form.useForm<{ reason: string }>();
  const [writeOffTarget, setWriteOffTarget] = useState<RentalStockDisposition>();
  const dialogSequence = useRef(0);
  function navigateWorkOrder(workOrderId?: string, history = false) {
    if (currentScopeKey() !== boardScope) return;
    const target = rentalWorkOrderLocation(workOrderId);
    const page = host.pages.get(corePageKey(target.coreId, target.pageId));
    if (!page || !host.canAccess(target.coreId, page.definition.permissions)) throw new Error(t("当前页面不可用"));
    const path = resolveCorePageLocation(host.pages, target);
    const query = new URLSearchParams(assetFilter !== undefined ? { assetId: assetFilter } : {});
    if (history) query.set("tab", "history");
    host.navigate(query.size ? `${path}?${query}` : path);
  }
  const scheduleTarget = { coreId: "rental", pageId: RENTAL_CATALOG_PAGES.schedule.id };
  const schedulePage = host.pages.get(corePageKey(scheduleTarget.coreId, scheduleTarget.pageId));
  const canViewSchedule = Boolean(schedulePage && host.canAccess("rental", schedulePage.definition.permissions));
  const assetDetailPage = host.pages.get(corePageKey("rental", RENTAL_CATALOG_PAGES.assetDetail.id));
  const canViewAssetDetail = Boolean(assetDetailPage && host.canAccess("rental", assetDetailPage.definition.permissions));
  const controlsTarget = { coreId: "rental", pageId: RENTAL_CATALOG_PAGES.controls.id };
  const controlsPage = host.pages.get(corePageKey("rental", controlsTarget.pageId));
  const canViewControls = Boolean(controlsPage && host.canAccess("rental", controlsPage.definition.permissions));
  function openAssetControl(controlId: string, assetId: string) {
    if (!activePage.current || currentScopeKey() !== boardScope || !controlsPage || !host.canAccess("rental", controlsPage.definition.permissions)) return;
    host.navigate(`${resolveCorePageLocation(host.pages, controlsTarget)}?${new URLSearchParams({ assetId, controlId })}`);
  }
  function openAssetDetail(assetId: string) {
    if (currentScopeKey() !== boardScope || !assetDetailPage || !host.canAccess("rental", assetDetailPage.definition.permissions)) return;
    host.navigate(resolveCorePageLocation(host.pages, rentalAssetLocation(assetId)));
  }
  function openAssetSchedule(assetId: string) {
    if (currentScopeKey() !== boardScope || !canViewSchedule || !schedulePage
      || !host.canAccess("rental", schedulePage.definition.permissions)) return;
    host.navigate(`${resolveCorePageLocation(host.pages, scheduleTarget)}?${new URLSearchParams({ assetId })}`);
  }
  const [statusFilter, setStatusFilter] = useState<string>();
  const [typeFilter, setTypeFilter] = useState<RentalWorkOrderType>();
  const [assigneeFilter, setAssigneeFilter] = useState<string>();
  const [resourceFilter, setResourceFilter] = useState("");
  const [workView,setWorkView] = useState("board");
  const [mainView,setMainView] = useState("work");
  function resetActionForm(kind: DialogKind | undefined) {
    if (kind === "create") createForm.resetFields();
    if (kind === "assign") assignForm.resetFields();
    if (kind === "submit") submitForm.resetFields();
    if (kind === "review") reviewForm.resetFields();
    if (kind === "cancel") cancelForm.resetFields();
    if (kind === "writeoff") writeOffForm.resetFields();
  }
  function clearAction() {
    resetActionForm(dialog);
    setDialog(undefined);
    setActiveWorkOrder(undefined);
    setWriteOffTarget(undefined);
    setBoardAssignment(undefined);
  }
  const actionDialog = useModalDismissal(Boolean(dialog), clearAction);

  const dispositions = useQuery({ queryKey: ["rental-core", "stock-dispositions", boardScope], queryFn: ({ signal }) => rentalCoreApi.stockDispositions(undefined, { signal }) });
  const workOrders = useQuery({ queryKey: ["rental-core", "work-orders", boardScope], queryFn: ({ signal }) => rentalCoreApi.workOrders(undefined, { signal }) });
  const activeWorkOrder = workOrderId ? workOrders.data?.find(row => row.id === workOrderId) : actionWorkOrder;
  const [costTarget, setCostTarget] = useState<RentalWorkOrder>();
  const canReadCost = host.canAccess("rental", [{ resource: "asset.cost", action: "view" }]);
  const currentCostOrder = workOrderId && !workOrders.isFetching && !workOrders.isError && activeWorkOrder?.status === "completed" ? activeWorkOrder : undefined;
  const visibleCostTarget = costTarget === currentCostOrder ? costTarget : undefined;
  const assertCostRead = () => {
    if (!activePage.current || !canReadCost || currentScopeKey() !== boardScope || liveScope.current !== boardScope)
      throw new DOMException("Aborted", "AbortError");
  };
  const independentWorkOrder = Boolean(activeWorkOrder?.assetId && !activeWorkOrder.orderId && !activeWorkOrder.dispositionId && !activeWorkOrder.assetControl);
  const validationTarget = useRef("");
  validationTarget.current = JSON.stringify([
    boardScope, assetFilter, dialogSequence.current, dialog, activeWorkOrder?.id, writeOffTarget?.id, actionDialog.visible,
    createSource, createForm.getFieldValue("assetId"), createForm.getFieldValue("dispositionId")
  ]);
  const selectedDispositionId = Form.useWatch("dispositionId", createForm);
  const selectedDisposition = (dispositions.data ?? []).find((row) => row.id === selectedDispositionId);
  const selectedAssetId = Form.useWatch("assetId", createForm);
  const assets = useQuery({ queryKey: ["rental-core", "work-order-assets", boardScope],
    queryFn: ({ signal }) => rentalCoreApi.assets({ signal }), enabled: dialog === "create" && createSource === "asset" });
  const creatableAssets = assets.isError ? [] : (assets.data ?? []).filter(row => ["available", "maintenance"].includes(row.status));
  const selectedAsset = creatableAssets.find(row => row.id === selectedAssetId);
  const createReady = createSource === "asset" ? Boolean(selectedAsset) && !assets.isFetching && !assets.isError : Boolean(selectedDisposition) && !dispositions.isError;
  const assigneeLocationId = dialog === "create"
    ? createSource === "asset" ? selectedAsset?.locationId : selectedDisposition?.locationId
    : dialog === "assign"
      ? activeWorkOrder?.locationId
      : undefined;
  const assignees = useQuery({
    queryKey: ["rental-core", "work-order-assignees", boardScope, null],
    queryFn: ({ signal }) => rentalCoreApi.workOrderAssignees(undefined, { signal }),
    enabled: !workOrderId,
  });
  // Location-specific candidates belong to the action form. A failed directory
  // read must not remove the work-order board or masquerade as no assignee.
  const assignmentCandidates = useQuery({
    queryKey: ["rental-core", "work-order-assignees", boardScope, assigneeLocationId ?? null],
    queryFn: ({ signal }) => rentalCoreApi.workOrderAssignees(assigneeLocationId, { signal }),
    enabled: (dialog === "create" || dialog === "assign") && Boolean(assigneeLocationId),
  });
  const history = useQuery({ queryKey: ["rental-core", "work-order-history", boardScope, activeWorkOrder?.id], queryFn: ({ signal }) => rentalCoreApi.workOrderHistory(activeWorkOrder!.id, { signal }), enabled: Boolean(workOrderId && detailTab === "history" && activeWorkOrder) });
  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["rental-core", "stock-dispositions"] }),
      queryClient.invalidateQueries({ queryKey: ["rental-core", "work-orders"] }),
      queryClient.invalidateQueries({ queryKey: ["rental-core", "stocks"] }),
      queryClient.invalidateQueries({ queryKey: ["rental-core", "assets"] }),
      queryClient.invalidateQueries({ queryKey: ["rental-core", "work-order-assets"] }),
      // 工单流转与库存恢复会改变详情和原履历；这些查询有独立键，不能只刷新列表。
      queryClient.invalidateQueries({ queryKey: ["rental-core", "work-order-history"] }),
      queryClient.invalidateQueries({ queryKey: ["rental-core", "asset-detail"] }),
      queryClient.invalidateQueries({ queryKey: ["rental-core", "asset-status-history"] }),
      queryClient.invalidateQueries({ queryKey: ["rental-core", "asset-work-orders"] }),
      queryClient.invalidateQueries({ queryKey: ["rental-core", "asset-schedule"] })
    ]);
  };

  const run = useMutation({
    retry: false,
    mutationFn: async (input: { kind: "create"; data: CreateRentalWorkOrderRequest; scope: string } | { kind: "assign"; id: string; data: { assigneeId?: string } } | { kind: "start"; id: string } | { kind: "submit"; id: string; data: SubmitRentalWorkOrderRequest } | { kind: "review"; id: string; data: ReviewRentalWorkOrderRequest } | { kind: "cancel"; id: string; data: CancelRentalWorkOrderRequest } | { kind: "restore"; id: string } | { kind: "writeoff"; id: string; reason: string }) => {
      if (input.kind === "create" && (input.scope !== boardScope || currentScopeKey() !== input.scope))
        throw new DOMException("当前工单表单已失效", "AbortError");
      if (input.kind === "create") return input.data.assetId ? manualRecovery.create(input.data) : rentalCoreApi.createWorkOrder(input.data);
      if (input.kind === "assign") return rentalCoreApi.assignWorkOrder(input.id, input.data);
      if (input.kind === "start") return rentalCoreApi.startWorkOrder(input.id);
      if (input.kind === "submit") return rentalCoreApi.submitWorkOrder(input.id, input.data);
      if (input.kind === "review") return rentalCoreApi.reviewWorkOrder(input.id, input.data);
      if (input.kind === "cancel") return rentalCoreApi.cancelWorkOrder(input.id, input.data);
      if (input.kind === "writeoff") return rentalCoreApi.writeOffStockDisposition(input.id, input.reason);
      return rentalCoreApi.restoreStockDisposition(input.id);
    },
    onSuccess: async (_result, input) => {
      if (input.kind === "create" && input.scope !== boardScope) return;
      if (!activePage.current || liveScope.current !== boardScope || currentScopeKey() !== boardScope) return;
      await refresh();
      if (!activePage.current || liveScope.current !== boardScope || currentScopeKey() !== boardScope) return;
      if (dialog) actionDialog.dismiss();
      else clearAction();
       message.success(t("操作已完成"));
    },
    onError: async (error: Error, input) => {
      if (input.kind === "create" && input.scope !== boardScope) return;
      if (!activePage.current || liveScope.current !== boardScope || currentScopeKey() !== boardScope) return;
      // 冲突或未知应答只触发原事实重读；保留当前输入及独立创建的原操作引用。
      await refresh();
      if (activePage.current && liveScope.current === boardScope && currentScopeKey() === boardScope)
        message.error(error.message ? t(error.message) : t("操作失败，请刷新后重试"));
    }
  });

  const recoverCreation = useMutation({
    retry: false,
    mutationFn: async (input: { scope: string; recovery: typeof manualRecovery }) => {
      const receipt = await input.recovery.recover();
      if (receipt.status === "unknown") throw new Error("尚未查到养护创建收据，请稍后继续核对");
      return receipt;
    },
    onSuccess: async (receipt, input) => {
      if (input.scope !== boardScope) return;
      if (!activePage.current || liveScope.current !== boardScope || currentScopeKey() !== boardScope) return;
      await refresh();
      if (!activePage.current || liveScope.current !== boardScope || currentScopeKey() !== boardScope) return;
      if (dialog) actionDialog.dismiss();
      navigateWorkOrder(receipt.workOrderId);
    },
    onError: (error: Error, input) => {
      if (input.scope !== boardScope) return;
      if (activePage.current && liveScope.current === boardScope && currentScopeKey() === boardScope)
        message.error(error.message ? t(error.message) : t("养护创建结果尚未确认，请核对原操作"));
    }
  });
  const recoveryNotice = manualState.pending ? <Alert type="warning" showIcon
    title={t("有一笔养护创建待核对")}
    description={t("原操作已保留，核对完成后才能再次独立创建养护。")}
    action={<ActionButton disabled={run.isPending || recoverCreation.isPending || manualState.blocked || manualState.unavailable}
      label={t("核对创建结果")} onAction={() => recoverCreation.mutateAsync({ scope: boardScope, recovery: manualRecovery })} />} />
    : manualState.blocked || manualState.unavailable ? <Alert type="warning" showIcon
      title={t("当前浏览器无法安全保存养护操作，请恢复浏览器存储后重试")} /> : null;

  const createEditor = useCoreForm({
    form: createForm, permissions: [{ resource: "maintenance", action: "manage" }],
    disabled: dialog !== "create" || run.isPending || !createReady || assignmentCandidates.isError
      || createSource === "asset" && (manualBlocked || recoverCreation.isPending),
    onSave: data => run.mutateAsync({ kind: "create", scope: boardScope, data: createSource === "asset"
      ? { type: data.type, assetId: data.assetId, assigneeId: data.assigneeId, reason: data.reason, operationId: createOperationId.current }
      : { type: data.type, dispositionId: data.dispositionId, assigneeId: data.assigneeId, reason: data.reason } })
  });
  const assignEditor = useCoreForm({
    form: assignForm, permissions: [{ resource: "maintenance", action: "manage" }],
    disabled: dialog !== "assign" || run.isPending || !assigneeLocationId || assignmentCandidates.isFetching || assignmentCandidates.isError,
    onSave: data => {
      if (!activeWorkOrder) throw new Error("Operation unavailable");
      return run.mutateAsync({ kind: "assign", id: activeWorkOrder.id, data });
    }
  });
  const submitEditor = useCoreForm({
    form: submitForm, permissions: [{ resource: "maintenance", action: "manage" }],
    disabled: dialog !== "submit" || run.isPending,
    onSave: ({ attachmentsText, ...data }) => {
      if (!activeWorkOrder) throw new Error("Operation unavailable");
      return run.mutateAsync({ kind: "submit", id: activeWorkOrder.id, data: {
        ...data, attachments: attachmentsText?.split(/\r?\n/u).map(value => value.trim()).filter(Boolean)
      } });
    }
  });
  const reviewEditor = useCoreForm({
    form: reviewForm, permissions: [{ resource: "maintenance", action: "review" }],
    disabled: dialog !== "review" || run.isPending,
    onSave: data => {
      if (!activeWorkOrder) throw new Error("Operation unavailable");
      return run.mutateAsync({ kind: "review", id: activeWorkOrder.id, data });
    }
  });
  const cancelEditor = useCoreForm({
    form: cancelForm, permissions: [{ resource: "maintenance", action: "manage" }],
    disabled: dialog !== "cancel" || run.isPending,
    onSave: data => {
      if (!activeWorkOrder) throw new Error("Operation unavailable");
      return run.mutateAsync({ kind: "cancel", id: activeWorkOrder.id, data });
    }
  });
  const writeOffEditor = useCoreForm({
    form: writeOffForm, disabled: dialog !== "writeoff" || run.isPending || !canRestore,
    onSave: ({ reason }) => {
      if (!writeOffTarget) throw new Error("Operation unavailable");
      return run.mutateAsync({ kind: "writeoff", id: writeOffTarget.id, reason });
    }
  });
  const saving = run.isPending || createEditor.busy || assignEditor.busy || submitEditor.busy
    || reviewEditor.busy || cancelEditor.busy || writeOffEditor.busy;

  // 字段校验可以晚于弹窗关闭或目标切换；只向原弹窗的同一次提交交付校验结果。
  function confirmEditor<Values>(form: FormInstance<Values>, submit: (values: Values) => Promise<unknown>) {
    const expectedTarget = validationTarget.current;
    return form.validateFields().then(values => {
      if (validationTarget.current !== expectedTarget || currentScopeKey() !== boardScope)
        throw new DOMException("当前工单表单已失效", "AbortError");
      return submit(values);
    });
  }

  function openDialog(kind: DialogKind, workOrder?: RentalWorkOrder) {
    if ((kind === "detail" || kind === "history") && workOrder) {
      navigateWorkOrder(workOrder.id, kind === "history");
      return;
    }
    if (currentScopeKey() !== boardScope || run.isPending || recoverCreation.isPending || dialog) return;
    dialogSequence.current += 1;
    resetActionForm(kind);
    if (kind === "create") {
      setCreateSource(assetFilter !== undefined ? "asset" : "return");
      createOperationId.current = crypto.randomUUID();
      createForm.setFieldsValue({ type: "repair", ...(assetFilter !== undefined
        ? { assetId: assetFilter } : { dispositionId: workOrderDispositions[0]?.id }) });
    }
    setActiveWorkOrder(workOrder);
    setBoardAssignment(undefined);
    setDialog(kind);
  }

  async function handleBoardAction(row: RentalWorkOrder, action: WorkOrderBoardAction) {
    if (currentScopeKey() !== boardScope) return;
    const current = workOrders.data?.find(item => item.id === row.id);
    if (run.isPending || !current || current.updatedAt !== row.updatedAt) {
      message.warning(t("工单已更新，请重新拖动"));
      return;
    }
    if (action.kind === "review" ? !canReview : !canManage) {
      message.warning(t("当前账号无权执行此操作"));
      return;
    }
    if (action.kind === "start") return run.mutateAsync({ kind: "start", id: row.id });
    openDialog(action.kind, row);
    if (action.kind === "assign") setBoardAssignment({ workOrderId: row.id, assigneeId: action.assigneeId });
    if (action.kind === "review") reviewForm.setFieldsValue({ decision: action.decision });
  }

  const workOrderDispositions = (dispositions.data ?? []).filter((row) => row.status === "buffered" || row.status === "blocked");
  const availableForRestore = (row: RentalStockDisposition) => row.status === "buffered" && Date.parse(row.bufferUntil) <= Date.now();
  const openWriteOff = (row: RentalStockDisposition) => {
    openDialog("writeoff");
    setWriteOffTarget(row);
  };
  useServerFormSync(assignForm, dialog === "assign" ? activeWorkOrder : undefined, () => {
    if (activeWorkOrder) {
      assignForm.setFieldsValue({ assigneeId: boardAssignment?.workOrderId === activeWorkOrder.id ? boardAssignment.assigneeId : activeWorkOrder.assigneeId });
    }
  }, `${dialog}:${activeWorkOrder?.id}`);
  const filteredWorkOrders = (workOrders.data ?? []).filter((row) => {
    if (assetFilter !== undefined && row.assetId !== assetFilter) return false;
    if (statusFilter && row.status !== statusFilter) return false;
    if (typeFilter && row.type !== typeFilter) return false;
    if (assigneeFilter && (row.assigneeId ?? UNASSIGNED_WORK_ORDER) !== assigneeFilter) return false;
    const keyword = resourceFilter.trim().toLowerCase();
    if (keyword && ![row.workNo, row.reason, row.assigneeName, row.itemGroupId, row.locationId, row.assetId, row.orderId, row.dispositionId].some((value) => value?.toLowerCase().includes(keyword))) return false;
    return true;
  });
  const filteredDispositions = (dispositions.data ?? []).filter(row => assetFilter === undefined || row.assetId === assetFilter);
  useEffect(clearAction, [workOrderId, boardScope, assetFilter]);
  const clearFilters = () => { setStatusFilter(undefined); setTypeFilter(undefined); setAssigneeFilter(undefined); setResourceFilter(""); if (assetFilter !== undefined) clearAssetFilter(); };
  const hasFilters = Boolean(resourceFilter.trim() || statusFilter || typeFilter || assigneeFilter || assetFilter !== undefined);
  const modalProps = {
    confirmLoading: saving, onCancel: actionDialog.dismiss, afterClose: actionDialog.afterClose, destroyOnHidden: true,
    closable: !saving, keyboard: !saving, maskClosable: !saving, cancelButtonProps: { disabled: saving },
  };
  function rowActions(row: RentalWorkOrder) {
    const actions: DataTableRowAction[] = [];
    if (canManage && ["pending", "in_progress"].includes(row.status)) actions.push({ id: "assign", label: t("派工"), icon: UserRoundPen, onSelect: () => openDialog("assign", row) });
    if (canManage && row.status === "pending") actions.push({ id: "start", label: t("开始处理"), icon: Play, onSelect: () => run.mutate({ kind: "start", id: row.id }) });
    if (canManage && row.status === "in_progress") actions.push({ id: "submit", label: t("提交验收"), icon: ClipboardCheck, onSelect: () => openDialog("submit", row) });
    if (canReview && row.status === "pending_review") actions.push({ id: "review", label: t("验收"), icon: ClipboardCheck, onSelect: () => openDialog("review", row) });
    const primary = actions.find(action => ["start", "submit", "review"].includes(action.id));
    if (primary) actions.push({ id: "detail", label: t("详情"), icon: FileText, onSelect: () => openDialog("detail", row) });
    actions.push({ id: "history", label: t("历史"), icon: History, onSelect: () => openDialog("history", row) });
    if (canManage && ["pending", "in_progress", "pending_review"].includes(row.status)) actions.push({ id: "cancel", label: t("取消"), icon: X, danger: true, onSelect: () => openDialog("cancel", row) });
    actions.forEach(action => { action.disabled = run.isPending || Boolean(dialog) || workOrders.isError; });
    return <DataTableRowActions primary={primary} actions={actions} details={() => openDialog("detail", row)} detailLabel={t("详情")} detailAccessibleLabel={`${row.workNo} · ${t("详情")}`} menuLabel={`${row.workNo} · ${t("更多操作")}`} />;
  }

  const listActions: CoreAdminPageAction<Record<string, unknown>>[] = [{
    id: "refresh", kind: "command", label: t("刷新"), intent: "refresh",
    slot: "content:work-order-view",
    pending: workOrders.isFetching || dispositions.isFetching,
    execute: () => Promise.all([
      workOrders.refetch({ throwOnError: true }), dispositions.refetch({ throwOnError: true }),
      assignees.refetch({ throwOnError: true })
    ])
  }];
  if (canManage && mainView === "work") listActions.push({
    id: "create", kind: "open", label: t("新建工单"), emphasis: "primary", icon: <PlusOutlined />,
    permissions: [{ resource: "maintenance", action: "manage" }],
    disabled: run.isPending || recoverCreation.isPending || Boolean(dialog),
    open: () => openDialog("create")
  });
  const detailActions: CoreAdminPageAction<Record<string, unknown>>[] = [];
  const detailDisabled = run.isPending || Boolean(dialog) || workOrders.isError;
  if (activeWorkOrder) {
    if (canManage && ["pending", "in_progress"].includes(activeWorkOrder.status)) detailActions.push({
      id: "assign", kind: "open", slot: "tools", label: t("派工"), disabled: detailDisabled,
      permissions: [{ resource: "maintenance", action: "manage" }], open: () => openDialog("assign", activeWorkOrder)
    });
    if (canManage && activeWorkOrder.status === "pending") detailActions.push({
      id: "start", kind: "command", label: t("开始处理"), intent: "play", emphasis: "primary",
      disabled: Boolean(dialog) || workOrders.isError, pending: run.isPending,
      permissions: [{ resource: "maintenance", action: "manage" }],
      execute: () => run.mutateAsync({ kind: "start", id: activeWorkOrder.id })
    });
    if (canManage && activeWorkOrder.status === "in_progress") detailActions.push({
      id: "submit", kind: "open", label: t("提交验收"), emphasis: "primary", disabled: detailDisabled,
      permissions: [{ resource: "maintenance", action: "manage" }], open: () => openDialog("submit", activeWorkOrder)
    });
    if (canReview && activeWorkOrder.status === "pending_review") detailActions.push({
      id: "review", kind: "open", label: t("验收"), emphasis: "primary", disabled: detailDisabled,
      permissions: [{ resource: "maintenance", action: "review" }], open: () => openDialog("review", activeWorkOrder)
    });
    if (canManage && ["pending", "in_progress", "pending_review"].includes(activeWorkOrder.status)) detailActions.push({
      id: "cancel", kind: "open", slot: "tools", label: t("取消工单"), danger: true, disabled: detailDisabled,
      permissions: [{ resource: "maintenance", action: "manage" }], open: () => openDialog("cancel", activeWorkOrder)
    });
  }
  detailActions.push({ id: "back", kind: "open", slot: "navigation", label: t("返回列表"), icon: <ArrowLeftOutlined aria-hidden />, open: () => navigateWorkOrder() });

  return <>
    {canReadCost && <WorkOrderCostPanel key={boardScope} context={{ api: rentalCoreApi, scopeKey: boardScope, operationScopeKey }}
      candidates={workOrders.isFetching || workOrders.isError ? undefined : workOrders.data} target={visibleCostTarget} onClose={() => setCostTarget(undefined)} assertRead={assertCostRead}
      assertTarget={order => { assertCostRead(); if (order !== currentCostOrder) throw new DOMException("Aborted", "AbortError"); }}
      canWrite={action => host.canAccess("rental", [{ resource: "asset.cost", action: action === "save" || action === "submit" ? "manage" : "confirm" }])} />}
    {!workOrderId && <>
    <CorePage description={t("异常隔离须完成养护并通过验收后才能恢复库存。")} actions={listActions}>
      {manualState.pending && dialog !== "create" && recoveryNotice}
      {assetFilter !== undefined && <Alert type="info" showIcon title={t("当前仅查看所选资产的养护记录")}
        action={<Button disabled={saving || Boolean(dialog)} onClick={clearAssetFilter}>{t("查看全部资产")}</Button>} />}
      <div className={styles.viewBar}>
      <Tabs aria-label={t("工单与归还处置")} activeKey={mainView} onChange={setMainView} items={[{key:"work",label:<>{t("养护工单")} {workOrders.data && <AnimatedNumber value={filteredWorkOrders.length}/>}</>},{key:"dispositions",label:<>{t("归还处置")} {dispositions.data && <AnimatedNumber value={filteredDispositions.length}/>}</>}]}/>
      <Space><CorePageActions slot="content:work-order-view" />{mainView === "work" && <Segmented iconOnly aria-label={t("工单视图")} value={workView} onChange={value=>setWorkView(String(value))} options={[
        { value:"board", label:<span title={t("任务看板")} aria-label={t("任务看板")}><Columns3 size={16} aria-hidden /></span> },
        { value:"list", label:<span title={t("列表")} aria-label={t("列表")}><List size={16} aria-hidden /></span> },
      ]}/>}</Space>
      </div>
    </CorePage>
      <ContentTransition value={`${mainView}:${workView}`}>
      <div hidden={mainView!=="dispositions"}><QueryState loading={dispositions.isLoading} error={dispositions.error} onRetry={() => dispositions.refetch({ throwOnError: true })}><ListSection>
        <Table<RentalStockDisposition> rowKey="id" onRefresh={() => dispositions.refetch()} loading={dispositions.isLoading} refreshing={dispositions.isFetching} dataSource={filteredDispositions} pagination={{ pageSize: 8 }} scroll={{ x: 1050 }} locale={{ emptyText: <Empty scene="empty" compact description={t("暂无归还处置记录")} /> }} columns={[
          { title: t("状态"), width: 110, render: (_, row) => { const status = DISPOSITION_STATUS_LABELS[row.status] ?? { label: row.status, color: "default" }; return <Tag color={status.color}>{t(status.label)}</Tag>; } },
          { title: t("商品/资产"), render: (_, row) => <DataTableText primary={row.itemGroupId} secondary={row.assetId && `${t("资产")}：${row.assetId}`} /> },
          { title: t("数量"), dataIndex: "quantity", width: 80, align: "right" },
          { title: t("接收时间"), dataIndex: "receivedAt", width: 180, render: (value: string) => dateCell(value, locale) },
          { title: t("缓冲结束"), dataIndex: "bufferUntil", width: 180, render: (value: string) => dateCell(value, locale) },
          { title: t("阻断原因"), dataIndex: "blockReason", minWidth: 240, render: (value) => value || "—" },
          { title: t("操作"), fixed: "right", width: 190, render: (_, row) => {
            const related = workOrders.isError ? [] : (workOrders.data ?? []).filter(item => item.dispositionId === row.id);
            return <Space size={0} wrap>
            {!!related.length && <Button type="text" size="small" icon={<FileText size={14} />} onClick={() => {
              if (related.length === 1) openDialog("detail", related[0]);
              else { clearFilters(); setResourceFilter(row.id); setMainView("work"); setWorkView("list"); }
            }}>{t("查看关联工单")}</Button>}
            {row.status === "buffered" && canRestore && <Button type="link" disabled={!availableForRestore(row)} loading={run.isPending} onClick={() => run.mutate({ kind: "restore", id: row.id })}>{availableForRestore(row) ? t("恢复可用") : t("缓冲中")}</Button>}
            {row.status === "blocked" && !row.assetId && canRestore && <Button type="link" danger loading={run.isPending} onClick={() => openWriteOff(row)}>{t("核销库存")}</Button>}
            {!related.length && (row.status !== "buffered" && row.status !== "blocked" || row.status === "blocked" && row.assetId) ? "—" : null}
          </Space>; } }
        ]} />
      </ListSection></QueryState>
      </div><div hidden={mainView!=="work"}><QueryState loading={workOrders.isLoading} error={workOrders.error} onRetry={() => workOrders.refetch({ throwOnError: true })}>
      {assignees.isError && <Alert type="warning" showIcon title={t("负责人列表暂不可用，工单仍可查看")} action={<ActionButton variant="secondary" label={t("重试")} onAction={() => assignees.refetch({ throwOnError: true })} />} />}
      <ListSection controls={<>
        <SearchField label={t("搜索养护工单")} value={resourceFilter} onValueChange={setResourceFilter} placeholder={t("工单号、原因或负责人")} />
        <ListFilterItem label={t("工单状态")} priority active={Boolean(statusFilter)}>
          <Select aria-label={t("工单状态")} allowClear value={statusFilter} onChange={setStatusFilter} placeholder={t("状态")} options={Object.entries(WORK_ORDER_STATUS_LABELS).map(([value, item]) => ({ value, label: t(item.label) }))} />
        </ListFilterItem>
        <ListFilterItem label={t("工单类型")} collapsed active={Boolean(typeFilter)}>
          <Select aria-label={t("工单类型")} allowClear value={typeFilter} onChange={setTypeFilter} placeholder={t("类型")} options={Object.entries(WORK_ORDER_TYPE_LABELS).map(([value, label]) => ({ value, label: t(label) }))} />
        </ListFilterItem>
        <ListFilterItem label={t("负责人")} collapsed active={Boolean(assigneeFilter)}>
          <Select aria-label={t("负责人")} allowClear value={assigneeFilter} onChange={setAssigneeFilter} placeholder={t("负责人")} options={[{ value: UNASSIGNED_WORK_ORDER, label: t("未派工") }, ...(assignees.data ?? []).map((item) => ({ value: item.id, label: item.displayName }))]} />
        </ListFilterItem>
        {hasFilters&&<Button data-list-filter-reset onClick={clearFilters}>{t("清除筛选")}</Button>}
      </>}>

        {workView==="board"?<WorkOrderBoard key={boardScope} scope={boardScope} rows={filteredWorkOrders} people={assignees.data ?? []} pending={run.isPending} disabled={Boolean(dialog) || workOrders.isError} hasFilters={hasFilters} onClearFilters={clearFilters} canManage={canManage} canReview={canReview} statusLabel={value=>t(WORK_ORDER_STATUS_LABELS[value]?.label??value)} typeLabel={value=>t(WORK_ORDER_TYPE_LABELS[value as RentalWorkOrderType]??value)} actions={rowActions} onAction={handleBoardAction} onOpen={row=>openDialog("detail",row)} onCreate={assigneeId => { openDialog("create"); createForm.setFieldsValue({ assigneeId }); }}/>:<Table<RentalWorkOrder> exportConfig={{ filename: t("养护工单"), fields: [{ label: t("工单号"), value: row => row.workNo }, { label: t("类型"), value: row => t(WORK_ORDER_TYPE_LABELS[row.type] ?? row.type) }, { label: t("状态"), value: row => t(WORK_ORDER_STATUS_LABELS[row.status]?.label ?? row.status) }, { label: t("数量"), value: row => row.quantity }, { label: t("更新时间"), value: row => row.updatedAt }] }} rowKey="id" onRefresh={() => workOrders.refetch()} loading={workOrders.isLoading} refreshing={workOrders.isFetching} dataSource={filteredWorkOrders} pagination={{ pageSize: 8 }} scroll={{ x: 1280 }} locale={{ emptyText: <Empty scene={hasFilters ? "search" : "empty"} compact description={t("暂无匹配的养护工单")} /> }} columns={[
          { title: t("工单号"), dataIndex: "workNo", width: 190, render: (value: string) => <span className={styles.identifier}>{value}</span> },
          {
            title: t("来源订单"),
            dataIndex: "orderId",
            width: 150,
            render: (value: string | undefined) =>
              value && canViewOrders ? (
                <Button type="link" size="small" title={value} onClick={() => openOrder(value)}>
                  {t("查看来源订单")}
                </Button>
              ) : value ? (
                <Typography.Text type="secondary">{value}</Typography.Text>
              ) : (
                "-"
              ),
          },
          { title: t("类型"), dataIndex: "type", width: 110, render: (value: RentalWorkOrderType) => t(WORK_ORDER_TYPE_LABELS[value] ?? value) },
          { title: t("状态"), dataIndex: "status", width: 110, render: (value) => { const status = WORK_ORDER_STATUS_LABELS[value] ?? { label: value, color: "default" }; return <Tag color={status.color}>{t(status.label)}</Tag>; } },
          { title: t("原因"), dataIndex: "reason", minWidth: 240 },
          { title: t("处理人"), render: (_, row) => row.assigneeName || row.assigneeId || t("未派工") },
          { title: t("更新时间"), dataIndex: "updatedAt", width: 180, render: (value: string) => dateCell(value, locale) },
          { title: t("操作"), fixed: "right", render: (_, row) => rowActions(row) }
        ]} />}
      </ListSection></QueryState></div>
      </ContentTransition>

    </>}
    {workOrderId && <QueryState loading={workOrders.isLoading} error={workOrders.error} onRetry={() => workOrders.refetch({ throwOnError: true })} transitionKey={`${boardScope}:${workOrderId}`}><RecordDetailLayout title={activeWorkOrder?.workNo ?? t("养护工单详情")} onBack={() => navigateWorkOrder()}
      header={<CorePage title={activeWorkOrder?.workNo} actions={detailActions}>{null}</CorePage>}
      status={activeWorkOrder && <DataTableStatus variant="soft" tone={activeWorkOrder.status === "completed" ? "success" : activeWorkOrder.status === "pending_review" ? "warning" : "neutral"}>{t(WORK_ORDER_STATUS_LABELS[activeWorkOrder.status]?.label ?? activeWorkOrder.status)}</DataTableStatus>}
      facts={activeWorkOrder ? [
        { key: "type", label: "类型", value: t(WORK_ORDER_TYPE_LABELS[activeWorkOrder.type]) },
        { key: "assignee", label: "负责人", value: activeWorkOrder.assigneeName || t("未派工") },
        { key: "quantity", label: "数量", value: activeWorkOrder.quantity },
        { key: "updated", label: "更新时间", value: dateTime(activeWorkOrder.updatedAt, locale) }
      ] : undefined}
      >
        {!activeWorkOrder ? <Alert type="warning" showIcon title={t("未找到养护工单")} /> : <Tabs aria-label={t("工单详情")} activeKey={detailTab} onChange={key => setSearchParams(previous => {
          const next = new URLSearchParams(previous); if (key === "history") next.set("tab", key); else next.delete("tab"); return next;
        })} items={[
          { key: "detail", label: t("处理与验收"), children: <RecordDetailStack>
            {activeWorkOrder.assetControl && <Alert type="info" showIcon title={t("人工管控关联工单")}
              description={t("未来管控从开始时点办理。验收完成后仍须解除原管控，预计结束不会自动恢复可租；其他限制继续保留。")}
              action={canViewControls && activeWorkOrder.assetId ? <Button onClick={() => openAssetControl(activeWorkOrder.assetControl!.id, activeWorkOrder.assetId!)}>{t("查看原管控")}</Button> : undefined} />}
            {independentWorkOrder && <Alert type="info" showIcon title={t("独立养护的库存恢复")}
              description={t("验收通过后复核当前库存；其他有效工单、归还隔离、订单占用或其他来源的限制仍会保留。工单完成不代表已恢复可租。")} />}
            <RecordFacts items={[
              { key: "source", label: t("工单来源"), value: activeWorkOrder.assetControl ? t("人工管控关联工单") : activeWorkOrder.dispositionId ? t("归还处置") : independentWorkOrder ? t("独立资产养护") : t("来源未完整登记") },
              ...(activeWorkOrder.assetControl ? [{ key: "control-start", label: t("管控开始时间"), value: dateTime(activeWorkOrder.assetControl.startAt, locale) }] : []),
              { key: "reason", label: "处理原因", value: activeWorkOrder.reason || "—", wide: true },
              { key: "result", label: "处理结果", value: activeWorkOrder.result || "—", wide: true },
              { key: "review", label: "验收", value: activeWorkOrder.reviewReason || "—" },
              { key: "reviewer", label: "验收人", value: activeWorkOrder.reviewedBy || "—" }
            ]} />
            <ListSection title={t("处理时点")}><RecordFacts items={[
              { key: "created", label: t("创建时间"), value: dateTime(activeWorkOrder.createdAt, locale) },
              { key: "started", label: t("开始处理时间"), value: activeWorkOrder.startedAt ? dateTime(activeWorkOrder.startedAt, locale) : t("时间未记录") },
              { key: "submitted", label: t("提交验收时间"), value: activeWorkOrder.submittedAt ? dateTime(activeWorkOrder.submittedAt, locale) : t("时间未记录") },
              { key: "reviewed", label: t("最近结论时间"), value: activeWorkOrder.reviewedAt ? dateTime(activeWorkOrder.reviewedAt, locale) : t("时间未记录") }
            ]} /></ListSection>
            <ListSection title={t("关联资源")}><RecordFacts items={[
              { key: "group", label: "商品", value: activeWorkOrder.itemGroupId },
              { key: "location", label: "履约地点", value: activeWorkOrder.locationId },
              { key: "asset", label: "资产", value: activeWorkOrder.assetId && (canViewAssetDetail || canViewSchedule)
                ? <Space wrap>{canViewAssetDetail && <Button type="link" onClick={() => openAssetDetail(activeWorkOrder.assetId!)}>{t("资产详情")}</Button>}
                  {canViewSchedule && <Button type="link" onClick={() => openAssetSchedule(activeWorkOrder.assetId!)}>{t("查看排班")}</Button>}</Space>
                : activeWorkOrder.assetId || "—" },
              { key: "order", label: "来源订单", value: activeWorkOrder.orderId && canViewOrders ? <Button type="link" onClick={() => openOrder(activeWorkOrder.orderId!)}>{activeWorkOrder.orderId}</Button> : activeWorkOrder.orderId || "—" }
            ]} /></ListSection>
            {currentCostOrder && canReadCost && <Button onClick={() => { assertCostRead(); setCostTarget(currentCostOrder); }}>{t("养护工单成本")}</Button>}
            <RecordDisclosure key={activeWorkOrder.id} title={t("追溯资料")}><RecordFacts items={[
              { key: "disposition", label: "归还处置", value: activeWorkOrder.dispositionId || "—" },
              { key: "evidence", label: "证据引用", value: activeWorkOrder.attachments?.length ? activeWorkOrder.attachments.join('、') : "—", wide: true }
            ]} /></RecordDisclosure>
          </RecordDetailStack> },
          { key: "history", label: t("工单历史"), children: <QueryState loading={history.isLoading} error={history.error} onRetry={() => history.refetch({ throwOnError: true })}><ListSection><Table rowKey="id" size="small" loading={history.isLoading} refreshing={history.isFetching} onRefresh={() => history.refetch()} dataSource={history.data ?? []} pagination={false} locale={{ emptyText: t("暂无操作记录") }} columns={[{ title: t("时间"), dataIndex: "createdAt", width: 180, render: (value: string) => dateTime(value, locale) }, { title: t("动作"), dataIndex: "action", render: (value) => value.replace("rental.work_order.", "") }, { title: t("操作人"), dataIndex: "operator", width: 110 }, { title: t("说明"), dataIndex: "detail" }]} /></ListSection></QueryState> }
        ]} />}
    </RecordDetailLayout></QueryState>}
    <Modal {...modalProps} title={t("新建养护工单")} open={dialog === "create" && actionDialog.visible} okText={t("新建工单")} okButtonProps={{ disabled: !createReady || assignmentCandidates.isError || createSource === "asset" && (manualBlocked || recoverCreation.isPending) }} onConfirm={() => confirmEditor(createForm, createEditor.submit)}>
      <Segmented value={createSource} disabled={saving} options={[{ value: "return", label: t("归还处置") }, { value: "asset", label: t("独立资产养护") }]} onChange={value => {
        setCreateSource(value as "return" | "asset");
        createForm.setFieldsValue({ dispositionId: undefined, assetId: undefined, assigneeId: undefined });
      }} />
      {createSource === "asset" && recoveryNotice}
      {createSource === "asset" && selectedAssetId && assets.isSuccess && !assets.isFetching && !selectedAsset && <Alert type="warning" showIcon
        title={t("所选资产当前不可用于独立养护，请重新选择")} />}
      {createSource === "return" && !workOrderDispositions.length && !dispositions.isError && <Alert type="info" showIcon title={t("暂无待处理的归还处置")} />}
      <QueryState loading={createSource === "asset" ? assets.isLoading : dispositions.isLoading} error={createSource === "asset" ? assets.error : dispositions.error} onRetry={() => createSource === "asset" ? assets.refetch({ throwOnError: true }) : dispositions.refetch({ throwOnError: true })}>
      <Form form={createForm} layout="vertical" disabled={saving} {...createEditor.formProps}>
        {createSource === "return" ? <Form.Item name="dispositionId" label={t("归还处置")} rules={[{ required: true, message: t("请选择归还处置") }]}><Select options={workOrderDispositions.map((row) => ({ value: row.id, label: `${row.itemGroupId} · ${row.blockReason || (row.status === "buffered" ? t("周转清洁") : t("异常隔离"))} · ${row.quantity} ${t("件")}` }))} placeholder={t("选择待处理的归还处置")} /></Form.Item>
          : <Form.Item name="assetId" label={t("养护资产")} rules={[{ required: true, message: t("请选择养护资产") }]}><Select showSearch options={creatableAssets.map(row => ({ value: row.id, label: `${row.assetNo} · ${row.itemGroupName} · ${row.locationName}` }))} onChange={() => createForm.setFieldValue("assigneeId", undefined)} /></Form.Item>}
        <Form.Item name="type" label={t("工单类型")} rules={[{ required: true }]}><Select options={Object.entries(WORK_ORDER_TYPE_LABELS).map(([value, label]) => ({ value, label: t(label) }))} /></Form.Item>
        <QueryState loading={assignmentCandidates.isLoading} error={assignmentCandidates.error} onRetry={() => assignmentCandidates.refetch({ throwOnError: true })}>
          <Form.Item name="assigneeId" label={t("处理人")}><Select allowClear disabled={run.isPending || !createReady || assignmentCandidates.isFetching} options={assignmentCandidates.data?.map((item) => ({ value: item.id, label: `${item.displayName} · ${item.account}` }))} placeholder={t("可稍后派工")} /></Form.Item>
        </QueryState>
        <Form.Item name="reason" label={t("处理要求")} rules={[{ required: createSource === "asset", whitespace: true, message: t("请填写处理要求") }, { max: 500 }]}><Input.TextArea rows={3} maxLength={500} placeholder={t("可补充清洁、维修或缺件处理要求")} /></Form.Item>
      </Form>
      </QueryState>
    </Modal>
    <Modal {...modalProps} title={t("核销异常库存")} open={dialog === "writeoff" && actionDialog.visible} okText={t("确认核销")} okButtonProps={{ danger: true }} onConfirm={() => confirmEditor(writeOffForm, writeOffEditor.submit)}>
      <Alert type="warning" showIcon title={t("核销后该数量将从在手库存中扣除，且不能恢复；请确认商品已无法修复。")} style={{ marginBottom: 16 }} />
      <Form form={writeOffForm} layout="vertical" disabled={saving} {...writeOffEditor.formProps}>
        <Form.Item name="reason" label={t("核销原因")} rules={[{ required: true, whitespace: true, message: t("请填写核销原因") }, { max: 500, message: t("核销原因不能超过 500 个字符") }]}>
          <Input.TextArea rows={4} maxLength={500} showCount placeholder={t("说明无法修复或继续使用的原因")} />
        </Form.Item>
      </Form>
    </Modal>
    <Modal {...modalProps} title={`${t("派工")}：${activeWorkOrder?.workNo ?? ""}`} open={dialog === "assign" && actionDialog.visible} okText={t("保存派工")} okButtonProps={{ disabled: !assigneeLocationId || assignmentCandidates.isFetching || assignmentCandidates.isError }} onConfirm={() => confirmEditor(assignForm, assignEditor.submit)}>
      <QueryState loading={assignmentCandidates.isLoading} error={assignmentCandidates.error} onRetry={() => assignmentCandidates.refetch({ throwOnError: true })}>
      <Form form={assignForm} layout="vertical" disabled={saving || assignmentCandidates.isFetching || assignmentCandidates.isError} {...assignEditor.formProps}>
        <Form.Item name="assigneeId" label={t("当前空间运营账号")}><Select allowClear options={assignmentCandidates.data?.map((item) => ({ value: item.id, label: `${item.displayName} · ${item.account}` }))} placeholder={t("清除派工可留空")} /></Form.Item>
      </Form>
      </QueryState>
    </Modal>
    <Modal {...modalProps} title={`${t("提交验收")}：${activeWorkOrder?.workNo ?? ""}`} open={dialog === "submit" && actionDialog.visible} okText={t("提交验收")} onConfirm={() => confirmEditor(submitForm, submitEditor.submit)}>
      <Form form={submitForm} layout="vertical" disabled={saving} {...submitEditor.formProps}>
        <Form.Item name="result" label={t("处理结果")} rules={[{ required: true, message: t("请填写处理结果") }]}><Input.TextArea rows={4} placeholder={t("说明完成了什么处理、检查结果是什么")} /></Form.Item>
        <Form.Item name="attachmentsText" label={t("证据附件引用")}><Input.TextArea rows={3} placeholder={t("填写文件服务返回的附件引用，每行一个；不填写本地路径")} /></Form.Item>
      </Form>
    </Modal>
    <Modal {...modalProps} title={`${t("验收工单")}：${activeWorkOrder?.workNo ?? ""}`} open={dialog === "review" && actionDialog.visible} okText={t("确认验收")} onConfirm={() => confirmEditor(reviewForm, reviewEditor.submit)}>
      <Descriptions size="small" column={1} style={{ marginBottom: 16 }} items={[{ key: "reason", label: t("处理原因"), children: activeWorkOrder?.reason }, { key: "result", label: t("处理结果"), children: activeWorkOrder?.result || t("尚未提交") }]} />
      <Form form={reviewForm} layout="vertical" disabled={saving} {...reviewEditor.formProps}>
        {activeWorkOrder?.assetControl && <Alert type="info" showIcon title={t("人工管控关联工单")}
          description={t("验收完成后仍须解除原管控，其他限制继续保留。")} />}
        {independentWorkOrder && <Alert type="info" showIcon title={t("独立养护的库存恢复")}
          description={t("验收通过后复核当前库存；其他有效工单、归还隔离、订单占用或其他来源的限制仍会保留。工单完成不代表已恢复可租。")} />}
        <Form.Item name="decision" label={t("验收结论")} rules={[{ required: true }]}><Select options={[{ value: "approved", label: t(independentWorkOrder || activeWorkOrder?.assetControl ? "通过验收" : "通过并进入周转缓冲") }, { value: "rejected", label: t("驳回，继续隔离") }]} /></Form.Item>
        <Form.Item name="reason" label={t("验收说明")} rules={[{ required: true, message: t("请填写验收说明") }]}><Input.TextArea rows={3} placeholder={t("填写通过或驳回的依据")} /></Form.Item>
      </Form>
    </Modal>
    <Modal {...modalProps} title={`${t("取消工单")}：${activeWorkOrder?.workNo ?? ""}`} open={dialog === "cancel" && actionDialog.visible} okText={t("确认取消")} onConfirm={() => confirmEditor(cancelForm, cancelEditor.submit)}>
      <Form form={cancelForm} layout="vertical" disabled={saving} {...cancelEditor.formProps}>
        <Alert type="warning" showIcon title={t("取消不会恢复库存")} description={t("取消只结束当前工单；关联资源会继续保持异常隔离，后续必须重新建立并通过养护验收。")} style={{ marginBottom: 16 }} />
        <Form.Item name="reason" label={t("取消原因")} rules={[{ required: true, message: t("请填写取消原因") }]}><Input.TextArea rows={3} /></Form.Item>
      </Form>
    </Modal>


  </>;
}
