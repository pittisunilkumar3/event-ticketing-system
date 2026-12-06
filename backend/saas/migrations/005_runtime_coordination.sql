-- Additive runtime coordination state shared by every Node worker. No existing table is altered.
CREATE TABLE IF NOT EXISTS runtime_rate_limits (
 bucket BINARY(32) NOT NULL PRIMARY KEY,
 hits BIGINT UNSIGNED NOT NULL,
 expires_at BIGINT UNSIGNED NOT NULL,
 INDEX idx_runtime_rate_expiry (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS runtime_revisions (
 scope VARCHAR(40) NOT NULL PRIMARY KEY,
 revision BIGINT UNSIGNED NOT NULL DEFAULT 0,
 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
INSERT IGNORE INTO runtime_revisions(scope,revision) VALUES ('platform',0);
