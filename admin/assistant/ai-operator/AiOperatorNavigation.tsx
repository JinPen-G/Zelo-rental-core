import { Button, Segmented } from "@rental-os/platform-admin/ui";
import { AnimatedIcon } from "@rental-os/platform-admin/source/components/ui/AnimatedIcon";
import { SidebarGroup, SidebarGroupLabel, SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "@rental-os/platform-admin/source/components/animate-sidebar/runtime/sidebar";
import { useOperator } from "./OperatorContext";
import { Highlight, HighlightItem } from "@animate-ui/react/primitives/effects/highlight";
import { useLocale } from "@rental-os/platform-admin/locale";

export function OperatorModeSwitch({ ai, onChange }: { ai: boolean; onChange: (ai: boolean) => void }) {
  const { t, locale } = useLocale();
  return <div className="operator-mode-switch">
    <div className="operator-mode-expanded"><Segmented block aria-label={t("工作模式")} value={ai ? "ai" : "admin"} options={[{ label: locale === "en-US" ? "Agent" : t("Agent工作台"), value: "ai" }, { label: locale === "en-US" ? "Admin" : t("管理控制台"), value: "admin" }]} onChange={value => onChange(value === "ai")} /></div>
    <div className="operator-mode-collapsed"><Button type="text" aria-label={t(ai ? "切换到管理控制台" : "切换到Agent工作台")} title={t(ai ? "管理控制台" : "Agent工作台")} icon={<AnimatedIcon name={ai ? "dashboard" : "ai"} />} onClick={() => onChange(!ai)} /></div>
  </div>;
}

export function AiOperatorNavigation({ query }: { query: string }) {
  const operator = useOperator();
  const matches = (text: string) => !query.trim() || text.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
  const selected = operator.view === "chat" ? operator.available.some(item => item.id === operator.active.capabilityId && matches(item.name)) ? operator.active.capabilityId : null : operator.view;
  const visibleCapabilities = operator.available.filter(item => matches(item.name));
  const historyThreads = operator.capabilityThreads.filter(thread => (thread.messages.length || thread.native || thread.hasOriginal) && matches(thread.title));
  const showHistory = Boolean(operator.capability.nativeScene || historyThreads.length > 0);
  return <Highlight mode="parent" controlledItems value={selected} enabled={selected !== null} hover={false} click={false} containerClassName="rental-sidebar-navigation operator-navigation" className="rental-sidebar-route-highlight">
    <SidebarGroup><SidebarMenu>
      <SidebarMenuItem><SidebarMenuButton className="operator-new-chat-btn" tooltip="新对话" onClick={() => operator.createConversation()} data-sound="press"><AnimatedIcon name="ai" /><span>新对话</span></SidebarMenuButton></SidebarMenuItem>
      {([['plugins', '插件', 'plugins'], ['automations', '自动化任务', 'schedule']] as const).filter(([, title]) => matches(title)).map(([view, title, icon]) => <SidebarMenuItem key={view}>
        <HighlightItem value={view} asChild><div className="rental-sidebar-route-target"><SidebarMenuButton tooltip={title} isActive={operator.view === view} aria-current={operator.view === view ? "page" : undefined} onClick={() => operator.setView(view)} data-sound="press"><AnimatedIcon name={icon} /><span>{title}</span></SidebarMenuButton></div></HighlightItem>
      </SidebarMenuItem>)}
    </SidebarMenu></SidebarGroup>
    {visibleCapabilities.length > 0 && <SidebarGroup><SidebarGroupLabel>经营能力</SidebarGroupLabel><SidebarMenu>
      {visibleCapabilities.map(item => <SidebarMenuItem key={item.id}>
        <HighlightItem value={item.id} asChild><div className="rental-sidebar-route-target"><SidebarMenuButton tooltip={item.name} isActive={operator.view === "chat" && operator.active.capabilityId === item.id} aria-current={operator.view === "chat" && operator.active.capabilityId === item.id ? "page" : undefined} onClick={() => operator.chooseCapability(item.id)} data-sound="press"><AnimatedIcon name={item.icon} /><span>{item.name}</span></SidebarMenuButton></div></HighlightItem>
      </SidebarMenuItem>)}
    </SidebarMenu></SidebarGroup>}
    {showHistory && <SidebarGroup className="operator-history"><SidebarGroupLabel>当前能力的对话</SidebarGroupLabel>
      {operator.capability.nativeScene && <div className="operator-history-actions">
        <button type="button" className="operator-history-action" data-active={operator.historyPage?.status === 'active' || undefined} onClick={() => void operator.history('active')} data-sound="press">
          <AnimatedIcon name="messages" /><span>最近对话</span>
        </button>
        <button type="button" className="operator-history-action" data-active={operator.historyPage?.status === 'archived' || undefined} onClick={() => void operator.history('archived')} data-sound="press">
          <AnimatedIcon name="folder" /><span>已归档</span>
        </button>
      </div>}
      <SidebarMenu>
        {historyThreads.length > 0 ? historyThreads.map(thread => <SidebarMenuItem key={thread.id}><SidebarMenuButton className="operator-history-item" data-thread-active={operator.view === 'chat' && thread.id === operator.activeId || undefined} tooltip={thread.title} onClick={() => operator.selectConversation(thread.id)} data-sound="press"><AnimatedIcon name="messages" /><span>{thread.group === '已归档' ? '已归档 · ' : ''}{thread.title}</span></SidebarMenuButton></SidebarMenuItem>)
          : operator.capability.nativeScene ? <p className="operator-history-hint">点击上方按需读取原对话记录</p> : null}
        {operator.capability.nativeScene && operator.historyPage?.next && <SidebarMenuItem><SidebarMenuButton className="operator-history-more" onClick={() => void operator.history(operator.historyPage!.status, operator.historyPage!.next!)}><AnimatedIcon name="refresh" /><span>加载更多{operator.historyPage.status === 'archived' ? '已归档对话' : '最近对话'}</span></SidebarMenuButton></SidebarMenuItem>}
      </SidebarMenu>
    </SidebarGroup>}
  </Highlight>;
}
