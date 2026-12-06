-- Schema already present on the long-lived tenant but never created by earlier
-- migrations, so fresh signups and legacy tenants could not create events or
-- campaigns. Additive and idempotent: no rows are read, updated or deleted.
ALTER TABLE `events`
  ADD COLUMN IF NOT EXISTS `admin_notify_email` varchar(150) NULL;

CREATE TABLE IF NOT EXISTS `bulk_emails` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `subject` varchar(200) NOT NULL,
  `body_html` mediumtext DEFAULT NULL,
  `design_id` int(10) unsigned DEFAULT NULL,
  `banner_image` varchar(255) DEFAULT NULL,
  `logo_image` varchar(255) DEFAULT NULL,
  `created_by` int(10) unsigned NOT NULL,
  `created_at` timestamp NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NULL DEFAULT NULL ON UPDATE current_timestamp(),
  `template_json` mediumtext DEFAULT NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `bulk_email_recipients` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `bulk_id` int(10) unsigned NOT NULL,
  `email` varchar(254) NOT NULL,
  `status` enum('pending','sent','failed') DEFAULT 'pending',
  `error_message` varchar(240) DEFAULT NULL,
  `message_id` varchar(120) DEFAULT NULL,
  `sent_at` datetime DEFAULT NULL,
  `created_at` timestamp NULL DEFAULT current_timestamp(),
  `name` varchar(120) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_bulk_email` (`bulk_id`,`email`),
  KEY `idx_status` (`bulk_id`,`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
