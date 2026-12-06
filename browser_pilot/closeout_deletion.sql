-- Staging only. Apply after receipt_entry.sql and payment_entry.sql.
BEGIN;
CREATE TABLE public.prs_browser_closeout_deletions (
    gig_id uuid NOT NULL,
    entry_kind text NOT NULL CHECK (entry_kind IN ('receipts', 'payments')),
    entry_id text NOT NULL,
    deleted_by uuid NOT NULL,
    deleted_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (gig_id, entry_kind, entry_id)
);
ALTER TABLE public.prs_browser_closeout_deletions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.prs_browser_closeout_deletions FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.prs_browser_delete_closeout_entry(p_gig_id uuid, p_kind text, p_entry_id text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
    actor uuid := auth.uid();
    status text;
    receipts_total numeric;
    last_received date;
BEGIN
    IF actor IS NULL OR public.is_admin(actor) IS DISTINCT FROM true THEN
        RAISE insufficient_privilege;
    END IF;
    SELECT closeout_status INTO status FROM public.gigs WHERE id = p_gig_id FOR UPDATE;
    IF NOT FOUND OR status IS NULL OR status NOT IN ('open', 'draft') THEN
        RETURN false;
    END IF;
    IF EXISTS (SELECT 1 FROM public.prs_browser_closeout_deletions
               WHERE gig_id = p_gig_id AND entry_kind = p_kind AND entry_id = p_entry_id) THEN
        RETURN true;
    END IF;

    IF p_kind = 'receipts' THEN
        DELETE FROM public.gig_receipts AS receipt
        WHERE receipt.gig_id = p_gig_id AND receipt.id::text = p_entry_id
          AND EXISTS (SELECT 1 FROM public.prs_browser_receipt_requests AS request
                      WHERE request.gig_id = p_gig_id AND request.receipt_id = p_entry_id);
        IF NOT FOUND THEN
            RETURN false;
        END IF;
        SELECT coalesce(sum(amount), 0), max(received_on) INTO receipts_total, last_received
        FROM public.gig_receipts WHERE gig_id = p_gig_id;
        UPDATE public.gigs SET final_venue_gross = receipts_total, final_venue_paid_date = last_received
        WHERE id = p_gig_id;
    ELSIF p_kind = 'payments' THEN
        DELETE FROM public.gig_payments AS payment
        WHERE payment.gig_id = p_gig_id AND payment.id::text = p_entry_id
          AND EXISTS (SELECT 1 FROM public.prs_browser_payment_requests AS request
                      WHERE request.gig_id = p_gig_id AND request.payment_id = p_entry_id);
        IF NOT FOUND THEN
            RETURN false;
        END IF;
    ELSE
        RETURN false;
    END IF;

    INSERT INTO public.prs_browser_closeout_deletions (gig_id, entry_kind, entry_id, deleted_by)
    VALUES (p_gig_id, p_kind, p_entry_id, actor);
    RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.prs_browser_delete_closeout_entry(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prs_browser_delete_closeout_entry(uuid, text, text) TO authenticated;
COMMIT;
