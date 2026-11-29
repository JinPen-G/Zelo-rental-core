-- 经营资料不回填库存或财务历史。快照与追加修订由原幂等事务一同提交。
CREATE TABLE `rental_asset_operating_profiles` (
  `tenantId` VARCHAR(191) NOT NULL,
  `workspaceId` VARCHAR(191) NOT NULL,
  `assetId` VARCHAR(191) NOT NULL,
  `revision` INTEGER NOT NULL,
  `body` JSON NOT NULL,
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`assetId`),
  INDEX `rental_asset_profile_scope_idx` (`tenantId`, `workspaceId`),
  CONSTRAINT `rental_asset_profile_workspace_fk` FOREIGN KEY (`workspaceId`) REFERENCES `business_workspaces` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `rental_asset_profile_asset_fk` FOREIGN KEY (`assetId`) REFERENCES `rental_assets` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `rental_asset_profile_revision_ck` CHECK (`revision` >= 1)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `rental_asset_operating_profile_events` (
  `tenantId` VARCHAR(191) NOT NULL,
  `workspaceId` VARCHAR(191) NOT NULL,
  `assetId` VARCHAR(191) NOT NULL,
  `revision` INTEGER NOT NULL,
  `body` JSON NOT NULL,
  `createdAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`assetId`, `revision`),
  INDEX `rental_asset_profile_event_scope_idx` (`tenantId`, `workspaceId`),
  CONSTRAINT `rental_asset_profile_event_workspace_fk` FOREIGN KEY (`workspaceId`) REFERENCES `business_workspaces` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `rental_asset_profile_event_asset_fk` FOREIGN KEY (`assetId`) REFERENCES `rental_asset_operating_profiles` (`assetId`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `rental_asset_profile_event_revision_ck` CHECK (`revision` >= 1)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
