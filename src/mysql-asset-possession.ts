import { sqltag as sql } from "@prisma/client/runtime/library";
import { z } from "zod";
import { assetProfileId } from "./asset-operating-profile";
import type { CarrierPossessionEvent } from "./asset-possession";
import type { RentalCoreFactTransaction } from "./core-fact-storage";

const carrierEvent = z.object({ id: assetProfileId, type: z.enum(["customer_signed", "customer_handoff"]), at: z.date(),
  evidence: z.unknown() });
const carrierProof = z.array(assetProfileId).min(1).max(50);
export function decodePossessionJson(input: unknown): unknown {
  if (typeof input !== "string") return input;
  try { return JSON.parse(input); } catch { return null; }
}
export async function readCarrierPossessionEvents(tx: RentalCoreFactTransaction, tenantId: string, workspaceId: string, orderId: string):
  Promise<CarrierPossessionEvent[] | null> {
  const rows = await tx.$queryRaw<unknown[]>(sql`
    SELECT id,type,occurredAt AS at,
      CASE WHEN OCTET_LENGTH(CAST(evidenceFileAssetIds AS CHAR))<=16384 THEN evidenceFileAssetIds ELSE NULL END AS evidence
    FROM rental_carrier_shipment_events
    WHERE tenantId=${tenantId} AND workspaceId=${workspaceId} AND orderId=${orderId}
      AND type IN ('customer_signed','customer_handoff') ORDER BY occurredAt,id LIMIT 3`);
  const parsed = z.array(carrierEvent).max(3).safeParse(rows);
  return parsed.success ? parsed.data.map(row => ({
    id: row.id, type: row.type, at: row.at.toISOString(), verified: carrierProof.safeParse(decodePossessionJson(row.evidence)).success
  })) : null;
}
