
CREATE TABLE `rental_rent_cash_reconciliation` (
  `tenantId` VARCHAR(191) NOT NULL,
  `workspaceId` VARCHAR(191) NOT NULL,
  `orderId` VARCHAR(191) NOT NULL,
  `sequence` INTEGER NOT NULL,
  `entryId` CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `quoteLine` INTEGER NOT NULL,
  `body` JSON NOT NULL,
  PRIMARY KEY (`tenantId`,`workspaceId`,`orderId`,`sequence`),
  UNIQUE KEY `rent_cash_entry_scope_key` (`tenantId`,`workspaceId`,`orderId`,`entryId`),
  CONSTRAINT `rent_cash_confirmed_line_fk` FOREIGN KEY (`tenantId`,`workspaceId`,`orderId`,`quoteLine`)
    REFERENCES `rental_confirmed_rent` (`tenantId`,`workspaceId`,`orderId`,`quoteLine`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `rent_cash_entry_sequence_ck` CHECK (`sequence` BETWEEN 1 AND 400)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
