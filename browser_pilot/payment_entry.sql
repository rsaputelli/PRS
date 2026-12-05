-- Staging only.
BEGIN;
CREATE TABLE public.prs_browser_payment_requests (
    id uuid PRIMARY KEY,
    actor uuid NOT NULL,
    gig_id uuid NOT NULL,
    payload jsonb NOT NULL,
    payment_id text NOT NULL
);
ALTER TABLE public.prs_browser_payment_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.prs_browser_payment_requests FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.prs_browser_record_payee_payment(p_gig_id uuid, p_payload jsonb)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
    actor_id uuid := auth.uid();
    request_id uuid := (p_payload->>'request_id')::uuid;
    gig public.gigs%ROWTYPE;
    prior public.prs_browser_payment_requests%ROWTYPE;
    payment public.gig_payments%ROWTYPE;
    name text;
    saved_id text;
BEGIN
    IF actor_id IS NULL OR public.is_admin(actor_id) IS DISTINCT FROM true THEN
        RAISE insufficient_privilege;
    END IF;
    IF request_id IS NULL OR p_gig_id IS NULL THEN
        RAISE EXCEPTION 'Invalid payment request' USING ERRCODE = '22023';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended(request_id::text, 0));
    SELECT * INTO prior FROM public.prs_browser_payment_requests WHERE id = request_id;
    IF FOUND THEN
        IF prior.actor = actor_id AND prior.gig_id = p_gig_id AND prior.payload = p_payload THEN
            RETURN prior.payment_id;
        END IF;
        RETURN NULL;
    END IF;

    SELECT * INTO gig FROM public.gigs WHERE id = p_gig_id FOR UPDATE;
    IF NOT FOUND OR gig.closeout_status IS NULL OR gig.closeout_status NOT IN ('open', 'draft') THEN
        RETURN NULL;
    END IF;

    payment := jsonb_populate_record(NULL::public.gig_payments, jsonb_build_object(
        'kind', p_payload->>'kind', 'payee_id', p_payload->>'payee_id',
        'role', nullif(p_payload->>'role', ''), 'amount', p_payload->>'amount',
        'method', p_payload->>'method', 'paid_on', p_payload->>'paid_on',
        'reference', nullif(btrim(p_payload->>'reference'), '')
    ));
    IF payment.amount IS NULL OR payment.amount <= 0 OR payment.amount >= 10000000000
        OR payment.amount <> round(payment.amount::numeric, 2) OR payment.paid_on IS NULL
        OR payment.method IS NULL OR payment.method NOT IN ('Check', 'Zelle', 'Cash', 'Venmo', 'Other')
        OR length(coalesce(payment.reference, '')) > 1000 THEN
        RAISE EXCEPTION 'Invalid payment details' USING ERRCODE = '22023';
    END IF;

    IF payment.kind = 'musician' THEN
        SELECT m.display_name INTO name
        FROM public.gig_musicians gm JOIN public.musicians m ON m.id = gm.musician_id
        WHERE gm.gig_id = p_gig_id AND gm.musician_id::text = payment.payee_id::text
            AND gm.role IS NOT DISTINCT FROM payment.role;
    ELSIF payment.kind = 'agent' AND gig.agent_id::text = payment.payee_id::text AND payment.role IS NULL THEN
        SELECT display_name INTO name FROM public.agents WHERE id = gig.agent_id;
    ELSIF payment.kind = 'sound' AND gig.sound_tech_id::text = payment.payee_id::text AND payment.role IS NULL THEN
        SELECT display_name INTO name FROM public.sound_techs WHERE id = gig.sound_tech_id;
    END IF;
    IF name IS NULL THEN
        RETURN NULL;
    END IF;
    IF (p_payload->>'allow_additional')::boolean IS DISTINCT FROM true AND EXISTS (
        SELECT 1 FROM public.gig_payments
        WHERE gig_id = p_gig_id AND kind = payment.kind AND payee_id = payment.payee_id
            AND role IS NOT DISTINCT FROM payment.role
    ) THEN
        RETURN NULL;
    END IF;

    INSERT INTO public.gig_payments (gig_id, kind, payee_id, payee_name, role, amount, due_on, paid_on,
                                     method, reference, fee_withheld, eligible_1099)
    VALUES (p_gig_id, payment.kind, payment.payee_id, name, payment.role, payment.amount, payment.paid_on,
            payment.paid_on, payment.method, payment.reference, 0, true)
    RETURNING id::text INTO saved_id;
    INSERT INTO public.prs_browser_payment_requests (id, actor, gig_id, payload, payment_id)
    VALUES (request_id, actor_id, p_gig_id, p_payload, saved_id);
    RETURN saved_id;
END;
$$;
REVOKE ALL ON FUNCTION public.prs_browser_record_payee_payment(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prs_browser_record_payee_payment(uuid, jsonb) TO authenticated;
COMMIT;
