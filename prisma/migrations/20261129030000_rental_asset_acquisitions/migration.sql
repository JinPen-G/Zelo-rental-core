-- 取得凭证与原接收关联独立于库存和资金；历史不回填，原幂等事务同时提交事件和来源数量。
CREATE TABLE `rental_asset_acquisitions` (
  `id` VARCHAR(191) NOT NULL,
  `tenantId` VARCHAR(191) NOT NULL,
  `workspaceId` VARCHAR(191) NOT NULL,
  `revision` INTEGER NOT NULL,
  `status` VARCHAR(24) NOT NULL,
  `createdBy` VARCHAR(191) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL,
  `updatedAt` DATETIME(3) NOT NULL,
  `body` JSON NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `rental_acquisition_scope_key` (`tenantId`,`workspaceId`,`id`),
  INDEX `rental_acquisition_list_idx` (`tenantId`,`workspaceId`,`createdAt`,`id`),
  CONSTRAINT `rental_acquisition_workspace_fk` FOREIGN KEY (`tenantId`,`workspaceId`) REFERENCES `business_workspaces` (`tenantId`,`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `rental_acquisition_revision_ck` CHECK (`revision` >= 1),
  CONSTRAINT `rental_acquisition_status_ck` CHECK (`status` IN ('draft','pending_review','confirmed','cancelled'))
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `rental_asset_acquisition_lines` (
  `acquisitionId` VARCHAR(191) NOT NULL,
  `lineId` VARCHAR(191) NOT NULL,
  `tenantId` VARCHAR(191) NOT NULL,
  `workspaceId` VARCHAR(191) NOT NULL,
  `itemGroupId` VARCHAR(191) NOT NULL,
  `locationId` VARCHAR(191) NOT NULL,
  PRIMARY KEY (`acquisitionId`,`lineId`),
  INDEX `rental_acquisition_line_scope_idx` (`tenantId`,`workspaceId`,`locationId`),
  CONSTRAINT `rental_acquisition_line_document_fk` FOREIGN KEY (`tenantId`,`workspaceId`,`acquisitionId`) REFERENCES `rental_asset_acquisitions` (`tenantId`,`workspaceId`,`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `rental_acquisition_line_group_fk` FOREIGN KEY (`itemGroupId`) REFERENCES `rental_item_groups` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `rental_acquisition_line_location_fk` FOREIGN KEY (`locationId`) REFERENCES `rental_fulfillment_locations` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `rental_asset_acquisition_claims` (
  `id` VARCHAR(191) NOT NULL,
  `tenantId` VARCHAR(191) NOT NULL,
  `workspaceId` VARCHAR(191) NOT NULL,
  `acquisitionId` VARCHAR(191) NOT NULL,
  `lineId` VARCHAR(191) NOT NULL,
  `sourceType` VARCHAR(24) NOT NULL,
  `sourceId` VARCHAR(191) NOT NULL,
  `quantity` INTEGER NOT NULL,
  `status` VARCHAR(16) NOT NULL,
  PRIMARY KEY (`id`),
  INDEX `rental_acquisition_claim_source_idx` (`tenantId`,`workspaceId`,`sourceType`,`sourceId`,`status`),
  INDEX `rental_acquisition_claim_document_idx` (`tenantId`,`workspaceId`,`acquisitionId`),
  CONSTRAINT `rental_acquisition_claim_document_fk` FOREIGN KEY (`tenantId`,`workspaceId`,`acquisitionId`) REFERENCES `rental_asset_acquisitions` (`tenantId`,`workspaceId`,`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `rental_acquisition_claim_quantity_ck` CHECK (`quantity` > 0),
  CONSTRAINT `rental_acquisition_claim_status_ck` CHECK (`status` IN ('active','voided')),
  CONSTRAINT `rental_acquisition_claim_type_ck` CHECK (`sourceType` IN ('asset_onboarding','stock_receive'))
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `rental_asset_acquisition_events` (
  `tenantId` VARCHAR(191) NOT NULL,
  `workspaceId` VARCHAR(191) NOT NULL,
  `acquisitionId` VARCHAR(191) NOT NULL,
  `revision` INTEGER NOT NULL,
  `body` JSON NOT NULL,
  `createdAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`acquisitionId`,`revision`),
  CONSTRAINT `rental_acquisition_event_document_fk` FOREIGN KEY (`tenantId`,`workspaceId`,`acquisitionId`) REFERENCES `rental_asset_acquisitions` (`tenantId`,`workspaceId`,`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `rental_acquisition_event_revision_ck` CHECK (`revision` >= 1)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
