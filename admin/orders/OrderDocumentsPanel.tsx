import { useRentalOrderContext, rentalOrderSessionIdentity } from "./page-context";
import { DownloadOutlined, PrinterOutlined } from "@rental-os/platform-admin/ui";
import type { RentalCategoryTerminology, RentalFundingBalance, RentalInspectionRecord, RentalInspectionTemplate, RentalOrder, RentalDocumentType } from "@rental-os/rental-core";
import { Space, Typography } from "antd";
import { ListSection, Modal, Alert, Button, Select, App } from "@rental-os/platform-admin/ui";
import { ClipboardCheck, FileText, PackageCheck, ReceiptText, type LucideIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { QueryState } from "@rental-os/platform-admin/ui";
import { useLocale } from "@rental-os/platform-admin/locale";
import styles from "./OrderDetail.module.css";

const DOCUMENT_TYPES: Array<{ value: RentalDocumentType; label: string; desc: string; icon: LucideIcon }> = [
  { value: "quote", label: "报价单", desc: "下单时冻结的商品、费率与优惠报价快照", icon: FileText },
  { value: "delivery", label: "交付清单", desc: "取件交付商品明细与实际分配资产清单", icon: PackageCheck },
  { value: "return", label: "归还检查单", desc: "归还验收读数、外观检查与异常记录", icon: ClipboardCheck },
  { value: "settlement", label: "结算对账单", desc: "最终应收、实收核销与押金/预授权结清凭证", icon: ReceiptText },
];

/** The server renderer escapes business values. Still constrain archived HTML
 * at the display boundary: no scripts, links, media, handlers or external CSS. */
export function safeVoucherHtml(html: string) {
  const parsed = new DOMParser().parseFromString(html, "text/html");
  const allowed = new Set(["H1", "H2", "P", "DIV", "SPAN", "STRONG", "B", "BR", "TABLE", "THEAD", "TBODY", "TR", "TH", "TD"]);
  for (const element of Array.from(parsed.body.querySelectorAll("*"))) {
    if (!allowed.has(element.tagName)) { element.remove(); continue; }
    for (const attribute of Array.from(element.attributes)) {
      if (attribute.name !== "colspan" || !/^\d{1,2}$/u.test(attribute.value)) element.removeAttribute(attribute.name);
    }
  }
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><style>body{font-family:Arial,sans-serif;padding:24px;line-height:1.6;color:#222}table{width:100%;border-collapse:collapse}th,td{border:1px solid #ccc;padding:8px;text-align:left}@media print{body{padding:0}}</style></head><body>${parsed.body.innerHTML}</body></html>`;
}

export function OrderDocumentsPanel({ order }: {
  order: RentalOrder;
  inspections: RentalInspectionRecord[];
  templates: RentalInspectionTemplate[];
  funding?: RentalFundingBalance;
  terminology?: RentalCategoryTerminology;
  money: (value: number | undefined) => string;
}) {
  const { t } = useLocale();
  const context = useRentalOrderContext();
  const rentalCoreApi = context.api;
  const queryScope = rentalOrderSessionIdentity(context.session, context.runtime.currentSessionEpoch());
  const { message } = App.useApp();
  const [selection, setSelection] = useState<{ type: RentalDocumentType; snapshotId?: string }>();
  const type = selection?.type ?? "quote";
  const document = useQuery({ queryKey: ["rental-core", "order", order.id, "document", type, selection?.snapshotId, queryScope],
    queryFn: ({ signal }) => selection?.snapshotId ? rentalCoreApi.orderDocumentVersion(order.id, type, selection.snapshotId, { signal })
    : rentalCoreApi.orderDocument(order.id, type, { signal }), enabled: Boolean(selection), refetchInterval: false, refetchOnWindowFocus: false });
  useEffect(() => {
    if (selection && !selection.snapshotId && document.data?.snapshotId && document.data.documentType === selection.type) {
      setSelection({ type: selection.type, snapshotId: document.data.snapshotId });
    }
  }, [selection, document.data]);
  const versions = useQuery({ queryKey: ["rental-core", "order", order.id, "document-versions", type, document.data?.snapshotId, queryScope],
    queryFn: ({ signal }) => rentalCoreApi.orderDocumentVersions(order.id, type, { signal }), enabled: Boolean(selection && document.data?.snapshotId) });
  const ready = document.data?.snapshotId && document.data.documentType === type && !document.isFetching && !document.error;
  const html = ready ? safeVoucherHtml(document.data!.html) : undefined;
  const download = () => {
    if (!html || !document.data?.snapshotId) return;
    const url = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
    const anchor = window.document.createElement("a");
    anchor.href = url;
    anchor.download = `${document.data.documentNo}-${document.data.snapshotId}.html`.replace(/[^\p{L}\p{N}._-]/gu, "_");
    anchor.click(); window.setTimeout(() => URL.revokeObjectURL(url), 0);
  };
  const print = () => {
    if (!html) return;
    const popup = window.open("", "_blank");
    if (!popup) { message.error(t("浏览器阻止了打印窗口，请允许后重试")); return; }
    popup.opener = null; popup.document.write(html); popup.document.close(); popup.focus(); popup.print();
  };
  return <>
    <div className={styles.panelCard}>
      <div className={styles.panelBody}>
        <ListSection title={t("客户业务凭证")}>
          <div className={styles.voucherGrid}>
            {DOCUMENT_TYPES.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.value}
                  type="button"
                  className={styles.voucherCard}
                  onClick={() => setSelection({ type: item.value })}
                >
                  <div className={styles.voucherCardHead}>
                    <span className={styles.voucherIcon} aria-hidden="true"><Icon /></span>
                    <span className={styles.voucherArrow} aria-hidden="true">→</span>
                  </div>
                  <span className={styles.voucherTitle}>{t(item.label)}</span>
                  <span className={styles.voucherDesc}>{t(item.desc)}</span>
                </button>
              );
            })}
          </div>
          <p className={styles.note}>{t("读取服务端不可变凭证版本后查看、下载或打印；不构成法定票据")}</p>
        </ListSection>
      </div>
    </div>
    <Modal title={`${t(DOCUMENT_TYPES.find(item => item.value === type)!.label)} · ${order.orderNo}`} open={Boolean(selection)} width={900}
      onCancel={() => setSelection(undefined)} destroyOnHidden footer={<Space>
        <Button onClick={() => setSelection(undefined)}>{t("关闭")}</Button>
        <Button disabled={!html} icon={<DownloadOutlined />} onClick={download}>{t("下载 HTML")}</Button>
        <Button disabled={!html} type="primary" icon={<PrinterOutlined />} onClick={print}>{t("打印")}</Button>
      </Space>}>
      <QueryState loading={document.isFetching} error={document.error}>
        {document.data && !document.data.snapshotId && <Alert type="warning" title={t("凭证尚未归档，不能打印或下载")} />}
        {ready && <>
          <Select value={document.data!.snapshotId} options={(versions.data ?? []).map(row => ({ value: row.snapshotId, label: `${row.documentNo} · ${row.snapshotAt}` }))}
            onChange={snapshotId => setSelection({ type, snapshotId })} />
          <Typography.Paragraph>{t("凭证版本")} {document.data!.snapshotId} · {t("快照时间")} {document.data!.snapshotAt}</Typography.Paragraph>
          <iframe title={t("服务端凭证预览")} sandbox="" srcDoc={html} style={{ width: "100%", height: "60vh", border: 0 }} />
        </>}
      </QueryState>
    </Modal>
  </>;
}
