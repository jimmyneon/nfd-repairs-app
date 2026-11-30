-- Staff review is separate from customer approval. No historical approvals
-- are reclassified: old "dealt with" and genuine acceptance can be ambiguous.
ALTER TABLE public.enquiries ADD COLUMN IF NOT EXISTS staff_handled_at timestamptz;
ALTER TABLE public.enquiries ADD COLUMN IF NOT EXISTS staff_review_requested_at timestamptz;
ALTER TABLE public.enquiries ADD COLUMN IF NOT EXISTS customer_activity_at timestamptz;

CREATE OR REPLACE FUNCTION public.reopen_enquiry_on_customer_activity()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF ROW(NEW.customer_notes, NEW.hesitation_reason, NEW.customer_budget,
         NEW.repair_reserved, NEW.proceed_with_repair, NEW.part_reserved,
         NEW.dropoff_preference, NEW.dropoff_date, NEW.dropoff_note,
         NEW.commitment_type, NEW.planned_repair_date, NEW.reminder_requested,
         NEW.quote_followup_reply_at)
     IS DISTINCT FROM
     ROW(OLD.customer_notes, OLD.hesitation_reason, OLD.customer_budget,
         OLD.repair_reserved, OLD.proceed_with_repair, OLD.part_reserved,
         OLD.dropoff_preference, OLD.dropoff_date, OLD.dropoff_note,
         OLD.commitment_type, OLD.planned_repair_date, OLD.reminder_requested,
         OLD.quote_followup_reply_at)
     OR (NEW.status = 'approved' AND OLD.status IS DISTINCT FROM NEW.status)
  THEN
    NEW.staff_handled_at := NULL;
    NEW.customer_activity_at := clock_timestamp();
    -- A new reply reopens a dismissed enquiry. A subsequent explicit customer
    -- decline can still set it back to rejected through the existing SMS flow.
    IF NEW.status = 'rejected' AND OLD.status = 'rejected'
       AND NEW.customer_notes IS DISTINCT FROM OLD.customer_notes THEN
      NEW.status := 'pending';
    END IF;
  ELSIF (NEW.quote_sent_at IS NOT NULL AND NEW.quote_sent_at IS DISTINCT FROM OLD.quote_sent_at)
     OR (NEW.responded_at IS NOT NULL AND NEW.responded_at IS DISTINCT FROM OLD.responded_at) THEN
    -- A newly sent staff response belongs in Waiting, even if staff opened
    -- this record from history. It is not a new customer event.
    NEW.staff_handled_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS reopen_enquiry_on_customer_activity ON public.enquiries;
CREATE TRIGGER reopen_enquiry_on_customer_activity BEFORE UPDATE ON public.enquiries
FOR EACH ROW EXECUTE FUNCTION public.reopen_enquiry_on_customer_activity();

COMMENT ON COLUMN public.enquiries.staff_handled_at IS
  'Staff finished handling this enquiry; does not imply customer approval. Cleared by new customer activity.';
