"use strict";
// Synthetic desktop data path. No Electron window, DOM layout or Chromium IPC timing.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const v8 = require("node:v8");
const { setImmediate: yieldTurn } = require("node:timers/promises");
const { DatabaseService } = require("../desktop/services/database.cjs");
const { BackgroundTaskQueue } = require("../desktop/services/background-task-queue.cjs");

const source = ["app-core.js", "app-parsers.js", "app-metrics.js", "report-worker.js", "report-performance.js"]
  .map(file => fs.readFileSync(path.join(__dirname, "../build", file), "utf8")).join("\n");
const evaluate = (context, code) => vm.runInContext(code, context);
function context(api) {
  const controls = new Map();
  const document = { getElementById(id) {
    if (!controls.has(id)) controls.set(id, { querySelector: () => ({ addEventListener() {} }) });
    return controls.get(id);
  } };
  const c = vm.createContext({ window: { desktopAPI: api }, Intl, localStorage: {getItem(){return null;}}, document,
    performance, crypto, console, setTimeout, clearTimeout, Worker: function () {}, sortDoctorIdsAlphabetically: ids => ids,
    UI: {docId:"d0", docMonth:"2026-12", departmentMonth:"2026-12", departmentFilter:"all"} });
  evaluate(c, source);
  return c;
}
async function main() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "klinvekt-startup-"));
  const databasePath = path.join(directory, "synthetic.sqlite");
  const database = new DatabaseService(databasePath);
  const queue = new BackgroundTaskQueue();
  try {
    const seed = context();
    const snapshot = evaluate(seed, `DB.doctors={}; DB.months={};
      for(let i=0;i<4;i++) DB.doctors['d'+i]={name:'Синтетический '+i,aliases:[],structureManual:true};
      normalizeProfiles();
      for(let n=1;n<=12;n++){
        const m=DB.months['2026-'+String(n).padStart(2,'0')]=emptyMonth();
        for(const id of Object.keys(DB.doctors)){
          m.vyrabotka[id]={items:[{n:'Прием',q:2,sOwn:1000+n,sRef:100,goods:false}]};
          m.kb[id]=Object.fromEntries([1,6,12,36].map(win=>[win,{clients:Array.from({length:600},(_,i)=>
            ({name:'Синтетический '+i,patientId:id+'-'+i,v:i%6+1,r:i%900,s:100+i}))}]));
        }
      } DB`);
    database.saveSnapshot(snapshot);
    const startup = [], scenarios = {};
    let current, profile, reads = 0;
    // Execute the checked-in handler and preload API; substitute V8 transport for Electron IPC.
    const mainSource = fs.readFileSync(path.join(__dirname, "../desktop/main.cjs"), "utf8");
    const handlerSource = mainSource.slice(mainSource.indexOf('  ipcMain.handle("database:load-months"'),
      mainSource.indexOf('  ipcMain.handle("reports:prepare-year"'));
    let handleMonths, preload;
    vm.runInNewContext(handlerSource, {database, ensureObject: value => value,
      ipcMain: {handle(_channel, handler) { handleMonths = handler; }}});
    const electron = {
      contextBridge: {exposeInMainWorld(_key, api) { preload = api; }},
      ipcRenderer: {async invoke(channel, payload) {
        assert.equal(channel, "database:load-months");
        await yieldTurn();
        const start = performance.now();
        const value = handleMonths(null, payload);
        const read = performance.now();
        const bytes = v8.serialize(value);
        const sent = performance.now();
        const received = v8.deserialize(bytes);
        const end = performance.now();
        current.push({months:payload.monthKeys?.length ?? 1, read:read-start, encode:sent-read, decode:end-sent,
          turn:end-start, bytes:bytes.length});
        return received;
      }},
    };
    const preloadSource = fs.readFileSync(path.join(__dirname, "../desktop/preload.cjs"), "utf8");
    vm.runInNewContext(preloadSource, {require: () => electron, setTimeout,
      JSON: {parse(value) {
        const start = performance.now();
        const result = JSON.parse(value);
        profile.parse.push(performance.now() - start);
        return result;
      }},
    });
    const api = {
      initialize: async () => ({snapshot:database.loadSnapshotSelection({monthKeys:[]}),summary:database.summary()}),
      async loadDatabaseMonths(keys) {
        const result = await preload.loadDatabaseMonths(keys);
        const start = performance.now();
        // Approximate the final isolate crossing separately. Chromium uses contextBridge.
        const received = structuredClone(result);
        profile.bridgeCopy += performance.now() - start;
        return received;
      },
      async readPreparedReport({selection}) {
        reads++;
        return queue.run("report-view",{databasePath,selection});
      },
      saveDatabaseMutation: value => queue.run("database-save-mutation", {databasePath,value}),
    };
    async function start() {
      const c = context(api);
      current = [];
      profile = {parse: [], bridgeCopy: 0};
      let last = performance.now(), maxGap = 0;
      const sample = () => {
        const now = performance.now();
        maxGap = Math.max(maxGap, now - last);
        last = now;
      };
      const timer = setInterval(sample, 5);
      const begin = performance.now();
      try {
        await evaluate(c,"loadDesktopDatabase()");
        sample();
      } finally { clearInterval(timer); }
      startup.push({elapsed:performance.now()-begin, maxGap, ...profile, batches:current});
      assert.equal(evaluate(c,"Object.keys(DB.months).length"),12);
      return c;
    }
    let c = await start();
    async function open(label, tab="doctor") {
      const beforeReads = reads, begin = performance.now();
      const result = await evaluate(c, 'renderPreparedReport('+JSON.stringify(tab)+',()=>{globalThis.sales=computeMetrics("d0",UI.docMonth).econ.sales;})');
      scenarios[label] = { elapsed:performance.now()-begin, reads:reads-beforeReads, shown:result!==false };
    }
    await open("unprepared");
    assert.equal(scenarios.unprepared.shown,false);
    const begin = performance.now();
    const stages = {};
    await queue.run("report-year",{databasePath,year:"2026"}, {onProgress({stage}) {
      stages[stage] ??= performance.now();
    }});
    scenarios.yearComputeMs = stages.save - stages.calculate;
    scenarios.yearSaveMs = stages.ready - stages.save;
    scenarios.explicitYearMs = performance.now()-begin;
    await open("prepared");
    await open("repeat");
    evaluate(c,'UI.docMonth="2026-11"');
    await open("period");
    evaluate(c,'UI.docMonth="2026-12"');
    await open("department","department");
    await open("return");
    assert.equal(c.sales,1012);
    assert.equal(scenarios.repeat.reads+scenarios.return.reads,0);
    c = await start();
    await open("restart");
    assert.equal(c.sales,1012);
    assert.equal(await evaluate(c,'DB.months["2026-12"].vyrabotka.d0.items[0].sOwn=5555;saveLocal({months:["2026-12"]})'),true);
    await open("changed");
    assert.equal(scenarios.changed.shown,false);
    c = await start();
    await open("changedRestart");
    assert.equal(scenarios.changedRestart.shown,false);
    console.log(JSON.stringify({startup,scenarios}));
  } finally {
    await queue.idle(); queue.close(); database.close();
    fs.rmSync(directory,{recursive:true,force:true});
  }
}
main().catch(error => {console.error(error);process.exitCode=1;});
