-- Staging only.
BEGIN;
CREATE FUNCTION public.prs_browser_set_gig_staffing(
    p_gig_id uuid, p_role text, p_previous uuid, p_person uuid
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
    actor uuid := auth.uid();
    gig public.gigs%ROWTYPE;
    assignment public.gig_musicians%ROWTYPE;
    assignment_count integer;
BEGIN
    IF actor IS NULL OR public.is_admin(actor) IS DISTINCT FROM true THEN
        RAISE insufficient_privilege;
    END IF;
    IF p_role IS NULL OR p_role NOT IN ('Male Vocals', 'Female Vocals', 'Keyboard', 'Drums',
        'Guitar', 'Bass', 'Trumpet', 'Saxophone', 'Trombone', 'Sound Tech') THEN
        RAISE EXCEPTION 'Unsupported staffing role' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO gig FROM public.gigs WHERE id = p_gig_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN false;
    END IF;

    IF p_role = 'Sound Tech' THEN
        IF gig.sound_tech_id IS DISTINCT FROM p_previous THEN
            RETURN false;
        END IF;
        IF p_person IS NOT DISTINCT FROM p_previous THEN
            RETURN true;
        END IF;
        IF p_person IS NOT NULL AND (gig.sound_provided IS TRUE OR NOT EXISTS (
            SELECT 1 FROM public.sound_techs WHERE id = p_person AND active IS NOT FALSE
        )) THEN
            RETURN false;
        END IF;
        UPDATE public.gigs SET sound_tech_id = p_person WHERE id = p_gig_id;
        RETURN FOUND;
    END IF;

    SELECT count(*) INTO assignment_count FROM public.gig_musicians WHERE gig_id = p_gig_id AND role = p_role;
    IF assignment_count > 1 THEN
        RETURN false;
    END IF;
    SELECT * INTO assignment FROM public.gig_musicians WHERE gig_id = p_gig_id AND role = p_role FOR UPDATE;
    IF assignment.musician_id IS DISTINCT FROM p_previous THEN
        RETURN false;
    END IF;
    IF p_person IS NOT DISTINCT FROM p_previous THEN
        RETURN true;
    END IF;
    IF p_person IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.musicians WHERE id = p_person AND active IS NOT FALSE) THEN
        RETURN false;
    END IF;
    IF p_person IS NULL THEN
        DELETE FROM public.gig_musicians WHERE gig_id = p_gig_id AND role = p_role AND musician_id = p_previous;
        RETURN FOUND;
    END IF;
    IF assignment_count = 0 THEN
        INSERT INTO public.gig_musicians (gig_id, role, musician_id) VALUES (p_gig_id, p_role, p_person);
    ELSE
        UPDATE public.gig_musicians SET musician_id = p_person
        WHERE gig_id = p_gig_id AND role = p_role AND musician_id = p_previous;
    END IF;
    RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION public.prs_browser_set_gig_staffing(uuid, text, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prs_browser_set_gig_staffing(uuid, text, uuid, uuid) TO authenticated;
COMMIT;
