import { useRentalTaskCenter } from "./runtime";
/** Workspace human review and independently permitted policy configuration.
 * Only explicit controls read or write metadata. Hidden/closed panels release
 * their session; original unknown references remain in its minimal journal. */
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from "../assistant/host";
import { ContentTransition } from '@rental-os/platform-admin/ui';
import { useAiManagementLocale } from '@rental-os/ai-native-admin/source/ai-native/management-locale';
import { AutomationReviewWorkbench } from './AutomationReviewWorkbench';
import { BusinessOutboxObservation } from './BusinessOutboxObservation';
import { createAutomationOriginalNavigation } from './automation-original-navigation';
import { AutomationRefundRecords } from './AutomationRefundRecords';
import { AutomationExplanation } from './AutomationExplanation';
import { AutomationPolicySettings } from './AutomationPolicySettings';
import type { AutomationReviewOriginalTarget } from './automation-review-session';
import pageStyles from './TaskCenterPage.module.css';

const reviewPermissions = Object.freeze([
  'rental-os:order:view', 'system:integration:manage', 'rental-os:finance:view', 'rental-os:finance:reconcile',
]);
export const AUTOMATION_REVIEW_ENTRY_PERMISSIONS = Object.freeze([...reviewPermissions, 'system:params:manage']);

type AutomationViewKey = 'human-automation-review' | 'automation-policy-settings' | 'business-event-observation';

export function AutomationReviewSection({ identity, current }: { identity: string; current(): boolean }) {
  const { useAuthStore, APP_ROUTES, canAccessRoute } = useRentalTaskCenter();

  const auth = useAuthStore(), { locale } = useAiManagementLocale(), navigate = useNavigate();
  const [refund, setRefund] = useState<AutomationReviewOriginalTarget | null>(null);
  const [explanation, setExplanation] = useState<{ inputRef: string; eventId: string } | null>(null);
  const tenantId = auth.tenant?.tenantId, workspaceId = auth.currentWorkspaceId;
  const permitted = () => useAuthStore.getState().sessionVerified && !!useAuthStore.getState().token && !useAuthStore.getState().user?.isSaasAdmin
    && reviewPermissions.some(useAuthStore.getState().hasPermission) && current();
  const policyPermitted = () => useAuthStore.getState().sessionVerified && !!useAuthStore.getState().token && !useAuthStore.getState().user?.isSaasAdmin
    && useAuthStore.getState().hasPermission('system:params:manage') && current();

  const canReview = permitted();
  const canPolicy = policyPermitted();
  const options = [
    ...(canReview ? [{ value: 'human-automation-review' as const, label: locale === 'en-US' ? 'Business reviews' : '经营待办' }] : []),
    ...(canPolicy ? [{ value: 'automation-policy-settings' as const, label: locale === 'en-US' ? 'Event policies' : '经营事件政策' }] : []),
    ...(canReview ? [{ value: 'business-event-observation' as const, label: locale === 'en-US' ? 'Event delivery' : '事件投递观察' }] : []),
  ];
  const defaultView: AutomationViewKey = options[0]?.value ?? 'human-automation-review';
  const [activeView, setActiveView] = useState<AutomationViewKey>(defaultView);

  useEffect(() => {
    if (!options.some(item => item.value === activeView)) {
      setActiveView(defaultView);
      setRefund(null);
      setExplanation(null);
    }
  }, [identity, canReview, canPolicy, activeView, defaultView]);

  const original = useMemo(() => createAutomationOriginalNavigation({ routes: APP_ROUTES, canAccessRoute,
    scope: { tenantId: tenantId ?? '', workspaceId: workspaceId ?? '', actorId: auth.user?.id ?? '', audience: 'operator' },
    current: () => permitted() && !document.hidden,
    navigate,
  }), [identity, tenantId, workspaceId, navigate, APP_ROUTES, canAccessRoute]);

  if (!tenantId || !workspaceId || (!canReview && !canPolicy)) return null;

  const switchView = (next: string | number) => {
    const key = next as AutomationViewKey;
    setActiveView(key);
    if (key !== 'human-automation-review') {
      setRefund(null);
      setExplanation(null);
    }
  };

  return <section className={pageStyles.tabPanel} aria-label={locale === 'en-US' ? 'Business reviews and automation' : '经营待办与自动化'}>
    {options.length > 1 && (
      <div className={pageStyles.subTabsBar}>
        <div className={pageStyles.subTabsList} role="tablist" aria-label={locale === 'en-US' ? 'Automation sections' : '经营自动化分区'}>
          {options.map(option => (
            <button
              key={option.value}
              type="button"
              role="tab"
              aria-selected={activeView === option.value}
              className={pageStyles.subTabButton}
              onClick={() => switchView(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
        <p className={pageStyles.subTabsMeta}>
          {locale === 'en-US'
            ? 'Scoped to current workspace · explicit reads & actions only'
            : '当前空间作用域 · 均需手动读取与确认'}
        </p>
      </div>
    )}

    <ContentTransition value={activeView}>
      {activeView === 'human-automation-review' && canReview && (
        <AutomationReviewWorkbench
          key={`workbench:${identity}`}
          identity={identity}
          current={() => permitted() && activeView === 'human-automation-review' && !document.hidden}
          onOpenOriginal={async (target, signal) => {
            if (signal.aborted || !permitted() || document.hidden) return { state: 'unavailable' };
            if (target.resource.kind === 'refund') {
              const actor = useAuthStore.getState();
              if (target.scope.tenantId !== tenantId || target.scope.workspaceId !== workspaceId || target.scope.actorId !== actor.user?.id
                || target.scope.audience !== 'operator'
                || !target.resource.orderId || !target.resource.paymentIntentId
                || !actor.hasPermission('rental-os:finance:view') && !actor.hasPermission('rental-os:finance:reconcile')) return { state: 'unavailable' };
              setRefund(structuredClone(target)); return { state: 'opened' };
            }
            return original(target, signal);
          }}
          onExplainOriginal={async (target, signal) => {
            if (signal.aborted || !permitted() || document.hidden || !target.inputRef || target.scope.tenantId !== tenantId
              || target.scope.workspaceId !== workspaceId || target.scope.actorId !== useAuthStore.getState().user?.id) return { state: 'unavailable' };
            setExplanation({ inputRef: target.inputRef, eventId: target.eventId }); return { state: 'opened' };
          }}
          onAccessDenied={() => { setRefund(null); setExplanation(null); }}
        />
      )}

      {activeView === 'automation-policy-settings' && canPolicy && (
        <AutomationPolicySettings
          key={`policy:${identity}`}
          identity={identity}
          current={() => policyPermitted() && activeView === 'automation-policy-settings' && !document.hidden}
        />
      )}

      {activeView === 'business-event-observation' && canReview && (
        <BusinessOutboxObservation
          key={`outbox:${identity}`}
          identity={identity}
          current={() => permitted() && activeView === 'business-event-observation' && !document.hidden}
          onAccessDenied={() => { setRefund(null); setExplanation(null); }}
        />
      )}
    </ContentTransition>

    {refund && canReview && <AutomationRefundRecords key={JSON.stringify(refund)} target={refund} current={() => permitted()}
      close={() => setRefund(null)} />}
    {explanation && canReview && <AutomationExplanation key={`${identity}:${explanation.inputRef}`}
      {...explanation} identity={identity} current={permitted} close={() => setExplanation(null)} />}
  </section>;
}
