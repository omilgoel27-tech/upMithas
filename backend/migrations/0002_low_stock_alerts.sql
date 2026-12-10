-- Remembers when a low-stock alert was sent, so each drop is reported once.
ALTER TABLE inventory ADD COLUMN low_stock_alerted_at timestamptz;
