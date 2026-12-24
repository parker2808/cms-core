-- CreateTable
CREATE TABLE `Draft` (
    `id` VARCHAR(191) NOT NULL,
    `kind` VARCHAR(16) NOT NULL,
    `scope` VARCHAR(40) NOT NULL,
    `key` VARCHAR(64) NOT NULL,
    `doc` JSON NOT NULL,
    `checksum` VARCHAR(64) NOT NULL,
    `revision` INTEGER NOT NULL DEFAULT 0,
    `updatedAt` DATETIME(3) NOT NULL,
    `updatedById` VARCHAR(191) NOT NULL,

    INDEX `Draft_scope_idx`(`scope`),
    UNIQUE INDEX `Draft_kind_scope_key_key`(`kind`, `scope`, `key`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
