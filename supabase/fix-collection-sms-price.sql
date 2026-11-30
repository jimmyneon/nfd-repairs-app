-- Restore the optional price line in the current collection SMS template.
-- The sender supplies an empty price when zero/unset, opted out or fully paid;
-- renderSmsTemplate removes the resulting empty financial line.
-- Match the previous copy so this cannot overwrite a separately edited template.
UPDATE sms_templates
SET body = replace(body, E'\n\n📍 Directions', E'\n\nRepair total: £{price_total}.\n\n📍 Directions')
WHERE key = 'READY_TO_COLLECT'
  AND body = $template$Hi {first_name}! 👋

Great news — your {device_summary} is all repaired and ready to collect ✅

📍 Directions & opening times:
{google_maps_link}

NFD Repairs$template$;
