-- 一条已登记的实收关联对应一份取得成本，修订单独追加。
CREATE TABLE `rental_receipt_costs` (
  `id` VARCHAR(191) NOT NULL,
  `tenantId` VARCHAR(191) NOT NULL,
  `workspaceId` VARCHAR(191) NOT NULL,
  `acquisitionId` VARCHAR(191) NOT NULL,
  `revision` INTEGER NOT NULL,
  `status` VARCHAR(16) NOT NULL,
  `body` JSON NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `receipt_cost_scope_key` (`tenantId`,`workspaceId`,`id`),
  INDEX `receipt_cost_document_idx` (`tenantId`,`workspaceId`,`acquisitionId`),
  CONSTRAINT `receipt_cost_claim_fk` FOREIGN KEY (`id`) REFERENCES `rental_asset_acquisition_claims` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `receipt_cost_document_fk` FOREIGN KEY (`tenantId`,`workspaceId`,`acquisitionId`) REFERENCES `rental_asset_acquisitions` (`tenantId`,`workspaceId`,`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `receipt_cost_revision_ck` CHECK (`revision` > 0),
  CONSTRAINT `receipt_cost_status_ck` CHECK (`status` IN ('draft','pending_review','confirmed'))
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `rental_receipt_cost_events` (
  `tenantId` VARCHAR(191) NOT NULL,
  `workspaceId` VARCHAR(191) NOT NULL,
  `id` VARCHAR(191) NOT NULL,
  `revision` INTEGER NOT NULL,
  `body` JSON NOT NULL,
  PRIMARY KEY (`id`,`revision`),
  CONSTRAINT `receipt_cost_event_record_fk` FOREIGN KEY (`tenantId`,`workspaceId`,`id`) REFERENCES `rental_receipt_costs` (`tenantId`,`workspaceId`,`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `receipt_cost_event_revision_ck` CHECK (`revision` > 0)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
