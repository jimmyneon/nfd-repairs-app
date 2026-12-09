-- Reviewed customer wording; preserve existing enabled/disabled choices.
BEGIN;
INSERT INTO public.sms_templates (key, body, is_active, updated_at) VALUES
  ('DEPOSIT_REQUEST', 'Hi {first_name},

To get the parts order started for your {device_summary}, could you please arrange a £{deposit_amount} deposit? It comes off your repair total.

You can also pay in full by card or Klarna where eligible. You can choose here:
{deposit_link}

If you choose the deposit, the remaining balance is payable by cash or card on collection. We''ll confirm payment automatically.

Your repair updates:
{tracking_link}

Any questions, just reply here.

NFD Repairs', true, now()),
  ('DEPOSIT_REQUIRED', 'Hi {first_name},

To get the parts order started for your {device_summary}, could you please arrange a £{deposit_amount} deposit? It comes off your repair total.

You can also pay in full by card or Klarna where eligible. You can choose here:
{deposit_link}

If you choose the deposit, the remaining balance is payable by cash or card on collection. We''ll confirm payment automatically.

Your repair updates:
{tracking_link}

Any questions, just reply here.

NFD Repairs', true, now()),
  ('SPECIAL_ORDER_PARTS', 'Hi {first_name},

Thanks for approving the quote for your {device_summary}. To get the parts order started, could you please arrange a £{deposit_amount} deposit? It comes off your repair total.

You can choose a deposit or full payment by card or eligible Klarna here:
{deposit_link}

Or you''re welcome to pay in the shop. We''ll confirm once the parts are ordered and keep you updated.

Opening hours:
{hours_link}

NFD Repairs', true, now()),
  ('DEPOSIT_RECEIVED', 'Hi {first_name},

Thanks — we''ve received your £{deposit_amount} deposit for your {device_summary}. We''ll arrange the parts order and text you when they arrive.

Your repair updates:
{tracking_link}

NFD Repairs', true, now()),
  ('PAYMENT_LINK', 'Hi {first_name},

Here''s the secure payment link for your {device_summary} repair, with £{amount_due} remaining. You can pay by card or eligible Klarna:
{payment_link}

Any questions about the payment, just reply here.

NFD Repairs', true, now()),
  ('FUND_LINK', 'Hi {first_name},

Your repair fund for your {device_summary} is set up. You can add to it whenever suits you.

Here''s your personal link — please keep it private, as it gives access to your fund:
{fund_link}

NFD Repairs', true, now()),
  ('RECEIVED', 'Hi {first_name},

Your {device_summary} is booked in with us.

Your repair updates:
{tracking_link}

We''ll text you when it''s ready to collect. Please wait for that message before making a trip. If the link won''t open or you need a hand, just reply here.

NFD Repairs', true, now()),
  ('RECEIVED_WITH_PARTS', 'Hi {first_name},

Your {device_summary} is booked in with us. We''ll arrange the parts order and keep you updated.

Your repair updates:
{tracking_link}

We''ll text you when it''s ready to collect. Please wait for that message before making a trip.

NFD Repairs', true, now()),
  ('IN_REPAIR', 'Hi {first_name},

We''re working on your {device_summary}.

Your repair updates:
{tracking_link}

We''ll text you when it''s ready to collect. Please wait for that message before making a trip.

NFD Repairs', true, now()),
  ('PARTS_ORDERED', 'Hi {first_name},

The parts for your {device_summary} are on order. We''ll let you know when they arrive — delivery is usually 2–3 working days, though it can vary. Parts arriving doesn''t mean the repair is finished.

Your repair updates:
{tracking_link}

We''ll text you when it''s ready to collect. Please wait for that message before making a trip.

NFD Repairs', true, now()),
  ('PARTS_REASSURANCE', 'Hi {first_name},

A quick update on your {device_summary} repair ({job_ref}): we''re still waiting for the parts. We''ll update you when they arrive and let you know when the repair is ready.

There''s nothing you need to do for now.

Your repair updates:
{tracking_link}

NFD Repairs', true, now()),
  ('PARTS_ARRIVED', 'Hi {first_name},

Good news — the parts for your {device_summary} have arrived. This is a parts update; the repair isn''t ready to collect yet.

If you still have your device, you''re welcome to drop it off during opening hours. If it''s already with us, there''s nothing you need to do.

We''ll text you when it''s ready to collect. Please wait for that message before making a trip.

Directions and hours:
{google_maps_link}

Your repair updates:
{tracking_link}

NFD Repairs', true, now()),
  ('AWAITING_DEVICE', 'Hi {first_name},

We''ve got the parts in stock for your {device_summary}. You''re welcome to drop your device off during opening hours — no appointment needed.

This confirms we''re ready for drop-off. We''ll send a separate message when the repair is ready to collect.

Directions and hours:
{google_maps_link}

Your repair updates:
{tracking_link}

NFD Repairs', true, now()),
  ('PARTS_IN_STOCK', 'Hi {first_name},

We''ve got the parts in stock for your {device_summary}. You''re welcome to drop your device off during opening hours — no appointment needed.

This confirms we''re ready for drop-off. We''ll send a separate message when the repair is ready to collect.

Directions and hours:
{google_maps_link}

Your repair updates:
{tracking_link}

NFD Repairs', true, now()),
  ('READY_TO_BOOK_IN', 'Hi {first_name},

Thanks for getting in touch. We''re ready to look at your {device_summary}. You''re welcome to drop it off during opening hours.

This is a drop-off invitation; we''ll let you know separately when it''s ready to collect.

Your repair updates:
{tracking_link}

NFD Repairs', true, now()),
  ('READY_TO_COLLECT', 'Hi {first_name},

Good news — your {device_summary} is ready to collect.

Repair total: £{price_total}.

Directions and opening hours:
{google_maps_link}

If you need a hand arranging collection, just reply here.

NFD Repairs', true, now()),
  ('COMPLETED', 'Hi {first_name},

Thanks for choosing us for your {device_summary} repair.

If something doesn''t seem right, please reply with what''s happening before making a trip. Messaging first is usually quickest: we can advise you and arrange the next step, including any warranty check.

Your repair and aftercare:
{tracking_link}

NFD Repairs', true, now()),
  ('POST_COLLECTION_AFTERCARE', 'Hi {first_name},

How is your {device_summary} getting on?

If something doesn''t seem right, please reply with what''s happening before making a trip. Messaging first is usually quickest: we can advise you and arrange the next step, including any warranty check.

You can also tap "Get help with my repair" on your repair page:
{tracking_link}

NFD Repairs', true, now()),
  ('AFTERCARE_CHECKIN', 'Hi {first_name},

How is your {device_summary} getting on?

If something doesn''t seem right, please reply with what''s happening before making a trip. Messaging first is usually quickest: we can advise you and arrange the next step, including any warranty check.

You can also tap "Get help with my repair" on your repair page:
{tracking_link}

NFD Repairs', true, now()),
  ('POST_COLLECTION_REVIEW', 'Hi {first_name},

Thanks for choosing us for your {device_summary} repair.

If something doesn''t seem right, please reply with what''s happening before making a trip. Messaging first is usually quickest: we can advise you and arrange the next step, including any warranty check.

Your repair and aftercare:
{tracking_link}

If you have a moment, we''d appreciate an honest review of your experience:
{review_link}

NFD Repairs', true, now()),
  ('POST_COLLECTION_REVIEW_FACEBOOK', 'Hi {first_name},

Thanks again for choosing us. If you''d like to share your experience, we''d appreciate an honest review:
{review_link}

If something doesn''t seem right, please reply with what''s happening before making a trip. Messaging first is usually quickest: we can advise you and arrange the next step, including any warranty check.

NFD Repairs', true, now()),
  ('POST_COLLECTION_REVIEW_TRUSTPILOT', 'Hi {first_name},

Thanks again for choosing us. If you''d like to share your experience, we''d appreciate an honest review:
{review_link}

If something doesn''t seem right, please reply with what''s happening before making a trip. Messaging first is usually quickest: we can advise you and arrange the next step, including any warranty check.

NFD Repairs', true, now()),
  ('REVIEW_REMINDER', 'Hi {first_name},

If you haven''t had a chance and would like to leave a review, you can share your experience here:
{review_link}

Thanks for supporting our small business. If you need help with the repair, just reply here before making a trip.

NFD Repairs', true, now()),
  ('TRACKING_LINK_ONLY', 'Hi {first_name},

Here''s the tracking link for your {device_summary}:
{tracking_link}

If your device is still with us, please wait for a ready-to-collect message before travelling to collect. If something isn''t right after collection, please reply with what''s happening before making a trip. If the link won''t open or the status isn''t clear, please reply here so we can help.

Ref: {job_ref}

NFD Repairs', true, now()),
  ('DELAYED', 'Hi {first_name},

A quick update: there''s a delay with your {device_summary} repair. Sorry for the extra wait.

{delay_reason} {delay_notes}

We''ll update you when there''s progress.

Your repair updates:
{tracking_link}

We''ll text you when it''s ready to collect. Please wait for that message before making a trip.

NFD Repairs', true, now()),
  ('DELAY_NOTIFICATION', 'Hi {first_name},

A quick update: there''s a delay with your {device_summary} repair. Sorry for the extra wait.

{delay_reason} {delay_notes}

We''ll update you when there''s progress.

Your repair updates:
{tracking_link}

We''ll text you when it''s ready to collect. Please wait for that message before making a trip.

NFD Repairs', true, now()),
  ('CANCELLED', 'Hi {first_name},

Your {device_summary} repair has been cancelled. If you have any questions or would like to discuss another option, just reply here.

NFD Repairs', true, now()),
  ('QUOTE_APPROVED', 'Hi {first_name},

Thanks for going ahead with your {device_summary} repair. Could you please add a few details here so we can book it in?
{onboarding_link}

Any questions, just reply here.

NFD Repairs', true, now()),
  ('ONBOARDING_REQUIRED', 'Hi {first_name},

Thanks for going ahead with your {device_summary} repair. Could you please add a few details here so we can book it in?
{onboarding_link}

Any questions, just reply here.

NFD Repairs', true, now()),
  ('ONBOARDING_WITH_DEPOSIT', 'Hi {first_name},

Thanks for going ahead with your {device_summary} repair. Could you please complete your booking details here?
{onboarding_link}

To get the parts order started, you can arrange the £{deposit_amount} deposit here. It comes off your repair total:
{deposit_link}

Any questions, just reply here.

NFD Repairs', true, now()),
  ('QUICK_INTAKE', 'Hi {first_name},

Your device is booked in with us. Could you please add the remaining details using this link?
{tracking_link}

We''ll let you know when it''s ready to collect.

NFD Repairs', true, now()),
  ('QUOTE_ACCEPTED_AUTO', 'Hi {first_name},

Thanks — your {device_summary} repair is booked in. You''re welcome to drop the device off during opening hours — no appointment needed. We''ll let you know separately when the repair is ready to collect.

Opening hours: nfdr.uk/h

Your repair updates:
{tracking_link}

NFD Repairs', true, now()),
  ('QUOTE_CONFIRM_PROMPT', 'Hi {first_name},

Would you like to go ahead with your {device_summary} repair at £{quoted_price}?

You can reply YES to go ahead, or ask us any questions here.

NFD Repairs', true, now()),
  ('QUOTE_DECLINED_AUTO', 'Hi {first_name},

No problem — thanks for letting us know. If you change your mind or need a hand in future, just send us a message.

NFD Repairs', true, now()),
  ('QUOTE_REMINDER', 'Hi {first_name},

Would you still like to go ahead with your {device_summary} repair? The quoted price is £{price_total}.

If you''ve made other plans, that''s fine too — just let us know.

Your repair updates:
{tracking_link}

NFD Repairs', true, now()),
  ('REPAIR_REQUEST_ACK', 'Hi {first_name},

Thanks for your repair request{device_label}. John will take a look and get back to you with the next step during opening hours.

Opening hours: nfdr.uk/h

NFD Repairs', true, now()),
  ('PASSWORD_REQUEST', 'Hi {first_name},

Could you please add the passcode for your device so we can test the repair? Please use this secure link rather than replying with it:
{password_link}

The link expires in 24 hours. If it expires or you''d prefer to discuss another way to test it, just reply here.

NFD Repairs', true, now()),
  ('WARRANTY_APPROVED', 'Hi {first_name},

We''ve approved the warranty request for your {device_summary}. You''re welcome to bring the device in during opening hours so we can carry out the work.

We''ll check it in and send a new ready-to-collect message when the work is finished.

Directions and hours:
{google_maps_link}

NFD Repairs', true, now()),
  ('WARRANTY_APPROVED_PARTS', 'Hi {first_name},

We''ve approved the warranty request for your {device_summary}. We need to arrange parts first. If you still have the device, please keep it with you for now. If it''s already with us, there''s nothing you need to do.

We''ll message you when the parts arrive and we''re ready for you to drop it off. We''ll send a separate message when the repair is ready to collect.

NFD Repairs', true, now()),
  ('WARRANTY_PARTS_ARRIVED', 'Hi {first_name},

The parts for your {device_summary} warranty repair have arrived. If you still have your device, you''re welcome to drop it off during opening hours. If it''s already with us, there''s nothing you need to do.

This is a parts update; we''ll send a new ready-to-collect message once the work is finished.

Directions and hours:
{google_maps_link}

NFD Repairs', true, now()),
  ('WARRANTY_NEEDS_INFO', 'Hi {first_name},

Thanks for getting in touch about your {device_summary}. Could you tell us a little more so we can work out the next step?

{info_needed}

Please reply here with the details. We''ll let you know if we need you to bring it in.

NFD Repairs', true, now()),
  ('WARRANTY_DECLINED', 'Hi {first_name},

We''ve checked the warranty request for your {device_summary}. Unfortunately, this issue isn''t covered by the repair warranty.

{decline_reason}

If you''d like us to explain or look at a paid repair option, please reply here. We''ll discuss any costs with you before going ahead.

NFD Repairs', true, now()),
  ('MISSED_CALL_OPEN', 'Hi {first_name},

Sorry we missed your call. We''re open until {close_time}.

For a repair quote: nfdr.uk/start
For a repair update or help after a repair, please text us with what''s happening. If you have a tracking link, you can check it there too. If it won''t open, just let us know.

Please wait for a ready-to-collect message before travelling to collect.

Find us: {maps_link}

NFD Repairs', true, now()),
  ('MISSED_CALL_CLOSED', 'Hi {first_name},

Sorry we missed your call. We''re closed at the moment and next open {next_open}.

For a repair quote: nfdr.uk/start
For a repair update or help after a repair, please text us with what''s happening and we''ll reply during opening hours. If your tracking link won''t open, just let us know.

Please wait for a ready-to-collect message before travelling to collect.

Find us: {maps_link}

NFD Repairs', true, now()),
  ('COLLECTION_REMINDER_1', 'Hi {first_name},

A quick reminder that your {device_summary} is ready to collect. You''re welcome to pop in during opening hours. If you need to arrange another time, just reply here.

Please check our opening hours before setting off:
{hours_link}

NFD Repairs', true, now()),
  ('COLLECTION_REMINDER_2', 'Hi {first_name},

Your {device_summary} has been ready to collect for a couple of weeks. Could you please arrange collection within 30 days of it being ready? If that''s difficult, reply here so we can discuss it.

Please check our opening hours before setting off:
{hours_link}

NFD Repairs', true, now()),
  ('COLLECTION_REMINDER_3', 'Hi {first_name},

Your {device_summary} is approaching 30 days since it was ready. After 30 days, it moves to long-term storage. Could you please arrange collection in the next 10 days, or reply here if you need help?

Please check our opening hours before setting off:
{hours_link}

NFD Repairs', true, now()),
  ('COLLECTION_REMINDER_4', 'Hi {first_name},

Your {device_summary} is due to move to long-term storage in a couple of days. It will still be safe with us. Please reply if you need help arranging collection.

Please check our opening hours before setting off:
{hours_link}

NFD Repairs', true, now()),
  ('COLLECTION_REMINDER_5', 'Hi {first_name},

Your {device_summary} is in long-term storage. It''s now been around 60 days since it was ready. Please reply so we can arrange collection; after 90 days, it may be recycled under our collection terms.

Please check our opening hours before setting off:
{hours_link}

NFD Repairs', true, now()),
  ('COLLECTION_REMINDER_6', 'Hi {first_name},

We''re getting in touch one last time about collecting your {device_summary}. Under our collection terms, it may be recycled or disposed of if it''s still uncollected in 5 days. Please reply here so we can discuss arrangements.

Please check our opening hours before setting off:
{hours_link}

NFD Repairs', true, now())
ON CONFLICT (key) DO UPDATE SET body = EXCLUDED.body, updated_at = EXCLUDED.updated_at;
COMMIT;
