-- Staging only. Apply after booking_drafts.sql.
BEGIN;

CREATE TABLE public.prs_browser_booking_receipts (
    draft_id uuid PRIMARY KEY REFERENCES public.prs_browser_booking_drafts(id) ON DELETE CASCADE,
    gig_id text NOT NULL
);

ALTER TABLE public.prs_browser_booking_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.prs_browser_booking_receipts FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.prs_submit_browser_booking(p_draft_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
    actor uuid := auth.uid();
    payload jsonb;
    booked_id text;
    booking_status text;
    starts time;
    ends time;
BEGIN
    IF actor IS NULL OR public.is_admin(actor) IS DISTINCT FROM true THEN
        RAISE insufficient_privilege;
    END IF;

    SELECT booking INTO payload
    FROM public.prs_browser_booking_drafts
    WHERE id = p_draft_id AND owner_id = actor
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    SELECT gig_id INTO booked_id
    FROM public.prs_browser_booking_receipts
    WHERE draft_id = p_draft_id;

    IF FOUND THEN
        RETURN booked_id;
    END IF;

    booking_status := payload->>'contract_status';
    starts := (payload->>'start_time')::time;
    ends := (payload->>'end_time')::time;
    IF booking_status IS NULL OR booking_status NOT IN ('Pending', 'Hold', 'Confirmed')
        OR payload->>'event_date' IS NULL OR starts IS NULL OR ends IS NULL OR starts = ends
        OR length(coalesce(payload->>'title', '')) > 200 THEN
        RAISE EXCEPTION 'Invalid booking draft' USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.gigs (title, event_date, start_time, end_time, contract_status, is_private,
                             sound_provided, is_1099_eligible)
    VALUES (nullif(btrim(payload->>'title'), ''), (payload->>'event_date')::date, starts, ends,
            booking_status, coalesce((payload->>'is_private')::boolean, false), false, false)
    RETURNING id::text INTO booked_id;

    INSERT INTO public.prs_browser_booking_receipts (draft_id, gig_id)
    VALUES (p_draft_id, booked_id);
    RETURN booked_id;
END;
$$;

REVOKE ALL ON FUNCTION public.prs_submit_browser_booking(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prs_submit_browser_booking(uuid) TO authenticated;

COMMIT;
