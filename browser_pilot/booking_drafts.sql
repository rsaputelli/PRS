-- Apply to the browser pilot's staging database.
BEGIN;

CREATE TABLE public.prs_browser_booking_drafts (
    id uuid PRIMARY KEY,
    owner_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
    booking jsonb NOT NULL CHECK (jsonb_typeof(booking) = 'object'),
    created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.prs_browser_booking_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.prs_browser_booking_drafts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.prs_browser_booking_drafts TO authenticated;

CREATE POLICY browser_drafts_select ON public.prs_browser_booking_drafts
    FOR SELECT TO authenticated
    USING (owner_id = auth.uid() AND public.is_admin(auth.uid()));

CREATE POLICY browser_drafts_insert ON public.prs_browser_booking_drafts
    FOR INSERT TO authenticated
    WITH CHECK (owner_id = auth.uid() AND public.is_admin(auth.uid()));

CREATE INDEX browser_drafts_owner_created_idx
    ON public.prs_browser_booking_drafts (owner_id, created_at DESC, id);

COMMIT;
