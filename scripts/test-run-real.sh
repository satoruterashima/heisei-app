#!/usr/bin/env bash
# Checks that run_real() accepts a real pass and rejects skipped, empty and failing runs.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/run-real.sh"

failures=0
check() {
  local name="$1" expected="$2" output="$3" status="$4" actual=accept
  ( pnpm() { printf '%s\n' "$output"; return "$status"; }; run_real stub.test.ts ) >/dev/null 2>&1 || actual=reject
  if [[ "$actual" == "$expected" ]]; then
    echo "PASS: $name -> $actual"
  else
    echo "FAIL: $name -> $actual (expected $expected)" >&2
    failures=$((failures + 1))
  fi
}
check 'all passed' accept '      Tests  3 passed (3)' 0
check 'colored pass' accept $'      Tests  \e[32m3 passed\e[39m (3)' 0
check 'all skipped' reject '      Tests  3 skipped (3)' 0
check 'partly skipped' reject '      Tests  2 passed | 1 skipped (3)' 0
check 'no tests' reject 'No test files found' 0
check 'test failure' reject '      Tests  1 failed | 2 passed (3)' 1
exit "$((failures > 0))"
