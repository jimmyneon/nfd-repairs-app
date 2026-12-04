-- Order-on-demand parts: listed so a job can trigger an order, but never
-- stocked day-to-day. order_on_demand is the staff toggle; order_needed is
-- set automatically when a job needs the part, and clears when stock lands.
ALTER TABLE public.stock_items ADD COLUMN IF NOT EXISTS order_on_demand boolean NOT NULL DEFAULT false;
ALTER TABLE public.stock_items ADD COLUMN IF NOT EXISTS order_needed boolean NOT NULL DEFAULT false;

-- Existing zero-stock placeholders added for the old-model catalogue.
UPDATE public.stock_items SET order_on_demand = true WHERE notes = 'Order on demand';
