-- fk-check: populated
ALTER TABLE `Widget` ADD CONSTRAINT `Widget_parent_fkey` FOREIGN KEY (`parentId`) REFERENCES `Widget`(`id`);