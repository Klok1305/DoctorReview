"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path"), vm = require("node:vm");
const { webcrypto } = require("node:crypto");
const { DatabaseService } = require("../desktop/services/database.cjs");
const { BackgroundTaskQueue } = require("../desktop/services/background-task-queue.cjs");
const { preparePersistedReportYear, readPreparedReport } = require("../desktop/services/report-calculation-service.cjs");
const root = path.resolve(__dirname, "..");
const sources = ["app-core.js", "app-parsers.js", "app-metrics.js", "report-worker.js", "report-performance.js", "leadership-conclusions.js"]
  .map(file => fs.readFileSync(path.join(root, "build", file), "utf8")).join("\n");
const plain = value => JSON.parse(JSON.stringify(value));

function context(snapshot, api) {
  const c = vm.createContext({ console, window: api ? { desktopAPI: api } : {},
    localStorage: { getItem: () => null, setItem() {} }, Intl, snapshot });
  vm.runInContext(sources, c);
  if (snapshot) vm.runInContext("DB=snapshot;clearMetricsCache()", c);
  return c;
}

function fixture() {
  const c = context();
  vm.runInContext(`
    DB.doctors={d0:{name:'Синтетический Врач Первый',aliases:[],department:'A',specialization:'X',structureManual:true},
      d1:{name:'Синтетический Врач Второй',aliases:[],department:'A',specialization:'X',subdept:'Группа',structureManual:true}};
    DB.settings.depts.X=defaultProfile(); DB.settings.depts.X.subdivisions=['Группа'];
    DB.settings.departments={A:['X']};DB.settings.departmentUsesSpecializations={A:true};DB.months={};
    for (const key of ['2025-01','2025-12','2026-01','2026-03']) {
      const m=DB.months[key]=emptyMonth();
      for (const [index,id] of Object.keys(DB.doctors).entries()) {
        m.vyrabotka[id]={items:[{n:'Прием',q:2,sOwn:1000*(index+1),sRef:100,goods:false}]};
        m.kb[id]=Object.fromEntries([1,6,12,36].map(win=>[win,{clients:Array.from({length:100},(_,i)=>
          ({name:'Синтетический Пациент '+i,patientId:'synthetic-'+i,v:i%6+1,r:i%900,s:100+i}))}]));
      }
      m.primaryPatients={perDoc:{d0:{patients:[{name:'Синтетический Первичный',primary:1,visits:1,revenue:500,source:'Сайт'}]},d1:{patients:[]}}};
    }
    delete DB.months['2026-01'].kb.d1[36];
  `, c);
  return plain(vm.runInContext("DB", c));
}

function databaseFixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "klinvekt-report-ready-"));
  const databasePath = path.join(directory, "test.sqlite");
  const database = new DatabaseService(databasePath), snapshot = fixture();
  database.saveSnapshot(snapshot);
  t.after(() => { database.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  return { database, databasePath, snapshot };
}

const doctorJob = { tab: "doctor", month: "2026-03", doctorId: "d0" };
const departmentJob = { tab: "department", month: "2026-03", filter: ["X"], department: "A" };
const specializationJob = { tab: "dept", month: "2026-03", filter: "X", subFilter: "Группа" };

function selection(snapshot, job = doctorJob) {
  const c = context(snapshot);
  c.job = job;
  return plain(vm.runInContext("desktopReportSelection(job)", c));
}

test("manual preparation persists report parts once and reopens only the selected report", async t => {
  const { database, databasePath, snapshot } = databaseFixture(t);
  const queue = new BackgroundTaskQueue();
  t.after(() => queue.close());
  const read = job => queue.run("report-view", { databasePath, selection: selection(snapshot, job) });
  assert.equal((await read(doctorJob)).prepared, null);
  assert.equal(database.db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name='report_calculation_parts'").get().n, 0,
    "looking for a report cannot initiate preparation");

  const progress = [];
  const first = await queue.run("report-year", { databasePath, year: "2026" }, { onProgress: value => progress.push(value) });
  assert.deepEqual(first, { ready: true, fromCache: false });
  assert.ok(progress.some(value => value.stage === "calculate" && value.completed === value.total));
  assert.ok(progress.some(value => value.stage === "save"));
  assert.equal(progress.at(-1).stage, "ready");
  assert.ok(database.db.prepare("SELECT count(*) AS n FROM report_calculation_parts WHERE year='2026'").get().n > 1);
  const againProgress = [];
  const again = await queue.run("report-year", { databasePath, year: "2026" }, { onProgress: value => againProgress.push(value) });
  assert.deepEqual(again, { ready: true, fromCache: true });
  assert.ok(againProgress.every(value => !["calculate", "save"].includes(value.stage)));

  const cases = [
    [doctorJob, `({ base:reportClientBaseSummary('d0','2026-03',12).seg,
      doctor:computeMetrics('d0','2026-03').econ, previousDecember:computeMetrics('d0','2025-12').econ,
      primary:doctorPrimaryPatients('d0','2026-03') })`],
    [departmentJob, `({ totals:aggregateDeptMonth('2026-03',['X']).econ,
      missing:aggregateDeptMonth('2026-01',['X']).akb.primary.seg,
      primary:specializationActivityMonth('2026-03','all','all',departmentDoctorIds('2026-03','A'),[]) })`],
    [specializationJob, `({ totals:aggregateDeptMonth('2026-03','X','Группа').econ,
      history:specializationClientBaseHistory('2026-03','X','Группа').series })`],
  ];
  for (const [job, expression] of cases) {
    const expected = plain(vm.runInContext(expression, context(snapshot)));
    const reopened = await read(job);
    assert.ok(reopened.prepared);
    const c = context(snapshot);
    c.prepared = reopened.prepared;
    vm.runInContext(`hydratePreparedReportYear(prepared);specializationCalculations=prepared;preparedMetricsForRender=prepared.metrics;
      computeMetricsRaw=computeKbSummary=aggregateDeptMonthRaw=computeDoctorPrimaryPatients=()=>{throw Error('Unexpected recomputation');};`, c);
    assert.deepEqual(plain(vm.runInContext(expression, c)), expected);
    if (job.tab === "doctor") {
      assert.equal(reopened.prepared.primaryPatients.size, 1);
      assert.ok([...reopened.prepared.metrics.keys()].every(key => JSON.parse(key)[0] === "d0"));
      assert.equal(vm.runInContext("reportClientBaseSummary('d0','2026-03',12).clientRows.length", c), 100);
      assert.equal(vm.runInContext("computeMetrics('d0','2026-03').extras.kb1.clientRows.length", c), 100);
      assert.equal(vm.runInContext("adminClientBaseSummary('d0','2026-03').clientRows.length", c), 100);
    } else {
      assert.equal(reopened.prepared.primaryPatients.size, 0);
      assert.ok([...reopened.prepared.metrics.keys()].every(key => JSON.parse(key)[1] === "2026-03"));
    }
  }
});

test("prepared periods stay current after notes and later imports, and stale or damaged parts are recoverable", t => {
  const { database, databasePath, snapshot } = databaseFixture(t);
  const prepare = (force = false) => preparePersistedReportYear({ databasePath, year: "2026", force });
  const read = job => readPreparedReport({ databasePath, selection: selection(snapshot, job) });
  assert.equal(prepare().fromCache, false);
  const original = read(doctorJob).prepared.metrics.get('["d0","2026-03"]').econ;
  snapshot.dynamicNotes = { note: "Синтетический комментарий" };
  database.saveSnapshot(snapshot);
  assert.equal(prepare().fromCache, true);
  assert.ok(read(doctorJob).prepared);
  snapshot.months["2026-04"] = structuredClone(snapshot.months["2026-03"]);
  database.saveSnapshot(snapshot);
  assert.ok(read(doctorJob).prepared, "a later month does not invalidate this report");
  assert.equal(read({ ...doctorJob, month: "2026-04" }).prepared, null);
  snapshot.months["2025-01"].vyrabotka.d0.items[0].sOwn = 20000;
  database.saveSnapshot(snapshot);
  assert.equal(read(doctorJob).prepared, null, "historical comparisons use the new source data");
  assert.equal(prepare().fromCache, false);
  assert.notEqual(read(doctorJob).prepared.metrics.get('["d0","2026-03"]').econ.prevY, original.prevY);

  database.db.prepare("UPDATE report_calculation_parts SET payload=? WHERE year=? AND kind=? AND subject=?")
    .run(Buffer.from("damaged part"), "2026", "doctor", '["d1","2026-03"]');
  assert.ok(read(doctorJob).prepared, "one profile reads no chunks belonging to the other doctor");
  assert.equal(read({ ...doctorJob, doctorId: "d1" }).needsRepair, true);
  assert.equal(prepare(true).fromCache, false);
  assert.ok(read({ ...doctorJob, doctorId: "d1" }).prepared);
});

test("a desktop page fetches saved calculations and only a manual action prepares the year", async t => {
  const { database, databasePath, snapshot } = databaseFixture(t);
  const controls = new Map(), reads = [], preparations = [], draws = [], cancellations = [], leadershipDraws = [];
  let releaseRead, startedRead, delay = false;
  const readStarted = new Promise(resolve => { startedRead = resolve; });
  const api = {
    prepareReportYear: async request => { preparations.push(request.year); return preparePersistedReportYear({ databasePath, ...request }); },
    readPreparedReport: async request => {
      reads.push(request.selection);
      const result = readPreparedReport({ databasePath, selection: request.selection });
      if (delay) return new Promise(resolve => { releaseRead = () => resolve(result); startedRead(); });
      return result;
    },
    cancelBackgroundOperation: async operationId => { cancellations.push(operationId); },
    saveDatabaseMutation: async mutation => database.saveMutation(mutation),
  };
  const c = context(snapshot, api);
  Object.assign(c, {
    UI: { tab: "doctor", docId: "d0", docMonth: "2026-03" }, sortDoctorIdsAlphabetically: ids => ids,
    crypto: webcrypto, performance, setTimeout, clearTimeout, draws, leadershipDraws,
    loadMobilePublicationComments: async months => Object.fromEntries(months.map(periodKey =>
      [periodKey, database.listComments({ periodKey })])),
    Option: function (label, value) { Object.assign(this, { label, value }); },
    Worker: function () { throw Error("No calculation worker should start while opening a prepared report"); },
    document: { getElementById: id => {
      if (!controls.has(id)) controls.set(id, { innerHTML: "", textContent: "", value: id === "leadershipScope" ? "department" : "",
        classList: { toggle() {} }, removeAttribute() {}, replaceChildren() {}, querySelector: () => ({ addEventListener() {} }) });
      return controls.get(id);
    } },
  });
  c.revision = database.summary().dataRevision;
  vm.runInContext(`
    desktopDataRevision=revision;desktopSnapshotNeeded=false;
    renderLeadershipCards = selected => leadershipDraws.push(selected);
  `, c);
  const open = "renderPreparedReport('doctor',()=>draws.push(computeMetrics(UI.docId,UI.docMonth).econ.sales))";
  assert.equal(await vm.runInContext(open, c), false);
  assert.match(controls.get("doctorBody").innerHTML, /Отчёт ещё не подготовлен/);
  const unpreparedReadCount = reads.length;
  await vm.runInContext("renderLeadership()", c);
  assert.equal(controls.get("leadershipStatus").textContent, "");
  assert.deepEqual(plain(leadershipDraws[0].doctorIds).sort(), ["d0", "d1"]);
  assert.equal(reads.length, unpreparedReadCount, "leadership comments open without prepared calculations");
  assert.equal(preparations.length, 0);
  assert.equal(await vm.runInContext("prepareAllReports()", c), true);
  assert.deepEqual(preparations, ["2026", "2025"]);
  assert.equal(await vm.runInContext(open, c), true);
  assert.deepEqual(draws, [1000]);
  assert.deepEqual(plain(reads.at(-1).doctorIds), ["d0"]);
  const requestCount = reads.length;
  await vm.runInContext(open, c);
  assert.equal(reads.length, requestCount, "a repeat uses the same prepared profile in memory");

  vm.runInContext("preparedDesktopReports.clear()", c);
  delay = true;
  const pending = vm.runInContext(open, c);
  await readStarted;
  assert.equal(await vm.runInContext("DB.dynamicNotes.note='Обычный комментарий';saveLocal({dynamicNotes:true})", c), true);
  vm.runInContext("cancelReportPreparation()", c);
  releaseRead();
  assert.equal(await pending, false);
  assert.equal(cancellations.length, 1);
  assert.deepEqual(draws, [1000, 1000]);
  delay = false;
  assert.equal(await vm.runInContext(open, c), true);
  assert.deepEqual(draws, [1000, 1000, 1000]);

  vm.runInContext("computeMetrics = () => { throw Error('Unexpected recomputation'); };", c);
  const preparedReadCount = reads.length;
  await vm.runInContext("renderLeadership()", c);
  assert.equal(reads.length, preparedReadCount);
  assert.equal(await vm.runInContext(`
    saveLeadershipFields([[leadershipNoteKeys(leadershipDraws.at(-1)).commentKey, 'Синтетический вывод руководителя']])
  `, c), true);
  assert.equal(database.loadSnapshot().dynamicNotes['["leadership","2026-03","department","A"]'], "Синтетический вывод руководителя");
  await vm.runInContext("renderLeadership()", c);
  assert.equal(vm.runInContext("leadershipNoteValues(leadershipNoteKeys(leadershipDraws.at(-1))).comment", c),
    "Синтетический вывод руководителя");
  assert.deepEqual(preparations, ["2026", "2025"]);
});

test("manual desktop calculation reopens in memory until a changed input or a fresh session", async t => {
  const { database, databasePath, snapshot } = databaseFixture(t);
  const api = {readPreparedReport: ({selection}) => readPreparedReport({databasePath, selection})};
  function session() {
    const controls = new Map();
    const c = context(structuredClone(snapshot), api);
    const listeners = new Map();
    let calculations = 0;
    const workerContext = context();
    class CalculationWorker {
      postMessage(message) {
        const m = structuredClone(message);
        workerContext.message = m;
        if (m.type === "start") vm.runInContext("DB=message.snapshot;clearMetricsCache()", workerContext);
        if (m.type === "month") vm.runInContext("DB.months[message.key]=message.month", workerContext);
        if (m.type === "calculate") {
          calculations++;
          const prepared = vm.runInContext("prepareReportCalculations(message.job)", workerContext);
          this.onmessage({data: {prepared: structuredClone(prepared)}});
        }
      }
      terminate() {}
    }
    Object.assign(c, {UI:{tab:"doctor",docId:"d0",docMonth:"2026-03"}, sortDoctorIdsAlphabetically: ids => ids,
      crypto:webcrypto, performance, Worker:CalculationWorker, Blob, URL, setTimeout,
      requestAnimationFrame: callback => callback(), document:{getElementById(id) {
        if (!controls.has(id)) controls.set(id,{textContent:"synthetic source",querySelector: selector => ({
          addEventListener: (_type, callback) => listeners.set(selector,callback),
        })});
        return controls.get(id);
      }},
    });
    c.revision = database.summary().dataRevision;
    vm.runInContext("desktopDataRevision=revision;desktopSnapshotNeeded=false",c);
    const open = () => vm.runInContext("renderPreparedReport('doctor',()=>{globalThis.sales=computeMetrics(UI.docId,UI.docMonth).econ.sales;})",c);
    return {c, open, calculate: () => listeners.get("[data-calculate-report]")(), count: () => calculations};
  }
  const first = session();
  assert.equal(await first.open(),false);
  await first.calculate();
  assert.equal(first.c.sales,1000);
  assert.notEqual(await first.open(),false);
  assert.equal(first.count(),1);
  assert.equal(await session().open(),false);
  vm.runInContext('invalidateMetricsCache({months:["2026-03"]})',first.c);
  assert.equal(await first.open(),false);
});
