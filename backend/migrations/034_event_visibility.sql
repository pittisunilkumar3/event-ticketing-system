-- Unlisted events stay published for direct-link booking but are excluded from
-- every public catalog, search and filter. Existing events default to listed.
ALTER TABLE events
  ADD COLUMN IF NOT EXISTS visibility ENUM('listed','unlisted') NOT NULL DEFAULT 'listed' AFTER status;
