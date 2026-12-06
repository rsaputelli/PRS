-- Staging only. Only the pilot server's service client can call this adapter.
BEGIN;
CREATE FUNCTION public.prs_browser_tax_record(p_type text, p_payee_id uuid, p_change jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
    tax public.payee_tax_info%ROWTYPE;
    candidate public.payee_tax_info%ROWTYPE;
    payee_exists boolean;
    version text;
BEGIN
    CASE p_type
        WHEN 'musician' THEN SELECT EXISTS (SELECT 1 FROM public.musicians WHERE id::text = p_payee_id::text) INTO payee_exists;
        WHEN 'agent' THEN SELECT EXISTS (SELECT 1 FROM public.agents WHERE id::text = p_payee_id::text) INTO payee_exists;
        WHEN 'sound_tech' THEN SELECT EXISTS (SELECT 1 FROM public.sound_techs WHERE id::text = p_payee_id::text) INTO payee_exists;
        ELSE RETURN NULL;
    END CASE;
    IF NOT payee_exists THEN
        RETURN NULL;
    END IF;
    SELECT * INTO tax FROM public.payee_tax_info WHERE payee_type::text = p_type AND payee_id::text = p_payee_id::text FOR UPDATE;
    version := CASE WHEN FOUND THEN md5(to_jsonb(tax)::text) ELSE 'new' END;
    IF p_change IS NOT NULL THEN
        IF p_change->>'version' IS DISTINCT FROM version THEN
            RETURN NULL;
        END IF;
        candidate := jsonb_populate_record(tax, p_change - 'version');
        IF candidate.tin_ciphertext IS NULL OR candidate.tin_last4 IS NULL
            OR candidate.tin_last4 !~ '^[0-9]{4}$' OR candidate.w9_received IS NULL THEN
            RAISE EXCEPTION 'A valid tax record is required' USING ERRCODE = '22023';
        END IF;
        IF version = 'new' THEN
            INSERT INTO public.payee_tax_info (payee_type, payee_id, tin_ciphertext, tin_last4, tin_key_version, w9_received)
            SELECT entry.payee_type, entry.payee_id, candidate.tin_ciphertext, candidate.tin_last4,
                   candidate.tin_key_version, candidate.w9_received
            FROM jsonb_populate_record(NULL::public.payee_tax_info,
                                       jsonb_build_object('payee_type', p_type, 'payee_id', p_payee_id)) AS entry
            ON CONFLICT DO NOTHING RETURNING * INTO tax;
        ELSE
            UPDATE public.payee_tax_info SET tin_ciphertext = candidate.tin_ciphertext, tin_last4 = candidate.tin_last4,
                tin_key_version = candidate.tin_key_version, w9_received = candidate.w9_received
            WHERE payee_type::text = p_type AND payee_id::text = p_payee_id::text RETURNING * INTO tax;
        END IF;
        IF NOT FOUND THEN
            RETURN NULL;
        END IF;
        version := md5(to_jsonb(tax)::text);
    END IF;
    RETURN jsonb_build_object('version', version, 'tin_last4', tax.tin_last4, 'w9_received', coalesce(tax.w9_received, false));
END;
$$;
REVOKE ALL ON FUNCTION public.prs_browser_tax_record(text, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prs_browser_tax_record(text, uuid, jsonb) TO service_role;
COMMIT;
