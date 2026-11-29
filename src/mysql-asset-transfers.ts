/** 单车调拨复用原 Tenant/空间/库存锁与调用方幂等事务。两端范围均须当前授权，
 * 在途只新增独立占用；签收/确认返源只结束本条，原状态、其他限制及订单不改。 */
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { sqltag as sql } from "@prisma/client/runtime/library";
import type { Prisma } from "@prisma/client";
import type { RequestIdentity } from "@rental-os/platform-server/request-identity";
import type { RentalCoreFactContacts, RentalCoreFactStorage, RentalCoreFactTransaction } from "./core-fact-storage";
import { ASSET_TRANSFER_READ_CODES, type DispatchRentalAssetTransferRequest, type RentalAssetTransfer,
  type RentalAssetTransferCommand, type RentalAssetTransferEvent } from "./asset-transfers";
import { readAssetTransfers, decodeAssetTransfer, type AssetTransferRow } from "./mysql-asset-transfer-read";
import { readAssetControls } from "./mysql-asset-control-read";
import { lockRentalBusinessTenant } from "./mysql-business-fence";
import { readRentalFulfillmentAdmission } from "./mysql-fulfillment-admission";
import { ASSET_CONTROL_UNRELEASED_END, assertAssetControlCommand } from "./asset-control-policy";
import { peakReservedQuantity } from "./occupancy";
import { RentalInventoryMode } from "./contracts";
import type { ActiveReservationRow, InventoryLockTarget } from "./mysql-core-facts";

export function assertAssetTransferAuthority(identity: Partial<RequestIdentity> | undefined, tenantId: string, workspaceId: string,
  action: "read" | "dispatch" | "receive") {
  const codes = action === "read" ? ASSET_TRANSFER_READ_CODES : [`rental-core:asset:transfer:${action}`];
  if (!identity?.userId || identity.tenantId !== tenantId || identity.workspaceId !== workspaceId || !workspaceId
    || identity.isSaasAdmin || identity.audience === "client" || !Array.isArray(identity.permissions)
    || !codes.some(code => identity.permissions!.includes(code)) && !identity.permissions.includes("*"))
    throw new ForbiddenException("当前身份缺少本经营空间调拨权限");
  return identity.userId;
}
interface Dependencies<Tx extends RentalCoreFactTransaction> {
  assetWhere(tx: Tx, tenantId: string, workspaceId: string, assetId?: string): Promise<Prisma.RentalAssetWhereInput>;
  lockInventory(tenantId: string, locationId: string, targets: InventoryLockTarget[], tx: Tx): Promise<void>;
  reservations(tenantId: string, tx: Tx): Promise<ActiveReservationRow[]>;
}
export class RentalAssetTransferRepository<Tx extends RentalCoreFactTransaction> {
  constructor(private readonly store: RentalCoreFactStorage<Tx>, private readonly contacts: RentalCoreFactContacts<Tx>,
    private readonly dependencies: Dependencies<Tx>) {}
  private async scope(tenantId: string, action: "read" | "dispatch" | "receive", tx: Tx) {
    const identity = structuredClone(this.contacts.getRequestIdentity()) as Partial<RequestIdentity> | undefined;
    const workspaceId = this.contacts.getRequestWorkspaceId() ?? "", locations = structuredClone(this.contacts.getRequestLocationIds());
    const actor = assertAssetTransferAuthority(identity, tenantId, workspaceId, action);
    const current = async () => {
      assertAssetTransferAuthority(this.contacts.getRequestIdentity() as Partial<RequestIdentity>, tenantId, workspaceId, action);
      if (!isDeepStrictEqual(identity, this.contacts.getRequestIdentity()) || !isDeepStrictEqual(locations, this.contacts.getRequestLocationIds())
        || await this.contacts.resolveWorkspaceId(tx, tenantId) !== workspaceId) throw new ForbiddenException("调拨身份或经营范围已变化");
    };
    await current(); return { tenantId, workspaceId, actor, current, includes: (id: string) => locations === undefined || locations.includes(id) };
  }
  async options(tenantId: string, tx: Tx = this.store) {
    const scope = await this.scope(tenantId, "read", tx);
    const [assets, locations] = await Promise.all([
      tx.rentalAsset.findMany({ where: { tenantId, workspaceId: scope.workspaceId, itemGroup: { inventoryMode: "SERIALIZED" },
        AND: [await this.dependencies.assetWhere(tx, tenantId, scope.workspaceId)] },
        include: { itemGroup: { select: { name: true } }, location: { select: { name: true } } }, take: 10001 }),
      tx.rentalFulfillmentLocation.findMany({ where: { tenantId, workspaceId: scope.workspaceId, status: "enabled" },
        select: { id: true, name: true, capabilities: true }, take: 10001 })
    ]);
    if (assets.length > 10000 || locations.length > 10000) throw new ServiceUnavailableException("调拨选项超过读取上限");
    await scope.current(); return { assets: assets.map(row => ({ id: row.id, assetNo: row.assetNo, itemGroupName: row.itemGroup.name,
      locationId: row.locationId, locationName: row.location.name, status: row.status.toLowerCase() })),
      locations: locations.filter(row => scope.includes(row.id) && Array.isArray(row.capabilities) && row.capabilities.includes("storage"))
        .map(({ id, name }) => ({ id, name })) };
  }
  async list(tenantId: string, assetId?: string, tx: Tx = this.store) {
    const scope = await this.scope(tenantId, "read", tx);
    const assets = await tx.rentalAsset.findMany({ where: { tenantId, workspaceId: scope.workspaceId,
      AND: [await this.dependencies.assetWhere(tx, tenantId, scope.workspaceId, assetId), ...(assetId ? [{ id: assetId }] : [])] },
      select: { id: true }, take: 10001 });
    if (assets.length > 10000) throw new ServiceUnavailableException("调拨资产超过读取上限，请指定资产");
    if (assetId && !assets.length) throw new NotFoundException("调拨资产不在当前范围");
    const result = (await readAssetTransfers(tx, tenantId, scope.workspaceId, assets.map(row => row.id)))
      .filter(row => scope.includes(row.fromLocationId) && scope.includes(row.toLocationId));
    await scope.current(); return result;
  }
  async history(tenantId: string, id: string) {
    const scope = await this.scope(tenantId, "read", this.store);
    if (!(await this.list(tenantId)).some(row => row.id === id)) throw new NotFoundException("调拨不在当前读取范围");
    const rows = await this.store.$queryRaw<Array<{ body: unknown }>>(sql`SELECT body FROM rental_asset_transfer_events
      WHERE tenantId=${tenantId} AND workspaceId=${scope.workspaceId} AND transferId=${id} ORDER BY revision DESC LIMIT 200`);
    await scope.current(); return rows.map(row => (typeof row.body === "string" ? JSON.parse(row.body) : row.body) as RentalAssetTransferEvent);
  }
  private async lock(tx: Tx, tenantId: string, workspaceId: string) {
    await lockRentalBusinessTenant(tx, tenantId);
    const rows = await tx.$queryRaw<Array<{ id: string }>>(sql`SELECT id FROM business_workspaces WHERE tenantId=${tenantId} AND id=${workspaceId} FOR UPDATE`);
    if (rows.length !== 1) throw new ConflictException("调拨经营空间已变化");
  }
  private command(input: RentalAssetTransferCommand, revision: number) {
    assertAssetControlCommand(input, revision);
    if (input.confirmed !== true) throw new BadRequestException("请明确确认车辆实际调出或到达");
  }
  async dispatch(tenantId: string, value: DispatchRentalAssetTransferRequest, tx: Tx) {
    const input = structuredClone(value), scope = await this.scope(tenantId, "dispatch", tx);
    this.command(input, 0);
    if (!input.assetId || !input.fromLocationId || !input.toLocationId || input.fromLocationId === input.toLocationId)
      throw new BadRequestException("调拨资产和不同的来源/目的地点必填");
    if (!scope.includes(input.fromLocationId) || !scope.includes(input.toLocationId)) throw new ForbiddenException("调拨须具备两端地点权限");
    await this.lock(tx, tenantId, scope.workspaceId);
    const admission = await readRentalFulfillmentAdmission(tx, tenantId, scope.workspaceId,
      [input.fromLocationId, input.toLocationId].map(locationId => ({ locationId, capability: "storage" })));
    const asset = await tx.rentalAsset.findFirst({ where: { id: input.assetId, tenantId, workspaceId: scope.workspaceId,
      AND: [await this.dependencies.assetWhere(tx, tenantId, scope.workspaceId, input.assetId)] }, include: { itemGroup: true } });
    if (!asset) throw new NotFoundException("调拨车辆不在当前资产范围");
    for (const locationId of [input.fromLocationId, input.toLocationId].sort())
      await this.dependencies.lockInventory(tenantId, locationId, [{ itemGroupId: asset.itemGroupId, inventoryMode: RentalInventoryMode.Serialized }], tx);
    const current = await tx.rentalAsset.findFirst({ where: { id: asset.id, tenantId, workspaceId: scope.workspaceId } });
    if (!current || current.locationId !== input.fromLocationId || current.itemGroupId !== asset.itemGroupId || current.status !== "AVAILABLE"
      || asset.itemGroup.inventoryMode !== "SERIALIZED" || asset.itemGroup.status !== "enabled") throw new ConflictException("调出车辆的地点、状态或型号已变化");
    const at = new Date().toISOString();
    if (input.plannedArrivalAt && (!/(Z|[+-]\d{2}:\d{2})$/u.test(input.plannedArrivalAt)
      || !Number.isFinite(Date.parse(input.plannedArrivalAt)) || Date.parse(input.plannedArrivalAt) <= Date.parse(at)))
      throw new BadRequestException("预计到达须为未来的明确时点");
    const [transfers, controls, allocation, work, disposition, assets, reservations] = await Promise.all([
      readAssetTransfers(tx, tenantId, scope.workspaceId, [asset.id], true), readAssetControls(tx, tenantId, scope.workspaceId, [asset.id], true),
      tx.rentalAllocation.findFirst({ where: { assetId: asset.id, status: { in: ["pre_assigned", "locked", "allocated", "picked_up"] },
        order: { tenantId, workspaceId: scope.workspaceId } }, select: { id: true } }),
      tx.rentalWorkOrder.findFirst({ where: { tenantId, workspaceId: scope.workspaceId, assetId: asset.id,
        status: { in: ["pending", "in_progress", "pending_review"] } }, select: { id: true } }),
      tx.rentalStockDisposition.findFirst({ where: { tenantId, workspaceId: scope.workspaceId, assetId: asset.id,
        status: { in: ["blocked", "buffered"] } }, select: { id: true } }),
      tx.rentalAsset.findMany({ where: { tenantId, workspaceId: scope.workspaceId, itemGroupId: asset.itemGroupId,
        locationId: input.fromLocationId, status: { notIn: ["MAINTENANCE", "DISABLED"] } }, select: { id: true } }),
      this.dependencies.reservations(tenantId, tx)
    ]);
    if (transfers.length || controls.length || allocation || work || disposition) throw new ConflictException("车辆仍有调拨、管控、分配、养护或归还处置，不能调出");
    const same = reservations.filter(row => row.locationId === input.fromLocationId && row.itemGroupId === asset.itemGroupId);
    if (peakReservedQuantity(same, at, ASSET_CONTROL_UNRELEASED_END) > assets.length - 1)
      throw new ConflictException("调出后来源地点预约峰值容量不足，请先沿原订单流程处理");
    const after: RentalAssetTransfer = { id: `transfer_${randomUUID()}`, tenantId, workspaceId: scope.workspaceId,
      assetId: asset.id, assetNo: asset.assetNo, itemGroupId: asset.itemGroupId, itemGroupName: asset.itemGroup.name,
      fromLocationId: input.fromLocationId, fromLocationName: admission.locations.find(row => row.id === input.fromLocationId)!.name,
      toLocationId: input.toLocationId, toLocationName: admission.locations.find(row => row.id === input.toLocationId)!.name,
      status: "in_transit", dispatchedAt: at, plannedArrivalAt: input.plannedArrivalAt ? new Date(input.plannedArrivalAt).toISOString() : undefined,
      reason: input.reason.trim(), createdBy: scope.actor, revision: 1, updatedAt: at };
    await scope.current();
    await tx.$executeRaw(sql`INSERT INTO rental_asset_transfers (id,tenantId,workspaceId,assetId,activeAssetId,status,revision,dispatchedAt,endedAt,body,updatedAt)
      VALUES (${after.id},${tenantId},${scope.workspaceId},${asset.id},${asset.id},'in_transit',1,${new Date(at)},NULL,${JSON.stringify(after)},${new Date(at)})`);
    await this.event(tx, after, undefined, "dispatch", input, scope.actor); await scope.current(); return after;
  }
  async finish(tenantId: string, id: string, action: "receive" | "return_to_source", value: RentalAssetTransferCommand, tx: Tx) {
    const input = structuredClone(value), scope = await this.scope(tenantId, "receive", tx);
    await this.lock(tx, tenantId, scope.workspaceId);
    const visible = (await this.list(tenantId, undefined, tx)).find(row => row.id === id);
    if (!visible) throw new NotFoundException("调拨不在当前资产与两端地点范围");
    for (const locationId of [visible.fromLocationId, visible.toLocationId].sort())
      await this.dependencies.lockInventory(tenantId, locationId, [{ itemGroupId: visible.itemGroupId, inventoryMode: RentalInventoryMode.Serialized }], tx);
    const rows = await tx.$queryRaw<AssetTransferRow[]>(sql`SELECT * FROM rental_asset_transfers WHERE tenantId=${tenantId} AND workspaceId=${scope.workspaceId} AND id=${id} FOR UPDATE`);
    if (rows.length !== 1) throw new ConflictException("原调拨不存在");
    const before = decodeAssetTransfer(rows[0]); this.command(input, before.revision);
    if (before.status !== "in_transit") throw new ConflictException("调拨已结束，请读取原结果");
    const locationId = action === "receive" ? before.toLocationId : before.fromLocationId;
    // 实物到达不是新业务准入；停用地点仍可确认原目的地到达，不能据此授予新出租。
    const location = await tx.rentalFulfillmentLocation.findFirst({ where: { id: locationId, tenantId, workspaceId: scope.workspaceId }, select: { id: true } });
    if (!location) throw new ConflictException("原实收地点已缺失");
    const at = new Date().toISOString(), after: RentalAssetTransfer = { ...before, status: action === "receive" ? "received" : "returned",
      endedAt: at, updatedAt: at, revision: before.revision + 1 };
    await scope.current();
    const moved = await tx.rentalAsset.updateMany({ where: { id: before.assetId, tenantId, workspaceId: scope.workspaceId,
      itemGroupId: before.itemGroupId, locationId: before.fromLocationId }, data: { locationId } });
    if (moved.count !== 1) throw new ConflictException("原调拨车辆的型号或来源地点已变化");
    const changed = await tx.$executeRaw(sql`UPDATE rental_asset_transfers SET activeAssetId=NULL,status=${after.status},revision=${after.revision},
      endedAt=${new Date(at)},body=${JSON.stringify(after)},updatedAt=${new Date(at)}
      WHERE tenantId=${tenantId} AND workspaceId=${scope.workspaceId} AND id=${id} AND revision=${before.revision} AND status='in_transit'`);
    if (changed !== 1) throw new ConflictException("调拨已被其他操作推进");
    await this.event(tx, after, before, action, input, scope.actor); await scope.current(); return after;
  }
  private async event(tx: Tx, after: RentalAssetTransfer, before: RentalAssetTransfer | undefined,
    action: RentalAssetTransferEvent["action"], input: RentalAssetTransferCommand, actorUserId: string) {
    const event: RentalAssetTransferEvent = { id: randomUUID(), transferId: after.id, operationId: input.operationId,
      action, revision: after.revision, reason: input.reason.trim(), actorUserId, createdAt: after.updatedAt, before, after };
    await tx.$executeRaw(sql`INSERT INTO rental_asset_transfer_events (id,tenantId,workspaceId,transferId,revision,body,createdAt)
      VALUES (${event.id},${after.tenantId},${after.workspaceId},${after.id},${after.revision},${JSON.stringify(event)},${new Date(event.createdAt)})`);
  }
}
