-- Stock tracking for parts (screens, batteries, etc.) with barcode scan-in.
--
-- stock_items   — one row per part type, with a running quantity.
-- stock_barcodes — one row per scannable barcode; an item can have several
--                  barcodes (different suppliers/package variants) but a
--                  barcode only ever maps to one item.
-- stock_scans    — audit log of every scan-in / scan-out / manual adjust so
--                  "is this count right?" is answerable later.

CREATE TABLE IF NOT EXISTS public.stock_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'screen',
  device_make TEXT,
  device_model TEXT,
  quantity INTEGER NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_stock_items_category
  ON public.stock_items(category);
CREATE INDEX IF NOT EXISTS idx_stock_items_name
  ON public.stock_items(lower(name));

CREATE TABLE IF NOT EXISTS public.stock_barcodes (
  barcode TEXT PRIMARY KEY,
  item_id UUID NOT NULL REFERENCES public.stock_items(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_stock_barcodes_item
  ON public.stock_barcodes(item_id);

CREATE TABLE IF NOT EXISTS public.stock_scans (
  id BIGSERIAL PRIMARY KEY,
  barcode TEXT,
  item_id UUID REFERENCES public.stock_items(id) ON DELETE SET NULL,
  delta INTEGER NOT NULL,
  action TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_stock_scans_item
  ON public.stock_scans(item_id, created_at DESC);

ALTER TABLE public.stock_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_barcodes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_scans ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Staff can manage stock items"
  ON public.stock_items FOR ALL TO authenticated
  USING (true) WITH CHECK (true);

CREATE POLICY "Staff can manage stock barcodes"
  ON public.stock_barcodes FOR ALL TO authenticated
  USING (true) WITH CHECK (true);

CREATE POLICY "Staff can manage stock scans"
  ON public.stock_scans FOR ALL TO authenticated
  USING (true) WITH CHECK (true);

-- Live updates on the stock page (same publication the warranty page uses)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.stock_items;
    ALTER PUBLICATION supabase_realtime ADD TABLE public.stock_barcodes;
  END IF;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
