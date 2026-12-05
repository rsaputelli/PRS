-- Staging only. This endpoint is reached by recipients without an account.
BEGIN;
CREATE FUNCTION public.prs_browser_venue_confirmation(p_token text, p_confirm boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
    confirmation public.gig_confirmations%ROWTYPE;
    booking jsonb;
BEGIN
    IF p_token IS NULL OR p_token !~ '^[0-9a-f]{32}$' THEN
        RETURN NULL;
    END IF;

    SELECT * INTO confirmation
    FROM public.gig_confirmations
    WHERE token = p_token AND role = 'venue';
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;
    IF confirmation.confirmed_at IS NOT NULL THEN
        RETURN jsonb_build_object('confirmed', true);
    END IF;

    SELECT jsonb_build_object(
        'confirmed', false, 'title', g.title, 'date', g.event_date,
        'start', g.start_time, 'end', g.end_time, 'fee', g.fee,
        'venue', v.name, 'sound_provided', g.sound_provided
    ) INTO booking
    FROM public.gigs g LEFT JOIN public.venues v ON g.venue_id = v.id
    WHERE g.id = confirmation.gig_id;
    IF booking IS NULL THEN
        RETURN NULL;
    END IF;
    IF p_confirm IS TRUE THEN
        UPDATE public.gig_confirmations
        SET confirmed_at = statement_timestamp(), confirmation_method = 'link'
        WHERE id = confirmation.id AND token = p_token AND role = 'venue' AND confirmed_at IS NULL;
        IF FOUND THEN
            RETURN jsonb_build_object('confirmed', true);
        END IF;
        IF EXISTS (SELECT 1 FROM public.gig_confirmations
                   WHERE id = confirmation.id AND token = p_token AND role = 'venue' AND confirmed_at IS NOT NULL) THEN
            RETURN jsonb_build_object('confirmed', true);
        END IF;
        RETURN NULL;
    END IF;
    RETURN booking;
END;
$$;
REVOKE ALL ON FUNCTION public.prs_browser_venue_confirmation(text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prs_browser_venue_confirmation(text, boolean) TO anon, authenticated;
COMMIT;
