-- Staging only. Apply after tax_record.sql.
BEGIN;
CREATE FUNCTION public.prs_browser_bulk_tax_records(p_entries jsonb, p_save boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
    item jsonb;
    record_result jsonb;
    results jsonb := '[]'::jsonb;
BEGIN
    IF p_entries IS NULL OR jsonb_typeof(p_entries) <> 'array'
        OR jsonb_array_length(p_entries) NOT BETWEEN 1 AND 100 OR p_save IS NULL THEN
        RAISE EXCEPTION 'Invalid tax record batch' USING ERRCODE = '22023';
    END IF;
    -- Use the same row lock order across batches; preserve CSV order for feedback.
    BEGIN
        FOR item IN SELECT value FROM jsonb_array_elements(p_entries) AS batch(value)
                    ORDER BY value->>'payee_type', value->>'payee_id' LOOP
            IF p_save AND (item->'change' IS NULL OR jsonb_typeof(item->'change') <> 'object') THEN
                RAISE EXCEPTION 'Missing tax record' USING ERRCODE = 'PT001';
            END IF;
            record_result := public.prs_browser_tax_record(item->>'payee_type', (item->>'payee_id')::uuid,
                                                            CASE WHEN p_save THEN item->'change' END);
            IF p_save AND record_result IS NULL THEN
                RAISE EXCEPTION 'Tax record changed or was unavailable' USING ERRCODE = 'PT001';
            END IF;
            results := results || jsonb_build_array(jsonb_build_object('row', item->'row', 'record', record_result));
        END LOOP;
    EXCEPTION WHEN SQLSTATE 'PT001' THEN
        RETURN NULL;
    END;
    RETURN (SELECT jsonb_agg(value ORDER BY (value->>'row')::integer)
            FROM jsonb_array_elements(results) AS batch(value));
END;
$$;
REVOKE ALL ON FUNCTION public.prs_browser_bulk_tax_records(jsonb, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prs_browser_bulk_tax_records(jsonb, boolean) TO service_role;
COMMIT;
