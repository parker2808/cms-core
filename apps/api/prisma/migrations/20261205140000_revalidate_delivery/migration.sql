-- CreateTable
CREATE TABLE `revalidate_delivery` (
    `id` VARCHAR(36) NOT NULL,
    `deliveryId` VARCHAR(36) NOT NULL,
    `pageKey` VARCHAR(64) NOT NULL,
    `version` INTEGER NOT NULL,
    `signedAt` INTEGER NOT NULL,
    `state` ENUM('pending', 'in_progress', 'completed', 'failed', 'dead') NOT NULL DEFAULT 'pending',
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `nextAttemptAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `leaseUntil` DATETIME(3) NULL,
    `lastStatus` INTEGER NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `revalidate_delivery_deliveryId_key`(`deliveryId`),
    INDEX `revalidate_delivery_state_nextAttemptAt_leaseUntil_idx`(`state`, `nextAttemptAt`, `leaseUntil`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;