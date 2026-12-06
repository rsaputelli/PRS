-- Staging only.
BEGIN;
CREATE TABLE public.prs_browser_test_delivery (
    delivery_key text PRIMARY KEY,
    actor uuid NOT NULL DEFAULT auth.uid(),
    status text NOT NULL DEFAULT 'processing' CHECK (status IN ('processing', 'sent', 'uncertain')),
    created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.prs_browser_test_delivery ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.prs_browser_test_delivery FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.prs_browser_test_delivery TO authenticated;
GRANT UPDATE (status) ON public.prs_browser_test_delivery TO authenticated;
CREATE POLICY test_delivery_select ON public.prs_browser_test_delivery FOR SELECT TO authenticated
    USING (public.is_admin(auth.uid()));
CREATE POLICY test_delivery_insert ON public.prs_browser_test_delivery FOR INSERT TO authenticated
    WITH CHECK (public.is_admin(auth.uid()) AND actor = auth.uid() AND status = 'processing');
CREATE POLICY test_delivery_finish ON public.prs_browser_test_delivery FOR UPDATE TO authenticated
    USING (public.is_admin(auth.uid()) AND actor = auth.uid() AND status = 'processing')
    WITH CHECK (public.is_admin(auth.uid()) AND actor = auth.uid() AND status IN ('sent', 'uncertain'));
COMMIT;
