# TEJARTY STORE v3.0.0 — Release Readiness & CI Execution Guide

Generated: 2026-12-22
Version: 3.0.0
Android applicationId: com.awladselim.erp (unchanged)

## Included Verified Logs & Reports
- test_batch_1.log (0:21 of 83 -> 21/21 PASS)
- test_batch_2.log (21:42 of 83 -> 20/21 PASS; forensicAuditFixesTests.mjs re-verified 8/8 PASS in forensicAuditFixes_rerun.log)
- test_batch_3.log (42:63 of 83 -> 21/21 PASS)
- test_batch_4.log (63:83 of 83 -> 20/20 PASS)
- forensicAuditFixes_rerun.log (8/8 PASS)
- ci_preflight.log (129 PASS | 1 WARN | 0 FAIL with --target=all --require-icons)
- dependency_audit.log & dependency_audit.json (xlsx@0.20.3 = 0 advisories, minimatch@11.0.22 = 0 advisories; 2 build-tool-only advisories remaining)
- SHA256SUMS.txt

## External Runners & Hardware Still Required (No Fake Binaries Created)
1. PostgreSQL 16 & 18 + pg_dump/pg_restore + Upgrade/Rollback: .github/workflows/ci.yml
2. Windows x64 Setup/Portable EXE + Customer ZIP: .github/workflows/windows-build.yml (workflow_dispatch on windows-latest)
3. Android Debug APK: .github/workflows/android-test.yml (workflow_dispatch)
4. Android Signed Production APK & AAB: .github/workflows/android-release.yml (workflow_dispatch, uses existing keystore GitHub Secrets)
5. Physical Xprinter XP-Q805K Thermal Printing: actual USB hardware print check for customer 4-column group-only and rep detailed receipts
