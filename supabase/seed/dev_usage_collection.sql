-- LOCAL DEVELOPMENT AND AUTOMATED TESTS ONLY (applied by scripts/dev-db.ts together with the test shim). Never run
-- against a real project. Turns AI usage collection on so local runs exercise cost recording. The reference states
-- plainly that this is NOT an approval: production collection stays off until the owner records an approved retention
-- period and approval reference (see pova-phase40a-data-retention-and-governance-proposal.md).
update public.ai_usage_governance
   set collection_enabled = true, retention_months = 24, approved_reference = 'LOCAL TEST ONLY — not an approval', approved_on = current_date
 where id;
