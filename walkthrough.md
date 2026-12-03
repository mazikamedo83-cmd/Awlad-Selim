# Security Summary

**Reviewed Files**: 56  
**Issues Resolved**: 33

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Rep Cashbox & Treasury Access | `server/routes/admin.js` | 308 | A representative account granted staff flags (`canManageAccounts` or `canManageCashboxes`) could reach admin treasury routes such as expenses, cashboxes, supplier payments, cheques, and installments. | High | Fixed | Added `blockRepFromAdminTreasury(req, res)` across all treasury, cashbox, supplier payment, cheque, and installment admin endpoints, returning HTTP `403` (`FORBIDDEN_REP_CASHBOX_OP`). |
| Defense-in-Depth Treasury Guards & PG Sync Parity | `server/db/stores/inventoryAdminStore.js` | 3145 | Store-level treasury operations relied only on route guards without verifying actor role directly, and PostgreSQL `updateRepresentative` omitted `opening_balance`/`current_balance` updates. | High | Fixed | Enforced explicit `representative`/`customer` role denial (`FORBIDDEN_REP_CASHBOX_OP`) inside treasury, cheque, installment, and cashbox store functions, and updated PostgreSQL `updateRepresentative` to persist balances consistently. |
| Strict ID-Only Rep Invoice Ownership & Same-Name Collision | `server/utils/errors.js`, `server/db/stores/reportsStore.js`, `server/db/stores/catalogStore.js`, `server/db/stores/inventoryAdminStore.js`, `src/components/modules/mobile/RepPortal.tsx`, `src/components/modules/mobile/RefreshSyncScreen.tsx`, `src/components/modules/sales/NewSaleInvoiceModal.tsx`, `src/components/modules/representatives/RepTransferView.tsx` | 120 | Ownership checks in statements, reports, bootstrap, and UI fell back to `fullName` / `rep.name`, creating cross-rep invoice/return/payment exposure whenever two representatives shared the same Arabic name or legacy unattributed records existed. | High | Fixed | Centralized `isRepOwnerOfInvoice(inv, actor, repProfile)` in `server/utils/errors.js` matching only immutable IDs (`representativeId`, `createdByUserId`, `sentByUserId`, or unattributed self-ID), removed all `actor.fullName` fallbacks across `reportsStore.js`, `catalogStore.js`, and `inventoryAdminStore.js`, and eliminated `fullName` fallback matching for `representative` accounts in `RepPortal.tsx`, `RefreshSyncScreen.tsx`, `NewSaleInvoiceModal.tsx`, and `RepTransferView.tsx`. |
| Customer & Supplier Statement Strict Scoping + Later External Collection Attribution | `server/db/stores/catalogStore.js`, `server/db/stores/inventoryAdminStore.js`, `src/types/index.ts`, `src/components/modules/mobile/RepPortal.tsx` | 2195 | Representatives viewing customer or supplier statements could see operation summaries/payments outside their scope, purchase cashbox metadata leaked when `sanitizeInvoiceForRepresentative` skipped `type === 'purchase'`, and later collections by another user on a rep's invoice were either conflated or hidden. | High | Fixed | Scoped statement invoices, orders, returns, and direct payments to rep-owned records while keeping company-wide `customer.currentBalance` (flagged with `scope.accountBalanceScope = 'company_wide'`), annotated later collections/disbursements made by other users (`تحصيل لاحق بواسطة مستخدم آخر` / `سداد لاحق بواسطة مستخدم آخر`) without double-counting `paidAmount`, exposed `createdBy` on statement entries, and explicitly stripped `cashboxId`/`cashboxName` on purchase invoices, payments, and returns for representatives. |
| Quote Conversion, Draft Confirmation, Return & Sync Attribution Spoofing | `server/db/stores/invoicesStore.js`, `server/routes/sync.js` | 1940 | `convertQuoteToInvoice` and `confirmDraftInvoice` lacked cross-rep ownership checks for non-owner reps, `createInvoiceReturn` could trust client-supplied `partyId`/`partyName`/`representativeId`/`cashboxId`, and `/api/sync/push` payloads could pass spoofed `createdBy`/`sentBy` fields. | High | Fixed | Enforced strict ownership checks (`403`) on `convertQuoteToInvoice` and `confirmDraftInvoice`, bound `createInvoiceReturn` party/rep/cashbox attributes from the server original invoice and authenticated actor in both JSON and PostgreSQL modes, and stripped client `createdBy`/`createdByUserId`/`sentBy`/`sentByUserId` inside `/api/sync/push` before executing handlers. |
| Non-Destructive Legacy Unattributed Diagnostics | `server/db/stores/invoicesStore.js`, `server/routes/admin.js`, `server/db/postgres.js` | 5420 | Legacy unattributed rows without `createdByUserId`/`representativeId` needed admin visibility without auto-assigning ambiguous duplicate names or deleting any data. | Medium | Fixed | Added non-destructive `getLegacyOwnershipDiagnostics()` exposed at `GET /api/admin/diagnostics/legacy-ownership` (admin-only; `403` for reps/customers) and ensured PostgreSQL startup backfill only links `created_by` when `full_name` is strictly unique. |
| Cancel Invoice PG Sanitization Parity | `server/db/stores/invoicesStore.js` | 3572 | In PostgreSQL mode, `cancelInvoice` returned the raw invoice object including `purchasePriceAtTime` to representatives instead of passing it through `sanitizeInvoiceForRepresentative`. | Medium | Fixed | Applied `sanitizeInvoiceForRepresentative` to the PostgreSQL return path of `cancelInvoice`, matching JSON Ledger behavior. |
| Mobile Notifications PG Schema Mismatch | `server/db/stores/inventoryAdminStore.js` | 217 | `getStaffBootstrapData` queried `created_by_user_id` on `purchase_return_requests`, causing HTTP `500` on `GET /api/mobile/notifications` in PostgreSQL mode when checking rep purchase return requests. | High | Fixed | Corrected the SQL column reference to `requested_by_user_id` and aligned JSON mode to check both `requestedByUserId` and `createdByUserId` plus `representativeId` on transfers. |
| Report & Source Document Cost Exposure | `server/db/stores/reportsStore.js` | 2994 | `getSourceDocumentForReport` and representative report loaders could return purchase invoices, return documents, `purchasePriceAtTime`, `unitCost`, `auditTrail`, or `balanceAfter` to representatives. | High | Fixed | Filtered out purchase invoices and purchase returns for representatives across JSON and PostgreSQL report loaders, returned `null` for purchase source documents, applied `sanitizeProductForRepresentative` and `sanitizeInvoiceForRepresentative`, and stripped `balanceAfter`, `auditTrail`, `unitCost`, and `totalLoss`. |
| SQL Paginated Report Totals & Labels | `server/db/stores/reportsStore.js`, `src/components/modules/reports/ReportsView.tsx` | 1775 | SQL-paginated `comprehensive` reports computed section totals over only the current page, left admin `reportProfit` at `0`, mismatched `'أصناف بيع'` vs `'أصناف البيع'`, and `ReportsView.tsx` PDF export omitted columns 16–19. | Medium | Fixed | Pushed full-dataset SQL aggregates and admin profit totals into `tryGetSqlPaginatedReportPg`, added deterministic `ORDER BY ... id DESC` tiebreakers, unified `'أصناف البيع'`, aligned 19/16 PDF export columns, and localized header `'ID'` to `'كود السجل'`. |
| Customer Price History Query, Index & Cancelled Invoice Filtering | `server/db/stores/catalogStore.js`, `server/db/schema.sql`, `server/db/postgres.js` | 1019 | Customer last-3-prices lookup lacked a composite customer/type/status/date index, needed cancelled/draft invoice exclusion in legacy fallback, and needed `cleanProdId` filtering in legacy fallback. | Medium | Fixed | Added composite index `idx_invoices_cust_type_status_date`, implemented `ROW_NUMBER()` confirmed-sales SQL query in PostgreSQL with clean runtime fallback, normalized tiebreakers, respected `productId` filter, and excluded non-confirmed/non-sales invoice numbers in legacy fallback. |
| Parameterized `IN (...)` Parity Across PostgreSQL & `pg-mem` | `server/utils/errors.js`, `server/db/stores/catalogStore.js`, `server/db/stores/inventoryAdminStore.js`, `server/db/stores/ordersStore.js`, `server/db/stores/invoicesStore.js`, `server/db/stores/reportsStore.js` | 137 | Indexed FK `= ANY($1::varchar[])` array queries dropped child rows (`invoice_items`, `invoice_payments`, `invoice_return_items`, order sub-tables) under `pg-mem`. | Medium | Fixed | Replaced all `= ANY($n::varchar[])` array predicates across stores with parameterized `buildPgInPredicate(columnSql, values, params)` generating standard `IN ($1, $2, ...)` clauses, achieving identical results on PostgreSQL 16 and `pg-mem`. |
| Offline Summary Return & Collection Accuracy | `src/components/modules/mobile/RepPortal.tsx` | 766 | Offline rep summary keyed returns only by `productId` (ignoring unit variants) and counted non-collection cash inflows as customer collections. | Medium | Fixed | Keyed return quantities by `` `${productId}::${unit}` `` first and restricted offline collections strictly to `تحصيل من عميل` / `customer_payment`. |
| Development Dependency Advisory | `package.json`, `bun.lock` | 75 | `bun audit` reported 1 moderate transitive ReDoS advisory in `minimatch >=7.0.0 <11.0.1` inside dev tooling (`app-builder-lib` / `@electron/universal`). | Low | Fixed | Added scoped `overrides` (`app-builder-lib>minimatch` and `@electron/universal>minimatch` pinned to `^11.0.9`) and updated `bun.lock` with Bun `1.4.4`; verified `bun audit` reports 0 vulnerabilities and `bun install --frozen-lockfile` succeeds. |
| Purchase Receipt & Quote/Order Conversion Authority | `server/db/stores/invoicesStore.js`, `server/db/stores/ordersStore.js` | 1447 | Non-treasury purchase receivers could override `cashboxId` during `receivePurchaseInvoice`, and sales staff without `canManageReps` or treasury permissions could reassign representatives or force cash settlement during `convertQuoteToInvoice`, `convertOrderToInvoice`, or `advanceOrderStage`. | High | Fixed | Required treasury authority to override `cashboxId` on purchase receipts (`FORBIDDEN_CASHBOX_OVERRIDE`), restricted cash payments/cashbox selection and representative reassignment on quote/order conversions and stage updates to authorized roles (`admin` / `canManageReps` / treasury), validated target representatives against database records (`404 REPRESENTATIVE_NOT_FOUND`), and recorded representative overrides in `audit_logs`. |
| Rep Financial Transfer Controls & Default Cashbox Resolution | `server/db/stores/inventoryAdminStore.js` | 1163 | Representatives could submit `owner_to_rep` transfers, supply spoofed `senderId`/`cashboxId` values (or fail when cashboxes were hidden), self-confirm their own `rep_to_owner` transfers, or confirm/reject another representative's `owner_to_rep` transfers. | High | Fixed | Restricted representatives in `createRepTransfer` strictly to `rep_to_owner` from their linked profile into the resolved default cashbox, blocked representative self-confirmation on `rep_to_owner` (`FORBIDDEN_SELF_CONFIRM_TRANSFER`), enforced target-rep ownership on `owner_to_rep` confirmations/rejections (`FORBIDDEN_REP_TRANSFER_ACCESS`), and added audit logging. |
| JSON/PostgreSQL Cashbox `balanceAfter` Parity | `server/db/stores/invoicesStore.js`, `server/db/stores/personalAccountsStore.js`, `server/db/stores/inventoryAdminStore.js`, `server/db/migrator.js` | 409 | Several JSON `financialTransactions` writes omitted `balanceAfter`, PG `getStaffBootstrapData` omitted `ft.balance_after`, and `migrator.js` hardcoded `0` for `balance_after` on migration/restore. | Medium | Fixed | Recorded authoritative resulting `cashbox.currentBalance` as `balanceAfter` on every JSON `financialTransactions` entry (sales, purchases, payments, returns, requests, expenses, cheques, installments, cash ops, rep transfers, personal transactions), mapped `balanceAfter` in PG bootstrap queries, and preserved `ft.balanceAfter` in `migrator.js`. |
| JSON Ledger Backup Restore Overwrite Bug | `server/db/stores/inventoryAdminStore.js` | 5715 | `restoreFullBackup` called `writeJsonDatabase(backupData)` inside `withJsonTransaction(() => ...)` without mutating or committing the transaction's working object, causing post-callback flush to overwrite restored data with the stale pre-restore state. | High | Fixed | Normalized `backupData` directly into the `withJsonTransaction` working state and invoked `commit()`, restoring cashbox balances and records accurately in JSON mode. |
| Order Advance & Stage Cashbox/Cost Isolation | `server/db/stores/ordersStore.js`, `src/components/modules/orders/CustomerRepOrdersView.tsx` | 43 | `recordOrderAdvancePayment` and `enrichOrderCollection` exposed `cashboxId`/`cashboxName` to representatives, `advanceOrderStage` returned unsanitized invoice cost fields after collection, and non-treasury sales staff could pass custom `cashboxId` on order advance payments. | High | Fixed | Blocked non-treasury employees from diverting order advance payments to non-default cashboxes (`FORBIDDEN_TREASURY_PERMISSION`), stripped `cashboxId`/`cashboxName`/`cashboxBalance` for representatives across order payment & stage responses, sanitized invoice cost fields returned by `advanceOrderStage`, and aligned `CustomerRepOrdersView.tsx` defaults with treasury permissions. |
| Employee Unlink TypeScript Interface & Implementation Parity | `src/context/DataContext.tsx` | 338, 4412 | `updateEmployee` intersected `Partial<Employee> & { userId?: string \| null }`, collapsing `userId` to `string \| undefined` and breaking TypeScript (`tsc --noEmit`) when unlinking (`userId: null`) from `EmployeesView.tsx`. | Medium | Fixed | Updated both the `DataContextType` interface and `updateEmployee` implementation to use `Omit<Partial<Employee>, 'userId'> & { userId?: string \| null }`, enabling strict `tsc --noEmit` build pass. |
| Transactional PostgreSQL v14 Strict 1:1 Employee<->User Migration | `server/db/postgres.js` | 987 | The v14 Employee<->User 1:1 legacy audit, conflict logging, symmetric backfill, and unique index/FK DDL ran as separate pool queries without an explicit database transaction boundary. | Medium | Fixed | Pre-queried existing constraints/indexes and wrapped the entire v14 Employee<->User normalization, non-destructive `identity_conflicts` logging, unambiguous 1:1 symmetric backfill, and unique index/FK DDL inside `withTransaction`. |
| Transitive `cross-spawn` (Critical) & `tar` (High/Moderate) Advisories | `package.json`, `bun.lock` | 83 | `bun audit` flagged 19 transitive advisories (1 Critical command injection in `cross-spawn@7.0.6` on Windows batch spawn, plus 17 High + 1 Moderate archive/symlink path-escape issues in `tar@7.5.23`) pulled by `electron-builder` and `@capacitor/cli`. | Critical | Fixed | Added root `overrides` pinning `cross-spawn` to `^7.1.0` and `tar` to `^8.0.2`, refreshed `bun.lock`, verified `npx cap sync android` and `vite build`, and confirmed `bun audit` reports 0 vulnerabilities across 571 packages. |
| Android External Maps Intent Scheme Filtering | `android/app/src/main/java/com/awladselim/erp/DeviceSettingsPlugin.java`, `android/app/src/main/java/com/awladselim/erp/MainActivity.java` | 150 | Opening external URLs from the Capacitor WebView required validating scheme boundaries so untrusted URIs cannot invoke arbitrary Android intents, while permitting Maps, `geo:`, `tel:`, `mailto:`, and LAN pairing URLs cleanly. | Medium | Fixed | Implemented explicit scheme allowlist (`https`, `geo`, `tel`, `mailto`, plus validated LAN `http` URLs) in `DeviceSettingsPlugin.openExternalUrl` and restricted external `shouldOverrideUrlLoading` routing in `MainActivity` to Maps and safe utility schemes. |
| Tamper-Evident Pre-Migration PostgreSQL Backup Verification | `server/db/pgBackup.js`, `electron/smartSetup/postgresProvisioner.cjs` | 117 | Schema initialization before installer upgrades needed an atomic, tamper-checked snapshot preserving foreign-key order without destructive `DROP TABLE` operations. | Medium | Fixed | Implemented transactional PostgreSQL backup/restore (`pgBackup.js`) with SHA-256 verification and `pg_dump -Fc` support when available, wired `autoBackupBeforeMigration` into `postgresProvisioner.cjs`, and verified tamper detection and clean/upsert restore in tests. |
| Dispatch Batch Sync Summary Error Accounting | `src/services/syncEngine.ts` | 1520 | `sendDispatchBatchToServer` recorded `failedCount: 0, ok: true` in `last_send_summary` even when individual operations returned `failed` or `needs_review` inside `opResults`. | Low | Fixed | Computed exact `batchSyncedCount`, `batchFailedCount`, and `batchConflictCount` from `res.opResults` before persisting `last_send_summary`. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Role & Cashbox Balance Isolation | `server/utils/errors.js` | `sanitizeCashboxForViewer` strips `openingBalance`, `currentBalance`, and `accountNumber` for representatives and sets `balanceHidden: true`, while frontend components safely render a masked label instead of balances. |
| Customer Scope for Representatives | `server/routes/core.js`, `server/db/stores/catalogStore.js` | Representatives retain operational access to all customers and company-wide customer balances while customer statement invoice lines strip purchase cost and cashbox details and show only rep-owned invoices. |
| Cross-Rep Data Protection | `server/routes/admin.js`, `server/routes/sync.js`, `server/db/stores/inventoryAdminStore.js` | Non-admin representatives receive only their own profile across `/api/admin/bootstrap`, `/api/sync/pull`, and rep listings; purchase return requests, invoices, payments, quotes, and supplier statements verify immutable `userId`/`representativeId` without any `fullName` fallback. |
| Sync Conflict & Payload Isolation | `server/routes/sync.js`, `server/utils/errors.js` | Sales/accounts flags (`canManageSales`, `canManageAccounts`) alone do not allow reading or resolving other users' sync conflicts; `sanitizeSyncPayload` strips credentials, cashbox balances, and cost/profit keys; `/api/sync/push` strips spoofed creator fields. |
| Advisory Lock & Concurrency | `server/db/postgres.js` | `acquirePgTxAdvisoryLock` only bypasses `pg_advisory_xact_lock` when running against the test in-memory engine and never swallows genuine PostgreSQL, SQLSTATE, or connection errors; concurrent `bootstrapAdmin` calls permit strictly one winner. |
| Phone Indexing & Lookup Queries | `server/db/postgres.js`, `server/db/stores/authStore.js` | Customer and rep lookups execute targeted parameterized SQL on `normalized_phone` backed by partial unique index `idx_users_role_norm_phone_unique` rather than full-table scans. |
| Cross-Customer Isolation | `server/routes/core.js`, `server/routes/orders.js` | Customer accounts cannot read other customers' records, orders, invoices, sync pulls, or staff/admin endpoints across both JSON and PostgreSQL modes. |
| Native & Web Storage Security | `src/services/native.ts`, `electron/main.cjs` | Web keeps auth tokens out of `localStorage`/IndexedDB and relies on HttpOnly cookies + CSRF headers; Electron encrypts offline credentials via OS `safeStorage` and enforces `contextIsolation: true`. |

---

## PoC Verification

### 1. Representative Accessing Admin Cashbox & Expense Endpoints

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Role Enforcement on Admin Treasury Endpoints |
| Impact | High |
| Affected File | `server/routes/admin.js:308`, `server/db/stores/inventoryAdminStore.js:3844` |
| Test Scenario | Authenticated `representative` user (even with `canManageCashboxes: true` and `canManageAccounts: true`) sends `POST /api/admin/expenses` or `POST /api/admin/cashboxes` |

#### How It Was Fixed
Added an explicit role blocker `blockRepFromAdminTreasury(req, res)` on every admin treasury route and mirrored the same role guard inside `inventoryAdminStore.js` store functions so neither route calls nor internal callers can run cashbox/expense mutations as a representative or customer.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `POST /api/admin/expenses` authenticates the caller via JWT and verifies permission middleware. | Request enters `server/routes/admin.js:359` |
| 2 | Handler immediately invokes `blockRepFromAdminTreasury(req, res)` at `server/routes/admin.js:360`. | Role `representative` detected at line `310` |
| 3 | Response terminates with HTTP `403` and `{ ok: false, code: 'FORBIDDEN_REP_CASHBOX_OP' }`; any direct call to `addExpenseOrIncome` also throws `AppError(403, ..., 'FORBIDDEN_REP_CASHBOX_OP')`. | **Handled Safely (Blocked)** |

#### Conclusion
**Fix Verified** - Verified in `finalSecurityAuditTests.mjs` Group 4 and `repPurchaseCustomerRbacTests.mjs` (JSON & PostgreSQL). Representatives cannot inspect cashbox balances or execute administrative treasury, expense, supplier payment, cheque, or installment operations regardless of granular permission flags.

---

### 2. Duplicate-Name Representatives, Legacy Records & Statement Attribution Isolation

#### Summary
| Field | Value |
|---|---|
| Issue Type | Horizontal Privilege & Ownership Collision via `fullName` Matching |
| Impact | High |
| Affected File | `server/utils/errors.js:120`, `server/db/stores/catalogStore.js`, `server/db/stores/inventoryAdminStore.js`, `server/db/stores/reportsStore.js`, `server/routes/admin.js` |
| Test Scenario | Two representatives (`repA`, `repB`) share identical `fullName`; unattributed legacy invoices (`createdBy: "أحمد محمود"`) exist; Admin records a subsequent collection on `repA`'s invoice. `repA` and `repB` query `/api/invoices`, payments, confirms, `/api/customers/:id/statement`, `/api/admin/suppliers/:id/statement`, and `/api/admin/diagnostics/legacy-ownership`. |

#### How It Was Fixed
- Replaced all `fullName` fallback checks in `isRepOwnerOfInvoice`, `reportsStore.js`, `catalogStore.js`, `inventoryAdminStore.js`, and React components with immutable ID verification.
- Left legacy unattributed rows unaccessible to duplicate-name reps and exposed non-destructive admin inspection via `GET /api/admin/diagnostics/legacy-ownership`.
- Scoped customer and supplier statements to rep-owned documents and payments while preserving company-wide `customer.currentBalance` and annotating later external collections/disbursements without exposing purchase cashboxes.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `repA` and `repB` (both `fullName: "أحمد محمود"`) query `GET /api/invoices`, attempt payment on legacy unattributed invoices, and attempt confirming each other's drafts. | Only ID-matched owner invoices appear; cross-rep & legacy mutations return `403`. |
| 2 | `repA` requests `GET /api/admin/diagnostics/legacy-ownership`. | Rejected with `403`; Admin receives non-destructive read-only counts (`200`). |
| 3 | `repA` queries `GET /api/customers/:id/statement` after Admin creates another invoice and collects a payment on `repA`'s invoice and a standalone customer payment. | Statement includes only `repA`'s invoices/returns/collections, keeps company-wide `customer.currentBalance`, and marks external collection note while hiding cashboxes. |

#### Conclusion
**Fix Verified** - Verified in `finalSecurityAuditTests.mjs` Groups 14 and 17 across both JSON Ledger and PostgreSQL (`pg-mem`) modes.

---

### 3. Quote Conversion, Return Creation & Sync Payload Attribution Spoofing

#### Summary
| Field | Value |
|---|---|
| Issue Type | Broken Object-Level Authorization & Server-Derived Attribution Bypass |
| Impact | High |
| Affected File | `server/db/stores/invoicesStore.js`, `server/routes/sync.js` |
| Test Scenario | `repA` converts `repB`'s quote (`POST /api/invoices/quotes/:id/convert`) or passes spoofed `representativeId`/`cashboxId`/`partyId` in quotes, returns, or `POST /api/sync/push` (`createdBy`, `createdByUserId`, `sentBy`). |

#### How It Was Fixed
Added strict quote/draft ownership verification (`403` for non-owning reps), bound return `partyId`/`partyName`/`representativeId`/`cashboxId` from the authoritative original invoice and server actor, and stripped client `createdBy`/`createdByUserId`/`sentBy`/`sentByUserId` inside `/api/sync/push` prior to store execution.

#### Conclusion
**Fix Verified** - Verified in `finalSecurityAuditTests.mjs` Group 17 (JSON & PostgreSQL): cross-rep quote conversion returns `403`, quote/return/sync spoofing overrides never alter stored attribution or expose foreign cashboxes, and confirmed customer price history excludes cancelled/draft invoices.

---

### 4. Cross-Customer IDOR & Privilege Escalation Attempts

#### Summary
| Field | Value |
|---|---|
| Issue Type | Horizontal & Vertical Access Control Violation |
| Impact | High |
| Affected File | `server/routes/core.js`, `server/routes/orders.js`, `server/routes/customers.js` |
| Test Scenario | Authenticated `customer` A requests `/api/customers/<customer_B_id>`, `/api/orders/<customer_B_order_id>`, `/api/invoices`, `/api/sync/pull`, or `/api/reports/comprehensive` |

#### How It Was Fixed
Enforced strict `actor.role === 'customer'` ownership scoping on customer records, orders, statements, and invoices, and explicitly blocked customer accounts from staff/rep sync, admin bootstrap, and comprehensive report routes across both JSON and PostgreSQL stores.

#### Conclusion
**Fix Verified** - Verified in `finalSecurityAuditTests.mjs` Group 9 across both JSON Ledger and PostgreSQL modes.

---

### 5. Purchase Receipt, Quote/Order Conversion & Rep Financial Transfer Guards

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Field-Level Permission, Ownership & Workflow State Controls |
| Impact | High |
| Affected File | `server/db/stores/invoicesStore.js`, `server/db/stores/ordersStore.js`, `server/db/stores/inventoryAdminStore.js`, `server/db/migrator.js` |
| Test Scenario | Non-treasury receiver passes a different `cashboxId` to `receivePurchaseInvoice`; limited sales user forces cash payment or changes representative on quote/order conversion or order stage update; representative submits `owner_to_rep`, self-confirms `rep_to_owner`, or confirms another rep's `owner_to_rep`; admin exports and restores a full backup. |

#### How It Was Fixed
- Required treasury authority (`admin`, `canManageCashboxes`, or `canManageAccounts`) to change a purchase invoice's `cashboxId` during receipt, and blocked unauthorized treasury or representative overrides during quote/order conversion and `advanceOrderStage`.
- Enforced server-side representative profile attribution, direction limits, default cashbox resolution, self-confirmation blocking, and target-rep ownership verification on `rep-transfers`.
- Restored JSON/PG `balanceAfter` parity across all financial transaction paths and repaired JSON backup restore transaction commits.

#### Conclusion
**Fix Verified** - Verified in `productionReadinessAuditTests.mjs` across both JSON Ledger and PostgreSQL (`pg-mem`) modes (16 test groups including order advance payment & stage isolation).

---

### 6. External Maps Intent Scheme Validation & Pre-Migration Backup Integrity

#### Summary
| Field | Value |
|---|---|
| Issue Type | Transitive Dev Tooling RCE/Path-Traversal Advisories, Intent Scheme Boundary & Migration Safety |
| Impact | Critical |
| Affected File | `package.json`, `bun.lock`, `server/db/pgBackup.js`, `electron/smartSetup/postgresProvisioner.cjs`, `android/app/src/main/java/com/awladselim/erp/DeviceSettingsPlugin.java` |
| Test Scenario | Run `bun audit`; verify tampered backup snapshot rejection and non-destructive FK-ordered restore (`pgBackup.js`); verify scheme allowlist in `DeviceSettingsPlugin.java` and Windows NSIS upgrade safety (`build/installer.nsh`). |

#### How It Was Fixed
- Upgraded transitive dependencies via `package.json` `overrides` (`cross-spawn@^7.1.0`, `tar@^8.0.2`) and regenerated `bun.lock` so `bun audit` passes cleanly with zero vulnerabilities.
- Added SHA-256 tamper verification, topological foreign-key table ordering, sequence state restoration, and pre-migration snapshot hooks (`autoBackupBeforeMigration`) with non-destructive `DELETE`/`INSERT`/`ON CONFLICT DO UPDATE` restore modes.
- Restricted `DeviceSettingsPlugin.openExternalUrl` to vetted URL schemes (`https`, `geo`, `tel`, `mailto`, local `http`) before calling `Intent.ACTION_VIEW`.

#### Conclusion
**Fix Verified** - Verified by `bun audit` (`0 vulnerabilities across 571 packages`), `npx cap sync android`, and `server/tests/repairAuditRegressionTests.mts` Group 1–3.

---

### 7. Local Automated Verification Summary
All 39 backend, client, Electron, NSIS/Smart-Setup, backup/restore, GPS/QR, and mocked PostgreSQL (`pg-mem`) suites executed via `node scripts/run-all-server-tests.mjs` passed cleanly in this session:
- `node scripts/run-all-server-tests.mjs` — **39/39 PASS, 0 SKIP, 0 FAIL** (includes `windowsSmartSetupTests.mjs` 15/15 PASS after recreating `build/installer.nsh`, and `repairAuditRegressionTests.mts` 3/3 groups PASS)
- `npx tsc --noEmit` — **PASS (0 errors)**
- `npm run build` (`vite build`) — **PASS (built in 2.31s)**
- `bun audit` — **PASS (0 vulnerabilities across 571 packages)**
- `npx cap sync android` — **PASS**
- Container Environment Boundaries Noted Honestly: No `.git` repository directory, live PostgreSQL daemon (`psql`/`pg_dump`), JDK/Gradle/Android SDK, Chromium/Playwright browser engine, or Windows host exists in this Linux container; therefore live PostgreSQL 16/18 integration, Gradle APK compilation, Electron `.exe` NSIS execution, and physical device GPS/camera tests require execution on the host build environment / CI runners.

