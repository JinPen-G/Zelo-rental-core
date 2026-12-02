import { BadRequestException, ServiceUnavailableException } from "@nestjs/common";
import { sqltag as sql } from "@prisma/client/runtime/library";
import { z } from "zod";
import { isDeepStrictEqual } from "node:util";
import { nextReceiptCostStatus, RECEIPT_COST_ACTIONS } from "./receipt-costs";
import type { RentalCoreFactTransaction } from "./core-fact-storage";

const instant = z.string().datetime({ offset: true }).refine(value => Date.parse(value) <= Date.now());

// Read original revisions by recorded time. Service dates may precede the first confirmation.
export async function confirmedCostAt<T extends { id: string; tenantId: string; workspaceId: string; revision: number;
  recordedAt: string; status: string; createdBy: string }>(tx: RentalCoreFactTransaction, kind: "receipt" | "workOrder",
  tenantId: string, workspaceId: string, id: string, value: unknown, current: T | null, parse: (body: unknown) => T) {
  const cutoff = instant.safeParse(value);
  if (!cutoff.success) throw new BadRequestException("请选择已发生且含时区的核算时点");
  const knownAt = new Date(cutoff.data).toISOString();
  const table = kind === "receipt" ? sql`rental_receipt_cost_events` : sql`rental_work_order_cost_events`;
  const rows = await tx.$queryRaw<{ revision: number; body: unknown }[]>(sql`SELECT revision,body FROM ${table}
    WHERE tenantId=${tenantId} AND workspaceId=${workspaceId} AND id=${id}
    AND JSON_UNQUOTE(JSON_EXTRACT(body,'$.after.recordedAt')) <= ${knownAt}
    ORDER BY revision DESC LIMIT 1`);
  const invalid = () => new ServiceUnavailableException("历史成本修订不完整");
  if (!rows.length) {
    if (current && current.recordedAt <= knownAt) throw invalid();
    return { knownAt, record: null };
  }
  const row = rows[0], event = typeof row.body === "string" ? JSON.parse(row.body) : row.body;
  const record = parse(event?.after);
  if (!current || record.id !== id || record.tenantId !== tenantId || record.workspaceId !== workspaceId ||
    record.createdBy !== current.createdBy || record.revision !== row.revision || row.revision > current.revision ||
    new Date(record.recordedAt).toISOString() > knownAt || (current.recordedAt <= knownAt && current.revision !== row.revision)) throw invalid();
  if (!RECEIPT_COST_ACTIONS.includes(event.action) || nextReceiptCostStatus(event.action, event.before?.status) !== record.status ||
    (row.revision === 1 ? event.before !== null : event.before?.revision !== row.revision - 1)) throw invalid();
  if (row.revision === current.revision) {
    if (!isDeepStrictEqual(record, current)) throw invalid();
  } else {
    const next = await tx.$queryRaw<{ body: unknown }[]>(sql`SELECT body FROM ${table}
      WHERE tenantId=${tenantId} AND workspaceId=${workspaceId} AND id=${id} AND revision=${row.revision + 1}`);
    const successor = typeof next[0]?.body === "string" ? JSON.parse(next[0].body) : next[0]?.body;
    if (!successor || !isDeepStrictEqual(successor.before, record) || successor.after?.revision !== row.revision + 1 ||
      !(successor.after?.recordedAt > knownAt)) throw invalid();
  }
  return { knownAt, record: record.status === "confirmed" ? record : null };
}
