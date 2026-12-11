-- Ready-to-collect SMS: report what has already been paid and offer the
-- online payment link while a balance remains.
--
-- {payment_line} renders as a whole sentence ("£40 already paid — £60 left
-- to pay on collection." or "Paid in full — thank you.") or an empty string
-- (the line drops out when nothing has been paid yet). {payment_link} is
-- only populated while money is still owed, so fully-paid customers are
-- never asked to pay again, and the link only ever charges the remaining
-- balance after part payments.

INSERT INTO public.sms_templates (key, body, is_active)
VALUES (
    'READY_TO_COLLECT',
    'Hi {first_name},

Good news — your {device_summary} is ready to collect.

Repair total: £{price_total}.
{payment_line}
If you prefer to pay online: {payment_link}

Directions and opening hours:
{google_maps_link}

If you need a hand arranging collection, just reply here.

NFD Repairs',
    true
)
ON CONFLICT (key) DO UPDATE SET body = EXCLUDED.body;
