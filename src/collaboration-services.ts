/** Rental完成事实的显式服务读口及出站适配。只借原负责人当前读权，不把负责人变成人类调用者。
 * 凭据/连接/权益由同根service-identities租约负责；订单、地点与原收据仍由collaboration原参加者核定。 */
import { BadRequestException, ForbiddenException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { CoreEventEnvelopeSchema, CoreEventIdSchema, type CoreEventEnvelope } from "@rental-os/core-contracts/events";
import type { AutomationObservationPurpose } from "@rental-os/core-contracts/automation";
import type { CollaborationReference } from "@rental-os/core-contracts/collaboration";
import type { CoreServiceIdentityAuthority, CoreServiceOperationScope, CoreServiceOperationTarget, ServicePrincipal } from "@rental-os/core-contracts/service-identities";
import type { AutomationIdentityReader } from "@rental-os/platform-server/automation";
import type { ServiceHttpOperation } from "@rental-os/platform-server/service-identities";
import type { WebhookConnector } from "@rental-os/platform-server/external-webhooks";
import { requestFingerprint } from "@rental-os/platform-contracts/request-fingerprint";
import { RENTAL_CORE_ID } from "./core-identity";
import type { RentalCompletionSource } from "./collaboration";

type Tx = Prisma.TransactionClient;
type Member = { tenantId: string; userId: string };
/** 只冻结原Auth可变事实，角色/范围解释仍由原读取器负责；不创建账号、会话、token或委托。 */
export async function lockRentalServiceMember(tx: Tx, identities: AutomationIdentityReader<Tx>, member: Member) {
  if (!tx || "$transaction" in tx) throw new ForbiddenException("服务读取必须在原事务内");
  const tenants = await tx.$queryRaw<Array<{ status: string }>>`SELECT status FROM Tenant WHERE id=${member.tenantId} FOR UPDATE`;
  const users = await tx.$queryRaw<Array<{ roleId: string | null }>>`SELECT roleId FROM User WHERE tenantId=${member.tenantId} AND id=${member.userId} FOR UPDATE`;
  if (tenants.length !== 1 || tenants[0].status.toLowerCase() !== "active" || users.length !== 1) throw new ForbiddenException("服务负责人当前租户或账号不可用");
  const memberships = await tx.$queryRaw<Array<{ roleId: string }>>`SELECT roleId FROM UserRole WHERE userId=${member.userId} ORDER BY roleId FOR UPDATE`;
  const roles = new Set(memberships.map(row => row.roleId)); if (users[0].roleId) roles.add(users[0].roleId);
  for (const roleId of [...roles].sort()) {
    const current = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM Role WHERE tenantId=${member.tenantId} AND id=${roleId} FOR UPDATE`;
    if (current.length !== 1) throw new ForbiddenException("服务负责人角色已不可用");
    const permissions = await tx.$queryRaw<Array<{ permissionId: string }>>`SELECT permissionId FROM RolePermission WHERE roleId=${roleId} ORDER BY permissionId FOR UPDATE`;
    for (const row of permissions) await tx.$queryRaw`SELECT id FROM Permission WHERE id=${row.permissionId} FOR UPDATE`;
  }
  const user = await identities.findUserByIdInMysqlTransaction(member.userId, tx);
  if (!user || user.id !== member.userId || user.tenantId !== member.tenantId || !user.isActive || user.isSaasAdmin || user.mustChangePassword)
    throw new ForbiddenException("服务负责人当前身份不可用");
  return user;
}

const fields = ["orderId", "completedAt"] as const;
export const RentalServiceCompletionReadSchema = z.object({ eventId: CoreEventIdSchema, objectId: z.string().min(1).max(191),
  fields: z.array(z.enum(fields)).max(fields.length), purpose: z.enum(["business", "original_receipt"]).default("business") }).strict();
export function createRentalCompletionServices(input: {
  withOrder<T>(tx: Tx, member: Member, orderId: string, purpose: AutomationObservationPurpose,
    work: (value: { reference: CollaborationReference; fields: Record<string, string | null> }) => Promise<T>): Promise<T>;
  confirm(tx: Tx, principal: ServicePrincipal, event: CoreEventEnvelope, purpose: AutomationObservationPurpose): Promise<RentalCompletionSource>;
}) {
  const scopeValid = (scope: Readonly<CoreServiceOperationScope>) => {
    if (scope.coreId !== RENTAL_CORE_ID || scope.operation !== "order.settled" || scope.version !== 1
      || scope.objects.mode !== "selected" || !scope.objects.ids.length || scope.fields.some(field => !fields.includes(field as typeof fields[number])))
      throw new ForbiddenException("Rental服务只开放已选订单的完成事实字段");
  };
  const target = (objectId: string, selected: readonly string[], purpose: AutomationObservationPurpose): CoreServiceOperationTarget => ({
    coreId: RENTAL_CORE_ID, operation: "order.settled", version: 1, objectId, fields: selected, purpose });
  const authority: CoreServiceIdentityAuthority<Tx> = { coreId: RENTAL_CORE_ID,
    operations: [{ id: "order.settled", version: 1, fields }],
    async assertGrant(tx, request) {
      scopeValid(request.scope);
      if (request.scope.objects.mode !== "selected") throw new ForbiddenException();
      for (const userId of [...new Set([request.managerUserId, request.ownerUserId])].sort())
        for (const id of request.scope.objects.ids) await input.withOrder(tx, { tenantId: request.tenantId, userId }, id, "business", async () => undefined);
    },
    async assertCurrent(tx, principal, scope, current) {
      scopeValid(scope);
      if (principal.kind !== "service" || principal.audience !== "service" || current.coreId !== RENTAL_CORE_ID
        || current.operation !== scope.operation || current.version !== scope.version || !current.objectId
        || !["business", "original_receipt"].includes(current.purpose) || current.fields.some(field => !scope.fields.includes(field))
        || scope.objects.mode !== "selected" || !scope.objects.ids.includes(current.objectId)) throw new ForbiddenException("Rental服务主体或范围不符");
      await input.withOrder(tx, { tenantId: principal.tenantId, userId: principal.ownerUserId }, current.objectId, current.purpose, async () => undefined);
    }
  };
  async function readEvent(tx: Tx, principal: ServicePrincipal, id: string, purpose: AutomationObservationPurpose) {
    if (principal.kind !== "service" || principal.audience !== "service") throw new ForbiddenException("需要显式服务主体");
    const rows = await tx.$queryRaw<Array<{ envelope: unknown; fingerprint: string }>>`SELECT envelope,fingerprint FROM automation_events WHERE tenantId=${principal.tenantId} AND id=${id}`;
    if (rows.length !== 1) throw new ForbiddenException("原Rental事件不可用");
    const event = CoreEventEnvelopeSchema.parse(typeof rows[0].envelope === "string" ? JSON.parse(rows[0].envelope) : rows[0].envelope);
    if (event.tenantId !== principal.tenantId || event.id !== id || event.coreId !== RENTAL_CORE_ID || event.type !== "order.settled"
      || event.version !== 1 || requestFingerprint(event) !== rows[0].fingerprint) throw new ForbiddenException("原Rental事件不一致");
    await input.confirm(tx, principal, event, purpose); return event;
  }
  const projection = (event: CoreEventEnvelope, selected: readonly string[]) => ({ coreId: RENTAL_CORE_ID, type: event.type, version: event.version,
    object: { type: event.object.objectType, id: event.object.objectId, revision: event.object.revision },
    payload: Object.fromEntries(selected.map(field => [field, event.payload[field]])) });
  const operation: ServiceHttpOperation<Tx> = { coreId: RENTAL_CORE_ID, operation: "order.settled", version: 1,
    parse(value) {
      const parsed = RentalServiceCompletionReadSchema.safeParse(value);
      if (!parsed.success) throw new BadRequestException("Rental完成事实读取输入不符合合同");
      return { target: target(parsed.data.objectId, parsed.data.fields, parsed.data.purpose), value: parsed.data };
    },
    async invoke(tx, lease, value) {
      const parsed = RentalServiceCompletionReadSchema.parse(value);
      if (!("coreId" in lease.scope)) throw new ForbiddenException("不是Rental服务范围");
      await lease.revalidate(); await authority.assertCurrent(tx, lease.principal, lease.scope, target(parsed.objectId, parsed.fields, parsed.purpose));
      const event = await readEvent(tx, lease.principal, parsed.eventId, parsed.purpose);
      if (event.object.objectId !== parsed.objectId) throw new ForbiddenException("原事件不是指定订单");
      await lease.revalidate(); return projection(event, parsed.fields);
    }
  };
  const connector: WebhookConnector<Tx> = { id: "rental.completion", version: 1, inbound: false, outbound: true,
    events: [{ coreId: RENTAL_CORE_ID, type: "order.settled", version: 1, fields: [...fields] }],
    target(envelope, purpose) {
      if (!("coreId" in envelope.event) || envelope.event.coreId !== RENTAL_CORE_ID || envelope.event.type !== "order.settled" || envelope.event.version !== 1)
        throw new ForbiddenException("不是Rental完成事实");
      return target(envelope.event.object.id, Object.keys(envelope.event.payload), purpose);
    },
    eventTarget(event, selected, purpose) {
      if (!("coreId" in event) || event.coreId !== RENTAL_CORE_ID || event.type !== "order.settled" || event.version !== 1)
        throw new ForbiddenException("不是Rental完成事件");
      return target(event.object.objectId, selected, purpose);
    },
    async project(tx, lease, event, selected) {
      if (!("coreId" in lease.scope)) throw new ForbiddenException("不是Rental服务范围");
      await lease.revalidate(); await authority.assertCurrent(tx, lease.principal, lease.scope,
        target(event.object.objectId, selected, "original_receipt"));
      const original = await readEvent(tx, lease.principal, event.id, "original_receipt");
      if (requestFingerprint(event) !== requestFingerprint(original)) throw new ForbiddenException("不能以调用方事件替换原完成事实");
      await lease.revalidate(); return projection(original, selected);
    },
    async accept() { throw new ForbiddenException("Rental完成事实不接受入站业务写入"); },
    async readOriginalResult() { throw new ForbiddenException("出站业务结果只能由原接收方核定"); }
  };
  return { authority, operations: [operation] as const, connector, readEvent, confirm: input.confirm };
}
