-- Optional display label that replaces the numeric price in buyer-facing UIs
-- (e.g. "Industry Complimentary" instead of "Free" / "₹0.00").
ALTER TABLE ticket_types ADD COLUMN price_label VARCHAR(60) DEFAULT NULL AFTER offer_price;
