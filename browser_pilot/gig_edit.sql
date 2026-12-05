-- Staging only.
BEGIN;
CREATE OR REPLACE FUNCTION public.prs_browser_edit_gig(p_gig_id uuid, p_changes jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
    actor uuid := auth.uid();
    current_gig public.gigs%ROWTYPE;
    proposed public.gigs%ROWTYPE;
    version text;
BEGIN
    IF actor IS NULL OR public.is_admin(actor) IS DISTINCT FROM true THEN
        RAISE insufficient_privilege;
    END IF;

    SELECT * INTO current_gig FROM public.gigs WHERE id = p_gig_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;
    version := md5(to_jsonb(current_gig)::text);

    IF p_changes IS NOT NULL THEN
        IF p_changes->>'version' IS DISTINCT FROM version THEN
            RETURN NULL;
        END IF;
        IF length(coalesce(p_changes->>'title', '')) > 200
            OR length(coalesce(p_changes->>'notes', '')) > 5000
            OR p_changes->>'contract_status' IS NULL
            OR p_changes->>'contract_status' NOT IN ('Pending', 'Hold', 'Confirmed') THEN
            RAISE EXCEPTION 'Invalid booking fields' USING ERRCODE = '22023';
        END IF;

        proposed := jsonb_populate_record(current_gig, p_changes - 'version');
        IF proposed.event_date IS NULL OR proposed.start_time IS NULL OR proposed.end_time IS NULL
            OR proposed.start_time = proposed.end_time THEN
            RAISE EXCEPTION 'Date and distinct times are required' USING ERRCODE = '22023';
        END IF;
        IF proposed.fee IS NOT NULL AND (proposed.fee < 0 OR proposed.fee >= 10000000000) THEN
            RAISE EXCEPTION 'Invalid gig fee' USING ERRCODE = '22023';
        END IF;
        UPDATE public.gigs
        SET title = nullif(btrim(proposed.title), ''), event_date = proposed.event_date,
            start_time = proposed.start_time, end_time = proposed.end_time, contract_status = proposed.contract_status,
            venue_id = proposed.venue_id, agent_id = proposed.agent_id, fee = proposed.fee,
            is_private = coalesce(proposed.is_private, current_gig.is_private),
            notes = nullif(btrim(proposed.notes), '')
        WHERE id = p_gig_id
        RETURNING * INTO current_gig;
        IF NOT FOUND THEN
            RETURN NULL;
        END IF;
        version := md5(to_jsonb(current_gig)::text);
    END IF;

    RETURN jsonb_build_object('id', current_gig.id, 'version', version,
        'title', current_gig.title, 'event_date', current_gig.event_date, 'start_time', current_gig.start_time,
        'end_time', current_gig.end_time, 'contract_status', current_gig.contract_status,
        'venue_id', current_gig.venue_id, 'agent_id', current_gig.agent_id, 'fee', current_gig.fee,
        'is_private', current_gig.is_private, 'notes', current_gig.notes);
END;
$$;
REVOKE ALL ON FUNCTION public.prs_browser_edit_gig(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prs_browser_edit_gig(uuid, jsonb) TO authenticated;
COMMIT;
