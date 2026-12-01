-- 经营批次谱系独立于库存。原接收份额只在根登记占用，拆并只继承来源，不再次占用。
CREATE TABLE `rental_operating_lot_roots` (
  `id` VARCHAR(191) NOT NULL,
  `tenantId` VARCHAR(191) NOT NULL,
  `workspaceId` VARCHAR(191) NOT NULL,
  `acquisitionId` VARCHAR(191) NOT NULL,
  `claimId` VARCHAR(191) NOT NULL,
  `quantity` INTEGER NOT NULL,
  `body` JSON NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `rental_lot_root_scope_key` (`tenantId`,`workspaceId`,`id`),
  INDEX `rental_lot_root_claim_idx` (`tenantId`,`workspaceId`,`acquisitionId`,`claimId`),
  CONSTRAINT `rental_lot_root_document_fk` FOREIGN KEY (`tenantId`,`workspaceId`,`acquisitionId`) REFERENCES `rental_asset_acquisitions` (`tenantId`,`workspaceId`,`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `rental_lot_root_claim_fk` FOREIGN KEY (`claimId`) REFERENCES `rental_asset_acquisition_claims` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `rental_lot_root_quantity_ck` CHECK (`quantity` > 0 AND `quantity` <= 10000000)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `rental_operating_lots` (
  `id` VARCHAR(191) NOT NULL,
  `tenantId` VARCHAR(191) NOT NULL,
  `workspaceId` VARCHAR(191) NOT NULL,
  `itemGroupId` VARCHAR(191) NOT NULL,
  `locationId` VARCHAR(191) NOT NULL,
  `revision` INTEGER NOT NULL,
  `quantity` INTEGER NOT NULL,
  `effectiveFrom` DATETIME(3) NOT NULL,
  `effectiveTo` DATETIME(3) NULL,
  `createdBy` VARCHAR(191) NOT NULL,
  `body` JSON NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `rental_lot_scope_key` (`tenantId`,`workspaceId`,`id`),
  INDEX `rental_lot_location_list_idx` (`tenantId`,`workspaceId`,`locationId`,`id`),
  INDEX `rental_lot_creator_list_idx` (`tenantId`,`workspaceId`,`createdBy`,`id`),
  CONSTRAINT `rental_lot_workspace_fk` FOREIGN KEY (`tenantId`,`workspaceId`) REFERENCES `business_workspaces` (`tenantId`,`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `rental_lot_group_fk` FOREIGN KEY (`itemGroupId`) REFERENCES `rental_item_groups` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `rental_lot_location_fk` FOREIGN KEY (`locationId`) REFERENCES `rental_fulfillment_locations` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `rental_lot_revision_ck` CHECK (`revision` IN (1,2)),
  CONSTRAINT `rental_lot_quantity_ck` CHECK (`quantity` > 0 AND `quantity` <= 10000000),
  CONSTRAINT `rental_lot_interval_ck` CHECK (`effectiveTo` IS NULL OR `effectiveTo` >= `effectiveFrom`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `rental_operating_lot_portions` (
  `tenantId` VARCHAR(191) NOT NULL,
  `workspaceId` VARCHAR(191) NOT NULL,
  `lotId` VARCHAR(191) NOT NULL,
  `rootId` VARCHAR(191) NOT NULL,
  `quantity` INTEGER NOT NULL,
  PRIMARY KEY (`lotId`,`rootId`),
  INDEX `rental_lot_portion_root_idx` (`tenantId`,`workspaceId`,`rootId`),
  CONSTRAINT `rental_lot_portion_lot_fk` FOREIGN KEY (`tenantId`,`workspaceId`,`lotId`) REFERENCES `rental_operating_lots` (`tenantId`,`workspaceId`,`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `rental_lot_portion_root_fk` FOREIGN KEY (`tenantId`,`workspaceId`,`rootId`) REFERENCES `rental_operating_lot_roots` (`tenantId`,`workspaceId`,`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `rental_lot_portion_quantity_ck` CHECK (`quantity` > 0 AND `quantity` <= 10000000)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `rental_operating_lot_events` (
  `tenantId` VARCHAR(191) NOT NULL,
  `workspaceId` VARCHAR(191) NOT NULL,
  `lotId` VARCHAR(191) NOT NULL,
  `revision` INTEGER NOT NULL,
  `body` JSON NOT NULL,
  PRIMARY KEY (`lotId`,`revision`),
  CONSTRAINT `rental_lot_event_lot_fk` FOREIGN KEY (`tenantId`,`workspaceId`,`lotId`) REFERENCES `rental_operating_lots` (`tenantId`,`workspaceId`,`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `rental_lot_event_revision_ck` CHECK (`revision` IN (1,2))
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
