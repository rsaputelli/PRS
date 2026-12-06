-- Staging only. Returns a review dataset without tax identifiers.
BEGIN;
CREATE FUNCTION public.prs_browser_tax_payment_totals(p_year integer)
RETURNS TABLE (payee_type text, payee_id text, payee_name text, net_total text)
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
    IF auth.uid() IS NULL OR public.is_admin(auth.uid()) IS DISTINCT FROM true THEN
        RAISE insufficient_privilege;
    END IF;
    IF p_year IS NULL OR p_year NOT BETWEEN 2000 AND 2100 THEN
        RAISE EXCEPTION 'Invalid review year' USING ERRCODE = '22023';
    END IF;
    RETURN QUERY
        WITH paid AS (
            SELECT CASE lower(btrim(p.kind)) WHEN 'sound' THEN 'sound_tech'
                       ELSE lower(btrim(p.kind)) END AS category,
                   p.payee_id::text AS identifier, p.payee_name::text AS historical_name,
                   p.paid_on, p.id, coalesce(p.net_amount, 0)::numeric AS net
            FROM public.gig_payments AS p
            WHERE p.paid_on >= make_date(p_year, 1, 1) AND p.paid_on < make_date(p_year + 1, 1, 1)
                AND p.eligible_1099 IS TRUE AND p.payee_id IS NOT NULL
                AND p.payee_id::text <> '81f4e9ef-5f7d-44cb-95e9-b9dcf8d53135'
        ), totals AS (
            SELECT paid.category, paid.identifier, round(sum(paid.net), 2) AS total
            FROM paid WHERE paid.category IN ('musician', 'agent', 'sound_tech')
            GROUP BY paid.category, paid.identifier
        ), names AS (
            SELECT DISTINCT ON (paid.category, paid.identifier) paid.category, paid.identifier, paid.historical_name
            FROM paid WHERE nullif(btrim(paid.historical_name), '') IS NOT NULL
            ORDER BY paid.category, paid.identifier, paid.paid_on DESC, paid.id DESC
        )
        SELECT t.category, t.identifier,
               coalesce(nullif(m.display_name, ''), nullif(a.display_name, ''), nullif(s.display_name, ''),
                        n.historical_name, 'Unnamed payee')::text, t.total::text
        FROM totals t
        LEFT JOIN names n ON n.category = t.category AND n.identifier = t.identifier
        LEFT JOIN public.musicians m ON t.category = 'musician' AND m.id::text = t.identifier
        LEFT JOIN public.agents a ON t.category = 'agent' AND a.id::text = t.identifier
        LEFT JOIN public.sound_techs s ON t.category = 'sound_tech' AND s.id::text = t.identifier
        ORDER BY t.category, t.total DESC, t.identifier;
END;
$$;
REVOKE ALL ON FUNCTION public.prs_browser_tax_payment_totals(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prs_browser_tax_payment_totals(integer) TO authenticated;
COMMIT;
