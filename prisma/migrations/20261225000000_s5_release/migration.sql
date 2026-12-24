-- CreateTable
CREATE TABLE `ItemBlob` (
    `checksum` VARCHAR(64) NOT NULL,
    `doc` JSON NOT NULL,
    `sizeBytes` INTEGER NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`checksum`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Release` (
    `id` VARCHAR(191) NOT NULL,
    `seq` INTEGER NOT NULL,
    `checksum` VARCHAR(64) NOT NULL,
    `notes` VARCHAR(2000) NULL,
    `minPackage` VARCHAR(20) NOT NULL,
    `itemCount` INTEGER NOT NULL,
    `sizeBytes` INTEGER NOT NULL,
    `idempotencyKey` VARCHAR(64) NOT NULL,
    `bodyHash` VARCHAR(64) NOT NULL,
    `createdById` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `Release_seq_key`(`seq`),
    UNIQUE INDEX `Release_idempotencyKey_key`(`idempotencyKey`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ReleaseItem` (
    `releaseId` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(16) NOT NULL,
    `scope` VARCHAR(40) NOT NULL,
    `key` VARCHAR(64) NOT NULL,
    `blobChecksum` VARCHAR(64) NOT NULL,

    INDEX `ReleaseItem_blobChecksum_idx`(`blobChecksum`),
    PRIMARY KEY (`releaseId`, `kind`, `scope`, `key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ReleaseProjectChecksum` (
    `releaseId` VARCHAR(191) NOT NULL,
    `projectKey` VARCHAR(40) NOT NULL,
    `checksum` VARCHAR(64) NOT NULL,

    PRIMARY KEY (`releaseId`, `projectKey`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ReleaseHead` (
    `id` VARCHAR(16) NOT NULL,
    `releaseId` VARCHAR(191) NULL,
    `seq` INTEGER NOT NULL DEFAULT 0,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
