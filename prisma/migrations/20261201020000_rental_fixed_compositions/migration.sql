-- 固定组合不修改库存；成员区间与正文/事件沿原业务事务保存，旧商品套装配置不回填。
CREATE TABLE `rental_fixed_compositions` (
  `id` VARCHAR(191) NOT NULL,
  `tenantId` VARCHAR(191) NOT NULL,
  `workspaceId` VARCHAR(191) NOT NULL,
  `revision` INTEGER NOT NULL,
  `status` VARCHAR(16) NOT NULL,
  `createdBy` VARCHAR(191) NOT NULL,
  `body` JSON NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `rental_composition_scope_key` (`tenantId`,`workspaceId`,`id`),
  INDEX `rental_composition_creator_idx` (`tenantId`,`workspaceId`,`createdBy`,`id`),
  CONSTRAINT `rental_composition_workspace_fk` FOREIGN KEY (`tenantId`,`workspaceId`) REFERENCES `business_workspaces` (`tenantId`,`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `rental_composition_revision_ck` CHECK (`revision` BETWEEN 1 AND 200),
  CONSTRAINT `rental_composition_status_ck` CHECK (`status` IN ('active','closed'))
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `rental_fixed_composition_members` (
  `tenantId` VARCHAR(191) NOT NULL,
  `workspaceId` VARCHAR(191) NOT NULL,
  `compositionId` VARCHAR(191) NOT NULL,
  `revision` INTEGER NOT NULL,
  `kind` VARCHAR(8) NOT NULL,
  `memberId` VARCHAR(191) NOT NULL,
  `locationId` VARCHAR(191) NOT NULL,
  `quantity` INTEGER NOT NULL,
  `effectiveFrom` DATETIME(3) NOT NULL,
  `effectiveTo` DATETIME(3) NULL,
  PRIMARY KEY (`compositionId`,`revision`,`kind`,`memberId`),
  INDEX `rental_composition_member_scope_idx` (`tenantId`,`workspaceId`,`kind`,`memberId`,`effectiveTo`),
  INDEX `rental_composition_member_document_idx` (`tenantId`,`workspaceId`,`compositionId`),
  CONSTRAINT `rental_composition_member_document_fk` FOREIGN KEY (`tenantId`,`workspaceId`,`compositionId`) REFERENCES `rental_fixed_compositions` (`tenantId`,`workspaceId`,`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `rental_composition_member_kind_ck` CHECK (`kind` IN ('asset','lot')),
  CONSTRAINT `rental_composition_member_revision_ck` CHECK (`revision` BETWEEN 1 AND 199),
  CONSTRAINT `rental_composition_member_quantity_ck` CHECK (`quantity` > 0 AND `quantity` <= 10000000 AND (`kind` <> 'asset' OR `quantity` = 1)),
  CONSTRAINT `rental_composition_member_interval_ck` CHECK (`effectiveTo` IS NULL OR `effectiveTo` >= `effectiveFrom`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `rental_fixed_composition_events` (
  `tenantId` VARCHAR(191) NOT NULL,
  `workspaceId` VARCHAR(191) NOT NULL,
  `compositionId` VARCHAR(191) NOT NULL,
  `revision` INTEGER NOT NULL,
  `body` JSON NOT NULL,
  PRIMARY KEY (`compositionId`,`revision`),
  CONSTRAINT `rental_composition_event_document_fk` FOREIGN KEY (`tenantId`,`workspaceId`,`compositionId`) REFERENCES `rental_fixed_compositions` (`tenantId`,`workspaceId`,`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `rental_composition_event_revision_ck` CHECK (`revision` BETWEEN 1 AND 200)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
