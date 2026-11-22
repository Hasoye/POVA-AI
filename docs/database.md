# Database

Supabase Postgres. Migrations in `supabase/migrations/` (apply in filename order). PRD §41.

## Entities

| Area | Tables |
|---|---|
| Users/Auth | `profiles` (username, case-insensitive unique), `user_roles` (admin / reviewer / manufacturer), `manufacturer_members` (approval workflow) |
| Catalogue | `manufacturers`, `products`, `product_variants`, `packaging_versions` (current / previous_in_circulation / retired / pending_unknown, valid-from/to, verified, last-reviewed), `product_identifiers` (GTIN etc.), `expected_features` |
| Genuine references | `reference_sources` (provenance: type, name, URL, region), `genuine_references` (status, acquisition, verified by/at/method), `reference_assets` (images), `reference_reviews` (status history, auto-written), `reference_feature_values`, `source_trust_levels` |
| Counterfeit Intelligence | `counterfeit_patterns`, `counterfeit_pattern_assets`, `counterfeit_pattern_features`, `counterfeit_reports`, `public_intelligence_sources` (with `original_source_id` for repost de-duplication), `emerging_anomaly_clusters` |
| Scans | `scans` (pre-auth token hash + expiry until claimed), `scan_images`, `scan_evidence`, `extracted_features`, `barcode_results`, `ai_analysis_runs`, `verification_results` (+ full audit JSON), `verification_checks`, `evidence_conflicts` |
| Human review | `admin_reviews`, `review_decisions` |
| User requests/reports | `product_verification_requests`, `user_product_reports` (always enter as `unverified`), `user_report_images` |
| Rules/config | `verification_rule_versions` (immutable, one active), `system_config` |
| Security/audit | `audit_logs` (append-only), `security_events`, `rate_limits` |

The genuine-reference and counterfeit-intelligence layers share no tables (PRD §12, §18).

## Integrity guards (triggers — hold even for the service role)

- Roles can only be granted by an admin; `manufacturer` role requires an approved membership.
- Manufacturer membership approval and `is_verified` require an admin.
- A reference can become `verified` only with a reviewer/admin as `verified_by` (and that must be the caller), and only if its source type counts as trusted. Social-media/user images must be re-sourced as `internal_verified` after physical verification.
- Counterfeit pattern status `under_review` / `corroborated` / `confirmed` / `rejected` requires a reviewer/admin. New intelligence starts as `reported`.
- Rule versions are immutable; only admins create/activate them.
- No deletes on genuine references, reference assets/reviews, counterfeit patterns, rule versions, verification results, review decisions, audit logs. Verification results are immutable (cascade-deleted only with the user's account).
- All privileged tables write to `audit_logs` with actor, action, object, before/after.

## RLS summary

- `anon`: no table access at all. Pre-auth scanning is server-side.
- Users: read own scans, images, results, checks, reports, requests, profile. Insert own reports/requests (status forced to `unverified`). No direct writes to scans or results.
- Manufacturer members (approved): read catalogue, edit own manufacturer, read and submit (`pending` only) references for their own products.
- Reviewers: references, intelligence, reviews, scans for escalations.
- Admins: everything above + catalogue writes, roles, rules, config, audit log reads.

## Retention & intelligence (migration 0005)

- `scan_images.purged_at`: the raw photo file was deleted by the retention policy; the row and all evidence remain.
- `scans.retention_hold` / `retention_hold_reason`: staff investigation hold. Column privileges let staff change only these two fields; changes are audited.
- `emerging_anomaly_cluster_scans`: which scans contributed to a cluster. `emerging_anomaly_clusters.independent_users` counts distinct verified accounts.
- `refresh_cluster(cluster, threshold)` and `scan_images_due_for_purge(days)`: server-only (service role).
- `system_config`: `retention.raw_scan_image_days` = 30, `intelligence.cluster_review_threshold` = 5.

## Functions

`claim_scan(scan_id, token)` · `complete_profile(username)` · `username_available(username)` (server only) · `check_rate_limit(bucket, max, window_s)` (server only) · role helpers. All `security definer` functions pin `search_path = ''`; execute is revoked from `public` and granted explicitly.

## Running migration tests locally

```bash
npm run test:db   # creates a throwaway DB, applies the Supabase shim + migrations, runs 56 assertions
```

`supabase/tests/00_supabase_shim.sql` imitates Supabase's `auth`/`storage` schemas and roles for local testing only.

## Safety

Use migrations only. Keep dev/test/prod projects separate. Never reset production; destructive production actions need explicit authorisation (PRD §53).
