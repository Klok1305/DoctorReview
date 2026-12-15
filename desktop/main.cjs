"use strict";

const fs = require("node:fs");
const path = require("node:path");
const {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  shell,
  safeStorage,
} = require("electron");
const { CloudConnectionStore, publishCloudPublication } = require("./services/cloud-publisher.cjs");
const { cloudAccountsFromViewer, createCloudPublication } = require("./services/cloud-publication-service.cjs");
const { cloudPrivacyPatterns } = require("./services/cloud-privacy.cjs");
const { findLeadershipRecipients, validateLeadershipEntries, leadershipScopes } = require("./services/leadership-publication-service.cjs");
const cloudExportFiles = new Map();
const pinImportFiles = new Map();
const { cloudPinsFromTransfer, MAX_PIN_BYTES } = require("./services/pin-transfer-service.cjs");
const { ConfigStore, isUnsupportedStoragePath } = require("./services/config-store.cjs");
const { DatabaseService } = require("./services/database.cjs");
const { BackgroundTaskQueue } = require("./services/background-task-queue.cjs");
const { BackupService } = require("./services/backup-service.cjs");
const { FileService } = require("./services/file-service.cjs");
const { UpdateService } = require("./services/update-service.cjs");
const { validateFullViewerExportSelection } = require("./services/viewer-package-service.cjs");
const {
  MOBILE_BUNDLE_EXTENSION,
  MOBILE_PUBLICATION_EXTENSION,
  serializeMobilePublication,
} = require("./services/mobile-publication-service.cjs");

const PDF_SMOKE_TEST = process.argv.includes("--pdf-smoke");
const SMOKE_TEST = PDF_SMOKE_TEST || process.argv.includes("--smoke-test");
const APP_NAME = "КлинВект Щербатова — Администратор";
const APPLICATION_ROOT = path.resolve(__dirname, "..");
if (SMOKE_TEST) app.disableHardwareAcceleration();
const SMOKE_ROOT = app.isPackaged
  ? path.join(app.getPath("temp"), "doctor-app-smoke", String(process.pid))
  : path.join(APPLICATION_ROOT, "tmp", "electron-smoke", String(process.pid));
const SMOKE_ARTIFACT_ROOT = app.isPackaged ? path.join(SMOKE_ROOT, "artifacts") : path.join(APPLICATION_ROOT, "tmp");

// Test output must not depend on the lifetime of the launching terminal.
// A detached Windows process can lose stderr and otherwise open an error dialog on every renderer message.
function smokeLog(message) {
  if (!SMOKE_TEST) return;
  try {
    fs.mkdirSync(SMOKE_ROOT, { recursive: true });
    fs.appendFileSync(path.join(SMOKE_ROOT, "smoke.log"), `${message}\n`, "utf8");
  } catch (_) { /* a logging failure must not open an Electron error dialog */ }
}

let smokeFailing = false;
function failSmoke(error, source = "smoke") {
  if (smokeFailing) return;
  smokeFailing = true;
  const message = String(error && (error.stack || error.message) || error);
  smokeLog(`[${source}] ${message}`);
  try {
    fs.mkdirSync(SMOKE_ARTIFACT_ROOT, { recursive: true });
    fs.writeFileSync(path.join(SMOKE_ARTIFACT_ROOT, "smoke-result.json"), JSON.stringify({
      status: "failed", pid: process.pid, source, error: message,
      log: path.join(SMOKE_ROOT, "smoke.log"), finishedAt: new Date().toISOString(),
    }, null, 2), "utf8");
  } catch (_) { /* exit code still reports the failure if the disk is unavailable */ }
  app.exit(3);
}

if (SMOKE_TEST) {
  // These listeners apply only to isolated tests; production error handling is unchanged.
  for (const stream of [process.stdout, process.stderr]) stream.on("error", error => {
    if (error && ["EPIPE", "ERR_STREAM_DESTROYED"].includes(error.code)) smokeLog(`[output-disconnected] ${error.code}`);
    else failSmoke(error, "test-output");
  });
  process.on("uncaughtException", error => failSmoke(error, "uncaught-exception"));
  process.on("unhandledRejection", error => failSmoke(error, "unhandled-rejection"));
  fs.mkdirSync(SMOKE_ARTIFACT_ROOT, { recursive: true });
  fs.writeFileSync(path.join(SMOKE_ARTIFACT_ROOT, "smoke-result.json"), JSON.stringify({
    status: "running", pid: process.pid, startedAt: new Date().toISOString(), log: path.join(SMOKE_ROOT, "smoke.log"),
  }, null, 2), "utf8");
  // A hung test must exit by itself instead of leaving a hidden renderer running indefinitely.
  setTimeout(() => failSmoke(new Error("Smoke test timed out after 120 seconds"), "timeout"), 120000).unref();
}

// После переименования используем старую папку настроек, если в ней уже есть
// конфигурация: обновление не должно «терять» выбранную рабочую базу.
if (!SMOKE_TEST) {
  const currentUserData = app.getPath("userData");
  const previousUserData = [
    path.join(app.getPath("appData"), "Пульс клиники — Администратор"),
    path.join(app.getPath("appData"), "Пульс клиники"),
    path.join(app.getPath("appData"), "Оценка врачей"),
  ];
  if (!fs.existsSync(path.join(currentUserData, "config.json"))) {
    const configuredPreviousPath = previousUserData.find(candidate => fs.existsSync(path.join(candidate, "config.json")));
    if (configuredPreviousPath) app.setPath("userData", configuredPreviousPath);
  }
}

if (SMOKE_TEST) {
  for (const name of ["user-data", "documents", "temp"]) {
    fs.mkdirSync(path.join(SMOKE_ROOT, name), { recursive: true });
  }
  app.setPath("userData", path.join(SMOKE_ROOT, "user-data"));
  app.setPath("documents", path.join(SMOKE_ROOT, "documents"));
  app.setPath("temp", path.join(SMOKE_ROOT, "temp"));
}

let mainWindow = null;
let configStore = null;
let cloudConnectionStore = null;
const cloudUploadResumeState = {};
let database = null;
const databaseWrites = new BackgroundTaskQueue({ maxQueued: 8 });
const publicationTasks = new BackgroundTaskQueue({ maxQueued: 1 });
const reportCalculationTasks = new BackgroundTaskQueue({ maxQueued: 24 });
const reportReadTasks = new BackgroundTaskQueue({ maxQueued: 24 });
const activePublicationOperations = new Map();
let backupService = null;
let fileService = null;
let updateService = null;

function logEvent(event, details = {}) {
  const record = JSON.stringify({ time: new Date().toISOString(), event, details });
  try {
    const logsDir = configStore ? configStore.publicConfig().logsDir : app.getPath("userData");
    fs.mkdirSync(logsDir, { recursive: true });
    fs.appendFileSync(path.join(logsDir, "application.log"), `${record}\r\n`, "utf8");
  } catch (_) { /* logs must never stop the app */ }
}

app.on("child-process-gone", (_event, details) => {
  logEvent("child-process-gone", {
    type: details.type,
    reason: details.reason,
    exitCode: details.exitCode,
    serviceName: details.serviceName || null,
    name: details.name || null,
  });
});

function ensureObject(value, label = "данные") {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Некорректные ${label}`);
  return value;
}

async function renderHtmlToPdf(html) {
  const source = String(html || "");
  const sourceBytes = Buffer.byteLength(source, "utf8");
  if (!source.trim()) throw new Error("Печатная HTML-страница пуста");
  if (sourceBytes > 128 * 1024 * 1024) throw new Error("Печатная HTML-страница слишком велика");

  const tempDirectory = fs.mkdtempSync(path.join(app.getPath("temp"), "klinvekt-pdf-"));
  const htmlPath = path.join(tempDirectory, "report.html");
  let printWindow = null;
  try {
    fs.writeFileSync(htmlPath, source, "utf8");
    printWindow = new BrowserWindow({
      width: 1440,
      height: 940,
      show: false,
      backgroundColor: "#ffffff",
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        devTools: false,
        partition: `pdf-export-${process.pid}-${Date.now()}`,
      },
    });
    printWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    await printWindow.loadFile(htmlPath);
    await printWindow.webContents.executeJavaScript(`(async () => {
      if (document.fonts && document.fonts.ready) await document.fonts.ready;
      await Promise.all([...document.images].map(image => image.complete
        ? Promise.resolve()
        : new Promise(resolve => { image.onload = image.onerror = resolve; })));
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return true;
    })()`);
    const pdf = await printWindow.webContents.printToPDF({
      landscape: true,
      displayHeaderFooter: false,
      printBackground: true,
      scale: 1,
      pageSize: "A4",
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
      preferCSSPageSize: true,
      generateTaggedPDF: true,
      generateDocumentOutline: true,
    });
    if (!pdf || pdf.length < 5 || pdf.subarray(0, 5).toString("ascii") !== "%PDF-") {
      throw new Error("Chromium не сформировал корректный PDF");
    }
    return pdf;
  } finally {
    if (printWindow && !printWindow.isDestroyed()) printWindow.destroy();
    fs.rmSync(tempDirectory, { recursive: true, force: true });
  }
}

function localAdminActor() {
  const user = database.ensureLocalAdministrator();
  return {
    userId: Number(user.id),
    role: "admin",
    user: {
      id: Number(user.id),
      username: user.username,
      displayName: user.display_name,
      role: "admin",
    },
  };
}

function publicationLeadership(entries, snapshot, recipients, subjects, periods) {
  validateLeadershipEntries(entries, { periods: new Set(periods), scopes: leadershipScopes(subjects) });
  if (!entries.length) return undefined;
  const activeStaff = Object.entries(snapshot.doctors || {}).filter(([, doctor]) => doctor.dismissed !== true)
    .map(([doctorId, doctor]) => ({ doctorId, displayName: doctor.name }));
  const selected = new Set(recipients.map(doctor => doctor.doctorId));
  const doctorIds = findLeadershipRecipients(activeStaff).filter(id => selected.has(id));
  return { doctorIds, entries };
}

function sanitizeRichTextHtml(value) {
  let html = String(value || "").slice(0, 20000);
  html = html.replace(/<\s*(script|style|iframe|object|embed|form)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, "");
  html = html.replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  html = html.replace(/\s(?:href|src)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  return html.replace(/<(?!\/?(?:strong|b|br|span)(?:\s|>|\/))[^>]+>/gi, "");
}

async function copyDatabaseToWorkspace(rootPath) {
  const requestedRoot = path.resolve(rootPath);
  if (requestedRoot === path.resolve(configStore.publicConfig().workspaceRoot)) return configStore.markConfigured();
  await databaseWrites.idle();
  const currentPath = database.databasePath;
  const previousConfig = configStore.snapshot();
  const migrationCopy = path.join(app.getPath("temp"), `doctor-app-workspace-${Date.now()}.sqlite`);
  await database.backupTo(migrationCopy);
  database.close();
  try {
    const newConfig = configStore.setWorkspaceRoot(rootPath);
    const newPath = newConfig.databasePath;
    if (path.resolve(newPath) !== path.resolve(currentPath)) {
      if (fs.existsSync(newPath)) {
        const existing = DatabaseService.inspect(newPath);
        if (existing.ok && (existing.hasSnapshot || existing.months || existing.doctors || existing.imports)) {
          const options = {
            type: "question",
            title: APP_NAME,
            message: "В выбранной рабочей папке уже есть база.",
            detail: `Месяцев: ${existing.months}, врачей: ${existing.doctors}. Как поступить?`,
            buttons: ["Использовать существующую", "Скопировать текущую поверх неё", "Отмена"],
            defaultId: 0,
            cancelId: 2,
          };
          const choice = mainWindow
            ? await dialog.showMessageBox(mainWindow, options)
            : await dialog.showMessageBox(options);
          if (choice.response === 2) {
            configStore.restore(previousConfig);
            database.open(currentPath);
            return null;
          }
          if (choice.response === 1) {
            const preserved = `${newPath}.before-switch-${Date.now()}`;
            fs.copyFileSync(newPath, preserved);
            fs.copyFileSync(migrationCopy, newPath);
          }
        } else {
          if (!existing.ok) fs.copyFileSync(newPath, `${newPath}.unreadable-before-switch-${Date.now()}`);
          fs.copyFileSync(migrationCopy, newPath);
        }
      } else {
        fs.copyFileSync(migrationCopy, newPath);
      }
    }
    database.open(newPath);
    return configStore.publicConfig();
  } catch (error) {
    configStore.restore(previousConfig);
    try { if (database.db) database.close(); } catch (_) { /* reopen the original below */ }
    database.open(currentPath);
    throw error;
  } finally {
    fs.rmSync(migrationCopy, { force: true });
  }
}

async function initializeServices() {
  app.setName(APP_NAME);
  const userDataDir = app.getPath("userData");
  const documentsDir = app.getPath("documents");
  cloudConnectionStore = new CloudConnectionStore(userDataDir, safeStorage);
  const localDataDir = !SMOKE_TEST && process.env.LOCALAPPDATA
    ? process.env.LOCALAPPDATA
    : documentsDir;
  configStore = new ConfigStore({
    userDataDir,
    documentsDir,
    defaultWorkspaceRoot: path.join(localDataDir, APP_NAME, "Рабочие данные"),
  });
  database = new DatabaseService(configStore.databasePath());
  database.ensureLocalAdministrator();
  backupService = new BackupService({ database, configStore, logger: logEvent });
  fileService = new FileService({ configStore, database, logger: logEvent });
  updateService = new UpdateService({
    app,
    backupService,
    configStore,
    resourcesPath: process.resourcesPath,
    logger: logEvent,
  });
  updateService.onStatus(status => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("update:status", status);
  });
}

async function rejectUnsupportedStoragePath(targetPath) {
  if (!isUnsupportedStoragePath(targetPath)) return false;
  await dialog.showMessageBox(mainWindow, {
    type: "warning",
    title: APP_NAME,
    message: "Выберите локальную папку вне OneDrive",
    detail: "Рабочие данные нельзя размещать в OneDrive или на сетевом пути SMB/UNC. Используйте диск C: или другой локальный диск этого компьютера.",
    buttons: ["Понятно"],
  });
  return true;
}

async function promptForWorkspaceOnFirstRun() {
  if (SMOKE_TEST || configStore.publicConfig().configured || !mainWindow || mainWindow.isDestroyed()) return;
  const result = await dialog.showOpenDialog(mainWindow, {
    title: "Выберите рабочую папку приложения",
    defaultPath: configStore.publicConfig().workspaceRoot,
    properties: ["openDirectory", "createDirectory"],
    buttonLabel: "Использовать эту папку",
  });
  if (result.canceled || !result.filePaths[0]) {
    configStore.markConfigured();
    return;
  }
  if (await rejectUnsupportedStoragePath(result.filePaths[0])) return;
  await copyDatabaseToWorkspace(result.filePaths[0]);
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.reload();
}

function createWindow() {
  const smokeRendererErrors = [];
  mainWindow = new BrowserWindow({
    width: SMOKE_TEST && process.argv.includes("--smoke-narrow") ? 1040 : 1440,
    height: 940,
    minWidth: 1040,
    minHeight: 720,
    show: false,
    backgroundColor: "#f4f6fa",
    title: APP_NAME,
    icon: path.join(__dirname, "..", "resources", "app-icon.png"),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: !app.isPackaged,
    },
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.webContents.on("will-navigate", event => event.preventDefault());
  mainWindow.webContents.on("render-process-gone", (_event, details) => {
    logEvent("render-process-gone", details);
    if (SMOKE_TEST) failSmoke(new Error(JSON.stringify(details)), "renderer-gone");
  });
  mainWindow.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (isMainFrame) logEvent("renderer-load-failed", { errorCode, errorDescription, validatedURL });
    if (SMOKE_TEST && isMainFrame) failSmoke(new Error(`${errorCode}: ${errorDescription}`), "renderer-load-failed");
  });
  mainWindow.on("unresponsive", () => logEvent("window-unresponsive"));
  mainWindow.on("responsive", () => logEvent("window-responsive"));
  if (SMOKE_TEST) {
    mainWindow.webContents.on("console-message", details => {
      const level = details && details.level ? details.level : "unknown";
      const message = details && details.message ? details.message : "";
      const sourceId = details && details.sourceId ? details.sourceId : "renderer";
      const line = details && details.lineNumber ? details.lineNumber : 0;
      smokeLog(`[renderer:${level}] ${message} (${sourceId}:${line})`);
      if (level === "error") smokeRendererErrors.push({ message, sourceId, line });
    });
  }
  mainWindow.once("ready-to-show", () => {
    if (SMOKE_TEST) return;
    mainWindow.show();
    mainWindow.focus();
    setImmediate(() => {
      promptForWorkspaceOnFirstRun().catch(error => {
        logEvent("workspace-prompt-error", { message: error.message, stack: error.stack });
        if (mainWindow && !mainWindow.isDestroyed()) {
          dialog.showMessageBox(mainWindow, {
            type: "error",
            title: APP_NAME,
            message: "Не удалось открыть выбор рабочей папки",
            detail: error.message,
          });
        }
      });
    });
  });
  mainWindow.on("closed", () => {
    logEvent("window-closed");
    mainWindow = null;
  });

  if (SMOKE_TEST) {
    mainWindow.webContents.once("did-finish-load", async () => {
      try {
        smokeLog("[smoke] renderer loaded");
        const smokeAction = PDF_SMOKE_TEST
          ? `(async () => {
              await new Promise(resolve => setTimeout(resolve, 1200));
              const optionalLibrariesDeferred = typeof XLSX === 'undefined' && typeof JSZip === 'undefined' && typeof html2canvas === 'undefined' && !window.jspdf;
              loadBundledLibrary('lib-xlsx', 'XLSX');
              DB.doctors = { d1: {
                name: 'Тестов Врач', aliases: [], structureManual: true,
                department: 'Терапия', specialization: 'Кардиология', spec: 'Кардиолог'
              } };
              DB.settings.depts['Кардиология'].crossFocus = {
                title: 'Фокусы назначений',
                items: [
                  { name: 'Фокус А', syn: ['фокус а'], core: true },
                  { name: 'Фокус Б', syn: ['фокус б'], core: true },
                  { name: 'Фокус В', syn: ['фокус в'], core: true }
                ],
                rules: []
              };
              DB.months = { '2026-01': emptyMonth(), '2026-02': emptyMonth(), '2026-03': emptyMonth() };
              for (const [index, mk] of Object.keys(DB.months).entries()) {
                DB.months[mk].vyrabotka.d1 = {
                  period: extractPeriod('01.' + String(index + 1).padStart(2, '0') + '.2026 - 28.' + String(index + 1).padStart(2, '0') + '.2026'),
                  items: [
                    { form: '', cat: 'Приемы', n: 'Прием врача', q: 5 + index, sOwn: 100000 + index * 20000, sRef: 20000 + index * 5000, goods: false },
                    { form: '', cat: 'Диагностика и процедуры', n: 'ЭхоКГ', q: 2 + index, sOwn: 30000 + index * 5000, sRef: 0, goods: false }
                  ]
                };
                DB.months[mk].naznach.d1 = { '3': { items: [
                  { n: 'Фокус А — приём', a: 12, d: 3, sq: 2, ss: 20000 },
                  { n: 'Фокус Б — анализы', a: 10, d: 4, sq: 3, ss: 30000 },
                  { n: 'Фокус В — диагностика', a: 8, d: 2, sq: 1, ss: 15000 }
                ] } };
                DB.months[mk].kb.d1 = { '36': { clients: [
                  ...Array.from({length:index+1},(_,i)=>({name:'Синтетическая база активный '+i,v:10,r:15,s:1000})),
                  {name:'Синтетическая база спящий',v:10,r:500,s:1000},
                  {name:'Синтетическая база новый',v:1,r:15,s:1000},
                  {name:'Синтетическая база потерянный',v:1,r:800,s:1000}
                ] } };
                DB.months[mk].kb.d1['6'] = { clients: DB.months[mk].kb.d1['36'].clients.filter(patient => patient.r <= 183) };
              }
              UI.kbWin = 36;
              UI.repKbWin = 36;
              UI.repMonth = '2026-03';
              for (const mk of Object.keys(DB.months)) DB.months[mk].primaryPatients = { perDoc: { d1: { patients: Array.from({ length: 45 }, (_, i) => ({
                name: 'Синтетический Первичный Пациент ' + String(i + 1).padStart(2, '0'), source: 'Рекомендация пациента',
                primary: mk.endsWith('01') ? 1 : 0, primaryClinic: 0, visits: 1, revenue: 1000
              })) } } };
              for (const mk of Object.keys(DB.months)) DB.months[mk].manual6.d1 = { prodoctorov: 5, napopravku: 4.5, doctu: 4, sberhealth: 4.5, reviews: 5,
                prodoctorovReviews: 15, napopravkuReviews: 20, doctuReviews: 0, sberhealthReviews: 7 };
              clearMetricsCache();
              openPdfExportDialog();
              const exportDialog = document.getElementById('pdfExportDialog');
              const dialogOpenedBeforeExport = exportDialog.open;
              setAllPdfExportDialogChoices(false);
              const emptySelectionBlocked = document.getElementById('pdfExportDialogStart').disabled;
              const doctorChoice = document.querySelector('label.pdf-choice-doctor input');
              if (!doctorChoice) throw new Error('PDF smoke: чекбокс врача не найден');
              doctorChoice.checked = true;
              updatePdfExportDialogState();
              const doctorsOnlyTargets = selectedPdfExportTargets();
              const exactSelectionValid = doctorsOnlyTargets.length === 1
                && doctorsOnlyTargets[0].kind === 'Врач'
                && document.getElementById('pdfExportDialogStatus').textContent.includes('Выбрано: 1 PDF');
              setAllPdfExportDialogChoices(true);
              const allTargetsSelected = selectedPdfExportTargets().length === 3;
              const doctorTarget = selectedPdfExportTargets().find(target => target.kind === 'Врач');
              if (!doctorTarget) throw new Error('PDF smoke: цель врача не найдена; выбранные цели='
                + JSON.stringify(selectedPdfExportTargets().map(target => ({ kind: target.kind, name: target.name })))
                + '; все цели=' + JSON.stringify(pendingPdfExportTargets.map((target, index) => ({ index, kind: target.kind, name: target.name })))
                + '; чекбоксы=' + JSON.stringify([...document.querySelectorAll('input[data-pdf-target-index]')].map(input => ({
                  index: input.dataset.pdfTargetIndex, checked: input.checked,
                  label: input.closest('label')?.className || ''
                }))));
              closePdfExportDialog();
              UI.openLists.doctorSemantic2 = false;
              UI.openLists.doctorSemantic3 = false;
              const pdfExport = await exportAllReportsToFolder([doctorTarget]);
              if (UI.openLists.doctorSemantic2 !== false || UI.openLists.doctorSemantic3 !== false) throw Error('PDF changed saved report disclosure state');
              return {
                title: document.title,
                dataPage: Boolean(document.getElementById('page-data')),
                optionalLibrariesDeferred,
                xlsx: typeof XLSX !== 'undefined',
                chart: typeof Chart !== 'undefined',
                desktop: Boolean(window.desktopAPI),
                pdfSelectionDialogValid: dialogOpenedBeforeExport && emptySelectionBlocked && exactSelectionValid && allTargetsSelected,
                pdfExport
              };
            })()`
          : `(async () => {
              await new Promise(resolve => setTimeout(resolve, 1200));
              // The fixture edits DB directly; persist each changed revision before exercising the desktop cache.
              const smokeRenderPreparedReport = renderPreparedReport;
              let smokePersistedRevision = -1;
              renderPreparedReport = (tab, draw) => {
                if (UI.reportEager || viewerReportDoctorScope) return smokeRenderPreparedReport(tab, draw);
                return (async () => {
                  if (smokePersistedRevision !== metricsCalculationRevision) {
                    if (!await saveLocal()) throw Error('Smoke fixture was not saved');
                    smokePersistedRevision = metricsCalculationRevision;
                  }
                  const result = await smokeRenderPreparedReport(tab, draw);
                  const body = document.getElementById(tab === 'doctor' ? 'doctorBody' : tab === 'department' ? 'departmentBody' : 'deptBody');
                  if (result !== false || !body.querySelector('[data-calculate-report]')) return result;
                  const job = reportCalculationJob(tab);
                  return renderCalculatedReport(job, draw, body, JSON.stringify([metricsCalculationRevision, job]));
                })();
              };
              const optionalLibrariesDeferred = typeof XLSX === 'undefined' && typeof JSZip === 'undefined' && typeof html2canvas === 'undefined' && !window.jspdf;
              loadBundledLibrary('lib-xlsx', 'XLSX');
              const workerBook = XLSX.utils.book_new();
              XLSX.utils.book_append_sheet(workerBook, XLSX.utils.aoa_to_sheet([
                ['Период: 01.01.2026 - 31.01.2026'], ['Сотрудник', 'Сумма'], ['Тестов Врач', 42]
              ]), 'Синтетика');
              const workerBytes = XLSX.write(workerBook, { bookType: 'xlsx', type: 'array' });
              let parserTimerFired = false;
              setTimeout(() => { parserTimerFired = true; }, 0);
              const workerParsed = await readXlsxRows(new File([workerBytes], 'synthetic.xlsx'));
              const xlsxWorkerValid = parserTimerFired && workerParsed.rows[2][1] === 42
                && workerParsed.rows[0][0].includes('Период:');
              const processButton = document.getElementById('btnProcessImports');
              const queueStatus = document.getElementById('pendingImportStatus');
              const queueWasEmpty = processButton.disabled;
              const importLogLength = DB.fileLog.length;
              const selected = new DataTransfer();
              selected.items.add(new File([workerBytes], 'selected.xlsx'));
              const fileInput = document.getElementById('fileInput');
              fileInput.files = selected.files;
              fileInput.dispatchEvent(new Event('change'));
              const dropped = new DataTransfer();
              dropped.items.add(new File([workerBytes], 'dropped.xlsx'));
              document.getElementById('dropzone').dispatchEvent(new DragEvent('drop', { dataTransfer: dropped, cancelable: true }));
              await new Promise(resolve => setTimeout(resolve, 0));
              const bothBatchesQueued = !processButton.disabled && queueStatus.textContent.endsWith('2')
                && !fileImportInProgress && DB.fileLog.length === importLogLength;
              document.getElementById('btnClearPendingImports').click();
              const importQueueControlsValid = queueWasEmpty && bothBatchesQueued && processButton.disabled;
              DB.doctors = {
                d1: {
                  name: 'Тестов Косметолог',
                  aliases: [],
                  department: 'Косметология',
                  specialization: 'Косметология',
                  structureManual: true,
                  spec: 'Косметолог'
                },
                d3: {
                  name: 'Примерова Косметолог',
                  aliases: [],
                  department: 'Косметология',
                  specialization: 'Косметология',
                  structureManual: true,
                  spec: 'Косметолог'
                },
                d2: { name: 'Тестов Терапевт', aliases: [], dept: 'Терапия', spec: 'Терапевт' }
              };
              DB.months = { '2026-01': emptyMonth(), '2026-02': emptyMonth() };
              DB.settings.depts['Косметология'].crossFocus = {
                title: 'Фокусы назначений',
                items: [
                  { name: 'Фокус А', syn: ['фокус а'], core: true },
                  { name: 'Фокус Б', syn: ['фокус б'], core: true }
                ],
                rules: []
              };
              DB.settings.depts['Косметология'].expertise = {
                title: 'Фокусы специализации',
                mode: 'devices',
                group: '',
                items: [
                  { name: 'ЭхоКГ', syn: ['эхокг'], core: true },
                  { name: 'Велоэргометрия', syn: ['велоэргометрия'], core: true }
                ],
                rules: [],
                hints: []
              };
              DB.settings.depts['Косметология'].newRiskM = 6;
              DB.settings.depts['Косметология'].sleepM = 18;
              DB.settings.depts['Косметология'].lostM = 18;
              DB.settings.depts['Косметология'].riskM = 18;
              DB.settings.depts['Косметология'].clientBasePartition = { loyalVisits: 3, activeM: 6, lostM: 12, lostAnyVisits: false };
              for (const mk of Object.keys(DB.months)) {
                DB.months[mk].vyrabotka.d1 = { items: [
                  { form: '', cat: 'Прием', n: 'Прием врача', q: 5, sOwn: mk.endsWith('01') ? 100000 : 120000, sRef: 20000, goods: false },
                  { form: '', cat: 'Диагностика и процедуры', n: 'ЭхоКГ', q: 12, sOwn: 12000, sRef: 0, goods: false },
                  { form: '', cat: 'Диагностика и процедуры', n: 'Велоэргометрия', q: 2, sOwn: 4000, sRef: 0, goods: false }
                ] };
                DB.months[mk].vyrabotka.d3 = { items: [
                  { form: '', cat: 'Прием', n: 'Прием врача', q: 3, sOwn: mk.endsWith('01') ? 70000 : 75000, sRef: 5000, goods: false },
                  { form: '', cat: 'Диагностика и процедуры', n: 'ЭхоКГ', q: 1, sOwn: 1000, sRef: 0, goods: false }
                ] };
                DB.months[mk].vyrabotka.d2 = { items: [{ form: '', cat: 'Прием', n: 'Прием врача', q: 4, sOwn: mk.endsWith('01') ? 80000 : 90000, sRef: 10000, goods: false }] };
                DB.months[mk].kb.d1 = {
                  '1': { clients: [
                    { name: 'Месячный пациент 1', patientId: 'm1', s: 50000, v: 2, r: 10 },
                    { name: 'Месячный пациент 2', patientId: 'm2', s: 40000, v: 1, r: 15 },
                    ...(mk.endsWith('02') ? [{ name: 'Месячный пациент 3', patientId: 'm3', s: 30000, v: 1, r: 8 }] : [])
                  ] },
                  '12': { clients: [
                    { name: 'Активный Пациент', patientId: '1', s: 50000, v: 4, r: 30 },
                    { name: 'Пациент Риска', patientId: '2', s: 70000, v: 2, r: 210 }
                  ] },
                  '24': { clients: [
                    { name: 'Активный Пациент', patientId: '1', s: 70000, v: 4, r: 30 },
                    { name: 'Пациент Риска', patientId: '2', s: 85000, v: 2, r: 210 },
                    { name: 'Потерянный Пациент', patientId: '3', s: 50000, v: 1, r: 500 }
                  ] },
                  '36': { clients: [
                    { name: 'Новый Пациент Риска', patientId: 'n1', s: 10000, v: 2, r: 60 },
                    { name: 'Активный Пациент', patientId: '1', s: 90000, v: 5, r: 30 },
                    { name: 'Пациент Риска', patientId: '2', s: 100000, v: 4, r: 210 },
                    { name: 'Потерянный Пациент', patientId: '3', s: 60000, v: 1, r: 500 },
                    ...(mk.endsWith('02')
                      ? [{ name: 'Новый Активный', patientId: '4', s: 40000, v: 4, r: 20 }]
                      : [{ name: 'Второй Потерянный', patientId: '5', s: 30000, v: 1, r: 600 }])
                  ] }
                };
                DB.months[mk].kb.d1['6'] = { clients: DB.months[mk].kb.d1['36'].clients.filter(patient => patient.r <= 183).map(patient => ({...patient, v: Math.min(patient.v, 4)})) };
                DB.months[mk].naznach.d1 = { '1': { items: [
                  { n: 'Фокус А услуга', a: 2, d: 1, sq: 1, ss: 10000, groupPath: ['Клиника', 'Диагностика', 'Фокусные услуги'] },
                  { n: 'Прочая услуга', a: 2, d: 0, sq: 1, ss: 10000, groupPath: ['Клиника', 'Диагностика', 'Прочие услуги'] }
                ] }, '3': { items: [
                  { n: 'Фокус А услуга', a: 5, d: 2, sq: 2, ss: 20000, groupPath: ['Клиника', 'Диагностика', 'Фокусные услуги'] },
                  { n: 'Прочая услуга', a: 3, d: 1, sq: 1, ss: 12000, groupPath: ['Клиника', 'Диагностика', 'Прочие услуги'] }
                ] } };
              }
              const primaryBook = XLSX.utils.book_new();
              XLSX.utils.book_append_sheet(primaryBook, XLSX.utils.aoa_to_sheet([
                ['Период: 01.12.2025 - 28.02.2026'],
                ['Посещение и возвращаемость клиентов по сотрудникам'],
                ['Врач', null, null, null, null, 'Посещения мастера', null, null,
                  'Первые посещения мастера', null, 'Возвратилось', 'Не возвратилось', 'Возвратилось %'],
                ['Тестов Косметолог', null, null, null, null, 20, null, null, 10, null, 6, 4, 60],
                ['Примерова Косметолог', null, null, null, null, 15, null, null, 10, null, 4, 6, 40],
                ['Тестов Терапевт', null, null, null, null, 20, null, null, 10, null, 5, 5, 50],
                ['Итого', null, null, null, null, 55, null, null, 30, null, 15, 15, 50]
              ]), 'Синтетика');
              const primaryBytes = XLSX.write(primaryBook, { bookType: 'biff8', type: 'array' });
              const primaryParsed = await readXlsxRows(new File([primaryBytes], 'synthetic-primary.xls'));
              const primaryFixture = parsePervichka(primaryParsed.rows, extractHeaderInfo(primaryParsed.rows), primaryParsed.ws);
              DB.months['2026-02'].pervichka['3'] = { perDoc: Object.fromEntries(primaryFixture.perDoc.map(row =>
                [row.raw === 'Тестов Косметолог' ? 'd1' : row.raw === 'Примерова Косметолог' ? 'd3' : 'd2', row])) };
              for (const mk of Object.keys(DB.months)) {
                const january = mk.endsWith('01');
                DB.months[mk].primaryPatients = { perDoc: { d1: { patients: [
                  { name: 'Первичный Синтетический Один', source: 'Рекомендация пациента', primary: january ? 1 : 0, primaryClinic: 1, visits: 1, revenue: 1000 },
                  { name: 'Первичный Синтетический Два', source: 'Сайт клиники', primary: january ? 1 : 0, primaryClinic: 0, visits: january ? 1 : 2, revenue: 2000 },
                  ...(!january ? [{ name: 'Первичный Синтетический Три', source: 'По рекомендации к доктору', primary: 1, primaryClinic: 1, visits: 1, revenue: 3000 }] : [])
                ] } } };
                DB.months[mk].primaryPatients.perDoc.d3 = { patients: [
                  { name: 'Первичный Синтетический Один', primary: january ? 1 : 0, visits: 3, revenue: 3000 }
                ] };
                DB.months[mk].naznach.d1['1'].patientDetailsAvailable = true;
                DB.months[mk].naznach.d1['1'].patientAssignments = [
                  { name: 'Первичный Синтетический Два', n: 'Приём кардиолога', executor: 'Тестов Терапевт', assigned: 1, goods: false }
                ];
              }
              DB.months['2026-02'].manual6.d1 = { prodoctorov: 5, napopravku: 4, doctu: 4.5, sberhealth: 4.5, reviews: 5,
                prodoctorovReviews: 15, napopravkuReviews: 20, doctuReviews: 0, sberhealthReviews: 7 };
              clearMetricsCache();
              UI.departmentMonth = '2026-02';
              UI.departmentFilter = 'all';
              await switchTab('department');
              await new Promise(resolve => setTimeout(resolve, 300));
              const departmentPage = document.getElementById('page-department').classList.contains('active');
              const departmentCharts = Boolean(UI.charts.chDepartmentRevenue && UI.charts.chDepartmentRates && UI.charts.chDepartmentBase);
              const departmentAllLeaderboardCount = document.querySelectorAll('#departmentBody .doctor-score-leader').length;
              UI.departmentFilter = 'Косметология';
              await renderDepartment();
              await new Promise(resolve => setTimeout(resolve, 150));
              const departmentFilteredLeaderboardCount = document.querySelectorAll('#departmentBody .doctor-score-leader').length;
              const departmentTotalRow = document.querySelector('#tblDepartmentSpecs .department-total-row');
              const departmentTotalValid = Boolean(departmentTotalRow)
                && departmentTotalRow.cells.length === document.querySelectorAll('#tblDepartmentSpecs tr:first-child th').length
                && departmentTotalRow.cells[0]?.textContent.includes('Итого по отделению')
                && departmentTotalRow.cells[2]?.textContent.includes('₽');
              const departmentYearHeaders = [...document.querySelectorAll('#tblDepartmentYear th')].slice(2);
              const departmentYearHeadersValid = departmentYearHeaders.length === 7
                && departmentYearHeaders.every(cell => {
                  const lines = [...cell.querySelectorAll('.report-table-heading-line')];
                  return lines.length === 2 && lines[1].getBoundingClientRect().top >= lines[0].getBoundingClientRect().bottom - 1;
                })
                && document.querySelectorAll('#departmentBody .reputation-honor-board').length === 0;
              UI.deptMonth = '2026-02';
              UI.deptFilter = 'Косметология';
              UI.subFilter = 'all';
              UI.kbWin = 36;
              await switchTab('dept');
              await new Promise(resolve => setTimeout(resolve, 150));
              const specializationLeaderboardCount = document.querySelectorAll('#deptBody .doctor-score-leader').length;
              const comparisonTable = document.getElementById('tblCompare');
              const comparisonHeaders = comparisonTable
                ? [...comparisonTable.querySelectorAll('tr:first-child th')].map(cell => cell.textContent.trim())
                : [];
              const comparisonRows = comparisonTable ? [...comparisonTable.querySelectorAll('tr')].slice(1) : [];
              const comparisonHeaderWidths = comparisonTable
                ? [...comparisonTable.querySelectorAll('tr:first-child th')].map(cell => Math.round(cell.getBoundingClientRect().width))
                : [];
              const monthlyRateRow = comparisonRows.find(row => row.cells[0]?.textContent === 'Визитов на пациента');
              const specializationSummaryValid = comparisonHeaders.includes('Цель специализации')
                && comparisonHeaders.includes('Итог специализации')
                && comparisonRows.length > 0
                && comparisonRows.every(row => row.cells.length === comparisonHeaders.length)
                && comparisonRows.some(row => row.cells[0]?.textContent.trim() === 'Выручка'
                  && row.querySelector('.compare-total-cell')?.textContent.includes('₽'))
                && monthlyRateRow?.previousElementSibling?.cells[0]?.textContent === 'Пациенты за месяц'
                && monthlyRateRow.querySelector('.compare-total-cell')?.textContent === '—'
                && monthlyRateRow.cells[comparisonHeaders.indexOf('Тестов')]?.textContent === '1,33'
                && comparisonHeaderWidths.length === 5
                && Math.abs(comparisonHeaderWidths[1] - comparisonHeaderWidths[2]) <= 2
                && Math.abs(comparisonHeaderWidths[3] - comparisonHeaderWidths[4]) <= 2;
              const specializationBaseRow = [...document.querySelectorAll('#tblRisk tr')].find(row => row.cells[0]?.textContent.includes('Тестов Косметолог'));
              const specializationBaseCells = specializationBaseRow ? [...specializationBaseRow.cells].slice(3) : [];
              const specializationBaseShares = specializationBaseCells.map(cell => cell.querySelector('.client-base-cell-share')?.textContent);
              const specializationBaseCounts = specializationBaseCells.map(cell => cell.querySelector('.client-base-cell-count')?.textContent);
              const specializationAverages = [...document.querySelectorAll('#deptBody .client-base-average')];
              const specializationPrimaryReturnHeader = [...document.querySelectorAll('#tblRating th')]
                .find(cell => cell.textContent.includes('Возвращаемость'));
              const specializationPrimaryReturnHeaderValid = Boolean(specializationPrimaryReturnHeader)
                && specializationPrimaryReturnHeader.innerHTML === 'Возвращаемость<br>первички (3 мес.)';
              const primaryReturnValuesValid = primaryFixture.perDoc.length === 3
                && computeMetrics('d1', '2026-02').loyalty.pvSlices[3].pct === 60
                && computeMetrics('d3', '2026-02').loyalty.pvSlices[3].pct === 40
                && aggregateDeptMonth('2026-02', 'Косметология').loyalty.pvSlices[3].pct === 50
                && [...document.querySelectorAll('#tblRating tr')].slice(1).some(row => row.textContent.includes('60%'));
              const reputationReportsValid = document.querySelectorAll('#deptBody .reputation-report').length === 1
                && document.querySelectorAll('#deptBody .reputation-honor-board').length === 0
                && document.querySelector('#deptBody .reputation-report').textContent.includes('42 шт.')
                && !buildDeptReport('2026-02', 'all', 'all').includes('reputation-honor-board')
                && !buildDepartmentReport('2026-02', 'Косметология').includes('reputation-honor-board')
                && buildDepartmentReport('2026-02', 'Косметология').includes('42 шт.');
              const deviceMonth = document.querySelector('[data-specialization-device-month]');
              const heatmapFocusWidths = [...deviceMonth.querySelectorAll('.heatmap-focus-heading')]
                .map(cell => Math.round(cell.getBoundingClientRect().width));
              const heatmapCellWidths = [...deviceMonth.querySelectorAll('tr:nth-child(2) .heat-cell')]
                .map(cell => Math.round(cell.getBoundingClientRect().width));
              const heatmapLayoutValid = heatmapFocusWidths.length === 2 && heatmapCellWidths.length === 2
                && Math.max(...heatmapFocusWidths) - Math.min(...heatmapFocusWidths) <= 2
                && Math.max(...heatmapCellWidths) - Math.min(...heatmapCellWidths) <= 2
                && deviceMonth.scrollWidth <= deviceMonth.clientWidth
                && !deviceMonth.querySelector('[data-device-month-card]');
              const doctorDeviceCell = [...deviceMonth.querySelectorAll('.heatmap-focus-cell .device-heat-cell')]
                .find(cell => cell.textContent.includes(fmtMoney(1000)));
              const deviceTiles = [...doctorDeviceCell.querySelectorAll('[data-heat]')];
              if (deviceTiles.map(tile => tile.dataset.heat).join('|') !== '1|1'
                || deviceMonth.querySelectorAll('[data-heat="5"]').length !== 4
                || deviceTiles.some(tile => tile.clientHeight < 24 || tile.scrollWidth > tile.clientWidth
                  || !tile.innerText.trim() || getComputedStyle(tile).backgroundColor === 'rgba(0, 0, 0, 0)')
                || getComputedStyle(deviceTiles[0]).backgroundColor === getComputedStyle(deviceTiles[1]).backgroundColor
                || parseFloat(getComputedStyle(doctorDeviceCell).fontSize) < 13) throw Error('Invalid monthly device tiles or typography');
              const deviceHistory = document.querySelector('[data-specialization-device-history]');
              if (!deviceHistory || deviceHistory.open
                || [...deviceMonth.querySelectorAll('.heatmap-focus-heading')].map(cell => cell.textContent).join('|') !== 'ЭхоКГ|Велоэргометрия'
                || !deviceMonth.textContent.includes(fmtMoney(13000)) || !deviceMonth.textContent.includes(fmtMoney(4000))
                || !deviceMonth.textContent.includes(fmtMoney(17000)) || !deviceMonth.textContent.includes('Доля от выручки')) {
                throw Error('Missing monthly device revenue or expandable device history');
              }
              deviceHistory.open = true;
              flushReportCharts();
              const deviceTrendChart = UI.charts['chart-specialization-devices-0-0'];
              const deviceTrend = deviceTrendChart?.data.datasets;
              const deviceTrendTitles = [...deviceHistory.querySelectorAll('[data-device-history-chart] h3')].map(title => title.firstChild.textContent.trim());
              const labels = deviceTrendChart?.config.options.plugins.datalabels;
              const primaryTrend = UI.charts['chart-specialization-primary']?.data.datasets;
              const primarySummary = document.querySelector('#deptBody [data-specialization-primary-summary]');
              const primaryTable = primarySummary?.querySelector('table');
              const primaryPie = primarySummary?.querySelector('[data-specialization-primary-sources]');
              if (primaryTable?.querySelector('tfoot td').textContent !== '1' || !primaryPie?.querySelector('svg')
                || primaryTable.getBoundingClientRect().right >= primaryPie.getBoundingClientRect().left
                || primarySummary.closest('[data-specialization-primary]').querySelector('[data-list-key="values-specialization-primary"]')) throw Error('Invalid primary patients summary layout');
              if (deviceTrendTitles.join('|') !== 'ЭхоКГ|Велоэргометрия'
                || deviceTrend?.length !== 1 || deviceTrend[0].data[1] !== 13000 || deviceTrend[0].pointNotes[1] !== '13 шт.'
                || labels?.formatter(13000, { dataset: deviceTrend[0], dataIndex: 1 }).join('|') !== fmtMoney(13000) + '|13 шт.'
                || primaryTrend?.length !== 1 || primaryTrend[0].label !== 'Первичные пациенты'
                || primaryTrend[0].data.join('|') !== '2|1') throw Error('Invalid device or primary patient trends');
              deviceHistory.open = false;
              const specializationFocusTable = document.getElementById('tblSpecializationFocus');
              const specializationFocusNames = specializationFocusTable
                ? [...specializationFocusTable.querySelectorAll('tr')].slice(1, -1).map(row => row.cells[0]?.textContent.trim())
                : [];
              const specializationFocusTotal = specializationFocusTable?.querySelector('.specialization-focus-total');
              const specializationGrouping = document.querySelector('#deptBody .specialization-1c-grouping');
              const specializationFirstDoctorGroup = specializationGrouping?.querySelector('.specialization-1c-doctor');
              const specializationFocusBlockValid = Boolean(specializationFocusTable && specializationFocusTotal && specializationGrouping && specializationFirstDoctorGroup)
                && specializationFocusNames.some(name => name.includes('Фокус А'))
                && specializationFocusNames.some(name => name.includes('Фокус Б'))
                && specializationFocusTotal.textContent.includes('Итого по фокусам')
                && specializationFocusTotal.textContent.includes('2')
                && specializationFirstDoctorGroup.open
                && specializationGrouping.textContent.includes('Клиника')
                && specializationGrouping.textContent.includes('Фокусные услуги');
              const specializationDoctorSummary = document.querySelector('#deptBody .specialization-doctor-summary-table');
              const specializationFocusMatrixDetails = {
                table: Boolean(specializationFocusTable),
                total: Boolean(specializationFocusTotal),
                summary: Boolean(specializationDoctorSummary),
                headerCount: specializationFocusTable?.querySelectorAll('tr:first-child th').length || 0,
                doctorRows: specializationFocusNames.length,
                metrics: specializationFocusTable?.querySelectorAll('.specialization-doctor-focus-metric').length || 0,
                totalCells: specializationFocusTotal?.cells.length || 0,
                summaryRows: specializationDoctorSummary?.querySelectorAll('tr').length || 0,
                legacyGrouping: Boolean(specializationGrouping),
              };
              const specializationFocusMatrixValid = Boolean(specializationFocusTable && specializationFocusTotal && specializationDoctorSummary)
                && specializationFocusTable.querySelectorAll('tr:first-child th').length === 4
                && specializationFocusNames.length >= 1
                && specializationFocusTable.querySelectorAll('.specialization-doctor-focus-metric').length >= 1
                && specializationFocusTotal.cells.length === 4
                && specializationDoctorSummary.querySelectorAll('tr').length === specializationFocusNames.length + 1
                && !specializationGrouping;
              UI.departmentMonth = '2026-02';
              UI.departmentFilter = 'Терапия';
              await switchTab('department');
              await new Promise(resolve => setTimeout(resolve, 150));
              const reportLeaderboardCount = document.querySelectorAll('#departmentBody .doctor-score-leader').length;
              const smokeCommentContext = { scopeType: 'department', scopeId: 'Терапия', periodKey: '2026-02', pageType: 'department' };
              const smokeCommentBlockKey = 'department.overview';
              await DESKTOP_API.saveComment({
                ...smokeCommentContext,
                blockKey: smokeCommentBlockKey,
                bodyText: 'Комментарий smoke-теста',
                bodyHtml: 'Комментарий smoke-теста'
              });
              await new Promise(resolve => setTimeout(resolve, 250));
              const smokeDrafts = await DESKTOP_API.listComments({
                periodKey: smokeCommentContext.periodKey,
                scopeType: smokeCommentContext.scopeType,
                scopeId: smokeCommentContext.scopeId
              });
              const commentWorkflowDraftSaved = smokeDrafts.some(comment => comment.bodyText === 'Комментарий smoke-теста');
              const leaderboardFixture = document.createElement('div');
              leaderboardFixture.innerHTML = doctorScoreLeaderboardHtml([
                { id: 'd1', r: { scores: { total: 82, rankEligible: true } } },
                { id: 'd1', r: { scores: { total: 55, rankEligible: true } } },
                { id: 'd1', r: { scores: { total: 20, rankEligible: true } } }
              ], '2026-02', 'Проверка цветов');
              const leaderboardColorStates = [...leaderboardFixture.querySelectorAll('.doctor-score-leader')]
                .map(element => element.dataset.scoreState).sort();
              const reportLeaderboardsValid = departmentAllLeaderboardCount === 3
                && departmentFilteredLeaderboardCount === 2
                && specializationLeaderboardCount === 2
                && reportLeaderboardCount === 1
                && leaderboardColorStates.join(',') === 'bad,good,warn';
              DB.months['2026-02'].naznach.d3 = { '1': { items: [
                { n: 'Смежная услуга', a: 5, d: 2, sq: 0, ss: 5000 }
              ] } };
              clearMetricsCache();
              UI.docId = 'd1';
              UI.docMonth = '2026-02';
              UI.kbWin = 36;
              await switchTab('doctor');
              if (!UI.reportTiming?.worker) throw Error('Report calculations did not use background preparation');
              const reportWorkerTiming = { ...UI.reportTiming };
              const coldReportTiming = { ...UI.reportTiming };
              if (!document.getElementById('reportPreparationStatus').classList.contains('hidden')) {
                throw Error('Opening one doctor started the yearly report preparation');
              }
              await smokeRenderPreparedReport('doctor', renderDoctorNow);
              const warmReportTiming = { ...UI.reportTiming };
              await switchTab('data');
              document.getElementById('btnPrepareReports').click();
              if (!manualReportPreparation) throw Error('The prepare reports button did not start');
              while (manualReportPreparation) await new Promise(resolve => setTimeout(resolve, 20));
              if (reportPreparationResult !== 'Готовые отчёты сохранены') throw Error(reportPreparationResult);
              await switchTab('doctor');
              const restoredReportTiming = { ...UI.reportTiming };
              const persistedReportPreparationValid = warmReportTiming.backgroundMs === 0
                && restoredReportTiming.persisted && restoredReportTiming.worker
                && [...preparedDesktopReports.values()].some(report => report.metrics.size > 0);
              if (!persistedReportPreparationValid) throw Error('A profile did not load from the saved calculations');
              const chartsInitiallyPending = pendingReportCharts.size;
              await new Promise(resolve => setTimeout(resolve, 300));
              const fixedThreeYearBase = document.querySelector('#doctorKbWin') && UI.kbWin === 36;
              const clientBaseCards = [...document.querySelectorAll('#blkV4 .kb-summary-card')];
              const clientBaseCard = group => clientBaseCards.find(card => card.dataset.clientBaseGroup === group);
              const activeBaseCard = clientBaseCard('active');
              const lostBaseCard = clientBaseCard('lost');
              const totalBaseCard = clientBaseCard('total');
              const clientBaseDynamicsValid = clientBaseCards.length === 5
                && specializationBaseShares.join('|') === clientBaseCards.slice(1).map(card => card.querySelector('.kb-summary-value').textContent).join('|')
                && specializationBaseCounts.join('|') === clientBaseCards.slice(1).map(card => card.querySelector('.kb-summary-value-line .kb-summary-meta').textContent).join('|')
                && specializationAverages.length === 4
                && specializationAverages.map(item => item.querySelector('strong').textContent).join('|') === specializationBaseShares.join('|')
                && specializationAverages.every(item => item.querySelector('small')?.textContent === '1 из 2 врачей')
                && clientBaseCards.every(card => card.querySelectorAll('.kb-summary-trends > div').length === 2)
                && totalBaseCard?.querySelector('.kb-summary-share')?.textContent.trim() === '100%'
                && activeBaseCard?.classList.contains('key-indicator')
                && lostBaseCard?.classList.contains('key-indicator')
                && activeBaseCard?.querySelector('.kb-summary-trends .kb-trend.good')?.textContent.includes('▲')
                && lostBaseCard?.querySelector('.kb-summary-trends .kb-trend.good')?.textContent.includes('▼');
              const primaryPatients = doctorPrimaryPatients('d1', '2026-02');
              const primaryPatientsValid = primaryPatients.current.count === 1 && primaryPatients.current.share === 1 / 3 * 100
                && primaryPatients.patients.length === 3 && primaryPatients.buckets.every(bucket => bucket.count === 1)
                && document.querySelectorAll('#tblPrimaryMonth tbody tr').length === 1
                && document.querySelectorAll('#tblPrimaryYear tbody tr').length === 3
                && document.getElementById('tblPrimaryYear').textContent.includes('Приём кардиолога')
                && document.querySelectorAll('#blkV4 .kb-share-movement').length === 4
                && document.querySelectorAll('#blkV5 [data-primary-source-composition] svg').length === 2;
              flushReportCharts();
              const clientBasePie = document.querySelector('#blkV4 [data-client-base-composition]');
              const activeShares = document.querySelector('#blkV4 [data-client-base-share-table] tr[data-client-base-group="active"]');
              const baseStack = UI.charts.chSegments;
              const clientShareChartValid = !clientBasePie
                && document.querySelectorAll('#blkV4 [data-client-base-share-table] tbody tr').length === 4
                && document.querySelector('#blkV4 [data-client-base-definitions]')
                && activeShares?.cells[1].classList.contains('period-worst') && activeShares?.cells[2].classList.contains('period-best')
                && [...document.querySelectorAll('#blkV4 [data-report-help]')].every(help => !help.open)
                && !document.querySelector('#blkV4 [data-client-base-methodology-note], #chClientShares')
                && baseStack?.options.indexAxis === 'y' && baseStack.options.scales.x.stacked
                && baseStack.data.datasets.map(row => row.label).join('|') === 'Активные лояльные|Лояльные спящие|Новые в риске|Потерянные'
                && JSON.stringify(baseStack.data.datasets.map(row => row.data)) === '[[1,2],[1,1],[1,1],[2,1]]';
              const riskActionButton = [...document.querySelectorAll('.kb-action-controls button')].find(button => button.textContent.includes('Новые в риске'));
              if (riskActionButton) riskActionButton.click();
              await new Promise(resolve => setTimeout(resolve, 100));
              const clientActionOpened = Boolean(document.getElementById('clientSegmentPatients')?.open)
                && UI.clientSegment === 'newRisk';
              const doctorHeaderMetrics = [...document.querySelectorAll('#blkHead .kpi .lbl')].map(element => element.textContent.trim());
              const doctorHeaderMetricsValid = doctorHeaderMetrics.length === 5
                && doctorHeaderMetrics.some(label => label.includes('Пациентов за месяц'))
                && doctorHeaderMetrics.some(label => label.includes('Загрузка расписания'))
                && doctorHeaderMetrics.some(label => label.includes('Коэффициент визитов на пациента за месяц'))
                && doctorHeaderMetrics.some(label => label.includes('Коэффициент визитов на пациента за 12 мес.'))
                && doctorHeaderMetrics.some(label => label.includes('Объём активной клиентской базы'))
                && !doctorHeaderMetrics.some(label => label.includes('Количество визитов за месяц'));
              const doctorHeaderCardRects = [...document.querySelectorAll('#blkHead .kpi')].map(element => {
                const rect = element.getBoundingClientRect();
                return { width: Math.round(rect.width), top: Math.round(rect.top), left: Math.round(rect.left),
                  right: Math.round(rect.right), bottom: Math.round(rect.bottom) };
              });
              const doctorHeaderColumns = window.matchMedia('(max-width: 1100px)').matches ? 2 : 5;
              const doctorHeaderViewport = { width: window.innerWidth, height: window.innerHeight };
              const doctorHeaderLayoutValid = doctorHeaderCardRects.length === 5
                && doctorHeaderCardRects.every((rect, index, rects) => {
                  const rowStart = index - index % doctorHeaderColumns;
                  const previousRow = rects.slice(Math.max(0, rowStart - doctorHeaderColumns), rowStart);
                  return rect.width >= 150 && rect.left >= 0 && rect.right <= window.innerWidth
                    && Math.abs(rect.top - rects[rowStart].top) <= 2
                    && Math.abs(rect.left - rects[index % doctorHeaderColumns].left) <= 2
                    && (index === rowStart || rect.left > rects[index - 1].right)
                    && (!previousRow.length || rect.top > Math.max(...previousRow.map(item => item.bottom)));
                });
              const doctorGoalCards = [...document.querySelectorAll('#doctorGoalsSummary .doctor-goal-item')].map(element => ({
                key: element.dataset.goalKey,
                vector: element.dataset.goalVector,
                vectorLabel: element.closest('.doctor-goals-vector-column')?.querySelector('.doctor-goals-vector-head b')?.textContent.trim() || '',
                target: element.querySelector('.doctor-goal-target')?.textContent.trim() || '',
                fact: element.querySelector('.doctor-goal-fact')?.textContent.trim() || '',
                state: ['goal-good', 'goal-warn', 'goal-bad', 'goal-na'].find(name => element.classList.contains(name)) || ''
              }));
              const doctorGoalsSummaryValid = doctorGoalCards.length > 0
                && doctorGoalCards.every(goal => /^v[1-6]$/.test(goal.vector)
                  && /^В[1-6]\\*?$/.test(goal.vectorLabel)
                  && goal.target.startsWith('Цель:')
                  && goal.fact.startsWith('Факт:')
                  && Boolean(goal.state))
                && doctorGoalCards.some(goal => goal.fact !== 'Факт: нет данных')
                && doctorGoalCards.some(goal => goal.state === 'goal-good')
                && doctorGoalCards.some(goal => goal.state === 'goal-bad');
              const appointmentConversionBlock = document.querySelector('#blkV3 [data-list-key="appointmentConversionBlock"]');
              const appointmentConversionInitiallyCollapsed = Boolean(appointmentConversionBlock) && !appointmentConversionBlock.open;
              if (appointmentConversionBlock) appointmentConversionBlock.open = true;
              await new Promise(resolve => setTimeout(resolve, 0));
              const appointmentDetails = document.querySelector('#blkV3 [data-list-key="appointmentDetails"]');
              const appointmentDetailsInitiallyCollapsed = Boolean(appointmentDetails) && !appointmentDetails.open;
              if (appointmentDetails) appointmentDetails.open = true;
              await new Promise(resolve => setTimeout(resolve, 0));
              const appointmentRootGroup = document.querySelector('#tblNaz .source-group-depth-0[data-g]');
              const appointmentDescendants = appointmentRootGroup
                ? [...document.querySelectorAll('#tblNaz [data-group-ancestors~="' + appointmentRootGroup.dataset.g + '"]')]
                : [];
              if (appointmentRootGroup) appointmentRootGroup.click();
              await new Promise(resolve => setTimeout(resolve, 0));
              const appointmentExpandedShowsChild = appointmentDescendants.some(row => row.style.display !== 'none');
              if (appointmentRootGroup) appointmentRootGroup.click();
              await new Promise(resolve => setTimeout(resolve, 0));
              if (appointmentDetails) appointmentDetails.open = false;
              if (appointmentConversionBlock) appointmentConversionBlock.open = false;
              await new Promise(resolve => setTimeout(resolve, 0));
              const appointmentConversionCollapsed = Boolean(appointmentConversionBlock)
                && !appointmentConversionBlock.open;
              const primaryAppointmentCollapseChecks = {
                initiallyCollapsed: appointmentConversionInitiallyCollapsed,
                compactSummary: Boolean(appointmentConversionBlock?.querySelector('summary')?.textContent.includes('Конверсия назначений')),
                compactValue: Boolean(appointmentConversionBlock?.querySelector('.appointment-conversion-summary-value')?.textContent.includes('75%')),
                bodyHidden: appointmentConversionCollapsed,
                detailsInitiallyCollapsed: appointmentDetailsInitiallyCollapsed,
                detailsSummary: Boolean(appointmentDetails?.querySelector('summary')?.textContent.includes('Детализация по услугам и группам 1С')),
                hasDescendants: appointmentDescendants.length > 0,
                expandedShowsChild: appointmentExpandedShowsChild,
                collapsedHidesDescendants: appointmentDescendants.every(row => row.style.display === 'none')
              };
              const primaryAppointmentCollapseValid = Object.values(primaryAppointmentCollapseChecks).every(Boolean);
              UI.docId = 'd3';
              await renderDoctor();
              await new Promise(resolve => setTimeout(resolve, 0));
              const anotherDoctorAppointmentBlock = document.querySelector('#blkV3 [data-list-key="appointmentConversionBlock"]');
              const anotherDoctorAppointmentCollapseValid = Boolean(anotherDoctorAppointmentBlock)
                && !anotherDoctorAppointmentBlock.open
                && anotherDoctorAppointmentBlock.querySelector('summary')?.textContent.includes('Конверсия назначений')
                && anotherDoctorAppointmentBlock.querySelector('.appointment-conversion-summary-value')?.textContent.includes('40%');
              UI.docId = 'd1';
              await renderDoctor();
              await new Promise(resolve => setTimeout(resolve, 0));
              const appointmentTablesCollapseValid = primaryAppointmentCollapseValid && anotherDoctorAppointmentCollapseValid;
              const appointmentCollapseDetails = {
                primaryAppointmentCollapseValid,
                primaryAppointmentCollapseChecks,
                anotherDoctorAppointmentCollapseValid,
                anotherDoctorSummary: anotherDoctorAppointmentBlock?.querySelector('summary')?.textContent.trim() || ''
              };
              const dynamicsCard = document.getElementById('blkDyn');
              const dynamicsTable = document.getElementById('blkDyn_tbl');
              const dynamicsOutcome = document.querySelector('#blkDynOutcome .dynamic-report-outcome');
              const dynamicsEditor = document.getElementById('blkDyn_narrative');
              const doctorReferralAverageDynamicsRow = dynamicsTable
                ? [...dynamicsTable.querySelectorAll('tr')].find(row => row.cells[0]?.textContent.trim() === 'Средний чек пациента с перенаправлениями')
                : null;
              const doctorReferralAverageDynamicsResult = computeMetrics('d1', '2026-02');
              const doctorReferralAverageDynamicsData = computeDoctorDynamics('d1', '2026-02');
              const doctorReferralAverageDynamicsDetails = {
                sourceWindow: Boolean(DB.months['2026-02']?.kb?.d1?.['1']),
                patients: doctorReferralAverageDynamicsResult?.traffic?.patients,
                revenueWithRef: doctorReferralAverageDynamicsResult?.econ?.revenueWithRef,
                avgClientRef: doctorReferralAverageDynamicsResult?.econ?.avgClientRef,
                rowNames: doctorReferralAverageDynamicsData?.rows?.map(row => row.name) || []
              };
              const doctorReferralAverageDynamicsValid = Boolean(doctorReferralAverageDynamicsRow)
                && doctorReferralAverageDynamicsRow.cells.length === dynamicsTable.rows[0].cells.length
                && [...doctorReferralAverageDynamicsRow.cells].slice(2).some(cell => cell.textContent.includes('₽'));
              const doctorSemanticSections = [...document.querySelectorAll('#doctorBody > .doctor-semantic-section')];
              const doctorSemanticTitles = doctorSemanticSections.map(section => section.querySelector('.doctor-semantic-heading b')?.textContent.trim() || '');
              const secondSemanticSection = doctorSemanticSections[1];
              if (secondSemanticSection) secondSemanticSection.open = false;
              await new Promise(resolve => setTimeout(resolve, 0));
              const semanticCollapseRemembered = Boolean(secondSemanticSection)
                && secondSemanticSection.open === false
                && UI.openLists.doctorSemantic2 === false;
              if (secondSemanticSection) secondSemanticSection.open = true;
              await new Promise(resolve => setTimeout(resolve, 0));
              const doctorSemanticSectionsValid = doctorSemanticSections.length === 4
                && doctorSemanticTitles.join('|') === 'Итоговый рейтинговый балл|Расшифровка векторов|Годовая динамика показателей|Выводы и фокусы развития'
                && Boolean(doctorSemanticSections[0]?.querySelector('#blkHead'))
                && Boolean(doctorSemanticSections[1]?.querySelector('#doctorGoalsSummary'))
                && Boolean(doctorSemanticSections[1]?.querySelector('#blkV1'))
                && Boolean(doctorSemanticSections[1]?.querySelector('#blkV6'))
                && Boolean(doctorSemanticSections[2]?.querySelector('#blkStack'))
                && Boolean(doctorSemanticSections[2]?.querySelector('#blkDyn'))
                && !doctorSemanticSections[2]?.querySelector('.dynamic-report-outcome')
                && Boolean(doctorSemanticSections[3]?.querySelector('#blkDynOutcome .dynamic-report-outcome'))
                && semanticCollapseRemembered;
              if (dynamicsEditor) {
                dynamicsEditor.innerHTML = '<strong>Ключевой вывод</strong><br><span style="color:#dc2626">Зона риска</span><br>' + Array.from({ length: 18 }, (_, index) => 'Строка подробного комментария ' + (index + 1)).join('<br>');
                saveDynamicNarrative('blkDyn');
              }
              const savedNarrative = DB.dynamicNotes && DB.dynamicNotes['doctor|2026-02|d1'];
              const reportWithNarrative = document.getElementById('doctorBody').innerHTML;
              const dynamicConclusionDetails = {
                finalSection: doctorSemanticSections.at(-1)?.id === 'doctorSemanticSection4',
                outcomeAfterDetails: Boolean(dynamicsTable && dynamicsOutcome
                  && (dynamicsTable.compareDocumentPosition(dynamicsOutcome) & Node.DOCUMENT_POSITION_FOLLOWING)),
                editorFullyVisible: Boolean(dynamicsEditor) && dynamicsEditor.scrollHeight <= dynamicsEditor.clientHeight + 2,
                savedRich: Boolean(savedNarrative && savedNarrative.format === 'rich-v1'
                  && savedNarrative.html.includes('<strong>Ключевой вывод</strong>')
                  && savedNarrative.html.includes('color:#dc2626')),
                reportIncludesSaved: reportWithNarrative.includes('<strong>Ключевой вывод</strong>')
                  && reportWithNarrative.includes('Ключевой итог отчёта')
              };
              const dynamicConclusionValid = Object.values(dynamicConclusionDetails).every(Boolean);
              flushReportCharts();
              const mirrorChart = UI.charts.chStack;
              const mirrorGap = mirrorChart ? Number(mirrorChart.options.plugins.mirrorRevenue.gap) : 0;
              const mirrorOwnDatasets = mirrorChart ? mirrorChart.data.datasets.filter(dataset => dataset.mirrorSide === 'own') : [];
              const mirrorRefDataset = mirrorChart ? mirrorChart.data.datasets.find(dataset => dataset.mirrorSide === 'ref') : null;
              const mirrorRevenueDetails = {
                ownDatasets: mirrorOwnDatasets.length,
                refDataset: Boolean(mirrorRefDataset),
                gap: mirrorGap,
                gapPixels: mirrorChart ? Math.round(Math.abs(mirrorChart.scales.x.getPixelForValue(mirrorGap) - mirrorChart.scales.x.getPixelForValue(-mirrorGap))) : 0,
                ownRangesValid: mirrorOwnDatasets.length > 0 && mirrorOwnDatasets.every(dataset => dataset.data.every((range, index) => Array.isArray(range)
                  && range.length === 2
                  && range[1] <= -mirrorGap + 0.01
                  && Math.abs((range[1] - range[0]) - (dataset.mirrorValues[index] || 0)) < 0.01)),
                refRangesValid: Boolean(mirrorRefDataset) && mirrorRefDataset.data.every((range, index) => Array.isArray(range)
                  && range.length === 2
                  && Math.abs(range[0] - mirrorGap) < 0.01
                  && Math.abs((range[1] - range[0]) - (mirrorRefDataset.mirrorValues[index] || 0)) < 0.01)
              };
              const mirrorRevenueChartValid = mirrorRevenueDetails.ownRangesValid
                && mirrorRevenueDetails.refRangesValid
                && mirrorRevenueDetails.gapPixels >= 20;
              const focusResult = computeMetrics('d1', '2026-02');
              const interdisciplinaryFocusDetails = {
                block: document.querySelector('#blkV3 [data-v3-section="focus"] summary strong')?.textContent === '1 из 2',
                charts: Boolean(UI.charts.chNazFocusAssigned && UI.charts.chNazFocusResult),
                used: focusResult.cross.naz[1].focus ? focusResult.cross.naz[1].focus.used : null,
                park: focusResult.cross.naz[1].focus ? focusResult.cross.naz[1].focus.park : null,
                score: focusResult.scores.vec.v3
              };
              const interdisciplinaryFocus = interdisciplinaryFocusDetails.block
                && interdisciplinaryFocusDetails.charts
                && interdisciplinaryFocusDetails.used === 1
                && interdisciplinaryFocusDetails.park === 2
                && interdisciplinaryFocusDetails.score === 100;
              const viewerSnapshotStarted = performance.now();
              const viewerDoctorHtml = await composeViewerDashboardHtml(
                { tab: 'doctor', doctorId: 'd1', departmentName: 'Косметология', specializationName: 'Косметология' },
                '2026-02',
                { scopeType: 'doctor', scopeId: 'd1', periodKey: '2026-02', pageType: 'doctor' },
                []
              );
              const viewerSnapshotMs = Math.round(performance.now() - viewerSnapshotStarted);
              const viewerDoctorRoot = document.createElement('div');
              viewerDoctorRoot.innerHTML = viewerDoctorHtml;
              const goldenModel = await createImmutableReportModel(['2026-02'], [{
                doctorId: 'd1', periodKey: '2026-02', pageType: 'doctor', scopeId: 'd1',
                title: 'Синтетический врач · февраль', html: viewerDoctorHtml
              }]);
              const goldenViewerRoot = document.createElement('div');
              goldenViewerRoot.innerHTML = goldenModel.pages[0].html;
              const goldenAdmin = computeMetrics('d1', '2026-02');
              const goldenMobile = buildMobilePublication('d1').periods.find(period => period.id === '2026-02');
              const goldenNumbers = Object.fromEntries(goldenMobile.numbers.metrics.map(metric => [metric.id, metric.value]));
              const goldenDetails = {
                admin: { patients: goldenAdmin.traffic.patients, visits: goldenAdmin.traffic.visits, sales: goldenAdmin.econ.sales },
                adminPatientText: document.querySelector('#blkHead .kpi .val')?.textContent.trim(),
                viewerPatientText: goldenViewerRoot.querySelector('.kpi .val')?.textContent.trim(),
                pwaPatientText: goldenMobile.headlineMetrics[0].value,
                mobilePatients: goldenNumbers['traffic.patients'],
                mobileVisits: goldenNumbers['traffic.visits'],
                mobileSales: goldenNumbers['economy.sales'],
              };
              const crossClientGoldenValid = goldenDetails.admin.patients === 3
                && goldenDetails.admin.visits === 4 && goldenDetails.admin.sales === 136000
                && goldenDetails.adminPatientText === '3' && goldenDetails.viewerPatientText === '3'
                && goldenDetails.pwaPatientText === '3' && goldenDetails.mobilePatients === 3
                && goldenDetails.mobileVisits === 4 && goldenDetails.mobileSales === 136000;
              const viewerChartImages = [...viewerDoctorRoot.querySelectorAll('img[data-pdf-chart]')];
              await Promise.all(viewerChartImages.map(image => image.decode()));
              const viewerChartsValid = viewerChartImages.length > 0
                && viewerChartImages.every(image => image.src.startsWith('data:image/webp;base64,')
                  && image.naturalWidth > 0 && image.naturalHeight > 0);
              const viewerPatientRegisters = [...viewerDoctorRoot.querySelectorAll('[data-viewer-patient-register]')];
              const viewerPatientRows = [...viewerDoctorRoot.querySelectorAll('[data-viewer-patient-row]')];
              const viewerKbButtons = [...viewerDoctorRoot.querySelectorAll('[data-viewer-kb-window]')];
              const adminAppointmentTable = document.querySelector('#blkV3 #tblNaz');
              const viewerV3 = [...viewerDoctorRoot.querySelectorAll('[data-vector-key="v3"] > [data-v3-section]')];
              const viewerAppointmentTable = viewerDoctorRoot.querySelector('[data-v3-section="conversion"] table.data');
              const adminAppointmentRows = [...(adminAppointmentTable?.querySelectorAll('tr') || [])];
              const viewerAppointmentRows = [...(viewerAppointmentTable?.querySelectorAll('tr') || [])];
              const adminAppointmentParity = Boolean(adminAppointmentTable && viewerAppointmentTable)
                && adminAppointmentRows.length === viewerAppointmentRows.length
                && adminAppointmentRows.every((row, index) => row.textContent.trim() === viewerAppointmentRows[index].textContent.trim())
                && viewerDoctorRoot.querySelectorAll('[data-vector-key="v3"] .source-group-head[data-g]').length > 0
                && viewerDoctorRoot.querySelectorAll('[data-vector-key="v3"] img[data-pdf-chart]').length >= 2
                && viewerV3.map(section => section.dataset.v3Section).join('|') === 'focus|revenue|conversion'
                && viewerV3.every(section => !section.open);
              const viewerPlatformRatings = [...viewerDoctorRoot.querySelectorAll('.rating-platform-card')];
              const viewerRatingsValid = viewerPlatformRatings.length === 4
                && viewerPlatformRatings.some(card => card.textContent.includes('ПроДокторов'))
                && viewerPlatformRatings.some(card => card.textContent.includes('СберЗдоровье'))
                && !viewerDoctorRoot.querySelector('[id^="m6_"]')
                && !viewerDoctorRoot.textContent.includes('РЕДАКТИРОВАНИЕ ДАННЫХ РЕПУТАЦИИ');
              const reviewCountsValid = computeMetrics('d1', '2026-02').rep.totalReviews === 42
                && viewerPlatformRatings[2]?.textContent.includes('0 шт.')
                && viewerDoctorRoot.querySelector('[data-vector-key="v6"]').textContent.includes('42 шт.');
              const vectorHistoryKeys = ['v1', 'v2', 'v3', 'v4', 'v5', 'v6'];
              const separateVectorChartsValid = vectorHistoryKeys.every(key => {
                const canvas = document.getElementById('chScore_' + key);
                const graph = UI.charts['chScore_' + key];
                return canvas?.closest('.vector-card')?.id === 'blkV' + key[1]
                  && graph?.data.datasets.length === 1 && graph.data.datasets[0].scoreMode === key
                  && graph.data.datasets[0].spanGaps === false
                  && viewerDoctorRoot.querySelector('[data-vector-score-history="' + key + '"] img[data-pdf-chart]');
              }) && UI.charts.chScores?.data.datasets.length === 1 && UI.charts.chScores.data.datasets[0].scoreMode === 'total';
              const viewerPatientRegisterDetails = {
                registers: viewerPatientRegisters.length,
                rows: viewerPatientRows.length,
                lostPatient: viewerPatientRows.some(row => row.textContent.includes('Потерянный Пациент') && row.textContent.includes('3')),
                collapsibleAndSearchable: viewerPatientRegisters.every(register => register.tagName === 'DETAILS' && !register.open
                  && register.querySelector('[data-viewer-patient-search]')
                  && register.querySelector('[data-viewer-patient-segment]')),
                kbWindows: viewerKbButtons.map(button => button.dataset.viewerKbWindow),
                adminAppointmentParity,
                clientBaseMethodology: viewerDoctorRoot.querySelector('[data-vector-key="v4"][data-client-base-methodology="report-partition-v1"]') !== null,
                clientBasePartitionChart: !!viewerDoctorRoot.querySelector('[data-client-base-partition-history] img'),
                clientBaseGroups: [...viewerDoctorRoot.querySelectorAll('[data-vector-key="v4"] [data-client-base-group]')]
                  .map(card => card.dataset.clientBaseGroup),
                originalInterdisciplinaryBlock: viewerDoctorRoot.querySelectorAll('[data-vector-key="v3"]').length,
                sourcePeriod: viewerDoctorRoot.textContent.includes('Источник данных:'),
                legacyTableRemoved: !viewerDoctorRoot.querySelector('#tblClientSegment')
              };
              const viewerPatientRegisterValid = viewerPatientRegisterDetails.registers === 1
                && viewerPatientRegisterDetails.rows > 0
                && viewerPatientRegisterDetails.lostPatient
                && viewerPatientRegisterDetails.collapsibleAndSearchable
                && viewerPatientRegisterDetails.kbWindows.length === 0
                && viewerPatientRegisterDetails.clientBaseMethodology
                && viewerPatientRegisterDetails.clientBasePartitionChart
                && ['total', 'active', 'loyalSleep', 'newRisk', 'lost'].every(group => viewerPatientRegisterDetails.clientBaseGroups.includes(group))
                && viewerPatientRegisterDetails.adminAppointmentParity
                && viewerPatientRegisterDetails.sourcePeriod
                && viewerPatientRegisterDetails.legacyTableRemoved;
              const viewerPrimaryPatientsValid = viewerDoctorRoot.querySelectorAll('[data-primary-patient-register] .primary-patients-details:last-child tbody tr').length === 3
                && viewerDoctorRoot.querySelectorAll('[data-primary-patient-register]').length === 1;
              UI.setDoctor = 'd1';
              await switchTab('settings');
              enableDoctorMetricSettings();
              document.getElementById('dm_bm_revenue').value = '150000';
              saveDoctorMetricSettings();
              document.getElementById('doctorMetricSettingsCard').scrollIntoView({ block: 'start' });
              await new Promise(resolve => setTimeout(resolve, 200));
              const doctorMetricSettings = profileForDoctor('d1').scoring.benchmarks.revenue === 150000 && !document.getElementById('dm_bm_revenue').disabled;
              const updateButton = document.getElementById('btnCheckUpdates');
              const updateMessage = document.getElementById('updateStatus');
              const originalUpdateStatus = DESKTOP_STATE.update;
              renderUpdateStatus({ configured: true, state: 'idle', message: 'Обновления ещё не проверялись' });
              const updateRect = updateButton.getBoundingClientRect();
              const updateInHeader = Boolean(updateButton.closest('.app-header') && updateMessage.closest('.app-header'))
                && document.querySelectorAll('#btnCheckUpdates').length === 1
                && getComputedStyle(updateButton).display !== 'none'
                && updateRect.top >= 0 && updateRect.right <= window.innerWidth
                && updateMessage.classList.contains('hidden');
              renderUpdateStatus({ configured: true, state: 'checking', message: 'Проверяю обновления…' });
              const updateCheckingVisible = updateButton.disabled && !updateMessage.classList.contains('hidden')
                && updateMessage.textContent === 'Проверяю обновления…';
              renderUpdateStatus({ configured: true, state: 'downloading', message: 'Загружено 42%' });
              const updateProgressVisible = updateButton.disabled && updateMessage.textContent === 'Загружено 42%';
              renderUpdateStatus({ configured: true, state: 'downloaded', message: 'Версия 3.0.0 готова к установке' });
              const headerUpdateControlsValid = updateInHeader && updateCheckingVisible && updateProgressVisible
                && !updateButton.disabled && updateButton.textContent === 'Установить загруженное'
                && document.getElementById('btnInstallUpdate').closest('#databaseToolsDetails') !== null;
              renderUpdateStatus(originalUpdateStatus);
              const exportCard = document.getElementById('settingsExportCard');
              const exportBody = exportCard.querySelector('.settings-export-body');
              const exportCopyBottom = exportBody.querySelector('p').getBoundingClientRect().bottom;
              const exportControlsTop = exportBody.querySelector('.toolbar').getBoundingClientRect().top;
              const exportSpacingValid = exportControlsTop - exportCopyBottom >= 16;
              exportCard.querySelector('summary').click();
              document.querySelector('[data-page-block="settings.staff"] > summary').click();
              renderSettings();
              const settingsCollapseRemembered = !document.getElementById('settingsExportCard').open
                && !document.querySelector('[data-page-block="settings.staff"]').open;
              await switchTab('data');
              document.getElementById('jsonDatabaseCard').querySelector('summary').click();
              renderData();
              const dataCollapseRemembered = !document.getElementById('jsonDatabaseCard').open
                && !document.getElementById('workspacePathsDetails').open
                && !document.getElementById('databaseToolsDetails').open;
              const uniformPageBlocks = [...document.querySelectorAll('#page-data .card, #page-settings .card')]
                .every(card => card.tagName === 'DETAILS' && card.dataset.pageBlock
                  && card.querySelector(':scope > .page-block-summary') && card.querySelector(':scope > .page-block-body'));
              await switchTab('settings');
              const pageBlockCollapseValid = settingsCollapseRemembered && dataCollapseRemembered && uniformPageBlocks
                && !document.querySelector('[data-page-block="settings.staff"]').open
                && getComputedStyle(document.getElementById('settingsExportCard').querySelector('.page-block-body')).display === 'none';
              openDoctorGoalSettings('d1');
              const doctorGoalBlockOpens = document.getElementById('doctorMetricSettingsCard').open;
              setPageBlockOpen('settings.export', true); setPageBlockOpen('settings.staff', true); setPageBlockOpen('data.json', true);
              await DESKTOP_API.saveComment({
                scopeType: 'doctor', scopeId: 'd1', periodKey: '2026-02', blockKey: 'doctor.appointments',
                bodyText: 'Комментарий врачу по назначениям', bodyHtml: 'Комментарий врачу по назначениям'
              });
              await switchTab('leadership');
              const leadershipPeriod = document.getElementById('leadershipPeriod');
              const leadershipScope = document.getElementById('leadershipScope');
              const leadershipSubject = document.getElementById('leadershipSubject');
              leadershipPeriod.value = '2026-02';
              leadershipScope.value = 'doctor';
              await renderLeadership();
              leadershipSubject.value = 'd1';
              await renderLeadership();
              const leadershipForms = document.querySelectorAll('#leadershipBody form');
              const leadershipForm = leadershipForms[0];
              const sourceField = leadershipForm?.querySelector('[data-leadership-source]');
              const supplementField = leadershipForm?.querySelector('[data-leadership-comment]');
              const leadershipImported = Boolean(sourceField?.value.includes('Строка подробного комментария 18'))
                && leadershipForms[1]?.querySelector('[data-leadership-source]').value === 'Комментарий врачу по назначениям';
              const leadershipFieldsAligned = Boolean(sourceField && supplementField)
                && sourceField.getBoundingClientRect().right < supplementField.getBoundingClientRect().left;
              if (leadershipImported) {
                sourceField.value = 'Копия комментария врача для руководства';
                supplementField.value = 'Дополнение к выводу главврачу';
                supplementField.dispatchEvent(new Event('input', { bubbles: true }));
                leadershipForm.requestSubmit();
                await leadershipSaveQueue;
              }
              leadershipScope.value = 'department';
              await renderLeadership();
              leadershipSubject.value = resolvedDepartmentName('d1');
              await renderLeadership();
              const leadershipCard = [...document.querySelectorAll('#leadershipBody .leadership-doctor')]
                .find(card => card.querySelector('h4')?.textContent === doctorName('d1'));
              const selectedDepartment = leadershipConclusionSelections('2026-02')
                .find(item => item.scopeType === 'department' && item.scopeId === resolvedDepartmentName('d1'));
              const leadershipCommentsValid = leadershipImported && leadershipFieldsAligned
                && document.querySelectorAll('#leadershipBody .leadership-doctor').length === selectedDepartment.doctorIds.length
                && leadershipCard?.querySelector('[data-leadership-source]').value === 'Копия комментария врача для руководства'
                && leadershipCard?.querySelector('[data-leadership-comment]').value === 'Дополнение к выводу главврачу'
                && DB.dynamicNotes['doctor|2026-02|d1'].html.includes('Строка подробного комментария 18');
              await switchTab('doctor');
              await new Promise(resolve => setTimeout(resolve, 200));
              return {
                title: document.title,
                dataPage: Boolean(document.getElementById('page-data')),
                pageBlockCollapseValid,
                exportSpacingValid,
                doctorGoalBlockOpens,
                headerUpdateControlsValid,
                optionalLibrariesDeferred,
                departmentPage,
                persistedReportPreparationValid,
                reportPreparationTiming: { cold: coldReportTiming, warm: warmReportTiming, restored: restoredReportTiming },
                departmentCharts,
                departmentTotalValid,
                departmentYearHeadersValid,
                reportLeaderboardsValid,
                specializationSummaryValid,
                specializationPrimaryReturnHeaderValid,
                primaryReturnValuesValid,
                primaryPatientsValid,
                clientShareChartValid,
                reputationReportsValid,
                reviewCountsValid,
                separateVectorChartsValid,
                specializationFocusBlockValid: specializationFocusMatrixValid,
                specializationFocusMatrixDetails,
                comparisonHeaders,
                comparisonHeaderWidths,
                heatmapLayoutValid,
                heatmapFocusWidths,
                heatmapCellWidths,
                reportLeaderboardDetails: {
                  departmentAllLeaderboardCount,
                  departmentFilteredLeaderboardCount,
                  specializationLeaderboardCount,
                  reportLeaderboardCount,
                  leaderboardColorStates
                },
                commentWorkflowDraftSaved,
                smokeCommentContext,
                smokeCommentBlockKey,
                doctorHeaderMetrics,
                reportWorkerTiming,
                chartsInitiallyPending,
                doctorHeaderMetricsValid,
                doctorHeaderCardRects,
                doctorHeaderColumns,
                doctorHeaderViewport,
                doctorHeaderLayoutValid,
                clientBaseDynamicsValid,
                clientBaseButtonsValid: Boolean(riskActionButton) && fixedThreeYearBase && clientActionOpened,
                doctorGoalsSummaryValid,
                doctorGoalCards,
                appointmentTablesCollapseValid,
                appointmentCollapseDetails,
                doctorSemanticSectionsValid,
                doctorSemanticTitles,
                doctorReferralAverageDynamicsValid,
                doctorReferralAverageDynamicsDetails,
                dynamicConclusionValid,
                dynamicConclusionDetails,
                leadershipCommentsValid,
                mirrorRevenueChartValid,
                mirrorRevenueDetails,
                interdisciplinaryFocus,
                interdisciplinaryFocusDetails,
                viewerPatientRegisterValid,
                viewerPrimaryPatientsValid,
                viewerPatientRegisterDetails,
                viewerChartsValid,
                viewerChartImages: viewerChartImages.length,
                viewerSnapshotMs,
                crossClientGoldenValid,
                goldenDetails,
                viewerRatingsValid,
                doctorMetricSettings,
                xlsxWorkerValid,
                importQueueControlsValid,
                xlsx: typeof XLSX !== 'undefined',
                chart: typeof Chart !== 'undefined',
                desktop: Boolean(window.desktopAPI)
              };
            })()`;
        const result = await mainWindow.webContents.executeJavaScript(smokeAction);
        smokeLog("[smoke] renderer assertions completed");
        if (!PDF_SMOKE_TEST) {
          const cloudPayload = await mainWindow.webContents.executeJavaScript("buildCloudPublicationPayload()");
          database.setViewerAdminPin("654321");
          database.viewerAccessSnapshot();
          const cloudDoctorIds = cloudPayload.doctors.map(doctor => doctor.doctorId);
          const cloudCredentials = database.viewerExportCredentials(cloudDoctorIds, { allowInactiveDoctorIds: cloudDoctorIds });
          const cloudPublication = createCloudPublication({ ...cloudPayload, version: 3, appVersion: app.getVersion(),
            accounts: cloudAccountsFromViewer(cloudPayload.doctors, database.loadSnapshot().settings, cloudCredentials) });
          const cloudReport = cloudPublication.pages.find(page => page.kind === "doctor" && page.doctorId === "d1" && page.periodKey === "2026-02")?.report;
          const cloudPatientText = String(cloudReport?.numbers.metrics.find(metric => metric.id === "traffic.patients")?.value);
          const cloudSerialized = JSON.stringify(cloudPublication);
          result.cloudPublicationValid = cloudPatientText === "3"
            && cloudPublication.pages.some(page => page.kind === "clinic")
            && cloudPublication.pages.some(page => page.kind === "department")
            && cloudPublication.pages.some(page => page.kind === "specialization")
            && !/data-viewer-patient|clientSegmentPatients/.test(cloudSerialized)
            && !/data:image|"html":/.test(cloudSerialized)
            && !/pinCode|userId/.test(cloudSerialized)
            && !cloudSerialized.includes("Комментарий smoke-теста")
            && cloudPublication.pages.every(page => !page.report.comments.length && !page.report.dynamics?.conclusionManual);
          result.cloudPinsVisible = await mainWindow.webContents.executeJavaScript(`(async () => {
            await refreshViewerPublicationAccess(); await switchTab('settings');
            const pins = [...document.querySelectorAll('[data-cloud-pin]')].map(element => element.textContent);
            return pins.length === VIEWER_ACCESS.doctors.length && pins.every(pin => /^\\d{4}$/.test(pin))
              && document.getElementById('cloudExportComments').checked === false
              && document.getElementById('cloudExportLeadership').checked === false
              && !document.getElementById('cloudAdminUserIds') && !document.querySelector('[data-cloud-user-id]')
              && document.querySelectorAll('[data-viewer-pin]').length === VIEWER_ACCESS.doctors.length;
          })()`);
          if (!result.cloudPinsVisible) throw new Error("Онлайн-настройки: существующие PIN не видны или остались поля ID Битрикса");
          const originalSaveDialog = dialog.showSaveDialog, originalOpenDialog = dialog.showOpenDialog;
          const transferPath = path.join(SMOKE_ARTIFACT_ROOT, "pin-transfer-smoke.kvpins");
          const onlinePinsPath = path.join(SMOKE_ARTIFACT_ROOT, "pin-transfer-online-smoke.json");
          try {
            dialog.showSaveDialog = async (_window, options) => ({ canceled: false, filePath: options.filters[0].extensions.includes("kvpins") ? transferPath : onlinePinsPath });
            dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [transferPath] });
            result.pinTransferUi = await mainWindow.webContents.executeJavaScript(`(async () => {
              setPageBlockOpen('settings.viewer', true); document.getElementById('pinTransferPanel').open = true;
              document.getElementById('pinTransferPassword').value = 'synthetic-file-password';
              await pinTransferFileAction('export');
              if (!PIN_TRANSFER_STATUS.includes('Сохранено')) throw new Error(PIN_TRANSFER_STATUS);
              document.getElementById('pinTransferPassword').value = 'synthetic-file-password';
              await pinTransferFileAction('preview');
              if (!PIN_TRANSFER_PREVIEW || PIN_TRANSFER_PREVIEW.relation !== 'same') throw new Error(PIN_TRANSFER_STATUS);
              const rows = document.querySelectorAll('[data-pin-source]').length;
              const clearPassword = document.getElementById('pinTransferPassword').value === '';
              const noOverflow = document.documentElement.scrollWidth <= innerWidth + 2;
              loadBundledLibrary('lib-html2canvas', 'html2canvas');
              const image = (await html2canvas(document.getElementById('pinTransferPanel'), { backgroundColor: '#ffffff', scale: 1, logging: false, windowWidth: innerWidth })).toDataURL('image/png');
              await applyPinTransferFromSettings();
              if (!PIN_TRANSFER_STATUS.includes('Общая версия')) throw new Error(PIN_TRANSFER_STATUS);
              await pinTransferFileAction('cloud');
              if (!PIN_TRANSFER_STATUS.includes('Сохранено')) throw new Error(PIN_TRANSFER_STATUS);
              return { rows, clearPassword, noOverflow, image };
            })()`);
            const pinUiImagePath = path.join(SMOKE_ARTIFACT_ROOT, process.argv.includes("--smoke-narrow") ? "pin-transfer-admin-narrow.png" : "pin-transfer-admin.png");
            fs.writeFileSync(pinUiImagePath, Buffer.from(result.pinTransferUi.image.slice("data:image/png;base64,".length), "base64"));
            delete result.pinTransferUi.image; result.pinTransferUi.screenshot = pinUiImagePath;
            if (result.pinTransferUi.rows !== database.viewerAccessSnapshot().doctors.length || !result.pinTransferUi.clearPassword || !result.pinTransferUi.noOverflow) throw new Error("Перенос PIN: сравнение или раскладка нарушены");
            const exportedPins = JSON.parse(fs.readFileSync(onlinePinsPath, "utf8"));
            if (exportedPins.format !== "klinvekt-cloud-pins" || exportedPins.doctors.some(doctor => Object.hasOwn(doctor, "pin"))) throw new Error("В онлайн-файл попал открытый PIN");
          } finally {
            dialog.showSaveDialog = originalSaveDialog; dialog.showOpenDialog = originalOpenDialog;
            fs.rmSync(transferPath, { force: true }); fs.rmSync(onlinePinsPath, { force: true });
          }
          const cloudPinsScreenshot = await mainWindow.webContents.executeJavaScript(`(async () => {
            loadBundledLibrary('lib-html2canvas', 'html2canvas'); await switchTab('settings');
            setPageBlockOpen('settings.cloud', true);
            const card = document.getElementById('cloudPublicationSettingsCard');
            const canvas = await html2canvas(card, { backgroundColor: '#f4f6fa', scale: 1, logging: false, windowWidth: 1400 });
            return canvas.toDataURL('image/png');
          })()`);
          const cloudPinsScreenshotPath = path.join(SMOKE_ARTIFACT_ROOT, "cloud-pins-smoke.png");
          fs.writeFileSync(cloudPinsScreenshotPath, Buffer.from(cloudPinsScreenshot.slice('data:image/png;base64,'.length), 'base64'));
          result.cloudPinsScreenshot = cloudPinsScreenshotPath;
          result.cloudPublication = { doctors: cloudPublication.doctors.length, pages: cloudPublication.pages.length, patientText: cloudPatientText };
          if (!result.cloudPublicationValid) throw new Error("Облачная публикация: нарушены показатели, комментарии или обезличивание");
          fs.writeFileSync(path.join(SMOKE_ARTIFACT_ROOT, "cloud-publication-smoke.kvcloud"), cloudSerialized, "utf8");
          const savedComment = database.listComments({
            periodKey: result.smokeCommentContext.periodKey,
            scopeType: result.smokeCommentContext.scopeType,
            scopeId: result.smokeCommentContext.scopeId,
          }).find(comment => comment.blockKey === result.smokeCommentBlockKey);
          result.commentWorkflowDraftSaved = Boolean(savedComment);
          result.commentWorkflowValid = Boolean(
            savedComment
            && savedComment.status === "draft"
            && savedComment.bodyText === "Комментарий smoke-теста",
          );
        }
        const artifactRoot = SMOKE_ARTIFACT_ROOT;
        fs.mkdirSync(artifactRoot, { recursive: true });
        if (!PDF_SMOKE_TEST) {
          const dataWorkspaceScreenshot = await mainWindow.webContents.executeJavaScript(`(async () => {
            loadBundledLibrary('lib-html2canvas', 'html2canvas');
            await switchTab('data'); window.scrollTo(0, 0);
            const canvas = await html2canvas(document.getElementById('page-data'), {
              backgroundColor: '#f4f6fa', scale: 1, logging: false, windowWidth: 1400
            });
            return canvas.toDataURL('image/png');
          })()`);
          const dataWorkspaceScreenshotPath = path.join(artifactRoot, "data-workspace-smoke.png");
          fs.writeFileSync(dataWorkspaceScreenshotPath, Buffer.from(dataWorkspaceScreenshot.slice('data:image/png;base64,'.length), 'base64'));
          result.dataWorkspaceScreenshot = dataWorkspaceScreenshotPath;
          const headerUpdateScreenshot = await mainWindow.webContents.executeJavaScript(`(async () => {
            const canvas = await html2canvas(document.querySelector('.app-header'), {
              backgroundColor: '#ffffff', scale: 1, logging: false, windowWidth: 1440
            });
            return canvas.toDataURL('image/png');
          })()`);
          const headerUpdateScreenshotPath = path.join(artifactRoot, "header-update-smoke.png");
          fs.writeFileSync(headerUpdateScreenshotPath, Buffer.from(headerUpdateScreenshot.slice('data:image/png;base64,'.length), 'base64'));
          result.headerUpdateScreenshot = headerUpdateScreenshotPath;
          await mainWindow.webContents.executeJavaScript(`(async () => {
            document.getElementById('workspacePathsDetails').open = true;
            document.getElementById('databaseToolsDetails').open = true;
            document.getElementById('databaseToolsDetails').scrollIntoView({ block: 'start' });
          })()`);
          await new Promise(resolve => setTimeout(resolve, 200));
          const dataToolsScreenshotPath = path.join(artifactRoot, "data-tools-smoke.png");
          fs.writeFileSync(dataToolsScreenshotPath, (await mainWindow.webContents.capturePage()).toPNG());
          result.dataToolsScreenshot = dataToolsScreenshotPath;
          const settingsBlocksScreenshot = await mainWindow.webContents.executeJavaScript(`(async () => {
            await switchTab('settings'); window.scrollTo(0, 0);
            const blocks = [...document.querySelectorAll('#page-settings details[data-page-block]')];
            const previous = blocks.map(block => [block.dataset.pageBlock, block.open]);
            blocks.forEach(block => setPageBlockOpen(block.dataset.pageBlock, block.dataset.pageBlock === 'settings.export'));
            const canvas = await html2canvas(document.getElementById('page-settings'), {
              backgroundColor: '#f4f6fa', scale: 1, logging: false, windowWidth: 1400
            });
            previous.forEach(([key, isOpen]) => setPageBlockOpen(key, isOpen));
            return canvas.toDataURL('image/png');
          })()`);
          const settingsBlocksScreenshotPath = path.join(artifactRoot, "settings-blocks-smoke.png");
          fs.writeFileSync(settingsBlocksScreenshotPath, Buffer.from(settingsBlocksScreenshot.slice('data:image/png;base64,'.length), 'base64'));
          result.settingsBlocksScreenshot = settingsBlocksScreenshotPath;
          await mainWindow.webContents.executeJavaScript(`(async () => {
            document.getElementById('workspacePathsDetails').open = false;
            document.getElementById('databaseToolsDetails').open = false;
            await switchTab('doctor');
          })()`);
          const goalsScreenshotPath = path.join(artifactRoot, "doctor-goals-smoke.png");
          const goalsScreenshot = await mainWindow.webContents.executeJavaScript(`(async () => {
            loadBundledLibrary('lib-html2canvas', 'html2canvas');
            document.querySelectorAll('.page').forEach(page => page.classList.remove('active'));
            document.getElementById('page-doctor')?.classList.add('active');
            const element = document.getElementById('doctorGoalsSummary');
            if (!element) return '';
            const canvas = await html2canvas(element, { backgroundColor: '#ffffff', scale: 1.5, logging: false, windowWidth: 1400 });
            return canvas.toDataURL('image/png');
          })()`);
          if (!goalsScreenshot.startsWith('data:image/png;base64,')) throw new Error('Не удалось получить снимок блока целей врача');
          fs.writeFileSync(goalsScreenshotPath, Buffer.from(goalsScreenshot.slice('data:image/png;base64,'.length), 'base64'));
          result.goalsScreenshot = goalsScreenshotPath;
          const clientBaseScreenshotPath = path.join(artifactRoot, "client-base-vector-smoke.png");
          const clientBaseScreenshot = await mainWindow.webContents.executeJavaScript(`(async () => {
            const element = document.getElementById('blkV4');
            if (!element) return '';
            await settlePdfCharts(element);
            const canvas = await html2canvas(element, { backgroundColor: '#ffffff', scale: 1.25, logging: false, windowWidth: innerWidth });
            return canvas.toDataURL('image/png');
          })()`);
          if (!clientBaseScreenshot.startsWith('data:image/png;base64,')) throw new Error('Не удалось получить снимок Вектора 4');
          fs.writeFileSync(clientBaseScreenshotPath, Buffer.from(clientBaseScreenshot.slice('data:image/png;base64,'.length), 'base64'));
          result.clientBaseScreenshot = clientBaseScreenshotPath;
          const primaryPatientsScreenshotPath = path.join(artifactRoot, "primary-patients-vector-smoke.png");
          const primaryPatientsScreenshot = await mainWindow.webContents.executeJavaScript(`(async () => {
            const element = document.getElementById('blkV5');
            if (!element) return '';
            await settlePdfCharts(element);
            const canvas = await html2canvas(element, { backgroundColor: '#ffffff', scale: 1.25, logging: false, windowWidth: innerWidth });
            return canvas.toDataURL('image/png');
          })()`);
          if (!primaryPatientsScreenshot.startsWith('data:image/png;base64,')) throw new Error('Не удалось получить снимок Вектора 5');
          fs.writeFileSync(primaryPatientsScreenshotPath, Buffer.from(primaryPatientsScreenshot.slice('data:image/png;base64,'.length), 'base64'));
          result.primaryPatientsScreenshot = primaryPatientsScreenshotPath;
          const reputationScreenshotPath = path.join(artifactRoot, "reputation-vector-smoke.png");
          const reputationScreenshot = await mainWindow.webContents.executeJavaScript(`(async () => {
            const element = document.getElementById('blkV6');
            if (!element) return '';
            const canvas = await html2canvas(element, { backgroundColor: '#ffffff', scale: 1.25, logging: false, windowWidth: 1400 });
            return canvas.toDataURL('image/png');
          })()`);
          if (!reputationScreenshot.startsWith('data:image/png;base64,')) throw new Error('Не удалось получить снимок репутации');
          fs.writeFileSync(reputationScreenshotPath, Buffer.from(reputationScreenshot.slice('data:image/png;base64,'.length), 'base64'));
          result.reputationScreenshot = reputationScreenshotPath;
          const appointmentCollapseScreenshotPath = path.join(artifactRoot, "appointment-conversion-collapsed-smoke.png");
          const appointmentCollapseScreenshot = await mainWindow.webContents.executeJavaScript(`(async () => {
            const element = document.getElementById('blkV3');
            if (!element) return '';
            const canvas = await html2canvas(element, { backgroundColor: '#ffffff', scale: 1.25, logging: false, windowWidth: 1400 });
            return canvas.toDataURL('image/png');
          })()`);
          if (!appointmentCollapseScreenshot.startsWith('data:image/png;base64,')) throw new Error('Не удалось получить снимок свёрнутых таблиц назначений');
          fs.writeFileSync(appointmentCollapseScreenshotPath, Buffer.from(appointmentCollapseScreenshot.slice('data:image/png;base64,'.length), 'base64'));
          result.appointmentCollapseScreenshot = appointmentCollapseScreenshotPath;
          const mirrorScreenshotPath = path.join(artifactRoot, "mirror-revenue-smoke.png");
          const mirrorScreenshot = await mainWindow.webContents.executeJavaScript(`document.getElementById('chStack')?.toDataURL('image/png') || ''`);
          if (!mirrorScreenshot.startsWith('data:image/png;base64,')) throw new Error('Не удалось получить снимок зеркального графика');
          fs.writeFileSync(mirrorScreenshotPath, Buffer.from(mirrorScreenshot.slice('data:image/png;base64,'.length), 'base64'));
          result.mirrorScreenshot = mirrorScreenshotPath;
          const leaderboardScreenshotPath = path.join(artifactRoot, "report-leaderboard-smoke.png");
          const leaderboardScreenshot = await mainWindow.webContents.executeJavaScript(`(async () => {
            UI.deptMonth = '2026-02'; UI.deptFilter = 'Косметология'; UI.subFilter = 'all'; await switchTab('dept');
            await new Promise(resolve => setTimeout(resolve, 150));
            const element = document.querySelector('#deptBody .doctor-score-leaderboard');
            if (!element) return '';
            const canvas = await html2canvas(element, { backgroundColor: '#ffffff', scale: 1.5, logging: false, windowWidth: 1400 });
            return canvas.toDataURL('image/png');
          })()`);
          if (!leaderboardScreenshot.startsWith('data:image/png;base64,')) throw new Error('Не удалось получить снимок лидерборда врачей');
          fs.writeFileSync(leaderboardScreenshotPath, Buffer.from(leaderboardScreenshot.slice('data:image/png;base64,'.length), 'base64'));
          result.leaderboardScreenshot = leaderboardScreenshotPath;
          const departmentYearScreenshotPath = path.join(artifactRoot, "department-year-headers-smoke.png");
          const departmentYearScreenshot = await mainWindow.webContents.executeJavaScript(`(async () => {
            await switchTab('department');
            await new Promise(resolve => setTimeout(resolve, 150));
            const element = document.getElementById('tblDepartmentYear')?.closest('.card');
            if (!element) return '';
            const canvas = await html2canvas(element, { backgroundColor: '#ffffff', scale: 1.5, logging: false, windowWidth: 1400 });
            await switchTab('dept');
            return canvas.toDataURL('image/png');
          })()`);
          if (!departmentYearScreenshot.startsWith('data:image/png;base64,')) throw new Error('Не удалось получить снимок годовой таблицы отделения');
          fs.writeFileSync(departmentYearScreenshotPath, Buffer.from(departmentYearScreenshot.slice('data:image/png;base64,'.length), 'base64'));
          result.departmentYearScreenshot = departmentYearScreenshotPath;
          const specializationRatingScreenshotPath = path.join(artifactRoot, "specialization-rating-summary-smoke.png");
          const specializationRatingScreenshot = await mainWindow.webContents.executeJavaScript(`(async () => {
            const table = document.getElementById('tblRating');
            const element = table ? table.closest('.card') : null;
            if (!element) return '';
            const canvas = await html2canvas(element, { backgroundColor: '#ffffff', scale: 1.5, logging: false, windowWidth: 1400 });
            return canvas.toDataURL('image/png');
          })()`);
          if (!specializationRatingScreenshot.startsWith('data:image/png;base64,')) throw new Error('Не удалось получить снимок сводной таблицы специализации');
          fs.writeFileSync(specializationRatingScreenshotPath, Buffer.from(specializationRatingScreenshot.slice('data:image/png;base64,'.length), 'base64'));
          result.specializationRatingScreenshot = specializationRatingScreenshotPath;
          const specializationFocusScreenshotPath = path.join(artifactRoot, "specialization-focuses-smoke.png");
          const specializationFocusScreenshot = await mainWindow.webContents.executeJavaScript(`(async () => {
            const element = document.querySelector('#deptBody .specialization-interdisciplinary');
            if (!element) return '';
            const canvas = await html2canvas(element, { backgroundColor: '#ffffff', scale: 1.25, logging: false, windowWidth: 1400 });
            return canvas.toDataURL('image/png');
          })()`);
          if (!specializationFocusScreenshot.startsWith('data:image/png;base64,')) throw new Error('Не удалось получить снимок фокусов специализации');
          fs.writeFileSync(specializationFocusScreenshotPath, Buffer.from(specializationFocusScreenshot.slice('data:image/png;base64,'.length), 'base64'));
          result.specializationFocusScreenshot = specializationFocusScreenshotPath;
          const heatmapScreenshotPath = path.join(artifactRoot, "heatmap-focus-smoke.png");
          const heatmapScreenshot = await mainWindow.webContents.executeJavaScript(`(async () => {
            const element = document.querySelector('[data-specialization-device-month]');
            if (!element) return '';
            const details = element.querySelector('details');
            if (details) details.open = true;
            const canvas = await html2canvas(element, { backgroundColor: '#ffffff', scale: 1.5, logging: false, windowWidth: 1400 });
            if (details) details.open = false;
            return canvas.toDataURL('image/png');
          })()`);
          if (!heatmapScreenshot.startsWith('data:image/png;base64,')) throw new Error('Не удалось получить снимок тепловой карты');
          fs.writeFileSync(heatmapScreenshotPath, Buffer.from(heatmapScreenshot.slice('data:image/png;base64,'.length), 'base64'));
          result.heatmapScreenshot = heatmapScreenshotPath;
          const comparisonScreenshotPath = path.join(artifactRoot, "specialization-summary-smoke.png");
          const comparisonScreenshot = await mainWindow.webContents.executeJavaScript(`(async () => {
            const element = document.getElementById('cmpTable');
            if (!element) return '';
            const canvas = await html2canvas(element, { backgroundColor: '#ffffff', scale: 1.5, logging: false, windowWidth: 1400 });
            return canvas.toDataURL('image/png');
          })()`);
          if (!comparisonScreenshot.startsWith('data:image/png;base64,')) throw new Error('Не удалось получить снимок итогов специализации');
          fs.writeFileSync(comparisonScreenshotPath, Buffer.from(comparisonScreenshot.slice('data:image/png;base64,'.length), 'base64'));
          result.comparisonScreenshot = comparisonScreenshotPath;
          const semanticSectionsScreenshotPath = path.join(artifactRoot, "doctor-semantic-sections-smoke.png");
          const semanticSectionsScreenshot = await mainWindow.webContents.executeJavaScript(`(async () => {
            UI.docId = 'd1'; UI.docMonth = '2026-02'; await switchTab('doctor');
            await new Promise(resolve => setTimeout(resolve, 150));
            setDoctorSemanticSections(false);
            await new Promise(resolve => setTimeout(resolve, 50));
            const element = document.getElementById('doctorBody');
            if (!element) return '';
            const canvas = await html2canvas(element, { backgroundColor: '#f4f6fa', scale: 1.25, logging: false, windowWidth: 1400 });
            return canvas.toDataURL('image/png');
          })()`);
          if (!semanticSectionsScreenshot.startsWith('data:image/png;base64,')) throw new Error('Не удалось получить снимок четырёх разделов отчёта врача');
          fs.writeFileSync(semanticSectionsScreenshotPath, Buffer.from(semanticSectionsScreenshot.slice('data:image/png;base64,'.length), 'base64'));
          result.semanticSectionsScreenshot = semanticSectionsScreenshotPath;
          const dynamicConclusionScreenshotPath = path.join(artifactRoot, "dynamic-conclusion-smoke.png");
          const dynamicConclusionScreenshot = await mainWindow.webContents.executeJavaScript(`(async () => {
            UI.docId = 'd1'; UI.docMonth = '2026-02'; await switchTab('doctor');
            await new Promise(resolve => setTimeout(resolve, 150));
            setDoctorSemanticSections(true);
            await new Promise(resolve => setTimeout(resolve, 100));
            const element = document.querySelector('#blkDynOutcome .dynamic-report-outcome');
            if (!element) return '';
            const canvas = await html2canvas(element, { backgroundColor: '#ffffff', scale: 1.25, logging: false, windowWidth: 1400 });
            return canvas.toDataURL('image/png');
          })()`);
          if (!dynamicConclusionScreenshot.startsWith('data:image/png;base64,')) throw new Error('Не удалось получить снимок ключевого итогового блока');
          fs.writeFileSync(dynamicConclusionScreenshotPath, Buffer.from(dynamicConclusionScreenshot.slice('data:image/png;base64,'.length), 'base64'));
          result.dynamicConclusionScreenshot = dynamicConclusionScreenshotPath;
          const doctorDynamicsTableScreenshotPath = path.join(artifactRoot, "doctor-dynamics-table-smoke.png");
          const doctorDynamicsTableScreenshot = await mainWindow.webContents.executeJavaScript(`(async () => {
            const element = document.getElementById('blkDyn_tbl');
            if (!element) return '';
            const canvas = await html2canvas(element, { backgroundColor: '#ffffff', scale: 1.25, logging: false, windowWidth: 1400 });
            return canvas.toDataURL('image/png');
          })()`);
          if (!doctorDynamicsTableScreenshot.startsWith('data:image/png;base64,')) throw new Error('Не удалось получить снимок таблицы динамики врача');
          fs.writeFileSync(doctorDynamicsTableScreenshotPath, Buffer.from(doctorDynamicsTableScreenshot.slice('data:image/png;base64,'.length), 'base64'));
          result.doctorDynamicsTableScreenshot = doctorDynamicsTableScreenshotPath;
          const adminFeedbackQa = await mainWindow.webContents.executeJavaScript(`(async () => {
            const previousMonth = UI.docMonth;
            const previousSpecializationMonth = UI.deptMonth;
            const previousDecember = DB.months['2026-12'];
            try {
              DB.months['2026-12'] = JSON.parse(JSON.stringify(DB.months['2026-02']));
              clearMetricsCache();
              UI.docId = 'd1'; UI.docMonth = '2026-12'; await switchTab('doctor');
              setDoctorSemanticSections(true);
              const sections = [...document.querySelectorAll('#blkV3 > [data-v3-section]')];
              if (sections.map(section => section.dataset.v3Section).join('|') !== 'focus|revenue|conversion') throw Error('Admin QA: incorrect Vector 3 order');
              let [focus, completed, conversion] = sections;
              if (sections.some(section => section.open)) throw Error('Admin QA: Vector 3 should start compact');
              if (!/\\d+ из \\d+/.test(focus.querySelector('summary').textContent)) throw Error('Admin QA: focus count missing');
              const revenueSummary = completed.querySelector('summary').textContent;
              const selectedWindow = UI.nazSlice;
              if (document.querySelector('#nazSeg button[data-segment-value="3"]') && document.querySelector('#nazSeg button[data-segment-value="1"]')) {
                await setNazSlice(selectedWindow === 3 ? 1 : 3);
                if (document.querySelector('#blkV3 > [data-v3-section="revenue"] summary').textContent !== revenueSummary) throw Error('Admin QA: assignment window changed monthly revenue');
                await setNazSlice(selectedWindow);
                [focus, completed, conversion] = document.querySelectorAll('#blkV3 > [data-v3-section]');
              }
              focus.open = true;
              conversion.open = true;
              expandAppointmentDetails();
              completed.open = true;
              document.querySelectorAll('#tblRef .grp-head[data-g]').forEach(row => { if (!UI.openGroups[row.dataset.g]) toggleGroup(row.dataset.g); });
              flushReportCharts(); for (const instance of Object.values(UI.charts)) { instance.stop(); instance.update('none'); }
              await new Promise(resolve => setTimeout(resolve, 100));
              const table = document.getElementById('blkDyn_tbl');
              const shareRows = [...document.querySelectorAll('#blkV4 [data-client-base-share-table] tbody tr')];
              if (shareRows.map(row => row.dataset.clientBaseGroup).join('|') !== 'active|loyalSleep|newRisk|lost') throw Error('Admin QA: expected four client-base groups');
              if (document.querySelector('#blkV4 [data-client-base-composition]')) throw Error('Admin QA: overlapping groups cannot form a pie');
              if (shareRows.some(row => JSON.parse(row.dataset.periodValues).length !== 12)) throw Error('Admin QA: client-base year missing months');
              if ([...table.rows].some(row => row.cells[0].textContent.trim() === 'Визиты')) throw Error('Admin QA: visits row remains');
              for (const label of ['Конверсия от назначенного', 'Доля от общей базы']) {
                const row = [...table.rows].find(row => row.cells[0].textContent.includes(label));
                if (!row || row.querySelectorAll('.metric-percent').length !== 12 || !row.textContent.includes('%')) throw Error('Admin QA: supplemental percentage missing: ' + label);
              }
              const leaves = [...document.querySelectorAll('#tblNaz .grp-sub')];
              if (table.rows[0].cells.length !== 16 || !table.rows[0].cells[2].textContent.includes('Январь') || !table.rows[0].cells[13].textContent.includes('Декабрь')) throw Error('Admin QA: twelve calendar months missing');
              if (!leaves.length || leaves.some(row => row.style.display === 'none' || !row.cells[4].textContent.trim())) throw Error('Admin QA: item conversion missing');
              const monthCells = [...table.rows[1].cells].slice(2, 14);
              if (monthCells.some(cell => cell.getBoundingClientRect().width < 85)) throw Error('Admin QA: month columns too narrow');
              if (document.querySelector('#tblRef').textContent.includes('Профильные услуги') || document.querySelector('#tblRef').textContent.includes('Другие услуги клиники')) throw Error('Admin QA: legacy service split remains');
              if (completed.textContent.toLowerCase().includes('конверсия')) throw Error('Admin QA: conversion in performed block');
              if (document.querySelector('#blkV4 [data-client-base-share-table] thead tr').cells.length !== 13 || !UI.charts.chSegments || document.querySelector('#blkV4 #chClientShares')) throw Error('Admin QA: expected year table and four-group stack');
              const capture = async element => (await html2canvas(element, { backgroundColor: '#ffffff', scale: 1, logging: false, windowWidth: 1400 })).toDataURL('image/png');
              const yearImage = await capture(table);
              const v3Image = await capture(document.getElementById('blkV3'));
              const baseImage = await capture(document.getElementById('blkV4'));
              UI.deptMonth = '2026-12'; UI.deptFilter = 'Косметология'; UI.subFilter = 'all';
              await switchTab('dept'); flushReportCharts();
              const specializationCharts = ['money', 'traffic', 'pct', 'base'].map(key => UI.charts['blkDeptDyn_' + key]).filter(Boolean);
              if (specializationCharts.length < 2 || specializationCharts.some(instance => instance.data.labels.length !== 12 || !instance.data.labels[0].includes('Январь') || !instance.data.labels[11].includes('Декабрь'))) throw Error('Admin QA: specialization graphs omit calendar months');
              if (specializationCharts.some(instance => instance.data.datasets.some(series => series.data[2] !== null || series.spanGaps !== false))) throw Error('Admin QA: specialization graphs connect missing months');
              if (document.querySelector('#chDeptScoresWrap, #chDeptScores')) throw Error('Admin QA: combined specialization score chart remains');
              await settlePdfCharts(document.getElementById('deptBody'));
              const specializationYearImage = await capture(document.getElementById('blkDeptDyn'));
              // Real settings controls must persist, rerender, and leave every patient in the stack.
              UI.setDepartment = 'Косметология'; UI.setSpecialization = 'Косметология'; await switchTab('settings');
              const originalPartition = { ...curSetProfile().clientBasePartition };
              const legacyFields = ['loyalVisits', 'loyalM', 'activeVisits', 'activeM', 'newRiskVisits', 'newRiskM', 'newRiskWithin', 'sleepVisits', 'sleepM', 'lostVisits', 'lostM', 'minVisits', 'riskM'];
              const originalLegacy = JSON.stringify(legacyFields.map(key => curSetProfile()[key]));
              const definition = document.querySelector('#settingsBody [data-client-base-report-settings]');
              if (!definition || definition.querySelectorAll('tbody tr').length !== 4 || document.querySelectorAll('[id^="cb_report_"]').length) throw Error('Admin QA: four shared report groups missing');
              const normCard = definition.closest('details.card'); normCard.open = true;
              const settingsImage = await capture(normCard);
              document.getElementById('cb_loyalVisits').value = String(originalPartition.loyalVisits + 1);
              saveDeptBasics();
              const doctorThresholds = clientBasePartitionSettings(deptParams('d1'));
              if (doctorThresholds.loyalVisits !== originalPartition.loyalVisits + 1 || !document.querySelector('#settingsBody [data-client-base-report-settings]').textContent.includes('не менее ' + doctorThresholds.loyalVisits + ' визитов')) throw Error('Admin QA: report thresholds do not reach doctor and settings');
              if (curSetProfile().clientBasePartition.loyalVisits !== originalPartition.loyalVisits + 1) throw Error('Admin QA: partition threshold was not saved');
              if (JSON.stringify(legacyFields.map(key => curSetProfile()[key])) !== originalLegacy) throw Error('Admin QA: legacy KPI settings changed');
              curSetProfile().clientBasePartition = originalPartition;
              clearMetricsCache(); await switchTab('doctor');
              const source36 = DB.months['2026-12'].kb.d1['36'];
              delete DB.months['2026-12'].kb.d1['36'];
              clearMetricsCache(); await renderDoctor();
              flushReportCharts();
              const remainingHistory = JSON.parse(document.querySelector('#blkV4 [data-client-base-share-table] tbody tr').dataset.periodValues);
              if (remainingHistory[11] !== null || remainingHistory[0] == null || !UI.charts.chSegments?.data.datasets.every(row => row.data[11] === null && row.data[0] != null)) throw Error('Admin QA: missing latest 36-month source erases history or uses short window');
              DB.months['2026-12'].kb.d1['36'] = source36;
              clearMetricsCache(); await renderDoctor();
              UI.departmentFilter = 'Косметология'; UI.departmentMonth = '2026-02';
              await renderDepartment(); await renderDepartment();
              const profileNames = [...document.querySelectorAll('#tblDepartmentSpecs tr')].slice(2).map(row => row.cells[0].textContent.trim());
              if (new Set(profileNames).size !== profileNames.length) throw Error('Admin QA: duplicate profile after rerender');
              let coverageImage;
              try {
                DB.doctors.coverageQa = { name: 'Synthetic coverage doctor', aliases: [], department: 'Косметология', specialization: 'Косметология', structureManual: true };
                DB.months['2026-12'].vyrabotka.coverageQa = { items: [{ n: 'Synthetic', q: 1, sOwn: 1000, sRef: 0, goods: false }] };
                clearMetricsCache(); UI.departmentMonth = '2026-12'; await switchTab('department');
                flushReportCharts();
                for (const key of ['chDepartmentRevenue', 'chDepartmentRates', 'chDepartmentBase']) {
                  const instance = UI.charts[key];
                  if (!instance || instance.data.labels.length !== 12 || !instance.data.labels[0].includes('Январь') || !instance.data.labels[11].includes('Декабрь') || instance.data.datasets.some(series => series.data[2] !== null || series.spanGaps === true)) throw Error('Admin QA: department graph omits calendar gaps: ' + key);
                }
                const partial = aggregateDeptMonth('2026-12', ['Косметология']);
                const doctorRevenue = computeMetrics('d1', '2026-12').econ.sales;
                const doctorPatients = reportClientBaseSummary('d1', '2026-12', 1).total;
                const expectedCheck = doctorRevenue / doctorPatients;
                const coverageNotice = document.querySelector('#departmentBody [data-aggregate-coverage]');
                const checkCell = document.querySelector('#tblDepartmentSpecs .department-total-row')?.cells[3];
                if (partial.econ.avgClient !== expectedCheck || checkCell?.textContent !== fmtMoney(expectedCheck)
                  || partial.traffic.patients !== null || partial.coverage.avgClient.coveredDoctors !== 1
                  || !coverageNotice?.textContent.includes('1 из ' + partial.doctors + ' врачей')) {
                  throw Error('Admin QA: average check must use only matched revenue and patients: ' + JSON.stringify(partial.coverage.avgClient));
                }
                const primarySection = document.querySelector('#departmentBody [data-department-primary]');
                const missingPrimaryRow = [...primarySection.querySelectorAll('tbody tr')]
                  .find(row => row.cells[0].textContent === doctorName('coverageQa'));
                if (missingPrimaryRow?.cells[1]?.textContent !== '0' || !primarySection.querySelector('[data-primary-source-composition] svg')
                  || !primarySection.querySelector('#btnDepartmentPrimaryXlsx')) throw Error('Admin QA: partial primary sources or Excel export missing');
                if (!coverageNotice.getBoundingClientRect().width || !coverageNotice.getBoundingClientRect().height) throw Error('Admin QA: coverage notice is not visible');
                coverageImage = await capture(coverageNotice);
              } finally {
                delete DB.doctors.coverageQa;
                delete DB.months['2026-12'].vyrabotka.coverageQa;
                clearMetricsCache(); UI.departmentMonth = '2026-02'; await renderDepartment();
              }
              return { yearImage, v3Image, baseImage, settingsImage, coverageImage, specializationYearImage, monthWidths: monthCells.map(cell => Math.round(cell.getBoundingClientRect().width)), profileNames, details: leaves.length };
            } finally {
              if (previousDecember) DB.months['2026-12'] = previousDecember; else delete DB.months['2026-12'];
              UI.docMonth = previousMonth;
              UI.deptMonth = previousSpecializationMonth;
              clearMetricsCache(); await switchTab('doctor');
            }
          })()`);
          for (const key of ['yearImage', 'v3Image', 'baseImage', 'settingsImage', 'coverageImage', 'specializationYearImage']) {
            const imagePath = path.join(artifactRoot, 'admin-feedback-' + key + '.png');
            fs.writeFileSync(imagePath, Buffer.from(adminFeedbackQa[key].split(',')[1], 'base64'));
            adminFeedbackQa[key] = imagePath;
          }
          result.adminFeedbackQa = adminFeedbackQa;
          await mainWindow.webContents.executeJavaScript(`(async () => {
            const id = 'd3', month = '2026-02', specialization = 'Косметология';
            const name = doctorName(id), oldSelected = UI.setDoctor;
            try {
              UI.setDoctor = id; await switchTab('settings');
              const structure = document.querySelector('[data-page-block="settings.structure"]');
              if (!structure?.textContent.includes('Отметить уволенным')) throw Error('Нет действия увольнения в структуре');
              await setDoctorDismissed(id, true);
              const archived = document.querySelector('[data-page-block="settings.structure.dismissed"]');
              if (!archived?.textContent.includes(name) || !archived.textContent.includes('Вернуть в штат')
                || viewerFullExportDoctorIds([month]).includes(id)) throw Error('Уволенный остался среди получателей');
              const adminSales = aggregateDeptMonth(month, specialization).econ.sales;
              if (doctorsInMonth(month).includes(id) || personalDoctorsInMonth(month).includes(id)
                || !doctorHasDashboardData(id, month)) throw Error('Неверный учёт уволенного сотрудника в Admin');
              const target = { tab: 'dept', departmentName: specialization, specializationName: specialization, deptFilter: specialization };
              const context = { scopeType: 'specialization', scopeId: specialization, periodKey: month, pageType: 'specialization' };
              const html = await composeViewerDashboardHtml(target, month, context, []);
              if (html.includes(name) || !html.includes(doctorName('d1'))) throw Error('Неверный список сотрудников в HTML специализации');
              if (aggregateDeptMonth(month, specialization).econ.sales !== adminSales) {
                throw Error('Публикация изменила аналитику Admin');
              }
            } finally {
              await setDoctorDismissed(id, false);
              UI.setDoctor = oldSelected;
              await switchTab('doctor');
            }
            if (!viewerFullExportDoctorIds([month]).includes(id) || !doctorsInMonth(month).includes(id)) throw Error('Сотрудник не вернулся в отчёты');
          })()`);
          const viewerPatientScreenshotPath = path.join(artifactRoot, "viewer-patient-register-smoke.png");
          const viewerPatientScreenshot = await mainWindow.webContents.executeJavaScript(`(async () => {
            UI.docId = 'd1'; UI.docMonth = '2026-02'; UI.kbWin = 36; await switchTab('doctor');
            await new Promise(resolve => setTimeout(resolve, 150));
            const html = await composeViewerDashboardHtml(
              { tab: 'doctor', doctorId: 'd1', departmentName: 'Косметология', specializationName: 'Косметология' },
              '2026-02',
              { scopeType: 'doctor', scopeId: 'd1', periodKey: '2026-02', pageType: 'doctor' },
              []
            );
            const stage = document.createElement('div');
            stage.style.cssText = 'position:fixed;inset:0;z-index:10000;overflow:auto;background:#f4f6fa;padding:24px';
            stage.innerHTML = html;
            document.body.appendChild(stage);
            const element = stage.querySelector('[data-viewer-client-base] [data-viewer-patient-register]');
            if (!element) { stage.remove(); return ''; }
            element.open = true;
            const canvas = await html2canvas(element, { backgroundColor: '#ffffff', scale: 1.25, logging: false, windowWidth: 1400 });
            stage.remove();
            return canvas.toDataURL('image/png');
          })()`);
          if (!viewerPatientScreenshot.startsWith('data:image/png;base64,')) throw new Error('Не удалось получить снимок реестра пациентов Viewer');
          fs.writeFileSync(viewerPatientScreenshotPath, Buffer.from(viewerPatientScreenshot.slice('data:image/png;base64,'.length), 'base64'));
          result.viewerPatientScreenshot = viewerPatientScreenshotPath;
          await mainWindow.webContents.executeJavaScript(`(async () => {
            UI.docId = 'd1'; UI.docMonth = '2026-02'; await switchTab('doctor');
            document.getElementById('blkHead')?.scrollIntoView({ block: 'start' });
          })()`);
          await new Promise(resolve => setTimeout(resolve, 200));
        }
        const screenshotPath = path.join(artifactRoot, "desktop-smoke.png");
        const screenshot = await mainWindow.webContents.capturePage();
        fs.writeFileSync(screenshotPath, screenshot.toPNG());
        result.screenshot = screenshotPath;
        if (PDF_SMOKE_TEST) {
          const sourceDir = path.join(configStore.publicConfig().outputDir, "2026-03");
          const pdfDir = path.join(artifactRoot, "pdfs");
          fs.rmSync(pdfDir, { recursive: true, force: true });
          fs.mkdirSync(pdfDir, { recursive: true });
          const pdfFiles = [];
          const collectPdfFiles = (directory, relative = "") => {
            if (!fs.existsSync(directory)) return;
            for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
              if (entry.name === "Предыдущие версии") continue;
              const childRelative = path.join(relative, entry.name);
              const fullPath = path.join(directory, entry.name);
              if (entry.isDirectory()) collectPdfFiles(fullPath, childRelative);
              else if (entry.isFile() && entry.name.toLowerCase().endsWith(".pdf")) pdfFiles.push(childRelative);
            }
          };
          collectPdfFiles(sourceDir);
          for (const fileName of pdfFiles) {
            fs.mkdirSync(path.dirname(path.join(pdfDir, fileName)), { recursive: true });
            fs.copyFileSync(path.join(sourceDir, fileName), path.join(pdfDir, fileName));
          }
          result.pdfFiles = pdfFiles;
          result.pdfDir = pdfDir;
        }
        result.rendererErrors = smokeRendererErrors.slice();
        const passed = result.dataPage && result.optionalLibrariesDeferred && result.xlsx && result.chart && result.desktop
          && result.rendererErrors.length === 0
          && (PDF_SMOKE_TEST || result.leadershipCommentsValid)
          && (PDF_SMOKE_TEST || (result.pageBlockCollapseValid && result.exportSpacingValid && result.doctorGoalBlockOpens && result.headerUpdateControlsValid && result.importQueueControlsValid))
          && (PDF_SMOKE_TEST || (result.primaryReturnValuesValid && result.primaryPatientsValid && result.clientShareChartValid && result.viewerPrimaryPatientsValid && result.reputationReportsValid && result.reviewCountsValid && result.separateVectorChartsValid && result.departmentYearHeadersValid))
          && (PDF_SMOKE_TEST || (result.xlsxWorkerValid && result.crossClientGoldenValid && result.departmentPage && result.persistedReportPreparationValid && result.departmentCharts && result.departmentTotalValid && result.reportLeaderboardsValid && result.specializationSummaryValid && result.specializationPrimaryReturnHeaderValid && result.specializationFocusBlockValid && result.heatmapLayoutValid && result.doctorHeaderMetricsValid && result.doctorHeaderLayoutValid && result.clientBaseDynamicsValid && result.clientBaseButtonsValid && result.doctorGoalsSummaryValid && result.appointmentTablesCollapseValid && result.doctorSemanticSectionsValid && result.doctorReferralAverageDynamicsValid && result.dynamicConclusionValid && result.mirrorRevenueChartValid && result.interdisciplinaryFocus && result.viewerPatientRegisterValid && result.viewerChartsValid && result.viewerRatingsValid && result.doctorMetricSettings && result.commentWorkflowValid))
          && (!PDF_SMOKE_TEST || (result.pdfSelectionDialogValid && result.pdfExport && result.pdfExport.saved === 1
            && result.pdfExport.chartImages >= 1 && result.pdfFiles.length === 1));
        result.status = passed ? "passed" : "failed";
        result.pid = process.pid;
        result.log = path.join(SMOKE_ROOT, "smoke.log");
        result.finishedAt = new Date().toISOString();
        fs.writeFileSync(path.join(artifactRoot, "smoke-result.json"), JSON.stringify(result, null, 2), "utf8");
        smokeLog(`[smoke] ${result.status}; result: ${path.join(artifactRoot, "smoke-result.json")}`);
        app.exit(passed ? 0 : 2);
      } catch (error) {
        failSmoke(error);
      }
    });
  }
  mainWindow.loadFile(path.join(__dirname, "..", "index.html"));
}

function runDatabaseWrite(task, value, importRecords = []) {
  return databaseWrites.run(task, { databasePath: database.databasePath, value, importRecords });
}

async function runPublicationTask(event, operationId, task, payload) {
  const id = String(operationId || "");
  if (!/^[a-zA-Z0-9-]{8,80}$/.test(id) || activePublicationOperations.has(id)) {
    throw new Error("Некорректный идентификатор фоновой операции");
  }
  const controller = new AbortController();
  activePublicationOperations.set(id, { controller, senderId: event.sender.id, readOnly: task === "report-view" });
  try {
    const queue = task === "report-year" ? reportCalculationTasks : task === "report-view" ? reportReadTasks : publicationTasks;
    return await queue.run(task, payload, {
      signal: controller.signal,
      onProgress: progress => {
        if (!event.sender.isDestroyed()) event.sender.send("background:progress", { operationId: id, ...progress });
      },
    });
  } finally {
    activePublicationOperations.delete(id);
  }
}

function registerIpc() {
  ipcMain.handle("background:cancel", (event, operationId) => {
    const operation = activePublicationOperations.get(String(operationId || ""));
    if (!operation || operation.senderId !== event.sender.id) return false;
    if (!operation.readOnly) localAdminActor();
    operation.controller.abort();
    return true;
  });
  ipcMain.on("app:renderer-error", (event, payload) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return;
    const input = payload && typeof payload === "object" ? payload : {};
    logEvent("renderer-error", {
      message: String(input.message || "Неизвестная ошибка renderer").slice(0, 2000),
      stack: String(input.stack || "").slice(0, 8000),
      source: String(input.source || "").slice(0, 500),
    });
  });
  ipcMain.handle("app:initialize", () => {
    return {
      app: { name: APP_NAME, version: app.getVersion(), packaged: app.isPackaged, smokeTest: SMOKE_TEST },
      config: configStore.publicConfig(),
      snapshot: database.loadSnapshotSelection({ monthKeys: [] }),
      summary: database.summary(),
      update: updateService.getStatus(),
      cloudConnection: cloudConnectionStore.publicSettings(),
    };
  });
  ipcMain.handle("database:load-months", (_event, payload) => {
    const input = ensureObject(payload, "список месяцев");
    const key = input.monthKey;
    if (key !== null && (typeof key !== "string" || !/^\d{4}-\d{2}$/.test(key))) {
      throw new Error("Некорректный месяц для загрузки");
    }
    const row = database.loadMonthJson(key);
    return { json: row.json, dataRevision: Number(row.revision || 0) };
  });
  ipcMain.handle("reports:prepare-year", async (event, payload) => {
    localAdminActor();
    const input = ensureObject(payload, "подготовка отчётов");
    if (!/^\d{4}$/.test(String(input.year))) throw new Error("Некорректный год отчётов");
    await databaseWrites.idle();
    return runPublicationTask(event, input.operationId, "report-year", {
      databasePath: database.databasePath, year: String(input.year), force: input.force === true,
    });
  });
  ipcMain.handle("reports:read-view", (event, payload) => {
    const input = ensureObject(payload, "готовый отчёт");
    const selection = ensureObject(input.selection, "параметры отчёта");
    if (![selection.doctorIds, selection.groups, selection.activityKeys].every(values =>
      Array.isArray(values) && values.every(value => typeof value === "string"))
        || (selection.primaryDoctorId != null && typeof selection.primaryDoctorId !== "string")) {
      throw new Error("Некорректная выборка готового отчёта");
    }
    return runPublicationTask(event, input.operationId, "report-view", { databasePath: database.databasePath, selection });
  });
  ipcMain.handle("comments:list", (_event, payload) => {
    localAdminActor();
    return database.listComments(ensureObject(payload, "контекст комментариев"));
  });
  ipcMain.handle("comments:save", (_event, payload) => {
    const session = localAdminActor();
    const input = ensureObject(payload, "комментарий");
    const bodyHtml = sanitizeRichTextHtml(input.bodyHtml);
    const bodyText = String(input.bodyText || "").slice(0, 10000);
    if (!/^(department|specialization|doctor)$/.test(String(input.scopeType))) throw new Error("Некорректная область комментария");
    if (!/^\d{4}-\d{2}$/.test(String(input.periodKey))) throw new Error("Некорректный период комментария");
    if (!/^[a-z0-9._:-]{2,120}$/i.test(String(input.blockKey))) throw new Error("Некорректный ключ аналитического блока");
    const saved = database.saveCommentDraft({
      scopeType: input.scopeType,
      scopeId: String(input.scopeId || "").slice(0, 200),
      periodKey: input.periodKey,
      blockKey: input.blockKey,
      bodyHtml,
      bodyText,
      authorUserId: session.userId,
    });
    database.audit({ actorUserId: session.userId, action: "comment.saved", targetType: "comment", targetId: String(saved.id), details: { periodKey: input.periodKey, blockKey: input.blockKey } });
    return saved;
  });
  ipcMain.handle("comments:history", (_event, id) => {
    localAdminActor();
    return database.listCommentVersions(id);
  });
  ipcMain.handle("comments:archive", (_event, id) => {
    const session = localAdminActor();
    const archived = database.archiveComment(id, session.userId);
    database.audit({ actorUserId: session.userId, action: "comment.archived", targetType: "comment", targetId: String(id) });
    return archived;
  });
  ipcMain.handle("viewer-publication:access", () => {
    localAdminActor();
    return database.viewerAccessSnapshot();
  });
  ipcMain.handle("viewer-publication:update-doctor", (_event, payload) => {
    const session = localAdminActor();
    const input = ensureObject(payload, "настройки доступа врача");
    const updated = database.updateViewerDoctorAccess(input);
    database.audit({ actorUserId: session.userId, action: "viewer-access.updated", targetType: "doctor", targetId: updated.doctorId,
      details: { active: updated.active, pinVersion: updated.pinVersion } });
    return updated;
  });
  ipcMain.handle("viewer-publication:update-department-head", (_event, payload) => {
    const session = localAdminActor();
    const input = ensureObject(payload, "назначение заведующего отделением");
    const snapshot = database.updateViewerDepartmentHead(input);
    database.audit({ actorUserId: session.userId, action: "viewer-department-head.updated", targetType: "department",
      targetId: String(input.department || ""), details: { doctorId: String(input.doctorId || "") } });
    return snapshot;
  });
  ipcMain.handle("viewer-publication:set-admin-pin", (_event, payload) => {
    const session = localAdminActor();
    const input = ensureObject(payload, "PIN администратора Viewer");
    const result = database.setViewerAdminPin(input.pin);
    database.audit({ actorUserId: session.userId, action: "viewer-admin-pin.updated", targetType: "viewer", targetId: "admin",
      details: { pinVersion: result.version } });
    return result;
  });
  ipcMain.handle("viewer-publication:export", async (event, payload) => {
    const session = localAdminActor();
    const input = ensureObject(payload, "публикация Viewer");
    if (!Array.isArray(input.doctors) || !Array.isArray(input.periods)
      || (!Array.isArray(input.pages) && (!input.reportModel || typeof input.reportModel !== "object"))) {
      throw new Error("Некорректное содержимое публикации Viewer");
    }
    const snapshot = database.loadSnapshot() || {};
    const knownDoctors = new Set(Object.keys(snapshot.doctors || {}).filter(id => snapshot.doctors[id]?.dismissed !== true));
    const doctorIds = input.doctors.map(doctor => String(doctor.doctorId || ""));
    if (doctorIds.some(id => !knownDoctors.has(id))) throw new Error("В публикации указан неизвестный или уволенный сотрудник");
    const subjects = Array.isArray(input.subjects) ? input.subjects : input.doctors;
    const subjectIds = subjects.map(doctor => String(doctor.doctorId || ""));
    if (subjectIds.some(id => !knownDoctors.has(id))) throw new Error("В отчётах указан неизвестный или уволенный сотрудник");
    const format = String(input.format || "html");
    if (format !== "html" && format !== "zip") throw new Error("Неизвестный формат публикации Viewer");
    const allReportDoctors = input.allReportDoctors === true;
    const reportDoctorIds = allReportDoctors ? validateFullViewerExportSelection(snapshot, input, format) : [];
    const adminPin = format === "html" ? String(input.adminPin || "") : null;
    if (format === "html" && !/^\d{6,12}$/.test(adminPin)) {
      throw new Error("Для автономного HTML введите администраторский PIN Viewer (6–12 цифр)");
    }
    const credentials = database.viewerExportCredentials(doctorIds, {
      requireAdmin: true, adminPin, allowInactiveDoctorIds: reportDoctorIds,
    });
    const leadership = format === "html" && input.leadershipEntries !== undefined
      ? publicationLeadership(input.leadershipEntries, snapshot, credentials.doctors, subjects, input.periods) : undefined;
    const publication = {
      appVersion: app.getVersion(),
      doctors: input.doctors,
      subjects,
      periods: input.periods,
      pages: Array.isArray(input.pages) ? input.pages : undefined,
      reportModel: input.reportModel && typeof input.reportModel === "object" ? input.reportModel : undefined,
      credentials,
      ...(leadership ? { leadership, privacyPatterns: cloudPrivacyPatterns(snapshot) } : {}),
    };
    const created = await runPublicationTask(event, input.operationId, format === "html" ? "viewer-html" : "viewer-zip", publication);
    const date = new Date().toISOString().slice(0, 10);
    const selected = await dialog.showSaveDialog(mainWindow, {
      title: format === "html" ? "Сохранить автономный Viewer" : "Сохранить ZIP для КлинВект Щербатова Viewer",
      defaultPath: path.join(configStore.publicConfig().outputDir, `КлинВект-Щербатова-отчёты-${date}.${format}`),
      filters: format === "html"
        ? [{ name: "Автономный HTML Viewer", extensions: ["html"] }]
        : [{ name: "Пакет отчётов Viewer", extensions: ["zip"] }],
    });
    if (selected.canceled || !selected.filePath) return { canceled: true };
    await fs.promises.writeFile(selected.filePath, Buffer.from(created.buffer), { flag: "w" });
    const recorded = database.recordViewerExport({
      packageId: created.manifest.packageId,
      fileName: path.basename(selected.filePath),
      sha256: created.sha256,
      manifest: created.manifest,
      createdBy: session.userId,
    });
    return {
      canceled: false,
      format,
      path: selected.filePath,
      ...recorded,
      doctors: doctorIds.length,
      periods: input.periods.length,
      reportRevision: created.manifest.reportRevision || null,
      estimatedBytes: created.estimate ? created.estimate.estimatedBytes : null,
      uniquePages: created.estimate ? created.estimate.uniquePages : null,
    };
  });
  ipcMain.handle("viewer-publication:export-pins", async (_event, payload) => {
    const session = localAdminActor();
    const input = ensureObject(payload, "таблица PIN Viewer");
    let buffer;
    try {
      buffer = Buffer.from(input.bytes || []);
    } catch (_) {
      throw new Error("Некорректный файл таблицы PIN Viewer");
    }
    if (!buffer.length || buffer.length > 20 * 1024 * 1024) throw new Error("Некорректный размер таблицы PIN Viewer");
    const doctorCount = Number(input.doctorCount);
    if (!Number.isInteger(doctorCount) || doctorCount < 1 || doctorCount > 10000) throw new Error("Некорректное количество врачей в таблице PIN Viewer");
    const date = new Date().toISOString().slice(0, 10);
    const selected = await dialog.showSaveDialog(mainWindow, {
      title: "Сохранить таблицу PIN Viewer",
      defaultPath: path.join(configStore.publicConfig().outputDir, `PIN-коды-Viewer-${date}.xlsx`),
      filters: [{ name: "Таблица Excel", extensions: ["xlsx"] }],
    });
    if (selected.canceled || !selected.filePath) return { canceled: true };
    fs.writeFileSync(selected.filePath, buffer, { flag: "w" });
    database.audit({ actorUserId: session.userId, action: "viewer-pins.exported", targetType: "viewer", targetId: "doctor-pins",
      details: { doctorCount, fileName: path.basename(selected.filePath) } });
    return { canceled: false, path: selected.filePath, doctorCount };
  });
  const cleanPinImports = () => {
    for (const [token, item] of pinImportFiles) if (item.expiresAt <= Date.now() || item.sender.isDestroyed()) pinImportFiles.delete(token);
  };
  const savePinFile = async (filePath, serialized) => {
    const temporary = `${filePath}.${require("node:crypto").randomUUID()}.tmp`;
    try {
      await fs.promises.writeFile(temporary, serialized, { encoding: "utf8", flag: "wx", mode: 0o600 });
      await fs.promises.rename(temporary, filePath);
    } finally { await fs.promises.rm(temporary, { force: true }).catch(() => {}); }
  };
  ipcMain.handle("pins:export", async (event, payload) => {
    localAdminActor();
    const input = ensureObject(payload, "перенос PIN");
    const selected = await dialog.showSaveDialog(mainWindow, { title: "Сохранить защищённый файл PIN",
      defaultPath: path.join(configStore.publicConfig().outputDir, "КлинВект-PIN.kvpins"), filters: [{ name: "Защищённые PIN КлинВект", extensions: ["kvpins"] }] });
    if (selected.canceled || !selected.filePath) return { canceled: true };
    const value = database.viewerPinTransferPayload({ appVersion: app.getVersion(), includeAdmin: input.includeAdmin === true });
    const serialized = await runPublicationTask(event, input.operationId, "pin-transfer-encrypt", { value, password: input.password });
    await savePinFile(selected.filePath, serialized);
    return { path: selected.filePath, doctors: value.doctors.length, sync: value.sync };
  });
  ipcMain.handle("pins:export-cloud", async (_event, payload) => {
    localAdminActor();
    const input = ensureObject(payload, "онлайн PIN");
    const selected = await dialog.showSaveDialog(mainWindow, { title: "Сохранить обновление PIN для онлайн",
      defaultPath: path.join(configStore.publicConfig().outputDir, "КлинВект-PIN-онлайн.json"), filters: [{ name: "PIN для онлайн-КлинВекта", extensions: ["json"] }] });
    if (selected.canceled || !selected.filePath) return { canceled: true };
    const value = cloudPinsFromTransfer(database.viewerPinTransferPayload({ appVersion: app.getVersion(), includeAdmin: input.includeAdmin === true }));
    await savePinFile(selected.filePath, JSON.stringify(value));
    return { path: selected.filePath, doctors: value.doctors.length, sync: value.sync };
  });
  ipcMain.handle("pins:preview", async (event, payload) => {
    localAdminActor(); cleanPinImports();
    if (pinImportFiles.size >= 4) throw new Error("Закройте предыдущее сравнение PIN");
    const input = ensureObject(payload, "импорт PIN");
    const selected = await dialog.showOpenDialog(mainWindow, { title: "Выбрать защищённый файл PIN", properties: ["openFile"],
      filters: [{ name: "Защищённые PIN КлинВект", extensions: ["kvpins"] }] });
    if (selected.canceled || !selected.filePaths[0]) return { canceled: true };
    const filePath = selected.filePaths[0];
    if ((await fs.promises.stat(filePath)).size > MAX_PIN_BYTES * 2) throw new Error("Файл PIN слишком велик");
    const serialized = await fs.promises.readFile(filePath, "utf8");
    const value = await runPublicationTask(event, input.operationId, "pin-transfer-decrypt", { serialized, password: input.password });
    if (event.sender.isDestroyed()) throw new Error("Окно импорта закрыто");
    const preview = database.previewViewerPinTransfer(value);
    const token = require("node:crypto").randomUUID();
    cleanPinImports();
    if (pinImportFiles.size >= 4) throw new Error("Закройте предыдущее сравнение PIN");
    pinImportFiles.set(token, { value, expectedState: preview.expectedState, sender: event.sender, expiresAt: Date.now() + 20 * 60 * 1000 });
    const { expectedState, ...visible } = preview;
    return { ...visible, token, fileName: path.basename(filePath) };
  });
  ipcMain.handle("pins:discard", (event, token) => {
    if (pinImportFiles.get(token)?.sender === event.sender) pinImportFiles.delete(token);
    return { ok: true };
  });
  ipcMain.handle("pins:apply", (event, payload) => {
    const actor = localAdminActor(); cleanPinImports();
    const input = ensureObject(payload, "применение PIN"), item = pinImportFiles.get(input.token);
    if (!item || item.sender !== event.sender) throw new Error("Сравнение PIN истекло. Откройте файл заново");
    const result = database.applyViewerPinTransfer(item.value, { mapping: input.mapping, importAdmin: input.importAdmin === true,
      adopt: input.adopt === true, expectedState: item.expectedState });
    pinImportFiles.delete(input.token);
    database.audit({ actorUserId: actor.userId, action: "pins.imported", targetType: "viewer", targetId: result.pinSync.setId,
      details: { updated: result.updated, skipped: result.skipped, revision: result.pinSync.revision, adminChanged: result.adminChanged } });
    return result;
  });
  ipcMain.handle("pins:restore", () => {
    const actor = localAdminActor();
    const result = database.restoreViewerPinTransferBackup(); pinImportFiles.clear();
    database.audit({ actorUserId: actor.userId, action: "pins.restored", targetType: "viewer", targetId: result.pinSync.setId, details: { restored: result.restored } });
    return result;
  });
  ipcMain.handle("mobile-publication:export", async (_event, payload) => {
    const session = localAdminActor();
    const input = ensureObject(payload, "мобильная публикация");
    const publication = ensureObject(input.publication, "содержимое мобильной публикации");
    const serialized = serializeMobilePublication(publication);
    const doctorName = String(publication.doctor.name || "врач")
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80) || "врач";
    const date = new Date().toISOString().slice(0, 10);
    const selected = await dialog.showSaveDialog(mainWindow, {
      title: "Сохранить файл для мобильного КлинВект",
      defaultPath: path.join(configStore.publicConfig().outputDir, `КлинВект-мобильный-${doctorName}-${date}.${MOBILE_PUBLICATION_EXTENSION}`),
      filters: [{ name: "Мобильная публикация КлинВект", extensions: [MOBILE_PUBLICATION_EXTENSION] }],
    });
    if (selected.canceled || !selected.filePath) return { canceled: true };
    fs.writeFileSync(selected.filePath, serialized, { encoding: "utf8", flag: "w" });
    database.audit({
      actorUserId: session.userId,
      action: "mobile-publication.exported",
      targetType: "doctor",
      targetId: doctorName,
      details: {
        fileName: path.basename(selected.filePath),
        periods: publication.periods.length,
        patientRegistryIncluded: false,
        rawExportsIncluded: false,
      },
    });
    return { canceled: false, path: selected.filePath, periods: publication.periods.length, doctorName };
  });
  ipcMain.handle("cloud-publication:connection", () => {
    localAdminActor(); return cloudConnectionStore.publicSettings();
  });
  ipcMain.handle("cloud-publication:save-connection", (_event, payload) => {
    localAdminActor(); return cloudConnectionStore.save(ensureObject(payload, "подключение к облаку"));
  });
  ipcMain.handle("cloud-publication:choose-file", async event => {
    localAdminActor();
    for (const [token, item] of cloudExportFiles) if (item.expiresAt <= Date.now()) cloudExportFiles.delete(token);
    const selected = await dialog.showSaveDialog(mainWindow, { title: "Сохранить обезличенный JSON для онлайн-КлинВекта",
      defaultPath: path.join(configStore.publicConfig().outputDir, `КлинВект-онлайн-без-пациентов-${new Date().toISOString().slice(0, 10)}.json`),
      filters: [{ name: "Обезличенный пакет JSON", extensions: ["json"] }] });
    if (selected.canceled || !selected.filePath) return { canceled: true };
    const token = require("node:crypto").randomUUID();
    cloudExportFiles.set(token, { filePath: selected.filePath, senderId: event.sender.id, expiresAt: Date.now() + 60 * 60 * 1000 });
    return { canceled: false, token, path: selected.filePath };
  });
  ipcMain.handle("cloud-publication:discard-file", (event, token) => {
    localAdminActor();
    if (cloudExportFiles.get(String(token))?.senderId === event.sender.id) cloudExportFiles.delete(String(token));
  });
  ipcMain.handle("cloud-publication:export", async (event, payload) => {
    const session = localAdminActor();
    const input = ensureObject(payload, "облачная публикация");
    if (!["json", "publish"].includes(input.action)) throw new Error("Некорректная операция облачной публикации");
    const file = input.action === "json" ? cloudExportFiles.get(String(input.fileToken)) : null;
    if (input.action === "json" && (!file || file.senderId !== event.sender.id || file.expiresAt <= Date.now())) {
      throw new Error("Сначала выберите файл для сохранения обезличенного JSON");
    }
    const snapshot = database.loadSnapshot() || {};
    const eligible = new Set(Object.keys(snapshot.doctors || {}).filter(id => snapshot.doctors[id]?.dismissed !== true));
    if (!Array.isArray(input.doctors) || input.doctors.length !== eligible.size
      || input.doctors.some(doctor => !eligible.delete(doctor?.doctorId))) {
      throw new Error("Список сотрудников изменился. Сформируйте облачную публикацию заново");
    }
    database.viewerAccessSnapshot();
    const doctorIds = input.doctors.map(doctor => doctor.doctorId);
    const credentials = database.viewerExportCredentials(doctorIds, { allowInactiveDoctorIds: doctorIds });
    const pinSync = database.viewerPinTransferPayload({ appVersion: app.getVersion(), includeAdmin: false }).sync;
    const pinIds = database.viewerPinSyncState().ids;
    const accounts = cloudAccountsFromViewer(input.doctors, snapshot.settings || {}, credentials)
      .map(account => account.admin ? account : { ...account, pinSyncId: pinIds[account.doctorId] });
    const leadership = input.leadershipEntries === undefined ? undefined
      : publicationLeadership(input.leadershipEntries, snapshot, credentials.doctors,
        input.doctors, (input.pages || []).map(page => page.periodKey));
    // Access settings come from the committed local database. The package never
    // carries working months, plaintext PINs or the external API secret.
    const bundle = await runPublicationTask(event, input.operationId, "cloud-publication", {
      version: 3, doctors: input.doctors, pages: input.pages, accounts, pinSync, leadership,
      appVersion: app.getVersion(), privacyPatterns: cloudPrivacyPatterns(snapshot) });
    if (input.action === "json") {
      const temporary = `${file.filePath}.${String(input.operationId).replace(/[^a-z0-9-]/gi, "")}.tmp`;
      try {
        await fs.promises.writeFile(temporary, bundle.serialized, "utf8");
        await fs.promises.rename(temporary, file.filePath);
      } finally { await fs.promises.rm(temporary, { force: true }); cloudExportFiles.delete(String(input.fileToken)); }
      return { canceled: false, path: file.filePath, doctors: bundle.doctors, pages: bundle.pages,
        maskedAppointmentLabels: bundle.maskedAppointmentLabels };
    }
    const operationId = String(input.operationId || "");
    if ([...activePublicationOperations.values()].some(operation => operation.cloudUpload)) throw new Error("Отправка в облако уже выполняется");
    const controller = new AbortController();
    activePublicationOperations.set(operationId, { senderId: event.sender.id, controller, cloudUpload: true });
    try {
      const result = await publishCloudPublication(bundle.serialized, cloudConnectionStore.credentials(), { signal: controller.signal, resumeState: cloudUploadResumeState,
        onProgress: progress => { if (!event.sender.isDestroyed()) event.sender.send("background:progress", { operationId, ...progress }); } });
      database.audit({ actorUserId: session.userId, action: "cloud-publication.published", targetType: "cloud",
        targetId: cloudConnectionStore.publicSettings().applicationId,
        details: { doctors: bundle.doctors, pages: bundle.pages, patientRegistryIncluded: false, rawExportsIncluded: false } });
      return { canceled: false, ...result, maskedAppointmentLabels: bundle.maskedAppointmentLabels };
    } finally { activePublicationOperations.delete(operationId); }
  });
  ipcMain.handle("mobile-publication:export-bundle", async (event, payload) => {
    const session = localAdminActor();
    const input = ensureObject(payload, "пакет мобильных публикаций");
    if (!Array.isArray(input.publications) || !input.publications.length || input.publications.length > 1000) {
      throw new Error("Некорректный список мобильных публикаций");
    }
    const snapshot = database.loadSnapshot() || {};
    const knownDoctors = new Set(Object.keys(snapshot.doctors || {}));
    const doctorIds = input.publications.map(item => String(item && item.doctorId || ""));
    if (doctorIds.some(id => !knownDoctors.has(id))) throw new Error("В мобильном пакете указан неизвестный врач");
    if (new Set(doctorIds).size !== doctorIds.length) throw new Error("Врач указан в мобильном пакете повторно");
    const recipients = input.recipients || input.publications.map(item => ({ doctorId: item.doctorId,
      displayName: item.publication.doctor.name, department: item.publication.doctor.department }));
    if (!Array.isArray(recipients) || !recipients.length || recipients.length > 1000) throw new Error("Некорректный список получателей");
    const recipientIds = recipients.map(item => String(item && item.doctorId || ""));
    if (new Set(recipientIds).size !== recipientIds.length || recipientIds.some(id => !knownDoctors.has(id))
      || doctorIds.some(id => !recipientIds.includes(id))) throw new Error("Некорректные получатели мобильного пакета");
    // PIN and managed departments come only from SQLite, never from renderer-supplied roles.
    const credentials = database.viewerExportCredentials(recipientIds, { requireAdmin: false });
    const bundle = await runPublicationTask(event, input.operationId, "mobile-bundle", {
      publications: input.publications,
      recipients,
      credentials,
      appVersion: app.getVersion(),
    });
    const serialized = bundle.serialized;
    const date = new Date().toISOString().slice(0, 10);
    const selected = await dialog.showSaveDialog(mainWindow, {
      title: "Сохранить общий пакет для мобильного сервера",
      defaultPath: path.join(configStore.publicConfig().outputDir, `КлинВект-мобильные-отчёты-${date}.${MOBILE_BUNDLE_EXTENSION}`),
      filters: [{ name: "Пакет мобильных отчётов КлинВект", extensions: [MOBILE_BUNDLE_EXTENSION] }],
    });
    if (selected.canceled || !selected.filePath) return { canceled: true };
    await fs.promises.writeFile(selected.filePath, serialized, { encoding: "utf8", flag: "w" });
    const periods = input.publications.reduce((sum, item) => sum + item.publication.periods.length, 0);
    database.audit({
      actorUserId: session.userId,
      action: "mobile-publication.bundle-exported",
      targetType: "mobile-server",
      targetId: date,
      details: {
        fileName: path.basename(selected.filePath),
        doctors: bundle.doctors,
        reports: doctorIds.length,
        periods,
        encryptedPerDoctor: true,
        patientRegistryIncluded: false,
        rawExportsIncluded: false,
      },
    });
    return { canceled: false, path: selected.filePath, doctors: bundle.doctors, periods };
  });
  ipcMain.handle("database:save", (_event, json) => {
    localAdminActor();
    if (typeof json !== "string" || json.length > 200 * 1024 * 1024) throw new Error("Некорректный размер снимка базы");
    return runDatabaseWrite("database-save-snapshot", json);
  });
  ipcMain.handle("database:save-mutation", (_event, payload) => {
    localAdminActor();
    const mutation = ensureObject(payload, "команда изменения базы");
    if (JSON.stringify(mutation).length > 100 * 1024 * 1024) throw new Error("Некорректный размер изменения базы");
    return runDatabaseWrite("database-save-mutation", mutation);
  });
  ipcMain.handle("database:save-import", (_event, payload) => {
    localAdminActor();
    const input = ensureObject(payload, "сохранение импорта");
    if (!Array.isArray(input.records) || !input.records.length || input.records.length > 100) throw new Error("Некорректные сведения об импорте");
    for (const record of input.records) ensureObject(record, "источник импорта");
    if (input.mutation != null) {
      const mutation = ensureObject(input.mutation, "изменение импорта");
      if (JSON.stringify(mutation).length > 100 * 1024 * 1024) throw new Error("Некорректный размер изменения импорта");
      return runDatabaseWrite("database-save-mutation", mutation, input.records);
    }
    if (typeof input.snapshot !== "string" || input.snapshot.length > 200 * 1024 * 1024) throw new Error("Некорректный размер снимка базы");
    return runDatabaseWrite("database-save-snapshot", input.snapshot, input.records);
  });

  ipcMain.handle("database:export-json", async (_event, json) => {
    localAdminActor();
    if (typeof json !== "string") throw new Error("Некорректный JSON");
    JSON.parse(json);
    const portable = database.createPortableJson({ appVersion: app.getVersion() });
    const date = new Date().toISOString().slice(0, 10);
    const result = await dialog.showSaveDialog(mainWindow, {
      title: "Сохранить полную переносимую JSON-копию",
      defaultPath: path.join(configStore.publicConfig().backupDir, `база_оценки_врачей_${date}.json`),
      filters: [{ name: "JSON-база", extensions: ["json"] }],
    });
    if (result.canceled || !result.filePath) return { canceled: true };
    const exportedJson = JSON.stringify(portable, null, 1);
    return {
      canceled: false,
      path: fileService.writeJsonExport(result.filePath, exportedJson),
      counts: portable.counts,
      containsSensitiveData: true,
    };
  });

  ipcMain.handle("database:import-json", async (_event, json) => {
    localAdminActor();
    if (typeof json !== "string" || Buffer.byteLength(json, "utf8") > 300 * 1024 * 1024) {
      throw new Error("Некорректный размер полной JSON-копии");
    }
    const portable = JSON.parse(json);
    const safety = await backupService.createAutomatic("перед-import-json");
    try {
      const restored = database.restorePortableJson(portable);
      const actor = localAdminActor();
      database.audit({ actorUserId: actor.userId, action: "database.portable-json-imported", targetType: "database",
        targetId: path.basename(database.databasePath), details: { safetyBackup: safety.path, comments: restored.comments } });
      return { ...restored, safetyBackup: safety.path };
    } catch (error) {
      try { await backupService.restore(safety.path); }
      catch (restoreError) { logEvent("portable-json-rollback-failed", { error: restoreError.message, safety: safety.path }); }
      throw error;
    }
  });

  ipcMain.handle("config:choose-workspace", async () => {
    localAdminActor();
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "Выберите рабочую папку",
      defaultPath: configStore.publicConfig().workspaceRoot,
      properties: ["openDirectory", "createDirectory"],
      buttonLabel: "Использовать эту папку",
    });
    if (result.canceled || !result.filePaths[0]) return { canceled: true, config: configStore.publicConfig() };
    if (await rejectUnsupportedStoragePath(result.filePaths[0])) return { canceled: true, config: configStore.publicConfig() };
    const config = await copyDatabaseToWorkspace(result.filePaths[0]);
    if (!config) return { canceled: true, config: configStore.publicConfig() };
    fileService = new FileService({ configStore, database, logger: logEvent });
    database.ensureLocalAdministrator();
    return { canceled: false, config };
  });

  ipcMain.handle("config:choose-folder", async (_event, kind) => {
    localAdminActor();
    const config = configStore.publicConfig();
    const keyMap = { input: "inputDir", output: "outputDir", backup: "backupDir" };
    if (!keyMap[kind]) throw new Error("Неизвестный тип папки");
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "Выберите папку",
      defaultPath: config[keyMap[kind]],
      properties: ["openDirectory", "createDirectory"],
      buttonLabel: "Выбрать",
    });
    if (result.canceled || !result.filePaths[0]) return { canceled: true, config };
    if (await rejectUnsupportedStoragePath(result.filePaths[0])) return { canceled: true, config };
    return { canceled: false, config: configStore.setFolder(kind, result.filePaths[0]) };
  });

  ipcMain.handle("path:open", async (_event, kind) => {
    localAdminActor();
    const config = configStore.publicConfig();
    const paths = {
      workspace: config.workspaceRoot,
      input: config.inputDir,
      output: config.outputDir,
      backup: config.backupDir,
      database: config.databaseDir,
      logs: config.logsDir,
    };
    if (!paths[kind]) throw new Error("Неизвестная папка");
    const error = await shell.openPath(paths[kind]);
    if (error) throw new Error(error);
    return paths[kind];
  });

  ipcMain.handle("files:pick-input", async () => {
    localAdminActor();
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "Выберите выгрузки или HTML с отзывами",
      defaultPath: configStore.publicConfig().inputDir,
      properties: ["openFile", "multiSelections"],
      filters: [{ name: "Excel, HTML с отзывами и архивы", extensions: ["xls", "xlsx", "html", "htm", "zip"] }],
    });
    if (result.canceled) return [];
    return fileService.describeSelected(result.filePaths);
  });
  ipcMain.handle("files:scan-input", () => { localAdminActor(); return fileService.scanInputFolder(); });
  ipcMain.handle("files:list-imported", (_event, reportType) => {
    localAdminActor();
    const type = String(reportType || "");
    if (!new Set(["vyrabotka", "kb", "naznach", "pervichka", "primaryPatients", "prostoy", "zapis"]).has(type)) {
      throw new Error("Неподдерживаемый тип ранее импортированных данных");
    }
    return fileService.listImportedSources(type);
  });
  ipcMain.handle("files:read-input", (_event, filePath) => { localAdminActor(); return fileService.readInputFile(String(filePath)); });
  ipcMain.handle("import:has-source", (_event, sha256) => { localAdminActor(); return database.hasSuccessfulSource(String(sha256)); });

  ipcMain.handle("import:begin", async (_event, payload) => {
    localAdminActor();
    const input = ensureObject(payload || {}, "параметры импорта");
    const backup = await backupService.createAutomatic("перед-импортом");
    return { batchId: database.beginImportBatch({ totalFiles: input.totalFiles, backupPath: backup.path }), backupPath: backup.path };
  });
  ipcMain.handle("import:record", (_event, payload) => {
    localAdminActor();
    const input = ensureObject(payload, "сведения об импорте");
    database.recordImport(input);
    return true;
  });
  ipcMain.handle("import:finish", (_event, payload) => {
    localAdminActor();
    const input = ensureObject(payload, "итоги импорта");
    database.finishImportBatch(input.batchId, input.counts || {});
    return database.summary();
  });

  ipcMain.handle("export:begin", (_event, payload) => { localAdminActor(); return fileService.beginExportBatch(ensureObject(payload, "параметры выгрузки")); });
  ipcMain.handle("export:render-pdf", (_event, payload) => {
    localAdminActor();
    const input = ensureObject(payload, "печатная HTML-страница");
    return renderHtmlToPdf(input.html);
  });
  ipcMain.handle("export:write", (_event, payload) => { localAdminActor(); return fileService.writeExportFile(ensureObject(payload, "файл выгрузки")); });
  ipcMain.handle("export:finish", (_event, payload) => { localAdminActor(); return fileService.finishExportBatch(ensureObject(payload, "итоги выгрузки")); });
  ipcMain.handle("export:abort", (_event, token) => { localAdminActor(); return fileService.abortExportBatch(token); });

  ipcMain.handle("backup:create", async () => { localAdminActor(); return backupService.createAutomatic("ручная"); });
  ipcMain.handle("backup:export", async () => {
    localAdminActor();
    const date = new Date().toISOString().slice(0, 10);
    const result = await dialog.showSaveDialog(mainWindow, {
      title: "Сохранить переносимую резервную копию",
      defaultPath: path.join(configStore.publicConfig().backupDir, `КлинВект-Щербатова-backup-${date}.ovbackup`),
      filters: [{ name: "Резервная копия", extensions: ["ovbackup"] }],
    });
    if (result.canceled || !result.filePath) return { canceled: true };
    const saved = await backupService.createPortable(result.filePath);
    return Object.assign({ canceled: false }, saved);
  });
  ipcMain.handle("backup:restore", async () => {
    localAdminActor();
    const selected = await dialog.showOpenDialog(mainWindow, {
      title: "Выберите резервную копию",
      defaultPath: configStore.publicConfig().backupDir,
      properties: ["openFile"],
      filters: [
        { name: "Резервные копии SQLite", extensions: ["ovbackup", "sqlite", "db", "backup"] },
        { name: "Все файлы", extensions: ["*"] },
      ],
    });
    if (selected.canceled || !selected.filePaths[0]) return { canceled: true };
    const source = selected.filePaths[0];
    const preview = backupService.preview(source);
    if (!preview.ok) throw new Error(`Копия повреждена: ${preview.error || preview.integrity}`);
    if (!preview.compatible) throw new Error(`Копия создана более новой версией приложения (версия данных ${preview.snapshotVersion})`);
    const confirmation = await dialog.showMessageBox(mainWindow, {
      type: "warning",
      title: "Восстановление базы",
      message: "Заменить текущую базу выбранной резервной копией?",
      detail: `В копии: месяцев — ${preview.months}, врачей — ${preview.doctors}, пользователей — ${preview.users || 0}, комментариев — ${preview.comments || 0}, публикаций — ${preview.publications || 0}, импортов — ${preview.imports}, версия данных — ${preview.snapshotVersion || "без версии"}. Текущая база будет предварительно сохранена.`,
      buttons: ["Восстановить", "Отмена"],
      defaultId: 1,
      cancelId: 1,
    });
    if (confirmation.response !== 0) return { canceled: true };
    const restored = await backupService.restore(source);
    database.ensureLocalAdministrator();
    return { canceled: false, restored };
  });

  ipcMain.handle("update:check", () => { localAdminActor(); return updateService.check(); });
  ipcMain.handle("update:install-downloaded", () => { localAdminActor(); return updateService.installDownloaded(); });
  ipcMain.handle("update:install-file", async () => {
    localAdminActor();
    const selected = await dialog.showOpenDialog(mainWindow, {
      title: "Выберите установщик новой версии",
      properties: ["openFile"],
      filters: [{ name: "Установщик Windows", extensions: ["exe"] }],
    });
    if (selected.canceled || !selected.filePaths[0]) return { canceled: true };
    await backupService.createAutomatic("перед-обновлением");
    const installer = selected.filePaths[0];
    const error = await shell.openPath(installer);
    if (error) throw new Error(error);
    setTimeout(() => app.quit(), 750);
    return { canceled: false, installer };
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (SMOKE_TEST) return;
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    try {
      await initializeServices();
      registerIpc();
      createWindow();
    } catch (error) {
      logEvent("startup-error", { message: error.message, stack: error.stack });
      if (SMOKE_TEST) { failSmoke(error, "startup"); return; }
      dialog.showErrorBox("Не удалось запустить приложение", error.stack || error.message);
      app.exit(1);
    }
  });
}

app.on("window-all-closed", () => app.quit());
app.on("will-quit", () => {
  publicationTasks.close();
  reportCalculationTasks.close();
  reportReadTasks.close();
  databaseWrites.close();
  try { if (database) database.close(); } catch (_) { /* best effort */ }
});
