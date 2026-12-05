-- Staging only.
BEGIN;
CREATE TABLE public.prs_browser_directory_requests (
    id uuid PRIMARY KEY,
    actor uuid NOT NULL,
    entry_kind text NOT NULL,
    payload jsonb NOT NULL,
    entry_id text NOT NULL
);
ALTER TABLE public.prs_browser_directory_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.prs_browser_directory_requests FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.prs_browser_create_directory_entry(p_id uuid, p_kind text, p_payload jsonb)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
    caller uuid := auth.uid();
    prior public.prs_browser_directory_requests%ROWTYPE;
    venue public.venues%ROWTYPE;
    musician public.musicians%ROWTYPE;
    tech public.sound_techs%ROWTYPE;
    new_id text;
BEGIN
    IF caller IS NULL OR public.is_admin(caller) IS DISTINCT FROM true THEN
        RAISE insufficient_privilege;
    END IF;
    IF p_id IS NULL OR p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
        RAISE EXCEPTION 'Invalid directory request' USING ERRCODE = '22023';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(p_id::text, 0));
    SELECT * INTO prior FROM public.prs_browser_directory_requests WHERE id = p_id;
    IF FOUND THEN
        IF prior.actor = caller AND prior.entry_kind = p_kind AND prior.payload = p_payload THEN
            RETURN prior.entry_id;
        END IF;
        RETURN NULL;
    END IF;

    IF p_kind = 'venues' THEN
        venue := jsonb_populate_record(NULL::public.venues, p_payload);
        IF nullif(btrim(venue.name), '') IS NULL THEN
            RAISE EXCEPTION 'Venue name is required' USING ERRCODE = '22023';
        END IF;
        INSERT INTO public.venues (name, address_line1, address_line2, city, state, postal_code, country,
                                   contact_name, contact_phone, contact_email, notes)
        VALUES (venue.name, venue.address_line1, venue.address_line2, venue.city, venue.state, venue.postal_code,
                coalesce(venue.country, 'USA'), venue.contact_name, venue.contact_phone, venue.contact_email, venue.notes)
        RETURNING id::text INTO new_id;
    ELSIF p_kind = 'musicians' THEN
        musician := jsonb_populate_record(NULL::public.musicians, p_payload);
        IF coalesce(nullif(btrim(musician.first_name), ''), nullif(btrim(musician.last_name), '')) IS NULL THEN
            RAISE EXCEPTION 'Name is required' USING ERRCODE = '22023';
        END IF;
        INSERT INTO public.musicians (first_name, last_name, email, phone, instrument, active)
        VALUES (musician.first_name, musician.last_name, musician.email, musician.phone,
                musician.instrument, coalesce(musician.active, true))
        RETURNING id::text INTO new_id;
    ELSIF p_kind = 'sound_techs' THEN
        tech := jsonb_populate_record(NULL::public.sound_techs, p_payload);
        IF coalesce(nullif(btrim(tech.first_name), ''), nullif(btrim(tech.last_name), '')) IS NULL THEN
            RAISE EXCEPTION 'Name is required' USING ERRCODE = '22023';
        END IF;
        INSERT INTO public.sound_techs (first_name, last_name, email, phone, company, active)
        VALUES (tech.first_name, tech.last_name, tech.email, tech.phone, tech.company, coalesce(tech.active, true))
        RETURNING id::text INTO new_id;
    ELSE
        RAISE EXCEPTION 'Invalid directory' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.prs_browser_directory_requests (id, actor, entry_kind, payload, entry_id)
    VALUES (p_id, caller, p_kind, p_payload, new_id);
    RETURN new_id;
END;
$$;
REVOKE ALL ON FUNCTION public.prs_browser_create_directory_entry(uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prs_browser_create_directory_entry(uuid, text, jsonb) TO authenticated;
COMMIT;
