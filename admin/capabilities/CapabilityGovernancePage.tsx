/** Rental 经营空间能力目录、配置与生命周期审计，复用原状态口径和服务端修订校验。 */
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { InputNumber } from "antd";
import { ArrowUpCircle, History, Info, LayoutGrid, List, Settings2 } from "lucide-react";
import {
  Alert,
  AnimatedIcon,
  App,
  Button,
  ContentTransition,
  DataTableStatus,
  DataTableText,
  Drawer,
  EmptyScene,
  Form,
  Input,
  SaveButton,
  SearchField,
  Segmented,
  Select,
  Switch,
  Table,
  Tabs,
  Tooltip,
  type DataTableStatusTone,
} from "@rental-os/platform-admin/ui";
import { CorePage, CorePageActions, QueryState, UnsavedChangesGuard, useCorePageHost, type CoreAdminPageAction } from "@rental-os/platform-admin/core";
import { useLocale } from "@rental-os/platform-admin/locale";
import type {
  RentalCapabilityConfig,
  RentalCapabilityConfigField,
  RentalCapabilityLifecycleStatus,
  SaveWorkspaceCapabilityRequest,
  WorkspaceCapabilityView,
} from "@rental-os/rental-core";
import { useOrderEditor } from "../orders/useOrderEditor";
import type { RentalCapabilityPageContext } from "./page-context";
import { RENTAL_CAPABILITY_CORE_ID } from "./pages";
import styles from "./capabilityCards.module.css";

type CapabilityGroupFilter = "all" | "enabled" | "pending" | "unimplemented";
type CapabilityDisplayMode = "cards" | "table";

/** 五种状态的展示口径。「未启用」与「已声明未实现」必须区分：后者连启用按钮都不该给。 */
const stateMeta: Record<WorkspaceCapabilityView["state"], { label: string; tone: DataTableStatusTone; variant: "soft" | "outline" }> = {
  enabled: { label: "已启用", tone: "success", variant: "soft" },
  paused: { label: "已暂停", tone: "warning", variant: "soft" },
  disabled: { label: "已停用", tone: "neutral", variant: "outline" },
  not_enabled: { label: "未启用", tone: "neutral", variant: "outline" },
  declared_not_implemented: { label: "未实现", tone: "neutral", variant: "outline" },
};

const kindLabels = {
  category_required: "品类必选",
  category_optional: "可选增强",
  shared: "跨品类共享",
} as const;

const capabilityOptionLabels: Record<string, string> = {
  mileage: "里程",
  hours: "工时",
  shutter: "快门次数",
};

/** 按注册表的 configSchema 渲染表单项：管理端与服务端共用同一份字段描述。 */
function ConfigField({ field }: { field: RentalCapabilityConfigField }) {
  const { t } = useLocale();
  const fieldLabel = field.label ?? field.key;
  const fieldDescription = field.description ? t(field.description) : undefined;
  const rules = field.required ? [{ required: true, message: `${t(fieldLabel)}${t("为必填")}` }] : [];
  if (field.type === "number") {
    return (
      <Form.Item name={["config", field.key]} label={t(fieldLabel)} rules={rules} extra={fieldDescription}>
        <InputNumber min={field.min} max={field.max} style={{ width: "100%" }} />
      </Form.Item>
    );
  }
  if (field.type === "boolean") {
    return (
      <Form.Item name={["config", field.key]} label={t(fieldLabel)} valuePropName="checked" extra={fieldDescription}>
        <Switch />
      </Form.Item>
    );
  }
  if (field.type === "enum") {
    return (
      <Form.Item name={["config", field.key]} label={t(fieldLabel)} rules={rules} extra={fieldDescription}>
        <Select options={(field.options ?? []).map((option) => ({ value: option, label: t(capabilityOptionLabels[option] ?? option) }))} />
      </Form.Item>
    );
  }
  if (field.type === "compatibility_relations") {
    return (
      <Form.Item name={["config", field.key]} label={t(fieldLabel)} rules={rules} extra={fieldDescription}>
        <Input.TextArea
          rows={12}
          spellCheck={false}
          placeholder={t("兼容关系 JSON 示例")}
        />
      </Form.Item>
    );
  }
  return (
    <Form.Item name={["config", field.key]} label={t(fieldLabel)} rules={rules} extra={fieldDescription}>
      <Input />
    </Form.Item>
  );
}

interface LifecycleFormValues {
  status: RentalCapabilityLifecycleStatus;
  reason: string;
  config?: RentalCapabilityConfig;
}

interface CapabilityEditorState {
  view: WorkspaceCapabilityView;
  generation: number;
}

export function CapabilityGovernancePage(context: RentalCapabilityPageContext) {
  return <CapabilityGovernanceContent key={context.scopeKey} {...context} />;
}

function CapabilityGovernanceContent({ api: rentalCoreApi, scopeKey, currentScopeKey, refreshSession }: RentalCapabilityPageContext) {
  const { message } = App.useApp();
  const { t } = useLocale();
  const queryClient = useQueryClient();
  const host = useCorePageHost();
  const canManage = host.canAccess(RENTAL_CAPABILITY_CORE_ID, [{ resource: "capability", action: "manage" }]);
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  const isCurrentScope = () => active.current && Boolean(scopeKey) && currentScopeKey() === scopeKey;
  const assertManage = () => {
    if (!isCurrentScope()) throw new DOMException("能力页面的会话或经营空间已变化", "AbortError");
    if (!host.canAccess(RENTAL_CAPABILITY_CORE_ID, [{ resource: "capability", action: "manage" }]))
      throw new Error(t("当前操作不可用"));
  };

  const editorGeneration = useRef(0);
  const [editorState, setEditorState] = useState<CapabilityEditorState>();
  const editing = editorState?.view;
  const upgradeRequest = useRef<{ key: string; request: Promise<unknown> } | undefined>(undefined);
  const [auditCode, setAuditCode] = useState<string>();
  const [view, setView] = useState<"capabilities" | "audit">("capabilities");
  const [keyword, setKeyword] = useState("");
  const [groupFilter, setGroupFilter] = useState<CapabilityGroupFilter>("all");
  const [displayMode, setDisplayMode] = useState<CapabilityDisplayMode>("cards");
  const [form] = Form.useForm<LifecycleFormValues>();

  const overview = useQuery({
    queryKey: ["rental-core", "capabilities", scopeKey],
    enabled: Boolean(scopeKey),
    queryFn: ({ signal }) => rentalCoreApi.capabilities({ signal }),
  });

  const audits = useQuery({
    queryKey: ["rental-core", "capability-audits", scopeKey, auditCode],
    enabled: Boolean(scopeKey),
    queryFn: ({ signal }) => rentalCoreApi.capabilityAudits(auditCode, { signal }),
  });

  // 任何生命周期变更都会同时影响菜单入口：入口可见性取自会话上下文里的已启用能力集。
  const invalidateAll = async () => {
    if (!isCurrentScope()) return;
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["rental-core", "capabilities", scopeKey] }),
      queryClient.invalidateQueries({ queryKey: ["rental-core", "capability-audits", scopeKey] }),
    ]);
    if (isCurrentScope()) await refreshSession();
  };

  const save = useMutation({
    mutationFn: (data: SaveWorkspaceCapabilityRequest) => {
      assertManage();
      return rentalCoreApi.saveCapability(data);
    },
    onSuccess: async () => {
      await invalidateAll();
      if (!isCurrentScope()) return;
      setEditorState(undefined);
      form.resetFields();
      message.success(t("能力状态已更新"));
    },
  });

  const upgrade = useMutation({
    mutationFn: (target: WorkspaceCapabilityView) => {
      assertManage();
      return rentalCoreApi.upgradeCapability(target.definition.code, {
        reason: `升级到 ${target.definition.implementationVersion ?? ""}`,
        expectedRevision: target.instance?.revision,
      });
    },
    onSuccess: async () => {
      await invalidateAll();
      if (isCurrentScope()) message.success(t("能力实现版本已升级；历史报价与在途订单仍按原快照执行"));
    },
    onError: (error: Error) => {
      if (isCurrentScope()) message.error(error.message || t("升级失败"));
    },
  });

  const reportLifecycleError = (error: unknown) => {
    if (!isCurrentScope() || error && typeof error === "object"
      && ("errorFields" in error || "name" in error && error.name === "AbortError")) return;
    message.error(error instanceof Error && error.message
      ? error.message : t("更新失败：请检查依赖、互斥能力与配置项"));
  };

  const editor = useOrderEditor<LifecycleFormValues>({
    form,
    identity: editorState ? JSON.stringify([scopeKey, editorState.generation, editing?.definition.code]) : undefined,
    onSave: submitLifecycle,
    onError: reportLifecycleError,
    disabled: !canManage,
  });
  const lifecycleForm = useMemo(() => ({ ...form, validateFields: editor.validate }), [form, editor.key]);

  function executeUpgrade(target: WorkspaceCapabilityView): Promise<unknown> {
    const key = JSON.stringify([scopeKey, target.definition.code, target.instance?.revision]);
    const pending = upgradeRequest.current;
    if (pending) {
      if (pending.key === key) return pending.request;
      return Promise.reject(new Error(t("正在保存，请等待操作完成。")));
    }
    const request = upgrade.mutateAsync(target);
    upgradeRequest.current = { key, request };
    void request.finally(() => {
      if (upgradeRequest.current?.request === request) upgradeRequest.current = undefined;
    }).catch(() => undefined);
    return request;
  }

  function openEditor(target: WorkspaceCapabilityView) {
    if (!isCurrentScope() || !host.canAccess(RENTAL_CAPABILITY_CORE_ID, [{ resource: "capability", action: "manage" }])
      || !target.implemented || !target.applicable || target.providedByCore) return;
    editor.dismiss(() => {
      editorGeneration.current += 1;
      setEditorState({ view: target, generation: editorGeneration.current });
      form.resetFields();
      form.setFieldsValue({
        status: target.instance?.status ?? "enabled",
        reason: "",
        config: Object.fromEntries(
          Object.entries(target.instance?.config ?? {}).map(([key, value]) => [
            key,
            Array.isArray(value) ? JSON.stringify(value, null, 2) : value,
          ])
        ) as LifecycleFormValues["config"],
      });
      editor.markClean();
    });
  }

  function normalizedConfig(target: WorkspaceCapabilityView, config: RentalCapabilityConfig | undefined): RentalCapabilityConfig | undefined {
    if (!config) return undefined;
    const relationKeys = new Set(
      target.definition.configSchema.filter((field) => field.type === "compatibility_relations").map((field) => field.key)
    );
    return Object.fromEntries(
      Object.entries(config).map(([key, value]) => {
        if (!relationKeys.has(key) || typeof value !== "string") return [key, value];
        try {
          return [key, JSON.parse(value)];
        } catch {
          throw new Error(`${t("配置项")} ${t(target.definition.configSchema.find((field) => field.key === key)?.label ?? key)} ${t("不是有效 JSON")}`);
        }
      })
    );
  }

  async function submitLifecycle(values: LifecycleFormValues): Promise<unknown> {
    if (!editing) throw new Error("Capability editor unavailable");
    assertManage();
    return save.mutateAsync({
      code: editing.definition.code,
      status: values.status,
      reason: values.reason,
      config: normalizedConfig(editing, values.config),
      expectedRevision: editing.instance?.revision ?? 0,
    });
  }

  const data = overview.data;
  const allCapabilities = data?.capabilities ?? [];
  const missing = data?.missingRequired ?? [];

  const counts = useMemo(() => {
    let enabled = 0;
    let builtIn = 0;
    let pending = 0;
    let unimplemented = 0;
    for (const item of allCapabilities) {
      if (item.state === "enabled") {
        enabled += 1;
        if (item.providedByCore) builtIn += 1;
      } else if (item.state === "declared_not_implemented") {
        unimplemented += 1;
      } else {
        pending += 1;
      }
    }
    return { total: allCapabilities.length, enabled, builtIn, extensionEnabled: enabled - builtIn, pending, unimplemented };
  }, [allCapabilities]);

  const capabilityNameByCode = (code: string) =>
    t(allCapabilities.find(item => item.definition.code === code)?.definition.label ?? code);

  const capabilityNames = (codes: string[]) => codes.map(capabilityNameByCode).join(" · ");

  const configValue = (value: RentalCapabilityConfig[string] | undefined) => {
    if (value === undefined) return t("未配置");
    if (typeof value === "boolean") return t(value ? "是" : "否");
    if (Array.isArray(value)) return t("{count} 条兼容关系", { count: value.length });
    return t(capabilityOptionLabels[String(value)] ?? String(value));
  };

  const filteredCapabilities = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return allCapabilities.filter(row => {
      if (groupFilter === "enabled" && row.state !== "enabled") return false;
      if (groupFilter === "pending" && (row.state === "enabled" || row.state === "declared_not_implemented")) return false;
      if (groupFilter === "unimplemented" && row.state !== "declared_not_implemented") return false;
      if (!q) return true;
      const haystack = `${row.definition.label} ${t(row.definition.label)} ${row.definition.code}`.toLowerCase();
      return haystack.includes(q);
    });
  }, [allCapabilities, groupFilter, keyword, t]);

  const inspectAudit = (code: string) => {
    setAuditCode(code);
    setView("audit");
  };

  const positioningLabel = (row: WorkspaceCapabilityView) => {
    if (row.providedByCore) return t("Core 内建");
    if (row.requiredForCategory) return t("品类必选");
    return t(kindLabels[row.definition.kind]);
  };

  const disabledConfigureReason = (row: WorkspaceCapabilityView) => {
    if (!row.implemented) return t("该能力只登记了扩展点，尚无可执行模块，不能启用");
    if (row.providedByCore) return t("该能力由 Rental Core 内建提供，请到对应业务规则中配置");
    if (!row.applicable) return t("该能力不适用于当前经营品类");
    if (!canManage) return t("启用、暂停、停用与升级需要「经营空间能力治理」权限。");
    return undefined;
  };

  const isBusy = view === "capabilities" ? overview.isFetching : audits.isFetching;
  const pageActions: CoreAdminPageAction<Record<string, unknown>>[] = [{
    id: "refresh-capabilities",
    kind: "command",
    label: t("刷新"),
    slot: "content:view-tools",
    icon: <AnimatedIcon name="refresh" busy={isBusy} />,
    presentation: { control: "button", type: "default" },
    pending: isBusy,
    execute: async () => {
      if (view === "capabilities") await overview.refetch({ throwOnError: true });
      else await audits.refetch({ throwOnError: true });
    },
  }];

  const auditRows = audits.data ?? [];

  return (
    <CorePage
      note={{
        title: "经营能力说明",
        description: "能力目录决定当前经营空间开放的业务模块；暂停或停用扩展能力会立即收回对应菜单入口与接口权限，历史数据与快照不受影响。",
      }}
      actions={pageActions}
      toolsPlacement="view"
      tools={<CorePageActions slot="content:view-tools" />}
      view={
        <Tabs
          activeKey={view}
          onChange={key => setView(key as "capabilities" | "audit")}
          aria-label={t("经营空间能力")}
          items={[
            { key: "capabilities", label: t("能力目录") },
            { key: "audit", label: t("生命周期审计") },
          ]}
        />
      }
    >
      <UnsavedChangesGuard dirty={Boolean(editing) && editor.dirty} busy={save.isPending} />

      <div className={styles.root}>
        <ContentTransition value={view}>
          {view === "capabilities" ? (
            <QueryState loading={overview.isLoading} error={overview.error} onRetry={() => overview.refetch({ throwOnError: true })}>
              <div className={styles.root}>
                {/* 4 列中性连通概览条：替代原大面积彩色 Alert，一屏看清生产条件与能力分布 */}
                <section className={styles.overviewBar} aria-label={t("经营空间能力")}>
                  <div className={styles.overviewCell}>
                    <div className={styles.overviewLabel}>
                      <span>{t("生产经营条件")}</span>
                      <DataTableStatus
                        variant="soft"
                        tone={data?.productionReady ? "success" : "warning"}
                      >
                        {data?.productionReady ? t("已达标") : t("待补齐")}
                      </DataTableStatus>
                    </div>
                    <p className={styles.overviewHint}>
                      {data?.productionReady
                        ? t("本品类声明的必选能力均已启用。")
                        : missing.length
                          ? `${t("仍缺少必选能力")}：${missing.map(capabilityNameByCode).join("、")}。`
                          : t("本品类没有已实现的必选能力，暂时只能验证通用 Rental Core 流程。")}
                    </p>
                  </div>

                  <button
                    type="button"
                    className={`${styles.overviewCell} ${styles.overviewInteractive}`}
                    data-active={groupFilter === "enabled" ? "true" : undefined}
                    onClick={() => setGroupFilter(prev => (prev === "enabled" ? "all" : "enabled"))}
                  >
                    <span className={styles.overviewLabel}>{t("已启用")}</span>
                    <div className={styles.overviewMetricRow}>
                      <span className={styles.overviewValue}>{counts.enabled}</span>
                      <span className={styles.overviewUnit}>/ {counts.total}</span>
                    </div>
                    <p className={styles.overviewHint}>
                      {`${t("Core 内建")} ${counts.builtIn} · ${t("空间扩展")} ${counts.extensionEnabled}`}
                    </p>
                  </button>

                  <button
                    type="button"
                    className={`${styles.overviewCell} ${styles.overviewInteractive}`}
                    data-active={groupFilter === "pending" ? "true" : undefined}
                    onClick={() => setGroupFilter(prev => (prev === "pending" ? "all" : "pending"))}
                  >
                    <span className={styles.overviewLabel}>{t("待启用 / 暂停")}</span>
                    <div className={styles.overviewMetricRow}>
                      <span className={styles.overviewValue}>{counts.pending}</span>
                      <span className={styles.overviewUnit}>{t("项")}</span>
                    </div>
                    <p className={styles.overviewHint}>{t("已实现扩展模块，可按需启用或调整配置")}</p>
                  </button>

                  <button
                    type="button"
                    className={`${styles.overviewCell} ${styles.overviewInteractive}`}
                    data-active={groupFilter === "unimplemented" ? "true" : undefined}
                    onClick={() => setGroupFilter(prev => (prev === "unimplemented" ? "all" : "unimplemented"))}
                  >
                    <span className={styles.overviewLabel}>{t("规划未实现")}</span>
                    <div className={styles.overviewMetricRow}>
                      <span className={styles.overviewValue}>{counts.unimplemented}</span>
                      <span className={styles.overviewUnit}>{t("项")}</span>
                    </div>
                    <p className={styles.overviewHint}>{t("仅登记扩展点，尚无可执行模块")}</p>
                  </button>
                </section>

                {!canManage && (
                  <div className={styles.readonlyNotice} role="status">
                    <Info size={14} aria-hidden="true" />
                    <span>{t("当前账号只有查看权限")}：{t("启用、暂停、停用与升级需要「经营空间能力治理」权限。")}</span>
                  </div>
                )}

                {/* 工具条：搜索 + 真实计数分段筛选 + 右侧卡片/列表切换 */}
                <div className={styles.toolbar}>
                  <div className={styles.toolbarLeft}>
                    <div className={styles.searchWrap}>
                      <SearchField
                        label={t("搜索能力名称")}
                        placeholder={t("搜索能力名称或编码")}
                        value={keyword}
                        onValueChange={setKeyword}
                        onClear={() => setKeyword("")}
                      />
                    </div>
                    <Segmented
                      aria-label={t("状态")}
                      value={groupFilter}
                      onChange={value => setGroupFilter(value as CapabilityGroupFilter)}
                      options={[
                        { value: "all", label: `${t("全部")} ${counts.total}` },
                        { value: "enabled", label: `${t("已启用")} ${counts.enabled}` },
                        { value: "pending", label: `${t("待启用")} ${counts.pending}` },
                        { value: "unimplemented", label: `${t("未实现")} ${counts.unimplemented}` },
                      ]}
                    />
                  </div>
                  <div className={styles.toolbarRight}>
                    <div className={styles.viewSwitch} role="group" aria-label={t("切换视图")}>
                      <button
                        type="button"
                        className={styles.viewSwitchBtn}
                        aria-label={t("卡片视图")}
                        aria-pressed={displayMode === "cards"}
                        onClick={() => setDisplayMode("cards")}
                      >
                        <LayoutGrid size={15} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className={styles.viewSwitchBtn}
                        aria-label={t("列表视图")}
                        aria-pressed={displayMode === "table"}
                        onClick={() => setDisplayMode("table")}
                      >
                        <List size={15} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                </div>

                {/* 主体：卡片视图或列表视图 */}
                {displayMode === "cards" ? (
                  filteredCapabilities.length > 0 ? (
                    <div className={styles.cardGrid}>
                      {filteredCapabilities.map(row => {
                        const status = stateMeta[row.state];
                        const configurable = row.implemented && row.applicable && !row.providedByCore;
                        const disabledReason = disabledConfigureReason(row);
                        const versionText = row.instance?.implementationVersion
                          ?? row.definition.implementationVersion
                          ?? t("待实现");
                        const dependencyText = row.definition.dependsOn.length
                          ? capabilityNames(row.definition.dependsOn)
                          : t("无");
                        const configCountText = row.definition.configSchema.length
                          ? `${row.definition.configSchema.length} ${t("项")}`
                          : t("无");
                        const mutedCard = !row.implemented || !row.applicable;

                        return (
                          <article
                            key={row.definition.code}
                            className={styles.card}
                            data-muted={mutedCard ? "true" : undefined}
                          >
                            <div className={styles.cardBody}>
                              <div className={styles.cardHeader}>
                                <div className={styles.cardTitleGroup}>
                                  <h3 className={styles.cardTitle}>{t(row.definition.label)}</h3>
                                  <div className={styles.cardSubtitle}>
                                    <span className={row.requiredForCategory ? styles.requiredDot : undefined}>
                                      {positioningLabel(row)}
                                    </span>
                                    {!row.applicable && <span>· {t("不适用于当前品类")}</span>}
                                    {row.applicable && !row.declaredByCategory && <span>· {t("本品类未声明")}</span>}
                                  </div>
                                  <span className={styles.cardCode}>{row.definition.code}</span>
                                </div>
                                <DataTableStatus variant={status.variant} tone={status.tone}>
                                  {t(status.label)}
                                </DataTableStatus>
                              </div>

                              <div className={styles.factsGrid}>
                                <div className={styles.factCell}>
                                  <span className={styles.factLabel}>{t("实现版本")}</span>
                                  <span
                                    className={`${styles.factValue} ${!row.implemented ? styles.factValueMuted : ""}`}
                                    title={versionText}
                                  >
                                    {versionText}
                                  </span>
                                </div>
                                <div className={styles.factCell}>
                                  <span className={styles.factLabel}>{t("配置项")}</span>
                                  <span
                                    className={`${styles.factValue} ${row.definition.configSchema.length === 0 ? styles.factValueMuted : ""}`}
                                  >
                                    {configCountText}
                                  </span>
                                </div>
                                <div className={styles.factCell}>
                                  <span className={styles.factLabel}>{t("依赖")}</span>
                                  <span
                                    className={`${styles.factValue} ${row.definition.dependsOn.length === 0 ? styles.factValueMuted : ""}`}
                                    title={dependencyText}
                                  >
                                    {dependencyText}
                                  </span>
                                </div>
                              </div>

                              {(row.definition.conflictsWith.length > 0 || row.upgradeAvailable) && (
                                <div className={styles.cardMetaNotes}>
                                  {row.definition.conflictsWith.length > 0 && (
                                    <p className={styles.metaNote}>
                                      {t("互斥")}：{capabilityNames(row.definition.conflictsWith)}
                                    </p>
                                  )}
                                  {row.upgradeAvailable && (
                                    <p className={styles.upgradeNote}>
                                      {t("可升级到")} {row.definition.implementationVersion}
                                    </p>
                                  )}
                                </div>
                              )}
                            </div>

                            <footer className={styles.cardFooter}>
                              <Button
                                type="text"
                                size="small"
                                className={styles.subtleBtn}
                                icon={<History size={13} aria-hidden="true" />}
                                onClick={() => inspectAudit(row.definition.code)}
                              >
                                {t("审计")}
                              </Button>

                              <div className={styles.footerActions}>
                                {row.upgradeAvailable && (
                                  <Button
                                    size="small"
                                    icon={<ArrowUpCircle size={13} aria-hidden="true" />}
                                    loading={upgrade.isPending}
                                    disabled={!canManage}
                                    onClick={() => {
                                      void executeUpgrade(row).catch(() => undefined);
                                    }}
                                  >
                                    {t("升级")}
                                  </Button>
                                )}
                                {configurable ? (
                                  disabledReason ? (
                                    <Tooltip title={disabledReason}>
                                      <span tabIndex={0}>
                                        <Button
                                          size="small"
                                          icon={<Settings2 size={13} aria-hidden="true" />}
                                          disabled
                                        >
                                          {t("状态与配置")}
                                        </Button>
                                      </span>
                                    </Tooltip>
                                  ) : (
                                    <Button
                                      size="small"
                                      icon={<Settings2 size={13} aria-hidden="true" />}
                                      onClick={() => openEditor(row)}
                                    >
                                      {t("状态与配置")}
                                    </Button>
                                  )
                                ) : (
                                  <span className={styles.footerHint}>
                                    {row.providedByCore
                                      ? t("随业务规则配置")
                                      : !row.implemented
                                        ? t("仅登记扩展点")
                                        : t("当前品类不适用")}
                                  </span>
                                )}
                              </div>
                            </footer>
                          </article>
                        );
                      })}
                    </div>
                  ) : (
                    <div className={styles.emptyCard}>
                      <EmptyScene
                        scene="search"
                        compact
                        title={t("未找到匹配的能力")}
                        description={t("可调整搜索关键词或切换状态筛选查看全部空间能力。")}
                        action={
                          <Button onClick={() => { setKeyword(""); setGroupFilter("all"); }}>
                            {t("查看全部")}
                          </Button>
                        }
                      />
                    </div>
                  )
                ) : (
                  <Table<WorkspaceCapabilityView>
                    rowKey={(row) => row.definition.code}
                    onRefresh={() => overview.refetch()}
                    loading={overview.isLoading}
                    refreshing={overview.isFetching}
                    dataSource={filteredCapabilities}
                    pagination={{ defaultPageSize: 20 }}
                    scroll={{ x: 1080 }}
                    columns={[
                      {
                        title: t("能力"),
                        fixed: "left",
                        render: (_, row) => (
                          <DataTableText primary={t(row.definition.label)} secondary={row.definition.code} />
                        ),
                      },
                      {
                        title: t("当前品类定位"),
                        render: (_, row) => (
                          <div className={styles.tableCellStack}>
                            <span>{positioningLabel(row)}</span>
                            {!row.applicable && <span className={styles.tableSubtle}>{t("不适用于当前品类")}</span>}
                            {row.applicable && !row.declaredByCategory && (
                              <span className={styles.tableSubtle}>{t("本品类未声明")}</span>
                            )}
                          </div>
                        ),
                      },
                      {
                        title: t("状态"),
                        render: (_, row) => {
                          const status = stateMeta[row.state];
                          return (
                            <DataTableStatus variant={status.variant} tone={status.tone}>
                              {t(status.label)}
                            </DataTableStatus>
                          );
                        },
                      },
                      {
                        title: t("依赖 / 互斥"),
                        render: (_, row) => (
                          <div className={styles.tableCellStack}>
                            {row.definition.dependsOn.length ? (
                              <span>{t("依赖")}：{capabilityNames(row.definition.dependsOn)}</span>
                            ) : (
                              <span className={styles.tableSubtle}>{t("无依赖")}</span>
                            )}
                            {row.definition.conflictsWith.length > 0 && (
                              <span className={styles.tableSubtle}>
                                {t("互斥")}：{capabilityNames(row.definition.conflictsWith)}
                              </span>
                            )}
                          </div>
                        ),
                      },
                      {
                        title: t("版本"),
                        render: (_, row) => (
                          <div className={styles.tableCellStack}>
                            <span>
                              {row.instance?.implementationVersion ?? row.definition.implementationVersion ?? t("待实现")}
                            </span>
                            <span className={styles.tableSubtle}>
                              {t("配置")}：{row.instance?.configVersion ?? "-"}
                            </span>
                            {row.upgradeAvailable && (
                              <span className={styles.upgradeNote}>
                                {t("可升级到")} {row.definition.implementationVersion}
                              </span>
                            )}
                          </div>
                        ),
                      },
                      {
                        title: t("配置"),
                        render: (_, row) =>
                          row.definition.configSchema.length ? (
                            <div className={styles.tableCellStack}>
                              {row.definition.configSchema.map((field) => (
                                <span key={field.key} className={styles.tableSubtle}>
                                  {t(field.label)}：{configValue(row.instance?.config?.[field.key])}
                                </span>
                              ))}
                            </div>
                          ) : (
                            <span className={styles.tableSubtle}>{t("无配置项")}</span>
                          ),
                      },
                      {
                        title: t("操作"),
                        fixed: "right",
                        render: (_, row) => {
                          const disabledReason = disabledConfigureReason(row);
                          const configureBtn = (
                            <Button
                              type="link"
                              size="small"
                              disabled={!canManage || !row.implemented || !row.applicable || row.providedByCore}
                              onClick={() => openEditor(row)}
                            >
                              {t("状态与配置")}
                            </Button>
                          );
                          return (
                            <div className={styles.inlineActions}>
                              {disabledReason ? (
                                <Tooltip title={disabledReason}>
                                  <span tabIndex={0}>{configureBtn}</span>
                                </Tooltip>
                              ) : configureBtn}
                              {row.upgradeAvailable && (
                                <Button
                                  type="link"
                                  size="small"
                                  loading={upgrade.isPending}
                                  disabled={!canManage}
                                  onClick={() => {
                                    void executeUpgrade(row).catch(() => undefined);
                                  }}
                                >
                                  {t("升级")}
                                </Button>
                              )}
                              <Button type="link" size="small" onClick={() => inspectAudit(row.definition.code)}>
                                {t("审计")}
                              </Button>
                            </div>
                          );
                        },
                      },
                    ]}
                  />
                )}
              </div>
            </QueryState>
          ) : (
            <QueryState loading={audits.isLoading} error={audits.error} onRetry={() => audits.refetch({ throwOnError: true })}>
              <div className={styles.root}>
                <div className={styles.auditToolbar}>
                  <div className={styles.auditScope}>
                    <span>{t("审计范围")}：</span>
                    <DataTableStatus variant="outline" tone="neutral">
                      {auditCode ? `${capabilityNameByCode(auditCode)} (${auditCode})` : t("全部能力")}
                    </DataTableStatus>
                  </div>
                  {auditCode && (
                    <Button size="small" onClick={() => setAuditCode(undefined)}>
                      {t("查看全部")}
                    </Button>
                  )}
                </div>

                {auditRows.length > 0 ? (
                  <Table
                    rowKey={(row) => `${row.code}:${row.at}:${row.action}`}
                    onRefresh={() => audits.refetch()}
                    loading={audits.isLoading}
                    refreshing={audits.isFetching}
                    dataSource={auditRows}
                    columns={[
                      { title: t("时间"), dataIndex: "at" },
                      {
                        title: t("能力"),
                        render: (_, row) => (
                          <DataTableText primary={capabilityNameByCode(row.code)} secondary={row.code} />
                        ),
                      },
                      { title: t("动作"), dataIndex: "action" },
                      {
                        title: t("状态变化"),
                        render: (_, row) => `${row.fromStatus ? t(row.fromStatus) : t("（无实例）")} → ${t(row.toStatus)}`,
                      },
                      {
                        title: t("实现 / 配置版本"),
                        render: (_, row) => `${row.implementationVersion ?? "-"} / ${row.configVersion ?? "-"}`,
                      },
                      {
                        title: t("配置快照"),
                        render: (_, row) => row.configSnapshot ? (
                          <Tooltip
                            title={<pre style={{ margin: 0, whiteSpace: "pre-wrap" }}>{JSON.stringify(row.configSnapshot, null, 2)}</pre>}
                          >
                            <Button type="link" size="small">{t("查看")}</Button>
                          </Tooltip>
                        ) : "-",
                      },
                      { title: t("原因"), dataIndex: "reason" },
                      { title: t("操作人"), dataIndex: "operator" },
                    ]}
                  />
                ) : (
                  <div className={styles.emptyCard}>
                    <EmptyScene
                      scene="empty"
                      compact
                      title={t("暂无生命周期审计记录")}
                      description={
                        auditCode
                          ? t("该能力尚未产生启用、暂停、停用或升级操作记录。")
                          : t("启用、暂停、停用或升级空间扩展能力后，变更快照与原因将自动记录于此。")
                      }
                      action={
                        auditCode ? (
                          <Button onClick={() => setAuditCode(undefined)}>{t("查看全部")}</Button>
                        ) : undefined
                      }
                    />
                  </div>
                )}
              </div>
            </QueryState>
          )}
        </ContentTransition>
      </div>

      <Drawer
        title={editing ? `${t(editing.definition.label)} · ${t("状态与配置")}` : t("状态与配置")}
        size={560}
        open={Boolean(editing)}
        destroyOnHidden
        onClose={() => editor.dismiss(() => setEditorState(undefined))}
        extra={
          <SaveButton
            label={t("保存")}
            form={lifecycleForm}
            pending={save.isPending}
            disabled={!canManage}
            onSave={editor.submit}
            onActionError={reportLifecycleError}
          />
        }
      >
        {editing && (
          <div className={styles.drawerBody}>
            <Alert
              type="info"
              showIcon
              title={t("暂停与停用会立即收回菜单入口与 API 放行")}
              description={t("已启用是唯一可用状态。暂停后该能力的接口会返回 403，历史数据不受影响。")}
            />
            <Form<LifecycleFormValues>
              form={form}
              layout="vertical"
              disabled={!canManage || save.isPending}
              {...editor.formProps}
            >
              <Form.Item name="status" label={t("目标状态")} rules={[{ required: true }]}>
                <Select
                  options={[
                    { value: "enabled", label: t("启用") },
                    { value: "paused", label: t("暂停") },
                    { value: "disabled", label: t("停用") },
                  ]}
                />
              </Form.Item>
              {editing.definition.configSchema.map((field) => (
                <ConfigField key={field.key} field={field} />
              ))}
              <Form.Item name="reason" label={t("变更原因")} rules={[{ required: true, message: t("变更能力状态必须填写原因") }]}>
                <Input.TextArea rows={3} maxLength={500} showCount placeholder={t("例如：门店已具备配送人员与车辆，开通同城配送")} />
              </Form.Item>
            </Form>
          </div>
        )}
      </Drawer>
    </CorePage>
  );
}
