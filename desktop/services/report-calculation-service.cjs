"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const vm = require("node:vm");
const v8 = require("node:v8");
const zlib = require("node:zlib");
const { DatabaseService } = require("./database.cjs");

const SOURCE_FILES = ["app-core.js", "app-parsers.js", "app-metrics.js", "report-worker.js"];
const BUILD_ROOT = path.resolve(__dirname, "../../build");
const CACHE_FORMAT = "report-parts-v2";
const DOCTOR_MAPS = ["metrics", "reportBase", "kbSummary", "adminBase"];
const REPORT_MAPS = [...DOCTOR_MAPS, "department", "basePoints", "activity", "primaryPatients"];

function calculationSource() {
  const source = SOURCE_FILES.map(file => fs.readFileSync(path.join(BUILD_ROOT, file), "utf8")).join("\n");
  return { source, version: crypto.createHash("sha256").update(CACHE_FORMAT).update(source).digest("hex") };
}

function reportParts(prepared) {
  const parts = new Map();
  const add = (kind, subject, name, key, value) => {
    const partKey = JSON.stringify([kind, subject]);
    if (!parts.has(partKey)) parts.set(partKey, { kind, subject, maps: {} });
    const maps = parts.get(partKey).maps;
    (maps[name] ||= new Map()).set(key, value);
  };
  for (const name of DOCTOR_MAPS) for (const [key, value] of prepared[name]) {
    const [doctorId, month] = JSON.parse(key);
    add("doctor", JSON.stringify([doctorId, month]), name, key, value);
  }
  for (const [key, value] of prepared.primaryPatients) add("primary", key, "primaryPatients", key, value);
  for (const [key, value] of prepared.department) {
    const [, filter, subFilter] = JSON.parse(key);
    add("group", JSON.stringify([filter, subFilter]), "department", key, value);
  }
  for (const [key, value] of prepared.basePoints) {
    const [, , filter, subFilter] = JSON.parse(key);
    add("group", JSON.stringify([filter, subFilter]), "basePoints", key, value);
  }
  for (const [key, value] of prepared.activity) {
    const [, filter, subFilter, ids] = JSON.parse(key);
    if (ids === null) add("group", JSON.stringify([filter, subFilter]), "activity", key, value);
    else add("activity", key, "activity", key, value);
  }
  return [...parts.values()].map(({ kind, subject, maps }) => ({
    kind, subject, payload: zlib.deflateSync(v8.serialize(maps), { level: 1 }),
  }));
}

function validatePeriod(month) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(month))) throw new Error("Некорректный период отчёта");
}

function dataRevision(db) {
  return Number(db.prepare("SELECT data_json FROM app_meta WHERE key = 'dataRevision'").get()?.data_json || 0);
}

function readTransaction(db, action) {
  db.exec("BEGIN");
  try {
    const result = action();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

class ReportCalculationStore {
  constructor(db, version) {
    this.db = db;
    this.version = version;
  }

  ensureSchema() {
    // Derived data stays outside portable JSON. The existing year row now holds a small manifest.
    this.db.exec(`CREATE TABLE IF NOT EXISTS report_calculations (
      year TEXT PRIMARY KEY, source_hash TEXT NOT NULL, format_version TEXT NOT NULL,
      payload BLOB NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS report_calculation_parts (
      year TEXT NOT NULL REFERENCES report_calculations(year) ON DELETE CASCADE,
      kind TEXT NOT NULL, subject TEXT NOT NULL, payload BLOB NOT NULL,
      PRIMARY KEY (year, kind, subject)
    ) WITHOUT ROWID;`);
  }

  source(year) {
    return {
      months: this.db.prepare("SELECT month_key, content_hash FROM months WHERE month_key <= ? ORDER BY month_key").all(`${year}-12`),
      settings: this.db.prepare("SELECT content_hash FROM app_settings WHERE id=1").get(),
      doctors: this.db.prepare("SELECT id, content_hash FROM doctors ORDER BY id").all(),
    };
  }

  sourceKey(source, endMonth) {
    const months = source.months.filter(row => row.month_key <= endMonth);
    return crypto.createHash("sha256").update(JSON.stringify([this.version, endMonth, source.settings, source.doctors, months])).digest("hex");
  }

  manifest(year) {
    const row = this.db.prepare("SELECT source_hash, payload FROM report_calculations WHERE year=? AND format_version=?")
      .get(year, this.version);
    if (!row) return null;
    try {
      const { periods, partCount } = JSON.parse(Buffer.from(row.payload).toString("utf8"));
      return periods && Number.isInteger(partCount) ? { sourceHash: row.source_hash, periods, partCount } : null;
    } catch (_) { return null; }
  }

  isReady(year, sourceKey) {
    const manifest = this.manifest(year);
    if (manifest?.sourceHash !== sourceKey) return false;
    return this.db.prepare("SELECT count(*) AS count FROM report_calculation_parts WHERE year=?").get(year).count === manifest.partCount;
  }

  readReport(year, selection) {
    const { month, previousMonth, doctorIds, groups, activityKeys, primaryDoctorId } = selection;
    const manifest = this.manifest(year);
    if (!manifest || manifest.periods[month] !== this.sourceKey(this.source(year), month)) return { prepared: null };
    const prepared = Object.fromEntries(REPORT_MAPS.map(name => [name, new Map()]));
    const selectPart = this.db.prepare("SELECT payload FROM report_calculation_parts WHERE year=? AND kind=? AND subject=?");
    const readPart = (kind, subject, required = true) => {
      const row = selectPart.get(year, kind, subject);
      if (!row && !required) return;
      if (!row) throw new Error("Часть готового отчёта отсутствует");
      const maps = v8.deserialize(zlib.inflateSync(row.payload, { maxOutputLength: 512 * 1024 * 1024 }));
      if (!maps || !Object.keys(maps).length) throw new Error("Часть готового отчёта повреждена");
      for (const [name, values] of Object.entries(maps)) {
        if (!(values instanceof Map) || !Object.hasOwn(prepared, name)) throw new Error("Часть готового отчёта повреждена");
        const monthIndex = DOCTOR_MAPS.includes(name) || name === "primaryPatients" ? 1 : 0;
        for (const [key, value] of values) {
          if (JSON.parse(key)[monthIndex] <= month) prepared[name].set(key, value);
        }
      }
    };
    try {
      for (const id of new Set(doctorIds)) {
        readPart("doctor", JSON.stringify([id, month]));
        const history = id === primaryDoctorId
          ? [`${String(Number(year) - 1).padStart(4, "0")}-12`, ...Object.keys(manifest.periods).filter(key => key < month)]
          : [previousMonth];
        for (const key of history) readPart("doctor", JSON.stringify([id, key]), false);
      }
      for (const group of new Set(groups)) readPart("group", group);
      for (const key of new Set(activityKeys)) readPart("activity", key, false);
      if (primaryDoctorId != null) readPart("primary", JSON.stringify([primaryDoctorId, month]));
      return { prepared };
    } catch (_) {
      return { prepared: null, needsRepair: true };
    }
  }

  write(year, sourceKey, prepared) {
    const parts = reportParts(prepared);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const source = this.source(year);
      if (sourceKey !== this.sourceKey(source, `${year}-12`)) {
        const error = new Error("Данные изменились во время подготовки отчётов");
        error.name = "ReportDataChangedError";
        throw error;
      }
      const periods = Object.fromEntries(source.months.filter(({ month_key }) => month_key.startsWith(year + "-"))
        .map(({ month_key }) => [month_key, this.sourceKey(source, month_key)]));
      const manifest = Buffer.from(JSON.stringify({ periods, partCount: parts.length }));
      this.db.prepare(`INSERT INTO report_calculations(year, source_hash, format_version, payload, updated_at) VALUES(?,?,?,?,?)
        ON CONFLICT(year) DO UPDATE SET source_hash=excluded.source_hash, format_version=excluded.format_version,
        payload=excluded.payload, updated_at=excluded.updated_at`).run(year, sourceKey, this.version, manifest, new Date().toISOString());
      this.db.prepare("DELETE FROM report_calculation_parts WHERE year=?").run(year);
      const insert = this.db.prepare("INSERT INTO report_calculation_parts(year, kind, subject, payload) VALUES(?,?,?,?)");
      for (const part of parts) insert.run(year, part.kind, part.subject, part.payload);
      this.db.exec("COMMIT");
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }
}

function preparePersistedReportYear({ databasePath, year, force = false }, onProgress = () => {}) {
  year = String(year);
  if (!/^\d{4}$/.test(year)) throw new Error("Некорректный год отчётов");
  const database = new DatabaseService(databasePath);
  try {
    const { source, version } = calculationSource();
    const store = new ReportCalculationStore(database.db, version);
    store.ensureSchema();
    onProgress({ stage: "load", completed: 0, total: 1, year });
    const { sourceKey, fromCache, snapshot } = readTransaction(database.db, () => {
      const inputs = store.source(year);
      const sourceKey = store.sourceKey(inputs, `${year}-12`);
      const fromCache = !force && store.isReady(year, sourceKey);
      return { sourceKey, fromCache, snapshot: fromCache ? null
        : database.loadSnapshotSelection({ monthKeys: inputs.months.map(row => row.month_key) }) };
    });
    if (!fromCache) {
      const context = vm.createContext({ window: {}, localStorage: { getItem() { return null; }, setItem() {} }, Intl, console });
      vm.runInContext(source, context);
      context.snapshot = snapshot || { settings: {}, doctors: {}, months: {} };
      context.year = year;
      context.progress = (completed, total) => onProgress({ stage: "calculate", completed, total, year });
      const prepared = vm.runInContext("DB=snapshot; clearMetricsCache(); compactPreparedReportYear(prepareSpecializationCalculations(year, progress))", context);
      onProgress({ stage: "save", completed: 0, total: 1, year });
      store.write(year, sourceKey, prepared);
    }
    onProgress({ stage: "ready", completed: 1, total: 1, year });
    return { ready: true, fromCache };
  } finally { database.close(); }
}

function readPreparedReport({ databasePath, selection }) {
  validatePeriod(selection.month);
  validatePeriod(selection.previousMonth);
  const db = new DatabaseSync(databasePath, { readOnly: true, timeout: 5000 });
  try {
    return readTransaction(db, () => {
      const revision = dataRevision(db);
      if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='report_calculation_parts' AND type='table'").get()) {
        return { prepared: null, dataRevision: revision };
      }
      const store = new ReportCalculationStore(db, calculationSource().version);
      return { ...store.readReport(selection.month.slice(0, 4), selection), dataRevision: revision };
    });
  } finally { db.close(); }
}

module.exports = { preparePersistedReportYear, readPreparedReport };
