# Security Summary

During this final release-readiness audit of TEJARTY STORE v3.0.0, Excel import/export paths, the new offers report API, and dependency advisories were reviewed and hardened without removing any existing business functionality.

## What Was Hardened
- **Excel workbook parsing (`src/utils/excelImportEngine.ts`)**:
  - Blocked macro-enabled `.xlsm` uploads before parsing.
  - Added binary file-signature checks (`PK` ZIP header for `.xlsx`/`.xlsb` and OLE2 header for `.xls`) to reject spoofed or corrupted files before reaching the parser.
  - Enforced upper bounds on sheet count (25), row count (20,000), and column count (200) using worksheet `!ref` ranges and parser `sheetRows` limits, plus `bookVBA: false`, `cellFormula: false`, and `cellHTML: false`.
  - Stripped dangerous object-property names (`__proto__`, `constructor`, `prototype`) from sheet names, column headers, column mappings, and row lookups, and constructed row records without a mutable prototype (`Object.create(null)`).
- **CSV / Excel exports (`src/components/common/ExcelExporter.ts`)**:
  - Prefixed string cells starting with spreadsheet formula trigger characters (`=`, `+`, `-`, `@`, tab, carriage return) with a single quote while preserving numeric and boolean values as native types.
- **Offers report endpoint (`GET /api/marketing/offers-report`)**:
  - Enforced staff authentication and permission checks (`canViewReports` or `canManageMarketing`).
  - Redacted cost, profit, profit margin, and returned cost-of-goods fields from summary totals, offer rows, item breakdowns, and invoice records when the viewer lacks financial profit permissions.
- **Windows installer script (`build/installer.nsh`)**:
  - Removed blunt `taskkill /F` termination and ensured non-destructive upgrade handling that stops current and legacy scheduled tasks, creates shared all-users directories under `SetShellVarContext all`, keeps PostgreSQL data preserved on uninstall, and restricts TCP 3000 firewall access to `private,domain`.

## Known Dependency Advisories (`bun audit`)
- **`xlsx@0.18.5` (direct dependency, 2 high advisories)**: Public npm releases of SheetJS stop at `0.18.5`, with reported risks around prototype pollution and regular-expression slowdowns on crafted files. Compensating controls above (staff-only import RBAC, signature checks, macro rejection, sheet/row/column caps, disabled formulas/HTML/VBA, and dangerous-key stripping) mitigate exposure without breaking Excel import/export workflows. Migrating to a maintained SheetJS release source or alternative parser such as `exceljs` is recommended for a future minor release.
- **Transitive build-tool advisories**: `plist@3.1.0` (high), `semver` (moderate), and `minimatch` (low) originate from packaging/CLI build dependencies (`@capacitor/cli`, `electron-builder`) and are outside the runtime server and client execution path.

## PoC Verification
1. **Macro-enabled workbook rejection**: Passing a `.xlsm` file to `parseExcelWorkbookFile()` throws an explicit Arabic validation error before invoking the parser (`server/tests/excelImportTests.mts`, Test 9).
2. **Spoofed extension rejection**: Passing HTML bytes renamed to `.xlsx` fails magic-byte verification before invoking `XLSX.read()` (`server/tests/excelImportTests.mts`, Test 9).
3. **Header key pollution isolation**: Extracting a worksheet containing `__proto__`, `constructor`, and `prototype` column headers strips those keys from `headers`, creates null-prototype row objects, leaves `({}).polluted === undefined`, and prevents dangerous entries during `autoMapColumns()` (`server/tests/excelImportTests.mts`, Test 9).
4. **CSV formula neutralization**: String values beginning with `=`, `+`, `-`, `@`, `\t`, or `\r` are escaped with a leading single quote in `ExcelExporter.ts`, while numeric negative values remain numbers.
5. **Offers report authorization & redaction**: Unauthenticated requests to `GET /api/marketing/offers-report` return `401`, customer requests return `403`, and staff with `canManageMarketing` but without `canViewReports` receive `200` with `totalCost`, `actualProfit`, `profitMarginPct`, `returnedCogsOnOfferInvoices`, `itemsSold[].cost`, and `invoices[].invoiceCost` strictly omitted (`server/tests/storeAnalyticsTests.mjs`, Test 6, verified on both JSON Ledger and PostgreSQL `pg-mem`).
