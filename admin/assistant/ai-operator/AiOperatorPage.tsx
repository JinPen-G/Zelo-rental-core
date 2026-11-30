import { useRentalAssistant } from "../host";
import { useEffect, useRef, useState } from "react";

import { readConversationNavigation } from "../ai-native/conversation-navigation";
import { useLocation, useNavigate } from "../host";

import { useLocale } from "@rental-os/platform-admin/locale";
import { Button, Drawer, Input, Modal, Select, Switch } from "@rental-os/platform-admin/ui";
import { AnimatedIcon } from "@rental-os/platform-admin/source/components/ui/AnimatedIcon";
import { ArcLocale } from "@rental-os/platform-admin/source/components/ui/ArcLocale";
import { ContentTransition } from "@rental-os/platform-admin/source/components/workspace/ContentTransition";
import { WorkspacePageActions, WorkspacePageTitle } from "@rental-os/platform-admin/source/components/workspace/WorkspaceHeader";
import { VisibleObservationHost, useVisibleObservationHost } from "@rental-os/ai-native-admin/source/ai-native/VisibleObservationHost";
import { VisibleObservationBoundary } from "@rental-os/ai-native-admin/source/ai-native/VisibleObservationBoundary";
import { AI_QUOTE_GOAL_LIMITS } from '@rental-os/shared';
import { AiChat } from "./archive/ai-chat/AiChat";
import { NATIVE_GATEWAY_MODEL, OPERATOR_CAPABILITIES, OPERATOR_MODELS, useOperator, type OperatorTask } from "./OperatorContext";
import { NativeOperatorWorkspace } from "./NativeOperatorWorkspace";
import { ResizablePanels, ResizablePanel } from "@/registry/components/resizable-panels/resizable-panels";
import { resolveAdminBrandName } from "@rental-os/platform-admin/shell";

import "./ai-operator.css";
import "./archive-adapter.css";

/** Model selection belongs to the persisted server route for native scenes,
 * and local demo presets for capabilities awaiting backend integration. */
function useConfiguredChatModels(isNative: boolean) {
  return isNative
    ? { models: [NATIVE_GATEWAY_MODEL], defaultModel: NATIVE_GATEWAY_MODEL.id }
    : { models: OPERATOR_MODELS, defaultModel: OPERATOR_MODELS[0].id };
}
function useNarrow() {
  const [narrow, setNarrow] = useState(() => matchMedia("(max-width: 1050px)").matches);
  useEffect(() => { const media = matchMedia("(max-width: 1050px)"); const change = () => setNarrow(media.matches); media.addEventListener("change", change); change(); return () => media.removeEventListener("change", change); }, []);
  return narrow;
}

const CAPABILITY_SUGGESTIONS: Record<string, Array<{ label: string; icon: "database" | "activity" | "search" }>> = {
  opening: [
    { label: "列出当前缺失的必要配置与优先修复顺序", icon: "search" },
    { label: "核对计价组、价格版本与营业规则是否一致", icon: "database" },
  ],
  booking: [
    { label: "整理企业客户 3 天长租的档期与报价要素", icon: "database" },
    { label: "梳理缺货时的替代器材配置与履约说明", icon: "search" },
  ],
  orders: [
    { label: "核对这笔订单的费用构成与应收明细", icon: "database" },
    { label: "说明当前收款、押金与待核销事项", icon: "search" },
  ],
  brief: [
    { label: "汇总今日待交付、待归还与逾期跟进清单", icon: "database" },
    { label: "梳理需要优先处理的资金与客户审核待办", icon: "search" },
  ],
  team: [
    { label: "按门店拆分今日自提与配送交付负责人", icon: "database" },
    { label: "核对归还验收与晚间盘点交接排班", icon: "search" },
  ],
  assets: [
    { label: "列出即将到期养护与待检器材清单", icon: "database" },
    { label: "排查可能影响周末档期的资产异常", icon: "search" },
  ],
  members: [
    { label: "汇总待补充资料的个人与企业认证申请", icon: "database" },
    { label: "核查近期即将到期的高等级会员权益", icon: "search" },
  ],
  pricing: [
    { label: "对比长租折扣、会员权益与优惠券叠加规则", icon: "database" },
    { label: "为淡季工作日整理一套短期促销建议", icon: "search" },
  ],
  finance: [
    { label: "排查本周收款、押金退还与预授权差异项", icon: "database" },
    { label: "整理逾期未结清订单的应收对账清单", icon: "search" },
  ],
  guide: [
    { label: "梳理门店取还验收与损坏定损标准流程", icon: "search" },
    { label: "说明企业月结客户的授权下单与审批规则", icon: "database" },
  ],
  review: [
    { label: "对比本周与上周的订单量及履约效率变化", icon: "database" },
    { label: "总结高频缺货机型并给出调拨优化建议", icon: "search" },
  ],
};

export function AiOperatorPage() {
  const { currentSessionEpoch, useAuthStore } = useRentalAssistant();

  const { t } = useLocale();
  const operator = useOperator();
  const auth = useAuthStore(), { tenant, user } = auth, location = useLocation();
  const identity = JSON.stringify([tenant?.tenantId, auth.currentWorkspaceId, user?.id]);
  const owner = JSON.stringify([identity, user, currentSessionEpoch()]);
  const incoming = readConversationNavigation(location.state?.aiConversation, identity, currentSessionEpoch());
  const handledNavigation = useRef<string | null>(null);
  useEffect(() => {
    const navigation = JSON.stringify([location.key, owner]);
    if (incoming && handledNavigation.current !== navigation
      && ['quote_clarification', 'order_explanation', 'opening_diagnosis'].includes(incoming.capabilityCode)) {
      if (operator.view !== 'chat') { operator.setView('chat'); return; }
      handledNavigation.current = navigation;
      void operator.openNative(incoming.conversationId, incoming.capabilityCode as 'quote_clarification' | 'order_explanation' | 'opening_diagnosis');
    }
  }, [location.key, owner, operator.view]);
  const title = operator.view === "chat" ? operator.capability.name : operator.view === "plugins" ? "插件" : "自动化任务";
  useEffect(() => { document.title = `${t(title)} · ${t("Agent工作台")} · ${resolveAdminBrandName(tenant, user)}`; }, [title, tenant, user, t]);
  return <ArcLocale><ContentTransition value={operator.view} className="operator-page">
    <WorkspacePageTitle>
      {operator.view === "chat"
        ? <span className="workspace-page-title">{t(title)}</span>
        : <h1 className="workspace-page-title">{t(title)}</h1>}
    </WorkspacePageTitle>
    {operator.view === "chat" ? <VisibleObservationHost surface="server_conversation"
      scopeKey={`${owner}:${operator.activeId}`} current={operator.current}><OperatorChat /></VisibleObservationHost>
      : operator.view === "plugins" ? <PluginCatalog /> : <AutomationTasks />}
  </ContentTransition></ArcLocale>;
}

function OperatorChat() {
  const { t } = useLocale();
  const operator = useOperator(), narrow = useNarrow();
  const visible = useVisibleObservationHost();
  const isNative = Boolean(operator.capability.nativeScene);
  const configured = useConfiguredChatModels(isNative);
  const [workOpen, setWorkOpen] = useState(!narrow), [mobileOpen, setMobileOpen] = useState(false);
  const split = useRef<HTMLDivElement>(null);
  function toggleWork() {
    if (narrow) { setMobileOpen(true); return; }
    // Use the original component's keyboard contract, preserving its spring, restore target and focus handling.
    split.current?.querySelector('[role="separator"]')?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  }
  useEffect(() => {
    const separator = split.current?.querySelector<HTMLElement>('[role="separator"]');
    const collapsed = separator?.getAttribute("data-collapsed") === "after";
    if (separator && narrow && !collapsed) separator.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    if (!narrow) setMobileOpen(false);
  }, [narrow]);
  const hostConfig = isNative
    ? {
      scope: '原任务',
      notice: operator.notice || '发送将使用当前受权模型并记录用量，业务动作仍须另行确认。',
      maxInputLength: operator.capability.nativeScene === 'quote_clarification' ? AI_QUOTE_GOAL_LIMITS.goalCharacters : undefined,
      preserveInput: operator.capability.nativeScene === 'quote_clarification',
      modelMenu: '服务端当前路由',
      modelLocked: true,
      attachments: false,
      canSend: operator.canSend,
      onHistory: () => void operator.history(),
      onRetry: operator.retryOriginal,
      onReplyStarted: operator.registerReply,
      renderText: (message: Parameters<typeof operator.visibleReference>[0], body: React.ReactNode) => {
        const reference = operator.visibleReference(message);
        return reference ? <VisibleObservationBoundary reference={reference} kind="text"
          ready={operator.current() && message.content.trim().length > 0}>{body}</VisibleObservationBoundary> : body;
      },
    }
    : {
      scope: '本地演示',
      notice: '前端演示 · 未连接真实模型与业务数据，附件与确认回执仅保留在当前会话。',
      modelMenu: '选择模型 · 本地演示',
      modelLocked: false,
      attachments: true,
      canSend: operator.canSend,
    };

  return <section className="operator-chat-layout" data-narrow={narrow || undefined} aria-label={t("Agent工作台对话")}>
    <div className="operator-split" ref={split}>
      <ResizablePanels label="对话与Agent工作区" onLayoutChange={sizes => setWorkOpen(sizes[1] > 1)}>
        <ResizablePanel id="operator-conversation" label="聊天区" defaultSize={60} minSize={340}>
          <AiChat key={isNative ? 'native' : 'demo'} className="operator-archive-chat"
            store={{ chats: operator.chats, setChats: operator.setChats, activeId: operator.activeId, objectUrls: operator.objectUrls, setActiveId: operator.selectConversation }}
            historyConversationIds={operator.capabilityThreads.map(thread => thread.id)}
            respond={(messages, options) => operator.respond(messages, options, visible)} autoPlay={false}
            models={configured.models} defaultModel={configured.defaultModel}
            host={hostConfig}
            disabled={!operator.enabled}
            greeting={operator.capability.description}
            placeholder={`描述${operator.capability.name}相关的工作，或继续补充要求…`}
            suggestions={[
              { label: operator.capability.prompt, icon: "activity" },
              ...(CAPABILITY_SUGGESTIONS[operator.capability.id] ?? []),
            ]}
            onNewChat={() => operator.createConversation(operator.capability.id)}
            queuedPrompt={operator.queuedPrompt} onQueuedPromptUsed={() => operator.setQueuedPrompt(null)}
            headerActions={<Button size="small" type="text" className="operator-work-toggle"
              title={t(workOpen && !narrow ? "收起工作区" : "打开工作区")}
              aria-label={t(workOpen && !narrow ? "收起工作区" : "打开工作区")}
              icon={<AnimatedIcon name={workOpen && !narrow ? "panelRightClose" : "panelRightOpen"} style={{ fontSize: 16 }} />}
              aria-expanded={narrow ? mobileOpen : workOpen} aria-controls={narrow ? "operator-mobile-work" : "operator-work"} onClick={toggleWork} />}
          />
        </ResizablePanel>
        <ResizablePanel id="operator-work" label="Agent工作区" defaultSize={40} minSize={380} maxSize={720} collapsible defaultCollapsed={narrow}>
          {!narrow && <WorkArea visible={workOpen} />}
        </ResizablePanel>
      </ResizablePanels>
    </div>
    {narrow && <WorkArea visible={mobileOpen} drawer onClose={() => setMobileOpen(false)} />}
  </section>;
}

function WorkArea({ visible = true, drawer = false, onClose }: { visible?: boolean; drawer?: boolean; onClose?: () => void }) {
  const operator = useOperator(), navigate = useNavigate(), { t } = useLocale();
  const observation = useVisibleObservationHost();
  const isNative = Boolean(operator.capability?.nativeScene);
  const title = <span className="operator-work-title">
    <AnimatedIcon name="folder" />
    <span>{t("Agent 工作区")}</span>
    {operator.capability?.name && <span className="operator-work-subtitle">{t(operator.capability.name)}</span>}
  </span>;
  const actions = isNative
    ? <div className="operator-work-header-actions">
      <span className="operator-demo-tag">{t("原任务")}</span>
      <Button size="small" type="text" className="operator-work-toggle" title={t("读取原结果")} aria-label={t("读取原结果")}
        disabled={!visible || operator.active.running || (!operator.active.native && !operator.active.hasOriginal)}
        icon={<AnimatedIcon name="refresh" busy={operator.active.running} style={{ fontSize: 15 }} />}
        onClick={() => { observation?.invalidate(); void operator.readOriginal(); }} />
    </div>
    : <div className="operator-work-header-actions">
      <span className="operator-demo-tag">{t("示例")}</span>
      {operator.capability?.route && (
        <Button size="small" type="text" onClick={() => navigate(operator.capability.route)}>
          {t("业务页")}
        </Button>
      )}
    </div>;
  const content = <section className="operator-work-area" aria-label={t("Agent工作区")}>
    {!drawer && <header className="operator-panel-header">{title}{actions}</header>}
    <NativeOperatorWorkspace visible={visible} />
  </section>;
  return drawer ? <Drawer open={visible} onClose={onClose} title={title} extra={actions} destroyOnHidden
    className="operator-work-drawer" width="min(100vw, 520px)">
    <div id="operator-mobile-work" className="operator-mobile-work">{content}</div>
  </Drawer> : content;
}

function PluginCatalog() {
  const operator = useOperator(), navigate = useNavigate(), { t } = useLocale();
  const [query, setQuery] = useState("");
  const [stateFilter, setStateFilter] = useState<"all" | "enabled" | "hidden">("all");
  const keyword = query.trim().toLocaleLowerCase();
  const totalCount = operator.permitted.length;
  const enabledCount = operator.available.length;
  const nativeCount = operator.permitted.filter(item => !!item.nativeScene).length;
  const demoCount = totalCount - nativeCount;
  const filtered = operator.permitted.filter(item => {
    const isEnabled = !operator.disabled.includes(item.id);
    if (stateFilter === "enabled" && !isEnabled) return false;
    if (stateFilter === "hidden" && isEnabled) return false;
    if (!keyword) return true;
    return `${item.name} ${item.description} ${item.prompt}`.toLocaleLowerCase().includes(keyword);
  });
  const hasFilters = Boolean(keyword) || stateFilter !== "all";
  const resetFilters = () => { setQuery(""); setStateFilter("all"); };
  return <section className="operator-catalog">
    <div className="operator-catalog-shell">
      <header className="operator-section-header">
        <div className="operator-section-heading">
          <h2>{t("经营能力")}</h2>
          <p>{t("选择工作台对话可使用的经营能力；全部已授权能力均可在左侧发起对话，未接通后端的能力当前提供本地演示效果。")}</p>
        </div>
        <span className="operator-demo-tag">{t("当前权限范围")}</span>
      </header>

      <div className="operator-overview-strip" role="region" aria-label={t("能力概览")}>
        <div className="operator-overview-cell">
          <span className="operator-overview-label">{t("全部可用能力")}</span>
          <strong className="operator-overview-value">{totalCount}</strong>
          <span className="operator-overview-sub">{t("按当前账号业务权限展示")}</span>
        </div>
        <div className="operator-overview-cell">
          <span className="operator-overview-label">{t("已显示入口")}</span>
          <strong className="operator-overview-value">{enabledCount}</strong>
          <span className="operator-overview-sub">{t("显示在 Agent 工作台侧栏")}</span>
        </div>
        <div className="operator-overview-cell">
          <span className="operator-overview-label">{t("已接通原生")}</span>
          <strong className="operator-overview-value">{nativeCount}</strong>
          <span className="operator-overview-sub">{t("直连服务端原任务与结果链")}</span>
        </div>
        <div className="operator-overview-cell">
          <span className="operator-overview-label">{t("前端演示中")}</span>
          <strong className="operator-overview-value">{demoCount}</strong>
          <span className="operator-overview-sub">{t("保留本地演示，后续逐项接通")}</span>
        </div>
      </div>

      <div className="operator-catalog-toolbar">
        <div className="operator-catalog-search">
          <Input allowClear aria-label={t("搜索插件")} placeholder={t("搜索能力名称、职责或示例指令")} value={query} onChange={event => setQuery(event.target.value)} />
        </div>
        <div className="operator-filter-groups">
          <div className="operator-filter-segment" role="group" aria-label={t("按显示状态筛选")}>
            {([["all", "全部"], ["enabled", "已显示"], ["hidden", "已隐藏"]] as const).map(([value, text]) => (
              <button key={value} type="button" className="operator-filter-chip" aria-pressed={stateFilter === value} onClick={() => setStateFilter(value)}>
                {t(text)}
              </button>
            ))}
          </div>
          {hasFilters && <Button type="text" size="small" onClick={resetFilters}>{t("重置")}</Button>}
        </div>
      </div>

      {filtered.length > 0 ? <div className="operator-plugin-grid">
        {filtered.map(item => {
          const isEnabled = !operator.disabled.includes(item.id);
          const isNative = Boolean(item.nativeScene);
          return <article key={item.id} className="operator-plugin-card" data-enabled={isEnabled ? "true" : "false"}>
            <div className="operator-plugin-card-head">
              <div className="operator-plugin-identity">
                <span className="operator-plugin-icon" data-mode={isNative ? "native" : "demo"}><AnimatedIcon name={item.icon} /></span>
                <div className="operator-plugin-titles">
                  <div className="operator-plugin-title-row">
                    <h3>{t(item.name)}</h3>
                    <span className={`operator-pill ${isNative ? "is-accent" : ""}`}>{t(isNative ? "已接通" : "演示")}</span>
                    {!isEnabled && <span className="operator-pill">{t("已隐藏")}</span>}
                  </div>
                </div>
              </div>
              <Switch aria-label={`显示${item.name}入口`} checked={isEnabled} onChange={next => operator.togglePlugin(item.id, next)} />
            </div>

            <div className="operator-plugin-card-body">
              <p className="operator-plugin-desc">{t(item.description)}</p>
              <div className="operator-plugin-prompt">
                <span className="operator-plugin-prompt-label">{t("示例指令")}</span>
                <p>{t(item.prompt)}</p>
              </div>
            </div>

            <div className="operator-plugin-card-foot">
              <Button size="small" type="text" onClick={() => navigate(item.route)}>
                {t("业务页")}
              </Button>
              <Button size="small" disabled={!isEnabled} onClick={() => operator.chooseCapability(item.id)}>
                {t(isEnabled ? "进入对话" : "开启后可用")}
              </Button>
            </div>
          </article>;
        })}
      </div> : <div className="operator-empty-card">
        <span className="operator-empty-icon"><AnimatedIcon name="plugins" /></span>
        <h3>{t("没有匹配的可用能力")}</h3>
        <p>{t("尝试调整搜索关键词，或重置显示状态筛选条件。")}</p>
        {hasFilters && <Button onClick={resetFilters}>{t("重置筛选条件")}</Button>}
      </div>}

      <div className="operator-footnote-bar" role="note">
        <AnimatedIcon name="access" />
        <p className="operator-caption">{t("按当前账号权限展示。开关控制本页入口，服务端继续核验实际权限与能力。")}</p>
      </div>
    </div>
  </section>;
}

const frequencyLabels: Record<OperatorTask["frequency"], string> = {
  daily: "每天",
  weekdays: "工作日",
  weekly: "每周",
};

function AutomationTasks() {
  const { APP_ROUTES, canAccessRoute, useAuthStore } = useRentalAssistant();

  const auth = useAuthStore(), navigate = useNavigate(), { t } = useLocale();
  const operator = useOperator();
  const route = APP_ROUTES.aiTasks;
  const aiTasksAllowed = canAccessRoute(route, auth.hasPermission, auth.hasCapability, auth.tenant?.categoryCode, !!auth.user?.isSaasAdmin, auth.hasTenantMembershipPermission);
  const [editing, setEditing] = useState<OperatorTask | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const visible = operator.tasks.filter(task => `${task.name} ${task.prompt}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const capAllowed = (capabilityId: string) => operator.available.some(item => item.id === capabilityId);

  function create() {
    const capability = operator.available.find(item => !item.nativeScene) ?? operator.available[0];
    if (!capability) return;
    setError("");
    setEditing({ id: crypto.randomUUID(), name: "", capabilityId: capability.id, frequency: "daily", time: "09:00", prompt: capability.prompt, enabled: true });
  }
  function save() {
    if (!editing) return;
    if (!editing.name.trim() || !editing.prompt.trim() || !/^([01]\d|2[0-3]):[0-5]\d$/.test(editing.time) || !capAllowed(editing.capabilityId)) {
      setError("请填写名称、任务要求和有效时间，并选择已启用的能力。");
      return;
    }
    operator.setTasks(previous => [...previous.filter(task => task.id !== editing.id), { ...editing, name: editing.name.trim(), prompt: editing.prompt.trim() }]);
    setEditing(null);
  }
  function presets() {
    const candidates = [
      { capabilityId: "brief", name: "晨间经营简报", frequency: "daily" as const, time: "09:00" },
      { capabilityId: "team", name: "周末门店交付排班", frequency: "weekdays" as const, time: "16:00" },
      { capabilityId: "review", name: "每周经营复盘", frequency: "weekly" as const, time: "17:00" },
    ];
    operator.setTasks(previous => [
      ...previous,
      ...candidates
        .filter(candidate => capAllowed(candidate.capabilityId) && !previous.some(task => task.name === candidate.name))
        .map(candidate => ({
          ...candidate,
          id: crypto.randomUUID(),
          enabled: true,
          prompt: OPERATOR_CAPABILITIES.find(item => item.id === candidate.capabilityId)!.prompt,
        })),
    ]);
  }

  return <section className="operator-catalog">
    <WorkspacePageActions>
      {aiTasksAllowed && <Button onClick={() => navigate(route.path)}>{t("查看已有 AI 任务")}</Button>}
      <Button type="primary" disabled={!operator.available.length} onClick={create}>{t("新建任务")}</Button>
    </WorkspacePageActions>

    <div className="operator-catalog-shell operator-automation-shell">
      <header className="operator-section-header">
        <div className="operator-section-heading">
          <h2>{t("自动化任务")}</h2>
          <p>{t("设定时间与目标，让重复经营待办按计划整理。")}</p>
        </div>
        <span className="operator-demo-tag">{t("前端演示")}</span>
      </header>

      <div className="operator-footnote-bar" role="note">
        <AnimatedIcon name="schedule" />
        <p className="operator-caption">{t("前端演示：任务仅保留在当前会话，后台定时自动运行暂未开放；可随时手动点击「运行演示」查看执行效果。")}</p>
      </div>

      {operator.tasks.length > 0 ? <>
        <div className="operator-catalog-toolbar">
          <div className="operator-catalog-search">
            <Input allowClear aria-label={t("搜索任务")} placeholder={t("搜索任务名称或目标内容")} value={query} onChange={event => setQuery(event.target.value)} />
          </div>
          <div className="operator-filter-groups">
            <Button size="small" disabled={!operator.available.length} onClick={presets}>{t("补充示例任务")}</Button>
          </div>
        </div>

        {visible.length > 0 ? <div className="operator-task-list">
          {visible.map(task => {
            const cap = OPERATOR_CAPABILITIES.find(item => item.id === task.capabilityId);
            const canRun = task.enabled && capAllowed(task.capabilityId);
            return <article key={task.id} className="operator-task-row" data-enabled={task.enabled ? "true" : "false"}>
              <span className="operator-plugin-icon" data-mode="demo"><AnimatedIcon name={cap?.icon ?? "schedule"} /></span>
              <div className="operator-task-copy">
                <div className="operator-task-title-row">
                  <h3>{task.name}</h3>
                  <span className="operator-pill">{frequencyLabels[task.frequency]} {task.time}</span>
                  {cap && <span className="operator-pill is-accent">{t(cap.name)}</span>}
                </div>
                <p>{task.prompt}</p>
              </div>
              <div className="operator-task-actions">
                <Switch aria-label={`${task.name}开关`} checked={task.enabled} disabled={!capAllowed(task.capabilityId)}
                  onChange={next => operator.setTasks(previous => previous.map(item => item.id === task.id ? { ...item, enabled: next } : item))} />
                <Button size="small" disabled={!canRun} onClick={() => operator.runTask(task)}>{t("运行演示")}</Button>
                <Button size="small" onClick={() => { setEditing({ ...task }); setError(""); }}>{t("编辑")}</Button>
                <Button size="small" type="text" onClick={() => operator.setTasks(previous => previous.filter(item => item.id !== task.id))}>{t("删除")}</Button>
              </div>
            </article>;
          })}
        </div> : <div className="operator-empty-card">
          <span className="operator-empty-icon"><AnimatedIcon name="schedule" /></span>
          <h3>{t("没有匹配的任务")}</h3>
          <p>{t("尝试更换搜索关键词，或清空搜索条件查看全部任务。")}</p>
          <Button size="small" onClick={() => setQuery("")}>{t("清空搜索")}</Button>
        </div>}
      </> : <div className="operator-empty-card operator-task-empty-card">
        <span className="operator-empty-icon"><AnimatedIcon name="schedule" /></span>
        <h3>{t("把重复待办安排好")}</h3>
        <p>{t("从晨间经营简报、门店交付排班或每周经营复盘开始，添加后可立即手动运行演示。")}</p>
        <div className="operator-card-actions">
          <Button type="primary" disabled={!operator.available.length} onClick={presets}>{t("添加示例任务")}</Button>
          <Button disabled={!operator.available.length} onClick={create}>{t("新建任务")}</Button>
        </div>
      </div>}
    </div>

    <Modal
      title={editing && operator.tasks.some(task => task.id === editing.id) ? t("编辑演示任务") : t("新建演示任务")}
      open={Boolean(editing)}
      onCancel={() => setEditing(null)}
      onOk={save}
      okText={t("保存演示任务")}
    >
      {editing && <form className="operator-task-form" onSubmit={event => { event.preventDefault(); save(); }}>
        <label className="operator-field">
          <span className="operator-field-label">{t("任务名称")}</span>
          <Input maxLength={40} placeholder={t("例如：晨间经营简报")} value={editing.name} onChange={event => setEditing({ ...editing, name: event.target.value })} />
        </label>
        <label className="operator-field">
          <span className="operator-field-label">{t("经营能力")}</span>
          <Select aria-label="经营能力" value={editing.capabilityId}
            options={operator.available.map(item => ({ label: item.name, value: item.id }))}
            onChange={capabilityId => setEditing({ ...editing, capabilityId })} />
        </label>
        <div className="operator-form-pair">
          <label className="operator-field">
            <span className="operator-field-label">{t("重复")}</span>
            <Select aria-label="重复频率" value={editing.frequency}
              options={Object.entries(frequencyLabels).map(([value, labelText]) => ({ value, label: labelText }))}
              onChange={frequency => setEditing({ ...editing, frequency: frequency as OperatorTask["frequency"] })} />
          </label>
          <label className="operator-field">
            <span className="operator-field-label">{t("时间")}</span>
            <Input type="time" aria-label="运行时间" value={editing.time} onChange={event => setEditing({ ...editing, time: event.target.value })} />
          </label>
        </div>
        <label className="operator-field">
          <span className="operator-field-label">{t("任务要求")}</span>
          <Input.TextArea rows={3} maxLength={1000} value={editing.prompt} onChange={event => setEditing({ ...editing, prompt: event.target.value })} />
        </label>
        {error && <p className="operator-form-error" role="alert">{error}</p>}
      </form>}
    </Modal>
  </section>;
}
