import type { createAiTaskCenterApi } from "@rental-os/ai-native-admin/source/api/aiTaskCenter";
type AiTaskCenterApi = ReturnType<typeof createAiTaskCenterApi>;
import type { AiConversationsApi } from "../api/aiConversations";
import type { RentalAssistantSession } from "../host";
import { useRentalAssistant } from "../host";
/** Native console host. Local branches never grant execution or business approval.
 * Capabilities with nativeScene use real server sessions; unintegrated capabilities
 * retain clearly labeled frontend-only demo playback per AI Native §21.7. */
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { fromMessages, visibleMessages, appendNode, updateNode, ROOT, type ChatConversation, type ChatRespond, type ChatModel, type AiChatMessage } from './archive/ai-chat/chat-state';
import type { AgentRunState } from './archive/agent-run/agent-run-state';

import { useLocation } from "../host";

import {
  OPERATOR_CAPABILITIES,
  OPERATOR_MODELS,
  exampleArtifact,
  demoAnswer,
  demoPause,
  demoResources,
  demoSteps,
  demoTool,
  confirmationDetails,
  type OperatorArtifact,
  type OperatorTask,
} from './capabilities';
import { NativeOperatorSession, nativeResultText as renderNativeResult, nativeAgentRun, type NativeFrame, type NativeScene } from './native-session';
import { useAiManagementLocale } from "@rental-os/ai-native-admin/source/ai-native/management-locale";
import type { LiveVisibleObservationSession, VisibleSourceReference } from "@rental-os/ai-native-admin/source/ai-native/visible-observation-session";
import { AI_QUOTE_GOAL_DRAFT_VERSION, validateAiQuoteGoalInputDraft } from '@rental-os/shared';

export { OPERATOR_CAPABILITIES, OPERATOR_MODELS, confirmationDetails, type OperatorArtifact, type OperatorTask };
export type OperatorView = 'chat' | 'plugins' | 'automations';
interface ThreadDetails {
  capabilityId: string;
  artifact?: OperatorArtifact;
  step: number;
  running: boolean;
  receipt?: string;
  run?: AgentRunState;
  runId?: string;
  runModel?: ChatModel;
  revisionRequest?: string;
  native?: NativeFrame;
  hasOriginal?: boolean;
}
export const NATIVE_GATEWAY_MODEL: ChatModel = { id: 'server-route', name: '服务端路由', note: '采用服务端当前受权路由' };
const id = () => crypto.randomUUID();
const isNativeCapability = (capabilityId: string) => Boolean(OPERATOR_CAPABILITIES.find(item => item.id === capabilityId)?.nativeScene);

function consoleOwner(auth: RentalAssistantSession, epoch: number) {
  return JSON.stringify([auth.tenant?.tenantId, auth.currentWorkspaceId, auth.user,
    auth.tenant?.categoryCode, auth.tenant?.capabilities, epoch]);
}

function buildInitialDemoSeeds(permitted: typeof OPERATOR_CAPABILITIES) {
  // 仅为尚未接入原生的演示能力准备轻量示例历史对话，不污染原生能力对话与定位账本。
  const demoTargets = permitted.filter(item => !item.nativeScene).slice(0, 3);
  const chats: ChatConversation[] = [];
  const details: Record<string, ThreadDetails> = {};
  for (const item of demoTargets) {
    const chatId = `demo-history-${item.id}`;
    chats.push(fromMessages(chatId, `${exampleArtifact(item).title}（示例）`, [
      { id: id(), role: 'user', content: item.prompt },
      {
        id: id(),
        role: 'assistant',
        content: demoAnswer(item),
        model: OPERATOR_MODELS[0],
        reasoning: '本地示例：整理资料、核对规则与生成结果；未读取真实业务数据。',
        thoughtFor: 1,
        tools: [demoTool(item, 1, 'done'), demoTool(item, 2, 'done')],
        sources: demoResources(item),
        status: 'done',
      },
    ], '示例对话'));
    details[chatId] = { capabilityId: item.id, running: false, step: 4, artifact: exampleArtifact(item) };
  }
  return { chats, details };
}

function useOperatorState() {
  const { APP_ROUTES, aiConversationsApi, aiTaskCenterApi, canAccessRoute, currentSessionEpoch, useAuthStore } = useRentalAssistant();

  const auth = useAuthStore(), location = useLocation();
  const language = useAiManagementLocale(), languageRef = useRef(language);
  languageRef.current = language;
  const nativeResultText = (frame: NativeFrame) => renderNativeResult(frame, (chinese, english) =>
    languageRef.current.locale === 'en-US' ? english : languageRef.current.t(chinese));
  const identity = JSON.stringify([auth.tenant?.tenantId, auth.currentWorkspaceId, auth.user?.id]);
  const owner = consoleOwner(auth, currentSessionEpoch());
  const permitted = OPERATOR_CAPABILITIES.filter(capability => {
    const route = Object.values(APP_ROUTES).find(entry => entry.path === capability.route);
    return route && canAccessRoute(route, auth.hasPermission, auth.hasCapability, auth.tenant?.categoryCode, !!auth.user?.isSaasAdmin, auth.hasTenantMembershipPermission);
  });
  const [disabled, setDisabled] = useState<string[]>([]), [notice, setNotice] = useState('');
  const available = permitted.filter(item => !disabled.includes(item.id));
  const first = permitted.find(item => item.id === 'booking') ?? permitted[0] ?? OPERATOR_CAPABILITIES.find(item => item.id === 'booking')!;

  const initialState = useMemo(() => {
    const firstChat = fromMessages(id(), '新对话', [], '今天');
    const seeds = buildInitialDemoSeeds(permitted);
    return {
      firstId: firstChat.id,
      chats: [firstChat, ...seeds.chats],
      details: { [firstChat.id]: { capabilityId: first.id, running: false, step: 0 }, ...seeds.details } as Record<string, ThreadDetails>,
    };
  }, []);

  const [chats, setChats] = useState<ChatConversation[]>(() => initialState.chats);
  const [activeId, setActiveId] = useState(() => initialState.firstId);
  const [details, setDetails] = useState<Record<string, ThreadDetails>>(() => initialState.details);
  const [view, setView] = useState<OperatorView>('chat');
  const [tasks, setTasks] = useState<OperatorTask[]>([]);
  const [queuedPrompt, setQueuedPrompt] = useState<{ id: string; text: string; chatId: string } | null>(null);
  const [orderId, setOrderId] = useState('');
  const [openingSections, setOpeningSections] = useState<string[]>([]);
  const [historyPage, setHistoryPage] = useState<{ scene: NativeScene; status: 'active' | 'archived'; next: string | null } | null>(null);
  const historyRequest = useRef(0);
  const [orderQuestion, setOrderQuestion] = useState<'' | 'status' | 'fees' | 'payments' | 'next_steps'>('');
  const request = useRef<AbortController | null>(null), generation = useRef(0), alive = useRef(true), objectUrls = useRef<string[]>([]);
  const demoFailures = useRef(new Set<string>());
  const replies = useRef(new Map<string, string>()), startingReply = useRef(new Map<string, string>());
  const lastConversation = useRef(new Map<string, string>([[first.id, initialState.firstId]]));
  const threads = chats.map(chat => ({ ...chat, messages: visibleMessages(chat), ...(details[chat.id] ?? { capabilityId: first.id, running: false, step: 0 }) }));
  const refs = useRef({ threads, activeId, owner, view, pathname: location.pathname });
  refs.current = { threads, activeId, owner, view, pathname: location.pathname };
  const active = threads.find(thread => thread.id === activeId) ?? threads[0];
  const capability = OPERATOR_CAPABILITIES.find(item => item.id === active.capabilityId) ?? first;
  const scene = capability.nativeScene;
  const enabled = available.some(item => item.id === capability.id);
  const entryAllowed = canAccessRoute(APP_ROUTES.aiOperator);
  const capabilityAllowed = permitted.some(item => item.id === capability.id);

  const patchDetail = (threadId: string, update: (thread: ThreadDetails) => ThreadDetails) => {
    setDetails(previous => ({ ...previous, [threadId]: update(previous[threadId] ?? { capabilityId: capability.id, running: false, step: 0 }) }));
  };

  const current = () => {
    const now = useAuthStore.getState();
    const selected = refs.current.threads.find(thread => thread.id === refs.current.activeId);
    const selectedPath = OPERATOR_CAPABILITIES.find(item => item.id === selected?.capabilityId)?.route;
    const selectedRoute = Object.values(APP_ROUTES).find(route => route.path === selectedPath);
    return alive.current && !document.hidden && refs.current.view === 'chat' && refs.current.pathname === APP_ROUTES.aiOperator.path
      && !!now.token && now.sessionVerified && !!now.user && !now.user.isSaasAdmin && !!now.tenant?.tenantId && !!now.currentWorkspaceId
      && canAccessRoute(APP_ROUTES.aiOperator) && !!selectedRoute && canAccessRoute(selectedRoute)
      && owner === consoleOwner(now, currentSessionEpoch());
  };
  const native = useMemo(() => {
    let storage: Storage | undefined; try { storage = window.sessionStorage; } catch { /* missing locator storage fails closed */ }
    return new NativeOperatorSession({ api: aiConversationsApi, tasks: aiTaskCenterApi, storage, identity, current, changed: (chatId, frame) => {
      if (frame.turn && startingReply.current.has(chatId)) {
        replies.current.set(`${chatId}:${frame.turn.admissionKey}`, startingReply.current.get(chatId)!);
        startingReply.current.delete(chatId);
      }
      if (current()) setDetails(previous => ({ ...previous, [chatId]: { ...previous[chatId], hasOriginal: true, native: frame, runId: frame.turn?.task?.runId, ...(frame.snapshot ? { run: nativeAgentRun(frame.snapshot) } : {}) } }));
    } });
  }, [owner]);

  function cancel() { generation.current++; request.current?.abort(); request.current = null; }

  function withdraw(message: string) {
    const hadRequest = Boolean(request.current);
    const nativeThreads = refs.current.threads.filter(thread => isNativeCapability(thread.capabilityId));
    const hadNativeMaterial = hadRequest || nativeThreads.some(thread => Boolean(thread.native || thread.hasOriginal || thread.messages.length > 0));
    cancel(); native.retract(); setOrderId(''); setOrderQuestion(''); setOpeningSections([]);
    // 仅在确实存在已读/在途原生会话内容时提示重读，避免空对话切换标签页后底部出现冗余告警。
    setNotice(hadNativeMaterial ? message : '');
    setChats(previous => previous.map(chat => {
      const capId = refs.current.threads.find(t => t.id === chat.id)?.capabilityId ?? first.id;
      return isNativeCapability(capId) ? fromMessages(chat.id, chat.title, [], chat.group) : chat;
    }));
    setDetails(previous => Object.fromEntries(Object.entries(previous).map(([key, value]) => [
      key,
      isNativeCapability(value.capabilityId)
        ? { capabilityId: value.capabilityId, hasOriginal: value.hasOriginal || !!value.native, step: 0, running: false }
        : { ...value, running: false },
    ])));
  }

  useEffect(() => {
    alive.current = true;
    const hide = () => { if (document.hidden) withdraw('页面已隐藏，返回后请读取原对话。'); };
    document.addEventListener('visibilitychange', hide);
    return () => { alive.current = false; cancel(); native.retract(); objectUrls.current.forEach(url => URL.revokeObjectURL(url)); document.removeEventListener('visibilitychange', hide); };
  }, [native]);
  const wasVisible = useRef(location.pathname === APP_ROUTES.aiOperator.path && view === 'chat');
  useEffect(() => {
    const visible = location.pathname === APP_ROUTES.aiOperator.path && view === 'chat';
    if (wasVisible.current && !visible) withdraw('返回聊天后，请读取原对话。');
    wasVisible.current = visible;
  }, [location.pathname, view, native]);
  useEffect(() => {
    if (!entryAllowed || !capabilityAllowed) withdraw('当前权限或来源已变化，请重新核对原请求。');
  }, [entryAllowed, capabilityAllowed, native]);

  function createConversation(capabilityId = capability.id) {
    if (!available.some(item => item.id === capabilityId)) return activeId;
    cancel(); const chatId = id(); setChats(previous => [fromMessages(chatId, '新对话', [], '今天'), ...previous]);
    setDetails(previous => ({ ...previous, [chatId]: { capabilityId, step: 0, running: false } }));
    lastConversation.current.set(capabilityId, chatId); setActiveId(chatId); setView('chat'); setOrderId(''); setOrderQuestion(''); setOpeningSections([]); setNotice(''); return chatId;
  }

  async function readOriginal(chatId = activeId) {
    if (!current()) return; cancel(); const abort = new AbortController(); request.current = abort;
    try { const target = refs.current.threads.find(thread => thread.id === chatId), original = target?.native;
      const frame = original?.historical ? await native.open(chatId, original.conversationId, original.scene, abort.signal) : await native.read(chatId, abort.signal);
      if (!current() || abort.signal.aborted) return;
      setChats(previous => previous.map(chat => { if (chat.id !== chatId) return chat;
        const key = `${chatId}:${frame.turn?.admissionKey ?? 'unobserved'}`;
        const nodeId = replies.current.get(key) ?? `original:${key}`;
        replies.current.set(key, nodeId);
        return chat.nodes.some(node => node.id === nodeId) ? updateNode(chat, nodeId, { content: nativeResultText(frame), error: undefined, status: 'done' })
          : appendNode(chat, { id: nodeId, parent: visibleMessages(chat).at(-1)?.id ?? ROOT, role: 'assistant', content: nativeResultText(frame), status: 'done' }); })); setNotice('');
    } catch { if (current() && !abort.signal.aborted) {
      setDetails(previous => ({ ...previous, [chatId]: { ...previous[chatId], native: undefined, run: undefined, hasOriginal: true } }));
      setChats(previous => previous.map(chat => chat.id === chatId ? { ...chat, nodes: chat.nodes.map(node => node.role === 'assistant' ? { ...node, content: '', sources: [], tools: [], error: '原结果当前不可读取。', status: 'error' as const } : node) } : chat));
      setNotice('原结果当前不可读取，请保留原操作，稍后再次核对。'); } }
    finally { if (request.current === abort) request.current = null; }
  }

  function selectConversation(chatId: string) {
    const target = refs.current.threads.find(thread => thread.id === chatId); if (!target || !available.some(item => item.id === target.capabilityId)) return;
    cancel(); setActiveId(chatId); setView('chat'); setOrderId(''); setOrderQuestion(''); setOpeningSections([]); setNotice(''); lastConversation.current.set(target.capabilityId, chatId);
    if (isNativeCapability(target.capabilityId) && (target.native || target.hasOriginal)) void readOriginal(chatId);
  }

  function chooseCapability(capabilityId: string) {
    if (!available.some(item => item.id === capabilityId)) return;
    const remembered = lastConversation.current.get(capabilityId);
    const previous = refs.current.threads.find(thread => thread.id === remembered && thread.capabilityId === capabilityId);
    if (previous) selectConversation(previous.id); else createConversation(capabilityId);
  }

  async function history(status: 'active' | 'archived' = 'active', beforeId?: string) {
    if (!scene || !current()) return;
    const abort = new AbortController(), selection = generation.current, chatId = activeId, attempt = ++historyRequest.current;
    const selected = () => current() && selection === generation.current && refs.current.activeId === chatId && attempt === historyRequest.current;
    try { const rows = await native.history(scene, abort.signal, status, beforeId); if (!selected()) return;
      setHistoryPage({ scene, status, next: rows.nextBeforeId });
      const originals = native.locatorsSnapshot().filter(row => row.scene === scene);
      const serverItems = rows.items.filter(row => !originals.some(original => original.conversationId === row.conversationId));
      setChats(previous => [...previous, ...originals.filter(row => !previous.some(chat => chat.id === row.chatId)).map(row => fromMessages(row.chatId, '原操作待核对', [], '原操作'))]);
      setDetails(previous => ({ ...previous, ...Object.fromEntries(originals.filter(row => !previous[row.chatId]).map(row => [row.chatId, { capabilityId: capability.id, hasOriginal: true, running: false, step: 0 }])) }));
      setChats(previous => [...previous, ...serverItems.filter(row => !previous.some(chat => chat.id === row.conversationId)).map(row => fromMessages(row.conversationId, `${capability.name} · ${new Date(row.createdAt).toLocaleString()}`, [], status === 'archived' ? '已归档' : '原对话'))]);
      setDetails(previous => ({ ...previous, ...Object.fromEntries(serverItems.filter(row => !previous[row.conversationId]).map(row => [row.conversationId, { capabilityId: capability.id, running: false, step: 0,
        native: { conversationId: row.conversationId, scene, turn: null, result: null, historical: true, phase: 'result' } }])) }));
    } catch { if (selected()) setNotice('原对话当前不可读取。'); }
  }

  async function openNative(conversationId: string, capabilityCode: NativeScene) {
    if (!current()) return; const item = permitted.find(entry => entry.nativeScene === capabilityCode); if (!item) return;
    cancel(); const abort = new AbortController(); request.current = abort;
    try {
      const existing = refs.current.threads.find(thread => thread.id === conversationId || thread.native?.conversationId === conversationId);
      const chatId = existing?.id ?? native.locatorsSnapshot().find(row => row.conversationId === conversationId)?.chatId ?? conversationId;
      const frame = await native.open(chatId, conversationId, capabilityCode, abort.signal); if (!current() || abort.signal.aborted) return;
      const key = `${chatId}:${frame.turn?.admissionKey ?? 'unobserved'}`, nodeId = replies.current.get(key) ?? `original:${key}`;
      replies.current.set(key, nodeId);
      setChats(previous => {
        const chat = previous.find(value => value.id === chatId) ?? fromMessages(chatId, item.name, [], '原对话');
        const updated = chat.nodes.some(node => node.id === nodeId)
          ? updateNode(chat, nodeId, { content: nativeResultText(frame), error: undefined, status: 'done' })
          : appendNode(chat, { id: nodeId, parent: visibleMessages(chat).at(-1)?.id ?? ROOT, role: 'assistant', content: nativeResultText(frame), status: 'done' });
        return previous.some(value => value.id === chatId) ? previous.map(value => value.id === chatId ? updated : value) : [updated, ...previous];
      });
      setDetails(previous => ({ ...previous, [chatId]: { ...previous[chatId], capabilityId: item.id, native: frame, hasOriginal: true, running: false, step: 0 } }));
      lastConversation.current.set(item.id, chatId); setActiveId(chatId); setView('chat'); setNotice('');
    } catch { if (current() && !abort.signal.aborted) setNotice('原对话不可读取，未启动任务。'); }
    finally { if (request.current === abort) request.current = null; }
  }

  const canSend = (text: string) => {
    if (!current() || !enabled) return false;
    if (!scene) return !!text.trim();
    if (scene === 'quote_clarification' && !validateAiQuoteGoalInputDraft({ kind: 'quote_goal',
      draftVersion: AI_QUOTE_GOAL_DRAFT_VERSION, goalText: text })) {
      setNotice('请填写不超过4096字的租赁需求，消息仍保留在输入框。'); return false;
    }
    try {
      const readyForNext = active.native?.readyForNext && native.frame(activeId)?.readyForNext;
      if (!readyForNext && (active.native || active.hasOriginal || native.hasOriginal(activeId)) || native.locatorsSnapshot().some(row => row.pending)) {
        setNotice('当前轮次已受理或原结果待核对。新输入仍保留在输入框，请先核对原结果，并在工作区补充条件或确认。'); return false;
      }
    } catch { setNotice('原操作定位不可读取，消息仍保留在输入框。'); return false; }
    if (scene === 'order_explanation' && !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,190}$/u.test(orderId.trim())) { setNotice('请先在工作区填写真实订单编号。消息仍保留在输入框。'); return false; }
    if (scene === 'order_explanation' && !orderQuestion) { setNotice('请先在工作区明确选择本次订单问题。消息仍保留在输入框。'); return false; }
    if (scene === 'opening_diagnosis' && !openingSections.length) { setNotice('请先在工作区选择要检查的分区。消息仍保留在输入框。'); return false; }
    return !!text.trim();
  };

  const respond = async function* (messages: Parameters<ChatRespond>[0], { signal, model, chatId }: Parameters<ChatRespond>[1],
    visible?: LiveVisibleObservationSession | null) {
    const targetId = chatId ?? activeId, target = refs.current.threads.find(thread => thread.id === targetId);
    if (!enabled || !current() || target?.capabilityId !== capability.id || targetId !== refs.current.activeId) throw Error('AI_SCOPE_CHANGED');

    // 未接入后端的经营能力：完整保留本地前端演示流程，不发出真实请求、不写入真实业务或定位账本。
    if (!scene) {
      cancel();
      const token = generation.current, abort = new AbortController();
      request.current = abort;
      const stop = () => abort.abort();
      signal.addEventListener('abort', stop, { once: true });
      if (signal.aborted) abort.abort();
      const selected = capability;
      const spec = demoSteps(selected), started = performance.now(), runId = id();
      const stillLive = () => alive.current && token === generation.current && !abort.signal.aborted && current();
      const publish = (index: number, complete = false) => {
        if (!stillLive()) return;
        const steps = spec.slice(0, index + 1).map((step, i) => ({
          ...step,
          status: i < index || complete ? 'done' as const : 'running' as const,
          durationMs: i < index || complete ? 850 : undefined,
          ...(step.progress ? { progress: { ...step.progress, value: complete || i < index ? step.progress.total : 1 } } : {}),
        }));
        patchDetail(targetId, previous => ({
          ...previous,
          step: index,
          running: !complete,
          runModel: model,
          run: { status: complete ? 'done' : 'working', elapsedMs: performance.now() - started, steps },
        }));
      };
      const prompt = messages.filter(message => message.role === 'user').at(-1)?.content ?? selected.name;
      setChats(previous => previous.map(chat => chat.id === targetId && chat.title === '新对话' ? { ...chat, title: prompt.slice(0, 26) || '附件演示' } : chat));
      patchDetail(targetId, previous => ({ ...previous, running: true, artifact: undefined, receipt: undefined, revisionRequest: undefined, runId }));
      try {
        publish(0);
        yield { type: 'reasoning' as const, delta: `本地执行摘要：确定${selected.name}的资料范围，读取示例记录，核对关联规则，再整理可核对的结果。` };
        await demoPause(550, abort.signal);
        yield { type: 'reasoning-end' as const, seconds: 1 };
        for (const index of [1, 2, 3]) {
          publish(index);
          if (index < 3) yield { type: 'tool' as const, tool: demoTool(selected, index, 'running') };
          await demoPause(750, abort.signal);
          const failureKey = `${targetId}:${prompt}`;
          if (index === 1 && /\[error\]|模拟失败/.test(prompt) && !demoFailures.current.has(failureKey)) {
            demoFailures.current.add(failureKey);
            yield { type: 'tool' as const, tool: { ...demoTool(selected, index, 'error'), summary: '模拟读取失败', output: '本地演示：点击重试可重新运行，没有请求真实服务。' } };
            throw new Error('示例读取失败。可点击重试，继续体验本地流程。');
          }
          if (index < 3) yield { type: 'tool' as const, tool: demoTool(selected, index, 'done') };
        }
        yield { type: 'sources' as const, sources: demoResources(selected) };
        for (const chunk of demoAnswer(selected).match(/.{1,16}/gs) ?? []) {
          await demoPause(24, abort.signal);
          yield { type: 'text' as const, delta: chunk };
        }
        if (stillLive()) {
          publish(3, true);
          patchDetail(targetId, previous => ({ ...previous, artifact: exampleArtifact(selected) }));
        }
      } finally {
        signal.removeEventListener('abort', stop);
        if (request.current === abort) request.current = null;
        if (alive.current) {
          patchDetail(targetId, previous => previous.runId === runId && previous.running
            ? { ...previous, running: false, run: previous.run ? { ...previous.run, status: 'stopped', steps: previous.run.steps.map(step => step.status === 'running' ? { ...step, status: 'rejected', doneVerb: '已停止' } : step) } : undefined }
            : previous);
        }
      }
      return;
    }

    const latest = messages.filter(message => message.role === 'user').at(-1); if (latest?.attachments?.length) throw Error('此入口尚未开放附件上传，请使用原识别入口。');
    const abort = new AbortController(); request.current = abort; const cancelRead = () => abort.abort(); signal.addEventListener('abort', cancelRead, { once: true }); if (signal.aborted) abort.abort();
    setDetails(previous => ({ ...previous, [targetId]: { ...previous[targetId], running: true } }));
    try { const original = target?.native;
      // A composer message always means new input. Original reads have their
      // own action and may never masquerade as the answer to this message.
      const readyForNext = original?.readyForNext && native.frame(targetId)?.readyForNext;
      if (!readyForNext && (original || target?.hasOriginal || native.hasOriginal(targetId))) throw Error('新输入未发送，请读取原结果。');
      const frame = await native.send({ chatId: targetId, scene, text: latest?.content ?? '', orderId: orderId.trim(), question: orderQuestion || undefined, sections: openingSections }, abort.signal, visible);
      if (!current() || abort.signal.aborted) throw Error('AI_SCOPE_CHANGED');
      setChats(previous => previous.map(chat => chat.id === targetId && chat.title === '新对话' ? { ...chat, title: latest?.content.slice(0, 26) ?? capability.name } : chat));
      yield { type: 'text' as const, delta: nativeResultText(frame) };
    } finally { signal.removeEventListener('abort', cancelRead); if (request.current === abort) request.current = null;
      if (alive.current) setDetails(previous => ({ ...previous, [targetId]: { ...previous[targetId], running: false } })); }
  };

  const visibleReference = (message: AiChatMessage): VisibleSourceReference | null => {
    if (!scene || !current() || refs.current.activeId !== activeId || message.role !== 'assistant') return null;
    const frame = native.frame(activeId), result = frame?.result;
    if (!frame?.turn || result?.status !== 'observed' || result.result.status !== 'available'
      || replies.current.get(`${activeId}:${frame.turn.admissionKey}`) !== message.id
      || message.content !== nativeResultText(frame)) return null;
    return { taskId: result.result.taskId, runId: result.result.runId,
      source: { kind: 'model_result', resultId: result.result.resultId } };
  };

  const resultChanged = (value: Awaited<ReturnType<AiConversationsApi["currentResult"]>> | null) => {
    if (!scene || !current() || refs.current.activeId !== activeId) return;
    if (!value) { withdraw('原结果当前不可读取，请重新核对原请求。'); return; }
    const frame = native.frame(activeId), previous = frame?.result;
    if (!frame || value.conversationId !== frame.conversationId || value.admissionKey !== frame.turn?.admissionKey) return;
    if (value.status === previous?.status && (value.status !== 'observed' || previous.status === 'observed'
      && value.result.status === previous.result.status && value.result.runId === previous.result.runId
      && value.result.resultId === previous.result.resultId && value.result.text?.value === previous.result.text?.value)) return;
    void readOriginal(activeId);
  };

  function runTask(task: OperatorTask) {
    if (!available.some(item => item.id === task.capabilityId)) return;
    const chatId = createConversation(task.capabilityId);
    setQueuedPrompt({ id: id(), text: task.prompt, chatId });
  }

  function confirmConversation(threadId: string, expectedRunId?: string) {
    const target = refs.current.threads.find(thread => thread.id === threadId);
    if (!target || isNativeCapability(target.capabilityId) || !target.artifact || target.running || target.receipt || target.revisionRequest
      || (expectedRunId && target.runId !== expectedRunId)
      || !available.some(item => item.id === target.capabilityId && item.action)) return false;
    patchDetail(threadId, thread => ({ ...thread, receipt: `演示回执 · ${new Date().toLocaleTimeString('zh-CN', { hour12: false })} · 已确认此示例，未提交真实业务。` }));
    return true;
  }

  function requestConversationChanges(threadId: string, expectedRunId: string | undefined, note: string) {
    const target = refs.current.threads.find(thread => thread.id === threadId), text = note.trim();
    if (!target || isNativeCapability(target.capabilityId) || !text || text.length > 1000 || !target.artifact || target.running || target.receipt
      || target.revisionRequest || (expectedRunId && target.runId !== expectedRunId)
      || !available.some(item => item.id === target.capabilityId && item.action)) return false;
    setChats(previous => previous.map(chat => chat.id === threadId ? appendNode(chat, {
      id: id(), role: 'user', content: `请补充：${text}`, parent: visibleMessages(chat).at(-1)?.id ?? ROOT,
    }) : chat));
    patchDetail(threadId, thread => ({ ...thread, revisionRequest: text }));
    return true;
  }

  function confirm() { return confirmConversation(activeId, active.runId); }

  return {
    permitted, available, disabled,
    togglePlugin: (capabilityId: string, next: boolean) => {
      if (!next && capability.id === capabilityId) cancel();
      setDisabled(previous => next ? previous.filter(item => item !== capabilityId) : [...new Set([...previous, capabilityId])]);
    },
    chats, setChats, objectUrls, activeId, queuedPrompt, setQueuedPrompt, respond, visibleReference, resultChanged,
    retract: () => withdraw('当前权限或来源已变化，请重新核对原请求。'),
    canSend, history, historyPage: historyPage?.scene === scene ? historyPage : null,
    openNative, readOriginal, identity, current, notice,
    orderId, setOrderId, orderQuestion, setOrderQuestion, openingSections, setOpeningSections, native,
    registerReply: (chatId: string, nodeId: string) => { startingReply.current.set(chatId, nodeId); },
    retryOriginal: (nodeId: string) => {
      const key = `${activeId}:${active.native?.turn?.admissionKey ?? 'unobserved'}`;
      if (replies.current.get(key) === nodeId || startingReply.current.get(activeId) === nodeId) void readOriginal();
      else setNotice('此回复属于历史分支；请从最近对话核对原记录，不会重新派发。');
    },
    capabilityThreads: threads.filter(thread => thread.capabilityId === capability.id),
    threads, active, capability, enabled, view,
    setView: (next: OperatorView) => { if (next !== view) cancel(); setView(next); },
    createConversation, selectConversation, openConversation: selectConversation, chooseCapability, cancel,
    confirm, confirmConversation, requestConversationChanges, tasks, setTasks, runTask,
  };
}
type OperatorState = ReturnType<typeof useOperatorState>;
const OperatorContext = createContext<OperatorState | null>(null);
function ScopedOperatorProvider({ children }: { children: ReactNode }) { const state = useOperatorState(); return <OperatorContext.Provider value={state}>{children}</OperatorContext.Provider>; }
export function OperatorProvider({ children }: { children: ReactNode }) {
  const { currentSessionEpoch, useAuthStore } = useRentalAssistant();
  const auth = useAuthStore();
  return <ScopedOperatorProvider key={consoleOwner(auth, currentSessionEpoch())}>{children}</ScopedOperatorProvider>;
}
export function useOperator() { const value = useContext(OperatorContext); if (!value) throw Error('OperatorProvider required'); return value; }
