"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { BackupService } = require("../desktop/services/backup-service.cjs");
const { ConfigStore, isUnsupportedStoragePath } = require("../desktop/services/config-store.cjs");
const { DatabaseService } = require("../desktop/services/database.cjs");
const { FileService } = require("../desktop/services/file-service.cjs");
const { UpdateService } = require("../desktop/services/update-service.cjs");

function makeTemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeSnapshot(name, version = 4) {
  return {
    version,
    settings: { showScores: true, marker: name, depts: {} },
    doctors: { d1: { name, aliases: [] } },
    months: { "2026-01": { vyrabotka: {}, kb: {}, naznach: {}, pervichka: {}, prostoy: {}, zapis: {}, manual6: {} } },
    dynamicNotes: {},
    fileLog: [],
  };
}

test("packaged application contains the public GitHub update feed", () => {
  const updateService = new UpdateService({
    app: { getVersion: () => "1.0.6", isPackaged: false },
    backupService: {},
    configStore: { publicConfig: () => ({ updateUrl: "" }) },
    resourcesPath: path.join(__dirname, "..", "resources"),
  });
  assert.equal(updateService.getStatus().configured, true);
  const source = fs.readFileSync(path.join(__dirname, "..", "desktop", "services", "update-service.cjs"), "utf8");
  assert.match(source, /autoUpdater\.logger\s*=/);
  assert.doesNotMatch(source, /console\.(?:info|log|warn|error)/);
});

test("workspace settings can be restored without losing custom folders", t => {
  const root = makeTemp("doctor-app-config-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new ConfigStore({ userDataDir: path.join(root, "config"), documentsDir: path.join(root, "documents") });
  store.setWorkspaceRoot(path.join(root, "workspace-a"));
  store.setFolder("output", path.join(root, "custom-output"));
  const before = store.snapshot();
  store.setWorkspaceRoot(path.join(root, "workspace-b"));
  store.restore(before);
  assert.equal(store.publicConfig().workspaceRoot, path.resolve(root, "workspace-a"));
  assert.equal(store.publicConfig().outputDir, path.resolve(root, "custom-output"));
});

test("accepting the default workspace is remembered between launches", t => {
  const root = makeTemp("doctor-app-configured-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const options = { userDataDir: path.join(root, "config"), documentsDir: path.join(root, "documents") };
  const store = new ConfigStore(options);
  assert.equal(store.publicConfig().configured, false);

  store.markConfigured();

  assert.equal(store.publicConfig().configured, true);
  assert.equal(new ConfigStore(options).publicConfig().configured, true);
});

test("OneDrive paths are rejected before filesystem access can block startup", t => {
  const root = makeTemp("doctor-app-onedrive-guard-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new ConfigStore({ userDataDir: path.join(root, "config"), documentsDir: path.join(root, "documents") });
  const blocked = path.join(root, "OneDrive - Clinic", "Пульс клиники");
  assert.equal(isUnsupportedStoragePath(blocked), true);
  assert.throws(() => store.setWorkspaceRoot(blocked), /OneDrive/);
  assert.equal(fs.existsSync(blocked), false);
});

test("the first-run database uses an explicit local default when Documents is redirected to OneDrive", t => {
  const root = makeTemp("doctor-app-local-default-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const redirectedDocuments = path.join(root, "OneDrive - Clinic", "Documents");
  const localWorkspace = path.join(root, "LocalAppData", "PulseClinic", "Рабочие данные");
  const store = new ConfigStore({
    userDataDir: path.join(root, "config"),
    documentsDir: redirectedDocuments,
    defaultWorkspaceRoot: localWorkspace,
  });

  assert.equal(store.publicConfig().workspaceRoot, path.resolve(localWorkspace));
  assert.equal(store.publicConfig().databasePath.startsWith(path.resolve(localWorkspace)), true);
  assert.equal(fs.existsSync(redirectedDocuments), false);
});

test("SMB and UNC paths are rejected for every configured working folder", t => {
  const root = makeTemp("doctor-app-network-guard-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new ConfigStore({ userDataDir: path.join(root, "config"), documentsDir: path.join(root, "documents") });
  for (const blocked of ["\\\\clinic-server\\pulse", "//clinic-server/pulse", "smb://clinic-server/pulse", "\\\\?\\UNC\\clinic-server\\pulse"]) {
    assert.equal(isUnsupportedStoragePath(blocked), true, blocked);
    assert.throws(() => store.setWorkspaceRoot(blocked), /SMB\/UNC/);
  }
  assert.throws(() => store.setFolder("input", "\\\\clinic-server\\incoming"), /SMB\/UNC/);
  assert.throws(() => store.setFolder("output", "\\\\clinic-server\\results"), /SMB\/UNC/);
  assert.throws(() => store.setFolder("backup", "\\\\clinic-server\\backups"), /SMB\/UNC/);
});

test("previously imported appointment sources can be reopened for safe reprocessing", async t => {
  const root = makeTemp("doctor-app-reprocess-");
  const store = new ConfigStore({ userDataDir: path.join(root, "config"), documentsDir: path.join(root, "documents") });
  store.setWorkspaceRoot(path.join(root, "workspace"));
  const database = new DatabaseService(store.databasePath());
  t.after(() => {
    database.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const externalDir = path.join(root, "telegram");
  fs.mkdirSync(externalDir, { recursive: true });
  const existingPath = path.join(externalDir, "appointments.xls");
  const missingPath = path.join(externalDir, "missing.xls");
  fs.writeFileSync(existingPath, "legacy-xls");

  const batchId = database.beginImportBatch({ totalFiles: 2 });
  database.recordImport({
    batchId,
    source: { sha256: "c".repeat(64), path: existingPath, name: path.basename(existingPath), size: 10 },
    log: { status: "загружено", type: "naznach", month: "2026-06", doctor: "Пан К. А." },
  });
  database.recordImport({
    batchId,
    source: { sha256: "d".repeat(64), path: missingPath, name: path.basename(missingPath), size: 10 },
    log: { status: "загружено", type: "naznach", month: "2026-06", doctor: "Другой врач" },
  });
  database.finishImportBatch(batchId, { loaded: 2 });

  const files = new FileService({ configStore: store, database });
  const result = await files.listImportedSources("naznach");
  assert.equal(result.files.length, 1);
  assert.equal(result.files[0].path, path.resolve(existingPath));
  assert.deepEqual(result.missing, [path.resolve(missingPath)]);
  assert.equal((await files.readInputFile(existingPath)).toString(), "legacy-xls");
});

test("selecting input files defers reading their contents and folder scans still identify imported reports", async t => {
  const root = makeTemp("doctor-app-input-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const incoming = path.join(root, "incoming");
  fs.mkdirSync(incoming);
  const previous = path.join(incoming, "previous.xls");
  const fresh = path.join(incoming, "fresh.zip");
  const oldContents = "previous export";
  fs.writeFileSync(previous, oldContents);
  fs.writeFileSync(fresh, "new export");
  const knownHash = require("node:crypto").createHash("sha256").update(oldContents).digest("hex");
  const lookedUp = [];
  const files = new FileService({
    configStore: { publicConfig: () => ({ inputDir: incoming }) },
    database: { hasSuccessfulSource: hash => { lookedUp.push(hash); return hash === knownHash; } },
  });

  const selected = await files.describeSelected([previous, fresh]);
  assert.deepEqual(selected.map(file => file.name), ["previous.xls", "fresh.zip"]);
  assert.ok(selected.every(file => !("sha256" in file)));
  assert.deepEqual(lookedUp, []);
  const scanned = await files.scanInputFolder();
  assert.deepEqual(scanned.map(file => [file.name, file.imported]), [["fresh.zip", false], ["previous.xls", true]]);
  assert.equal(lookedUp.length, 2);
  fs.writeFileSync(fresh, "updated export");
  assert.equal((await files.readInputFile(fresh)).toString(), "updated export");
});

test("PDF publishing replaces the current set and archives stale files", t => {
  const root = makeTemp("doctor-app-export-");
  const store = new ConfigStore({ userDataDir: path.join(root, "config"), documentsDir: path.join(root, "documents") });
  store.setWorkspaceRoot(path.join(root, "workspace"));
  const database = new DatabaseService(store.databasePath());
  t.after(() => {
    database.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const files = new FileService({ configStore: store, database });
  const target = path.join(store.publicConfig().outputDir, "2026-01");
  fs.mkdirSync(target, { recursive: true });
  const oldDoctorDir = path.join(target, "Отделения", "Терапия", "Специализации", "Кардиология", "Врачи");
  fs.mkdirSync(oldDoctorDir, { recursive: true });
  fs.writeFileSync(path.join(oldDoctorDir, "старый-врач.pdf"), "old");
  fs.writeFileSync(path.join(target, "лишний-врач.pdf"), "stale");
  fs.writeFileSync(path.join(target, "Сводная_2026-01.xlsx"), "keep");

  const batch = files.beginExportBatch({ month: "2026-01", kind: "pdf", requestedFiles: 1 });
  assert.throws(() => files.writeExportFile({ token: batch.token, relativePath: [".."], fileName: "escape.pdf", bytes: Buffer.from("%PDF-1.3") }), /папка результата/);
  files.writeExportFile({
    token: batch.token,
    relativePath: ["Отделения", "Терапия", "Специализации", "Кардиология", "Врачи"],
    fileName: "Тестов Врач.pdf",
    bytes: Buffer.from("%PDF-1.3"),
  });
  const result = files.finishExportBatch({ token: batch.token, failures: [] });

  assert.equal(result.written, 1);
  assert.equal(result.archived, 2);
  assert.equal(fs.existsSync(path.join(target, "Отделения", "Терапия", "Специализации", "Кардиология", "Врачи", "Тестов Врач.pdf")), true);
  assert.deepEqual(fs.readdirSync(target).filter(name => name.endsWith(".pdf")), []);
  assert.equal(fs.existsSync(path.join(target, "Сводная_2026-01.xlsx")), true);
  const archived = fs.readdirSync(path.join(target, "Предыдущие версии"), { recursive: true })
    .filter(name => String(name).endsWith(".pdf"));
  assert.equal(archived.length, 2);
  assert.match(fs.readFileSync(path.join(target, "Протокол выгрузки.txt"), "utf8"), /Создано файлов: 1/);
  assert.match(fs.readFileSync(path.join(target, "Протокол выгрузки.txt"), "utf8"), /Отделения\/Терапия\/Специализации\/Кардиология\/Врачи\/Тестов Врач\.pdf/);
});

test("portable SQLite backup restores data after later changes", async t => {
  const root = makeTemp("doctor-app-backup-");
  const store = new ConfigStore({ userDataDir: path.join(root, "config"), documentsDir: path.join(root, "documents") });
  store.setWorkspaceRoot(path.join(root, "workspace"));
  const database = new DatabaseService(store.databasePath());
  t.after(() => {
    database.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const backups = new BackupService({ database, configStore: store });
  database.saveSnapshot(makeSnapshot("Первая версия"));
  const portable = path.join(root, "portable.ovbackup");
  const created = await backups.createPortable(portable);
  assert.match(created.sha256, /^[a-f0-9]{64}$/);
  database.saveSnapshot(makeSnapshot("Вторая версия"));

  const restored = await backups.restore(portable);
  assert.equal(restored.preview.doctors, 1);
  assert.equal(database.loadSnapshot().doctors.d1.name, "Первая версия");
  assert.equal(fs.existsSync(restored.safetyBackup), true);
  assert.equal(DatabaseService.inspect(restored.safetyBackup).ok, true);
});

test("future snapshot versions are rejected before restore can replace current data", async t => {
  const root = makeTemp("doctor-app-future-backup-");
  const store = new ConfigStore({ userDataDir: path.join(root, "config"), documentsDir: path.join(root, "documents") });
  store.setWorkspaceRoot(path.join(root, "workspace"));
  const database = new DatabaseService(store.databasePath());
  t.after(() => {
    database.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const backups = new BackupService({ database, configStore: store });
  database.saveSnapshot(makeSnapshot("Текущая версия"));
  assert.throws(() => database.saveSnapshot(makeSnapshot("Будущая версия", 99)), /Неподдерживаемая версия данных/);

  const future = path.join(root, "future.ovbackup");
  await backups.createPortable(future);
  const futureDatabase = new DatabaseService(future);
  futureDatabase.db.prepare("UPDATE app_meta SET data_json = '99' WHERE key = 'version'").run();
  futureDatabase.close();

  const preview = backups.preview(future);
  assert.equal(preview.ok, true);
  assert.equal(preview.compatible, false);
  assert.throws(() => new DatabaseService(future), /не поддерживается/);
  await assert.rejects(() => backups.restore(future), /не поддерживается/);
  assert.equal(database.loadSnapshot().doctors.d1.name, "Текущая версия");
});

test("SQLite sidecar files are rejected with an actionable restore message", () => {
  const backups = new BackupService({ database: {}, configStore: {} });
  assert.throws(
    () => backups.preview("оценка_врачей_перед_импортом_sqlite_shm"),
    /служебный файл SQLite.*основной файл/s,
  );
  assert.throws(
    () => backups.preview("оценка-врачей.sqlite-wal"),
    /не восстанавливается отдельно/,
  );
});

test("desktop startup reads the same months and rejects a revision change between IPC replies", async t => {
  const root = makeTemp("klinvekt-month-read-");
  const database = new DatabaseService(path.join(root, "synthetic.sqlite"));
  t.after(() => { database.close(); fs.rmSync(root, {recursive:true, force:true}); });
  const snapshot = makeSnapshot("Синтетический врач");
  snapshot.months["2026-02"] = {note:"Эмодзи 📊 и кавычки \"внутри\"", values:[null, 0, false]};
  database.saveSnapshot(snapshot);
  const reference = database.loadSnapshot().months;
  let api, beforeRead;
  const vm = require("node:vm");
  const main = fs.readFileSync(path.join(__dirname, "../desktop/main.cjs"), "utf8");
  const handlers = new Map();
  vm.runInNewContext(main.slice(main.indexOf('  ipcMain.handle("database:load-months"'),
    main.indexOf('  ipcMain.handle("reports:prepare-year"')), {
    ipcMain: {handle: (channel, handler) => handlers.set(channel, handler)},
    database, ensureObject: value => value,
  });
  const preload = fs.readFileSync(path.join(__dirname, "../desktop/preload.cjs"), "utf8");
  vm.runInNewContext(preload, {require: () => ({
    contextBridge: {exposeInMainWorld(_name, value) { api = value; }},
    ipcRenderer: {async invoke(channel, payload) {
      beforeRead?.(payload.monthKey);
      return handlers.get(channel)(null, payload);
    }},
  })});
  const load = keys => api.loadDatabaseMonths(keys);
  assert.deepEqual(structuredClone(await load([])),{months:{}, dataRevision:database.summary().dataRevision});
  const received = await load(["2026-02","2026-01","2026-02","2026-03"]);
  assert.deepEqual(structuredClone(received.months),reference);
  assert.deepEqual(Object.keys(received.months),["2026-02","2026-01"]);
  await assert.rejects(load(["invalid"]), /Некорректный/);
  await assert.rejects(load(Array(25).fill("2026-01")), /Некорректный/);
  beforeRead = key => { if (key === "2026-02") database.saveSnapshot(snapshot); };
  await assert.rejects(load(["2026-01","2026-02"]), /изменилась во время загрузки/);
});
