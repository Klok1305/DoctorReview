"use strict";

// Synthetic renderer model and real standalone packager. DOM capture and IPC are excluded.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");
const { createStandaloneViewerHtml } = require("../desktop/services/viewer-package-service.cjs");
const build = file => fs.readFileSync(path.join(__dirname, "../build", file), "utf8");

async function main() {
  const c = vm.createContext({ window: { crypto: crypto.webcrypto }, TextEncoder, Intl, localStorage: { getItem: () => null } });
  for (const file of ["app-core.js", "app-parsers.js", "app-metrics.js", "viewer-html-sanitizer.js"]) vm.runInContext(build(file), c);
  const ui = build("app-ui.js");
  vm.runInContext(ui.slice(ui.indexOf("const REPORT_MODEL_FORMAT ="), ui.indexOf("function reportModelJsonAdapter")), c);
  const periods = ["2026-01", "2026-02", "2026-03"];
  const doctors = Array.from({ length: 8 }, (_, i) => ({ doctorId: "d" + i, department: "A", specialization: "X" }));
  Object.assign(c, { periods, doctors });
  vm.runInContext(`DB.doctors={}; DB.months={}; DB.settings.depts.X=defaultProfile();
    for(const {doctorId} of doctors) DB.doctors[doctorId]={name:doctorId,department:"A",specialization:"X",aliases:[],structureManual:true};
    for(const period of periods){const m=DB.months[period]=emptyMonth();for(const {doctorId} of doctors)
      m.vyrabotka[doctorId]={items:[{n:"Прием",q:5,sOwn:1000,sRef:100,goods:false}]};}`, c);
  const start = performance.now();
  const rows = vm.runInContext('periods.flatMap(periodKey=>doctors.map(({doctorId})=>({periodKey,doctorId,sales:computeMetrics(doctorId,periodKey).econ.sales})))', c);
  const aggregated = performance.now();
  const pages = [];
  for (const periodKey of periods) {
    const selected = rows.filter(row => row.periodKey === periodKey);
    const shared = "<table>" + selected.map(row => "<tr><td>" + row.sales + "</td></tr>").join("").repeat(4096) + "</table>";
    for (const { doctorId, sales } of selected) {
      for (const [pageType, scopeId, html] of [["department","A",shared],["specialization","X",shared],["doctor",doctorId,"<p>"+sales+"</p>"]])
        pages.push({ doctorId, periodKey, pageType, scopeId, title:scopeId, html });
    }
  }
  const composed = performance.now();
  const reportModel = await c.createImmutableReportModel(periods, pages);
  const modeled = performance.now();
  const credentials = { doctors: doctors.map(({doctorId}, i) => ({doctorId, pinVersion:1,pinCode:String(1000+i)})), admin:{pinCode:"123456",pinVersion:1} };
  const stages = {};
  const result = await createStandaloneViewerHtml({ doctors, periods, credentials, reportModel }, event => {
    if (event.completed === 0) stages[event.stage] = performance.now();
    if (event.stage === "grants" && event.completed === event.total) stages.assembled = performance.now();
  });
  const packaged = performance.now();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "viewer-export-"));
  try {
    fs.writeFileSync(path.join(dir,"viewer.html"),result.buffer);
    console.log(JSON.stringify({ aggregation:aggregated-start, fixtureHtml:composed-aggregated, model:modeled-composed,
      prepare:stages.pages-modeled, pages:stages.grants-stages.pages, grants:stages.assembled-stages.grants, html:packaged-stages.assembled, standalone:packaged-modeled, write:performance.now()-packaged, revision:reportModel.revision }));
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
}
main().catch(error => { console.error(error); process.exitCode=1; });
