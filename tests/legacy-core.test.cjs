"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const os = require("node:os");
const { webcrypto } = require("node:crypto");
const { File } = require("node:buffer");
const JSZip = require("../build/jszip.min.js");
const { DatabaseService } = require("../desktop/services/database.cjs");

const { validateMobilePublication, createMobilePublicationBundle, openMobileReportSession } = require("../desktop/services/mobile-publication-service.cjs");

const build = path.resolve(__dirname, "..", "build");

function createContext({ desktop = false, desktopAPI = null } = {}) {
  const savedSnapshots = [];
  const localSnapshots = [];
  const window = desktop || desktopAPI ? {
    desktopAPI: desktopAPI || {
      saveDatabase: async json => {
        savedSnapshots.push(json);
        return { months: 1, doctors: 1, imports: 0, schemaVersion: 1 };
      },
    },
  } : {};
  const context = vm.createContext({
    console,
    window,
    savedSnapshots,
    localSnapshots,
    document: { getElementById: () => null, createElement: () => ({ style: {} }), body: { appendChild: () => {} } },
    localStorage: { getItem: () => null, setItem: (_key, value) => localSnapshots.push(value) },
    indexedDB: {},
    navigator: {},
    confirm: () => true,
    setTimeout,
    clearTimeout,
    Blob,
    File,
    crypto: webcrypto,
    FileReader: class {},
    Intl,
  });
  for (const fileName of ["app-core.js", "app-parsers.js", "app-metrics.js"]) {
    vm.runInContext(fs.readFileSync(path.join(build, fileName), "utf8"), context, { filename: fileName });
  }
  const ui = fs.readFileSync(path.join(build, "app-ui.js"), "utf8");
  vm.runInContext(ui.slice(ui.indexOf("function clientBaseGroupLabel"), ui.indexOf("function clientBaseProfileDescription")), context);
  return context;
}

test("Admin doctor supplemental percentages use assigned quantities and the same client base", () => {
  const context = createContext();
  const ui = fs.readFileSync(path.join(build, "app-ui.js"), "utf8");
  vm.runInContext(ui.slice(ui.indexOf("function adminYearMonths"), ui.indexOf("function dynamicsHtml")), context);
  const values = vm.runInContext(`(() => {
    const r = { cross: { naz: { 1: { focus: { assigned: 8, resultQ: 3 } } } },
      akb: { primary: { total: 40, seg: { active: 10 }, groupAvailable: { active: true } } } };
    const values = [adminDoctorMetricPercent('nazFocusResult', r, {}), adminDoctorMetricPercent('akb', r, {})];
    r.cross.naz[1].focus.assigned = 0;
    r.akb.primary.groupAvailable.active = false;
    values.push(adminDoctorMetricPercent('nazFocusResult', r, {}), adminDoctorMetricPercent('akb', r, {}), adminDoctorMetricPercent('akb', null, {}));
    r.cross.naz[1].focus.assigned = 2;
    values.push(adminDoctorMetricPercent('nazFocusResult', r, {}));
    return values;
  })()`, context);
  assert.deepEqual(Array.from(values), [37.5, 25, null, null, null, 150]);
});

test("Admin September feedback preserves referral totals, item conversion, year gaps and unique profiles", () => {
  const context = createContext();
  const ui = fs.readFileSync(path.join(build, "app-ui.js"), "utf8");
  vm.runInContext(ui.slice(ui.indexOf("function adminYearMonths"), ui.indexOf("function dynamicsHtml")), context);
  const result = vm.runInContext(`(() => {
    DB.doctors = { d1: { name: 'Тестовый Косметолог', aliases: [], department: 'Косметология', specialization: 'Косметология', structureManual: true } };
    DB.settings.departmentUsesSpecializations['Косметология'] = true;
    DB.settings.departments['Косметология'] = ['Косметология', 'Эстетисты'];
    const p = DB.settings.depts['Косметология'];
    p.inheritReferralRevenuePolicy = false;
    p.referralRevenuePolicy = defaultReferralRevenuePolicy();
    p.overrides = {};
    DB.months = { '2026-01': emptyMonth(), '2026-12': emptyMonth() };
    for (const month of Object.values(DB.months)) {
      month.vyrabotka.d1 = { items: [
        { n: 'Процедура А', cat: '', sourceForm: 'Сотрудник', q: 1, sOwn: 1000, sRef: 0 },
        { n: 'Процедура А', cat: '', sourceForm: 'Направление', q: 2, sOwn: 200, sRef: 0 },
        { n: 'Процедура Б', cat: '', sourceForm: 'Направление', q: 1, sOwn: 300, sRef: 0 }
      ] };
      month.naznach.d1 = { '1': { items: [
        { n: 'Процедура А', a: 4, d: 1, sq: 1, ss: 200 },
        { n: 'Процедура Б', a: 2, d: 1, sq: 0, ss: 0 }
      ] } };
      month.kb.d1 = { '36': { clients: [{ patientId: 'synthetic-1', name: 'Тестовый Пациент', v: 4, r: 20, s: 1000 }] } };
    }
    const baseline = computeMetrics('d1', '2026-01');
    p.overrides['процедура а'] = { referralIncluded: false };
    normalizeProfiles();
    clearMetricsCache();
    const excluded = computeMetrics('d1', '2026-01');
    const persisted = DB.settings.depts['Косметология'].overrides['процедура а'].referralIncluded;
    const catalog = collectDeptItems('Косметология', DB.settings.depts['Косметология']);
    const year = adminDoctorDynamics('d1', '2026-12', 36);
    const base = adminClientBaseSeries('d1', '2026-12', 36);
    const buckets = adminReferralBuckets({
      'Профильные услуги': { s: 200, q: 2, includedS: 0, items: { A: { s: 200, q: 2 } } },
      'Другие услуги клиники': { s: 300, q: 1, includedS: 300, items: { B: { s: 300, q: 1 } } }
    });
    const policy = { referralRevenuePolicy: externalReferralRevenuePolicy(['Косметология']), overrides: { a: { referralIncluded: true } } };
    const forcedInclude = referralRevenueDecision(policy, 'Профильные услуги', 'Косметология', 'A').included;
    delete policy.overrides.a.referralIncluded;
    const resetInclude = referralRevenueDecision(policy, 'Профильные услуги', 'Косметология', 'A').included;
    return { baseline, excluded, persisted, catalogValue: catalog.find(x => x.n === 'Процедура А').override.referralIncluded,
      months: year.months, values: year.rows.find(row => row.key === 'sales').values,
      base: base.datasets.map(x => ({ label: x.label, data: x.data })),
      buckets, forcedInclude, resetInclude, specs: departmentSpecializations('Косметология'),
      conversion: appointmentItemConversion({ assigned: 4, done: 1, soldQ: 1, resultQ: 2 }),
      noDenominator: appointmentItemConversion({ assigned: 0, done: 1, soldQ: 0, resultQ: 1 }) };
  })()`, context);
  const x = JSON.parse(JSON.stringify(result));
  assert.equal(x.baseline.econ.refRevenue - x.excluded.econ.refRevenue, 200);
  assert.equal(x.baseline.econ.sales, x.excluded.econ.sales);
  assert.deepEqual(x.baseline.cross.naz[1].totals, x.excluded.cross.naz[1].totals);
  assert.equal(x.excluded.cross.refSumAll, 500);
  assert.equal(x.excluded.cross.refExcludedSum, 200);
  assert.equal(x.persisted, false);
  assert.equal(x.catalogValue, false);
  assert.equal(x.months.length, 12);
  assert.equal(x.months[0], '2026-01');
  assert.equal(x.months[11], '2026-12');
  assert.equal(x.values[1], null);
  assert.equal(x.base[0].data[0], 1);
  assert.equal(x.base[0].data[1], null);
  assert.deepEqual(Object.keys(x.buckets), ['Услуги']);
  assert.equal(x.buckets['Услуги'].s, 500);
  assert.equal(x.buckets['Услуги'].includedS, 300);
  assert.equal(x.forcedInclude, true);
  assert.equal(x.resetInclude, false);
  assert.deepEqual(x.specs, ['Косметология', 'Эстетисты']);
  assert.equal(x.conversion, '50%');
  assert.equal(x.noDenominator, '—');
});

test("four-group Admin history uses the selected exact window and retains old patients and missing months", () => {
  const context = createContext();
  const ui = fs.readFileSync(path.join(build, "app-ui.js"), "utf8");
  vm.runInContext(ui.slice(ui.indexOf("function adminYearMonths"), ui.indexOf("function dynamicsHtml")), context);
  const result = vm.runInContext(`(() => {
    DB.doctors = { d1: { name: 'Тест', department: 'Косметология', specialization: 'Косметология' } };
    DB.settings.depts['Косметология'].clientBasePartition = { loyalVisits: 3, activeM: 6, lostM: 12 };
    DB.months = { '2026-01': emptyMonth(), '2026-02': emptyMonth() };
    DB.months['2026-01'].kb.d1 = { 36: { clients: [
      { name: 'A', v: 3, r: 183 }, { name: 'B', v: 3, r: 184 },
      { name: 'C', v: 2, r: 365 }, { name: 'D', v: 2, r: 366 }, { name: 'E', v: 1, r: 1000 }
    ] }, 12: { clients: [{ name: 'Short', v: 3, r: 20 }] } };
    DB.months['2026-02'].kb.d1 = { 12: { clients: [{ name: 'Short', v: 3, r: 20 }] } };
    const series = adminClientBaseSeries('d1', '2026-12', 36);
    return { ...series, settings: clientBasePartitionSettings(DB.settings.depts['Косметология']) };
  })()`, context);
  const x = JSON.parse(JSON.stringify(result));
  assert.deepEqual(x.datasets.map(row => row.label), ['Активные лояльные', 'Лояльные спящие', 'Новые в риске', 'Потерянные']);
  assert.deepEqual(x.datasets.map(row => row.data[0]), [1, 1, 1, 2]);
  assert.equal(x.totals[0], 5);
  assert.ok(x.datasets.every(row => row.data[1] === null));
  assert.equal(x.totals[1], null);
  assert.equal(x.months.length, 12);
});

test("four groups cover every visit and recency boundary for all allowed month thresholds", () => {
  const context = createContext();
  vm.runInContext(`(() => {
    for (const loyalVisits of [2, 3, 6, 50]) for (let activeM = 1; activeM <= 36; activeM++) for (let lostM = 1; lostM <= 36; lostM++) for (const lostAnyVisits of [false, true]) {
      const profile = { clientBasePartition: { loyalVisits, activeM, lostM, lostAnyVisits } };
      const ages = [0, Math.round(activeM * 30.44), Math.round(activeM * 30.44) + 1, Math.round(lostM * 30.44), Math.round(lostM * 30.44) + 1, 1200, null, -1, Infinity];
      const clientRows = [0, 1, loyalVisits - 1, loyalVisits, loyalVisits + 1].flatMap(v => ages.map(r => ({ v, r, s: 10 })));
      const base = partitionClientBase({ clientRows }, profile);
      if (base.total !== clientRows.length || Object.values(base.seg).reduce((a,b) => a+b,0) !== base.total || base.clientRows.some(c => c.groups.length !== 1)) throw Error('Patient dropped or double counted');
      if (base.seg.lost < 1) throw Error('Lost patient disappeared');
      if (base.clientRows.some(c => c.provisional && ['active','lost'].includes(c.groups[0]))) throw Error('Unknown data presented as confirmed activity/loss');
    }
  })()`, context);
});

test("four-group settings survive snapshots, change boundaries and preserve legacy metrics", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    const profile = normalizeProfileRecord({ activeVisits: 4, activeM: 3, lostM: 18 });
    const original = clientBasePartitionSettings(profile);
    profile.clientBasePartition = { loyalVisits: 3, activeM: 6, lostM: 12, lostAnyVisits: true };
    const restored = normalizeProfileRecord(JSON.parse(JSON.stringify(profile)));
    const input = { clientRows: [{ v: 2, r: 100, s: 0 }, { v: 4, r: 200, s: 0 }, { v: 8, r: 700, s: 0 }, { v: 2, r: null, s: 0 }] };
    const before = partitionClientBase(input, profile);
    restored.clientBasePartition.loyalVisits = 2;
    restored.clientBasePartition.activeM = 9;
    restored.clientBasePartition.lostM = 24;
    const after = partitionClientBase(input, restored);
    return { original, restored: restored.clientBasePartition, before: before.seg, after: after.seg, unknown: before.provisional, legacy: [restored.activeVisits,restored.activeM,restored.lostM] };
  })()`, context);
  const x = JSON.parse(JSON.stringify(result));
  assert.deepEqual(x.original, { loyalVisits: 4, activeM: 3, lostM: 18, lostAnyVisits: false });
  assert.deepEqual(x.before, { active: 0, loyalSleep: 1, newRisk: 2, lost: 1 });
  assert.deepEqual(x.after, { active: 2, loyalSleep: 2, newRisk: 0, lost: 0 });
  assert.equal(x.unknown.newRisk, 1);
  assert.equal(x.restored.lostAnyVisits, true);
  assert.deepEqual(x.legacy, [4, 3, 18]);
});

test("saving four groups without old controls preserves legacy KPI results", () => {
  const context = createContext();
  const ui = fs.readFileSync(path.join(build, "app-ui.js"), "utf8");
  vm.runInContext(ui.slice(ui.indexOf("function saveDeptBasics()"), ui.indexOf("function saveDeptExpertise()")), context);
  const result = vm.runInContext(`(() => {
    DB.doctors = { d1: { name: 'Тест', dept: 'По умолчанию' } };
    const profile = DB.settings.depts['По умолчанию'] = normalizeProfileRecord({ activeVisits: 4, activeM: 3, lostM: 18, newRiskWithin: true });
    profile.clientBasePartition = { loyalVisits: 3, activeM: 6, lostM: 12, lostAnyVisits: true };
    DB.months = { '2026-01': emptyMonth() };
    DB.months['2026-01'].kb.d1 = { 36: { clients: [
      { name: 'A', v: 2, r: 100, s: 100 }, { name: 'B', v: 4, r: 200, s: 200 },
      { name: 'C', v: 8, r: 700, s: 300 }, { name: 'D', v: 2, r: null, s: 400 }
    ] } };
    const legacyBefore = kbSummary('d1', '2026-01', 36);
    const partitionBefore = partitionClientBase(legacyBefore, profile).seg;
    const fields = Object.fromEntries(Object.entries({
      cb_loyalVisits: '2', cb_activeM: '9', cb_lostM: '24',
      np_courseX: String(profile.courseX), np_courseM: String(profile.courseM),
      np_corePct: String(profile.corePct), np_pervichkaM: String(profile.pervichkaM),
      np_subdivisions: '', np_matchers: ''
    }).map(([id, value]) => [id, { value }]));
    fields.cb_lostAnyVisits = { checked: false };
    document.getElementById = id => fields[id] || null;
    curSetSpecialization = () => 'Тест';
    curSetProfile = () => profile;
    curSetProfileKind = () => 'специализации';
    const saved = [], errors = [];
    saveLocal = () => saved.push(JSON.parse(JSON.stringify(profile)));
    toast = (message, error) => { if (error) errors.push(message); };
    renderAll = () => clearMetricsCache();
    saveDeptBasics();
    const legacyAfter = kbSummary('d1', '2026-01', 36);
    const partitionAfter = partitionClientBase(legacyAfter, profile).seg;
    fields.cb_loyalVisits.value = '';
    saveDeptBasics();
    fields.cb_loyalVisits.value = '2'; fields.cb_lostAnyVisits.checked = true; fields.cb_lostM.value = '8';
    saveDeptBasics();
    return { partitionBefore, partitionAfter, saved, errors,
      legacyBefore: { seg: legacyBefore.seg, thresholds: legacyBefore.thresholds },
      legacyAfter: { seg: legacyAfter.seg, thresholds: legacyAfter.thresholds },
      legacyValues: [profile.activeVisits, profile.activeM, profile.lostM, profile.newRiskWithin],
      partition: profile.clientBasePartition };
  })()`, context);
  const x = JSON.parse(JSON.stringify(result));
  assert.deepEqual(x.partitionBefore, { active: 0, loyalSleep: 1, newRisk: 2, lost: 1 });
  assert.deepEqual(x.partitionAfter, { active: 2, loyalSleep: 2, newRisk: 0, lost: 0 });
  assert.deepEqual(x.legacyAfter, x.legacyBefore);
  assert.deepEqual(x.legacyValues, [4, 3, 18, true]);
  assert.deepEqual(x.partition, { loyalVisits: 2, activeM: 9, lostM: 24, lostAnyVisits: false });
  assert.equal(x.saved.length, 1);
  assert.deepEqual(x.saved[0].clientBasePartition, x.partition);
  assert.equal(x.errors.length, 2);
});

test("new-risk recency setting covers recent patients and preserves the old default", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    DB.doctors = { d1: { name: 'Тест', department: 'Косметология', specialization: 'Косметология' } };
    const p = DB.settings.depts['Косметология'];
    p.newRiskVisits = 2; p.newRiskM = 6;
    DB.months = { '2026-01': emptyMonth() };
    DB.months['2026-01'].kb.d1 = { 36: { clients: [
      { name: 'A', v: 1, r: 183, s: 0 }, { name: 'B', v: 2, r: 184, s: 0 }
    ] } };
    const old = kbSummary('d1', '2026-01', 36).clientRows.map(c => c.groups.includes('newRisk'));
    p.newRiskWithin = true;
    normalizeProfiles();
    const recent = kbSummary('d1', '2026-01', 36).clientRows.map(c => c.groups.includes('newRisk'));
    return { old, recent, saved: DB.settings.depts['Косметология'].newRiskWithin };
  })()`, context);
  assert.deepEqual(Array.from(result.old), [false, true]);
  assert.deepEqual(Array.from(result.recent), [true, false]);
  assert.equal(result.saved, true);
});

test("core date and doctor-name helpers preserve legacy behavior", () => {
  const context = createContext();
  assert.equal(vm.runInContext("normFio('Иванова Ёлка Петровна..')", context), "иванова елка петровна");
  assert.equal(vm.runInContext("prevMonthKey('2026-01')", context), "2025-12");
  assert.equal(vm.runInContext("periodMonths(extractPeriod('01.01.2026 - 31.03.2026'))", context), 3);
  assert.equal(vm.runInContext("isFullMonthPeriod(extractPeriod('01.01.2026 - 31.03.2026'))", context), true);
  assert.equal(vm.runInContext("isFullMonthPeriod(extractPeriod('02.01.2026 - 31.03.2026'))", context), false);
});

function loadMobilePublicationRenderer(context) {
  const uiSource = fs.readFileSync(path.join(build, "app-ui.js"), "utf8");
  const goalSource = uiSource.slice(
    uiSource.indexOf("function doctorGoalsSource"),
    uiSource.indexOf("function metricHighlight"),
  );
  const scoringSource = uiSource.slice(
    uiSource.indexOf("function scoringBenchmarkDefs"),
    uiSource.indexOf("function viewerAccessSettingsHtml"),
  );
  const colorSource = uiSource.slice(uiSource.indexOf("const DEVICE_COLORS"), uiSource.indexOf("/* Зеркальная выручка"))
    + uiSource.match(/const VEC_LINE_COLORS = [^;]+;/)[0];
  const clientBaseSource = uiSource.slice(uiSource.indexOf("function clientBaseGroupLabel"), uiSource.indexOf("function clientBaseProfileDescription"));
  const historySource = uiSource.slice(uiSource.indexOf("function doctorMetricDynamics"), uiSource.indexOf("function metricTrendMarkup"));
  const publicationSource = colorSource + clientBaseSource + goalSource + scoringSource + historySource + uiSource.slice(
    uiSource.indexOf("function mobilePublicationText"),
    uiSource.indexOf("function doctorMetricsHeaderHtml"),
  );
  vm.runInContext("const UI = { nazSlice: 1 };", context);
  vm.runInContext(publicationSource, context, { filename: "app-ui-mobile-publication.js" });
}

test("Admin builds a valid mobile publication from calculated metrics without patient rows", () => {
  const context = createContext();
  loadMobilePublicationRenderer(context);

  const publication = vm.runInContext(`(() => {
    DB.doctors = { d1: { name: 'Тестов Врач', aliases: [], dept: 'По умолчанию' } };
    DB.months = { '2026-01': emptyMonth() };
    DB.months['2026-01'].vyrabotka.d1 = { items: [] };
    DB.months['2026-01'].manual6.d1 = {
      prodoctorov: 4.9,
      napopravku: 4.8,
      doctu: 4.7,
      sberhealth: 4.9,
      nps: 82,
      reviews: 14
    };
    clearMetricsCache();
    return buildMobilePublication('d1', { '2026-01': [{
      scopeType: 'doctor', scopeId: 'd1', periodKey: '2026-01', blockKey: 'doctor.dynamics',
      status: 'published', bodyText: 'Сохранённый комментарий Viewer', authorName: 'Администратор',
      updatedAt: '2026-02-01T10:00:00.000Z'
    }] });
  })()`, context);
  const plain = JSON.parse(JSON.stringify(publication));
  const validated = validateMobilePublication(plain);
  const serialized = JSON.stringify(validated);

  assert.equal(validated.doctor.name, "Тестов Врач");
  assert.equal(validated.periods.length, 1);
  assert.equal(validated.periods[0].headlineMetrics.length, 5);
  assert.equal(validated.periods[0].vectors.length, 6);
  assert.equal(validated.periods[0].goals.length, 15);
  assert.deepEqual(validated.periods[0].dynamics.columns, ["Январь 2026"]);
  assert.equal(validated.periods[0].comments[0].text, "Сохранённый комментарий Viewer");
  assert.doesNotMatch(serialized, /"(?:patientId|patientName|clientRows|clients)"/);
});

test("mobile publication preserves preliminary score coverage, missing sources and unset goals", () => {
  const context = createContext();
  loadMobilePublicationRenderer(context);
  const result = vm.runInContext(`(() => {
    DB.doctors = { d1: { name: 'Бузина Врач', aliases: [], dept: 'Эндокринология' } };
    const specialization = DB.settings.depts['Эндокринология'];
    for (const key of Object.keys(specialization.scoring.enabled)) specialization.scoring.enabled[key] = key === 'v4';
    specialization.scoring.weights.v4 = 100;
    const own = doctorMetricSettingsFromProfile(profileForDoctor('d1'));
    for (const key of Object.keys(own.scoring.benchmarks)) own.scoring.benchmarks[key] = '';
    own.scoring.benchmarks.akbShare = 10;
    own.scoring.benchmarks.riskShare = 50;
    own.scoring.benchmarks.churn = 50;
    DB.doctors.d1.metricSettings = own;
    DB.months = { '2026-01': emptyMonth() };
    DB.months['2026-01'].vyrabotka.d1 = { items: [] };
    DB.months['2026-01'].kb.d1 = { '12': { clients: [{ name: 'Пациент', s: 100, v: 3, r: 20 }] } };
    clearMetricsCache();
    const metrics = computeMetrics('d1', '2026-01');
    return { metrics: { coverage: metrics.scores.coveragePct, preliminary: metrics.scores.preliminary },
      publication: buildMobilePublication('d1') };
  })()`, context);
  const plain = JSON.parse(JSON.stringify(result));
  validateMobilePublication(plain.publication);
  const period = plain.publication.periods[0];
  const unsetRevenueGoal = period.goals.find(goal => goal.key === "revenue");
  const v4 = period.vectors.find(vector => vector.id === "v4");

  assert.deepEqual(plain.metrics, { coverage: 66.7, preliminary: true });
  assert.equal(period.coverage, 66.7);
  assert.equal(period.preliminary, true);
  assert.ok(period.missing.includes("давность 3 года"));
  assert.equal(v4.coverage, 66.7);
  assert.equal(v4.preliminary, true);
  assert.deepEqual(plain.publication.methodologies, {
    score: "score-v1",
    clientBase: "report-partition-v1",
    adminViewerClientBase: "report-partition-v1",
  });
  assert.equal(v4.methodologyId, "report-partition-v1");
  assert.equal(v4.scoreMethodologyId, "legacy-overlap-v1");
  assert.match(v4.methodologyLabel, /Единые четыре группы/);
  assert.ok(v4.windows.every(window => window.methodologyId === "report-partition-v1"));
  assert.deepEqual({ target: unsetRevenueGoal.target, hasTarget: unsetRevenueGoal.hasTarget, progress: unsetRevenueGoal.progress },
    { target: "не задана", hasTarget: false, progress: 0 });
  assert.ok(period.vectors[4].sections[0].metrics.every(metric => !Object.prototype.hasOwnProperty.call(metric, "target")));
  assert.ok(period.vectors[5].sections[0].metrics.every(metric => !Object.prototype.hasOwnProperty.call(metric, "target")));
});

test("bulk mobile export follows Viewer report eligibility and keeps head-only access without empty reports", async () => {
  const context = createContext({ desktop: true });
  loadMobilePublicationRenderer(context);
  let exported;
  context.window.desktopAPI.exportMobilePublicationBundle = async payload => { exported = JSON.parse(JSON.stringify(payload)); return { canceled: false, doctors: 3 }; };
  context.window.desktopAPI.listComments = async ({ periodKey }) => [
    { scopeType: "doctor", scopeId: "real", periodKey, blockKey: "doctor.overview", status: "published", bodyText: "Комментарий к настоящему отчёту" },
    { scopeType: "doctor", scopeId: "manual", periodKey, blockKey: "doctor.overview", status: "published", bodyText: "Не создаёт выработку" },
    { scopeType: "doctor", scopeId: "real", periodKey, blockKey: "doctor.overview", status: "archived", bodyText: "Архивный" },
  ];
  const eligible = vm.runInContext(`(() => {
    DB.doctors = Object.fromEntries(['real', 'zero', 'technical', 'manual', 'head', 'inactive'].map(id => [id,
      { name: id, dept: 'По умолчанию', aliases: [] }]));
    DB.months = Object.fromEntries(['2026-01', '2026-02', '2026-03'].map(key => [key, emptyMonth()]));
    for (const key of Object.keys(DB.months)) DB.months[key].zapis.real = { created: 2, total: 2 };
    for (const key of ['2026-01', '2026-03']) DB.months[key].vyrabotka.real = { items: [{ n: 'Прием', cat: 'Приемы', q: 2, sOwn: 100, sRef: 0 }] };
    DB.months['2026-03'].vyrabotka.zero = { items: [] };
    DB.months['2026-03'].vyrabotka.inactive = { items: [] };
    DB.months['2026-03'].manual6.manual = { nps: 90, reviews: 5 };
    clearMetricsCache();
    return { technicalHasMetrics: Boolean(computeMetrics('technical', '2026-03')),
      viewer: Object.keys(DB.doctors).filter(id => doctorHasDashboardData(id, '2026-03')),
      mobile: Object.keys(DB.doctors).filter(id => mobilePublicationMonthKeys(id).length) };
  })()`, context);
  assert.equal(eligible.technicalHasMetrics, true, "common records import reproduces empty metrics for a technical account");
  assert.deepEqual(Array.from(eligible.mobile), Array.from(eligible.viewer));
  vm.runInContext(`const VIEWER_ACCESS = { doctors: Object.keys(DB.doctors).map(doctorId => ({ doctorId, active: doctorId !== 'inactive' })) };
    async function refreshViewerPublicationAccess() {}
    function toast(message, error) { if (error) throw new Error(message); }`, context);
  await vm.runInContext("exportAllMobilePublications()", context);
  assert.deepEqual(exported.publications.map(item => item.doctorId), ["real", "zero"]);
  assert.deepEqual(exported.publications[0].publication.periods.map(period => period.id), ["2026-03", "2026-01"]);
  assert.deepEqual(exported.publications[0].publication.periods[0].comments.map(item => item.text), ["Комментарий к настоящему отчёту"]);
  const bundle = createMobilePublicationBundle({ ...exported, credentials: { doctors: exported.recipients.map(item => ({
    doctorId: item.doctorId, pinCode: "2468", pinVersion: 1,
    headDepartments: item.doctorId === "head" ? [exported.publications[0].department] : [],
  })) } });
  assert.deepEqual(bundle.doctors.map(item => item.doctorId).sort(), ["head", "real", "zero"]);
  const head = openMobileReportSession(bundle, "head", "2468");
  assert.equal(head.owner.periods, 0);
  assert.deepEqual(head.reports.map(item => item.doctorId).sort(), ["real", "zero"]);
  assert.throws(() => head.readReport("technical"), /Нет доступа/);
  assert.equal(head.readReport("real").periods[0].comments[0].text, "Комментарий к настоящему отчёту");
});

test("mobile KPI history matches desktop calendar baselines, units and year-to-date averages", () => {
  const context = createContext();
  loadMobilePublicationRenderer(context);
  const result = vm.runInContext(`(() => {
    DB.doctors = { d1: { name: 'Тестовый врач', dept: 'По умолчанию', aliases: [] } };
    DB.months = Object.fromEntries(['2026-01', '2026-02', '2026-03', '2026-04'].map(key => [key, emptyMonth()]));
    for (const [key, count] of [['2026-01', 2], ['2026-03', 4], ['2026-04', 6]]) {
      DB.months[key].vyrabotka.d1 = { items: [{ n: 'Прием', cat: 'Приемы', q: count, sOwn: count * 100, sRef: 0 }] };
      DB.months[key].kb.d1 = { '1': { clients: Array.from({ length: count }, (_, i) => ({ id: 'private-' + i, name: 'PRIVATE PATIENT', v: 2, s: 100, r: 1 })) } };
      DB.months[key].manual6.d1 = { nps: count * 10, reviews: count };
    }
    DB.months['2026-02'].zapis.d1 = { created: 10, total: 10 };
    clearMetricsCache();
    return { publication: buildMobilePublication('d1'),
      canonical: doctorMetricDynamics('d1', '2026-04', rr => rr.traffic.patients) };
  })()`, context);
  const { publication, canonical } = JSON.parse(JSON.stringify(result));
  validateMobilePublication(publication);
  const [april, march] = publication.periods;
  assert.equal(canonical.prev, 4);
  assert.equal(canonical.avg, 4);
  assert.equal(canonical.count, 3);
  assert.equal(april.headlineMetrics[0].history[0].delta, "+50%");
  assert.equal(april.headlineMetrics[0].history[1].delta, "+50%");
  assert.match(april.headlineMetrics[0].history[1].value, /за 3 мес.: 4/);
  assert.equal(march.headlineMetrics[0].delta, "—");
  assert.match(march.headlineMetrics[0].history[0].value, /нет данных за Февраль/);
  assert.equal(march.overallDelta, null);
  assert.ok(march.vectors.every(vector => vector.delta === null));
  assert.equal(april.vectors[5].sections[0].metrics[1].history[0].delta, "+20 п.п.");
  assert.equal(april.vectors[5].sections[0].metrics[2].history[0].delta, "+2 шт.");
  assert.equal(april.headlineMetrics[2].history[0].delta, "без изменений");
  assert.doesNotMatch(JSON.stringify(publication), /private-|PRIVATE PATIENT/);

  const oldest = vm.runInContext(`(() => {
    for (const key of ['2026-05', '2026-06', '2026-07', '2026-08', '2026-09']) {
      DB.months[key] = emptyMonth(); DB.months[key].vyrabotka.d1 = { items: [] };
    }
    clearMetricsCache();
    return buildMobilePublication('d1').periods.at(-1);
  })()`, context);
  assert.equal(oldest.id, "2026-04");
  assert.notEqual(oldest.overallDelta, null, "baseline outside the six exported periods is retained");
  assert.equal(oldest.headlineMetrics[0].delta, "+50%");
});

test("mobile appointment tree aggregates full paths without double counting and preserves nomenclature", () => {
  const context = createContext();
  loadMobilePublicationRenderer(context);
  const result = vm.runInContext(`(() => {
    const counts = (assigned, done, soldQ) => ({ assigned, done, soldQ, resultQ: done + soldQ });
    const sourceGroups = [
      { path: ['Анализы', 'Лаборатория', 'Кровь'], ...counts(4, 2, 1), items: { 'Анализ А': counts(4, 2, 1) } },
      { path: ['Анализы', 'Лаборатория', 'Моча'], ...counts(2, 1, 0), items: { 'Анализ Б': counts(2, 1, 0) } },
      { path: ['Анализы', 'Лаборатория'], ...counts(1, 0, 2), items: { 'Прямая позиция': counts(1, 0, 2) } },
      { path: ['Другая клиника', 'Лаборатория'], ...counts(3, 0, 0), items: { 'Анализ А': counts(3, 0, 0) } },
      { path: ['Товары'], ...counts(0, 0, 4), items: { 'Товар': counts(0, 0, 4) } },
    ];
    const totals = counts(10, 3, 7);
    return { tree: mobilePublicationAppointmentTree({ sourceGroups, totals }),
      fallback: mobilePublicationAppointmentTree({ byType: { 'Товары': sourceGroups[4] }, totals }) };
  })()`, context);
  const { tree, fallback } = JSON.parse(JSON.stringify(result));
  assert.equal(tree[0].label, "Анализы");
  assert.deepEqual(tree[0].values.slice(0, 3), ["7", "3", "3"]);
  assert.equal(tree[0].children[0].children.length, 3);
  assert.equal(tree[0].children[0].children[0].children[0].label, "Анализ А");
  assert.equal(tree[0].children[0].children[2].values[3], "200%");
  assert.equal(tree[1].children[0].values[0], "3");
  assert.equal(tree[2].values[3], "—");
  assert.deepEqual(tree.at(-1).values, ["10", "3", "7", "100%"]);
  assert.equal(fallback[0].children[0].label, "Товар");
});

test("specialization, clinic, doctor and mobile dynamics cover January through the selected month", () => {
  const context = createContext();
  loadMobilePublicationRenderer(context);
  const actual = JSON.parse(JSON.stringify(vm.runInContext(`(() => {
    DB.doctors = { d1: { name: 'Тестов Врач', aliases: [], department: 'Косметология', specialization: 'Косметология', structureManual: true } };
    DB.months = Object.fromEntries(['2025-12', '2026-01', '2026-03', '2026-08', '2026-09', '2026-12'].map(key => [key, emptyMonth()]));
    for (const [key, month] of Object.entries(DB.months)) {
      month.vyrabotka.d1 = { items: [{ n: 'Приём', q: 1, sOwn: Number(key.slice(5)) * 100, sRef: 0 }] };
    }
    const summary = dynamics => ({ months: dynamics.months, ...dynamics.rows.find(row => row.key === 'sales') });
    const doctor = computeDoctorDynamics('d1', '2026-09');
    const result = {
      specialization: summary(computeDeptDynamics('2026-09', 'Косметология')),
      clinic: summary(computeDeptDynamics('2026-09', 'all')),
      doctor: summary(doctor),
      mobile: mobilePublicationHistoryCharts('d1', '2026-09', doctor).find(chart => chart.id === 'money'),
      december: summary(computeDeptDynamics('2026-12', 'all')),
      january: summary(computeDoctorDynamics('d1', '2026-01')),
    };
    delete DB.months['2026-01']; clearMetricsCache();
    result.lateStart = summary(computeDeptDynamics('2026-09', 'all'));
    return result;
  })()`, context)));
  const expectedMonths = Array.from({ length: 9 }, (_, index) => `2026-${String(index + 1).padStart(2, '0')}`);
  const expectedValues = [100, null, 300, null, null, null, null, 800, 900];
  for (const scope of [actual.specialization, actual.clinic, actual.doctor]) {
    assert.deepEqual(scope.months, expectedMonths);
    assert.deepEqual(scope.values, expectedValues);
    assert.equal(scope.prevKey, '2026-08');
    assert.equal(scope.delta, 12.5);
    assert.equal(scope.prevAvg, 400);
    assert.equal(scope.deltaAvg, 125);
  }
  assert.equal(actual.mobile.labels.length, 9);
  assert.deepEqual(actual.mobile.series[0].values, expectedValues);
  assert.equal(actual.december.months.length, 12);
  assert.deepEqual(actual.january.months, ['2026-01']);
  assert.equal(actual.january.prev, null);
  assert.deepEqual(actual.lateStart.months, expectedMonths);
  assert.deepEqual(actual.lateStart.values, [null, ...expectedValues.slice(1)]);
});

test("Admin, department and mobile dynamics preserve a fully absent calendar month", () => {
  const context = createContext();
  loadMobilePublicationRenderer(context);
  const result = vm.runInContext(`(() => {
    DB.doctors = { d1: { name: 'Тестов Врач', aliases: [], dept: 'По умолчанию' } };
    DB.months = Object.fromEntries(['2026-01', '2026-03', '2026-04'].map(key => [key, emptyMonth()]));
    for (const key of ['2026-01', '2026-03', '2026-04']) {
      DB.months[key].vyrabotka.d1 = { items: [
        { form: '', cat: 'Приемы', n: 'Прием врача', q: 2, sOwn: 12345.67, sRef: 0 },
        { form: '', cat: 'Анализы', n: 'Анализ крови', q: 3, sOwn: 0, sRef: 4321.98 },
      ] };
      DB.months[key].kb.d1 = { '1': { clients: [{ id: 'private-id', name: 'PRIVATE PATIENT', v: 2, s: 12345.67, r: 1 }] },
        '12': { clients: [{ id: 'private-id', name: 'PRIVATE PATIENT', v: 2, s: 12345.67, r: 1 }] } };
      DB.months[key].naznach.d1 = { '1': { items: [
        { n: 'Анализ крови', group: 'Анализы', groupPath: ['Анализы', 'Кровь'], a: 3, d: 2, sq: 0, ss: 0 }
      ] } };
    }
    clearMetricsCache();
    const publication = buildMobilePublication('d1');
    const dynamics = computeDoctorDynamics('d1', '2026-03');
    const charts = mobilePublicationHistoryCharts('d1', '2026-03', dynamics);
    const salesRow = dynamics.rows.find(row => row.key === 'sales');
    const departmentDynamics = computeDeptDynamics('2026-03', 'all');
    const departmentSales = departmentDynamics.rows.find(row => row.key === 'sales');
    const cardHistory = doctorMetricDynamics('d1', '2026-03', rr => rr.traffic.patients);
    return { publication, charts, expected: dynamics.rows.find(row => row.key === 'sales').values,
      own: vyrabotkaSummary('d1', '2026-03').ownSum, ref: vyrabotkaSummary('d1', '2026-03').refIncludedSum,
      calendar: { months: dynamics.months, prevKey: salesRow.prevKey, prev: salesRow.prev, delta: salesRow.delta,
        previousAverage: salesRow.prevAvg, averageKeys: salesRow.averageKeys },
      department: { months: departmentDynamics.months, prevKey: departmentSales.prevKey, delta: departmentSales.delta },
      cardHistory };
  })()`, context);
  const plain = JSON.parse(JSON.stringify(result));
  validateMobilePublication(plain.publication);
  const money = plain.charts.find(chart => chart.id === "money");
  assert.deepEqual(money.series[0].values, plain.expected);
  assert.equal(money.series[0].values[1], null);
  assert.equal(money.labels.length, 3);
  assert.equal(money.series[0].values[2], 12345.67);
  assert.deepEqual(plain.calendar.months, ["2026-01", "2026-02", "2026-03"]);
  assert.deepEqual(plain.calendar.averageKeys, ["2026-01"]);
  assert.equal(plain.calendar.prevKey, "2026-02");
  assert.equal(plain.calendar.prev, null);
  assert.equal(plain.calendar.delta, null);
  assert.equal(plain.calendar.previousAverage, 12345.67);
  assert.deepEqual(plain.department.months, ["2026-01", "2026-02", "2026-03"]);
  assert.equal(plain.department.prevKey, "2026-02");
  assert.equal(plain.department.delta, null);
  assert.deepEqual(plain.cardHistory.months, ["2026-01", "2026-02", "2026-03"]);
  assert.deepEqual(plain.cardHistory.values, [1, null, 1]);
  assert.equal(plain.cardHistory.prevKey, "2026-02");
  assert.equal(plain.cardHistory.prev, null);
  const marchPublication = plain.publication.periods.find(period => period.id === "2026-03");
  assert.deepEqual(marchPublication.dynamics.columns, ["Январь 2026", "Февраль 2026", "Март 2026"]);
  assert.equal(marchPublication.dynamics.rows.find(row => row.key === "sales").values[1], "·");
  assert.equal(marchPublication.dynamics.rows.find(row => row.key === "sales").delta, "—");
  const mirror = plain.charts.find(chart => chart.type === "mirror");
  assert.equal(mirror.series.filter(series => series.side === "own").reduce((sum, series) => sum + series.values[2], 0), plain.own);
  assert.equal(mirror.series.find(series => series.side === "ref").values[2], plain.ref);
  assert.equal(mirror.labels.length, 3);
  assert.ok(plain.publication.periods[0].vectors[1].sections[1].tree.length);
  assert.doesNotMatch(JSON.stringify(plain.publication), /private-id|PRIVATE PATIENT|"(?:patientId|patientName|clientRows|clients)"/);
});

test("client-base groups use B-F thresholds and may overlap", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    DB.doctors = { d1: { name: 'Тестов Врач', aliases: [], dept: 'По умолчанию' } };
    DB.months = { '2026-01': emptyMonth() };
    DB.months['2026-01'].kb.d1 = { '12': { clients: [
      { name: 'Лояльный Активный', s: 100, v: 5, r: 30 },
      { name: 'Новый Риск', s: 200, v: 2, r: 200 },
      { name: 'Лояльный Спящий', s: 300, v: 5, r: 300 },
      { name: 'Потерянный', s: 400, v: 1, r: 400 },
      { name: 'Без Давности', s: 500, v: 2, r: null }
    ] } };
    clearMetricsCache();
    const kb = kbSummary('d1', '2026-01', 12);
    return { seg: kb.seg, activeBase: kb.activeBase, loyalCount: kb.loyalCount, revenueAtRisk: kb.revenueAtRisk, rows: kb.clientRows, lostPct: kb.lostPct, sourceWindowComplete: kb.sourceWindowComplete, groupAvailable: kb.groupAvailable };
  })()`, context);
  const plain = JSON.parse(JSON.stringify(result));
  assert.deepEqual(
    { loyal: plain.seg.loyal, active: plain.seg.active, newRisk: plain.seg.newRisk, loyalSleep: plain.seg.loyalSleep, lost: plain.seg.lost, unknown: plain.seg.unknown },
    { loyal: 2, active: 1, newRisk: 2, loyalSleep: 1, lost: 1, unknown: 1 },
  );
  assert.equal(plain.activeBase, 1);
  assert.equal(plain.loyalCount, 2);
  assert.equal(plain.revenueAtRisk, 900);
  assert.equal(plain.sourceWindowComplete, true);
  assert.equal(plain.lostPct, 20);
  assert.deepEqual(plain.rows[0].groups, ["loyal", "active"]);
  assert.deepEqual(plain.rows[3].groups, ["newRisk", "lost"]);
});

test("every client-base group uses its own visit and duration thresholds", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    DB.doctors = { d1: { name: 'Тестов Врач', aliases: [], dept: 'По умолчанию' } };
    const p = DB.settings.depts['По умолчанию'];
    Object.assign(p, {
      loyalVisits: 6, loyalM: 12,
      activeVisits: 4, activeM: 2,
      newRiskVisits: 2, newRiskM: 6,
      sleepVisits: 4, sleepM: 6,
      lostVisits: 1, lostM: 12
    });
    DB.months = { '2026-01': emptyMonth() };
    DB.months['2026-01'].kb.d1 = { '12': { clients: [
      { name: 'Активный', s: 100, v: 5, r: 30 },
      { name: 'Спящий', s: 200, v: 5, r: 300 },
      { name: 'Риск', s: 300, v: 2, r: 400 },
      { name: 'Потерянный', s: 400, v: 1, r: 400 }
    ] } };
    const kb = kbSummary('d1', '2026-01', 12);
    return { seg: kb.seg, rows: kb.clientRows.map(row => ({ name: row.name, groups: row.groups })) };
  })()`, context);
  const plain = JSON.parse(JSON.stringify(result));
  assert.deepEqual(
    { loyal: plain.seg.loyal, active: plain.seg.active, newRisk: plain.seg.newRisk, loyalSleep: plain.seg.loyalSleep, lost: plain.seg.lost },
    { loyal: 0, active: 1, newRisk: 2, loyalSleep: 1, lost: 1 },
  );
  assert.deepEqual(plain.rows[1].groups, ["loyalSleep"]);
  assert.deepEqual(plain.rows[2].groups, ["newRisk"]);
  assert.deepEqual(plain.rows[3].groups, ["newRisk", "lost"]);
});

test("doctor visit coefficients use visits per unique patient for one and twelve months", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    DB.doctors = { d1: { name: 'Тестов Врач', aliases: [], dept: 'По умолчанию' } };
    DB.months = { '2026-01': emptyMonth() };
    DB.months['2026-01'].kb.d1 = {
      '1': { clients: [
        { name: 'Пациент Один', s: 100, v: 2, r: 10 },
        { name: 'Пациент Два', s: 200, v: 1, r: 20 }
      ] },
      '12': { clients: [
        { name: 'Пациент Один', s: 600, v: 6, r: 10 },
        { name: 'Пациент Два', s: 200, v: 2, r: 20 }
      ] }
    };
    clearMetricsCache();
    const metrics = computeMetrics('d1', '2026-01');
    return {
      monthly: metrics.traffic.freq,
      annual: metrics.loyalty.freq12,
      monthlyVisits: metrics.traffic.visits,
      monthlyPatients: metrics.traffic.patients
    };
  })()`, context);
  assert.equal(result.monthlyVisits, 3);
  assert.equal(result.monthlyPatients, 2);
  assert.equal(result.monthly, 1.5);
  assert.equal(result.annual, 4);
});

test("client-base period stays manual and exposes availability per group", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    const profile = { loyalVisits: 3, loyalM: 18, activeVisits: 3, activeM: 6, newRiskVisits: 2, newRiskM: 18, sleepVisits: 3, sleepM: 18, lostVisits: 2, lostM: 30 };
    return {
      required: clientBaseRequiredWindow(profile),
      twelveIsEnough: clientBaseWindowSufficient(12, profile),
      thirtySixIsEnough: clientBaseWindowSufficient(36, profile),
      twelveGroups: clientBaseGroupAvailability(12, profile),
      twentyFourGroups: clientBaseGroupAvailability(24, profile),
      selectedByDefault: recommendedClientBaseWindow([12, 24, 36], profile),
      selectedManually: recommendedClientBaseWindow([12, 24, 36], profile, 24),
    };
  })()`, context);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    required: 30,
    twelveIsEnough: false,
    thirtySixIsEnough: true,
    twelveGroups: { loyal: false, active: true, newRisk: false, loyalSleep: false, lost: false },
    twentyFourGroups: { loyal: true, active: true, newRisk: true, loyalSleep: true, lost: false },
    selectedByDefault: 12,
    selectedManually: 24,
  });
});

test("long-threshold groups are absent at 12 months and available at 36 months", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    DB.doctors = { d1: { name: 'Тестов Врач', aliases: [], dept: 'По умолчанию' } };
    const profile = DB.settings.depts['По умолчанию'];
    profile.newRiskM = 18;
    profile.sleepM = 18;
    profile.lostM = 18;
    profile.riskM = 18;
    DB.months = { '2026-01': emptyMonth() };
    DB.months['2026-01'].vyrabotka.d1 = { items: [] };
    const patient = { name: 'Потерянный Пациент', patientId: 'P-1', s: 1000, v: 2, r: 600 };
    DB.months['2026-01'].kb.d1 = { '12': { clients: [patient] } };
    clearMetricsCache();
    const shortDoctor = computeMetrics('d1', '2026-01');
    const shortAggregate = aggregateDeptMonth('2026-01', 'all');

    DB.months['2026-01'].kb.d1['36'] = { clients: [patient] };
    clearMetricsCache();
    const bothDoctor = computeMetrics('d1', '2026-01');
    return {
      short: {
        doctorWindow: shortDoctor.akb.primaryWin,
        lostAvailable: shortDoctor.akb.primary.groupAvailable.lost,
        lostCount: shortDoctor.akb.primary.seg.lost,
        aggregateBase: shortAggregate.akb.primary,
      },
      both: {
        primaryWindow: bothDoctor.akb.primaryWin,
        shortLostAvailable: bothDoctor.akb.wins[12].groupAvailable.lost,
        longLostAvailable: bothDoctor.akb.wins[36].groupAvailable.lost,
        shortLost: bothDoctor.akb.wins[12].seg.lost,
        longLost: bothDoctor.akb.wins[36].seg.lost,
      },
    };
  })()`, context);
  const plain = JSON.parse(JSON.stringify(result));
  assert.deepEqual(plain.short, {
    doctorWindow: 12,
    lostAvailable: false,
    lostCount: null,
    aggregateBase: null,
  });
  assert.deepEqual(plain.both, {
    primaryWindow: 12,
    shortLostAvailable: false,
    longLostAvailable: true,
    shortLost: null,
    longLost: 1,
  });
});

test("schedule durations preserve minutes after grouped thousands and Excel time values", () => {
  const context = createContext();
  const result = vm.runInContext(`[parseHoursMin('2 345:17'), parseHoursMin('2\\u00a0345:17'),
    parseHoursMin('2\\u202f345:17'), parseHoursMin('123:45:00'), parseHoursMin(0.5),
    parseHoursMin('1,5'), parseHoursMin(null)]`, context);
  assert.deepEqual(Array.from(result), [140717, 140717, 140717, 7425, 720, 90, null]);
});

test("schedule parser reads actual patient time under the grouped header in both layouts", () => {
  const context = createContext();
  for (const graphColumn of [4, 5]) {
    const rows = [
      ['Параметры:', null, 'Период: 01.08.2025 - 31.08.2025'],
      ['Сотрудник', null, null, 'Специализация', null, null, 'Время работы с пациентом', null, null,
        'Загруженность по данным выработки', null, 'Загруженность по журналу записи'],
      [null, null, null, null, null, null, 'Норма', 'Факт', 'Факт. время услуг к норме, %',
        'Нормативная загруженность по выработке, %', 'Фактическая загруженность по выработке, %',
        'Занято заявками', 'Занятость расписания, %', 'Занято заявками, вкл. не выполненные',
        'Занятость расписания, вкл. не выполненные, %'],
      ['Тестов Врач', null, null, 'Терапия', null, null, '75:30', '4:15', null, null, null, '60:00', 60, '65:00', 65],
      ['Примеров Врач', null, null, '', null, null, '2 345:17', null, null, null, null, '50:00', 50, '55:00', 55],
      ['Итого', null, null, '', null, null, '2 420:47', '4:15'],
    ];
    rows[1][graphColumn] = 'Продолжительность по графику';
    rows[3][graphColumn] = '100:00';
    rows[4][graphColumn] = '100:00';
    context.scheduleRows = rows;
    const result = vm.runInContext(`(() => {
      const parsed = parseProstoy(scheduleRows);
      DB.doctors = { d1: { name: 'Тестов Врач', aliases: [], dept: 'По умолчанию' } };
      DB.months = { '2025-08': emptyMonth() };
      DB.months['2025-08'].prostoy.d1 = parsed.perDoc[0];
      clearMetricsCache();
      return { type: detectReportType(scheduleRows), month: periodMonthKey(extractHeaderInfo(scheduleRows).period),
        records: parsed.perDoc, schedule: computeMetrics('d1', '2025-08').loyalty.sched };
    })()`, context);
    assert.equal(result.type, 'prostoy');
    assert.equal(result.month, '2025-08');
    assert.equal(result.records.length, 2);
    assert.equal(result.records[0].normaMin, 6000);
    assert.equal(result.records[0].factMin, 255);
    assert.equal(result.records[1].factMin, null, 'blank actual time must not become normative time');
    assert.equal(result.schedule.pct, 60);
    assert.equal(result.schedule.factPct, 4.25);
    assert.equal(result.schedule.gapMin, 3345);
    assert.equal(result.records[0].zayavkiNvMin, 3900);
    assert.equal(result.records[0].schedNvPct, 65);
    rows[2][6] = 'Факт';
    rows[2][7] = 'Норма';
    assert.equal(vm.runInContext('parseProstoy(scheduleRows).perDoc[1].factMin', context), 140717,
      'actual time follows the subheading, including grouped hours');
  }
});

test("schedule parser keeps legacy patient-time columns without norm/actual subheadings", () => {
  const context = createContext();
  const result = vm.runInContext(`parseProstoy([
    ['Сотрудник', null, null, 'Специализация', null, 'Продолжительность по графику', 'Время работы с пациентом'],
    [],
    ['Тестов Врач', null, null, 'Терапия', null, '100:00', '25:00']
  ])`, context);
  assert.equal(result.perDoc[0].normaMin, 6000);
  assert.equal(result.perDoc[0].factMin, 1500);
});

test("client-base parser preserves patient identity for operational lists", () => {
  const context = createContext();
  const result = vm.runInContext(`parseKB([
    ['№ п/п', 'Клиент', 'ID', null, 'Сумма', 'Количество посещений', null, null, 'Давность'],
    [1, 'Иванова Анна', 'P-42', null, 1500, 3, null, null, 45]
  ], { otborName: 'Тестов Врач' })`, context);
  const plain = JSON.parse(JSON.stringify(result));
  assert.equal(plain.clients[0].name, "Иванова Анна");
  assert.equal(plain.clients[0].patientId, "P-42");
});

test("doctor work parser adds 'По направлению' to own work and keeps 'Направление' as colleague work", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    const info = { otborName: 'Пан Константин Александрович' };
    const aprilRows = [
      ['Форма участия', null, null, null, null, 'Количество', 'Сумма'],
      ['Сотрудник'],
      ['Специализация', null, null, 'Номенклатура'],
      [null, null, null, null, null, 87, 472318],
      ['Пан Константин Александрович', null, null, null, null, 38, 263953],
      ['Услуги', null, null, null, null, 38, 263953],
      ['Приемы', null, null, 'Прием кардиолога', null, 23, 153200],
      ['Функциональная диагностика', null, null, 'ЭхоКГ', null, 10, 69840],
      ['Функциональная диагностика', null, null, 'Велоэргометрия', null, 2, 22000],
      ['Товар', null, null, null, null, 3, 18913],
      ['Аптека', null, null, 'Кардиологический БАД', null, 3, 18913],
      ['Направление', null, null, null, null, 38, 168365],
      ['Пан Константин Александрович', null, null, null, null, 38, 168365],
      ['Услуги', null, null, null, null, 38, 168365],
      ['Товары', null, null, 'Направление на товар', null, 5, 20000],
      ['Приемы', null, null, 'Прием гинеколога', null, 1, 0],
      ['Приемы', null, null, 'Повторный прием кардиолога', null, 9, 0],
      ['Анализы', null, null, 'Назначения сотрудника коллегам', null, 23, 148365],
      ['По направлению', null, null, null, null, 11, 40000],
      ['Пан Константин Александрович', null, null, null, null, 11, 40000],
      ['Услуги', null, null, null, null, 11, 40000],
      ['Приемы', null, null, 'Прием кардиолога по направлению', null, 11, 40000],
      ['Итого', null, null, null, null, 87, 472318]
    ];
    const april = parseVyrabotka(aprilRows, info, {});

    const juneRows = [
      ['Форма участия'],
      ['Сотрудник'],
      ['Специализация'],
      ['Номенклатура', null, null, null, null, 'Количество', 'Сумма услуги', 'Сумма товары', 'Сумма услуги прочее участие', 'Сумма товары прочее участие'],
      ['Пан Константин Александрович', null, null, null, null, 87, 453405, 18913, 0, 0],
      ['ООО Клиника', null, null, null, null, 87, 453405, 18913, 0, 0],
      [null, null, null, null, null, 38, 245040, 18913, 0, 0],
      ['Приемы', null, null, null, null, 23, 153200, 0, 0, 0],
      ['Прием кардиолога (001)', null, null, null, null, 23, 153200, 0, 0, 0],
      ['Функциональная диагностика', null, null, null, null, 12, 91840, 0, 0, 0],
      ['ЭхоКГ (002)', null, null, null, null, 10, 69840, 0, 0, 0],
      ['Велоэргометрия (003)', null, null, null, null, 2, 22000, 0, 0, 0],
      ['Аптека', null, null, null, null, 3, 0, 18913, 0, 0],
      ['Кардиологический БАД (004)', null, null, null, null, 3, 0, 18913, 0, 0],
      ['Направление', null, null, null, null, 38, 168365, 0, 0, 0],
      ['Приемы', null, null, null, null, 38, 168365, 0, 0, 0],
      ['Направление на товар (005)', null, null, null, null, 5, 20000, 0, 0, 0],
      ['Прием гинеколога (006)', null, null, null, null, 1, 0, 0, 0, 0],
      ['Повторный прием кардиолога (007)', null, null, null, null, 9, 0, 0, 0, 0],
      ['Назначения сотрудника коллегам (008)', null, null, null, null, 23, 148365, 0, 0, 0],
      ['По направлению', null, null, null, null, 11, 40000, 0, 0, 0],
      ['Приемы', null, null, null, null, 11, 40000, 0, 0, 0],
      ['Прием кардиолога по направлению (009)', null, null, null, null, 11, 40000, 0, 0, 0],
      ['Итого', null, null, null, null, 87, 453405, 18913, 0, 0]
    ];
    const juneWs = { '!rows': [
      {}, {}, {}, {}, { level: 0 }, { level: 1 }, { level: 2 }, { level: 3 }, { level: 4 },
      { level: 3 }, { level: 4 }, { level: 4 }, { level: 3 }, { level: 4 },
      { level: 2 }, { level: 3 }, { level: 4 }, { level: 4 }, { level: 4 }, { level: 4 },
      { level: 2 }, { level: 3 }, { level: 4 }, { level: 0 }
    ] };
    const june = parseVyrabotka(juneRows, info, juneWs);

    DB.doctors = { d1: { name: 'Пан Константин Александрович', aliases: [], dept: 'По умолчанию' } };
    DB.months = { '2026-06': emptyMonth() };
    DB.months['2026-06'].vyrabotka.d1 = { items: april.items };
    clearMetricsCache();
    const summary = vyrabotkaSummary('d1', '2026-06');
    DB.months['2026-06'].vyrabotka.d1 = {
      items: april.items.map(({ sourceForm, ...item }) => item)
    };
    clearMetricsCache();
    const legacySummary = vyrabotkaSummary('d1', '2026-06');
    return { april, june, summary, legacySummary };
  })()`, context);
  const plain = JSON.parse(JSON.stringify(result));
  for (const parsed of [plain.april, plain.june]) {
    assert.equal(parsed.checked, true);
    assert.deepEqual(parsed.items.map(item => item.form), ["", "", "", "", "", "", "", "", ""]);
    assert.deepEqual(parsed.items.map(item => item.sourceForm), [
      "Сотрудник", "Сотрудник", "Сотрудник", "Сотрудник",
      "Направление", "Направление", "Направление", "Направление", "По направлению",
    ]);
    assert.deepEqual(parsed.items.map(item => item.q), [23, 10, 2, 3, 5, 1, 9, 23, 11]);
    assert.deepEqual(parsed.items.map(item => item.sOwn), [153200, 69840, 22000, 18913, 0, 0, 0, 0, 40000]);
    assert.deepEqual(parsed.items.map(item => item.sRef), [0, 0, 0, 0, 20000, 0, 0, 148365, 0]);
  }
  for (const summary of [plain.summary, plain.legacySummary]) {
    assert.deepEqual(
      { ownSum: summary.ownSum, ownQty: summary.ownQty, refSum: summary.refSum, refQty: summary.refQty, assistSum: summary.assistSum },
      { ownSum: 303953, ownQty: 49, refSum: 168365, refQty: 38, assistSum: 0 },
    );
    assert.equal(summary.byGroup["Гинекологические процедуры"], undefined);
    assert.equal(summary.byGroup["Приемы"].q, 34);
  }
});

test("legacy doctor work recalculates 'По направлению' as own revenue", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    DB.doctors = { d1: { name: 'Тестов Врач', aliases: [], dept: 'По умолчанию' } };
    DB.months = { '2026-06': emptyMonth() };
    DB.months['2026-06'].vyrabotka.d1 = { items: [
      { form: '', cat: 'Диагностика', n: 'Собственная услуга', q: 1, sOwn: 100, sRef: 0 },
      { form: '', cat: 'Диагностика', n: 'Направленная услуга 1', q: 1, sOwn: 0, sRef: 70 },
      { form: '', cat: 'Диагностика', n: 'Направленная услуга 2', q: 1, sOwn: 0, sRef: 30 },
      { form: 'По направлению', cat: 'Кардиология приемы', n: 'Консультация', q: 4, sOwn: 0, sRef: 0 },
      { form: 'По направлению', cat: 'Приемы', n: 'Выполненная услуга 1', q: 3, sOwn: 0, sRef: 400 },
      { form: 'По направлению', cat: 'Приемы', n: 'Выполненная услуга 2', q: 2, sOwn: 0, sRef: 200 }
    ] };
    DB.months['2026-06'].kb.d1 = { '1': { clients: [
      { name: 'Пациент 1', s: 1, v: 1, r: 1 },
      { name: 'Пациент 2', s: 1, v: 1, r: 1 },
      { name: 'Пациент 3', s: 1, v: 1, r: 1 },
      { name: 'Пациент 4', s: 1, v: 1, r: 1 },
      { name: 'Пациент 5', s: 1, v: 1, r: 1 },
      { name: 'Пациент 6', s: 1, v: 1, r: 1 },
      { name: 'Пациент 7', s: 1, v: 1, r: 1 },
      { name: 'Пациент 8', s: 1, v: 1, r: 1 },
      { name: 'Пациент 9', s: 1, v: 1, r: 1 },
      { name: 'Пациент 10', s: 1, v: 1, r: 1 }
    ] } };
    clearMetricsCache();
    const metrics = computeMetrics('d1', '2026-06');
    return {
      ownSum: metrics.econ.sales,
      ownQty: metrics.extras.vy.ownQty,
      refSum: metrics.econ.refRevenue,
      refQty: metrics.extras.vy.refQty,
      avgClient: metrics.econ.avgClient,
      assistSum: metrics.econ.assistSum
    };
  })()`, context);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    ownSum: 700,
    ownQty: 10,
    refSum: 100,
    refQty: 2,
    avgClient: 70,
    assistSum: 0,
  });
});

test("appointments parser supports flat and deeply grouped 1C reports", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    const header = [
      ['Направивший врач', null, null, null, null, null, null, null, 'Количество назначено', 'Количество выполнено', 'Продажи', null],
      ['Номенклатура/Специализация', null, null, null, null, null, null, null, null, null, 'Количество', 'Сумма'],
      ['Документ', null, null, 'Клиент', null, 'Направивший врач', 'Врач - исполнитель', 'Номенклатура']
    ];
    const info = { otborName: 'Пан Константин Александрович' };
    const flatRows = header.concat([
      ['Пан Константин Александрович', null, null, null, null, null, null, null, 3, 1, 2, 1500],
      ['Анализ крови', null, null, null, null, null, null, null, 2, 1, 1, 1000],
      ['Прием 1', null, null, 'Пациент 1', null, 'Пан Константин Александрович', null, 'Анализ крови', 2, 1, 1, 1000],
      ['УЗИ сердца', null, null, null, null, null, null, null, 1, 0, 1, 500],
      ['Прием 2', null, null, 'Пациент 2', null, 'Пан Константин Александрович', null, 'УЗИ сердца', 1, 0, 1, 500],
      ['Итого', null, null, null, null, null, null, null, 3, 1, 2, 1500]
    ]);
    const flatWs = { '!rows': [null, null, null, {}, { level: 1 }, { level: 2 }, { level: 1 }, { level: 2 }] };

    const groupedRows = header.concat([
      ['Пан Константин Александрович', null, null, null, null, null, null, null, 3, 1, 2, 1500],
      ['Клиника', null, null, null, null, null, null, null, 3, 1, 2, 1500],
      ['Диагностика', null, null, null, null, null, null, null, 3, 1, 2, 1500],
      ['Лаборатория', null, null, null, null, null, null, null, 2, 1, 1, 1000],
      ['Анализ крови', null, null, null, null, null, null, null, 2, 1, 1, 1000],
      ['Прием 1', null, null, 'Пациент 1', null, 'Пан Константин Александрович', null, 'Анализ крови', 2, 1, 1, 1000],
      ['Инструментальная диагностика', null, null, null, null, null, null, null, 1, 0, 1, 500],
      ['Прием 2', null, null, 'Пациент 2', null, 'Пан Константин Александрович', null, 'УЗИ сердца', 1, 0, 1, 500],
      ['Итого', null, null, null, null, null, null, null, 3, 1, 2, 1500]
    ]);
    const groupedWs = { '!rows': [null, null, null, {}, { level: 1 }, { level: 2 }, { level: 3 }, { level: 4 }, { level: 5 }, { level: 3 }, { level: 4 }] };

    const flat = parseNaznacheniya(flatRows, info, flatWs);
    const grouped = parseNaznacheniya(groupedRows, info, groupedWs);
    DB.doctors = { d1: { name: 'Пан Константин Александрович', aliases: [], dept: 'По умолчанию' } };
    DB.months = { '2026-01': emptyMonth() };
    DB.months['2026-01'].naznach.d1 = { '1': { items: grouped.items.concat([
      { n: 'Номенклатура без группы', a: 1, d: 0, sq: 0, ss: 0, goods: false, groupPath: [] }
    ]) } };
    const summary = naznachSummary('d1', '2026-01', 1);
    return { flat, grouped, sourceGroups: summary.sourceGroups };
  })()`, context);
  const plain = JSON.parse(JSON.stringify(result));
  const withoutGroupPath = items => items.map(({ groupPath, ...item }) => item);
  assert.deepEqual(withoutGroupPath(plain.flat.items), withoutGroupPath(plain.grouped.items));
  assert.deepEqual(plain.grouped.items.map(item => item.n), ["Анализ крови", "УЗИ сердца"]);
  assert.deepEqual(plain.flat.items.map(item => item.groupPath), [[], []]);
  assert.deepEqual(plain.grouped.items.map(item => item.groupPath), [
    ["Клиника", "Диагностика", "Лаборатория"],
    ["Клиника", "Диагностика", "Инструментальная диагностика"],
  ]);
  assert.deepEqual(plain.sourceGroups.map(group => group.path), [
    ...plain.grouped.items.map(item => item.groupPath),
    ["Без вида услуги / специализации в исходном отчёте"],
  ]);
  assert.deepEqual(plain.sourceGroups.map(group => Object.keys(group.items)), [
    ["Анализ крови"], ["УЗИ сердца"], ["Номенклатура без группы"],
  ]);
  assert.equal(plain.sourceGroups.reduce((sum, group) => sum + group.assigned, 0), 4);
  assert.equal(plain.flat.checked, true);
  assert.equal(plain.grouped.checked, true);
});

test("appointments parser marks nomenclature inside the 1C goods group", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    const rows = [
      ['Направивший врач', null, null, null, null, null, null, null, 'Количество назначено', 'Количество выполнено', 'Продажи', null],
      ['Номенклатура/Специализация', null, null, null, null, null, null, null, null, null, 'Количество', 'Сумма'],
      ['Документ', null, null, 'Клиент', null, 'Направивший врач', 'Врач - исполнитель', 'Номенклатура'],
      ['Пан Константин Александрович', null, null, null, null, null, null, null, 3, 2, 1, 500],
      ['Товары (00000000334)', null, null, null, null, null, null, null, 3, 2, 1, 500],
      ['Аптека МДЛП', null, null, null, null, null, null, null, 3, 2, 1, 500],
      ['Кардиологический БАД', null, null, null, null, null, null, null, 3, 2, 1, 500],
      ['Оказание услуг 1', null, null, 'Пациент', null, 'Пан Константин Александрович', null, 'Кардиологический БАД', 3, 2, 1, 500],
      ['Итого', null, null, null, null, null, null, null, 3, 2, 1, 500]
    ];
    const ws = { '!rows': [null, null, null, {}, { level: 1 }, { level: 2 }, { level: 3 }, { level: 4 }] };
    return parseNaznacheniya(rows, { otborName: 'Пан Константин Александрович' }, ws);
  })()`, context);
  const plain = JSON.parse(JSON.stringify(result));
  assert.equal(plain.checked, true);
  assert.equal(plain.items.length, 1);
  assert.equal(plain.items[0].goods, true);
  assert.equal(plain.items[0].d, 2);
});

test("flat 1C appointments group product nomenclature by code and keep completed services", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    const rows = [
      ['Направивший врач', null, null, null, null, null, null, null, 'Количество назначено', 'Количество выполнено', 'Продажи', null],
      ['Номенклатура/Специализация', null, null, null, null, null, null, null, null, null, 'Количество', 'Сумма'],
      ['Документ', null, null, 'Клиент', null, 'Направивший врач', 'Врач - исполнитель', 'Номенклатура'],
      ['Бузина Екатерина Олеговна', null, null, null, null, null, null, null, 12, 1, 4, 400],
      ['Омега БАД (СЛ000000001)', null, null, null, null, null, null, null, 3, 0, 2, 200],
      ['Оказание услуг 1', null, null, 'Пациент 1', null, 'Бузина Екатерина Олеговна', null, 'Омега БАД (СЛ000000001)', 3, 0, 2, 200],
      ['УЗИ услуга (СЛ000000002)', null, null, null, null, null, null, null, 2, 1, 1, 100],
      ['Оказание услуг 2', null, null, 'Пациент 2', null, 'Бузина Екатерина Олеговна', null, 'УЗИ услуга (СЛ000000002)', 2, 1, 1, 100],
      ['Препарат старой серии (О04)', null, null, null, null, null, null, null, 3, 0, 1, 100],
      ['Оказание услуг 3', null, null, 'Пациент 3', null, 'Бузина Екатерина Олеговна', null, 'Препарат старой серии (О04)', 3, 0, 1, 100],
      ['Онлайн консультация врача (СЛ000000003)', null, null, null, null, null, null, null, 2, 0, 0, 0],
      ['Оказание услуг 4', null, null, 'Пациент 4', null, 'Бузина Екатерина Олеговна', null, 'Онлайн консультация врача (СЛ000000003)', 2, 0, 0, 0],
      ['Раствор для приема внутрь (СЛ000000004)', null, null, null, null, null, null, null, 1, 0, 0, 0],
      ['Оказание услуг 5', null, null, 'Пациент 5', null, 'Бузина Екатерина Олеговна', null, 'Раствор для приема внутрь (СЛ000000004)', 1, 0, 0, 0],
      ['Смузи Teo Green (СЛ000000005)', null, null, null, null, null, null, null, 1, 0, 0, 0],
      ['Оказание услуг 6', null, null, 'Пациент 6', null, 'Бузина Екатерина Олеговна', null, 'Смузи Teo Green (СЛ000000005)', 1, 0, 0, 0],
      ['Итого', null, null, null, null, null, null, null, 12, 1, 4, 400]
    ];
    const ws = { '!rows': [null, null, null, {}, { level: 1 }, { level: 2 }, { level: 1 }, { level: 2 }, { level: 1 }, { level: 2 }, { level: 1 }, { level: 2 }, { level: 1 }, { level: 2 }, { level: 1 }, { level: 2 }] };
    const parsed = parseNaznacheniya(rows, { otborName: 'Бузина Екатерина Олеговна' }, ws);
    DB.doctors = { d1: { name: 'Бузина Екатерина Олеговна', aliases: [], dept: 'По умолчанию' } };
    DB.months = { '2026-01': emptyMonth() };
    DB.months['2026-01'].naznach.d1 = { '1': { items: parsed.items.map(item => ({ ...item, goods: false })) } };
    const summary = naznachSummary('d1', '2026-01', 1);
    return {
      parsed,
      summary,
      directChecks: {
        massageService: isNaznachGoodsNomenclature('Массаж антицеллюлитный 60 минут (СЛ000005234)', 0),
        ultrasoundService: isNaznachGoodsNomenclature('Ультразвуковое исследование органов малого таза (СЛ000010614)', 0),
        smoothieProduct: isNaznachGoodsNomenclature('Смузи Teo Green (СЛ000000005)', 0)
      }
    };
  })()`, context);
  const plain = JSON.parse(JSON.stringify(result));
  assert.equal(plain.parsed.checked, true);
  assert.deepEqual(plain.parsed.items.map(item => item.goods), [true, false, true, false, true, true]);
  assert.deepEqual(plain.directChecks, { massageService: false, ultrasoundService: false, smoothieProduct: true });
  assert.deepEqual(
    { assigned: plain.summary.totals.assigned, done: plain.summary.totals.done, soldQ: plain.summary.totals.soldQ, resultQ: plain.summary.totals.resultQ },
    { assigned: 12, done: 1, soldQ: 4, resultQ: 5 },
  );
  assert.deepEqual(
    { assigned: plain.summary.byType["Товары"].assigned, done: plain.summary.byType["Товары"].done, soldQ: plain.summary.byType["Товары"].soldQ, resultQ: plain.summary.byType["Товары"].resultQ },
    { assigned: 8, done: 0, soldQ: 3, resultQ: 3 },
  );
});

test("score coverage requires exact windows and blocks incomplete ranking", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    DB.doctors = { d1: { name: 'Бузина Врач', aliases: [] } };
    const specialization = DB.settings.depts['Эндокринология'];
    for (const key of Object.keys(specialization.scoring.enabled)) specialization.scoring.enabled[key] = key === 'v4';
    specialization.scoring.weights.v4 = 100;
    const own = doctorMetricSettingsFromProfile(profileForDoctor('d1'));
    for (const key of Object.keys(own.scoring.benchmarks)) own.scoring.benchmarks[key] = '';
    own.scoring.benchmarks.akbShare = 10;
    own.scoring.benchmarks.riskShare = 50;
    own.scoring.benchmarks.churn = 50;
    DB.doctors.d1.metricSettings = own;
    DB.months = { '2026-01': emptyMonth() };
    const clients = [{ name: 'Пациент', s: 100, v: 3, r: 20 }];
    DB.months['2026-01'].kb.d1 = { '12': { clients } };
    clearMetricsCache();
    const incomplete = computeMetrics('d1', '2026-01');
    DB.months['2026-01'].kb.d1['36'] = { clients };
    clearMetricsCache();
    const complete = computeMetrics('d1', '2026-01');
    return {
      incomplete: { coverage: incomplete.scores.coveragePct, eligible: incomplete.scores.rankEligible, churn: incomplete.akb.churn36 },
      complete: { coverage: complete.scores.coveragePct, eligible: complete.scores.rankEligible, churn: complete.akb.churn36 }
    };
  })()`, context);
  assert.equal(result.incomplete.coverage, 66.7);
  assert.equal(result.incomplete.eligible, false);
  assert.equal(result.incomplete.churn, null);
  assert.equal(result.complete.coverage, 100);
  assert.equal(result.complete.eligible, true);
  assert.equal(result.complete.churn, 0);
});

test("course treatment uses an exact window and own 1C records are a visit percentage", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    DB.doctors = { d1: { name: 'Тестов Врач', aliases: [], dept: 'По умолчанию' } };
    DB.months = { '2026-01': emptyMonth() };
    DB.months['2026-01'].kb.d1 = { '1': { clients: [{ name: 'Пациент', s: 100, v: 10, r: 1 }] }, '12': { clients: [{ name: 'Пациент', s: 100, v: 10, r: 1 }] } };
    DB.months['2026-01'].prostoy.d1 = { normaMin: 600, zayavkiMin: 480, factMin: 420 };
    DB.months['2026-01'].zapis.d1 = { zapis: 2 };
    clearMetricsCache();
    const withoutExact = computeMetrics('d1', '2026-01');
    DB.months['2026-01'].kb.d1['6'] = { clients: [{ name: 'Пациент', s: 100, v: 10, r: 1 }] };
    clearMetricsCache();
    const withExact = computeMetrics('d1', '2026-01');
    return {
      withoutCourse: withoutExact.loyalty.courseIdx,
      withCourse: withExact.loyalty.courseIdx,
      scheduled: withExact.loyalty.sched.pct,
      actual: withExact.loyalty.sched.factPct,
      ownPer100: withExact.loyalty.ownRec.pct
    };
  })()`, context);
  assert.equal(result.withoutCourse, null);
  assert.equal(result.withCourse, 100);
  assert.equal(result.scheduled, 80);
  assert.equal(result.actual, 70);
  assert.equal(result.ownPer100, 20);
});

test("doctor missing from an imported 1C records report is counted as zero", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    DB.doctors = { d1: { name: 'Нет в отчёте', aliases: [], dept: 'По умолчанию' } };
    DB.months = { '2026-01': emptyMonth() };
    const month = DB.months['2026-01'];
    month.kb.d1 = { '1': { clients: [{ name: 'Пациент', s: 100, v: 10, r: 1 }] } };
    setMonthReportImported(month, 'zapis', true);
    clearMetricsCache();
    const imported = computeMetrics('d1', '2026-01');
    setMonthReportImported(month, 'zapis', false);
    month.zapis.d2 = { zapis: 4 };
    clearMetricsCache();
    const legacyImported = computeMetrics('d1', '2026-01');
    delete month.zapis.d2;
    clearMetricsCache();
    const notImported = computeMetrics('d1', '2026-01');
    return {
      importedCount: imported.loyalty.ownRec.count,
      importedPct: imported.loyalty.ownRec.pct,
      importedMissing: imported.missing.includes('запись в 1С'),
      legacyImportedCount: legacyImported.loyalty.ownRec.count,
      notImportedOwnRec: notImported.loyalty.ownRec,
      notImportedMissing: notImported.missing.includes('запись в 1С')
    };
  })()`, context);
  assert.equal(result.importedCount, 0);
  assert.equal(result.importedPct, 0);
  assert.equal(result.importedMissing, false);
  assert.equal(result.legacyImportedCount, 0);
  assert.equal(result.notImportedOwnRec, null);
  assert.equal(result.notImportedMissing, true);
});

test("reputation rating uses SberHealth and ignores legacy Yandex Maps values", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    DB.doctors = { d1: { name: 'Test Doctor', aliases: [] } };
    DB.months = { '2026-01': emptyMonth() };
    DB.months['2026-01'].manual6.d1 = { prodoctorov: 4, sberhealth: 5, yandex: 1 };
    clearMetricsCache();
    const withSberHealth = computeMetrics('d1', '2026-01').rep.avgRating;
    DB.months['2026-01'].manual6.d1 = { yandex: 1 };
    clearMetricsCache();
    const legacyYandexOnly = computeMetrics('d1', '2026-01').rep.avgRating;
    return { withSberHealth, legacyYandexOnly };
  })()`, context);
  assert.equal(result.withSberHealth, 4.5);
  assert.equal(result.legacyYandexOnly, null);
});

test("primary-return import keeps every doctor in flat reports and reads shifted count columns", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    const rows = [
      ['Врач', 'Не вернулось', 'Количество посещений', 'Первичных пациентов', 'Вернулось', 'Вернулось, %'],
      ['Тестов Врач Один', 6, 30, 10, 4, 40],
      ['Тестов Врач Два', 2, 20, 10, 8, 80],
      ['Тестов Врач Три', 8, 40, 10, 2, 20],
      ['Тестов Врач Четыре', 4, 15, 10, 6, 60],
      ['Итого', 20, 105, 40, 20, 50],
    ];
    const parsed = parsePervichka(rows, {});
    const noTotal = parsePervichka(rows.slice(0, -1), {});
    DB.doctors = {}; DB.months = { '2026-09': emptyMonth() };
    const month = DB.months['2026-09'];
    month.pervichka['3'] = { perDoc: {} };
    parsed.perDoc.forEach((item, index) => {
      const id = 'd' + index;
      DB.doctors[id] = { name: item.raw, aliases: [] };
      month.pervichka['3'].perDoc[id] = { first: item.first, ret: item.ret, notRet: item.notRet, visits: item.visits };
      month.vyrabotka[id] = { items: [{ form: '', cat: 'Приемы', n: 'Приём', q: 1, sOwn: 100, sRef: 0, goods: false }] };
    });
    clearMetricsCache();
    return { parsed, noTotal: noTotal.perDoc.length, percentages: Object.keys(DB.doctors).map(id => computeMetrics(id, '2026-09').loyalty.pvSlices[3].pct),
      aggregate: aggregateDeptMonth('2026-09', 'all').loyalty.pvSlices[3].pct };
  })()`, context);
  assert.equal(result.parsed.perDoc.length, 4);
  assert.equal(result.noTotal, 4);
  assert.equal(result.parsed.checked, true);
  assert.deepEqual(Array.from(result.percentages), [40, 80, 20, 60]);
  assert.equal(result.aggregate, 50);
});

test("primary-return XLS import reads master-visit headings and calculates September percentages", async () => {
  const context = createContext();
  const XLSX = require("../build/xlsx.full.min.js");
  const row = (name, visits, first, ret, notRet) => {
    const cells = Array(14).fill(null);
    Object.assign(cells, { 0: name, 5: visits, 8: first, 10: ret, 11: notRet });
    return cells;
  };
  const rows = [[], ['Параметры:', null, 'Период: 01.07.2026 - 30.09.2026'], [],
    ['Посещение и возвращаемость клиентов по сотрудникам'], ...Array.from({ length: 33 }, () => []),
    row('Врач', 'Посещения мастера', 'Первые посещения мастера', 'Возвратилось', 'Не возвратилось'),
    ['Клиент'], row('Итого', 9, 5, 1, 4),
    row('Тестов Врач Один', 7, 3, 1, 2),
    row('Синтетический Пациент Один', 3, 1, 1, null),
    row('Синтетический Пациент Два', 2, 1, null, 1),
    row('Синтетический Пациент Три', 2, 1, null, 1),
    row('Тестов Врач Два', 2, 2, null, 2),
    row('Синтетический Пациент Четыре', 1, 1, null, 1),
    row('Синтетический Пациент Пять', 1, 1, null, 1),
    row('Итого', 9, 5, 1, 4)];
  rows[37][12] = 'Возвратилось %';
  rows[37][13] = 'Не возвратилось %';
  rows[39][12] = rows[47][12] = 20;
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  sheet['!merges'] = [
    { s: { r: 37, c: 0 }, e: { r: 37, c: 4 } },
    { s: { r: 37, c: 5 }, e: { r: 38, c: 7 } },
    { s: { r: 37, c: 8 }, e: { r: 38, c: 9 } },
  ];
  sheet['!rows'] = rows.map((_row, index) => ({ level: [41, 42, 43, 45, 46].includes(index) ? 1 : 0 }));
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, 'Лист_1');
  context.XLSX = XLSX;
  context.primaryFile = new File([XLSX.write(book, { bookType: 'biff8', type: 'buffer' })], 'synthetic-primary.xls');
  const result = await vm.runInContext(`(async () => {
    loadBundledLibrary = () => {};
    DB.doctors = {}; DB.months = {};
    const log = await processFile(primaryFile);
    const month = DB.months['2026-09'];
    const ids = Object.keys(DB.doctors);
    for (const id of ids) month.vyrabotka[id] = { items: [{ form: '', cat: 'Приемы', n: 'Приём', q: 1, sOwn: 100, sRef: 0, goods: false }] };
    clearMetricsCache();
    return { log, names: ids.map(id => doctorName(id)),
      counts: ids.map(id => month.pervichka['3'].perDoc[id]),
      metrics: ids.map(id => computeMetrics(id, '2026-09').loyalty.pvSlices[3]),
      aggregate: aggregateDeptMonth('2026-09', 'all').loyalty.pvSlices[3] };
  })()`, context);
  assert.equal(result.log.status, 'загружено');
  assert.equal(result.log.month, '2026-09');
  assert.equal(result.log.slot.sl, '3');
  assert.match(result.log.note, /сверено с «Итого»/);
  assert.deepEqual(Array.from(result.names), ['Тестов Врач Один', 'Тестов Врач Два']);
  assert.deepEqual(JSON.parse(JSON.stringify(result.counts)), [
    { visits: 7, first: 3, ret: 1, notRet: 2 },
    { visits: 2, first: 2, ret: 0, notRet: 2 },
  ]);
  assert.deepEqual(Array.from(result.metrics, metric => metric.valid), [true, true]);
  assert.ok(Math.abs(result.metrics[0].pct - 100 / 3) < 1e-10);
  assert.equal(result.metrics[1].pct, 0);
  assert.equal(result.aggregate.pct, 20);
});

test("primary-return import preserves legacy hierarchical reports and rejects missing counts", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    const row = (name, first, ret, notRet) => { const r = []; r[0] = name; r[6] = 10; r[9] = first; r[11] = ret; r[12] = notRet; return r; };
    const rows = [['Врач'], ['Клиент'], row('Тестов Врач Один', 2, 1, 1), row('Первичный Пациент', 1, 1, 0), row('Другой Пациент', 1, 0, 1),
      row('Тестов Врач Два', 1, 0, 1), row('Третий Пациент', 1, 0, 1), row('Итого', 3, 1, 2)];
    const parsed = parsePervichka(rows, {}, { '!rows': rows.map((r, i) => ({ level: [3, 4, 6].includes(i) ? 1 : 0 })) });
    DB.doctors = { d1: { name: 'Тестов Врач Один', aliases: [] } }; DB.months = { '2026-09': emptyMonth() };
    DB.months['2026-09'].pervichka['3'] = { perDoc: { d1: { first: 2, ret: null, notRet: 2 } } };
    clearMetricsCache();
    return { names: parsed.perDoc.map(r => r.raw), checked: parsed.checked, pv: computeMetrics('d1', '2026-09').loyalty.pvSlices[3] };
  })()`, context);
  assert.deepEqual(Array.from(result.names), ["Тестов Врач Один", "Тестов Врач Два"]);
  assert.equal(result.checked, true);
  assert.equal(result.pv.valid, false);
  assert.equal(result.pv.pct, null);
});

test("platform review totals preserve zero, missing values and existing vector 6 scores", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    DB.doctors = { d1: { name: 'Тестов Врач', aliases: [] } }; DB.months = { '2026-09': emptyMonth() };
    const raw = { prodoctorov: 5, napopravku: 4, doctu: 4.5, sberhealth: 4.5, nps: 70, reviews: 5 };
    DB.months['2026-09'].vyrabotka.d1 = { items: [{ form: '', cat: 'Приемы', n: 'Приём', q: 1, sOwn: 100, sRef: 0, goods: false }] };
    DB.months['2026-09'].manual6.d1 = raw;
    clearMetricsCache();
    const old = computeMetrics('d1', '2026-09');
    Object.assign(raw, { prodoctorovReviews: 15, napopravkuReviews: 20, doctuReviews: 0, sberhealthReviews: 7 });
    clearMetricsCache(); const complete = computeMetrics('d1', '2026-09');
    delete raw.sberhealthReviews;
    clearMetricsCache(); const partial = computeMetrics('d1', '2026-09');
    raw.sberhealthReviews = -1;
    return { old: old.rep, complete: complete.rep, partial: partial.rep,
      oldScore: old.scores.vec.v6, newScore: complete.scores.vec.v6, invalid: reputationSummary(raw),
      aggregate: aggregateDeptMonth('2026-09', 'all').rep.totalReviews };
  })()`, context);
  assert.equal(result.old.totalReviews, null);
  assert.equal(result.complete.totalReviews, 42);
  assert.equal(result.complete.platforms[2].reviews, 0);
  assert.equal(result.partial.totalReviews, null);
  assert.equal(result.partial.knownReviews, 35);
  assert.equal(result.partial.reviewCoverage.covered, 3);
  assert.equal(result.aggregate, null);
  assert.equal(result.invalid.valid, false);
  assert.equal(result.oldScore, result.newScore);
});

test("monthly HTML reputation imports match roster entries, preserve NPS and distinguish complete counts", async () => {
  const context = createContext();
  const row = values => ({ cells: values.map(textContent => ({ textContent })) });
  const groups = ["ФИО", "Филиалы", "НаПоправку", "СберЗдоровье", "Докту", "ПроДокторов"];
  const monthlyLabels = groups.slice(2).flatMap(() => ["Рейтинг", "Всего", "Сентябрь"]);
  const confirmed = ["4,8", "8", "3", "4", "23", "1", "0", "0", "0", "5", "19", "2"];
  const incomplete = ["н/д", "н/д", "н/д", "4,5", "11", "≥ 2", "0", "0", "0", "4,9", "15", "1"];
  const zero = groups.slice(2).flatMap(() => ["0", "0", "0"]);
  const table = {
    tHead: { rows: [{ cells: groups.map((textContent, i) => ({ textContent, colSpan: i < 2 ? 1 : 3 })) }, row(monthlyLabels)] },
    tBodies: [{ rows: [
      row(["Отчетова Первая Примеровна", "Главный", ...confirmed]),
      row(["Второй Врач Примерович", "Главный", ...incomplete]),
      row(["Нулевой Врач Примерович", "Главный", ...zero]),
      row(["Совпавший Врач Примерович", "Главный", ...confirmed]),
      row(["Посторонний Врач Примерович", "Главный", ...confirmed]),
    ] }],
  };
  const fixture = "<title>Отзывы о врачах за сентябрь 2030</title><table>synthetic DOM fixture</table>";
  context.document.createElement = tag => {
    assert.equal(tag, "template");
    return {
      set innerHTML(html) { assert.equal(html, fixture); },
      content: { querySelectorAll: selector => selector === "table" ? [table] : [{ textContent: "Отзывы о врачах за сентябрь 2030 года" }] },
    };
  };
  let confirms = 0;
  context.confirm = () => ++confirms > 1;
  context.reviewFile = new File([fixture], "reputation.htm");
  vm.runInContext(`
    DB.doctors = {
      exact: { name: 'Отчётова Первая Примеровна', aliases: [] },
      partial: { name: 'Примерович Врач Второй', aliases: ['Второй Врач Примерович'] },
      zero: { name: 'Нулевой Врач Примерович', aliases: [] },
      a: { name: 'Совпавший Врач Примерович', aliases: [] },
      b: { name: 'Ещё Один Примерович', aliases: ['Совпавший Врач Примерович'] },
    };
    const records = ensureMonth('2030-09').manual6;
    records.exact = { prodoctorov: 4.1, nps: 71 };
    records.partial = { nps: 60 };
  `, context);
  const result = await vm.runInContext(`(async () => {
    const declined = await processFile(reviewFile);
    const before = DB.months['2030-09'].manual6.exact.prodoctorov;
    const imported = await processFile(reviewFile);
    const duplicate = await processFile(reviewFile);
    const { exact, partial, zero, a, b } = DB.months['2030-09'].manual6;
    return { before, declined, imported, duplicate, exact, partial, zero, a, b, doctors: Object.keys(DB.doctors).length,
      months: Object.keys(DB.months), summary: reputationSummary(partial) };
  })()`, context);
  assert.equal(result.declined.skipReason, "kept-existing");
  assert.equal(result.before, 4.1);
  assert.equal(result.imported.status, "загружено");
  assert.equal(result.imported.slot.t, "reputation");
  assert.match(result.imported.note, /Обновлены карточки: 3; не сопоставлено по ФИО: 2/);
  assert.equal(result.duplicate.status, "пропущено");
  assert.equal(result.doctors, 5);
  assert.equal(result.a, undefined);
  assert.equal(result.b, undefined);
  assert.deepEqual(Array.from(result.months), ["2030-09"]);
  assert.equal(result.exact.nps, 71);
  assert.equal(result.exact.prodoctorovReviews, 19);
  assert.equal(result.exact.napopravku, 4.8);
  assert.equal(result.exact.doctuReviews, 0);
  assert.equal(result.exact.sberhealthReviews, 23);
  assert.equal(result.exact.reviews, 6);
  assert.equal(result.exact.reviewsMinimum, null);
  assert.equal(result.partial.nps, 60);
  assert.equal(result.partial.napopravkuReviews, null);
  assert.equal(result.partial.reviews, null);
  assert.equal(result.summary.reviewsMinimum, 3);
  assert.equal(result.zero.reviews, 0);
  assert.equal(confirms, 2);

  const controls = {
    docMonth: {}, docSelect: {}, btnExportMobilePublication: {},
    doctorBody: { querySelector: () => ({ addEventListener() {} }) },
  };
  context.document.getElementById = id => controls[id] || null;
  context.document.addEventListener = context.window.addEventListener = () => {};
  for (const file of ["report-performance.js", "app-ui.js"]) {
    vm.runInContext(fs.readFileSync(path.join(build, file), "utf8"), context, { filename: file });
  }
  const cards = vm.runInContext(`(() => {
    UI.docMonth = '2030-09'; UI.docId = 'partial';
    computeMetricsRaw = () => { throw Error('Opening reputation must not calculate the report'); };
    const body = document.getElementById('doctorBody');
    renderDoctor();
    const withoutWorkReport = body.innerHTML;
    const departmentCount = doctorsInMonth(UI.docMonth).length;
    DB.months[UI.docMonth].vyrabotka.partial = { items: [] };
    showUnpreparedReport(body, reportCalculationJob('doctor'), renderDoctorNow, 'test', 'Отчёт ещё не подготовлен');
    return { withoutWorkReport, unprepared: body.innerHTML, departmentCount };
  })()`, context);
  assert.equal(cards.departmentCount, 0);
  assert.match(controls.docSelect.innerHTML, /value="partial" selected/);
  assert.match(cards.withoutWorkReport, /Новые отзывы[\s\S]*?≥ 3 шт\./);
  assert.match(cards.withoutWorkReport, /id="m6_sberhealthReviews" value="11"/);
  assert.match(cards.withoutWorkReport, /id="m6_nps" value="60"/);
  assert.match(cards.unprepared, /data-calculate-report[\s\S]*?id="blkV6"/);

  const afterUndo = vm.runInContext(`(() => {
    globalThis.toast = () => {};
    globalThis.saveLocal = () => {};
    globalThis.renderAll = () => {};
    const records = DB.months['2030-09'].manual6;
    records.exact.nps = 85;
    removeFileData(DB.fileLog.findIndex(item => item.slot?.t === 'reputation'));
    return JSON.stringify(records);
  })()`, context);
  assert.deepEqual(JSON.parse(afterUndo), { exact: { nps: 85, prodoctorov: 4.1 }, partial: { nps: 60 } });
});

test("reputation report retains review counts without honor boards or medals", () => {
  const context = createContext();
  const ui = fs.readFileSync(path.join(build, "app-ui.js"), "utf8");
  vm.runInContext(ui.slice(ui.indexOf("function reputationReviewCountMarkup"), ui.indexOf("function compactBaseTrend")), context);
  const html = vm.runInContext(`(() => {
    DB.settings.showScores = true;
    DB.doctors = { d1: { name: 'Первый' }, d2: { name: 'Второй' }, d3: { name: 'Третий' }, d4: { name: 'Предварительный' } };
    globalThis.scoreBadge = v => String(v);
    const rep = reputationSummary({ prodoctorovReviews: 10, napopravkuReviews: 20, doctuReviews: 0, sberhealthReviews: 5 });
    return reputationReportHtml([
      { id: 'd1', r: { rep, scores: { total: 80, rankEligible: true } } },
      { id: 'd2', r: { rep, scores: { total: 90, rankEligible: true } } },
      { id: 'd3', r: { rep, scores: { total: 90, rankEligible: true } } },
      { id: 'd4', r: { rep: reputationSummary({ reviews: 1 }), scores: { total: 99, rankEligible: false } } },
    ], '2026-09', 'Клиника');
  })()`, context);
  assert.doesNotMatch(html, /reputation-honor|data-honor-place|Доска почёта|🥇|🥈|🥉/);
  assert.match(html, /35 шт\./);
  assert.match(html, /Полностью заполнено у 3 из 4/);
});

test("separate vector score charts keep one numeric series and do not connect a missing month", () => {
  const context = createContext();
  const ui = fs.readFileSync(path.join(build, "app-ui.js"), "utf8");
  vm.runInContext(ui.slice(ui.indexOf("function scoreAxisBounds"), ui.indexOf("function toggleGroup")), context);
  const result = vm.runInContext(`(() => {
    const UI = globalThis.UI = { showLabels: true };
    const VEC_LINE_COLORS = globalThis.VEC_LINE_COLORS = { v1: '#aaa', v4: '#bbb' };
    const configs = globalThis.configs = [];
    globalThis.chart = (id, config) => configs.push({ id, config });
    const months = ['2026-01', '2026-02', '2026-03'];
    const getter = month => ({ '2026-01': 30, '2026-03': 60 }[month] ?? null);
    const rendered = renderScoresChart('v4', months, getter, 'v4');
    const empty = renderScoresChart('v6', months, () => null, 'v6');
    renderScoresChart('total', months, () => 55, 'total');
    return { rendered, empty, configs };
  })()`, context);
  assert.equal(result.rendered, true);
  assert.equal(result.empty, false);
  assert.equal(result.configs.length, 2);
  assert.equal(result.configs[0].config.data.datasets.length, 1);
  assert.equal(result.configs[0].config.data.datasets[0].scoreMode, "v4");
  assert.deepEqual(Array.from(result.configs[0].config.data.datasets[0].data), [30, null, 60]);
  assert.equal(result.configs[0].config.data.datasets[0].spanGaps, false);
  assert.equal(result.configs[1].config.data.datasets[0].scoreMode, "total");
});

test("reputation form saves four counts and rejects fractions without overwriting the stored month", () => {
  const context = createContext();
  const ui = fs.readFileSync(path.join(build, "app-ui.js"), "utf8");
  vm.runInContext(ui.slice(ui.indexOf("function saveManual6()"), ui.indexOf("/* ================= СТРАНИЦА: ОТЧЁТ")), context);
  const result = vm.runInContext(`(() => {
    globalThis.UI = { docMonth: '2026-09', docId: 'd1' };
    const values = { prodoctorov: '5', napopravku: '4.5', doctu: '', sberhealth: '', nps: '', reviews: '2',
      prodoctorovReviews: '0', napopravkuReviews: '20', doctuReviews: '3', sberhealthReviews: '7' };
    globalThis.document = { getElementById: id => ({ value: values[id.slice(3)] }) };
    globalThis.toast = () => {}; globalThis.renderDoctor = () => {};
    const saved = globalThis.saved = [];
    globalThis.saveLocal = () => saved.push(JSON.parse(JSON.stringify(DB.months)));
    saveManual6();
    const first = DB.months['2026-09'].manual6.d1;
    values.doctuReviews = '0.5'; saveManual6();
    return { first, after: DB.months['2026-09'].manual6.d1, saves: saved.length, rep: reputationSummary(first) };
  })()`, context);
  assert.equal(result.first.prodoctorovReviews, 0);
  assert.equal(result.rep.totalReviews, 30);
  assert.equal(result.first.reviews, 2);
  assert.equal(result.saves, 1);
  assert.equal(result.after, result.first);
});

test("client-base diagnostics identify source defects, group repeated months and keep names out of exported notes", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    const base = partitionClientBase({ clientRows: [
      { key: 'id:1', name: 'Нет Визитов', v: 0, r: 10, s: 0 },
      { key: 'id:2', name: 'Нет Давности', v: 4, r: null, s: 0 },
      { key: 'id:3', name: 'Активный', v: 4, r: 10, s: 0 },
    ] }, { clientBasePartition: { loyalVisits: 3, activeM: 6, lostM: 12 } });
    return { seg: base.seg, note: adminClientBaseQualityNote(base),
      details: adminClientBaseQualityDetailsHtml({ months: ['2026-01', '2026-02'], bases: [base, base] }) };
  })()`, context);
  assert.equal(result.seg.active, 1);
  assert.equal(result.seg.newRisk, 1);
  assert.equal(result.seg.loyalSleep, 1);
  assert.match(result.note, /а не ошибка настроек/);
  assert.doesNotMatch(result.note, /Нет Визитов|Нет Давности/);
  assert.match(result.details, /class="no-print client-base-quality-details"/);
  assert.match(result.details, /Январь 2026, Февраль 2026/);
  assert.equal((result.details.match(/<td>Нет Визитов<\/td>/g) || []).length, 1);
  assert.match(result.details, /число визитов отсутствует/);
  assert.match(result.details, /давность визита отсутствует/);
});

test("interdisciplinary focuses expose assigned and completed counts without changing vector 3 scoring", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    DB.doctors = { d1: { name: 'Focus Doctor', aliases: [], dept: 'По умолчанию' } };
    const profile = DB.settings.depts['По умолчанию'];
    profile.crossFocus = {
      title: 'Focus referrals',
      items: [
        { name: 'Focus A', syn: ['focus a'], core: true },
        { name: 'Focus B', syn: ['focus b'], core: true }
      ],
      rules: []
    };
    profile.scoring.benchmarks.crossShare = 10;
    profile.scoring.benchmarks.nazConv = 50;
    DB.months = { '2026-01': emptyMonth() };
    DB.months['2026-01'].vyrabotka.d1 = { items: [
      { form: '', cat: 'Приемы', n: 'Own and referral revenue', q: 1, sOwn: 100, sRef: 100, goods: false }
    ] };
    DB.months['2026-01'].naznach.d1 = { '1': { items: [
      { n: 'Focus A service', a: 2, d: 1, sq: 1, ss: 100 },
      { n: 'Other service', a: 2, d: 0, sq: 1, ss: 100 }
    ] } };
    clearMetricsCache();
    const withFocus = computeMetrics('d1', '2026-01');
    profile.crossFocus.items = [];
    clearMetricsCache();
    const withoutFocus = computeMetrics('d1', '2026-01');
    return {
      focus: withFocus.cross.naz[1].focus,
      scoreWithFocus: withFocus.scores.vec.v3,
      scoreWithoutFocus: withoutFocus.scores.vec.v3
    };
  })()`, context);
  const plain = JSON.parse(JSON.stringify(result));
  assert.equal(plain.focus.park, 2);
  assert.equal(plain.focus.used, 1);
  assert.equal(plain.focus.assigned, 2);
  assert.equal(plain.focus.soldQ, 1);
  assert.equal(plain.focus.soldSum, 100);
  assert.equal(plain.focus.items["Focus A"].soldSum, 100);
  assert.equal(plain.focus.assignedSum, null);
  assert.equal(plain.focus.resultQ, 2);
  assert.deepEqual(
    { assigned: plain.focus.items["Focus A"].assigned, resultQ: plain.focus.items["Focus A"].resultQ },
    { assigned: 2, resultQ: 2 },
  );
  assert.equal(plain.scoreWithFocus, 100);
  assert.equal(plain.scoreWithoutFocus, 100);
});

test("appointment focus amounts preserve missing prices, explicit zero and separate sales in 1C rows", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    DB.doctors = { d1: { name: 'Доктор Первый', aliases: [], dept: 'По умолчанию' } };
    DB.settings.depts['По умолчанию'].crossFocus = { items: [{name:'УЗИ',syn:['узи']}], rules:[] };
    const month = DB.months['2026-03'] = emptyMonth();
    const header = [
      ['Направивший врач', null, 'Количество назначено', 'Количество выполнено', 'Сумма назначений', 'Продажи', null],
      ['Номенклатура/Специализация', null, null, null, null, 'Количество', 'Сумма'],
      ['Документ', 'Номенклатура']
    ];
    function read(rows) {
      const {items} = parseNaznacheniya(rows, { otborName: 'Доктор Первый' });
      month.naznach.d1 = {3: {items}};
      return naznachSummary('d1','2026-03',3).focus;
    }
    return [
      read(header.concat([['Доктор Первый', null, 2, 1, 1500, 1, 200],
        ['Прием 1','УЗИ',1,1,'1 000,50',0,null],['Прием 2','УЗИ',1,0,'499,50',1,200]])),
      read(header.concat([['Доктор Первый', null, 2, 1, 1000, 2, 200],
        ['Прием 1','УЗИ',1,1,1000,1,200],['Прием 2','УЗИ',1,0,null,1,null]])),
      read(header.concat([['Доктор Первый',null,1,0,0,1,0],['УЗИ',null,1,0,0,1,0]])),
      read([['Направивший врач','Количество назначено','Количество выполнено'],
        ['Доктор Первый',1,1],['123 УЗИ',1,1]])
    ];
  })()`, context);
  const [full, partial, zero, missing] = result;
  assert.equal(full.items["УЗИ"].assignedSum, 1500);
  assert.equal(full.soldSum, 200);
  assert.equal(full.resultQ, 2);
  for (const focus of [partial, missing]) {
    assert.equal(focus.assignedSum, null);
    assert.equal(focus.items["УЗИ"].soldSum, null);
  }
  assert.equal(zero.assignedSum, 0);
  assert.equal(zero.soldSum, 0);
});

test("interdisciplinary home departments split own and foreign services in assignments and referrals", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    const base = normalizeProfileRecord(defaultProfile(), defaultProfile());
    DB.settings.departments = { 'Косметология': [], 'Хирургия': [] };
    DB.settings.departmentProfiles = {
      'Косметология': normalizeProfileRecord(JSON.parse(JSON.stringify(base)), base),
      'Хирургия': normalizeProfileRecord(JSON.parse(JSON.stringify(base)), base)
    };
    DB.settings.departmentUsesSpecializations = { 'Косметология': false, 'Хирургия': false };
    DB.settings.interdisciplinaryHomeDepartments = {
      'домашняя процедура': 'Косметология',
      'домашний приём': 'Косметология',
      'чужая процедура': 'Хирургия'
    };
    DB.doctors = { d1: { name: 'Тестовый Косметолог', aliases: [], department: 'Косметология', structureManual: true } };
    const profile = DB.settings.departmentProfiles['Косметология'];
    profile.crossFocus = {
      title: 'Междисциплинарный подход',
      items: [
        { name: 'Домашняя процедура', syn: ['домашняя услуга'], core: true },
        { name: 'Домашний приём', syn: ['прием косметолога'], core: true },
        { name: 'Чужая процедура', syn: ['хирургическая услуга'], core: true }
      ],
      rules: []
    };
    profile.overrides = {
      'домашняя услуга': { group: 'Другие услуги', sub: 'Прочие' },
      'прием косметолога': { group: 'Приемы', sub: 'Консультации' },
      'хирургическая услуга': { group: 'Процедуры', sub: 'Прочее' }
    };
    DB.months = { '2026-01': emptyMonth() };
    DB.months['2026-01'].naznach.d1 = { '1': { items: [
      { n: 'Домашняя услуга', a: 2, d: 1, sq: 0, ss: 0 },
      { n: 'Прием косметолога', a: 3, d: 1, sq: 1, ss: 100 },
      { n: 'Хирургическая услуга', a: 4, d: 0, sq: 1, ss: 200 }
    ] } };
    DB.months['2026-01'].vyrabotka.d1 = { items: [
      { sourceForm: 'Направление', cat: '', n: 'Домашняя услуга', q: 1, sOwn: 100, sRef: 0, goods: false },
      { sourceForm: 'Направление', cat: '', n: 'Прием косметолога', q: 1, sOwn: 200, sRef: 0, goods: false },
      { sourceForm: 'Направление', cat: '', n: 'Хирургическая услуга', q: 1, sOwn: 300, sRef: 0, goods: false }
    ] };
    clearMetricsCache();
    return {
      assignments: naznachSummary('d1', '2026-01', 1).byType,
      referrals: vyrabotkaSummary('d1', '2026-01').refByType
    };
  })()`, context);
  const plain = JSON.parse(JSON.stringify(result));
  assert.equal(plain.assignments['Профильные услуги'].assigned, 2);
  assert.equal(plain.assignments['Приемы'].assigned, 3);
  assert.equal(plain.assignments['Другие услуги клиники'].assigned, 4);
  assert.equal(plain.referrals['Профильные услуги'].s, 100);
  assert.equal(plain.referrals['Приемы'].s, 200);
  assert.equal(plain.referrals['Другие услуги клиники'].s, 300);
});

test("completed referrals inherit the 1C group hierarchy from assignments by code and name", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    DB.doctors = { d1: { name: 'Тестовый Врач', aliases: [], dept: 'По умолчанию' } };
    DB.months = { '2026-01': emptyMonth() };
    DB.months['2026-01'].naznach.d1 = { '1': { items: [
      { n: 'Лазерная процедура старое название (СЛ000001)', a: 2, d: 0, sq: 0, ss: 0, groupPath: ['Услуги', 'Косметология', 'Лазерные процедуры'] },
      { n: 'Массаж лица', a: 1, d: 0, sq: 0, ss: 0, groupPath: ['Услуги', 'Косметология', 'Массажи'] }
    ] } };
    DB.months['2026-01'].vyrabotka.d1 = { items: [
      { sourceForm: 'Направление', cat: 'Процедуры', n: 'Лазерная процедура новое название (СЛ000001)', q: 2, sOwn: 200, sRef: 0, goods: false },
      { sourceForm: 'Направление', cat: 'Процедуры', n: 'Массаж лица', q: 1, sOwn: 150, sRef: 0, goods: false },
      { sourceForm: 'Направление', cat: 'Процедуры', n: 'Услуга без назначения (СЛ999999)', q: 1, sOwn: 250, sRef: 0, goods: false }
    ] };
    clearMetricsCache();
    const metrics = computeMetrics('d1', '2026-01');
    return {
      grouping: metrics.cross.refGroupsByNaz[1],
      referralTotal: Object.values(metrics.cross.refByType).reduce((sum, item) => sum + item.s, 0)
    };
  })()`, context);
  const plain = JSON.parse(JSON.stringify(result));
  assert.equal(plain.grouping.matchedItems, 2);
  assert.equal(plain.grouping.unmatchedItems, 1);
  const byItem = name => plain.grouping.groups.find(group => Object.prototype.hasOwnProperty.call(group.items, name));
  assert.deepEqual(byItem('Лазерная процедура новое название (СЛ000001)').path,
    ['Услуги', 'Косметология', 'Лазерные процедуры']);
  assert.deepEqual(byItem('Массаж лица').path, ['Услуги', 'Косметология', 'Массажи']);
  assert.deepEqual(byItem('Услуга без назначения (СЛ999999)').path, ['Не сопоставлено с группами 1С']);
  assert.equal(plain.grouping.groups.reduce((sum, group) => sum + group.s, 0), plain.referralTotal);
});

test("exact nomenclature departments split performed referrals without adding services to focuses", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    const base = normalizeProfileRecord(defaultProfile(), defaultProfile());
    DB.settings.departments = { 'Косметология': [], 'Хирургия': [] };
    DB.settings.departmentProfiles = {
      'Косметология': normalizeProfileRecord(JSON.parse(JSON.stringify(base)), base),
      'Хирургия': normalizeProfileRecord(JSON.parse(JSON.stringify(base)), base)
    };
    DB.settings.departmentUsesSpecializations = { 'Косметология': false, 'Хирургия': false };
    DB.settings.interdisciplinaryHomeDepartments = {
      'своя процедура (с/0001)': 'Косметология',
      'чужая процедура (с/0002)': 'Хирургия'
    };
    DB.doctors = { d1: { name: 'Тестовый Косметолог', aliases: [], department: 'Косметология', structureManual: true } };
    const profile = DB.settings.departmentProfiles['Косметология'];
    profile.crossFocus = { title: 'Междисциплинарный подход', items: [], rules: [] };
    profile.overrides = {
      'своя процедура (с/0001)': { group: 'Другие услуги', sub: 'Прочие' },
      'чужая процедура (с/0002)': { group: 'Процедуры', sub: 'Прочее' }
    };
    DB.months = { '2026-01': emptyMonth() };
    DB.months['2026-01'].naznach.d1 = { '1': { items: [
      { n: 'Своя процедура (С/0001)', a: 2, d: 1, sq: 0, ss: 0 },
      { n: 'Чужая процедура (С/0002)', a: 3, d: 1, sq: 0, ss: 0 }
    ] } };
    DB.months['2026-01'].vyrabotka.d1 = { items: [
      { sourceForm: 'Направление', cat: '', n: 'Своя процедура (С/0001)', q: 1, sOwn: 100, sRef: 0, goods: false },
      { sourceForm: 'Направление', cat: '', n: 'Чужая процедура (С/0002)', q: 1, sOwn: 300, sRef: 0, goods: false }
    ] };
    clearMetricsCache();
    return {
      assignments: naznachSummary('d1', '2026-01', 1).byType,
      referrals: vyrabotkaSummary('d1', '2026-01').refByType
    };
  })()`, context);
  const plain = JSON.parse(JSON.stringify(result));
  assert.equal(plain.assignments['Профильные услуги'].assigned, 2);
  assert.equal(plain.assignments['Другие услуги клиники'].assigned, 3);
  assert.equal(plain.referrals['Профильные услуги'].s, 100);
  assert.equal(plain.referrals['Другие услуги клиники'].s, 300);
});

test("home departments split ordinary services but keep goods appointments and analyses in fixed categories", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    const base = normalizeProfileRecord(defaultProfile(), defaultProfile());
    DB.settings.departments = { 'Косметология': [], 'Хирургия': [] };
    DB.settings.departmentProfiles = {
      'Косметология': normalizeProfileRecord(JSON.parse(JSON.stringify(base)), base),
      'Хирургия': normalizeProfileRecord(JSON.parse(JSON.stringify(base)), base)
    };
    DB.settings.departmentUsesSpecializations = { 'Косметология': false, 'Хирургия': false };
    DB.settings.interdisciplinaryHomeDepartments = {
      'чужая услуга': 'Хирургия',
      'чужой товар': 'Хирургия',
      'чужой прием': 'Хирургия',
      'чужой анализ': 'Хирургия'
    };
    DB.doctors = { d1: { name: 'Тестовый Косметолог', aliases: [], department: 'Косметология', structureManual: true } };
    const profile = DB.settings.departmentProfiles['Косметология'];
    profile.crossFocus = { title: 'Междисциплинарный подход', items: [], rules: [] };
    profile.overrides = {
      'чужая услуга': { type: 'услуга', group: 'Процедуры', sub: 'Прочее' },
      'чужой товар': { type: 'товар', group: 'Товары', sub: 'Аптека и процедурка' },
      'чужой прием': { type: 'услуга', group: 'Приемы', sub: '' },
      'чужой анализ': { type: 'услуга', group: 'Анализы', sub: '' }
    };
    DB.months = { '2026-01': emptyMonth() };
    DB.months['2026-01'].naznach.d1 = { '1': { items: [
      { n: 'Чужая услуга', a: 1, d: 1, sq: 0, ss: 0 },
      { n: 'Чужой товар', a: 2, d: 0, sq: 2, ss: 200, goods: true },
      { n: 'Чужой прием', a: 3, d: 1, sq: 0, ss: 0 },
      { n: 'Чужой анализ', a: 4, d: 1, sq: 0, ss: 0 }
    ] } };
    DB.months['2026-01'].vyrabotka.d1 = { items: [
      { sourceForm: 'Направление', cat: '', n: 'Чужая услуга', q: 1, sOwn: 100, sRef: 0, goods: false },
      { sourceForm: 'Направление', cat: '', n: 'Чужой товар', q: 2, sOwn: 200, sRef: 0, goods: true },
      { sourceForm: 'Направление', cat: '', n: 'Чужой прием', q: 3, sOwn: 300, sRef: 0, goods: false },
      { sourceForm: 'Направление', cat: '', n: 'Чужой анализ', q: 4, sOwn: 400, sRef: 0, goods: false }
    ] };
    clearMetricsCache();
    return {
      assignments: naznachSummary('d1', '2026-01', 1).byType,
      referrals: vyrabotkaSummary('d1', '2026-01').refByType
    };
  })()`, context);
  const plain = JSON.parse(JSON.stringify(result));
  assert.equal(plain.assignments['Другие услуги клиники'].assigned, 1);
  assert.equal(plain.assignments['Товары'].assigned, 2);
  assert.equal(plain.assignments['Приемы'].assigned, 3);
  assert.equal(plain.assignments['Анализы'].assigned, 4);
  assert.equal(plain.referrals['Другие услуги клиники'].s, 100);
  assert.equal(plain.referrals['Товары'].s, 200);
  assert.equal(plain.referrals['Приемы'].s, 300);
  assert.equal(plain.referrals['Анализы'].s, 400);
});

test("configurable referral revenue policy counts fixed categories and only services outside selected departments", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    DB.doctors = { d1: {
      name: 'Тестовый Эстетист', aliases: [], department: 'Косметология', specialization: 'Эстетисты', structureManual: true
    } };
    DB.settings.interdisciplinaryGroupDepartments = {
      [interdisciplinaryGroupKey(['Услуги', 'Косметология'])]: 'Косметология',
      [interdisciplinaryGroupKey(['Услуги', 'Физиотерапия'])]: 'Физиотерапия',
      [interdisciplinaryGroupKey(['Услуги', 'Терапия'])]: 'Терапия'
    };
    const esthetistPolicy = specializationProfile('Косметология', 'Эстетисты').referralRevenuePolicy;
    const physiotherapyPolicy = departmentProfile('Физиотерапия').referralRevenuePolicy;
    DB.months = { '2026-01': emptyMonth() };
    DB.months['2026-01'].naznach.d1 = { '1': { items: [
      { n: 'Прием врача', a: 1, d: 0, sq: 0, ss: 0, groupPath: ['Приемы'] },
      { n: 'Анализ крови', a: 1, d: 0, sq: 0, ss: 0, groupPath: ['Анализы'] },
      { n: 'Крем товар', a: 1, d: 0, sq: 0, ss: 0, goods: true, groupPath: ['Товары'] },
      { n: 'Косметологическая процедура', a: 1, d: 0, sq: 0, ss: 0, groupPath: ['Услуги', 'Косметология'] },
      { n: 'Физиотерапевтическая процедура', a: 1, d: 0, sq: 0, ss: 0, groupPath: ['Услуги', 'Физиотерапия'] },
      { n: 'Терапевтическая процедура', a: 1, d: 0, sq: 0, ss: 0, groupPath: ['Услуги', 'Терапия'] }
    ] } };
    DB.months['2026-01'].vyrabotka.d1 = { items: [
      { sourceForm: 'Направление', cat: '', n: 'Прием врача', q: 1, sOwn: 100, sRef: 0, goods: false },
      { sourceForm: 'Направление', cat: '', n: 'Анализ крови', q: 1, sOwn: 100, sRef: 0, goods: false },
      { sourceForm: 'Направление', cat: '', n: 'Крем товар', q: 1, sOwn: 100, sRef: 0, goods: true },
      { sourceForm: 'Направление', cat: '', n: 'Косметологическая процедура', q: 1, sOwn: 100, sRef: 0, goods: false },
      { sourceForm: 'Направление', cat: '', n: 'Физиотерапевтическая процедура', q: 1, sOwn: 100, sRef: 0, goods: false },
      { sourceForm: 'Направление', cat: '', n: 'Терапевтическая процедура', q: 1, sOwn: 100, sRef: 0, goods: false },
      { sourceForm: 'Направление', cat: '', n: 'Услуга без подразделения', q: 1, sOwn: 100, sRef: 0, goods: false }
    ] };
    clearMetricsCache();
    const summary = vyrabotkaSummary('d1', '2026-01');
    const metrics = computeMetrics('d1', '2026-01');
    return {
      esthetistPolicy,
      physiotherapyPolicy,
      raw: summary.refSum,
      included: summary.refIncludedSum,
      excluded: summary.refExcludedSum,
      econIncluded: metrics.econ.refRevenue,
      crossRaw: metrics.cross.refSumAll,
      crossExcluded: metrics.cross.refExcludedSum,
      therapyItem: summary.refByType['Другие услуги клиники'].items['Терапевтическая процедура'],
      ownItem: summary.refByType['Профильные услуги'].items['Косметологическая процедура']
    };
  })()`, context);
  const plain = JSON.parse(JSON.stringify(result));
  assert.equal(plain.esthetistPolicy.mode, 'external');
  assert.deepEqual(plain.esthetistPolicy.excludedServiceDepartments, ['Физиотерапия', 'Косметология']);
  assert.equal(plain.physiotherapyPolicy.mode, 'external');
  assert.equal(plain.raw, 700);
  assert.equal(plain.included, 400);
  assert.equal(plain.excluded, 300);
  assert.equal(plain.econIncluded, 400);
  assert.equal(plain.crossRaw, 700);
  assert.equal(plain.crossExcluded, 300);
  assert.equal(plain.therapyItem.homeDepartment, 'Терапия');
  assert.equal(plain.therapyItem.includedS, 100);
  assert.equal(plain.ownItem.homeDepartment, 'Косметология');
  assert.equal(plain.ownItem.excludedS, 100);
});

test("referral revenue policy migration seeds clinic presets once and keeps later changes", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    DB.settings.referralRevenuePolicyV = 0;
    DB.settings.departmentProfiles['Физиотерапия'].referralRevenuePolicy = defaultReferralRevenuePolicy();
    DB.settings.depts['Эстетисты'].referralRevenuePolicy = defaultReferralRevenuePolicy();
    delete DB.settings.depts['Эстетисты'].inheritReferralRevenuePolicy;
    normalizeProfiles();
    const migrated = {
      physio: departmentProfile('Физиотерапия').referralRevenuePolicy,
      esthetists: specializationProfile('Косметология', 'Эстетисты').referralRevenuePolicy,
      version: DB.settings.referralRevenuePolicyV
    };
    DB.settings.depts['Эстетисты'].referralRevenuePolicy = Object.assign(defaultReferralRevenuePolicy(), { mode: 'custom' });
    normalizeProfiles();
    return { migrated, afterSecondNormalize: DB.settings.depts['Эстетисты'].referralRevenuePolicy.mode };
  })()`, context);
  const plain = JSON.parse(JSON.stringify(result));
  assert.equal(plain.migrated.version, 1);
  assert.equal(plain.migrated.physio.mode, 'external');
  assert.equal(plain.migrated.esthetists.mode, 'external');
  assert.equal(plain.afterSecondNormalize, 'custom');
});

test("appointment conversion ignores completed count for goods but keeps it for services", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    DB.doctors = { d1: { name: 'Goods Doctor', aliases: [], dept: 'По умолчанию' } };
    const profile = DB.settings.depts['По умолчанию'];
    profile.crossFocus = {
      title: 'Focus referrals',
      items: [
        { name: 'Goods focus', syn: ['goods focus'], core: true },
        { name: 'Service focus', syn: ['service focus'], core: true }
      ],
      rules: []
    };
    DB.months = { '2026-01': emptyMonth() };
    DB.months['2026-01'].naznach.d1 = { '1': { items: [
      { n: 'Goods focus product', a: 4, d: 3, sq: 2, ss: 100, goods: true },
      { n: 'Прием Service focus', a: 4, d: 1, sq: 1, ss: 200, goods: false }
    ] } };
    return naznachSummary('d1', '2026-01', 1);
  })()`, context);
  const plain = JSON.parse(JSON.stringify(result));
  assert.deepEqual(
    { assigned: plain.totals.assigned, done: plain.totals.done, soldQ: plain.totals.soldQ, resultQ: plain.totals.resultQ, conv: plain.totals.conv },
    { assigned: 8, done: 1, soldQ: 3, resultQ: 4, conv: 50 },
  );
  assert.deepEqual(
    { done: plain.byType["Товары"].done, soldQ: plain.byType["Товары"].soldQ, resultQ: plain.byType["Товары"].resultQ, conv: plain.byType["Товары"].conv },
    { done: 0, soldQ: 2, resultQ: 2, conv: 50 },
  );
  assert.equal(plain.focus.resultQ, 4);
  assert.equal(plain.focus.assigned, 8);
  assert.equal(plain.focus.used, 2);
});

test("appointment conversion above 100 percent remains valid and earns the full interdisciplinary score", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    DB.doctors = { d1: { name: 'Conversion Doctor', aliases: [], dept: 'По умолчанию' } };
    const profile = DB.settings.depts['По умолчанию'];
    profile.scoring.benchmarks.nazConv = 100;
    DB.months = { '2026-01': emptyMonth() };
    DB.months['2026-01'].naznach.d1 = { '1': { items: [
      { n: 'Service', a: 2, d: 2, sq: 1, ss: 100, goods: false, groupPath: ['Services'] }
    ] } };
    clearMetricsCache();
    const metrics = computeMetrics('d1', '2026-01');
    return {
      totals: metrics.cross.naz[1].totals,
      sourceGroup: metrics.cross.naz[1].sourceGroups[0],
      score: metrics.scores.v3ByNaz[1]
    };
  })()`, context);
  const plain = JSON.parse(JSON.stringify(result));

  assert.equal(plain.totals.valid, true);
  assert.equal(plain.totals.conv, 150);
  assert.equal(plain.sourceGroup.valid, true);
  assert.equal(plain.sourceGroup.conv, 150);
  assert.equal(plain.score, 100);
});

test("department ratios are weighted and patients are deduplicated by stable identity", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    DB.doctors = {
      d1: { name: 'Первый Врач', aliases: [], dept: 'По умолчанию' },
      d2: { name: 'Второй Врач', aliases: [], dept: 'По умолчанию' }
    };
    DB.months = { '2026-01': emptyMonth() };
    DB.months['2026-01'].vyrabotka.d1 = { items: [] };
    DB.months['2026-01'].vyrabotka.d2 = { items: [] };
    DB.months['2026-01'].kb.d1 = { '1': { clients: [{ name: 'Общий Пациент', patientId: '42', s: 100, v: 2, r: 1 }] } };
    DB.months['2026-01'].kb.d2 = { '1': { clients: [{ name: 'Общий Пациент', patientId: '42', s: 200, v: 3, r: 1 }] } };
    DB.months['2026-01'].zapis.d1 = { zapis: 1 };
    DB.months['2026-01'].zapis.d2 = { zapis: 1 };
    clearMetricsCache();
    const agg = aggregateDeptMonth('2026-01', 'all');
    return { patients: agg.traffic.patients, visits: agg.traffic.visits, own: agg.loyalty.ownRec.pct };
  })()`, context);
  assert.equal(result.patients, 1);
  assert.equal(result.visits, 5);
  assert.equal(result.own, 40);
});

test("department ratios require comparable data for every included doctor", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    DB.doctors = { d1: { name: 'Synthetic One', aliases: [], dept: 'По умолчанию' }, d2: { name: 'Synthetic Two', aliases: [], dept: 'По умолчанию' } };
    Object.assign(DB.settings.depts['По умолчанию'], { courseM: 12, courseX: 2 });
    DB.months = { '2026-01': emptyMonth() };
    const month = DB.months['2026-01'];
    for (const id of ['d1', 'd2']) month.vyrabotka[id] = { items: [{ n: 'Synthetic', q: 1, sOwn: 1000, sRef: 0, goods: false }] };
    month.kb.d1 = { 1: { clients: [{ name: 'Synthetic patient', patientId: '42', v: 1, s: 1000, r: 1 }] }, 12: { clients: [{ name: 'Synthetic patient', patientId: '42', v: 4, s: 1000, r: 1 }] } };
    month.prostoy.d1 = { normaMin: 1000, zayavkiMin: 500, factMin: 300 };
    month.prostoy.d2 = { schedPct: 80 };
    month.zapis.d1 = { zapis: 1 };
    month.pervichka[3] = { perDoc: { d1: { first: 10, ret: 5, notRet: 5 } } };
    month.naznach.d1 = { 1: { items: [{ n: 'Synthetic referral', a: 2, d: 1, sq: 0, ss: 0, goods: false }] } };
    clearMetricsCache();
    const incomplete = aggregateDeptMonth('2026-01', 'all');
    month.kb.d2 = { 1: { clients: [{ name: 'Different name', patientId: '42', v: 3, s: 1000, r: 1 }] }, 12: { clients: [{ name: 'Different name', patientId: '42', v: 1, s: 1000, r: 1 }] } };
    month.prostoy.d2 = { normaMin: 100, zayavkiMin: 100, factMin: 80 };
    month.zapis.d2 = { zapis: 1 };
    month.pervichka[3].perDoc.d2 = { first: 30, ret: 0, notRet: 30 };
    month.naznach.d2 = { 1: { items: [{ n: 'Synthetic referral', a: 8, d: 2, sq: 0, ss: 0, goods: false }] } };
    clearMetricsCache();
    const complete = aggregateDeptMonth('2026-01', 'all');
    delete month.prostoy.d2.factMin;
    clearMetricsCache();
    const missingFact = aggregateDeptMonth('2026-01', 'all');
    const select = r => ({ sales: r.econ.sales, check: r.econ.avgClient, checkRef: r.econ.avgClientRef, visitCheck: r.econ.avgVisit,
      patients: r.traffic.patients, freq: r.traffic.freq, freq12: r.loyalty.freq12, schedule: r.loyalty.sched,
      own: r.loyalty.ownRec?.pct ?? null, course: r.loyalty.courseIdx, primary: r.loyalty.pvSlices[3]?.pct ?? null,
      conversion: r.cross.naz[1]?.totals.conv ?? null, coverage: r.coverage });
    return { incomplete: select(incomplete), complete: select(complete), missingFact: select(missingFact) };
  })()`, context);
  const x = JSON.parse(JSON.stringify(result));
  assert.equal(x.incomplete.sales, 2000);
  for (const key of ['check', 'checkRef', 'visitCheck', 'patients', 'freq', 'freq12', 'own', 'course', 'primary', 'conversion']) assert.equal(x.incomplete[key], null, key);
  assert.equal(x.incomplete.schedule, null);
  assert.deepEqual(x.incomplete.coverage.avgClient, { coveredDoctors: 1, expectedDoctors: 2, complete: false, missingDoctors: ['d2'] });
  assert.equal(x.complete.check, 2000);
  assert.equal(x.complete.visitCheck, 500);
  assert.equal(x.complete.patients, 1);
  assert.equal(x.complete.freq, 4);
  assert.equal(x.complete.freq12, 5);
  assert.equal(x.complete.own, 50);
  assert.equal(x.complete.course, 50);
  assert.equal(x.complete.primary, 12.5);
  assert.equal(x.complete.conversion, 30);
  assert.equal(x.complete.schedule.pct, 600 / 1100 * 100);
  assert.equal(x.complete.schedule.factPct, 380 / 1100 * 100);
  assert.equal(x.complete.schedule.gapPct, 220 / 1100 * 100);
  assert.equal(x.missingFact.schedule.pct, x.complete.schedule.pct);
  assert.equal(x.missingFact.schedule.factPct, null);
  assert.equal(x.missingFact.schedule.gapPct, null);
  const ui = fs.readFileSync(path.join(build, "app-ui.js"), "utf8");
  vm.runInContext(ui.slice(ui.indexOf("function aggregateCoverageHtml"), ui.indexOf("function renderDepartment()")), context);
  context.incomplete = result.incomplete;
  const notice = vm.runInContext("aggregateCoverageHtml({ coverage: incomplete.coverage })", context);
  assert.match(notice, /средний чек пациента: сопоставимые данные у 1 из 2 врачей/);
  assert.match(notice, /показаны как «—»/);
});

test("department patient union uses IDs first, name fallback and one prioritized group per patient", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    DB.doctors = { d1: { name: 'Synthetic One', aliases: [], dept: 'По умолчанию' }, d2: { name: 'Synthetic Two', aliases: [], dept: 'По умолчанию' } };
    Object.assign(DB.settings.depts['По умолчанию'], { activeVisits: 3, activeM: 12, loyalM: 12, lostM: 12, lostVisits: 2 });
    DB.months = { '2026-01': emptyMonth() };
    const m = DB.months['2026-01'];
    m.vyrabotka.d1 = { items: [] }; m.vyrabotka.d2 = { items: [] };
    m.kb.d1 = { 36: { clients: [
      { name: 'Same Name', patientId: '1', v: 3, r: 1, s: 10 },
      { name: 'Other Name', patientId: '2', v: 1, r: 900, s: 10 },
      { name: 'Name Fallback', v: 1, r: 900, s: 10 }
    ] } };
    m.kb.d2 = { 36: { clients: [
      { name: 'Renamed', patientId: '1', v: 1, r: 900, s: 10 },
      { name: 'Same Name', patientId: '3', v: 3, r: 1, s: 10 },
      { name: '  name   fallback ', v: 3, r: 1, s: 10 }
    ] } };
    clearMetricsCache();
    const merged = aggregateDeptMonth('2026-01', 'all').akb.primary;
    m.kb.d1[12] = m.kb.d1[36]; delete m.kb.d1[36];
    clearMetricsCache();
    const mixed = aggregateDeptMonth('2026-01', 'all').akb.primary;
    return { total: merged.total, active: merged.activeBasePct, lost: merged.lostPct, visits: merged.visits,
      mixed: { windows: mixed.windows, complete: mixed.sourceWindowComplete, active: mixed.activeBasePct } };
  })()`, context);
  const x = JSON.parse(JSON.stringify(result));
  assert.deepEqual(x, { total: 4, active: 75, lost: 25, visits: 12, mixed: { windows: [36], complete: false, active: null } });
});

test("legacy v1 database migrates to the current schema", () => {
  const context = createContext();
  const result = vm.runInContext(`migrateDB({
    version: 1,
    doctors: { d1: { name: 'Тестов Врач', aliases: [] } },
    months: { '2026-01': { vyrabotka: {}, kb: {}, pervichka: {}, prostoy: {}, zapis: {}, manual6: {} } },
    fileLog: []
  })`, context);
  assert.equal(result.version, 4);
  assert.ok(result.months["2026-01"].naznach);
  assert.deepEqual(Object.keys(result.doctors), ["d1"]);
});

test("default settings expose the clinic departments and hide the system fallback profile", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    const before = Object.keys(DB.settings.depts);
    delete DB.settings.departments;
    normalizeProfiles();
    return { before, after: Object.keys(DB.settings.depts), groups: departmentGroups() };
  })()`, context);
  assert.deepEqual(JSON.parse(JSON.stringify(result.before)), JSON.parse(JSON.stringify(result.after)));
  const groups = JSON.parse(JSON.stringify(result.groups));
  assert.deepEqual(Object.keys(groups), ["Хирургия", "Терапия", "Косметология", "Физиотерапия", "Гинекология", "Кардиология и Функциональная диагностика"]);
  assert.deepEqual(groups["Хирургия"], ["Маммология", "Флебология"]);
  assert.deepEqual(groups["Терапия"], ["Эндокринология", "Неврология", "Психотерапия"]);
  assert.deepEqual(groups["Косметология"], ["Косметология", "Эстетисты"]);
  assert.deepEqual(groups["Физиотерапия"], ["Специалисты по телу", "Остеопатия"]);
  assert.deepEqual(groups["Гинекология"], ["Гинекология", "Урология"]);
  assert.deepEqual(groups["Кардиология и Функциональная диагностика"], ["Кардиология", "Функциональная диагностика"]);
  assert.ok(!Object.values(groups).flat().includes("По умолчанию"));
});

test("the clinic roster is available before the first import", () => {
  const context = createContext();
  const names = vm.runInContext("Object.values(DB.doctors).map(d => d.name)", context);
  assert.deepEqual(JSON.parse(JSON.stringify(names)), [
    "Пудовкина", "Чернигова", "Гайнутдинова", "Лушникова", "Кожикина", "Римашевская",
    "Кузьменко", "Лятифова", "Бережная", "Королева", "Дубровская", "Самсонова", "Никифорова", "Перцхелия",
    "Бузина", "Гоголева", "Мановицкая", "Жуйков", "Пан Константин Александрович", "Провоторова", "Ахильгова", "Федроов", "Кузьменков",
  ]);
  const structures = vm.runInContext("Object.fromEntries(Object.entries(DB.doctors).map(([id, d]) => [d.name, doctorStructureLabel(id)]))", context);
  assert.deepEqual(JSON.parse(JSON.stringify(structures)), {
    "Пудовкина": "Косметология · Косметология", "Чернигова": "Косметология · Косметология",
    "Гайнутдинова": "Косметология · Косметология", "Лушникова": "Косметология · Косметология",
    "Кожикина": "Косметология · Эстетисты", "Римашевская": "Косметология · Эстетисты",
    "Кузьменко": "Гинекология · Гинекология", "Лятифова": "Гинекология · Гинекология", "Бережная": "Гинекология · Гинекология",
    "Королева": "Гинекология · Урология", "Дубровская": "Хирургия · Флебология",
    "Самсонова": "Хирургия · Маммология", "Никифорова": "Хирургия · Маммология", "Перцхелия": "Кардиология и Функциональная диагностика · Функциональная диагностика",
    "Бузина": "Терапия · Эндокринология", "Гоголева": "Терапия · Эндокринология",
    "Мановицкая": "Терапия · Эндокринология", "Жуйков": "Терапия · Эндокринология",
    "Пан Константин Александрович": "Кардиология и Функциональная диагностика · Кардиология",
    "Провоторова": "Кардиология и Функциональная диагностика · Кардиология",
    "Ахильгова": "Кардиология и Функциональная диагностика · Кардиология",
    "Федроов": "Терапия · Неврология", "Кузьменков": "Терапия · Психотерапия",
  });
  const headDoctorId = vm.runInContext(`DB.settings.departmentHeadDoctorIds["Кардиология и Функциональная диагностика"]`, context);
  assert.equal(vm.runInContext(`doctorName(${JSON.stringify(headDoctorId)})`, context), "Пан Константин Александрович");
});

test("full names from imports enrich roster cards instead of creating duplicates", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    const before = Object.keys(DB.doctors).length;
    const pudovkinaId = resolveDoctor('Пудовкина Юлия Геннадьевна');
    const fedorovId = resolveDoctor('Федоров Иван Сергеевич');
    return {
      before, after: Object.keys(DB.doctors).length,
      pudovkinaId, pudovkinaName: doctorName(pudovkinaId),
      fedorovId, fedorovName: doctorName(fedorovId)
    };
  })()`, context);
  assert.equal(result.before, 23);
  assert.equal(result.after, 23);
  assert.equal(result.pudovkinaName, "Пудовкина Юлия Геннадьевна");
  assert.equal(result.fedorovName, "Федоров Иван Сергеевич");
});

test("legacy flat therapy assignment becomes the therapy department", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    DB.doctors = { d1: { name: 'Старый Врач', aliases: [], dept: 'Терапия' } };
    normalizeProfiles();
    return {
      department: DB.doctors.d1.department,
      specialization: DB.doctors.d1.specialization,
      resolvedDepartment: resolvedDepartmentName('d1'),
      resolvedSpecialization: resolvedSpecializationName('d1')
    };
  })()`, context);
  assert.equal(result.department, "Терапия");
  assert.equal(result.specialization, undefined);
  assert.equal(result.resolvedDepartment, "Терапия");
  assert.equal(result.resolvedSpecialization, null);
});

test("listed doctors are assigned to their specialization by surname", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    DB.doctors = {
      d1: { name: 'Пудовкина Юлия Геннадьевна', aliases: [] },
      d2: { name: 'Римашевская Анна', aliases: [] },
      d3: { name: 'Королева Мария', aliases: [] },
      d4: { name: 'Дубровская Ольга', aliases: [] },
      d5: { name: 'Перцхелия Нино', aliases: [] },
      d6: { name: 'Провторова Елена', aliases: [] },
      d7: { name: 'Федоров Иван', aliases: [] },
      d8: { name: 'Кузьменков Петр', aliases: [] }
    };
    normalizeProfiles();
    return Object.fromEntries(Object.keys(DB.doctors).map(id => [id, {
      department: resolvedDepartmentName(id), specialization: resolvedSpecializationName(id)
    }]));
  })()`, context);
  const plain = JSON.parse(JSON.stringify(result));
  assert.deepEqual(plain.d1, { department: "Косметология", specialization: "Косметология" });
  assert.deepEqual(plain.d2, { department: "Косметология", specialization: "Эстетисты" });
  assert.deepEqual(plain.d3, { department: "Гинекология", specialization: "Урология" });
  assert.deepEqual(plain.d4, { department: "Хирургия", specialization: "Флебология" });
  assert.deepEqual(plain.d5, { department: "Кардиология и Функциональная диагностика", specialization: "Функциональная диагностика" });
  assert.deepEqual(plain.d6, { department: "Кардиология и Функциональная диагностика", specialization: "Кардиология" });
  assert.deepEqual(plain.d7, { department: "Терапия", specialization: "Неврология" });
  assert.deepEqual(plain.d8, { department: "Терапия", specialization: "Психотерапия" });
});

test("manual doctor structure overrides the surname preset", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    DB.doctors = { d1: {
      name: 'Пудовкина Юлия', aliases: [], structureManual: true,
      department: 'Терапия', specialization: 'Эндокринология'
    } };
    return { department: resolvedDepartmentName('d1'), specialization: resolvedSpecializationName('d1') };
  })()`, context);
  assert.equal(result.department, "Терапия");
  assert.equal(result.specialization, "Эндокринология");
});

test("job-title fallback follows the new department hierarchy", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    DB.doctors = {
      d1: { name: 'Новый Уролог', aliases: [], spec: 'врач-уролог' },
      d2: { name: 'Новый Остеопат', aliases: [], spec: 'врач-остеопат' },
      d3: { name: 'Новый Маммолог', aliases: [], spec: 'врач-маммолог' },
      d4: { name: 'Новый Кардиолог', aliases: [], spec: 'врач-кардиолог' },
      d5: { name: 'Новый Диагност', aliases: [], spec: 'врач функциональной диагностики' }
    };
    return Object.fromEntries(Object.keys(DB.doctors).map(id => [id, doctorStructureLabel(id)]));
  })()`, context);
  const plain = JSON.parse(JSON.stringify(result));
  assert.equal(plain.d1, "Гинекология · Урология");
  assert.equal(plain.d2, "Физиотерапия · Остеопатия");
  assert.equal(plain.d3, "Хирургия · Маммология");
  assert.equal(plain.d4, "Кардиология и Функциональная диагностика · Кардиология");
  assert.equal(plain.d5, "Кардиология и Функциональная диагностика · Функциональная диагностика");
});

test("same department and specialization names keep separate metric profiles", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    DB.settings.departmentProfiles['Косметология'].minVisits = 8;
    DB.settings.depts['Косметология'].minVisits = 4;
    DB.settings.departmentProfiles['Косметология'].scoring.weights.v1 = 70;
    DB.settings.depts['Косметология'].scoring.weights.v1 = 25;
    DB.settings.departmentProfiles['Косметология'].scoring.benchmarks.revenue = 100;
    DB.settings.depts['Косметология'].scoring.benchmarks.revenue = 250;
    DB.doctors = { d1: { name: 'Пудовкина Юлия', aliases: [] } };
    const inheritedGoal = profileForDoctor('d1').scoring.benchmarks.revenue;
    DB.settings.depts['Косметология'].inheritGoals = false;
    return {
      effective: profileForDoctor('d1').scoring.benchmarks.revenue,
      inheritedGoal,
      effectiveMinVisits: profileForDoctor('d1').minVisits,
      effectiveWeight: profileForDoctor('d1').scoring.weights.v1,
      department: departmentProfile('Косметология').scoring.benchmarks.revenue,
      specialization: deptProfile('Косметология').scoring.benchmarks.revenue
    };
  })()`, context);
  assert.equal(result.inheritedGoal, 100);
  assert.equal(result.department, 100);
  assert.equal(result.specialization, 250);
  assert.equal(result.effective, 250);
  assert.equal(result.effectiveMinVisits, 4);
  assert.equal(result.effectiveWeight, 25);
});

test("v1.0.8 structure migrates once and preserves configured profile values", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    const cosmetology = profileCosmetology();
    cosmetology.activeM = 9;
    DB.settings = {
      showScores: true, weightsV: 4,
      departments: { 'Общее отделение': ['Косметология', 'Гинекология', 'Хирургия', 'Терапия', 'Физиотерапия'] },
      departmentProfiles: { 'Общее отделение': defaultProfile() },
      departmentUsesSpecializations: { 'Общее отделение': true },
      depts: {
        'По умолчанию': defaultProfile(), 'Косметология': cosmetology,
        'Гинекология': profileGynecology(), 'Хирургия': profileSurgery(),
        'Терапия': profileTherapy(), 'Физиотерапия': profilePhysiotherapy()
      }
    };
    DB.doctors = { d1: { name: 'Кожикина Анна', aliases: [], department: 'Общее отделение', specialization: 'Косметология' } };
    normalizeProfiles();
    return {
      version: DB.settings.structureV,
      departments: Object.keys(departmentGroups()),
      inheritedActiveM: DB.settings.depts['Эстетисты'].activeM,
      doctor: { department: resolvedDepartmentName('d1'), specialization: resolvedSpecializationName('d1') }
    };
  })()`, context);
  const plain = JSON.parse(JSON.stringify(result));
  assert.equal(plain.version, 2);
  assert.deepEqual(plain.departments, ["Хирургия", "Терапия", "Косметология", "Физиотерапия", "Гинекология", "Кардиология и Функциональная диагностика"]);
  assert.equal(plain.inheritedActiveM, 9);
  assert.deepEqual(plain.doctor, { department: "Косметология", specialization: "Эстетисты" });
});

test("structure v1 moves cardiology and ultrasound diagnostics into the new department without losing profiles", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    const cardiology = cloneProfile(profileTherapy(), ['кардио']);
    cardiology.activeM = 7;
    const ultrasound = cloneProfile(profileSurgery(), ['узи', 'ультразвуков']);
    ultrasound.activeM = 11;
    DB.settings = defaultSettings();
    DB.settings.structureV = 1;
    DB.settings.departments = {
      'Хирургия': ['Маммология', 'Флебология', 'УЗИ'],
      'Терапия': ['Эндокринология', 'Кардиология', 'Неврология', 'Психотерапия'],
      'Косметология': ['Косметология', 'Эстетисты'],
      'Физиотерапия': ['Специалисты по телу', 'Остеопатия'],
      'Гинекология': ['Гинекология', 'Урология']
    };
    DB.settings.depts['Кардиология'] = cardiology;
    DB.settings.depts['УЗИ'] = ultrasound;
    delete DB.settings.depts['Функциональная диагностика'];
    delete DB.settings.departmentProfiles['Кардиология и Функциональная диагностика'];
    delete DB.settings.departmentUsesSpecializations['Кардиология и Функциональная диагностика'];
    delete DB.settings.departmentHeadDoctorIds;
    DB.doctors = {
      d1: { name: 'Провоторова Елена', aliases: [], structureManual: true, department: 'Терапия', specialization: 'Кардиология' },
      d2: { name: 'Перцхелия Нино', aliases: [], structureManual: true, department: 'Хирургия', specialization: 'УЗИ' },
      d3: { name: 'Пан', aliases: [] }
    };
    normalizeProfiles();
    const headId = DB.settings.departmentHeadDoctorIds['Кардиология и Функциональная диагностика'];
    return {
      version: DB.settings.structureV,
      groups: departmentGroups(),
      cardiologyActiveM: DB.settings.depts['Кардиология'].activeM,
      diagnosticsActiveM: DB.settings.depts['Функциональная диагностика'].activeM,
      hasLegacyUltrasound: Boolean(DB.settings.depts['УЗИ']),
      doctors: {
        d1: doctorStructureLabel('d1'), d2: doctorStructureLabel('d2'), d3: doctorStructureLabel('d3')
      },
      headName: doctorName(headId)
    };
  })()`, context);
  const plain = JSON.parse(JSON.stringify(result));
  assert.equal(plain.version, 2);
  assert.deepEqual(plain.groups['Кардиология и Функциональная диагностика'], ['Кардиология', 'Функциональная диагностика']);
  assert.deepEqual(plain.groups['Хирургия'], ['Маммология', 'Флебология']);
  assert.deepEqual(plain.groups['Терапия'], ['Эндокринология', 'Неврология', 'Психотерапия']);
  assert.equal(plain.cardiologyActiveM, 7);
  assert.equal(plain.diagnosticsActiveM, 11);
  assert.equal(plain.hasLegacyUltrasound, false);
  assert.equal(plain.doctors.d1, 'Кардиология и Функциональная диагностика · Кардиология');
  assert.equal(plain.doctors.d2, 'Кардиология и Функциональная диагностика · Функциональная диагностика');
  assert.equal(plain.doctors.d3, 'Кардиология и Функциональная диагностика · Кардиология');
  assert.equal(plain.headName, 'Пан Константин Александрович');
});

test("department profile is used when specializations are disabled", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    const department = defaultProfile();
    department.scoring.benchmarks.revenue = 111111;
    DB.settings.departments = { 'Диагностика': [] };
    DB.settings.departmentProfiles = { 'Диагностика': department };
    DB.settings.departmentUsesSpecializations = { 'Диагностика': false };
    DB.doctors = { d1: { name: 'Врач отделения', aliases: [], department: 'Диагностика' } };
    normalizeProfiles();
    return {
      profileName: resolvedDeptName('d1'),
      specialization: resolvedSpecializationName('d1'),
      revenue: profileForDoctor('d1').scoring.benchmarks.revenue
    };
  })()`, context);
  assert.equal(result.profileName, "Диагностика");
  assert.equal(result.specialization, null);
  assert.equal(result.revenue, 111111);
});

test("specialization can override settings inside one department", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    const department = defaultProfile();
    department.scoring.benchmarks.revenue = 100000;
    const specialization = defaultProfile();
    specialization.scoring.benchmarks.revenue = 250000;
    DB.settings.departments = { 'Диагностика': ['УЗИ'] };
    DB.settings.departmentProfiles = { 'Диагностика': department };
    DB.settings.departmentUsesSpecializations = { 'Диагностика': true };
    DB.settings.depts = { 'По умолчанию': defaultProfile(), 'УЗИ': specialization };
    DB.doctors = {
      d1: { name: 'Врач УЗИ', aliases: [], department: 'Диагностика', specialization: 'УЗИ' },
      d2: { name: 'Врач без специализации', aliases: [], department: 'Диагностика' }
    };
    normalizeProfiles();
    return {
      specialized: profileForDoctor('d1').scoring.benchmarks.revenue,
      base: profileForDoctor('d2').scoring.benchmarks.revenue,
      label: doctorStructureLabel('d1')
    };
  })()`, context);
  assert.equal(result.specialized, 250000);
  assert.equal(result.base, 100000);
  assert.equal(result.label, "Диагностика · УЗИ");
});

test("doctor settings override only goals and keep specialization norms and weights", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    DB.doctors = {
      d1: { name: 'Бузина Врач с целью', aliases: [] },
      d2: { name: 'Гоголева Врач без цели', aliases: [] }
    };
    const inherited = profileForDoctor('d1');
    DB.doctors.d1.metricSettings = {
      minVisits: 9,
      scoring: { weights: { v1: 99 }, enabled: { v1: false }, benchmarks: { revenue: 123456 } }
    };
    const personalized = profileForDoctor('d1');
    const untouched = profileForDoctor('d2');
    return {
      inheritedRevenue: inherited.scoring.benchmarks.revenue,
      inheritedAvgCheck: inherited.scoring.benchmarks.avgCheck,
      personalizedRevenue: personalized.scoring.benchmarks.revenue,
      personalizedAvgCheck: personalized.scoring.benchmarks.avgCheck,
      personalizedMinVisits: personalized.minVisits,
      inheritedMinVisits: inherited.minVisits,
      personalizedWeight: personalized.scoring.weights.v1,
      inheritedWeight: inherited.scoring.weights.v1,
      personalizedEnabled: personalized.scoring.enabled.v1,
      inheritedEnabled: inherited.scoring.enabled.v1,
      untouchedRevenue: untouched.scoring.benchmarks.revenue,
      snapshot: doctorMetricSettingsFromProfile(untouched)
    };
  })()`, context);
  const plain = JSON.parse(JSON.stringify(result));
  assert.equal(plain.personalizedRevenue, 123456);
  assert.equal(plain.personalizedAvgCheck, plain.inheritedAvgCheck);
  assert.equal(plain.personalizedMinVisits, plain.inheritedMinVisits);
  assert.equal(plain.personalizedWeight, plain.inheritedWeight);
  assert.equal(plain.personalizedEnabled, plain.inheritedEnabled);
  assert.equal(plain.untouchedRevenue, plain.inheritedRevenue);
  assert.equal(plain.snapshot.scoring.benchmarks.revenue, plain.untouchedRevenue);
  assert.equal(Object.hasOwn(plain.snapshot, "minVisits"), false);
  assert.equal(Object.hasOwn(plain.snapshot.scoring, "weights"), false);
});

test("replacement protection distinguishes identical and changed slots", () => {
  const context = createContext();
  const identical = vm.runInContext(`(() => { const log = {}; const accepted = acceptSlotReplacement('тест', {a:1}, {a:1}, log); return {accepted, log}; })()`, context);
  assert.equal(identical.accepted, false);
  assert.equal(identical.log.status, "пропущено");
  const changed = vm.runInContext(`(() => { const log = {}; const accepted = acceptSlotReplacement('тест', {a:1}, {a:2}, log); return {accepted, log}; })()`, context);
  assert.equal(changed.accepted, true);
  assert.equal(changed.log.replaced, true);
});

test("metric engine calculates a deterministic synthetic month", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    DB.doctors = { d1: { name: 'Тестов Врач', aliases: [], dept: 'По умолчанию' } };
    DB.months = { '2026-01': emptyMonth() };
    DB.months['2026-01'].vyrabotka.d1 = {
      period: extractPeriod('01.01.2026 - 31.01.2026'),
      items: [{ form: '', cat: 'Прием', n: 'Прием врача', q: 5, sOwn: 100000, sRef: 20000, goods: false }]
    };
    clearMetricsCache();
    const metrics = computeMetrics('d1', '2026-01');
    return { sales: metrics.econ.sales, revenueWithRef: metrics.econ.revenueWithRef, visits: metrics.traffic.visits };
  })()`, context);
  assert.equal(result.sales, 100000);
  assert.equal(result.revenueWithRef, 120000);
  assert.equal(result.visits, null);
});

test("bounded calculation caches reuse scalar summaries, load patient details lazily and invalidate only affected data", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    DB.doctors = { d1: { name: 'Тестов Врач', aliases: [], department: 'Косметология', specialization: 'Косметология' } };
    DB.months = { '2026-01': emptyMonth(), '2026-02': emptyMonth() };
    for (const [monthKey, amount] of [['2026-01', 1000], ['2026-02', 2000]]) {
      DB.months[monthKey].vyrabotka.d1 = { items: [
        { form: '', cat: 'Прием', n: 'Прием врача', q: 1, sOwn: amount, sRef: 0, goods: false }
      ] };
      DB.months[monthKey].kb.d1 = { '36': { clients: [
        { patientId: monthKey, name: 'Синтетический Пациент', s: amount, v: 2, r: 10 }
      ] } };
    }
    clearMetricsCache();
    const january = computeMetrics('d1', '2026-01');
    const february = computeMetrics('d1', '2026-02');
    const scalarStats = metricsCacheStats();
    const januaryAgain = computeMetrics('d1', '2026-01');
    const department = aggregateDeptMonth('2026-01', 'all');
    const departmentAgain = aggregateDeptMonth('2026-01', 'all');
    const reusedStats = metricsCacheStats();
    const detailRows = january.akb.wins[36].clientRows;
    const detailStats = metricsCacheStats();
    invalidateMetricsCache({ dynamicNotes: true });
    const afterNote = computeMetrics('d1', '2026-01');
    invalidateMetricsCache({ months: ['2026-01'] });
    const januaryChanged = computeMetrics('d1', '2026-01');
    const februaryKept = computeMetrics('d1', '2026-02');
    const departmentChanged = aggregateDeptMonth('2026-01', 'all');
    for (let index = 0; index < METRICS_CACHE_LIMITS.metrics + 25; index++) {
      metricsCacheSet(_mcCache, JSON.stringify(['limit-' + index, '2026-03']), index, METRICS_CACHE_LIMITS.metrics);
    }
    const boundedStats = metricsCacheStats();
    return {
      noDetailsDuringScalarCalculation: scalarStats.sizes.kbDetails === 0,
      metricReused: january === januaryAgain,
      departmentReused: department === departmentAgain,
      detailsLoadedOnce: detailRows.length === 1 && detailStats.sizes.kbDetails === 1,
      noteKeptCache: afterNote === january,
      monthInvalidated: januaryChanged !== january,
      otherMonthKept: februaryKept === february,
      departmentInvalidated: departmentChanged !== department,
      metricHits: reusedStats.counters.metrics.hits,
      departmentHits: reusedStats.counters.department.hits,
      boundedSize: boundedStats.sizes.metrics,
      boundedLimit: boundedStats.limits.metrics,
    };
  })()`, context);
  const plain = JSON.parse(JSON.stringify(result));
  assert.equal(plain.noDetailsDuringScalarCalculation, true);
  assert.equal(plain.metricReused, true);
  assert.equal(plain.departmentReused, true);
  assert.equal(plain.detailsLoadedOnce, true);
  assert.equal(plain.noteKeptCache, true);
  assert.equal(plain.monthInvalidated, true);
  assert.equal(plain.otherMonthKept, true);
  assert.equal(plain.departmentInvalidated, true);
  assert.ok(plain.metricHits >= 1);
  assert.ok(plain.departmentHits >= 1);
  assert.equal(plain.boundedSize, plain.boundedLimit);
});

test("doctor dynamics includes average patient check with referrals", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    DB.doctors = { d1: { name: 'Тестов Врач', aliases: [], dept: 'По умолчанию' } };
    DB.months = { '2026-01': emptyMonth(), '2026-02': emptyMonth() };
    DB.months['2026-01'].vyrabotka.d1 = { items: [
      { form: '', cat: 'Прием', n: 'Прием врача', q: 2, sOwn: 1000, sRef: 200, goods: false }
    ] };
    DB.months['2026-02'].vyrabotka.d1 = { items: [
      { form: '', cat: 'Прием', n: 'Прием врача', q: 3, sOwn: 2000, sRef: 1000, goods: false }
    ] };
    DB.months['2026-01'].kb.d1 = { '1': { clients: [
      { name: 'Пациент 1', s: 600, v: 1, r: 10 },
      { name: 'Пациент 2', s: 600, v: 1, r: 10 }
    ] } };
    DB.months['2026-02'].kb.d1 = { '1': { clients: [
      { name: 'Пациент 1', s: 1000, v: 1, r: 10 },
      { name: 'Пациент 2', s: 1000, v: 1, r: 10 },
      { name: 'Пациент 3', s: 1000, v: 1, r: 10 }
    ] } };
    clearMetricsCache();
    const dynamics = computeDoctorDynamics('d1', '2026-02');
    const index = dynamics.rows.findIndex(item => item.key === 'avgClientRef');
    const row = dynamics.rows[index];
    return { name: row.name, values: row.values, delta: row.delta, previousKey: dynamics.rows[index - 1].key };
  })()`, context);
  const plain = JSON.parse(JSON.stringify(result));
  assert.equal(plain.name, "Средний чек пациента с перенаправлениями");
  assert.equal(plain.previousKey, "avgClient");
  assert.deepEqual(plain.values, [600, 1000]);
  assert.ok(Math.abs(plain.delta - 66.66666666666666) < 1e-9);
});

test("completed-referral revenue uses only the doctor-work report", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    DB.doctors = { d1: { name: 'Тестов Врач', aliases: [], dept: 'По умолчанию' } };
    DB.months = { '2026-01': emptyMonth() };
    DB.months['2026-01'].naznach.d1 = { '1': { items: [
      { n: 'Назначенная услуга', a: 1, d: 1, sq: 1, ss: 500, goods: false }
    ] } };
    clearMetricsCache();
    const withoutWork = computeMetrics('d1', '2026-01');

    DB.months['2026-01'].vyrabotka.d1 = { items: [
      { form: '', sourceForm: 'Сотрудник', cat: 'Прием', n: 'Прием врача', q: 1, sOwn: 100, sRef: 0, goods: false }
    ] };
    clearMetricsCache();
    const withWork = computeMetrics('d1', '2026-01');
    return {
      withoutWork: { refRevenue: withoutWork.econ.refRevenue, share: withoutWork.cross.crossShare },
      withWork: { refRevenue: withWork.econ.refRevenue, revenueWithRef: withWork.econ.revenueWithRef, share: withWork.cross.crossShare },
    };
  })()`, context);
  const plain = JSON.parse(JSON.stringify(result));
  assert.deepEqual(plain.withoutWork, { refRevenue: null, share: null });
  assert.deepEqual(plain.withWork, { refRevenue: 0, revenueWithRef: 100, share: 0 });
});

test("personal doctor goal is used by the score calculation", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    DB.doctors = { d1: { name: 'Бузина Врач с личной целью', aliases: [] } };
    const specialization = DB.settings.depts['Эндокринология'];
    for (const key of Object.keys(specialization.scoring.enabled)) specialization.scoring.enabled[key] = false;
    specialization.scoring.enabled.v1 = true;
    specialization.scoring.weights.v1 = 100;
    const own = doctorMetricSettingsFromProfile(profileForDoctor('d1'));
    for (const key of Object.keys(own.scoring.benchmarks)) own.scoring.benchmarks[key] = '';
    own.scoring.benchmarks.revenue = 100;
    DB.doctors.d1.metricSettings = own;
    DB.months = { '2026-01': emptyMonth() };
    DB.months['2026-01'].vyrabotka.d1 = {
      items: [{ form: '', cat: 'Прием', n: 'Прием врача', q: 1, sOwn: 100, sRef: 0, goods: false }]
    };
    clearMetricsCache();
    const metrics = computeMetrics('d1', '2026-01');
    return { total: metrics.scores.total, v1: metrics.scores.vec.v1 };
  })()`, context);
  assert.equal(result.v1, 100);
  assert.equal(result.total, 100);
});

test("department aggregate combines only its selected specializations", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    DB.doctors = {
      d1: { name: 'Врач Косметолог', aliases: [], dept: 'Косметология' },
      d2: { name: 'Врач Терапевт', aliases: [], dept: 'Терапия' }
    };
    DB.months = { '2026-01': emptyMonth() };
    DB.months['2026-01'].vyrabotka.d1 = { items: [{ form: '', cat: 'Прием', n: 'Прием врача', q: 1, sOwn: 100, sRef: 20, goods: false }] };
    DB.months['2026-01'].vyrabotka.d2 = { items: [{ form: '', cat: 'Прием', n: 'Прием врача', q: 1, sOwn: 300, sRef: 30, goods: false }] };
    clearMetricsCache();
    const one = aggregateDeptMonth('2026-01', ['Косметология']);
    const both = aggregateDeptMonth('2026-01', ['Косметология', 'Терапия']);
    return { one: one.econ, both: both.econ, doctors: both.doctors };
  })()`, context);
  assert.equal(result.one.sales, 100);
  assert.equal(result.one.revenueWithRef, 120);
  assert.equal(result.both.sales, 400);
  assert.equal(result.both.revenueWithRef, 450);
  assert.equal(result.both.refRevenue, 50);
  assert.equal(result.doctors, 2);
});

test("dashboards exclude doctors without an individual work report", () => {
  const context = createContext();
  const result = vm.runInContext(`(() => {
    const therapy = '\\u0422\\u0435\\u0440\\u0430\\u043f\\u0438\\u044f';
    const endocrine = '\\u042d\\u043d\\u0434\\u043e\\u043a\\u0440\\u0438\\u043d\\u043e\\u043b\\u043e\\u0433\\u0438\\u044f';
    DB.doctors = {
      d1: { name: 'Core Doctor', aliases: [], department: therapy, specialization: endocrine, structureManual: true },
      d2: { name: 'Primary Return Only', aliases: [], department: therapy, specialization: endocrine, structureManual: true },
    };
    DB.months = { '2026-06': emptyMonth() };
    DB.months['2026-06'].vyrabotka.d1 = {
      items: [{ form: '', cat: 'Visit', n: 'Visit', q: 1, sOwn: 100, sRef: 0, goods: false }],
    };
    DB.months['2026-06'].kb.d2 = { window: 1, patients: [{ group: 'new' }] };
    DB.months['2026-06'].naznach.d2 = { slices: { 1: { count: 2, sum: 50 } } };
    DB.months['2026-06'].prostoy.d2 = { busy: 10, total: 20 };
    DB.months['2026-06'].zapis.d2 = { total: 5, booked: 4 };
    DB.months['2026-06'].pervichka['6'] = {
      period: null,
      perDoc: {
        d1: { visits: 0, first: 100, ret: 40, notRet: 60 },
        d2: { visits: 0, first: 50, ret: 10, notRet: 40 },
      },
    };
    clearMetricsCache();
    const selected = aggregateDeptMonth('2026-06', [endocrine]);
    const all = aggregateDeptMonth('2026-06', 'all');
    return {
      d1Eligible: doctorHasDashboardData('d1', '2026-06'),
      d2Eligible: doctorHasDashboardData('d2', '2026-06'),
      scopedDoctors: doctorsForScopeInMonth('2026-06', true),
      selectedDoctors: selected.doctors,
      selectedPrimaryReturn: selected.loyalty.pvSlices[6],
      allDoctors: all.doctors,
      allPrimaryReturn: all.loyalty.pvSlices[6],
    };
  })()`, context);
  const plain = JSON.parse(JSON.stringify(result));
  assert.equal(plain.d1Eligible, true);
  assert.equal(plain.d2Eligible, false);
  assert.deepEqual(plain.scopedDoctors, ["d1"]);
  assert.equal(plain.selectedDoctors, 1);
  assert.equal(plain.selectedPrimaryReturn.first, 100);
  assert.equal(plain.selectedPrimaryReturn.ret, 40);
  assert.equal(plain.selectedPrimaryReturn.pct, 40);
  assert.equal(plain.allDoctors, 1);
  assert.equal(plain.allPrimaryReturn.pct, 40);
});

test("multiple selections wait for a single manual import and unfinished files stay queued after cancellation", async () => {
  const reads = [], parsed = [], records = [];
  let backups = 0, preparations = 0, cancelAfterSave = false;
  const chosen = { path: "C:/first.xlsx", name: "first.xlsx", modifiedAt: "2026-01-01T00:00:00.000Z" };
  const scanned = { ...chosen, path: "C:/second.xlsx", name: "second.xlsx", sha256: "a".repeat(64) };
  const context = createContext({ desktopAPI: {
    pickInputFiles: async () => [chosen],
    scanInputFolder: async () => [scanned, { ...scanned, path: "C:/old.xlsx", imported: true }],
    readInputFile: async filePath => { reads.push(filePath); return Buffer.from(filePath); },
    hasImportedSource: async () => false,
    saveDatabase: async () => ({}),
    beginImport: async () => { backups++; return { batchId: backups }; },
    saveImport: async payload => {
      records.push(...payload.records);
      if (cancelAfterSave) {
        cancelAfterSave = false;
        vm.runInContext("cancelFileImport()", context);
      }
      return {};
    },
    finishImport: async () => {},
  } });
  const ui = fs.readFileSync(path.join(build, "app-ui.js"), "utf8");
  vm.runInContext(ui.slice(ui.indexOf("const pendingImportFiles"), ui.indexOf("async function desktopReprocessAppointments")), context);
  const controls = new Map();
  context.document.getElementById = id => {
    if (!controls.has(id)) controls.set(id, {
      classList: { toggle() {}, add() {}, remove() {} },
      setAttribute() {}, removeAttribute() {},
    });
    return controls.get(id);
  };
  context.JSZip = JSZip;
  context.prepareAllReports = async () => { preparations++; return true; };
  context.parseTestFile = file => {
    parsed.push(file.name);
    return { name: file.name, status: "загружено" };
  };
  vm.runInContext("renderAll = () => {}; toast = () => {}; processFile = parseTestFile;", context);
  const archive = new JSZip();
  archive.file("inside.xlsx", "synthetic report");
  context.dropped = [new File([await archive.generateAsync({ type: "nodebuffer" })], "dropped.zip")];
  await vm.runInContext("desktopPickInputFiles()", context);
  await vm.runInContext("desktopScanInput()", context);
  await vm.runInContext("queueImportSelection(() => dropped)", context);
  assert.equal(controls.get("btnProcessImports").disabled, false);
  assert.match(controls.get("pendingImportStatus").textContent, /ждут обработки: 3$/);
  assert.deepEqual(reads, []);
  assert.deepEqual(parsed, []);
  assert.equal(backups, 0);
  assert.equal(preparations, 0);

  await vm.runInContext("processPendingImports()", context);
  assert.deepEqual(reads, [chosen.path, scanned.path]);
  assert.deepEqual(parsed, ["first.xlsx", "second.xlsx", "inside.xlsx"]);
  assert.equal(backups, 1);
  assert.equal(preparations, 0, "processing imports leaves report preparation to the user");
  assert.equal(controls.get("btnProcessImports").disabled, true);
  assert.equal(controls.get("pendingImportStatus").textContent, "Очередь пуста");
  assert.equal(records[1].source.path, scanned.path);
  assert.notEqual(records[1].source.sha256, scanned.sha256);
  assert.equal(records.at(-1).log.status, "архив обработан");

  await vm.runInContext("desktopPickInputFiles()", context);
  await vm.runInContext("desktopScanInput()", context);
  cancelAfterSave = true;
  await vm.runInContext("processPendingImports()", context);
  assert.deepEqual(parsed.slice(3), ["first.xlsx"]);
  assert.equal(preparations, 0);
  assert.match(controls.get("pendingImportStatus").textContent, /ждут обработки: 1$/);
  await vm.runInContext("processPendingImports()", context);
  assert.deepEqual(parsed.slice(3), ["first.xlsx", "second.xlsx"]);
  assert.equal(controls.get("btnProcessImports").disabled, true);
});

test("ZIP import rolls back a failed file, defers autosave safely and resumes from committed sources", async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "doctor-renderer-import-"));
  const database = new DatabaseService(path.join(temp, "data.sqlite"));
  t.after(() => { database.close(); fs.rmSync(temp, { recursive: true, force: true }); });
  database.db.exec("CREATE TEMP TRIGGER fail_second_file BEFORE INSERT ON import_events WHEN NEW.month_key = '2026-02' BEGIN SELECT RAISE(ABORT, 'synthetic write failure'); END");
  let reachedFailure, releaseFailure;
  const started = new Promise(resolve => { reachedFailure = resolve; });
  const paused = new Promise(resolve => { releaseFailure = resolve; });
  const handlers = {};
  const main = fs.readFileSync(path.resolve(build, "..", "desktop", "main.cjs"), "utf8");
  vm.runInNewContext(main.slice(main.indexOf('  ipcMain.handle("database:save-import"'), main.indexOf('  ipcMain.handle("database:export-json"')), {
    ipcMain: { handle: (name, handler) => { handlers[name] = handler; } }, database,
    localAdminActor: () => ({}), ensureObject: value => { if (!value || typeof value !== "object") throw Error("invalid object"); return value; },
    runDatabaseWrite: (task, value, records) => task === "database-save-mutation"
      ? database.saveMutation(value, records) : database.saveSnapshot(JSON.parse(value), records),
  });
  const context = createContext({ desktopAPI: {
    saveDatabase: async json => database.saveSnapshot(JSON.parse(json)),
    saveImport: async payload => {
      if (payload.records[0].log.month === "2026-02") { reachedFailure(); await paused; }
      return handlers["database:save-import"]({}, payload);
    },
    hasImportedSource: async hash => database.hasSuccessfulSource(hash),
    beginImport: async options => ({ batchId: database.beginImportBatch(options) }),
    finishImport: async ({ batchId, counts }) => database.finishImportBatch(batchId, counts)
  } });
  context.JSZip = JSZip;
  const expectedErrors = [];
  const preparedMonths = [], progressStatus = {}, progressBar = { removeAttribute() { delete this.value; } };
  context.UI = {};
  context.document.getElementById = id => id === "importProgress" ? progressStatus : id === "importProgressBar" ? progressBar : null;
  context.prepareSpecializationYear = async (month, progress) => {
    const committedMonths = Object.keys(database.loadSnapshot().months);
    assert.equal(month, committedMonths.at(-1));
    assert.ok(database.db.prepare("SELECT status FROM import_batches ORDER BY id DESC LIMIT 1").get().status !== "running");
    progress({ completed: 1, total: committedMonths.length });
    assert.equal(progressBar.value, 1);
    assert.equal(progressBar.max, committedMonths.length);
    assert.match(progressStatus.textContent, /Готовим сводки специализаций/);
    preparedMonths.push(month);
  };
  context.console = { ...console, error: (_message, error) => expectedErrors.push(error.message) };
  const zip = new JSZip();
  for (let month = 1; month <= 3; month++) zip.file(month + ".xlsx", "synthetic " + month);
  context.archive = new File([await zip.generateAsync({ type: "nodebuffer" })], "synthetic.zip");
  vm.runInContext(`
    DB.doctors = {}; DB.months = {}; DB.fileLog = []; DB.dynamicNotes = {};
    renderAll = () => {}; toast = () => {};
    processFile = async file => {
      const month = '2026-0' + file.name[0];
      DB.doctors.d1 = { name: 'Synthetic', aliases: [] };
      ensureMonth(month).vyrabotka.d1 = { items: [{ n: 'Synthetic', q: 1, sOwn: 100 }] };
      return finalizeFileLog({ name: file.name, month, type: 'vyrabotka', status: 'загружено', slot: { t: 'vyrabotka', mk: month, doc: 'd1' } });
    };
  `, context);
  const failedImport = vm.runInContext("handleFilesBatch([archive])", context);
  await started;
  const deferredSave = vm.runInContext("DB.dynamicNotes.concurrent = 'Synthetic note'; saveLocal()", context);
  releaseFailure();
  const failed = JSON.parse(JSON.stringify(await failedImport));
  assert.equal(await deferredSave, true);
  assert.deepEqual(failed, { files: 3, loaded: 1, errors: 1, skipped: 0, unprocessed: 1 });
  assert.deepEqual(Object.keys(database.loadSnapshot().months), ["2026-01"]);
  assert.equal(database.loadSnapshot().dynamicNotes.concurrent, "Synthetic note");
  const sources = database.db.prepare("SELECT file_name, successful FROM source_files ORDER BY id").all();
  assert.deepEqual(sources.map(row => [row.file_name, row.successful]), [["1.xlsx", 1]]);
  assert.equal(database.db.prepare("SELECT status FROM import_batches").get().status, "failed");
  assert.deepEqual(expectedErrors, ["synthetic write failure"]);
  database.db.exec("DROP TRIGGER fail_second_file");
  vm.runInContext(`const originalExpand = expandZips; expandZips = async files => {
    const expanded = await originalExpand(files); for (const file of expanded) file.__source.imported = true; return expanded;
  };`, context);
  const retried = JSON.parse(JSON.stringify(await vm.runInContext("handleFiles([archive])", context)));
  assert.deepEqual(retried, { files: 2, loaded: 2, errors: 0, skipped: 1, unprocessed: 0 });
  assert.deepEqual(Object.keys(database.loadSnapshot().months), ["2026-01", "2026-02", "2026-03"]);
  assert.deepEqual(database.db.prepare("SELECT file_name, successful FROM source_files ORDER BY id").all().map(row => [row.file_name, row.successful]), [["1.xlsx", 1], ["2.xlsx", 1], ["3.xlsx", 1], ["synthetic.zip", 1]]);
  assert.equal(database.db.prepare("SELECT COUNT(*) AS n FROM import_events").get().n, 4);
  assert.deepEqual(preparedMonths, [], "desktop imports do not prepare reports");
  assert.equal(progressBar.hidden, true);
});

test("save queue coalesces ordinary snapshots but keeps atomic import commands ordered", async () => {
  let started, release;
  const ready = new Promise(resolve => { started = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const writes = [];
  let failImport = false;
  const context = createContext({ desktopAPI: {
    saveDatabase: async json => { writes.push([JSON.parse(json).dynamicNotes.revision, null]); if (writes.length === 1) { started(); await gate; } return {}; },
    saveImport: async payload => { writes.push([JSON.parse(payload.snapshot).dynamicNotes.revision, payload.records[0].source.sha256]); if (failImport) throw Error("synthetic queue failure"); return {}; }
  } });
  const first = vm.runInContext("DB.dynamicNotes = { revision: 0 }; saveLocal()", context);
  await ready;
  const saves = vm.runInContext(`(() => {
    DB.dynamicNotes.revision = 1; const one = saveLocal();
    DB.dynamicNotes.revision = 2; const two = saveLocal();
    DB.dynamicNotes.revision = 3; const imported = saveLocal([{ source: { sha256: 'a'.repeat(64) }, log: { status: 'загружено' } }]);
    DB.dynamicNotes.revision = 4; const four = saveLocal();
    return Promise.all([one, two, imported, four]);
  })()`, context);
  release();
  assert.equal(await first, true);
  assert.deepEqual(Array.from(await saves), [true, true, true, true]);
  assert.deepEqual(writes, [[0, null], [2, null], [3, "a".repeat(64)], [4, null]]);
  context.console = { ...console, error: () => {} };
  vm.runInContext("toast = () => {}", context);
  failImport = true;
  const failed = await vm.runInContext(`(() => {
    DB.dynamicNotes.revision = 5; const imported = saveLocal([{ source: { sha256: 'b'.repeat(64) }, log: { status: 'загружено' } }]);
    DB.dynamicNotes.revision = 6; return Promise.all([imported, saveLocal()]);
  })()`, context);
  assert.deepEqual(Array.from(failed), [false, false]);
  assert.deepEqual(writes[writes.length - 1], [5, "b".repeat(64)]);
  assert.equal(await vm.runInContext("DB.dynamicNotes.revision = 4; saveLocal()", context), true);
  assert.deepEqual(writes[writes.length - 1], [4, null]);
});

test("desktop scoped saves send revisioned notes, settings and import-month mutations", async () => {
  const writes = [];
  let revision = 0;
  const saveMutation = async (mutation, records = null) => {
    const plain = JSON.parse(JSON.stringify(mutation));
    assert.equal(plain.expectedRevision, revision);
    writes.push({ mutation: plain, records });
    revision++;
    return { months: 1, doctors: 1, dataRevision: revision };
  };
  const context = createContext({ desktopAPI: {
    saveDatabaseMutation: mutation => saveMutation(mutation),
    saveImport: payload => saveMutation(payload.mutation, payload.records),
    saveDatabase: async () => { throw new Error("full snapshot should not be used"); },
  } });
  assert.equal(await vm.runInContext("DB.dynamicNotes.note = 'точечно'; saveLocal({ dynamicNotes: true })", context), true);
  assert.equal(await vm.runInContext("DB.settings.showScores = false; saveLocal({ settings: true })", context), true);
  assert.equal(await vm.runInContext(`(() => {
    DB.doctors.d1 = { name: 'Synthetic', aliases: [] };
    DB.months['2026-01'] = emptyMonth();
    DB.months['2026-01'].vyrabotka.d1 = { items: [{ n: 'Synthetic', q: 1, sOwn: 100 }] };
    DB.fileLog = [{ status: 'загружено' }];
    return saveLocal([{ source: { sha256: 'c'.repeat(64) }, log: { status: 'загружено', slot: { t: 'vyrabotka', mk: '2026-01', doc: 'd1' } } }]);
  })()`, context), true);

  assert.deepEqual(Object.keys(writes[0].mutation).sort(), ["deleteDoctors", "deleteMonths", "doctors", "dynamicNotes", "expectedRevision", "months", "version"]);
  assert.deepEqual(writes[0].mutation.dynamicNotes, { note: "точечно" });
  assert.equal(writes[0].mutation.settings, undefined);
  assert.equal(writes[1].mutation.settings.showScores, false);
  assert.deepEqual(Object.keys(writes[1].mutation.months), []);
  assert.deepEqual(Object.keys(writes[2].mutation.months), ["2026-01"]);
  assert.ok(Object.keys(writes[2].mutation.doctors).includes("d1"));
  assert.ok(Object.keys(writes[2].mutation.doctors).length > 1, "import mutation carries roster changes without historical months");
  assert.equal(writes[2].mutation.fileLog.length, 1);
  assert.equal(writes[2].records[0].source.sha256, "c".repeat(64));
});

test("desktop initialization loads SQLite history through bounded month selections", async () => {
  const seedContext = createContext();
  const seed = JSON.parse(JSON.stringify(vm.runInContext(`(() => {
    DB.months = {};
    for (let index = 1; index <= 25; index++) {
      const year = 2024 + Math.floor((index - 1) / 12);
      const month = String(((index - 1) % 12) + 1).padStart(2, '0');
      DB.months[year + '-' + month] = emptyMonth();
    }
    return DB;
  })()`, seedContext)));
  const allMonths = seed.months;
  const monthKeys = Object.keys(allMonths).sort();
  const requests = [];
  const context = createContext({ desktopAPI: {
    initialize: async () => ({ snapshot: { ...seed, months: {}, monthKeys }, summary: { dataRevision: 7 }, config: {} }),
    loadDatabaseMonths: async keys => {
      requests.push([...keys]);
      return { months: Object.fromEntries(keys.map(key => [key, allMonths[key]])), dataRevision: 7 };
    },
    saveDatabaseMutation: async () => ({ dataRevision: 8 }),
  } });
  await vm.runInContext("loadDesktopDatabase()", context);
  assert.deepEqual(requests.map(keys => keys.length), [24, 1]);
  assert.equal(vm.runInContext("Object.keys(DB.months).length", context), 25);
  assert.equal(vm.runInContext("desktopDataRevision", context), 7);
});

test("desktop autosave works immediately without an authentication session", async () => {
  const context = createContext({ desktop: true });
  const saved = await vm.runInContext(`(async () => {
    DB.doctors = { d1: { name: 'Тестов Врач', aliases: [] } };
    DB.months = { '2026-01': emptyMonth() };
    return saveLocal();
  })()`, context);
  assert.equal(saved, true);
  assert.equal(context.savedSnapshots.length, 1);
  const snapshot = JSON.parse(context.savedSnapshots[0]);
  assert.equal(snapshot.doctors.d1.name, "Тестов Врач");
  assert.ok(snapshot.months["2026-01"]);
});

test("saving the desktop session waits for the comment write without resaving reports", async () => {
  const writes = [], preparations = [];
  let release, notifyStarted, failMutation = false;
  const started = new Promise(resolve => { notifyStarted = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const context = createContext({ desktopAPI: {
    saveDatabase: async json => { writes.push(JSON.parse(json)); return { dataRevision: writes.length }; },
    saveDatabaseMutation: async mutation => {
      writes.push(JSON.parse(JSON.stringify(mutation)));
      notifyStarted();
      await gate;
      if (failMutation) throw new Error("synthetic write failure");
      return { dataRevision: writes.length };
    },
  } });
  const button = { textContent: "Сохранить изменения", disabled: false };
  context.document.getElementById = id => id === "btnSaveSession" ? button : null;
  context.cancelSpecializationPreparation = () => preparations.push(true);
  context.console = { ...console, error() {} };
  const ui = fs.readFileSync(path.join(build, "app-ui.js"), "utf8");
  vm.runInContext(ui.slice(ui.indexOf("async function saveSessionState"), ui.indexOf("function renderData")), context);
  vm.runInContext("toast = () => {}", context);
  assert.equal(await vm.runInContext("DB.months['2026-01'] = emptyMonth(); saveLocal()", context), true);

  const note = vm.runInContext("DB.dynamicNotes.note = 'Комментарий'; saveLocal({ dynamicNotes: true })", context);
  await started;
  const saved = vm.runInContext("saveSessionState()", context);
  assert.equal(button.disabled, true);
  assert.equal(writes.length, 2);
  release();
  assert.equal(await note, true);
  assert.equal(await saved, true);
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[1].dynamicNotes, { note: "Комментарий" });
  assert.deepEqual(writes[1].months, {});
  assert.equal(preparations.length, 1, "only the initial data save invalidates reports");

  failMutation = true;
  assert.equal(await vm.runInContext("DB.dynamicNotes.note = 'Повтор'; saveLocal({ dynamicNotes: true })", context), false);
  assert.equal(await vm.runInContext("saveSessionState()", context), true);
  assert.equal(writes.length, 4);
  assert.equal(writes[3].dynamicNotes.note, "Повтор");
});

test("browser notes survive reopening without rewriting the database or connected JSON file", async () => {
  const storage = new Map(), fileWrites = [];
  const localStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key),
  };
  const fileHandle = {
    name: "test.json",
    queryPermission: async () => "granted",
    createWritable: async () => ({
      write: async value => fileWrites.push(JSON.parse(value)),
      close: async () => {},
    }),
  };
  const open = () => {
    const context = createContext();
    Object.assign(context, { localStorage, fileHandle });
    vm.runInContext("loadLocal(); autosaveHandle = fileHandle", context);
    return context;
  };
  const original = createContext();
  const legacy = vm.runInContext(`
    normalizeProfiles();
    DB.months['2026-01'] = emptyMonth();
    DB.dynamicNotes.legacy = 'Старый комментарий';
    JSON.stringify(DB)
  `, original);
  const key = vm.runInContext("LS_KEY", original);
  localStorage.setItem(key, legacy);

  const context = open();
  assert.equal(await vm.runInContext("DB.dynamicNotes.note = 'Новый комментарий'; saveLocal({ dynamicNotes: true })", context), true);
  assert.ok(localStorage.getItem(key) === legacy, "the base snapshot was rewritten");
  assert.equal(fileWrites.length, 0);

  const reopened = open();
  assert.equal(vm.runInContext("DB.dynamicNotes.legacy", reopened), "Старый комментарий");
  assert.equal(vm.runInContext("DB.dynamicNotes.note", reopened), "Новый комментарий");
  assert.equal(await vm.runInContext("delete DB.dynamicNotes.legacy; saveLocal({ dynamicNotes: true })", reopened), true);
  assert.equal(vm.runInContext("DB.dynamicNotes.legacy", open()), undefined);
  assert.equal(fileWrites.length, 0);

  assert.equal(await vm.runInContext("saveLocal()", reopened), true);
  assert.equal(fileWrites.length, 1);
  assert.deepEqual(fileWrites[0].dynamicNotes, { note: "Новый комментарий" });
  assert.ok(fileWrites[0].months["2026-01"]);
  assert.equal(vm.runInContext("DB.dynamicNotes.note", open()), "Новый комментарий");
});

test("browser save confirms and stores the complete current session snapshot", async () => {
  const context = createContext();
  const saved = await vm.runInContext(`(async () => {
    DB.doctors = { d1: { name: 'Сессионный Врач', aliases: [], department: 'Терапия' } };
    DB.dynamicNotes = { 'doctor|2026-01|d1': 'Комментарий текущей сессии' };
    return saveLocal();
  })()`, context);
  assert.equal(saved, true);
  assert.equal(context.localSnapshots.length, 1);
  const snapshot = JSON.parse(context.localSnapshots[0]);
  assert.equal(snapshot.doctors.d1.name, "Сессионный Врач");
  assert.equal(snapshot.dynamicNotes["doctor|2026-01|d1"], "Комментарий текущей сессии");
});
