-- 单件资产在途及逐修订事件。原幂等账同事务提交，原 schema 和已应用 SQL 不变。
CREATE TABLE `rental_asset_transfers` (
  `id` VARCHAR(191) COLLATE utf8mb4_bin NOT NULL,
  `tenantId` VARCHAR(191) NOT NULL,
  `workspaceId` VARCHAR(191) NOT NULL,
  `assetId` VARCHAR(191) NOT NULL,
  `activeAssetId` VARCHAR(191) NULL,
  `status` VARCHAR(32) NOT NULL,
  `revision` INTEGER NOT NULL,
  `dispatchedAt` DATETIME(3) NOT NULL,
  `endedAt` DATETIME(3) NULL,
  `body` JSON NOT NULL,
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `rental_asset_transfers_active_key` (`activeAssetId`),
  INDEX `rental_asset_transfers_scope_asset_idx` (`tenantId`, `workspaceId`, `assetId`, `status`),
  CONSTRAINT `rental_asset_transfers_workspace_fkey` FOREIGN KEY (`workspaceId`) REFERENCES `business_workspaces` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `rental_asset_transfers_asset_fkey` FOREIGN KEY (`assetId`) REFERENCES `rental_assets` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `rental_asset_transfers_active_fkey` FOREIGN KEY (`activeAssetId`) REFERENCES `rental_assets` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `rental_asset_transfers_revision_check` CHECK (`revision` >= 1),
  CONSTRAINT `rental_asset_transfers_status_check` CHECK (`status` IN ('in_transit','received','returned')),
  CONSTRAINT `rental_asset_transfers_active_check` CHECK ((`status`='in_transit' AND `activeAssetId` IS NOT NULL AND `activeAssetId`=`assetId` AND `endedAt` IS NULL)
    OR (`status` IN ('received','returned') AND `activeAssetId` IS NULL AND `endedAt` IS NOT NULL AND `endedAt`>=`dispatchedAt`))
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `rental_asset_transfer_events` (
  `id` VARCHAR(191) COLLATE utf8mb4_bin NOT NULL,
  `tenantId` VARCHAR(191) NOT NULL,
  `workspaceId` VARCHAR(191) NOT NULL,
  `transferId` VARCHAR(191) COLLATE utf8mb4_bin NOT NULL,
  `revision` INTEGER NOT NULL,
  `body` JSON NOT NULL,
  `createdAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `rental_asset_transfer_events_revision_key` (`transferId`, `revision`),
  CONSTRAINT `rental_asset_transfer_events_workspace_fkey` FOREIGN KEY (`workspaceId`) REFERENCES `business_workspaces` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `rental_asset_transfer_events_transfer_fkey` FOREIGN KEY (`transferId`) REFERENCES `rental_asset_transfers` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
