#!/usr/bin/env bash
# Runs Gradle with bounded exponential backoff retries ONLY on transient HTTP 429 / 5xx / network errors.
# Never ignores compilation, dependency, signing, or configuration failures.
set -euo pipefail

MAX_ATTEMPTS="${GRADLE_RETRY_MAX_ATTEMPTS:-4}"
BACKOFF_SECONDS=(15 35 75 150)

TMP_DIR="$(mktemp -d "${RUNNER_TEMP:-/tmp}/tejarty-gradle-retry.XXXXXX")"
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

attempt=1
while true; do
  LOG_FILE="$TMP_DIR/gradle-attempt-${attempt}.log"
  echo "[gradle-retry] Attempt ${attempt}/${MAX_ATTEMPTS}: ./gradlew $* --no-daemon --max-workers=${GRADLE_CI_MAX_WORKERS:-2}"

  set +e
  ./gradlew "$@" --no-daemon --max-workers="${GRADLE_CI_MAX_WORKERS:-2}" 2>&1 | tee "$LOG_FILE"
  rc="${PIPESTATUS[0]}"
  set -e

  if [ "$rc" -eq 0 ]; then
    exit 0
  fi

  is_transient=0
  if grep -Eqi '(status code 429|Too Many Requests|status code 50[0-4]|Bad Gateway|Service Unavailable|Gateway Timeout|Connection reset|Read timed out|Remote host terminated|Connect timed out|Temporary failure in name resolution)' "$LOG_FILE"; then
    is_transient=1
  fi

  if [ "$is_transient" -eq 0 ] || [ "$attempt" -ge "$MAX_ATTEMPTS" ]; then
    echo "[gradle-retry] Failing with exit code ${rc} (transient=${is_transient}, attempt=${attempt}/${MAX_ATTEMPTS})." >&2
    exit "$rc"
  fi

  delay_idx=$((attempt - 1))
  delay="${BACKOFF_SECONDS[$delay_idx]:-150}"
  # Small deterministic jitter based on attempt/pid (0..5s) to avoid synchronized bursts
  jitter=$(( (attempt * 3 + $$) % 6 ))
  wait_s=$((delay + jitter))
  echo "[gradle-retry] Transient HTTP 429/5xx/network error detected. Waiting ${wait_s}s before retry $((attempt + 1))/${MAX_ATTEMPTS}..." >&2
  sleep "$wait_s"
  attempt=$((attempt + 1))
done
