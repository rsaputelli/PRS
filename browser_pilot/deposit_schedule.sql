-- Staging only.
BEGIN;
CREATE FUNCTION public.prs_browser_edit_deposits(p_gig_id uuid, p_changes jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
    actor uuid := auth.uid();
    existing jsonb;
    proposed jsonb;
    item jsonb;
    entry public.gig_deposits%ROWTYPE;
    slot integer;
    total integer;
BEGIN
    IF actor IS NULL OR public.is_admin(actor) IS DISTINCT FROM true THEN
        RAISE insufficient_privilege;
    END IF;
    PERFORM 1 FROM public.gigs WHERE id = p_gig_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    PERFORM 1 FROM public.gig_deposits WHERE gig_id = p_gig_id ORDER BY seq FOR UPDATE;
    SELECT coalesce(jsonb_agg(jsonb_build_object('seq', seq, 'due_date', due_date,
        'amount', amount, 'is_percentage', coalesce(is_percentage, false)) ORDER BY seq), '[]'::jsonb)
    INTO existing FROM public.gig_deposits WHERE gig_id = p_gig_id;

    IF p_changes IS NOT NULL THEN
        IF p_changes->>'version' IS DISTINCT FROM md5(existing::text) THEN
            RETURN NULL;
        END IF;
        proposed := p_changes->'deposits';
        IF proposed IS NULL OR jsonb_typeof(proposed) <> 'array' OR jsonb_array_length(proposed) > 4 THEN
            RAISE EXCEPTION 'Enter up to four deposits' USING ERRCODE = '22023';
        END IF;
        IF EXISTS (
            SELECT 1 FROM jsonb_array_elements(existing) WITH ORDINALITY AS d(value, n)
            WHERE (value->>'seq')::integer IS DISTINCT FROM n
        ) THEN
            RETURN NULL;
        END IF;

        total := jsonb_array_length(proposed);
        IF EXISTS (SELECT 1 FROM public.gig_receipts WHERE gig_id = p_gig_id AND deposit_seq > total) THEN
            RETURN NULL;
        END IF;

        slot := 0;
        FOR item IN SELECT value FROM jsonb_array_elements(proposed) LOOP
            slot := slot + 1;
            entry := jsonb_populate_record(NULL::public.gig_deposits, item);
            IF entry.due_date IS NULL OR entry.amount IS NULL OR entry.is_percentage IS NULL
                OR entry.amount < 0 OR entry.amount >= 10000000000
                OR (entry.is_percentage AND entry.amount > 100) THEN
                RAISE EXCEPTION 'Invalid deposit details' USING ERRCODE = '22023';
            END IF;
            UPDATE public.gig_deposits SET due_date = entry.due_date, amount = entry.amount,
                is_percentage = entry.is_percentage WHERE gig_id = p_gig_id AND seq = slot;
            IF NOT FOUND THEN
                INSERT INTO public.gig_deposits (gig_id, seq, due_date, amount, is_percentage)
                VALUES (p_gig_id, slot, entry.due_date, entry.amount, entry.is_percentage);
            END IF;
        END LOOP;
        DELETE FROM public.gig_deposits WHERE gig_id = p_gig_id AND seq > total;
        SELECT coalesce(jsonb_agg(jsonb_build_object('seq', seq, 'due_date', due_date,
            'amount', amount, 'is_percentage', coalesce(is_percentage, false)) ORDER BY seq), '[]'::jsonb)
        INTO existing FROM public.gig_deposits WHERE gig_id = p_gig_id;
    END IF;
    RETURN jsonb_build_object('version', md5(existing::text), 'deposits', existing);
END;
$$;
REVOKE ALL ON FUNCTION public.prs_browser_edit_deposits(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prs_browser_edit_deposits(uuid, jsonb) TO authenticated;
COMMIT;
