# shellcheck shell=bash
# Sourced by test-api-postgres-local.sh and test-run-real.sh.
# HEISEI-WEB-003 Phase 3: these files' describe.skipIf(!container || !databaseUrl)
# must evaluate to false here (both are set above), so every test in them should
# actually run, not skip. If HEISEI_LOCAL_PG_CONTAINER/HEISEI_LOCAL_PG_URL failed to
# reach the vitest subprocess for any reason, skipIf would silently turn this whole
# script into a no-op that still prints "PASS" without having tested anything real.
# run_real() fails the build instead of letting that happen silently.
run_real() {
  local file="$1" log
  log="$(mktemp)"
  # Use the runner's existing Corepack/pnpm cache; never assume /workspace exists.
  local run_status=0
  pnpm --config.verifyDepsBeforeRun=warn exec vitest run "$file" 2>&1 | tee "$log" || run_status=$?
  # One machine-readable line per file, so the per-file counts are in the CI log.
  local line
  line="$(sed 's/\x1b\[[0-9;]*m//g' "$log" | grep -E '^ *Tests ' | tail -1 || true)"
  echo "RESULT $file :: ${line:-no test summary found}"
  if [[ "$run_status" -ne 0 ]]; then
    echo "FAIL: $file did not pass" >&2
    rm -f "$log"
    exit 1
  fi
  if grep -qE '[1-9][0-9]* skipped' "$log" || ! grep -qE '[1-9][0-9]* passed' "$log"; then
    echo "FAIL: $file ran with skipped tests (or zero passed) instead of executing for real against the isolated PostgreSQL container -- HEISEI_LOCAL_PG_CONTAINER/HEISEI_LOCAL_PG_URL likely did not reach the test process" >&2
    rm -f "$log"
    exit 1
  fi
  rm -f "$log"
}
