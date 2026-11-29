/** Rental原结算收据的可靠完成事实与当前对象投影。无CRM导入、无订单状态重算或后台万能身份。
 * 同Tx交接可选；普通订单不开自动化照常提交，装配后事件失败使该次原事务回滚。 */
import { ForbiddenException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { isCoreVersionSupported, type CoreManifest, type CoreObjectReference } from "@rental-os/core-contracts";
import { CORE_EVENT_FORMAT, CoreEventEnvelopeSchema, registerCoreEvents, type CoreEventEnvelope } from "@rental-os/core-contracts/events";
import type { AutomationActor, AutomationObservationPurpose } from "@rental-os/core-contracts/automation";
import type { CollaborationObjectParticipant, CollaborationReference } from "@rental-os/core-contracts/collaboration";
import type { SystemUserRow } from "@rental-os/platform-contracts";
import { requestFingerprint } from "@rental-os/platform-contracts/request-fingerprint";
import type { ServicePrincipal } from "@rental-os/core-contracts/service-identities";
import { withAutomationDelegate, type AutomationIdentityReader, type AutomationEventHandoff,
  type AutomationEventCommitAuthority } from "@rental-os/platform-server/automation";
import type { PlatformCoreAccess } from "@rental-os/platform-core-host";
import { PlatformPrincipalAuthority } from "@rental-os/platform-server/principal";
import { getRequestIdentity } from "@rental-os/platform-server/request-identity";
import { rentalCorePermissionCodes } from "./permissions";
import { RENTAL_CORE_ID, RENTAL_CORE_VERSION, RENTAL_WORKSPACE_CONTAINER_TYPE } from "./core-identity";
import { RENTAL_DATA_READABLE } from "./data";
import { requestRentalOrderVisibilityWhere } from "./mysql-core-facts";
import { resolveUserBusinessLocationScope } from "./business-location-scope";
import { memberProjectionKey } from "./application-member-authority";
import type { RentalReceiptCommitted } from "./mysql-idempotency";
import { createRentalCompletionServices, lockRentalServiceMember } from "./collaboration-services";
export { RentalServiceCompletionReadSchema } from "./collaboration-services";

type Tx = Prisma.TransactionClient;
type Member = { tenantId: string; userId: string };
type Receipt = { id: string; tenantId: string; workspaceId: string; orderId: string | null; action: string;
  idempotencyKey: string; requestHash: string; status: string; response: unknown };
const json = (value: unknown): unknown => typeof value === "string" ? JSON.parse(value) : value;
const iso = (value: unknown): string | null => {
  if (!(typeof value === "string" || value instanceof Date)) return null;
  const date = new Date(value); return Number.isFinite(date.getTime()) ? date.toISOString() : null;
};
const allowed = (user: SystemUserRow, permission: string) => user.permissions.includes("*") || user.permissions.includes(permission);
export interface RentalCompletionSource {
  reference: CoreObjectReference; eventId: string; receipt: { type: string; id: string }; occurredAt: string; factsHash: string;
}
export function createRentalServiceCompletion(input: {
  manifest: CoreManifest; identities: AutomationIdentityReader<Tx>; access: PlatformCoreAccess<Tx>;
  /** 同一Rental Auth仓储的正式可信空间投影；委托来自原Automation规则，不构造会话。 */
  workspacePrincipals: { resolveTrustedWorkspacePrincipal(binding: { tenantId: string; userId: string; workspaceId: string }, transaction: Tx):
    Promise<{ user: SystemUserRow; tenantUser: SystemUserRow; workspaceId: string; hasWorkspaces: boolean; workspaceValid: boolean } | undefined> };
  handoff(): AutomationEventHandoff<Tx>;
}) {
  if (input.manifest.id !== RENTAL_CORE_ID || input.manifest.version !== RENTAL_CORE_VERSION) throw new Error("rental_completion_manifest_mismatch");
  const events = registerCoreEvents([{ manifest: input.manifest, contribution: { coreId: RENTAL_CORE_ID, implementationVersion: RENTAL_CORE_VERSION,
    events: [{ type: "order.settled", version: 1, title: "租赁服务已完成", objectType: "order", ordering: "unordered",
      readPermissions: [{ resource: "order", action: "view" }], fields: [
        { id: "orderId", type: "text", maxLength: 191, required: true, nullable: false },
        { id: "completedAt", type: "text", maxLength: 32, required: true, nullable: false }
      ] }] } }]);
  const definition = { coreId: RENTAL_CORE_ID, implementationVersion: RENTAL_CORE_VERSION, objectType: "order",
    containerType: RENTAL_WORKSPACE_CONTAINER_TYPE, fields: ["status", "completedAt"] };
  async function original(tx: Tx, tenantId: string, id: string): Promise<Receipt> {
    const rows = await tx.$queryRaw<Receipt[]>`SELECT id,tenantId,workspaceId,orderId,action,idempotencyKey,requestHash,status,response
      FROM rental_order_idempotency_records WHERE tenantId=${tenantId} AND id=${id} FOR UPDATE`;
    const value = rows[0];
    if (rows.length !== 1 || value.action !== "order.settle" || value.status !== "succeeded" || !value.orderId
      || value.requestHash !== requestFingerprint({ orderId: value.orderId })) throw new Error("rental_original_settlement_unavailable");
    return value;
  }
  function envelope(receipt: Receipt): CoreEventEnvelope {
    const value = json(receipt.response);
    if (!value || typeof value !== "object" || !("id" in value) || !("tenantId" in value) || !("status" in value)
      || !("completedAt" in value) || value.id !== receipt.orderId || value.tenantId !== receipt.tenantId || value.status !== "completed")
      throw new Error("rental_original_settlement_facts_invalid");
    const completedAt = iso(value.completedAt);
    if (!completedAt) throw new Error("rental_completion_time_missing");
    const id = `rental-settled:${requestFingerprint([receipt.tenantId, receipt.workspaceId, receipt.id])}`;
    return CoreEventEnvelopeSchema.parse({ format: CORE_EVENT_FORMAT, id, tenantId: receipt.tenantId, coreId: RENTAL_CORE_ID,
      coreVersion: RENTAL_CORE_VERSION, type: "order.settled", version: 1,
      object: { tenantId: receipt.tenantId, coreId: RENTAL_CORE_ID, objectType: "order", objectId: receipt.orderId,
        container: { type: RENTAL_WORKSPACE_CONTAINER_TYPE, id: receipt.workspaceId }, revision: completedAt, sequence: null },
      occurredAt: completedAt, rootEventId: id, causeEventId: null, depth: 0, payload: { orderId: receipt.orderId, completedAt } });
  }
  const authority: AutomationEventCommitAuthority<Tx> = { async confirm(tx, value, reference) {
    if (!reference || requestFingerprint(envelope(await original(tx, value.tenantId, reference))) !== requestFingerprint(value))
      throw new Error("rental_original_settlement_event_mismatch");
  } };
  async function core(tx: Tx, actor: Member, user: SystemUserRow, purpose: AutomationObservationPurpose) {
    if (user.id !== actor.userId || user.tenantId !== actor.tenantId || !user.isActive || user.mustChangePassword || user.isSaasAdmin)
      throw new ForbiddenException("Rental当前订单读取权不可用");
    if (purpose === "business") {
      await input.access.requireMember(tx, user, RENTAL_CORE_ID); await input.access.requireBusinessAdmission(tx, RENTAL_CORE_ID);
    } else {
      const assigned = await tx.$queryRaw<Array<{ state: string }>>`SELECT state FROM platform_member_core_assignments
        WHERE tenant_id=${actor.tenantId} AND core_id=${RENTAL_CORE_ID} AND user_id=${actor.userId} FOR UPDATE`;
      if (assigned[0]?.state !== "assigned") throw new ForbiddenException("Rental原结果读取成员资格已撤回");
    }
  }
  async function withWorkspace<T>(tx: Tx, actor: AutomationActor, workspaceId: string, purpose: AutomationObservationPurpose,
    work: (user: SystemUserRow) => Promise<T>): Promise<T> {
    return withAutomationDelegate(tx, input.identities, actor, tenantUser => withWorkspaceMember(tx, actor, tenantUser, workspaceId, purpose, work));
  }
  async function withWorkspaceMember<T>(tx: Tx, actor: Member, tenantUser: SystemUserRow, workspaceId: string,
    purpose: AutomationObservationPurpose, work: (user: SystemUserRow) => Promise<T>): Promise<T> {
      await core(tx, actor, tenantUser, purpose);
      const members = await tx.$queryRaw<Array<{ roleId: string | null }>>`SELECT roleId FROM workspace_members
        WHERE tenantId=${actor.tenantId} AND workspaceId=${workspaceId} AND userId=${actor.userId} FOR UPDATE`;
      const workspaces = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM business_workspaces
        WHERE tenantId=${actor.tenantId} AND id=${workspaceId} FOR UPDATE`;
      if (members.length !== 1 || workspaces.length !== 1) throw new ForbiddenException("原经营空间或成员不可用");
      if (members[0].roleId) {
        const roleId = members[0].roleId;
        const roles = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM Role WHERE tenantId=${actor.tenantId} AND id=${roleId} FOR UPDATE`;
        if (roles.length !== 1) throw new ForbiddenException("空间角色不属于当前租户");
        const permissions = await tx.$queryRaw<Array<{ permissionId: string }>>`SELECT permissionId FROM RolePermission WHERE roleId=${roleId} ORDER BY permissionId FOR UPDATE`;
        for (const row of permissions) await tx.$queryRaw`SELECT id FROM Permission WHERE id=${row.permissionId} FOR UPDATE`;
      }
      const current = await input.workspacePrincipals.resolveTrustedWorkspacePrincipal({ ...actor, workspaceId }, tx);
      if (!current || !current.workspaceValid || !allowed(current.user, "rental-os:order:view")) throw new ForbiddenException("当前空间订单不可读");
      const binding = await input.access.binding(tx, { tenantId: actor.tenantId, coreId: RENTAL_CORE_ID,
        container: { type: RENTAL_WORKSPACE_CONTAINER_TYPE, id: workspaceId } });
      if (!binding || !isCoreVersionSupported(binding.dataVersion, RENTAL_DATA_READABLE)) throw new ForbiddenException("原Rental绑定数据不可读");
      const fingerprint = memberProjectionKey(current.user), result = await work(current.user);
      const after = await input.workspacePrincipals.resolveTrustedWorkspacePrincipal({ ...actor, workspaceId }, tx);
      if (!after || memberProjectionKey(after.user) !== fingerprint) throw new ForbiddenException("当前空间角色或范围已变化");
      return result;
  }
  const withOrder = async <T>(tx: Tx, tenantId: string, user: SystemUserRow, reference: CollaborationReference,
    purpose: AutomationObservationPurpose, intent: "link" | "read" | "execute", fields: readonly string[],
    work: (current: { reference: CollaborationReference; fields: Record<string, string | null> }) => Promise<T>) => {
    const workspaceId = reference.container!.id;
    if (intent === "link" && !allowed(user, "rental-os:order:operate")) throw new ForbiddenException("显式关联需要原订单操作权限");
    const configured = user.locationScope ?? { mode: "selected" as const, locationIds: [] };
    const locations = await resolveUserBusinessLocationScope(user, workspaceId, configured, tx);
    const visibility = requestRentalOrderVisibilityWhere({ getRequestDataScope: () => user.dataScope,
      getRequestLocationIds: () => locations.mode === "all" ? undefined : locations.locationIds, getRequestUserId: () => user.id });
    const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM rental_orders
      WHERE tenantId=${tenantId} AND workspaceId=${workspaceId} AND id=${reference.objectId} FOR UPDATE`;
    if (locked.length !== 1) throw new ForbiddenException("原订单不存在或不可读");
    const row = await tx.rentalOrder.findFirst({ where: { tenantId, workspaceId, id: reference.objectId, ...visibility },
      select: { id: true, status: true, completedAt: true, updatedAt: true } });
    if (!row) throw new ForbiddenException("原订单不在当前对象或门店范围");
    const revision = iso(row.completedAt ?? row.updatedAt)!;
    if (purpose === "business" && intent !== "read" && revision !== reference.revision)
      throw new ForbiddenException("原订单依据已变化，请重新确认引用");
    const values = { status: row.status.toLowerCase(), completedAt: iso(row.completedAt) };
    return work({ reference: { ...reference, revision }, fields: Object.fromEntries(fields.map(field => [field, values[field as keyof typeof values]])) });
  };
  const object: CollaborationObjectParticipant<Tx> = { ...definition,
    withObject: (tx, request, work) => {
      const reference = request.reference, workspaceId = reference.container?.id;
      if (reference.coreId !== RENTAL_CORE_ID || reference.objectType !== "order" || reference.tenantId !== request.actor.tenantId
        || reference.container?.type !== RENTAL_WORKSPACE_CONTAINER_TYPE || !workspaceId
        || request.fields.some(field => !definition.fields.includes(field))) throw new ForbiddenException("Rental对象投影不符合原范围");
      return withWorkspace(tx, request.actor, workspaceId, request.purpose, user =>
        withOrder(tx, request.actor.tenantId, user, reference, request.purpose, request.intent, request.fields, work));
    }
  };
  async function completion(tx: Tx, tenantId: string, value: CoreEventEnvelope) {
    if (value.tenantId !== tenantId || value.coreId !== RENTAL_CORE_ID) throw new ForbiddenException("原完成事件不属于当前范围");
    const rows = await tx.$queryRaw<Array<{ receiptReference: string | null }>>`SELECT receiptReference FROM automation_events
      WHERE tenantId=${tenantId} AND id=${value.id}`;
    if (!rows[0]?.receiptReference) throw new ForbiddenException("原完成事件没有业务收据");
    const receipt = await original(tx, tenantId, rows[0].receiptReference), full = envelope(receipt);
    if (requestFingerprint({ ...full, payload: {} }) !== requestFingerprint({ ...value, payload: {} })
      || Object.keys(full.payload).some(key => full.payload[key] !== value.payload[key])) throw new ForbiddenException("原完成事件投影已撤回或不一致");
    const { sequence: _sequence, ...reference } = full.object;
    return { full, receipt, reference: reference as CollaborationReference };
  }
  function completionResult(full: CoreEventEnvelope, receipt: Receipt, reference: CollaborationReference,
    fields: Record<string, unknown>): RentalCompletionSource {
    if (fields.status !== "completed" || fields.completedAt !== full.occurredAt)
      throw new ForbiddenException("原完成事实目前不可确认");
    return { reference, eventId: full.id, receipt: { type: "rental.order-settle", id: receipt.id }, occurredAt: full.occurredAt,
      factsHash: requestFingerprint(full) };
  }
  async function confirm(tx: Tx, actor: AutomationActor, value: CoreEventEnvelope, purpose: AutomationObservationPurpose): Promise<RentalCompletionSource> {
    const { full, receipt, reference } = await completion(tx, actor.tenantId, value);
    return object.withObject(tx, { actor, reference: reference as CollaborationReference, purpose, intent: "read", fields: definition.fields }, async current => {
      return completionResult(full, receipt, reference, current.fields);
    });
  }
  // 服务负责人只提供当前委托读权；不构造AutomationActor、CorePrincipal或人类ALS。
  const withServiceOrder = async <T>(tx: Tx, member: Member, orderId: string, purpose: AutomationObservationPurpose,
    work: (current: { reference: CollaborationReference; fields: Record<string, string | null> }) => Promise<T>) => {
    const tenantUser = await lockRentalServiceMember(tx, input.identities, member);
    const rows = await tx.$queryRaw<Array<{ workspaceId: string }>>`SELECT workspaceId FROM rental_orders
      WHERE tenantId=${member.tenantId} AND id=${orderId}`;
    if (rows.length !== 1) throw new ForbiddenException("服务订单不属于当前租户");
    const workspaceId = rows[0].workspaceId;
    return withWorkspaceMember(tx, member, tenantUser, workspaceId, purpose, async user => {
      const result = await withOrder(tx, member.tenantId, user, { tenantId: member.tenantId, coreId: RENTAL_CORE_ID,
        objectType: "order", objectId: orderId, container: { type: RENTAL_WORKSPACE_CONTAINER_TYPE, id: workspaceId }, revision: "current" },
        purpose, "read", definition.fields, work);
      await core(tx, member, await lockRentalServiceMember(tx, input.identities, member), purpose);
      return result;
    });
  };
  const confirmService = async (tx: Tx, principal: ServicePrincipal, value: CoreEventEnvelope,
    purpose: AutomationObservationPurpose): Promise<RentalCompletionSource> => {
    if (principal.kind !== "service" || principal.audience !== "service") throw new ForbiddenException("需要显式服务主体");
    const { full, receipt, reference } = await completion(tx, principal.tenantId, value);
    return withServiceOrder(tx, { tenantId: principal.tenantId, userId: principal.ownerUserId }, reference.objectId, purpose,
      async current => completionResult(full, receipt, reference, current.fields));
  };
  const services = createRentalCompletionServices({ withOrder: withServiceOrder, confirm: confirmService });
  const committed: RentalReceiptCommitted<Tx> = async (tx, receipt) => {
    if (receipt.action !== "order.settle") return;
    const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM rental_order_idempotency_records
      WHERE tenantId=${receipt.tenantId} AND workspaceId=${receipt.workspaceId} AND action=${receipt.action} AND idempotencyKey=${receipt.key}`;
    if (rows.length !== 1) throw new Error("rental_committed_receipt_missing");
    const value = await original(tx, receipt.tenantId, rows[0].id);
    await input.handoff().append(tx, envelope(value), value.id);
  };
  const principals = new PlatformPrincipalAuthority<Tx>({ async findUserById(id, tx) {
    const identity = getRequestIdentity(), workspaceId = identity?.accessSession?.workspaceId ?? identity?.workspaceId;
    if (!tx || !identity?.tenantId || identity.userId !== id || identity.audience !== "operator" || !workspaceId)
      throw new ForbiddenException("协作管理需要原运营会话当前经营空间");
    const actor: AutomationActor = { tenantId: identity.tenantId, userId: id, audience: "operator" };
    return withWorkspace(tx, actor, workspaceId, "original_receipt", async workspaceUser => {
      const tenantUser = await input.identities.findUserByIdInMysqlTransaction(id, tx);
      if (!tenantUser) throw new ForbiddenException("当前原租户成员不可用");
      // 只补当前真实空间投影的正式目录码；原行业动作仍核原码及该对象空间。
      return { ...tenantUser, permissions: [...new Set([...tenantUser.permissions,
        ...rentalCorePermissionCodes({ tenantUser, workspaceUser, workspaceId, audience: "operator" })])] };
    });
  } });
  return { manifest: input.manifest, events, authority, definition, object, services,
    trigger: { coreId: RENTAL_CORE_ID, type: "order.settled", version: 1 }, committed, confirm, principals,
    assertAccess: (tx: Tx, actor: AutomationActor, purpose: AutomationObservationPurpose) =>
      withAutomationDelegate(tx, input.identities, actor, user => core(tx, actor, user, purpose)),
    async eventFields(tx: Tx, actor: AutomationActor, value: CoreEventEnvelope, purpose: AutomationObservationPurpose) {
      await confirm(tx, actor, value, purpose); return ["orderId", "completedAt"];
    }
  };
}
