-- CreateTable
CREATE TABLE `page` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `key` VARCHAR(64) NOT NULL,
    `title` VARCHAR(120) NULL,
    `locale` VARCHAR(2) NOT NULL DEFAULT 'en',
    `seoTitleEn` VARCHAR(191) NULL,
    `seoTitleVi` VARCHAR(191) NULL,
    `seoDescriptionEn` TEXT NULL,
    `seoDescriptionVi` TEXT NULL,
    `publishedVersionId` INTEGER NULL,
    `publishedAt` DATETIME(3) NULL,
    `draftTree` JSON NULL,
    `draftTreeRevision` BIGINT NOT NULL DEFAULT 0,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `page_key_key`(`key`),
    UNIQUE INDEX `page_publishedVersionId_key`(`publishedVersionId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `page_version` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `pageId` INTEGER NOT NULL,
    `version` INTEGER NOT NULL,
    `snapshot` JSON NOT NULL,
    `note` VARCHAR(200) NULL,
    `createdById` INTEGER NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `page_version_pageId_idx`(`pageId`),
    UNIQUE INDEX `page_version_pageId_version_key`(`pageId`, `version`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `page_block` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `pageId` INTEGER NOT NULL,
    `type` VARCHAR(48) NOT NULL,
    `key` VARCHAR(48) NOT NULL,
    `schemaVersion` INTEGER NOT NULL DEFAULT 1,
    `props` JSON NOT NULL,
    `layout` ENUM('ONE', 'TWO', 'THREE', 'FOUR', 'SPLIT_8_4', 'SPLIT_4_8', 'SPLIT_7_5') NOT NULL,
    `surface` ENUM('PLAIN', 'BAND') NOT NULL DEFAULT 'PLAIN',
    `sortOrder` INTEGER NOT NULL DEFAULT 0,
    `isVisible` BOOLEAN NOT NULL DEFAULT true,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `page_block_pageId_sortOrder_idx`(`pageId`, `sortOrder`),
    UNIQUE INDEX `page_block_pageId_key_key`(`pageId`, `key`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `cms_admin_user` (
    `id` VARCHAR(36) NOT NULL,
    `email` VARCHAR(254) NOT NULL,
    `passwordHash` VARCHAR(255) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `cms_admin_user_email_key`(`email`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `cms_admin_session` (
    `id` VARCHAR(36) NOT NULL,
    `userId` VARCHAR(36) NOT NULL,
    `tokenHash` CHAR(64) NOT NULL,
    `csrfHash` CHAR(64) NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `cms_admin_session_tokenHash_key`(`tokenHash`),
    INDEX `cms_admin_session_userId_idx`(`userId`),
    INDEX `cms_admin_session_expiresAt_idx`(`expiresAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `cms_version_actor` (
    `versionId` INTEGER NOT NULL,
    `adminUserId` VARCHAR(36) NOT NULL,

    PRIMARY KEY (`versionId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `page` ADD CONSTRAINT `page_publishedVersionId_fkey` FOREIGN KEY (`publishedVersionId`) REFERENCES `page_version`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `page_version` ADD CONSTRAINT `page_version_pageId_fkey` FOREIGN KEY (`pageId`) REFERENCES `page`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `page_block` ADD CONSTRAINT `page_block_pageId_fkey` FOREIGN KEY (`pageId`) REFERENCES `page`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `cms_admin_session` ADD CONSTRAINT `cms_admin_session_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `cms_admin_user`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `cms_version_actor` ADD CONSTRAINT `cms_version_actor_versionId_fkey` FOREIGN KEY (`versionId`) REFERENCES `page_version`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `cms_version_actor` ADD CONSTRAINT `cms_version_actor_adminUserId_fkey` FOREIGN KEY (`adminUserId`) REFERENCES `cms_admin_user`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
