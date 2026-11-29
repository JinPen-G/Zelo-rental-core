/** 履约地点卡片视图与快速预览：突出营业状态、地址、营业时段、履约能力与主体归属，保留当地实时时钟与预览关闭后编辑契约。 */
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Building2,
  Clock,
  Construction,
  MapPin,
  Package,
  Store,
  Truck,
  Warehouse,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import type { RentalFulfillmentLocation } from "@rental-os/rental-core";
import type { ListCard } from "@rental-os/platform-admin/ui";
import { Button } from "@rental-os/platform-admin/native-ui";
import { CardFacts, CardSecondary, CardSection } from "@rental-os/platform-admin/ui";
import styles from "./locationCards.module.css";

const capabilitySlots: Array<{ code: RentalFulfillmentLocation["capabilities"][number]; icon: LucideIcon }> =
  [
    { code: "pickup", icon: ArrowUpFromLine },
    { code: "return", icon: ArrowDownToLine },
    { code: "storage", icon: Warehouse },
    { code: "delivery", icon: Truck },
  ];

const typeIcons: Record<string, LucideIcon> = {
  store: Store,
  warehouse: Warehouse,
  station: MapPin,
  locker: Package,
  delivery_hub: Truck,
  project_site: Construction,
};

/** 仅根据单一每日 "HH:mm-HH:mm"（可带"每天/每日/周一至周日/全年"前缀）或全天文本推导实时营业状态；其他自由格式时段按原文展示。 */
function dailyRange(hours?: string): [number, number] | "always" | undefined {
  if (!hours) return undefined;
  const text = hours.trim();
  if (/^(全天|24\s*小时|24h|00:00\s*[-–~至]\s*24:00)$/i.test(text)) return "always";
  const match =
    /^(?:(?:每天|每日|周一至周日|全年)\s*)?(\d{1,2}):(\d{2})\s*[-–~至]\s*(\d{1,2}):(\d{2})$/.exec(text);
  if (!match) return undefined;
  const [startHour, startMinute, endHour, endMinute] = match.slice(1).map(Number);
  if (
    startHour > 23 ||
    startMinute > 59 ||
    endHour > 24 ||
    endMinute > 59 ||
    (endHour === 24 && endMinute !== 0)
  ) {
    return undefined;
  }
  const start = startHour * 60 + startMinute;
  const end = endHour * 60 + endMinute;
  return start === end ? undefined : [start, end];
}

function localClock(zone: string, now: Date) {
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(now);
    const hour = Number(parts.find((part) => part.type === "hour")?.value);
    const minute = Number(parts.find((part) => part.type === "minute")?.value);
    return Number.isFinite(hour) && Number.isFinite(minute)
      ? {
          label: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
          minutes: hour * 60 + minute,
        }
      : undefined;
  } catch {
    return undefined;
  }
}

function useLiveNow() {
  const [now, setNow] = useState<Date>(() => new Date());
  useEffect(() => {
    setNow(new Date());
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

type LocationStatusState = "open" | "closed" | "enabled" | "disabled";

function resolveLocationPresence(
  row: RentalFulfillmentLocation,
  now: Date,
  t: (key: string) => string,
): {
  clock?: { label: string; minutes: number };
  state: LocationStatusState;
  label: string;
} {
  const clock = row.timezone ? localClock(row.timezone, now) : undefined;
  if (row.status !== "enabled") {
    return { clock, state: "disabled", label: t("已停用") };
  }
  const range = dailyRange(row.businessHours);
  if (!clock || !range) {
    return { clock, state: "enabled", label: t("已启用") };
  }
  const open =
    range === "always"
      ? true
      : range[0] <= range[1]
        ? clock.minutes >= range[0] && clock.minutes < range[1]
        : clock.minutes >= range[0] || clock.minutes < range[1];
  return {
    clock,
    state: open ? "open" : "closed",
    label: t(open ? "营业中" : "已打烊"),
  };
}

function LocationStatusBar({
  row,
  t,
  typeLabel,
}: {
  row: RentalFulfillmentLocation;
  t: (key: string) => string;
  typeLabel: string;
}) {
  const now = useLiveNow();
  const presence = resolveLocationPresence(row, now, t);
  const TypeIcon = typeIcons[row.type] ?? MapPin;

  return (
    <div className={styles.statusBar}>
      <div className={styles.statusLeft}>
        <span className={styles.statusPill} data-state={presence.state}>
          <span className={styles.statusDot} aria-hidden="true" />
          <span>{presence.label}</span>
        </span>
        <span className={styles.typeChip}>
          <TypeIcon aria-hidden="true" />
          <span>{typeLabel}</span>
        </span>
      </div>
      {presence.clock ? (
        <span
          className={styles.clockChip}
          title={`${t("当地时间")} · ${row.timezone}`}
          aria-label={`${t("当地时间")} ${presence.clock.label} ${row.timezone ?? ""}`}
        >
          <Clock aria-hidden="true" />
          <span>{presence.clock.label}</span>
        </span>
      ) : (
        <span className={styles.clockChip} data-unset="true">
          {t(row.timezone ? "当地时间不可用" : "未设置时区")}
        </span>
      )}
    </div>
  );
}

function LocationDetailClock({
  timezone,
  t,
}: {
  timezone?: string;
  t: (key: string) => string;
}) {
  const now = useLiveNow();
  const clock = timezone ? localClock(timezone, now) : undefined;
  if (!timezone) return <>{t("未设置时区")}</>;
  if (!clock) return <>{`${t("当地时间不可用")} · ${timezone}`}</>;
  return <span className={styles.tabular}>{`${clock.label} · ${timezone}`}</span>;
}

function formatPlace(row: RentalFulfillmentLocation) {
  return (
    row.address ||
    [row.province, row.city, row.district]
      .filter((part, index, parts): part is string => Boolean(part) && part !== parts[index - 1])
      .join(" ")
  );
}

function formatContact(row: RentalFulfillmentLocation) {
  if (row.contactName && row.contactPhone) return `${row.contactName} · ${row.contactPhone}`;
  return row.contactName || row.contactPhone || "";
}

export function locationCards({
  t,
  typeLabels,
  capabilityLabels,
  organizationNames,
  canManage,
  edit,
}: {
  t: (key: string) => string;
  typeLabels: Record<string, string>;
  capabilityLabels: Record<string, string>;
  organizationNames?: ReadonlyMap<string, string>;
  canManage: boolean;
  edit: (row: RentalFulfillmentLocation) => void;
}): ListCard<RentalFulfillmentLocation> {
  return {
    kind: "location",
    title: (row) => row.name,
    subtitle: (row) => row.code,
    status: (row) => (
      <LocationStatusBar row={row} t={t} typeLabel={t(typeLabels[row.type] ?? row.type)} />
    ),
    body: (row) => {
      const place = formatPlace(row);
      const contact = formatContact(row);
      const disabled = row.status !== "enabled";

      return (
        <div className={styles.cardContent} data-disabled={disabled ? "true" : undefined}>
          {/* 嵌入式核心运营摘要：固定 2 行地址高度 + 营业时段/联系人两列基线对齐 */}
          <div className={styles.infoPanel}>
            <address
              className={styles.address}
              data-empty={place ? undefined : "true"}
              title={place || undefined}
            >
              <MapPin aria-hidden="true" />
              <span>{place || t("地址未配置")}</span>
            </address>
            <dl className={styles.factsGrid}>
              <div className={styles.factCell}>
                <dt>{t("营业时间")}</dt>
                <dd
                  data-empty={row.businessHours ? undefined : "true"}
                  title={row.businessHours || undefined}
                >
                  {row.businessHours || t("未配置")}
                </dd>
              </div>
              <div className={styles.factCell}>
                <dt>{t("联系人")}</dt>
                <dd data-empty={contact ? undefined : "true"} title={contact || undefined}>
                  {contact || "—"}
                </dd>
              </div>
            </dl>
          </div>

          {/* 4 项履约能力横向胶囊：已开通清晰可读，未开通虚线静默，不使用删除线 */}
          <ul
            className={styles.capabilities}
            aria-label={row.capabilities.length ? t("履约能力") : `${t("履约能力")}: ${t("未配置")}`}
          >
            {capabilitySlots.map(({ code, icon: Icon }) => {
              const on = row.capabilities.includes(code);
              return (
                <li
                  key={code}
                  data-active={on ? "true" : undefined}
                  aria-hidden={on ? undefined : true}
                >
                  <Icon aria-hidden="true" />
                  <span>{t(capabilityLabels[code] ?? code)}</span>
                </li>
              );
            })}
          </ul>

          {/* 底部经营主体归属行：贴底对齐，确保同排卡片视觉基线一致 */}
          <div className={styles.operatorRow}>
            <span className={styles.operatorName} title={row.operatorName || undefined}>
              <Building2 aria-hidden="true" />
              <span>{row.operatorName || `${t("经营主体")} · ${t("未配置")}`}</span>
            </span>
            {row.operatorType ? (
              <span className={styles.operatorMode}>
                {t(row.operatorType === "partner" ? "合作商" : "自营")}
              </span>
            ) : null}
          </div>
        </div>
      );
    },
    details: (row) => {
      const place = formatPlace(row);
      const organizationName = row.organizationId
        ? (organizationNames?.get(row.organizationId) ?? t("已关联组织"))
        : t("未分配");
      const coordinates =
        row.latitude != null && row.longitude != null
          ? `${Number(row.latitude).toFixed(4)}, ${Number(row.longitude).toFixed(4)}`
          : t("未配置");

      return (
        <>
          <CardSection title={t("基本与归属")}>
            <CardFacts
              items={[
                { label: t("地点编码"), value: <span className={styles.mono}>{row.code}</span> },
                { label: t("地点类型"), value: t(typeLabels[row.type] ?? row.type) },
                { label: t("经营主体"), value: row.operatorName || t("未配置") },
                {
                  label: t("经营方式"),
                  value: row.operatorType
                    ? t(row.operatorType === "partner" ? "合作商" : "自营")
                    : "—",
                },
                { label: t("归属组织"), value: organizationName },
                { label: t("状态"), value: t(row.status === "enabled" ? "已启用" : "已停用") },
              ]}
            />
          </CardSection>
          <CardSection title={t("营业与联系")}>
            <CardFacts
              items={[
                { label: t("营业时间"), value: row.businessHours || t("未配置") },
                {
                  label: t("当地时间"),
                  value: <LocationDetailClock timezone={row.timezone} t={t} />,
                },
                { label: t("联系人"), value: row.contactName || "—" },
                {
                  label: t("联系电话"),
                  value: row.contactPhone ? (
                    <span className={styles.tabular}>{row.contactPhone}</span>
                  ) : (
                    "—"
                  ),
                },
                { label: t("坐标定位"), value: <span className={styles.tabular}>{coordinates}</span> },
              ]}
            />
            {place ? <CardSecondary>{place}</CardSecondary> : null}
          </CardSection>
        </>
      );
    },
    actions: (row, afterClose) =>
      canManage ? (
        <Button variant="secondary" size="sm" onClick={() => afterClose(() => edit(row))}>
          {t("编辑")}
        </Button>
      ) : null,
  };
}
