---
name: pova-db-migration
description: Use when adding or changing P.O.V.A database tables, RLS policies, triggers, functions or storage buckets.
---

# P.O.V.A database changes

1. Create a new file `supabase/migrations/<YYYYMMDDHHMMSS>_<name>.sql`. Never edit a migration that has run in any shared environment.
2. Every new table: `enable` + `force row level security`, explicit policies per role, and an `audit_row` trigger if admins/reviewers write to it.
3. `security definer` functions: `set search_path = ''`, schema-qualify everything, revoke from `public`, grant only to the roles that need it. Use `public.caller_role()` / `public.is_owner_session()` (not `current_user`) to check who is calling — inside a definer function `current_user` is the owner.
4. Evidence tables (references, patterns, results, audit) are never hard-deleted; use status `archived`.
5. Add assertions to `supabase/tests/10_security_tests.sql` for each new permission boundary (who can and who can't).
6. Run `npm run test:db` (needs a local Postgres; the shim imitates Supabase auth/storage). Then update `docs/database.md`.
7. Apply to dev → test → production in that order. Destructive production actions require explicit authorisation from the owner.
