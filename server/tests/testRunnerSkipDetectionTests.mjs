import assert from 'node:assert/strict';
import { isSuiteSkipped } from '../../scripts/test-runner-utils.mjs';

const cases = [
  { name: 'explicit suite skip at output start', output: '[SKIP] PostgreSQL unavailable\n', expected: true },
  { name: 'leading blank lines before suite skip', output: '\n  \n[SKIP] optional integration suite\n', expected: true },
  { name: 'optional sub-check skip does not skip suite', output: 'Starting suite\n[SKIP] optional browser check\n[PASS] API checks\n', expected: false },
  { name: 'ordinary pass output', output: '[PASS] all checks\n', expected: false },
  { name: 'empty output', output: '', expected: false },
  { name: 'skip marker embedded in diagnostic text', output: 'diagnostic: [SKIP] was reported\n', expected: false },
];

for (const testCase of cases) {
  assert.equal(isSuiteSkipped(testCase.output), testCase.expected, testCase.name);
  console.log(`[PASS] ${testCase.name}`);
}

console.log(`\nTest runner skip detection: ${cases.length}/${cases.length} checks passed.`);
