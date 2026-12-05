-- Staging only. Apply alongside closeout.sql.
BEGIN;
CREATE TABLE public.prs_browser_receipt_requests (
    request_id uuid PRIMARY KEY,
    gig_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    payload jsonb NOT NULL,
    receipt_id text NOT NULL
);
ALTER TABLE public.prs_browser_receipt_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.prs_browser_receipt_requests FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.prs_browser_add_receipt(p_gig_id uuid, p_receipt jsonb)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
    actor uuid := auth.uid();
    request_key uuid := (p_receipt->>'request_id')::uuid;
    current_status text;
    prior public.prs_browser_receipt_requests%ROWTYPE;
    receipt public.gig_receipts%ROWTYPE;
    new_id text;
BEGIN
    IF actor IS NULL OR public.is_admin(actor) IS DISTINCT FROM true THEN
        RAISE insufficient_privilege;
    END IF;
    IF request_key IS NULL OR p_gig_id IS NULL THEN
        RAISE EXCEPTION 'Invalid receipt request' USING ERRCODE = '22023';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(request_key::text, 0));
    SELECT * INTO prior FROM public.prs_browser_receipt_requests WHERE request_id = request_key;
    IF FOUND THEN
        IF prior.gig_id = p_gig_id AND prior.actor_id = actor AND prior.payload = p_receipt THEN
            RETURN prior.receipt_id;
        END IF;
        RETURN NULL;
    END IF;

    SELECT closeout_status INTO current_status FROM public.gigs WHERE id = p_gig_id FOR UPDATE;
    IF NOT FOUND OR current_status IS NULL OR current_status NOT IN ('open', 'draft') THEN
        RETURN NULL;
    END IF;
    IF p_receipt->>'receipt_type' IS NULL OR p_receipt->>'receipt_type' NOT IN ('deposit', 'final', 'other')
        OR coalesce(p_receipt->>'method', '') NOT IN ('', 'Check', 'Zelle', 'Cash', 'Venmo', 'Other')
        OR length(coalesce(p_receipt->>'reference', '')) > 500
        OR length(coalesce(p_receipt->>'notes', '')) > 2000 THEN
        RAISE EXCEPTION 'Invalid receipt fields' USING ERRCODE = '22023';
    END IF;
    receipt := jsonb_populate_record(NULL::public.gig_receipts, jsonb_build_object(
        'received_on', p_receipt->>'received_on', 'amount', p_receipt->>'amount',
        'receipt_type', p_receipt->>'receipt_type', 'method', nullif(p_receipt->>'method', ''),
        'reference', nullif(btrim(p_receipt->>'reference'), ''), 'notes', nullif(btrim(p_receipt->>'notes'), '')
    ));
    IF receipt.amount IS NULL OR receipt.amount <= 0 OR receipt.amount >= 10000000000
        OR receipt.amount <> round(receipt.amount::numeric, 2) OR receipt.received_on IS NULL THEN
        RAISE EXCEPTION 'Invalid receipt amount or date' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.gig_receipts (gig_id, received_on, amount, receipt_type, method, reference, notes)
    VALUES (p_gig_id, receipt.received_on, receipt.amount, receipt.receipt_type, receipt.method, receipt.reference, receipt.notes)
    RETURNING id::text INTO new_id;
    INSERT INTO public.prs_browser_receipt_requests (request_id, gig_id, actor_id, payload, receipt_id)
    VALUES (request_key, p_gig_id, actor, p_receipt, new_id);
    RETURN new_id;
END;
$$;
REVOKE ALL ON FUNCTION public.prs_browser_add_receipt(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prs_browser_add_receipt(uuid, jsonb) TO authenticated;
COMMIT;
