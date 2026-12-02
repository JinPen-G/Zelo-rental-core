CREATE TABLE `rental_confirmed_rent` (
  `tenantId` VARCHAR(191) NOT NULL,
  `workspaceId` VARCHAR(191) NOT NULL,
  `orderId` VARCHAR(191) NOT NULL,
  `quoteLine` INTEGER NOT NULL,
  `body` JSON NOT NULL,
  PRIMARY KEY (`tenantId`,`workspaceId`,`orderId`,`quoteLine`),
  CONSTRAINT `confirmed_rent_order_fk` FOREIGN KEY (`tenantId`,`workspaceId`,`orderId`)
    REFERENCES `rental_orders` (`tenantId`,`workspaceId`,`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `confirmed_rent_quote_line_ck` CHECK (`quoteLine` BETWEEN 1 AND 200)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
