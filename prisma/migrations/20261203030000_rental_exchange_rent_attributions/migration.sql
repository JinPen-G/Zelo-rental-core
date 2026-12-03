-- Confirm an already posted exchange rent attribution. Original fees, refunds,
-- allocations and the original confirmation remain unchanged and traceable.
ALTER TABLE `rental_order_changes`
  ADD UNIQUE INDEX `exchange_rent_scope_ref_uq` (`tenantId`,`workspaceId`,`orderId`,`id`);

CREATE TABLE `rental_exchange_rent_attributions` (
  `tenantId` VARCHAR(191) NOT NULL,
  `workspaceId` VARCHAR(191) NOT NULL,
  `orderId` VARCHAR(191) NOT NULL,
  `exchangeId` VARCHAR(191) NOT NULL,
  `quoteLine` INTEGER NOT NULL,
  `body` JSON NOT NULL,
  PRIMARY KEY (`tenantId`,`workspaceId`,`orderId`,`exchangeId`),
  INDEX `exchange_rent_base_ix` (`tenantId`,`workspaceId`,`orderId`,`quoteLine`),
  CONSTRAINT `exchange_rent_base_fk` FOREIGN KEY (`tenantId`,`workspaceId`,`orderId`,`quoteLine`)
    REFERENCES `rental_confirmed_rent` (`tenantId`,`workspaceId`,`orderId`,`quoteLine`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `exchange_rent_change_fk` FOREIGN KEY (`tenantId`,`workspaceId`,`orderId`,`exchangeId`)
    REFERENCES `rental_order_changes` (`tenantId`,`workspaceId`,`orderId`,`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `exchange_rent_line_ck` CHECK (`quoteLine` BETWEEN 1 AND 200)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
