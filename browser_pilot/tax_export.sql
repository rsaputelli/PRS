-- Staging only. Tax ciphertext is returned only to the server's service client.
BEGIN;
CREATE FUNCTION public.prs_browser_tax_export_payees(p_payees jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
    IF p_payees IS NULL OR jsonb_typeof(p_payees) <> 'array' OR jsonb_array_length(p_payees) > 1000 THEN
        RAISE EXCEPTION 'Invalid tax export list' USING ERRCODE = '22023';
    END IF;
    RETURN (
        WITH requested AS (
            SELECT payee_type, payee_id FROM jsonb_to_recordset(p_payees) AS req(payee_type text, payee_id text)
        ), people AS (
            SELECT req.*, to_jsonb(m) AS contact FROM requested req JOIN public.musicians m
                ON req.payee_type = 'musician' AND req.payee_id = m.id::text
            UNION ALL
            SELECT req.*, to_jsonb(a) AS contact FROM requested req JOIN public.agents a
                ON req.payee_type = 'agent' AND req.payee_id = a.id::text
            UNION ALL
            SELECT req.*, to_jsonb(s) AS contact FROM requested req JOIN public.sound_techs s
                ON req.payee_type = 'sound_tech' AND req.payee_id = s.id::text
        )
        SELECT coalesce(jsonb_agg(jsonb_build_object(
            'payee_type', people.payee_type, 'payee_id', people.payee_id,
            'name', coalesce(nullif(contact->>'name_for_1099', ''), nullif(contact->>'display_name', ''),
                nullif(contact->>'stage_name', ''), nullif(btrim(concat_ws(' ', contact->>'first_name', contact->>'last_name')), '')),
            'company', contact->>'company', 'address', contact->>'address', 'address2', contact->>'address2',
            'city', contact->>'city', 'state', contact->>'state', 'zip', contact->>'zip',
            'email', contact->>'email', 'active', CASE WHEN contact ? 'active' THEN coalesce((contact->>'active')::boolean, false) ELSE true END,
            'tin_ciphertext', tax.tin_ciphertext
        )), '[]'::jsonb)
        FROM people JOIN public.payee_tax_info tax
          ON tax.payee_type::text = people.payee_type AND tax.payee_id::text = people.payee_id
        WHERE nullif(tax.tin_ciphertext::text, '') IS NOT NULL
    );
END;
$$;
REVOKE ALL ON FUNCTION public.prs_browser_tax_export_payees(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prs_browser_tax_export_payees(jsonb) TO service_role;
COMMIT;
