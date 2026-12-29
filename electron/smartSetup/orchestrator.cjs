const fs = require('node:fs');
const path = require('node:path');
const { createInitialStagesState } = require('./stages.cjs');
const { createSetupLogger, generateDiagnosticReport } = require('./logger.cjs');
const { resolveProgramDataPaths } = require('./dpapiVault.cjs');
const pgProv = require('./postgresProvisioner.cjs');
const netSvc = require('./networkService.cjs');

function createStageRunner({
  appRoot,
  installDir,
  exePath = null,
  port = 3000,
  programDataRoot = null,
  appVersion = '3.0.0',
  suppliedAdminPassword = '',
  skipWindowsCommands = false,
  dpapiAdapter = {},
  handlers = {},
  onStateChange = null,
  onLogEntry = null,
} = {}) {
  const paths = resolveProgramDataPaths({ programDataRoot });
  fs.mkdirSync(paths.logsDir, { recursive: true });

  const logger = createSetupLogger({
    logsDir: paths.logsDir,
    onEntry: onLogEntry,
  });

  const stageHandlers = {
    checkSystemRequirements: handlers.checkSystemRequirements || pgProv.checkSystemRequirements,
    detectPostgreSQL: handlers.detectPostgreSQL || pgProv.detectPostgreSQL,
    downloadPostgreSQLIfNeeded: handlers.downloadPostgreSQLIfNeeded || pgProv.downloadPostgreSQLIfNeeded,
    installPostgreSQLSilently: handlers.installPostgreSQLSilently || pgProv.installPostgreSQLSilently,
    provisionDatabaseAndRole: handlers.provisionDatabaseAndRole || pgProv.provisionDatabaseAndRole,
    runDatabaseMigrations: handlers.runDatabaseMigrations || pgProv.runDatabaseMigrations,
    configureBackendService: handlers.configureBackendService || netSvc.configureBackendService,
    configureLocalNetworkAndFirewall:
      handlers.configureLocalNetworkAndFirewall || netSvc.configureLocalNetworkAndFirewall,
    verifyLiveConnection: handlers.verifyLiveConnection || netSvc.verifyLiveConnection,
    finalizeInstallation: handlers.finalizeInstallation || netSvc.finalizeInstallation,
  };

  const state = {
    version: appVersion,
    running: false,
    completed: false,
    failed: false,
    failedStageId: null,
    failedMigrationStep: null,
    failedTable: null,
    failedColumn: null,
    failedConstraint: null,
    errorCode: null,
    errorMessage: null,
    progressPercent: 0,
    currentStageId: null,
    logsDir: paths.logsDir,
    latestLogPath: logger.latestLogPath,
    detectedPgInfo: null,
    diagnosticsChecklist: [],
    summary: null,
    stages: createInitialStagesState(),
  };

  function buildDiagnosticsChecklist({ detectResult, installResult, dbResult, migResult, serviceResult, liveResult, finalResult, failedStageId }) {
    const pgInstalled = Boolean(detectResult?.installed || (installResult && !installResult.skipped));
    const pgVersion = String(detectResult?.version || (installResult && !installResult.skipped ? '16' : '') || 'N/A');
    const pgServiceOk = Boolean(detectResult?.serviceRunning || (detectResult?.installed && !failedStageId) || (installResult && !installResult.skipped));
    const dbConnOk = Boolean(liveResult?.ok || dbResult?.ok);
    const dbCreatedOrDetected = Boolean(dbResult?.ok);
    const appUserOk = Boolean(dbResult?.ok && dbResult?.pgUser);
    const permsOk = Boolean(dbResult?.ok);
    const migrationsOk = Boolean(migResult?.ok);
    const integrityOk = Boolean(migResult?.ok && Number(migResult?.tableCount || 0) > 0);
    const serverOk = Boolean(serviceResult?.ok || liveResult?.ok);
    const appStartupOk = Boolean(finalResult?.ok && !failedStageId);

    const statusOf = (cond, pendingWhen) => (cond ? 'PASS' : pendingWhen ? 'PENDING' : 'FAIL');
    return [
      { key: 'PostgreSQL Installed', label: 'PostgreSQL Installed', status: statusOf(pgInstalled, !detectResult && !failedStageId), value: pgInstalled ? 'PASS' : 'FAIL' },
      { key: 'PostgreSQL Version', label: 'PostgreSQL Version', status: pgInstalled ? 'PASS' : 'FAIL', value: pgVersion },
      { key: 'PostgreSQL Service', label: 'PostgreSQL Service', status: statusOf(pgServiceOk, !detectResult && !installResult && !failedStageId), value: pgServiceOk ? 'PASS' : 'FAIL' },
      { key: 'Database Connection', label: 'Database Connection', status: statusOf(dbConnOk, !dbResult && !failedStageId), value: dbConnOk ? 'PASS' : 'FAIL' },
      { key: 'Database Created/Detected', label: 'Database Created/Detected', status: statusOf(dbCreatedOrDetected, !dbResult && !failedStageId), value: dbCreatedOrDetected ? 'PASS' : 'FAIL' },
      { key: 'Application User', label: 'Application User', status: statusOf(appUserOk, !dbResult && !failedStageId), value: appUserOk ? 'PASS' : 'FAIL' },
      { key: 'Permissions', label: 'Permissions', status: statusOf(permsOk, !dbResult && !failedStageId), value: permsOk ? 'PASS' : 'FAIL' },
      { key: 'Migrations', label: 'Migrations', status: statusOf(migrationsOk, !migResult && !failedStageId), value: migrationsOk ? 'PASS' : 'FAIL' },
      { key: 'Database Integrity', label: 'Database Integrity', status: statusOf(integrityOk, !migResult && !failedStageId), value: integrityOk ? 'PASS' : 'FAIL' },
      { key: 'Central Server', label: 'Central Server', status: statusOf(serverOk, !serviceResult && !failedStageId), value: serverOk ? 'PASS' : 'FAIL' },
      { key: 'Application Startup', label: 'Application Startup', status: statusOf(appStartupOk, !finalResult && !failedStageId), value: appStartupOk ? 'PASS' : 'FAIL' },
    ];
  }

  function emit() {
    if (typeof onStateChange === 'function') {
      try {
        onStateChange(JSON.parse(JSON.stringify(state)));
      } catch {
        // ignore listener failure
      }
    }
  }

  function updateStage(stageId, patch) {
    const idx = state.stages.findIndex((s) => s.id === stageId);
    if (idx < 0) return null;
    state.stages[idx] = { ...state.stages[idx], ...patch };
    return state.stages[idx];
  }

  async function runStage(stageId, fn) {
    const stage = updateStage(stageId, { status: 'running', error: null });
    state.currentStageId = stageId;
    if (stage && state.progressPercent < stage.progressStart) {
      state.progressPercent = stage.progressStart;
    }
    logger.info(`[المرحلة ${stage?.order}/10] ${stage?.titleAr}`);
    emit();

    const result = await fn(stage);
    const finalStatus = result?.skipped ? 'skipped' : 'completed';
    updateStage(stageId, {
      status: finalStatus,
      detail: result?.detail || stage?.detail || '',
      error: null,
    });
    if (stage && state.progressPercent < stage.progressEnd) {
      state.progressPercent = stage.progressEnd;
    }
    emit();
    return result;
  }

  async function execute(runOptions = {}) {
    const adminPassword = runOptions.suppliedAdminPassword ?? suppliedAdminPassword ?? '';
    const adminUser = runOptions.suppliedAdminUser || 'postgres';
    const customPort = runOptions.suppliedPort !== undefined && runOptions.suppliedPort !== null && runOptions.suppliedPort !== ''
      ? Number(runOptions.suppliedPort)
      : null;
    const suppliedSuperPassword = runOptions.suppliedSuperPassword || '';
    if (typeof runOptions.googleMapsApiKey === 'string' && runOptions.googleMapsApiKey.trim()) {
      process.env.GOOGLE_MAPS_API_KEY = runOptions.googleMapsApiKey.trim();
    }
    state.running = true;
    state.completed = false;
    state.failed = false;
    state.failedStageId = null;
    state.failedMigrationStep = null;
    state.failedTable = null;
    state.failedColumn = null;
    state.failedConstraint = null;
    state.errorCode = null;
    state.errorMessage = null;
    state.progressPercent = 2;
    state.diagnosticsChecklist = [];
    state.stages = createInitialStagesState();
    emit();

    let systemResult = null;
    let detectResult = null;
    let downloadResult = null;
    let installResult = null;
    let dbResult = null;
    let migResult = null;
    let serviceResult = null;
    let networkResult = null;
    let liveResult = null;
    let finalResult = null;

    const steps = [
      {
        id: 'system_check',
        run: async () => {
          systemResult = await stageHandlers.checkSystemRequirements({ paths, logger });
          return {
            detail: systemResult.hasPrevInstall ? 'تم اكتشاف تثبيت سابق — وضع الترقية الآمنة' : 'جهاز Windows 64-bit مؤهل',
          };
        },
      },
      {
        id: 'pg_detect',
        run: async () => {
          detectResult = await stageHandlers.detectPostgreSQL({ paths, logger });
          if (detectResult.installed) {
            state.detectedPgInfo = {
              installed: true,
              version: detectResult.version || 'detected',
              port: customPort || detectResult.port || 5432,
              serviceName: detectResult.serviceName || '',
              serviceState: detectResult.serviceState || 'Running',
              hasCommandLineTools: Boolean(detectResult.hasCommandLineTools),
              hasPsql: Boolean(detectResult.hasPsql),
              hasPgDump: Boolean(detectResult.hasPgDump),
              hasPgRestore: Boolean(detectResult.hasPgRestore),
              candidateCount: Number(detectResult.candidateCount || 1),
              adminUser,
            };
            return {
              detail: `PostgreSQL ${detectResult.version} يعمل على المنفذ ${detectResult.port || 5432}`,
            };
          }
          state.detectedPgInfo = { installed: false, adminUser: 'postgres', port: 5432 };
          return { detail: 'PostgreSQL غير مثبت — سيتم التحميل التلقائي' };
        },
      },
      {
        id: 'pg_download',
        run: async (stage) => {
          downloadResult = await stageHandlers.downloadPostgreSQLIfNeeded({
            paths,
            detectResult,
            logger,
            onProgress: ({ downloadedBytes, totalBytes, percent }) => {
              const span = stage.progressEnd - stage.progressStart;
              state.progressPercent = Math.min(
                stage.progressEnd - 1,
                stage.progressStart + Math.round((percent / 100) * span)
              );
              const mbDone = Math.round(downloadedBytes / (1024 * 1024));
              const mbTotal = totalBytes ? Math.round(totalBytes / (1024 * 1024)) : 0;
              updateStage('pg_download', {
                detail: mbTotal ? `جارٍ التحميل: ${mbDone} / ${mbTotal} MB (${percent}%)` : `تم تحميل ${mbDone} MB`,
              });
              emit();
            },
          });
          if (downloadResult.skipped) {
            return { skipped: true, detail: 'تم التخطي — PostgreSQL مثبت مسبقًا' };
          }
          return {
            detail: downloadResult.fromCache ? 'تم التحقق من حزمة التثبيت المحلية' : 'تم التحميل والتحقق الرقمي بنجاح',
          };
        },
      },
      {
        id: 'pg_install',
        run: async () => {
          installResult = await stageHandlers.installPostgreSQLSilently({
            installerPath: downloadResult?.installerPath,
            detectResult,
            suppliedSuperPassword,
            paths,
            logger,
          });
          if (installResult.skipped) {
            return { skipped: true, detail: `تم التخطي — استخدام ${installResult.serviceName}` };
          }
          return { detail: `تم تثبيت ${installResult.serviceName} على localhost:${installResult.port}` };
        },
      },
      {
        id: 'db_create',
        run: async () => {
          const effectivePg = detectResult?.installed ? detectResult : installResult;
          dbResult = await stageHandlers.provisionDatabaseAndRole({
            pgInfo: effectivePg,
            freshSuperPassword: installResult?.superPassword || '',
            suppliedAdminPassword: adminPassword,
            suppliedAdminUser: adminUser,
            suppliedPort: customPort,
            paths,
            logger,
            dpapiAdapter,
          });
          return {
            detail: dbResult.preservedExisting
              ? `تم الحفاظ على قاعدة ${dbResult.pgDatabase || 'tejarty_store'} والبيانات الحالية دون تغيير`
              : `تم إنشاء قاعدة ${dbResult.pgDatabase || 'tejarty_store'} (UTF-8) وتأمينها عبر DPAPI`,
          };
        },
      },
      {
        id: 'db_migrate',
        run: async () => {
          migResult = await stageHandlers.runDatabaseMigrations({
            paths,
            appRoot,
            logger,
            dpapiAdapter,
          });
          return {
            detail: `تم تجهيز والتحقق من ${migResult.tableCount} جدولًا بنجاح`,
          };
        },
      },
      {
        id: 'server_setup',
        run: async () => {
          serviceResult = await stageHandlers.configureBackendService({
            installDir,
            appRoot,
            exePath,
            paths,
            port,
            logger,
            skipWindowsCommands,
          });
          return {
            detail: `تم تسجيل وتشغيل الخدمة التلقائية (${serviceResult.taskName})`,
          };
        },
      },
      {
        id: 'network_setup',
        run: async () => {
          networkResult = await stageHandlers.configureLocalNetworkAndFirewall({
            port,
            paths,
            logger,
            skipWindowsCommands,
          });
          return {
            detail: `عنوان الشبكة المحلية: ${networkResult.networkStatus?.primaryLanUrl || `http://127.0.0.1:${port}`}`,
          };
        },
      },
      {
        id: 'connection_test',
        run: async () => {
          liveResult = await stageHandlers.verifyLiveConnection({
            port,
            paths,
            logger,
          });
          return {
            detail: `الاتصال الحي مؤكد (PostgreSQL + الخادم المحلي + LAN)`,
          };
        },
      },
      {
        id: 'finish',
        run: async () => {
          const basePg = detectResult?.installed ? detectResult : installResult;
          const mergedPg = {
            ...(basePg || {}),
            host: dbResult?.pgHost || basePg?.host,
            port: dbResult?.pgPort || basePg?.port,
            database: dbResult?.pgDatabase || basePg?.database,
            appUser: dbResult?.pgUser || basePg?.appUser,
          };
          finalResult = await stageHandlers.finalizeInstallation({
            installDir,
            appRoot,
            exePath,
            paths,
            port,
            pgInfo: mergedPg,
            migrationResult: migResult,
            liveCheckResult: liveResult,
            appVersion,
            logger,
            skipWindowsCommands,
          });
          return { detail: 'اكتمل التثبيت والتهيئة — البرنامج جاهز للعمل الآن' };
        },
      },
    ];

    for (const step of steps) {
      try {
        await runStage(step.id, step.run);
      } catch (err) {
        const msg = err?.message || String(err);
        const code = err?.code || 'SETUP_STAGE_FAILED';
        const migrationStep = err?.migrationStep || null;
        const failedTable = err?.failedTable || null;
        const failedColumn = err?.failedColumn || null;
        const failedConstraint = err?.failedConstraint || null;
        state.running = false;
        state.failed = true;
        state.failedStageId = step.id;
        state.failedMigrationStep = migrationStep;
        state.failedTable = failedTable;
        state.failedColumn = failedColumn;
        state.failedConstraint = failedConstraint;
        state.errorCode = code;
        state.errorMessage = msg;
        updateStage(step.id, { status: 'failed', error: msg });
        logger.error(
          `فشل في المرحلة [${step.id}]${migrationStep ? ` (خطوة: ${migrationStep})` : ''}${failedTable ? ` | الجدول: ${failedTable}` : ''}${failedColumn ? ` | العمود: ${failedColumn}` : ''}: ${msg}`
        );
        state.diagnosticsChecklist = buildDiagnosticsChecklist({
          detectResult,
          installResult,
          dbResult,
          migResult,
          serviceResult,
          liveResult,
          finalResult,
          failedStageId: step.id,
        });
        let diagnosticReportPath = err?.diagnosticReportPath || null;
        if (!diagnosticReportPath) {
          try {
            const report = generateDiagnosticReport({
              paths,
              port,
              extra: {
                failedStageId: step.id,
                failedAt: new Date().toISOString(),
                errorCode: code,
                errorMessage: msg,
                stackTrace: err?.stack || null,
                exePath: exePath || process.execPath,
                appRoot: appRoot || null,
                workingDirectory: appRoot || process.cwd(),
                migrationStep,
                failedTable,
                failedColumn,
                failedConstraint,
                diagnosticsChecklist: state.diagnosticsChecklist,
                pgHost: dbResult?.pgHost || err?.detectedHost || process.env.PGHOST || null,
                pgPort: dbResult?.pgPort || err?.detectedPort || customPort || detectResult?.port || process.env.PGPORT || null,
                pgDatabase: dbResult?.pgDatabase || process.env.PGDATABASE || null,
                pgUser: dbResult?.pgUser || process.env.PGUSER || null,
              },
            });
            diagnosticReportPath = report?.reportPath || null;
          } catch {
            // ignore report write failure
          }
        }
        emit();
        return {
          ok: false,
          failedStageId: step.id,
          failedMigrationStep: migrationStep,
          failedTable,
          failedColumn,
          failedConstraint,
          errorCode: code,
          errorMessage: msg,
          diagnosticReportPath,
          state: JSON.parse(JSON.stringify(state)),
        };
      }
    }

    state.running = false;
    state.completed = true;
    state.failed = false;
    state.progressPercent = 100;
    state.currentStageId = 'finish';
    state.diagnosticsChecklist = buildDiagnosticsChecklist({
      detectResult,
      installResult,
      dbResult,
      migResult,
      serviceResult,
      liveResult,
      finalResult,
      failedStageId: null,
    });
    state.summary = {
      port,
      localUrl: `http://127.0.0.1:${port}`,
      primaryLanUrl: liveResult?.networkStatus?.primaryLanUrl || `http://127.0.0.1:${port}`,
      lanUrls: liveResult?.networkStatus?.lanUrls || [],
      tableCount: migResult?.tableCount || 0,
      needsFirstAdminSetup: Boolean(liveResult?.needsFirstAdminSetup),
      preservedExisting: Boolean(dbResult?.preservedExisting),
      manifestPath: finalResult?.manifestPath,
      logsDir: paths.logsDir,
      diagnosticsChecklist: state.diagnosticsChecklist,
    };
    emit();

    return {
      ok: true,
      completed: true,
      manifest: finalResult?.manifest,
      liveCheck: liveResult,
      dbResult,
      migResult,
      state: JSON.parse(JSON.stringify(state)),
    };
  }

  return {
    paths,
    logger,
    getState: () => JSON.parse(JSON.stringify(state)),
    execute,
  };
}

async function runSmartSetupOrchestration(options = {}) {
  const runner = createStageRunner(options);
  return runner.execute(options);
}

module.exports = {
  createStageRunner,
  runSmartSetupOrchestration,
};
