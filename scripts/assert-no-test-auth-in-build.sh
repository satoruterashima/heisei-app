#!/usr/bin/env bash
# WEB-004-B: the production build outputs must not contain the test authentication code or its
# credentials. Run after both web builds. Scans executable production output only: not .next/dev and
# not source maps, which hold the unreachable source text and are never served (browser source maps are off).
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../apps/web"

targets=()
for dir in .next/server .next/static dist .cloudflare/output; do
  [[ -d "$dir" ]] && targets+=("$dir")
done
if (( ${#targets[@]} == 0 )); then
  echo "FAIL: no production build output found to scan (build first)" >&2
  exit 1
fi

# test-user: is the development credential prefix; the other names are the test-only modules.
# (The route path /api/test-idp is not a marker: Next lists every route file in its metadata, and the
# handler itself is checked through the module names it would have to import.)
pattern='test-user:|createFakeProvider|fake-provider\.test|devSessionService|firebase-fixtures|HEISEI_TEST_SERVICE|createMockIdp|createMockPhoneService|devMockIdp|devMockPhone|memoryAccounts|dev-runtime'
if hits="$(grep -rlE --include=*.js --include=*.mjs --include=*.html "$pattern" "${targets[@]}" 2>/dev/null)" && [[ -n "$hits" ]]; then
  echo "FAIL: test authentication code found in the production build output:" >&2
  echo "$hits" >&2
  exit 1
fi
echo "PASS: no test authentication code in ${targets[*]}"
