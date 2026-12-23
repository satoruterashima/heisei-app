#!/usr/bin/env bash
set -euo pipefail

# Local-only real DB/API integration test. It never reads a configured DB URL.
if ! command -v docker >/dev/null 2>&1; then
  echo "BLOCKED: docker is required" >&2
  exit 2
fi
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
container="heisei-api-db-${PPID}-${RANDOM}"
trap 'docker rm -f "$container" >/dev/null 2>&1 || true' EXIT
started=0
for attempt in 1 2 3; do
  echo "INFO: isolated PostgreSQL container start attempt $attempt"
  if docker run --name "$container" -p 127.0.0.1::5432 -e POSTGRES_PASSWORD=local-only-password -e POSTGRES_DB=heisei_local -d postgres:16-alpine >/dev/null; then
    started=1
    break
  fi
  docker rm -f "$container" >/dev/null 2>&1 || true
  sleep 2
done
if [[ "$started" != 1 ]]; then
  echo "FAIL: could not start isolated PostgreSQL container" >&2
  exit 1
fi
# Wait for the final TCP server rather than PostgreSQL's init-only Unix socket.
ready=0
for _ in $(seq 1 45); do
  if docker exec "$container" pg_isready -h 127.0.0.1 -U postgres -d heisei_local >/dev/null 2>&1 &&
     docker exec "$container" psql -h 127.0.0.1 -U postgres -d heisei_local -Atqc 'SELECT 1' >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 1
done
if [[ "$ready" != 1 ]]; then
  echo "FAIL: isolated PostgreSQL did not become ready" >&2
  docker logs --tail 50 "$container" >&2 || true
  exit 1
fi
psql_file() { docker exec -i "$container" psql -h 127.0.0.1 -q -v ON_ERROR_STOP=1 -U postgres -d heisei_local "$@"; }
psql_file < "$repo_root/packages/database/drizzle/0000_baseline_profiles.sql" >/dev/null
psql_file < "$repo_root/packages/database/drizzle/0000_auth_foundation.sql" >/dev/null
psql_file < "$repo_root/packages/database/drizzle/roles.sql" >/dev/null
psql_file < "$repo_root/packages/database/drizzle/0001_profile_visibility.sql" >/dev/null
psql_file < "$repo_root/packages/database/drizzle/0002_report_foundation_g4a.sql" >/dev/null
psql_file < "$repo_root/packages/database/drizzle/0003_report_atomic_boundary_g4b1.sql" >/dev/null
psql_file < "$repo_root/packages/database/drizzle/0004_report_repository_g4b2.sql" >/dev/null
psql_file < "$repo_root/packages/database/drizzle/roles.sql" >/dev/null
psql_file < "$repo_root/packages/database/drizzle/0007_report_operator_reconciliation.sql" >/dev/null
psql_file < "$repo_root/packages/database/drizzle/roles.sql" >/dev/null
psql_file < "$repo_root/packages/database/drizzle/0008_report_reconciliation_operations.sql" >/dev/null
psql_file < "$repo_root/packages/database/drizzle/roles.sql" >/dev/null
# Reapply the local foundation and role grants to verify migration idempotency.
psql_file < "$repo_root/packages/database/drizzle/0000_auth_foundation.sql" >/dev/null
psql_file < "$repo_root/packages/database/drizzle/roles.sql" >/dev/null
psql_file < "$repo_root/packages/database/drizzle/0002_report_foundation_g4a.sql" >/dev/null
psql_file < "$repo_root/packages/database/drizzle/0003_report_atomic_boundary_g4b1.sql" >/dev/null
psql_file < "$repo_root/packages/database/drizzle/0004_report_repository_g4b2.sql" >/dev/null
psql_file < "$repo_root/packages/database/drizzle/roles.sql" >/dev/null
psql_file < "$repo_root/packages/database/drizzle/0001_profile_visibility.sql" >/dev/null
# Migration 0009 verification (HEISEI-WEB-004-A-R1): rows and policies that exist before it
# must survive it, and it must be safe to apply twice.
psql_file <<'SQL' >/dev/null
INSERT INTO profiles (id, username, display_name, auth_subject, auth_level)
VALUES ('00000000-0000-4000-8000-0000000000a1', 'pre0009-user', 'Before 0009', 'pre-0009-subject', 1);
INSERT INTO user_verifications (user_id, kind, status, verification_version)
VALUES ('00000000-0000-4000-8000-0000000000a1', 'email_verified', 'verified', 'pre-0009');
SQL
query() { docker exec -i "$container" psql -h 127.0.0.1 -Atq -v ON_ERROR_STOP=1 -U postgres -d heisei_local -c "$1"; }
expect_eq() { # name actual expected
  if [[ "$2" != "$3" ]]; then echo "FAIL: 0009 check '$1': expected '$3' but got '$2'" >&2; exit 1; fi
  echo "PASS: 0009 check '$1'"
}
policies_before="$(query "SELECT count(*) FROM pg_policies WHERE tablename IN ('profiles','user_verifications','blocks','audit_logs')")"
profiles_before="$(query "SELECT count(*) FROM profiles")"
# Applied twice to verify that the migration can be re-run.
psql_file < "$repo_root/packages/database/drizzle/0009_account_identity.sql" >/dev/null
psql_file < "$repo_root/packages/database/drizzle/0009_account_identity.sql" >/dev/null
expect_eq "existing profile row preserved" "$(query "SELECT display_name || '/' || auth_subject || '/' || auth_level FROM profiles WHERE id = '00000000-0000-4000-8000-0000000000a1'")" "Before 0009/pre-0009-subject/1"
expect_eq "existing verification preserved" "$(query "SELECT count(*) FROM user_verifications WHERE user_id = '00000000-0000-4000-8000-0000000000a1' AND status = 'verified'")" "1"
expect_eq "profile count unchanged" "$(query "SELECT count(*) FROM profiles")" "$profiles_before"
expect_eq "existing policies unchanged" "$(query "SELECT count(*) FROM pg_policies WHERE tablename IN ('profiles','user_verifications','blocks','audit_logs')")" "$policies_before"
expect_eq "legacy row is not mapped by guessing" "$(query "SELECT count(*) FROM auth_identities WHERE user_id = '00000000-0000-4000-8000-0000000000a1'")" "0"
expect_eq "RLS enabled on the new tables" "$(query "SELECT string_agg(relname, ',' ORDER BY relname) FROM pg_class WHERE relname IN ('auth_identities','phone_claims') AND relrowsecurity")" "auth_identities,phone_claims"
expect_eq "new roles cannot log in or bypass RLS" "$(query "SELECT count(*) FROM pg_roles WHERE rolname IN ('heisei_registrar','heisei_account_admin') AND NOT rolcanlogin AND NOT rolbypassrls AND NOT rolsuper")" "2"
expect_eq "no plaintext phone column" "$(query "SELECT count(*) FROM information_schema.columns WHERE table_name = 'phone_claims' AND column_name IN ('phone','phone_number','e164','number')")" "0"
expect_eq "second run created no duplicate objects" "$(query "SELECT count(*) FROM pg_proc WHERE proname IN ('heisei_register_account','heisei_claim_phone','heisei_set_account_status','heisei_assert_account_active','heisei_backfill_legacy_identities')")" "5"
# Migration 0010 verification (HEISEI-WEB-004-B-R1): applied on top of 0009 with data in place, twice.
# 0009 itself is not touched. The fixture user of 0009 keeps its level and evidence.
policies_before_0010="$(query "SELECT count(*) FROM pg_policies WHERE tablename IN ('profiles','user_verifications','blocks','audit_logs','auth_identities','phone_claims')")"
profiles_before_0010="$(query "SELECT count(*) FROM profiles")"
psql_file < "$repo_root/packages/database/drizzle/0010_auth_evidence_and_provider_revocation.sql" >/dev/null
psql_file < "$repo_root/packages/database/drizzle/0010_auth_evidence_and_provider_revocation.sql" >/dev/null
expect_eq "0010: existing profile row preserved" "$(query "SELECT display_name || '/' || auth_subject || '/' || auth_level FROM profiles WHERE id = '00000000-0000-4000-8000-0000000000a1'")" "Before 0009/pre-0009-subject/1"
expect_eq "0010: existing verification preserved" "$(query "SELECT count(*) FROM user_verifications WHERE user_id = '00000000-0000-4000-8000-0000000000a1' AND status = 'verified'")" "1"
expect_eq "0010: profile count unchanged" "$(query "SELECT count(*) FROM profiles")" "$profiles_before_0010"
expect_eq "0010: no existing policy changed or added" "$(query "SELECT count(*) FROM pg_policies WHERE tablename IN ('profiles','user_verifications','blocks','audit_logs','auth_identities','phone_claims')")" "$policies_before_0010"
expect_eq "0010: evidence_at added, nullable, old rows untouched" "$(query "SELECT is_nullable || '/' || (SELECT count(*) FROM user_verifications WHERE evidence_at IS NOT NULL) FROM information_schema.columns WHERE table_name = 'user_verifications' AND column_name = 'evidence_at'")" "YES/0"
expect_eq "0010: RLS enabled on the revocation ledger and no policy lets anyone read it" "$(query "SELECT (SELECT relrowsecurity FROM pg_class WHERE relname = 'provider_revocations')::text || '/' || (SELECT count(*) FROM pg_policies WHERE tablename = 'provider_revocations')")" "true/0"
expect_eq "0010: functions exist once each (second run created no duplicates)" "$(query "SELECT count(*) FROM pg_proc WHERE proname IN ('heisei_sync_identity_evidence','heisei_declare_age','heisei_supported_level','heisei_verification_kinds','heisei_request_provider_revocation','heisei_claim_provider_revocations','heisei_complete_provider_revocation','heisei_fail_provider_revocation','heisei_claim_phone')")" "9"
expect_eq "0010: every new function is SECURITY DEFINER with a fixed search_path" "$(query "SELECT count(*) FROM pg_proc WHERE proname IN ('heisei_sync_identity_evidence','heisei_declare_age','heisei_supported_level','heisei_verification_kinds','heisei_request_provider_revocation','heisei_claim_provider_revocations','heisei_complete_provider_revocation','heisei_fail_provider_revocation','heisei_claim_phone') AND prosecdef AND proconfig::text LIKE '%search_path=public, pg_temp%'")" "9"
expect_eq "0010: PUBLIC cannot execute the new functions" "$(query "SELECT count(*) FROM pg_proc WHERE proname LIKE 'heisei_%' AND proname IN ('heisei_sync_identity_evidence','heisei_declare_age','heisei_supported_level','heisei_verification_kinds','heisei_request_provider_revocation','heisei_claim_provider_revocations','heisei_complete_provider_revocation','heisei_fail_provider_revocation') AND has_function_privilege('public', oid, 'EXECUTE')")" "0"
expect_eq "0010: the app role cannot read the revocation ledger or the identity table" "$(query "SELECT has_table_privilege('heisei_app', 'provider_revocations', 'SELECT')::text || '/' || has_table_privilege('heisei_app', 'auth_identities', 'SELECT')::text")" "false/false"
expect_eq "0010: registrar and account admin hold exactly their own functions" "$(query "SELECT has_function_privilege('heisei_registrar', 'heisei_sync_identity_evidence(text,text,boolean,timestamptz,timestamptz)', 'EXECUTE')::text || '/' || has_function_privilege('heisei_registrar', 'heisei_claim_provider_revocations(integer)', 'EXECUTE')::text || '/' || has_function_privilege('heisei_account_admin', 'heisei_claim_provider_revocations(integer)', 'EXECUTE')::text || '/' || has_function_privilege('heisei_account_admin', 'heisei_sync_identity_evidence(text,text,boolean,timestamptz,timestamptz)', 'EXECUTE')::text")" "true/false/true/false"
# Migration 0011 verification (HEISEI-WEB-004-B-R2): lease fencing for the revocation ledger, applied on top
# of 0010 with a pending row in place, twice. 0010 itself is not touched.
psql_file <<'SQL' >/dev/null
INSERT INTO profiles (id, username, display_name, auth_subject, auth_level) VALUES ('00000000-0000-4000-8000-0000000000b1', 'pre0011-user', 'Before 0011', 'pre-0011-subject', 0) ON CONFLICT DO NOTHING;
INSERT INTO auth_identities (issuer, subject, user_id) VALUES ('https://pre0011.test', 'pre-0011-subject', '00000000-0000-4000-8000-0000000000b1') ON CONFLICT DO NOTHING;
INSERT INTO provider_revocations (issuer, subject, user_id, requested_boundary) VALUES ('https://pre0011.test', 'pre-0011-subject', '00000000-0000-4000-8000-0000000000b1', now() - interval '1 minute') ON CONFLICT DO NOTHING;
SQL
psql_file < "$repo_root/packages/database/drizzle/0011_provider_revocation_lease_fencing.sql" >/dev/null
psql_file < "$repo_root/packages/database/drizzle/0011_provider_revocation_lease_fencing.sql" >/dev/null
expect_eq "0011: the pending ledger row survived, with no token" "$(query "SELECT count(*) || '/' || count(attempt_id) FROM provider_revocations WHERE subject = 'pre-0011-subject'")" "1/0"
expect_eq "0011: each ledger function exists exactly once (the old signatures are gone)" "$(query "SELECT count(*) FROM pg_proc WHERE proname IN ('heisei_request_provider_revocation','heisei_claim_provider_revocations','heisei_complete_provider_revocation','heisei_fail_provider_revocation')")" "4"
expect_eq "0011: the functions take the token / lease arguments" "$(query "SELECT string_agg(pg_get_function_identity_arguments(oid), ' | ' ORDER BY proname) FROM pg_proc WHERE proname IN ('heisei_request_provider_revocation','heisei_claim_provider_revocations','heisei_complete_provider_revocation','heisei_fail_provider_revocation')")" "integer | p_issuer text, p_subject text, p_boundary timestamp with time zone, p_attempt_id uuid | p_issuer text, p_subject text, p_attempt_id uuid | p_user_id uuid, p_boundary timestamp with time zone, p_take_lease boolean"
expect_eq "0011: PUBLIC cannot execute the ledger functions, SECURITY DEFINER with a fixed search_path" "$(query "SELECT count(*) FROM pg_proc WHERE proname IN ('heisei_request_provider_revocation','heisei_claim_provider_revocations','heisei_complete_provider_revocation','heisei_fail_provider_revocation') AND (has_function_privilege('public', oid, 'EXECUTE') OR NOT prosecdef OR proconfig::text NOT LIKE '%search_path=public, pg_temp%')")" "0"
expect_eq "0011: only the account administrator holds the ledger functions" "$(query "SELECT has_function_privilege('heisei_account_admin', 'heisei_complete_provider_revocation(text,text,timestamptz,uuid)', 'EXECUTE')::text || '/' || has_function_privilege('heisei_registrar', 'heisei_complete_provider_revocation(text,text,timestamptz,uuid)', 'EXECUTE')::text || '/' || has_function_privilege('heisei_app', 'heisei_fail_provider_revocation(text,text,uuid)', 'EXECUTE')::text")" "true/false/false"
expect_eq "0011: the ledger table is still closed to the app role, RLS on, no policy" "$(query "SELECT has_table_privilege('heisei_app', 'provider_revocations', 'SELECT')::text || '/' || (SELECT relrowsecurity FROM pg_class WHERE relname = 'provider_revocations')::text || '/' || (SELECT count(*) FROM pg_policies WHERE tablename = 'provider_revocations')")" "false/true/0"
query "DELETE FROM provider_revocations WHERE subject = 'pre-0011-subject'; DELETE FROM auth_identities WHERE subject = 'pre-0011-subject'; DELETE FROM profiles WHERE id = '00000000-0000-4000-8000-0000000000b1'" >/dev/null
# Remove the pre-0009 fixture so later suites see only their own seed rows.
query "DELETE FROM user_verifications WHERE user_id = '00000000-0000-4000-8000-0000000000a1'; DELETE FROM profiles WHERE id = '00000000-0000-4000-8000-0000000000a1'" >/dev/null
psql_file <<'SQL' >/dev/null
CREATE ROLE heisei_test_login LOGIN PASSWORD 'local-test' NOSUPERUSER NOBYPASSRLS;
GRANT heisei_app, heisei_identity_writer, heisei_profile_writer, heisei_block_writer, heisei_visibility_reader, heisei_report_writer, heisei_report_reconciler, heisei_registrar, heisei_account_admin TO heisei_test_login;
CREATE ROLE heisei_app_login LOGIN PASSWORD 'local-app' NOSUPERUSER NOBYPASSRLS;
CREATE ROLE heisei_identity_login LOGIN PASSWORD 'local-identity' NOSUPERUSER NOBYPASSRLS;
GRANT heisei_app TO heisei_app_login;
GRANT heisei_identity_writer TO heisei_identity_login;
GRANT USAGE ON SCHEMA public TO heisei_app_login, heisei_identity_login;
INSERT INTO profiles (id, username, display_name, auth_subject, auth_level, profile_visibility)
VALUES
 ('00000000-0000-4000-8000-000000000001', 'integration-one', 'Integration One', 'integration-subject-1', 2, 'private'),
 ('00000000-0000-4000-8000-000000000002', 'integration-two', 'Integration Two', 'integration-subject-2', 2, 'public'),
 ('00000000-0000-4000-8000-000000000003', 'integration-three', 'Integration Three', 'integration-subject-3', 2, 'public'),
 ('00000000-0000-4000-8000-000000000004', 'integration-four', 'Integration Four', 'integration-subject-4', 2, 'public');
-- The API looks accounts up by (issuer, subject); these rows use the test issuer.
INSERT INTO auth_identities (issuer, subject, user_id)
SELECT 'https://issuer.example.test', auth_subject, id FROM profiles WHERE auth_subject LIKE 'integration-subject-%';
INSERT INTO user_verifications (user_id, kind, status, verification_version)
VALUES ('00000000-0000-4000-8000-000000000001', 'email_verified', 'verified', '003e-test');
INSERT INTO user_verifications (user_id, kind, status, verification_version)
VALUES
 ('00000000-0000-4000-8000-000000000001', 'phone_verified', 'verified', '003h-test'),
 ('00000000-0000-4000-8000-000000000001', 'age_self_declared', 'verified', '003h-test');
INSERT INTO blocks (blocker_id, blocked_id)
VALUES
 ('00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'),
 ('00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001');
SQL
export HEISEI_LOCAL_PG_CONTAINER="$container"
mapped_port="$(docker port "$container" 5432/tcp | sed -n 's/.*:\([0-9][0-9]*\)$/\1/p')"
if [[ -z "$mapped_port" ]]; then
  echo "FAIL: could not determine mapped PostgreSQL port" >&2
  exit 1
fi
export HEISEI_LOCAL_PG_URL="postgresql://heisei_test_login:local-test@127.0.0.1:${mapped_port}/heisei_local"

# run_real() fails the build when a suite is skipped or runs no test at all.
source "$repo_root/scripts/lib/run-real.sh"
# Every file runs even if an earlier one fails, so one failure cannot hide the rest.
failed_files=()
for test_file in \
  tests/postgres-api.integration.test.ts \
  tests/report-repository.integration.test.ts \
  tests/report-reconciliation.integration.test.ts \
  tests/account-identity.postgres.integration.test.ts \
  tests/auth-bff-api.postgres.integration.test.ts \
  tests/auth-evidence.postgres.integration.test.ts \
  tests/provider-revocation.postgres.integration.test.ts; do
  ( run_real "$test_file" ) || failed_files+=("$test_file")
done
if (( ${#failed_files[@]} > 0 )); then
  echo "FAIL: ${#failed_files[@]} of 7 PostgreSQL integration files failed: ${failed_files[*]}" >&2
  exit 1
fi
# Stability of the ordered-lock race tests (WEB-004-A-R3): repeat them against the same database. The ordering is
# controlled by pg_blocking_pids inside the tests, so a repeat is a check for hangs and leaks, not a retry to get a pass.
race_runs="${HEISEI_RACE_REPEAT:-20}"
race_pass=0; race_fail=0; race_timeout=0
for ((run = 1; run <= race_runs; run++)); do
  race_log="$(mktemp)"
  race_status=0
  pnpm --config.verifyDepsBeforeRun=warn exec vitest run tests/account-identity.postgres.integration.test.ts -t 'account status and guarded writes' >"$race_log" 2>&1 || race_status=$?
  race_line="$(sed 's/\x1b\[[0-9;]*m//g' "$race_log" | grep -E '^ *Tests ' | tail -1 || true)"
  if grep -qiE 'timed out' "$race_log"; then race_timeout=$((race_timeout + 1)); fi
  if [[ "$race_status" -eq 0 ]] && grep -qE '[1-9][0-9]* passed' "$race_log" && ! grep -qE '[1-9][0-9]* failed' "$race_log"; then
    race_pass=$((race_pass + 1))
  else
    race_fail=$((race_fail + 1)); sed 's/\x1b\[[0-9;]*m//g' "$race_log" | tail -60
  fi
  echo "RACE run $run/$race_runs :: ${race_line:-no test summary found}"
  rm -f "$race_log"
done
echo "RACE SUMMARY runs=$race_runs passed=$race_pass failed=$race_fail timeouts=$race_timeout"
if (( race_fail > 0 || race_timeout > 0 || race_pass != race_runs )); then
  echo "FAIL: ordered-lock race tests were not stable" >&2
  exit 1
fi
echo "PASS: real JWT → Hono → isolated PostgreSQL integration (verified: zero skipped tests across all seven files)"
