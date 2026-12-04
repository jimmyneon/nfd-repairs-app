-- "On order" flag: marks items whose replenishment has been placed with the
-- supplier. Quiets the daily order list until the delivery is scanned in
-- (any scan-in clears it automatically).
ALTER TABLE stock_items ADD COLUMN IF NOT EXISTS on_order boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN stock_items.on_order IS 'Replenishment order placed with supplier — cleared when stock is scanned in';
