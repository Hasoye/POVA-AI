"""Regenerates supabase/tests/supabase_rls_check.sql (rollback-wrapped, no psql meta-commands) from the local suite."""
src = open("supabase/tests/10_security_tests.sql").read()
body = src.split("create schema t;", 1)[1]
body = body.replace("\\echo 'ALL DATABASE TESTS PASSED'", "select 'ALL DATABASE TESTS PASSED (rolled back, nothing persisted)' as result;")
body = body.replace("set client_min_messages = notice;", "")
header = open("supabase/tests/supabase_rls_check.sql").read().split("create schema t;", 1)[0]
open("supabase/tests/supabase_rls_check.sql", "w").write(header + "create schema t;" + body.rstrip() + "\nrollback;\n")
