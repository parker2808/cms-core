-- CreateTable
CREATE TABLE `Project` (
    `id` VARCHAR(191) NOT NULL,
    `key` VARCHAR(40) NOT NULL,
    `name` VARCHAR(80) NOT NULL,
    `note` VARCHAR(300) NULL,
    `packageVersion` VARCHAR(40) NULL,
    `imageHosts` JSON NOT NULL,
    `status` VARCHAR(16) NOT NULL DEFAULT 'active',
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `createdById` VARCHAR(191) NULL,
    `archivedAt` DATETIME(3) NULL,

    UNIQUE INDEX `Project_key_key`(`key`),
    INDEX `Project_status_idx`(`status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Channel` (
    `id` VARCHAR(191) NOT NULL,
    `projectId` VARCHAR(191) NOT NULL,
    `name` VARCHAR(30) NOT NULL,
    `policy` VARCHAR(16) NOT NULL DEFAULT 'latest',
    `releaseId` VARCHAR(191) NULL,
    `revision` INTEGER NOT NULL DEFAULT 1,
    `sortOrder` INTEGER NOT NULL DEFAULT 0,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    `updatedById` VARCHAR(191) NULL,

    INDEX `Channel_releaseId_idx`(`releaseId`),
    INDEX `Channel_policy_idx`(`policy`),
    UNIQUE INDEX `Channel_projectId_name_key`(`projectId`, `name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ChannelMove` (
    `id` VARCHAR(191) NOT NULL,
    `at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `projectKey` VARCHAR(40) NOT NULL,
    `channelName` VARCHAR(30) NOT NULL,
    `fromRelease` VARCHAR(191) NULL,
    `toRelease` VARCHAR(191) NULL,
    `reason` VARCHAR(16) NOT NULL,
    `actorId` VARCHAR(191) NULL,
    `auditId` VARCHAR(191) NULL,

    INDEX `ChannelMove_projectKey_channelName_at_idx`(`projectKey`, `channelName`, `at`),
    INDEX `ChannelMove_toRelease_idx`(`toRelease`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;