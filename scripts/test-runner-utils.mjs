/**
 * Test-runner output classification helpers.
 * A suite-level skip is an explicit first non-empty line marker; sub-check
 * skips later in a successful suite do not change the suite result.
 */
export function isSuiteSkipped(output) {
  const firstOutputLine = String(output || '')
    .split(/\r?\n/)
    .find((line) => line.trim().length > 0)
    ?.trim() || '';
  return /^\[SKIP\](?:\s|$)/.test(firstOutputLine);
}
