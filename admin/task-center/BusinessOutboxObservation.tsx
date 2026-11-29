import { useRentalTaskCenter } from "./runtime";
/** Explicit bounded business-event reads only. The original API and Guard
 * own resource visibility; this panel cannot claim an event, read an automation
 * Task, deliver an alert or infer that an unknown operation may be retried. */
import { useEffect, useRef, useState } from 'react';
import type { AiBusinessOutboxObservationDraft } from '@rental-os/shared';
import { validateAiBusinessOutboxObservationDraft } from '@rental-os/shared';
import { ActionButton, Alert, EmptyScene } from '@rental-os/platform-admin/ui';
import { useAiManagementLocale } from '@rental-os/ai-native-admin/source/ai-native/management-locale';
import { formatTimestamp } from '@rental-os/ai-native-admin/source/ai-native/formatters';
import { safeDisplayText } from '@rental-os/ai-native-admin/source/ai-native/safe-display';
import styles from '@rental-os/ai-native-admin/source/ai-native/AiManagement.module.css';
import pageStyles from './TaskCenterPage.module.css';

function formatCompactDuration(ms: string | number | null, en: boolean): string {
  if (ms === null || ms === '') return en ? 'Not recorded' : '未记录';
  const numeric = typeof ms === 'number' ? ms : Number(ms);
  if (!Number.isFinite(numeric) || numeric < 0) return `${ms} ms`;
  if (numeric < 1000) return `${Math.floor(numeric)} ms`;
  const totalSeconds = Math.floor(numeric / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (days > 0) return en ? `${days}d ${hours}h` : `${days}天 ${hours}小时`;
  if (hours > 0) return en ? `${hours}h ${minutes}m` : `${hours}小时 ${minutes}分`;
  if (minutes > 0) return en ? `${minutes}m ${seconds}s` : `${minutes}分 ${seconds}秒`;
  return en ? `${seconds}s` : `${seconds}秒`;
}

export function BusinessOutboxObservation({ identity, current, onAccessDenied }: {
  identity: string; current(): boolean; onAccessDenied(): void;
}) {
  const { useAuthStore, currentSessionEpoch, currentSessionSignal, aiAutomationReviewsApi } = useRentalTaskCenter();

  const { locale } = useAiManagementLocale(), en = locale === 'en-US';
  const [record, setRecord] = useState<{ identity: string; epoch: number; value: AiBusinessOutboxObservationDraft } | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(false);
  const flight = useRef<AbortController | null>(null), generation = useRef(0), mounted = useRef(false);
  const live = useRef({ identity, current, onAccessDenied }); live.current = { identity, current, onAccessDenied };
  useEffect(() => {
    const clear = () => { generation.current++; flight.current?.abort(); flight.current = null;
      setRecord(null); setBusy(false); setError(false); };
    mounted.current = true; clear();
    const session = currentSessionSignal();
    document.addEventListener('visibilitychange', clear); session.addEventListener('abort', clear);
    return () => { mounted.current = false; clear(); document.removeEventListener('visibilitychange', clear); session.removeEventListener('abort', clear); };
  }, [identity]);
  const read = async (after?: string) => {
    if (!mounted.current || flight.current || document.hidden || live.current.identity !== identity || !live.current.current())
      throw Error('AI_SCOPE_CHANGED');
    const request = new AbortController(), owner = ++generation.current, epoch = currentSessionEpoch();
    const auth = useAuthStore.getState(), tenantId = auth.tenant?.tenantId, workspaceId = auth.currentWorkspaceId;
    const active = () => mounted.current && generation.current === owner && currentSessionEpoch() === epoch
      && !document.hidden && !request.signal.aborted && live.current.identity === identity && live.current.current();
    flight.current = request; setRecord(null); setBusy(true); setError(false);
    try {
      const value = await aiAutomationReviewsApi.outboxObservation({ limit: 20, ...(after ? { after } : {}) }, request.signal);
      if (!active()) return;
      if (!validateAiBusinessOutboxObservationDraft(value) || value.audience !== 'operator'
        || value.scope.tenantId !== tenantId || value.scope.workspaceId !== workspaceId) throw Error('AI_RESOURCE_UNAVAILABLE');
      setRecord({ identity, epoch, value });
    } catch (failure) {
      if (active()) { setError(true); if ([401, 403].includes((failure as { response?: { status?: number } }).response?.status ?? 0))
        live.current.onAccessDenied(); }
      throw failure;
    } finally { if (flight.current === request) { flight.current = null; if (mounted.current) setBusy(false); } }
  };
  const shown = !document.hidden && live.current.current() && record?.identity === identity
    && record.epoch === currentSessionEpoch() ? record.value : null;
  const labels = en ? { pending: 'Pending', claimed: 'Original lease held', retry_scheduled: 'Retry scheduled', dead_letter: 'Manual handling required' }
    : { pending: '待投递', claimed: '原租约持有中', retry_scheduled: '原服务已登记重试', dead_letter: '需人工处理' };
  const tone = (status: string) => status === 'dead_letter' ? 'danger' : status === 'pending' || status === 'retry_scheduled' ? 'warning' : 'info';

  return <section className={pageStyles.surfaceCard} aria-label={en ? 'Business event delivery' : '经营事件投递'} aria-busy={busy}>
    <div className={pageStyles.cardHeader}>
      <div className={pageStyles.cardHeading}>
        <h2 className={pageStyles.cardTitle}>{en ? 'Event delivery observation' : '事件投递观察'}</h2>
        <p className={pageStyles.cardDesc}>
          {en ? 'Read-only view of the authorized event window. Queue age or lease expiry never authorizes automatic retry.'
            : '只读观察当前空间的受权事件窗口。积压或租约到期不代表允许重发，也不证明已处理完成。'}
        </p>
      </div>
      <div className={styles.toolbar}>
        <ActionButton variant={shown ? 'secondary' : 'primary'} intent="refresh"
          label={en ? 'Read event observation' : '读取事件观察'} disabled={busy} onAction={() => read()} />
        {shown?.query.nextAfter && <ActionButton intent="forward" label={en ? 'Read next window' : '读取下一窗口'} disabled={busy}
          onAction={() => read(shown.query.nextAfter!)} />}
      </div>
    </div>

    {error && <Alert type="warning" title={en ? 'This event window could not be verified. Check current resource access.' : '本次事件窗口未能核验，请核对当前资源读取权限。'} />}

    {!shown && !error && (
      <div className={pageStyles.initialEmptyCard} style={{ border: 0, paddingBlock: 'var(--space-6, 24px)' }}>
        <EmptyScene compact scene="empty" title={en ? 'No observation loaded yet' : '尚未读取事件观察'} />
        <p className={pageStyles.initialEmptyHint}>
          {en ? 'Click above to read the latest bounded delivery window for this workspace.'
            : '点击上方“读取事件观察”，查看当前受权窗口内的待投递事件与需人工处理项。'}
        </p>
      </div>
    )}

    {shown && <>
      <div className={pageStyles.kpiStrip}>
        <div className={pageStyles.kpiCell}>
          <span className={pageStyles.kpiLabel}>{en ? 'Pending in window' : '本窗口待投递'}</span>
          <span className={pageStyles.kpiValue}>{shown.window.state === 'not_recorded' ? '—' : shown.window.pendingInWindow}</span>
        </div>
        <div className={pageStyles.kpiCell}>
          <span className={pageStyles.kpiLabel}>{en ? 'Manual handling required' : '需人工处理'}</span>
          <span className={pageStyles.kpiValue} data-tone={shown.window.state !== 'not_recorded' && shown.window.deadLettersInWindow > 0 ? 'warning' : undefined}>
            {shown.window.state === 'not_recorded' ? '—' : shown.window.deadLettersInWindow}
          </span>
        </div>
        <div className={pageStyles.kpiCell}>
          <span className={pageStyles.kpiLabel}>{en ? 'Oldest pending wait' : '最早待投递等待时长'}</span>
          <span className={pageStyles.kpiValue} title={shown.window.state !== 'not_recorded' && shown.window.oldestPendingAgeMs !== null ? `${shown.window.oldestPendingAgeMs} ms` : undefined}>
            {shown.window.state === 'not_recorded' ? '—' : formatCompactDuration(shown.window.oldestPendingAgeMs, en)}
          </span>
        </div>
      </div>

      <p className={styles.help}>
        {en ? 'Observed at' : '观察时间'}：{formatTimestamp(shown.observedAt).value}
        {shown.query.truncated ? ` · ${en ? 'Window truncated; figures do not represent workspace totals.' : '窗口已截断，数字不代表整个空间总量。'}` : ''}
      </p>

      {shown.alerts.state === 'evaluated' && shown.alerts.items.length > 0 && (
        <Alert type="warning"
          title={en ? 'Pending events exceeded the recorded threshold.' : '待投递事件已超过登记阈值。'}
          description={en ? 'Diagnostic only. Continue through Business reviews; no notification or retry was requested.'
            : '仅为诊断提示，请回到「经营待办」跟进处理；本次未发送通知或触发重试。'} />
      )}

      {shown.window.state === 'not_recorded' ? (
        <p className={styles.help}>{en ? 'No authorized event was observed in this window. A zero backlog is not established.'
          : '本窗口未观察到可核验事件，不能据此判定积压为零。'}</p>
      ) : (
        <ul className={pageStyles.outboxList}>
          {shown.window.items.map(row => (
            <li key={row.eventId} className={pageStyles.outboxRow}>
              <div className={pageStyles.outboxMain}>
                <span className={pageStyles.outboxTitle}>{safeDisplayText(row.type, 64)}</span>
                <span className={pageStyles.outboxMeta}>
                  {safeDisplayText(row.eventId, 36)} · {en ? 'Attempts' : '尝试'} {row.attempts} · {en ? 'Version' : '版本'} {row.resource.version}
                  {' · '}{formatTimestamp(row.createdAt).value}
                  {row.pendingAgeMs !== null && <span title={`${row.pendingAgeMs} ms`}> · {en ? 'Waiting' : '等待'} {formatCompactDuration(row.pendingAgeMs, en)}</span>}
                </span>
              </div>
              <span className={styles.status} data-tone={tone(row.status)}>{labels[row.status]}</span>
            </li>
          ))}
        </ul>
      )}

      {shown.alerts.state === 'not_evaluated' ? (
        <p className={styles.help}>{en ? 'No current trusted alert policy was evaluated.' : '当前未匹配已启用的可信告警政策。'}</p>
      ) : !shown.alerts.items.length ? (
        <p className={styles.help}>{en ? 'No configured threshold was exceeded in the authorized window; service health is not inferred.' : '本次受权窗口未超过配置阈值，不据此推断整体服务健康状态。'}</p>
      ) : null}
    </>}
  </section>;
}
