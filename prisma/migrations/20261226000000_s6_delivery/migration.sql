-- CreateTable
CREATE TABLE `DeliveryToken` (
    `id` VARCHAR(191) NOT NULL,
    `projectId` VARCHAR(191) NOT NULL,
    `prefix` VARCHAR(16) NOT NULL,
    `hash` VARCHAR(64) NOT NULL,
    `label` VARCHAR(60) NOT NULL,
    `channelName` VARCHAR(30) NULL,
    `createdById` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `lastUsedAt` DATETIME(3) NULL,
    `lastPackage` VARCHAR(20) NULL,
    `revokedAt` DATETIME(3) NULL,

    UNIQUE INDEX `DeliveryToken_prefix_key`(`prefix`),
    INDEX `DeliveryToken_projectId_idx`(`projectId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ProjectWebhook` (
    `projectId` VARCHAR(191) NOT NULL,
    `url` VARCHAR(500) NOT NULL,
    `secretCipher` VARCHAR(200) NOT NULL,
    `keyVer` INTEGER NOT NULL,
    `previousSecretCipher` VARCHAR(200) NULL,
    `previousKeyVer` INTEGER NULL,
    `previousExpiresAt` DATETIME(3) NULL,
    `enabled` BOOLEAN NOT NULL DEFAULT true,
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`projectId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Outbox` (
    `id` VARCHAR(36) NOT NULL,
    `projectId` VARCHAR(191) NOT NULL,
    `channelName` VARCHAR(30) NOT NULL,
    `releaseId` VARCHAR(191) NOT NULL,
    `channelRevision` INTEGER NOT NULL,
    `event` VARCHAR(30) NOT NULL,
    `status` VARCHAR(10) NOT NULL DEFAULT 'pending',
    `claimToken` VARCHAR(36) NULL,
    `lockedUntil` DATETIME(3) NULL,
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `nextAttemptAt` DATETIME(3) NOT NULL,
    `lastError` VARCHAR(300) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `sentAt` DATETIME(3) NULL,

    INDEX `Outbox_status_nextAttemptAt_idx`(`status`, `nextAttemptAt`),
    INDEX `Outbox_projectId_createdAt_idx`(`projectId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
