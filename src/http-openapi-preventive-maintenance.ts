import { objectOf, queryParam, type ContractOperation, type SchemaObject } from "./http-openapi-contract";
import {
  PM_LEGACY_FIELDS, PM_READ_CODES, type MaintenanceBasisQuery, type MaintenanceBasisView, type MaintenanceLegacySetting,
  type MaintenanceTargetPreview, type MaintenanceTrustedReading
} from "./preventive-maintenance";

const object = (fields: Record<string, SchemaObject>) => objectOf(fields, Object.keys(fields), false);
const id: SchemaObject = { type: "string", minLength: 1, maxLength: 191 };
const number: SchemaObject = { type: "number", minimum: 0 };
const revision: SchemaObject = { type: "integer", minimum: 1, maximum: 2_000_000_000 };
const quantity: SchemaObject = { type: "integer", minimum: 1, maximum: 10_000_000 };
const instant: SchemaObject = { type: "string", format: "date-time" };
const oneOf = (...values: string[]): SchemaObject => ({ type: "string", enum: values });
const nullable = (schema: SchemaObject): SchemaObject => ({ ...schema, nullable: true });
const subjectKind = oneOf("category", "model", "asset", "lot");
const legacyFields = [...new Set(Object.values(PM_LEGACY_FIELDS).flat())];
const source = { id, revision, recordedAt: instant };
const reading: Record<keyof MaintenanceTrustedReading, SchemaObject> = {
  assetId: id, fieldCode: id, unit: id, value: number, capturedAt: instant, receivedAt: instant,
  source: object({ ...source, kind: oneOf("inspection"), orderId: id, templateId: id, templateVersion: id, correctionId: nullable(id) })
};
const target: Record<keyof MaintenanceTargetPreview, SchemaObject> = {
  kind: subjectKind, id, itemGroupId: nullable(id), locationId: nullable(id), quantity: nullable(quantity),
  unit: nullable(id), sourceRevision: nullable(revision), status: oneOf("available", "basis_insufficient")
};
const legacy: Record<keyof MaintenanceLegacySetting, SchemaObject> = {
  kind: oneOf("maintenance", "cleaning"), status: oneOf("recorded", "needs_review", "missing"),
  values: objectOf(Object.fromEntries(legacyFields.map(field => [field, number])), [], false),
  missingFields: { type: "array", items: oneOf(...legacyFields) }, invalidFields: { type: "array", items: oneOf(...legacyFields) },
  source: nullable(object(source))
};
const basis: Record<keyof MaintenanceBasisView, SchemaObject> = {
  workspaceId: id, categoryCode: id, legacySettings: { type: "array", items: object(legacy) },
  target: nullable(object(target)),
  reading: { oneOf: [
    object({ status: oneOf("recorded"), reading: object(reading) }),
    object({ status: oneOf("basis_insufficient"), reason: oneOf("missing_reading", "ambiguous_asset",
      "missing_template", "unverified_correction", "stale_reading", "missing_request") })
  ] }
};
const parameters: Record<keyof MaintenanceBasisQuery, SchemaObject> = {
  subjectKind, subjectId: id, locationId: id, unit: id, quantity, inspectionId: id, fieldCode: id,
  maxAgeDays: { type: "integer", minimum: 1, maximum: 36_500 }
};
export const RENTAL_PREVENTIVE_MAINTENANCE_SCHEMAS = { MaintenanceBasisView: object(basis) };
export const RENTAL_PREVENTIVE_MAINTENANCE_OPERATIONS: ContractOperation[] = [{
  method: "get", path: "/api/rental/v1/preventive-maintenance/basis", tag: "RentalCore", operationId: "readPreventiveMaintenanceBasis",
  summary: "核对原租户养护参数、受权对象数量单位和原检查读数", permissions: [...PM_READ_CODES],
  parameters: Object.entries(parameters).map(([name, schema]) => queryParam(name, schema)), responseSchema: "MaintenanceBasisView",
  serviceUnavailableReason: "预防养护权益或原事实读取未装配"
}];
