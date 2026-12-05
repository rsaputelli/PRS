-- Staging only. Apply after booking_submission.sql.
BEGIN;
CREATE FUNCTION public.prs_browser_delete_staging_gig(p_gig_id uuid, p_version text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
    actor uuid := auth.uid();
    target public.gigs%ROWTYPE;
BEGIN
    IF actor IS NULL OR public.is_admin(actor) IS DISTINCT FROM true THEN
        RAISE insufficient_privilege;
    END IF;
    SELECT g.* INTO target
    FROM public.gigs g
    WHERE g.id = p_gig_id AND EXISTS (
        SELECT 1 FROM public.prs_browser_booking_receipts receipt WHERE receipt.gig_id = p_gig_id::text
    )
    FOR UPDATE;
    IF NOT FOUND OR p_version IS DISTINCT FROM md5(to_jsonb(target)::text) THEN
        RETURN false;
    END IF;

    DELETE FROM public.gig_confirmations WHERE gig_id = p_gig_id;
    DELETE FROM public.gig_deposits WHERE gig_id = p_gig_id;
    DELETE FROM public.gig_payments WHERE gig_id = p_gig_id;
    DELETE FROM public.gig_receipts WHERE gig_id = p_gig_id;
    DELETE FROM public.gig_musicians WHERE gig_id = p_gig_id;
    DELETE FROM public.gigs_private WHERE gig_id = p_gig_id;
    DELETE FROM public.gigs WHERE id = p_gig_id;
    RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION public.prs_browser_delete_staging_gig(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prs_browser_delete_staging_gig(uuid, text) TO authenticated;
COMMIT;
