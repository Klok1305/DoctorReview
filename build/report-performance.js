"use strict";
let reportTask = null, reportTaskNumber = 0;
const preparedReportKeys = new Map();
const preparedSpecializationYears = new Map();
const preparedDesktopReports = new Map();
const reportYearsNeedingRepair = new Set();
let specializationYearTask = null;
let manualReportPreparation = null;
let reportPreparationResult = "";

function reportPreparationMessage(progress, year) {
  if (progress.stage === "load") return `Загружаем готовые отчёты за ${year} год…`;
  if (progress.stage === "save") return `Сохраняем готовые отчёты за ${year} год…`;
  if (progress.stage === "ready") return `Отчёты за ${year} год готовы`;
  return `Готовим отчёты врачей, отделений и специализаций за ${year} год · ${progress.completed} из ${progress.total} месяцев`;
}

function setReportPreparationStatus(year, progress) {
  const box = document.getElementById("reportPreparationStatus");
  if (!box) return;
  box.classList.toggle("hidden", !progress);
  if (!progress) return;
  const label = document.getElementById("reportPreparationLabel");
  const bar = document.getElementById("reportPreparationBar");
  if (label) label.textContent = reportPreparationMessage(progress, year);
  if (bar) {
    bar.max = Math.max(1, progress.total || 1);
    bar.value = progress.completed || 0;
  }
}

function updateReportPreparationControls() {
  const start = document.getElementById("btnPrepareReports");
  if (start) start.disabled = !DESKTOP_API?.prepareReportYear || !monthKeysSorted().length || fileImportInProgress || Boolean(manualReportPreparation);
  const stop = document.getElementById("btnCancelReportPreparation");
  if (stop) stop.disabled = !manualReportPreparation || manualReportPreparation.cancelled;
  const status = document.getElementById("reportPreparationResult");
  if (status) status.textContent = reportPreparationResult;
}

function stopReportPreparation() {
  const task = manualReportPreparation;
  if (!task || task.cancelled) return;
  task.cancelled = true;
  if (task.operationId) DESKTOP_API.cancelBackgroundOperation?.(task.operationId)?.catch(console.warn);
  updateReportPreparationControls();
}

async function prepareAllReports() {
  const years = [...new Set(monthKeysSorted().map(month => month.slice(0, 4)))].reverse();
  if (!DESKTOP_API?.prepareReportYear || fileImportInProgress || manualReportPreparation || !years.length) return false;
  const task = { operationId: null, year: years[0], cancelled: false, revision: null };
  manualReportPreparation = task;
  reportPreparationResult = "Подготовка отчётов…";
  updateReportPreparationControls();
  setReportPreparationStatus(task.year, { stage: "load", completed: 0, total: 1 });
  const unsubscribe = DESKTOP_API.onBackgroundProgress?.(progress => {
    if (task.operationId === progress.operationId && !task.cancelled) setReportPreparationStatus(task.year, progress);
  });
  try {
    if (!await savePendingChanges()) throw new Error("Не удалось сохранить рабочую базу");
    if (fileImportInProgress) stopReportPreparation();
    task.revision = metricsCalculationRevision;
    let calculated = false;
    for (const year of years) {
      if (task.cancelled || task.revision !== metricsCalculationRevision) return false;
      task.year = year;
      task.operationId = crypto.randomUUID();
      const { ready, fromCache } = await DESKTOP_API.prepareReportYear({
        year, operationId: task.operationId, force: reportYearsNeedingRepair.has(year),
      });
      if (task.cancelled || task.revision !== metricsCalculationRevision) return false;
      if (!ready) throw new Error(`Отчёты за ${year} год не подготовлены`);
      reportYearsNeedingRepair.delete(year);
      calculated ||= !fromCache;
    }
    preparedReportKeys.clear();
    preparedDesktopReports.clear();
    reportPreparationResult = calculated ? "Готовые отчёты сохранены" : "Отчёты уже готовы";
    return true;
  } catch (error) {
    if (!task.cancelled) reportPreparationResult = "Не удалось подготовить отчёты: " + error.message;
    return false;
  } finally {
    unsubscribe?.();
    if (task.cancelled || task.revision != null && task.revision !== metricsCalculationRevision) {
      reportPreparationResult = "Подготовка остановлена";
    }
    manualReportPreparation = null;
    setReportPreparationStatus(task.year, null);
    updateReportPreparationControls();
  }
}

function cancelReportPreparation() {
  reportTaskNumber++;
  const task = reportTask;
  reportTask = null;
  task?.cancel();
}

function reportCalculationJob(tab) {
  const months = monthKeysSorted();
  if (!months.length) return null;
  const monthField = tab === "doctor" ? "docMonth" : tab === "department" ? "departmentMonth" : "deptMonth";
  if (!DB.months[UI[monthField]]) UI[monthField] = months.at(-1);
  const month = UI[monthField];
  const select = document.getElementById(monthField);
  select.innerHTML = months.map(key => `<option value="${key}" ${key === month ? "selected" : ""}>${monthLabel(key)}</option>`).join("");
  select.disabled = false;
  if (tab === "doctor") {
    const ids = sortDoctorIdsAlphabetically(personalDoctorsInMonth(month));
    if (!ids.includes(UI.docId)) UI.docId = ids[0];
    const doctors = document.getElementById("docSelect");
    doctors.innerHTML = ids.map(id => `<option value="${esc(id)}" ${id === UI.docId ? "selected" : ""}>${esc(doctorName(id))}</option>`).join("");
    doctors.disabled = !ids.length;
    const exportButton = document.getElementById("btnExportMobilePublication");
    if (exportButton) exportButton.disabled = !UI.docId || !doctorHasDashboardData(UI.docId, month);
    return UI.docId ? { tab, month, doctorId: UI.docId } : null;
  }
  if (tab === "department") {
    const groups = departmentGroups();
    if (UI.departmentFilter !== "all" && !groups[UI.departmentFilter]) UI.departmentFilter = "all";
    const select = document.getElementById("departmentFilter");
    select.innerHTML = '<option value="all">все отделения</option>' + Object.keys(groups).map(name => `<option value="${esc(name)}" ${name === UI.departmentFilter ? "selected" : ""}>${esc(name)}</option>`).join("");
    select.disabled = false;
    return { tab, month, filter: departmentSpecializations(UI.departmentFilter), department: UI.departmentFilter };
  }
  const names = deptListForMonth(month, doctorsForScopeInMonth(month, UI.deptFilter !== "all"));
  if (!names.includes(UI.deptFilter)) UI.deptFilter = "all";
  const selectFilter = document.getElementById("deptFilter");
  selectFilter.innerHTML = '<option value="all">все специализации</option>' + names.map(name => `<option value="${esc(name)}" ${name === UI.deptFilter ? "selected" : ""}>${esc(name)}</option>`).join("");
  selectFilter.disabled = false;
  const subs = UI.deptFilter === "all" ? [] : deptProfile(UI.deptFilter).subdivisions || [];
  if (UI.subFilter !== "all" && !subs.includes(UI.subFilter)) UI.subFilter = "all";
  return { tab, month, filter: UI.deptFilter, subFilter: UI.subFilter };
}

function createReportWorker() {
  const sources = ["report-core-source", "report-parsers-source", "report-metrics-source", "report-worker-source"].map(id => document.getElementById(id)?.textContent);
  if (sources.some(source => !source) || typeof Worker !== "function") return null;
  const bootstrap = 'const window = {}; const localStorage = {getItem(){return null},setItem(){}};\n';
  const handler = `
onmessage = event => {
  try {
    const m = event.data;
    if (m.type === "start") { DB = m.snapshot; clearMetricsCache(); }
    else if (m.type === "month") DB.months[m.key] = m.month;
    else if (m.type === "specializations") {
      const prepared = prepareSpecializationCalculations(m.year, (completed, total) => postMessage({ progress: { completed, total } }));
      postMessage({ prepared });
    } else if (m.type === "calculate") postMessage({ prepared: prepareReportCalculations(m.job) });
  } catch (error) { postMessage({ error: error.message }); }
};`;
  const url = URL.createObjectURL(new Blob([bootstrap, ...sources.map(source => source + "\n"), handler], { type: "text/javascript" }));
  try { return new Worker(url); }
  catch (_) { return null; }
  finally { URL.revokeObjectURL(url); }
}

async function sendReportWorkerData(worker, ids, command, isCurrent) {
  await new Promise(resolve => requestAnimationFrame(resolve));
  if (!isCurrent()) return;
  const source = command.type === "calculate"
    ? { ...DB, months: Object.fromEntries(Object.entries(DB.months).filter(([key]) => key <= command.job.month)) }
    : DB;
  const snapshot = reportWorkerSnapshot(source, ids);
  worker.postMessage({ type: "start", snapshot: { ...snapshot, months: {} } });
  // Copy months separately so structured cloning can yield between large messages.
  for (const [key, month] of Object.entries(snapshot.months)) {
    if (!isCurrent()) return;
    worker.postMessage({ type: "month", key, month });
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  if (isCurrent()) worker.postMessage(command);
}

function readySpecializationYear(year) {
  const entry = preparedSpecializationYears.get(year);
  if (entry?.revision !== metricsCalculationRevision) return null;
  preparedSpecializationYears.delete(year);
  preparedSpecializationYears.set(year, entry);
  return entry.prepared;
}

function cancelSpecializationPreparation() {
  specializationYearTask?.finish({});
  preparedDesktopReports.clear();
  if (manualReportPreparation?.revision != null) stopReportPreparation();
  if (!manualReportPreparation) reportPreparationResult = "";
}

function prepareSpecializationYear(month, onProgress) {
  if (!month) return Promise.resolve(null);
  const year = month.slice(0, 4), revision = metricsCalculationRevision;
  const ready = readySpecializationYear(year);
  if (ready) return Promise.resolve(ready);
  if (specializationYearTask?.year === year && specializationYearTask.revision === revision) {
    if (onProgress) {
      specializationYearTask.onProgress = onProgress;
      if (specializationYearTask.progress) onProgress(specializationYearTask.progress);
    }
    return specializationYearTask.promise;
  }
  cancelSpecializationPreparation();
  const worker = createReportWorker();
  if (!worker) return Promise.resolve(null);
  const task = { year, revision, onProgress, progress: null };
  specializationYearTask = task;
  task.promise = new Promise(resolve => {
    const isCurrent = () => specializationYearTask === task && revision === metricsCalculationRevision;
    task.finish = ({ prepared, error }) => {
      if (specializationYearTask !== task) return;
      worker.terminate();
      specializationYearTask = null;
      if (error) console.warn("Specialization preparation:", error);
      if (!prepared || revision !== metricsCalculationRevision) return resolve(null);
      preparedSpecializationYears.set(year, { revision, prepared });
      while (preparedSpecializationYears.size > 2) preparedSpecializationYears.delete(preparedSpecializationYears.keys().next().value);
      resolve(prepared);
    };
    worker.onmessage = ({ data }) => {
      if (!data.progress || !isCurrent()) return task.finish(data);
      task.progress = data.progress;
      task.onProgress?.(data.progress);
    };
    worker.onerror = event => { event.preventDefault(); task.finish({ error: event.message }); };
    sendReportWorkerData(worker, Object.keys(DB.doctors), { type: "specializations", year }, isCurrent)
      .then(() => { if (!isCurrent()) task.finish({}); }, error => task.finish({ error: error.message }));
  });
  return task.promise;
}

function drawPreparedSpecialization(draw, prepared) {
  if (!prepared) return draw();
  const previousCalculations = specializationCalculations, previousMetrics = preparedMetricsForRender;
  specializationCalculations = prepared;
  preparedMetricsForRender = prepared.metrics;
  try { return draw(); }
  finally { specializationCalculations = previousCalculations; preparedMetricsForRender = previousMetrics; }
}

function drawTimedReport(tab, draw, prepared, started = null, persisted = false) {
  const drawAt = performance.now();
  const result = drawPreparedSpecialization(draw, prepared);
  UI.reportTiming = { tab, backgroundMs: started == null ? 0 : drawAt - started, renderMs: performance.now() - drawAt, worker: Boolean(prepared),
    persisted };
  return result;
}

function renderPreparedSpecialization(draw, tab = "dept") {
  const body = document.getElementById(tab === "doctor" ? "doctorBody" : tab === "department" ? "departmentBody" : "deptBody");
  const eager = UI.reportEager || typeof Worker !== "function";
  const monthField = tab === "doctor" ? "docMonth" : tab === "department" ? "departmentMonth" : "deptMonth";
  const month = eager
    ? (DB.months[UI[monthField]] ? UI[monthField] : monthKeysSorted().at(-1))
    : reportCalculationJob(tab)?.month;
  if (!month) return draw();
  const ready = readySpecializationYear(month.slice(0, 4));
  if (ready || eager) return drawTimedReport(tab, draw, ready);
  body.innerHTML = '<div class="card" role="status">Подготавливаются готовые отчёты…</div>';
  const number = reportTaskNumber, revision = metricsCalculationRevision, started = performance.now();
  return prepareSpecializationYear(month).then(prepared => {
    if (number !== reportTaskNumber) return false;
    if (revision !== metricsCalculationRevision) return renderPreparedReport(tab, draw);
    drawTimedReport(tab, draw, prepared, started);
    return true;
  });
}

function desktopReportSelection(job) {
  const { month, tab, doctorId, filter, department, subFilter = "all" } = job;
  const selection = { month, previousMonth: prevMonthKey(month), doctorIds: [], groups: [], activityKeys: [], primaryDoctorId: null };
  if (tab === "doctor") {
    selection.doctorIds = [doctorId];
    selection.primaryDoctorId = doctorId;
  } else if (tab === "department") {
    selection.doctorIds = departmentDoctorIds(month, department);
    selection.groups = [filter, ...filter.map(spec => [spec])].map(scope => JSON.stringify([[...scope].sort(), "all"]));
    for (const key of calendarYearMonthKeys(month)) {
      const ids = departmentDoctorIds(key, department);
      if (ids.length) selection.activityKeys.push(aggregateDeptCacheKey(key, "all", "all", ids));
    }
  } else {
    selection.doctorIds = scopeDoctorsInMonth(month, filter, subFilter);
    selection.groups = [JSON.stringify([filter, subFilter])];
  }
  return selection;
}

function showUnpreparedReport(body, job, draw, key, message) {
  const reputation = job.tab === "doctor" && doctorHasReputationData(job.doctorId, job.month)
    ? doctorReputationHtml(job.doctorId, job.month) : "";
  body.innerHTML = `<div class="card"><p role="status">${esc(message)}</p>
    <div class="toolbar"><button type="button" class="btn primary" data-prepare-reports>К подготовке отчётов</button>
    <button type="button" class="btn" data-calculate-report>Рассчитать этот отчёт</button></div></div>${reputation}`;
  body.querySelector("[data-prepare-reports]").addEventListener("click", () => switchTab("data"));
  body.querySelector("[data-calculate-report]").addEventListener("click", () => renderCalculatedReport(job, draw, body, key));
}

async function loadDesktopReport(job, draw, body, key) {
  const revision = metricsCalculationRevision;
  const operationId = crypto.randomUUID();
  const started = performance.now();
  let reading = false;
  const task = { cancel() {
    if (reading) DESKTOP_API.cancelBackgroundOperation?.(operationId)?.catch(() => {});
  } };
  reportTask = task;
  body.innerHTML = '<div class="card" role="status">Загружается выбранный отчёт…</div>';
  try {
    while (desktopWriterPromise) await desktopWriterPromise;
    if (reportTask !== task) return false;
    if (desktopSnapshotNeeded) {
      showUnpreparedReport(body, job, draw, key, "Чтобы открыть готовые расчёты, сохраните рабочую базу на вкладке «Данные».");
      return false;
    }
    const requestedRevision = desktopDataRevision;
    reading = true;
    const result = await DESKTOP_API.readPreparedReport({ operationId, selection: desktopReportSelection(job) });
    reading = false;
    if (result.dataRevision > desktopDataRevision && desktopWriterPromise) await desktopWriterPromise;
    if (reportTask !== task) return false;
    if (revision !== metricsCalculationRevision) return renderPreparedReport(job.tab, draw);
    if (!Number.isInteger(result.dataRevision) || result.dataRevision < requestedRevision || result.dataRevision > desktopDataRevision) {
      showUnpreparedReport(body, job, draw, key, "Рабочие данные изменились. Откройте отчёт заново или подготовьте отчёты на вкладке «Данные».");
      return false;
    }
    if (!result.prepared) {
      if (result.needsRepair) reportYearsNeedingRepair.add(job.month.slice(0, 4));
      showUnpreparedReport(body, job, draw, key, "Отчёт ещё не подготовлен. Готовые расчёты сохраняются кнопкой «Подготовить отчёты» на вкладке «Данные».");
      return false;
    }
    const prepared = hydratePreparedReportYear(result.prepared);
    preparedDesktopReports.set(key, prepared);
    while (preparedDesktopReports.size > 6) preparedDesktopReports.delete(preparedDesktopReports.keys().next().value);
    drawTimedReport(job.tab, draw, prepared, started, true);
    return true;
  } catch (error) {
    if (reportTask !== task) return false;
    showUnpreparedReport(body, job, draw, key, "Не удалось открыть готовый отчёт: " + error.message);
    return false;
  } finally {
    if (reportTask === task) reportTask = null;
  }
}

function renderPreparedReport(tab, draw) {
  cancelReportPreparation();
  const body = document.getElementById(tab === "doctor" ? "doctorBody" : tab === "department" ? "departmentBody" : "deptBody");
  if (!UI.reportEager) body?.removeAttribute?.("data-report-export");
  const desktop = Boolean(DESKTOP_API?.readPreparedReport);
  if ((desktop || tab === "dept") && viewerReportDoctorScope) return draw();
  if ((desktop || tab === "dept") && !UI.reportEager && typeof fileImportInProgress !== "undefined" && fileImportInProgress) {
    body.innerHTML = '<div class="card" role="status">Обрабатываются загруженные файлы. Отчёт откроется после завершения подготовки.</div>';
    return false;
  }
  const eager = UI.reportEager || typeof Worker !== "function";
  if (!desktop && tab === "dept") return renderPreparedSpecialization(draw, tab);
  if (UI.reportEager || (!desktop && eager)) return draw();
  const job = reportCalculationJob(tab);
  if (!job || (tab === "doctor" && !doctorHasDashboardData(job.doctorId, job.month))) return draw();
  const key = JSON.stringify([metricsCalculationRevision, job]);
  const ready = preparedDesktopReports.get(key);
  if (ready) {
    preparedDesktopReports.delete(key);
    preparedDesktopReports.set(key, ready);
    return drawTimedReport(tab, draw, ready, null, true);
  }
  const cached = preparedReportKeys.get(key);
  const caches = { metrics: _mcCache, kbSummary: _kbSummaryCache, adminBase: _adminBaseCache, department: _deptCache,
    specializationBase: _specializationBaseCache };
  if (cached && cached.every(([name, keys]) => keys.every(key => caches[name].has(key)))) {
    const drawAt = performance.now();
    const result = draw();
    UI.reportTiming = { tab, backgroundMs: 0, renderMs: performance.now() - drawAt, worker: true };
    return result;
  }
  if (desktop) return loadDesktopReport(job, draw, body, key);
  return renderCalculatedReport(job, draw, body, key);
}

function renderCalculatedReport(job, draw, body, key) {
  const { tab } = job;
  const revision = metricsCalculationRevision;
  const ids = tab === "doctor" ? [job.doctorId] : Object.keys(DB.doctors);
  const worker = createReportWorker();
  if (!worker) return draw();
  body.innerHTML = '<div class="card" role="status">Подготавливается отчёт…</div>';
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const task = { cancel() { worker.terminate(); resolve(false); } };
    reportTask = task;
    const isCurrent = () => reportTask === task;
    const finish = message => {
      if (!isCurrent()) return;
      worker.terminate();
      reportTask = null;
      if (revision !== metricsCalculationRevision) { resolve(false); renderPreparedReport(tab, draw); return; }
      if (message.prepared) {
        adoptReportCalculations(message.prepared);
        preparedReportKeys.set(key, Object.entries(message.prepared).map(([name, entries]) => [name, entries.map(([key]) => key)]));
        while (preparedReportKeys.size > 6) preparedReportKeys.delete(preparedReportKeys.keys().next().value);
      } else console.warn("Report worker fallback:", message.error);
      const drawAt = performance.now();
      preparedMetricsForRender = message.prepared ? new Map(message.prepared.metrics) : null;
      try { draw(); } catch (error) { reject(error); return; } finally { preparedMetricsForRender = null; }
      UI.reportTiming = { tab, backgroundMs: drawAt - started, renderMs: performance.now() - drawAt, worker: Boolean(message.prepared) };
      resolve(true);
    };
    worker.onmessage = event => finish(event.data);
    worker.onerror = event => { event.preventDefault(); finish({ error: event.message }); };
    sendReportWorkerData(worker, ids, { type: "calculate", job }, isCurrent)
      .catch(error => finish({ error: error.message }));
  });
}

const pendingReportCharts = new Map();
let reportChartObserver = null;
function createPendingReportChart(id) {
  const pending = pendingReportCharts.get(id);
  if (!pending) return;
  pendingReportCharts.delete(id);
  reportChartObserver?.unobserve(pending.element);
  if (!pending.element.isConnected) { delete UI.charts[id]; return; }
  const metadata = UI.charts[id];
  const instance = new Chart(pending.element.getContext("2d"), pending.config);
  for (const key of Object.keys(metadata || {})) if (key.startsWith("$")) instance[key] = metadata[key];
  UI.charts[id] = instance;
}
function flushReportCharts() { for (const id of [...pendingReportCharts.keys()]) createPendingReportChart(id); }
function queueReportChart(id, element, config) {
  if (UI.reportEager || typeof IntersectionObserver !== "function") { UI.charts[id] = new Chart(element.getContext("2d"), config); return; }
  if (!reportChartObserver) reportChartObserver = new IntersectionObserver(entries => {
    for (const entry of entries) if (entry.isIntersecting) createPendingReportChart(entry.target.id);
  }, { rootMargin: "150px" });
  pendingReportCharts.set(id, { element, config });
  UI.charts[id] = { config, data: config.data, options: config.options, stop() {},
    destroy() { pendingReportCharts.delete(id); reportChartObserver.unobserve(element); }, update() {}, resize() {} };
  reportChartObserver.observe(element);
}
