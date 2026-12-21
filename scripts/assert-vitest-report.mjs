// Fails unless a Vitest JSON report shows real, passing tests: no failures, no skipped or
// pending tests, and at least the expected number. Stops a suite that silently skips
// (for example because workerd could not start) from counting as a pass.
// usage: node scripts/assert-vitest-report.mjs <report.json> <minimum tests> <label>
import { readFileSync } from 'node:fs';

const [file, minimum, label = 'suite'] = process.argv.slice(2);
const report = JSON.parse(readFileSync(file, 'utf8'));
const { numTotalTests, numPassedTests, numFailedTests, numPendingTests, numTodoTests } = report;
console.log(`${label}: total=${numTotalTests} passed=${numPassedTests} failed=${numFailedTests} skipped=${numPendingTests} todo=${numTodoTests}`);
if (numFailedTests !== 0 || numPendingTests !== 0 || numTodoTests !== 0 || numPassedTests !== numTotalTests || numPassedTests < Number(minimum)) {
  console.error(`FAIL: ${label} must pass at least ${minimum} tests with none skipped`);
  process.exit(1);
}
