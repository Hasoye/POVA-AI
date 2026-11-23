-- History hardening, following 20261123000011 (audit_logs):
--
-- 1. Application roles can't TRUNCATE tables whose rows must never be deleted.
--    These tables already refuse DELETE row by row (forbid_delete trigger) and, where they are append-only, UPDATE too
--    (forbid_update / guard triggers). TRUNCATE fires no row triggers, and the Supabase-style default privileges grant
--    it to authenticated and service_role, so it was a one-statement way around those rules. Nothing in the app
--    truncates any table, so only that bypass is removed; INSERT/SELECT/UPDATE grants are untouched, as are the
--    triggers. Ordinary mutable/deletable tables are not changed. The table owner / migration role keeps its rights.
--      append-only, immutable:        verification_results, review_decisions (audit_logs: previous migration)
--      versioned, never deleted:      verification_rule_versions (rule sets are also immutable via guard)
--      trusted-evidence history:      genuine_references, reference_assets, reference_provenance_assets, reference_reviews
--      intelligence history:          counterfeit_patterns
revoke truncate on table
  public.verification_results, public.review_decisions, public.verification_rule_versions,
  public.genuine_references, public.reference_assets, public.reference_provenance_assets, public.reference_reviews,
  public.counterfeit_patterns
from public, anon, authenticated, service_role;

-- 2. Application roles can't write audit rows directly. Every audit row is written by public.audit_row(), a
--    security-definer trigger function owned by the table owner, so it inserts with the owner's rights and keeps
--    working. service_role bypasses RLS, so without this it could insert fabricated rows; authenticated was already
--    refused by RLS (no insert policy) — this makes both explicit.
revoke insert on table public.audit_logs from public, anon, authenticated, service_role;
