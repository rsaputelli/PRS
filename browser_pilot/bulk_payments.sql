-- Staging only. Apply after payment_entry.sql.
BEGIN;
CREATE FUNCTION public.prs_browser_record_bulk_payments(p_gig_id uuid, p_entries jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
    actor uuid := auth.uid();
    entry jsonb;
    payment_id text;
    payment_ids text[] := '{}';
    request_key bigint;
BEGIN
    IF actor IS NULL OR public.is_admin(actor) IS DISTINCT FROM true THEN
        RAISE insufficient_privilege;
    END IF;
    IF p_entries IS NULL OR jsonb_typeof(p_entries) <> 'array'
        OR jsonb_array_length(p_entries) NOT BETWEEN 1 AND 20 THEN
        RAISE EXCEPTION 'Enter between one and twenty payments' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (
        SELECT 1 FROM jsonb_array_elements(p_entries) AS entries(value)
        GROUP BY value->>'kind', (value->>'payee_id')::uuid, nullif(value->>'role', '')
        HAVING count(*) > 1
    ) OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(p_entries) AS entries(value)
        GROUP BY (value->>'request_id')::uuid
        HAVING count(*) > 1
    ) THEN
        RETURN NULL;
    END IF;
    -- Acquire every payment request lock before the gig lock used by the single-payment function.
    FOR request_key IN
        SELECT DISTINCT hashtextextended(((value->>'request_id')::uuid)::text, 0)
        FROM jsonb_array_elements(p_entries) AS entries(value) ORDER BY 1
    LOOP
        PERFORM pg_advisory_xact_lock(request_key);
    END LOOP;

    BEGIN
        FOR entry IN SELECT value FROM jsonb_array_elements(p_entries) AS entries(value) LOOP
            payment_id := public.prs_browser_record_payee_payment(p_gig_id, entry);
            IF payment_id IS NULL THEN
                RAISE EXCEPTION 'Bulk payment could not be recorded' USING ERRCODE = 'PR001';
            END IF;
            payment_ids := array_append(payment_ids, payment_id);
        END LOOP;
    EXCEPTION WHEN SQLSTATE 'PR001' THEN
        RETURN NULL;
    END;
    RETURN to_jsonb(payment_ids);
END;
$$;
REVOKE ALL ON FUNCTION public.prs_browser_record_bulk_payments(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prs_browser_record_bulk_payments(uuid, jsonb) TO authenticated;
COMMIT;
