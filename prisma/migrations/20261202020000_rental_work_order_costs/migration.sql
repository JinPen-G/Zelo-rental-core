CREATE TABLE `rental_work_order_costs` (
  `id` VARCHAR(191) NOT NULL,
  `tenantId` VARCHAR(191) NOT NULL,
  `workspaceId` VARCHAR(191) NOT NULL,
  `revision` INTEGER NOT NULL,
  `status` VARCHAR(16) NOT NULL,
  `body` JSON NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `work_cost_scope_key` (`tenantId`,`workspaceId`,`id`),
  CONSTRAINT `work_cost_order_fk` FOREIGN KEY (`id`) REFERENCES `rental_work_orders` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `work_cost_revision_ck` CHECK (`revision` > 0),
  CONSTRAINT `work_cost_status_ck` CHECK (`status` IN ('draft','pending_review','confirmed'))
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `rental_work_order_cost_events` (
  `tenantId` VARCHAR(191) NOT NULL,
  `workspaceId` VARCHAR(191) NOT NULL,
  `id` VARCHAR(191) NOT NULL,
  `revision` INTEGER NOT NULL,
  `body` JSON NOT NULL,
  PRIMARY KEY (`id`,`revision`),
  CONSTRAINT `work_cost_event_record_fk` FOREIGN KEY (`tenantId`,`workspaceId`,`id`) REFERENCES `rental_work_order_costs` (`tenantId`,`workspaceId`,`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `work_cost_event_revision_ck` CHECK (`revision` > 0)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `rental_work_order_cost_sources` (
  `tenantId` VARCHAR(191) NOT NULL,
  `workspaceId` VARCHAR(191) NOT NULL,
  `sourceHash` CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `workOrderId` VARCHAR(191) NOT NULL,
  PRIMARY KEY (`tenantId`,`workspaceId`,`sourceHash`),
  CONSTRAINT `work_cost_source_record_fk` FOREIGN KEY (`tenantId`,`workspaceId`,`workOrderId`)
    REFERENCES `rental_work_order_costs` (`tenantId`,`workspaceId`,`id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
