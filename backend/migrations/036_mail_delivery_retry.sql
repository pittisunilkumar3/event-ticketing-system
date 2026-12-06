-- Persistent retry scheduling for the mail outbox. Additive and idempotent: only new
-- nullable columns and one index on mail_outbox; no rows are read, updated or deleted,
-- so existing jobs (sent, failed, skipped) keep their status and attempts, and no
-- order, ticket, wallet or payment table is touched.
ALTER TABLE mail_outbox
  ADD COLUMN IF NOT EXISTS next_attempt_at DATETIME NULL,
  ADD COLUMN IF NOT EXISTS delivery_class VARCHAR(20) NULL,
  ADD COLUMN IF NOT EXISTS delivery_reason VARCHAR(60) NULL;
CREATE INDEX IF NOT EXISTS idx_mail_due ON mail_outbox (status, next_attempt_at, id);
