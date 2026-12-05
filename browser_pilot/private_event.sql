-- Staging only.
BEGIN;
CREATE FUNCTION public.prs_browser_edit_private_event(p_gig_id uuid, p_changes jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
    actor uuid := auth.uid();
    private_flag boolean;
    current_private public.gigs_private%ROWTYPE;
    proposal public.gigs_private%ROWTYPE;
    version text;
BEGIN
    IF actor IS NULL OR public.is_admin(actor) IS DISTINCT FROM true THEN
        RAISE insufficient_privilege;
    END IF;

    SELECT is_private INTO private_flag FROM public.gigs WHERE id = p_gig_id FOR UPDATE;
    IF NOT FOUND OR private_flag IS DISTINCT FROM true THEN
        RETURN NULL;
    END IF;
    SELECT * INTO current_private FROM public.gigs_private WHERE gig_id = p_gig_id FOR UPDATE;
    version := CASE WHEN FOUND THEN md5(to_jsonb(current_private)::text) ELSE 'new' END;

    IF p_changes IS NOT NULL THEN
        IF p_changes->>'version' IS DISTINCT FROM version THEN
            RETURN NULL;
        END IF;
        IF length(coalesce(p_changes->>'client_name', '')) > 240
            OR length(coalesce(p_changes->>'client_email', '')) > 320
            OR length(coalesce(p_changes->>'client_phone', '')) > 80
            OR length(coalesce(p_changes->>'client_mailing_address', '')) > 1000
            OR length(coalesce(p_changes->>'organizer', '')) > 240
            OR length(coalesce(p_changes->>'event_type', '')) > 120
            OR length(coalesce(p_changes->>'honoree', '')) > 240
            OR length(coalesce(p_changes->>'special_instructions', '')) > 5000 THEN
            RAISE EXCEPTION 'Private event field is too long' USING ERRCODE = '22023';
        END IF;

        proposal := jsonb_populate_record(NULL::public.gigs_private, p_changes - 'version');
        IF version = 'new' THEN
            INSERT INTO public.gigs_private (gig_id, client_name, client_email, client_phone,
                client_mailing_address, organizer, event_type, honoree, special_instructions)
            VALUES (p_gig_id, proposal.client_name, proposal.client_email, proposal.client_phone,
                proposal.client_mailing_address, proposal.organizer, proposal.event_type,
                proposal.honoree, proposal.special_instructions)
            ON CONFLICT (gig_id) DO NOTHING
            RETURNING * INTO current_private;
        ELSE
            UPDATE public.gigs_private SET
                client_name = proposal.client_name, client_email = proposal.client_email,
                client_phone = proposal.client_phone, client_mailing_address = proposal.client_mailing_address,
                organizer = proposal.organizer, event_type = proposal.event_type, honoree = proposal.honoree,
                special_instructions = proposal.special_instructions
            WHERE gig_id = p_gig_id RETURNING * INTO current_private;
        END IF;
        IF NOT FOUND THEN
            RETURN NULL;
        END IF;
        version := md5(to_jsonb(current_private)::text);
    END IF;

    RETURN jsonb_build_object('version', version, 'client_name', current_private.client_name,
        'client_email', current_private.client_email, 'client_phone', current_private.client_phone,
        'client_mailing_address', current_private.client_mailing_address, 'organizer', current_private.organizer,
        'event_type', current_private.event_type, 'honoree', current_private.honoree, 'special_instructions', current_private.special_instructions);
END;
$$;
REVOKE ALL ON FUNCTION public.prs_browser_edit_private_event(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prs_browser_edit_private_event(uuid, jsonb) TO authenticated;
COMMIT;
