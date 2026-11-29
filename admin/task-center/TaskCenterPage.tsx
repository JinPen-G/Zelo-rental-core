import { useRentalTaskCenter } from "./runtime";
import { TaskOpeningProposals } from './TaskOpeningProposals';
import { TaskReadPolicy } from './TaskReadPolicy';
import { OrderHumanHandoff } from '../assistant/ai-native/OrderHumanHandoff';
import { TaskCalendarDraft } from './TaskCalendarDraft';
import { AI_TASK_CALENDAR_DRAFT_READ_PERMISSIONS } from '@rental-os/shared';
import { MemberNameFlow } from './MemberNameFlow';
import { NotificationChangeFlow } from './NotificationChangeFlow';
/** Owner task observation and explicit human approval/continuation. A cursor
 * grants no execution; original domain services and server configuration do. */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Dayjs } from 'dayjs';
import { AI_TASK_CENTER_ENTRY_PERMISSIONS, AI_TASK_DRAFT_VERSION, AI_TASK_STATUSES_DRAFT, AI_SCENE_CODES, type AiTaskSnapshotDraft } from "@rental-os/shared";
import { useAiManagementLocale as useLocale } from '@rental-os/ai-native-admin/source/ai-native/management-locale';
import { PageHeading as PageHeader, resolveAdminBrandName } from "@rental-os/platform-admin/shell";
import {
  ActionButton, Alert, AnimatedIcon, Button, ContentTransition, DatePicker,
  EmptyScene, ListFilterBar, ListFilterItem, Select, Tabs, Accordion,
} from "@rental-os/platform-admin/ui";
import styles from '@rental-os/ai-native-admin/source/ai-native/AiManagement.module.css';
import pageStyles from './TaskCenterPage.module.css';
import { AiTaskWorkbench, type AiTaskDetailReader } from "@rental-os/ai-native-admin/source/ai-native/AiTaskWorkbench";
import { safeDisplayText } from "@rental-os/ai-native-admin/source/ai-native/safe-display";
import { formatTimestamp } from "@rental-os/ai-native-admin/source/ai-native/formatters";
import { readTaskCenterDetail, validateTaskCenterSnapshot } from "@rental-os/ai-native-admin/source/ai-native/task-center-reader";
import { TaskUsageObservation } from "./TaskUsageObservation";
import { TaskRuleDraft } from "./TaskRuleDraft";
import { AI_TASK_RULE_DRAFT_READ_PERMISSIONS } from "@rental-os/shared";
import { TaskHumanApproval } from "../assistant/ai-native/TaskHumanApproval";
import { TaskQuoteReprepare } from '../assistant/ai-native/TaskQuoteReprepare';
import { TaskCancellation } from "@rental-os/ai-native-admin/source/ai-native/TaskCancellation";
import { TaskRecovery } from './TaskRecovery';
import { TaskClarification } from "../assistant/ai-native/TaskClarification";
import { VisibleObservationHost } from '@rental-os/ai-native-admin/source/ai-native/VisibleObservationHost';
import { ConversationHistory } from '../assistant/ai-native/ConversationHistory';
import { AutomationReviewSection, AUTOMATION_REVIEW_ENTRY_PERMISSIONS } from './AutomationReviewSection';
import { WorkbenchInputReviewSession, type WorkbenchQuoteParameterReview } from '../assistant/ai-native/workbench-input-review-session';
import { displaySame } from '@rental-os/ai-native-admin/source/ai-native/workbench-display-host';
import { TaskWorkbenchModelControlProvider } from '@rental-os/ai-native-admin/source/ai-native/TaskWorkbenchModelControls';
import { readWorkbenchControlResult } from '@rental-os/ai-native-admin/source/ai-native/workbench-model-control-session';
import type { AiWorkbenchModelControlObservation, AiApprovalApplicationReferenceDraft, AiTaskReviewQueryDraft } from '@rental-os/shared';

const statusLabels = { queued: "已登记", running: "运行中", waiting_input: "等待补充信息", waiting_confirmation: "等待人工确认",
  waiting_external: "等待外部核对", cancel_requested: "取消已请求", cancelled: "已取消", succeeded: "已完成",
  partially_succeeded: "部分完成", failed: "失败" } as const;
const displayStatus = (status: string) => status === "queued" ? "registered" : status.startsWith("waiting_") ? "waiting" : status;
const statusTone = (status?: string) => status === "succeeded" ? "success"
  : status === "failed" ? "danger"
    : status && (status.startsWith("waiting_") || status === "partially_succeeded") ? "warning"
      : status === "running" ? "info" : undefined;
// 与列表/历史面板保持统一场景译名，消除“订单解释/订单解读”“租赁报价/报价说明”分裂。
const sceneLabels: Record<string, string> = { order_explanation: '订单解读', opening_diagnosis: '开业诊断',
  quote_clarification: '报价说明', ordinary_profile_change: '普通资料修改', 'ai.capability.text': '模型能力检测' };

type TaskCenterTab = 'tasks' | 'automation' | 'specials';

export function TaskCenterPage() {
  const { useAuthStore, identityKey } = useRentalTaskCenter();

  const { t, locale } = useLocale();
  const auth = useAuthStore();
  const allowed = !!auth.token && !!auth.tenant?.tenantId && !!auth.currentWorkspaceId && !!auth.user && !auth.user.isSaasAdmin
    && AI_TASK_CENTER_ENTRY_PERMISSIONS.some(auth.hasPermission);
  const reviewAllowed = !!auth.token && !!auth.tenant?.tenantId && !!auth.currentWorkspaceId && !!auth.user && !auth.user.isSaasAdmin
    && AUTOMATION_REVIEW_ENTRY_PERMISSIONS.some(auth.hasPermission);
  const identity = identityKey();
  const defaultTab: TaskCenterTab = allowed ? 'tasks' : reviewAllowed ? 'automation' : 'tasks';
  const [activeTab, setActiveTab] = useState<TaskCenterTab>(defaultTab);
  const [visitedTabs, setVisitedTabs] = useState<Set<TaskCenterTab>>(() => new Set([defaultTab]));

  useEffect(() => {
    const nextDefault: TaskCenterTab = allowed ? 'tasks' : reviewAllowed ? 'automation' : 'tasks';
    setActiveTab(nextDefault);
    setVisitedTabs(new Set([nextDefault]));
  }, [identity, allowed, reviewAllowed]);

  const selectTab = (key: string) => {
    const next = key as TaskCenterTab;
    setActiveTab(next);
    setVisitedTabs(previous => previous.has(next) ? previous : new Set([...previous, next]));
  };

  const tabItems = [
    ...(allowed ? [{ key: 'tasks', label: locale === 'en-US' ? 'My tasks' : t('我的任务') }] : []),
    ...(reviewAllowed ? [{ key: 'automation', label: locale === 'en-US' ? 'Business reviews & automation' : t('经营待办与自动化') }] : []),
    ...(allowed ? [{ key: 'specials', label: locale === 'en-US' ? 'Special reviews & history' : t('专项审核与历史') }] : []),
  ];

  const actorName = auth.user?.displayName ? safeDisplayText(auth.user.displayName, 80) : '';
  const scopeDescription = allowed
    ? (locale === 'en-US'
      ? `Showing tasks initiated by ${actorName || 'you'} in the current workspace. All reads and actions require manual confirmation.`
      : `${t('发起人')}：${t('本人')}${actorName ? ` · ${actorName}` : ''} · ${t('所有读取与业务操作均需手动触发')}`)
    : undefined;

  return <>
    <PageHeader
      brandName={resolveAdminBrandName(auth.tenant, auth.user)}
      icon={<AnimatedIcon name="ai" />}
      title={t("AI 任务中心")}
      description={scopeDescription}
      note={{
        title: locale === 'en-US' ? 'About AI task center' : t('AI 任务中心说明'),
        description: locale === 'en-US'
          ? 'No background polling or automatic business execution runs on this page. Proposal review, approval, continuation, cancellation and policy saves remain separate explicit steps.'
          : t('本页不会自动轮询或自动执行正式业务。提案审阅、批准、继续执行、取消任务与政策变更均保持独立人工确认，并以原业务记录为准。'),
      }}
      view={tabItems.length > 1 ? <Tabs
        aria-label={locale === 'en-US' ? 'AI task center views' : t('AI 任务中心视图')}
        activeKey={activeTab}
        onChange={selectTab}
        items={tabItems}
      /> : undefined}
    />
    <div className={pageStyles.root}>
      {!allowed && !reviewAllowed && <Alert type="warning" title={t("当前没有任务中心读取入口权限。")} />}
      {allowed && <TaskCenterReader
        key={identity}
        identity={identity}
        tenantId={auth.tenant!.tenantId}
        workspaceId={auth.currentWorkspaceId!}
        activeTab={activeTab}
        visitedTabs={visitedTabs}
      />}
      {reviewAllowed && (
        <div className={pageStyles.tabPanel} hidden={activeTab !== 'automation'}>
          {visitedTabs.has('automation') && (
            <ContentTransition value={activeTab === 'automation' ? 'active' : 'inactive'}>
              <AutomationReviewSection
                key={`review:${identity}`}
                identity={identity}
                current={() => identityKey() === identity && activeTab === 'automation'}
              />
            </ContentTransition>
          )}
        </div>
      )}
    </div>
  </>;
}

function TaskCenterReader({ identity, tenantId, workspaceId, activeTab, visitedTabs }: {
  identity: string;
  tenantId: string;
  workspaceId: string;
  activeTab: TaskCenterTab;
  visitedTabs: ReadonlySet<TaskCenterTab>;
}) {
  const { useAuthStore, aiTaskCenterApi, createAiWorkbenchDisplayPort, identityKey, aiTaskRecoveryApi } = useRentalTaskCenter();

  const { t, locale } = useLocale();
  const [opened, setOpened] = useState(false);
  const [readAccessEpoch, setReadAccessEpoch] = useState(0);
  const [historyOpen, setHistoryOpen] = useState<string[]>([]);
  const [notificationTask, setNotificationTask] = useState<{ taskId: string; runId: string } | null>(null);
  const [status, setStatus] = useState<string>("all");
  const [sceneCode, setSceneCode] = useState('all');
  const [period, setPeriod] = useState<[Dayjs, Dayjs] | null>(null), [rangeError, setRangeError] = useState(false);
  const [cursors, setCursors] = useState<Array<string | null>>([null]);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string | null>(null);
  const [policyPanelOpen, setPolicyPanelOpen] = useState(false);
  const [modelControlResult, setModelControlResult] = useState<AiWorkbenchModelControlObservation | null>(null);
  const [requestedProposal, setRequestedProposal] = useState<(AiTaskReviewQueryDraft & { proposal: AiApprovalApplicationReferenceDraft }) | null>(null);
  const [detailSections, setDetailSections] = useState<string[]>([]);
  const selectedOwner = useRef(selected); selectedOwner.current = selected;
  const readAccessOwner = useRef(readAccessEpoch); readAccessOwner.current = readAccessEpoch;
  const [followTask, setFollowTask] = useState<string | null>(null);
  const [followEpoch, setFollowEpoch] = useState(0);
  const [followError, setFollowError] = useState(false);
  const [liveSnapshot, setLiveSnapshot] = useState<AiTaskSnapshotDraft | null>(null);
  const followOwner = useRef<{ active: boolean; reads: number; deadline: number; request?: AbortController }>(
    { active: false, reads: 0, deadline: 0 });
  const stopFollowing = () => { followOwner.current.active = false; followOwner.current.request?.abort(); setFollowTask(null); };
  const [visible, setVisible] = useState(() => !document.hidden);
  useEffect(() => { setModelControlResult(null); setRequestedProposal(null); setPolicyPanelOpen(false); }, [selected, visible, readAccessEpoch]);
  useEffect(() => { const change = () => { stopFollowing(); setLiveSnapshot(null); setVisible(!document.hidden); setSelected(null); setNotificationTask(null); };
    document.addEventListener("visibilitychange", change); return () => document.removeEventListener("visibilitychange", change); }, []);
  useEffect(() => () => { followOwner.current.active = false; followOwner.current.request?.abort(); }, [identity, selected]);
  // 切离「我的任务」页签时主动停止 3 秒跟随轮询，同时保留已读取列表与未保存草稿。
  useEffect(() => { if (activeTab !== 'tasks') stopFollowing(); }, [activeTab]);
  const current = () => identityKey() === identity && !!useAuthStore.getState().token && !document.hidden;
  const controlHost = useMemo(() => ({ identity, taskId: selected,
    current: () => selected !== null && selectedOwner.current === selected && identityKey() === identity
      && readAccessOwner.current === readAccessEpoch && !!useAuthStore.getState().token && !document.hidden,
    refresh: async (value: AiWorkbenchModelControlObservation, signal: AbortSignal) => {
      const same = () => selected !== null && value.taskId === selected && selectedOwner.current === selected
        && readAccessOwner.current === readAccessEpoch && current() && !signal.aborted;
      if (!same()) throw Error('AI_SCOPE_CHANGED');
      await readWorkbenchControlResult(aiTaskCenterApi, value, signal, same);
      if (!same()) throw Error('AI_SCOPE_CHANGED');
      stopFollowing(); setLiveSnapshot(null); setFollowError(false); setModelControlResult(structuredClone(value));
    },
  }), [identity, selected, readAccessEpoch]);
  const inputReview = useMemo(() => new WorkbenchInputReviewSession({ readQuestion: aiTaskCenterApi.input },
    () => selected !== null && selectedOwner.current === selected && identityKey() === identity
      && readAccessOwner.current === readAccessEpoch && !!useAuthStore.getState().token && !document.hidden), [identity, selected, readAccessEpoch]);
  const inputReviewState = useSyncExternalStore(inputReview.subscribe, inputReview.snapshot, inputReview.snapshot);
  useEffect(() => { inputReview.activate(); return () => inputReview.dispose(); }, [inputReview]);
  const displayPort = useMemo(() => createAiWorkbenchDisplayPort({ tenantId, workspaceId,
    current: () => identityKey() === identity && !!useAuthStore.getState().token && !document.hidden,
    reviewCandidate: async (candidate, fields, signal) => {
      if (!selected || selectedOwner.current !== selected || candidate.binding.taskId !== selected) throw Error('AI_SCOPE_CHANGED');
      const review = await inputReview.reviewCandidate(candidate, fields, signal);
      if (signal.aborted || selectedOwner.current !== selected || !current()) throw Error('AI_SCOPE_CHANGED');
      const section = 'kind' in review && review.kind === 'quote_parameters' ? 'approval' : 'input';
      setDetailSections(sections => sections.includes(section) ? sections : [...sections, section]);
    },
    openConfirmation: async (binding, proposal, signal) => {
      const same = () => selected !== null && binding.taskId === selected && selectedOwner.current === selected && current() && !signal.aborted;
      if (!same()) throw Error('AI_SCOPE_CHANGED');
      const snapshot = validateTaskCenterSnapshot(await aiTaskCenterApi.snapshot(binding.taskId, signal), binding.taskId);
      if (!same() || snapshot.status !== 'waiting_confirmation') throw Error('AI_REVISION_CONFLICT');
      const candidates = snapshot.steps.filter(step => step.kind === 'confirmation' && step.status === 'running');
      if (candidates.length !== 1) throw Error('AI_RESOURCE_UNAVAILABLE');
      const target = { taskId: binding.taskId, runId: candidates[0].runId, stepId: candidates[0].stepId };
      const review = await aiTaskCenterApi.review(target, signal), original = review.review.proposal;
      if (!same() || review.taskId !== target.taskId || review.runId !== target.runId || review.stepId !== target.stepId
        || review.taskRevision !== snapshot.revision || review.businessExecution !== 'not_attested'
        || original.payload.taskId !== binding.taskId || original.status !== 'pending_confirmation'
        || original.payload.scope.kind !== 'workspace' || original.payload.scope.tenantId !== tenantId
        || original.payload.scope.workspaceId !== workspaceId || !displaySame(proposal, {
          contractVersion: original.payload.contractVersion, proposalId: original.payload.proposalId,
          proposalRevision: original.payload.revision, reviewedPayloadHash: original.payloadHash })) throw Error('AI_REVISION_CONFLICT');
      setRequestedProposal({ ...target, proposal: structuredClone(proposal) });
      setDetailSections(sections => sections.includes('approval') ? sections : [...sections, 'approval']);
    } }), [identity, tenantId, workspaceId, inputReview, selected]);
  useEffect(() => { displayPort.activate(); return () => displayPort.dispose(); }, [displayPort]);
  const revalidateParameters = useCallback(async (review: WorkbenchQuoteParameterReview, signal: AbortSignal) => {
    const same = () => selected !== null && selectedOwner.current === selected && review.candidate.binding.taskId === selected
      && current() && !signal.aborted && displaySame(inputReview.snapshot().parameters, review);
    if (!same()) throw Error('AI_SCOPE_CHANGED');
    if (!displayPort.reviewCandidate) throw Error('AI_RESOURCE_UNAVAILABLE');
    await displayPort.reviewCandidate(structuredClone(review.candidate), signal);
    const updated = inputReview.snapshot().parameters;
    if (!same() || !updated) throw Error('AI_SCOPE_CHANGED');
    return structuredClone(updated.fieldMaterial);
  }, [identity, selected, inputReview, displayPort]);
  const initiator = useAuthStore.getState().user;
  const createdFrom = period?.[0].toISOString(), createdBefore = period?.[1].toISOString();
  const resetPage = () => { stopFollowing(); setLiveSnapshot(null); setSelected(null); setPage(1); setCursors([null]); };
  const hasFilters = status !== 'all' || sceneCode !== 'all' || period !== null;
  const clearFilters = () => { resetPage(); setStatus('all'); setSceneCode('all'); setPeriod(null); setRangeError(false); };
  const query = useQuery({ queryKey: ["ai-task-center", identity, status, sceneCode, initiator?.id, createdFrom, createdBefore, cursors[page - 1]],
    enabled: opened && visible && !rangeError,
    // One explicit refresh. No ambient query polling creates AI activity.
    retry: false, refetchInterval: false, refetchOnWindowFocus: false, refetchOnReconnect: false,
    meta: { liveRefresh: false }, queryFn: async ({ signal }) => {
      if (!current() || !initiator?.id) throw Error("AI_SCOPE_CHANGED");
      if (rangeError) throw Error('AI_INVALID_INPUT');
      const result = await aiTaskCenterApi.list({ limit: 20, ...(cursors[page - 1] ? { cursor: cursors[page - 1]! } : {}),
        ...(status === "all" ? {} : { status: status as typeof AI_TASK_STATUSES_DRAFT[number] }),
        ...(sceneCode === 'all' ? {} : { sceneCode }), initiatorId: initiator.id,
        ...(createdFrom && createdBefore ? { createdFrom, createdBefore } : {}) }, signal);
      if (!current() || !result || !Array.isArray(result.items) || result.items.length > 20
        || new Set(result.items.map(row => row.taskId)).size !== result.items.length
        || result.items.some(row => !row || typeof row.taskId !== "string" || !AI_TASK_STATUSES_DRAFT.includes(row.status))
        || result.nextCursor !== null && (typeof result.nextCursor !== "string" || result.nextCursor.length > 512)) throw Error("AI_RESOURCE_UNAVAILABLE");
      return result;
    } });
  // A single React Query owner reads the persisted snapshot, never starts or
  // resumes a run. No polling before a separate, explicit human opt-in.
  const follow = useQuery<AiTaskSnapshotDraft>({ queryKey: ['ai-task-center-follow', identity, followTask, followEpoch],
    enabled: opened && visible && activeTab === 'tasks' && selected !== null && followTask === selected,
    retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false, gcTime: 0,
    meta: { liveRefresh: false },
    refetchInterval: query => query.state.status === 'error' || !followOwner.current.active
      || followOwner.current.reads >= 200 || performance.now() >= followOwner.current.deadline
      || query.state.data && ['succeeded', 'partially_succeeded', 'cancelled', 'failed'].includes(query.state.data.status) ? false : 3000,
    queryFn: async ({ signal }) => {
      const taskId = followTask, owner = followOwner.current;
      const same = () => current() && owner.active && owner === followOwner.current && !signal.aborted;
      if (!taskId || !same() || owner.reads >= 200 || performance.now() >= owner.deadline) throw Error('AI_SCOPE_CHANGED');
      const controller = new AbortController(); owner.request = controller; owner.reads++;
      try {
        const value = validateTaskCenterSnapshot(await aiTaskCenterApi.snapshot(taskId,
          AbortSignal.any([signal, controller.signal, AbortSignal.timeout(6000)])), taskId);
        if (!same() || controller.signal.aborted) throw Error('AI_SCOPE_CHANGED');
        setLiveSnapshot(value);
        return value;
      } finally { if (owner.request === controller) owner.request = undefined; }
    } });
  const followFailed = followTask === selected && followOwner.current.active && follow.isError;
  const observed = !followFailed && liveSnapshot?.taskId === selected ? liveSnapshot : undefined;
  const observationKey = observed ? `${observed.taskId}:${observed.revision}:${observed.cursor}` : '';
  const readTask: AiTaskDetailReader = useCallback(async (taskId, _context, signal) => {
    const same = () => identityKey() === identity && !signal.aborted && !document.hidden;
    if (!same()) throw Error("AI_SCOPE_CHANGED");
    const { snapshot, result, coverage } = modelControlResult?.taskId === taskId
      ? await readWorkbenchControlResult(aiTaskCenterApi, modelControlResult, signal, same)
      : await readTaskCenterDetail(aiTaskCenterApi, taskId, signal, same);
    if (!same() || snapshot.contractVersion !== AI_TASK_DRAFT_VERSION || snapshot.taskId !== taskId
      || !AI_TASK_STATUSES_DRAFT.includes(snapshot.status) || !Array.isArray(snapshot.steps) || snapshot.steps.length > 1000
      || !/^(0|[1-9][0-9]{0,19})$/u.test(snapshot.cursor)) throw Error("AI_RESOURCE_UNAVAILABLE");
    return { task: { id: taskId, status: displayStatus(snapshot.status), scene: snapshot.sceneCode, updatedAt: snapshot.updatedAt },
      confirmationSteps: snapshot.steps.filter(step => step.kind === "confirmation").map(step => ({ runId: step.runId, stepId: step.stepId })),
      ...(result?.status === "available" ? { modelText: result.text!.value, modelObservation: result } : {}),
      steps: snapshot.steps.map(step => ({ id: step.stepId, taskId, status: step.status === "pending" ? "registered" : step.status,
        action: `${step.kind === 'confirmation' ? t('人工确认步骤') : t('执行步骤')} #${step.sequence} · ${safeDisplayText(step.runId, 16)}`, occurredAt: null })),
      factRows: [
        { label: t("任务版本"), value: `v${snapshot.revision}` },
        { label: t("同步时间"), value: formatTimestamp(snapshot.updatedAt).value },
        { label: t("事件进度游标"), value: snapshot.cursor },
        { label: t("记录范围"), value: t(coverage === 'original_control_reference' ? '按已核对的原模型操作读取本次结果。'
          : coverage === "reset_required" ? "历史记录位置已重置，仅按现存引用复核当前结果。"
          : coverage === "first_page_only" ? "仅载入前 50 条记录，不代表完整历史。" : "已读取当前保留事件，业务结果仍以原业务记录为准。") },
        { label: t("结果状态"), value: t(result?.status === "available" ? "已通过当前权限与来源复核，AI 内容仅供参考，不代表业务已执行。"
          : result?.status === "stale" ? "业务数据已变化，旧结果已隐藏，请回原业务页核对。"
            : result?.status === "unknown" ? "结果待核对，不自动重试。" : result?.status === "failed" ? "原步骤执行失败，未生成可展示内容。"
              : "暂无可读取的模型结果，不能据此判断未执行或已成功。") },
      ] };
  }, [identity, t, observationKey, modelControlResult]);
  const readConfirmation = useCallback(async (reference: { taskId: string; runId: string; stepId: string }, signal: AbortSignal) => {
    if (!current() || signal.aborted) throw Error("AI_SCOPE_CHANGED");
    try {
      const result = await aiTaskCenterApi.confirmation(reference, signal);
      if (!current() || signal.aborted) throw Error("AI_SCOPE_CHANGED");
      return result;
    } catch (failure) {
      if ([401, 403].includes((failure as { response?: { status?: number } }).response?.status ?? 0)) { setSelected(null); setOpened(false); }
      throw failure;
    }
  }, [identity]);
  const readSource = useCallback<NonNullable<import('@rental-os/ai-native-admin/source/ai-native/AiTaskWorkbench').AiTaskWorkbenchProps['readSource']>>(async (reference, signal) => {
    if (!current() || signal.aborted) throw Error('AI_SCOPE_CHANGED');
    try {
      const result = await aiTaskCenterApi.source(reference, signal);
      if (!current() || signal.aborted) throw Error('AI_SCOPE_CHANGED');
      return result;
    } catch (failure) {
      if ([401, 403].includes((failure as { response?: { status?: number } }).response?.status ?? 0)) { setSelected(null); setOpened(false); }
      throw failure;
    }
  }, [identity]);
  const originalPage = query.error || rangeError ? undefined : query.data;
  const data = originalPage && { ...originalPage, items: originalPage.items.map(row => observed?.taskId === row.taskId
    ? { ...row, status: observed.status, revision: observed.revision, updatedAt: observed.updatedAt, cancelRequestedAt: observed.cancelRequestedAt } : row)
    .filter(row => status === 'all' || row.status === status) };
  const selectedRow = data?.items.find(row => row.taskId === selected) ?? null;
  const selectedStatus = selectedRow?.status;
  useEffect(() => { setDetailSections(selectedStatus === 'waiting_input' ? ['input']
    : selectedStatus === 'waiting_confirmation' ? ['approval'] : []); }, [selected, selectedStatus]);
  const selectedVisible = !!selectedRow;
  useEffect(() => { if (query.error || followFailed || originalPage && selected && !selectedVisible) {
    if (followFailed) setFollowError(true);
    stopFollowing(); setLiveSnapshot(null); setSelected(null);
    const code = (follow.error as { response?: { status?: number } })?.response?.status;
    if (code === 401 || code === 403) setOpened(false);
  } }, [query.error, followFailed, originalPage, selected, selectedVisible]);

  const triggerReadTasks = async () => {
    stopFollowing();
    setLiveSnapshot(null);
    setFollowError(false);
    setSelected(null);
    if (!opened) setOpened(true);
    await query.refetch({ throwOnError: true });
  };

  const supportsReadPolicy = !!selectedRow
    && ['order_explanation', 'opening_diagnosis', 'quote_clarification'].includes(selectedRow.sceneCode);

  const detailActionPanel = visible && !followFailed && selected && selectedRow ? (
    <div className={styles.stack}>
      {/* 所选任务控制条归属详情区内，选中任意任务都不会推挤左侧任务列表 */}
      <div className={pageStyles.detailControlStrip}>
        <div className={pageStyles.detailControlRow}>
          <div className={pageStyles.detailControlMeta}>
            <span className={pageStyles.detailStatusTag} data-tone={statusTone(selectedRow.status)}>
              {t(statusLabels[selectedRow.status])}
            </span>
            <span className={styles.help} role="status">
              {t(followFailed ? '状态读取失败，已停止；旧详情已清除，请手动重读。'
                : followTask === selected ? '自动刷新已开启（每 3 秒更新，最长 10 分钟）' : '默认静态只读，按需开启状态跟随')}
            </span>
          </div>
          <div className={pageStyles.detailControlActions}>
            <ActionButton
              variant="secondary"
              intent="refresh"
              label={t(followTask === selected ? '停止刷新状态' : '自动刷新状态')}
              successLabel={t('只读跟随设置已更新')}
              onAction={async () => {
                if (followTask === selected) { stopFollowing(); return; }
                stopFollowing(); setFollowError(false); followOwner.current = { active: true, reads: 0, deadline: performance.now() + 600000 };
                setFollowEpoch(value => value + 1); setFollowTask(selected);
              }}
            />
            {supportsReadPolicy && (
              <Button onClick={() => setPolicyPanelOpen(open => !open)}>
                {t(policyPanelOpen ? '收起读取权限' : '读取权限核对')}
              </Button>
            )}
          </div>
        </div>
        {supportsReadPolicy && policyPanelOpen && (
          <div className={pageStyles.detailPolicyBox}>
            <TaskReadPolicy
              key={`task-read-policy:${identity}:${selected}`}
              query={{ taskId: selected }}
              identity={identity}
              current={current}
              onAccessChanged={() => { stopFollowing(); setLiveSnapshot(null); setReadAccessEpoch(value => value + 1); }}
            />
          </div>
        )}
      </div>

      <div className={pageStyles.detailGroupHeading}>
        <span>{locale === 'en-US' ? 'Task actions & workspace tools' : t('任务办理与追踪操作')}</span>
      </div>

      <Accordion
        key={selected}
        value={detailSections}
        onValueChange={setDetailSections}
        items={[
          ...(selectedRow.sceneCode === 'order_explanation'
            && useAuthStore.getState().hasPermission('rental-os:order:view') ? [{
              key: 'order-handoff',
              title: t('订单人工办理'),
              content: <OrderHumanHandoff key={`order-handoff:${identity}:${selected}`} query={{ taskId: selected }} identity={identity} current={current}
                onAccessDenied={() => { stopFollowing(); setSelected(null); setOpened(false); }} />,
            }] : []),
          {
            key: 'approval',
            title: selectedStatus === 'waiting_confirmation'
              ? <span className={pageStyles.priorityTitle}>{t('人工确认')}<span className={pageStyles.priorityPill}>{t('待处理')}</span></span>
              : t('人工确认'),
            content: selectedRow.sceneCode === 'quote_clarification'
              ? <TaskQuoteReprepare key={`quote-review:${identity}:${selected}`} taskId={selected} identity={identity} current={current}
                requestedProposal={requestedProposal?.taskId === selected ? requestedProposal : undefined}
                parameterReview={inputReviewState.parameters} revalidateParameters={revalidateParameters}
                onParameterReviewed={status => { if (status === 'adopted') inputReview.clear(); }}
                onAccessDenied={() => { setSelected(null); setOpened(false); }} />
              : <TaskHumanApproval key={`review:${selected}`} taskId={selected} identity={identity} current={current}
                requestedProposal={requestedProposal?.taskId === selected ? requestedProposal : undefined}
                onAccessDenied={() => { setSelected(null); setOpened(false); }} />,
          },
          {
            key: 'input',
            title: selectedStatus === 'waiting_input'
              ? <span className={pageStyles.priorityTitle}>{t('补充信息')}<span className={pageStyles.priorityPill}>{t('待处理')}</span></span>
              : t('补充信息'),
            content: <TaskClarification key={`input:${selected}`} taskId={selected} identity={identity} current={current}
              candidateReview={inputReviewState.review} onCandidateReviewed={status => { if (status === 'adopted') inputReview.clear(); }}
              onAccessDenied={() => { stopFollowing(); setSelected(null); setOpened(false); }} />,
          },
          ...(selectedRow.sceneCode === 'opening_diagnosis'
            && AI_TASK_RULE_DRAFT_READ_PERMISSIONS.some(permission => useAuthStore.getState().hasPermission(permission)) ? [{
              key: 'rule-draft',
              title: t('规则业务草稿'),
              content: <TaskRuleDraft key={`rule:${selected}`} taskId={selected} identity={identity} current={current}
                onAccessDenied={() => { stopFollowing(); setSelected(null); setOpened(false); }} />,
            }] : []),
          ...(selectedRow.sceneCode === 'opening_diagnosis'
            && AI_TASK_CALENDAR_DRAFT_READ_PERMISSIONS.some(permission => useAuthStore.getState().hasPermission(permission)) ? [{
              key: 'calendar-draft',
              title: t('日历业务草稿'),
              content: <TaskCalendarDraft key={`calendar:${selected}`} taskId={selected} identity={identity} current={current}
                onAccessDenied={() => { stopFollowing(); setSelected(null); setOpened(false); }} />,
            }] : []),
          ...(selectedRow.sceneCode === 'opening_diagnosis'
            && useAuthStore.getState().hasPermission('rental-os:price:manage') ? [{
              key: 'opening-proposals',
              title: locale === 'en-US' ? 'Opening section proposals' : t('开业分区提案'),
              content: <TaskOpeningProposals key={`opening:${identity}:${selected}`} taskId={selected} identity={identity} current={current} />,
            }] : []),
          {
            key: 'cancel',
            title: t('取消任务'),
            content: <TaskCancellation key={`stop:${selected}`} taskId={selected} identity={identity} current={current}
              onAccessDenied={() => { stopFollowing(); setSelected(null); setOpened(false); }} />,
          },
          {
            key: 'recovery',
            title: t('原任务恢复与接管'),
            content: <TaskRecovery key={`recovery:${identity}:${selected}`}
              taskId={selected} identity={identity} current={current} locate={aiTaskRecoveryApi.locate}
              onAccessDenied={() => { setSelected(null); setOpened(false); }} />,
          },
          {
            key: 'usage',
            title: t('用量与运行记录'),
            content: <TaskUsageObservation key={selected} taskId={selected} current={current}
              onAccessDenied={() => { setSelected(null); setOpened(false); }} />,
          },
        ]}
      />
    </div>
  ) : null;

  return <VisibleObservationHost surface="task_center" taskId={selected} current={current}>
    {/* Tab 1: 我的任务（主任务队列 + 桌面左右分栏） */}
    <div className={pageStyles.tabPanel} hidden={activeTab !== 'tasks'}>
      <section className={styles.stack} aria-label={t("AI 任务观察")}>
        <div className={pageStyles.filterRow}>
          <ListFilterBar>
            <ListFilterItem label={t('任务状态')} active={status !== 'all'}>
              <Select aria-label={t("任务状态")} value={status} disabled={query.isFetching}
                options={[{ value: "all", label: t("全部状态") }, ...AI_TASK_STATUSES_DRAFT.map(value => ({ value, label: t(statusLabels[value]) }))]}
                onChange={value => { resetPage(); setStatus(String(value)); }} />
            </ListFilterItem>
            <ListFilterItem label={t('任务场景')} active={sceneCode !== 'all'}>
              <Select aria-label={t('任务场景')} value={sceneCode} disabled={query.isFetching}
                options={[{ value: 'all', label: t('全部场景') }, ...Array.from(new Set([...AI_SCENE_CODES, 'ai.capability.text', 'ordinary_profile_change',
                  ...(query.data?.items.map(row => row.sceneCode) ?? [])])).map(value => ({ value, label: t(sceneLabels[value] ?? safeDisplayText(value, 191)) }))]}
                onChange={value => { resetPage(); setSceneCode(String(value)); }} />
            </ListFilterItem>
            <ListFilterItem label={t('创建时间')} width="dateRange" active={period !== null}>
              <DatePicker.RangePicker showTime allowClear value={period}
                disabled={query.isFetching} placeholder={[t('开始时间'), t('结束时间')]}
                onChange={value => {
                  resetPage();
                  if (!value) { setPeriod(null); setRangeError(false); return; }
                  if (!value[0]?.isValid() || !value[1]?.isValid() || value[1].valueOf() <= value[0].valueOf()) {
                    setPeriod(null); setRangeError(true); return;
                  }
                  setPeriod([value[0], value[1]]); setRangeError(false);
                }} />
            </ListFilterItem>
            {hasFilters && (
              <ListFilterItem kind="reset">
                <Button type="text" disabled={query.isFetching} onClick={clearFilters}>{t('清除筛选')}</Button>
              </ListFilterItem>
            )}
            {opened && (
              <ListFilterItem kind="action">
                <ActionButton
                  variant="secondary"
                  intent="refresh"
                  label={t("刷新任务")}
                  successLabel={t("读取已结束")}
                  disabled={!visible || query.isFetching || rangeError}
                  onAction={triggerReadTasks}
                />
              </ListFilterItem>
            )}
          </ListFilterBar>
          {rangeError && <Alert type="warning" title={t('请选择完整的创建时间范围，结束时间须晚于开始时间。')} />}
          {(followFailed || followError) && <Alert type="warning" title={t('任务状态当前不可读取，已停止跟随并清除详情；请核对权限后重新读取。')} />}
        </div>

        <ContentTransition value={opened ? 'opened' : 'initial'}>
          {!opened && (
            <div className={pageStyles.initialEmptyCard}>
              <EmptyScene compact scene="empty" title={t('查看我的 AI 任务')} />
              <p className={pageStyles.initialEmptyHint}>
                {locale === 'en-US'
                  ? 'Tasks are not loaded automatically. Click below to load your recent tasks, inspect progress, or handle pending confirmations.'
                  : t('为避免产生非预期模型与查询开销，任务列表默认不自动加载。可先设定上方筛选条件，再点击下方按钮读取本人任务。')}
              </p>
              <div className={pageStyles.initialEmptyActions}>
                <ActionButton
                  variant="primary"
                  intent="refresh"
                  label={t('读取本人任务')}
                  successLabel={t('读取已结束')}
                  disabled={!visible || query.isFetching || rangeError}
                  onAction={triggerReadTasks}
                />
              </div>
            </div>
          )}

          {opened && (
            <div className={pageStyles.workbenchHost} data-has-selection={selectedVisible ? 'true' : 'false'}>
              <TaskWorkbenchModelControlProvider value={controlHost}>
                <AiTaskWorkbench
                  key={`${identity}:${readAccessEpoch}`}
                  translate={t}
                  context={{ audience: "operator", tenantId, workspaceId }}
                  visible={visible}
                  enabled
                  display={{ identity, port: displayPort, current }}
                  statusLabels={Object.fromEntries((data?.items ?? []).map(row => [row.taskId, t(statusLabels[row.status])]))}
                  selectedTaskId={!followFailed && selectedVisible ? selected : null}
                  onSelectTask={taskId => { stopFollowing(); setLiveSnapshot(null); setModelControlResult(null); setSelected(taskId); }}
                  readTask={readTask}
                  readConfirmation={readConfirmation}
                  readSource={readSource}
                  tasks={(data?.items ?? []).map(row => ({ id: row.taskId, status: displayStatus(row.status), scene: safeDisplayText(row.sceneCode), updatedAt: row.updatedAt }))}
                  loading={query.isFetching}
                  paging={query.isFetching}
                  page={page}
                  hasNext={!!data?.nextCursor}
                  forbidden={[401, 403].includes((query.error as { response?: { status?: number } } | null)?.response?.status ?? 0)}
                  error={query.error ? t("当前任务不可读取，请重新核对权限或稍后重试。") : null}
                  detailActions={detailActionPanel}
                  onPageChange={next => {
                    if (query.isFetching || next < 1 || next > page + 1) return;
                    if (next > page) { if (!data?.nextCursor) return; setCursors(old => [...old.slice(0, page), data.nextCursor]); }
                    stopFollowing(); setLiveSnapshot(null); setSelected(null); setPage(next);
                  }}
                />
              </TaskWorkbenchModelControlProvider>
            </div>
          )}
        </ContentTransition>
      </section>
    </div>

    {/* Tab 3: 专项审核与历史（收纳异构副流程，保持原始受控 Accordion 契约与按需加载） */}
    <div className={pageStyles.tabPanel} hidden={activeTab !== 'specials'}>
      {visitedTabs.has('specials') && (
        <ContentTransition value={activeTab === 'specials' ? 'active' : 'inactive'}>
          <section className={`${pageStyles.surfaceCard} ${pageStyles.specialsCard}`} aria-label={locale === 'en-US' ? 'Special reviews and history' : t('专项审核与历史')}>
            <div className={pageStyles.cardHeader}>
              <div className={pageStyles.cardHeading}>
                <h2 className={pageStyles.cardTitle}>{locale === 'en-US' ? 'Special reviews & conversation history' : t('专项审核与对话历史')}</h2>
                <p className={pageStyles.cardDesc}>
                  {locale === 'en-US'
                    ? 'Expand an entry below on demand. Opening a panel never triggers model runs or automatic business writes.'
                    : t('按需展开下列专项入口。展开面板本身不会发起查询、启动模型或修改正式业务数据。')}
                </p>
              </div>
            </div>
            <Accordion value={historyOpen} onValueChange={value => { setHistoryOpen(value);
              if (!value.includes('notification-change')) setNotificationTask(null); }} items={[{ key: 'conversations', title: t('本人对话历史'),
              content: <ConversationHistory hideTitle current={current} enabled={historyOpen.includes('conversations') && visible}
                identity={JSON.stringify([tenantId, workspaceId, useAuthStore.getState().user?.id])} /> },
              ...(useAuthStore.getState().hasPermission('rental-os:member:view') || useAuthStore.getState().hasPermission('rental-os:member:manage') ? [{
                key: 'member-name', title: t('会员姓名修改'), content: visible && historyOpen.includes('member-name')
                  ? <MemberNameFlow identity={identity} current={current} onAccessDenied={() => setHistoryOpen([])} /> : null }] : []),
              ...(useAuthStore.getState().hasPermission('rental-os:price:manage') ? [{
                key: 'notification-change', title: locale === 'en-US' ? 'Notification settings review' : t('通知设置审核'),
                content: visible && historyOpen.includes('notification-change') ? <>
                  <NotificationChangeFlow identity={identity} current={current}
                    onTaskReady={task => { if (current()) setNotificationTask(task); }}
                    onAccessDenied={() => { setNotificationTask(null); setHistoryOpen([]); }} />
                  {notificationTask && <TaskHumanApproval key={`${identity}:${notificationTask.taskId}:${notificationTask.runId}`}
                    taskId={notificationTask.taskId} runId={notificationTask.runId} identity={identity} current={current}
                    onAccessDenied={() => { setNotificationTask(null); setHistoryOpen([]); }} />}
                </> : null }] : [])]} />
          </section>
        </ContentTransition>
      )}
    </div>
  </VisibleObservationHost>;
}
