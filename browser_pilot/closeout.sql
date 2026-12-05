-- Staging only.
BEGIN;

CREATE FUNCTION public.prs_browser_set_closeout(p_gig_id uuid, p_previous text, p_status text)
RETURNS text
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
DECLARE
    actor uuid := auth.uid();
    current_status text;
    receipts_total numeric;
    last_received date;
BEGIN
    IF actor IS NULL OR public.is_admin(actor) IS DISTINCT FROM true THEN
        RAISE insufficient_privilege;
    END IF;
    IF p_status IS NULL OR p_status NOT IN ('open', 'closed')
        OR p_previous IS NULL OR p_previous NOT IN ('open', 'draft', 'closed') THEN
        RAISE EXCEPTION 'Invalid closeout status' USING ERRCODE = '22023';
    END IF;

    SELECT closeout_status INTO current_status
    FROM public.gigs
    WHERE id = p_gig_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN NULL;
    END IF;
    IF current_status = p_status THEN
        RETURN current_status;
    END IF;
    IF current_status IS DISTINCT FROM p_previous THEN
        RETURN NULL;
    END IF;

    SELECT coalesce(sum(amount), 0), max(received_on) INTO receipts_total, last_received
    FROM public.gig_receipts
    WHERE gig_id = p_gig_id;

    -- Keep the database column's status type and preserve the prior close date when reopening.
    IF p_status = 'closed' THEN
        UPDATE public.gigs
        SET closeout_status = 'closed', closeout_at = statement_timestamp(),
            final_venue_gross = receipts_total,
            final_venue_paid_date = coalesce(last_received, final_venue_paid_date)
        WHERE id = p_gig_id;
    ELSE
        UPDATE public.gigs
        SET closeout_status = 'open', final_venue_gross = receipts_total,
            final_venue_paid_date = coalesce(last_received, final_venue_paid_date)
        WHERE id = p_gig_id;
    END IF;
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;
    RETURN p_status;
END;
$$;

REVOKE ALL ON FUNCTION public.prs_browser_set_closeout(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prs_browser_set_closeout(uuid, text, text) TO authenticated;

COMMIT;
