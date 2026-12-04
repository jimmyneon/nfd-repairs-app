-- Per-item reorder level: when the shelf count drops to this or lower the
-- item goes on the daily order list (4pm check + "To order" view).
ALTER TABLE stock_items ADD COLUMN IF NOT EXISTS reorder_level integer NOT NULL DEFAULT 1;
COMMENT ON COLUMN stock_items.reorder_level IS 'Order more when quantity falls to this level or lower';
