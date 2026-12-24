#!/usr/bin/env bash
set -euo pipefail

# Runs TEJARTY STORE real integration tests against isolated PostgreSQL 16 & 18 Docker containers.
# Zero fallback to JSON Ledger or pg-mem. Tears down all test containers on exit.

COMPOSE_FILE="docker-compose.pg-test.yml"
PG_PW="${PG_TEST_PASSWORD:-ephemeral_local_test_only_pw}"

if ! command -v docker >/dev/null 2>&1; then
  echo "[ERROR] docker is required to run local PostgreSQL 16/18 matrix tests." >&2
  exit 1
fi

cleanup() {
  echo ""
  echo "[INFO] Cleaning up ephemeral PostgreSQL 16/18 test containers..."
  PG_TEST_PASSWORD="${PG_PW}" docker compose -f "${COMPOSE_FILE}" down -v --remove-orphans >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "[INFO] Starting isolated PostgreSQL 16 & 18 containers..."
PG_TEST_PASSWORD="${PG_PW}" docker compose -f "${COMPOSE_FILE}" up -d --wait

STATUS_16="NOT RUN"
STATUS_18="NOT RUN"
EXIT_OVERALL=0

run_target() {
  local major="$1"
  local port="$2"
  local db_name="$3"
  local db_url="postgres://postgres:${PG_PW}@127.0.0.1:${port}/${db_name}"
  echo ""
  echo "================================================================"
  echo "  Running real integration tests on PostgreSQL ${major} (port ${port})"
  echo "================================================================"
  if DATABASE_URL="${db_url}" \
     AWLAD_REQUIRE_POSTGRES="true" \
     TEJARTY_REQUIRE_POSTGRES="true" \
     EXPECTED_PG_MAJOR="${major}" \
     node server/tests/postgresRealIntegrationTests.mjs; then
    if [ "${major}" = "16" ]; then STATUS_16="PASS"; else STATUS_18="PASS"; fi
  else
    if [ "${major}" = "16" ]; then STATUS_16="FAIL"; else STATUS_18="FAIL"; fi
    EXIT_OVERALL=1
  fi
}

run_target "16" "54316" "tejarty_store_test_16"
run_target "18" "54318" "tejarty_store_test_18"

echo ""
echo "================ PostgreSQL Matrix Summary ================"
echo "  PostgreSQL 16: ${STATUS_16}"
echo "  PostgreSQL 18: ${STATUS_18}"
echo "==========================================================="

exit "${EXIT_OVERALL}"
