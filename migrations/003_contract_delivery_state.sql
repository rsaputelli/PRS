-- Serialize contract sends per gig and atomically record Gmail acceptance.
-- Uses existing tables; no mail is sent by this function.
CREATE OR REPLACE FUNCTION public.contract_delivery_state(
    p_action text, p_gig_id uuid, p_recipient text, p_version integer,
    p_sha256 text, p_filename text, p_message_id text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_contract public.gigs_private%ROWTYPE;
    v_audit public.email_audit%ROWTYPE;
    v_token text;
    v_now timestamptz := now();
BEGIN
    IF p_action IS NULL OR p_action NOT IN ('claim', 'accepted', 'uncertain', 'failed')
       OR nullif(trim(p_recipient), '') IS NULL
       OR p_version IS NULL OR p_version < 1
       OR p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$'
       OR nullif(p_filename, '') IS NULL THEN
        RAISE EXCEPTION 'Invalid contract delivery request';
    END IF;
    SELECT * INTO STRICT v_contract FROM public.gigs_private
      WHERE gig_id = p_gig_id FOR UPDATE;
    IF coalesce(v_contract.contract_version, 1) <> p_version THEN
        RAISE EXCEPTION 'Contract version changed; regenerate and review before sending';
    END IF;
    v_token := 'contract-v1:' || p_gig_id || ':' || p_version || ':' || lower(trim(p_recipient));
    SELECT * INTO v_audit FROM public.email_audit
      WHERE kind = 'contract_email' AND token = v_token ORDER BY id DESC LIMIT 1;

    IF p_action = 'claim' THEN
        IF FOUND AND v_audit.status <> 'failed' THEN
            RAISE EXCEPTION 'Contract send already recorded or pending/unverified; reconcile Sent Mail before any resend';
        END IF;
        -- Older sends lack a version/receipt and may have failed after submission.
        IF EXISTS (SELECT 1 FROM public.email_audit
            WHERE gig_id = p_gig_id AND kind = 'contract_email'
              AND lower(trim(recipient_email)) = lower(trim(p_recipient))
              AND NOT (coalesce(detail, '{}'::jsonb) ? 'contract_version')
              AND status <> 'dry-run') THEN
            RAISE EXCEPTION 'Legacy contract send requires Sent Mail reconciliation before sending';
        END IF;
        IF v_audit.id IS NULL AND
           (v_contract.contract_last_sent_at IS NOT NULL OR v_contract.contract_sent_at IS NOT NULL)
           AND NOT EXISTS (SELECT 1 FROM public.email_audit
             WHERE gig_id = p_gig_id AND kind = 'contract_email' AND status = 'sent'
               AND (detail->>'contract_version')::integer < p_version
               AND nullif(detail->>'gmail_message_id', '') IS NOT NULL) THEN
            RAISE EXCEPTION 'Contract has prior sent timestamps; reconcile history before sending';
        END IF;
        IF v_audit.id IS NULL THEN
            INSERT INTO public.email_audit(kind, gig_id, recipient_email, token, status, ts, detail)
            VALUES ('contract_email', p_gig_id, trim(p_recipient), v_token, 'pending', v_now,
              jsonb_build_object('contract_version', p_version, 'docx_sha256', p_sha256,
                                 'filename', p_filename)) RETURNING * INTO v_audit;
        ELSE
            UPDATE public.email_audit SET status = 'pending', ts = v_now,
              detail = jsonb_build_object('contract_version', p_version, 'docx_sha256', p_sha256,
                                         'filename', p_filename)
              WHERE id = v_audit.id RETURNING * INTO v_audit;
        END IF;
        RETURN jsonb_build_object('status', 'pending', 'token', v_token);
    END IF;

    IF v_audit.id IS NULL OR v_audit.detail->>'docx_sha256' IS DISTINCT FROM p_sha256 THEN
        RAISE EXCEPTION 'Matching contract delivery claim not found';
    END IF;
    IF p_action = 'accepted' THEN
        IF nullif(trim(p_message_id), '') IS NULL THEN
            RAISE EXCEPTION 'Gmail message ID is required to mark a contract sent';
        END IF;
        IF v_audit.status = 'sent' THEN
            IF v_audit.detail->>'gmail_message_id' IS DISTINCT FROM p_message_id THEN
                RAISE EXCEPTION 'Contract already has a different Gmail receipt';
            END IF;
            RETURN jsonb_build_object('status', 'sent', 'id', p_message_id);
        END IF;
        IF v_audit.status NOT IN ('pending', 'uncertain') THEN
            RAISE EXCEPTION 'Contract delivery is not pending';
        END IF;
        UPDATE public.email_audit SET status = 'sent', ts = v_now,
          detail = detail || jsonb_build_object('gmail_message_id', p_message_id,
                                               'submitted_at', v_now)
          WHERE id = v_audit.id;
        UPDATE public.gigs_private SET
          contract_status = CASE WHEN contract_signed_at IS NOT NULL
            OR lower(coalesce(contract_status, '')) = 'signed' THEN contract_status ELSE 'sent' END,
          contract_sent_at = coalesce(contract_sent_at, v_now),
          contract_last_sent_at = v_now
          WHERE gig_id = p_gig_id;
        RETURN jsonb_build_object('status', 'sent', 'id', p_message_id);
    END IF;
    -- Never downgrade a receipt already committed by an earlier completion call.
    UPDATE public.email_audit SET status = p_action, ts = v_now
      WHERE id = v_audit.id AND status = 'pending';
    RETURN jsonb_build_object('status', p_action);
END;
$$;
REVOKE ALL ON FUNCTION public.contract_delivery_state(text,uuid,text,integer,text,text,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.contract_delivery_state(text,uuid,text,integer,text,text,text)
  TO service_role;
