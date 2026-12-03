-- Original effective extension fee attribution; original fees, funding and
-- allocations remain unchanged. Both parents use their full original scope.
ALTER TABLE `rental_order_extensions`
  ADD UNIQUE INDEX `extension_rent_scope_ref_uq` (`tenantId`,`workspaceId`,`orderId`,`id`);

CREATE TABLE `rental_extension_rent_attributions` (
  `tenantId` VARCHAR(191) NOT NULL,
  `workspaceId` VARCHAR(191) NOT NULL,
  `orderId` VARCHAR(191) NOT NULL,
  `extensionId` VARCHAR(191) NOT NULL,
  `body` JSON NOT NULL,
  PRIMARY KEY (`tenantId`,`workspaceId`,`orderId`,`extensionId`),
  CONSTRAINT `extension_rent_order_fk` FOREIGN KEY (`tenantId`,`workspaceId`,`orderId`)
    REFERENCES `rental_orders` (`tenantId`,`workspaceId`,`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `extension_rent_source_fk` FOREIGN KEY (`tenantId`,`workspaceId`,`orderId`,`extensionId`)
    REFERENCES `rental_order_extensions` (`tenantId`,`workspaceId`,`orderId`,`id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
