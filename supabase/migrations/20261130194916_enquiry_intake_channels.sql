-- Keep source/channel separate from quote_source, which also records customer
-- intent such as reserve_for_payday. Staff can correct an old missing source
-- without changing acceptance, quote intent, or acknowledgement state.
ALTER TABLE public.enquiries ADD COLUMN IF NOT EXISTS intake_channel text;
ALTER TABLE public.enquiries ADD CONSTRAINT enquiries_intake_channel_check
  CHECK (intake_channel IS NULL OR intake_channel IN ('phone','website','sms','email','unknown'));

WITH sources AS (SELECT id, CASE
  WHEN lower(quote_source) IN ('ai-desk','ai-desk-phone','ai-desk-quote-request','phone','phone_call') THEN 'phone'
  WHEN lower(quote_source) IN ('instant_quote_form','customer_wants_to_proceed','reserve_for_payday','timing_loss_risk','price_option_review','remind_later','website') THEN 'website'
  WHEN lower(quote_source) IN ('sms','email') THEN lower(quote_source)
  WHEN quote_source IS NULL AND additional_info ~* '\mcaller\M|\mcustomer (called|phoned|rang)\M' THEN 'phone'
  ELSE NULL
END AS channel FROM public.enquiries WHERE intake_channel IS NULL)
UPDATE public.enquiries e SET intake_channel = s.channel, updated_at = now()
FROM sources s WHERE e.id=s.id AND s.channel IS NOT NULL;
