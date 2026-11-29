/** 本条管控附件。原键引用与当前页面隔离；未知只观察，完成文件沿原业务ACL签发下载。 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { QueryState } from "@rental-os/platform-admin/core";
import { useLocale } from "@rental-os/platform-admin/locale";
import { ActionButton, Alert, App, FileUpload, ListSection, Table, type FileUploadItem } from "@rental-os/platform-admin/ui";
import type { RentalAssetControl } from "@rental-os/rental-core";
import type { RentalCatalogPageContext } from "./page-context";
import { createControlEvidenceRecovery } from "./asset-control-evidence-operation";
import styles from "./AssetSchedulePage.module.css";

export function AssetControlEvidencePanel({ context, control, canWrite, assertRead, format }: {
  context: RentalCatalogPageContext; control: RentalAssetControl; canWrite(): boolean; assertRead(): void; format(value?: string): string;
}) {
  const { t } = useLocale(), { message } = App.useApp(), [, redraw] = useState(0), [files, setFiles] = useState<FileUploadItem[]>([]);
  const [busy, setBusy] = useState(false), [failure, setFailure] = useState<string>(), [observed, setObserved] = useState<string>();
  const [link, setLink] = useState<{ id: string; href: string; expiresAt: number }>();
  const active = useRef(false), controller = useRef(new AbortController()), gate = useRef({ canWrite, assertRead, control }); gate.current = { canWrite, assertRead, control };
  const current = () => { if (!active.current || context.currentScopeKey() !== context.scopeKey) throw new Error("当前管控页面已失效"); gate.current.assertRead(); };
  const write = () => { current(); if (!gate.current.canWrite() || gate.current.control.status !== "active") throw new Error("当前管控不能上传新附件"); };
  useLayoutEffect(() => { active.current = true; controller.current = new AbortController(); return () => { active.current = false; controller.current.abort(); }; }, []);
  const recovery = useMemo(() => {
    let storage: Storage | undefined, locks: LockManager | undefined;
    try { storage = window.localStorage; locks = navigator.locks; } catch { /* 不可靠的浏览器状态不能开始上传。 */ }
    return createControlEvidenceRecovery({ scopeKey: context.operationScopeKey, controlId: control.id, storage, locks, api: context.api,
      assertCurrent: current, assertWrite: write, assertManage: () => { current(); if (!gate.current.canWrite()) throw new Error("当前操作不可用"); },
      changed: () => { if (active.current && context.currentScopeKey() === context.scopeKey) redraw(value => value + 1); },
      get signal() { return controller.current.signal; } });
  }, [context.api, context.operationScopeKey, context.scopeKey, context.currentScopeKey, control.id]);
  useEffect(() => { const changed = (event: StorageEvent) => { if (event.key === recovery.key || event.key === null) redraw(value => value + 1); };
    window.addEventListener("storage", changed); return () => window.removeEventListener("storage", changed); }, [recovery]);
  const query = useQuery({ queryKey: ["rental-core", "asset-control-evidence", context.scopeKey, control.id], retry: false,
    queryFn: async ({ signal }) => { current(); const result = await context.api.assetControlEvidence(control.id, { signal }); current(); return result; } });
  const state = recovery.read(), blocked = busy || state.blocked || state.unavailable || Boolean(state.pending);
  const run = async (work: () => Promise<unknown>) => {
    current(); setBusy(true); setFailure(undefined);
    try { await work(); current(); await query.refetch({ throwOnError: true }); }
    catch (error) { if (active.current && context.currentScopeKey() === context.scopeKey) { setFailure("附件操作未完成，请核对原结果"); message.error(t("附件操作未完成，请核对原结果")); } throw error; }
    finally { if (active.current && context.currentScopeKey() === context.scopeKey) setBusy(false); }
  };
  const statuses: Record<string, string> = { unknown: "尚未观察到原附件", pending_upload: "原附件尚待上传核对", freeze_pending: "原附件冻结结果待核对", failed: "原附件已明确失败", completed: "原附件已完成" };
  return <ListSection title={t("管控附件")}>
    <div className={styles.workspace}>
      {failure && <Alert type="error" title={t(failure)} />}
      {(state.blocked || state.unavailable) && <Alert type="warning" title={t("当前浏览器无法可靠保存附件原操作")} />}
      {state.pending && <Alert type="warning" title={t("请先核对原附件上传")} description={t("未知结果不自动重传；核对仅读取原操作，不签发新的上传地址。")}
        action={<ActionButton label={t("核对原附件")} disabled={busy} onAction={() => run(async () => {
          const result = await recovery.recover(); current(); setObserved(statuses[result.status] ?? "原附件上传状态待核对");
        })} />} />}
      {observed && <p className={styles.help}>{t(observed)}</p>}
      {state.pending && canWrite() && observed === statuses.freeze_pending && <ActionButton label={t("核验原冻结结果")} disabled={busy}
        onAction={() => run(async () => { const result = await recovery.recover(true); current(); setObserved(statuses[result.status] ?? "原附件上传状态待核对"); })} />}
      {canWrite() && control.status === "active" && <>
        <FileUpload label={t("选择管控附件")} description={t("图片或PDF，最多20 MiB；选择后点击上传，解除管控不会删除已完成附件。")}
          accept="image/jpeg,image/png,image/webp,application/pdf" multiple={false} maxSize={20 * 1024 * 1024} value={files} disabled={blocked}
          onChange={value => { current(); if (!blocked) { setFiles(value); setObserved(undefined); } }} />
        <ActionButton intent="upload" label={t("上传附件")} disabled={blocked || files.length !== 1 || Boolean(files[0]?.error)} onAction={() => run(async () => {
          write(); await recovery.upload(files[0].file); current(); setFiles([]); setObserved("原附件已完成");
        })} />
      </>}
      <QueryState loading={query.isLoading} error={query.error} onRetry={() => query.refetch({ throwOnError: true })}>
        <Table rowKey="id" dataSource={!query.isError ? query.data ?? [] : []} pagination={{ pageSize: 10 }} columns={[
          { title: t("文件"), dataIndex: "fileName" }, { title: t("大小"), render: (_value, row) => `${Math.ceil(row.sizeBytes / 1024)} KiB` },
          { title: t("上传者标识"), render: (_value, row) => row.uploadedBy ?? t("原履历未记录") }, { title: t("时间"), render: (_value, row) => format(row.createdAt) },
          { title: t("操作"), render: (_value, row) => <div className={styles.controls}>
            <ActionButton label={t("获取下载链接")} disabled={busy} onAction={() => run(async () => {
              const result = await context.api.downloadControlEvidence(control.id, row.id, { signal: controller.current.signal }); current();
              const target = new URL(result.downloadUrl), expiresAt = Date.parse(result.expiresAt ?? "");
              if (result.fileAssetId !== row.id || result.mode !== "provider" || target.protocol !== "https:" || target.username || target.password
                || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) throw new Error("附件下载引用不可用");
              setLink({ id: row.id, href: target.href, expiresAt });
            })} />
            {link?.id === row.id && <a href={link.href} target="_blank" rel="noopener noreferrer" onClick={event => {
              try { current(); if (link.expiresAt <= Date.now()) throw new Error("附件下载链接已过期"); }
              catch { event.preventDefault(); setLink(undefined); message.warning(t("请重新获取下载链接")); }
            }}>{t("下载附件")}</a>}
          </div> }
        ]} />
      </QueryState>
    </div>
  </ListSection>;
}
