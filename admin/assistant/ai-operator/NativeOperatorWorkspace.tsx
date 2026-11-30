import type { AiConversationsApi } from "../api/aiConversations";
import { useRentalAssistant } from "../host";
/** Original human controls in the console's existing work area. Sending a chat
 * never adopts candidates, approves an order or substitutes model text for Core.
 * Unintegrated capabilities render clearly labeled local demo previews only. */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { useNavigate } from "../host";
import { Button, Input, Modal, Select } from "@rental-os/platform-admin/ui";
import { ContentTransition } from "@rental-os/platform-admin/source/components/workspace/ContentTransition";
import { ConversationResult } from '../ai-native/ConversationResult';
import { ConversationQuoteConfirmation } from '../ai-native/ConversationQuoteConfirmation';
import { ConversationQuoteSelection } from '../ai-native/ConversationQuoteSelection';
import type { QuoteAnswerReference, ConfirmedQuoteSource } from '../ai-native/conversation-quote-confirmation-session';
import { ConversationOrderHandoff } from '../ai-native/ConversationOrderHandoff';
import { ConversationClosure } from '../ai-native/ConversationClosure';
import { TaskCancellation } from "@rental-os/ai-native-admin/source/ai-native/TaskCancellation";
import { useAiManagementLocale } from "@rental-os/ai-native-admin/source/ai-native/management-locale";
import { ConversationAdmissionSession } from '../ai-native/conversation-admission-session';
import { AgentRun } from './archive/agent-run/AgentRun';
import { nativeAgentRun, type NativeFrame } from './native-session';
import { useOperator, type OperatorArtifact } from './OperatorContext';

function buildConfirmationDetails(artifact: OperatorArtifact): { description: string; facts: { label: string; value: string }[] } {
  if (artifact.kind === 'quote') {
    return {
      description: '确认后将按当前预约资料继续处理，租金与可退押金分开核算。',
      facts: [
        { label: '示例客户', value: '示例客户A' },
        { label: '租期与资源', value: '周六至周日 · 摄影套装 × 2' },
        { label: '示例租金', value: '¥1,200' },
        { label: '可退押金', value: '¥2,000（合计 ¥3,200）' },
      ],
    };
  }
  const primary = artifact.rows[0] ?? [];
  return {
    description: artifact.summary,
    facts: [
      { label: '确认范围', value: `${artifact.title}（${artifact.rows.length} 项）` },
      { label: '首要事项', value: primary[0] ?? '待核对' },
      { label: '负责人', value: primary[1] ?? '按门店配置' },
      { label: '计划时间', value: primary[2] ?? '按排班执行' },
    ],
  };
}

export function NativeOperatorWorkspace({ visible }: { visible: boolean }) {
  const operator = useOperator(), navigate = useNavigate(), frame = operator.active.native;
  const { locale, t } = useAiManagementLocale();
  const label = (chinese: string, english: string) => locale === 'en-US' ? english : t(chinese);
  const [answer, setAnswer] = useState<QuoteAnswerReference | null>(null), [quote, setQuote] = useState<ConfirmedQuoteSource | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false), [demoNotice, setDemoNotice] = useState('');
  const binding = JSON.stringify([operator.activeId, frame?.conversationId, frame?.turn?.turnId]);
  const lifetime = useMemo(() => ({ mounted: false }), [binding, visible]);
  useLayoutEffect(() => { lifetime.mounted = true; return () => { lifetime.mounted = false; }; }, [lifetime]);
  useEffect(() => { setAnswer(null); setQuote(null); setConfirmOpen(false); setDemoNotice(''); }, [binding, visible]);
  const live = useRef({ binding, activeId: operator.activeId, visible });
  live.current = { binding, activeId: operator.activeId, visible };
  const current = () => lifetime.mounted && live.current.visible && live.current.binding === binding && live.current.activeId === operator.activeId && operator.current() && !!frame;
  const deny = () => { setAnswer(null); setQuote(null); operator.retract(); };

  const isNative = Boolean(operator.capability?.nativeScene);
  const orderReady = Boolean(operator.orderId?.trim() && operator.orderQuestion);
  const openingCount = operator.openingSections?.length ?? 0;
  const capabilityName = operator.capability?.name ? label(operator.capability.name, operator.capability.name) : '';
  const capabilityDesc = operator.capability?.description ? label(operator.capability.description, operator.capability.description) : '';

  // 未接入后端能力的本地演示工作区分支（显式标注示例身份，零真实请求与业务写入）
  if (!isNative) {
    const thread = operator.active;
    const artifact = thread?.artifact;
    const confirmation = artifact ? buildConfirmationDetails(artifact) : null;
    const printable = artifact
      ? [
        artifact.title,
        artifact.summary,
        ...(artifact.metrics ?? []).map(item => `${item.label}：${item.value}`),
        artifact.columns.join(' | '),
        ...artifact.rows.map(row => row.join(' | ')),
        artifact.note,
      ].join('\n\n')
      : '';
    const copyDemo = async () => {
      try {
        await navigator.clipboard.writeText(printable);
        setDemoNotice(label('已复制示例结果', 'Demo result copied'));
      } catch {
        setDemoNotice(label('浏览器未允许复制，请使用下载', 'Clipboard blocked; please download instead'));
      }
    };
    const downloadDemo = () => {
      if (!artifact) return;
      const url = URL.createObjectURL(new Blob([printable], { type: 'text/plain;charset=utf-8' }));
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `${artifact.title}-示例.txt`;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setDemoNotice(label('已下载示例结果', 'Demo result downloaded'));
    };
    const triggerDemo = () => {
      if (!operator.capability?.prompt || !operator.setQueuedPrompt) return;
      operator.setQueuedPrompt({ id: `${Date.now()}`, text: operator.capability.prompt, chatId: operator.activeId });
    };
    const transitionKey = `${operator.activeId}:${artifact ? 'demo-artifact' : thread?.run ? 'demo-run' : 'demo-empty'}`;

    return <>
      <ContentTransition value={transitionKey} className="operator-work-body">
        <div className="operator-work-stack">
          {artifact ? <DemoArtifactView artifact={artifact} /> : thread?.run ? (
            <div className="operator-work-card operator-run-card">
              <div className="operator-run-host">
                <AgentRun
                  key={thread.runId}
                  task={`${capabilityName} · ${label('执行过程', 'Execution steps')}`}
                  model={{ name: thread.runModel?.name ?? label('日常助手', 'Assistant'), mark: <></> }}
                  run={thread.run}
                  autoPlay={false}
                  activityOnly
                />
              </div>
            </div>
          ) : (
            <div className="operator-work-empty-stage">
              <div className="operator-empty-mark" aria-hidden="true">
                <span className="operator-empty-mark-dot" />
              </div>
              <h2>{label('结果会出现在这里', 'Results appear here')}</h2>
              <p className="operator-empty-lead">
                {capabilityDesc || label('运行时展示资料与工具步骤，完成后在此核对结构化成果。', 'Live execution steps and structured outputs appear here once you send a request.')}
              </p>
              <div className="operator-empty-actions">
                <Button type="primary" size="small" disabled={!operator.enabled} onClick={triggerDemo}>
                  {label('运行示例演示', 'Run demo')}
                </Button>
                {operator.capability?.route && (
                  <Button size="small" onClick={() => navigate(operator.capability.route)}>
                    {label('打开业务页', 'Open page')}
                  </Button>
                )}
              </div>
              <p className="operator-empty-footnote">
                {label('前端演示 · 未连接真实模型与业务数据', 'Frontend demo · Not connected to live models or business data')}
              </p>
            </div>
          )}
        </div>
      </ContentTransition>

      <footer className="operator-work-footer" data-empty={!artifact || undefined}>
        {artifact && <div className="operator-demo-footer-inner">
          <div className="operator-demo-footer-actions">
            <div className="operator-demo-footer-left">
              <Button size="small" onClick={() => void copyDemo()}>{label('复制', 'Copy')}</Button>
              <Button size="small" onClick={downloadDemo}>{label('下载', 'Download')}</Button>
              {operator.capability?.route && (
                <Button size="small" type="text" onClick={() => navigate(operator.capability.route)}>
                  {label('前往业务页', 'Open page')}
                </Button>
              )}
            </div>
            {operator.capability?.action && (
              <Button
                type="primary"
                size="small"
                disabled={Boolean(thread.receipt || thread.revisionRequest) || !operator.enabled}
                onClick={() => setConfirmOpen(true)}
              >
                {thread.receipt ? label('已确认此示例', 'Demo confirmed') : operator.capability.action}
              </Button>
            )}
          </div>
          <p className="operator-caption" role="status">
            {thread.receipt || (thread.revisionRequest ? `待补充：${thread.revisionRequest}` : '') || demoNotice || artifact.note}
          </p>
        </div>}
      </footer>

      {Modal && confirmation && (
        <Modal
          open={confirmOpen}
          className="operator-confirmation"
          title={<span className="operator-confirmation-title">{label('确认后继续执行', 'Confirm before continuing')}</span>}
          width={520}
          closable={false}
          footer={null}
          onCancel={() => setConfirmOpen(false)}
        >
          <div className="operator-confirmation-content">
            <p className="operator-confirmation-description">{confirmation.description}</p>
            <dl className="operator-confirmation-facts">
              {confirmation.facts.map(fact => (
                <div key={fact.label}>
                  <dt>{fact.label}</dt>
                  <dd>{fact.value}</dd>
                </div>
              ))}
            </dl>
            <div className="operator-confirmation-actions">
              <Button autoFocus onClick={() => setConfirmOpen(false)}>{label('返回核对', 'Back to review')}</Button>
              <Button
                type="primary"
                disabled={!operator.enabled || Boolean(thread.receipt || thread.revisionRequest) || thread.running}
                onClick={() => { operator.confirm(); setConfirmOpen(false); }}
              >
                {operator.capability?.action ?? label('确认此结果', 'Confirm result')}
              </Button>
            </div>
            <p className="operator-confirmation-note">{label('本地演示：确认仅生成示例回执，不会写入真实业务数据。', 'Local demo: confirmation creates a sample receipt only.')}</p>
          </div>
        </Modal>
      )}
    </>;
  }

  return <>
    <ContentTransition value={`${binding}:${frame?.phase ?? 'input'}`} className="operator-work-body">
      <div className="operator-work-stack">
        {(frame?.contextTurns ?? 0) >= 7 && <section className="operator-work-card is-warning" aria-label={label('对话轮次提醒', 'Turn limit notice')}>
          <div className="operator-work-card-head">
            <h3>{label((frame!.contextTurns! > 8) ? '已达到本对话的历史上限' : '即将达到上下文轮次上限', (frame!.contextTurns! > 8) ? 'Conversation history limit reached' : 'Approaching context turn limit')}</h3>
            <span className="operator-pill is-warning">{frame!.contextTurns} / 8</span>
          </div>
          <p className="operator-card-desc" role="status">{(frame!.contextTurns! > 8)
            ? label('已达到本对话的历史上限。可继续查看原结果，或新开对话处理下一个目标。', 'This conversation reached its history limit. Review the original result or start a new goal.')
            : label('单轮最多参考 8 个前序轮次。建议缩小本次目标，或新开对话。', 'Each request can use up to 8 previous turns. Narrow the goal or start a new conversation.')}</p>
          <div className="operator-card-actions">
            <Button size="small" onClick={() => operator.createConversation()}>{label('开始独立新目标', 'Start a new goal')}</Button>
          </div>
        </section>}

        {operator.capability.nativeScene === 'order_explanation' && (!frame || frame.readyForNext) && <section className="operator-work-card operator-intake-card" aria-label={label('订单查询条件', 'Order inquiry parameters')}>
          <div className="operator-work-card-head">
            <h3>{label('查询条件', 'Inquiry scope')}</h3>
            <span className={`operator-pill ${orderReady ? 'is-ready' : ''}`}>{label(orderReady ? '条件已齐' : '待填写', orderReady ? 'Ready' : 'Required')}</span>
          </div>
          <div className="operator-form-grid">
            <label className="operator-field">
              <span className="operator-field-label">{label('订单编号', 'Order ID')}</span>
              <Input value={operator.orderId} maxLength={191} onChange={event => operator.setOrderId(event.currentTarget.value)} placeholder={label('填写原订单编号', 'Enter the original order ID')} />
            </label>
            <label className="operator-field">
              <span className="operator-field-label">{label('本次订单问题', 'Order question')}</span>
              <Select value={operator.orderQuestion || undefined} placeholder={label('明确选择本次问题', 'Choose a question')}
                options={[{ value: 'status', label: label('订单状态', 'Order status') }, { value: 'fees', label: label('费用', 'Charges') }, { value: 'payments', label: label('支付与退款', 'Payments and refunds') }, { value: 'next_steps', label: label('下一步', 'Next steps') }]}
                onChange={value => operator.setOrderQuestion(value)} />
            </label>
          </div>
          <p className="operator-field-hint">{label('发送时按当前权限读取这笔订单的所选问题。', 'Sending reads the selected information for this order using your current permissions.')}</p>
        </section>}

        {operator.capability.nativeScene === 'opening_diagnosis' && (!frame || frame.readyForNext) && <section className="operator-work-card operator-intake-card" aria-label={label('开业诊断检查分区', 'Opening diagnosis sections')}>
          <div className="operator-work-card-head">
            <h3>{label('检查分区', 'Sections to inspect')}</h3>
            <span className={`operator-pill ${openingCount > 0 ? 'is-ready' : ''}`}>
              {openingCount > 0 ? label(`已选 ${openingCount} 项`, `${openingCount} selected`) : label('待选择', 'Required')}
            </span>
          </div>
          <div className="operator-form-grid">
            <label className="operator-field">
              <span className="operator-field-label">{label('本次检查分区', 'Sections to check')}</span>
              <Select mode="multiple" value={operator.openingSections} onChange={operator.setOpeningSections} placeholder={label('选择一个或多个检查分区', 'Select one or more sections')}
                options={[
                  ['workspace_profile', '空间资料'], ['accounts_roles', '账号与角色'], ['fulfillment_network', '履约网络'],
                  ['business_rule', '营业规则'], ['business_calendar', '营业日历'], ['item_groups', '商品组'],
                  ['pricing_groups_rates', '计价组与费率'], ['price_version', '价格版本'], ['membership_base', '会员基础'],
                ].map(([value, name]) => ({ value, label: label(name, value.replaceAll('_', ' ')) }))} />
            </label>
          </div>
          <p className="operator-field-hint">{label('检查完成后请在原配置页面确认保存或发布。', 'Confirm changes on the original settings page.')}</p>
        </section>}

        {!frame && operator.active.hasOriginal && <section className="operator-work-card operator-reconcile-card">
          <div className="operator-work-card-head">
            <h3>{label('存在待核对的原请求', 'Original request awaiting check')}</h3>
            <span className="operator-pill is-warning">{label('待核对', 'Pending')}</span>
          </div>
          <p className="operator-card-desc">{label('页面曾离开或状态待确认。点击下方按钮读取服务端原回执，不会重复创建任务。', 'Check the original server receipt without creating a duplicate task.')}</p>
          <div className="operator-card-actions">
            <Button size="small" onClick={() => operator.readOriginal()}>{label('核对原请求', 'Check original request')}</Button>
          </div>
        </section>}

        {frame && <div className="operator-artifact operator-native-sections">
          {frame.phase === 'unknown' && <div className="operator-status-banner is-warning"><p role="status">{label('原结果待核对', 'Original result awaiting verification')}</p></div>}
          {frame.snapshot && <div className="operator-work-card operator-run-card"><div className="operator-run-host"><AgentRun task={label('原任务步骤', 'Original task steps')}
            model={{ name: label('模型信息未提供', 'Model information unavailable'), mark: <></> }}
            statusText={label(...taskLabels[frame.snapshot.status])}
            run={nativeAgentRun(frame.snapshot, label)} autoPlay={false} activityOnly /></div></div>}
          {frame.historical && <div className="operator-status-banner"><p>{label('后续事项请通过原任务和业务页面办理。', 'Continue on the original task or business page.')}</p></div>}
          {visible && !frame.historical && frame.turn?.task && <TaskCancellation key={frame.turn.task.taskId} taskId={frame.turn.task.taskId} identity={operator.identity} current={current} onAccessDenied={deny} />}
          {frame.turn && visible && <>
            <ConversationResult key={binding} identity={operator.identity} conversationId={frame.conversationId} turn={frame.turn}
              current={current} embedded autoRead readOnly={frame.historical} onAccessDenied={deny}
              onResultChange={operator.resultChanged} onAnswerReceipt={frame.scene === 'quote_clarification' && !frame.historical ? setAnswer : undefined} />
            {frame.scene === 'quote_clarification' && !frame.historical && <>
              <ConversationQuoteConfirmation identity={operator.identity} conversationId={frame.conversationId} turn={frame.turn}
                answer={answer} current={current} onAccessDenied={deny} onQuoteSource={setQuote} />
              <ConversationQuoteSelection identity={operator.identity} conversationId={frame.conversationId} turn={frame.turn} source={quote} answer={answer} current={current} onAccessDenied={deny} />
            </>}
            {frame.scene === 'order_explanation' && !frame.historical && <ConversationOrderHandoff identity={operator.identity} conversationId={frame.conversationId}
              turn={frame.turn} current={current} />}
          </>}
          {visible && <NativeRoundClosure key={binding} frame={frame} current={current} />}
        </div>}

        {!frame && !operator.active.hasOriginal && <div className="operator-work-empty-stage">
          <div className="operator-empty-mark" aria-hidden="true">
            <span className="operator-empty-mark-dot" />
          </div>
          <h2>{label('发送后在此查看任务结果', 'Send a request to see the task result here')}</h2>
          <p className="operator-empty-lead">
            {label('左侧发起对话后，此处实时承接原任务步骤、核验依据与人工确认动作。', 'Original task steps, verified facts and explicit confirmations appear here after you send a request.')}
          </p>
        </div>}
      </div>
    </ContentTransition>
    <footer className="operator-work-footer" data-empty={!operator.notice || undefined}>
      {operator.notice && <p className="operator-caption" role="status">{operator.notice}</p>}
    </footer>
  </>;
}

function DemoArtifactView({ artifact }: { artifact: OperatorArtifact }) {
  const timeline = ['schedule', 'tasks', 'document'].includes(artifact.kind);
  return <article className="operator-work-card operator-demo-artifact" data-format={artifact.kind}>
    <header className="operator-demo-artifact-head">
      <div className="operator-work-card-head">
        <h2>{artifact.title}</h2>
        <span className="operator-pill">示例成果</span>
      </div>
      <p className="operator-card-desc">{artifact.summary}</p>
    </header>

    {artifact.metrics && artifact.metrics.length > 0 && (
      <div className="operator-demo-metrics">
        {artifact.metrics.map(metric => (
          <div key={metric.label} className="operator-demo-metric-cell">
            <span>{metric.label}</span>
            <strong>{metric.value}</strong>
            {metric.note && <small>{metric.note}</small>}
          </div>
        ))}
      </div>
    )}

    {artifact.kind === 'quote' && (
      <dl className="operator-quote-facts">
        <div><dt>示例客户</dt><dd>示例客户A</dd></div>
        <div><dt>租期</dt><dd>周六至周日 · 2天</dd></div>
        <div><dt>资源</dt><dd>摄影套装 × 2</dd></div>
      </dl>
    )}

    {timeline ? (
      <ol className="operator-demo-timeline">
        {artifact.rows.map((row, index) => (
          <li key={row[0]}>
            <span className="operator-step-badge">{index + 1}</span>
            <div className="operator-demo-timeline-copy">
              <h3>{row[0]}</h3>
              <p>{row.slice(1).join(' · ')}</p>
            </div>
          </li>
        ))}
      </ol>
    ) : (
      <div className="operator-demo-table-wrap">
        <table className="operator-demo-table" aria-label={`${artifact.title} · 示例数据`}>
          <thead>
            <tr>
              {artifact.columns.map(column => <th key={column} scope="col">{column}</th>)}
            </tr>
          </thead>
          <tbody>
            {artifact.rows.map(row => (
              <tr key={row[0]}>
                {row.map((cell, index) => <td key={index}>{cell}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )}

    {artifact.kind === 'trend' && (
      <div className="operator-demo-trend" aria-label="演示订单量：上周19，本周24">
        <div className="operator-demo-trend-row">
          <span>上周</span>
          <div className="operator-demo-bar-track"><div className="operator-demo-bar-fill is-muted" style={{ width: '63%' }} /></div>
          <b>19</b>
        </div>
        <div className="operator-demo-trend-row">
          <span>本周</span>
          <div className="operator-demo-bar-track"><div className="operator-demo-bar-fill" style={{ width: '80%' }} /></div>
          <b>24</b>
        </div>
      </div>
    )}
  </article>;
}

const taskLabels: Record<NonNullable<NativeFrame['snapshot']>['status'], [string, string]> = {
  queued: ['排队中', 'Queued'], running: ['执行中', 'Running'], waiting_input: ['等待补充', 'Awaiting input'],
  waiting_confirmation: ['等待确认', 'Awaiting confirmation'], waiting_external: ['等待外部结果', 'Awaiting external result'],
  cancel_requested: ['已请求取消', 'Cancellation requested'], succeeded: ['已完成', 'Completed'],
  partially_succeeded: ['部分成功', 'Partly completed'], failed: ['失败', 'Failed'], cancelled: ['已取消', 'Cancelled'],
};

function NativeRoundClosure({ frame, current }: { frame: NativeFrame; current(): boolean }) {
  const { aiConversationsApi } = useRentalAssistant();

  const operator = useOperator();
  const chatId = operator.activeId;
  const admission = useMemo(() => {
    let storage: Storage | undefined; try { storage = sessionStorage; } catch { /* cannot rotate without original journals */ }
    return new ConversationAdmissionSession(frame.conversationId, aiConversationsApi, current, storage,
      `ai-conversation-admission:${operator.identity}:${frame.conversationId}`);
  }, [operator.identity, frame.conversationId, frame.turn?.admissionKey]);
  useEffect(() => { admission.activate(); return () => admission.dispose(); }, [admission]);
  let closurePending = false;
  try { closurePending = sessionStorage.getItem(`ai-conversation-closure:${operator.identity}:${frame.conversationId}`) !== null; }
  catch { /* unreadable storage does not expose a closing action */ }
  if (frame.historical && !closurePending) return null;
  return <ConversationClosure identity={operator.identity} conversationId={frame.conversationId} observation={frame.observation ?? null}
    current={current} canClose={admission.canClose(frame.observation ?? null)} beforeClose={observation => admission.assertClosure(observation)}
    onChanged={() => operator.readOriginal()} onRotate={async (proof, acknowledge) => {
      await admission.rotate(aiConversationsApi, proof.operationKey, proof, acknowledge);
      if (!current()) throw Error('AI_SCOPE_CHANGED');
      await operator.native.nextRound(chatId, proof, new AbortController().signal);
    }} />;
}
