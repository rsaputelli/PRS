-- Staging only.
BEGIN;
CREATE FUNCTION public.prs_browser_save_closeout_notes(p_gig_id uuid, p_previous text, p_notes text)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
    actor uuid := auth.uid();
    current_notes text;
    receipts_total numeric;
    last_received date;
BEGIN
    IF actor IS NULL OR public.is_admin(actor) IS DISTINCT FROM true THEN
        RAISE insufficient_privilege;
    END IF;
    IF p_notes IS NULL OR length(p_notes) > 5000 THEN
        RAISE EXCEPTION 'Invalid closeout notes' USING ERRCODE = '22023';
    END IF;
    SELECT closeout_notes INTO current_notes FROM public.gigs WHERE id = p_gig_id FOR UPDATE;
    IF NOT FOUND OR current_notes IS DISTINCT FROM p_previous THEN
        RETURN false;
    END IF;
    SELECT coalesce(sum(amount), 0), max(received_on) INTO receipts_total, last_received
    FROM public.gig_receipts WHERE gig_id = p_gig_id;
    UPDATE public.gigs SET closeout_notes = p_notes, final_venue_gross = receipts_total,
        final_venue_paid_date = coalesce(last_received, final_venue_paid_date)
    WHERE id = p_gig_id;
    RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION public.prs_browser_save_closeout_notes(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prs_browser_save_closeout_notes(uuid, text, text) TO authenticated;
COMMIT;
