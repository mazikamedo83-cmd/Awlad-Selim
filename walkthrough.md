# Security Summary

During this final release closure for TEJARTY STORE v3.0.0, all runtime dependency advisories were closed, Excel import/export paths were hardened and regression-tested, the offers report endpoint was verified for permission-based redaction, and the Windows installer hooks were restored to strict non-destructive defaults.

## Dependency Upgrades
- **`xlsx` upgraded from `0.18.5` to official SheetJS `0.20.3`** (`https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz`):
  - Eliminated both high-severity runtime advisories affecting Excel parsing while maintaining full `.xlsx` and `.xls` (BIFF8) compatibility across Arabic sheet names, bulk 1,000-row imports, idempotency, and rollback.
- **`minimatch` overrides updated from `^11.0.9` to `^11.0.22`** in `package.json`:
  - Eliminated the low-severity cache-key advisory in build tooling.
- **`bun.lock` regenerated with Bun `1.4.5`** and verified clean under `bun install --frozen-lockfile --linker=hoisted` (`Checked 566 installs across 655 packages (no changes)`).

## Remaining Build-Tool-Only Advisories (`bun audit`)
Runtime advisories are now **0**. Only **2 transitive build/CLI advisories** remain outside the server and client runtime paths:
- **`plist@3.1.0` (high, build-time CLI only)**: Pulled transitively by `@capacitor/cli` and `electron-builder` for macOS/iOS plist tooling. Upgrading to `5.x`/`6.x` changes the package to ESM-only while those build tools still use CommonJS `require('plist')`, so it is intentionally left pinned to avoid breaking Windows/Android CI builds.
- **`semver@7.7.4` (moderate, build-time CLI only)**: Pulled transitively by `@capacitor/cli`, `electron`, and `electron-builder` (`>=7.0.0 <7.8.6`). Overriding globally could break older `5.x`/`6.x` transitive callers.

## Hardening Safeguards Verified
- **Excel workbook parsing (`src/utils/excelImportEngine.ts`)**:
  - Blocks macro-enabled `.xlsm` files before parsing.
  - Verifies binary file signatures (ZIP `PK` header for `.xlsx`/`.xlsb`, OLE2 header for `.xls`) before parsing.
  - Caps sheets (`25`), rows (`20,000`), and columns (`200`) with `bookVBA: false`, `cellFormula: false`, `cellHTML: false`, and `sheetRows`.
  - Strips forbidden object-property names (`__proto__`, `constructor`, `prototype`) using the shared `EXCEL_FORBIDDEN_KEYS` set across sheet names, headers, auto-mapping, and row lookups, and constructs row records via `Object.create(null)`.
- **CSV / Excel export (`src/components/common/ExcelExporter.ts`)**:
  - Prefixes string cells starting with `=`, `+`, `-`, `@`, tab, or carriage return with a single quote while preserving negative numbers as numeric values.
- **Offers report endpoint (`GET /api/marketing/offers-report`)**:
  - Enforces staff authentication and permission checks (`canViewReports` or `canManageMarketing`), returning `401`/`403` otherwise and stripping cost, profit, profit margin, and returned cost-of-goods fields when the viewer lacks financial profit permissions.
- **Windows installer (`build/installer.nsh`)**:
  - Strict NSIS 3.04 compatible hooks with no blunt `taskkill /F`, no destructive directory deletion, `SetShellVarContext all` before creating `$APPDATA\TEJARTY STORE\*`, legacy task cleanup (`AWLAD_SELIM_Central_Server`), and TCP 3000 firewall rule scoped to `private,domain`.

## PoC Verification
1. `bun audit`: confirms **0** `xlsx` advisories and **0** `minimatch` advisories (down from 5 total advisories to 2 build-tool-only advisories).
2. `server/tests/excelImportTests.mts` (JSON + PostgreSQL `pg-mem`, Test 1–9): valid `.xlsx` and `.xls` parse cleanly, `.xlsm` rejected, spoofed HTML-as-`.xlsx` rejected, corrupt `PK` bytes rejected cleanly, >25 sheets rejected, >200 columns rejected, `__proto__`/`constructor`/`prototype` stripped with `({}).polluted === undefined`, and CSV formula neutralization verified.
3. `server/tests/forensicAuditFixesTests.mjs` (8/8): verifies `EXCEL_FORBIDDEN_KEYS` and null-prototype protection along with maps key isolation, rate limiting, XSS stripping, installer safety, and customer cashbox redaction.
4. `server/tests/storeAnalyticsTests.mjs` (12/12): verifies `GET /api/marketing/offers-report` authentication, RBAC redaction, gift-offer revenue/COGS matching, and returns reconciliation.
