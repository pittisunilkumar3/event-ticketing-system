-- Campaign email templates: same designer schema as email_templates (minus
-- email_type / template_type / unique key) so campaigns reuse the exact
-- EmailTemplates designer + generateTemplateHTML rendering pipeline.
CREATE TABLE IF NOT EXISTS `campaign_templates` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `title` varchar(100) DEFAULT NULL,
  `body` mediumtext DEFAULT NULL,
  `body_2` text DEFAULT NULL,
  `icon` varchar(255) DEFAULT NULL,
  `logo` varchar(255) DEFAULT NULL,
  `banner_image` varchar(255) DEFAULT NULL,
  `button_name` varchar(100) DEFAULT NULL,
  `button_url` varchar(500) DEFAULT NULL,
  `footer_text` varchar(255) DEFAULT NULL,
  `copyright_text` varchar(100) DEFAULT NULL,
  `email_template` varchar(10) DEFAULT '5',
  `privacy` tinyint(1) DEFAULT 0,
  `refund` tinyint(1) DEFAULT 0,
  `cancelation` tinyint(1) DEFAULT 0,
  `contact` tinyint(1) DEFAULT 0,
  `facebook` tinyint(1) DEFAULT 0,
  `instagram` tinyint(1) DEFAULT 0,
  `twitter` tinyint(1) DEFAULT 0,
  `linkedin` tinyint(1) DEFAULT 0,
  `pinterest` tinyint(1) DEFAULT 0,
  `status` tinyint(1) DEFAULT 1,
  `created_at` timestamp NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Designed campaigns snapshot the full designer fields into template_json;
-- legacy campaigns keep body_html + design_id (rendered through wrap()).
-- The bulk_* tables exist only in tenant databases, so guard the ALTERs:
-- control/legacy DBs that never had bulk email get the procedure as a no-op.
DROP PROCEDURE IF EXISTS `migrate_campaign_templates`;
CREATE PROCEDURE `migrate_campaign_templates`()
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bulk_emails') THEN
    ALTER TABLE `bulk_emails` ADD COLUMN IF NOT EXISTS `template_json` mediumtext NULL;
    ALTER TABLE `bulk_emails` MODIFY `body_html` mediumtext NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bulk_email_recipients') THEN
    ALTER TABLE `bulk_email_recipients` ADD COLUMN IF NOT EXISTS `name` varchar(120) DEFAULT NULL;
  END IF;
END;
CALL `migrate_campaign_templates`();
DROP PROCEDURE `migrate_campaign_templates`;
