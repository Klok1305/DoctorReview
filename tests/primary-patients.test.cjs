"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const { File } = require("node:buffer"), { webcrypto } = require("node:crypto");
const XLSX = require("../build/xlsx.full.min.js");
const { cloudPrivacyPatterns, assertCloudPatientPrivacy } = require("../desktop/services/cloud-privacy.cjs");
const { validateCloudReport } = require("../desktop/services/cloud-report-model.cjs");
const { renderCloudReport } = require("../mobile-server/cloud-report-renderer.cjs");
const presentation = require("../mobile-pilot/report-presentation.js");
const root = path.resolve(__dirname, "..");
function context() {
  const c = vm.createContext({ console, window: { addEventListener() {} }, navigator: {},
    document: { getElementById: () => null, querySelectorAll: () => [], addEventListener() {}, createElement: () => ({ style: {} }) },
    localStorage: { getItem: () => null, setItem() {} }, setTimeout, clearTimeout, Intl, TextDecoder, TextEncoder,
    crypto: webcrypto, Blob, File, XLSX, confirm: () => true });
  vm.runInContext(fs.readFileSync(path.join(root, "mobile-pilot/report-presentation.js"), "utf8"), c);
  for (const file of ["app-core.js", "app-parsers.js", "app-metrics.js", "report-worker.js", "cloud-report-data.js", "app-ui.js"]) {
    vm.runInContext(fs.readFileSync(path.join(root, "build", file), "utf8"), c, { filename: file });
  }
  vm.runInContext(`DB.doctors = { d1: { name: 'Тестов Врач Первый', aliases: [], department: 'Косметология' } }; DB.months = {};`, c);
  return c;
}
function primarySheet({ sourceCol = 4 } = {}) {
  const row = (name, primary, clinic, visits, revenue, source) => {
    const values = [name, null, null, null, null, primary, null, clinic, null, visits, revenue];
    if (source != null) values[sourceCol] = source;
    return values;
  };
  const rows = [["Период: 01.01.2026 - 31.01.2026"],
    ["Клиника", null, null, null, null, "Количество первичных", "Сумма первичный", "Количество первичных клиника", "Сумма первичный клиника", "Количество итого", "Сумма"],
    ["Врач"], Array.from({ length: 5 }, (_, i) => i === 0 ? "Клиент" : i === sourceCol ? "Источник информации" : null), ["Услуга"],
    row("Клиника", 1, 1, 3, 300), row("Тестов Врач Первый", 1, 1, 3, 300),
    row("Первичный Пациент Секретный", 1, 1, 2, 200, "Рекомендация"), row("Услуга А", 1, 1, 50, 200),
    row("Повторный Пациент Секретный", null, null, 1, 100), row("Услуга Б", null, null, 90, 100),
  ];
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws["!rows"] = rows.map((_, i) => ({ level: i === 6 ? 1 : [7, 9].includes(i) ? 2 : [8, 10].includes(i) ? 3 : 0 }));
  return { rows, ws };
}
function plain(value) { return JSON.parse(JSON.stringify(value)); }

test("primary XLS parser uses patient hierarchy, shifted source, doctor totals and not service quantities", async () => {
  const c = context();
  for (const sourceCol of [3, 4]) {
    Object.assign(c, primarySheet({ sourceCol }));
    const parsed = plain(vm.runInContext("parsePrimaryPatients(rows, extractHeaderInfo(rows), ws)", c));
    assert.equal(vm.runInContext("detectReportType(rows)", c), "primaryPatients");
    assert.equal(parsed.checked, true);
    assert.equal(parsed.perDoc.length, 1);
    assert.equal(parsed.perDoc[0].patients.length, 2);
    assert.deepEqual(parsed.perDoc[0].patients.map(row => row.visits), [2, 1]);
    assert.equal(parsed.perDoc[0].patients[0].source, "Рекомендация");
    assert.equal(parsed.perDoc[0].patients[1].primary, 0);
  }
  const book = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(book, c.ws, "Данные");
  c.file = new File([XLSX.write(book, { type: "buffer", bookType: "xlsx" })], "имя-не-важно.xlsx");
  vm.runInContext("loadBundledLibrary = () => {};", c);
  c.confirm = () => { throw new Error("Первый импорт не должен спрашивать о замене"); };
  const log = await vm.runInContext("processFile(file)", c);
  assert.equal(log.status, "загружено");
  assert.equal(log.slot.t, "primaryPatients");
  const summary = plain(vm.runInContext("doctorPrimaryPatients('d1', '2026-01')", c));
  assert.equal(summary.current.count, 1); assert.equal(summary.current.total, 2); assert.equal(summary.current.share, 50);
  assert.equal(summary.patients[0].visits, 2); assert.equal(summary.patients[0].revenue, 200);
  const duplicate = await vm.runInContext("processFile(file)", c);
  assert.equal(duplicate.skipReason, "identical");
  const snapshot = plain(vm.runInContext("DB", c));
  c.snapshot = snapshot;
  assert.equal(vm.runInContext("applyLoadedDatabase(snapshot); doctorPrimaryPatients('d1', '2026-01').current.count", c), 1);
});

function cohort(c) {
  vm.runInContext(`
    const p = (name, primary, visits, revenue) => ({ name, primary, primaryClinic: 0, visits, revenue, source: 'Источник' });
    DB.months = Object.fromEntries(['2025-12','2026-01','2026-02','2026-03','2026-04'].map(key => [key, emptyMonth()]));
    const set = (key, patients) => { DB.months[key].primaryPatients = {perDoc:{d1:{patients}}}; };
    set('2025-12', [p('Старый Пациент',1,10,9000)]);
    set('2026-01', [p('Семёнов Пациент Первый',1,1,100),p('Двойной Пациент',1,1,200),p('Тройной Пациент',1,2,300),p('Повторный Пациент',0,3,400)]);
    set('2026-02', [p('  СЕМЕНОВ   ПАЦИЕНТ ПЕРВЫЙ ',0,0,0),p('Двойной Пациент',0,1,250),p('Тройной Пациент',0,1,350)]);
    set('2026-03', [p('Апрель Не Считать',0,1,10)]);
    set('2026-04', [p('Будущий Пациент',1,7,9999)]);
    for (const key of ['2026-01','2026-02','2026-03']) DB.months[key].naznach.d1 = {'1':{items:[],patientDetailsAvailable:true,patientAssignments:[]}};
    DB.months['2026-02'].naznach.d1['1'].patientAssignments = [
      {name:'Двойной Пациент',n:'Приём кардиолога',executor:'Другой Врач',assigned:1,goods:false},
      {name:'Тройной Пациент',n:'Товар',assigned:1,goods:true},
      {name:'Тройной Пациент',n:'Себе',executor:'Тестов Врач Первый',assigned:1,goods:false},
      {name:'Семёнов Пациент Первый',n:'Не назначено',assigned:0,goods:false},
    ];
    DB.months['2026-03'].vyrabotka.d1={items:[{n:'Прием',q:1,sOwn:100,goods:false}]};
  `, c);
}

test("primary cohort keeps year/cutoff, distinct patients, exact name matching, own visits/revenue and 1/2/3+ denominators", () => {
  const c = context(); cohort(c);
  const result = plain(vm.runInContext("doctorPrimaryPatients('d1','2026-03')", c));
  assert.deepEqual(result.missingMonths, []); assert.equal(result.patients.length, 3);
  assert.deepEqual(result.patients.map(p => p.visits).sort(), [1,2,3]);
  assert.deepEqual(result.patients.map(p => p.revenue).sort((a,b)=>a-b), [100,450,650]);
  assert.deepEqual(result.buckets.map(b=>b.count), [1,1,1]);
  result.buckets.forEach(b=>assert.ok(Math.abs(b.share - 100/3) < 1e-10));
  assert.equal(result.patients.find(p=>p.name==='Двойной Пациент').referral.status, true);
  assert.equal(result.patients.find(p=>p.name==='Тройной Пациент').referral.status, false);
  assert.equal(result.patients.find(p=>p.name.includes('Семёнов')).referral.status, false);
  assert.equal(vm.runInContext("primaryPatientReferrals('d1','2026-02','Двойной П.').status", c), false);
});

test("missing months, invalid numbers and legacy/overlapping referrals stay unknown rather than zero/no", () => {
  const c=context();
  assert.equal(vm.runInContext("doctorPrimaryPatients('d1','2026-03').yearCount",c),null);
  assert.deepEqual(plain(vm.runInContext("doctorPrimaryPatients('d1','2026-03').buckets.map(bucket=>bucket.count)",c)),[null,null,null]);
  cohort(c);
  vm.runInContext(`delete DB.months['2026-02'].primaryPatients;
    delete DB.months['2026-03'].naznach.d1['1'];
    DB.months['2026-03'].naznach.d1['3']={patientDetailsAvailable:true,patientAssignments:[]};`,c);
  const summary=plain(vm.runInContext("doctorPrimaryPatients('d1','2026-03')",c));
  assert.deepEqual(summary.missingMonths,['2026-02']); assert.equal(summary.unknownVisits,3);
  assert.deepEqual(summary.buckets.map(b=>b.count),[0,0,0]);
  for(const row of summary.patients){assert.equal(row.visits,null);assert.equal(row.revenue,null);assert.equal(row.referral.status,row.name==='Двойной Пациент'?true:null);}
  assert.equal(vm.runInContext("primaryPatientReferrals('d1','2026-03','Двойной Пациент').status",c),null);
  vm.runInContext(`DB.months['2026-03'].primaryPatients.perDoc.d1.patients[0].primary=null;`,c);
  assert.equal(vm.runInContext("doctorPrimaryPatients('d1','2026-03').current.count",c),null);
});

test("appointments preserve patient/nomenclature/executor and require the referral labour role", () => {
  const c=context();
  c.rows=[['Отбор: Трудовая роль "Назначение": Направление'],
    ['Направивший врач',null,null,null,'Количество назначено','Количество выполнено','Продажи',null],
    ['Номенклатура/Специализация',null,null,null,null,null,'Количество','Сумма'],
    ['Документ','Клиент','Врач - исполнитель','Номенклатура'],
    ['Тестов Врач Первый',null,null,null,1,0,0,0],['Прием 1','Первичный Пациент','Другой Врач','Прием кардиолога',1,0,0,0]];
  c.ws={};
  const parsed=plain(vm.runInContext("parseNaznacheniya(rows,extractHeaderInfo(rows),ws)",c));
  assert.equal(parsed.doctorRaw,'Тестов Врач Первый');
  assert.equal(parsed.patientDetailsAvailable,true);
  assert.deepEqual(parsed.patientAssignments,[{name:'Первичный Пациент',patientId:null,n:'Прием кардиолога',executor:'Другой Врач',assigned:1,goods:false}]);
  c.rows[0]=['Отбор: Трудовая роль "Назначение": Сотрудник'];
  assert.equal(vm.runInContext("parseNaznacheniya(rows,{otborName:'Тестов Врач Первый'},ws).patientDetailsAvailable",c),false);
  c.rows[0]=['Отбор: Трудовая роль "Назначение": Направление. Направивший врач Равно "Тестов Врач Первый"'];
  assert.equal(vm.runInContext("extractHeaderInfo(rows).otborName",c),'Тестов Врач Первый');
});

test("Admin/Viewer markup and online numeric report share the cohort while cloud retains no patient registry", () => {
  const c=context();cohort(c);
  const html=vm.runInContext("primaryPatientsReportHtml('d1','2026-03')",c);
  assert.match(html,/tblPrimaryMonth/);assert.match(html,/tblPrimaryYear/);assert.match(html,/Семёнов Пациент Первый/);
  const report=plain(vm.runInContext("cloudDoctorReport('d1','2026-03',[])",c));
  assert.doesNotThrow(()=>validateCloudReport(report,{periodKey:'2026-03',doctorId:'d1',title:'Тестовый Врач'}));
  assert.equal(report.numbers.metrics.find(m=>m.id==='primary.year.count').value,3);
  assert.equal(report.numbers.metrics.find(m=>m.id==='primary.month.count').value,0);
  const patterns=cloudPrivacyPatterns(vm.runInContext('DB',c));
  assert.ok(patterns.includes('Двойной Пациент'));
  assert.doesNotThrow(()=>assertCloudPatientPrivacy([{report}],patterns));
  assert.throws(()=>assertCloudPatientPrivacy([{report:{note:'Двойной Пациент'}}],patterns),/пациента/);
  assert.doesNotMatch(JSON.stringify(report),/Семёнов|Двойной Пациент|Тройной Пациент|patientAssignments/);
  assert.match(renderCloudReport(report,'Врач'),/Первичные пациенты врача/);
});

test("V4 share series preserves missing calendar months and compares percentages rather than patient counts", () => {
  const c=context();
  vm.runInContext(`for(const [key,active,total] of [['2026-01',1,2],['2026-03',3,4]]){
    const m=ensureMonth(key); m.kb.d1=Object.fromEntries([6,12,36].map(window=>[window,{clients:Array.from({length:total},(_,i)=>({name:'Пациент '+i,v:i<active?10:1,r:20,s:100}))}])); }
    clearMetricsCache();`,c);
  const series=plain(vm.runInContext("adminClientBaseSeries('d1','2026-03')",c));
  assert.equal(series.months.length,3);assert.equal(series.bases[1],null);
  assert.equal(vm.runInContext("clientBaseShareMovement(75,50)",c),'Доля выросла на 25 п.п.');
  assert.equal(vm.runInContext("clientBaseShareMovement(50,null)",c),'Нет данных за предыдущий месяц');
  const report=plain(vm.runInContext("cloudDoctorReport('d1','2026-03',[])",c));
  const chart=report.vectors[3].windows[0].sections[0].charts.find(c=>c.id==='partition-shares');
  assert.deepEqual(chart.series[0].values,[50,null,75]);
  const html = renderCloudReport(report, 'Врач');
  assert.match(html, /data-client-base-definitions/);
  assert.doesNotMatch(html, /data-client-base-composition/);
  assert.match(html, /data-client-base-share-table/);
  assert.doesNotMatch(html, /data-chart="[^"]*partition-shares/);
  assert.match(html, /class="num period-best"[^>]*>75%/);
  assert.match(html, /class="num period-worst"[^>]*>50%/);
  assert.match(html, /<td class="num ">—<\/td>/);
});

test("V4 period colours respect direction, ties, missing data and displayed precision", () => {
  assert.deepEqual(presentation.periodValueStates([3.6,3.60001,null,5]), ['period-worst','period-worst','','period-best']);
  assert.deepEqual(presentation.periodValueStates([40,20,null,20],true), ['period-worst','period-best','','period-best']);
  assert.deepEqual(presentation.periodValueStates([0,0,null]), ['','','']);
  assert.deepEqual(presentation.periodValueStates([null,NaN,undefined]), ['','','']);
  assert.deepEqual(presentation.periodValueStates([0,10],true), ['period-best','period-worst']);
});

test("V4 circular composition includes exact counts/shares and handles empty, missing and single-group bases", () => {
  const html=presentation.clientBaseCompositionHtml([25,47,70,108],'Сентябрь 2026');
  assert.equal((html.match(/<path /g)||[]).length,4);
  for(const share of ['10%','18,8%','28%','43,2%']) assert.ok(html.includes(share));
  assert.match(html,/Клиентская база: 250 чел\./);
  assert.doesNotMatch(presentation.clientBaseCompositionHtml([0,0,0,0]),/<svg/);
  assert.match(presentation.clientBaseCompositionHtml([null,null,null,null]),/нет данных/);
  assert.equal((presentation.clientBaseCompositionHtml([3,0,0,0]).match(/<circle /g)||[]).length,1);
  assert.doesNotMatch(presentation.reportHelpHtml('<p>Пояснение</p>'),/<details[^>]*\sopen/);
});

test("all report groups use the same exclusive partition as the 36-month chart and retain exact windows", () => {
  const c=context();
  vm.runInContext(`const m=ensureMonth('2026-03');
    const rows=[{patientId:'a',name:'А',v:4,r:183,s:100},{patientId:'b',name:'Б',v:9,r:20,s:200},
      {patientId:'c',name:'В',v:4,r:184,s:300},{patientId:'d',name:'Г',v:2,r:366,s:400},
      {patientId:'e',name:'Д',v:2,r:183,s:500},{patientId:'f',name:'Е',v:4,r:365,s:600}];
    m.kb.d1={12:{clients:rows},36:{clients:rows},6:{clients:[{patientId:'a',name:'А',v:4,r:183},{patientId:'b',name:'Б',v:3,r:20},{patientId:'e',name:'Д',v:2,r:183}]}};
    DB.settings.departmentProfiles['Косметология'].clientBasePartition={loyalVisits:4,activeM:6,lostM:12,lostAnyVisits:false};
    DB.settings.depts['Косметология'].clientBaseReport={activeVisits:50,loyalVisits:50};
    clearMetricsCache();`,c);
  const base=plain(vm.runInContext("reportClientBaseSummary('d1','2026-03',12)",c));
  assert.deepEqual(base.seg,{active:2,loyalSleep:2,newRisk:1,lost:1});
  assert.equal(Object.values(base.seg).reduce((sum,count)=>sum+count,0),base.total);
  assert.ok(Math.abs(base.activeBasePct-200/6)<1e-10);
  const rows=plain(vm.runInContext("reportClientBaseSummary('d1','2026-03',12).clientRows",c));
  assert.deepEqual(rows[0].groups,['active']);
  assert.deepEqual(rows[2].groups,['loyalSleep']);
  assert.deepEqual(rows[3].groups,['lost']);
  assert.deepEqual(rows[1].groups,['active']);
  assert.ok(rows.every(row=>row.groups.length===1));
  const long=plain(vm.runInContext("reportClientBaseSummary('d1','2026-03',36)",c));
  assert.deepEqual(long.seg,plain(vm.runInContext("adminClientBaseSummary('d1','2026-03').seg",c)));
  const history=plain(vm.runInContext("clientBasePartitionHistorySection('d1','2026-03')",c));
  assert.deepEqual(history.charts[0].series.map(series=>series.values.at(-1)),Object.values(long.seg));
  assert.deepEqual(plain(vm.runInContext("clientBaseDefinitionSection(deptParams('d1')).rows.map(row=>row[0])",c)),presentation.clientBaseGroups.map(group=>group.label));
  const short=plain(vm.runInContext("reportClientBaseSummary('d1','2026-03',6)",c));
  assert.deepEqual(short.seg,{active:1,loyalSleep:0,newRisk:2,lost:0});
  assert.deepEqual(Object.keys(short.groupAvailable),['active','loyalSleep','newRisk','lost']);
  assert.equal(vm.runInContext("reportClientBaseSummary('d1','2026-03',24)",c),null,'no window substitution');
  vm.runInContext("delete DB.months['2026-03'].kb.d1[6]; invalidateMetricsCache({months:['2026-03']});",c);
  assert.ok(Math.abs(vm.runInContext("reportClientBaseSummary('d1','2026-03',12).activeBasePct",c)-200/6)<1e-10);
});

test("primary source pies share exact counts and whole-cohort percentages, with unknown/ambiguous sources retained", () => {
  const c=context();cohort(c);
  vm.runInContext(`const names=['Рекомендация пациента','Сайт клиники','ПроДокторов','ВКонтакте','Неизвестный канал','Интернет и рекомендация'];
    DB.months['2026-01'].primaryPatients.perDoc.d1.patients=names.map((source,i)=>({name:'Первичный '+i,source,primary:1,visits:1,revenue:100}));
    DB.months['2026-02'].primaryPatients.perDoc.d1.patients=[{name:'Первичный 0',source:'Интернет',primary:1,visits:1,revenue:100},{name:'Новый февраль',source:'СберЗдоровье',primary:1,visits:1,revenue:100}];`,c);
  const summary=plain(vm.runInContext("doctorPrimarySources(doctorPrimaryPatients('d1','2026-02'))",c));
  assert.deepEqual(summary.year.counts,[1,1,2,1,2]);assert.equal(summary.year.total,7);
  assert.deepEqual(summary.month.counts,[0,1,1,0,0]);assert.equal(summary.month.total,2);
  assert.ok(Math.abs(summary.year.shares.reduce((s,v)=>s+v,0)-100)<1e-10);
  assert.ok(Math.abs(summary.year.shares[0]-100/7)<1e-10);
  const report=plain(vm.runInContext("cloudDoctorReport('d1','2026-02',[])",c));
  assert.doesNotThrow(()=>validateCloudReport(report,{periodKey:'2026-02',doctorId:'d1',title:'Врач'}));
  const charts=report.vectors[4].sections.find(section=>section.title==='Источники первичных пациентов').charts;
  assert.deepEqual(charts[0].series[0].values,summary.year.counts);assert.deepEqual(charts[1].series[0].values,summary.month.counts);
  assert.ok(Math.abs(report.numbers.metrics.find(metric=>metric.id==='primary.sources.year.0.share').value-100/7)<1e-10);
  const html=vm.runInContext("primaryPatientsReportHtml('d1','2026-02',{registry:false})",c);
  assert.equal((html.match(/data-primary-source-composition/g)||[]).length,2);
  assert.equal((html.match(/>Прочее<\/span>/g)||[]).length,2);
  assert.match(html,/>Прочее: /);
  assert.match(html,/Неизвестный канал — 1/);assert.match(html,/14,3%/);
  for (const chart of charts) {
    assert.equal(chart.labels[4],"Прочее");
    chart.labels[4]="Не распределено";
  }
  const online=renderCloudReport(report,'Врач');
  assert.equal((online.match(/data-primary-source-composition/g)||[]).length,2);assert.match(online,/14,3%/);
  assert.equal((online.match(/>Прочее<\/span>/g)||[]).length,2);
  assert.doesNotMatch(JSON.stringify(report),/Неизвестный канал|Первичный 0/,'cloud contains aggregates only');
  vm.runInContext("delete DB.months['2026-01'].primaryPatients;",c);
  const partial=plain(vm.runInContext("doctorPrimarySources(doctorPrimaryPatients('d1','2026-02'))",c));
  assert.equal(partial.year.complete,false);assert.equal(partial.year.total,2);
  assert.equal(vm.runInContext("doctorPrimarySources(doctorPrimaryPatients('d1','2026-03')).month.total",c),0);
  assert.deepEqual(plain(vm.runInContext("doctorPrimarySources(doctorPrimaryPatients('d1','2026-05')).month.counts",c)),[null,null,null,null,null]);
});

test("source mapping rejects conflicting duplicates and mixed categories without guessing", () => {
  const c=context();
  assert.deepEqual(plain(vm.runInContext(`['Яндекс.Карты','Инстаграмм','Ютуб','ВК','Дзен','Яндекс-Дзен','СС','Агрегаторы']
    .map(source => primarySourceCategory({source}))`, c)), [1,3,3,3,3,3,3,2]);
  const result=plain(vm.runInContext(`primarySourcesSummary(primaryPatientRows([
    {name:'Один',source:'Сайт клиники',primary:1,visits:1,revenue:0},
    {name:'Один',source:'Рекомендация врача',primary:1,visits:1,revenue:0},
    {name:'Два',source:'Рекомендация из Instagram',primary:1,visits:1,revenue:0},
    {name:'Три',source:'',primary:1,visits:1,revenue:0}]),true)`,c));
  assert.deepEqual(result.counts,[0,0,0,0,3]);assert.equal(result.total,3);
  assert.match(presentation.primarySourcesHtml({year:result,month:result},'Март 2026','2026'),/Противоречивые источники/);
  const empty = presentation.specializationPrimarySummaryHtml([["Итого по специализации", "0"]], [0,0,0,0,0]);
  assert.match(empty, /<tfoot>[\s\S]*Итого по специализации<\/th><td class="num">0<\/td>/);
  assert.match(empty, /В этом периоде первичных пациентов нет/);
  assert.doesNotMatch(empty, /<svg/);
});

function departmentPrimaryFixture(c) {
  vm.runInContext(`
    DB.settings.departments = { 'Отделение А': ['X'], 'Отделение Б': ['X'] };
    DB.settings.depts.X = defaultProfile();
    DB.doctors = Object.fromEntries(['d1','d2','d3','old'].map((id, i) => [id, {
      name: 'Врач ' + i, aliases: [], department: id === 'd3' ? 'Отделение Б' : 'Отделение А',
      specialization: 'X', structureManual: true,
    }]));
    DB.months = Object.fromEntries(['2025-12','2026-01','2026-03','2026-04'].map(key => [key, emptyMonth()]));
    const p = (name, visits = 1, source = 'Рекомендация', primary = 1) => ({ name, visits, source, primary });
    for (const [key, month] of Object.entries(DB.months)) {
      for (const id of ['d1','d2','d3', ...(key === '2026-01' ? ['old'] : [])]) {
        month.vyrabotka[id] = { items: [{ n: 'Приём', q: 1, sOwn: 100, goods: false }] };
      }
      month.primaryPatients = { perDoc: {
        d1: { patients: [p('Общий Пациент'), p('  ОБЩИЙ   ПАЦИЕНТ  '), p('Повторный Пациент', 3, '', 0)] },
        d2: { patients: [p('Общий Пациент', 2), p('Второй Пациент', 1, 'Сайт')] },
        d3: { patients: [p('Пациент другого отделения')] },
        ...(key === '2026-01' ? { old: { patients: [p('Пациент бывшего врача')] } } : {}),
      } };
    }
    UI.departmentMonth = '2026-03'; UI.departmentFilter = 'Отделение А';
    clearMetricsCache();
  `, c);
}

test("Пациент Якорной is reported separately from primary counts, shares and registers", () => {
  const c = context(); departmentPrimaryFixture(c);
  vm.runInContext(`
    DB.months['2026-01'].primaryPatients.perDoc.d1.patients.push(p('Якорный Тестовый', 1, 'Сайт'));
    DB.months['2026-03'].primaryPatients.perDoc.d1.patients.push(
      p('Якорный Тестовый', 1, 'Рекомендация'), p('  ЯКОРНЫЙ ТЕСТОВЫЙ ', 1, ' ПАЦИЕНТ  ЯКОРНОЙ '),
      p('Другой Якорный', 1, 'Пациент Якорной', 0));
    DB.months['2026-03'].primaryPatients.perDoc.d2.patients.push(p('Якорный Тестовый', 1, 'Сайт'));
  `, c);
  const summary = plain(vm.runInContext("doctorPrimaryPatients('d1', '2026-03')", c));
  assert.equal(summary.current.total, 4);
  assert.equal(summary.current.count, 1);
  assert.equal(summary.current.share, 25);
  assert.equal(summary.yearCount, 1);
  assert.deepEqual(summary.patients.map(row => row.name), ["Общий Пациент"]);
  assert.equal(summary.current.anchorRepeatCount, 2);
  assert.equal(summary.anchorRepeatYearCount, 2);
  const sources = plain(vm.runInContext("doctorPrimarySources(doctorPrimaryPatients('d1','2026-03'))", c));
  for (const period of ["month", "year"]) assert.deepEqual(sources[period].counts, [1, 0, 0, 0, 0]);
  const html = vm.runInContext("primaryPatientsReportHtml('d1','2026-03')", c);
  assert.equal((html.match(/<b>«Пациент Якорной»<\/b> · 2 чел\. \(повторные\)/g) || []).length, 2);
  assert.doesNotMatch(html, /Якорный Тестовый|Другой Якорный/);
  const dept = plain(vm.runInContext("departmentPrimaryPatientsView('2026-03','Отделение А').current.primary", c));
  assert.deepEqual(dept.byDoctor, { d1: 1, d2: 2 });
  assert.equal(dept.anchorRepeatCount, 2);
  assert.equal(dept.total, 2);
  assert.deepEqual(dept.sourceCounts, [1, 1, 0, 0, 0]);
  const departmentHtml = vm.runInContext("departmentPrimaryPatientsHtml(departmentPrimaryPatientsView('2026-03'), '2026-03', 'Отделение А')", c);
  assert.match(departmentHtml, /data-anchor-repeat><b>«Пациент Якорной»<\/b> · 2 чел\./);
  const report = plain(vm.runInContext("cloudDoctorReport('d1','2026-03',[])", c));
  assert.doesNotThrow(() => validateCloudReport(report, { periodKey: '2026-03', doctorId: 'd1', title: 'Врач' }));
  assert.match(renderCloudReport(report, 'Врач'), /«Пациент Якорной» за месяц<\/span><b class="val">2 чел\./);
  assert.doesNotMatch(JSON.stringify(report), /Якорный Тестовый|Другой Якорный/);
});

test("department primary block deduplicates patients, respects departments and uses each month's doctors", () => {
  const c = context(); departmentPrimaryFixture(c);
  const activity = plain(vm.runInContext("departmentPrimaryPatientsView('2026-03', 'Отделение А')", c));
  assert.deepEqual(activity.current.ids, ['d1', 'd2']);
  assert.deepEqual(activity.current.primary.byDoctor, { d1: 1, d2: 2 });
  assert.equal(activity.current.primary.total, 2);
  assert.equal(activity.current.primary.frequent, 1);
  assert.deepEqual(activity.current.primary.sourceCounts, [1,1,0,0,0]);
  assert.deepEqual(activity.primaryChart.series[0].values, [3,null,2]);
  assert.deepEqual(activity.primaryChart.series[1].values, [1,null,1]);
  assert.equal(vm.runInContext("departmentPrimaryPatientsView('2026-03', 'all').current.primary.total", c), 3);
  const html = vm.runInContext("departmentPrimaryPatientsHtml(departmentPrimaryPatientsView('2026-03'), '2026-03', 'Отделение А')", c);
  assert.match(html, /id="tblDepartmentPrimary"/);
  assert.match(html, /<tfoot>[\s\S]*Итого по отделению<\/th><td class="num">2<\/td>/);
  assert.match(html, /id="chart-department-primary"/);
  assert.match(html, /data-specialization-primary-sources[\s\S]*<svg/);
  assert.doesNotMatch(html, /Общий Пациент|Врач 2|id="tblSpecPrimary"/);
  vm.runInContext("viewerReportDoctorScope = new Set(['d1']);", c);
  assert.equal(vm.runInContext("departmentPrimaryPatientsView('2026-03','all').current.primary.total", c), 1);
});

test("specializations count missing doctors as zero, deduplicate available patients and leave absent months blank", () => {
  const c = context(); departmentPrimaryFixture(c);
  vm.runInContext(`
    delete DB.months['2026-03'].primaryPatients.perDoc.d3;
    DB.months['2026-04'].primaryPatients = {};
    specializationCalculations = prepareSpecializationCalculations('2026');
  `, c);
  const view = plain(vm.runInContext("specializationActivityView('2026-03', null, 'all')", c));
  assert.deepEqual(view.current.primary.byDoctor, { d1: 1, d2: 2, d3: 0 });
  assert.equal(view.current.primary.covered, 2);
  assert.equal(view.current.primary.total, 2);
  assert.deepEqual(view.current.primary.sourceCounts, [1, 1, 0, 0, 0]);
  assert.deepEqual(view.primaryChart.series[0].values, [4, null, 2]);
  const april = plain(vm.runInContext("specializationActivityView('2026-04', null, 'all')", c));
  assert.equal(april.current.primary.total, null);
  assert.deepEqual(april.primaryChart.series[0].values, [4, null, 2, null]);
  assert.deepEqual(april.current.primary.sourceCounts, [null, null, null, null, null]);
  const department = plain(vm.runInContext("departmentPrimaryPatientsView('2026-03','all')", c));
  assert.equal(department.current.primary.total, 2);
  assert.equal(department.current.primary.byDoctor.d3, 0);
  assert.deepEqual(department.current.primary.sourceCounts, [1, 1, 0, 0, 0]);
  const departmentApril = plain(vm.runInContext("departmentPrimaryPatientsView('2026-04','all')", c));
  assert.deepEqual(departmentApril.primaryChart.series[0].values, [4, null, 2, 0]);
  assert.deepEqual(departmentApril.current.primary.sourceCounts, [0, 0, 0, 0, 0]);
});

test("a missing or invalid doctor does not hide a valid zero or contribute unverified patients", () => {
  const c = context(); departmentPrimaryFixture(c);
  vm.runInContext(`
    DB.months['2026-03'].primaryPatients.perDoc = {
      d1: { patients: [] },
      d2: { patients: [p('Пациент'), p('Ошибка', 1, '', null)] }
    };
  `, c);
  const view = plain(vm.runInContext("specializationActivityView('2026-03', null, 'all')", c));
  assert.deepEqual(view.current.primary.byDoctor, { d1: 0, d2: 0, d3: 0 });
  assert.equal(view.current.primary.covered, 1);
  assert.equal(view.current.primary.total, 0);
  assert.deepEqual(view.current.primary.sourceCounts, [0, 0, 0, 0, 0]);
  assert.equal(view.primaryChart.series[0].values.at(-1), 0);
});

test("department primary block counts missing, invalid and empty reports as zero", () => {
  const c = context(); departmentPrimaryFixture(c);
  vm.runInContext("delete DB.months['2026-03'].primaryPatients.perDoc.d2;", c);
  let activity = plain(vm.runInContext("departmentPrimaryPatientsView('2026-03')", c));
  assert.equal(activity.current.primary.total, 1);
  assert.equal(activity.current.primary.byDoctor.d2, 0);
  assert.deepEqual(activity.current.primary.sourceCounts, [1,0,0,0,0]);
  assert.deepEqual(activity.primaryChart.series[0].values, [3,null,1]);
  let html = vm.runInContext("departmentPrimaryPatientsHtml(departmentPrimaryPatientsView('2026-03'), '2026-03', 'Отделение А')", c);
  assert.match(html, /Данные есть у 1 из 2 врачей/);
  assert.match(html, /Итого по отделению<\/th><td class="num">1<\/td>/);
  assert.match(html, /data-primary-source-composition[\s\S]*<svg/);
  vm.runInContext("DB.months['2026-03'].primaryPatients.perDoc.d2 = {patients:[{name:'Ошибка',primary:null,visits:1}]};", c);
  assert.equal(vm.runInContext("departmentPrimaryPatientsView('2026-03').current.primary.total", c), 1);
  vm.runInContext("for (const id of ['d1','d2']) DB.months['2026-03'].primaryPatients.perDoc[id] = {patients:[]};", c);
  activity = plain(vm.runInContext("departmentPrimaryPatientsView('2026-03')", c));
  assert.equal(activity.current.primary.total, 0);
  assert.deepEqual(activity.primaryChart.series[0].values, [3,null,0]);
  html = vm.runInContext("departmentPrimaryPatientsHtml(departmentPrimaryPatientsView('2026-03'), '2026-03', 'Отделение А')", c);
  assert.match(html, /В этом периоде первичных пациентов нет/);
  assert.equal((html.match(/<b>0 чел\.<\/b>/g) || []).length, 5);
  assert.doesNotMatch(html, /Данные есть у/);
});

test("department dashboard renders primary patients, draws its chart and exports numeric counts", async t => {
  const c = context(); departmentPrimaryFixture(c);
  vm.runInContext(`DB.settings.departmentUsesSpecializations['Отделение А'] = true;
    const m = DB.months['2026-03'];
    m.vyrabotka.d2.items[0].sOwn = 350;
    const client = name => ({ name, v: 1, r: 10, s: 100 });
    for (const [id, names] of [['d1', ['Первый', 'Общий']], ['d2', ['Второй', 'Общий']], ['d3', ['Третий']]]) {
      m.kb[id] = { 1: { clients: names.map(client) } };
    }`, c);
  const controls = new Map();
  let download;
  c.document.getElementById = id => {
    if (!controls.has(id)) controls.set(id, { innerHTML: '', disabled: false,
      addEventListener: (_event, handler) => { if (id === 'btnDepartmentPrimaryXlsx') download = handler; } });
    return controls.get(id);
  };
  vm.runInContext(`renderDepartmentCharts = () => {}; renderSpecializationTrend = spec => { globalThis.drawnPrimaryChart = spec; };
    renderDepartmentNow();`, c);
  const html = controls.get('departmentBody').innerHTML;
  assert.ok(html.indexOf('data-department-primary') > html.indexOf('doctor-score-leaderboard'));
  assert.match(html, /Итого по отделению<\/th><td class="num">2<\/td>/);
  const profileTable = html.match(/id="tblDepartmentSpecs"[\s\S]*?<\/table>/)[0];
  assert.match(profileTable, /<th scope="col" class="num">Средний<br>чек<\/th>/);
  assert.match(profileTable, /<th scope="col" class="num">Первичка<br>3 мес\.<\/th>/);
  assert.match(profileTable, /Итого по отделению<\/b><\/td><td class="num"><b>2<\/b><\/td><td class="num"><b>450 ₽<\/b><\/td><td class="num"><b>150 ₽<\/b>/);
  assert.match(profileTable, /<td><b>X<\/b><\/td><td class="num">2<\/td><td class="num">450 ₽<\/td><td class="num">150 ₽<\/td>/);
  assert.equal(c.drawnPrimaryChart.id, 'department-primary');
  assert.deepEqual(Array.from(c.drawnPrimaryChart.series[0].values), [3,null,2]);

  vm.runInContext(`loadBundledLibrary = () => {}; toast = () => {};
    delete m.primaryPatients.perDoc.d2;
    renderDepartmentNow();`, c);
  assert.match(controls.get('departmentBody').innerHTML, /btnDepartmentPrimaryXlsx[^>]*>Выгрузить Excel/);
  const writeFile = t.mock.method(XLSX, 'writeFile', (workbook, name) => {
    assert.equal(name, 'Первичные пациенты_2026-03_Отделение А.xlsx');
    const saved = XLSX.read(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }), { type: 'buffer' });
    const rows = sheet => XLSX.utils.sheet_to_json(saved.Sheets[sheet], { header: 1 });
    assert.deepEqual(rows('По специалистам').slice(2), [['Врач 0', 1], ['Врач 1', 0], ['Итого по отделению', 1]]);
    const sources = rows('Источники').slice(2);
    assert.deepEqual(sources.map(([, count]) => count), [1, 0, 0, 0, 0, 1]);
    assert.equal(sources[0][0], 'Рекомендации');
    assert.doesNotMatch(JSON.stringify(saved.Sheets), /Общий Пациент/);
  });
  await download();
  assert.equal(writeFile.mock.callCount(), 1);
  assert.equal(writeFile.mock.calls[0].error, undefined);

  vm.runInContext(`const revenueRows = [
      ['Форма участия', null, null, null, 'Количество', 'Сумма'],
      ['Специализация', null, null, 'Номенклатура'],
      ['Приемы', null, null, 'Прием', 1, null],
      ['Итого', null, null, null, 1, null],
    ];
    m.vyrabotka.d2 = parseVyrabotka(revenueRows, { otborName: 'Врач 1' }, {});
    clearMetricsCache(); renderDepartmentNow();`, c);
  assert.match(controls.get('departmentBody').innerHTML,
    /Итого по отделению<\/b><\/td><td class="num"><b>2<\/b><\/td><td class="num"><b>100 ₽<\/b><\/td><td class="num"><b>50 ₽<\/b>/);
  vm.runInContext(`revenueRows[2][5] = 0;
    m.vyrabotka.d2 = parseVyrabotka(revenueRows, { otborName: 'Врач 1' }, {});
    clearMetricsCache(); renderDepartmentNow();`, c);
  assert.match(controls.get('departmentBody').innerHTML,
    /Итого по отделению<\/b><\/td><td class="num"><b>2<\/b><\/td><td class="num"><b>100 ₽<\/b><\/td><td class="num"><b>33 ₽<\/b>/);
  vm.runInContext(`m.vyrabotka.d1.items = []; m.vyrabotka.d2.items = [];
    clearMetricsCache(); renderDepartmentNow();`, c);
  assert.match(controls.get('departmentBody').innerHTML,
    /Итого по отделению<\/b><\/td><td class="num"><b>2<\/b><\/td><td class="num"><b>0 ₽<\/b><\/td><td class="num"><b>0 ₽<\/b>/);
});

test("reputation defaults to total reviews descending, then name and ID; scores and missing totals do not reorder it", () => {
  const c=context();
  vm.runInContext(`DB.doctors={a:{name:'Альфа'},b:{name:'Бета'},c:{name:'Гамма'},d:{name:'Дельта'}};
    const rep=(totalReviews,score)=>({rep:{totalReviews,platforms:[]},scores:{total:score,rankEligible:true}});
    testRows=[{id:'c',r:rep(20,99)},{id:'b',r:rep(100,1)},{id:'a',r:rep(100,2)},{id:'d',r:rep(null,100)}];`,c);
  const html=vm.runInContext("reputationReportHtml(testRows,'2026-03','Отделение')",c);
  assert.ok(html.indexOf('<b>Альфа</b>')<html.indexOf('<b>Бета</b>'));
  assert.ok(html.indexOf('<b>Бета</b>')<html.indexOf('<b>Гамма</b>'));
  assert.ok(html.indexOf('<b>Гамма</b>')<html.indexOf('<b>Дельта</b>'));
});
