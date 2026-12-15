"use strict";
/* ============================================================
 * ИНТЕРФЕЙС
 * ============================================================ */

const UI = {
  tab: "data",
  departmentMonth: null,
  departmentFilter: "all",
  deptMonth: null,
  deptFilter: "all",
  subFilter: "all",
  docMonth: null,
  docId: null,
  checkMonth: null,
  repMonth: null,
  repScope: "dept",
  repKbWin: 36,
  cmp: [null, null, null],
  staffFilter: "",
  openGroups: {},
  openLists: {},
  openPageBlocks: {},
  setDoctor: null,
  pvSlice: 3,     // тогл первички: 3/6/12
  nazSlice: 1,    // тогл назначений: 1/3
  kbWin: 36,      // по умолчанию та же трёхлетняя база, что на графике
  specializationKbWin: 36,
  clientSegment: "newRisk",
  showLabels: true, // цифры на графиках
  charts: {},
  setDepartment: null,
  setSpecialization: "",
};

let VIEWER_ACCESS = { adminPinConfigured: false, adminPinVersion: 0, departmentHeads: {}, doctors: [] };

function compareDoctorIdsAlphabetically(firstId, secondId) {
  return doctorName(firstId).localeCompare(doctorName(secondId), "ru", { sensitivity: "base" })
    || String(firstId).localeCompare(String(secondId), "ru");
}

function sortDoctorIdsAlphabetically(doctorIds) {
  return [...(doctorIds || [])].sort(compareDoctorIdsAlphabetically);
}

function compareViewerDoctorsAlphabetically(first, second) {
  return String(first && first.displayName || "").localeCompare(String(second && second.displayName || ""), "ru", { sensitivity: "base" })
    || String(first && first.doctorId || "").localeCompare(String(second && second.doctorId || ""), "ru");
}
let reportRenderRevision = 0;
let settingsFilterTimer = null;

async function refreshViewerPublicationAccess() {
  if (!DESKTOP_API || !DESKTOP_API.getViewerPublicationAccess) return VIEWER_ACCESS;
  VIEWER_ACCESS = await DESKTOP_API.getViewerPublicationAccess();
  return VIEWER_ACCESS;
}

async function syncConfiguredViewerDepartmentHeads() {
  if (!DESKTOP_API || !DESKTOP_API.updateViewerDepartmentHead) return VIEWER_ACCESS;
  const configured = (DB.settings.departmentHeadDoctorIds
    && typeof DB.settings.departmentHeadDoctorIds === "object"
    && !Array.isArray(DB.settings.departmentHeadDoctorIds))
    ? DB.settings.departmentHeadDoctorIds : {};
  const entries = Object.entries(configured).filter(([, doctorId]) => DB.doctors[doctorId]);
  if (!entries.length) return VIEWER_ACCESS;

  let accessDoctorIds = new Set((VIEWER_ACCESS.doctors || []).map(item => String(item.doctorId)));
  if (entries.some(([, doctorId]) => !accessDoctorIds.has(String(doctorId)))) {
    if (!await saveLocal({ doctors: true, settings: true })) throw new Error("Не удалось сохранить врачей перед назначением заведующего");
    await refreshViewerPublicationAccess();
    accessDoctorIds = new Set((VIEWER_ACCESS.doctors || []).map(item => String(item.doctorId)));
  }

  let changed = false;
  for (const [department, doctorId] of entries) {
    if (!accessDoctorIds.has(String(doctorId))) continue;
    if (String((VIEWER_ACCESS.departmentHeads || {})[department] || "") === String(doctorId)) continue;
    VIEWER_ACCESS = await DESKTOP_API.updateViewerDepartmentHead({ department, doctorId });
    changed = true;
  }
  if (changed) await refreshViewerPublicationAccess();
  return VIEWER_ACCESS;
}


function setControlsDisabled(ids, disabled) {
  for (const id of ids) {
    const control = document.getElementById(id);
    if (control) control.disabled = Boolean(disabled);
  }
}

function collapsibleListAttrs(key, defaultOpen = true) {
  const isOpen = UI.reportEager || (Object.prototype.hasOwnProperty.call(UI.openLists, key) ? UI.openLists[key] : defaultOpen);
  return `class="collapsible-list" data-list-key="${esc(key)}" ${isOpen ? "open" : ""}`;
}

function rememberListToggle(key, isOpen) {
  UI.openLists[key] = Boolean(isOpen);
}

function pageBlockStart(key, title, { id = "", defaultOpen = true, meta = "", nested = false } = {}) {
  const isOpen = Object.prototype.hasOwnProperty.call(UI.openPageBlocks, key) ? UI.openPageBlocks[key] : defaultOpen;
  return `<details class="page-block ${nested ? "page-block-nested" : "card"}" data-page-block="${esc(key)}"${id ? ` id="${esc(id)}"` : ""}${isOpen ? " open" : ""}>
    <summary class="page-block-summary"><span class="page-block-title">${title}</span>${meta ? `<span class="page-block-meta">${meta}</span>` : ""}<span class="collapse-hint" aria-hidden="true"></span></summary>
    <div class="page-block-body">`;
}

function rememberPageBlocks(root) {
  if (!root) return;
  root.querySelectorAll("details[data-page-block]").forEach(block => {
    UI.openPageBlocks[block.dataset.pageBlock] = block.open;
  });
}

function restorePageBlocks(root) {
  if (!root) return;
  root.querySelectorAll("details[data-page-block]").forEach(block => {
    if (Object.prototype.hasOwnProperty.call(UI.openPageBlocks, block.dataset.pageBlock)) {
      block.open = UI.openPageBlocks[block.dataset.pageBlock];
    }
  });
}

function setPageBlockOpen(key, isOpen) {
  UI.openPageBlocks[key] = Boolean(isOpen);
  document.querySelectorAll("details[data-page-block]").forEach(block => {
    if (block.dataset.pageBlock === key) block.open = Boolean(isOpen);
  });
}

function renderDesktopWorkspace() {
  if (!DESKTOP_API || !DESKTOP_STATE) return;
  const config = DESKTOP_STATE.config;
  document.querySelectorAll(".desktop-only").forEach(el => el.classList.remove("hidden"));
  const values = {
    workspaceRootPath: config.workspaceRoot,
    inputDirPath: config.inputDir,
    outputDirPath: config.outputDir,
    backupDirPath: config.backupDir,
    databasePath: config.databasePath,
  };
  for (const [id, value] of Object.entries(values)) {
    const el = document.getElementById(id);
    if (el) { el.textContent = value; el.title = value; }
  }
  const displayVersion = String(DESKTOP_STATE.app.version || "");
  const version = document.getElementById("desktopAppVersion");
  if (version) version.textContent = `Установленная версия ${displayVersion} · база SQLite ${DESKTOP_STATE.summary.schemaVersion}`;
  const headerVersion = document.getElementById("headerAppVersion");
  if (headerVersion) headerVersion.textContent = `v${displayVersion}`;
  const settingsVersion = document.getElementById("settingsAppVersion");
  if (settingsVersion) settingsVersion.textContent = displayVersion;
  const footer = document.getElementById("footerText");
  if (footer) footer.textContent = "Приложение работает локально. Рабочая база сохраняется автоматически в SQLite; резервные копии создаются перед импортом и обновлением.";
  const autosaveButton = document.getElementById("btnAutosave");
  if (autosaveButton) autosaveButton.classList.add("hidden");
  const autosaveStatus = document.getElementById("autosaveStatus");
  if (autosaveStatus) autosaveStatus.classList.add("hidden");
  renderUpdateStatus(DESKTOP_STATE.update);
}

function renderReportExportSettings() {
  const months = monthKeysSorted();
  const select = document.getElementById("repMonth");
  if (!select) return;
  if (!UI.repMonth || !DB.months[UI.repMonth]) UI.repMonth = months[months.length - 1] || null;
  select.innerHTML = months.map(monthKey => `<option value="${monthKey}" ${monthKey === UI.repMonth ? "selected" : ""}>${monthLabel(monthKey)}</option>`).join("");
  setControlsDisabled(["repMonth", "btnExportAllPdf", "btnExportViewerPackage"], !months.length);
  const settingsVersion = document.getElementById("settingsAppVersion");
  if (settingsVersion) settingsVersion.textContent = DESKTOP_STATE && DESKTOP_STATE.app
    ? String(DESKTOP_STATE.app.version || "—")
    : "браузерная сборка";
}

function renderUpdateStatus(status) {
  if (!DESKTOP_API || !status) return;
  const el = document.getElementById("updateStatus");
  if (el) {
    el.textContent = status.message || "";
    el.classList.toggle("hidden", !status.message || status.state === "idle" || status.state === "unconfigured");
  }
  const check = document.getElementById("btnCheckUpdates");
  if (check) {
    check.classList.toggle("hidden", !status.configured);
    check.disabled = status.state === "checking" || status.state === "downloading";
    check.textContent = status.state === "downloaded" ? "Установить загруженное" : "Проверить обновления";
    check.title = status.message || "";
  }
}

const pendingImportFiles = new Map();
let pendingImportSelections = 0;

function renderPendingImports() {
  const count = pendingImportFiles.size;
  document.getElementById("pendingImportStatus").textContent = pendingImportSelections
    ? "Добавляем файлы…"
    : count ? `Выгрузки ждут обработки: ${count}` : "Очередь пуста";
  const disabled = !count || fileImportInProgress || pendingImportSelections > 0;
  document.getElementById("btnProcessImports").disabled = disabled;
  const clear = document.getElementById("btnClearPendingImports");
  clear.disabled = disabled;
  clear.classList.toggle("hidden", !count);
}

async function queueImportSelection(select, forceReimport = false) {
  if (fileImportInProgress) return;
  pendingImportSelections++;
  renderPendingImports();
  try {
    const sources = await select();
    const reports = sources.filter(source => isImportReport(source.name) || /\.zip$/i.test(source.name));
    if (!reports.length && sources.length === 1 && /\.json$/i.test(sources[0].name)) {
      importDBFile(sources[0]);
      return;
    }
    if (!reports.length && sources.length) toast("Выберите выгрузку Excel, HTML с отзывами или ZIP-архив", true);
    for (const source of reports) {
      const key = source.path ? source.path.toLocaleLowerCase("ru-RU") : source;
      pendingImportFiles.set(key, {
        source,
        forceReimport: forceReimport || pendingImportFiles.get(key)?.forceReimport,
      });
    }
  } catch (error) {
    toast("Не удалось добавить выгрузки: " + error.message, true);
  } finally {
    pendingImportSelections--;
    renderPendingImports();
  }
}

async function desktopInputFile(descriptor, forceReimport) {
  const raw = await DESKTOP_API.readInputFile(descriptor.path);
  const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw && raw.data ? raw.data : raw);
  const file = new File([bytes], descriptor.name, { lastModified: Date.parse(descriptor.modifiedAt) });
  Object.defineProperty(file, "__source", { value: { path: descriptor.path }, configurable: true });
  if (forceReimport) Object.defineProperty(file, "__forceReimport", { value: true });
  return file;
}

async function desktopDescriptorsToFiles(descriptors, forceReimport) {
  const files = [];
  for (const descriptor of descriptors) files.push(await desktopInputFile(descriptor, forceReimport));
  return files;
}

async function processPendingImports() {
  if (!pendingImportFiles.size || pendingImportSelections || fileImportInProgress) return;
  const keys = new Map();
  const readErrors = [];
  await handleFiles(async () => {
    const files = [];
    for (const [key, { source, forceReimport }] of pendingImportFiles) {
      if (fileImportCancelRequested) break;
      try {
        const file = source.path ? await desktopInputFile(source, forceReimport) : source;
        files.push(file);
        keys.set(file, key);
      } catch (error) {
        readErrors.push(`${source.name}: ${error.message}`);
      }
    }
    return files;
  }, {
    onFileHandled(file) { pendingImportFiles.delete(keys.get(file)); },
  });
  if (readErrors.length) toast(`Не удалось прочитать выгрузки (${readErrors.length}). ${readErrors[0]}`, true);
}

function desktopPickInputFiles() {
  return queueImportSelection(() => DESKTOP_API.pickInputFiles(), true);
}

function desktopScanInput() {
  return queueImportSelection(async () => {
    const descriptors = await DESKTOP_API.scanInputFolder();
    const files = descriptors.filter(descriptor => !descriptor.imported);
    if (!descriptors.length) toast("Во входной папке нет выгрузок Excel, HTML с отзывами или ZIP-архивов", true);
    else if (!files.length) toast("Новых выгрузок нет — все файлы уже обработаны");
    return files;
  });
}

async function desktopReprocessAppointments() {
  const button = document.getElementById("btnReprocessAppointments");
  const old = button ? button.textContent : "";
  if (button) { button.disabled = true; button.textContent = "⏳ Ищу исходные файлы…"; }
  try {
    const imported = await DESKTOP_API.listImportedSources("naznach");
    const scanned = await DESKTOP_API.scanInputFolder();
    const bySource = new Map();
    for (const descriptor of [...(imported.files || []), ...(scanned || [])]) {
      const key = descriptor.sha256 || String(descriptor.path || "").toLocaleLowerCase("ru-RU");
      if (key && !bySource.has(key)) bySource.set(key, descriptor);
    }
    const descriptors = [...bySource.values()];
    const missing = imported.missing || [];
    if (!descriptors.length) {
      toast("Исходные выгрузки назначений не найдены. Нажмите «Выбрать файлы» и укажите их вручную.", true);
      return;
    }
    const missingNote = missing.length ? `\nНе найдено по прежнему адресу: ${missing.length}. Их можно выбрать вручную позже.` : "";
    if (!confirm(`Переобработать ранее загруженные назначения?\n\nБудут проверены исходные файлы: ${descriptors.length}. Заменятся только отчёты «Назначения»; остальные типы останутся без изменений. Перед операцией будет создана резервная копия.${missingNote}`)) return;
    const files = await desktopDescriptorsToFiles(descriptors, true);
    await handleFiles(files, {
      onlyType: "naznach",
      replaceExisting: true,
      forceReimport: true,
      summaryLabel: "Переобработка назначений завершена",
    });
  } catch (error) {
    toast("Не удалось переобработать назначения: " + error.message, true);
  } finally {
    if (button) { button.disabled = false; button.textContent = old; }
  }
}

async function desktopChooseWorkspace() {
  try {
    if (!await saveLocal()) throw new Error("Текущие изменения не записаны; смена рабочей папки отменена");
    const result = await DESKTOP_API.chooseWorkspace();
    if (result.canceled) return;
    window.location.reload();
  } catch (error) {
    toast("Не удалось изменить рабочую папку: " + error.message, true);
  }
}

async function desktopReprocessPrimaryReturn() {
  const button = document.getElementById("btnReprocessPrimaryReturn");
  const old = button.textContent;
  button.disabled = true;
  button.textContent = "⏳ Ищу исходные файлы…";
  try {
    const imported = await DESKTOP_API.listImportedSources("pervichka");
    const scanned = await DESKTOP_API.scanInputFolder();
    const bySource = new Map();
    for (const descriptor of [...(imported.files || []), ...(scanned || [])]) {
      const key = descriptor.sha256 || String(descriptor.path || "").toLocaleLowerCase("ru-RU");
      if (key && !bySource.has(key)) bySource.set(key, descriptor);
    }
    if (!bySource.size) {
      toast("Исходные выгрузки первички не найдены. Нажмите «Выбрать файлы» и укажите их вручную.", true);
      return;
    }
    const files = await desktopDescriptorsToFiles([...bySource.values()], true);
    await handleFiles(files, { onlyType: "pervichka", replaceExisting: true, forceReimport: true,
      summaryLabel: "Переобработка первички завершена" });
    if (imported.missing?.length) toast(`Исходные файлы по прежнему адресу не найдены: ${imported.missing.length}. Их можно выбрать вручную.`, true);
  } catch (error) {
    toast("Не удалось переобработать первичку: " + error.message, true);
  } finally {
    button.disabled = false;
    button.textContent = old;
  }
}

async function desktopChooseFolder(kind) {
  try {
    const result = await DESKTOP_API.chooseFolder(kind);
    if (!result.canceled) {
      DESKTOP_STATE.config = result.config;
      renderDesktopWorkspace();
      toast("Папка сохранена");
      return true;
    }
    return false;
  } catch (error) {
    toast("Не удалось выбрать папку: " + error.message, true);
    return false;
  }
}

async function desktopBackupNow(portable = false) {
  try {
    const saved = await saveLocal();
    if (!saved) throw new Error("Текущие изменения не записаны в SQLite");
    const result = portable ? await DESKTOP_API.exportBackup() : await DESKTOP_API.createBackup();
    if (!result.canceled) {
      const checksum = result.sha256 ? ` · SHA-256: ${result.sha256}` : "";
      toast("Резервная копия создана: " + result.path + checksum);
    }
  } catch (error) {
    toast("Не удалось создать резервную копию: " + error.message, true);
  }
}

async function desktopRestoreBackup() {
  try {
    const result = await DESKTOP_API.restoreBackup();
    if (result.canceled) return;
    window.location.reload();
  } catch (error) {
    toast("Не удалось восстановить базу: " + error.message, true);
  }
}

async function desktopCheckUpdates() {
  try {
    if (DESKTOP_STATE.update && DESKTOP_STATE.update.state === "downloaded") {
      if (!await saveLocal()) throw new Error("Текущие изменения не записаны; установка отменена");
      await DESKTOP_API.installDownloadedUpdate();
      return;
    }
    const status = await DESKTOP_API.checkUpdates();
    DESKTOP_STATE.update = status;
    renderUpdateStatus(status);
  } catch (error) {
    toast("Не удалось проверить обновления: " + error.message, true);
  }
}

async function desktopInstallUpdateFile() {
  try {
    if (!await saveLocal()) throw new Error("Текущие изменения не записаны; установка отменена");
    await DESKTOP_API.installUpdateFile();
  } catch (error) {
    toast("Не удалось запустить обновление: " + error.message, true);
  }
}

function chart(id, cfg) {
  if (UI.charts[id]) { UI.charts[id].destroy(); delete UI.charts[id]; }
  const el = document.getElementById(id);
  if (!el) return;
  if (cfg.type === "doughnut") {
    cfg.options.plugins.legend.labels = { generateLabels(c) {
      const labels = Chart.overrides.doughnut.plugins.legend.labels.generateLabels(c);
      return labels.map(label => ({ ...label, text: `${label.text} · ${fmtNum(c.data.datasets[0].data[label.index], 2)}` }));
    } };
  }
  queueReportChart(id, el, cfg);
}

function trendValueLabels(format = value => fmtNum(value, 2), notes = false) {
  return {
    id: "trendValueLabels",
    afterDatasetsDraw(chart) {
      if (!UI.showLabels) return;
      const { ctx, chartArea } = chart;
      const top = Math.max(8, chartArea.top - 18), bottom = chartArea.bottom - 2;
      const placed = [];
      const visible = chart.getSortedVisibleDatasetMetas();
      ctx.save();
      ctx.font = '10px "Segoe UI", sans-serif';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 2.5;
      ctx.lineJoin = "round";
      for (let i = 0; i < chart.data.labels.length; i++) for (const meta of visible) {
        const dataset = chart.data.datasets[meta.index];
        const value = dataset.data[i], point = meta.data[i];
        if (!Number.isFinite(value) || !point || point.skip || !Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
        const share = notes ? dataset.pointNotes?.[i]?.split(" ")[0] : "";
        const label = share ? `${format(value)} · ${share}` : format(value);
        const halfWidth = ctx.measureText(label).width / 2 + 2;
        const x = Math.max(halfWidth, Math.min(chart.width - halfWidth, point.x));
        const preferred = Math.max(top, Math.min(bottom, point.y + (meta.index % 2 ? 11 : -11)));
        const fits = y => y >= top && y <= bottom && !placed.some(other =>
          Math.abs(y - other.y) < 12 && Math.abs(x - other.x) < halfWidth + other.halfWidth);
        let y = preferred;
        for (let distance = 0; distance <= bottom - top; distance += 12) {
          if (fits(preferred - distance)) { y = preferred - distance; break; }
          if (fits(preferred + distance)) { y = preferred + distance; break; }
        }
        placed.push({ x, y, halfWidth });
        ctx.fillStyle = dataset.borderColor || "#263444";
        ctx.strokeText(label, x, y);
        ctx.fillText(label, x, y);
      }
      ctx.restore();
    },
  };
}

function compactChartMoney(value) {
  const magnitude = Math.abs(value);
  return magnitude >= 1000000 ? `${fmtNum(value / 1000000, 2)} млн` : magnitude >= 10000 ? `${fmtNum(value / 1000, 1)} тыс.` : fmtNum(value, 2);
}

function switchTab(tab) {
  if (UI.tab === "leadership" && tab !== "leadership") cancelLeadershipRead();
  cancelReportPreparation();
  UI.tab = tab;
  document.querySelectorAll("nav.tabs button").forEach(b => {
    const active = b.dataset.tab === tab;
    b.classList.toggle("active", active);
    if (active) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  });
  document.querySelectorAll(".page").forEach(p => p.classList.toggle("active", p.id === "page-" + tab));
  return renderAll();
}

/* сегментный переключатель периодов */
function segToggle(id, options, current, handler) {
  return `<span class="seg" id="${id}">` + options.map(o =>
    `<button type="button" data-segment-value="${esc(String(o.v))}" aria-pressed="${String(o.v) === String(current) ? "true" : "false"}" class="${String(o.v) === String(current) ? "active" : ""}"${o.disabled ? " disabled" : ""}${o.title ? ` title="${esc(o.title)}"` : ""} onclick="${esc(`${handler}(${JSON.stringify(o.v)})`)}">${esc(o.label)}</button>`
  ).join("") + `</span>`;
}

/* ---------- копирование ---------- */
function copyBtn(kind, id, label) {
  return `<button class="btn mini no-print" onclick="${kind}('${id}')" title="Скопировать — можно вставить в Excel/Word/письмо">⧉ ${label || "копировать"}</button>`;
}
async function copyTable(id) {
  const el = document.getElementById(id);
  if (!el) return;
  const text = [...el.rows].map(r => [...r.cells].map(c => c.innerText.replace(/\s*\n\s*/g, " ").trim()).join("\t")).join("\n");
  try {
    const item = new ClipboardItem({
      "text/html": new Blob(['<meta charset="utf-8">' + el.outerHTML], { type: "text/html" }),
      "text/plain": new Blob([text], { type: "text/plain" }),
    });
    await navigator.clipboard.write([item]);
    toast("Таблица скопирована — вставьте в Excel или Word");
  } catch (e) {
    try {
      await navigator.clipboard.writeText(text);
      toast("Таблица скопирована как текст");
    } catch (e2) {
      toast("Буфер обмена недоступен: " + e2.message, true);
    }
  }
}
function copyChart(id) {
  createPendingReportChart(id);
  UI.charts[id]?.stop();
  UI.charts[id]?.update("none");
  const cv = document.getElementById(id);
  if (!cv) return;
  const tmp = document.createElement("canvas");
  tmp.width = cv.width; tmp.height = cv.height;
  const ctx = tmp.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, tmp.width, tmp.height);
  ctx.drawImage(cv, 0, 0);
  tmp.toBlob(async blob => {
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      toast("График скопирован как картинка");
    } catch (e) {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = id + ".png";
      a.click();
      toast("Буфер недоступен — график скачан файлом PNG");
    }
  });
}

/* подписи данных на графиках */
function dlDoughnut(totalGetter) {
  return {
    display: () => UI.showLabels,
    color: "#1c2333",
    backgroundColor: "rgba(255,255,255,.75)",
    borderRadius: 4,
    padding: 3,
    font: { size: 10, weight: "600" },
    formatter: (v, ctx) => {
      const total = totalGetter ? totalGetter() : ctx.dataset.data.reduce((a, b) => a + (b || 0), 0);
      const pct = total ? (v / total * 100) : 0;
      if (pct < 3) return null;
      return (v >= 1000000 ? (v / 1000000).toFixed(1) + " млн" : fmtNum(v)) + "\n" + pct.toFixed(0) + "%";
    },
    textAlign: "center",
  };
}

/* ================= СТРАНИЦА: ДАННЫЕ ================= */

async function saveSessionState() {
  const button = document.getElementById("btnSaveSession");
  const status = document.getElementById("sessionSaveStatus");
  if (!button || button.disabled) return false;
  const oldLabel = button.textContent;
  button.disabled = true;
  button.textContent = "⏳ Сохраняю…";
  if (status) status.textContent = "Подтверждаю сохранение изменений…";
  try {
    const saved = await savePendingChanges();
    if (!saved) throw new Error("хранилище не подтвердило запись");
    const destination = DESKTOP_API ? "в рабочую базу SQLite" : "в локальную базу браузера";
    const message = `Сохранено ${destination} · ${autosaveTime()}`;
    if (status) status.textContent = message;
    toast("✓ Все изменения текущей сессии сохранены");
    return true;
  } catch (error) {
    if (status) status.textContent = "Ошибка сохранения: " + error.message;
    toast("Не удалось сохранить изменения: " + error.message, true);
    return false;
  } finally {
    button.disabled = false;
    button.textContent = oldLabel;
  }
}

function renderData() {
  rememberPageBlocks(document.getElementById("page-data"));
  const asEl = document.getElementById("autosaveStatus");
  if (asEl) asEl.textContent = autosaveStatus || (DESKTOP_API ? "SQLite · автоматическое сохранение" : (window.showSaveFilePicker ? "не подключено" : "недоступно в этом браузере"));
  if (DESKTOP_API) renderDesktopWorkspace();

  const el = document.getElementById("dataSummary");
  const months = monthKeysSorted();
  updateReportPreparationControls();
  setControlsDisabled(["btnClear"], !months.length && !Object.keys(DB.doctors).length);
  if (!months.length) {
    el.innerHTML = '<p class="muted">После загрузки здесь появится список месяцев и комплектность данных по каждому типу отчёта.</p>';
  } else {
    let html = '<table class="data"><tr><th>Месяц</th><th class="num">Выработка</th><th class="num">Давность посещений<br><span class="small muted">окна, мес.</span></th><th class="num">Назначения<br><span class="small muted">срезы, мес.</span></th><th class="num">Первичка<br><span class="small muted">срезы, мес.</span></th><th class="num">Пациенты по врачам</th><th class="num">Загрузка расписания</th><th class="num">Запись в 1С</th></tr>';
    for (const k of [...months].reverse()) {
      const m = DB.months[k];
      const kbWins = new Set();
      Object.values(m.kb).forEach(w => Object.keys(w).forEach(x => kbWins.add(x)));
      const nazSlices = new Set();
      Object.values(m.naznach || {}).forEach(w => Object.keys(w).forEach(x => nazSlices.add(x)));
      const pv = Object.keys(m.pervichka).sort((a, b) => a - b).join(", ");
      const zapisCount = Object.keys(m.zapis).length;
      html += `<tr><td><b>${monthLabel(k)}</b></td>
        <td class="num">${Object.keys(m.vyrabotka).length ? Object.keys(m.vyrabotka).length + " вр." : '<span class="muted">—</span>'}</td>
        <td class="num">${kbWins.size ? [...kbWins].sort((a, b) => a - b).join(", ") : '<span class="muted">—</span>'}</td>
        <td class="num">${nazSlices.size ? [...nazSlices].sort().join(", ") : '<span class="muted">—</span>'}</td>
        <td class="num">${pv || '<span class="muted">—</span>'}</td>
        <td class="num">${m.primaryPatients?.perDoc ? Object.keys(m.primaryPatients.perDoc).length + " вр." : '<span class="muted">—</span>'}</td>
        <td class="num">${Object.keys(m.prostoy).length || '<span class="muted">—</span>'}</td>
        <td class="num">${monthReportImported(m, "zapis") ? zapisCount : '<span class="muted">—</span>'}</td></tr>`;
    }
    html += "</table>";
    el.innerHTML = html;
  }

  const completenessCard = document.getElementById("completenessCard");
  if (completenessCard) completenessCard.classList.toggle("hidden", !months.length);
  if (months.length) renderCompleteness();

  const logEl = document.getElementById("fileLog");
  if (!DB.fileLog.length) {
    logEl.innerHTML = '<p class="muted small">Журнал пуст.</p>';
  } else {
    const typeNames = { vyrabotka: "Выработка", kb: "Давность посещений", naznach: "Назначения", pervichka: "Первичка", primaryPatients: "Пациенты по врачам", prostoy: "Загрузка расписания", zapis: "Запись в 1С", reputation: "Отзывы" };
    let html = '<table class="data"><tr><th>Файл</th><th>Тип</th><th>Врач</th><th>Период</th><th>Статус</th><th></th></tr>';
    DB.fileLog.slice(0, 60).forEach((l, i) => {
      const ok = l.status === "загружено";
      html += `<tr><td>${esc(l.name)}</td><td>${typeNames[l.type] || '<span class="muted">?</span>'}</td><td>${esc(l.doctor || "—")}</td><td class="small">${esc(l.period || "—")}</td>
        <td><span class="badge ${ok ? "ok" : l.status === "удалено" ? "mut" : "bad"}">${l.status}</span> <span class="small muted">${esc(l.note || "")}</span></td>
        <td>${l.slot ? `<button class="btn mini danger" onclick="removeFileData(${i})" title="Файл загружен по ошибке — убрать его данные из базы">🗑 убрать</button>` : ""}</td></tr>`;
    });
    html += "</table>";
    logEl.innerHTML = html;
  }
  restorePageBlocks(document.getElementById("page-data"));
}

/* убрать из базы данные ошибочно загруженного файла (слот записан при загрузке) */
function removeFileData(i) {
  const l = DB.fileLog[i], s = l && l.slot, m = s && DB.months[s.mk];
  if (!m) { toast("Данные этого файла уже не найдены в базе", true); return; }
  if (!confirm(`Убрать из базы данные файла «${l.name}» (${l.period || s.mk})?`)) return;
  if (s.t === "vyrabotka") delete m.vyrabotka[s.doc];
  else if (s.t === "naznach" && m.naznach[s.doc]) { delete m.naznach[s.doc][s.sl]; if (!Object.keys(m.naznach[s.doc]).length) delete m.naznach[s.doc]; }
  else if (s.t === "kb" && m.kb[s.doc]) { delete m.kb[s.doc][s.sl]; if (!Object.keys(m.kb[s.doc]).length) delete m.kb[s.doc]; }
  else if (s.t === "pervichka") delete m.pervichka[s.sl];
  else if (s.t === "primaryPatients") m.primaryPatients = {};
  else if (s.t === "prostoy") m.prostoy = {};
  else if (s.t === "zapis") { m.zapis = {}; setMonthReportImported(m, "zapis", false); }
  else if (s.t === "reputation") {
    const fields = [...reputationImportFields(), "reviewImportId"];
    let restored = 0;
    for (const [id, previous] of Object.entries(s.previous || {})) {
      const current = Object.hasOwn(m.manual6, id) ? m.manual6[id] : null;
      if (!current || !s.importId || current.reviewImportId !== s.importId) continue;
      for (const key of fields) delete current[key];
      Object.assign(current, previous);
      if (Object.values(current).every(value => value == null)) delete m.manual6[id];
      restored++;
    }
    if (!restored) { toast("Карточки уже обновлены после этого импорта", true); return; }
  }
  if (!Object.values(m).some(o => o && Object.keys(o).length)) delete DB.months[s.mk]; // месяц опустел
  l.status = "удалено";
  delete l.slot;
  saveLocal({ months: [s.mk], fileLog: true });
  renderAll();
  toast(`Данные файла «${l.name}» убраны из базы`);
}

function renderCompleteness() {
  const box = document.getElementById("completeness");
  const months = monthKeysSorted();
  if (!months.length) { box.innerHTML = ""; return; }
  if (!UI.checkMonth || !DB.months[UI.checkMonth]) UI.checkMonth = months[months.length - 1];
  const mk = UI.checkMonth;
  const m = DB.months[mk];

  const tracked = new Set();
  for (const mm of Object.values(DB.months)) {
    Object.keys(mm.vyrabotka).forEach(id => tracked.add(id));
    Object.keys(mm.kb).forEach(id => tracked.add(id));
    Object.keys(mm.naznach || {}).forEach(id => tracked.add(id));
  }
  const ids = sortDoctorIdsAlphabetically([...tracked].filter(id => DB.doctors[id]));
  const slices = Object.keys(m.pervichka).map(Number).sort((a, b) => a - b);
  const mark = ok => ok ? '<span style="color:var(--good)">✓</span>' : '<span style="color:var(--bad)">✗</span>';
  let html = `<div class="toolbar" style="margin-bottom:8px">
    <span class="spacer"></span>
    <label>Месяц: <select id="checkMonthSel">${months.map(k => `<option value="${k}" ${k === mk ? "selected" : ""}>${monthLabel(k)}</option>`).join("")}</select></label>
  </div>
  <p class="small muted" style="margin-top:0">Общие отчёты за ${monthLabel(mk)}:
    загрузка расписания ${mark(Object.keys(m.prostoy).length)} ·
    запись в 1С ${mark(monthReportImported(m, "zapis"))} ·
    первичка ${slices.length ? "срезы: " + slices.join(", ") + " мес." : mark(false)}
  </p>`;
  if (!ids.length) {
    html += '<p class="muted small">Персональные отчёты (выработка / давность / назначения) ещё не загружались.</p>';
  } else {
    const missBlocks = [];
    const missOf = (label, pred) => {
      const lst = ids.filter(pred);
      if (lst.length) missBlocks.push(`<p class="small"><span class="badge bad">Нет: ${label} (${lst.length})</span> ${lst.map(id => esc(doctorName(id))).join(", ")}</p>`);
    };
    missOf("выработка", id => !m.vyrabotka[id]);
    missOf("давность за месяц", id => !(m.kb[id] && m.kb[id]["1"]));
    missOf("давность ровно 12 мес для индекса возвращаемости", id => !(m.kb[id] && m.kb[id]["12"]));
    missOf("клиентская база за 12, 24 или 36 месяцев", id => {
      const wins = m.kb[id] ? Object.keys(m.kb[id]).map(Number) : [];
      const selected = recommendedClientBaseWindow(wins, profileForDoctor(id));
      return selected == null;
    });
    missOf("давность 3 года", id => !(m.kb[id] && Object.keys(m.kb[id]).some(w => Number(w) >= 24)));
    missOf("назначения", id => !(m.naznach && m.naznach[id] && Object.keys(m.naznach[id]).length));
    if (!missBlocks.length) {
      html += `<p><span class="badge ok">Всё на месте</span> <span class="small muted">по всем ${ids.length} отслеживаемым врачам загружен полный комплект</span></p>`;
    } else {
      html += missBlocks.join("");
    }
  }
  box.innerHTML = html;
  document.getElementById("checkMonthSel").addEventListener("change", e => { UI.checkMonth = e.target.value; renderCompleteness(); });
}

/* ================= СТРАНИЦА: ОТДЕЛЕНИЕ ================= */

function departmentMetricDefs() {
  return [
    { key: "sales", label: "Выручка", get: r => r && r.econ.sales, fmt: fmtMoney, mode: "pct", goalKey: "revenue", goalFmt: fmtMoney },
    { key: "withRef", label: "Выручка с перенаправлениями", get: r => r && r.econ.revenueWithRef, fmt: fmtMoney, mode: "pct" },
    { key: "refShare", label: "Доля перенаправлений от выручки", get: r => r && r.cross.crossShare, fmt: fmtPct, mode: "pp", goalKey: "crossShare", goalFmt: fmtPct },
    { key: "pv3", label: "Возвращаемость первички за 3 месяца", get: r => r && r.loyalty.pvSlices[3] ? r.loyalty.pvSlices[3].pct : null, fmt: fmtPct, mode: "pp", goalKey: "pervichka", goalFmt: fmtPct, goalPeriod: 3 },
    { key: "pv6", label: "Возвращаемость первички за 6 месяцев", get: r => r && r.loyalty.pvSlices[6] ? r.loyalty.pvSlices[6].pct : null, fmt: fmtPct, mode: "pp", goalKey: "pervichka", goalFmt: fmtPct, goalPeriod: 6 },
    { key: "active", label: "Активные лояльные", get: r => r && r.akb.primary && r.akb.primary.groupAvailable.active ? r.akb.primary.seg.active : null, fmt: v => fmtNum(v), mode: "pct", goalKey: "akbShare", goalFmt: fmtPct, goalLabel: "доля активной базы", goalGet: r => r && r.akb.primary && r.akb.primary.groupAvailable.active ? r.akb.primary.activeBasePct : null },
    { key: "lost", label: "Потерянные пациенты", get: r => r && r.akb.primary && r.akb.primary.groupAvailable.lost ? r.akb.primary.seg.lost : null, fmt: v => fmtNum(v), mode: "pct", lower: true, goalKey: "churn", goalFmt: fmtPct, goalLabel: "потерянные за 3 года", goalGet: r => { const kb = r && r.akb.primary; return kb && kb.groupAvailable.lost && kb.windows && kb.windows.length === 1 && kb.windows[0] >= 36 ? kb.lostPct : null; }, goalLower: true },
    { key: "sched", label: "Загрузка отделения за месяц", get: r => r && r.loyalty.sched ? r.loyalty.sched.pct : null, fmt: fmtPct, mode: "pp", goalKey: "schedLoad", goalFmt: fmtPct },
  ];
}

function departmentGoalInfo(def, result, profile) {
  if (!profile || !def.goalKey || (def.goalPeriod && Number(profile.pervichkaM) !== Number(def.goalPeriod))) return null;
  const benchmarks = profile.scoring && profile.scoring.benchmarks;
  const target = benchmarks ? Number(benchmarks[def.goalKey]) : NaN;
  if (!Number.isFinite(target) || target <= 0) return null;
  const value = def.goalGet ? def.goalGet(result) : def.get(result);
  const known = value != null && !isNaN(value);
  const lower = def.goalLower === true;
  const meetsGoal = known && (lower ? Number(value) <= target : Number(value) >= target);
  const state = !known ? "department-goal-plain" : (meetsGoal ? "department-goal-good" : "department-goal-bad");
  const fmt = def.goalFmt || def.fmt || fmtNum;
  const label = def.goalLabel ? `Цель — ${def.goalLabel}` : "Цель";
  return {
    state,
    text: `${label}: ${lower ? "≤" : "≥"} ${fmt(target)}${known && def.goalGet ? ` · факт ${fmt(value)}` : ""}${!known && def.goalGet ? " · факт н/д" : ""}`,
  };
}

function departmentTrend(current, base, def) {
  if (current == null || base == null || isNaN(current) || isNaN(base)) return '<span class="muted">—</span>';
  const delta = def.mode === "pp" ? current - base : (base ? (current - base) / Math.abs(base) * 100 : null);
  if (delta == null || isNaN(delta)) return '<span class="muted">—</span>';
  const flat = Math.abs(delta) < 0.05;
  const favorable = def.lower ? delta < 0 : delta > 0;
  const cls = flat ? "flat" : (favorable ? "up" : "down");
  const arrow = flat ? "→" : (delta > 0 ? "▲" : "▼");
  const value = def.mode === "pp" ? fmtNum(Math.abs(delta), 1) + " п.п." : fmtPct(Math.abs(delta), 1);
  return `<span class="delta ${cls}">${arrow} ${value}</span>`;
}

function renderDepartmentCharts(history, defs) {
  const labels = history.map(x => monthLabel(x.mk).replace(/ \d{4}$/, ""));
  const vals = key => {
    const def = defs.find(d => d.key === key);
    return history.map(x => def.get(x.r));
  };
  const common = {
    responsive: true,
    maintainAspectRatio: false,
    interaction: { mode: "index", intersect: false },
    layout: { padding: { top: 27, right: 18, bottom: 22, left: 18 } },
    plugins: { legend: { position: "bottom" } },
  };
  chart("chDepartmentRevenue", {
    type: "bar",
    plugins: [trendValueLabels(compactChartMoney)],
    data: { labels, datasets: [
      { label: "Выручка", data: vals("sales"), backgroundColor: "rgba(37,99,235,.55)", borderColor: "#2563eb", borderWidth: 1 },
      { label: "С перенаправлениями", data: vals("withRef"), type: "line", borderColor: "#7c3aed", backgroundColor: "#7c3aed", tension: .25, pointRadius: 3 },
    ] },
    options: { ...common, scales: { y: { beginAtZero: true, ticks: { callback: compactChartMoney } } } },
  });
  chart("chDepartmentRates", {
    type: "line",
    plugins: [trendValueLabels(fmtPct)],
    data: { labels, datasets: [
      { label: "Первичка 3 мес.", data: vals("pv3"), borderColor: "#2563eb", backgroundColor: "#2563eb", tension: .25, spanGaps: false },
      { label: "Первичка 6 мес.", data: vals("pv6"), borderColor: "#7c3aed", backgroundColor: "#7c3aed", tension: .25, spanGaps: false },
      { label: "Доля перенаправлений", data: vals("refShare"), borderColor: "#d97706", backgroundColor: "#d97706", tension: .25, spanGaps: false },
      { label: "Загрузка", data: vals("sched"), borderColor: "#059669", backgroundColor: "#059669", tension: .25, spanGaps: false },
    ] },
    options: { ...common, scales: { y: { beginAtZero: true, suggestedMax: 100, ticks: { callback: v => v + "%" } } } },
  });
  chart("chDepartmentBase", {
    type: "line",
    plugins: [trendValueLabels()],
    data: { labels, datasets: [
      { label: "Активная база", data: vals("active"), borderColor: "#059669", backgroundColor: "rgba(5,150,105,.15)", fill: true, tension: .25, spanGaps: false },
      { label: "Потерянная база", data: vals("lost"), borderColor: "#dc2626", backgroundColor: "rgba(220,38,38,.1)", fill: true, tension: .25, spanGaps: false },
    ] },
    options: { ...common, scales: { y: { beginAtZero: true } } },
  });
}

function aggregateCoverageHtml(result) {
  if (!result) return "";
  const labels = { patients: "пациенты за месяц", visits: "визиты за месяц", avgClient: "средний чек пациента", avgClientRef: "чек с перенаправлениями", avgVisit: "средний чек визита", freq: "частота визитов", freq12: "частота за 12 месяцев", schedLoad: "загрузка расписания", schedFact: "фактическая загрузка", ownRec: "собственная запись", courseIdx: "курсовое лечение", crossShare: "доля перенаправлений", expertShare: "доля экспертных услуг", totalReviews: "общее количество отзывов на четырёх площадках" };
  const issues = Object.entries(result.coverage || {}).filter(([, c]) => !c.complete && c.coveredDoctors > 0).map(([key, c]) => {
    const label = labels[key] || (key.startsWith("pv") ? `первичка за ${key.slice(2)} мес.` : key.startsWith("naz") ? `конверсия за ${key.slice(3)} мес.` : key);
    return `${label}: сопоставимые данные у ${c.coveredDoctors} из ${c.expectedDoctors} врачей`;
  });
  const base = result.akb && result.akb.primary;
  if (base && base.coveredDoctors < base.expectedDoctors) issues.push(`клиентская база: данные у ${base.coveredDoctors} из ${base.expectedDoctors} врачей`);
  if (base && base.windows.length > 1) issues.push("клиентские базы имеют разные окна; групповые доли не рассчитаны");
  return issues.length ? `<div class="notice" data-aggregate-coverage><b>Неполные сводные данные.</b> ${issues.map(esc).join("; ")}. Несопоставимые показатели не рассчитываются и показаны как «—».</div>` : "";
}

function renderDepartment() { return renderPreparedReport("department", renderDepartmentNow); }
function renderDepartmentNow() {
  const months = monthKeysSorted();
  const monthSelect = document.getElementById("departmentMonth");
  const filterSelect = document.getElementById("departmentFilter");
  setControlsDisabled(["departmentMonth", "departmentFilter"], !months.length);
  if (!months.length) {
    monthSelect.innerHTML = "";
    filterSelect.innerHTML = "";
    document.getElementById("departmentBody").innerHTML = '<div class="card"><p class="muted">Загрузите данные на вкладке «Данные».</p></div>';
    return;
  }

  if (!UI.departmentMonth || !DB.months[UI.departmentMonth]) UI.departmentMonth = months[months.length - 1];
  monthSelect.innerHTML = months.map(k => `<option value="${k}" ${k === UI.departmentMonth ? "selected" : ""}>${monthLabel(k)}</option>`).join("");
  const groups = departmentGroups();
  const names = Object.keys(groups);
  if (UI.departmentFilter !== "all" && !groups[UI.departmentFilter]) UI.departmentFilter = "all";
  filterSelect.innerHTML = `<option value="all">все отделения</option>` + names.map(name => `<option value="${esc(name)}" ${name === UI.departmentFilter ? "selected" : ""}>${esc(name)}</option>`).join("");

  const mk = UI.departmentMonth;
  const specs = departmentSpecializations(UI.departmentFilter);
  const year = mk.slice(0, 4);
  const yearMonths = calendarYearMonthKeys(mk);
  const history = yearMonths.map(k => ({ mk: k, r: aggregateDeptMonth(k, specs) }));
  const current = history.find(x => x.mk === mk).r;
  const previousKey = prevMonthKey(mk);
  const previousInHistory = history.find(x => x.mk === previousKey);
  const previous = previousInHistory ? previousInHistory.r : aggregateDeptMonth(previousKey, specs);
  const prior = history.filter(x => x.mk < mk && x.r);
  const mean = values => {
    const xs = values.filter(v => v != null && !isNaN(v));
    return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
  };
  const defs = departmentMetricDefs();
  const scope = UI.departmentFilter === "all" ? "Все отделения" : UI.departmentFilter;
  const goalProfile = UI.departmentFilter === "all" ? null : departmentProfile(UI.departmentFilter);

  if (!current) {
    document.getElementById("departmentBody").innerHTML = `<div class="notice blue">В ${monthLabel(mk)} по отделению «${esc(scope)}» нет данных. Проверьте состав отделений в настройках или выберите другой месяц.</div>`;
    return;
  }

  const scoreRows = departmentDoctorRows(mk, UI.departmentFilter);
  const primaryActivity = departmentPrimaryPatientsView(mk, UI.departmentFilter);
  let html = `<div class="notice blue"><b>${esc(scope)}</b>: расчетные профили — ${specs.map(esc).join(", ") || "не настроены"}. Стрелки сравнивают месяц с предыдущим календарным месяцем и со средним значением прошлых месяцев ${year} года.${goalProfile ? " Итоговое значение зелёное, если цель отделения выполнена, красное — если не выполнена; без сопоставимой цели цвет нейтральный." : " Для сводной по всем отделениям единая цель не применяется."}</div>`;
  html += aggregateCoverageHtml(current);
  html += doctorScoreLeaderboardHtml(scoreRows, mk, scope);
  html += departmentPrimaryPatientsHtml(primaryActivity, mk, scope);
  html += '<div class="grid cols-4">' + defs.map(def => {
    const cur = def.get(current);
    const prev = def.get(previous);
    const avg = mean(prior.map(x => def.get(x.r)));
    const goal = departmentGoalInfo(def, current, goalProfile);
    return `<div class="kpi ${goal ? goal.state : "department-goal-plain"}"><div class="lbl">${def.label}</div><div class="val" style="font-size:${def.key === "sales" || def.key === "withRef" ? "19px" : "24px"}">${def.fmt(cur)}</div>
      ${goal ? `<div class="sub department-goal-note">${goal.text}</div>` : ""}
      <div class="sub">к прошлому месяцу: ${departmentTrend(cur, prev, def)}</div>
      <div class="sub">к среднему до текущего месяца: ${departmentTrend(cur, avg, def)}</div></div>`;
  }).join("") + "</div>";

  const specRows = specs.map(spec => ({ spec, r: aggregateDeptMonth(mk, [spec]) })).filter(row => row.r);
  const profileColumns = [
    ["Врачей", r => fmtNum(r.doctors)],
    ["Выручка", r => fmtMoney(r.econ.sales)],
    ["Средний<br>чек", r => fmtMoney(r.econ.avgClient)],
    ["С<br>перенаправлениями", r => fmtMoney(r.econ.revenueWithRef), "department-profile-ref-col"],
    ["Доля<br>перенапр.", r => fmtPct(r.cross.crossShare)],
    ["Первичка<br>3 мес.", r => fmtPct(r.loyalty.pvSlices[3]?.pct)],
    ["Первичка<br>6 мес.", r => fmtPct(r.loyalty.pvSlices[6]?.pct)],
    ["Общая<br>база", r => fmtNum(r.akb.primary?.total)],
    ["Активные<br>лояльные", r => r.akb.primary ? clientBaseCountPctMarkup(r.akb.primary, "active") : ""],
    ["Лояльные<br>спящие", r => r.akb.primary ? clientBaseCountPctMarkup(r.akb.primary, "loyalSleep") : ""],
    ["Новые<br>в риске", r => r.akb.primary ? clientBaseCountPctMarkup(r.akb.primary, "newRisk") : ""],
    ["Потерянные", r => r.akb.primary ? clientBaseCountPctMarkup(r.akb.primary, "lost") : ""],
    ["Загрузка", r => fmtPct(r.loyalty.sched?.pct)],
  ];
  const profileCells = (r, bold = false) => profileColumns.map(([, format]) => {
    const value = format(r);
    return `<td class="num">${bold ? `<b>${value}</b>` : value}</td>`;
  }).join("");
  html += `<div class="card"><h2>Итоги профилей внутри отделения за ${monthLabel(mk)} <span class="spacer"></span>${copyBtn("copyTable", "tblDepartmentSpecs")}</h2>
    <p class="small muted" style="margin-top:0">Средний чек рассчитывается по врачам с данными о выручке и пациентах. Пациенты объединяются по ID, а при его отсутствии — по нормализованному ФИО. Каждый пациент входит ровно в одну из четырёх групп. Если у разных врачей группы отличаются, приоритет: активные лояльные, лояльные спящие, новые в риске, потерянные. Пустая ячейка означает неполные данные или разные окна баз.</p>
    <div class="department-profiles-scroll"><table class="data department-profiles-table" id="tblDepartmentSpecs">
    <colgroup><col class="department-profile-name-col">${profileColumns.map(([, , cls = "department-profile-value-col"]) => `<col class="${cls}">`).join("")}</colgroup>
    <thead><tr><th scope="col">Профиль</th>${profileColumns.map(([heading]) => `<th scope="col" class="num">${heading}</th>`).join("")}</tr></thead><tbody>
    <tr class="department-total-row"><td><b>Итого по ${UI.departmentFilter === "all" ? "всем отделениям" : "отделению"}</b></td>${profileCells(current, true)}</tr>`;
  for (const { spec, r } of specRows) {
    html += `<tr><td><b>${esc(spec)}</b></td>${profileCells(r)}</tr>`;
  }
  html += "</tbody></table></div></div>";

  html += reputationReportHtml(scoreRows, mk, UI.departmentFilter === "all" ? "Клиника" : scope);
  html += `<div class="grid cols-2"><div class="card"><h2>Выручка за ${year} год <span class="spacer"></span>${copyBtn("copyChart", "chDepartmentRevenue", "график")}</h2><div class="chart-box"><canvas id="chDepartmentRevenue"></canvas></div></div>
    <div class="card"><h2>Возвращаемость, перенаправления и загрузка <span class="spacer"></span>${copyBtn("copyChart", "chDepartmentRates", "график")}</h2><div class="chart-box"><canvas id="chDepartmentRates"></canvas></div></div></div>
    <div class="card"><h2>Клиентская база за ${year} год <span class="spacer"></span>${copyBtn("copyChart", "chDepartmentBase", "график")}</h2><div class="chart-box"><canvas id="chDepartmentBase"></canvas></div></div>`;

  html += `<div class="card"><h2>Годовая таблица показателей <span class="spacer"></span>${copyBtn("copyTable", "tblDepartmentYear")}</h2><div class="department-year-scroll"><table class="data department-year-table" id="tblDepartmentYear"><tr><th>Месяц</th>${defs.map(d => `<th class="num">${klinvektReportPresentation.tableHeaderHtml(d.label)}</th>`).join("")}</tr>`;
  for (const point of history) html += `<tr><td>${monthLabel(point.mk)}</td>${defs.map(d => `<td class="num">${d.fmt(d.get(point.r))}</td>`).join("")}</tr>`;
  html += "</table></div></div>";

  document.getElementById("departmentBody").innerHTML = html;
  document.getElementById("btnDepartmentPrimaryXlsx")?.addEventListener("click", () => exportDepartmentPrimaryXlsx(primaryActivity, mk, scope));
  renderDepartmentCharts(history, defs);
  if (primaryActivity.primaryChart) renderSpecializationTrend(primaryActivity.primaryChart);
}

/* ================= СТРАНИЦА: СПЕЦИАЛИЗАЦИЯ ================= */

function deptRows(mk, deptFilter = UI.deptFilter, subFilter = UI.subFilter) {
  const docIds = doctorsForScopeInMonth(mk, deptFilter !== "all");
  let filtered = deptFilter === "all" ? docIds : docIds.filter(id => doctorDept(id) === deptFilter);
  if (deptFilter !== "all" && subFilter && subFilter !== "all") {
    filtered = filtered.filter(id => (DB.doctors[id] && DB.doctors[id].subdept) === subFilter);
  }
  const rows = [];
  for (const id of filtered) {
    const r = computeMetrics(id, mk);
    if (r) rows.push({ id, r });
  }
  rows.sort((a, b) => (b.r.econ.sales ?? -1) - (a.r.econ.sales ?? -1));
  return { rows, allIds: docIds };
}

function departmentDoctorRows(mk, departmentFilter = UI.departmentFilter) {
  return departmentDoctorIds(mk, departmentFilter).map(id => ({ id, r: computeMetrics(id, mk) })).filter(x => x.r);
}

function departmentPrimaryPatientsView(mk, departmentFilter = UI.departmentFilter) {
  const months = calendarYearMonthKeys(mk);
  const history = months.map(month => {
    const entry = specializationActivityMonth(month, "all", "all", departmentDoctorIds(month, departmentFilter), []);
    if (!entry || entry.primary.covered === entry.ids.length) return entry;
    const primary = entry.primary;
    const byDoctor = Object.fromEntries(entry.ids.map(id => [id, primary.byDoctor[id] ?? 0]));
    return { ...entry, primary: { ...primary, byDoctor, total: primary.total ?? 0,
      frequent: primary.covered ? primary.frequent : 0, sourceCounts: primary.sourceCounts.map(count => count ?? 0),
      anchorRepeatCount: primary.anchorRepeatCount ?? 0 } };
  });
  const primaryChart = mobilePublicationChart("department-primary", "Первичные пациенты по месяцам", "line", months.map(monthLabel), [
    { label: "Первичные пациенты", color: "#2563eb", values: history.map(entry => entry?.primary.total ?? null) },
    { label: "Из них с 4+ посещениями", color: "#16a34a", values: history.map(entry => entry?.primary.frequent ?? null),
      pointNotes: history.map(entry => entry?.primary.share != null ? `${fmtPct(entry.primary.share)} от первичных` : "") },
  ], "чел.");
  return { current: history.at(-1), primaryChart,
    totalLabel: departmentFilter === "all" ? "Итого по всем отделениям" : "Итого по отделению" };
}

function departmentPrimaryRows(activity) {
  const { ids, primary } = activity.current;
  return [...ids.map(id => [doctorName(id), primary.byDoctor[id]]), [activity.totalLabel, primary.total]];
}

function departmentPrimaryPatientsHtml(activity, mk, scopeLabel) {
  const current = activity.current;
  if (!current) return "";
  const primary = current.primary;
  const presentation = globalThis.klinvektReportPresentation;
  const counts = departmentPrimaryRows(activity).map(([name, count]) => [name, fmtNum(count)]);
  return `<section class="card" data-department-primary aria-label="Первичные пациенты отделения">
    <h2>Первичные пациенты <span class="small muted">· ${esc(scopeLabel)} · ${monthLabel(mk)}</span><span class="spacer"></span><button type="button" class="btn mini no-print" id="btnDepartmentPrimaryXlsx">Выгрузить Excel</button>${copyBtn("copyTable", "tblDepartmentPrimary")}</h2>
    ${primary.covered < current.ids.length ? `<p class="notice blue">Данные есть у ${primary.covered} из ${current.ids.length} врачей. Врачи без корректного месячного отчёта «Пациенты по врачам» учтены с нулём.</p>` : ""}
    ${presentation.specializationPrimarySummaryHtml(counts, primary.sourceCounts, { tableId: "tblDepartmentPrimary", totalLabel: activity.totalLabel, anchorRepeatCount: primary.anchorRepeatCount, showZeroCounts: true })}
    ${activity.primaryChart ? specializationTrendHtml(activity.primaryChart) : '<p class="small muted">Для графика нужны сопоставимые месячные отчёты «Пациенты по врачам».</p>'}
    ${presentation.reportHelpHtml(`<p>${SPECIALIZATION_PRIMARY_NOTE} 4+ — первичные пациенты, посетившие врачей этой группы больше трёх раз за тот же месяц.</p><p>Состав врачей определяется отдельно для каждого месяца с учётом выбранного отделения. На графике месяцы без данных по отделению остаются пустыми.</p>`)}
  </section>`;
}

async function exportDepartmentPrimaryXlsx(activity, mk, scopeLabel) {
  if (!activity.current) return;
  let batch = null;
  try {
    loadBundledLibrary("lib-xlsx", "XLSX");
    const { primary } = activity.current;
    const presentation = globalThis.klinvektReportPresentation;
    const workbook = XLSX.utils.book_new();
    const append = (name, header, rows) => {
      const sheet = XLSX.utils.aoa_to_sheet([[scopeLabel, monthLabel(mk)], header, ...rows]);
      sheet["!cols"] = [{ wch: 46 }, { wch: 20 }];
      XLSX.utils.book_append_sheet(workbook, sheet, name);
    };
    append("По специалистам", ["Специалист", "Первичных"], departmentPrimaryRows(activity));
    const sources = presentation.specializationPrimarySourceGroups().map(({ label }, index) =>
      [label, primary.sourceCounts[presentation.specializationSourceOrder[index]]]);
    append("Источники", ["Источник", "Первичных"], [...sources, ["Итого", primary.total]]);
    const safeScope = scopeLabel.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").slice(0, 100);
    const fileName = `Первичные пациенты_${mk}_${safeScope}.xlsx`;
    if (DESKTOP_API) {
      const bytes = XLSX.write(workbook, { bookType: "xlsx", type: "array" });
      batch = await DESKTOP_API.beginExport({ month: mk, kind: "department-primary", requestedFiles: 1 });
      await DESKTOP_API.writeExportFile({ token: batch.token, fileName, bytes: new Uint8Array(bytes) });
      const result = await DESKTOP_API.finishExport({ token: batch.token, failures: [] });
      toast(`Таблица сохранена: ${result.outputDir}`);
      return;
    }
    XLSX.writeFile(workbook, fileName);
    toast(`Файл ${fileName} скачан`);
  } catch (error) {
    if (batch) await DESKTOP_API.abortExport(batch.token).catch(() => {});
    toast("Не удалось выгрузить первичных пациентов: " + error.message, true);
  }
}

function doctorAverageScoreToMonth(docId, mk) {
  const year = String(mk).slice(0, 4);
  const scoredMonths = monthKeysSorted()
    .filter(key => key.startsWith(year + "-") && key <= mk && doctorHasDashboardData(docId, key))
    .map(key => {
      const result = computeMetrics(docId, key);
      const rawScore = result && result.scores && result.scores.total != null
        ? Number(result.scores.total)
        : null;
      return rawScore == null || isNaN(rawScore)
        ? null
        : { value: rawScore, eligible: Boolean(result.scores.rankEligible) };
    })
    .filter(Boolean);
  const eligibleMonths = scoredMonths.filter(item => item.eligible);
  const source = eligibleMonths.length ? eligibleMonths : scoredMonths;
  if (!source.length) return null;
  return {
    value: source.reduce((sum, item) => sum + item.value, 0) / source.length,
    months: source.length,
    preliminary: eligibleMonths.length === 0,
  };
}

function doctorScoreLeaderboardHtml(rows, mk, scopeLabel = "") {
  if (!DB.settings.showScores || !rows.length) return "";
  const radius = 35;
  const circ = 2 * Math.PI * radius;
  const ranked = [...rows].sort((a, b) => {
    const aScore = a.r.scores && a.r.scores.total != null ? Number(a.r.scores.total) : -1;
    const bScore = b.r.scores && b.r.scores.total != null ? Number(b.r.scores.total) : -1;
    const aEligible = Boolean(a.r.scores && a.r.scores.rankEligible);
    const bEligible = Boolean(b.r.scores && b.r.scores.rankEligible);
    return Number(bEligible) - Number(aEligible) || bScore - aScore || doctorName(a.id).localeCompare(doctorName(b.id), "ru");
  });
  let eligibleRank = 0;
  const items = ranked.map(x => {
    const rawScore = x.r.scores && x.r.scores.total != null ? Number(x.r.scores.total) : null;
    const value = rawScore == null || isNaN(rawScore) ? null : Math.max(0, Math.min(100, rawScore));
    const state = value == null ? "empty" : value >= 70 ? "good" : value >= 40 ? "warn" : "bad";
    const color = state === "good" ? "var(--good)" : state === "warn" ? "var(--warn)" : state === "bad" ? "var(--bad)" : "var(--line)";
    const eligible = Boolean(x.r.scores && x.r.scores.rankEligible);
    const place = eligible ? ++eligibleRank : null;
    const scoreLabel = value == null ? "нет данных" : `${fmtNum(value, 0)} из 100${eligible ? "" : ", предварительный"}`;
    const average = doctorAverageScoreToMonth(x.id, mk);
    const averageLabel = average
      ? `Средний балл за ${average.months} ${average.months === 1 ? "месяц" : average.months >= 2 && average.months <= 4 ? "месяца" : "месяцев"} ${String(mk).substring(0, 4)} года: ${fmtNum(average.value, 1)} из 100${average.preliminary ? ", предварительный" : ""}`
      : "";
    return `<div class="doctor-score-leader" data-doctor-id="${esc(x.id)}" data-score-state="${state}"${average ? ` data-average-score="${average.value.toFixed(1)}"` : ""} aria-label="${esc(doctorName(x.id))}: ${esc(scoreLabel)}${averageLabel ? `; ${esc(averageLabel)}` : ""}">
      <div class="dpi-ring doctor-score-leader-ring">
        <svg width="88" height="88" viewBox="0 0 88 88"><circle cx="44" cy="44" r="${radius}" fill="none" stroke="var(--line)" stroke-width="9"/>
        <circle cx="44" cy="44" r="${radius}" fill="none" stroke="${color}" stroke-width="9" stroke-linecap="round" stroke-dasharray="${(circ * (value || 0) / 100).toFixed(1)} ${circ.toFixed(1)}"/></svg>
        <div class="num"><b>${value == null ? "—" : fmtNum(value, 0)}</b><i>${value == null ? "без балла" : eligible ? `место ${place}` : "предв."}</i></div>
      </div>
      <div class="doctor-score-leader-name">${esc(doctorName(x.id))}</div>
      ${average ? `<span class="doctor-score-leader-average" data-average-state="${average.value >= 70 ? "good" : average.value >= 40 ? "warn" : "bad"}" title="${esc(averageLabel)}" aria-label="${esc(averageLabel)}">ср. ${fmtNum(average.value, 0)}</span>` : ""}
    </div>`;
  }).join("");
  return `<section class="card doctor-score-leaderboard" aria-label="Лидерборд врачей">
    <div class="doctor-score-leaderboard-head">
      <div><h2>Лидерборд врачей <span class="small muted">· все ${ranked.length}</span></h2>${scopeLabel ? `<p class="small muted">${esc(scopeLabel)} · ${monthLabel(mk)}</p>` : ""}</div>
      <div class="doctor-score-legend" aria-label="Цвета баллов"><span class="good">70–100</span><span class="warn">40–69</span><span class="bad">0–39</span></div>
    </div>
    <div class="doctor-score-leaderboard-grid">${items}</div>
  </section>`;
}

function deptKpiTrend(current, average, mode) {
  if (current == null || average == null || isNaN(current) || isNaN(average)) return "";
  const delta = mode === "pp" ? current - average : (average ? (current - average) / Math.abs(average) * 100 : null);
  if (delta == null || isNaN(delta)) return "";
  const flat = Math.abs(delta) < 0.05;
  const cls = flat ? "flat" : delta > 0 ? "up" : "down";
  const arrow = flat ? "→" : delta > 0 ? "▲" : "▼";
  const value = mode === "pp" ? fmtNum(Math.abs(delta), 1) + " п.п." : fmtPct(Math.abs(delta), 1);
  return `<span class="delta ${cls}" title="Отклонение от среднего по доступным месяцам года">${arrow} ${value}</span>`;
}

function reputationReviewCountMarkup(rep) {
  if (rep && rep.totalReviews != null) return `${fmtNum(rep.totalReviews)} шт.`;
  return `—<span class="small muted reputation-count-note">${rep && rep.knownReviews != null
    ? `${fmtNum(rep.knownReviews)} шт. по ${rep.reviewCoverage.covered} из 4 площадок`
    : "количество отзывов не заполнено"}</span>`;
}

function reputationReportHtml(rows, mk, scopeLabel, { slide = false } = {}) {
  if (!rows.length) return "";
  const cardClass = slide ? "card slide" : "card";
  const complete = rows.filter(item => item.r.rep && item.r.rep.totalReviews != null);
  const total = complete.length === rows.length ? complete.reduce((sum, item) => sum + item.r.rep.totalReviews, 0) : null;
  const sorted = [...rows].sort((a, b) => (b.r.rep?.totalReviews ?? -1) - (a.r.rep?.totalReviews ?? -1)
    || doctorName(a.id).localeCompare(doctorName(b.id), "ru") || String(a.id).localeCompare(String(b.id)));
  return `<section class="${cardClass} reputation-report" data-analytics-block-key="reputation">
    <h2>Репутация · ${esc(scopeLabel)} <span class="small muted">· ${monthLabel(mk)}</span></h2>
    <div class="kpi"><div class="lbl">Всего отзывов на четырёх площадках</div><div class="val">${total != null ? fmtNum(total) + " шт." : "—"}</div>
      <div class="sub">${total == null ? `Полностью заполнено у ${complete.length} из ${rows.length} сотрудников. Для отсутствующих значений ноль не подставляется.` : "Сумма отзывов сотрудников на дату выбранного месяца"}</div></div>
    <div class="reputation-table-scroll"><table class="data"><tr><th>Сотрудник</th>${REPUTATION_PLATFORMS.map(item => `<th class="num">${esc(item.name)}<br><span class="small muted">рейтинг · отзывы</span></th>`).join("")}<th class="num">Всего отзывов</th><th class="num">Средний рейтинг</th><th class="num">NPS</th><th class="num">Новые отзывы за месяц</th>${DB.settings.showScores ? '<th class="num">Общий балл</th>' : ""}</tr>
      ${sorted.map(item => `<tr><td><b>${esc(doctorName(item.id))}</b></td>${REPUTATION_PLATFORMS.map(platform => {
        const value = item.r.rep?.platforms.find(p => p.key === platform.key);
        return `<td class="num">${value?.rating != null ? fmtNum(value.rating, 1) + " ★" : "—"}<br><span class="small muted">${value?.reviews != null ? fmtNum(value.reviews) + " шт." : "—"}</span></td>`;
      }).join("")}<td class="num">${reputationReviewCountMarkup(item.r.rep)}</td><td class="num">${item.r.rep?.avgRating != null ? fmtNum(item.r.rep.avgRating, 2) + " ★" : "—"}</td><td class="num">${fmtPct(item.r.rep?.nps)}</td><td class="num">${fmtNum(item.r.rep?.reviews)}</td>${DB.settings.showScores ? `<td class="num">${scoreBadge(item.r.scores?.total, item.r.scores?.rankEligible, item.r.scores?.coveragePct)}</td>` : ""}</tr>`).join("")}
    </table></div></section>`;
}

function compactBaseTrend(current, previous, lowerBetter = false) {
  if (current == null || previous == null || isNaN(current) || isNaN(previous)) return "";
  return `<div class="table-kpi-trend" title="К прошлому месяцу">${kbTrendMarkup(current, previous, lowerBetter, "relative")}</div>`;
}

function specializationNazSummary(result) {
  if (!result || !result.cross || !result.cross.naz) return null;
  const bySlice = result.cross.naz;
  if (bySlice[UI.nazSlice]) return bySlice[UI.nazSlice];
  if (bySlice[1]) return bySlice[1];
  if (bySlice[3]) return bySlice[3];
  return Object.values(bySlice).filter(Boolean).sort((a, b) => Number(a.slice || 0) - Number(b.slice || 0))[0] || null;
}

function specializationInterdisciplinaryHtml(rows, mk, specializationName, options = {}) {
  if (!specializationName || specializationName === "all") return "";
  const profile = deptProfile(specializationName);
  const configuredFocuses = profile && profile.crossFocus && Array.isArray(profile.crossFocus.items)
    ? profile.crossFocus.items
    : [];
  const doctorRows = rows.map(row => ({ ...row, nz: specializationNazSummary(row.r) })).filter(row => row.nz);
  const focusOrder = configuredFocuses.map(item => item.name);
  for (const row of doctorRows) {
    for (const name of Object.keys(row.nz.focus && row.nz.focus.items || {})) {
      if (!focusOrder.includes(name)) focusOrder.push(name);
    }
  }
  if (!focusOrder.length && !doctorRows.length) return "";

  const focusTotals = new Map(focusOrder.map(name => [name, { assigned: 0, done: 0, soldQ: 0, resultQ: 0 }]));
  for (const row of doctorRows) {
    for (const [name, values] of Object.entries(row.nz.focus && row.nz.focus.items || {})) {
      if (!focusTotals.has(name)) focusTotals.set(name, { assigned: 0, done: 0, soldQ: 0, resultQ: 0 });
      const total = focusTotals.get(name);
      total.assigned += Number(values.assigned) || 0;
      total.done += Number(values.done) || 0;
      total.soldQ += Number(values.soldQ) || 0;
      total.resultQ += Number(values.resultQ) || 0;
    }
  }
  const overallFocus = [...focusTotals.values()].reduce((total, values) => {
    total.assigned += values.assigned;
    total.done += values.done;
    total.soldQ += values.soldQ;
    total.resultQ += values.resultQ;
    return total;
  }, { assigned: 0, done: 0, soldQ: 0, resultQ: 0 });
  const title = profile && profile.crossFocus && profile.crossFocus.title
    ? profile.crossFocus.title
    : "Фокусы междисциплинарного подхода";
  const cardClass = options.slide ? "card slide" : "card";
  const subtitle = options.subtitle || `${specializationName} · ${monthLabel(mk)}`;
  let html = `<div class="${cardClass} specialization-interdisciplinary" data-analytics-block-key="interdisciplinary">
    <h2>🤝 Междисциплинарный подход · ${esc(subtitle)}</h2>
    <p class="small muted">Фокусы заданы для специализации «${esc(specializationName)}». Ниже — результат по каждому врачу и сводные показатели.</p>`;

  if (focusOrder.length) {
    const maxDoctorFocusAssigned = doctorRows.reduce((maxValue, row) => focusOrder.reduce((rowMax, name) => {
      const values = row.nz.focus && row.nz.focus.items ? row.nz.focus.items[name] : null;
      return Math.max(rowMax, Number(values && values.assigned) || 0);
    }, maxValue), 1);
    html += `<section class="specialization-focuses" aria-label="Фокусы специализации">
      <div class="vhead"><h3>Фокусы специализации <span class="small muted">· ${esc(title)}</span></h3><span class="badge ${overallFocus.resultQ ? "ok" : "mut"}">Результат: ${fmtNum(overallFocus.resultQ)}</span><span class="spacer"></span>${copyBtn("copyTable", "tblSpecializationFocus")}</div>
      <p class="small muted specialization-doctor-focus-legend">В ячейках: <b>назначено / сделано</b>. Сделано — выполнено + продано; для товаров учитывается продажа.</p>
      <div class="heatmap-scroll"><table class="data heatmap-table specialization-doctor-focus-table" id="tblSpecializationFocus" style="--heat-table-min:${330 + focusOrder.length * 150}px"><colgroup><col class="heatmap-specialist-col">${focusOrder.map(() => '<col class="heatmap-focus-col">').join("")}<col class="specialization-doctor-focus-total-col"></colgroup><tr><th>Врач</th>${focusOrder.map(name => `<th class="num heatmap-focus-heading">${esc(name)}<span class="specialization-doctor-focus-heading-note">назначено / сделано</span></th>`).join("")}<th class="num">Итого</th></tr>`;
    for (const row of doctorRows) {
      let doctorAssigned = 0;
      let doctorDone = 0;
      html += `<tr><td><b>${esc(doctorName(row.id))}</b></td>`;
      for (const name of focusOrder) {
        const values = row.nz.focus && row.nz.focus.items && row.nz.focus.items[name]
          ? row.nz.focus.items[name]
          : { assigned: 0, resultQ: 0 };
        const assigned = Number(values.assigned) || 0;
        const done = Number(values.resultQ) || 0;
        doctorAssigned += assigned;
        doctorDone += done;
        const alpha = assigned ? 0.12 + 0.68 * (assigned / maxDoctorFocusAssigned) : 0;
        const metric = assigned || done
          ? `<span class="specialization-doctor-focus-metric"><b>${fmtNum(assigned)}</b><span>/</span><b>${fmtNum(done)}</b></span>`
          : "·";
        html += `<td class="num heatmap-focus-cell"><div class="heat-cell" title="${esc(name)}: назначено ${fmtNum(assigned)}, сделано ${fmtNum(done)}" style="background:rgba(37,99,235,${alpha.toFixed(2)});color:${alpha > 0.5 ? "#fff" : "inherit"}">${metric}</div></td>`;
      }
      html += `<td class="num specialization-doctor-focus-row-total"><b>${fmtNum(doctorAssigned)} / ${fmtNum(doctorDone)}</b></td></tr>`;
    }
    html += `<tr class="specialization-focus-total"><td><b>Итого по специализации</b></td>${focusOrder.map(name => {
      const values = focusTotals.get(name) || { assigned: 0, resultQ: 0 };
      return `<td class="num"><b>${fmtNum(values.assigned)} / ${fmtNum(values.resultQ)}</b></td>`;
    }).join("")}<td class="num"><b>${fmtNum(overallFocus.assigned)} / ${fmtNum(overallFocus.resultQ)}</b></td></tr></table></div>
      ${doctorRows.length ? "" : '<p class="small muted">Фокусы настроены, но выгрузка «Назначения» за выбранный период ещё не загружена.</p>'}
    </section>`;
  } else {
    html += '<div class="notice blue"><b>Фокусы специализации ещё не настроены.</b> Их можно добавить в настройках структуры клиники.</div>';
  }

  if (doctorRows.length) {
    html += `<section class="specialization-doctor-results">
      <div class="vhead"><h3>Итоги по врачам</h3><span class="spacer"></span>${copyBtn("copyTable", "tblSpecializationInterdisciplinary")}</div>
      <div class="specialization-table-scroll"><table class="data specialization-doctor-summary-table" id="tblSpecializationInterdisciplinary"><tr><th>Врач</th><th class="num">Период</th><th class="num">Назначено</th><th class="num">Выполнено + продано</th><th class="num">Конверсия</th><th class="num">По фокусам<span class="specialization-doctor-focus-heading-note">назначено / сделано</span></th><th class="num">Выручка от перенаправлений</th></tr>`;
    for (const row of doctorRows) {
      const conv = row.nz.totals.conv;
      const convClass = conv == null ? "mut" : conv >= 40 ? "ok" : conv >= 20 ? "warn" : "bad";
      const focusAssigned = row.nz.focus ? row.nz.focus.assigned : 0;
      const focusDone = row.nz.focus ? row.nz.focus.resultQ : 0;
      html += `<tr><td class="specialization-doctor-summary-name"><b>${esc(doctorName(row.id))}</b></td><td class="num"><span class="specialization-doctor-summary-period">${fmtNum(row.nz.slice)} мес.</span></td>
        <td class="num"><span class="specialization-doctor-summary-chip assigned">${fmtNum(row.nz.totals.assigned)}</span></td>
        <td class="num"><span class="specialization-doctor-summary-chip completed">${fmtNum(row.nz.totals.resultQ)}</span></td>
        <td class="num"><span class="badge ${convClass} specialization-doctor-summary-conversion">${conv != null ? fmtPct(conv) : "—"}</span></td>
        <td class="num"><span class="specialization-doctor-summary-focus"><b>${fmtNum(focusAssigned)}</b><span>/</span><b>${fmtNum(focusDone)}</b></span></td>
        <td class="num specialization-doctor-summary-revenue">${fmtMoney(row.r.econ.refRevenue)}</td></tr>`;
    }
    html += `</table></div></section>`;
  }
  return html + "</div>";
}

function renderDept() { return renderPreparedReport("dept", renderDeptNow); }
const COSMETOLOGY_DEVICE_PLANS = new Map([
  ["альтера", 200000], ["ультраформер", 100000], ["хармони", 500000],
  ["bbl", 500000], ["кутера", 500000], ["дека", 100000], ["дека/эрайзер", 100000],
]);
function devicePlanKey(name) {
  return name.trim().toLowerCase().replace(/\s*\/\s*/g, "/");
}
function devicePlanProfile(name) {
  // The department and the specialization shown in the report can share a name.
  if (departmentForSpecialization(name) && DB.settings.depts[name]) return DB.settings.depts[name];
  return DB.settings.departmentProfiles[name];
}
function deviceRevenuePlan(profileName, profile, name) {
  const key = devicePlanKey(name);
  const saved = profile?.expertise?.revenuePlans;
  // An explicitly cleared plan must stay off even if the device has a default.
  if (saved && Object.hasOwn(saved, key)) {
    const plan = saved[key];
    return Number.isSafeInteger(plan?.amount) && plan.amount > 0 ? plan : null;
  }
  const amount = profileName === "Косметология" && COSMETOLOGY_DEVICE_PLANS.get(key);
  return amount ? { amount, preliminary: key.startsWith("дека") } : null;
}
function devicePlanLabel(plan) {
  return `Минимальный план ${fmtMoney(plan.amount)} в месяц${plan.preliminary ? " · предварительно" : ""}`;
}
function devicePlanLine(plan) {
  return {
    id: "devicePlanLine",
    beforeDatasetsDraw({ ctx, chartArea, scales }) {
      const y = scales.y.getPixelForValue(plan.amount);
      ctx.save();
      ctx.strokeStyle = "#dc2626";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(chartArea.left, y);
      ctx.lineTo(chartArea.right, y);
      ctx.stroke();
      ctx.fillStyle = "#b91c1c";
      ctx.font = '600 13px "Segoe UI", sans-serif';
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      const label = devicePlanLabel(plan);
      ctx.fillText(label, chartArea.right, 12);
      ctx.fillRect(chartArea.right - ctx.measureText(label).width - 32, 11, 24, 2);
      ctx.restore();
    },
  };
}
function deviceRevenueComparison(charts) {
  if (charts.length < 2) return null;
  return {
    id: "specialization-devices-comparison", title: "Выручка по аппаратам, ₽", comparison: true,
    labels: charts[0].labels, unit: "₽",
    series: charts.map(chart => {
      const { label, values, color } = chart.series[0];
      return { label, values, color };
    }),
  };
}

function specializationTrendHtml(spec) {
  const id = `chart-${spec.id}`;
  const device = spec.id.startsWith("specialization-devices-");
  const heading = `<h3 class="section-title">${esc(spec.title)} ${copyBtn("copyChart", id, "PNG")}</h3>`;
  const label = spec.plan ? `${spec.title}. ${devicePlanLabel(spec.plan)}` : spec.title;
  const canvas = `<div class="chart-box${spec.comparison ? " tall" : ""}"${device ? ` style="--device-chart-min:${Math.max(520, 100 + spec.labels.length * 70)}px"` : ""}><canvas id="${id}" aria-label="${esc(label)}"></canvas></div>`;
  if (!device) return heading + canvas;
  if (spec.comparison) return `<section class="device-history-chart" data-device-comparison>${heading}<div class="device-history-scroll">${canvas}</div></section>`;
  return `<section class="device-history-chart" data-device-history-chart>${heading}<div class="device-history-scroll">${canvas}</div>
    <details ${collapsibleListAttrs(`values-${spec.id}`, false)}><summary class="collapsible-list-summary"><span>Точные значения по месяцам</span><span class="collapse-hint"></span></summary>
    <div class="collapsible-list-body">${globalThis.klinvektReportPresentation.deviceHistoryTableHtml([spec])}</div></details></section>`;
}

function renderSpecializationTrend(spec) {
  const format = spec.unit === "₽" ? fmtMoney : fmtNum;
  const device = spec.id.startsWith("specialization-devices-");
  const individual = device && !spec.comparison;
  const plugins = device ? [] : [trendValueLabels(format, true)];
  if (spec.plan) plugins.push(devicePlanLine(spec.plan));
  chart(`chart-${spec.id}`, {
    type: "line",
    plugins,
    data: { labels: spec.labels, datasets: spec.series.map(series => ({
      label: series.label, data: series.values, pointNotes: series.pointNotes,
      borderColor: series.color, backgroundColor: series.color, pointRadius: 3, borderWidth: 2, spanGaps: false,
    })) },
    options: { maintainAspectRatio: false, interaction: { mode: spec.comparison ? "index" : "nearest", intersect: false },
      layout: { padding: individual ? { top: spec.plan ? 56 : 34, left: 12, right: 36 } : { top: 20, left: 18, right: 28, bottom: 12 } },
      scales: {
        ...(device ? { x: { offset: true, ticks: { autoSkip: false, maxRotation: 0,
          callback: index => spec.labels[index].replace(/^(\S{3})\S* \d{2}(\d{2})$/, "$1 $2") } } } : {}),
        y: { beginAtZero: true, suggestedMax: spec.plan ? spec.plan.amount * 1.05 : undefined, ticks: { precision: spec.unit === "чел." ? 0 : undefined,
          callback: value => spec.unit === "₽" ? fmtMoney(value) : fmtNum(value) } },
      },
      plugins: { legend: individual ? { display: false } : { position: "bottom",
        labels: spec.comparison ? { usePointStyle: true, boxWidth: 9, boxHeight: 9, padding: 18 } : {} },
        datalabels: individual ? {
          display: context => Number.isFinite(context.dataset.data[context.dataIndex]),
          align: "top", offset: 4, color: "#263444",
          backgroundColor: spec.plan ? "rgba(255,255,255,0.9)" : null, borderRadius: 3,
          font: { size: 10, lineHeight: 1.15 }, textAlign: "center",
          formatter: (value, context) => [format(value), context.dataset.pointNotes?.[context.dataIndex]].filter(Boolean),
        } : false,
        tooltip: { callbacks: {
        label: item => [`${item.dataset.label}: ${format(item.raw)}`, item.dataset.pointNotes?.[item.dataIndex]].filter(Boolean).join(" · "),
      } } } },
  });
}

function renderDeptNow() {
  const months = monthKeysSorted();
  const sel = document.getElementById("deptMonth");
  setControlsDisabled(["btnXlsx", "deptMonth", "deptFilter", "subFilter"], !months.length);
  if (!months.length) {
    document.getElementById("deptBody").innerHTML = '<div class="card"><p class="muted">Загрузите данные на вкладке «Данные».</p></div>';
    sel.innerHTML = "";
    document.getElementById("deptFilter").innerHTML = "";
    return;
  }
  if (!UI.deptMonth || !DB.months[UI.deptMonth]) UI.deptMonth = months[months.length - 1];
  sel.innerHTML = months.map(k => `<option value="${k}" ${k === UI.deptMonth ? "selected" : ""}>${monthLabel(k)}</option>`).join("");
  const mk = UI.deptMonth;
  const { rows, allIds } = deptRows(mk);

  const depts = deptListForMonth(mk, allIds);
  const fSel = document.getElementById("deptFilter");
  fSel.innerHTML = `<option value="all">все специализации</option>` + depts.map(d => `<option value="${esc(d)}" ${UI.deptFilter === d ? "selected" : ""}>${esc(d)}</option>`).join("");
  if (UI.deptFilter !== "all" && !depts.includes(UI.deptFilter)) { UI.deptFilter = "all"; fSel.value = "all"; }
  // группы выбранной специализации (задаются в профиле специализации)
  const subSel = document.getElementById("subFilter");
  if (subSel) {
    const subs = UI.deptFilter !== "all" ? (deptProfile(UI.deptFilter).subdivisions || []) : [];
    subSel.innerHTML = `<option value="all">все подразделения</option>` + subs.map(s => `<option value="${esc(s)}" ${UI.subFilter === s ? "selected" : ""}>${esc(s)}</option>`).join("");
    subSel.parentElement.style.display = subs.length ? "" : "none";
    if (UI.subFilter !== "all" && !subs.includes(UI.subFilter)) { UI.subFilter = "all"; subSel.value = "all"; }
  }

  const totalSales = rows.reduce((a, x) => a + (x.r.econ.sales || 0), 0);
  const totalRef = rows.reduce((a, x) => a + (x.r.econ.refRevenue || 0), 0);
  const deptCurrent = aggregateDeptMonth(mk, UI.deptFilter, UI.subFilter);
  const currentPatients = deptCurrent ? deptCurrent.traffic.patients : null;
  const currentKb = deptCurrent && deptCurrent.akb.primary;
  const currentActiveBasePct = currentKb ? currentKb.activeBasePct : null;
  const currentLoadPct = deptCurrent && deptCurrent.loyalty.sched ? deptCurrent.loyalty.sched.pct : null;
  const year = mk.slice(0, 4);
  const ytdDept = monthKeysSorted()
    .filter(k => k.startsWith(year + "-") && k <= mk)
    .map(k => aggregateDeptMonth(k, UI.deptFilter, UI.subFilter))
    .filter(Boolean);
  const meanKnown = values => {
    const xs = values.filter(v => v != null && !isNaN(v));
    return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
  };
  const avgPatientsYtd = meanKnown(ytdDept.map(r => r.traffic.patients));
  const avgActiveBasePctYtd = meanKnown(ytdDept.map(r => r.akb.primary ? r.akb.primary.activeBasePct : null));
  const avgSalesYtd = meanKnown(ytdDept.map(r => r.econ.sales));
  const avgRefYtd = meanKnown(ytdDept.map(r => r.econ.refRevenue));
  const avgLoadPctYtd = meanKnown(ytdDept.map(r => r.loyalty.sched ? r.loyalty.sched.pct : null));

  const scoreScope = UI.deptFilter === "all" ? "Все специализации" : UI.subFilter !== "all" ? `${UI.deptFilter} · ${UI.subFilter}` : UI.deptFilter;
  let html = doctorScoreLeaderboardHtml(rows, mk, scoreScope);
  html += aggregateCoverageHtml(deptCurrent);
  html += `<div class="grid cols-5">
    <div class="kpi"><div class="lbl">Пациенты за месяц</div><div class="val">${fmtNum(currentPatients)} ${deptKpiTrend(currentPatients, avgPatientsYtd, "pct")}</div><div class="sub">среднее за ${year}: ${fmtNum(avgPatientsYtd)}</div></div>
    <div class="kpi"><div class="lbl">Доля активных</div><div class="val">${fmtPct(currentActiveBasePct)} ${deptKpiTrend(currentActiveBasePct, avgActiveBasePctYtd, "pp")}</div><div class="sub">среднее за ${year}: ${fmtPct(avgActiveBasePctYtd)}</div></div>
    <div class="kpi"><div class="lbl">Выручка</div><div class="val" style="font-size:19px">${fmtMoney(totalSales)} ${deptKpiTrend(totalSales, avgSalesYtd, "pct")}</div><div class="sub">среднее за ${year}: ${fmtMoney(avgSalesYtd)}</div></div>
    <div class="kpi"><div class="lbl">Выручка от перенаправлений</div><div class="val" style="font-size:19px">${fmtMoney(totalRef)} ${deptKpiTrend(totalRef, avgRefYtd, "pct")}</div><div class="sub">среднее за ${year}: ${fmtMoney(avgRefYtd)}</div></div>
    <div class="kpi"><div class="lbl">Загрузка отделения</div><div class="val">${fmtPct(currentLoadPct)} ${deptKpiTrend(currentLoadPct, avgLoadPctYtd, "pp")}</div><div class="sub">среднее за ${year}: ${fmtPct(avgLoadPctYtd)}</div></div>
  </div>`;

  // сводная таблица: жирным зелёным — лучший по колонке, красным — худший (при ≥3 значениях)
  const showScCol = DB.settings.showScores;
  const colDefs = [
    { name: "Выручка", get: x => x.r.econ.sales, fmt: fmtMoney },
    { name: "С перенаправл.", get: x => x.r.econ.revenueWithRef, fmt: fmtMoney },
    { name: "Ср. чек пациента", get: x => x.r.econ.avgClient, fmt: fmtMoney },
    { name: "Загрузка расписания", header: "Загрузка<br>расписания", get: x => x.r.loyalty.sched ? x.r.loyalty.sched.pct : null, fmt: fmtPct },
    { name: `Возвращаемость первички (${UI.pvSlice} мес.)`, header: `Возвращаемость<br>первички (${UI.pvSlice} мес.)`, get: x => { const pv = x.r.loyalty.pvSlices[UI.pvSlice]; return pv ? pv.pct : null; }, fmt: fmtPct, note: x => primaryReturnMissingReason(x.r, UI.pvSlice) },
    { name: "Доля выручки от перенаправлений", header: "Доля выручки<br>от перенаправлений", get: x => x.r.cross.crossShare, fmt: fmtPct },
  ];
  for (const cd of colDefs) {
    const vals = rows.map(cd.get).filter(v => v != null && !isNaN(v));
    cd.best = vals.length >= 3 && new Set(vals).size > 1 ? Math.max(...vals) : null;
    cd.worst = vals.length >= 3 && new Set(vals).size > 1 ? Math.min(...vals) : null;
  }
  const hlCell = (cd, x) => {
    const v = cd.get(x);
    let st = "";
    if (v != null && cd.best != null && v === cd.best) st = "font-weight:700;color:var(--good)";
    else if (v != null && cd.worst != null && v === cd.worst) st = "font-weight:700;color:var(--bad)";
    return `<td class="num" style="${st}"${v == null && cd.note ? ` title="${esc(cd.note(x))}"` : ""}>${v != null ? cd.fmt(v) : "—"}</td>`;
  };
  html += `<div class="card"><h2>Сводная по специалистам <span class="spacer"></span>${copyBtn("copyTable", "tblRating")}</h2><table class="data" id="tblRating">
    <tr><th>#</th><th>Специалист</th>${showScCol ? '<th class="num">Балл<br><span class="small muted">из 100</span></th>' : ""}${colDefs.map(cd => `<th class="num">${cd.header || esc(cd.name)}</th>`).join("")}</tr>`;
  rows.forEach((x, i) => {
    html += `<tr style="cursor:pointer" onclick="openDoctor('${x.id}','${mk}')"><td class="muted">${i + 1}</td>
      <td><b>${esc(doctorName(x.id))}</b>${x.r.partial ? ' <span class="badge warn" title="нет: ' + esc(x.r.missing.join(", ")) + '">частично</span>' : ""}</td>
      ${showScCol ? `<td class="num">${scoreBadge(x.r.scores ? x.r.scores.total : null, x.r.scores ? x.r.scores.rankEligible : false, x.r.scores ? x.r.scores.coveragePct : null)}</td>` : ""}
      ${colDefs.map(cd => hlCell(cd, x)).join("")}</tr>`;
  });
  html += '</table><p class="small muted">Клик по строке — профайл специалиста. «частично» — загружены не все отчёты.</p></div>';
  const missingPrimary = rows.filter(x => x.r.loyalty.pvSlices[UI.pvSlice]?.pct == null);
  if (missingPrimary.length) html += `<details class="card primary-return-diagnostics"><summary>Нет значения первички за ${UI.pvSlice} мес. · ${missingPrimary.length} специалистов</summary>
    <p class="small muted">Если отчёт загружен, откройте «Данные → Обслуживание базы и приложения» и нажмите «Переобработать первичку». Значение появится после чтения корректной строки врача за выбранный период.</p>
    ${missingPrimary.map(x => `<div class="small"><b>${esc(doctorName(x.id))}:</b> ${esc(primaryReturnMissingReason(x.r, UI.pvSlice))}</div>`).join("")}</details>`;

  // лидерборды
  const lb = (title, getter, fmt) => {
    const top = rows.map(x => ({ id: x.id, v: getter(x.r) })).filter(x => x.v != null).sort((a, b) => b.v - a.v).slice(0, 5);
    let s = `<div class="card"><h3>${title}</h3>`;
    if (!top.length) return s + '<p class="muted small">нет данных</p></div>';
    s += top.map((x, i) => `<div class="metric-row"><span class="mname">${i + 1}. ${esc(doctorName(x.id))}</span><span class="mval">${fmt(x.v)}</span></div>`).join("");
    return s + "</div>";
  };
  html += '<div class="grid cols-3">';
  html += lb("💳 Максимальный средний чек на пациента", r => r.econ.avgClient, fmtMoney);
  html += lb("🔁 Лучшая возвращаемость первички", r => { const pv = r.loyalty.pvSlices[UI.pvSlice]; return pv ? pv.pct : null; }, fmtPct);
  html += lb("🤝 Наивысшая доля выручки от перенаправлений", r => r.cross.crossShare, fmtPct);
  html += "</div>";

  const deviceProfile = UI.deptFilter === "all" ? null : deptProfile(UI.deptFilter);
  const activity = specializationActivityView(mk, deviceProfile, UI.deptFilter, UI.subFilter);
  const presentation = globalThis.klinvektReportPresentation;
  const deviceActivity = activity.current?.devices;
  const deviceCharts = presentation.splitDeviceHistoryCharts(activity.deviceCharts);
  if (deviceCharts.length) {
    const planProfile = devicePlanProfile(UI.deptFilter);
    for (const spec of deviceCharts) spec.plan = deviceRevenuePlan(UI.deptFilter, planProfile, spec.title);
  }
  const comparison = deviceRevenueComparison(deviceCharts);
  // Тепловая карта аппаратов и услуг по специалистам выбранной специализации.
  if (UI.deptFilter !== "all") {
    const fProfile = deviceProfile;
    const devs = (fProfile.expertise.items || []).map(d => d.name);
    const withVy = rows.filter(x => x.r.product);
    if (devs.length && withVy.length && fProfile.expertise.mode !== "none") {
      let maxQ = 1;
      if (!deviceActivity) for (const x of withVy) for (const dv of devs) maxQ = Math.max(maxQ, x.r.product.expert[dv]?.q ?? 0);
      const { deviceHeatMaxima, deviceHeatCellHtml, deviceHeatLegendHtml } = presentation;
      const maxima = deviceActivity ? new Map(devs.map(name => [
        name, deviceHeatMaxima(withVy.map(x => x.r.product.expert[name] || {})),
      ])) : null;
      const deviceRevenue = deviceActivity ? deviceActivity.items.reduce((sum, item) => sum + item.s, 0) : null;
      const deviceShare = totalSales > 0 && deviceRevenue != null ? deviceRevenue / totalSales * 100 : null;
      const deviceHeading = deviceActivity ? "за месяц, шт. и ₽" : "за месяц, шт.";
      const tableMin = deviceActivity ? 396 + devs.length * 108 : 300 + devs.length * 150;
      html += `<div class="card${deviceActivity ? " device-heatmap" : ""}"${deviceActivity ? " data-specialization-device-month" : ""}><h2>🔥 Тепловая карта: ${esc(fProfile.expertise.title)} <span class="small muted">(${deviceHeading})</span> <span class="spacer"></span>${copyBtn("copyTable", "tblHeat")}</h2>
        ${deviceActivity ? `<p><b>Выручка по всем аппаратам</b> · ${fmtMoney(deviceRevenue)} <span class="small muted">· общая доля ${fmtPct(deviceShare)}</span></p>${deviceHeatLegendHtml("Чем темнее цвет, тем выше показатель в своём столбце.")}` : ""}
        <div class="heatmap-scroll"><table class="data heatmap-table" id="tblHeat" style="--heat-table-min:${tableMin}px"><colgroup><col class="heatmap-specialist-col">${devs.map(() => '<col class="heatmap-focus-col">').join("")}<col class="heatmap-total-col">${deviceActivity ? '<col class="heatmap-share-col">' : ""}</colgroup><tr><th>Специалист</th>` + devs.map(d => `<th class="num heatmap-focus-heading">${esc(d)}</th>`).join("") + `<th class="num">Итого</th>${deviceActivity ? '<th class="num">Доля от выручки</th>' : ""}</tr>`;
      const devTotals = {};
      for (const x of withVy) {
        let rowTotal = 0;
        html += `<tr><td>${esc(doctorName(x.id))}</td>`;
        for (const dv of devs) {
          const q = x.r.product.expert[dv] ? x.r.product.expert[dv].q : 0;
          rowTotal += q;
          devTotals[dv] = (devTotals[dv] || 0) + q;
          const alpha = q ? 0.15 + 0.7 * (q / maxQ) : 0;
          html += `<td class="num heatmap-focus-cell">${deviceActivity
            ? `<div class="heat-cell device-heat-holder">${deviceHeatCellHtml({ q, s: x.r.product.expert[dv]?.s ?? 0 }, maxima.get(dv), "tiles")}</div>`
            : `<div class="heat-cell" style="background:rgba(37,99,235,${alpha.toFixed(2)});color:${alpha > 0.5 ? "#fff" : "inherit"}">${q || "·"}</div>`}</td>`;
        }
        const doctorRevenue = deviceActivity?.byDoctor[x.id]?.reduce((sum, item) => sum + item.s, 0);
        const doctorShare = doctorRevenue != null && x.r.econ.sales > 0 ? doctorRevenue / x.r.econ.sales * 100 : null;
        html += `<td class="num">${deviceActivity ? deviceHeatCellHtml({ q: rowTotal, s: doctorRevenue }) : `<b>${rowTotal}</b>`}</td>${deviceActivity ? `<td class="num"><span class="device-heat-cell">${fmtPct(doctorShare)}</span></td>` : ""}</tr>`;
      }
      const countTotal = Object.values(devTotals).reduce((a, b) => a + b, 0);
      html += '<tr><td><b>Итого по специализации</b></td>' + devs.map(dv => `<td class="num">${deviceActivity ? deviceHeatCellHtml(deviceActivity.items[activity.names.indexOf(dv)]) : `<b>${devTotals[dv] || 0}</b>`}</td>`).join("") +
        `<td class="num">${deviceActivity ? deviceHeatCellHtml({ q: countTotal, s: deviceRevenue }) : `<b>${countTotal}</b>`}</td>${deviceActivity ? `<td class="num"><span class="device-heat-cell">${fmtPct(deviceShare)}</span></td>` : ""}</tr>`;
      html += `</table></div><p class="small muted">${deviceActivity ? SPECIALIZATION_DEVICE_NOTE : "«·» по всем врачам — простаивающая позиция. Набор настраивается в профиле специализации."}</p></div>`;
    }
  } else if (rows.some(x => x.r.product)) {
    html += `<div class="card"><p class="small muted" style="margin:0">🔥 Тепловая карта аппаратов/услуг доступна при выборе конкретной специализации в фильтре сверху — у каждой специализации свой набор отслеживаемых позиций.</p></div>`;
  }

  if (deviceCharts.length) html += `<div class="card"><details ${collapsibleListAttrs("specializationDeviceHistory", false)} data-specialization-device-history>
    <summary class="collapsible-list-summary"><span>${SPECIALIZATION_DEVICE_TITLE}</span><span class="collapse-hint"></span></summary>
    <div class="collapsible-list-body"><div class="toolbar"><span class="small muted">Выручка и количество процедур по месяцам с начала года.</span>
      <span class="spacer"></span><button type="button" class="btn no-print" onclick="openDevicePlanSettings()">Настроить планы</button></div>
    ${comparison ? specializationTrendHtml(comparison) : ""}
    <details ${collapsibleListAttrs("specializationDeviceTotals", false)} data-device-history-summary><summary class="collapsible-list-summary"><span>Точные значения по месяцам · все аппараты</span><span class="collapse-hint"></span></summary>
    <div class="collapsible-list-body">${globalThis.klinvektReportPresentation.deviceHistoryTableHtml(deviceCharts)}</div></details>
    ${deviceCharts.map(specializationTrendHtml).join("")}</div></details></div>`;
  if (activity.current) {
    const primary = activity.current.primary;
    const coverage = specializationPrimaryCoverage(activity.current);
    const counts = rows.map(row => [doctorName(row.id), fmtNum(primary.byDoctor[row.id])]);
    counts.push([UI.deptFilter === "all" ? "Итого по выборке" : "Итого по специализации", fmtNum(primary.total)]);
    html += `<div class="card" data-specialization-primary><h2>Первичные пациенты <span class="small muted">${monthLabel(mk)}</span><span class="spacer"></span>${copyBtn("copyTable", "tblSpecPrimary")}</h2>
      ${coverage ? `<p class="small muted">${esc(coverage)}</p>` : ""}
      ${presentation.specializationPrimarySummaryHtml(counts, primary.sourceCounts, { anchorRepeatCount: primary.anchorRepeatCount })}
      ${activity.primaryChart ? specializationTrendHtml(activity.primaryChart) : '<p class="small muted">Для графика нужны сопоставимые месячные отчёты «Пациенты по врачам».</p>'}
      ${presentation.reportHelpHtml(`<p>${SPECIALIZATION_PRIMARY_NOTE}</p>`)}</div>`;
  }
  if (UI.deptFilter !== "all") {
    html += specializationInterdisciplinaryHtml(rows, mk, UI.deptFilter);
  }

  // Клиентская база: период выбирается вручную, группы с недоступным временным порогом скрываются.
  const kbWin = UI.specializationKbWin;
  const bases = rows.map(x => ({ id: x.id, kb: reportClientBaseSummary(x.id, mk, kbWin) }));
  const baseDefinitions = presentation.clientBaseDefinitionsHtml(clientBaseDefinitionsForDoctors(rows.map(row => row.id)));
  const kbControls = segToggle("specializationKbWin", [6,12,24,36].map(v => ({v, label: v + " мес."})), kbWin, "setSpecializationKbWin");
  const withKb = bases.filter(x => x.kb);
  if (withKb.length) {
    const previousMonth = prevMonthKey(mk, 1);
    const visibleGroups = presentation.clientBaseGroups.filter(group => withKb.some(x => x.kb.groupAvailable[group.key]));
    const averages = presentation.clientBaseAveragesHtml(visibleGroups.map(group => group.label),
      bases.map(({ kb }) => visibleGroups.map(group => clientBaseGroupPct(kb, group.key))));
    html += `<div class="card"><div class="client-base-heading"><h2>Клиентская база</h2>${averages}<div class="client-base-controls">${kbControls} ${copyBtn("copyTable", "tblRisk")}</div></div><table class="data" id="tblRisk"><tr><th>Специалист</th><th class="num">Период</th><th class="num">Общая база</th>${visibleGroups.map(group => `<th class="num">${esc(group.label)}</th>`).join("")}</tr>`;
    for (const x of withKb) {
      const kb = x.kb;
      const previousKb = reportClientBaseSummary(x.id, previousMonth, kb.window);
      html += `<tr><td>${esc(doctorName(x.id))}<br><span class="small muted">${esc(resolvedSpecializationName(x.id) || resolvedDepartmentName(x.id))}</span></td>
        <td class="num">${fmtNum(kb.window)} мес.</td><td class="num"><b>${fmtNum(kb.total)}</b>${compactBaseTrend(kb.total, previousKb ? previousKb.total : null)}</td>
        ${visibleGroups.map(({ key }) => `<td class="num">${presentation.clientBaseShareCellHtml(clientBaseGroupPct(kb, key), kb.groupAvailable[key] ? fmtNum(kb.seg[key]) : "")}</td>`).join("")}</tr>`;
    }
    html += `</table>${baseDefinitions}</div>`;
  } else {
    html += `<div class="card"><h2>Клиентская база ${kbControls}</h2><p class="muted">Нет точной выгрузки за ${fmtNum(kbWin)} мес. для выбранных врачей и месяца. Другой период не подставляется.</p>${baseDefinitions}</div>`;
  }

  // профайлы специалистов — все врачи фильтра, метрики в строках
  if (rows.length >= 1) {
    html += `<div class="card"><h2>👥 Профайлы специалистов <span class="small muted">(все ${rows.length}${UI.deptFilter !== "all" ? " · " + esc(UI.deptFilter) : ""})</span> <span class="spacer"></span>${copyBtn("copyTable", "tblCompare")}</h2>
      <p class="small muted" style="margin-top:0">${UI.deptFilter !== "all" ? "Зелёный — цель специализации выполнена, красный — не выполнена; без цвета — цель не задана." : "Выберите специализацию, чтобы увидеть её цели и раскраску выполнения."} Клик по фамилии — профайл.</p>
      <div id="cmpTable" style="overflow-x:auto"></div></div>`;
  }

  /* ---- динамика специализации: точки роста и риска ---- */
  html += reputationReportHtml(rows, mk, UI.deptFilter === "all" ? "Клиника" : scoreScope);
  const deptDyn = computeDeptDynamics(mk, UI.deptFilter, UI.subFilter);
  const baseHistory = specializationClientBaseHistory(mk, UI.deptFilter, UI.subFilter);
  if (deptDyn && deptDyn.months.length) {
    html += dynamicsHtml(deptDyn, "blkDeptDyn", "Динамика специализации: точки роста и риска",
      `${UI.deptFilter === "all" ? "Все врачи с данными" : "Специализация «" + esc(UI.deptFilter) + "»"} · с января по ${monthLabel(mk)}. Месяцы без данных оставлены пустыми. Последний месяц сравнивается с прошлым и со средним предыдущих месяцев года. Деньги и визиты суммируются, пациенты дедуплицируются, доли и конверсии взвешиваются; средний балл включает только врачей с полнотой данных от 80%.`,
      `dept|${mk}|${UI.deptFilter}|${UI.subFilter}`, "", true, baseHistory);
    html += "</div>";
  }

  document.getElementById("deptBody").innerHTML = html;
  renderCompare(mk, rows);
  if (comparison) renderSpecializationTrend(comparison);
  deviceCharts.forEach(renderSpecializationTrend);
  if (activity.primaryChart) renderSpecializationTrend(activity.primaryChart);
  if (deptDyn) renderDynCharts(deptDyn, "blkDeptDyn", baseHistory);
}

function renderCompare(mk, rows) {
  const box = document.getElementById("cmpTable");
  if (!box) return;
  // rows приходят из renderDept (все врачи текущего фильтра); фолбэк — пересчёт
  if (!rows) rows = deptRows(mk).rows;
  if (!rows.length) { box.innerHTML = '<p class="muted small">Нет специалистов.</p>'; return; }
  const goalProfile = UI.deptFilter !== "all" ? deptProfile(UI.deptFilter) : null;
  const specializationGoals = goalProfile && goalProfile.scoring ? goalProfile.scoring.benchmarks : null;
  const aggregateResult = aggregateDeptMonth(mk, UI.deptFilter, UI.subFilter);
  const aggregateProfile = goalProfile || deptProfile("По умолчанию");
  const aggregateLabel = UI.deptFilter !== "all" ? "Итог специализации" : "Итог выборки";
  const primaryReturnMonths = goalProfile ? (goalProfile.pervichkaM || 3) : UI.pvSlice;
  const expertTitle = goalProfile && goalProfile.expertise ? (goalProfile.expertise.title || "экспертных услуг") : "экспертных услуг";
  const hasCrossFocus = rows.some(row => {
    const focus = profileForDoctor(row.id).crossFocus;
    return Boolean(focus && focus.items && focus.items.length);
  });
  const comparisonKb = (r, doctorId) => doctorId ? reportClientBaseSummary(doctorId, mk, UI.specializationKbWin)
    : selectedClientBaseSummary(r, aggregateProfile, UI.specializationKbWin);
  const exactBaseShare = (r, doctorId, key) => {
    const kb = comparisonKb(r, doctorId);
    return kb && kb[key] != null ? kb[key] : null;
  };
  const baseShareMarkup = (r, doctorId, key) => {
    const kb = comparisonKb(r, doctorId);
    if (!kb) return "—";
    return kb[key] != null ? fmtPct(kb[key]) : "";
  };
  const hasGoal = value => value != null && value !== "" && !isNaN(value) && Number(value) > 0;
  const targetFor = def => def.targetKey && specializationGoals && hasGoal(specializationGoals[def.targetKey])
    ? Number(specializationGoals[def.targetKey])
    : null;
  const targetMarkup = def => {
    const target = targetFor(def);
    if (target == null) return '<span class="muted">—</span>';
    const fmt = def.targetFmt || def.valueFmt || (v => fmtNum(v));
    return `<span class="compare-goal-target">${def.lower ? "≤" : "≥"} ${fmt(target)}</span>`;
  };
  const targetState = (def, value) => {
    const target = targetFor(def);
    if (target == null || value == null || isNaN(value)) return "";
    return def.lower ? (Number(value) <= target ? "goal-good" : "goal-bad") : (Number(value) >= target ? "goal-good" : "goal-bad");
  };
  // Метрики без цели остаются нейтральными. Зелёный/красный означает выполнение цели специализации, а не место среди коллег.
  const rowsDef = [
    { name: "Выручка", fmt: r => fmtMoney(r.econ.sales), num: r => r.econ.sales, targetKey: "revenue", targetFmt: fmtMoney },
    { name: "Выручка с перенаправлениями", fmt: r => fmtMoney(r.econ.revenueWithRef), num: r => r.econ.revenueWithRef },
    { name: "Средний чек на пациента", fmt: r => fmtMoney(r.econ.avgClient), num: r => r.econ.avgClient, targetKey: "avgCheck", targetFmt: fmtMoney },
    { name: "Средний чек посещения", fmt: r => fmtMoney(r.econ.avgVisit), num: r => r.econ.avgVisit },
    { name: "Визиты за месяц", fmt: r => fmtNum(r.traffic.visits), num: r => r.traffic.visits },
    { name: "Пациенты за месяц", fmt: r => fmtNum(r.traffic.patients), num: r => r.traffic.patients },
    { name: "Визитов на пациента", fmt: r => fmtNum(r.traffic.freq, 2), num: r => r.traffic.freq },
    { name: "Загрузка расписания", fmt: r => r.loyalty.sched ? fmtPct(r.loyalty.sched.pct) : "—", num: r => r.loyalty.sched ? r.loyalty.sched.pct : null, targetKey: "schedLoad", targetFmt: fmtPct },
    { name: `Возвращаемость первички (${primaryReturnMonths} мес.)`, fmt: r => { const pv = r.loyalty.pvSlices[primaryReturnMonths]; return pv ? fmtPct(pv.pct) : "—"; }, num: r => { const pv = r.loyalty.pvSlices[primaryReturnMonths]; return pv ? pv.pct : null; }, targetKey: "pervichka", targetFmt: fmtPct },
    { name: "Собственная запись в 1С", fmt: r => r.loyalty.ownRec ? fmtPct(r.loyalty.ownRec.pct) : "—", num: r => r.loyalty.ownRec ? r.loyalty.ownRec.pct : null, targetKey: "ownRecords", targetFmt: fmtPct },
    { name: "Курсовое лечение", fmt: r => r.loyalty.courseIdx != null ? fmtPct(r.loyalty.courseIdx) : "—", num: r => r.loyalty.courseIdx, targetKey: "courseIdx", targetFmt: fmtPct },
    { name: "Экспертных позиций", fmt: r => r.product ? r.product.devicesUsed + " из " + r.product.park : "—", num: r => r.product ? r.product.devicesUsed : null },
    { name: `Доля «${expertTitle}» в выручке`, fmt: r => r.product ? fmtPct(r.product.expertShare) : "—", num: r => r.product ? r.product.expertShare : null, targetKey: "hwShare", targetFmt: fmtPct },
    { name: "Доля выручки от перенаправлений", fmt: r => fmtPct(r.cross.crossShare), num: r => r.cross.crossShare, targetKey: "crossShare", targetFmt: fmtPct },
    { name: "Конверсия назначений", fmt: r => { const nz = r.cross.naz[UI.nazSlice] || r.cross.naz[1] || r.cross.naz[3]; return nz && nz.totals.conv != null ? fmtPct(nz.totals.conv) : "—"; }, num: r => { const nz = r.cross.naz[UI.nazSlice] || r.cross.naz[1] || r.cross.naz[3]; return nz ? nz.totals.conv : null; }, targetKey: "nazConv", targetFmt: fmtPct },
    ...(hasCrossFocus ? [
      { name: "Назначено по фокусам, шт.", fmt: r => { const nz = r.cross.naz[UI.nazSlice] || r.cross.naz[1] || r.cross.naz[3]; return nz && nz.focus ? fmtNum(nz.focus.assigned) : "—"; }, num: r => { const nz = r.cross.naz[UI.nazSlice] || r.cross.naz[1] || r.cross.naz[3]; return nz && nz.focus ? nz.focus.assigned : null; } },
      { name: "Выполнено + продано по фокусам, шт.", fmt: r => { const nz = r.cross.naz[UI.nazSlice] || r.cross.naz[1] || r.cross.naz[3]; return nz && nz.focus ? fmtNum(nz.focus.resultQ) : "—"; }, num: r => { const nz = r.cross.naz[UI.nazSlice] || r.cross.naz[1] || r.cross.naz[3]; return nz && nz.focus ? nz.focus.resultQ : null; } },
    ] : []),
    { name: "Доля активных", fmt: (r, id) => baseShareMarkup(r, id, "activeBasePct"), num: (r, id) => exactBaseShare(r, id, "activeBasePct"), targetKey: "akbShare", targetFmt: fmtPct },
    { name: "Доля «Новые в риске»", fmt: (r, id) => baseShareMarkup(r, id, "riskShare"), num: (r, id) => exactBaseShare(r, id, "riskShare"), targetKey: "riskShare", targetFmt: fmtPct, lower: true },
    { name: "Потерянные · по правилам четырёх групп", fmt: (r, id) => { const kb = comparisonKb(r, id); return kb && kb.groupAvailable.lost ? `${fmtNum(kb.seg.lost)} чел. (${fmtPct(kb.lostPct)})` : ""; }, num: (r, id) => { const kb = comparisonKb(r, id); return kb && kb.groupAvailable.lost ? kb.seg.lost : null; }, lower: true },
    { name: "Потерянные за 3 года", fmt: r => r.akb.churn36 != null ? fmtPct(r.akb.churn36) : "—", num: r => r.akb.churn36, targetKey: "churn", targetFmt: fmtPct, lower: true },
    { name: "Средний рейтинг площадок", fmt: r => r.rep && r.rep.avgRating != null ? fmtNum(r.rep.avgRating, 2) + " ★" : "—", num: r => r.rep ? r.rep.avgRating : null, targetKey: "rating", targetFmt: v => fmtNum(v, 2) + " ★" },
    { name: "NPS", fmt: r => r.rep && r.rep.nps != null ? fmtPct(r.rep.nps) : "—", num: r => r.rep ? r.rep.nps : null, targetKey: "nps", targetFmt: fmtPct },
    { name: "Новые отзывы", fmt: r => r.rep && r.rep.reviews != null ? fmtNum(r.rep.reviews) + " шт." : "—", num: r => r.rep ? r.rep.reviews : null, targetKey: "reviews", targetFmt: v => fmtNum(v) + " шт." },
    { name: "Всего отзывов на 4 площадках", fmt: r => r.rep?.totalReviews != null ? fmtNum(r.rep.totalReviews) + " шт." : "—", num: r => r.rep?.totalReviews ?? null },
  ];
  if (DB.settings.showScores) {
    rowsDef.unshift({
      name: "Общий балл",
      fmt: r => r.scores && r.scores.total != null ? (r.scores.rankEligible ? fmtNum(r.scores.total, 0) : `${fmtNum(r.scores.total, 0)} · предв.`) : "—",
      num: r => r.scores && r.scores.rankEligible ? r.scores.total : null,
    });
  }
  const showSpecializationGoal = Boolean(specializationGoals);
  let t = `<table class="data compare-table" id="tblCompare" style="--compare-doctor-count:${rows.length}"><colgroup><col class="compare-metric-col">${showSpecializationGoal ? '<col class="compare-summary-col">' : ""}<col class="compare-summary-col">${rows.map(() => '<col class="compare-doctor-col">').join("")}</colgroup><tr><th>Метрика</th>${showSpecializationGoal ? '<th class="num compare-goal-head">Цель специализации</th>' : ""}<th class="num compare-total-head">${esc(aggregateLabel)}</th>${rows.map(x => `<th class="num" style="cursor:pointer" onclick="openDoctor('${x.id}','${mk}')" title="${esc(doctorName(x.id))}">${esc(doctorName(x.id).split(" ")[0])}</th>`).join("")}</tr>`;
  for (const d of rowsDef) {
    const aggregateValue = aggregateResult ? d.num(aggregateResult, null) : null;
    const aggregateState = targetState(d, aggregateValue);
    t += `<tr><td class="muted">${esc(d.name)}</td>${showSpecializationGoal ? `<td class="num">${targetMarkup(d)}</td>` : ""}<td class="num compare-goal-cell compare-total-cell ${aggregateState}">${aggregateResult ? d.fmt(aggregateResult, null) : "—"}</td>${rows.map(x => {
      const v = d.num(x.r, x.id);
      const state = targetState(d, v);
      return `<td class="num compare-goal-cell ${state}">${d.fmt(x.r, x.id)}</td>`;
    }).join("")}</tr>`;
  }
  t += `</table>`;
  box.innerHTML = t;
}

async function exportDeptXlsx() {
  const mk = UI.deptMonth;
  if (!mk) return;
  const { rows } = deptRows(mk);
  if (!rows.length) { toast("Нет данных за выбранный месяц", true); return; }
  loadBundledLibrary("lib-xlsx", "XLSX");
  const header = ["Специалист", "Отделение", "Специализация", "Общий балл", "Статус балла", "Полнота балла, %", "Выручка, ₽", "Выручка с перенаправл., ₽", "Выручка от перенаправлений, ₽", "Ср. чек пациента, ₽", "Ср. чек посещения, ₽",
    "Визиты", "Пациенты", "Частота", "Загрузка расписания, %", "Часы график", "Часы записано",
    `Возвращаемость первички (${UI.pvSlice} мес.), %`, "Собственных записей в 1С, шт", "Собственная запись в 1С, %", "Курсовое, %",
    "Настройки клиентской базы", "Период базы, мес.", "Общая клиентская база", "Активные лояльные, чел.", "Активные лояльные, % от общей клиентской базы", "Лояльные спящие, чел.", "Лояльные спящие, % от общей клиентской базы", "Новые в риске, чел.", "Новые в риске, % от общей клиентской базы", "Потерянные, чел.", "Потерянные, % от общей клиентской базы", "Экспертных позиций", "Конверсия назначений, %", "Доля выручки от перенаправлений, %",
    ...REPUTATION_PLATFORMS.flatMap(({ name }) => [`${name}: рейтинг`, `${name}: всего отзывов`]), "Всего отзывов на 4 площадках", "Средний рейтинг площадок", "NPS", "Новые отзывы за месяц"];
  const aoa = [["Сводная по векторам за " + monthLabel(mk)], [], header];
  const num = v => (v == null || isNaN(v)) ? null : Math.round(v * 100) / 100;
  for (const x of rows) {
    const r = x.r, baseProfile = deptParams(x.id), kb = reportClientBaseSummary(x.id, mk, UI.specializationKbWin), pv = r.loyalty.pvSlices[UI.pvSlice], nz = r.cross.naz[UI.nazSlice];
    const groupValue = (group, value) => kb && kb.groupAvailable[group] ? value : null;
    aoa.push([
      doctorName(x.id), resolvedDepartmentName(x.id), resolvedSpecializationName(x.id) || "—",
      r.scores ? num(r.scores.total) : null,
      r.scores ? (r.scores.rankEligible ? "итоговый" : "предварительный") : null,
      r.scores ? num(r.scores.coveragePct) : null,
      num(r.econ.sales), num(r.econ.revenueWithRef), num(r.econ.refRevenue), num(r.econ.avgClient), num(r.econ.avgVisit),
      r.traffic.visits, r.traffic.patients, num(r.traffic.freq),
      r.loyalty.sched ? num(r.loyalty.sched.pct) : null,
      r.loyalty.sched ? minToHours(r.loyalty.sched.normaMin) : null,
      r.loyalty.sched ? minToHours(r.loyalty.sched.busyMin) : null,
      pv ? num(pv.pct) : null,
      r.loyalty.ownRec ? r.loyalty.ownRec.count : null,
      r.loyalty.ownRec ? num(r.loyalty.ownRec.pct) : null,
      num(r.loyalty.courseIdx),
      clientBaseProfileDescription(baseProfile),
      kb ? kb.window : null, kb ? kb.total : null,
      groupValue("active", kb && kb.seg.active), groupValue("active", num(kb && kb.activeBasePct)),
      groupValue("loyalSleep", kb && kb.seg.loyalSleep), groupValue("loyalSleep", num(kb && kb.loyalSleepPct)),
      groupValue("newRisk", kb && kb.seg.newRisk), groupValue("newRisk", num(kb && kb.newRiskPct)),
      groupValue("lost", kb && kb.seg.lost), groupValue("lost", num(kb && kb.lostPct)),
      r.product ? r.product.devicesUsed : null,
      nz && nz.totals.conv != null ? num(nz.totals.conv) : null,
      num(r.cross.crossShare),
      ...REPUTATION_PLATFORMS.flatMap(({ key }) => {
        const item = r.rep?.platforms.find(platform => platform.key === key);
        return [item?.rating ?? null, item?.reviews ?? null];
      }), r.rep?.totalReviews ?? null, num(r.rep?.avgRating), num(r.rep?.nps), r.rep?.reviews ?? null,
    ]);
  }
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws["!cols"] = header.map((h, i) => ({ wch: i === 0 ? 32 : Math.max(11, Math.min(h.length + 2, 24)) }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, monthLabel(mk).replace(" ", "_"));
  if (DESKTOP_API) {
    let batch = null;
    try {
      batch = await DESKTOP_API.beginExport({ month: mk, kind: "excel", requestedFiles: 1 });
      const bytes = XLSX.write(wb, { bookType: "xlsx", type: "array" });
      await DESKTOP_API.writeExportFile({ token: batch.token, fileName: `Сводная_${mk}.xlsx`, bytes: new Uint8Array(bytes) });
      const result = await DESKTOP_API.finishExport({ token: batch.token, failures: [] });
      toast("Сводная таблица сохранена: " + result.outputDir);
    } catch (error) {
      if (batch) await DESKTOP_API.abortExport(batch.token).catch(() => {});
      toast("Не удалось сохранить Excel: " + error.message, true);
    }
    return;
  }
  XLSX.writeFile(wb, `Сводная_${mk}.xlsx`);
  toast("Файл Сводная_" + mk + ".xlsx скачан");
}

function openDoctor(id, mk) {
  UI.docId = id;
  UI.docMonth = mk;
  switchTab("doctor");
}

/* ================= СТРАНИЦА: ВРАЧ ================= */

function setPvSlice(v) { UI.pvSlice = v; renderAll(); }
function setNazSlice(v) { UI.nazSlice = v; return renderAll(); }
function setKbWin(v) {
  UI.kbWin = Number(v);
  renderAll();
}
function setSpecializationKbWin(v) {
  UI.specializationKbWin = Number(v);
  return renderDept();
}
function setReportKbWin(v) {
  UI.repKbWin = Number(v);
  renderReport();
}
function clientRowsForSegment(kb, segment) {
  return (kb && kb.clientRows ? kb.clientRows : [])
    .filter(client => (client.groups || []).includes(segment))
    .sort((a, b) => b.s - a.s);
}

function clientBaseGroupLabel(group) {
  return adminClientBaseGroupLabel(group);
}

function clientBaseGroupPct(kb, group) {
  if (!kb || kb.groupAvailable && !kb.groupAvailable[group]) return null;
  return ({ loyal: kb.loyalPct, active: kb.activeBasePct, newRisk: kb.newRiskPct, loyalSleep: kb.loyalSleepPct, lost: kb.lostPct })[group];
}

function clientBaseGroupDescription(kb, group) {
  if (kb.partition) return adminClientBaseGroupDescription(kb.partition, group, kb.window);
  const t = kb.thresholds;
  return ({
    loyal: `не менее ${fmtNum(t.loyalVisits)} визитов; последний визит был не более ${fmtNum(t.loyalM)} мес. назад`,
    active: `не менее ${fmtNum(t.activeVisits)} визитов за последние ${fmtNum(t.activeM)} мес.`,
    newRisk: `от 1 до ${fmtNum(t.newRiskVisits)} визитов; последний визит был ${t.newRiskWithin ? "не более" : "более"} ${fmtNum(t.newRiskM)} мес. назад`,
    loyalSleep: `не менее ${fmtNum(t.sleepVisits)} визитов; последний визит был более ${fmtNum(t.sleepM)} мес. назад`,
    lost: `от 1 до ${fmtNum(t.lostVisits)} визитов; последний визит был более ${fmtNum(t.lostM)} мес. назад`,
  })[group] || "";
}

function clientBaseDefinitionSection(profile) {
  const holder = { partition: clientBasePartitionSettings(profile), window: null };
  return { title: "Что означают группы?", columns: ["Группа", "Условие"],
    rows: ["active", "loyalSleep", "newRisk", "lost"].map(group => [clientBaseGroupLabel(group), clientBaseGroupDescription(holder, group)]) };
}

function clientBaseDefinitionsForDoctors(ids) {
  const definitions = ids.map(id => clientBaseDefinitionSection(deptParams(id)));
  const first = definitions[0] || clientBaseDefinitionSection();
  return definitions.every(section => JSON.stringify(section.rows) === JSON.stringify(first.rows)) ? first
    : { title: first.title, note: "В этой сводке у специализаций разные пороги. Для каждого врача применяются настройки его специализации." };
}

function adminClientBaseGroupLabel(group) {
  return ({ active: "Активные лояльные", loyalSleep: "Лояльные спящие", newRisk: "Новые в риске", lost: "Потерянные" })[group] || group;
}

function adminClientBaseGroupDescription(t, group, windowMonths = 36) {
  const period = windowMonths == null ? "в выбранной выгрузке" : `за ${fmtNum(windowMonths)} мес.`;
  const few = `от 1 до ${fmtNum(t.loyalVisits - 1)} визитов ${period}`;
  const loyal = `не менее ${fmtNum(t.loyalVisits)} визитов ${period}`;
  return ({
    active: `${loyal}; последний визит не более ${fmtNum(t.activeM)} мес. назад`,
    loyalSleep: `${loyal}; последний визит более ${fmtNum(t.activeM)} мес. назад${t.lostAnyVisits ? `, но не более ${fmtNum(t.lostM)} мес.` : ""}`,
    newRisk: `${few}; последний визит не более ${fmtNum(t.lostM)} мес. назад`,
    lost: `${t.lostAnyVisits ? "любое число визитов" : few}; последний визит более ${fmtNum(t.lostM)} мес. назад`,
  })[group] || "";
}

function adminClientBaseQualityNote(base) {
  if (!base) return "";
  const notes = Object.entries(base.provisional).filter(([, count]) => count > 0)
    .map(([group, count]) => `${adminClientBaseGroupLabel(group)} — ${fmtNum(count)} чел.`);
  return notes.length ? `В исходной «Давности посещений» есть строки без корректного числа визитов или давности: ${notes.join("; ")}. Это качество исходных данных, а не ошибка настроек. Пациенты учтены предварительно; активность и потеря не подтверждены.` : "";
}

function primaryReturnMissingReason(result, windowMonths) {
  const item = result.loyalty.pvSlices[windowMonths];
  if (item?.valid === false) return `Ошибка строки первички: ${item.issue}. Проверьте исходный отчёт и переобработайте файл.`;
  if (item && item.first === 0) return "В отчёте нет первичных пациентов; процент возвращаемости не определён.";
  if (item?.pct != null) return "";
  return result.loyalty.slices.includes(Number(windowMonths))
    ? `Отчёт за ${windowMonths} мес. загружен, но строка этого врача не найдена. Переобработайте первичку и проверьте ФИО.`
    : `Нет отчёта первички за ${windowMonths} мес. в выбранном месяце. Проверьте период исходного файла.`;
}

function adminClientBaseQualityDetailsHtml(series) {
  const issues = new Map();
  series.bases.forEach((base, index) => {
    for (const client of base?.clientRows || []) {
      if (!client.provisional) continue;
      const reasons = [];
      if (!Number.isSafeInteger(client.v) || client.v <= 0) reasons.push("число визитов отсутствует, равно нулю или некорректно");
      if (!Number.isFinite(client.r) || client.r < 0) reasons.push("давность визита отсутствует или некорректна");
      const key = JSON.stringify([client.key, client.v, client.r]);
      if (!issues.has(key)) issues.set(key, { client, reasons, months: [] });
      issues.get(key).months.push(monthLabel(series.months[index]));
    }
  });
  if (!issues.size) return "";
  const rows = [...issues.values()];
  return `<details class="no-print client-base-quality-details"><summary>Проверить исходные строки · ${rows.length}</summary>
    <p class="small muted">Проверьте этих пациентов в отчёте 1С «Давность посещений» за 36 месяцев. После исправления загрузите файл повторно. Изменение порогов групп не восстановит отсутствующие данные.</p>
    <div style="overflow-x:auto"><table class="data"><tr><th>Пациент</th><th>Месяцы отчётов</th><th class="num">Визитов</th><th class="num">Дней с визита</th><th>Причина</th></tr>
      ${rows.slice(0, 250).map(({ client, months, reasons }) => `<tr><td>${esc(client.name)}</td><td>${months.map(esc).join(", ")}</td><td class="num">${fmtNum(client.v)}</td><td class="num">${fmtNum(client.r)}</td><td>${esc(reasons.join("; "))}</td></tr>`).join("")}
    </table></div>${rows.length > 250 ? '<p class="small muted">Показаны первые 250 строк; полный список доступен в исходных выгрузках.</p>' : ""}</details>`;
}

function clientBaseProfileDescription(profile, groups = ["active", "loyalSleep", "newRisk", "lost"]) {
  const holder = { partition: clientBasePartitionSettings(profile), window: null };
  return groups.map(group => `${clientBaseGroupLabel(group)} — ${clientBaseGroupDescription(holder, group)}`).join("; ");
}

function clientBaseProfileDescriptionMarkup(profile, groups = ["active", "loyalSleep", "newRisk", "lost"]) {
  const holder = { partition: clientBasePartitionSettings(profile), window: null };
  return `<ul class="client-base-description-list">${groups.map(group => `<li><b>${esc(clientBaseGroupLabel(group))}:</b> ${esc(clientBaseGroupDescription(holder, group))}</li>`).join("")}</ul>`;
}

function selectedClientBaseForReport(result, docId) {
  return reportClientBaseSummary(docId, UI.repMonth, UI.repKbWin);
}

function clientBaseCountPctMarkup(kb, group) {
  if (!kb || !kb.groupAvailable[group]) return "";
  return `${fmtNum(kb.seg[group])} (${fmtPct(clientBaseGroupPct(kb, group))})`;
}

function clientSegmentRowsMarkup(clients) {
  if (!clients.length) return '<tr><td colspan="5" class="muted small">В этом сегменте пациентов нет.</td></tr>';
  return clients.slice(0, 250).map(c => `<tr><td><b>${esc(c.name)}</b>${c.patientId ? `<br><span class="small muted">ID: ${esc(c.patientId)}</span>` : ""}</td><td>${(c.groups || []).map(group => `<span class="badge ${group === "active" || group === "loyal" ? "ok" : group === "lost" ? "bad" : "warn"}">${esc(c.partitioned ? adminClientBaseGroupLabel(group) : clientBaseGroupLabel(group))}</span>`).join(" ") || '<span class="muted">—</span>'}${c.provisional ? '<div class="small muted">Предварительно: проверить число визитов и давность</div>' : ""}</td><td class="num">${fmtNum(c.v)}</td><td class="num">${c.r != null ? fmtNum(c.r) : "—"}</td><td class="num">${fmtMoney(c.s)}</td></tr>`).join("");
}

function clientSegmentLimitMarkup(clients) {
  return clients.length > 250 ? `Показаны первые 250 из ${fmtNum(clients.length)} пациентов.` : "";
}

function viewerPatientRowsHtml(kb) {
  const partitioned = Boolean(kb.partition);
  const groups = ["active", "loyalSleep", "newRisk", "lost"];
  const groupLabel = group => partitioned ? adminClientBaseGroupLabel(group) : clientBaseGroupLabel(group);
  const rows = [...(kb.clientRows || [])].sort((a, b) =>
    Number(b.s || 0) - Number(a.s || 0)
    || String(a.name || "").localeCompare(String(b.name || ""), "ru", { sensitivity: "base" }));
  const workGroups = new Set(["newRisk", "loyalSleep", "lost"]);
  const workCount = rows.filter(patient => (patient.groups || []).some(group => workGroups.has(group))).length;
  const ungroupedCount = rows.filter(patient => !(patient.groups || []).length).length;
  const options = [
    `<option value="all">Все пациенты · ${fmtNum(rows.length)}</option>`,
    `<option value="work">Для работы · ${fmtNum(workCount)}</option>`,
    ...groups.filter(group => kb.groupAvailable && kb.groupAvailable[group]).map(group =>
      `<option value="${group}">${esc(groupLabel(group))} · ${fmtNum(rows.filter(patient => (patient.groups || []).includes(group)).length)}</option>`),
    `<option value="ungrouped">Без сегмента · ${fmtNum(ungroupedCount)}</option>`,
  ];
  const body = rows.length ? rows.map(patient => {
    const patientGroups = (patient.groups || []).filter(group => groups.includes(group));
    const badges = patientGroups.length
      ? patientGroups.map(group => `<span class="badge ${group === "active" || group === "loyal" ? "ok" : group === "lost" ? "bad" : "warn"}">${esc(groupLabel(group))}</span>`).join(" ")
      : '<span class="muted">Без сегмента</span>';
    const searchText = `${patient.name || ""} ${patient.patientId || ""}`.trim();
    return `<tr data-viewer-patient-row data-patient-search="${esc(searchText)}" data-patient-groups="${esc(patientGroups.join(" "))}">
      <td><b>${esc(patient.name || "Пациент")}</b></td>
      <td>${patient.patientId ? esc(patient.patientId) : '<span class="muted">—</span>'}</td>
      <td>${badges}</td>
      <td class="num">${fmtNum(patient.v)}</td>
      <td class="num">${patient.r != null ? fmtNum(patient.r) : "—"}</td>
      <td class="num">${fmtMoney(patient.s)}</td>
    </tr>`;
  }).join("") : '<tr><td colspan="6" class="muted">В выбранной выгрузке пациентов нет.</td></tr>';

  return `<details class="collapsible-list viewer-patient-register-card" data-viewer-patient-register>
    <summary class="collapsible-list-summary"><span>ПАЦИЕНТСКАЯ БАЗА · ${fmtNum(kb.window)} МЕС. <span class="badge mut">${fmtNum(rows.length)} чел.</span></span><span class="collapse-hint"></span></summary>
    <div class="collapsible-list-body">
    <div class="notice blue viewer-patient-privacy"><b>Персональные данные.</b> Раздел находится внутри PIN-зашифрованной части публикации. Храните HTML только в защищённой папке.</div>
    <div class="viewer-patient-controls no-print">
      <label class="fld"><span>Поиск по ФИО или ID</span><input type="search" data-viewer-patient-search placeholder="Начните вводить ФИО или ID" autocomplete="off"></label>
      <label class="fld"><span>Сегмент</span><select data-viewer-patient-segment>${options.join("")}</select></label>
    </div>
    <p class="small muted viewer-patient-status" data-viewer-patient-status>Показано: ${fmtNum(rows.length)} из ${fmtNum(rows.length)}</p>
    <div class="viewer-patient-table-wrap"><table class="data viewer-patient-table"><thead><tr><th>Пациент</th><th>ID</th><th>Сегменты</th><th class="num">Визитов</th><th class="num">Дней с визита</th><th class="num">Историческая выручка</th></tr></thead><tbody>${body}</tbody></table></div>
    </div>
  </details>`;
}

function viewerClientBaseHtml(target, periodKey) {
  if (!target || target.tab !== "doctor" || !target.doctorId) return "";
  const doctorId = String(target.doctorId);
  const kb = reportClientBaseSummary(doctorId, periodKey, UI.kbWin);
  if (!kb) return "";
  return `<div class="viewer-client-base-register" data-viewer-client-base data-client-base-methodology="report-partition-v1">
    ${viewerPatientRowsHtml(kb)}
  </div>`;
}

function setClientSegment(v) {
  const segment = String(v);
  const allowed = ["active", "loyalSleep", "newRisk", "lost"];
  if (!allowed.includes(segment)) return;
  UI.clientSegment = segment;

  const block = document.getElementById("clientSegmentPatients");
  const rowsBody = document.getElementById("clientSegmentRows");
  if (!block || !rowsBody || !UI.docId || !UI.docMonth) {
    renderDoctor();
    return;
  }

  const kb = reportClientBaseSummary(UI.docId, UI.docMonth, UI.kbWin);
  if (!kb) {
    renderDoctor();
    return;
  }

  const clients = clientRowsForSegment(kb, segment);
  block.querySelectorAll("#clientSegmentSeg button").forEach(button => {
    const active = button.dataset.segmentValue === segment;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", active ? "true" : "false");
  });
  rowsBody.innerHTML = clientSegmentRowsMarkup(clients);
  const count = document.getElementById("clientSegmentPatientCount");
  if (count) count.textContent = fmtNum(clients.length);
  const limit = document.getElementById("clientSegmentLimitNote");
  if (limit) {
    limit.textContent = clientSegmentLimitMarkup(clients);
    limit.hidden = clients.length <= 250;
  }
}
function openClientSegment(v) {
  UI.openLists.clientSegmentPatients = true;
  const block = document.getElementById("clientSegmentPatients");
  if (block) block.open = true;
  setClientSegment(v);
  requestAnimationFrame(() => {
    const currentBlock = document.getElementById("clientSegmentPatients");
    if (currentBlock) currentBlock.scrollIntoView({ behavior: "smooth", block: "start" });
  });
}
function toggleLabels() { UI.showLabels = !UI.showLabels; renderAll(); }

function scoreBadge(score, eligible = true, coverage = null) {
  if (score == null) return '<span class="badge mut">н/д</span>';
  if (!eligible) return `<span class="badge warn" title="Предварительный балл: полнота данных ${fmtPct(coverage)}. В рейтинг попадёт при полноте от 80%.">${fmtNum(score, 0)} · предв.</span>`;
  const cls = score >= 70 ? "ok" : score >= 40 ? "warn" : "bad";
  return `<span class="badge ${cls}">${fmtNum(score, 0)}</span>`;
}
/* бейдж балла вектора в заголовке блока (веса — из профиля отделения врача) */
function vecBadge(vk, r, profile, scoreOverride) {
  if (!DB.settings.showScores || !r.scores) return "";
  const sc = (profile && profile.scoring) || defaultScoring();
  const s = scoreOverride !== undefined ? scoreOverride : r.scores.vec[vk];
  const en = sc.enabled[vk];
  if (s == null) return '<span class="badge mut" title="нет данных для расчёта балла">балл: н/д</span>';
  const cls = s >= 70 ? "ok" : s >= 40 ? "warn" : "bad";
  return `<span class="badge ${cls}" title="${en ? "вес в общем балле: " + (sc.weights[vk] || 0) + "%" : "вектор выключен — в общий балл не входит"}">${fmtNum(s, 0)} / 100${en ? "" : " · выкл"}</span>`;
}

/* Цвет отслеживаемой метрики: цель выполнена / близко к цели / ниже цели.
   Если цель не задана, значение остаётся нейтральным (чёрным). */
function trackedMetricState(value, target) {
  if (value == null || isNaN(value) || target == null || target === "" || isNaN(target) || Number(target) <= 0) return "goal-plain";
  if (Number(value) >= Number(target)) return "goal-good";
  if (Number(value) >= Number(target) * 0.8) return "goal-warn";
  return "goal-bad";
}

/* цвет аппарата — фиксированный по позиции в парке (одинаков на всех диаграммах) */
const DEVICE_COLORS = ["#2563eb", "#7c3aed", "#0891b2", "#d97706", "#db2777", "#65a30d", "#0d9488", "#9333ea", "#dc2626", "#64748b", "#16a34a"];
function deviceColor(profile, name) {
  const items = (profile && profile.expertise && profile.expertise.items) || [];
  const i = items.findIndex(d => d.name === name);
  return DEVICE_COLORS[(i >= 0 ? i : items.length) % DEVICE_COLORS.length];
}
function crossFocusColor(profile, name) {
  const items = (profile && profile.crossFocus && profile.crossFocus.items) || [];
  const i = items.findIndex(item => item.name === name);
  return DEVICE_COLORS[(i >= 0 ? i : items.length) % DEVICE_COLORS.length];
}

/* Зеркальная выручка: очищает центральный зазор и подписывает итоги снаружи полос. */
const mirrorRevenuePlugin = {
  id: "mirrorRevenue",
  beforeDatasetsDraw(c, _args, options) {
    const x = c.scales.x;
    const gap = Number(options && options.gap) || 0;
    if (!x || gap <= 0) return;
    const left = x.getPixelForValue(-gap);
    const right = x.getPixelForValue(gap);
    const { ctx, chartArea } = c;
    ctx.save();
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(Math.min(left, right), chartArea.top, Math.abs(right - left), chartArea.bottom - chartArea.top);
    ctx.strokeStyle = "#d8dee9";
    ctx.lineWidth = 1;
    [left, right].forEach(px => {
      ctx.beginPath();
      ctx.moveTo(px, chartArea.top);
      ctx.lineTo(px, chartArea.bottom);
      ctx.stroke();
    });
    ctx.restore();
  },
  afterDatasetsDraw(c, _args, options) {
    const x = c.scales.x;
    const y = c.scales.y;
    const ownTotals = (options && options.ownTotals) || [];
    const refTotals = (options && options.refTotals) || [];
    const gap = Number(options && options.gap) || 0;
    if (!x || !y) return;
    const { ctx } = c;
    ctx.save();
    ctx.font = "700 12px 'Segoe UI', system-ui, sans-serif";
    ctx.textBaseline = "middle";
    for (let i = 0; i < c.data.labels.length; i++) {
      const yPx = y.getPixelForValue(i);
      const own = Number(ownTotals[i]) || 0;
      const ref = Number(refTotals[i]) || 0;
      if (own > 0) {
        ctx.textAlign = "right";
        ctx.fillStyle = "#1c2333";
        ctx.fillText(fmtMoney(own), x.getPixelForValue(-gap - own) - 7, yPx);
      }
      if (ref > 0) {
        ctx.textAlign = "left";
        ctx.fillStyle = "#334155";
        ctx.fillText(fmtMoney(ref), x.getPixelForValue(gap + ref) + 7, yPx);
      }
    }
    ctx.restore();
  },
  afterDraw(c, _args, options) {
    const x = c.scales.x;
    const gap = Number(options && options.gap) || 0;
    if (!x || gap <= 0) return;
    const { ctx, chartArea } = c;
    ctx.save();
    ctx.font = "600 12px 'Segoe UI', system-ui, sans-serif";
    ctx.textBaseline = "bottom";
    ctx.fillStyle = "#475569";
    ctx.textAlign = "center";
    ctx.fillText("Собственная выручка ←", (chartArea.left + x.getPixelForValue(-gap)) / 2, chartArea.top - 7);
    ctx.fillText("→ Выручка от перенаправлений", (x.getPixelForValue(gap) + chartArea.right) / 2, chartArea.top - 7);
    ctx.restore();
  },
};

/* экспорт целого блока (карточки) картинкой — вставляется в Word/PowerPoint/почту */
async function copyBlock(id) {
  const el = document.getElementById(id);
  if (!el) return;
  toast("Готовлю картинку блока…");
  el.classList.add("exporting");
  try {
    loadBundledLibrary("lib-html2canvas", "html2canvas");
    // windowWidth: рендерим блок в десктопной ширине, даже если окно узкое
    const canvas = await html2canvas(el, { backgroundColor: "#ffffff", scale: 2, logging: false, windowWidth: Math.max(1200, document.documentElement.clientWidth) });
    el.classList.remove("exporting");
    canvas.toBlob(async blob => {
      try {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
        toast("Блок скопирован картинкой — вставьте (Ctrl+V) в Word, PowerPoint или письмо");
      } catch (e) {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = id + ".png";
        a.click();
        toast("Буфер недоступен — блок скачан файлом PNG");
      }
    });
  } catch (e) {
    el.classList.remove("exporting");
    toast("Не удалось отрисовать блок: " + e.message, true);
  }
}
function blockBtn(id) {
  return `<button class="btn mini no-print" onclick="copyBlock('${id}')" title="Скопировать весь блок одной картинкой — для вставки в Word/PowerPoint">🖼 блок</button>`;
}

/* PDF из последовательных блоков полного дашборда. Короткие блоки упаковываются
   на одну страницу. Высокие блоки режутся в светлых горизонтальных зазорах и
   сохраняют полную ширину — текст не превращается в узкую полосу. */
function readableCanvasSliceEnd(canvas, startY, idealEnd) {
  if (idealEnd >= canvas.height) return canvas.height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return idealEnd;
  const minimumEnd = Math.max(startY + 40, idealEnd - Math.floor((idealEnd - startY) * 0.32));
  const sampleStep = Math.max(2, Math.floor(canvas.width / 360));
  for (let y = idealEnd; y >= minimumEnd; y -= 2) {
    const pixels = context.getImageData(0, y, canvas.width, 1).data;
    let light = 0;
    let samples = 0;
    for (let x = 0; x < canvas.width; x += sampleStep) {
      const offset = x * 4;
      if (pixels[offset + 3] < 16 || (pixels[offset] > 247 && pixels[offset + 1] > 247 && pixels[offset + 2] > 247)) light++;
      samples++;
    }
    if (samples && light / samples >= 0.985) return y;
  }
  return idealEnd;
}

async function buildPdfFromSlides(slides, onProgress) {
  if (!slides.length) throw new Error("в отчёте нет блоков");
  loadBundledLibrary("lib-html2canvas", "html2canvas");
  loadBundledLibrary("lib-jspdf", "jspdf");
  const pdf = new window.jspdf.jsPDF({ orientation: "landscape", unit: "mm", format: "a4", compress: true });
  const pageW = pdf.internal.pageSize.getWidth();
  const pageH = pdf.internal.pageSize.getHeight();
  const margin = 8;
  const gap = 4;
  const imgW = pageW - margin * 2;
  const maxImgH = pageH - margin * 2;
  let pageStarted = false;
  let cursorY = margin;
  const startPage = () => {
    if (pageStarted) pdf.addPage();
    pageStarted = true;
    cursorY = margin;
    pdf.setFillColor(255, 255, 255);
    pdf.rect(0, 0, pageW, pageH, "F");
  };
  for (let i = 0; i < slides.length; i++) {
    const el = slides[i];
    el.classList.add("exporting");
    let canvas;
    try {
      canvas = await html2canvas(el, { backgroundColor: "#ffffff", scale: 1.5, logging: false, windowWidth: 1200 });
    } finally {
      el.classList.remove("exporting");
    }
    if (onProgress) onProgress(i + 1, slides.length);
    const scaledHeight = canvas.height * imgW / canvas.width;
    if (scaledHeight <= maxImgH) {
      if (!pageStarted || cursorY + scaledHeight > pageH - margin) startPage();
      pdf.addImage(canvas.toDataURL("image/jpeg", 0.94), "JPEG", margin, cursorY, imgW, scaledHeight);
      cursorY += scaledHeight + gap;
      canvas.width = canvas.height = 0;
      continue;
    }
    const slicePx = Math.floor(maxImgH * canvas.width / imgW);
    for (let y = 0; y < canvas.height;) {
      const idealEnd = Math.min(canvas.height, y + slicePx);
      const sliceEnd = readableCanvasSliceEnd(canvas, y, idealEnd);
      const hPx = sliceEnd - y;
      if (hPx < 20) break;
      const part = document.createElement("canvas");
      part.width = canvas.width;
      part.height = hPx;
      part.getContext("2d").drawImage(canvas, 0, y, canvas.width, hPx, 0, 0, canvas.width, hPx);
      startPage();
      pdf.addImage(part.toDataURL("image/jpeg", 0.92), "JPEG", margin, margin, imgW, hPx * imgW / canvas.width);
      cursorY = margin + hPx * imgW / canvas.width + gap;
      part.width = part.height = 0;
      y = sliceEnd;
    }
    canvas.width = canvas.height = 0;
  }
  if (!pageStarted) throw new Error("не удалось отрисовать страницы отчёта");
  return pdf;
}

const REPORT_MODEL_FORMAT = "klinvekt-report-model";
const REPORT_MODEL_VERSION = 1;

function freezeReportModel(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  Object.values(value).forEach(freezeReportModel);
  return Object.freeze(value);
}

async function reportModelSha256(value) {
  if (!window.crypto || !window.crypto.subtle) throw new Error("Браузер не поддерживает фиксацию ревизии отчёта");
  const bytes = new TextEncoder().encode(typeof value === "string" ? value : JSON.stringify(value));
  const digest = await window.crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

async function createImmutableReportModel(periods, legacyPages) {
  const normalizedPeriods = [...new Set((periods || []).map(String))].sort();
  const pages = new Map();
  const bindings = [];
  const bindingKeys = new Set();
  for (const legacyPage of legacyPages || []) {
    const content = {
      periodKey: String(legacyPage.periodKey || ""),
      pageType: String(legacyPage.pageType || ""),
      scopeId: String(legacyPage.scopeId || "").slice(0, 240),
      title: String(legacyPage.title || "Отчёт").slice(0, 300),
      html: viewerHtmlSanitizer.sanitizeReportHtml(legacyPage.html),
    };
    const pageId = await reportModelSha256(content);
    if (!pages.has(pageId)) pages.set(pageId, { pageId, ...content });
    const doctorId = String(legacyPage.doctorId || "");
    const bindingKey = `${doctorId}\u0000${content.periodKey}\u0000${content.pageType}`;
    const previous = bindings.find(binding => `${binding.doctorId}\u0000${binding.periodKey}\u0000${binding.pageType}` === bindingKey);
    if (previous && previous.pageId !== pageId) throw new Error("Для одной страницы врача сформированы разные версии");
    if (!bindingKeys.has(bindingKey)) {
      bindingKeys.add(bindingKey);
      bindings.push({ doctorId, periodKey: content.periodKey, pageType: content.pageType, pageId });
    }
  }
  const model = {
    format: REPORT_MODEL_FORMAT,
    formatVersion: REPORT_MODEL_VERSION,
    revision: "",
    periods: normalizedPeriods,
    pages: [...pages.values()].sort((a, b) => a.pageId.localeCompare(b.pageId)),
    bindings: bindings.sort((a, b) => `${a.doctorId}\u0000${a.periodKey}\u0000${a.pageType}`.localeCompare(`${b.doctorId}\u0000${b.periodKey}\u0000${b.pageType}`)),
  };
  model.revision = await reportModelSha256({
    format: model.format,
    formatVersion: model.formatVersion,
    periods: model.periods,
    pages: model.pages,
    bindings: model.bindings,
  });
  return freezeReportModel(model);
}

function reportModelJsonAdapter(model) {
  return JSON.parse(JSON.stringify(model));
}

function reportModelHtmlAdapter(model, pageId) {
  const page = model.pages.find(item => item.pageId === pageId);
  if (!page) throw new Error("Страница отсутствует в зафиксированной модели отчёта");
  return page.html;
}

function reportModelPdfAdapter(model, pageId, target, monthKey) {
  return printablePdfDocument(reportModelHtmlAdapter(model, pageId), target, monthKey);
}

function printablePdfDocument(reportHtml, target, monthKey) {
  const styles = [...document.querySelectorAll("style")].map(style => style.textContent || "").join("\n");
  const title = `${target.kind}: ${target.name} — ${monthLabel(monthKey)}`;
  return `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:">
  <title>${esc(title)}</title>
  <style>${styles}
    @page { size: A4 landscape; margin: 8mm; }
    html, body { margin: 0 !important; padding: 0 !important; background: #fff !important; }
    body { min-width: 0 !important; color: var(--ink); -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .pdf-print-document { width: auto; max-width: none; margin: 0; padding: 0; background: #fff; }
    .pdf-print-document > .pdf-export-title { break-after: avoid-page; page-break-after: avoid; }
    .pdf-print-document > .pdf-export-section { break-inside: auto; page-break-inside: auto; margin-bottom: 4mm; }
    .pdf-print-document h1, .pdf-print-document h2, .pdf-print-document h3,
    .pdf-print-document .doctor-semantic-summary { break-after: avoid-page; page-break-after: avoid; }
    .pdf-print-document .card { padding: 12px 14px !important; margin-bottom: 10px !important; border: 1px solid var(--line) !important; border-radius: 10px; overflow: visible !important; box-shadow: none !important; }
    .pdf-print-document .pdf-chart-image { display: block; max-width: 100%; width: auto; height: auto !important; max-height: 155mm; margin-inline: auto; object-fit: contain; }
    .pdf-print-document table, .pdf-print-document .grid { break-inside: auto; page-break-inside: auto; }
    .pdf-print-document .chart-box, .pdf-print-document tr,
    .pdf-print-document .kpi, .pdf-print-document .doctor-score-leader,
    .pdf-print-document .dynamic-report-outcome, .pdf-print-document .analytic-comment-rail {
      break-inside: avoid-page; page-break-inside: avoid;
    }
    .pdf-print-document .no-print, .pdf-print-document .seg,
    .pdf-print-document input[type="checkbox"], .pdf-print-document button { display: none !important; }
  </style>
</head>
<body><main class="pdf-print-document">${reportHtml}</main></body>
</html>`;
}

function safePdfNamePart(value) {
  const clean = String(value || "")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/g, "")
    .slice(0, 140);
  return clean || "Без названия";
}

function uniquePdfFileName(base, usedNames, relativePath = []) {
  let name = safePdfNamePart(base) + ".pdf";
  let n = 2;
  const key = value => [...relativePath, value].join("/").toLocaleLowerCase("ru-RU");
  while (usedNames.has(key(name))) {
    name = `${safePdfNamePart(base)} (${n++}).pdf`;
  }
  usedNames.add(key(name));
  return name;
}

async function writePdfToDirectory(directory, relativePath, fileName, pdf) {
  let targetDirectory = directory;
  for (const segment of relativePath) {
    targetDirectory = await targetDirectory.getDirectoryHandle(safePdfNamePart(segment), { create: true });
  }
  const file = await targetDirectory.getFileHandle(fileName, { create: true });
  const writable = await file.createWritable();
  try {
    await writable.write(pdf.output("blob"));
    await writable.close();
  } catch (e) {
    try { await writable.abort(); } catch (_) { /* поток уже мог закрыться */ }
    throw e;
  }
}

function pdfReportTargets(monthKey) {
  const core = coreDoctorsInMonth(monthKey);
  const doctors = core.length ? core : doctorsInMonth(monthKey);
  const tree = new Map();
  for (const doctorId of doctors) {
    const departmentName = resolvedDepartmentName(doctorId) || "Не распределено";
    const specializationName = resolvedSpecializationName(doctorId);
    const specializationLabel = specializationName || "Без специализации";
    if (!tree.has(departmentName)) tree.set(departmentName, new Map());
    const specializations = tree.get(departmentName);
    if (!specializations.has(specializationLabel)) specializations.set(specializationLabel, { specializationName, doctors: [] });
    specializations.get(specializationLabel).doctors.push(doctorId);
  }

  const targets = [];
  for (const departmentName of [...tree.keys()].sort((a, b) => a.localeCompare(b, "ru"))) {
    const departmentPath = ["Отделения", departmentName];
    if (departmentGroups()[departmentName]) {
      targets.push({
        kind: "Отделение", name: departmentName, tab: "department",
        departmentName, relativePath: departmentPath,
        fileBase: `Отчёт по отделению — ${departmentName} — ${monthKey}`,
      });
    }
    const specializations = tree.get(departmentName);
    for (const specializationLabel of [...specializations.keys()].sort((a, b) => a.localeCompare(b, "ru"))) {
      const group = specializations.get(specializationLabel);
      const specializationPath = [...departmentPath, "Специализации", specializationLabel];
      targets.push({
        kind: "Специализация", name: specializationLabel, tab: "dept",
        departmentName, specializationName: group.specializationName,
        deptFilter: group.specializationName || departmentName,
        relativePath: specializationPath,
        fileBase: `Отчёт по специализации — ${specializationLabel} — ${monthKey}`,
      });
      for (const doctorId of group.doctors.sort((a, b) => doctorName(a).localeCompare(doctorName(b), "ru"))) {
        targets.push({
          kind: "Врач", name: doctorName(doctorId), tab: "doctor", doctorId,
          departmentName, specializationName: group.specializationName,
          relativePath: [...specializationPath, "Врачи"],
          fileBase: `${doctorName(doctorId)} — ${monthKey}`,
        });
      }
    }
  }
  return targets;
}

function pdfTargetSource(target, monthKey) {
  UI.reportEager = true;
  try {
    const source = pdfTargetSourceNow(target, monthKey);
    source.dataset.reportExport = "true";
    return source;
  }
  finally { UI.reportEager = false; }
}

function pdfTargetSourceNow(target, monthKey) {
  if (target.tab === "department") {
    UI.departmentMonth = monthKey;
    UI.departmentFilter = target.departmentName;
    switchTab("department");
    return document.getElementById("departmentBody");
  }
  if (target.tab === "dept") {
    UI.deptMonth = monthKey;
    UI.deptFilter = target.deptFilter;
    UI.subFilter = "all";
    switchTab("dept");
    return document.getElementById("deptBody");
  }
  UI.docMonth = monthKey;
  UI.docId = target.doctorId;
  switchTab("doctor");
  return document.getElementById("doctorBody");
}

async function settlePdfCharts(source, { waitForPaint = true } = {}) {
  flushReportCharts();
  if (document.fonts && document.fonts.ready) await document.fonts.ready;
  if (waitForPaint) await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  for (const canvas of source.querySelectorAll("canvas")) {
    const instance = typeof Chart !== "undefined" && typeof Chart.getChart === "function" ? Chart.getChart(canvas) : null;
    if (!instance) continue;
    instance.stop();
    instance.resize();
    instance.update("none");
  }
  if (waitForPaint) await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}

async function cloneDashboardSnapshot(source, { chartMimeType = "image/png", chartQuality, waitForPaint = true } = {}) {
  await settlePdfCharts(source, { waitForPaint });
  const clone = source.cloneNode(true);
  const sourceCanvases = [...source.querySelectorAll("canvas")];
  const cloneCanvases = [...clone.querySelectorAll("canvas")];
  let chartImages = 0;
  sourceCanvases.forEach((canvas, index) => {
    const targetCanvas = cloneCanvases[index];
    if (!targetCanvas || !canvas.width || !canvas.height) return;
    const image = document.createElement("img");
    image.src = chartQuality == null
      ? canvas.toDataURL(chartMimeType)
      : canvas.toDataURL(chartMimeType, chartQuality);
    image.alt = canvas.getAttribute("aria-label") || "График";
    image.className = "pdf-chart-image";
    image.dataset.pdfChart = "true";
    image.style.aspectRatio = `${canvas.width} / ${canvas.height}`;
    targetCanvas.replaceWith(image);
    chartImages++;
  });
  clone.querySelectorAll("[id]").forEach(element => element.removeAttribute("id"));
  clone.querySelectorAll("[onclick], [onchange], [ontoggle]").forEach(element => {
    element.removeAttribute("onclick");
    element.removeAttribute("onchange");
    element.removeAttribute("ontoggle");
  });
  clone.querySelectorAll("script, iframe, object, embed").forEach(element => element.remove());
  for (const details of clone.querySelectorAll("details:not(.no-print):not(.report-help)")) details.open = true;
  clone.querySelectorAll("[data-report-help]").forEach(details => { details.open = false; });
  if (waitForPaint) await Promise.all([...clone.querySelectorAll("img")].map(image => image.complete ? Promise.resolve() : new Promise(resolve => {
    image.onload = image.onerror = resolve;
  })));
  return { clone, chartImages };
}

async function cloneDashboardForPdf(source) {
  return cloneDashboardSnapshot(source);
}

async function cloneDashboardForViewer(source) {
  const snapshot = await cloneDashboardSnapshot(source, { chartMimeType: "image/webp", chartQuality: 0.9, waitForPaint: false });
  snapshot.clone.querySelectorAll("details[data-v3-section], [data-v3-section] details, [data-specialization-device-history], [data-specialization-device-history] details, [data-device-month-card] details")
    .forEach(details => { details.open = false; });
  return snapshot;
}

function splitDynamicPdfSection(section) {
  const children = [...section.children];
  const narrativeIndex = children.findIndex(child => child.classList.contains("dyn-narrative"));
  if (narrativeIndex < 0) return [section];
  const chartGridIndex = children.findIndex((child, index) => index > narrativeIndex
    && child.classList.contains("grid") && child.querySelector(".pdf-chart-image"));
  if (chartGridIndex < 0) return [section];
  const scoreIndex = children.findIndex((child, index) => index > chartGridIndex
    && child.querySelector(".score-chart"));
  const title = section.querySelector(".vhead h3")?.textContent?.trim() || "Динамика";
  const groups = [
    children.slice(0, chartGridIndex),
    [children[chartGridIndex]],
    children.slice(chartGridIndex + 1, scoreIndex < 0 ? children.length : scoreIndex),
  ];
  if (scoreIndex >= 0) groups.push([children[scoreIndex]]);
  return groups.filter(group => group.length).map((group, index) => {
    const shell = section.cloneNode(false);
    shell.innerHTML = "";
    if (index > 0) {
      const continuation = document.createElement("h3");
      continuation.className = "pdf-continuation-title";
      continuation.textContent = `${title} — продолжение`;
      shell.appendChild(continuation);
    }
    group.forEach(child => shell.appendChild(child));
    return shell;
  });
}

const PDF_PAGE_CONTENT_RATIO = (210 - 16) / (297 - 16);

function pdfSectionTitle(section) {
  const heading = section.querySelector(":scope > .vhead h3, :scope > h1, :scope > h2, :scope > h3");
  if (!heading) return "Раздел отчёта";
  const directText = [...heading.childNodes]
    .filter(node => node.nodeType === Node.TEXT_NODE)
    .map(node => node.textContent)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  return directText || heading.textContent.replace(/\s+/g, " ").trim();
}

/* Высокие карточки сначала делятся по прямым смысловым подблокам: заголовкам,
   таблицам, сеткам и графикам. Так граница страницы не проходит через диаграмму. */
function splitOversizedPdfSection(section) {
  if (section.classList.contains("pdf-export-title")) return [section];
  const width = section.getBoundingClientRect().width;
  const maxHeight = width * PDF_PAGE_CONTENT_RATIO;
  if (!width || section.getBoundingClientRect().height <= maxHeight || section.children.length < 2) return [section];

  const parent = section.parentNode;
  const children = [...section.children];
  const title = pdfSectionTitle(section);
  const fragments = [];
  let fragment = null;
  let contentCount = 0;

  const startFragment = () => {
    fragment = section.cloneNode(false);
    fragment.innerHTML = "";
    fragment.classList.add("exporting", "pdf-export-section");
    if (fragments.length) {
      const continuation = document.createElement("h3");
      continuation.className = "pdf-continuation-title";
      continuation.textContent = `${title} — продолжение`;
      fragment.appendChild(continuation);
    }
    parent.insertBefore(fragment, section);
    fragments.push(fragment);
    contentCount = 0;
  };

  startFragment();
  for (const child of children) {
    fragment.appendChild(child);
    contentCount++;
    if (fragment.getBoundingClientRect().height <= maxHeight || contentCount === 1) continue;
    fragment.removeChild(child);
    startFragment();
    fragment.appendChild(child);
    contentCount = 1;
  }
  section.remove();
  return fragments;
}

async function preparePdfDashboard(stage, target, monthKey, { splitForCanvas = true } = {}) {
  const source = pdfTargetSource(target, monthKey);
  if (!source) throw new Error("не найден экран отчёта");
  const { clone, chartImages } = await cloneDashboardForPdf(source);
  stage.innerHTML = `<div class="card pdf-export-title"><h1>${esc(target.kind)}: ${esc(target.name)}</h1><div class="muted">${monthLabel(monthKey)} · ${esc(target.departmentName || "")}${target.specializationName ? " · " + esc(target.specializationName) : ""}</div></div>`;
  for (const child of [...clone.children]) {
    if (child.classList.contains("no-print")) continue;
    for (const section of splitDynamicPdfSection(child)) {
      section.classList.add("exporting", "pdf-export-section");
      stage.appendChild(section);
    }
  }
  void stage.offsetHeight;
  const initialSections = [...stage.children].filter(element => !element.classList.contains("no-print"));
  const sections = splitForCanvas ? initialSections.flatMap(splitOversizedPdfSection) : initialSections;
  return { sections, chartImages };
}

/* Пакетная выгрузка выбранных уровней с сохранением иерархии клиники. */
async function exportAllReportsToFolder(targets) {
  const mk = UI.repMonth;
  if (!mk || !DB.months[mk]) { toast("Сначала выберите месяц с данными", true); return; }
  if (!Array.isArray(targets) || !targets.length) { toast("Не выбраны отчёты для PDF-выгрузки", true); return; }
  try {
    loadBundledLibrary("lib-html2canvas", "html2canvas");
    loadBundledLibrary("lib-jspdf", "jspdf");
  } catch (error) {
    toast("Экспорт в PDF недоступен: " + error.message, true);
    return;
  }
  const useDesktopExport = Boolean(DESKTOP_API);
  const useChromiumPdf = Boolean(useDesktopExport && typeof DESKTOP_API.renderPdf === "function");
  if (!useDesktopExport && typeof window.showDirectoryPicker !== "function") {
    toast("Выбор папки поддерживается в Chrome и Edge. Откройте приложение в одном из этих браузеров.", true);
    return;
  }

  let directory = null;
  if (!useDesktopExport) {
    try {
      directory = await window.showDirectoryPicker({ mode: "readwrite" });
    } catch (e) {
      if (e && e.name === "AbortError") return;
      toast("Не удалось открыть папку: " + e.message, true);
      return;
    }
  }

  let exportBatch = null;
  if (useDesktopExport) {
    try {
      exportBatch = await DESKTOP_API.beginExport({ month: mk, kind: "pdf", requestedFiles: targets.length });
    } catch (error) {
      toast("Не удалось подготовить папку результатов: " + error.message, true);
      return;
    }
  }

  const button = document.getElementById("btnExportAllPdf");
  const oldLabel = button.textContent;
  const stage = document.createElement("div");
  stage.className = "pdf-export-stage";
  stage.setAttribute("aria-hidden", "true");
  const overlay = document.createElement("div");
  overlay.className = "pdf-export-overlay";
  overlay.innerHTML = '<div><b>Формирую полные PDF-отчёты</b><span id="pdfExportOverlayStatus">Подготавливаю графики…</span></div>';
  document.body.appendChild(stage);
  document.body.appendChild(overlay);
  document.body.classList.add("pdf-export-running");
  const usedNames = new Set();
  const failed = [];
  let chartImages = 0;
  const previousUi = {
    tab: UI.tab,
    departmentMonth: UI.departmentMonth, departmentFilter: UI.departmentFilter,
    deptMonth: UI.deptMonth, deptFilter: UI.deptFilter, subFilter: UI.subFilter,
    docMonth: UI.docMonth, docId: UI.docId,
    showLabels: UI.showLabels,
  };
  UI.showLabels = true;
  button.disabled = true;
  try {
    if (document.fonts && document.fonts.ready) await document.fonts.ready;
    for (let i = 0; i < targets.length; i++) {
      const target = targets[i];
      const overlayStatus = document.getElementById("pdfExportOverlayStatus");
      if (overlayStatus) overlayStatus.textContent = `${i + 1} из ${targets.length}: ${target.kind.toLowerCase()} «${target.name}»`;
      button.textContent = `⏳ ${i + 1} из ${targets.length}`;
      toast(`PDF ${i + 1} из ${targets.length}: ${target.kind.toLowerCase()} «${target.name}»`);
      try {
        const prepared = await preparePdfDashboard(stage, target, mk, { splitForCanvas: !useChromiumPdf });
        chartImages += prepared.chartImages;
        void stage.offsetHeight;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const fileName = uniquePdfFileName(target.fileBase, usedNames, target.relativePath);
        if (useChromiumPdf) {
          const pdfPageType = target.tab === "department" ? "department" : target.tab === "dept" ? "specialization" : "doctor";
          const pdfSubjectId = String(target.doctorId || target.specializationName || target.departmentName || target.name);
          const pdfModel = await createImmutableReportModel([mk], [{
            doctorId: pdfSubjectId,
            periodKey: mk,
            pageType: pdfPageType,
            scopeId: pdfSubjectId,
            title: `${target.kind}: ${target.name} — ${monthLabel(mk)}`,
            html: stage.innerHTML,
          }]);
          const printHtml = reportModelPdfAdapter(pdfModel, pdfModel.pages[0].pageId, target, mk);
          const bytes = new Uint8Array(await DESKTOP_API.renderPdf({ html: printHtml }));
          await DESKTOP_API.writeExportFile({ token: exportBatch.token, relativePath: target.relativePath, fileName, bytes });
        } else {
          const pdf = await buildPdfFromSlides(prepared.sections, (page, total) => {
            toast(`PDF ${i + 1} из ${targets.length}: страница ${page} из ${total}`);
          });
          if (useDesktopExport) {
            const bytes = new Uint8Array(pdf.output("arraybuffer"));
            await DESKTOP_API.writeExportFile({ token: exportBatch.token, relativePath: target.relativePath, fileName, bytes });
          } else {
            await writePdfToDirectory(directory, [mk, ...target.relativePath], fileName, pdf);
          }
        }
      } catch (e) {
        failed.push(`${target.kind} «${target.name}»: ${e.message}`);
        console.error("exportAllReportsToFolder", target, e);
      } finally {
        stage.innerHTML = "";
      }
    }
  } finally {
    stage.remove();
    overlay.remove();
    document.body.classList.remove("pdf-export-running");
    Object.assign(UI, previousUi);
    switchTab(previousUi.tab);
    button.disabled = false;
    button.textContent = oldLabel;
  }

  const saved = targets.length - failed.length;
  let desktopResult = null;
  if (useDesktopExport) {
    try {
      desktopResult = await DESKTOP_API.finishExport({ token: exportBatch.token, failures: failed });
    } catch (error) {
      await DESKTOP_API.abortExport(exportBatch.token).catch(() => {});
      toast("PDF созданы, но не удалось завершить пакет: " + error.message, true);
      return;
    }
  }
  if (failed.length) {
    toast(`Готово: сохранено ${saved} из ${targets.length} PDF. Ошибок: ${failed.length}. ${desktopResult ? "Папка: " + desktopResult.outputDir : "Подробности — в консоли."}`, true);
  } else {
    toast(`Готово: ${saved} PDF сохранено${desktopResult ? " · " + desktopResult.outputDir : " в выбранную папку"}`);
  }
  return { saved, failed: failed.length, requested: targets.length, chartImages, outputDir: desktopResult ? desktopResult.outputDir : null };
}

/* ---------- блок «Динамика»: таблица трендов + точки роста/риска ---------- */
const VEC_LINE_COLORS = { v1: "#64748b", v2: "#16a34a", v3: "#2563eb", v4: "#dc2626", v5: "#d97706", v6: "#db2777" };

function deltaCell(row, basis = "prev") {
  const delta = basis === "avg" ? row.deltaAvg : row.delta;
  const improving = basis === "avg" ? row.improvingAvg : row.improving;
  if (delta == null) return '<span class="muted small">—</span>';
  if (Math.abs(delta) < 0.0001) return '<span class="delta flat">• 0%</span>';
  const up = delta > 0;
  return `<span class="delta ${improving ? "up" : "down"}">${up ? "▲" : "▼"} ${fmtNum(Math.abs(delta), 1)}%</span>`;
}

/* Мини-график: геометрия показывает ряд по месяцам, цвет — качество последнего
   месяца относительно среднего всех предыдущих отображаемых месяцев. */
function sparkSvg(row) {
  const values = row.values;
  const pts = values.map((v, i) => ({ v, i })).filter(p => p.v != null);
  if (pts.length < 2) return '<span class="muted small">·</span>';
  const W = 76, H = 24, pad = 3;
  const min = Math.min(...pts.map(p => p.v));
  const max = Math.max(...pts.map(p => p.v));
  const span = max - min || 1;
  const x = i => pad + i / (values.length - 1) * (W - pad * 2);
  const y = v => H - pad - (v - min) / span * (H - pad * 2);
  const path = pts.map((p, k) => (k ? "L" : "M") + x(p.i).toFixed(1) + " " + y(p.v).toFixed(1)).join(" ");
  const last = pts[pts.length - 1];
  const flat = row.deltaAvg != null && Math.abs(row.deltaAvg) < 0.0001;
  const col = row.deltaAvg == null || flat ? "#94a3b8" : row.improvingAvg ? "#16a34a" : "#dc2626";
  const colorNote = row.deltaAvg == null ? "Нет данных для сравнения со средним предыдущих месяцев" : flat ? "Последний месяц равен среднему предыдущих месяцев" : `Последний месяц ${row.improvingAvg ? "лучше" : "хуже"} среднего предыдущих месяцев на ${fmtNum(Math.abs(row.deltaAvg), 1)}%`;
  return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" style="vertical-align:middle">
    <title>${esc(colorNote)}</title>
    <path d="${path}" fill="none" stroke="${col}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="${x(last.i).toFixed(1)}" cy="${y(last.v).toFixed(1)}" r="2.6" fill="${col}"/></svg>`;
}

/* панель графиков динамики: деньги / трафик / проценты / база */
function renderDynCharts(dyn, blkId, baseHistory = null) {
  if (!dyn || (dyn.months.length < 2 && !baseHistory)) return;
  const labels = dyn.months.map(monthLabel);
  const val = key => { const row = dyn.rows.find(x => x.key === key); return row ? row.values : null; };
  const mk = (canvas, series, fmt, tickCb, history = null, labelFormat = fmt) => {
    const chartLabels = history ? history.months.map(monthLabel) : labels;
    const datasets = series.filter(s => s.data && s.data.some(v => v != null)).map(s => ({
      label: s.label, data: s.data, borderColor: s.color, backgroundColor: s.color,
      borderWidth: 2, pointRadius: 3, spanGaps: false, tension: 0.25, borderDash: s.dash || [],
    }));
    if (!datasets.length) return;
    // fmt держим в замыкании: если положить его в options, Chart.js трактует функцию
    // как «scriptable» и вызывает с объектом-контекстом
    const numFmt = v => (typeof v === "number" ? fmt(v) : "");
    chart(canvas, {
      type: "line",
      plugins: [trendValueLabels(labelFormat)],
      data: { labels: chartLabels, datasets },
      options: {
        maintainAspectRatio: false,
        layout: { padding: { top: 26, right: 20, bottom: 23, left: 12 } },
        plugins: {
          title: history ? { display: true, text: SPECIALIZATION_BASE_TITLE } : undefined,
          legend: { position: "bottom", labels: { boxWidth: 12, font: { size: 11 } } },
          tooltip: { callbacks: { label: c => c.dataset.label + ": " + numFmt(c.raw) } },
        },
        scales: { ...(history ? { x: { ticks: { maxTicksLimit: 9, maxRotation: 0,
          callback: index => chartLabels[index].replace(/^(\S{3})\S* \d{2}(\d{2})$/, "$1 $2") } } } : {}),
          y: { beginAtZero: true, ticks: tickCb ? { callback: v => (typeof v === "number" ? tickCb(v) : v) } : {} } },
      },
    });
  };
  mk(blkId + "_money", [
    { label: "Выручка", data: val("sales"), color: "#2563eb" },
    { label: "С перенаправлениями", data: val("withRef"), color: "#7c3aed", dash: [5, 3] },
  ], fmtMoney, v => (v / 1000000).toFixed(1) + " млн", null, compactChartMoney);
  mk(blkId + "_traffic", [
    { label: "Визиты", data: val("visits"), color: "#2563eb" },
    { label: "Пациенты", data: val("patients"), color: "#16a34a" },
  ], v => fmtNum(v));
  mk(blkId + "_pct", [
    { label: "Загрузка расписания", data: val("sched"), color: "#d97706" },
    { label: "Первичка", data: val("perv"), color: "#2563eb" },
    { label: "Доля выручки от перенаправлений", data: val("cross"), color: "#16a34a" },
    { label: "Конверсия назнач.", data: val("nazConv"), color: "#db2777" },
  ], v => fmtPct(v), v => v + "%", null, v => fmtPct(v, 0));
  const baseSeries = baseHistory ? baseHistory.series.map(item => ({ ...item, data: item.values })) : [
    { label: "Активная база", data: val("akb"), color: "#16a34a" },
    { label: "Потерянные", data: val("lost"), color: "#dc2626" },
  ];
  mk(blkId + "_base", baseSeries, v => fmtNum(v) + " чел.", undefined, baseHistory, v => fmtNum(v));
}

function dynamicsRow(dyn, key) {
  return dyn && Array.isArray(dyn.rows) ? dyn.rows.find(row => row.key === key) : null;
}

function dynamicsChanged(row, improving) {
  return Boolean(row && row.cur != null && row.delta != null && row.improving === improving && Math.abs(row.delta) >= 5);
}

function dynamicsMetricComment(row) {
  if (!row || row.cur == null) return "";
  const details = [];
  if (row.delta != null && Math.abs(row.delta) >= 0.05) details.push(`${row.delta > 0 ? "рост" : "снижение"} на ${fmtNum(Math.abs(row.delta), 1)}% к прошлому месяцу`);
  if (row.belowTarget && row.target != null) details.push(`${row.lower ? "выше допустимого уровня" : "ниже цели"} ${row.fmt(row.target)}`);
  return `${row.name}: ${row.fmt(row.cur)}${details.length ? ` (${details.join("; ")})` : ""}`;
}

function dynamicsTargetBadges(row) {
  if (!row || !row.belowTarget || row.target == null) return "";
  const relation = row.lower ? "выше цели" : "ниже цели";
  const target = `${row.lower ? "цель ≤ " : "цель ≥ "}${row.fmt(row.target)}`;
  return ` <span class="dyn-target-badges"><span class="badge bad">${relation}</span><span class="badge info dyn-target-value">${target}</span></span>`;
}

function joinCommentParts(items) {
  const values = items.filter(Boolean);
  if (values.length < 2) return values[0] || "";
  return values.slice(0, -1).join(", ") + " и " + values[values.length - 1];
}

function dynamicsRelationshipInsights(dyn) {
  const row = key => dynamicsRow(dyn, key);
  const better = key => dynamicsChanged(row(key), true);
  const worse = key => dynamicsChanged(row(key), false);
  const insights = [];

  if (worse("sales") && (worse("patients") || worse("visits"))) {
    insights.push("снижение выручки, вероятно, связано со снижением потока пациентов и визитов");
  } else if (worse("sales") && better("avgClient")) {
    insights.push("средний чек растёт, но пока не компенсирует снижение выручки");
  } else if (better("sales") && better("avgClient")) {
    insights.push("рост выручки поддержан увеличением среднего чека");
  } else if (better("sales") && (better("patients") || better("visits"))) {
    insights.push("рост выручки поддержан увеличением пациентопотока");
  }

  if (worse("withRef") && (worse("nazConv") || worse("cross"))) {
    insights.push("снижение выручки с перенаправлениями может быть связано с ухудшением конверсии назначений или доли перенаправлений");
  } else if (better("withRef") && (better("nazConv") || better("cross"))) {
    insights.push("рост выручки с перенаправлениями поддержан улучшением работы с назначениями");
  }

  if (worse("sched") && worse("visits")) insights.push("снижение загрузки расписания сопровождается сокращением числа визитов");
  if (better("akb") && better("lost")) insights.push("клиентская база укрепляется: активных пациентов стало больше, а потерянных — меньше");
  if (worse("akb") || worse("lost")) insights.push("динамика активной и потерянной базы указывает на риск ухудшения удержания пациентов");
  if (worse("perv") && worse("return12")) insights.push("снижение возврата первичных пациентов уже отражается на общей частоте возвращаемости");
  return [...new Set(insights)].slice(0, 2);
}

function dynamicsActionComment(risk) {
  const keys = new Set((risk || []).map(row => row.key));
  if (["nazConv", "cross", "withRef"].some(key => keys.has(key))) return "разобрать цепочку «назначение → запись → выполнение» и причины невыполненных перенаправлений";
  if (["patients", "visits", "sched"].some(key => keys.has(key))) return "проверить свободные окна, отмены, переносы и источники первичных записей";
  if (["perv", "return12", "course", "akb", "lost"].some(key => keys.has(key))) return "сформировать список пациентов для возврата и проверить повторную запись после приёма";
  if (keys.has("ownRec")) return "проверить, насколько регулярно врач создаёт следующую запись в 1С до ухода пациента";
  if (["sales", "avgClient", "avgClientRef"].some(key => keys.has(key))) return "разложить выручку на пациентопоток, средний чек и структуру оказанных услуг";
  return "проверить причины отклонений по первичным данным и зафиксировать одно корректирующее действие на следующий месяц";
}

function buildDynamicsCommentary(dyn) {
  const currentMonth = dyn && dyn.months && dyn.months.length ? monthLabel(dyn.months[dyn.months.length - 1]) : "текущий период";
  if (!dyn || !dyn.months || dyn.months.length < 2) {
    return `За ${currentMonth} пока недостаточно истории для обоснованного вывода: нужен ещё хотя бы один месяц. Здесь можно оставить собственный комментарий.`;
  }
  const growth = (dyn.growth || []).slice(0, 3);
  const risk = (dyn.risk || []).slice(0, 3);
  const praise = growth.length
    ? `Хорошая работа: ${joinCommentParts(growth.map(dynamicsMetricComment))}.`
    : "Показатели в целом стабильны, но выраженных улучшений относительно прошлого месяца пока нет.";
  const warning = risk.length
    ? `Обратите внимание: ${joinCommentParts(risk.map(dynamicsMetricComment))}.`
    : "Критических ухудшений и сильных отклонений от целей не выявлено.";
  const relationships = dynamicsRelationshipInsights(dyn);
  const relationshipText = relationships.length ? `Вероятная связь показателей: ${joinCommentParts(relationships)}.` : "";
  const action = risk.length
    ? `Что сделать: ${dynamicsActionComment(risk)}.`
    : "Что сделать: сохранить текущий подход и проверить, закрепляется ли результат в следующем месяце.";
  return `Комментарий за ${currentMonth}.\n\n${praise}\n\n${warning}${relationshipText ? `\n\n${relationshipText}` : ""}\n\n${action}`;
}

const DYNAMIC_NARRATIVE_PALETTE = [
  { color: "#1e293b", name: "Основной" },
  { color: "#2563eb", name: "Синий" },
  { color: "#16a34a", name: "Зелёный" },
  { color: "#d97706", name: "Оранжевый" },
  { color: "#dc2626", name: "Красный" },
  { color: "#7c3aed", name: "Фиолетовый" },
];

const DYNAMIC_NARRATIVE_ALLOWED_COLORS = {
  "#1e293b": "#1e293b",
  "rgb(30, 41, 59)": "#1e293b",
  "#2563eb": "#2563eb",
  "rgb(37, 99, 235)": "#2563eb",
  "#16a34a": "#16a34a",
  "rgb(22, 163, 74)": "#16a34a",
  "#d97706": "#d97706",
  "rgb(217, 119, 6)": "#d97706",
  "#dc2626": "#dc2626",
  "rgb(220, 38, 38)": "#dc2626",
  "#7c3aed": "#7c3aed",
  "rgb(124, 58, 237)": "#7c3aed",
};

function dynamicNarrativePlainHtml(text) {
  return esc(String(text == null ? "" : text)).replace(/\r?\n/g, "<br>");
}

function normalizeDynamicNarrativeColor(value) {
  const key = String(value || "").trim().toLowerCase().replace(/\s+/g, " ");
  return DYNAMIC_NARRATIVE_ALLOWED_COLORS[key] || "";
}

function sanitizeDynamicNarrativeHtml(rawHtml) {
  const template = document.createElement("template");
  template.innerHTML = String(rawHtml || "");
  const serializeChildren = node => [...node.childNodes].map(serializeNode).join("");
  const serializeNode = node => {
    if (node.nodeType === 3) return esc(node.nodeValue || "");
    if (node.nodeType !== 1) return "";
    const tag = node.tagName.toUpperCase();
    const inner = serializeChildren(node);
    if (tag === "BR") return "<br>";
    if (tag === "B" || tag === "STRONG") return `<strong>${inner}</strong>`;
    if (tag === "DIV" || tag === "P") return `${inner}<br>`;
    if (tag === "SPAN" || tag === "FONT") {
      const color = normalizeDynamicNarrativeColor(node.style && node.style.color
        ? node.style.color
        : node.getAttribute("color"));
      return color ? `<span style="color:${color}">${inner}</span>` : inner;
    }
    return inner;
  };
  return serializeChildren(template.content).replace(/(?:<br>)+$/, "");
}

function dynamicNarrativeTextFromHtml(html) {
  const box = document.createElement("div");
  box.innerHTML = html;
  return String(box.innerText || box.textContent || "").trim();
}

function normalizedDynamicNarrative(value) {
  if (value && typeof value === "object" && value.format === "rich-v1") {
    const html = sanitizeDynamicNarrativeHtml(value.html);
    return { html, text: dynamicNarrativeTextFromHtml(html) };
  }
  const text = typeof value === "string" ? value : "";
  return { html: dynamicNarrativePlainHtml(text), text };
}

function dynamicNarrativeValue(noteKey, dyn) {
  const suggested = buildDynamicsCommentary(dyn);
  const notes = DB.dynamicNotes && typeof DB.dynamicNotes === "object" ? DB.dynamicNotes : {};
  const manual = Object.prototype.hasOwnProperty.call(notes, noteKey);
  const content = normalizedDynamicNarrative(manual ? notes[noteKey] : suggested);
  return { suggested, html: content.html, text: content.text, manual };
}

function markDynamicNarrativeDirty(blkId) {
  const badge = document.getElementById(blkId + "_narrative_status");
  if (badge) { badge.textContent = "изменения не сохранены"; badge.className = "badge warn"; }
}

function formatDynamicNarrative(blkId, command) {
  const el = document.getElementById(blkId + "_narrative");
  if (!el) return;
  if (document.activeElement !== el) el.focus();
  document.execCommand("styleWithCSS", false, false);
  document.execCommand(command === "clear" ? "removeFormat" : "bold", false, null);
  markDynamicNarrativeDirty(blkId);
}

function formatDynamicNarrativeColor(blkId, color) {
  const el = document.getElementById(blkId + "_narrative");
  const allowed = normalizeDynamicNarrativeColor(color);
  if (!el || !allowed) return;
  if (document.activeElement !== el) el.focus();
  document.execCommand("styleWithCSS", false, true);
  document.execCommand("foreColor", false, allowed);
  markDynamicNarrativeDirty(blkId);
}

function pasteDynamicNarrativePlainText(event, blkId) {
  event.preventDefault();
  const text = event.clipboardData ? event.clipboardData.getData("text/plain") : "";
  document.execCommand("insertText", false, text);
  markDynamicNarrativeDirty(blkId);
}

function saveDynamicNarrative(blkId) {
  const el = document.getElementById(blkId + "_narrative");
  if (!el) return;
  const html = sanitizeDynamicNarrativeHtml(el.innerHTML);
  const text = dynamicNarrativeTextFromHtml(html);
  if (!DB.dynamicNotes || typeof DB.dynamicNotes !== "object") DB.dynamicNotes = {};
  const note = { format: "rich-v1", html, text };
  DB.dynamicNotes[el.dataset.noteKey] = note;
  el.innerHTML = html;
  return persistDynamicNarrative(blkId, el, note);
}

function resetDynamicNarrative(blkId) {
  const el = document.getElementById(blkId + "_narrative");
  if (!el) return;
  if (DB.dynamicNotes && typeof DB.dynamicNotes === "object") delete DB.dynamicNotes[el.dataset.noteKey];
  let suggested = "";
  try { suggested = decodeURIComponent(el.dataset.suggestedNote || ""); } catch (_) { suggested = ""; }
  el.innerHTML = dynamicNarrativePlainHtml(suggested);
  return persistDynamicNarrative(blkId, el);
}

async function persistDynamicNarrative(blkId, el, note) {
  const markup = el.innerHTML;
  el.classList.remove("is-saved");
  const badge = document.getElementById(blkId + "_narrative_status");
  if (badge) { badge.textContent = "сохраняется…"; badge.className = "badge info"; }
  const saved = await saveLocal({ dynamicNotes: true });
  if (!el.isConnected || DB.dynamicNotes?.[el.dataset.noteKey] !== note || el.innerHTML !== markup) return saved;
  if (!saved) { markDynamicNarrativeDirty(blkId); return false; }
  el.classList.toggle("is-saved", Boolean(note));
  if (badge) {
    badge.textContent = note ? "сохранено вручную" : "черновик по показателям";
    badge.className = note ? "badge good" : "badge";
  }
  toast(note ? "Комментарий сохранён" : "Комментарий обновлён по текущим показателям");
  return true;
}

function dynamicsGrowthRiskHtml(dyn, limit = 6) {
  return `<div class="grid cols-2 dynamics-growth-risk">
    <div class="dynamics-growth-column"><h3 class="mt0">Точки роста</h3>
      ${dyn.growth.length ? dyn.growth.slice(0, limit).map(x => `<div class="metric-row"><span class="mname">${esc(x.name)}</span><span class="mval">${x.fmt(x.cur)} ${deltaCell(x)}</span></div>`).join("") : '<p class="muted small">нет метрик с улучшением ≥ 5% к прошлому месяцу</p>'}
    </div>
    <div class="dynamics-risk-column"><h3 class="mt0">Точки риска</h3>
      ${dyn.risk.length ? dyn.risk.slice(0, limit).map(x => `<div class="metric-row"><span class="mname">${esc(x.name)}${x.belowTarget ? ' <span class="badge bad">ниже цели</span>' : ""}</span><span class="mval">${x.fmt(x.cur)} ${deltaCell(x)}</span></div>`).join("") : '<p class="muted small">нет ухудшений ≥ 5% и провалов по целям — отлично!</p>'}
    </div>
  </div>`;
}

function dynamicNarrativeEditorHtml(dyn, blkId, noteKey, narrative) {
  const resolvedNoteKey = noteKey || `${blkId}|${dyn.months[dyn.months.length - 1]}`;
  return `<div class="dyn-narrative">
    <div class="dyn-narrative-head">
      <div><h3 class="mt0">Выводы и комментарии <span id="${blkId}_narrative_status" class="badge${narrative.manual ? " good" : ""}">${narrative.manual ? "сохранено вручную" : "черновик по показателям"}</span></h3>
      <p class="small muted">Можно отредактировать или полностью заменить своим текстом. После сохранения комментарий показывается целиком.</p></div>
    </div>
    <div class="dyn-format-toolbar no-print" role="toolbar" aria-label="Форматирование комментария">
      <button type="button" class="btn mini" onmousedown="event.preventDefault()" onclick="formatDynamicNarrative('${blkId}','bold')" title="Сделать выделенный текст жирным"><b>Ж</b> Жирный</button>
      <span class="small muted">Цвет текста:</span>
      ${DYNAMIC_NARRATIVE_PALETTE.map(item => `<button type="button" class="dyn-color-swatch" style="--note-color:${item.color}" onmousedown="event.preventDefault()" onclick="formatDynamicNarrativeColor('${blkId}','${item.color}')" title="${item.name}" aria-label="${item.name}"></button>`).join("")}
      <button type="button" class="btn mini" onmousedown="event.preventDefault()" onclick="formatDynamicNarrative('${blkId}','clear')" title="Убрать форматирование с выделенного текста">Очистить формат</button>
    </div>
    <div id="${blkId}_narrative" class="dyn-narrative-editor${narrative.manual ? " is-saved" : ""}" contenteditable="true" role="textbox" aria-multiline="true" spellcheck="true"
      data-note-key="${esc(resolvedNoteKey)}" data-suggested-note="${esc(encodeURIComponent(narrative.suggested))}"
      oninput="markDynamicNarrativeDirty('${blkId}')" onpaste="pasteDynamicNarrativePlainText(event,'${blkId}')">${narrative.html}</div>
    <div class="toolbar no-print"><button class="btn primary mini" onclick="saveDynamicNarrative('${blkId}')">💾 Сохранить комментарий</button><button class="btn mini" onclick="resetDynamicNarrative('${blkId}')">↺ Обновить выводы по показателям</button></div>
  </div>`;
}

function dynamicsOutcomeHtml(dyn, blkId, noteKey, narrative, copyBlockId = "") {
  return `<section class="dynamic-report-outcome" aria-label="Ключевой итог отчёта">
    <div class="dynamic-report-outcome-label"><strong>Ключевой итог отчёта</strong><span>Что улучшилось, где риск и на чём сосредоточиться дальше</span>${copyBlockId ? `<span class="spacer"></span>${blockBtn(copyBlockId)}` : ""}</div>
    ${dyn.months.length >= 2 ? dynamicsGrowthRiskHtml(dyn) : ""}
    ${dynamicNarrativeEditorHtml(dyn, blkId, noteKey, narrative)}
  </section>`;
}

function adminYearMonths(endMk) {
  return calendarYearMonthKeys(endMk);
}

function adminDoctorDynamics(docId, endMk, windowMonths = 12) {
  const profile = profileForDoctor(docId);
  const dyn = buildDynamics(adminYearMonths(endMk), endMk,
    key => {
      if (!doctorHasDashboardData(docId, key)) return null;
      const result = computeMetrics(docId, key);
      const base = reportClientBaseSummary(docId, key, windowMonths);
      return { ...result, akb: { ...result.akb, primary: base, availableWins: base ? [windowMonths] : [], wins: base ? { [windowMonths]: base } : {} } };
    }, 12, profile);
  for (const row of dyn.rows) {
    if (["akb", "lost"].includes(row.key)) {
      const group = row.key === "akb" ? "active" : "lost";
      row.name = clientBaseGroupLabel(group);
    }
    if (!["nazFocusResult", "akb"].includes(row.key)) continue;
    row.percentLabel = row.key === "akb" ? "Доля от общей базы" : "Конверсия от назначенного";
    row.percentValues = dyn.months.map(month => adminDoctorMetricPercent(row.key, dyn.results[month], profile));
  }
  return dyn;
}

function adminDoctorMetricPercent(key, result, profile) {
  if (!result) return null;
  const focus = result.cross?.naz?.[1]?.focus;
  const base = selectedClientBaseSummary(result, profile);
  const numerator = key === "nazFocusResult" ? focus?.resultQ : base?.groupAvailable?.active ? base.seg.active : null;
  const denominator = key === "nazFocusResult" ? focus?.assigned : base?.total;
  return Number.isFinite(numerator) && numerator >= 0 && Number.isFinite(denominator) && denominator > 0
    ? numerator / denominator * 100 : null;
}

function adminReferralType(type) {
  return ["Профильные услуги", "Другие услуги клиники"].includes(type) ? "Услуги" : type;
}

function adminReferralBuckets(byType) {
  const result = {};
  for (const [type, bucket] of Object.entries(byType || {})) {
    const key = adminReferralType(type);
    const target = result[key] || (result[key] = { items: {} });
    for (const [field, value] of Object.entries(bucket)) {
      if (typeof value === "number") target[field] = (target[field] || 0) + value;
    }
    for (const [name, item] of Object.entries(bucket.items || {})) {
      const old = target.items[name] || (target.items[name] = {});
      for (const [field, value] of Object.entries(item)) {
        old[field] = typeof value === "number" ? (old[field] || 0) + value : value;
      }
    }
    target.conv = target.assigned > 0 && validNaznachCounts(target) ? target.resultQ / target.assigned * 100 : null;
  }
  return result;
}

function appointmentItemConversion(item) {
  return item && validNaznachCounts(item) && item.assigned > 0 ? fmtPct(item.resultQ / item.assigned * 100) : "—";
}

function expandAppointmentDetails() {
  const details = document.querySelector('#blkV3 [data-list-key="appointmentDetails"]');
  if (details) details.open = true;
  document.querySelectorAll('#tblNaz .grp-head[data-g]').forEach(row => {
    if (!UI.openGroups[row.dataset.g]) toggleGroup(row.dataset.g);
  });
}

function adminClientBaseSeries(docId, endMk, windowMonths = 12) {
  const months = adminYearMonths(endMk);
  const bases = months.map(month => reportClientBaseSummary(docId, month, windowMonths));
  const defs = [["active", "#afe7e9"], ["loyalSleep", "#64748b"], ["newRisk", "#fbbf24"], ["lost", "#a80000"]];
  return { months, bases, totals: bases.map(base => base ? base.total : null),
    datasets: defs.map(([key, color]) => ({ label: clientBaseGroupLabel(key), backgroundColor: color, borderWidth: 0,
      maxBarThickness: 32, data: bases.map(base => base ? base.seg[key] : null) })) };
}
function clientBasePartitionHistorySection(docId, endMk) {
  const months = adminYearMonths(endMk);
  const bases = months.map(month => adminClientBaseSummary(docId, month));
  const groups = [["active", "#afe7e9"], ["loyalSleep", "#64748b"], ["newRisk", "#fbbf24"], ["lost", "#a80000"]];
  const labels = months.map(monthLabel);
  const title = "Динамика клиентской базы по месяцам";
  const chart = mobilePublicationChart("client-base-partition-history", title, "stacked", labels, groups.map(([key, color]) => ({
    label: adminClientBaseGroupLabel(key), color, values: bases.map(base => base?.seg[key] ?? null),
  })), "чел.");
  const rules = clientBasePartitionSettings(deptParams(docId));
  const missing = labels.filter((_, index) => !bases[index]);
  const provisional = labels.filter((_, index) => bases[index] && Object.values(bases[index].provisional).some(count => count > 0));
  const note = [
    "Каждая полоса показывает всю базу за 36 месяцев на дату отчёта. Слева — месяцы с начала года, внутри — число пациентов в каждой группе, справа — общий итог. Каждый пациент учитывается один раз. Переключатель периода выше управляет карточками и таблицей долей.",
    missing.length ? `Нет выгрузки за 36 месяцев: ${missing.join(", ")}.` : "",
    provisional.length ? `В этих месяцах часть пациентов учтена предварительно из-за пропусков в числе визитов или давности: ${provisional.join(", ")}.` : "",
  ].filter(Boolean).join("\n");
  return { title, note, charts: chart ? [chart] : [], columns: ["Группа", "Условие"],
    rows: groups.map(([key]) => [adminClientBaseGroupLabel(key), adminClientBaseGroupDescription(rules, key)]) };
}

function renderClientBasePartitionChart(history) {
  if (!history) return;
  const totals = history.labels.map((_, index) => history.series[0].values[index] == null ? null
    : history.series.reduce((sum, series) => sum + series.values[index], 0));
  chart("chSegments", {
    type: "bar",
    data: { labels: history.labels, datasets: history.series.map(series => ({
      label: series.label, backgroundColor: series.color, maxBarThickness: 32, data: series.values,
    })) },
    options: { indexAxis: "y", maintainAspectRatio: false, layout: { padding: { right: 48 } },
      plugins: { legend: { position: "bottom", onClick: () => {} },
        datalabels: { labels: {
          value: { color: ctx => [0, 2].includes(ctx.datasetIndex) ? "#17212b" : "#fff",
            font: { weight: "600", size: 12 }, anchor: "center", align: "center",
            display: ctx => {
              const value = ctx.dataset.data[ctx.dataIndex];
              const scale = ctx.chart.scales.x;
              return value > 0 && scale.getPixelForValue(value) - scale.getPixelForValue(0) >= 34;
            }, formatter: value => fmtNum(value) },
          total: { color: "#334155", font: { weight: "700", size: 12 }, anchor: "end", align: "end", offset: 8,
            display: ctx => ctx.datasetIndex === history.series.length - 1 && totals[ctx.dataIndex] != null,
            formatter: (_value, ctx) => fmtNum(totals[ctx.dataIndex]) },
        } },
      },
      scales: { x: { stacked: true, beginAtZero: true, title: { display: true, text: "Пациентов" }, ticks: { precision: 0 } },
        y: { stacked: true, grid: { display: false }, ticks: { autoSkip: false } } } },
  });
}
function clientBaseShareMovement(current, previous) {
  if (current == null || previous == null) return "Нет данных за предыдущий месяц";
  const delta = current - previous;
  if (Math.abs(delta) < .0001) return "Доля не изменилась";
  return `Доля ${delta > 0 ? "выросла" : "снизилась"} на ${fmtNum(Math.abs(delta), 1)} п.п.`;
}
function clientBaseShareHistoryHtml(series) {
  const presentation = globalThis.klinvektReportPresentation;
  const base = series.bases[series.bases.length - 1];
  const groups = presentation.clientBaseGroups.filter(group => series.bases.some(base => base?.groupAvailable[group.key]));
  return presentation.clientBaseShareTableHtml(series.months.map(monthLabel), groups.map(group => ({ ...group,
    values: series.bases.map(base => base?.groupAvailable[group.key] ? clientBaseGroupPct(base, group.key) : null) })));
}
function primaryReferralText(referral) {
  return referral.status === true ? "Да" : referral.status === false ? "Нет" : "Нет данных";
}
function primaryReferralItemsText(referral) {
  return referral.assignments.map(item => item.n + (item.executor ? ` → ${item.executor}` : "")).join("; ");
}
function primaryPatientsReportHtml(docId, monthKey, { registry = true } = {}) {
  const summary = doctorPrimaryPatients(docId, monthKey), current = summary.current;
  const referralNote = 'Направления: отчёт «Назначения» ровно за месяц, трудовая роль «Назначение»: «Направление». Совпадение по полному ФИО (без учёта регистра, ё/е и лишних пробелов). Товары и назначения себе исключены. Старые выгрузки нужно переобработать на вкладке «Данные».';
  const tile = (label, value, note = "") => `<div class="primary-patient-kpi"><span>${esc(label)}</span><b>${value}</b><small>${esc(note)}</small></div>`;
  const missing = summary.incompletePrimaryMonths;
  let html = `<section class="primary-patients-report" data-primary-patients-summary><h3>Первичные пациенты врача</h3>
    <div class="primary-patient-kpis">${tile("Первичных за месяц", fmtNum(current?.count), monthLabel(monthKey))}${tile("Доля от всех пациентов месяца", fmtPct(current?.share), current ? `${fmtNum(current.count)} из ${fmtNum(current.total)} пациентов` : "Загрузите отчёт «Пациенты по врачам»")}${tile(`Первичных за ${monthKey.slice(0, 4)} год`, fmtNum(summary.yearCount), `Январь — ${monthLabel(monthKey)}`)}</div>
    ${missing.length ? `<p class="notice blue">Годовой список неполный. Нет корректных данных первичности: ${esc(missing.map(monthLabel).join(", "))}. Пропуски не считаются нулевыми визитами.</p>` : ""}
    ${globalThis.klinvektReportPresentation.primarySourcesHtml(doctorPrimarySources(summary), monthLabel(monthKey), monthKey.slice(0, 4))}`;
  const breakdown = `<h3>Посещения первичных пациентов за год</h3><div class="primary-patient-kpis">${summary.buckets.map(bucket => tile(bucket.visits === 3 ? "3 и более посещений" : `${bucket.visits} ${bucket.visits === 1 ? "посещение" : "посещения"}`, `${fmtNum(bucket.count)} чел. · ${fmtPct(bucket.share)}`, "Доля от всех первичных в годовом списке")).join("")}</div>
    ${summary.unknownVisits ? `<p class="small muted">У ${fmtNum(summary.unknownVisits)} пациентов нет полного числа посещений. Они учтены в общем количестве первичных, но не отнесены к группам 1 / 2 / 3+.</p>` : ""}
    `;
  if (registry) {
    html += `<div data-primary-patient-register>
    <details class="primary-patients-details"><summary>Первичные за ${esc(monthLabel(monthKey))} · ${fmtNum(current?.patients.length)}</summary>
      <div class="primary-patients-scroll"><table class="data" id="tblPrimaryMonth"><thead><tr><th>ФИО пациента</th><th>Источник</th><th class="num">Посещений за месяц</th><th>Направлялся</th><th>Какие назначения</th></tr></thead><tbody>
      ${current ? current.patients.map(patient => `<tr><td>${esc(patient.name)}</td><td>${esc(patient.source || "Не указан")}</td><td class="num">${fmtNum(patient.visits)}</td><td>${primaryReferralText(patient.referral)}</td><td>${esc(primaryReferralItemsText(patient.referral) || "—")}</td></tr>`).join("") || '<tr><td colspan="5">Первичных пациентов в этом месяце нет.</td></tr>' : '<tr><td colspan="5">Загрузите месячный отчёт «Пациенты по врачам».</td></tr>'}</tbody></table></div></details>
    <details class="primary-patients-details"><summary>Все первичные за ${monthKey.slice(0, 4)} год · ${fmtNum(summary.patients.length)}</summary>
      <div class="primary-patients-scroll"><table class="data" id="tblPrimaryYear"><thead><tr><th>ФИО пациента</th><th>Источник</th><th>Первый месяц</th><th class="num">Посещений с первого месяца</th><th class="num">Выручка с первого месяца</th><th>Направлялся к другим специалистам</th></tr></thead><tbody>
      ${summary.patients.map(patient => `<tr><td>${esc(patient.name)}</td><td>${esc(patient.source || "Не указан")}</td><td>${esc(monthLabel(patient.firstMonth))}</td><td class="num">${patient.visits == null ? `${fmtNum(patient.observedVisits)} · неполные данные` : fmtNum(patient.visits)}</td><td class="num">${patient.revenue == null ? `${fmtMoney(patient.observedRevenue)} · неполные данные` : fmtMoney(patient.revenue)}</td><td>${primaryReferralText(patient.referral)}${patient.referral.status ? `<div class="small muted">${esc(primaryReferralItemsText(patient.referral))}</div>` : ""}</td></tr>`).join("") || '<tr><td colspan="6">Первичных пациентов в загруженных месяцах нет.</td></tr>'}</tbody></table></div></details></div>`;
  }
  return html + breakdown + globalThis.klinvektReportPresentation.reportHelpHtml(`<p>Первичный пациент впервые пришёл к выбранному врачу. Пациенты с источником «Пациент Якорной» учитываются как повторные. Посещения и выручка первичных считаются у этого врача с первого месяца пациента до ${esc(monthLabel(monthKey))} включительно.</p><p>В итогах 1 / 2 / 3+ учитывается и первое посещение. У тех, кто пришёл недавно, было меньше времени вернуться.</p><p>${esc(referralNote)}</p>`) + "</section>";
}
function dynamicsHtml(dyn, blkId, title, subtitle, noteKey, detailTailHtml = "", includeOutcome = true, baseHistory = null) {
  if (!dyn || dyn.months.length < 1) return "";
  const single = dyn.months.length < 2;
  const narrative = dynamicNarrativeValue(noteKey || `${blkId}|${dyn.months[dyn.months.length - 1]}`, dyn);
  let html = `<div class="card ${includeOutcome ? "dynamics-final-card" : "dynamics-history-card"}" id="${blkId}"><div class="vhead"><h3 class="mt0">📈 ${title}</h3><span>${blockBtn(blkId)}</span></div>
    <p class="small muted" style="margin-top:0">${subtitle}${single ? " Пока загружен один месяц — тренды появятся после загрузки следующего." : ""}</p>`;
  // панель графиков динамики (деньги / трафик / проценты / база)
  if (!single || baseHistory) {
    const hasBase = !baseHistory || baseHistory.series.some(series => series.values.some(Number.isFinite));
    const baseCaption = baseHistory ? SPECIALIZATION_BASE_TITLE : "Клиентская база";
    html += `<div class="grid cols-2 dynamics-charts" style="margin-bottom:12px">
      ${single ? "" : `
      <div><h3 class="small muted" style="margin:0 0 4px">ВЫРУЧКА ${copyBtn("copyChart", blkId + "_money", "PNG")}</h3><div class="chart-box"><canvas id="${blkId}_money"></canvas></div></div>
      <div><h3 class="small muted" style="margin:0 0 4px">ПАЦИЕНТЫ / ВИЗИТЫ ${copyBtn("copyChart", blkId + "_traffic", "PNG")}</h3><div class="chart-box"><canvas id="${blkId}_traffic"></canvas></div></div>
      <div><h3 class="small muted" style="margin:0 0 4px">ЛОЯЛЬНОСТЬ И ПЕРЕНАПРАВЛЕНИЯ, % ${copyBtn("copyChart", blkId + "_pct", "PNG")}</h3><div class="chart-box"><canvas id="${blkId}_pct"></canvas></div></div>
      `}
      <div><h3 class="small muted" style="margin:0 0 4px">КЛИЕНТСКАЯ БАЗА ${hasBase ? copyBtn("copyChart", blkId + "_base", "PNG") : ""}</h3>
        ${hasBase ? `<div class="chart-box"><canvas id="${blkId}_base" aria-label="${esc(baseCaption)}"></canvas></div>`
          : `<p class="small muted">${esc(baseCaption)}. Нет сопоставимых выгрузок.</p>`}</div>
    </div>`;
  }
  // таблица по месяцам: жирным зелёным — лучший месяц метрики, красным — худший
  const tblId = blkId + "_tbl";
  html += `<h3 class="small muted" style="margin:0 0 6px">ПОКАЗАТЕЛИ ПО МЕСЯЦАМ ${copyBtn("copyTable", tblId)}</h3>
    <p class="small muted" style="margin:0 0 6px">Ячейки: зелёным — лучший месяц, красным — худший. Мини-график: зелёный — последний месяц лучше среднего предыдущих месяцев с данными, красный — хуже, серый — без изменений или нет данных. Полностью отсутствующие месяцы сохраняются как пропуски.</p>
    <div class="dynamics-table-scroll"><table class="data dynamics-table" id="${tblId}"><tr><th>Метрика</th><th title="Цвет сравнивает последний месяц со средним предыдущих месяцев с данными">Тренд</th>${dyn.months.map(k => `<th class="num">${monthLabel(k)}</th>`).join("")}<th class="num" title="Изменение к предыдущему календарному месяцу">Δ к прошлому</th><th class="num" title="Изменение к среднему предыдущих показанных месяцев с данными, без текущего">Δ к среднему</th></tr>`;
  for (const row of dyn.rows) {
    if (blkId === "blkDyn" && row.key === "visits") continue;
    const nn = row.values.filter(v => v != null);
    const distinct = new Set(nn).size > 1;
    const bestV = distinct ? (row.lower ? Math.min(...nn) : Math.max(...nn)) : null;
    const worstV = distinct ? (row.lower ? Math.max(...nn) : Math.min(...nn)) : null;
    html += `<tr><td class="mname">${esc(row.name)}${dynamicsTargetBadges(row)}${row.percentLabel ? `<div class="small muted">${esc(row.percentLabel)}</div>` : ""}</td>
      <td>${sparkSvg(row)}</td>
      ${row.values.map((v, i) => {
        let st = i === row.values.length - 1 ? "font-weight:700;" : "";
        if (v != null && bestV != null && v === bestV) st += "font-weight:700;color:var(--good);";
        else if (v != null && worstV != null && v === worstV) st += "font-weight:700;color:var(--bad);";
        const percent = row.percentValues ? `<div class="small metric-percent" title="${esc(row.percentLabel)}" style="color:var(--text);font-weight:400">${row.percentValues[i] != null ? fmtPct(row.percentValues[i]) : "—"}</div>` : "";
        return `<td class="num" style="${st}">${v != null ? row.fmt(v) : '<span class="muted">·</span>'}${percent}</td>`;
      }).join("")}
      <td class="num">${deltaCell(row)}</td>
      <td class="num">${deltaCell(row, "avg")}<div class="small muted">${row.prevAvg != null ? `ср.: ${row.fmt(row.prevAvg)}` : "ср.: —"}</div></td></tr>`;
  }
  html += "</table></div>";
  html += detailTailHtml;
  if (includeOutcome) html += dynamicsOutcomeHtml(dyn, blkId, noteKey, narrative);
  return html; // карточку закрывает вызывающий (может добавить график)
}

/* Адаптивная шкала графика баллов: показывает различия, не обрезая крайние значения. */
function scoreAxisBounds(datasets) {
  const values = datasets
    .flatMap(ds => ds.data || [])
    .filter(v => v != null && Number.isFinite(Number(v)))
    .map(Number);
  if (!values.length) return { min: 0, max: 105, stepSize: 25 };

  const rawMin = Math.min(...values);
  const rawMax = Math.max(...values);
  const pad = Math.max(4, (rawMax - rawMin) * 0.08);
  let min = Math.max(0, Math.floor((rawMin - pad) / 5) * 5);
  let max = Math.ceil((rawMax + pad) / 5) * 5;

  if (max - min < 20) {
    const mid = (min + max) / 2;
    min = Math.max(0, Math.floor((mid - 10) / 5) * 5);
    max = Math.ceil((mid + 10) / 5) * 5;
  }
  return { min, max, stepSize: max - min <= 35 ? 5 : 10 };
}

function doctorVectorScoreChartHtml(vector, dynamics) {
  if (!DB.settings.showScores || !dynamics || dynamics.months.length < 2) return "";
  const canvasId = "chScore_" + vector;
  return `<div class="doctor-vector-score-history" data-vector-score-history="${vector}"><h3 class="small muted">ДИНАМИКА БАЛЛА ВЕКТОРА ${vector[1]} ЗА ${dynamics.months[0].slice(0, 4)} ГОД ${copyBtn("copyChart", canvasId, "PNG")}</h3>
    <div class="chart-box score-chart"><canvas id="${canvasId}"></canvas></div></div>`;
}

/* График одного вектора врача или его общего балла. */
function renderScoresChart(canvasId, months, getter, scoreMode) {
  const data = months.map(getter);
  if (!data.some(value => value != null)) return false;
  const total = scoreMode === "total";
  const color = total ? "#1c2333" : VEC_LINE_COLORS[scoreMode];
  const datasets = [{
    scoreMode,
    label: total ? "Общий балл" : "В" + scoreMode[1] + " " + VECTOR_META[scoreMode].name,
    data, borderColor: color, backgroundColor: color,
    borderWidth: total ? 3.5 : 2.2, pointRadius: total ? 4 : 3.5, spanGaps: false, tension: 0.25,
  }];
  const axis = scoreAxisBounds(datasets);
  chart(canvasId, {
    type: "line",
    data: { labels: months.map(monthLabel), datasets },
    options: {
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      layout: { padding: { top: 12, bottom: 8 } },
      plugins: {
        legend: { position: "bottom" },
        tooltip: { mode: "index", intersect: false },
        datalabels: {
          display: ctx => UI.showLabels && Number.isFinite(ctx.dataset.data[ctx.dataIndex]),
          align: ctx => ctx.dataIndex % 2 ? "bottom" : "top",
          offset: 6, clamp: true,
          color: ctx => ctx.dataset.borderColor || "#1c2333", font: { size: 11, weight: "700" },
          formatter: v => v != null ? fmtNum(v, 0) : "",
        },
      },
      scales: {
        y: {
          min: axis.min,
          max: axis.max,
          ticks: { stepSize: axis.stepSize },
          title: { display: true, text: "Баллы" },
        },
      },
    },
  });
  return true;
}

/* сворачивание подкатегорий в расшифровке В2 */
function toggleGroup(g) {
  UI.openGroups[g] = !UI.openGroups[g];
  const nestedRows = document.querySelectorAll(`[data-group-ancestors~="${g}"]`);
  if (nestedRows.length) {
    nestedRows.forEach(tr => {
      const ancestors = String(tr.dataset.groupAncestors || "").split(/\s+/).filter(Boolean);
      tr.style.display = ancestors.every(key => Boolean(UI.openGroups[key])) ? "" : "none";
    });
  } else {
    document.querySelectorAll(".grp-sub." + g).forEach(tr => { tr.style.display = UI.openGroups[g] ? "" : "none"; });
  }
  const tri = document.getElementById("tri_" + g);
  if (tri) tri.textContent = UI.openGroups[g] ? "▾" : "▸";
}
function expandGroups(open) {
  document.querySelectorAll("#tblGroups .grp-head").forEach(tr => {
    const g = tr.dataset.g;
    if (!!UI.openGroups[g] !== open) toggleGroup(g);
  });
}

function metricRow(name, valueStr, note) {
  return `<div class="metric-row"><span class="mname">${esc(name)}${note ? ` <span class="small">(${esc(note)})</span>` : ""}</span><span class="mval">${valueStr}</span></div>`;
}
function dyn(pct) {
  if (pct == null || isNaN(pct)) return '<span class="muted small">н/д</span>';
  const up = pct >= 0;
  return `<span class="delta ${up ? "up" : "down"}">${up ? "▲" : "▼"} ${fmtNum(Math.abs(pct), 1)}%</span>`;
}

/* Динамика клиентской базы для выбранного окна (12/36 мес.).
   Среднее с начала года считается только по месяцам, где загружено это же окно. */
function clientBaseDynamics(docId, endMk, windowMonths, summary = kbSummary) {
  const prevKey = prevMonthKey(endMk, 1);
  const prev = summary(docId, prevKey, windowMonths);
  const year = endMk.slice(0, 4);
  const groups = ["active", "loyalSleep", "newRisk", "lost"];
  const months = calendarMonthKeys(`${year}-01`, endMk);
  const ytd = months
    .map(k => summary(docId, k, windowMonths))
    .filter(Boolean);
  const mean = values => {
    const xs = values.filter(v => v != null && !isNaN(v));
    return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
  };
  return {
    prevKey, prev, year, months, ytdCount: ytd.length,
    avgTotal: mean(ytd.map(x => x.total)),
    avgGroupPct: Object.fromEntries(groups.map(group => [
      group,
      mean(ytd.map(x => x.groupAvailable[group] ? clientBaseGroupPct(x, group) : null)),
    ])),
  };
}

/* Стрелка показывает фактическое направление. Цвет показывает качество:
   рост базы и снижение доли потерь — зелёные. */
function kbTrendMarkup(current, baseline, lowerBetter, mode) {
  if (current == null || isNaN(current) || baseline == null || isNaN(baseline)) return '<span class="kb-trend na">н/д</span>';
  let delta;
  if (mode === "relative") {
    if (Number(baseline) === 0) return '<span class="kb-trend na">н/д</span>';
    delta = (Number(current) - Number(baseline)) / Math.abs(Number(baseline)) * 100;
  } else {
    delta = Number(current) - Number(baseline);
  }
  if (Math.abs(delta) < 0.0001) return '<span class="kb-trend flat">• без изменений</span>';
  const improved = lowerBetter ? delta < 0 : delta > 0;
  const arrow = delta > 0 ? "▲" : "▼";
  const value = mode === "relative" ? fmtNum(Math.abs(delta), 1) + "%" : fmtNum(Math.abs(delta), 1) + " п.п.";
  return `<span class="kb-trend ${improved ? "good" : "bad"}">${arrow} ${value}</span>`;
}

/* Универсальная история метрики врача: предыдущий календарный месяц и
   среднее по доступным месяцам с января по выбранный месяц включительно. */
function doctorMetricDynamics(docId, endMk, getValue) {
  const prevKey = prevMonthKey(endMk, 1);
  const valueAt = key => {
    if (!doctorHasDashboardData(docId, key)) return null;
    const rr = computeMetrics(docId, key);
    if (!rr) return null;
    const value = getValue(rr, key);
    return value == null || isNaN(value) ? null : Number(value);
  };
  const prev = valueAt(prevKey);
  const year = endMk.slice(0, 4);
  const months = calendarMonthKeys(`${year}-01`, endMk);
  const calendarValues = months.map(valueAt);
  const values = calendarValues.filter(v => v != null);
  return {
    prevKey, prev, year, months, values: calendarValues, count: values.length,
    avg: values.length ? values.reduce((a, b) => a + b, 0) / values.length : null,
  };
}

function metricTrendMarkup(current, baseline, lowerBetter, mode, unit, digits) {
  if (current == null || isNaN(current) || baseline == null || isNaN(baseline)) return '<span class="kb-trend na">н/д</span>';
  let delta;
  if (mode === "relative") {
    if (Number(baseline) === 0) return '<span class="kb-trend na">н/д</span>';
    delta = (Number(current) - Number(baseline)) / Math.abs(Number(baseline)) * 100;
  } else {
    delta = Number(current) - Number(baseline);
  }
  if (Math.abs(delta) < 0.0001) return '<span class="kb-trend flat">• без изменений</span>';
  const improved = lowerBetter ? delta < 0 : delta > 0;
  const arrow = delta > 0 ? "▲" : "▼";
  const suffix = mode === "relative" ? "%" : (mode === "pp" ? " п.п." : (unit || ""));
  return `<span class="kb-trend ${improved ? "good" : "bad"}">${arrow} ${fmtNum(Math.abs(delta), digits == null ? 1 : digits)}${suffix}</span>`;
}

function metricHistoryMarkup(current, history, mode, unit, digits, formatter, lowerBetter) {
  const fmt = formatter || (v => fmtNum(v, digits == null ? 1 : digits));
  return `<div class="metric-history">
    ${current == null || isNaN(current) ? '<div class="metric-history-note">За выбранный месяц текущего значения нет. Ниже показана только история других месяцев.</div>' : ""}
    <div class="metric-history-row"><span>К прошлому месяцу</span><div class="metric-history-result">${metricTrendMarkup(current, history.prev, !!lowerBetter, mode, unit, digits)}<div class="metric-history-meta">${history.prev != null ? `${monthLabel(history.prevKey)}: ${fmt(history.prev)}` : `нет данных за ${monthLabel(history.prevKey)}`}</div></div></div>
    <div class="metric-history-row"><span>К среднему с начала ${history.year} года</span><div class="metric-history-result">${metricTrendMarkup(current, history.avg, !!lowerBetter, mode, unit, digits)}<div class="metric-history-meta">${history.avg != null ? `среднее за ${history.count} мес.: ${fmt(history.avg)}` : "нет данных"}</div></div></div>
  </div>`;
}

function metricGoalText(target, formatter) {
  if (target == null || target === "" || isNaN(target) || Number(target) <= 0) return "цель не установлена";
  return "цель ≥ " + formatter(Number(target));
}

function doctorGoalsSource(docId) {
  const doctor = DB.doctors[docId];
  if (doctor && doctor.metricSettings) return "индивидуальные цели";
  const specializationName = resolvedSpecializationName(docId);
  const departmentName = resolvedDepartmentName(docId);
  const specialization = specializationName && DB.settings.depts ? DB.settings.depts[specializationName] : null;
  if (specializationName && !(specialization && specialization.inheritGoals === true)) return `специализация «${specializationName}»`;
  return `отделение «${departmentName}»`;
}

function doctorGoalValue(key, value) {
  if (["revenue", "avgCheck"].includes(key)) return fmtMoney(value);
  if (key === "rating") return fmtNum(value, 2) + " / 5";
  if (key === "reviews") return fmtNum(value) + " шт.";
  return fmtPct(value);
}

const DOCTOR_GOAL_VECTORS = {
  revenue: "v1", avgCheck: "v1",
  hwShare: "v2",
  crossShare: "v3", nazConv: "v3",
  akbShare: "v4", riskShare: "v4", churn: "v4",
  schedLoad: "v5", pervichka: "v5", ownRecords: "v5", courseIdx: "v5",
  rating: "v6", nps: "v6", reviews: "v6",
};

function doctorGoalFact(key, result, profile) {
  if (!result) return null;
  const base = selectedClientBaseSummary(result, profile);
  const naz = result.cross && result.cross.naz
    ? (result.cross.naz[UI.nazSlice] || result.cross.naz[1] || result.cross.naz[3])
    : null;
  switch (key) {
    case "revenue": return result.econ ? result.econ.sales : null;
    case "avgCheck": return result.econ ? result.econ.avgClient : null;
    case "hwShare": return result.product ? result.product.expertShare : null;
    case "crossShare": return result.cross ? result.cross.crossShare : null;
    case "nazConv": return naz && naz.totals && naz.totals.valid !== false ? naz.totals.conv : null;
    case "akbShare": return base ? base.activeBasePct : null;
    case "riskShare": return base ? base.riskShare : null;
    case "churn": return result.akb ? result.akb.churn36 : null;
    case "schedLoad": return result.loyalty && result.loyalty.sched ? result.loyalty.sched.pct : null;
    case "pervichka": {
      const pv = result.loyalty && result.loyalty.pvSlices ? result.loyalty.pvSlices[profile.pervichkaM || 3] : null;
      return pv && pv.valid !== false ? pv.pct : null;
    }
    case "ownRecords": return result.loyalty && result.loyalty.ownRec ? result.loyalty.ownRec.pct : null;
    case "courseIdx": return result.loyalty ? result.loyalty.courseIdx : null;
    case "rating": return result.rep ? result.rep.avgRating : null;
    case "nps": return result.rep ? result.rep.nps : null;
    case "reviews": return result.rep ? result.rep.reviews : null;
    default: return null;
  }
}

function doctorGoalState(fact, target, lower = false) {
  if (target == null || target === "" || isNaN(target) || Number(target) <= 0 || fact == null || isNaN(fact)) return "goal-na";
  const value = Number(fact);
  const goal = Number(target);
  if (lower) {
    if (value <= goal) return "goal-good";
    if (value <= goal * 1.2) return "goal-warn";
    return "goal-bad";
  }
  if (value >= goal) return "goal-good";
  if (value >= goal * 0.8) return "goal-warn";
  return "goal-bad";
}

function doctorGoalsSummaryHtml(docId, profile, standalone = true, result = null) {
  const benchmarks = profile && profile.scoring ? profile.scoring.benchmarks : {};
  const lowerGoals = new Set(["riskShare", "churn"]);
  const goals = scoringBenchmarkDefs(profile).map(([key, label]) => ({
    key,
    label,
    value: benchmarks[key],
    vector: DOCTOR_GOAL_VECTORS[key],
    fact: doctorGoalFact(key, result, profile),
  }));
  const goalColumns = ["v1", "v2", "v3", "v4", "v5", "v6"].map(vector => ({
    vector,
    goals: goals.filter(goal => goal.vector === vector),
  }));
  const body = goals.length
    ? `<div class="doctor-goals-grid">${goalColumns.map(column => {
      const vector = column.vector;
      const vectorEnabled = !profile.scoring || !profile.scoring.enabled || profile.scoring.enabled[vector] !== false;
      return `<section class="doctor-goals-vector-column" data-goal-vector="${esc(vector)}">
        <div class="doctor-goals-vector-head ${vector}" title="${vectorEnabled ? "" : "Вектор не входит в общий балл"}">
          <b>В${vector[1]}${vectorEnabled ? "" : "*"}</b><span>${esc(VECTOR_META[vector].name)}</span>
        </div>
        <div class="doctor-goals-vector-items">${column.goals.map(goal => {
          const lower = lowerGoals.has(goal.key);
          const hasTarget = goal.value != null && goal.value !== "" && !isNaN(goal.value) && Number(goal.value) > 0;
          const state = doctorGoalState(goal.fact, goal.value, lower);
          const factText = goal.fact == null || isNaN(goal.fact) ? "нет данных" : doctorGoalValue(goal.key, Number(goal.fact));
          return `<div class="doctor-goal-item ${state}" data-goal-key="${esc(goal.key)}" data-goal-vector="${esc(vector)}">
            <div class="doctor-goal-title"><span>${esc(goal.label)}</span></div>
            <div class="doctor-goal-target">Цель: <b>${hasTarget ? `${lower ? "≤" : "≥"} ${doctorGoalValue(goal.key, Number(goal.value))}` : "не задана"}</b></div>
            <div class="doctor-goal-fact">Факт: <strong>${factText}</strong></div>
          </div>`;
        }).join("")}</div>
      </section>`;
    }).join("")}</div>`
    : '<p class="small muted" style="margin:0">Для врача цели пока не установлены.</p>';
  return `<div ${standalone ? 'id="doctorGoalsSummary" ' : ""}class="${standalone ? "card " : ""}doctor-goals-summary">
    <div class="doctor-goals-head"><h3>🎯 Цели врача</h3><span class="badge info">${esc(doctorGoalsSource(docId))}</span></div>
    ${body}
  </div>`;
}

function metricHighlight(title, valueHtml, sub, state, goalText, historyHtml) {
  return `<div class="metric-highlight ${state || "goal-plain"}">
    <div class="metric-title">${esc(title)}</div>
    <div class="metric-main">${valueHtml}</div>
    <div class="metric-sub">${esc(sub || "")}</div>
    <div class="metric-goal">${esc(goalText || "")}</div>
    ${historyHtml || ""}
  </div>`;
}

function mobilePublicationText(value, fallback = "—") {
  if (value == null || value === "") return fallback;
  return String(value);
}

function mobilePublicationMetric(label, value, note = "", target = "", state = "neutral") {
  const metric = { label: mobilePublicationText(label), value: mobilePublicationText(value), state };
  if (note) metric.note = mobilePublicationText(note);
  if (target) metric.target = mobilePublicationText(target);
  return metric;
}

function mobilePublicationDelta(current, previous, digits = 1, suffix = "") {
  if (!Number.isFinite(current) || !Number.isFinite(previous)) return "—";
  const delta = current - previous;
  return `${delta > 0 ? "+" : ""}${fmtNum(delta, digits)}${suffix}`;
}

function mobilePublicationPercentChange(value) {
  if (!Number.isFinite(value)) return "—";
  return `${value > 0 ? "+" : ""}${fmtNum(value, 1)}%`;
}

// Та же календарная база и среднее с начала года, что в metricHistoryMarkup().
function mobilePublicationMetricHistory(doctorId, monthKey, getValue, mode, formatter, digits = 1, unit = "") {
  const current = getValue(computeMetrics(doctorId, monthKey), monthKey);
  const history = doctorMetricDynamics(doctorId, monthKey, getValue);
  const comparison = (label, baseline, value) => {
    const valid = Number.isFinite(current) && Number.isFinite(baseline) && (mode !== "relative" || baseline !== 0);
    const delta = valid ? (mode === "relative" ? (current - baseline) / Math.abs(baseline) * 100 : current - baseline) : null;
    return {
      label, value,
      delta: delta == null ? "н/д" : Math.abs(delta) < 0.0001 ? "без изменений"
        : `${delta > 0 ? "+" : ""}${fmtNum(delta, digits)}${mode === "relative" ? "%" : mode === "pp" ? " п.п." : unit}`,
      state: delta == null || Math.abs(delta) < 0.0001 ? "neutral" : delta > 0 ? "good" : "bad",
    };
  };
  return [
    comparison("К прошлому месяцу", history.prev, history.prev == null ? `нет данных за ${monthLabel(history.prevKey)}` : `${monthLabel(history.prevKey)}: ${formatter(history.prev)}`),
    comparison(`К среднему с начала ${history.year} года`, history.avg, history.avg == null ? "нет данных" : `среднее за ${history.count} мес.: ${formatter(history.avg)}`),
  ];
}

function mobilePublicationScore(result, vectorKey = null) {
  if (!result || !result.scores) return null;
  const value = vectorKey ? result.scores.vec[vectorKey] : result.scores.total;
  return Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value))) : null;
}

function mobilePublicationScoreCoverage(result, vectorKey = null) {
  if (!result || !result.scores) return null;
  const value = vectorKey ? result.scores.vectorCoverage && result.scores.vectorCoverage[vectorKey] : result.scores.coveragePct;
  return Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value * 10) / 10)) : null;
}

function mobilePublicationBenchmark(benchmarks, key) {
  const raw = benchmarks ? benchmarks[key] : null;
  if (raw == null || raw === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function mobilePublicationState(value, target, lowerIsBetter = false) {
  if (!Number.isFinite(value) || !Number.isFinite(target)) return "neutral";
  const achieved = lowerIsBetter ? value <= target : value >= target;
  return achieved ? "good" : "warn";
}

function mobilePublicationChart(id, title, type, labels, series, unit = "") {
  const datasets = series.map(item => ({
    ...item, values: item.values.map(value => Number.isFinite(value) ? value : null),
  })).filter(item => item.values.some(value => value != null));
  return labels.length && datasets.length ? { id, title, type, labels, series: datasets, unit } : null;
}

function mobilePublicationPie(id, title, entries, unit = "") {
  const positive = entries.filter(item => Number.isFinite(item[1]) && item[1] > 0);
  return mobilePublicationChart(id, title, "donut", positive.map(item => item[0]), [{
    label: title, values: positive.map(item => item[1]), colors: positive.map(item => item[2] || "#2563eb"),
  }], unit);
}

function mobilePublicationAppointmentTree(slice) {
  const roots = new Map();
  const keys = ["assigned", "done", "soldQ", "resultQ"];
  const groups = slice.sourceGroups && slice.sourceGroups.length ? slice.sourceGroups
    : REF_TYPES.filter(type => slice.byType && slice.byType[type]).map(type => ({ ...slice.byType[type], path: [type] }));
  for (const group of groups) {
    if (!keys.some(key => group[key])) continue;
    let siblings = roots;
    let node;
    const parts = Array.isArray(group.path) && group.path.length ? group.path : ["Без группы"];
    for (const part of parts) {
      if (!siblings.has(part)) siblings.set(part, { label: String(part), children: new Map(), items: new Map(), assigned: 0, done: 0, soldQ: 0, resultQ: 0 });
      node = siblings.get(part);
      keys.forEach(key => { node[key] += Number(group[key] || 0); });
      siblings = node.children;
    }
    for (const [name, item] of Object.entries(group.items || {})) {
      if (!keys.some(key => item[key])) continue;
      if (!node.items.has(name)) node.items.set(name, { label: name, assigned: 0, done: 0, soldQ: 0, resultQ: 0 });
      keys.forEach(key => { node.items.get(name)[key] += Number(item[key] || 0); });
    }
  }
  const values = node => [fmtNum(node.assigned), fmtNum(node.done), fmtNum(node.soldQ),
    validNaznachCounts(node) && node.assigned > 0 ? fmtPct(node.resultQ / node.assigned * 100) : "—"];
  const visit = nodes => [...nodes.values()].map(node => ({
    label: node.label, values: values(node),
    children: [...visit(node.children), ...[...node.items.values()].map(item => ({ label: item.label, values: values(item) }))],
  }));
  return [...visit(roots), { label: "Итого", values: values(slice.totals) }];
}

function mobilePublicationHistoryCharts(doctorId, monthKey, dynamics) {
  const profile = profileForDoctor(doctorId);
  const row = key => dynamics.rows.find(item => item.key === key);
  const score = (month, key) => {
    const scores = dynamics.results[month]?.scores;
    const value = key ? scores?.vec[key] : scores?.total;
    return Number.isFinite(value) ? value : null;
  };
  const line = (id, title, definitions, unit) => mobilePublicationChart(id, title, "line", dynamics.months.map(monthLabel),
    definitions.map(([key, label, color]) => ({ label: row(key)?.name || label, color, values: row(key) ? row(key).values : dynamics.months.map(() => null) })), unit);
  const charts = [
    line("money", "Выручка по месяцам", [["sales", "Собственная выручка", "#2563eb"], ["withRef", "С перенаправлениями", "#7c3aed"]], "₽"),
    line("traffic", "Визиты и пациенты", [["visits", "Визиты", "#2563eb"], ["patients", "Пациенты", "#16a34a"]], "чел. / виз."),
    line("rates", "Загрузка и конверсии", [["sched", "Загрузка расписания", "#d97706"], ["perv", "Первичка", "#2563eb"], ["cross", "Доля выручки от перенаправлений", "#16a34a"], ["nazConv", "Конверсия назначений", "#db2777"]], "%"),
    line("base", "Клиентская база по месяцам", [["akb", "Активная база", "#16a34a"], ["lost", "Потерянные", "#dc2626"]], "чел."),
    mobilePublicationChart("scores", "Баллы по векторам", "line", dynamics.months.map(monthLabel), [
      { label: "Общий балл", color: "#1c2333", values: dynamics.months.map(month => score(month)) },
      ...["v1", "v2", "v3", "v4", "v5", "v6"].map(key => ({ label: `В${key[1]} ${VECTOR_META[key].name}`, color: VEC_LINE_COLORS[key], values: dynamics.months.map(month => score(month, key)) })),
    ], "баллов"),
  ];
  // История структуры: те же агрегаты выработки, только до выбранного месяца.
  const months = dynamics.months;
  const summaries = months.map(key => vyrabotkaSummary(doctorId, key));
  const groups = [...new Set([...Object.keys(profile.groups || {}), ...summaries.flatMap(item => Object.keys(item && item.byGroup || {}))])];
  charts.push(mobilePublicationChart("revenue-structure", "Структура выручки по месяцам", "mirror", months.map(monthLabel), [
    ...groups.map(name => ({ label: name, color: groupColor(profile, name), side: "own", values: summaries.map(item => item ? Number(item.byGroup[name] && item.byGroup[name].s || 0) : null) })).filter(item => item.values.some(value => value !== null && value !== 0)),
    { label: "Выручка от перенаправлений", color: "#334155", side: "ref", values: summaries.map(item => item ? Number(item.refIncludedSum || 0) : null) },
  ], "₽"));
  return charts.filter(Boolean);
}

function mobilePublicationGoals(doctorId, result, profile) {
  const benchmarks = profile && profile.scoring ? profile.scoring.benchmarks || {} : {};
  const lowerGoals = new Set(["riskShare", "churn"]);
  return scoringBenchmarkDefs(profile).map(([key, title]) => {
    const vector = DOCTOR_GOAL_VECTORS[key];
    const fact = doctorGoalFact(key, result, profile);
    const targetValue = mobilePublicationBenchmark(benchmarks, key);
    const hasTarget = targetValue != null;
    const lower = lowerGoals.has(key);
    const target = hasTarget ? `${lower ? "≤" : "≥"} ${doctorGoalValue(key, targetValue)}` : "не задана";
    const factText = Number.isFinite(fact) ? doctorGoalValue(key, fact) : "нет данных";
    let progress = 0;
    if (hasTarget && Number.isFinite(fact)) {
      progress = lower
        ? (fact <= targetValue ? 100 : targetValue / Math.max(fact, 0.000001) * 100)
        : fact / targetValue * 100;
    }
    const state = doctorGoalState(fact, targetValue, lower).replace(/^goal-/, "");
    return {
      key, vector, title, target, fact: factText, hasTarget,
      description: `Цель: ${target} · Факт: ${factText}`,
      progress: Math.max(0, Math.min(100, Math.round(progress))),
      state: state === "na" ? "neutral" : state,
    };
  });
}

function mobilePublicationDynamics(doctorId, monthKey) {
  const dynamics = computeDoctorDynamics(doctorId, monthKey);
  if (!dynamics || !dynamics.months.length || !dynamics.rows.length) return null;
  const narrative = typeof dynamicNarrativeValue === "function"
    ? dynamicNarrativeValue(`doctor|${monthKey}|${doctorId}`, dynamics)
    : { text: "", manual: false };
  const insight = row => typeof dynamicsMetricComment === "function"
    ? dynamicsMetricComment(row)
    : row.name;
  return {
    columns: dynamics.months.map(monthLabel),
    rows: dynamics.rows.map(row => ({
      key: row.key,
      label: row.name,
      values: row.values.map(value => value == null ? "·" : row.fmt(value)),
      delta: mobilePublicationPercentChange(row.delta),
      averageDelta: mobilePublicationPercentChange(row.deltaAvg),
      target: row.target != null && row.target !== "" && Number.isFinite(Number(row.target))
        ? `${row.lower ? "≤" : "≥"} ${row.fmt(Number(row.target))}`
        : "",
      state: row.improving === true ? "good" : row.improving === false ? "bad" : "neutral",
    })),
    growth: dynamics.growth.slice(0, 8).map(insight),
    risk: dynamics.risk.slice(0, 8).map(insight),
    conclusion: narrative.text || "",
    conclusionManual: Boolean(narrative.manual),
    charts: mobilePublicationHistoryCharts(doctorId, monthKey, dynamics),
  };
}

function mobilePublicationCommentTitle(blockKey) {
  const labels = {
    "doctor.overview": "Общий балл и ключевые показатели",
    "doctor.block-2": "Цели и основные показатели",
    "doctor.client-base": "Клиентская база",
    "doctor.revenue": "Структура выручки",
    "doctor.appointments": "Назначения и направления",
    "doctor.dynamics": "Динамика, точки роста и риска",
  };
  return labels[blockKey] || "Раздел отчёта";
}

function mobilePublicationComments(comments, doctorId, monthKey) {
  const order = ["doctor.overview", "doctor.block-2", "doctor.client-base", "doctor.revenue", "doctor.appointments", "doctor.dynamics"];
  return (Array.isArray(comments) ? comments : [])
    .filter(comment => comment
      && comment.scopeType === "doctor"
      && String(comment.scopeId) === String(doctorId)
      && comment.periodKey === monthKey
      && comment.status !== "archived"
      && String(comment.bodyText || "").trim())
    .map(comment => ({
      blockKey: String(comment.blockKey || ""),
      title: mobilePublicationCommentTitle(String(comment.blockKey || "")),
      text: String(comment.bodyText).trim(),
      author: String(comment.authorName || "Администратор"),
      updatedAt: String(comment.updatedAt || ""),
    }))
    .sort((first, second) => {
      const firstIndex = order.indexOf(first.blockKey);
      const secondIndex = order.indexOf(second.blockKey);
      return (firstIndex < 0 ? order.length : firstIndex) - (secondIndex < 0 ? order.length : secondIndex);
    });
}

function mobilePublicationReferralSection(result, profile) {
  const refRows = Object.entries(result.cross.refByType || {})
    .filter(([, item]) => item && (item.q || item.s || item.includedS))
    .map(([type, item]) => [
      type,
      fmtNum(item.q),
      fmtMoney(item.s),
      fmtMoney(item.includedS == null ? item.s : item.includedS),
    ]);
  const workTotal = Object.values(result.cross.refByType || {}).reduce((sum, item) => sum + Number(item && item.s || 0), 0);
  const creditedTotal = result.cross.refSum == null ? workTotal : result.cross.refSum;
  const target = mobilePublicationBenchmark(profile.scoring && profile.scoring.benchmarks, "crossShare");
  return {
    title: "Выполненные направления",
    note: "Источник выручки — отчёт «Выработка»; персональные строки и пациенты в мобильный файл не включаются.",
    metrics: [
      mobilePublicationMetric("Выполнено по выработке", fmtMoney(workTotal)),
      mobilePublicationMetric("Учтено в перенаправлениях", fmtMoney(creditedTotal), "по правилам профиля", "", "good"),
      mobilePublicationMetric("Выручка с перенаправлениями", fmtMoney(result.econ.revenueWithRef), "", "", "good"),
      mobilePublicationMetric("Доля выручки", fmtPct(result.cross.crossShare), "", Number.isFinite(target) && target > 0 ? `цель ≥ ${fmtPct(target)}` : "", mobilePublicationState(result.cross.crossShare, target)),
    ],
    columns: ["Тип", "Штук", "Выполнено", "Учтено"],
    rows: refRows,
    charts: [mobilePublicationPie("referrals", "Структура выполненных направлений", REF_TYPES.map((name, index) => [name, result.cross.refByType?.[name]?.s, ["#db2777", "#d97706", "#0d9488", "#2563eb", "#94a3b8"][index]]), "₽")].filter(Boolean),
  };
}

const focusTableColumns = ["Наименование услуги", "Назначено, шт", "Назначено, ₽", "Выполнено + продано, шт", "Сумма продаж, ₽"];

function focusTableRow(name, item) {
  return [name, fmtNum(item?.assigned || 0), fmtMoney(item?.assignedSum), fmtNum(item?.resultQ || 0), fmtMoney(item?.soldSum)];
}

function focusTableHtml(focus, names, id = "") {
  const cells = (values, tag) => values.map((value, i) => `<${tag}${i ? ' class="num"' : ''}>${esc(value)}</${tag}>`).join("");
  return `<table class="data"${id ? ` id="${id}"` : ""}><tr>${cells(focusTableColumns, "th")}</tr>
    ${names.map(name => `<tr>${cells(focusTableRow(name, focus.items[name]), "td")}</tr>`).join("")}
    <tr style="font-weight:700">${cells(focusTableRow("Итого по фокусам", focus), "td")}</tr></table>
    <p class="small muted">Сумма продаж из отчёта «Назначения» не включает услуги, выполненные без продажи. Прочерк означает, что сумма не указана.</p>`;
}

function mobilePublicationAppointmentSections(result, profile, windowMonths) {
  const slice = result.cross.naz && result.cross.naz[windowMonths];
  if (!slice) {
    return [mobilePublicationReferralSection(result, profile), {
      title: "Конверсия назначений",
      metrics: [mobilePublicationMetric("Данные", "Нет точной выгрузки", `окно ${windowMonths} мес.`)],
    }];
  }
  const target = mobilePublicationBenchmark(profile.scoring && profile.scoring.benchmarks, "nazConv");
  const sourceRows = Array.isArray(slice.sourceGroups) && slice.sourceGroups.length
    ? slice.sourceGroups.map(group => {
      const assigned = Number(group.assigned || 0);
      const resultQty = Number(group.resultQ || 0);
      const name = [...(group.path || []), group.name || ""].filter(Boolean).join(" / ") || "Без группы";
      return [name, fmtNum(assigned), fmtNum(group.done), fmtNum(group.soldQ), assigned ? fmtPct(resultQty / assigned * 100) : "—"];
    })
    : REF_TYPES.map(type => [type, slice.byType && slice.byType[type]])
      .filter(([, item]) => item && (item.assigned || item.done || item.soldQ))
      .map(([type, item]) => [type, fmtNum(item.assigned), fmtNum(item.done), fmtNum(item.soldQ), fmtPct(item.conv)]);
  const focusItems = slice.focus?.items || {};
  const focusNames = new Set([...(profile.crossFocus?.items || []).map(item => item.name), ...Object.keys(focusItems)]);
  const focusRows = [...focusNames].map(name => focusTableRow(name, focusItems[name]));
  return [
    {
      title: "Фокусы междисциплинарного подхода",
      metrics: slice.focus?.park ? [mobilePublicationMetric("Позиций выполнено", `${fmtNum(slice.focus.used)} из ${fmtNum(slice.focus.park)}`)] : [],
      columns: focusTableColumns,
      rows: focusRows.length ? focusRows : [["Нет настроенных фокусов", "—", "—", "—", "—"]],
      charts: [
        mobilePublicationPie("focus-assigned", "Назначено по фокусам", Object.entries(focusItems).map(([name, item]) => [name, item.assigned, crossFocusColor(profile, name)]), "шт."),
        mobilePublicationPie("focus-result", "Выполнено + продано по фокусам", Object.entries(focusItems).map(([name, item]) => [name, item.resultQ, crossFocusColor(profile, name)]), "шт."),
      ].filter(Boolean),
    },
    mobilePublicationReferralSection(result, profile),
    {
      title: `Конверсия назначений · ${windowMonths} мес.`,
      metrics: [
        mobilePublicationMetric("Назначено", fmtNum(slice.totals.assigned)),
        mobilePublicationMetric("Выполнено", fmtNum(slice.totals.done)),
        mobilePublicationMetric("Продано", fmtNum(slice.totals.soldQ)),
        mobilePublicationMetric("Результат", fmtNum(slice.totals.resultQ), "выполнено + продано", "", "good"),
        mobilePublicationMetric("Конверсия", fmtPct(slice.totals.conv), "", Number.isFinite(target) && target > 0 ? `цель ≥ ${fmtPct(target)}` : "", mobilePublicationState(slice.totals.conv, target)),
      ],
    },
    {
      title: "Детали назначений",
      columns: ["Группа", "Назначено", "Выполнено", "Продано", "Конверсия"],
      rows: sourceRows.length ? sourceRows : [["Нет сгруппированных данных", "—", "—", "—", "—"]],
      tree: mobilePublicationAppointmentTree(slice),
      note: slice.sourceGroups && slice.sourceGroups.length ? "Раскройте вид услуги, затем группу и номенклатуру. Итоги родительских групп включают все вложенные позиции." : "В исходной выгрузке нет иерархии 1С: показаны типы направлений и номенклатура.",
    },
  ];
}

function mobilePublicationClientWindows(result, profile, doctorId, monthKey) {
  const groupOrder = ["active", "loyalSleep", "newRisk", "lost"];
  return (result.akb.availableWins || []).map(windowMonths => {
    const base = reportClientBaseSummary(doctorId, monthKey, windowMonths);
    if (!base) return null;
    const rows = groupOrder.filter(group => base.groupAvailable[group]).map(group => [
      clientBaseGroupLabel(group),
      `${fmtNum(base.seg[group])} чел.`,
      fmtPct(clientBaseGroupPct(base, group)),
      clientBaseGroupDescription(base, group),
    ]);
    return {
      id: String(windowMonths),
      label: Number(windowMonths) === 36 ? "3 года" : `${windowMonths} мес.`,
      period: `${periodStr(base.period)} · точное окно ${windowMonths} мес.`,
      methodologyId: "report-partition-v1",
      sections: [
        {
          title: "Объём базы",
          note: "Каждый пациент относится ровно к одной из четырёх групп. Показаны только агрегаты.",
          metrics: [
            mobilePublicationMetric("Общая база", `${fmtNum(base.total)} чел.`, "уникальные пациенты"),
            mobilePublicationMetric("Визиты", fmtNum(base.visits), "за окно анализа"),
            mobilePublicationMetric("Активная база", fmtPct(base.activeBasePct), `${fmtNum(base.seg.active)} чел.`, "ключевой показатель", "good"),
            mobilePublicationMetric("Потерянные", fmtPct(base.lostPct), `${fmtNum(base.seg.lost)} чел.`, "чем ниже, тем лучше", "warn"),
          ],
        },
        {
          title: "Группы клиентской базы",
          note: "Процент каждой группы считается от общей базы выбранного окна.",
          columns: ["Группа", "Пациенты", "Доля", "Условие"],
          rows: rows.length ? rows : [["Нет доступных групп", "—", "—", "—"]],
          charts: [mobilePublicationChart("segments", "Группы клиентской базы", "bar", ["Общая база", ...groupOrder.filter(group => base.groupAvailable[group]).map(clientBaseGroupLabel)], [{
            label: "Пациенты", values: [base.total, ...groupOrder.filter(group => base.groupAvailable[group]).map(group => base.seg[group])],
            colors: ["#2563eb", ...groupOrder.filter(group => base.groupAvailable[group]).map(group => ({ active: "#afe7e9", loyalSleep: "#64748b", newRisk: "#fbbf24", lost: "#a80000" })[group])],
          }], "чел.")].filter(Boolean),
        },
      ],
    };
  }).filter(Boolean);
}

function buildMobilePublicationPeriod(doctorId, monthKey, result, previousResult, comments = [], { includeDynamics = true } = {}) {
  const profile = profileForDoctor(doctorId);
  const product = result.product;
  const ownRevenue = Number(result.extras && result.extras.vy && result.extras.vy.ownSum || result.econ.sales || 0);
  const revenueGroupNames = product
    ? [...new Set([...Object.keys(profile.groups || {}), ...Object.keys(product.byGroup || {})])]
    : [];
  const categoryRows = [];
  const categoryTree = [];
  for (const name of revenueGroupNames) {
    const item = product && product.byGroup ? product.byGroup[name] : null;
    if (!item || (!item.q && !item.s)) continue;
    categoryRows.push([`${name} · итого`, fmtNum(item.q), fmtMoney(item.s), ownRevenue ? fmtPct(item.s / ownRevenue * 100) : "—"]);
    const subs = Object.entries(item.subs || {}).filter(([, entry]) => entry && (entry.q || entry.s)).sort((a, b) => b[1].s - a[1].s);
    categoryTree.push({ label: name, values: [fmtNum(item.q), fmtMoney(item.s), ownRevenue ? fmtPct(item.s / ownRevenue * 100) : "—"],
      children: subs.length === 1 && subs[0][0] === "—" ? [] : subs.map(([label, entry]) => ({ label, values: [fmtNum(entry.q), fmtMoney(entry.s), ownRevenue ? fmtPct(entry.s / ownRevenue * 100) : "—"] })),
    });
    for (const [subName, subItem] of Object.entries(item.subs || {}).sort((first, second) => Number(second[1].s || 0) - Number(first[1].s || 0))) {
      if (subName === "—" || !subItem || (!subItem.q && !subItem.s)) continue;
      categoryRows.push([`↳ ${subName}`, fmtNum(subItem.q), fmtMoney(subItem.s), ownRevenue ? fmtPct(subItem.s / ownRevenue * 100) : "—"]);
    }
  }
  const expertRows = product ? Object.entries(product.expert || {})
    .filter(([, item]) => item && (item.q || item.s))
    .map(([name, item]) => [name, fmtNum(item.q), fmtMoney(item.s)]) : [];
  const coreExpertNames = new Set((profile.expertise.items || []).filter(item => item.core !== false).map(item => item.name));
  const unusedExpertNames = product ? [...coreExpertNames].filter(name => !product.expert[name]) : [...coreExpertNames];
  const activeBase = reportClientBaseSummary(doctorId, monthKey, UI.kbWin);
  const loyalty = result.loyalty;
  const reputation = result.rep || {};
  const manualReputation = result.extras.man6 || {};
  const vectorScores = Object.fromEntries(["v1", "v2", "v3", "v4", "v5", "v6"].map(key => [key, mobilePublicationScore(result, key)]));
  const previousVectorScores = Object.fromEntries(["v1", "v2", "v3", "v4", "v5", "v6"].map(key => [key, mobilePublicationScore(previousResult, key)]));
  const scoreDelta = key => Number.isFinite(vectorScores[key]) && Number.isFinite(previousVectorScores[key]) ? vectorScores[key] - previousVectorScores[key] : null;
  const benchmark = profile.scoring && profile.scoring.benchmarks ? profile.scoring.benchmarks : {};
  const benchmarkTarget = key => mobilePublicationBenchmark(benchmark, key);
  const appointmentWindows = (result.cross.nazSlices || []).map(windowMonths => ({
    id: String(windowMonths),
    label: `${windowMonths} мес.`,
    period: `Назначения · точное окно ${windowMonths} мес.`,
    sections: mobilePublicationAppointmentSections(result, profile, windowMonths),
  }));
  const clientWindows = mobilePublicationClientWindows(result, profile, doctorId, monthKey);
  const primaryRows = (loyalty.slices || []).map(windowMonths => {
    const item = loyalty.pvSlices[windowMonths];
    return item ? [`${windowMonths} мес.`, fmtNum(item.first), fmtNum(item.ret), fmtNum(item.notRet), fmtPct(item.pct)] : null;
  }).filter(Boolean);
  const platformRows = REPUTATION_PLATFORMS.map(({ key, name }) => {
    const item = reputation.platforms?.find(platform => platform.key === key);
    return [name, item?.rating != null ? `${fmtNum(item.rating, 1)} ★` : "—", item?.reviews != null ? `${fmtNum(item.reviews)} шт.` : "—"];
  });

  const vectors = [
    {
      id: "v1", number: 1, title: VECTOR_META.v1.name, score: vectorScores.v1, delta: scoreDelta("v1"),
      detail: "Выручка, средние чеки и сравнение с предыдущими периодами.",
      sections: [
        {
          title: "Выручка",
          metrics: [
            mobilePublicationMetric("Собственная выручка", fmtMoney(result.econ.sales), "", "", "good"),
            mobilePublicationMetric("Участие ассистентом", fmtMoney(result.econ.assistSum), "не входит в собственную выручку"),
            mobilePublicationMetric("Выручка от перенаправлений", fmtMoney(result.econ.refRevenue)),
            mobilePublicationMetric("Выручка с перенаправлениями", fmtMoney(result.econ.revenueWithRef), "", "", "good"),
          ],
        },
        {
          title: "Средний чек",
          metrics: [
            mobilePublicationMetric("На пациента", fmtMoney(result.econ.avgClient), "выручка / пациенты", "", "good"),
            mobilePublicationMetric("На посещение", fmtMoney(result.econ.avgVisit), "выручка / визиты"),
            mobilePublicationMetric("С перенаправлениями", fmtMoney(result.econ.avgClientRef), "на пациента"),
          ],
        },
        {
          title: "Динамика среднего чека",
          columns: ["Сравнение", "База", "Изменение"],
          rows: [
            ["К прошлому месяцу", fmtMoney(result.econ.prev1), mobilePublicationPercentChange(result.econ.dynPrev)],
            ["К среднему за квартал", fmtMoney(result.econ.prevQ), mobilePublicationPercentChange(result.econ.dynQ)],
            ["К среднему прошлого года", fmtMoney(result.econ.prevY), mobilePublicationPercentChange(result.econ.dynY)],
          ],
        },
      ],
    },
    {
      id: "v2", number: 2, title: VECTOR_META.v2.name, score: vectorScores.v2, delta: scoreDelta("v2"),
      detail: "Структура выручки и использование экспертных позиций.",
      sections: product ? [
        {
          title: "Экспертный профиль",
          metrics: [
            mobilePublicationMetric("Использовано позиций", `${fmtNum(product.devicesUsed)} из ${fmtNum(product.park)}`, profile.expertise.title || "Экспертность", "", "good"),
            mobilePublicationMetric("Итого услуг", fmtNum(result.extras.vy.ownQty), "по собственной выработке"),
            mobilePublicationMetric("Итого выручка", fmtMoney(ownRevenue), "100% структуры", "", "good"),
            mobilePublicationMetric("Не задействовано", unusedExpertNames.length ? unusedExpertNames.join(", ") : "нет", "из настроенного парка", "", unusedExpertNames.length ? "warn" : "good"),
          ],
        },
        { title: "Распределение выручки", columns: ["Категория", "Кол-во", "Сумма", "Доля"], rows: categoryRows.length ? categoryRows : [["Без категории", "—", "—", "—"]], tree: categoryTree,
          charts: [mobilePublicationPie("revenue", "Долевое распределение выручки", revenueGroupNames.map(name => [name, product.byGroup[name] && product.byGroup[name].s, groupColor(profile, name)]), "₽")].filter(Boolean) },
        { title: `${profile.expertise.title || "Экспертность"}: позиции`, columns: ["Позиция", "Штук", "Выручка"], rows: expertRows.length ? expertRows : [["Нет использованных позиций", "—", "—"]],
          charts: profile.expertise.mode === "none" ? [] : [
            mobilePublicationPie("expert-quantity", "Экспертные позиции: штуки", Object.entries(product.expert || {}).map(([name, item]) => [name, item.q, deviceColor(profile, name)]), "шт."),
            mobilePublicationPie("expert-revenue", "Экспертные позиции: выручка", Object.entries(product.expert || {}).map(([name, item]) => [name, item.s, deviceColor(profile, name)]), "₽"),
          ].filter(Boolean) },
      ] : [{ title: "Экспертный профиль", metrics: [mobilePublicationMetric("Данные", "Нет выработки за месяц")] }],
    },
    {
      id: "v3", number: 3, title: VECTOR_META.v3.name, score: vectorScores.v3, delta: scoreDelta("v3"),
      detail: "Назначения, междисциплинарные фокусы и выполненные направления.",
      ...(appointmentWindows.length ? { windowPickerLabel: "Окно назначений", windows: appointmentWindows } : { sections: mobilePublicationAppointmentSections(result, profile, 1) }),
    },
    {
      id: "v4", number: 4, title: VECTOR_META.v4.name, score: vectorScores.v4, delta: scoreDelta("v4"),
      methodologyId: "report-partition-v1",
      scoreMethodologyId: "legacy-overlap-v1",
      methodologyLabel: "Единые четыре группы в Админ, Viewer и мобильных отчётах. Балл В4 использует сохранённые нормативы.",
      detail: "Четыре непересекающиеся группы клиентской базы в выбранном точном окне.",
      ...(clientWindows.length ? { windowPickerLabel: "Окно клиентской базы", windows: clientWindows } : { sections: [{ title: "Клиентская база", metrics: [mobilePublicationMetric("Данные", "Нет точной выгрузки клиентской базы")] }] }),
    },
    {
      id: "v5", number: 5, title: VECTOR_META.v5.name, score: vectorScores.v5, delta: scoreDelta("v5"),
      detail: "Расписание, собственная запись, курсовое лечение и возвращаемость.",
      sections: [{
        title: "Лояльность и удержание",
        metrics: [
          mobilePublicationMetric("Загрузка расписания", fmtPct(loyalty.sched && loyalty.sched.pct), loyalty.sched ? `записано ${minToHours(loyalty.sched.busyMin)} из ${minToHours(loyalty.sched.normaMin)} по графику` : "нет выгрузки", benchmarkTarget("schedLoad") != null ? `цель ≥ ${fmtPct(benchmarkTarget("schedLoad"))}` : "", mobilePublicationState(loyalty.sched && loyalty.sched.pct, benchmarkTarget("schedLoad"))),
          mobilePublicationMetric("Собственная запись в 1С", fmtPct(loyalty.ownRec && loyalty.ownRec.pct), loyalty.ownRec ? `${fmtNum(loyalty.ownRec.count)} записей / ${fmtNum(result.traffic.visits)} визитов` : "нет выгрузки", benchmarkTarget("ownRecords") != null ? `цель ≥ ${fmtPct(benchmarkTarget("ownRecords"))}` : "", mobilePublicationState(loyalty.ownRec && loyalty.ownRec.pct, benchmarkTarget("ownRecords"))),
          mobilePublicationMetric(`Курсовое лечение: ≥${loyalty.courseX} виз. за ${loyalty.courseM} мес.`, fmtPct(loyalty.courseIdx), `${fmtNum(loyalty.courseCnt)} чел. · точное окно ${loyalty.courseM} мес.`, benchmarkTarget("courseIdx") != null ? `цель ≥ ${fmtPct(benchmarkTarget("courseIdx"))}` : "", mobilePublicationState(loyalty.courseIdx, benchmarkTarget("courseIdx"))),
          mobilePublicationMetric("Индекс возвращаемости за 12 мес.", Number.isFinite(loyalty.freq12) ? fmtNum(loyalty.freq12, 2) : "—", "визитов на пациента"),
        ],
        columns: ["Первичка", "Первичных", "Вернулось", "Не вернулось", "Возвращаемость"],
        rows: primaryRows.length ? primaryRows : [["Нет выгрузки", "—", "—", "—", "—"]],
      }],
    },
    {
      id: "v6", number: 6, title: VECTOR_META.v6.name, score: vectorScores.v6, delta: scoreDelta("v6"),
      detail: "Средний рейтинг, NPS, новые отзывы и площадки.",
      sections: [
        {
          title: "Репутация",
          metrics: [
            mobilePublicationMetric("Средний рейтинг площадок", Number.isFinite(reputation.avgRating) ? `${fmtNum(reputation.avgRating, 2)} ★` : "—", "среднее по заполненным площадкам", benchmarkTarget("rating") != null ? `цель ≥ ${fmtNum(benchmarkTarget("rating"), 2)} ★` : "", mobilePublicationState(reputation.avgRating, benchmarkTarget("rating"))),
            mobilePublicationMetric("NPS", fmtPct(reputation.nps), "индекс готовности рекомендовать", benchmarkTarget("nps") != null ? `цель ≥ ${fmtPct(benchmarkTarget("nps"))}` : "", mobilePublicationState(reputation.nps, benchmarkTarget("nps"))),
            mobilePublicationMetric("Новые отзывы", Number.isFinite(reputation.reviews) ? `${fmtNum(reputation.reviews)} шт.` : "—", "за выбранный месяц", benchmarkTarget("reviews") != null ? `цель ≥ ${fmtNum(benchmarkTarget("reviews"))} шт.` : "", mobilePublicationState(reputation.reviews, benchmarkTarget("reviews"))),
            mobilePublicationMetric("Всего отзывов на 4 площадках", reputation.totalReviews != null ? `${fmtNum(reputation.totalReviews)} шт.` : "—", reputation.totalReviews != null ? "накопленное количество на дату выбранного месяца" : reputation.knownReviews != null ? `${fmtNum(reputation.knownReviews)} шт. по ${reputation.reviewCoverage.covered} из 4 площадок; итог неполный` : "количество отзывов не заполнено"),
          ],
        },
        { title: "Рейтинги по площадкам", columns: ["Площадка", "Рейтинг", "Количество отзывов"], rows: platformRows },
      ],
    },
  ];

  for (const vector of vectors) {
    vector.coverage = mobilePublicationScoreCoverage(result, vector.id);
    vector.preliminary = vector.score != null && vector.coverage != null && vector.coverage < 100;
  }

  const overall = mobilePublicationScore(result);
  const previousOverall = mobilePublicationScore(previousResult);
  const coverage = mobilePublicationScoreCoverage(result);
  const preliminary = Boolean(result.scores && result.scores.preliminary && overall != null);
  const missing = (Array.isArray(result.missing) ? result.missing : []).map(mobilePublicationText).filter(Boolean);
  const vectorDeltas = vectors.map(vector => vector.delta).filter(Number.isFinite);
  const grew = vectorDeltas.filter(value => value > 0).length;
  const fell = vectorDeltas.filter(value => value < 0).length;
  const assessment = overall == null ? "Балл пока не рассчитан" : overall >= 85 ? "Сильный результат" : overall >= 70 ? "Рабочий результат" : overall >= 40 ? "Есть точки роста" : "Требуется внимание";
  const withHistory = (metric, getValue, mode, formatter, digits = 1, unit = "") => {
    const history = mobilePublicationMetricHistory(doctorId, monthKey, getValue, mode, formatter, digits, unit);
    return { ...metric, history, delta: history[0].delta === "н/д" ? "—" : history[0].delta };
  };
  // В5/В6 показывают те же сравнения, что карточки личного десктоп-отчёта.
  const loyaltyHistory = [
    [rr => rr.loyalty.sched?.pct ?? null, "pp", fmtPct],
    [rr => rr.loyalty.ownRec?.pct ?? null, "pp", fmtPct],
    [rr => rr.loyalty.courseWin === loyalty.courseWin ? rr.loyalty.courseIdx : null, "pp", fmtPct],
    [rr => rr.loyalty.freq12, "absolute", value => fmtNum(value, 2), 2],
  ];
  vectors[4].sections[0].metrics = vectors[4].sections[0].metrics.map((metric, index) => withHistory(metric, ...loyaltyHistory[index]));
  const reputationHistory = [
    [rr => rr.rep?.avgRating ?? null, "absolute", value => `${fmtNum(value, 2)} ★`, 2, " балла"],
    [rr => rr.rep?.nps ?? null, "pp", fmtPct],
    [rr => rr.rep?.reviews ?? null, "absolute", value => `${fmtNum(value)} шт.`, 0, " шт."],
    [rr => rr.rep?.totalReviews ?? null, "absolute", value => `${fmtNum(value)} шт.`, 0, " шт."],
  ];
  vectors[5].sections[0].metrics = vectors[5].sections[0].metrics.map((metric, index) => withHistory(metric, ...reputationHistory[index]));
  return {
    id: monthKey,
    label: monthLabel(monthKey),
    shortLabel: monthLabel(monthKey).split(/\s+/)[0],
    overall,
    coverage,
    preliminary,
    missing,
    overallDelta: Number.isFinite(overall) && Number.isFinite(previousOverall) ? overall - previousOverall : null,
    assessment,
    summary: vectorDeltas.length ? `${grew} вект. выросли, ${fell} снизились, ${vectorDeltas.length - grew - fell} без изменений.` : "Для динамики нужен предыдущий период.",
    updatedAt: new Date().toLocaleDateString("ru-RU"),
    numbers: {
      version: 1,
      metrics: [
        { id: "score.overall", value: Number.isFinite(overall) ? overall : null, unit: "score" },
        { id: "score.coverage", value: Number.isFinite(coverage) ? coverage : null, unit: "percent" },
        { id: "traffic.patients", value: Number.isFinite(result.traffic.patients) ? result.traffic.patients : null, unit: "count" },
        { id: "traffic.visits", value: Number.isFinite(result.traffic.visits) ? result.traffic.visits : null, unit: "count" },
        { id: "traffic.frequencyMonth", value: Number.isFinite(result.traffic.freq) ? result.traffic.freq : null, unit: "ratio" },
        { id: "loyalty.frequency12", value: Number.isFinite(loyalty.freq12) ? loyalty.freq12 : null, unit: "ratio" },
        { id: "economy.sales", value: Number.isFinite(result.econ.sales) ? result.econ.sales : null, unit: "rub" },
        { id: "economy.averageClient", value: Number.isFinite(result.econ.avgClient) ? result.econ.avgClient : null, unit: "rub" },
        { id: "clientBase.activeShare", value: activeBase && Number.isFinite(activeBase.activeBasePct) ? activeBase.activeBasePct : null, unit: "percent", methodologyId: "report-partition-v1" },
      ],
    },
    headlineMetrics: [
      withHistory({ label: "Пациентов за месяц", value: fmtNum(result.traffic.patients), note: "уникальные пациенты" }, rr => rr.traffic.patients, "relative", fmtNum),
      withHistory({ label: "Загрузка расписания", value: fmtPct(loyalty.sched && loyalty.sched.pct), note: loyalty.sched ? `${minToHours(loyalty.sched.busyMin)} из ${minToHours(loyalty.sched.normaMin)} по графику` : "нет выгрузки" }, rr => rr.loyalty.sched?.pct ?? null, "pp", fmtPct),
      withHistory({ label: "Визитов на пациента за месяц", value: Number.isFinite(result.traffic.freq) ? fmtNum(result.traffic.freq, 2) : "—", note: Number.isFinite(result.traffic.visits) && Number.isFinite(result.traffic.patients) ? `${fmtNum(result.traffic.visits)} визитов / ${fmtNum(result.traffic.patients)} пациентов` : result.traffic.src }, rr => rr.traffic.freq, "absolute", value => fmtNum(value, 2), 2),
      withHistory({ label: "Визитов на пациента за 12 мес.", value: Number.isFinite(loyalty.freq12) ? fmtNum(loyalty.freq12, 2) : "—", note: "визиты / уникальные пациенты" }, rr => rr.loyalty.freq12, "absolute", value => fmtNum(value, 2), 2),
      withHistory({ label: "Активная клиентская база", value: fmtPct(activeBase && activeBase.activeBasePct), note: activeBase ? `${fmtNum(activeBase.seg.active)} из ${fmtNum(activeBase.total)} · окно ${activeBase.window} мес.` : "нет точной выгрузки" }, (rr, key) => reportClientBaseSummary(doctorId, key, UI.kbWin)?.activeBasePct ?? null, "pp", fmtPct),
    ],
    vectors,
    goalsSource: doctorGoalsSource(doctorId),
    goals: mobilePublicationGoals(doctorId, result, profile),
    dynamics: includeDynamics ? mobilePublicationDynamics(doctorId, monthKey) : null,
    comments: mobilePublicationComments(comments, doctorId, monthKey),
  };
}

function mobilePublicationMonthKeys(doctorId) {
  // Общие выгрузки и ручные оценки не создают личный отчёт: правило Admin/Viewer.
  return monthKeysSorted().filter(monthKey => doctorHasDashboardData(doctorId, monthKey)).slice(-6).reverse();
}

async function loadMobilePublicationComments(periodKeys) {
  if (!DESKTOP_API || !DESKTOP_API.listComments) return {};
  const entries = await Promise.all([...new Set(periodKeys)].map(async periodKey => [
    periodKey,
    await DESKTOP_API.listComments({ periodKey }),
  ]));
  return Object.fromEntries(entries);
}

function buildMobilePublication(doctorId, commentsByPeriod = {}) {
  if (!doctorId || !DB.doctors[doctorId]) throw new Error("Выберите специалиста");
  const months = mobilePublicationMonthKeys(doctorId);
  if (!months.length) throw new Error("Для выбранного специалиста нет рассчитанных периодов");
  const results = Object.fromEntries(months.map(monthKey => [monthKey, computeMetrics(doctorId, monthKey)]));
  const periods = months.map(monthKey => buildMobilePublicationPeriod(
    doctorId,
    monthKey,
    results[monthKey],
    doctorHasDashboardData(doctorId, prevMonthKey(monthKey)) ? computeMetrics(doctorId, prevMonthKey(monthKey)) : null,
    commentsByPeriod[monthKey] || [],
  ));
  return {
    format: "klinvekt-mobile-publication",
    version: 1,
    createdAt: new Date().toISOString(),
    security: { patientRegistryIncluded: false, rawExportsIncluded: false },
    methodologies: {
      score: "score-v1",
      clientBase: "report-partition-v1",
      adminViewerClientBase: "report-partition-v1",
    },
    doctor: {
      id: String(doctorId),
      name: doctorName(doctorId),
      department: doctorStructureLabel(doctorId),
    },
    periods,
  };
}

async function exportMobilePublication() {
  const button = document.getElementById("btnExportMobilePublication");
  try {
    if (button) button.disabled = true;
    const commentsByPeriod = await loadMobilePublicationComments(mobilePublicationMonthKeys(UI.docId));
    const publication = buildMobilePublication(UI.docId, commentsByPeriod);
    if (DESKTOP_API && DESKTOP_API.exportMobilePublication) {
      const result = await DESKTOP_API.exportMobilePublication({ publication });
      if (!result.canceled) toast(`Мобильный файл сохранён: ${result.path}`);
      return;
    }
    const blob = new Blob([JSON.stringify(publication, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `КлинВект-мобильный-${doctorName(UI.docId).replace(/[^а-яёa-z0-9._-]+/gi, "-")}.kvmobile`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    toast("Мобильный файл сформирован");
  } catch (error) {
    toast(error.message || "Не удалось сформировать мобильный файл", true);
  } finally {
    if (button) button.disabled = false;
  }
}

let mobileExportCancelRequested = false;
let mobileExportOperationId = null;

function cancelMobileExport() {
  mobileExportCancelRequested = true;
  if (mobileExportOperationId && DESKTOP_API?.cancelBackgroundOperation) {
    DESKTOP_API.cancelBackgroundOperation(mobileExportOperationId).catch(console.error);
  }
  const progress = document.getElementById("mobileExportProgress");
  if (progress) progress.textContent = "Останавливаем пакет…";
}

async function exportAllMobilePublications() {
  const button = document.getElementById("btnExportAllMobilePublications");
  const cancelButton = document.getElementById("btnCancelMobileExport");
  const progress = document.getElementById("mobileExportProgress");
  let unsubscribeProgress = () => {};
  try {
    if (button) button.disabled = true;
    mobileExportCancelRequested = false;
    if (cancelButton) cancelButton.classList.remove("hidden");
    if (!DESKTOP_API || !DESKTOP_API.exportMobilePublicationBundle) {
      throw new Error("Пакет для сервера формируется только в установленном Admin");
    }
    await refreshViewerPublicationAccess();
    const activeDoctorIds = (VIEWER_ACCESS.doctors || [])
      .filter(item => item && item.active && DB.doctors[String(item.doctorId)])
      .map(item => String(item.doctorId));
    if (!activeDoctorIds.length) {
      throw new Error("Сначала откройте Настройки → Публикация в Viewer и нажмите «Включить всех»");
    }
    const publicationPeriods = [...new Set(activeDoctorIds.flatMap(mobilePublicationMonthKeys))];
    const commentsByPeriod = await loadMobilePublicationComments(publicationPeriods);
    const publications = [];
    const recipients = activeDoctorIds.map(doctorId => ({ doctorId, displayName: doctorName(doctorId), department: doctorStructureLabel(doctorId) }));
    let skipped = 0;
    for (const [index, doctorId] of activeDoctorIds.entries()) {
      if (mobileExportCancelRequested) throw new DOMException("Операция отменена", "AbortError");
      try {
        publications.push({ doctorId, department: resolvedDepartmentName(doctorId), publication: buildMobilePublication(doctorId, commentsByPeriod) });
      } catch (error) {
        if (/нет рассчитанных периодов/i.test(String(error && error.message))) skipped += 1;
        else throw error;
      }
      if (progress) progress.textContent = `Подготовлены отчёты: ${index + 1} из ${activeDoctorIds.length}`;
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    if (!publications.length) throw new Error("У активных врачей пока нет рассчитанных периодов");
    if (mobileExportCancelRequested) throw new DOMException("Операция отменена", "AbortError");
    mobileExportOperationId = crypto.randomUUID();
    unsubscribeProgress = DESKTOP_API.onBackgroundProgress?.(event => {
      if (event.operationId !== mobileExportOperationId || !progress) return;
      const label = event.stage === "reports" ? "Шифруем отчёты" : event.stage === "grants" ? "Выдаём ключи" : "Сохраняем пакет";
      progress.textContent = `${label}: ${event.completed} из ${event.total}`;
    }) || (() => {});
    const result = await DESKTOP_API.exportMobilePublicationBundle({ publications, recipients, operationId: mobileExportOperationId });
    if (!result.canceled) {
      toast(`Общий мобильный пакет сохранён: ${result.doctors} врачей${skipped ? `, без личных показателей: ${skipped}` : ""}`);
    }
  } catch (error) {
    toast(error.name === "AbortError" ? "Формирование мобильного пакета остановлено" : (error.message || "Не удалось сформировать общий мобильный пакет"),
      error.name !== "AbortError");
  } finally {
    unsubscribeProgress();
    mobileExportOperationId = null;
    mobileExportCancelRequested = false;
    if (button) button.disabled = false;
    if (cancelButton) cancelButton.classList.add("hidden");
    if (progress) progress.textContent = "";
  }
}

function doctorMetricsHeaderHtml(docId, mk, r, { blockId = "blkHead", slide = false, nazSlice = UI.nazSlice } = {}) {
  const docProfile = profileForDoctor(docId);
  const scoreNazSlice = r.cross.naz[nazSlice] ? nazSlice : (r.cross.nazSlices[0] || null);
  const shownVecScores = r.scores ? { ...r.scores.vec } : null;
  if (shownVecScores && scoreNazSlice != null && r.scores.v3ByNaz && r.scores.v3ByNaz[scoreNazSlice] != null) {
    shownVecScores.v3 = r.scores.v3ByNaz[scoreNazSlice];
  }
  const showSc = DB.settings.showScores && r.scores;
  const totalScore = showSc && scoreNazSlice != null && r.scores.totalByNaz && r.scores.totalByNaz[scoreNazSlice] != null
    ? r.scores.totalByNaz[scoreNazSlice]
    : (showSc ? r.scores.total : null);
  const circ = 2 * Math.PI * 54;
  const scColor = totalScore == null ? "var(--line)" : totalScore >= 70 ? "var(--good)" : totalScore >= 40 ? "var(--warn)" : "var(--bad)";
  const scoreEligible = !r.scores || r.scores.rankEligible;
  const activeBase = reportClientBaseSummary(docId, mk, UI.kbWin);
  const activeBaseWin = activeBase ? activeBase.window : null;
  const activeBaseValue = activeBase ? activeBase.activeBasePct : null;
  const activeBaseDyn = doctorMetricDynamics(docId, mk, (_rr, key) => reportClientBaseSummary(docId, key, UI.kbWin)?.activeBasePct ?? null);
  const schedule = r.loyalty.sched;
  const monthlyVisitRate = r.traffic.freq;
  const annualVisitRate = r.loyalty.freq12;
  const patientsDyn = doctorMetricDynamics(docId, mk, rr => rr.traffic.patients);
  const scheduleDyn = doctorMetricDynamics(docId, mk, rr => rr.loyalty.sched ? rr.loyalty.sched.pct : null);
  const monthlyVisitRateDyn = doctorMetricDynamics(docId, mk, rr => rr.traffic.freq);
  const annualVisitRateDyn = doctorMetricDynamics(docId, mk, rr => rr.loyalty.freq12);
  return `<div class="card${slide ? " slide" : ""}" id="${esc(blockId)}">
    <div class="flex" style="justify-content:space-between">
      <h2 class="mt0" style="margin-bottom:4px">${esc(doctorName(docId))} <span class="muted small">· ${monthLabel(mk)} · ${esc(doctorStructureLabel(docId))}</span>
        ${DB.doctors[docId].metricSettings ? ' <span class="badge info" title="Цели настроены персонально для этого врача">индивидуальные цели</span>' : ""}
        ${r.partial ? ` <span class="badge warn" title="${esc(r.missing.join(", "))}">не все отчёты</span>` : ""}
        ${showSc && !scoreEligible ? ` <span class="badge warn" title="В рейтинг врач попадёт при полноте от 80%">балл предварительный · полнота ${fmtPct(r.scores.coveragePct)}</span>` : ""}</h2>
      <span class="no-print" style="white-space:nowrap"><label class="small"><input type="checkbox" ${UI.showLabels ? "checked" : ""} onchange="toggleLabels()"> цифры на графиках</label> ${blockBtn(blockId)}</span>
    </div>
    ${r.partial ? `<p class="small muted" style="margin:0 0 10px">Не загружено: ${esc(r.missing.join(", "))}.</p>` : ""}
    <div class="gauge-wrap">
      ${showSc ? `<div class="dpi-ring" style="width:130px;height:130px" title="Средневзвешенный балл выполнения нормативов по векторам. Веса задаются специализации; цели — отделению, специализации или врачу">
        <svg width="130" height="130"><circle cx="65" cy="65" r="54" fill="none" stroke="var(--line)" stroke-width="12"/>
        <circle cx="65" cy="65" r="54" fill="none" stroke="${scColor}" stroke-width="12" stroke-linecap="round"
          stroke-dasharray="${(circ * (totalScore || 0) / 100).toFixed(1)} ${circ.toFixed(1)}"/></svg>
        <div class="num"><b style="font-size:28px">${totalScore != null ? fmtNum(totalScore, 0) : "—"}</b><i>${scoreEligible ? "общий балл" : "предварительный"}</i></div>
      </div>` : ""}
      <div style="flex:1;min-width:280px"><div class="grid cols-5">
        <div class="kpi"><div class="lbl">🧍 Пациентов за месяц</div><div class="val">${fmtNum(r.traffic.patients)}</div><div class="sub">уникальные пациенты</div>
          ${metricHistoryMarkup(r.traffic.patients, patientsDyn, "relative", "", 1, fmtNum)}
        </div>
        <div class="kpi"><div class="lbl">📅 Загрузка расписания</div><div class="val">${fmtPct(schedule ? schedule.pct : null)}</div><div class="sub">${schedule ? `записано ${minToHours(schedule.busyMin)} из ${minToHours(schedule.normaMin)} по графику` : "нет выгрузки «Загрузка расписания»"}</div>
          ${metricHistoryMarkup(schedule ? schedule.pct : null, scheduleDyn, "pp", "", 1, fmtPct)}
        </div>
        <div class="kpi"><div class="lbl">🔁 Коэффициент визитов на пациента за месяц</div><div class="val">${fmtNum(monthlyVisitRate, 2)}</div><div class="sub">${monthlyVisitRate != null ? `${fmtNum(r.traffic.visits)} визитов / ${fmtNum(r.traffic.patients)} пациентов` : esc(r.traffic.src)}</div>
          ${metricHistoryMarkup(monthlyVisitRate, monthlyVisitRateDyn, "absolute", "", 2, value => fmtNum(value, 2))}
        </div>
        <div class="kpi"><div class="lbl">🗓 Коэффициент визитов на пациента за 12 мес.</div><div class="val">${fmtNum(annualVisitRate, 2)}</div><div class="sub">${annualVisitRate != null ? "визиты / уникальные пациенты за 12 месяцев" : "нет выгрузки «Давность посещений» за 12 мес."}</div>
          ${metricHistoryMarkup(annualVisitRate, annualVisitRateDyn, "absolute", "", 2, value => fmtNum(value, 2))}
        </div>
        <div class="kpi"><div class="lbl">🟢 Объём активной клиентской базы</div><div class="val">${fmtPct(activeBaseValue)}</div>
          <div class="sub">${activeBase ? `${fmtNum(activeBase.seg.active)} активных из ${fmtNum(activeBase.total)} · окно ${activeBaseWin} мес.` : "нет подходящей выгрузки клиентской базы"}</div>
          ${metricHistoryMarkup(activeBaseValue, activeBaseDyn, "pp", "", 1, fmtPct)}
        </div>
      </div></div>
    </div>
    ${showSc ? `<div class="vec-scores">${["v1", "v2", "v3", "v4", "v5", "v6"].map(vk => {
      const sv = shownVecScores[vk];
      const en = docProfile.scoring.enabled[vk];
      const cls = sv == null ? "mut" : sv >= 70 ? "ok" : sv >= 40 ? "warn" : "bad";
      return `<div class="vec-score-chip ${cls}" title="${esc(VECTOR_META[vk].name)}${en ? "" : " · не в общем балле"}">
        <b>${sv != null ? fmtNum(sv, 0) : "—"}</b><span>В${vk[1]}${en ? "" : "*"} · ${esc(VECTOR_META[vk].name)}</span></div>`;
    }).join("")}</div>` : ""}
  </div>`;
}

function doctorSemanticSectionOpen(number, title, subtitle, defaultOpen = true) {
  const key = `doctorSemantic${number}`;
  const isOpen = UI.reportEager || (Object.prototype.hasOwnProperty.call(UI.openLists, key) ? UI.openLists[key] : defaultOpen);
  return `<details id="doctorSemanticSection${number}" class="doctor-semantic-section" data-list-key="${key}" ${isOpen ? "open" : ""}>
    <summary class="doctor-semantic-summary">
      <span class="doctor-semantic-number">${number}</span>
      <span class="doctor-semantic-heading"><b>${esc(title)}</b><small>${esc(subtitle)}</small></span>
      <span class="collapse-hint"></span>
    </summary>
    <div class="doctor-semantic-body">`;
}

function doctorSemanticSectionClose() {
  return "</div></details>";
}

function resizeDoctorSectionCharts() {
  requestAnimationFrame(() => {
    for (const chartInstance of Object.values(UI.charts)) {
      if (chartInstance && typeof chartInstance.resize === "function") chartInstance.resize();
    }
  });
}

function rememberDoctorSectionToggle(key, isOpen) {
  UI.openLists[key] = Boolean(isOpen);
  if (isOpen) resizeDoctorSectionCharts();
}

function setDoctorSemanticSections(open) {
  document.querySelectorAll("#doctorBody > .doctor-semantic-section").forEach(section => {
    const key = section.dataset.listKey;
    if (key) UI.openLists[key] = Boolean(open);
    section.open = Boolean(open);
  });
  if (open) resizeDoctorSectionCharts();
}

function renderDoctor() { return renderPreparedReport("doctor", renderDoctorNow); }
function renderDoctorNow() {
  const months = monthKeysSorted();
  const body = document.getElementById("doctorBody");
  setControlsDisabled(["docMonth", "docSelect", "btnExportMobilePublication"], !months.length);
  if (!months.length) {
    body.innerHTML = '<div class="card"><p class="muted">Загрузите данные на вкладке «Данные».</p></div>';
    document.getElementById("docMonth").innerHTML = "";
    document.getElementById("docSelect").innerHTML = "";
    return;
  }
  if (!UI.docMonth || !DB.months[UI.docMonth]) UI.docMonth = months[months.length - 1];
  const mk = UI.docMonth;
  const list = sortDoctorIdsAlphabetically(personalDoctorsInMonth(mk));
  setControlsDisabled(["docSelect"], !list.length);
  if (!UI.docId || !list.includes(UI.docId)) UI.docId = list[0] || null;
  const hasWorkReport = UI.docId && doctorHasDashboardData(UI.docId, mk);
  setControlsDisabled(["btnExportMobilePublication"], !hasWorkReport);

  document.getElementById("docMonth").innerHTML = months.map(k => `<option value="${k}" ${k === mk ? "selected" : ""}>${monthLabel(k)}</option>`).join("");
  document.getElementById("docSelect").innerHTML = list.map(id => `<option value="${esc(id)}" ${id === UI.docId ? "selected" : ""}>${esc(doctorName(id))}</option>`).join("");
  if (!UI.docId) { body.innerHTML = '<div class="card"><p class="muted">Нет специалистов с данными за этот месяц.</p></div>'; return; }
  if (!hasWorkReport) {
    body.innerHTML = doctorReputationHtml(UI.docId, mk);
    return;
  }
  const r = computeMetrics(UI.docId, mk);
  if (!r) { body.innerHTML = '<div class="card"><p class="muted">Нет данных по специалисту за этот месяц.</p></div>'; return; }

  let html = "";
  const docProfile = profileForDoctor(UI.docId);
  const scoreNazSlice = r.cross.naz[UI.nazSlice] ? UI.nazSlice : (r.cross.nazSlices[0] || null);
  const shownVecScores = r.scores ? { ...r.scores.vec } : null;
  if (shownVecScores && scoreNazSlice != null && r.scores.v3ByNaz && r.scores.v3ByNaz[scoreNazSlice] != null) {
    shownVecScores.v3 = r.scores.v3ByNaz[scoreNazSlice];
  }

  html += `<div class="doctor-semantic-toolbar no-print">
    <span><b>Отчёт врача</b> · 4 смысловых раздела</span>
    <span><button type="button" class="btn mini" onclick="setDoctorSemanticSections(true)">Развернуть все</button>
    <button type="button" class="btn mini" onclick="setDoctorSemanticSections(false)">Свернуть все</button></span>
  </div>`;

  /* ---- 1. Итоговый рейтинговый балл ---- */
  html += doctorSemanticSectionOpen(1, "Итоговый рейтинговый балл", "Общий балл, текущий месяц и ключевые показатели");
  html += doctorMetricsHeaderHtml(UI.docId, mk, r, { blockId: "blkHead", nazSlice: scoreNazSlice });
  html += doctorSemanticSectionClose();

  /* ---- 2. Расшифровка векторов ---- */
  html += doctorSemanticSectionOpen(2, "Расшифровка векторов", "Цели врача и подробные карточки В1–В6");
  html += doctorGoalsSummaryHtml(UI.docId, docProfile, true, r);

  /* ---- В1 Экономика ---- */
  const e = r.econ;
  html += `<div class="card vector-card" id="blkV1" style="border-top-color:${VECTOR_META.v1.color}">
    <div class="vhead"><h3 class="mt0">Вектор 1. Экономическая результативность <span class="badge ${VECTOR_META.v1.cls}">${VECTOR_META.v1.tag}</span></h3><span>${vecBadge("v1", r, docProfile)} ${blockBtn("blkV1")}</span></div>
    <div class="grid cols-2"><div>
      ${metricRow("Выручка", `<b>${fmtMoney(e.sales)}</b>`)}
      ${e.assistSum ? metricRow("… участие ассистентом", fmtMoney(e.assistSum), "не входит в выручку") : ""}
      ${metricRow("Выручка от перенаправлений", fmtMoney(e.refRevenue))}
      ${metricRow("Выручка с перенаправлениями", `<b>${fmtMoney(e.revenueWithRef)}</b>`)}
    </div><div>
      ${metricRow("Средний чек на пациента", `<b>${fmtMoney(e.avgClient)}</b>`, "выручка / пациенты")}
      ${metricRow("Средний чек посещения", fmtMoney(e.avgVisit), "выручка / визиты")}
      ${metricRow("Средний чек с перенаправлениями", fmtMoney(e.avgClientRef), "на пациента")}
    </div></div>
    <div class="grid cols-3" style="margin-top:10px">
      <div class="kpi"><div class="lbl">Чек к прошлому месяцу</div><div class="val" style="font-size:16px">${dyn(e.dynPrev)}</div><div class="sub">было ${fmtMoney(e.prev1)}</div></div>
      <div class="kpi"><div class="lbl">Чек к среднему за квартал</div><div class="val" style="font-size:16px">${dyn(e.dynQ)}</div><div class="sub">среднее 3 мес: ${fmtMoney(e.prevQ)}</div></div>
      <div class="kpi"><div class="lbl">Чек к среднему прошлого года</div><div class="val" style="font-size:16px">${dyn(e.dynY)}</div><div class="sub">среднее: ${fmtMoney(e.prevY)}</div></div>
    </div></div>`;

  /* ---- В2 Экспертность (аппараты или услуги — по профилю отделения) ---- */
  const p = r.product;
  const exMode = docProfile.expertise.mode;
  const exTitle = docProfile.expertise.title || "Экспертность";
  const exUnit = "позиций";
  html += `<div class="card vector-card" id="blkV2" style="border-top-color:${VECTOR_META.v2.color}">
    <div class="vhead"><h3 class="mt0">Вектор 2. Экспертность и продукт <span class="badge ${VECTOR_META.v2.cls}">${VECTOR_META.v2.tag}</span></h3>
    <span>${vecBadge("v2", r, docProfile)} ${blockBtn("blkV2")} ${p && exMode !== "none" ? `<span class="vscore">${p.devicesUsed}<span class="small muted"> из ${p.park} ${exUnit}</span></span>` : ""}</span></div>`;
  if (!p) {
    html += '<p class="muted small">Нет выработки за месяц.</p></div>';
  } else {
    const candCnt = Object.keys(p.devCandidates).length;
    if (exMode !== "none" && candCnt) {
      html += `<div class="notice" style="margin-bottom:10px">⚠ ${candCnt} процедур похожи на «${esc(exTitle)}», но не привязаны (${fmtMoney(Object.values(p.devCandidates).reduce((a, x) => a + x.s, 0))}) — <a href="#" onclick="switchTab('settings');return false">привяжите в Настройках</a>.</div>`;
    }
    if (exMode === "none") {
      html += `<p class="small muted" style="margin-top:0">У профиля «${esc(resolvedDeptName(UI.docId))}» блок экспертности отключён — оценивается структура выручки, балл вектора не считается (вес перераспределён).</p>`;
    }
    html += `<div class="grid cols-2">
      <div><h3 class="small muted" style="margin-bottom:6px">ДОЛЕВОЕ РАСПРЕДЕЛЕНИЕ ВЫРУЧКИ ${copyBtn("copyChart", "chRevStruct", "PNG")}</h3>
        <div class="chart-box tall"><canvas id="chRevStruct"></canvas></div></div>
      <div><details ${collapsibleListAttrs("revenueBreakdown")}><summary class="collapsible-list-summary"><span>РАСШИФРОВКА ВЫРУЧКИ <span class="section-detail">· ▸ у категории — подкатегории</span></span><span class="collapse-hint"></span></summary>
        <div class="collapsible-list-body">
        <div class="toolbar no-print" style="margin:4px 0 6px">
          <button class="btn mini" onclick="expandGroups(true)">развернуть все подкатегории</button>
          <button class="btn mini" onclick="expandGroups(false)">свернуть</button>
          ${copyBtn("copyTable", "tblGroups")}
        </div>
        <table class="data" id="tblGroups"><tr><th>Категория</th><th class="num">Кол-во</th><th class="num">Сумма</th><th class="num">Доля</th></tr>`;
    const totalOwn = r.extras.vy.ownSum || 1;
    let gIdx = 0;
    // группы из таксономии + «сиротские» (появившиеся из правил, но не в списке) в конце
    const groupOrder = [...Object.keys(docProfile.groups)];
    for (const g of Object.keys(p.byGroup)) if (!groupOrder.includes(g)) groupOrder.push(g);
    for (const g of groupOrder) {
      const gd = p.byGroup[g];
      if (!gd || (!gd.s && !gd.q)) continue;
      const subs = Object.entries(gd.subs).filter(([k, v]) => v.s > 0 || v.q > 0).sort((a, b) => b[1].s - a[1].s);
      const hasSubs = subs.length > 1 || (subs.length === 1 && subs[0][0] !== "—");
      const gKey = "g" + gIdx++;
      const open = !!UI.openGroups[gKey];
      html += `<tr class="grp-head" data-g="${gKey}" ${hasSubs ? `onclick="toggleGroup('${gKey}')" style="cursor:pointer"` : ""}>
        <td><span id="tri_${gKey}" class="muted">${hasSubs ? (open ? "▾" : "▸") : "·"}</span> <b>${g}</b></td>
        <td class="num"><b>${fmtNum(gd.q)}</b></td><td class="num"><b>${fmtMoney(gd.s)}</b></td><td class="num"><b>${fmtPct(gd.s / totalOwn * 100)}</b></td></tr>`;
      if (hasSubs) {
        for (const [sub, sd] of subs) {
          html += `<tr class="grp-sub ${gKey}" ${open ? "" : 'style="display:none"'}><td class="small muted" style="padding-left:26px">${esc(sub)}</td><td class="num small muted">${fmtNum(sd.q)}</td><td class="num small muted">${fmtMoney(sd.s)}</td><td class="num small muted">${fmtPct(sd.s / totalOwn * 100)}</td></tr>`;
        }
      }
    }
    html += `<tr><td><b>Итого выручка</b></td><td class="num"><b>${fmtNum(r.extras.vy.ownQty)}</b></td><td class="num"><b>${fmtMoney(totalOwn)}</b></td><td class="num"><b>100%</b></td></tr></table></div></details></div></div>`;

    // экспертные позиции: две круговые (штуки и деньги) + таблица
    if (exMode !== "none") {
      const exOrder = docProfile.expertise.items.map(d => d.name);
      for (const nm of Object.keys(p.expert)) if (!exOrder.includes(nm)) exOrder.push(nm);
      const devEntries = exOrder.filter(nm => p.expert[nm]);
      const upTitle = esc(exTitle.toUpperCase());
      html += `<div class="grid cols-3" style="margin-top:12px">
      <div><h3 class="small muted" style="margin-bottom:6px">${upTitle}: ШТУКИ ${copyBtn("copyChart", "chDevices", "PNG")}</h3><div class="chart-box"><canvas id="chDevices"></canvas></div></div>
      <div><h3 class="small muted" style="margin-bottom:6px">${upTitle}: ВЫРУЧКА, ₽ ${copyBtn("copyChart", "chDevicesMoney", "PNG")}</h3><div class="chart-box"><canvas id="chDevicesMoney"></canvas></div></div>
      <div><details ${collapsibleListAttrs("expertPositions")}><summary class="collapsible-list-summary"><span>${upTitle}: СПИСОК</span><span class="collapse-hint"></span></summary>
      <div class="collapsible-list-body"><div class="toolbar no-print">${copyBtn("copyTable", "tblDevices")}</div>
      <table class="data" id="tblDevices"><tr><th>Позиция</th><th class="num">Штук</th><th class="num">Выручка</th></tr>`;
      const coreSet = new Set(docProfile.expertise.items.filter(d => d.core !== false).map(d => d.name));
      for (const nm of devEntries) {
        html += `<tr><td>${esc(nm)}${coreSet.has(nm) ? "" : ' <span class="small muted">(вне парка)</span>'}</td><td class="num">${fmtNum(p.expert[nm].q)}</td><td class="num">${fmtMoney(p.expert[nm].s)}</td></tr>`;
      }
      const unusedDevs = [...coreSet].filter(nm => !p.expert[nm]);
      if (unusedDevs.length) html += `<tr><td class="unused-items" colspan="3">Не задействованы: ${unusedDevs.map(esc).join(", ")}</td></tr>`;
      html += `</table></div></details></div></div>`;
    }
    html += `</div>`;
  }

  /* ---- В3 Междисциплинарный ---- */
  const nazCur = scoreNazSlice;
  const nz = nazCur != null ? r.cross.naz[nazCur] : null;
  const adminReferrals = adminReferralBuckets(r.cross.refByType);
  const adminAssignments = nz ? adminReferralBuckets(nz.byType) : {};
  const refWorkTotal = r.cross.refByType
    ? Object.values(r.cross.refByType).reduce((sum, item) => sum + (item && item.s ? item.s : 0), 0)
    : null;
  const refCreditedTotal = r.cross.refSum == null ? refWorkTotal : r.cross.refSum;
  const hasReferralRevenueFiltering = refWorkTotal != null && refCreditedTotal != null && Math.abs(refWorkTotal - refCreditedTotal) >= 0.5;
  const completedReferralGrouping = nazCur != null && r.cross.refGroupsByNaz
    ? r.cross.refGroupsByNaz[nazCur]
    : null;
  const hasCompletedReferralGrouping = Boolean(completedReferralGrouping && completedReferralGrouping.groups.length);
  const completedReferralTarget = docProfile.scoring && docProfile.scoring.benchmarks
    ? docProfile.scoring.benchmarks.crossShare
    : null;
  const completedReferralState = trackedMetricState(r.cross.crossShare, completedReferralTarget);
  const hasCompletedReferralTarget = completedReferralTarget != null
    && completedReferralTarget !== ""
    && !isNaN(completedReferralTarget)
    && Number(completedReferralTarget) > 0;
  const shownV3Score = shownVecScores ? shownVecScores.v3 : undefined;
  html += `<div class="card vector-card" id="blkV3" data-vector-key="v3" style="border-top-color:${VECTOR_META.v3.color}">
    <div class="vhead"><h3 class="mt0">Вектор 3. Междисциплинарный подход <span class="badge ${VECTOR_META.v3.cls}">${VECTOR_META.v3.tag}</span></h3>
    <span>${vecBadge("v3", r, docProfile, shownV3Score)} ${blockBtn("blkV3")} ${r.cross.nazSlices.length ? segToggle("nazSeg", r.cross.nazSlices.map(s => ({ v: s, label: "назначения " + s + " мес" })), nazCur, "setNazSlice") : ""}</span></div>`;
  if (nz?.focus) {
    const focusOrder = (docProfile.crossFocus.items || []).map(item => item.name);
    for (const name of Object.keys(nz.focus.items)) if (!focusOrder.includes(name)) focusOrder.push(name);
    const configuredFocusNames = new Set((docProfile.crossFocus.items || []).map(item => item.name));
    const focusEntries = focusOrder.filter(name => configuredFocusNames.has(name) || nz.focus.items[name]);
    const focusAssignedEntries = focusEntries.filter(name => nz.focus.items[name] && nz.focus.items[name].assigned > 0);
    const focusResultEntries = focusEntries.filter(name => nz.focus.items[name] && nz.focus.items[name].resultQ > 0);
    const focusTitle = esc(nz.focus.title || "Фокусы междисциплинарного подхода");
    html += `<details ${collapsibleListAttrs("interdisciplinaryFocusPositions", false)} data-v3-section="focus">
      <summary class="collapsible-list-summary v3-tile">
        <span class="v3-tile-copy"><b>${focusTitle}</b><small>Окно назначений · ${nazCur} мес.</small></span>
        ${nz.focus.park ? `<span class="v3-tile-value"><strong>${fmtNum(nz.focus.used)} из ${fmtNum(nz.focus.park)}</strong><small>позиций выполнено</small></span>` : ""}
      </summary>
      <div class="collapsible-list-body"><div class="toolbar no-print">${copyBtn("copyTable", "tblNazFocus")}</div>
        ${focusTableHtml(nz.focus, focusEntries, "tblNazFocus")}
        <div class="grid cols-2 v3-charts">
        <div>${focusAssignedEntries.length ? `<h3 class="small muted" style="margin-bottom:6px">НАЗНАЧЕНО ПО ФОКУСАМ, ШТ. ${copyBtn("copyChart", "chNazFocusAssigned", "PNG")}</h3><div class="chart-box"><canvas id="chNazFocusAssigned"></canvas></div>` : '<p class="muted small">По фокусам пока нет назначений.</p>'}</div>
        <div>${focusResultEntries.length ? `<h3 class="small muted" style="margin-bottom:6px">ВЫПОЛНЕНО + ПРОДАНО ПО ФОКУСАМ, ШТ. ${copyBtn("copyChart", "chNazFocusResult", "PNG")}</h3><div class="chart-box"><canvas id="chNazFocusResult"></canvas></div>` : '<p class="muted small">По фокусам пока нет выполненных или проданных услуг.</p>'}</div>
        </div>
      </div></details>`;
  } else {
    html += `<div class="v3-tile v3-empty" data-v3-section="focus"><span class="v3-tile-copy"><b>Фокусы междисциплинарного подхода</b><small>${nz ? "Фокусы не настроены." : "Нет выгрузки «Назначения»."}</small></span></div>`;
  }
  if (r.cross.refByType && Object.keys(r.cross.refByType).length) {
    html += `<details ${collapsibleListAttrs("completedReferralDetails", false)} data-v3-section="revenue">
      <summary class="collapsible-list-summary v3-tile" id="completedReferralShare">
        <span class="v3-tile-copy"><b>Выполненные направления за месяц</b>
          <small>${monthLabel(mk)} · учтено ${fmtMoney(refCreditedTotal)} из ${fmtMoney(refWorkTotal)} выполненных</small>
          <small>Выручка с перенаправлениями ${fmtMoney(r.econ.revenueWithRef)} · источник: отчёт «Выработка»</small>
        </span>
        <span class="v3-tile-value"><strong class="tracked-value appointment-conversion-summary-value ${completedReferralState}">${fmtPct(r.cross.crossShare)}</strong>
          <small>доля в общей выработке${hasCompletedReferralTarget ? ` · цель ≥ ${fmtPct(Number(completedReferralTarget))}` : ""}</small>
        </span>
      </summary>
      <div class="collapsible-list-body"><div class="toolbar no-print">${copyBtn("copyTable", "tblRef")}</div>
      ${hasReferralRevenueFiltering ? `<div class="notice blue"><b>Правило учёта выручки:</b> все выполненные позиции показаны ниже, но ${fmtMoney(refWorkTotal - refCreditedTotal)} не входят в выручку от перенаправлений согласно настройкам профиля.</div>` : ""}
      ${hasCompletedReferralGrouping && completedReferralGrouping.unmatchedItems ? `<div class="notice warn"><b>Не сопоставлено с группами 1С:</b> ${fmtNum(completedReferralGrouping.unmatchedItems)} поз. Они показаны отдельной группой; остальные услуги объединены по структуре отчёта «Назначения».</div>` : ""}
      <table class="data referral-details-table" id="tblRef"><tr><th>${hasCompletedReferralGrouping ? "Тип / группа 1С / номенклатура" : "Тип"}</th><th class="num">Штук</th><th class="num">Выполнено</th><th class="num">Учтено в перенаправлениях</th></tr>`;
    let rtIdx = 0;
    if (hasCompletedReferralGrouping) {
      const sourceTree = new Map();
      for (const group of completedReferralGrouping.groups) {
        let siblings = sourceTree;
        let target = null;
        for (const part of [adminReferralType(group.type), ...(group.path || [])]) {
          if (!siblings.has(part)) siblings.set(part, { name: part, children: new Map(), items: {}, q: 0, s: 0, includedS: 0 });
          target = siblings.get(part);
          target.q += group.q || 0;
          target.s += group.s || 0;
          target.includedS += group.includedS || 0;
          siblings = target.children;
        }
        if (target) {
          for (const [name, values] of Object.entries(group.items || {})) {
            if (!target.items[name]) target.items[name] = { q: 0, s: 0, includedS: 0, excludedS: 0, inclusionReason: values.inclusionReason || "" };
            target.items[name].q += values.q || 0;
            target.items[name].s += values.s || 0;
            target.items[name].includedS += values.includedS || 0;
            target.items[name].excludedS += values.excludedS || 0;
          }
        }
      }
      const renderCompletedReferralNodes = (nodes, depth = 0, ancestorKeys = []) => {
        for (const node of nodes.values()) {
          const itemEntries = Object.entries(node.items || {}).sort((a, b) => b[1].s - a[1].s);
          const groupKey = "rt" + rtIdx++;
          const open = !!UI.openGroups[groupKey];
          const hasChildren = node.children.size > 0;
          const expandable = hasChildren || itemEntries.length > 0;
          const ancestors = [...ancestorKeys, groupKey];
          const ancestorAttr = ancestorKeys.length ? ` data-group-ancestors="${ancestorKeys.join(" ")}"` : "";
          const visible = ancestorKeys.every(key => Boolean(UI.openGroups[key]));
          html += `<tr class="grp-head source-group-head source-group-depth-${Math.min(depth, 3)}" data-g="${groupKey}"${ancestorAttr}${expandable ? ` onclick="toggleGroup('${groupKey}')"` : ""}${visible ? (expandable ? ' style="cursor:pointer"' : "") : ' style="display:none"'}>
            <td style="padding-left:${10 + depth * 22}px"><span id="tri_${groupKey}" class="muted">${expandable ? (open ? "▾" : "▸") : "·"}</span> <b>${esc(node.name)}</b></td>
            <td class="num"><b>${fmtNum(node.q)}</b></td><td class="num"><b>${fmtMoney(node.s)}</b></td><td class="num"><b>${fmtMoney(node.includedS)}</b></td></tr>`;
          if (hasChildren) renderCompletedReferralNodes(node.children, depth + 1, ancestors);
          for (const [name, values] of itemEntries) {
            const itemVisible = ancestors.every(key => Boolean(UI.openGroups[key]));
            const exclusionBadge = values.excludedS > 0 ? ` <span class="badge warn" title="${esc(values.inclusionReason || "Не учитывается по настройке")}">не учитывается</span>` : "";
            html += `<tr class="grp-sub ${groupKey}" data-group-ancestors="${ancestors.join(" ")}" ${itemVisible ? "" : 'style="display:none"'}><td class="small muted source-nomenclature" style="padding-left:${10 + (depth + 1) * 22}px">${esc(name)}${exclusionBadge}</td>
              <td class="num small muted">${fmtNum(values.q)}</td><td class="num small muted">${fmtMoney(values.s)}</td><td class="num small muted">${fmtMoney(values.includedS)}</td></tr>`;
          }
        }
      };
      renderCompletedReferralNodes(sourceTree);
    } else {
      for (const t of ["Товары", "Приемы", "Анализы", "Услуги"]) {
        const b = adminReferrals[t];
        if (!b) continue;
        const itEntries = Object.entries(b.items || {}).sort((a, bb) => bb[1].s - a[1].s);
        const gKey = "rt" + rtIdx++;
        const open = !!UI.openGroups[gKey];
        html += `<tr class="grp-head" data-g="${gKey}" ${itEntries.length ? `onclick="toggleGroup('${gKey}')" style="cursor:pointer"` : ""}>
          <td><span id="tri_${gKey}" class="muted">${itEntries.length ? (open ? "▾" : "▸") : "·"}</span> <b>${esc(t)}</b></td>
          <td class="num"><b>${fmtNum(b.q)}</b></td><td class="num"><b>${fmtMoney(b.s)}</b></td><td class="num"><b>${fmtMoney(b.includedS)}</b></td></tr>`;
        for (const [n, v] of itEntries) {
          const exclusionBadge = v.excludedS > 0 ? ` <span class="badge warn" title="${esc(v.inclusionReason || "Не учитывается по настройке")}">не учитывается</span>` : "";
          html += `<tr class="grp-sub ${gKey}" ${open ? "" : 'style="display:none"'}><td class="small muted" style="padding-left:26px">${esc(n)}${exclusionBadge}</td>
            <td class="num small muted">${fmtNum(v.q)}</td><td class="num small muted">${fmtMoney(v.s)}</td><td class="num small muted">${fmtMoney(v.includedS)}</td></tr>`;
        }
      }
    }
    html += `<tr><td><b>Всего выполнено</b></td><td class="num"></td><td class="num"><b>${fmtMoney(refWorkTotal)}</b></td><td class="num"></td></tr>
      <tr><td><b>Учтено в выручке от перенаправлений</b></td><td class="num"></td><td class="num"></td><td class="num"><b>${fmtMoney(refCreditedTotal)}</b></td></tr></table>
      <div class="v3-charts"><h3 class="section-title" style="margin:0 0 6px">ВЫРАБОТКА ОТ ПЕРЕНАПРАВЛЕНИЙ ${copyBtn("copyChart", "chNazStruct", "PNG")}</h3>
      <div class="chart-box"><canvas id="chNazStruct"></canvas></div></div></div></details>`;
  } else {
    html += `<div class="v3-tile v3-empty" data-v3-section="revenue"><span class="v3-tile-copy"><b>Выполненные направления за месяц</b><small>${monthLabel(mk)} · нет выполненных направлений в «Выработке».</small></span>
      <span class="v3-tile-value"><strong>${fmtPct(r.cross.crossShare)}</strong><small>доля в общей выработке</small></span></div>`;
  }
  if (nz) {
    const convTarget = docProfile.scoring && docProfile.scoring.benchmarks ? docProfile.scoring.benchmarks.nazConv : null;
    const convState = trackedMetricState(nz.totals.conv, convTarget);
    const hasConvTarget = convTarget != null && convTarget !== "" && !isNaN(convTarget) && Number(convTarget) > 0;
    const hasSourceGrouping = Boolean(nz.sourceGroups && nz.sourceGroups.length);
    html += `<details ${collapsibleListAttrs("appointmentConversionBlock", false)} data-v3-section="conversion"><summary class="collapsible-list-summary v3-tile appointment-conversion-summary">
      <span class="v3-tile-copy"><b>Конверсия назначений</b><small>Окно ${nazCur} мес. · ${fmtNum(nz.totals.resultQ)} из ${fmtNum(nz.totals.assigned)} назначений</small></span>
      <span class="v3-tile-value"><strong class="appointment-conversion-summary-value ${convState}">${fmtPct(nz.totals.conv)}</strong><small>${hasConvTarget ? `цель ≥ ${fmtPct(Number(convTarget))}` : "цель не установлена"}</small></span>
      </summary><div class="collapsible-list-body appointment-conversion-body">
      ${nz.totals.valid === false ? `<div class="notice bad"><b>Конверсия не рассчитана:</b> ${esc(nz.totals.issue)}. Проверьте состав исходной выгрузки.</div>` : ""}
      <p class="small muted v3-method">Услуги: выполнено + продано; товары: продано.</p>
      <details ${collapsibleListAttrs("appointmentDetails", false)}><summary class="collapsible-list-summary"><span>Детализация по услугам и группам 1С</span><span class="collapse-hint"></span></summary>
      <div class="collapsible-list-body">
      <div class="toolbar no-print appointment-conversion-actions"><button class="btn mini" onclick="expandAppointmentDetails()">Раскрыть все услуги</button>${copyBtn("copyTable", "tblNaz")}</div>
      ${hasSourceGrouping ? "" : `<div class="notice warn appointment-source-grouping-warning"><b>Нет группировки из 1С.</b> Эти назначения были загружены старой версией. Повторно обработайте исходные файлы на вкладке «Данные». <button class="btn mini no-print" type="button" onclick="switchTab('data')">Перейти к данным</button></div>`}
      <table class="data" id="tblNaz"><tr><th>${hasSourceGrouping ? "Вид услуги / специализация / номенклатура" : "Тип направления"}</th><th class="num">Назначено, шт</th><th class="num">Выполнено, шт</th><th class="num">Продано, шт</th><th class="num">Конверсия</th></tr>`;
    let ntIdx = 0;
    if (hasSourceGrouping) {
      const sourceTree = new Map();
      for (const group of nz.sourceGroups) {
        let siblings = sourceTree;
        for (const part of group.path || []) {
          if (!siblings.has(part)) siblings.set(part, {
            name: part, children: new Map(), items: {},
            assigned: 0, done: 0, soldQ: 0, resultQ: 0,
          });
          const node = siblings.get(part);
          node.assigned += group.assigned;
          node.done += group.done;
          node.soldQ += group.soldQ;
          node.resultQ += group.resultQ;
          siblings = node.children;
        }
        let target = null;
        if ((group.path || []).length) {
          let current = sourceTree;
          for (const part of group.path) {
            target = current.get(part);
            current = target.children;
          }
        }
        if (target) {
          for (const [name, values] of Object.entries(group.items || {})) target.items[name] = values;
        }
      }
      const renderSourceNodes = (nodes, depth = 0, ancestorKeys = []) => {
        for (const node of nodes.values()) {
          const itEntries = Object.entries(node.items || {}).filter(([n, v]) => v.assigned || v.done || v.soldQ);
          const gKey = "nsg" + ntIdx++;
          const open = !!UI.openGroups[gKey];
          const hasChildren = node.children.size > 0;
          const expandable = itEntries.length > 0 || hasChildren;
          const valid = validNaznachCounts(node);
          const conv = valid && node.assigned > 0 ? node.resultQ / node.assigned * 100 : null;
          const marker = expandable ? (open ? "▾" : "▸") : "·";
          const ancestorAttr = ancestorKeys.length ? ` data-group-ancestors="${ancestorKeys.join(" ")}"` : "";
          const initiallyVisible = ancestorKeys.every(key => Boolean(UI.openGroups[key]));
          const rowStyle = [initiallyVisible ? "" : "display:none", expandable ? "cursor:pointer" : ""].filter(Boolean).join(";");
          html += `<tr class="grp-head source-group-head source-group-depth-${Math.min(depth, 3)}" data-g="${gKey}"${ancestorAttr}${expandable ? ` onclick="toggleGroup('${gKey}')"` : ""}${rowStyle ? ` style="${rowStyle}"` : ""}>
            <td style="padding-left:${10 + depth * 22}px"><span id="tri_${gKey}" class="muted">${marker}</span> <span class="source-group-path"><span class="source-group-level">${esc(node.name)}</span></span></td>
            <td class="num"><b>${fmtNum(node.assigned)}</b></td><td class="num"><b>${fmtNum(node.done)}</b></td><td class="num"><b>${fmtNum(node.soldQ)}</b></td><td class="num"><b>${conv != null ? fmtPct(conv) : "—"}</b></td></tr>`;
          if (hasChildren) renderSourceNodes(node.children, depth + 1, [...ancestorKeys, gKey]);
          for (const [n, v] of itEntries) {
            const itemAncestors = [...ancestorKeys, gKey];
            const itemVisible = itemAncestors.every(key => Boolean(UI.openGroups[key]));
            html += `<tr class="grp-sub ${gKey}" data-group-ancestors="${itemAncestors.join(" ")}" ${itemVisible ? "" : 'style="display:none"'}><td class="small muted source-nomenclature" style="padding-left:${10 + (depth + 1) * 22}px">${esc(n)}</td>
              <td class="num small muted">${fmtNum(v.assigned)}</td><td class="num small muted">${fmtNum(v.done)}</td><td class="num small muted">${fmtNum(v.soldQ)}</td><td class="num small muted">${appointmentItemConversion(v)}</td></tr>`;
          }
        }
      };
      renderSourceNodes(sourceTree);
    } else {
      for (const t of ["Товары", "Приемы", "Анализы", "Услуги"]) {
        const b = adminAssignments[t];
        if (!b || (b.assigned === 0 && b.done === 0 && b.soldQ === 0)) continue;
        const itEntries = Object.entries(b.items || {}).filter(([n, v]) => v.assigned || v.done || v.soldQ).sort((a, bb) => (bb[1].soldSum + bb[1].assigned) - (a[1].soldSum + a[1].assigned));
        const gKey = "nt" + ntIdx++;
        const open = !!UI.openGroups[gKey];
        html += `<tr class="grp-head" data-g="${gKey}" ${itEntries.length ? `onclick="toggleGroup('${gKey}')" style="cursor:pointer"` : ""}>
          <td><span id="tri_${gKey}" class="muted">${itEntries.length ? (open ? "▾" : "▸") : "·"}</span> <b>${esc(t)}</b></td>
          <td class="num"><b>${fmtNum(b.assigned)}</b></td><td class="num"><b>${fmtNum(b.done)}</b></td><td class="num"><b>${fmtNum(b.soldQ)}</b></td><td class="num"><b>${b.conv != null ? fmtPct(b.conv) : "—"}</b></td></tr>`;
        for (const [n, v] of itEntries) {
          html += `<tr class="grp-sub ${gKey}" ${open ? "" : 'style="display:none"'}><td class="small muted" style="padding-left:26px">${esc(n)}</td>
            <td class="num small muted">${fmtNum(v.assigned)}</td><td class="num small muted">${fmtNum(v.done)}</td><td class="num small muted">${fmtNum(v.soldQ)}</td><td class="num small muted">${appointmentItemConversion(v)}</td></tr>`;
        }
      }
    }
    html += `<tr><td><b>Итого</b></td><td class="num"><b>${fmtNum(nz.totals.assigned)}</b></td><td class="num"><b>${fmtNum(nz.totals.done)}</b></td><td class="num"><b>${fmtNum(nz.totals.soldQ)}</b></td><td class="num"><b>${nz.totals.conv != null ? fmtPct(nz.totals.conv) : "—"}</b></td></tr></table></div></details>`;
    html += `</div></details>`;
  } else {
    html += `<div class="v3-tile v3-empty" data-v3-section="conversion"><span class="v3-tile-copy"><b>Конверсия назначений</b><small>Нет выгрузки «Назначения».</small></span></div>`;
  }
  html += "</div>";

  /* ---- В4 Клиентская база ---- */
  const kb = reportClientBaseSummary(UI.docId, mk, UI.kbWin);
  const kbSeries = adminClientBaseSeries(UI.docId, mk, UI.kbWin);
  const partitionHistory = clientBasePartitionHistorySection(UI.docId, mk);
  const partitionChart = partitionHistory.charts[0];
  let clientBaseHelp = "";
  html += `<div class="card vector-card" id="blkV4" data-vector-key="v4" data-client-base-methodology="report-partition-v1" style="border-top-color:${VECTOR_META.v4.color}">
    <div class="vhead"><h3 class="mt0">Вектор 4. Работа с клиентской базой <span class="badge ${VECTOR_META.v4.cls}">${VECTOR_META.v4.tag}</span></h3>
    <span>${vecBadge("v4", r, docProfile)} ${blockBtn("blkV4")} ${segToggle("doctorKbWin", [6,12,24,36].map(v => ({v, label: v + " мес."})), UI.kbWin, "setKbWin")}</span></div>`;
  if (!kb) {
    html += `<p class="notice blue">За ${esc(monthLabel(mk))} нет выгрузки «Давность посещений» ровно за ${fmtNum(UI.kbWin)} мес. Другой период не подставляется; отсутствие выгрузки не означает ноль пациентов.</p>`;
  } else {
    const specializationName = resolvedSpecializationName(UI.docId);
    const settingsScope = specializationName
      ? `специализации «${specializationName}»`
      : `отделения «${resolvedDepartmentName(UI.docId)}»`;
    const groupOrder = ["active", "loyalSleep", "newRisk", "lost"];
    const segmentOptions = groupOrder
      .filter(group => kb.groupAvailable[group])
      .map(group => ({ v: group, label: `${clientBaseGroupLabel(group)} · ${fmtNum(kb.seg[group])}` }));
    if (!segmentOptions.some(x => x.v === UI.clientSegment)) UI.clientSegment = segmentOptions.some(x => x.v === "newRisk") ? "newRisk" : segmentOptions[0]?.v;
    const selectedClients = clientRowsForSegment(kb, UI.clientSegment);
    const kbDyn = clientBaseDynamics(UI.docId, mk, UI.kbWin, reportClientBaseSummary);
    const actionText = kb.reactivationCandidates
      ? `Начните с группы «Новые в риске»${kb.groupAvailable.newRisk ? ` (${fmtNum(kb.seg.newRisk)})` : ""}, затем разберите лояльных спящих${kb.groupAvailable.loyalSleep ? ` (${fmtNum(kb.seg.loyalSleep)})` : ""}. Пациенты в списках отсортированы по исторической выручке.`
      : "Пациентов для реактивации сейчас нет.";
    const unavailableGroups = groupOrder.filter(group => !kb.groupAvailable[group]).map(clientBaseGroupLabel);
    const groupCards = groupOrder.filter(group => kb.groupAvailable[group]).map(group => {
      const cls = group === "active" || group === "loyal" ? "good" : group === "lost" ? "bad" : "warn";
      const keyIndicator = group === "active" || group === "lost";
      const lowerBetter = group === "newRisk" || group === "loyalSleep" || group === "lost";
      const share = clientBaseGroupPct(kb, group);
      const previousShare = kbDyn.prev && kbDyn.prev.groupAvailable[group] ? clientBaseGroupPct(kbDyn.prev, group) : null;
      return `<div class="kb-summary-card ${cls}${keyIndicator ? " key-indicator" : ""}" data-client-base-group="${group}">
        <div class="kb-summary-label">${esc(clientBaseGroupLabel(group))}${keyIndicator ? '<span class="kb-key-badge">ключевой показатель</span>' : ""}</div>
        <div class="kb-summary-value-line"><div class="kb-summary-value">${fmtPct(share)}</div><div class="kb-summary-meta">${fmtNum(kb.seg[group])} чел.</div></div>
        <div class="kb-share-movement">${esc(clientBaseShareMovement(share, previousShare))}</div>
        <div class="kb-share-comparison"><span>${esc(monthLabel(kbDyn.prevKey))}: <b>${fmtPct(previousShare)}</b></span><span>${esc(monthLabel(mk))}: <b>${fmtPct(share)}</b></span></div>
        <div class="kb-summary-trends">
          <div><span>К предыдущему месяцу</span>${kbTrendMarkup(share, previousShare, lowerBetter, "pp")}</div>
          <div><span>К среднему за ${kbDyn.year}</span>${kbTrendMarkup(share, kbDyn.avgGroupPct[group], lowerBetter, "pp")}</div>
        </div>
      </div>`;
    }).join("");
    clientBaseHelp = `<p><b>Источник данных:</b> ${esc(periodStr(kb.period))}, точное окно ${fmtNum(kb.window)} мес.</p>
      <p>Зелёным в таблице отмечены лучшие значения за показанный период, красным — худшие. Для лояльных и активных лучше большая доля, для остальных групп — меньшая.</p><p>${actionText}</p>`;
    html += `${unavailableGroups.length ? `<div class="notice blue"><b>Нет данных по группам:</b> ${esc(unavailableGroups.join(", "))}.</div>` : ""}
    <div class="kb-summary-grid">
      <div class="kb-summary-card" data-client-base-group="total">
        <div class="kb-summary-label">Общая база</div>
        <div class="kb-summary-value-line"><div class="kb-summary-value">${fmtNum(kb.total)} чел.</div><div class="kb-summary-share">100%</div></div>
        <div class="kb-summary-meta">уникальные пациенты · ${fmtNum(kb.visits)} визитов</div>
        <div class="kb-summary-trends">
          <div><span>К предыдущему месяцу</span>${kbTrendMarkup(kb.total, kbDyn.prev ? kbDyn.prev.total : null, false, "relative")}</div>
          <div><span>К среднему за ${kbDyn.year}</span>${kbTrendMarkup(kb.total, kbDyn.avgTotal, false, "relative")}</div>
        </div>
      </div>
      ${groupCards}
    </div>
    ${clientBaseShareHistoryHtml(kbSeries)}
      <div class="kb-action-controls no-print">
        ${kb.groupAvailable.newRisk && kb.seg.newRisk ? `<button class="btn mini primary" onclick="openClientSegment('newRisk')">Новые в риске · ${fmtNum(kb.seg.newRisk)}</button>` : ""}
        ${kb.groupAvailable.loyalSleep && kb.seg.loyalSleep ? `<button class="btn mini" onclick="openClientSegment('loyalSleep')">Лояльные спящие · ${fmtNum(kb.seg.loyalSleep)}</button>` : ""}
      </div>
    <div class="no-print" style="margin-top:12px"><details id="clientSegmentPatients" ${collapsibleListAttrs("clientSegmentPatients", false)}><summary class="collapsible-list-summary"><span>ПАЦИЕНТЫ ДЛЯ РАБОТЫ <span class="badge mut" id="clientSegmentPatientCount">${fmtNum(selectedClients.length)}</span></span><span class="collapse-hint"></span></summary>
      <div class="collapsible-list-body"><div class="vhead"><span class="small muted">Выберите сегмент базы</span>${segToggle("clientSegmentSeg", segmentOptions, UI.clientSegment, "setClientSegment")}</div>
      <div style="overflow-x:auto;margin-top:8px"><table class="data" id="tblClientSegment"><thead><tr><th>Пациент</th><th>Признак</th><th class="num">Визитов</th><th class="num">Дней с визита</th><th class="num">Историческая выручка</th></tr></thead><tbody id="clientSegmentRows">${clientSegmentRowsMarkup(selectedClients)}</tbody>
      </table><p class="small muted" id="clientSegmentLimitNote" ${selectedClients.length > 250 ? "" : "hidden"}>${clientSegmentLimitMarkup(selectedClients)}</p></div></div></details></div>
    `;
  }

  if (!kb) html += clientBaseShareHistoryHtml(kbSeries);
  html += `<section class="kb-partition-history" data-client-base-partition-history>
    <h3 class="small muted">${esc(partitionHistory.title.toUpperCase())} ${partitionChart ? copyBtn("copyChart", "chSegments", "PNG") : ""}</h3>
    ${partitionHistory.note.split("\n").map(note => `<p class="small muted">${esc(note)}</p>`).join("")}
    ${partitionChart ? `<div class="chart-box" style="height:${Math.max(260, partitionChart.labels.length * 42 + 85)}px"><canvas id="chSegments"></canvas></div>` : ""}
    <details><summary>Правила четырёх групп за 36 месяцев</summary>
      <ul>${partitionHistory.rows.map(([label, rule]) => `<li><b>${esc(label)}</b> — ${esc(rule)}.</li>`).join("")}</ul>
    </details></section>`;
  html += globalThis.klinvektReportPresentation.clientBaseDefinitionsHtml(clientBaseDefinitionSection(deptParams(UI.docId)))
    + (kb && !kb.groupAvailable.active ? `<p class="notice blue">Нет точной выгрузки клиентской базы за выбранный период.</p>` : "")
    + globalThis.klinvektReportPresentation.reportHelpHtml(clientBaseHelp) + '</div>';

  /* ---- В5 Лояльность ---- */
  const L = r.loyalty;
  const pvCur = L.pvSlices[UI.pvSlice] ? UI.pvSlice : (L.slices.find(s => L.pvSlices[s]) || null);
  const pv = pvCur != null ? L.pvSlices[pvCur] : null;
  const B5 = docProfile.scoring.benchmarks;
  const schedValue = L.sched ? L.sched.pct : null;
  const ownRecValue = L.ownRec ? L.ownRec.pct : null;
  const courseValue = L.courseIdx;
  const freqValue = L.freq12;
  const pvValue = pv ? pv.pct : null;
  const schedDyn = doctorMetricDynamics(UI.docId, mk, rr => rr.loyalty.sched ? rr.loyalty.sched.pct : null);
  const ownRecDyn = doctorMetricDynamics(UI.docId, mk, rr => rr.loyalty.ownRec ? rr.loyalty.ownRec.pct : null);
  const courseDyn = doctorMetricDynamics(UI.docId, mk, rr => rr.loyalty.courseWin === L.courseWin ? rr.loyalty.courseIdx : null);
  const freqDyn = doctorMetricDynamics(UI.docId, mk, rr => rr.loyalty.freq12);
  const pvDyn = doctorMetricDynamics(UI.docId, mk, rr => pvCur != null && rr.loyalty.pvSlices[pvCur] ? rr.loyalty.pvSlices[pvCur].pct : null);
  html += `<div class="card vector-card" id="blkV5" style="border-top-color:${VECTOR_META.v5.color}">
    <div class="vhead"><h3 class="mt0">Вектор 5. Лояльность и удержание <span class="badge ${VECTOR_META.v5.cls}">${VECTOR_META.v5.tag}</span></h3>
    <span>${vecBadge("v5", r, docProfile)} ${blockBtn("blkV5")} ${L.slices.length ? segToggle("pvSeg", L.slices.map(s => ({ v: s, label: "первичка " + s + " мес" })), pvCur, "setPvSlice") : ""}</span></div>
    <div class="metric-highlights">
      ${metricHighlight("Загрузка расписания", fmtPct(schedValue), L.sched ? `записано ${minToHours(L.sched.busyMin)} из ${minToHours(L.sched.normaMin)} по графику` : "нет выгрузки «Загрузка расписания»", trackedMetricState(schedValue, B5.schedLoad), metricGoalText(B5.schedLoad, fmtPct), metricHistoryMarkup(schedValue, schedDyn, "pp", "", 1, fmtPct))}
      ${metricHighlight("Собственная запись в 1С", fmtPct(ownRecValue), L.ownRec ? (r.traffic.visits ? `${fmtNum(L.ownRec.count)} собственных записей / ${fmtNum(r.traffic.visits)} всех визитов за месяц × 100%` : "выгрузка записей есть, но нет общего количества визитов за месяц") : `нет выгрузки «Записи в 1С» за ${monthLabel(mk)}; значения ниже относятся к другим месяцам`, trackedMetricState(ownRecValue, B5.ownRecords), metricGoalText(B5.ownRecords, fmtPct), metricHistoryMarkup(ownRecValue, ownRecDyn, "pp", "", 1, fmtPct))}
      ${metricHighlight(`Курсовое лечение: ≥${L.courseX} виз. за ${L.courseM} мес.`, fmtPct(courseValue), courseValue != null ? `${fmtNum(L.courseCnt)} чел. · точное окно ${L.courseM} мес.` : `нужна выгрузка «Давности» ровно за ${L.courseM} мес.`, trackedMetricState(courseValue, B5.courseIdx), metricGoalText(B5.courseIdx, fmtPct), metricHistoryMarkup(courseValue, courseDyn, "pp", "", 1, fmtPct))}
      ${metricHighlight("Индекс возвращаемости за 12 мес.", freqValue != null ? fmtNum(freqValue, 2) : "—", "визитов на пациента", trackedMetricState(freqValue, null), metricGoalText(null, fmtNum), metricHistoryMarkup(freqValue, freqDyn, "absolute", "", 2, v => fmtNum(v, 2)))}
      ${metricHighlight(`Возвращаемость первички (${pvCur != null ? pvCur : "—"} мес.)`, fmtPct(pvValue), pv ? (pv.valid === false ? `ошибка данных: ${pv.issue}` : `первичных: ${fmtNum(pv.first)}, вернулось: ${fmtNum(pv.ret)}, не вернулось: ${fmtNum(pv.notRet)}`) : "нет выгрузки первички", trackedMetricState(pvValue, B5.pervichka), metricGoalText(B5.pervichka, fmtPct), metricHistoryMarkup(pvValue, pvDyn, "pp", "", 1, fmtPct))}
    </div>${primaryPatientsReportHtml(UI.docId, mk)}</div>`;

  /* ---- В6 Репутация ---- */
  html += doctorReputationHtml(UI.docId, mk, r, docProfile);

  html += doctorSemanticSectionClose();

  /* ---- 3. Годовая динамика показателей ---- */
  html += doctorSemanticSectionOpen(3, "Годовая динамика показателей", "Графики и таблицы изменения показателей по месяцам");

  /* ---- выручка по месяцам: горизонтальная стековая ---- */
  html += `<div class="card" id="blkStack"><div class="vhead"><h3 class="mt0">Собственная выручка по категориям и выручка от перенаправлений</h3><span>${copyBtn("copyChart", "chStack", "PNG")} ${blockBtn("blkStack")}</span></div><div class="chart-box" style="height:${Math.max(200, 60 + monthKeysSorted().length * 44)}px"><canvas id="chStack"></canvas></div></div>`;

  /* ---- многомесячная динамика показателей ---- */
  const docDyn = adminDoctorDynamics(UI.docId, mk, UI.kbWin);
  const docDynamicsNoteKey = `doctor|${mk}|${UI.docId}`;
  if (docDyn && docDyn.months.length) {
    const doctorScoresHtml = DB.settings.showScores && docDyn.months.length >= 2
      ? `<div id="chScoresWrap"><h3 class="small muted" style="margin:14px 0 6px">ОБЩИЙ БАЛЛ ПО МЕСЯЦАМ ${copyBtn("copyChart", "chScores", "PNG")}</h3>
        <div class="chart-box score-chart"><canvas id="chScores"></canvas></div></div>`
      : "";
    html += dynamicsHtml(docDyn, "blkDyn", "Динамика показателей по месяцам",
      `С января по ${monthLabel(mk)}: пропуски обозначены точкой; последний месяц сравнивается с прошлым и со средним предыдущих месяцев; жирным — текущий месяц.`,
      docDynamicsNoteKey,
      doctorScoresHtml,
      false);
    html += "</div>"; // закрываем карточку динамики
  } else {
    html += '<div class="card"><p class="muted small">Для графиков и таблиц динамики пока недостаточно данных.</p></div>';
  }
  html += doctorSemanticSectionClose();

  /* ---- 4. Выводы и фокусы развития ---- */
  html += doctorSemanticSectionOpen(4, "Выводы и фокусы развития", "Точки роста, зоны риска и комментарий");
  if (docDyn && docDyn.months.length) {
    const docNarrative = dynamicNarrativeValue(docDynamicsNoteKey, docDyn);
    html += `<div class="card dynamics-final-card dynamics-conclusion-card" id="blkDynOutcome">
      ${dynamicsOutcomeHtml(docDyn, "blkDyn", docDynamicsNoteKey, docNarrative, "blkDynOutcome")}
    </div>`;
  } else {
    html += '<div class="card dynamics-conclusion-card"><p class="muted small">Вывод появится после загрузки данных врача.</p></div>';
  }
  html += doctorSemanticSectionClose();

  body.innerHTML = html;

  /* -------- графики -------- */
  renderClientBasePartitionChart(partitionChart);
  if (docDyn && DB.settings.showScores && docDyn.months.length >= 2) {
    for (const vector of ["v1", "v2", "v3", "v4", "v5", "v6"]) {
      const block = document.getElementById("blkV" + vector[1]);
      block.insertAdjacentHTML("beforeend", doctorVectorScoreChartHtml(vector, docDyn));
      const rendered = renderScoresChart("chScore_" + vector, docDyn.months,
        k => {
          const rr = docDyn.results[k];
          return vector === "v3" && scoreNazSlice != null && rr?.scores?.v3ByNaz
            ? rr.scores.v3ByNaz[scoreNazSlice] ?? null : rr?.scores?.vec[vector] ?? null;
        }, vector);
      if (!rendered) block.querySelector(".doctor-vector-score-history")?.remove();
    }
  }
  const vy = r.extras.vy;
  if (vy && vy.ownSum > 0 && r.product) {
    const chartGroups = [...Object.keys(docProfile.groups)];
    for (const g of Object.keys(r.product.byGroup)) if (!chartGroups.includes(g)) chartGroups.push(g);
    const entries = chartGroups.map(g => [g, r.product.byGroup[g] ? r.product.byGroup[g].s : 0]).filter(x => x[1] > 0);
    chart("chRevStruct", {
      type: "doughnut",
      data: { labels: entries.map(x => x[0]), datasets: [{ data: entries.map(x => x[1]), backgroundColor: entries.map(x => groupColor(docProfile, x[0])) }] },
      options: {
        plugins: {
          legend: { position: "right" },
          datalabels: dlDoughnut(() => vy.ownSum),
          tooltip: { callbacks: { label: c => c.label + ": " + fmtMoney(c.raw) + " (" + fmtPct(c.raw / vy.ownSum * 100) + ")" } },
        },
        maintainAspectRatio: false,
      },
    });
    const exOrderAll = docProfile.expertise.items.map(d => d.name);
    for (const nm of Object.keys(r.product.expert || {})) if (!exOrderAll.includes(nm)) exOrderAll.push(nm);
    const devNames = exOrderAll.filter(nm => r.product.expert[nm]);
    if (devNames.length && docProfile.expertise.mode !== "none") {
      const devCols = devNames.map(nm => deviceColor(docProfile, nm)); // цвет закреплён за позицией на обеих диаграммах
      chart("chDevices", {
        type: "doughnut",
        data: { labels: devNames, datasets: [{ data: devNames.map(nm => r.product.expert[nm].q), backgroundColor: devCols }] },
        options: {
          plugins: {
            legend: { position: "right" },
            datalabels: {
              display: () => UI.showLabels,
              color: "#fff", font: { size: 11, weight: "700" },
              formatter: v => fmtNum(v),
            },
          },
          maintainAspectRatio: false,
        },
      });
      const devMoneyTotal = devNames.reduce((a, nm) => a + r.product.expert[nm].s, 0);
      chart("chDevicesMoney", {
        type: "doughnut",
        data: { labels: devNames, datasets: [{ data: devNames.map(nm => r.product.expert[nm].s), backgroundColor: devCols }] },
        options: {
          plugins: {
            legend: { position: "right" },
            datalabels: dlDoughnut(() => devMoneyTotal),
            tooltip: { callbacks: { label: c => c.label + ": " + fmtMoney(c.raw) + " (" + fmtPct(c.raw / (devMoneyTotal || 1) * 100) + ")" } },
          },
          maintainAspectRatio: false,
        },
      });
    }
  }
  // круговая структуры направлений (В5)
  if (r.cross.refByType && Object.keys(r.cross.refByType).length) {
    const refEntries = Object.entries(adminReferrals).map(([type, values]) => [type, values.s]).filter(x => x[1] > 0);
    const refColors = { "Товары": "#db2777", "Приемы": "#d97706", "Анализы": "#0d9488", "Услуги": "#2563eb" };
    const refTotal = refEntries.reduce((a, x) => a + x[1], 0);
    chart("chNazStruct", {
      type: "doughnut",
      data: { labels: refEntries.map(x => x[0]), datasets: [{ data: refEntries.map(x => x[1]), backgroundColor: refEntries.map(x => refColors[x[0]]) }] },
      options: {
        plugins: {
          legend: { position: "right" },
          datalabels: dlDoughnut(() => refTotal),
          tooltip: { callbacks: { label: c => c.label + ": " + fmtMoney(c.raw) + " (" + fmtPct(c.raw / refTotal * 100) + ")" } },
        },
        maintainAspectRatio: false,
      },
    });
  }
  if (nz && nz.focus) {
    const focusOrder = (docProfile.crossFocus.items || []).map(item => item.name);
    for (const name of Object.keys(nz.focus.items)) if (!focusOrder.includes(name)) focusOrder.push(name);
    const focusAssignedNames = focusOrder.filter(name => nz.focus.items[name] && nz.focus.items[name].assigned > 0);
    const focusResultNames = focusOrder.filter(name => nz.focus.items[name] && nz.focus.items[name].resultQ > 0);
    if (focusAssignedNames.length) {
      chart("chNazFocusAssigned", {
        type: "doughnut",
        data: { labels: focusAssignedNames, datasets: [{ data: focusAssignedNames.map(name => nz.focus.items[name].assigned), backgroundColor: focusAssignedNames.map(name => crossFocusColor(docProfile, name)) }] },
        options: {
          plugins: {
            legend: { position: "right" },
            datalabels: { display: () => UI.showLabels, color: "#fff", font: { size: 11, weight: "700" }, formatter: value => fmtNum(value) },
          },
          maintainAspectRatio: false,
        },
      });
    }
    if (focusResultNames.length) {
      chart("chNazFocusResult", {
        type: "doughnut",
        data: { labels: focusResultNames, datasets: [{ data: focusResultNames.map(name => nz.focus.items[name].resultQ), backgroundColor: focusResultNames.map(name => crossFocusColor(docProfile, name)) }] },
        options: {
          plugins: {
            legend: { position: "right" },
            datalabels: { display: () => UI.showLabels, color: "#fff", font: { size: 11, weight: "700" }, formatter: value => fmtNum(value) },
          },
          maintainAspectRatio: false,
        },
      });
    }
  }
  // стековая по месяцам (группы — из профиля отделения врача + сиротские)
  const keys = monthKeysSorted();
  const docGroups = [...Object.keys(docProfile.groups)];
  if (r.product) for (const g of Object.keys(r.product.byGroup)) if (!docGroups.includes(g)) docGroups.push(g);
  const dsMap = {};
  const refRevenueByMonth = [];
  for (const g of docGroups) dsMap[g] = [];
  for (const k of keys) {
    const vv = vyrabotkaSummary(UI.docId, k);
    refRevenueByMonth.push(vv && vv.refIncludedSum ? vv.refIncludedSum : 0);
    for (const g of docGroups) {
      dsMap[g].push(vv && vv.byGroup[g] ? vv.byGroup[g].s : 0);
    }
  }
  const monthTotals = keys.map((k, i) => docGroups.reduce((a, g) => a + (dsMap[g][i] || 0), 0));
  const maxTotal = Math.max(0, ...monthTotals);
  const maxRefRevenue = Math.max(0, ...refRevenueByMonth);
  const mirrorMax = Math.max(maxTotal, maxRefRevenue, 1);
  const mirrorGap = mirrorMax * 0.08;
  const mirrorExtent = mirrorMax * 1.24 + mirrorGap;
  const ownRanges = {};
  for (const g of docGroups) ownRanges[g] = [];
  for (let i = 0; i < keys.length; i++) {
    let cursor = -mirrorGap - monthTotals[i];
    for (const g of docGroups) {
      const amount = dsMap[g][i] || 0;
      ownRanges[g].push([cursor, cursor + amount]);
      cursor += amount;
    }
  }
  const refRevenueColor = "#334155";
  const revenueDatasets = docGroups.filter(g => dsMap[g].some(v => v > 0)).map(g => ({
    label: g,
    data: ownRanges[g],
    mirrorValues: dsMap[g],
    mirrorSide: "own",
    backgroundColor: groupColor(docProfile, g),
    grouped: false,
    barPercentage: 0.72,
    categoryPercentage: 0.82,
    borderColor: "#ffffff",
    borderWidth: 1,
  }));
  revenueDatasets.push({
    label: "Выручка от перенаправлений",
    data: refRevenueByMonth.map(amount => [mirrorGap, mirrorGap + amount]),
    mirrorValues: refRevenueByMonth,
    mirrorSide: "ref",
    backgroundColor: refRevenueColor,
    grouped: false,
    barPercentage: 0.72,
    categoryPercentage: 0.82,
    borderColor: "#ffffff",
    borderWidth: 1,
  });
  chart("chStack", {
    type: "bar",
    plugins: [mirrorRevenuePlugin],
    data: {
      labels: keys.map(monthLabel),
      datasets: revenueDatasets,
    },
    options: {
      indexAxis: "y",
      maintainAspectRatio: false,
      layout: { padding: { top: 24, left: 90, right: 90 } },
      plugins: {
        legend: { position: "bottom" },
        mirrorRevenue: { gap: mirrorGap, ownTotals: monthTotals, refTotals: refRevenueByMonth },
        datalabels: {
          display: ctx => {
            const amount = Number(ctx.dataset.mirrorValues && ctx.dataset.mirrorValues[ctx.dataIndex]) || 0;
            if (!UI.showLabels || amount <= 0) return false;
            if (ctx.dataset.mirrorSide === "ref") return true;
            return amount / (monthTotals[ctx.dataIndex] || 1) > 0.055;
          },
          color: "#fff",
          anchor: "center",
          align: "center",
          font: { size: 11, weight: "700" },
          formatter: (_value, ctx) => {
            const amount = Number(ctx.dataset.mirrorValues && ctx.dataset.mirrorValues[ctx.dataIndex]) || 0;
            return amount >= 1000000 ? (amount / 1000000).toFixed(1) + " млн" : Math.round(amount / 1000) + " т.";
          },
        },
        tooltip: { callbacks: { label: c => c.dataset.label + ": " + fmtMoney(c.dataset.mirrorValues[c.dataIndex] || 0) } },
      },
      scales: {
        x: {
          min: -mirrorExtent,
          max: mirrorExtent,
          grid: { color: ctx => Math.abs(ctx.tick.value) < 1 ? "#cbd5e1" : "rgba(148,163,184,.22)" },
          ticks: {
            callback: value => Math.abs(value) < mirrorGap * 0.75 ? "" : (Math.abs(value) / 1000000).toFixed(1) + " млн",
          },
        },
        y: { stacked: false },
      },
    },
  });
  // графики динамики + баллы по векторам
  if (docDyn && docDyn.months.length >= 2) {
    renderDynCharts(docDyn, "blkDyn");
    if (DB.settings.showScores) {
      const rendered = renderScoresChart("chScores", docDyn.months,
        k => { const rr = docDyn.results[k]; return rr && rr.scores ? rr.scores.total : null; }, "total");
      if (!rendered) document.getElementById("chScoresWrap")?.remove();
    }
  }
}

function doctorReputationHtml(docId, mk, r = null, docProfile = profileForDoctor(docId)) {
  const man6 = r?.extras?.man6 || DB.months[mk]?.manual6?.[docId] || {};
  const rep = r?.rep || reputationSummary(man6);
  const B6 = docProfile.scoring.benchmarks;
  const { avgRating: ratingValue, nps: npsValue, reviews: reviewsValue, reviewsMinimum, platforms } = rep;
  const reviewsLabel = reviewsValue != null ? fmtNum(reviewsValue) + " шт."
    : reviewsMinimum > 0 ? "≥ " + fmtNum(reviewsMinimum) + " шт." : "—";
  const reviewsDetail = reviewsMinimum > 0 ? "Подтверждённый минимум за месяц"
    : reviewsMinimum != null ? "Часть площадок не подтвердила данные" : "новые отзывы за выбранный месяц по всем площадкам";
  const history = (field, value, mode, unit, digits, format) => r
    ? metricHistoryMarkup(value, doctorMetricDynamics(docId, mk, result => result.rep?.[field] ?? null), mode, unit, digits, format)
    : "";
  const ratingText = value => fmtNum(value, 2) + " ★";
  const reviewsText = value => fmtNum(value) + " шт.";
  const inp = (id, val, step, max, min = 0) => `<input type="number" id="m6_${id}" value="${esc(val ?? "")}" min="${min}" ${max != null ? `max="${max}"` : ""} step="${step}" style="width:90px">`;

  return `<div class="card vector-card" id="blkV6" data-vector-key="v6" style="border-top-color:${VECTOR_META.v6.color}">
    <div class="vhead"><h3 class="mt0">Вектор 6. Репутация и NPS <span class="badge ${VECTOR_META.v6.cls}">${VECTOR_META.v6.tag}</span></h3>
    <span>${r ? `${vecBadge("v6", r, docProfile)} ${blockBtn("blkV6")}` : ""} ${ratingValue != null ? `<span class="vscore">${ratingText(ratingValue)}</span>` : ""}</span></div>
    <div class="metric-highlights">
      ${metricHighlight("Средний рейтинг площадок", ratingValue != null ? ratingText(ratingValue) : "—", "среднее по заполненным площадкам", trackedMetricState(ratingValue, B6.rating), metricGoalText(B6.rating, ratingText), history("avgRating", ratingValue, "absolute", " балла", 2, ratingText))}
      ${metricHighlight("NPS", fmtPct(npsValue), "индекс готовности рекомендовать", trackedMetricState(npsValue, B6.nps), metricGoalText(B6.nps, fmtPct), history("nps", npsValue, "pp", "", 1, fmtPct))}
      ${metricHighlight("Новые отзывы", reviewsLabel, reviewsDetail, trackedMetricState(reviewsValue, B6.reviews), metricGoalText(B6.reviews, reviewsText), history("reviews", reviewsValue, "absolute", " шт.", 0, reviewsText))}
      ${metricHighlight("Всего отзывов на 4 площадках", reputationReviewCountMarkup(rep), "накопленное количество на дату выбранного месяца", "", "", "")}
    </div>
    <h3 class="section-title" style="margin:4px 0 8px">РЕЙТИНГИ ПО ПЛОЩАДКАМ</h3>
    <div class="rating-platform-grid">${platforms.map(({ name, rating, reviews }) => `<div class="rating-platform-card"><div class="rating-platform-heading"><span>${esc(name)}</span><strong>${rating != null ? `${fmtNum(rating, 1)} ★` : "—"}</strong></div><div class="rating-platform-count"><span>Количество отзывов</span><strong>${reviews != null ? reviewsText(reviews) : "—"}</strong></div></div>`).join("")}</div>
    <h3 class="section-title no-print" style="margin:12px 0 8px">РЕДАКТИРОВАНИЕ ДАННЫХ РЕПУТАЦИИ</h3>
    <div class="flex no-print" style="margin-top:8px">
      ${REPUTATION_PLATFORMS.map(({ key, name }) => `<div class="reputation-platform-editor"><b>${esc(name)}</b><label class="fld"><span>Рейтинг (0–5)</span>${inp(key, man6[key], "0.1", 5)}</label><label class="fld"><span>Всего отзывов</span>${inp(key + "Reviews", man6[key + "Reviews"], "1")}</label></div>`).join("")}
      <label class="fld"><span>NPS (−100…100)</span>${inp("nps", man6.nps, "1", 100, -100)}</label>
      <label class="fld"><span>Новых отзывов</span>${inp("reviews", man6.reviews, "1")}</label>
      <button class="btn primary" onclick="saveManual6()">Сохранить</button>
    </div></div>`;
}

function saveManual6() {
  const mk = UI.docMonth, id = UI.docId;
  if (!mk || !id) return;
  const val = k => {
    const el = document.getElementById("m6_" + k);
    if (el.validity?.badInput) return NaN;
    return el.value.trim() === "" ? null : Number(el.value);
  };
  const rec = { prodoctorov: val("prodoctorov"), napopravku: val("napopravku"), doctu: val("doctu"), sberhealth: val("sberhealth"), nps: val("nps"), reviews: val("reviews") };
  for (const { key } of REPUTATION_PLATFORMS) rec[key + "Reviews"] = val(key + "Reviews");
  const ratings = [rec.prodoctorov, rec.napopravku, rec.doctu, rec.sberhealth].filter(v => v != null);
  const counts = [rec.reviews, ...REPUTATION_PLATFORMS.map(({ key }) => rec[key + "Reviews"])].filter(v => v != null);
  if (Object.values(rec).some(v => v != null && !Number.isFinite(v)) || ratings.some(v => v < 0 || v > 5)
    || (rec.nps != null && (rec.nps < -100 || rec.nps > 100)) || counts.some(v => !Number.isSafeInteger(v) || v < 0)) {
    toast("Проверьте диапазоны: рейтинги 0–5, NPS −100…100, отзывы — целое число ≥ 0", true);
    return;
  }
  const existing = DB.months[mk]?.manual6?.[id];
  if (rec.reviews == null && existing?.reviews == null && existing?.reviewsMinimum != null) rec.reviewsMinimum = existing.reviewsMinimum;
  const empty = Object.values(rec).every(v => v == null);
  if (existing?.reviewImportId && reputationImportFields().every(key => (rec[key] ?? null) === (existing[key] ?? null))) {
    rec.reviewImportId = existing.reviewImportId;
  }
  ensureMonth(mk);
  if (empty) delete DB.months[mk].manual6[id];
  else DB.months[mk].manual6[id] = rec;
  saveLocal({ months: [mk] });
  toast(empty ? "Данные репутации очищены" : "Репутация сохранена");
  renderDoctor();
}

/* ================= СТРАНИЦА: ОТЧЁТ ================= */

let pendingPdfExportTargets = [];

function groupPdfExportTargets(targets) {
  const departments = new Map();
  const ensureDepartment = name => {
    if (!departments.has(name)) departments.set(name, { name, report: null, specializations: new Map() });
    return departments.get(name);
  };
  const ensureSpecialization = (department, name) => {
    if (!department.specializations.has(name)) department.specializations.set(name, { name, report: null, doctors: [] });
    return department.specializations.get(name);
  };
  targets.forEach((target, index) => {
    const department = ensureDepartment(target.departmentName || "Не распределено");
    if (target.kind === "Отделение") {
      department.report = { target, index };
      return;
    }
    const specializationName = target.kind === "Специализация"
      ? target.name
      : (target.specializationName || "Без специализации");
    const specialization = ensureSpecialization(department, specializationName);
    if (target.kind === "Специализация") specialization.report = { target, index };
    else specialization.doctors.push({ target, index });
  });
  return [...departments.values()];
}

function pdfExportChoice(index, title, subtitle, level) {
  return `<label class="pdf-choice-item pdf-choice-${level}"><input type="checkbox" data-pdf-target-index="${index}" checked>
    <span><b>${esc(title)}</b>${subtitle ? `<small>${esc(subtitle)}</small>` : ""}</span></label>`;
}

function pdfExportDialogMarkup(targets) {
  return groupPdfExportTargets(targets).map(department => `<div class="pdf-choice-department-group">
    <div class="pdf-choice-department-title">${esc(department.name)}</div>
    ${department.report ? pdfExportChoice(department.report.index, "Отчёт отделения", department.name, "department") : ""}
    ${[...department.specializations.values()].map(specialization => `<div class="pdf-choice-specialization-group">
      <div class="pdf-choice-specialization-title">${esc(specialization.name)}</div>
      ${specialization.report ? pdfExportChoice(specialization.report.index, "Отчёт специализации", specialization.name, "specialization") : ""}
      ${specialization.doctors.length ? `<div class="pdf-choice-doctors">${specialization.doctors.map(doctor => pdfExportChoice(doctor.index, doctor.target.name, "Отчёт врача", "doctor")).join("")}</div>` : ""}
    </div>`).join("")}
  </div>`).join("");
}

function selectedPdfExportTargets() {
  const list = document.getElementById("pdfExportDialogList");
  if (!list) return [];
  return [...list.querySelectorAll("input[data-pdf-target-index]:checked")]
    .map(input => pendingPdfExportTargets[Number(input.dataset.pdfTargetIndex)])
    .filter(Boolean);
}

function updatePdfExportDialogState() {
  const selected = selectedPdfExportTargets();
  const counts = { "Отделение": 0, "Специализация": 0, "Врач": 0 };
  selected.forEach(target => { counts[target.kind]++; });
  const status = document.getElementById("pdfExportDialogStatus");
  if (status) status.textContent = selected.length
    ? `Выбрано: ${selected.length} PDF · отделений ${counts["Отделение"]} · специализаций ${counts["Специализация"]} · врачей ${counts["Врач"]}`
    : "Ничего не выбрано";
  const start = document.getElementById("pdfExportDialogStart");
  if (start) start.disabled = selected.length === 0;
}

function setAllPdfExportDialogChoices(checked) {
  const list = document.getElementById("pdfExportDialogList");
  if (!list) return;
  list.querySelectorAll("input[data-pdf-target-index]").forEach(input => { input.checked = Boolean(checked); });
  updatePdfExportDialogState();
}

function closePdfExportDialog() {
  const dialog = document.getElementById("pdfExportDialog");
  if (dialog && dialog.open) dialog.close();
}

function openPdfExportDialog() {
  const mk = UI.repMonth;
  if (!mk || !DB.months[mk]) { toast("Сначала выберите месяц с данными", true); return; }
  pendingPdfExportTargets = pdfReportTargets(mk);
  if (!pendingPdfExportTargets.length) { toast("За выбранный месяц нет отчётов для выгрузки", true); return; }
  document.getElementById("pdfExportDialogMonth").textContent = `${monthLabel(mk)} · отметьте конкретные отчёты`;
  const list = document.getElementById("pdfExportDialogList");
  list.innerHTML = pdfExportDialogMarkup(pendingPdfExportTargets);
  list.scrollTop = 0;
  updatePdfExportDialogState();
  document.getElementById("pdfExportDialog").showModal();
}

async function startPdfExportFromDialog() {
  const targets = selectedPdfExportTargets();
  if (!targets.length) { updatePdfExportDialogState(); return; }
  closePdfExportDialog();
  return exportAllReportsToFolder(targets);
}

function renderReport() {
  const revision = ++reportRenderRevision;
  const months = monthKeysSorted();
  const mSel = document.getElementById("repMonth");
  const sSel = document.getElementById("repScope");
  const body = document.getElementById("reportBody");
  const kbControl = document.getElementById("repKbWinControl");
  if (kbControl) kbControl.innerHTML = `<span class="small muted">База:</span> ${segToggle("repKbWinSeg", [
    { v: 12, label: "1 год" }, { v: 24, label: "2 года" }, { v: 36, label: "3 года" },
  ], UI.repKbWin, "setReportKbWin")}`;
  setControlsDisabled(["repMonth", "repScope", "btnExportAllPdf", "btnExportViewerPackage", "btnPrint"], !months.length);
  if (!months.length) {
    body.innerHTML = '<div class="card"><p class="muted">Загрузите данные на вкладке «Данные».</p></div>';
    mSel.innerHTML = ""; sSel.innerHTML = "";
    return;
  }
  if (!UI.repMonth || !DB.months[UI.repMonth]) UI.repMonth = months[months.length - 1];
  const mk = UI.repMonth;
  mSel.innerHTML = months.map(k => `<option value="${k}" ${k === mk ? "selected" : ""}>${monthLabel(k)}</option>`).join("");
  const core = sortDoctorIdsAlphabetically(coreDoctorsInMonth(mk).length ? coreDoctorsInMonth(mk) : doctorsInMonth(mk));
  const departments = [...new Set(core.map(resolvedDepartmentName).filter(Boolean))].sort((a, b) => a.localeCompare(b, "ru"));
  const specializations = [...new Set(core.map(resolvedSpecializationName).filter(Boolean))].sort((a, b) => a.localeCompare(b, "ru"));
  const validScopes = new Set([
    ...departments.map(name => `department:${name}`),
    ...specializations.map(name => `specialization:${name}`),
    ...core.map(id => `doc:${id}`),
  ]);
  if (!validScopes.has(UI.repScope)) UI.repScope = departments.length ? `department:${departments[0]}` : (specializations.length ? `specialization:${specializations[0]}` : `doc:${core[0]}`);
  sSel.innerHTML = [
    ...departments.map(name => `<option value="department:${esc(name)}" ${UI.repScope === "department:" + name ? "selected" : ""}>Отделение · ${esc(name)}</option>`),
    ...specializations.map(name => `<option value="specialization:${esc(name)}" ${UI.repScope === "specialization:" + name ? "selected" : ""}>Специализация · ${esc(name)}</option>`),
    ...core.map(id => `<option value="doc:${id}" ${UI.repScope === "doc:" + id ? "selected" : ""}>Врач · ${esc(doctorName(id))}</option>`),
  ].join("");
  const context = reportContextFromScope(UI.repScope, mk);
  body.dataset.reportRevision = String(revision);
  if (context.scopeType === "department") body.innerHTML = buildDepartmentReport(mk, context.scopeId);
  else if (context.scopeType === "specialization") body.innerHTML = buildDeptReport(mk, context.scopeId, "all");
  else body.innerHTML = buildDoctorReport(context.scopeId, mk);
  decorateAdminReportComments(context, revision).catch(error => toast("Не удалось загрузить комментарии: " + error.message, true));
}

function reportContextFromScope(scope, periodKey) {
  if (String(scope).startsWith("department:")) {
    return { scopeType: "department", scopeId: String(scope).slice("department:".length), periodKey, pageType: "department" };
  }
  if (String(scope).startsWith("specialization:")) {
    return { scopeType: "specialization", scopeId: String(scope).slice("specialization:".length), periodKey, pageType: "specialization" };
  }
  return { scopeType: "doctor", scopeId: String(scope).replace(/^doc:/, ""), periodKey, pageType: "doctor" };
}

function buildDepartmentReport(mk, departmentName) {
  const rows = departmentDoctorRows(mk, departmentName);
  if (!rows.length) return '<div class="card"><p class="muted">Нет данных отделения за выбранный месяц.</p></div>';
  const aggregate = aggregateDeptMonth(mk, "all", "all", rows.map(item => item.id));
  const sales = aggregate.econ.sales;
  const revenueWithRef = aggregate.econ.revenueWithRef;
  const patients = aggregate.traffic.patients;
  const scored = rows.map(item => item.r.scores && item.r.scores.total).filter(value => value != null);
  const specializations = [...new Set(rows.map(item => resolvedSpecializationName(item.id)).filter(Boolean))];
  let html = `<div class="card slide" data-analytics-block-key="overview"><h2>${esc(departmentName)} <span class="muted small">· ${monthLabel(mk)}</span></h2>
    ${aggregateCoverageHtml(aggregate)}
    <div class="grid cols-4">
      <div class="kpi"><div class="lbl">Врачей с данными</div><div class="val">${fmtNum(rows.length)}</div></div>
      <div class="kpi"><div class="lbl">Собственная выручка</div><div class="val">${fmtMoney(sales)}</div></div>
      <div class="kpi"><div class="lbl">Выручка с перенаправлениями</div><div class="val">${fmtMoney(revenueWithRef)}</div></div>
      <div class="kpi"><div class="lbl">Пациентов</div><div class="val">${fmtNum(patients)}</div></div>
    </div>
    ${scored.length ? `<p class="small muted">Средний балл врачей: <b>${fmtNum(scored.reduce((a, b) => a + b, 0) / scored.length, 1)}</b></p>` : ""}
  </div>`;
  html += `<div class="card slide" data-analytics-block-key="specializations"><h2>Специализации отделения</h2><table class="data"><tr><th>Специализация</th><th class="num">Врачей</th><th class="num">Выручка</th><th class="num">Пациентов</th></tr>
    ${specializations.map(name => {
      const group = rows.filter(item => resolvedSpecializationName(item.id) === name);
      const totals = aggregateDeptMonth(mk, "all", "all", group.map(item => item.id));
      return `<tr><td><b>${esc(name)}</b></td><td class="num">${fmtNum(group.length)}</td><td class="num">${fmtMoney(totals.econ.sales)}</td><td class="num">${fmtNum(totals.traffic.patients)}</td></tr>`;
    }).join("")}
  </table></div>`;
  html += `<div class="card slide" data-analytics-block-key="performance"><h2>Результативность врачей отделения</h2>${doctorScoreLeaderboardHtml(rows, mk, departmentName) || '<p class="muted">Баллы недоступны.</p>'}</div>`;
  html += reputationReportHtml(rows, mk, departmentName === "all" ? "Клиника" : departmentName, { slide: true });
  return html;
}

function reportBlockKey(card, pageType, index) {
  const explicit = String(card.dataset.analyticsBlockKey || "").trim();
  if (explicit) return explicit.includes(".") ? explicit : `${pageType}.${explicit}`;
  if (card.id === "reportDoctorMetrics") return `${pageType}.overview`;
  const heading = String(card.querySelector("h1,h2,h3")?.textContent || "").toLocaleLowerCase("ru-RU");
  const rules = [
    [/баллы по векторам/, "vector-scores"],
    [/экономика и трафик/, "economy-traffic"],
    [/экспертность|за месяц, шт/, "expertise"],
    [/междисциплинарный подход/, "interdisciplinary"],
    [/цели врача/, "goals"],
    [/клиентская база/, "client-base"],
    [/лояльность и удержание/, "loyalty"],
    [/структура выручки|выручка/, "revenue"],
    [/назначения|направления/, "appointments"],
    [/динамика|точки роста|точки риска/, "dynamics"],
    [/специализации отделения/, "specializations"],
    [/результативность врачей|рейтинг/, "performance"],
  ];
  const matched = rules.find(([pattern]) => pattern.test(heading));
  const structuralFallbacks = {
    department: ["overview", "specializations", "performance"],
    specialization: ["overview"],
    doctor: ["overview"],
  };
  return `${pageType}.${matched ? matched[1] : (structuralFallbacks[pageType]?.[index] || "block-" + (index + 1))}`;
}

function commentForBlock(comments, context, blockKey) {
  return comments.find(comment => comment.scopeType === context.scopeType
    && comment.scopeId === context.scopeId
    && comment.periodKey === context.periodKey
    && comment.blockKey === blockKey
    && comment.status !== "archived") || null;
}

function makeCommentRail(context, blockKey, comment, editable) {
  const rail = document.createElement("aside");
  rail.className = `analytic-comment-rail${comment ? "" : " analytic-comment-empty"}`;
  rail.dataset.blockKey = blockKey;
  const scopeLabels = { department: "Для отделения", specialization: "Для специализации", doctor: "Для врача" };
  if (editable) {
    rail.innerHTML = `<span class="badge info comment-scope-label">${scopeLabels[context.scopeType]} · ${esc(context.scopeId)}</span>
      <h3>Комментарий к блоку</h3>
      <textarea class="analytic-comment-input" placeholder="Введите комментарий…">${esc(comment ? comment.bodyText : "")}</textarea>
      <div class="toolbar"><button class="btn primary mini" data-save-comment>Сохранить черновик</button>
        ${comment ? '<button class="btn mini" data-comment-history>История</button><button class="btn mini" data-archive-comment>Архивировать</button>' : ""}
      </div>
      <div class="comment-history hidden"></div>
      <div class="analytic-comment-meta">${comment ? `${comment.status === "published" ? "опубликован" : "черновик"} · ${new Date(comment.updatedAt).toLocaleString("ru-RU")}` : "Комментарий ещё не создан"}</div>`;
    const input = rail.querySelector(".analytic-comment-input");
    input.dataset.savedText = comment ? comment.bodyText : "";
    input.addEventListener("input", () => {
      const changed = input.value.trim() !== input.dataset.savedText;
      const meta = rail.querySelector(".analytic-comment-meta");
      if (changed && meta) meta.textContent = "Есть несохранённые изменения";
    });
    input.addEventListener("blur", () => {
      if (input.value.trim() !== input.dataset.savedText) {
        saveAnalyticComment(rail, context, { silent: true, rerender: false }).catch(() => {});
      }
    });
    rail.querySelector("[data-save-comment]").addEventListener("click", () => {
      saveAnalyticComment(rail, context, { rerender: false }).catch(() => {});
    });
    const archive = rail.querySelector("[data-archive-comment]");
    if (archive) archive.addEventListener("click", () => archiveAnalyticComment(comment.id));
    const history = rail.querySelector("[data-comment-history]");
    if (history) history.addEventListener("click", () => showAnalyticCommentHistory(rail, comment.id));
  } else if (comment && comment.bodyHtml) {
    rail.innerHTML = `<span class="badge info comment-scope-label">${scopeLabels[context.scopeType]}</span>
      <h3>Комментарий</h3><div class="analytic-comment-body">${comment.bodyHtml}</div>
      <div class="analytic-comment-meta">${esc(comment.authorName || "Администратор")}</div>`;
  }
  return rail;
}

async function showAnalyticCommentHistory(rail, commentId) {
  const box = rail.querySelector(".comment-history");
  if (!box) return;
  if (!box.classList.contains("hidden")) {
    box.classList.add("hidden");
    return;
  }
  try {
    const versions = await DESKTOP_API.getCommentHistory(commentId);
    box.innerHTML = versions.length ? versions.map(item => `<div class="small" style="margin-top:8px"><b>Версия ${item.version} · ${esc(item.status)}</b><br>
      ${esc(item.bodyText || "пустой комментарий")}<br><span class="muted">${esc(item.authorName)} · ${new Date(item.createdAt).toLocaleString("ru-RU")}</span></div>`).join("")
      : '<p class="small muted">История пуста.</p>';
    box.classList.remove("hidden");
  } catch (error) {
    toast("Не удалось загрузить историю: " + error.message, true);
  }
}

function wrapAnalyticCards(container, context, comments, editable) {
  const cards = [...container.children].filter(element => element.classList && element.classList.contains("card"));
  cards.forEach((card, index) => {
    const blockKey = reportBlockKey(card, context.pageType, index);
    card.dataset.analyticsBlockKey = blockKey;
    const comment = commentForBlock(comments, context, blockKey);
    if (!editable && !comment) return;
    const row = document.createElement("div");
    row.className = "commented-analytic-row";
    container.insertBefore(row, card);
    row.appendChild(card);
    row.appendChild(makeCommentRail(context, blockKey, comment, editable));
  });
}

async function decorateAdminReportComments(context, revision) {
  if (!DESKTOP_API) return;
  const comments = await DESKTOP_API.listComments({ periodKey: context.periodKey, scopeType: context.scopeType, scopeId: context.scopeId });
  const body = document.getElementById("reportBody");
  const current = reportContextFromScope(UI.repScope, UI.repMonth);
  if (body
      && revision === reportRenderRevision
      && body.dataset.reportRevision === String(revision)
      && current.scopeType === context.scopeType
      && current.scopeId === context.scopeId
      && current.periodKey === context.periodKey) {
    wrapAnalyticCards(body, context, comments, true);
  }
}

async function saveAnalyticComment(rail, context, { silent = false, rerender = true } = {}) {
  const input = rail.querySelector(".analytic-comment-input");
  if (rail._commentSavePromise) {
    await rail._commentSavePromise;
    if (input.value.trim() !== input.dataset.savedText) {
      return saveAnalyticComment(rail, context, { silent, rerender });
    }
    return null;
  }
  const text = input.value.trim();
  const blockKey = rail.dataset.blockKey;
  const saveButton = rail.querySelector("[data-save-comment]");
  if (saveButton) saveButton.disabled = true;
  const operation = (async () => {
    const saved = await DESKTOP_API.saveComment({
      scopeType: context.scopeType,
      scopeId: context.scopeId,
      periodKey: context.periodKey,
      blockKey,
      bodyText: text,
      bodyHtml: esc(text).replace(/\r?\n/g, "<br>"),
    });
    input.dataset.savedText = text;
    const meta = rail.querySelector(".analytic-comment-meta");
    if (meta) meta.textContent = input.value.trim() === text
      ? `черновик · ${new Date(saved.updatedAt).toLocaleString("ru-RU")}`
      : "Есть несохранённые изменения";
    if (!silent) toast("Черновик комментария сохранён");
    if (rerender) renderReport();
    return saved;
  })();
  rail._commentSavePromise = operation;
  try {
    return await operation;
  } catch (error) {
    toast("Не удалось сохранить комментарий: " + error.message, true);
    throw error;
  } finally {
    if (rail._commentSavePromise === operation) rail._commentSavePromise = null;
    if (saveButton && saveButton.isConnected) saveButton.disabled = false;
  }
}

async function archiveAnalyticComment(id) {
  if (!confirm("Архивировать этот административный комментарий?")) return;
  try {
    await DESKTOP_API.archiveComment(id);
    toast("Комментарий архивирован");
    renderReport();
  } catch (error) {
    toast("Не удалось архивировать комментарий: " + error.message, true);
  }
}

async function saveVisibleCommentDrafts() {
  const rails = [...document.querySelectorAll("#reportBody .analytic-comment-rail")];
  for (const rail of rails) {
    const input = rail.querySelector(".analytic-comment-input");
    if (!input || input.value.trim() === input.dataset.savedText) continue;
    const context = reportContextFromScope(UI.repScope, UI.repMonth);
    await saveAnalyticComment(rail, context, { silent: true, rerender: false });
  }
}

function composeViewerReportHtml(rawHtml, context, comments) {
  const root = document.createElement("div");
  root.innerHTML = String(rawHtml || "");
  root.querySelectorAll(".no-print,button,input,textarea,dialog,script,iframe,object,embed,form").forEach(element => element.remove());
  root.querySelectorAll("[contenteditable]").forEach(element => element.removeAttribute("contenteditable"));
  wrapAnalyticCards(root, context, comments, false);
  return root.innerHTML;
}

function isPublishableDoctor(doctorId) {
  return doctorIsEmployed(doctorId);
}

function viewerDashboardSource(target, periodKey) {
  if (target.tab === "doctor" && !isPublishableDoctor(target.doctorId)) throw new Error("Сотрудник исключён из публикации");
  const all = Object.keys(DB.doctors);
  const included = all.filter(isPublishableDoctor);
  const previousScope = viewerReportDoctorScope;
  if (included.length !== all.length) viewerReportDoctorScope = new Set(included);
  try { return pdfTargetSource(target, periodKey); }
  finally { viewerReportDoctorScope = previousScope; }
}

async function composeViewerDashboardHtml(target, periodKey, context, comments, { patientRegistry = true } = {}) {
  const source = viewerDashboardSource(target, periodKey);
  if (!source) throw new Error("не найден дашборд для Viewer");
  const { clone } = await cloneDashboardForViewer(source);
  const root = document.createElement("div");
  root.innerHTML = composeViewerReportHtml(clone.innerHTML, context, comments);
  if (!patientRegistry) root.querySelectorAll("[data-primary-patient-register]").forEach(element => element.remove());
  // Keep the Admin V3 snapshot: its nested 1C hierarchy, goals, focus charts and
  // referral sections all belong to the same selected appointment window.
  // The Viewer binds the retained data-g rows without inline event handlers.
  const clientBase = patientRegistry ? viewerClientBaseHtml(target, periodKey) : "";
  if (clientBase) {
    const originalClientBase = root.querySelector('[data-vector-key="v4"]');
    if (originalClientBase) originalClientBase.insertAdjacentHTML("beforeend", clientBase);
  }
  return `<div class="viewer-dashboard-snapshot" data-source-tab="${esc(target.tab)}">${root.innerHTML}</div>`;
}

async function buildCloudPublicationPayload(onProgress = () => {}, isCanceled = () => false,
  { includeComments = false, includeLeadership = false } = {}) {
  if (includeComments || includeLeadership) await saveVisibleCommentDrafts();
  if (!await savePendingChanges()) throw new Error("Не удалось сохранить текущую рабочую базу");
  const doctorIds = sortDoctorIdsAlphabetically(Object.keys(DB.doctors).filter(isPublishableDoctor));
  const doctors = doctorIds.map(doctorId => ({ doctorId, displayName: doctorName(doctorId),
    department: resolvedDepartmentName(doctorId) || "", specialization: resolvedSpecializationName(doctorId) || "" }));
  const periods = monthKeysSorted().filter(periodKey => doctorIds.some(id => doctorHasDashboardData(id, periodKey)));
  if (!periods.length) {
    const hasDismissedReports = Object.keys(DB.doctors).some(id => !isPublishableDoctor(id)
      && monthKeysSorted().some(period => doctorHasDashboardData(id, period)));
    if (!hasDismissedReports) throw new Error("Нет рассчитанных периодов с личной «Выработкой»");
  }
  const pages = [], plans = periods.map(periodKey => {
    const subjects = doctors.filter(doctor => doctorHasDashboardData(doctor.doctorId, periodKey));
    return { periodKey, targets: [
      { kind: "clinic", department: "", specialization: "", doctorId: "", title: "Вся клиника", context: { scopeType: "department", scopeId: "all" } },
      ...[...new Set(subjects.map(doctor => doctor.department).filter(Boolean))].map(department => ({
        kind: "department", department, specialization: "", doctorId: "", title: `Отделение ${department}`, context: { scopeType: "department", scopeId: department } })),
      ...[...new Set(subjects.map(doctor => doctor.specialization).filter(Boolean))].map(specialization => ({
        kind: "specialization", department: "", specialization, doctorId: "", title: `Специализация ${specialization}`, context: { scopeType: "specialization", scopeId: specialization } })),
      ...subjects.map(doctor => ({ kind: "doctor", ...doctor, title: doctor.displayName })),
    ] };
  });
  const total = plans.reduce((sum, plan) => sum + plan.targets.length, 0);
  for (const { periodKey, targets } of plans) {
    const comments = includeComments ? await DESKTOP_API.listComments({ periodKey }) : [];
    for (const item of targets) {
      if (isCanceled()) throw new DOMException("Операция отменена", "AbortError");
      const report = item.kind === "doctor" ? cloudDoctorReport(item.doctorId, periodKey, comments, includeComments)
        : cloudGroupReport(item, periodKey, comments, doctors, includeComments);
      pages.push({ kind: item.kind, periodKey, doctorId: item.doctorId,
        department: item.department, specialization: item.specialization,
        title: `${item.title} · ${monthLabel(periodKey)}`, report });
      onProgress(`Подготовлены показатели: ${pages.length} из ${total} · ${monthLabel(periodKey)}`);
      await new Promise(resolve => setTimeout(resolve, 0));
    }
  }
  const payload = { doctors, pages };
  if (includeLeadership) {
    payload.leadershipEntries = await buildLeadershipPublication(periods, doctors, onProgress, isCanceled);
  }
  return payload;
}

async function buildLeadershipPublication(periods, subjects, onProgress, isCanceled) {
  const doctorScope = new Set(subjects.map(doctor => doctor.doctorId));
  const commentsByPeriod = {};
  const entries = [];
  for (const periodKey of periods) {
    if (isCanceled()) throw new DOMException("Операция отменена", "AbortError");
    const selections = leadershipConclusionSelections(periodKey, doctorScope);
    if (!selections.length) continue;
    onProgress(`Готовим выводы руководству · ${monthLabel(periodKey)}`);
    const months = leadershipHistoryMonths(periodKey).filter(month => DB.months[month] && !Object.hasOwn(commentsByPeriod, month));
    Object.assign(commentsByPeriod, await loadMobilePublicationComments(months));
    for (const [index, selection] of selections.entries()) {
      if (isCanceled()) throw new DOMException("Операция отменена", "AbortError");
      entries.push(buildLeadershipConclusion(selection, commentsByPeriod));
      if (index % 16 === 0) await new Promise(resolve => setTimeout(resolve, 0));
    }
  }
  return entries;
}

let viewerExportRunning = false;
let viewerExportCancelRequested = false;
let viewerExportOperationId = null;

function closeViewerExportDialog() {
  if (viewerExportRunning) {
    viewerExportCancelRequested = true;
    if (viewerExportOperationId && DESKTOP_API?.cancelBackgroundOperation) {
      DESKTOP_API.cancelBackgroundOperation(viewerExportOperationId).catch(console.error);
    }
    document.getElementById("viewerExportStatus").textContent = "Останавливаем публикацию…";
    return;
  }
  const dialog = document.getElementById("viewerExportDialog");
  if (dialog && dialog.open) dialog.close();
}

function viewerManagedDepartments(doctorId) {
  const id = String(doctorId || "");
  return Object.entries(VIEWER_ACCESS.departmentHeads || {})
    .filter(([, headDoctorId]) => String(headDoctorId) === id)
    .map(([department]) => department);
}

function viewerRecipientHasDashboardData(doctorId, periodKeys, includeManagedDepartments = false) {
  if (!isPublishableDoctor(doctorId)) return false;
  if (periodKeys.some(periodKey => doctorHasDashboardData(doctorId, periodKey))) return true;
  if (!includeManagedDepartments) return false;
  const departments = new Set(viewerManagedDepartments(doctorId));
  return departments.size > 0 && Object.keys(DB.doctors).some(subjectDoctorId =>
    isPublishableDoctor(subjectDoctorId) && departments.has(resolvedDepartmentName(subjectDoctorId) || "")
      && periodKeys.some(periodKey => doctorHasDashboardData(subjectDoctorId, periodKey))
  );
}

function viewerExportDoctorRows() {
  const months = monthKeysSorted();
  return (VIEWER_ACCESS.doctors || [])
    .filter(item =>
      item.active
      && DB.doctors[item.doctorId]
      && viewerRecipientHasDashboardData(item.doctorId, months, true)
    )
    .sort(compareViewerDoctorsAlphabetically);
}

function viewerFullExportDoctorIds(periodKeys) {
  const withOwnReport = Object.keys(DB.doctors).filter(doctorId =>
    isPublishableDoctor(doctorId) && periodKeys.some(periodKey => doctorHasDashboardData(doctorId, periodKey))
  );
  const activeHeads = viewerExportDoctorRows()
    .filter(item => viewerRecipientHasDashboardData(item.doctorId, periodKeys, true))
    .map(item => String(item.doctorId));
  return sortDoctorIdsAlphabetically(new Set([...withOwnReport, ...activeHeads]));
}

function updateViewerExportStatus() {
  const status = document.getElementById("viewerExportStatus");
  if (!status) return;
  const doctors = document.querySelectorAll('#viewerExportDoctors input[data-viewer-export-doctor]:checked').length;
  const periods = document.querySelectorAll('#viewerExportPeriods input:checked').length;
  const headScope = document.querySelector('input[name="viewerExportHeadScope"]:checked')?.value === "department"
    ? "все управляемые отделения" : "только выбранные";
  const zipHint = VIEWER_ACCESS.adminPinConfigured ? "" : " · HTML и ZIP недоступны, пока не задан PIN администратора Viewer";
  status.textContent = `Выбрано: врачей — ${doctors}, периодов — ${periods} · заведующие: ${headScope}${zipHint}`;
}

function filterViewerExportDoctors(selectMatching) {
  const department = document.getElementById("viewerExportDepartmentFilter").value;
  const specialization = document.getElementById("viewerExportSpecializationFilter").value;
  document.querySelectorAll("#viewerExportDoctors .viewer-doctor-row").forEach(row => {
    const matches = (!department || row.dataset.department === department)
      && (!specialization || row.dataset.specialization === specialization);
    row.classList.toggle("hidden", !matches);
    if (selectMatching && matches) row.querySelector("input").checked = true;
  });
  updateViewerExportStatus();
}

function selectFullViewerExport() {
  document.querySelectorAll("#viewerExportPeriods input, #viewerExportPageTypes input").forEach(input => {
    input.checked = true;
  });
  document.querySelectorAll('#viewerExportDoctors input[data-viewer-export-doctor]').forEach(input => {
    input.checked = true;
  });
  document.getElementById("viewerExportDepartmentFilter").value = "";
  document.getElementById("viewerExportSpecializationFilter").value = "";
  const departmentScope = document.querySelector('input[name="viewerExportHeadScope"][value="department"]');
  if (departmentScope) departmentScope.checked = true;
  filterViewerExportDoctors(false);
  const error = document.getElementById("viewerExportError");
  error.textContent = "";
  error.classList.add("hidden");
}

function exportFullViewerPackage() {
  selectFullViewerExport();
  return exportViewerPackage("html", { allReportDoctors: true });
}

async function openViewerExportDialog() {
  try {
    await refreshViewerPublicationAccess();
  } catch (error) {
    toast("Не удалось загрузить настройки Viewer: " + error.message, true);
    return;
  }
  const months = monthKeysSorted();
  const doctors = viewerExportDoctorRows();
  const fullDoctorIds = viewerFullExportDoctorIds(months);
  if (!fullDoctorIds.length) {
    toast("Нет врачей с загруженным отчётом «Выработка»", true);
    switchTab("settings");
    return;
  }
  document.getElementById("viewerExportFullSummary").textContent =
    `Получателей: ${fullDoctorIds.length} — сотрудники в штате с личной «Выработкой» и включённые заведующие с отчётами отделений. Войдут и врачи с выключенным обычным доступом Viewer. Сохранённые PIN не меняются.`;
  const current = UI.repMonth && DB.months[UI.repMonth] ? UI.repMonth : months[months.length - 1];
  document.getElementById("viewerExportPeriods").innerHTML = months.slice().reverse().map(periodKey =>
    `<label><input type="checkbox" value="${esc(periodKey)}" ${periodKey === current ? "checked" : ""}> ${esc(monthLabel(periodKey))}</label>`
  ).join("");
  document.getElementById("viewerExportPageTypes").innerHTML = [
    ["doctor", "Личный отчёт", true],
    ["specialization", "Отчёт специализации", true],
    ["department", "Отчёт отделения", true],
  ].map(([value, label, checked]) => `<label><input type="checkbox" value="${value}" ${checked ? "checked" : ""}> ${label}</label>`).join("");
  const enriched = doctors.map(item => ({
    ...item,
    department: resolvedDepartmentName(item.doctorId) || "",
    specialization: resolvedSpecializationName(item.doctorId) || "",
  }));
  const departments = [...new Set(enriched.map(item => item.department).filter(Boolean))].sort((a, b) => a.localeCompare(b, "ru"));
  const specializations = [...new Set(enriched.map(item => item.specialization).filter(Boolean))].sort((a, b) => a.localeCompare(b, "ru"));
  document.getElementById("viewerExportDepartmentFilter").innerHTML = '<option value="">все</option>'
    + departments.map(value => `<option value="${esc(value)}">${esc(value)}</option>`).join("");
  document.getElementById("viewerExportSpecializationFilter").innerHTML = '<option value="">все</option>'
    + specializations.map(value => `<option value="${esc(value)}">${esc(value)}</option>`).join("");
  document.getElementById("viewerExportDoctors").innerHTML = enriched.map(item =>
    `<label class="viewer-doctor-row" data-department="${esc(item.department)}" data-specialization="${esc(item.specialization)}">
      <input type="checkbox" data-viewer-export-doctor value="${esc(item.doctorId)}" checked>
      <b>${esc(item.displayName)}</b><span class="small muted">${esc(item.department || "Без отделения")}</span>
      <span class="small muted">${esc(item.specialization || "Без специализации")}</span></label>`
  ).join("") || '<p class="small muted">Включённых врачей нет. Используйте полную выгрузку или включите доступ в настройках Viewer.</p>';
  const error = document.getElementById("viewerExportError");
  error.textContent = "";
  error.classList.add("hidden");
  document.getElementById("viewerExportAdminPin").value = "";
  document.getElementById("viewerExportLeadership").checked = false;
  document.getElementById("viewerExportStart").disabled = !VIEWER_ACCESS.adminPinConfigured || !doctors.length;
  document.getElementById("viewerExportZip").disabled = !VIEWER_ACCESS.adminPinConfigured || !doctors.length;
  document.getElementById("viewerExportFullHtml").disabled = !VIEWER_ACCESS.adminPinConfigured;
  document.getElementById("viewerExportDialog").showModal();
  updateViewerExportStatus();
}

async function exportViewerPackage(format = "html", { allReportDoctors = false } = {}) {
  if (viewerExportRunning) return;
  const buttons = [document.getElementById("viewerExportStart"), document.getElementById("viewerExportZip"), document.getElementById("viewerExportFullHtml")];
  const errorBox = document.getElementById("viewerExportError");
  let unsubscribeProgress = () => {};
  const periodKeys = [...document.querySelectorAll("#viewerExportPeriods input:checked")].map(input => input.value);
  const pageTypes = new Set([...document.querySelectorAll("#viewerExportPageTypes input:checked")].map(input => input.value));
  const doctorIds = allReportDoctors
    ? viewerFullExportDoctorIds(periodKeys)
    : [...document.querySelectorAll("#viewerExportDoctors input[data-viewer-export-doctor]:checked")].map(input => input.value);
  const includeManagedDepartmentDoctors = document.querySelector('input[name="viewerExportHeadScope"]:checked')?.value === "department";
  const adminPin = format === "html" ? document.getElementById("viewerExportAdminPin").value.trim() : "";
  const includeLeadership = format === "html" && document.getElementById("viewerExportLeadership").checked;
  if (!periodKeys.length || !pageTypes.size || !doctorIds.length) {
    errorBox.textContent = "Выберите хотя бы один период, тип отчёта и врача.";
    errorBox.classList.remove("hidden");
    return;
  }
  const eligibleDoctorIds = doctorIds.filter(doctorId =>
    viewerRecipientHasDashboardData(doctorId, periodKeys, includeManagedDepartmentDoctors)
  );
  if (!eligibleDoctorIds.length) {
    errorBox.textContent = "У выбранных врачей и управляемых ими отделений нет отчёта «Выработка» ни за один выбранный период.";
    errorBox.classList.remove("hidden");
    return;
  }
  if (format === "html" && !VIEWER_ACCESS.adminPinConfigured) {
    errorBox.textContent = "Сначала задайте администраторский PIN Viewer в настройках публикации.";
    errorBox.classList.remove("hidden");
    return;
  }
  if (format === "html" && !/^\d{6,12}$/.test(adminPin)) {
    errorBox.textContent = "Для входа администратора в HTML введите действующий PIN Viewer из 6–12 цифр.";
    errorBox.classList.remove("hidden");
    document.getElementById("viewerExportAdminPin").focus();
    return;
  }
  const skippedDoctors = doctorIds.length - eligibleDoctorIds.length;
  viewerExportRunning = true;
  viewerExportCancelRequested = false;
  viewerExportOperationId = crypto.randomUUID();
  unsubscribeProgress = DESKTOP_API.onBackgroundProgress?.(event => {
    if (event.operationId !== viewerExportOperationId) return;
    const label = event.stage === "pages" ? "Шифруем страницы" : event.stage === "grants" ? "Выдаём ключи" : event.stage === "zip" ? "Собираем ZIP" : "Собираем HTML";
    document.getElementById("viewerExportStatus").textContent = `${label}: ${event.completed} из ${event.total}`;
  }) || (() => {});
  buttons.forEach(button => { button.disabled = true; });
  errorBox.classList.add("hidden");
  const previousUi = {
    tab: UI.tab,
    departmentMonth: UI.departmentMonth, departmentFilter: UI.departmentFilter,
    deptMonth: UI.deptMonth, deptFilter: UI.deptFilter, subFilter: UI.subFilter,
    docMonth: UI.docMonth, docId: UI.docId,
    showLabels: UI.showLabels,
  };
  UI.showLabels = true;
  try {
    await saveVisibleCommentDrafts();
    if (!await savePendingChanges()) throw new Error("Не удалось сохранить текущую рабочую базу");
    const doctors = eligibleDoctorIds.map(doctorId => ({
      doctorId,
      displayName: doctorName(doctorId),
      department: resolvedDepartmentName(doctorId) || "",
      specialization: resolvedSpecializationName(doctorId) || "",
    }));
    const selectedDoctorIds = new Set(eligibleDoctorIds);
    const managedDepartments = includeManagedDepartmentDoctors
      ? new Set(Object.entries(VIEWER_ACCESS.departmentHeads || {})
        .filter(([, headDoctorId]) => selectedDoctorIds.has(String(headDoctorId)))
        .map(([department]) => department))
      : new Set();
    const subjectIds = new Set(eligibleDoctorIds);
    if (managedDepartments.size) {
      for (const doctorId of Object.keys(DB.doctors)) {
        if (isPublishableDoctor(doctorId) && managedDepartments.has(resolvedDepartmentName(doctorId) || "")
          && periodKeys.some(periodKey => doctorHasDashboardData(doctorId, periodKey))) {
          subjectIds.add(doctorId);
        }
      }
    }
    const subjects = [...subjectIds].map(doctorId => ({
      doctorId,
      displayName: doctorName(doctorId),
      department: resolvedDepartmentName(doctorId) || "",
      specialization: resolvedSpecializationName(doctorId) || "",
    }));
    const pages = [];
    let completed = 0;
    const publicationPeriodKeys = periodKeys.filter(periodKey =>
      [...subjectIds].some(doctorId => doctorHasDashboardData(doctorId, periodKey))
    );
    const total = publicationPeriodKeys.reduce((sum, periodKey) =>
      sum + [...subjectIds].filter(doctorId => doctorHasDashboardData(doctorId, periodKey)).length,
    0);
    for (const periodKey of publicationPeriodKeys) {
      if (viewerExportCancelRequested) throw new DOMException("Операция отменена", "AbortError");
      if (!DB.months[periodKey]) continue;
      const comments = await DESKTOP_API.listComments({ periodKey });
      const departmentCache = new Map();
      const specializationCache = new Map();
      const periodSubjectIds = [...subjectIds].filter(doctorId => doctorHasDashboardData(doctorId, periodKey));
      for (const doctorId of periodSubjectIds) {
        if (viewerExportCancelRequested) throw new DOMException("Операция отменена", "AbortError");
        const department = resolvedDepartmentName(doctorId) || "";
        const specialization = resolvedSpecializationName(doctorId) || "";
        if (pageTypes.has("department") && department) {
          if (!departmentCache.has(department)) {
            const context = { scopeType: "department", scopeId: department, periodKey, pageType: "department" };
            const target = { tab: "department", departmentName: department };
            departmentCache.set(department, await composeViewerDashboardHtml(target, periodKey, context, comments));
          }
          pages.push({ doctorId, periodKey, pageType: "department", scopeId: department,
            title: `Отделение ${department} · ${monthLabel(periodKey)}`, html: departmentCache.get(department) });
        }
        if (pageTypes.has("specialization") && specialization) {
          const specializationKey = `${department}\u0000${specialization}`;
          if (!specializationCache.has(specializationKey)) {
            const context = { scopeType: "specialization", scopeId: specialization, periodKey, pageType: "specialization" };
            const target = {
              tab: "dept", departmentName: department, specializationName: specialization,
              deptFilter: specialization, subFilter: "all",
            };
            specializationCache.set(specializationKey, await composeViewerDashboardHtml(target, periodKey, context, comments));
          }
          pages.push({ doctorId, periodKey, pageType: "specialization", scopeId: specialization,
            title: `Специализация ${specialization} · ${monthLabel(periodKey)}`, html: specializationCache.get(specializationKey) });
        }
        if (pageTypes.has("doctor")) {
          const context = { scopeType: "doctor", scopeId: doctorId, periodKey, pageType: "doctor" };
          const target = { tab: "doctor", doctorId, departmentName: department, specializationName: specialization };
          pages.push({ doctorId, periodKey, pageType: "doctor", scopeId: doctorId,
            title: `${doctorName(doctorId)} · ${monthLabel(periodKey)}`,
            html: await composeViewerDashboardHtml(target, periodKey, context, comments) });
        }
        completed++;
        document.getElementById("viewerExportStatus").textContent = `Формирую отчёты: ${completed} из ${total}`;
        if (completed % 4 === 0) await new Promise(resolve => requestAnimationFrame(resolve));
      }
    }
    const reportModel = await createImmutableReportModel(publicationPeriodKeys, pages);
    const leadershipEntries = includeLeadership ? await buildLeadershipPublication(publicationPeriodKeys, subjects,
      message => { document.getElementById("viewerExportStatus").textContent = message; },
      () => viewerExportCancelRequested) : undefined;
    if (viewerExportCancelRequested) throw new DOMException("Операция отменена", "AbortError");
    const avoided = Math.max(0, reportModel.bindings.length - reportModel.pages.length);
    document.getElementById("viewerExportStatus").textContent = `Модель зафиксирована · ревизия ${reportModel.revision.slice(0, 12)}… · общих страниц ${reportModel.pages.length}${avoided ? ` · исключено копий ${avoided}` : ""}`;
    const result = await DESKTOP_API.exportViewerPackage({
      format, doctors, subjects, periods: publicationPeriodKeys, reportModel: reportModelJsonAdapter(reportModel),
      allReportDoctors,
      operationId: viewerExportOperationId,
      ...(format === "html" ? { adminPin } : {}),
      ...(leadershipEntries?.length ? { leadershipEntries } : {}),
    });
    if (result.canceled) {
      updateViewerExportStatus();
      return;
    }
    viewerExportRunning = false;
    closeViewerExportDialog();
    const label = result.format === "html" ? "Автономный HTML создан" : "ZIP создан";
    const skippedSuffix = skippedDoctors ? ` Исключено без доступных страниц: ${skippedDoctors}.` : "";
    toast(`${label}: врачей — ${result.doctors}, периодов — ${result.periods}.${skippedSuffix} SHA-256: ${result.sha256.slice(0, 12)}…`);
  } catch (error) {
    errorBox.textContent = viewerExportCancelRequested || error.name === "AbortError"
      ? "Публикация остановлена"
      : "Публикация не выполнена: " + error.message;
    errorBox.classList.remove("hidden");
  } finally {
    unsubscribeProgress();
    viewerExportRunning = false;
    viewerExportCancelRequested = false;
    viewerExportOperationId = null;
    document.getElementById("viewerExportAdminPin").value = "";
    Object.assign(UI, previousUi);
    switchTab(previousUi.tab);
    document.getElementById("viewerExportStart").disabled = !VIEWER_ACCESS.adminPinConfigured || !viewerExportDoctorRows().length;
    document.getElementById("viewerExportZip").disabled = !VIEWER_ACCESS.adminPinConfigured || !viewerExportDoctorRows().length;
    document.getElementById("viewerExportFullHtml").disabled = !VIEWER_ACCESS.adminPinConfigured;
  }
}

function reportHeader(title, subtitle) {
  return `<div style="border-bottom:3px solid var(--accent);padding-bottom:10px;margin-bottom:14px">
    <h1 style="margin:0;font-size:22px">${title}</h1>
    <div class="muted">${subtitle} · отчёт сформирован ${new Date().toLocaleDateString("ru-RU")}</div></div>`;
}

function reportOverallIndex(score, label = "Общий индекс", detail = "") {
  const value = score == null || isNaN(score) ? null : Math.max(0, Math.min(100, Number(score)));
  const radius = 45;
  const circ = 2 * Math.PI * radius;
  const color = value == null ? "var(--line)" : value >= 70 ? "var(--good)" : value >= 40 ? "var(--warn)" : "var(--bad)";
  return `<div class="report-index-block" aria-label="${esc(label)}: ${value == null ? "нет данных" : fmtNum(value, 0)}">
    <div class="dpi-ring report-index-ring">
      <svg width="112" height="112" viewBox="0 0 112 112"><circle cx="56" cy="56" r="${radius}" fill="none" stroke="var(--line)" stroke-width="11"/>
      <circle cx="56" cy="56" r="${radius}" fill="none" stroke="${color}" stroke-width="11" stroke-linecap="round" stroke-dasharray="${(circ * (value || 0) / 100).toFixed(1)} ${circ.toFixed(1)}"/></svg>
      <div class="num"><b>${value == null ? "—" : fmtNum(value, 0)}</b><i>из 100</i></div>
    </div>
    <div><div class="report-index-label">${esc(label)}</div>${detail ? `<div class="small muted">${esc(detail)}</div>` : ""}</div>
  </div>`;
}

function buildDeptReport(mk, deptFilter = UI.deptFilter, subFilter = UI.subFilter) {
  const { rows } = deptRows(mk, deptFilter, subFilter);
  if (!rows.length) return '<div class="card"><p class="muted">Нет данных за месяц.</p></div>';
  const showSc = DB.settings.showScores;
  const totalSales = rows.reduce((a, x) => a + (x.r.econ.sales || 0), 0);
  const totalRef = rows.reduce((a, x) => a + (x.r.econ.refRevenue || 0), 0);
  const eligibleScores = rows.map(x => x.r.scores && x.r.scores.rankEligible ? x.r.scores.total : null).filter(v => v != null);
  const allScores = rows.map(x => x.r.scores ? x.r.scores.total : null).filter(v => v != null);
  const scoreSource = eligibleScores.length ? eligibleScores : allScores;
  const scAvg = scoreSource.length ? scoreSource.reduce((a, b) => a + b, 0) / scoreSource.length : null;
  const scAvgPreliminary = !eligibleScores.length && allScores.length > 0;
  const sub = monthLabel(mk) + (deptFilter !== "all" ? " · " + esc(deptFilter) : "");

  /* Слайд 1: итоги + сводная */
  let html = `<div class="card slide" data-analytics-block-key="overview">${reportHeader("Отчёт по специализации", sub)}
    ${aggregateCoverageHtml(aggregateDeptMonth(mk, deptFilter, subFilter))}
    ${doctorScoreLeaderboardHtml(rows, mk, deptFilter !== "all" ? deptFilter : "Все специализации")}
    ${reportOverallIndex(scAvg, "Общий индекс", scAvgPreliminary ? "предварительный: полнота данных ниже 80%" : `среднее по ${eligibleScores.length || allScores.length} специалистам`)}
    <div class="grid cols-4">
      <div class="kpi"><div class="lbl">Специалистов</div><div class="val">${rows.length}</div></div>
      ${showSc && scAvg != null ? `<div class="kpi"><div class="lbl">Средний балл</div><div class="val">${fmtNum(scAvg, 1)} / 100</div></div>` : ""}
      <div class="kpi"><div class="lbl">Выручка</div><div class="val" style="font-size:18px">${fmtMoney(totalSales)}</div></div>
      <div class="kpi"><div class="lbl">Выручка от перенаправлений</div><div class="val" style="font-size:18px">${fmtMoney(totalRef)}</div></div>
    </div>
    <table class="data" style="margin-top:12px"><tr><th>#</th><th>Специалист</th>${showSc ? '<th class="num">Балл</th>' : ""}<th class="num">Выручка</th><th class="num">С перенаправл.</th><th class="num">Ср. чек пациента</th><th class="num">Загрузка<br>расписания</th><th class="num">Возвращаемость<br>первички (${UI.pvSlice} мес.)</th><th class="num">Доля выручки<br>от перенаправлений</th></tr>`;
  rows.forEach((x, i) => {
    const pv = x.r.loyalty.pvSlices[UI.pvSlice];
    html += `<tr><td class="muted">${i + 1}</td><td>${esc(doctorName(x.id))}</td>
      ${showSc ? `<td class="num">${x.r.scores && x.r.scores.total != null ? (x.r.scores.rankEligible ? fmtNum(x.r.scores.total, 0) : `${fmtNum(x.r.scores.total, 0)} · предв.`) : "—"}</td>` : ""}
      <td class="num">${fmtMoney(x.r.econ.sales)}</td><td class="num">${fmtMoney(x.r.econ.revenueWithRef)}</td><td class="num">${fmtMoney(x.r.econ.avgClient)}</td>
      <td class="num">${x.r.loyalty.sched ? fmtPct(x.r.loyalty.sched.pct) : "—"}</td>
      <td class="num">${pv ? fmtPct(pv.pct) : "—"}</td><td class="num">${fmtPct(x.r.cross.crossShare)}</td></tr>`;
  });
  html += "</table></div>";

  /* Слайд 2: баллы по векторам */
  html += reputationReportHtml(rows, mk, deptFilter === "all" ? "Клиника" : deptFilter, { slide: true });
  if (showSc) {
    html += `<div class="card slide" data-analytics-block-key="vector-scores"><h2>Баллы по векторам · ${sub}</h2>
      <table class="data"><tr><th>Специалист</th>${["v1", "v2", "v3", "v4", "v5", "v6"].map(vk => `<th class="num" title="${VECTOR_META[vk].name}">В${vk[1]}</th>`).join("")}<th class="num">Общий</th></tr>`;
    for (const x of rows) {
      html += `<tr><td>${esc(doctorName(x.id))}</td>${["v1", "v2", "v3", "v4", "v5", "v6"].map(vk => `<td class="num">${x.r.scores && x.r.scores.vec[vk] != null ? fmtNum(x.r.scores.vec[vk], 0) : '<span class="muted">·</span>'}</td>`).join("")}<td class="num"><b>${x.r.scores && x.r.scores.total != null ? (x.r.scores.rankEligible ? fmtNum(x.r.scores.total, 0) : `${fmtNum(x.r.scores.total, 0)} · предв. (${fmtPct(x.r.scores.coveragePct)})`) : "—"}</b></td></tr>`;
    }
    html += `</table><p class="small muted">${["v1", "v2", "v3", "v4", "v5", "v6"].map(vk => `В${vk[1]} ${esc(VECTOR_META[vk].name)}`).join(" · ")}. «·» — нет данных.</p></div>`;
  }

  /* Слайд 3: экономика и трафик */
  html += `<div class="card slide" data-analytics-block-key="economy-traffic"><h2>Экономика и трафик · ${sub}</h2>
    <table class="data"><tr><th>Специалист</th><th class="num">Выручка</th><th class="num">От перенаправлений</th><th class="num">Чек пациента</th><th class="num">Чек посещения</th><th class="num">Визиты</th><th class="num">Пациенты</th><th class="num">Частота</th></tr>`;
  for (const x of rows) {
    html += `<tr><td>${esc(doctorName(x.id))}</td><td class="num">${fmtMoney(x.r.econ.sales)}</td><td class="num">${fmtMoney(x.r.econ.refRevenue)}</td>
      <td class="num">${fmtMoney(x.r.econ.avgClient)}</td><td class="num">${fmtMoney(x.r.econ.avgVisit)}</td>
      <td class="num">${fmtNum(x.r.traffic.visits)}</td><td class="num">${fmtNum(x.r.traffic.patients)}</td><td class="num">${x.r.traffic.freq != null ? fmtNum(x.r.traffic.freq, 2) : "—"}</td></tr>`;
  }
  html += "</table></div>";

  /* Слайд 4: продукт — аппараты */
  const withVy = rows.filter(x => x.r.product);
  if (withVy.length && deptFilter !== "all") {
    const fProfile = deptProfile(deptFilter);
    const devs = (fProfile.expertise.items || []).map(d => d.name);
    if (devs.length && fProfile.expertise.mode !== "none") {
      html += `<div class="card slide" data-analytics-block-key="expertise"><h2>${esc(fProfile.expertise.title)} (за месяц, шт) · ${sub}</h2>
        <table class="data"><tr><th>Специалист</th>${devs.map(d => `<th class="num">${esc(d)}</th>`).join("")}<th class="num">Широта</th><th class="num">Доля эксп. услуг</th></tr>`;
      for (const x of withVy) {
        html += `<tr><td>${esc(doctorName(x.id))}</td>${devs.map(dv => `<td class="num">${x.r.product.expert[dv] ? fmtNum(x.r.product.expert[dv].q) : "·"}</td>`).join("")}
          <td class="num">${x.r.product.devicesUsed} из ${x.r.product.park}</td><td class="num">${fmtPct(x.r.product.expertShare)}</td></tr>`;
      }
      html += "</table></div>";
    }
  } else if (withVy.length) {
    html += `<div class="card slide" data-analytics-block-key="expertise"><h2>Экспертность · ${sub}</h2>
      <table class="data"><tr><th>Специалист</th><th>Специализация</th><th class="num">Задействовано позиций</th><th class="num">Доля экспертных услуг</th></tr>`;
    for (const x of withVy) {
      html += `<tr><td>${esc(doctorName(x.id))}</td><td>${esc(doctorDept(x.id))}</td><td class="num">${x.r.product.park ? x.r.product.devicesUsed + " из " + x.r.product.park : "—"}</td><td class="num">${fmtPct(x.r.product.expertShare)}</td></tr>`;
    }
    html += "</table></div>";
  }

  /* Слайд 5: междисциплинарный — фокусы специализации + исходная группировка 1С */
  if (deptFilter !== "all") {
    html += specializationInterdisciplinaryHtml(rows, mk, deptFilter, { slide: true, subtitle: sub });
  } else {
    const withNaz = rows.filter(x => specializationNazSummary(x.r));
    if (withNaz.length) {
      html += `<div class="card slide" data-analytics-block-key="interdisciplinary"><h2>Междисциплинарный подход · ${sub}</h2>
        <p class="small muted">Выберите конкретную специализацию, чтобы увидеть её фокусы и группировку из файла 1С.</p></div>`;
    }
  }

  /* Слайд 6: клиентская база */
  const withKb = rows.map(x => ({ ...x, kb: reportClientBaseSummary(x.id, mk, UI.repKbWin) })).filter(x => x.kb);
  if (withKb.length) {
    const groupOrder = ["active", "loyalSleep", "newRisk", "lost"];
    const visibleGroups = groupOrder.filter(group => withKb.some(x => x.kb.groupAvailable[group]));
    html += `<div class="card slide" data-analytics-block-key="client-base"><h2>Клиентская база · ${sub}</h2><table class="data"><tr><th>Специалист</th><th class="num">Период</th><th class="num">Общая база</th>${visibleGroups.map(group => `<th class="num">${esc(clientBaseGroupLabel(group))}<br><span class="small muted">чел. · %</span></th>`).join("")}</tr>`;
    for (const x of withKb) {
      const kb = x.kb;
      html += `<tr><td>${esc(doctorName(x.id))}</td><td class="num">${fmtNum(kb.window)} мес.</td><td class="num"><b>${fmtNum(kb.total)}</b></td>
        ${visibleGroups.map(group => `<td class="num">${kb.groupAvailable[group] ? clientBaseCountPctMarkup(kb, group) : ""}</td>`).join("")}</tr>`;
    }
    html += `</table>${globalThis.klinvektReportPresentation.clientBaseDefinitionsHtml(clientBaseDefinitionsForDoctors(withKb.map(row => row.id)))}</div>`;
  }

  /* Слайд 7: лояльность */
  html += `<div class="card slide" data-analytics-block-key="loyalty"><h2>Лояльность и удержание · ${sub}</h2>
    <table class="data"><tr><th>Специалист</th><th class="num">Загрузка расписания</th><th class="num">Часы (записано / график)</th><th class="num">Возвращаемость первички (${UI.pvSlice} мес.)</th><th class="num">Собственная запись в 1С</th><th class="num">Курсовое</th></tr>`;
  for (const x of rows) {
    const s = x.r.loyalty.sched, pv = x.r.loyalty.pvSlices[UI.pvSlice], or = x.r.loyalty.ownRec;
    html += `<tr><td>${esc(doctorName(x.id))}</td><td class="num">${s ? fmtPct(s.pct) : "—"}</td>
      <td class="num">${s && s.busyMin != null ? minToHours(s.busyMin) + " / " + minToHours(s.normaMin) : "—"}</td>
      <td class="num">${pv ? fmtPct(pv.pct) : "—"}</td>
      <td class="num">${or && or.pct != null ? fmtPct(or.pct) : "—"}</td>
      <td class="num">${fmtPct(x.r.loyalty.courseIdx)}</td></tr>`;
  }
  html += "</table></div>";

  /* Слайд 8: динамика отделения */
  const dyn = computeDeptDynamics(mk, deptFilter, subFilter);
  if (dyn && dyn.months.length >= 2) {
    html += `<div class="card slide" data-analytics-block-key="dynamics"><h2>Динамика: точки роста и риска · ${sub}</h2>
      <div class="grid cols-2" style="margin-bottom:12px">
        <div style="border-left:3px solid var(--good);padding-left:12px"><h3 style="color:var(--good)">Точки роста</h3>
          ${dyn.growth.length ? dyn.growth.slice(0, 8).map(x => `<div class="metric-row"><span class="mname">${esc(x.name)}</span><span class="mval">${x.fmt(x.cur)} ${deltaCell(x)}</span></div>`).join("") : '<p class="muted small">нет улучшений ≥ 5%</p>'}
        </div>
        <div style="border-left:3px solid var(--bad);padding-left:12px"><h3 style="color:var(--bad)">Точки риска</h3>
          ${dyn.risk.length ? dyn.risk.slice(0, 8).map(x => `<div class="metric-row"><span class="mname">${esc(x.name)}${x.belowTarget ? ' <span class="badge bad">ниже цели</span>' : ""}</span><span class="mval">${x.fmt(x.cur)} ${deltaCell(x)}</span></div>`).join("") : '<p class="muted small">нет ухудшений ≥ 5% — отлично!</p>'}
        </div>
      </div>
      <table class="data"><tr><th>Метрика</th>${dyn.months.map(k => `<th class="num">${monthLabel(k)}</th>`).join("")}<th class="num">Δ</th></tr>`;
    for (const row of dyn.rows) {
      html += `<tr><td>${esc(row.name)}</td>${row.values.map((v, i) => `<td class="num${i === row.values.length - 1 ? '" style="font-weight:700' : ""}">${v != null ? row.fmt(v) : "·"}</td>`).join("")}<td class="num">${deltaCell(row)}</td></tr>`;
    }
    html += "</table></div>";
  }
  return html;
}

function buildDoctorReport(docId, mk) {
  if (!doctorHasDashboardData(docId, mk)) return '<div class="card"><p class="muted">Нет индивидуального отчёта «Выработка» за выбранный месяц.</p></div>';
  const r = computeMetrics(docId, mk);
  if (!r) return '<div class="card"><p class="muted">Нет данных.</p></div>';
  const e = r.econ;
  const reportProfile = profileForDoctor(docId);
  const reportNaz = r.cross.naz[UI.nazSlice] || r.cross.naz[1] || r.cross.naz[3];
  let html = doctorMetricsHeaderHtml(docId, mk, r, { blockId: "reportDoctorMetrics", slide: true, nazSlice: UI.nazSlice });
  html += `<div class="card slide" data-analytics-block-key="block-2">
    ${doctorGoalsSummaryHtml(docId, reportProfile, false, r)}
    <div class="grid cols-2" style="margin-top:12px"><div>
      ${metricRow("Выручка", fmtMoney(e.sales))}
      ${metricRow("Выручка с перенаправлениями", fmtMoney(e.revenueWithRef))}
      ${metricRow("Средний чек пациента", fmtMoney(e.avgClient))}
      ${metricRow("Загрузка расписания", r.loyalty.sched ? fmtPct(r.loyalty.sched.pct) : "—")}
      ${metricRow("Средний чек посещения", fmtMoney(e.avgVisit))}
      ${metricRow("Чек к прошлому месяцу", e.dynPrev != null ? fmtNum(e.dynPrev, 1) + "%" : "—")}
      ${metricRow("Собственная запись в 1С", r.loyalty.ownRec && r.loyalty.ownRec.pct != null ? fmtPct(r.loyalty.ownRec.pct) : "—")}
      ${metricRow("Курсовое лечение", fmtPct(r.loyalty.courseIdx))}
    </div><div>`;
  for (const s of r.loyalty.slices) {
    const d = r.loyalty.pvSlices[s];
    if (d) html += metricRow(`Первичка, срез ${s} мес`, fmtPct(d.pct), `${fmtNum(d.ret)} из ${fmtNum(d.first)}`);
  }
  html += `${metricRow("Доля выручки от перенаправлений", fmtPct(r.cross.crossShare))}
    ${r.cross.naz[1] ? metricRow("Конверсия назначений (1 мес)", fmtPct(r.cross.naz[1].totals.conv)) : ""}
    ${r.cross.naz[3] ? metricRow("Конверсия назначений (3 мес)", fmtPct(r.cross.naz[3].totals.conv)) : ""}
    ${reportNaz && reportNaz.focus ? metricRow("Фокусы назначений, шт.", `${fmtNum(reportNaz.focus.assigned)} / ${fmtNum(reportNaz.focus.resultQ)}`, "назначено / выполнено + продано") : ""}
    </div></div></div>`;

  const reportKb = selectedClientBaseForReport(r, docId);
  if (reportKb) {
    const groupOrder = ["active", "loyalSleep", "newRisk", "lost"];
    const visibleGroups = groupOrder.filter(group => reportKb.groupAvailable[group]);
    html += `<div class="card slide" data-analytics-block-key="client-base"><h2>Клиентская база · ${esc(doctorName(docId))} · ${fmtNum(reportKb.window)} мес.</h2>
      <table class="data"><tr><th>Группа</th><th class="num">Пациентов</th><th class="num">% от общей базы</th><th>Что означает группа</th></tr>
      <tr><td><b>Общая база</b></td><td class="num"><b>${fmtNum(reportKb.total)}</b></td><td class="num"></td><td>Фактическое количество уникальных пациентов в выгрузке за ${fmtNum(reportKb.window)} месяцев.</td></tr>
      ${visibleGroups.map(group => `<tr><td><b>${esc(clientBaseGroupLabel(group))}</b></td><td class="num">${fmtNum(reportKb.seg[group])}</td><td class="num">${fmtPct(clientBaseGroupPct(reportKb, group))}</td><td>${esc(clientBaseGroupDescription(reportKb, group))}.</td></tr>`).join("")}
      </table><p class="small muted">Каждый пациент относится ровно к одной из четырёх групп. Сумма групп равна общей клиентской базе.</p></div>`;
  }

  if (!reportKb) {
    html += `<div class="card slide" data-analytics-block-key="client-base"><h2>Клиентская база · ${fmtNum(UI.repKbWin)} мес.</h2><p class="muted">Нет выгрузки ровно за выбранный период. Другой период автоматически не подставляется.</p></div>`;
  }

  // категории выручки
  if (r.product) {
    const totalOwn = r.extras.vy.ownSum || 1;
    const repProfile = reportProfile;
    html += `<div class="card slide" data-analytics-block-key="revenue"><h2>Структура выручки · ${esc(doctorName(docId))} · ${monthLabel(mk)}</h2>
      <table class="data"><tr><th>Категория</th><th class="num">Кол-во</th><th class="num">Сумма</th><th class="num">Доля</th></tr>`;
    for (const g of Object.keys(repProfile.groups)) {
      const gd = r.product.byGroup[g];
      if (!gd || (!gd.s && !gd.q)) continue;
      html += `<tr><td><b>${g}</b></td><td class="num">${fmtNum(gd.q)}</td><td class="num">${fmtMoney(gd.s)}</td><td class="num">${fmtPct(gd.s / totalOwn * 100)}</td></tr>`;
      for (const [sub, sd] of Object.entries(gd.subs).sort((a, b) => b[1].s - a[1].s)) {
        if (sub === "—" || (!sd.s && !sd.q)) continue;
        html += `<tr><td class="small muted" style="padding-left:22px">${esc(sub)}</td><td class="num small muted">${fmtNum(sd.q)}</td><td class="num small muted">${fmtMoney(sd.s)}</td><td class="num small muted">${fmtPct(sd.s / totalOwn * 100)}</td></tr>`;
      }
    }
    html += `</table></div>`;
  }
  // назначения
  const nz = r.cross.naz[UI.nazSlice] || r.cross.naz[1] || r.cross.naz[3];
  if (nz) {
    html += `<div class="card slide" data-analytics-block-key="appointments"><h2>Назначения и направления (${nz.slice} мес) · ${monthLabel(mk)}</h2>
      <table class="data"><tr><th>Тип</th><th class="num">Назначено</th><th class="num">Выполнено</th><th class="num">Продано</th><th class="num">Конверсия</th></tr>`;
    for (const t of REF_TYPES) {
      const b = nz.byType[t];
      if (!b || (b.assigned === 0 && b.done === 0 && b.soldQ === 0)) continue;
      html += `<tr><td>${esc(t)}</td><td class="num">${fmtNum(b.assigned)}</td><td class="num">${fmtNum(b.done)}</td><td class="num">${fmtNum(b.soldQ)}</td><td class="num">${b.conv != null ? fmtPct(b.conv) : "—"}</td></tr>`;
    }
    html += `<tr><td><b>Итого</b></td><td class="num"><b>${fmtNum(nz.totals.assigned)}</b></td><td class="num"><b>${fmtNum(nz.totals.done)}</b></td><td class="num"><b>${fmtNum(nz.totals.soldQ)}</b></td><td class="num"><b>${nz.totals.conv != null ? fmtPct(nz.totals.conv) : "—"}</b></td></tr></table>`;
    if (nz.focus) {
      const focusNames = (reportProfile.crossFocus.items || []).map(item => item.name);
      for (const name of Object.keys(nz.focus.items)) if (!focusNames.includes(name)) focusNames.push(name);
      html += `<h3 style="margin-top:14px">${esc(nz.focus.title)}</h3>${focusTableHtml(nz.focus, focusNames)}`;
    }
    html += `</div>`;
  }
  // динамика текущего месяца: заключительный слайд после остальных разделов врача
  const repDyn = computeDoctorDynamics(docId, mk);
  if (repDyn && repDyn.months.length >= 2) {
    const repNarrative = dynamicNarrativeValue(`doctor|${mk}|${docId}`, repDyn);
    html += `<div class="card slide dynamics-final-card" data-analytics-block-key="dynamics"><h2>Динамика текущего месяца: точки роста и риска · ${esc(doctorName(docId))}</h2>
      <p class="small muted">Сначала — детализация по месяцам, ниже — ключевой итог отчёта.</p>
      <table class="data"><tr><th>Метрика</th>${repDyn.months.map(k => `<th class="num">${monthLabel(k)}</th>`).join("")}<th class="num">Δ</th></tr>`;
    for (const row of repDyn.rows) {
      html += `<tr><td>${esc(row.name)}</td>${row.values.map((v, i) => `<td class="num${i === row.values.length - 1 ? '" style="font-weight:700' : ""}">${v != null ? row.fmt(v) : "·"}</td>`).join("")}<td class="num">${deltaCell(row)}</td></tr>`;
    }
    html += `</table>
      <section class="dynamic-report-outcome" aria-label="Ключевой итог отчёта">
        <div class="dynamic-report-outcome-label"><strong>Ключевой итог отчёта</strong><span>Что улучшилось, где риск и на чём сосредоточиться дальше</span></div>
        ${dynamicsGrowthRiskHtml(repDyn, 8)}
        <div class="dyn-narrative">
          <div class="dyn-narrative-head"><div><h3 class="mt0">Выводы и комментарии ${repNarrative.manual ? '<span class="badge good">сохранено вручную</span>' : ""}</h3></div></div>
          <div class="dyn-narrative-display">${repNarrative.html}</div>
        </div>
      </section>
    </div>`;
  }
  return html;
}

/* ================= СТРАНИЦА: НАСТРОЙКИ ================= */

function curSetDepartment() {
  const groups = departmentGroups();
  const names = Object.keys(groups);
  if (!UI.setDepartment || !groups[UI.setDepartment]) {
    const withData = new Set();
    for (const m of Object.values(DB.months)) {
      for (const id of Object.keys(m.vyrabotka || {})) withData.add(resolvedDepartmentName(id));
    }
    UI.setDepartment = names.find(name => withData.has(name)) || names[0];
    UI.setSpecialization = "";
  }
  return UI.setDepartment;
}

function curSetSpecialization() {
  const departmentName = curSetDepartment();
  if (!departmentUsesSpecializations(departmentName)) return "";
  const specs = departmentGroups()[departmentName] || [];
  if (UI.setSpecialization && !specs.includes(UI.setSpecialization)) UI.setSpecialization = "";
  return UI.setSpecialization || "";
}

/* Историческое имя: ключ текущего настраиваемого профиля. */
function curSetDept() {
  return curSetSpecialization() || curSetDepartment();
}

function curSetProfile() {
  const specializationName = curSetSpecialization();
  if (specializationName) return DB.settings.depts[specializationName];
  return DB.settings.departmentProfiles[curSetDepartment()];
}

function curSetProfileKind() {
  return curSetSpecialization() ? "специализации" : "отделения";
}

function selectSettingsStructure(departmentName, specializationName = "") {
  UI.setDepartment = departmentName;
  UI.setSpecialization = specializationName;
  renderSettings();
}

function doctorStructureDragCard(doctorId) {
  const personalGoal = DB.doctors[doctorId] && DB.doctors[doctorId].metricSettings ? " 🎯" : "";
  return `<span class="doctor-drag-card" draggable="true"
    ondragstart="startDoctorStructureDrag(event, ${esc(JSON.stringify(doctorId))})"
    ondragend="finishDoctorStructureDrag(event)"
    title="Перетащите врача в нужную специализацию">⠿ ${esc(doctorName(doctorId))}${personalGoal}</span>`;
}

function doctorStructureDragList(doctorIds, emptyText = "Перетащите врача сюда") {
  return `<div class="clinic-tree-doctors ${doctorIds.length ? "" : "empty"}">${doctorIds.length
    ? doctorIds.map(doctorStructureDragCard).join("")
    : `<span class="clinic-drop-hint">${esc(emptyText)}</span>`}</div>`;
}

function startDoctorStructureDrag(event, doctorId) {
  if (!DB.doctors[doctorId]) return;
  event.dataTransfer.effectAllowed = "move";
  event.dataTransfer.setData("text/plain", doctorId);
  event.currentTarget.classList.add("dragging");
  document.body.classList.add("doctor-structure-dragging");
}

function finishDoctorStructureDrag(event) {
  if (event && event.currentTarget) event.currentTarget.classList.remove("dragging");
  document.body.classList.remove("doctor-structure-dragging");
  document.querySelectorAll(".clinic-drop-zone.drag-over").forEach(el => el.classList.remove("drag-over"));
}

function allowDoctorStructureDrop(event) {
  event.preventDefault();
  event.dataTransfer.dropEffect = "move";
  event.currentTarget.classList.add("drag-over");
}

function leaveDoctorStructureDrop(event) {
  if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.classList.remove("drag-over");
}

function dropDoctorOnStructure(event, departmentName, specializationName = "") {
  event.preventDefault();
  event.stopPropagation();
  const doctorId = event.dataTransfer.getData("text/plain");
  const groups = departmentGroups();
  const targetSpecializations = groups[departmentName] || [];
  if (!DB.doctors[doctorId] || !groups[departmentName]) { finishDoctorStructureDrag(); return; }
  if (specializationName && (!departmentUsesSpecializations(departmentName) || !targetSpecializations.includes(specializationName))) {
    finishDoctorStructureDrag();
    toast("Эта специализация недоступна", true);
    return;
  }
  const doctor = DB.doctors[doctorId];
  doctor.department = departmentName;
  doctor.specialization = specializationName || null;
  doctor.structureManual = true;
  doctor.dept = null;
  const targetProfile = specializationName ? DB.settings.depts[specializationName] : departmentProfile(departmentName);
  if (!(targetProfile.subdivisions || []).includes(doctor.subdept)) doctor.subdept = null;
  UI.setDepartment = departmentName;
  UI.setSpecialization = specializationName || "";
  UI.setDoctor = doctorId;
  finishDoctorStructureDrag();
  saveLocal({ doctors: [doctorId] });
  toast(specializationName
    ? `${doctorName(doctorId)} → ${departmentName} / ${specializationName}`
    : `${doctorName(doctorId)} → ${departmentName} / Без специализации`);
  renderAll();
}

function openDoctorGoalSettings(doctorId) {
  if (!doctorId || !DB.doctors[doctorId]) return;
  UI.setDoctor = doctorId;
  renderSettings();
  setPageBlockOpen("settings.doctor", true);
  requestAnimationFrame(() => {
    const card = document.getElementById("doctorMetricSettingsCard");
    if (card) card.scrollIntoView({ behavior: "smooth", block: "start" });
  });
}

/* блок «Пример заполнения» под структурным полем */
function fmtEx(example) {
  return `<div class="fmt-ex"><b>Пример заполнения:</b><pre>${esc(example)}</pre></div>`;
}

function scoringBenchmarkDefs(profile) {
  const title = profile.expertise && profile.expertise.title ? profile.expertise.title : "экспертных услуг";
  return [
    ["revenue", "Выручка, ₽/мес"], ["avgCheck", "Средний чек на пациента, ₽"],
    ["hwShare", `Доля «${title}», %`], ["crossShare", "Доля выручки от выполненных направлений, %"],
    ["nazConv", "Конверсия назначений, %"],
    ["akbShare", "Активная база, %"],
    ["riskShare", "В зоне риска, % (ниже—лучше)"], ["churn", "Потерянные за 3 года, % (ниже—лучше)"],
    ["schedLoad", "Загрузка расписания, %"], ["pervichka", `Первичка ${profile.pervichkaM || 3} мес, %`],
    ["ownRecords", "Собственная запись в 1С, %"], ["courseIdx", "Курсовое лечение, %"],
    ["rating", "Рейтинг площадок (из 5)"], ["nps", "NPS, %"], ["reviews", "Отзывов в месяц, шт"],
  ];
}

function viewerAccessSettingsHtml() {
  const items = (VIEWER_ACCESS.doctors || [])
    .filter(item => DB.doctors[item.doctorId])
    .sort(compareViewerDoctorsAlphabetically);
  const active = items.filter(item => item.active).length;
  const departmentHeads = VIEWER_ACCESS.departmentHeads || {};
  const departmentNames = Object.keys(departmentGroups()).sort((a, b) => a.localeCompare(b, "ru"));
  const headDoctorIds = new Set(Object.values(departmentHeads).map(String));
  const headRows = departmentNames.map(department => {
    const doctorIds = sortDoctorIdsAlphabetically(Object.keys(DB.doctors)
      .filter(doctorId => resolvedDepartmentName(doctorId) === department));
    const selected = String(departmentHeads[department] || "");
    const options = ['<option value="">Не назначен</option>'].concat(doctorIds.map(doctorId =>
      `<option value="${esc(doctorId)}" ${doctorId === selected ? "selected" : ""}>${esc(doctorName(doctorId))}</option>`
    )).join("");
    return `<tr><td><b>${esc(department)}</b><div class="small muted">Видит личные отчёты всех врачей этого отделения</div></td>
      <td><select data-viewer-department-head data-department="${esc(department)}" onchange="saveViewerDepartmentHead(this)">${options}</select></td></tr>`;
  }).join("");
  const rows = items.map(item => {
    const department = resolvedDepartmentName(item.doctorId) || "";
    const specialization = resolvedSpecializationName(item.doctorId) || "";
    return `<tr data-viewer-access-row data-doctor-id="${esc(item.doctorId)}">
      <td><label><input type="checkbox" data-viewer-active ${item.active ? "checked" : ""} ${headDoctorIds.has(String(item.doctorId)) ? "disabled" : ""}> <b>${esc(item.displayName)}</b></label>${headDoctorIds.has(String(item.doctorId)) ? ' <span class="badge info">Заведующий · доступ включён</span>' : ""}
        <div class="small muted">${esc([department, specialization].filter(Boolean).join(" · ") || "Структура не указана")}</div></td>
      <td><input class="viewer-access-pin" data-viewer-pin type="text" inputmode="numeric" maxlength="4" value="${esc(item.pin)}" aria-label="PIN ${esc(item.displayName)}">
        <div class="small muted">версия ${item.pinVersion}</div></td>
      <td><button class="btn mini" type="button" onclick="saveViewerDoctorAccess(this)">Сохранить</button></td></tr>`;
  }).join("");
  return `${pageBlockStart("settings.viewer", "🔑 PIN врачей и публикация в Viewer", { id: "viewerAccessSettingsCard", meta: `<span class="badge ${VIEWER_ACCESS.adminPinConfigured ? "good" : "warn"}">${VIEWER_ACCESS.adminPinConfigured ? `Admin PIN настроен · v${VIEWER_ACCESS.adminPinVersion}` : "Admin PIN не задан"}</span>` })}
    <p class="small muted">Viewer не получает рабочую SQLite. Он открывает только ZIP с проверкой SHA-256, готовыми страницами и комментариями.</p>
    <div class="notice blue"><b>Вход врача:</b> в Viewer врач выбирает своё имя и вводит постоянный четырёхзначный PIN. Обычный врач видит только свои страницы. Назначенный заведующий дополнительно может переключаться между всеми врачами своего отделения.</div>
    <h3>Заведующие отделениями</h3>
    ${pinTransferSettingsHtml()}
    <p class="small muted">Назначение сохраняется один раз в администраторской базе. При выборе заведующего доступ к Viewer для него включается автоматически.</p>
    <div class="scroll-y"><table class="data viewer-heads-table"><tr><th>Отделение</th><th>Заведующий</th></tr>${headRows || '<tr><td colspan="2" class="muted">Сначала настройте структуру отделений и врачей.</td></tr>'}</table></div>
    <div class="toolbar"><label>Новый администраторский PIN Viewer: <input id="viewerAdminPin" type="password" inputmode="numeric" minlength="6" maxlength="12" placeholder="6–12 цифр"></label>
      <label>Повтор: <input id="viewerAdminPinRepeat" type="password" inputmode="numeric" minlength="6" maxlength="12"></label>
      <button class="btn primary" type="button" onclick="setViewerAdminPinFromSettings()">Задать / изменить</button>
      <span class="spacer"></span><span class="small muted">Включено ${active} из ${items.length}</span></div>
    <div class="toolbar"><button class="btn mini" type="button" onclick="setAllViewerDoctorsActive(true)">Включить всех</button>
      <button class="btn mini" type="button" onclick="setAllViewerDoctorsActive(false)">Выключить всех</button>
      <button class="btn mini" type="button" onclick="exportViewerPinsTable()" ${items.length ? "" : "disabled"}>📊 Выгрузить все PIN в Excel</button>
      <span class="small muted">Две колонки: врач и сохранённый PIN</span></div>
    <div class="scroll-y"><table class="data viewer-access-table"><tr><th>Врач и публикация</th><th>PIN врача</th><th></th></tr>${rows || '<tr><td colspan="3" class="muted">Врачи появятся после импорта данных.</td></tr>'}</table></div>
  </div></details>`;
}

let cloudExportRunning = false;
let cloudExportCanceled = false;
let cloudExportOperationId = null;
let cloudExportStatus = "";

function cloudPublicationSettingsHtml() {
  const connection = DESKTOP_STATE?.cloudConnection || {};
  const pins = new Map((VIEWER_ACCESS.doctors || []).map(item => [item.doctorId, item.pin]));
  const heads = new Set(DB.settings.cloudSpecializationHeadDoctorIds || []);
  const rows = sortDoctorIdsAlphabetically(Object.keys(DB.doctors)).map(doctorId => {
    const specialization = resolvedSpecializationName(doctorId) || "";
    const managed = viewerManagedDepartments(doctorId);
    return `<tr data-cloud-doctor="${esc(doctorId)}"><td><b>${esc(doctorName(doctorId))}</b>
      <div class="small muted">${esc(doctorStructureLabel(doctorId))}${managed.length ? ` · заведующий: ${esc(managed.join(", "))}` : ""}</div></td>
      <td><code data-cloud-pin>${esc(pins.get(doctorId) || "—")}</code></td>
      <td><label><input data-cloud-specialization-head type="checkbox" ${heads.has(doctorId) ? "checked" : ""} ${specialization ? "" : "disabled"}> ${specialization ? esc(specialization) : "Нет специализации"}</label></td></tr>`;
  }).join("");
  return `${pageBlockStart("settings.cloud", "☁ Онлайн-КлинВект в Битрикс24", { id: "cloudPublicationSettingsCard" })}
    <p class="small muted">Сохраните обезличенный JSON и загрузите его в онлайн-КлинВект через Битрикс. В файл входят все рассчитанные месяцы, показатели, данные графиков и автоматический анализ. ФИО и ID пациентов, их отдельные строки, исходники и рабочая база в пакет не входят.</p>
    <div class="notice blue">Вход как в HTML: выберите ФИО и введите существующий PIN врача. Администратор входит с PIN Viewer. Врач видит себя; заведующий специализацией — свою специализацию и себя; заведующий отделением — своё отделение, его специализации и врачей; администратор — всё. Роли складываются.</div>
    <p class="small muted">PIN врачей показаны ниже. Изменить их и выгрузить таблицу в Excel можно в блоке «PIN врачей и публикация в Viewer». Заведующие отделениями берутся из назначений выше; здесь дополнительно назначаются заведующие специализациями. ID сотрудников вводить не нужно.</p>
    <p class="small muted">${VIEWER_ACCESS.adminPinConfigured ? "Администраторский PIN Viewer настроен." : "Перед выгрузкой задайте администраторский PIN Viewer (6–12 цифр) в блоке выше."}</p>
    <div class="toolbar"><button class="btn mini" type="button" onclick="exportViewerPinsTable()" ${pins.size ? "" : "disabled"}>📊 Выгрузить все PIN в Excel</button></div>
    <div class="scroll-y"><table class="data"><tr><th>Врач</th><th>PIN врача</th><th>Заведующий специализацией</th></tr>${rows}</table></div>
    <p><label><input id="cloudExportComments" type="checkbox"> Включить комментарии и ручные выводы в отчёты, доступные врачам</label></p>
    <p><label><input id="cloudExportLeadership" type="checkbox"> Включить вкладку «Выводы» для Щербатовой, Пан, Шеина и администратора</label></p>
    <p class="small muted">Оставьте обе галочки снятыми для выгрузки без ручных текстов. Вкладка «Выводы» включает комментарии из отчётов и дополнения для руководства. При её выгрузке передавайте JSON только администратору.</p>
    <div class="toolbar"><button class="btn" type="button" onclick="saveCloudPublicationSettings()" ${DESKTOP_API ? "" : "disabled"}>Сохранить онлайн-доступ</button>
      <button id="btnExportCloudJson" class="btn primary" type="button" onclick="exportCloudPublications('json')" ${!DESKTOP_API || cloudExportRunning ? "disabled" : ""}>Выгрузить обезличенный JSON</button></div>
    <p id="cloudExportStatus" role="status" class="notice blue" ${cloudExportStatus ? "" : "hidden"}>${esc(cloudExportStatus)}</p>
    <p class="small muted">Для ручной загрузки ключ API не нужен. Первый файл загружает администратор портала. Следующие файлы может загрузить администратор портала или вошедший с PIN администратор КлинВекта. Загрузка заменяет отчёты и права целиком; после неё нужно войти снова.</p>
    <details><summary>Дополнительно: автоматическая отправка через API</summary><div class="grid cols-2"><label class="fld"><span>ID приложения Вайбкод</span><input id="cloudApplicationId" value="${esc(connection.applicationId || "")}" placeholder="ID существующего приложения"></label>
      <label class="fld"><span>Ключ внешнего API приложения</span><input id="cloudApiKey" type="password" autocomplete="new-password" placeholder="${connection.keyConfigured ? "Ключ сохранён; оставьте пустым для сохранения" : "Введите ключ внешнего API"}"></label></div>
      <button id="btnPublishCloud" class="btn" type="button" onclick="exportCloudPublications('publish')" ${!DESKTOP_API || cloudExportRunning ? "disabled" : ""}>Отправить всё в облако</button>
      <p class="small muted">Требует отдельно включённого внешнего API на сервере. Ключ хранится защищённо в Windows.</p></details>
  </div></details>`;
}

async function saveCloudPublicationSettings({ silent = false } = {}) {
  try {
    const heads = [];
    for (const row of document.querySelectorAll("[data-cloud-doctor]")) {
      const id = row.dataset.cloudDoctor;
      if (row.querySelector("[data-cloud-specialization-head]").checked) heads.push(id);
    }
    const applicationId = document.getElementById("cloudApplicationId").value.trim();
    const apiKey = document.getElementById("cloudApiKey").value.trim();
    if (applicationId || apiKey) {
      DESKTOP_STATE.cloudConnection = await DESKTOP_API.saveCloudConnection({ applicationId, apiKey });
      document.getElementById("cloudApiKey").value = "";
      document.getElementById("cloudApiKey").placeholder = "Ключ сохранён; оставьте пустым для сохранения";
    }
    DB.settings.cloudSpecializationHeadDoctorIds = heads;
    if (!await saveLocal({ settings: true })) throw new Error("Не удалось сохранить онлайн-доступ в рабочую базу");
    if (!silent) toast("Онлайн-доступ сохранён");
    return true;
  } catch (error) { if (silent) throw error; toast(error.message, true); return false; }
}

function cancelCloudPublication() {
  cloudExportCanceled = true;
  if (cloudExportOperationId) DESKTOP_API.cancelBackgroundOperation(cloudExportOperationId).catch(console.error);
}

async function exportCloudPublications(action) {
  if (cloudExportRunning) return;
  const includeComments = document.getElementById("cloudExportComments").checked;
  const includeLeadership = document.getElementById("cloudExportLeadership").checked;
  let progressDialog, selectedFile, unsubscribe = () => {};
  try {
    await saveCloudPublicationSettings({ silent: true });
    if (action === "publish" && !DESKTOP_STATE?.cloudConnection?.keyConfigured) throw new Error("Сначала сохраните подключение к Битриксу");
    await refreshViewerPublicationAccess();
    if (!VIEWER_ACCESS.adminPinConfigured) throw new Error("Задайте администраторский PIN Viewer в блоке «PIN врачей и публикация в Viewer»");
    cloudExportRunning = true; cloudExportCanceled = false;
    if (action === "json") {
      selectedFile = await DESKTOP_API.chooseCloudExportFile();
      if (selectedFile.canceled) return;
    }
    cloudExportOperationId = crypto.randomUUID();
    progressDialog = document.createElement("dialog");
    progressDialog.innerHTML = '<h3>Онлайн-КлинВект</h3><p class="small" data-export-path></p><p role="status">Подготавливаются показатели…</p><button class="btn" type="button">Отмена</button>';
    progressDialog.querySelector("[data-export-path]").textContent = selectedFile ? `Файл: ${selectedFile.path}` : "Публикация в облако";
    progressDialog.querySelector("button").addEventListener("click", cancelCloudPublication);
    progressDialog.addEventListener("cancel", event => { event.preventDefault(); cancelCloudPublication(); });
    document.body.appendChild(progressDialog); progressDialog.showModal();
    const progress = message => { progressDialog.querySelector('[role="status"]').textContent = message; };
    const payload = await buildCloudPublicationPayload(progress, () => cloudExportCanceled, { includeComments, includeLeadership });
    if (cloudExportCanceled) throw new DOMException("Операция отменена", "AbortError");
    unsubscribe = DESKTOP_API.onBackgroundProgress(event => {
      if (event.operationId !== cloudExportOperationId) return;
      progress(event.stage === "upload" ? `Отправляется в облако: ${event.completed} из ${event.total} порций` : event.stage === "privacy" ? "Проверяем, нет ли в выгрузке данных пациентов…" : "Проверяется и сохраняется обезличенный JSON…");
    });
    const result = await DESKTOP_API.exportCloudPublication({ ...payload, action, operationId: cloudExportOperationId, fileToken: selectedFile?.token });
    if (!result.canceled) {
      cloudExportStatus = action === "publish" ? `Облако обновлено: ${result.doctors} врачей, ${result.pages} отчётов` : `Обезличенный JSON сохранён: ${result.path} · ${result.doctors} врачей, ${result.pages} отчётов`;
      if (result.maskedAppointmentLabels) cloudExportStatus += ` · совпадения скрыты в названиях назначений (${result.maskedAppointmentLabels})`;
      toast(cloudExportStatus);
    }
  } catch (error) {
    const message = error.message.replace(/^Error invoking remote method 'cloud-publication:export': (?:Error: )?/, "");
    cloudExportStatus = error.name === "AbortError" || cloudExportCanceled ? "Выгрузка отменена" : `Не удалось сохранить JSON: ${message}`;
    toast(cloudExportStatus, !(error.name === "AbortError" || cloudExportCanceled));
  } finally {
    unsubscribe(); progressDialog?.close(); progressDialog?.remove();
    if (selectedFile?.token) await DESKTOP_API.discardCloudExportFile(selectedFile.token).catch(console.error);
    cloudExportRunning = false; cloudExportOperationId = null;
    renderSettings();
  }
}

async function exportViewerPinsTable() {
  const items = (VIEWER_ACCESS.doctors || [])
    .filter(item => DB.doctors[item.doctorId])
    .sort(compareViewerDoctorsAlphabetically);
  if (!items.length) { toast("Нет врачей для выгрузки PIN", true); return; }
  loadBundledLibrary("lib-xlsx", "XLSX");
  const rows = [["Врач", "PIN"], ...items.map(item => [String(item.displayName || doctorName(item.doctorId)), String(item.pin || "").padStart(4, "0")])];
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  sheet["!cols"] = [{ wch: 42 }, { wch: 12 }];
  for (let index = 2; index <= rows.length; index++) {
    const cell = sheet[`B${index}`];
    if (cell) { cell.t = "s"; cell.z = "@"; }
  }
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, "PIN врачей");
  const fileName = `PIN-коды-Viewer-${new Date().toISOString().slice(0, 10)}.xlsx`;
  try {
    if (DESKTOP_API) {
      const bytes = XLSX.write(workbook, { bookType: "xlsx", type: "array" });
      const result = await DESKTOP_API.exportViewerPins({ bytes: new Uint8Array(bytes), doctorCount: items.length });
      if (result.canceled) return;
      toast(`Таблица PIN сохранена: ${result.path}`);
      return;
    }
    XLSX.writeFile(workbook, fileName);
    toast(`Файл ${fileName} скачан`);
  } catch (error) {
    toast("Не удалось выгрузить таблицу PIN: " + error.message, true);
  }
}

async function saveViewerDepartmentHead(select) {
  const department = select.dataset.department;
  const doctorId = select.value;
  select.disabled = true;
  try {
    await DESKTOP_API.updateViewerDepartmentHead({ department, doctorId });
    if (!DB.settings.departmentHeadDoctorIds || typeof DB.settings.departmentHeadDoctorIds !== "object") {
      DB.settings.departmentHeadDoctorIds = {};
    }
    if (doctorId) DB.settings.departmentHeadDoctorIds[department] = doctorId;
    else delete DB.settings.departmentHeadDoctorIds[department];
    if (!await saveLocal({ settings: true })) throw new Error("назначение не записано в рабочую базу");
    await refreshViewerPublicationAccess();
    toast(doctorId ? `Заведующий отделения «${department}» сохранён` : `Заведующий отделения «${department}» снят`);
    renderSettings();
  } catch (error) {
    toast("Не удалось сохранить заведующего: " + error.message, true);
    select.disabled = false;
  }
}

async function setViewerAdminPinFromSettings() {
  const pin = document.getElementById("viewerAdminPin").value;
  const repeat = document.getElementById("viewerAdminPinRepeat").value;
  if (!/^\d{6,12}$/.test(pin)) { toast("Администраторский PIN должен содержать от 6 до 12 цифр", true); return; }
  if (pin !== repeat) { toast("Администраторские PIN не совпадают", true); return; }
  try {
    await DESKTOP_API.setViewerAdminPin(pin);
    await refreshViewerPublicationAccess();
    toast("Администраторский PIN Viewer сохранён");
    renderSettings();
  } catch (error) {
    toast("Не удалось сохранить PIN: " + error.message, true);
  }
}

async function saveViewerDoctorAccess(button) {
  const row = button.closest("[data-viewer-access-row]");
  const pin = row.querySelector("[data-viewer-pin]").value.trim();
  if (!/^\d{4}$/.test(pin)) { toast("PIN врача должен состоять ровно из четырёх цифр", true); return; }
  button.disabled = true;
  try {
    await DESKTOP_API.updateViewerDoctorAccess({
      doctorId: row.dataset.doctorId,
      active: row.querySelector("[data-viewer-active]").checked,
      pin,
    });
    await refreshViewerPublicationAccess();
    toast("Доступ врача сохранён");
    renderSettings();
  } catch (error) {
    toast("Не удалось сохранить доступ: " + error.message, true);
    button.disabled = false;
  }
}

async function setAllViewerDoctorsActive(active) {
  const items = VIEWER_ACCESS.doctors || [];
  const headDoctorIds = new Set(Object.values(VIEWER_ACCESS.departmentHeads || {}).map(String));
  if (!items.length) return;
  try {
    for (const item of items) {
      if (!active && headDoctorIds.has(String(item.doctorId))) continue;
      if (item.active === active) continue;
      await DESKTOP_API.updateViewerDoctorAccess({
        doctorId: item.doctorId,
        active,
        pin: item.pin,
      });
    }
    await refreshViewerPublicationAccess();
    toast(active ? "Все врачи включены для публикации" : "Все врачи выключены для публикации");
    renderSettings();
  } catch (error) {
    toast("Не удалось изменить доступы: " + error.message, true);
  }
}

function openDevicePlanSettings() {
  const parent = departmentForSpecialization(UI.deptFilter);
  UI.setDepartment = parent || UI.deptFilter;
  UI.setSpecialization = parent ? UI.deptFilter : "";
  switchTab("settings");
  setPageBlockOpen("settings.devicePlans", true);
  document.getElementById("devicePlanSettings")?.scrollIntoView({ block: "center" });
}

function devicePlanSettingsHtml(name) {
  const profile = devicePlanProfile(name);
  const devices = specializationDeviceNames(profile);
  if (!devices.length) return "";
  const rows = devices.map((device, i) => {
    const plan = deviceRevenuePlan(name, profile, device);
    return `<tr><th scope="row"><label for="devicePlan-${i}">${esc(device)}</label></th>
      <td><input id="devicePlan-${i}" data-device-plan="${esc(device)}" type="number" min="1" step="1" placeholder="Без плана" value="${plan?.amount ?? ""}"></td>
      <td><input type="checkbox" aria-label="${esc(device)} — предварительно" ${plan?.preliminary ? "checked" : ""}></td></tr>`;
  }).join("");
  return `${pageBlockStart("settings.devicePlans", `Планы выручки по аппаратам · ${esc(name)}`, { id: "devicePlanSettings", defaultOpen: false })}
    <p class="small muted">Красная линия на графике показывает план для каждого месяца. Оставьте сумму пустой, чтобы убрать линию.</p>
    <table class="data"><thead><tr><th>Аппарат</th><th>План, ₽ в месяц</th><th>Предварительно</th></tr></thead><tbody>${rows}</tbody></table>
    <button class="btn primary" type="button" onclick="saveDevicePlans()">Сохранить планы</button>
  </div></details>`;
}

async function saveDevicePlans() {
  const profile = devicePlanProfile(curSetDept());
  const plans = Object.create(null);
  for (const input of document.querySelectorAll("#devicePlanSettings [data-device-plan]")) {
    const amount = input.valueAsNumber;
    if (!input.checkValidity() || (input.value && !Number.isSafeInteger(amount))) {
      input.focus();
      toast(`Укажите план в целых рублях больше нуля или очистите поле «${input.dataset.devicePlan}»`, true);
      return;
    }
    const preliminary = input.closest("tr").querySelector('input[type="checkbox"]').checked;
    plans[devicePlanKey(input.dataset.devicePlan)] = input.value ? { amount, preliminary } : null;
  }
  profile.expertise.revenuePlans = plans;
  if (await saveLocal({ settings: true })) toast("Планы по аппаратам сохранены");
  else toast("Не удалось сохранить планы по аппаратам", true);
}

function renderSettings() {
  rememberPageBlocks(document.getElementById("page-settings"));
  const settingsBody = document.getElementById("settingsBody");
  renderReportExportSettings();
  if (DESKTOP_API) renderDesktopWorkspace();
  const s = DB.settings;
  const departmentName = curSetDepartment();
  const specializationNames = departmentGroups()[departmentName] || [];
  const usesSpecializations = departmentUsesSpecializations(departmentName);
  const specializationName = curSetSpecialization();
  const dn = curSetDept();
  const p = curSetProfile();
  const profileCaption = specializationName
    ? `специализация «${specializationName}» внутри отделения «${departmentName}»`
    : `отделение «${departmentName}»`;
  const departmentNames = Object.keys(departmentGroups());
  const allDoctorIds = sortDoctorIdsAlphabetically(Object.keys(DB.doctors));
  const employedDoctorIds = allDoctorIds.filter(isPublishableDoctor);
  const dismissedDoctorIds = allDoctorIds.filter(id => !isPublishableDoctor(id));
  if (!UI.setDoctor || !DB.doctors[UI.setDoctor]) UI.setDoctor = allDoctorIds[0] || null;
  const movableSpecializations = Object.keys(s.depts).filter(name => name !== "По умолчанию" && !specializationNames.includes(name));
  let structureTree = departmentNames.map(depName => {
    const specs = departmentGroups()[depName] || [];
    const depDoctors = employedDoctorIds.filter(id => resolvedDepartmentName(id) === depName);
    const directDoctors = depDoctors.filter(id => !resolvedSpecializationName(id));
    const specRows = specs.map(specName => {
      const doctors = depDoctors.filter(id => resolvedSpecializationName(id) === specName);
      const selected = depName === departmentName && specName === specializationName;
      return `<div class="clinic-tree-spec clinic-drop-zone ${selected ? "selected" : ""}"
        ondragover="allowDoctorStructureDrop(event)" ondragleave="leaveDoctorStructureDrop(event)"
        ondrop="dropDoctorOnStructure(event, ${esc(JSON.stringify(depName))}, ${esc(JSON.stringify(specName))})">
        <div class="clinic-tree-spec-content"><b>↳ ${esc(specName)}</b><span class="badge mut">${doctors.length}</span>${doctorStructureDragList(doctors)}</div>
        <button class="btn mini" onclick="selectSettingsStructure(${esc(JSON.stringify(depName))}, ${esc(JSON.stringify(specName))})">Настроить</button>
      </div>`;
    }).join("");
    const directRow = `<div class="clinic-tree-spec clinic-drop-zone clinic-tree-direct"
      ondragover="allowDoctorStructureDrop(event)" ondragleave="leaveDoctorStructureDrop(event)"
      ondrop="dropDoctorOnStructure(event, ${esc(JSON.stringify(depName))}, &quot;&quot;)">
      <div class="clinic-tree-spec-content"><b>↳ Без специализации</b><span class="badge ${directDoctors.length ? "warn" : "mut"}">${directDoctors.length}</span>${doctorStructureDragList(directDoctors)}</div>
    </div>`;
    return `<div class="clinic-tree-department ${depName === departmentName && !specializationName ? "selected" : ""}">
      <div class="clinic-tree-head"><div><b>${esc(depName)}</b><span class="badge info">${depDoctors.length} врачей</span></div><button class="btn mini" onclick="selectSettingsStructure(${esc(JSON.stringify(depName))}, &quot;&quot;)">Настроить отделение</button></div>
      ${specRows}${directRow}
    </div>`;
  }).join("");
  const unassignedDoctors = employedDoctorIds.filter(id => !departmentGroups()[resolvedDepartmentName(id)]);
  if (unassignedDoctors.length) {
    structureTree += `<div class="clinic-tree-department clinic-tree-unassigned"><div class="clinic-tree-head"><div><b>Не распределено</b><span class="badge warn">${unassignedDoctors.length}</span>${doctorStructureDragList(unassignedDoctors, "Нет врачей")}</div></div></div>`;
  }
  structureTree += `<details class="clinic-tree-department" data-page-block="settings.structure.dismissed">
    <summary class="collapsible-list-summary"><span>Уволенные сотрудники · ${dismissedDoctorIds.length}</span></summary>
    <div class="collapsible-list-body">
      ${dismissedDoctorIds.length ? dismissedDoctorIds.map(id => `<div class="metric-row">
        <span><b>${esc(doctorName(id))}</b> <small class="muted">${esc(doctorStructureLabel(id))}</small></span>
        <button type="button" class="btn mini" onclick="setDoctorDismissed(${esc(JSON.stringify(id))}, false)">Вернуть в штат</button>
      </div>`).join("") : '<p class="small muted">Уволенных сотрудников нет.</p>'}
    </div></details>`;
  let html = viewerAccessSettingsHtml() + cloudPublicationSettingsHtml();

  /* --- иерархия отделение -> опциональные специализации --- */
  html += `${pageBlockStart("settings.structure", "🏥 Структура клиники")}
    <div class="toolbar"><label class="small"><input type="checkbox" id="showScoresChk" onchange="DB.settings.showScores=this.checked;saveLocal({settings:true});renderAll()" ${s.showScores ? "checked" : ""}> показывать баллы</label></div>
    <p class="small muted">Иерархия: клиника → отделение → специализация → врач. <b>Перетащите карточку врача</b> в нужную специализацию или в «Без специализации». Уволенные остаются в аналитике Admin и исключаются из новых публикаций Viewer и онлайн.</p>
    <div class="toolbar">
      <label>Отделение: <select id="setDepartmentSel" onchange="UI.setDepartment=this.value;UI.setSpecialization='';renderSettings()">${departmentNames.map(n => `<option value="${esc(n)}" ${n === departmentName ? "selected" : ""}>${esc(n)}</option>`).join("")}</select></label>
      <input type="text" id="newDepartmentName" placeholder="новое отделение…" style="min-width:190px">
      <button class="btn" onclick="addDepartmentV4()">+ Добавить отделение</button>
      ${departmentNames.length > 1 ? `<button class="btn danger" onclick="removeDepartmentV4()">Удалить отделение</button>` : ""}
      <span class="spacer"></span>
      <button class="btn ${usesSpecializations ? "primary" : ""}" onclick="toggleDepartmentSpecializations()">${usesSpecializations ? "✓ Нужны специализации" : "Нужны специализации"}</button>
    </div>
    ${usesSpecializations ? `<div class="toolbar" style="margin-top:10px">
      <label>Настраивать: <select id="setSpecializationSel" onchange="UI.setSpecialization=this.value;renderSettings()">
        <option value="" ${!specializationName ? "selected" : ""}>отделение целиком (базовые настройки)</option>
        ${specializationNames.map(n => `<option value="${esc(n)}" ${n === specializationName ? "selected" : ""}>специализация: ${esc(n)}</option>`).join("")}
      </select></label>
      <input type="text" id="newSpecializationName" placeholder="новая специализация…" style="min-width:190px">
      <button class="btn" onclick="addSpecializationV4()">+ Добавить специализацию</button>
      ${specializationName ? `<button class="btn danger" onclick="removeSpecializationV4()">Удалить «${esc(specializationName)}»</button>` : ""}
      ${movableSpecializations.length ? `<span class="spacer"></span><label>Перенести существующую: <select id="moveSpecializationSel">${movableSpecializations.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join("")}</select></label><button class="btn" onclick="moveSpecializationV4()">Перенести сюда</button>` : ""}
    </div>` : `<div class="notice blue" style="margin-top:10px">Специализации выключены: врачи временно используют резервный профиль отделения. Чтобы настраивать нормативы и веса, включите специализации.</div>`}
    <p class="small muted">Сейчас настраивается: <b>${esc(profileCaption)}</b>. Новая специализация получает стартовые нормативы и веса, а цели сначала наследует от отделения.</p>
    ${allDoctorIds.length ? `<div class="toolbar" style="margin-top:10px">
      <label>Врач: <select id="structureDoctorSel" onchange="UI.setDoctor=this.value;renderSettings()">${allDoctorIds.map(id => `<option value="${esc(id)}" ${id === UI.setDoctor ? "selected" : ""}>${esc(doctorName(id))}${isPublishableDoctor(id) ? "" : " · уволен"}</option>`).join("")}</select></label>
      <button class="btn" onclick="openDoctorGoalSettings(document.getElementById('structureDoctorSel').value)">Настроить цели врача</button>
      ${isPublishableDoctor(UI.setDoctor) ? '<button class="btn" type="button" onclick="setDoctorDismissed(UI.setDoctor, true)">Отметить уволенным</button>' : ""}
    </div>` : ""}
    <div class="clinic-tree">${structureTree}</div>
  </div></details>`;

  /* --- 1. Нормативы и подразделения --- */
  if (specializationName) {
    const partition = clientBasePartitionSettings(p);
    html += `${pageBlockStart("settings.norm", `📐 Нормативы специализации: клиентская база, курсовое, первичка — «${esc(specializationName)}»`, { defaultOpen: false })}
    <h3>Четыре группы клиентской базы</h3>
      <p class="small muted">Единые группы для карточек, таблиц, графиков и выгрузок врача, специализации и отделения. Каждый пациент относится ровно к одной группе. Число визитов берётся из выбранной выгрузки, срок отсчитывается с последнего визита. График динамики использует базу за 36 месяцев.</p>
      <table class="data wtable" data-client-base-report-settings><thead><tr><th>Группа</th><th>Условие</th></tr></thead><tbody>
        ${clientBaseDefinitionSection(p).rows.map(([label, rule]) => `<tr><th scope="row">${esc(label)}</th><td>${esc(rule)}</td></tr>`).join("")}
      </tbody></table>
      <table class="data wtable"><tbody>
        <tr><th scope="row"><label for="cb_loyalVisits">Порог лояльности, визитов в выбранной выгрузке</label></th><td><input type="number" id="cb_loyalVisits" min="2" max="50" step="1" value="${partition.loyalVisits}"></td></tr>
        <tr><th scope="row"><label for="cb_activeM">Срок активности, месяцев с последнего визита</label></th><td><input type="number" id="cb_activeM" min="1" max="36" step="1" value="${partition.activeM}"></td></tr>
        <tr><th scope="row"><label for="cb_lostM">Срок потери, месяцев с последнего визита</label></th><td><input type="number" id="cb_lostM" min="1" max="36" step="1" value="${partition.lostM}"></td></tr>
      </tbody></table>
      <label><input type="checkbox" id="cb_lostAnyVisits" ${partition.lostAnyVisits ? "checked" : ""}> Считать потерянными также лояльных после срока потери</label>
    <h3 style="margin:12px 0 6px">Остальные нормативы</h3>
    <table class="data wtable"><tr>
      <th class="num" title="Курсовое лечение: минимум визитов…">Курсовое: от, виз.</th>
      <th class="num" title="…за последние сколько месяцев">Курсовое: за, мес</th>
      <th class="num" title="Ядро базы: пациенты, дающие этот % выручки">Ядро: %</th>
      <th class="num" title="Какой срез первички идёт в балл и динамику (3/6/12)">Первичка: срез, мес</th></tr>
    <tr>
      <td class="num"><input type="number" id="np_courseX" value="${p.courseX}" min="2" max="20"></td>
      <td class="num"><input type="number" id="np_courseM" value="${p.courseM}" min="1" max="36"></td>
      <td class="num"><input type="number" id="np_corePct" value="${p.corePct}" min="50" max="95"></td>
      <td class="num"><input type="number" id="np_pervichkaM" value="${p.pervichkaM || 3}" min="1" max="12"></td></tr></table>
    <div class="grid cols-2" style="margin-top:10px">
      <label class="fld"><span>Дополнительные группы внутри текущего профиля (по одной в строке) — назначаются врачам в «Сотрудниках»</span>
        <textarea id="np_subdivisions" placeholder="по одному в строке" style="min-height:70px">${esc((p.subdivisions || []).join("\n"))}</textarea>
        ${fmtEx("УЗИ\nМаммологи\nОнкодерматологи")}</label>
      <label class="fld"><span>Слова-определители: врач автоматически попадает в этот профиль, если его должность содержит одно из слов (через запятую)</span>
        <textarea id="np_matchers" placeholder="через запятую" style="min-height:70px">${esc((p.matchers || []).join(", "))}</textarea>
        ${fmtEx("гинеколог, акушер")}</label>
    </div>
    <button class="btn primary" onclick="saveDeptBasics()">💾 Сохранить нормативы</button>
  </div></details>`;
  } else {
    html += `${pageBlockStart("settings.norm", "📐 Нормативы специализации", { defaultOpen: false })}
      <div class="notice blue" style="margin-top:10px">Нормативы настраиваются только на уровне специализации. Выберите специализацию в дереве клиники.</div>
    </div></details>`;
  }

  /* --- 2. Экспертность (Вектор 2): аппараты ИЛИ услуги --- */
  const exp = p.expertise;
  const cands = collectDeviceCandidates(dn);
  html += `${pageBlockStart("settings.expert", `⭐ Экспертность (Вектор 2) — «${esc(dn)}»`, { defaultOpen: false })}
    <p class="small muted" style="margin-top:8px">Что отслеживаем у врачей этого профиля: аппараты или услуги. Название блока задаёте сами — так он будет называться в профайле врача и отчётах.</p>
    <div class="toolbar">
      <label>Название блока: <input type="text" id="ex_title" value="${esc(exp.title || "")}" style="min-width:220px"></label>
      <label>Тип: <select id="ex_mode">
        <option value="devices" ${exp.mode === "devices" ? "selected" : ""}>аппараты</option>
        <option value="services" ${exp.mode === "services" ? "selected" : ""}>услуги</option>
        <option value="none" ${exp.mode === "none" ? "selected" : ""}>не отслеживаем (вектор без балла)</option>
      </select></label>
      <label>Группа-доля: <select id="ex_group" title="Доля какой категории выручки считается «долей экспертных услуг» (пусто — сумма привязанных позиций)">
        <option value="">— сумма привязанных —</option>
        ${Object.keys(p.groups).map(g => `<option value="${esc(g)}" ${exp.group === g ? "selected" : ""}>${esc(g)}</option>`).join("")}
      </select></label>
    </div>
    <p class="small muted">Отслеживаемые позиции — по одной в строке: <code>Название = синоним1, синоним2</code>. Звёздочка в начале строки — «вне парка» (не входит в широту). Синонимы ищутся в названиях процедур.</p>
    <textarea id="ex_items" placeholder="Название = синоним1, синоним2" style="min-height:150px">${esc((exp.items || []).map(d => (d.core === false ? "* " : "") + d.name + " = " + (d.syn || []).join(", ")).join("\n"))}</textarea>
    ${fmtEx("Ultra Femme = ultra femme, ультра фемм\nКольпоскопия = кольпоскоп\n* НИЛИ = нили          ← звёздочка: вне парка")}
    <div class="toolbar"><button class="btn primary" onclick="saveDeptExpertise()">💾 Сохранить экспертность</button></div>`;
  if (exp.mode !== "none" && cands.length) {
    window._devCands = cands;
    html += `<h3>Нераспознанные позиции экспертности (${cands.length})</h3>
      <p class="small muted">Похожи на «${esc(exp.title)}», но не привязаны. Выберите позицию — правило запомнится.</p>
      <div class="scroll-y"><table class="data"><tr><th>Процедура</th><th>Категория 1С</th><th class="num">Шт</th><th class="num">Сумма</th><th>Привязать к</th></tr>`;
    cands.slice(0, 150).forEach((u, i) => {
      html += `<tr><td class="small">${esc(u.n)}</td><td class="small muted">${esc(u.cat)}</td><td class="num">${fmtNum(u.q)}</td><td class="num">${fmtMoney(u.s)}</td>
        <td><select onchange="bindCandidate(${i}, this.value)"><option value="">— выберите —</option>${(exp.items || []).map(d => `<option>${esc(d.name)}</option>`).join("")}<option value="__none__">это не «${esc(exp.title)}»</option></select></td></tr>`;
    });
    html += "</table></div>";
  }
  html += `</div></details>`;

  html += devicePlanSettingsHtml(dn);

  /* --- 3. Фокусы междисциплинарного подхода (Вектор 3) --- */
  const crossFocus = p.crossFocus || { title: "Фокусы междисциплинарного подхода", items: [] };
  const crossFocusDepartments = Object.keys(departmentGroups());
  const crossFocusHomeRows = (crossFocus.items || []).map(item => {
    const selectedDepartment = interdisciplinaryHomeDepartment(item);
    return `<tr><td><b>${esc(item.name)}</b></td><td><select data-focus-name="${esc(item.name)}" onchange="setInterdisciplinaryHomeDepartment(this)">
      <option value="">— не задано (старая классификация) —</option>
      ${crossFocusDepartments.map(name => `<option value="${esc(name)}" ${selectedDepartment === name ? "selected" : ""}>${esc(name)}</option>`).join("")}
    </select></td></tr>`;
  }).join("");
  const sourceGroupPaths = collectInterdisciplinaryGroupPaths(departmentName, specializationName);
  window._interdisciplinaryGroupPaths = sourceGroupPaths;
  const configuredGroupDepartments = DB.settings.interdisciplinaryGroupDepartments || {};
  const sourceGroupDepartmentRows = sourceGroupPaths.slice(0, 250).map((group, index) => {
    const selectedDepartment = configuredGroupDepartments[group.key] || "";
    return `<tr><td class="small"><b>${esc(group.path.join(" → "))}</b><div class="muted">уровень ${group.path.length} · позиций ${fmtNum(group.positions)}</div></td><td><select data-group-path-index="${index}" onchange="setInterdisciplinaryGroupDepartment(this)">
      <option value="">— подразделение не задано —</option>
      ${crossFocusDepartments.map(name => `<option value="${esc(name)}" ${selectedDepartment === name ? "selected" : ""}>${esc(name)}</option>`).join("")}
    </select></td></tr>`;
  }).join("");
  const inheritsReferralRevenuePolicy = Boolean(specializationName && p.inheritReferralRevenuePolicy === true);
  const effectiveReferralRevenuePolicy = normalizeReferralRevenuePolicy(inheritsReferralRevenuePolicy
    ? departmentProfile(departmentName).referralRevenuePolicy
    : p.referralRevenuePolicy);
  const referralPolicyControlsDisabled = inheritsReferralRevenuePolicy || effectiveReferralRevenuePolicy.mode === "all";
  const excludedReferralDepartments = new Set(effectiveReferralRevenuePolicy.excludedServiceDepartments);
  html += `${pageBlockStart("settings.crossFocus", `🤝 Фокусы междисциплинарного подхода (Вектор 3) — «${esc(dn)}»`, { defaultOpen: false })}
    <p class="small muted" style="margin-top:8px">Настройте назначения, которые считаются фокусами этого профиля. Они ищутся непосредственно в названиях позиций отчёта «Назначения» и не зависят от категорий выручки.</p>
    <div class="toolbar"><label>Название блока: <input type="text" id="cf_title" value="${esc(crossFocus.title || "")}" style="min-width:280px"></label></div>
    <p class="small muted">Фокусы — по одному в строке: <code>Название = синоним1, синоним2</code>. Звёздочка в начале строки — отслеживать, но не учитывать в широте фокусов. Результат фокуса: для услуг выполнено + продано, для товаров — продано. Фокус считается использованным, когда результат больше нуля.</p>
    <textarea id="cf_items" placeholder="Название = синоним1, синоним2" style="min-height:150px">${esc((crossFocus.items || []).map(item => (item.core === false ? "* " : "") + item.name + " = " + (item.syn || []).join(", ")).join("\n"))}</textarea>
    ${fmtEx("УЗИ сердца = эхокардиография, эхо-кг\nХолтер = холтер, суточное мониторирование\n* Анализы = лабораторные исследования")}
    <h3 style="margin:14px 0 6px">Резервная привязка фокусов к подразделению</h3>
    <p class="small muted">Эта общая настройка применяется ко всем услугам, совпавшим с фокусом. Точную привязку конкретной услуги задайте ниже в «Номенклатуре» — она имеет приоритет. Подразделение используется общим правилом включения в выручку. В таблице выполнения обычные услуги объединены в «Услуги».</p>
    ${crossFocusHomeRows ? `<div class="scroll-y"><table class="data"><tr><th>Услуга / фокус</th><th>Домашнее подразделение</th></tr>${crossFocusHomeRows}</table></div>` : `<div class="notice blue">Сначала добавьте и сохраните фокусы — после этого для них можно выбрать домашнее подразделение.</div>`}
    <h3 style="margin:18px 0 6px">Привязка групп 1С к подразделениям</h3>
    <p class="small muted">Назначьте подразделение сразу целой группе отчёта «Назначения». Для вложенной номенклатуры применяется самая глубокая настроенная группа; точная привязка конкретной услуги ниже по-прежнему имеет приоритет.</p>
    ${sourceGroupDepartmentRows ? `<div class="scroll-y" style="max-height:360px"><table class="data"><tr><th>Группа 1С</th><th>Подразделение услуги</th></tr>${sourceGroupDepartmentRows}</table></div>${sourceGroupPaths.length > 250 ? '<p class="small muted">Показаны первые 250 групп.</p>' : ""}` : `<div class="notice blue">Группы появятся после импорта отчёта «Назначения» с иерархией 1С.</div>`}
    <h3 style="margin:18px 0 6px">Как добавить услугу и настроить расчёт</h3>
    <ol class="small"><li>На вкладке «Данные» импортируйте «Выработку» и «Назначения». Позиции автоматически появятся ниже в «Номенклатуре».</li>
    <li>В «Номенклатуре» найдите услугу и выберите «Учитывать» или «Исключить». Выбор сохраняется сразу и имеет приоритет над общим правилом для выбранного профиля во всех месяцах.</li>
    <li>«По общему правилу» возвращает расчёт по режиму и подразделению ниже. Для специализации проверьте наследование правила отделения.</li>
    <li>Настройка меняет учтённую выручку от перенаправлений, выручку и средний чек с перенаправлениями, долю перенаправлений и соответствующий балл В3. Собственная выручка, количества назначений, их конверсия и широта фокусов от этого выбора не меняются.</li>
    <li>В блоке выполнения сравните «Выполнено» и «Учтено в перенаправлениях»: исключённая позиция остаётся видимой с отметкой, но не входит в учтённую сумму.</li></ol>
    <h3 style="margin:18px 0 6px">Правила учёта выручки от перенаправлений</h3>
    <p class="small muted">Группировка всегда показывает все выполненные позиции. Эта настройка определяет только сумму, которая входит в итоговую выручку, долю перенаправлений, средний чек и балл Вектора 3.</p>
    ${specializationName ? `<label class="toolbar"><input type="checkbox" id="rrp_inherit" ${inheritsReferralRevenuePolicy ? "checked" : ""} onchange="refreshReferralRevenuePolicyControls()"> наследовать правило отделения «${esc(departmentName)}»</label>` : ""}
    <div class="toolbar"><label>Режим: <select id="rrp_mode" ${inheritsReferralRevenuePolicy ? "disabled" : ""} data-default-department="${esc(departmentName)}" onchange="prepareReferralRevenuePolicyMode(this.value)">
      <option value="all" ${effectiveReferralRevenuePolicy.mode === "all" ? "selected" : ""}>учитывать все выполненные направления</option>
      <option value="external" ${effectiveReferralRevenuePolicy.mode === "external" ? "selected" : ""}>учитывать по подразделениям</option>
      <option value="custom" ${effectiveReferralRevenuePolicy.mode === "custom" ? "selected" : ""}>настроить вручную</option>
    </select></label></div>
    <fieldset id="rrp_controls" class="referral-policy-controls" ${referralPolicyControlsDisabled ? "disabled" : ""}>
      <div class="grid cols-2">
        <div><h4 style="margin:0 0 6px">Отдельные категории</h4>
          ${REFERRAL_REVENUE_FIXED_TYPES.map(type => `<label class="check-row"><input type="checkbox" data-rrp-type="${esc(type)}" ${effectiveReferralRevenuePolicy.includeTypes[type] ? "checked" : ""}> учитывать «${esc(type)}»</label>`).join("")}
          <label class="check-row"><input type="checkbox" id="rrp_include_services" ${effectiveReferralRevenuePolicy.includeExternalServices ? "checked" : ""}> учитывать услуги разрешённых подразделений</label>
          <label class="check-row"><input type="checkbox" id="rrp_include_unassigned" ${effectiveReferralRevenuePolicy.includeUnassignedServices ? "checked" : ""}> учитывать услуги без определённого подразделения</label>
        </div>
        <div><h4 style="margin:0 0 6px">Не учитывать услуги подразделений</h4>
          <div class="viewer-choice-list">${crossFocusDepartments.map(name => `<label><input type="checkbox" data-rrp-excluded-department value="${esc(name)}" ${excludedReferralDepartments.has(name) ? "checked" : ""}> ${esc(name)}</label>`).join("")}</div>
        </div>
      </div>
    </fieldset>
    <div class="toolbar"><button class="btn primary" type="button" onclick="saveReferralRevenuePolicy()">💾 Сохранить правило учёта выручки</button></div>
    <p class="small muted">В балл Вектора 3 входят широта реализованных фокусов и доля учтённой выручки от перенаправлений. Цель по доле выручки задаётся ниже в блоке «Баллы и веса».</p>
    <div class="toolbar"><button class="btn primary" onclick="saveCrossFocusSettings()">💾 Сохранить фокусы Вектора 3</button></div>
  </div></details>`;

  /* --- 4. Номенклатура отделения: мама распихивает сама --- */
  const nomAll = collectDeptItems(dn, p);
  const nf = (UI.nomFilter || "").toLowerCase();
  const showUnmappedOnly = !!UI.nomUnmappedOnly;
  let nomItems = nomAll;
  if (showUnmappedOnly) nomItems = nomItems.filter(e => e.cls.unmapped || e.cls.devCandidate);
  if (nf) nomItems = nomItems.filter(e => e.n.toLowerCase().includes(nf) || (e.cat || "").toLowerCase().includes(nf));
  window._nomItems = nomItems;
  const unmappedCnt = nomAll.filter(e => e.cls.unmapped).length;
  const groupSelOptions = sel => {
    let o = `<option value="">— авто (по правилам) —</option>`;
    for (const g of Object.keys(p.groups)) {
      const subs = p.groups[g];
      if (!subs.length) o += `<option value="${esc(g)}||" ${sel === g + "||" ? "selected" : ""}>${esc(g)}</option>`;
      else {
        o += `<option value="${esc(g)}||" ${sel === g + "||" ? "selected" : ""}>${esc(g)}</option>`;
        for (const sub of subs) o += `<option value="${esc(g)}||${esc(sub)}" ${sel === g + "||" + sub ? "selected" : ""}>&nbsp;&nbsp;${esc(g)} → ${esc(sub)}</option>`;
      }
    }
    return o;
  };
  html += `${pageBlockStart("settings.nom", `🧩 Номенклатура — «${esc(dn)}»`, { defaultOpen: false, meta: `${nomAll.length} позиций, неразобрано: ${unmappedCnt}` })}
    <p class="small muted" style="margin-top:8px">Скрипт разложил всё автоматически — здесь можно поправить руками: вид позиции, категорию, домашнее подразделение услуги и привязку к «${esc(exp.title)}». Подразделение используется общим правилом учёта выручки; обычные услуги показаны вместе. Товары, приёмы и анализы всегда остаются самостоятельными категориями. Точная привязка номенклатуры имеет приоритет над привязкой фокуса и применяется ко всем месяцам.</p>
    <div class="toolbar">
      <input type="text" id="nomFilter" placeholder="поиск по названию…" value="${esc(UI.nomFilter || "")}">
      <label class="small"><input type="checkbox" id="nomUnm" ${showUnmappedOnly ? "checked" : ""} onchange="UI.nomUnmappedOnly=this.checked;renderSettings()"> только неразобранные</label>
    </div>
    <div class="scroll-y" id="nomScroll" style="max-height:520px;overflow:auto"><table class="data"><tr><th>Позиция</th><th class="num">Шт / Сумма</th><th>Вид</th><th>Категория</th><th>Учёт в выручке от перенаправлений</th><th title="Подразделение, которому принадлежит услуга">Подразделение услуги</th><th title="Привязка к отслеживаемой позиции экспертности">${esc(exp.title)}</th><th></th></tr>`;
  nomItems.slice(0, 300).forEach((u, i) => {
    const ov = u.override || {};
    const autoKind = u.goods ? "товар" : "услуга";
    const kindSel = ov.type || "";
    const catSel = ov.group ? ov.group + "||" + (ov.sub || "") : "";
    const exSel = "expertItem" in ov ? (ov.expertItem || "__none__") : "";
    const homeDepartment = interdisciplinaryHomeDepartment(u.n);
    const fixedReferralType = refTypeOf(u.cls);
    const hasFixedReferralType = ["Товары", "Приемы", "Анализы"].includes(fixedReferralType);
    html += `<tr>
      <td class="small">${esc(u.n.length > 60 ? u.n.slice(0, 60) + "…" : u.n)}${Object.keys(ov).length ? ' <span title="есть ручные правки">✋</span>' : ""}<br><span class="muted">${esc(u.cat || "")}</span></td>
      <td class="num small">${fmtNum(u.q)} / ${fmtMoney(u.s)}</td>
      <td><select onchange="nomSetType(${i}, this.value)">
        <option value="" ${!kindSel ? "selected" : ""}>авто: ${autoKind}</option>
        <option value="услуга" ${kindSel === "услуга" ? "selected" : ""}>услуга</option>
        <option value="товар" ${kindSel === "товар" ? "selected" : ""}>товар</option>
        <option value="__custom__">другое…</option>
        ${kindSel && !["услуга", "товар"].includes(kindSel) ? `<option value="${esc(kindSel)}" selected>${esc(kindSel)}</option>` : ""}
      </select></td>
      <td><select onchange="nomSetCat(${i}, this.value)">${groupSelOptions(catSel)}</select>
        <div class="small muted">сейчас: ${esc(u.cls.group)}${u.cls.sub ? " → " + esc(u.cls.sub) : ""}${u.cls.unmapped ? ' <span class="badge bad">неразобрано</span>' : ""}</div></td>
      <td><select aria-label="Учёт выручки: ${esc(u.n)}" onchange="nomSetReferralIncluded(${i}, this.value)">
        <option value="" ${typeof ov.referralIncluded !== "boolean" ? "selected" : ""}>По общему правилу</option>
        <option value="yes" ${ov.referralIncluded === true ? "selected" : ""}>Учитывать</option>
        <option value="no" ${ov.referralIncluded === false ? "selected" : ""}>Исключить</option>
      </select></td><td>${hasFixedReferralType ? `<span class="small muted">${esc(fixedReferralType)} — отдельная категория</span>` : `<select data-service-name="${esc(u.n)}" onchange="setInterdisciplinaryHomeDepartment(this)">
        <option value="">— не задано —</option>
        ${crossFocusDepartments.map(name => `<option value="${esc(name)}" ${homeDepartment === name ? "selected" : ""}>${esc(name)}</option>`).join("")}
      </select>`}</td>
      <td><select onchange="nomSetExpert(${i}, this.value)">
        <option value="" ${!exSel ? "selected" : ""}>авто${u.cls.expertItem ? ": " + esc(u.cls.expertItem) : ": —"}</option>
        ${(exp.items || []).map(d => `<option value="${esc(d.name)}" ${exSel === d.name ? "selected" : ""}>${esc(d.name)}</option>`).join("")}
        <option value="__none__" ${exSel === "__none__" ? "selected" : ""}>не привязывать</option>
      </select></td>
      <td>${Object.keys(ov).length ? `<button class="btn mini" onclick="nomReset(${i})" title="убрать ручные правки">↺</button>` : ""}</td></tr>`;
  });
  if (nomItems.length > 300) html += `<tr><td colspan="8" class="small muted">Показаны первые 300 — уточните поиск.</td></tr>`;
  html += `</table></div>
    ${pageBlockStart("settings.rules", `Расширенное: правила по подстрокам (${(p.rules || []).length})`, { defaultOpen: false, nested: true })}
      <p class="small muted">Формат строки: <code>подстрока = Группа / Подгруппа / вид</code>. Подгруппу и вид (<i>услуга</i> или <i>товар</i>) можно не писать. Правила проверяются по порядку; ручные правки номенклатуры выше сильнее правил.</p>
      <textarea id="rulesTa" placeholder="подстрока = Группа / Подгруппа / вид" style="min-height:180px">${esc((p.rules || []).map(rl => rl[0] + " = " + rl[1] + (rl[2] ? " / " + rl[2] : "") + (rl[3] ? " / " + rl[3] : "")).join("\n"))}</textarea>
      ${fmtEx("узи = Узи\nкольпоскоп = Гинекологические процедуры / Кольпоскопия\nбад = Товары / БАДы / товар")}
      <label class="fld" style="margin-top:8px"><span>Группы и подгруппы категорий — по одной группе в строке: <code>Группа: подгруппа1, подгруппа2</code> (подгруппы можно не писать)</span>
      <textarea id="groupsTa" placeholder="Группа: подгруппа1, подгруппа2" style="min-height:110px">${esc(Object.entries(p.groups).map(([g, subs]) => g + (subs.length ? ": " + subs.join(", ") : "")).join("\n"))}</textarea></label>
      ${fmtEx("Приемы\nАппараты: Дека, Ultra Femme\nГинекологические процедуры: Кольпоскопия, Пайпель, Прочие\nТовары: Аптека, Косметика, БАДы")}
      <button class="btn" onclick="saveDeptTaxonomy()">Сохранить правила и группы</button></div></details>
  </div></details>`;

  /* --- 4. Веса специализации и цели трёх уровней --- */
  const sc = p.scoring;
  const inheritsDepartmentGoals = Boolean(specializationName && p.inheritGoals === true);
  const goalProfile = inheritsDepartmentGoals ? departmentProfile(departmentName) : p;
  const goalBenchmarks = goalProfile.scoring.benchmarks;
  const bmDefs = scoringBenchmarkDefs(specializationName ? p : goalProfile);
  const goalInputs = bmDefs.map(([k, n]) => `<tr><td>${n}</td><td class="num"><input type="number" id="sc_bm_${k}" value="${goalBenchmarks[k] != null && goalBenchmarks[k] !== "" ? goalBenchmarks[k] : ""}" step="any" style="width:110px" placeholder="—" ${inheritsDepartmentGoals ? "disabled" : ""}></td></tr>`).join("");
  html += `${pageBlockStart("settings.score", `🎯 ${specializationName ? `Векторы, веса и цели специализации «${esc(specializationName)}»` : `Цели отделения «${esc(departmentName)}»`}`, { defaultOpen: false })}
    <p class="small muted" style="margin-top:8px"><b>Пустая цель = метрика не оценивается.</b> Цели врача имеют приоритет над целями специализации, а цели специализации — над целями отделения.</p>
    ${specializationName ? `<div class="grid cols-2">
      <div><h3>Векторы и веса специализации</h3>
        <table class="data wtable"><tr><th>Учитывать</th><th>Вектор</th><th class="num">Вес</th></tr>
        ${["v1", "v2", "v3", "v4", "v5", "v6"].map(vk => `
          <tr><td><input type="checkbox" id="sc_en_${vk}" ${sc.enabled[vk] ? "checked" : ""}></td>
          <td>В${vk[1]}. ${VECTOR_META[vk].name}</td>
          <td class="num"><input type="number" id="sc_w_${vk}" value="${sc.weights[vk]}" min="0" max="100" style="width:70px"> %</td></tr>`).join("")}
        </table></div>
      <div><h3>Цели специализации</h3>
        ${inheritsDepartmentGoals
          ? `<div class="notice blue">Сейчас используются цели отделения «${esc(departmentName)}».</div>`
          : `<div class="notice">Для этой специализации заданы отдельные цели.</div>`}
        <table class="data" style="width:100%"><tr><th>Метрика</th><th class="num">Цель</th></tr>${goalInputs}</table>
        <div class="toolbar">${inheritsDepartmentGoals
          ? `<button class="btn" onclick="enableSpecializationGoals()">Задать отдельные цели</button>`
          : `<button class="btn" onclick="resetSpecializationGoals()">↺ Использовать цели отделения</button>`}</div>
      </div>
    </div>` : `<h3>Цели отделения</h3><table class="data" style="width:100%"><tr><th>Метрика</th><th class="num">Цель</th></tr>${goalInputs}</table>`}
    <div class="toolbar"><button class="btn primary" onclick="saveDeptScoring()">💾 ${specializationName ? "Сохранить веса и цели специализации" : "Сохранить цели отделения"}</button></div>
  </div></details>`;

  /* --- 5. Персональные цели врача --- */
  const ids = allDoctorIds;
  if (UI.setDoctor) {
    const doctorId = UI.setDoctor;
    const doctor = DB.doctors[doctorId];
    const hasOwn = Boolean(doctor.metricSettings && typeof doctor.metricSettings === "object");
    const doctorProfile = profileForDoctor(doctorId);
    const doctorSc = doctorProfile.scoring;
    const doctorBmDefs = scoringBenchmarkDefs(doctorProfile);
    const disabled = hasOwn ? "" : "disabled";
    const effectiveSpecializationName = resolvedSpecializationName(doctorId);
    const structureName = doctorStructureLabel(doctorId);
    html += `${pageBlockStart("settings.doctor", "👤 Индивидуальные цели врача", { id: "doctorMetricSettingsCard" })}
      <div class="toolbar" style="margin-top:10px">
        <label>Врач: <select id="setDoctorSel" onchange="UI.setDoctor=this.value;renderSettings()">${ids.map(id => `<option value="${esc(id)}" ${id === doctorId ? "selected" : ""}>${esc(doctorName(id))}</option>`).join("")}</select></label>
        <span class="badge ${hasOwn ? "ok" : ""}">${hasOwn ? "индивидуальные цели" : "наследует цели"}</span>
        <span class="small muted">Структура: ${esc(structureName)}</span><span class="spacer"></span>
        ${hasOwn
          ? `<button class="btn danger" onclick="resetDoctorMetricSettings()">↺ Сбросить цели к специализации</button>`
          : `<button class="btn primary" onclick="enableDoctorMetricSettings()">Включить индивидуальные цели</button>`}
      </div>
      <p class="small muted">${effectiveSpecializationName
        ? `Нормативы и веса врач всегда получает от специализации «${esc(effectiveSpecializationName)}». Здесь можно изменить только его цели.`
        : `<span class="badge warn">специализация не назначена</span> Назначьте специализацию врачу; до этого используется резервный профиль отделения. Здесь можно изменить только цели.`}</p>
      <h3>Цели врача</h3><table class="data" style="width:100%"><tr><th>Метрика</th><th class="num">Цель</th></tr>
          ${doctorBmDefs.map(([k, n]) => `<tr><td>${n}</td><td class="num"><input type="number" id="dm_bm_${k}" value="${doctorSc.benchmarks[k] != null && doctorSc.benchmarks[k] !== "" ? doctorSc.benchmarks[k] : ""}" step="any" style="width:110px" placeholder="—" ${disabled}></td></tr>`).join("")}
      </table>
      <div class="toolbar"><button class="btn primary" onclick="saveDoctorMetricSettings()" ${disabled}>💾 Сохранить цели врача</button></div>
    </div></details>`;
  } else {
    html += `${pageBlockStart("settings.doctor", "👤 Персональные цели врача")}<p class="muted">В базе пока нет врачей. Они появятся после загрузки отчётов.</p></div></details>`;
  }

  /* --- Сотрудники --- */
  const filter = UI.staffFilter.toLowerCase();
  const visible = ids.filter(id => !filter || doctorName(id).toLowerCase().includes(filter));
  html += `${pageBlockStart("settings.staff", `👥 Сотрудники (${ids.length})`)}
    <p class="small muted"><b>Отделение</b> объединяет специализации. <b>Специализация</b> задаёт нормативы и веса врачей. Для врача при необходимости настраиваются только индивидуальные цели. «Авто» определяется по должности и словам-определителям.</p>
    <div class="toolbar">
      <input type="text" id="staffFilter" placeholder="поиск по фамилии…" value="${esc(UI.staffFilter)}">
      <input type="text" id="newDoctorName" placeholder="ФИО нового врача…" style="min-width:210px">
      <button class="btn" onclick="addDoctorV4()">+ Добавить врача</button>
      <button class="btn" onclick="mergeSelected()">🔗 Склеить выбранных</button>
    </div>
    <div class="scroll-y"><table class="data"><tr><th></th><th>Сотрудник</th><th>Должность</th><th>Отделение</th><th>Специализация</th><th>Группа</th><th>Цели</th><th>Другие написания</th></tr>`;
  for (const id of visible) {
    const d = DB.doctors[id];
    const effectiveDepartment = resolvedDepartmentName(id);
    const effectiveSpecialization = resolvedSpecializationName(id);
    const doctorSpecializations = departmentGroups()[effectiveDepartment] || [];
    const needsSpecializations = departmentUsesSpecializations(effectiveDepartment);
    const subs = (profileForDoctor(id).subdivisions || []);
    html += `<tr><td><input type="checkbox" class="mergeChk" value="${id}"></td>
      <td><b>${esc(d.name)}</b>${d.dismissed === true ? ' <span class="badge warn">Уволен</span>' : ""}</td>
      <td><input type="text" value="${esc(d.spec || "")}" placeholder="напр. гинеколог" onchange="setSpec('${id}', this.value)" style="width:170px"></td>
      <td><select onchange="setDoctorDepartment('${id}', this.value)">
        <option value="" ${!d.department ? "selected" : ""}>авто: ${esc(effectiveDepartment)}</option>
        ${departmentNames.map(n => `<option value="${esc(n)}" ${d.department === n ? "selected" : ""}>${esc(n)}</option>`).join("")}
      </select></td>
      <td>${needsSpecializations ? `<select onchange="setDoctorSpecialization('${id}', this.value)">
        <option value="" ${!d.specialization ? "selected" : ""}>авто: ${esc(effectiveSpecialization || "не определена")}</option>
        ${doctorSpecializations.map(n => `<option value="${esc(n)}" ${d.specialization === n ? "selected" : ""}>${esc(n)}</option>`).join("")}
      </select>` : '<span class="small muted">не нужны</span>'}</td>
      <td>${subs.length ? `<select onchange="setSubdept('${id}', this.value)"><option value="">—</option>${subs.map(sd => `<option value="${esc(sd)}" ${d.subdept === sd ? "selected" : ""}>${esc(sd)}</option>`).join("")}</select>` : '<span class="small muted">—</span>'}</td>
      <td><button class="btn mini" onclick="openDoctorGoalSettings('${id}')">Настроить</button></td>
      <td class="small muted">${d.aliases.length ? esc(d.aliases.join("; ")) : "—"}</td></tr>`;
  }
  html += `</table></div></div></details>`;

  const nomScrollTop = document.getElementById("nomScroll") ? document.getElementById("nomScroll").scrollTop : 0;
  settingsBody.innerHTML = html;
  restorePageBlocks(document.getElementById("page-settings"));
  const nomScrollEl = document.getElementById("nomScroll");
  if (nomScrollEl && nomScrollTop) nomScrollEl.scrollTop = nomScrollTop; // не прыгать вверх при правках
  const sf = document.getElementById("staffFilter");
  sf.addEventListener("input", () => {
    UI.staffFilter = sf.value;
    clearTimeout(settingsFilterTimer);
    settingsFilterTimer = setTimeout(() => {
      renderSettings();
      const el = document.getElementById("staffFilter");
      if (el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    }, 180);
  });
  const nfEl = document.getElementById("nomFilter");
  nfEl.addEventListener("input", () => {
    UI.nomFilter = nfEl.value;
    clearTimeout(settingsFilterTimer);
    settingsFilterTimer = setTimeout(() => {
      renderSettings();
      const el = document.getElementById("nomFilter");
      if (el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    }, 180);
  });
}


/* --- отделения и специализации --- */
function addDepartmentV4() {
  const el = document.getElementById("newDepartmentName");
  const name = el ? el.value.trim() : "";
  if (!name) { toast("Введите название отделения", true); return; }
  if (departmentGroups()[name] || DB.settings.depts[name]) { toast("Такое название уже используется", true); return; }
  DB.settings.departments[name] = [];
  DB.settings.departmentProfiles[name] = JSON.parse(JSON.stringify(deptProfile("По умолчанию")));
  DB.settings.departmentUsesSpecializations[name] = false;
  UI.setDepartment = name;
  UI.setSpecialization = "";
  saveLocal({ settings: true });
  toast(`Отделение «${name}» создано — настройте его нормативы ниже`);
  renderSettings();
}

function removeDepartmentV4() {
  const name = curSetDepartment();
  const specs = (departmentGroups()[name] || []).slice();
  const detail = specs.length ? ` Вместе с ним будут удалены специализации: ${specs.join(", ")}.` : "";
  if (!confirm(`Удалить отделение «${name}»?${detail} Врачи вернутся к автоматическому распределению.`)) return;
  delete DB.settings.departments[name];
  delete DB.settings.departmentProfiles[name];
  delete DB.settings.departmentUsesSpecializations[name];
  for (const spec of specs) delete DB.settings.depts[spec];
  for (const doctor of Object.values(DB.doctors)) {
    if (doctor.department === name) doctor.department = null;
    if (specs.includes(doctor.specialization)) doctor.specialization = null;
    if (specs.includes(doctor.dept) || doctor.dept === name) doctor.dept = null;
  }
  UI.setDepartment = null;
  UI.setSpecialization = "";
  normalizeProfiles();
  saveLocal({ settings: true, doctors: true });
  toast(`Отделение «${name}» удалено`);
  renderSettings();
}

function toggleDepartmentSpecializations() {
  const name = curSetDepartment();
  const enabled = !departmentUsesSpecializations(name);
  DB.settings.departmentUsesSpecializations[name] = enabled;
  if (!enabled) UI.setSpecialization = "";
  saveLocal({ settings: true });
  toast(enabled ? "Специализации включены — добавьте или выберите их ниже" : "Специализации выключены — врачи используют настройки отделения");
  renderAll();
}

function addSpecializationV4() {
  const el = document.getElementById("newSpecializationName");
  const name = el ? el.value.trim() : "";
  const departmentName = curSetDepartment();
  if (!name) { toast("Введите название специализации", true); return; }
  if (DB.settings.depts[name] || (departmentGroups()[name] && name !== departmentName)) { toast("Такое название уже используется", true); return; }
  DB.settings.depts[name] = JSON.parse(JSON.stringify(departmentProfile(departmentName)));
  DB.settings.depts[name].inheritGoals = true;
  DB.settings.depts[name].inheritReferralRevenuePolicy = true;
  if (!Array.isArray(DB.settings.departments[departmentName])) DB.settings.departments[departmentName] = [];
  DB.settings.departments[departmentName].push(name);
  DB.settings.departmentUsesSpecializations[departmentName] = true;
  UI.setSpecialization = name;
  saveLocal({ settings: true });
  toast(`Специализация «${name}» создана внутри отделения «${departmentName}»`);
  renderSettings();
}

function moveSpecializationV4() {
  const el = document.getElementById("moveSpecializationSel");
  const name = el ? el.value : "";
  const departmentName = curSetDepartment();
  if (!name || !DB.settings.depts[name]) return;
  const oldDepartment = departmentForSpecialization(name);
  if (oldDepartment && oldDepartment !== departmentName) {
    DB.settings.departments[oldDepartment] = (DB.settings.departments[oldDepartment] || []).filter(spec => spec !== name);
  }
  if (!Array.isArray(DB.settings.departments[departmentName])) DB.settings.departments[departmentName] = [];
  if (!DB.settings.departments[departmentName].includes(name)) DB.settings.departments[departmentName].push(name);
  DB.settings.departmentUsesSpecializations[departmentName] = true;
  for (const doctor of Object.values(DB.doctors)) {
    if (doctor.specialization === name || doctor.dept === name) doctor.department = departmentName;
  }
  UI.setSpecialization = name;
  saveLocal({ settings: true, doctors: true });
  toast(`Специализация «${name}» перенесена в отделение «${departmentName}» без потери настроек`);
  renderSettings();
}

function removeSpecializationV4() {
  const departmentName = curSetDepartment();
  const name = curSetSpecialization();
  if (!name) return;
  if (!confirm(`Удалить специализацию «${name}»? Её врачи будут использовать базовые настройки отделения «${departmentName}».`)) return;
  DB.settings.departments[departmentName] = (DB.settings.departments[departmentName] || []).filter(spec => spec !== name);
  delete DB.settings.depts[name];
  for (const doctor of Object.values(DB.doctors)) {
    if (doctor.specialization === name) doctor.specialization = null;
    if (doctor.dept === name) doctor.dept = null;
  }
  UI.setSpecialization = "";
  saveLocal({ settings: true, doctors: true });
  toast(`Специализация «${name}» удалена`);
  renderSettings();
}
function saveDeptBasics() {
  if (!curSetSpecialization()) {
    toast("Нормативы настраиваются на уровне специализации", true);
    return;
  }
  const p = curSetProfile();
  let partition = null;
  if (document.getElementById("cb_loyalVisits")) {
    partition = {};
    for (const [key, min, max] of [["loyalVisits", 2, 50], ["activeM", 1, 36], ["lostM", 1, 36]]) {
      const value = Number(document.getElementById("cb_" + key)?.value);
      if (!Number.isInteger(value) || value < min || value > max) {
        toast(`Четыре группы: задайте целые числа. Визиты — 2–50, сроки — 1–36 месяцев.`, true);
        return;
      }
      partition[key] = value;
    }
    partition.lostAnyVisits = document.getElementById("cb_lostAnyVisits").checked;
    if (partition.lostAnyVisits && partition.lostM < partition.activeM) {
      toast("Срок потери для всех пациентов должен быть не меньше срока активности", true);
      return;
    }
  }
  const values = {};
  for (const k of ["courseX", "courseM", "corePct", "pervichkaM"]) {
    const el = document.getElementById("np_" + k);
    if (el) {
      const v = parseInt(el.value);
      if (!isNaN(v)) values[k] = v;
    }
  }
  Object.assign(p, values);
  if (partition) p.clientBasePartition = partition;
  // Старые нормативы KPI и публикаций сохраняются в профиле без изменения.
  p.subdivisions = document.getElementById("np_subdivisions").value.split("\n").map(x => x.trim()).filter(Boolean);
  p.matchers = document.getElementById("np_matchers").value.split(",").map(x => x.trim()).filter(Boolean);
  saveLocal({ settings: true });
  toast(`Нормативы ${curSetProfileKind()} сохранены`);
  renderAll();
}
function saveDeptExpertise() {
  const p = curSetProfile();
  const items = [];
  for (const line of document.getElementById("ex_items").value.split("\n").map(x => x.trim()).filter(Boolean)) {
    const core = !line.startsWith("*");
    const clean = line.replace(/^\*\s*/, "");
    const [name, synStr] = clean.split("=").map(x => x.trim());
    if (!name) continue;
    const syn = (synStr || name).split(",").map(x => x.trim().toLowerCase()).filter(Boolean);
    items.push({ name, syn: syn.length ? syn : [name.toLowerCase()], core });
  }
  p.expertise = Object.assign({}, p.expertise, {
    title: document.getElementById("ex_title").value.trim() || "Экспертность",
    mode: document.getElementById("ex_mode").value,
    group: document.getElementById("ex_group").value,
    items,
  });
  saveLocal({ settings: true });
  toast("Экспертность сохранена: " + items.length + " позиций");
  renderAll();
}
function saveCrossFocusSettings() {
  const p = curSetProfile();
  const items = [];
  for (const line of document.getElementById("cf_items").value.split("\n").map(value => value.trim()).filter(Boolean)) {
    const core = !line.startsWith("*");
    const clean = line.replace(/^\*\s*/, "");
    const [name, synonymString] = clean.split("=").map(value => value.trim());
    if (!name) continue;
    const synonyms = (synonymString || name).split(",").map(value => value.trim().toLowerCase()).filter(Boolean);
    items.push({ name, syn: synonyms.length ? synonyms : [name.toLowerCase()], core });
  }
  p.crossFocus = Object.assign({}, p.crossFocus, {
    title: document.getElementById("cf_title").value.trim() || "Фокусы междисциплинарного подхода",
    items,
  });
  clearMetricsCache();
  saveLocal({ settings: true });
  toast("Фокусы Вектора 3 сохранены: " + items.length + " позиций");
  renderAll();
}
function refreshReferralRevenuePolicyControls() {
  const inherit = document.getElementById("rrp_inherit");
  const mode = document.getElementById("rrp_mode");
  const controls = document.getElementById("rrp_controls");
  const inherited = Boolean(inherit && inherit.checked);
  if (mode) mode.disabled = inherited;
  if (controls) controls.disabled = inherited || !mode || mode.value === "all";
}
function prepareReferralRevenuePolicyMode(mode) {
  if (mode === "external") {
    document.querySelectorAll("[data-rrp-type]").forEach(input => { input.checked = true; });
    const services = document.getElementById("rrp_include_services");
    const unassigned = document.getElementById("rrp_include_unassigned");
    if (services) services.checked = true;
    if (unassigned) unassigned.checked = false;
    const excluded = [...document.querySelectorAll("[data-rrp-excluded-department]")];
    if (!excluded.some(input => input.checked)) {
      const modeSelect = document.getElementById("rrp_mode");
      const ownDepartment = modeSelect && modeSelect.dataset ? modeSelect.dataset.defaultDepartment : "";
      const ownInput = excluded.find(input => input.value === ownDepartment);
      if (ownInput) ownInput.checked = true;
    }
  }
  refreshReferralRevenuePolicyControls();
}
function saveReferralRevenuePolicy() {
  const profile = curSetProfile();
  const inherit = document.getElementById("rrp_inherit");
  if (curSetSpecialization()) profile.inheritReferralRevenuePolicy = Boolean(inherit && inherit.checked);
  if (!profile.inheritReferralRevenuePolicy) {
    const includeTypes = {};
    for (const input of document.querySelectorAll("[data-rrp-type]")) includeTypes[input.dataset.rrpType] = input.checked;
    profile.referralRevenuePolicy = normalizeReferralRevenuePolicy({
      mode: document.getElementById("rrp_mode").value,
      includeTypes,
      includeExternalServices: document.getElementById("rrp_include_services").checked,
      includeUnassignedServices: document.getElementById("rrp_include_unassigned").checked,
      excludedServiceDepartments: [...document.querySelectorAll("[data-rrp-excluded-department]:checked")].map(input => input.value),
    });
  }
  clearMetricsCache();
  saveLocal({ settings: true });
  toast(profile.inheritReferralRevenuePolicy ? "Правило отделения подключено" : "Правило учёта выручки сохранено");
  renderAll();
}
function setInterdisciplinaryHomeDepartment(select) {
  const serviceName = select && select.dataset
    ? (select.dataset.serviceName || select.dataset.focusName || "") : "";
  const key = interdisciplinaryServiceStorageKey(serviceName);
  if (!key) return;
  if (!DB.settings.interdisciplinaryHomeDepartments || typeof DB.settings.interdisciplinaryHomeDepartments !== "object") {
    DB.settings.interdisciplinaryHomeDepartments = {};
  }
  for (const candidate of interdisciplinaryServiceConfigKeys(serviceName)) delete DB.settings.interdisciplinaryHomeDepartments[candidate];
  const departmentName = String(select.value || "").trim();
  if (departmentName) DB.settings.interdisciplinaryHomeDepartments[key] = departmentName;
  clearMetricsCache();
  saveLocal({ settings: true });
  toast(departmentName
    ? `Домашнее подразделение «${serviceName}»: ${departmentName}`
    : `Домашнее подразделение «${serviceName}» сброшено`);
  renderAll();
}
function setInterdisciplinaryGroupDepartment(select) {
  const group = window._interdisciplinaryGroupPaths
    && window._interdisciplinaryGroupPaths[Number(select && select.dataset ? select.dataset.groupPathIndex : -1)];
  if (!group || !group.key) return;
  if (!DB.settings.interdisciplinaryGroupDepartments || typeof DB.settings.interdisciplinaryGroupDepartments !== "object") {
    DB.settings.interdisciplinaryGroupDepartments = {};
  }
  const departmentName = String(select.value || "").trim();
  if (departmentName) DB.settings.interdisciplinaryGroupDepartments[group.key] = departmentName;
  else delete DB.settings.interdisciplinaryGroupDepartments[group.key];
  clearMetricsCache();
  saveLocal({ settings: true });
  toast(departmentName
    ? `Группа «${group.path.join(" → ")}»: ${departmentName}`
    : `Привязка группы «${group.path.join(" → ")}» сброшена`);
  renderAll();
}
function bindCandidate(i, val) {
  if (!val || !window._devCands || !window._devCands[i]) return;
  const p = curSetProfile();
  const u = window._devCands[i];
  if (!p.overrides) p.overrides = {};
  if (val === "__none__") {
    p.overrides[u.n.toLowerCase()] = Object.assign({}, p.overrides[u.n.toLowerCase()], { expertItem: null });
    toast("Помечено как не-экспертное — уточните категорию в «Номенклатуре»");
  } else {
    if (!p.expertise.rules) p.expertise.rules = [];
    p.expertise.rules.push([u.n.toLowerCase(), val]);
    toast(`«${u.n.slice(0, 45)}…» → ${val}`);
  }
  saveLocal({ settings: true });
  renderSettings();
}
/* --- редактор номенклатуры --- */
function nomOv(i) {
  const p = curSetProfile();
  if (!p.overrides) p.overrides = {};
  const u = window._nomItems[i];
  const key = u.n.toLowerCase();
  if (!p.overrides[key]) p.overrides[key] = {};
  return { p, key, ov: p.overrides[key] };
}
function nomSetReferralIncluded(i, val) {
  const { p, key, ov } = nomOv(i);
  if (val === "yes" || val === "no") ov.referralIncluded = val === "yes";
  else delete ov.referralIncluded;
  if (!Object.keys(ov).length) delete p.overrides[key];
  clearMetricsCache();
  saveLocal({ settings: true });
  renderAll();
  toast("Правило учёта позиции сохранено для всех месяцев выбранного профиля");
}
function nomSetType(i, val) {
  if (val === "__custom__") {
    const t = prompt("Введите свой вид позиции (например «аренда», «сертификат»):");
    if (!t) { renderSettings(); return; }
    val = t.trim();
  }
  const { p, key, ov } = nomOv(i);
  if (val) ov.type = val; else delete ov.type;
  if (!Object.keys(ov).length) delete p.overrides[key];
  saveLocal({ settings: true });
  renderSettings();
}
function nomSetCat(i, val) {
  const { p, key, ov } = nomOv(i);
  if (val) {
    const [g, sub] = val.split("||");
    ov.group = g;
    ov.sub = sub || "";
  } else {
    delete ov.group;
    delete ov.sub;
  }
  if (!Object.keys(ov).length) delete p.overrides[key];
  saveLocal({ settings: true });
  renderSettings();
}
function nomSetExpert(i, val) {
  const { p, key, ov } = nomOv(i);
  if (val === "") delete ov.expertItem;
  else ov.expertItem = val === "__none__" ? null : val;
  if (!Object.keys(ov).length) delete p.overrides[key];
  saveLocal({ settings: true });
  renderSettings();
}
function nomReset(i) {
  const { p, key } = nomOv(i);
  delete p.overrides[key];
  saveLocal({ settings: true });
  toast("Ручные правки позиции убраны — снова действуют правила");
  renderSettings();
}
function saveDeptTaxonomy() {
  const p = curSetProfile();
  const rules = [];
  for (const line of document.getElementById("rulesTa").value.split("\n").map(x => x.trim()).filter(Boolean)) {
    const [sub, rest] = line.split("=").map(x => x.trim());
    if (!sub || !rest) continue;
    const parts = rest.split("/").map(x => x.trim());
    rules.push([sub, parts[0] || "Другие услуги", parts[1] || "", parts[2] || ""]);
  }
  p.rules = rules;
  const groups = {};
  for (const line of document.getElementById("groupsTa").value.split("\n").map(x => x.trim()).filter(Boolean)) {
    const [g, subsStr] = line.split(":").map(x => x.trim());
    if (!g) continue;
    groups[g] = subsStr ? subsStr.split(",").map(x => x.trim()).filter(Boolean) : [];
  }
  if (Object.keys(groups).length) p.groups = groups;
  saveLocal({ settings: true });
  toast(`Сохранено: правил — ${rules.length}, групп — ${Object.keys(p.groups).length}`);
  renderAll();
}
/* --- веса специализации и цели отделения/специализации --- */
function enableSpecializationGoals() {
  const specializationName = curSetSpecialization();
  if (!specializationName) return;
  const p = curSetProfile();
  const departmentGoals = departmentProfile(curSetDepartment()).scoring.benchmarks;
  p.scoring.benchmarks = Object.assign({}, departmentGoals);
  p.inheritGoals = false;
  saveLocal({ settings: true });
  toast(`Для специализации «${specializationName}» включены отдельные цели`);
  renderSettings();
}

function resetSpecializationGoals() {
  const specializationName = curSetSpecialization();
  if (!specializationName) return;
  const p = curSetProfile();
  if (!confirm(`Использовать для специализации «${specializationName}» цели отделения «${curSetDepartment()}»?`)) return;
  p.inheritGoals = true;
  saveLocal({ settings: true });
  toast(`Специализация «${specializationName}» снова наследует цели отделения`);
  renderAll();
}

function saveDeptScoring() {
  const p = curSetProfile();
  const specializationName = curSetSpecialization();
  if (!p.scoring) p.scoring = defaultScoring();
  if (specializationName) {
    for (const vk of ["v1", "v2", "v3", "v4", "v5", "v6"]) {
      const enabledEl = document.getElementById("sc_en_" + vk);
      const weightEl = document.getElementById("sc_w_" + vk);
      if (enabledEl) p.scoring.enabled[vk] = enabledEl.checked;
      if (weightEl) p.scoring.weights[vk] = parseFloat(weightEl.value) || 0;
    }
  }
  const canSaveGoals = !specializationName || p.inheritGoals !== true;
  for (const k of Object.keys(defaultBenchmarks())) {
    const el = document.getElementById("sc_bm_" + k);
    if (!el || !canSaveGoals) continue;
    const raw = el.value.trim();
    const value = raw === "" ? "" : parseFloat(raw);
    if (value !== "" && (!isFinite(value) || value <= 0)) {
      toast("Цели должны быть положительными числами или пустыми", true);
      return;
    }
    if (value !== "" && k === "rating" && value > 5) {
      toast("Цель рейтинга должна быть в диапазоне 0–5", true);
      return;
    }
    if (value !== "" && ["schedLoad", "pervichka", "ownRecords", "courseIdx", "akbShare", "riskShare", "churn", "hwShare", "crossShare", "nazConv", "nps"].includes(k) && value > 100) {
      toast("Процентные цели и записи на 100 визитов не могут быть больше 100", true);
      return;
    }
    p.scoring.benchmarks[k] = value;
  }
  saveLocal({ settings: true });
  toast(specializationName
    ? (p.inheritGoals === true ? `Веса специализации «${specializationName}» сохранены` : `Веса и цели специализации «${specializationName}» сохранены`)
    : `Цели отделения «${curSetDepartment()}» сохранены`);
  renderAll();
}
/* --- персональные цели врача --- */
function enableDoctorMetricSettings() {
  const id = UI.setDoctor;
  if (!id || !DB.doctors[id]) return;
  DB.doctors[id].metricSettings = doctorMetricSettingsFromProfile(profileForDoctor(id));
  saveLocal({ doctors: [id] });
  toast(`Индивидуальные цели включены для ${doctorName(id)}`);
  renderSettings();
}
function resetDoctorMetricSettings() {
  const id = UI.setDoctor;
  if (!id || !DB.doctors[id] || !DB.doctors[id].metricSettings) return;
  if (!confirm(`Сбросить индивидуальные цели врача «${doctorName(id)}» и снова использовать настройки его отделения/специализации?`)) return;
  delete DB.doctors[id].metricSettings;
  saveLocal({ doctors: [id] });
  toast(`${doctorName(id)} снова наследует цели специализации`);
  renderSettings();
}
function saveDoctorMetricSettings() {
  const id = UI.setDoctor;
  const doctor = id && DB.doctors[id];
  if (!doctor || !doctor.metricSettings) {
    toast("Сначала включите индивидуальные цели врача", true);
    return;
  }
  const settings = doctor.metricSettings;
  if (!settings.scoring) settings.scoring = doctorMetricSettingsFromProfile(profileForDoctor(id)).scoring;
  for (const key of Object.keys(defaultBenchmarks())) {
    const el = document.getElementById("dm_bm_" + key);
    if (!el) continue;
    const raw = el.value.trim();
    const value = raw === "" ? "" : parseFloat(raw);
    if (value !== "" && (!isFinite(value) || value <= 0)) {
      toast("Цели врача должны быть положительными числами или пустыми", true);
      return;
    }
    if (value !== "" && key === "rating" && value > 5) {
      toast("Цель рейтинга должна быть в диапазоне 0–5", true);
      return;
    }
    if (value !== "" && ["schedLoad", "pervichka", "ownRecords", "courseIdx", "akbShare", "riskShare", "churn", "hwShare", "crossShare", "nazConv", "nps"].includes(key) && value > 100) {
      toast("Процентные цели и записи на 100 визитов не могут быть больше 100", true);
      return;
    }
    settings.scoring.benchmarks[key] = value;
  }
  saveLocal({ doctors: [id] });
  toast(`Цели врача «${doctorName(id)}» сохранены`);
  renderAll();
}
/* --- сотрудники --- */
async function setDoctorDismissed(id, dismissed) {
  const doctor = DB.doctors[id];
  if (!doctor || (doctor.dismissed === true) === dismissed) return;
  const previous = doctor.dismissed;
  doctor.dismissed = dismissed;
  if (!await saveLocal({ doctors: [id] })) {
    if (previous === undefined) delete doctor.dismissed;
    else doctor.dismissed = previous;
    invalidateMetricsCache({ doctors: [id] });
    cancelSpecializationPreparation();
    if (["department", "dept", "doctor", "leadership"].includes(UI.tab)) switchTab(UI.tab);
  } else {
    toast(dismissed ? "Сотрудник перенесён в раздел «Уволенные»" : "Сотрудник возвращён в штат");
  }
  if (UI.tab === "settings") renderSettings();
}

function setDoctorDepartment(id, val) {
  if (!DB.doctors[id]) return;
  const doctor = DB.doctors[id];
  doctor.department = val || null;
  doctor.structureManual = Boolean(val);
  doctor.dept = null; // старое поле больше не должно переопределять новую иерархию
  if (!val || !(departmentGroups()[val] || []).includes(doctor.specialization)) doctor.specialization = null;
  saveLocal({ doctors: [id] });
  renderSettings();
}
function addDoctorV4() {
  const el = document.getElementById("newDoctorName");
  const name = el ? cleanupFioDisplay(el.value) : "";
  if (!normFio(name)) { toast("Введите фамилию или ФИО врача", true); return; }
  const duplicate = Object.entries(DB.doctors).find(([, doctor]) => [doctor.name, ...(doctor.aliases || [])].some(alias => fioScore(alias, name) >= 0.85));
  if (duplicate) { toast(`Врач уже есть в списке: ${doctorName(duplicate[0])}`, true); return; }
  const base = "manual_" + normFio(name).split(" ")[0];
  let id = base, suffix = 2;
  while (DB.doctors[id]) id = `${base}_${suffix++}`;
  DB.doctors[id] = { name, aliases: [], structureManual: false };
  UI.setDoctor = id;
  saveLocal({ doctors: [id] });
  toast(`Врач «${name}» добавлен — назначьте отделение и специализацию`);
  renderSettings();
}
function setDoctorSpecialization(id, val) {
  if (!DB.doctors[id]) return;
  const doctor = DB.doctors[id];
  const departmentName = resolvedDepartmentName(id);
  doctor.specialization = val && (departmentGroups()[departmentName] || []).includes(val) ? val : null;
  doctor.structureManual = Boolean(doctor.department || doctor.specialization);
  doctor.dept = null;
  saveLocal({ doctors: [id] });
  renderSettings();
}
function setSubdept(id, val) {
  if (!DB.doctors[id]) return;
  DB.doctors[id].subdept = val || null;
  saveLocal({ doctors: [id] });
}
function setSpec(id, val) {
  if (!DB.doctors[id]) return;
  DB.doctors[id].spec = val.trim() || null;
  saveLocal({ doctors: [id] });
  renderSettings(); // должность влияет на «авто»-отделение
}
async function mergeSelected() {
  const ids = [...document.querySelectorAll(".mergeChk:checked")].map(c => c.value);
  if (ids.length < 2) { toast("Отметьте галочками минимум две карточки одного человека", true); return; }
  const names = ids.map(id => doctorName(id)).join(" + ");
  if (!confirm("Склеить в одну карточку:\n" + names + "\n\nДанные будут объединены. Отменить можно только загрузкой сохранённой базы.")) return;
  if (DESKTOP_API) {
    try {
      await DESKTOP_API.createBackup();
    } catch (error) {
      toast("Объединение отменено: не удалось создать резервную копию — " + error.message, true);
      return;
    }
  }
  const target = mergeDoctors(ids);
  await saveLocal();
  toast("Склеено: " + doctorName(target));
  renderSettings();
}

/* ================= ОБЩЕЕ ================= */

function renderAll() {
  updateHeaderStatus();
  if (UI.tab === "data") renderData();
  if (UI.tab === "department") return renderDepartment();
  if (UI.tab === "dept") return renderDept();
  if (UI.tab === "doctor") return renderDoctor();
  if (UI.tab === "leadership") return renderLeadership();
  if (UI.tab === "settings") renderSettings();
}

async function initApp() {
  if (typeof ChartDataLabels !== "undefined") Chart.register(ChartDataLabels);
  Chart.defaults.set("plugins.datalabels", { display: false });
  if (DESKTOP_API) {
    await loadDesktopDatabase();
    await refreshViewerPublicationAccess();
    await syncConfiguredViewerDepartmentHeads();
    bindLeadershipControls();
    renderDesktopWorkspace();
  } else {
    loadLocal();
    restoreAutosave().then(() => { if (UI.tab === "data") renderData(); });
  }
  document.querySelectorAll("nav.tabs button").forEach(b => b.addEventListener("click", () => switchTab(b.dataset.tab)));
  const dz = document.getElementById("dropzone");
  const fi = document.getElementById("fileInput");
  const di = document.getElementById("dirInput");
  dz.addEventListener("click", e => {
    if (!fileImportInProgress && e.target.tagName !== "BUTTON") {
      if (DESKTOP_API) desktopPickInputFiles(); else fi.click();
    }
  });
  document.getElementById("btnPickFiles").addEventListener("click", () => DESKTOP_API ? desktopPickInputFiles() : fi.click());
  document.getElementById("btnCancelImport").addEventListener("click", cancelFileImport);
  document.getElementById("btnProcessImports").addEventListener("click", processPendingImports);
  document.getElementById("btnPrepareReports").addEventListener("click", async () => {
    if (await prepareAllReports() && ["doctor", "department", "dept"].includes(UI.tab)) await renderAll();
  });
  document.getElementById("btnCancelReportPreparation").addEventListener("click", stopReportPreparation);
  document.getElementById("btnClearPendingImports").addEventListener("click", () => {
    pendingImportFiles.clear();
    renderPendingImports();
  });
  document.getElementById("btnPickDir").addEventListener("click", async () => {
    if (!DESKTOP_API) { di.click(); return; }
    if (await desktopChooseFolder("input")) await desktopScanInput();
  });
  fi.addEventListener("change", () => { queueImportSelection(() => [...fi.files]); fi.value = ""; });
  di.addEventListener("change", () => { queueImportSelection(() => [...di.files]); di.value = ""; });
  ["dragover", "dragenter"].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.add("dragover"); }));
  ["dragleave", "drop"].forEach(ev => dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.remove("dragover"); }));
  dz.addEventListener("drop", e => {
    queueImportSelection(() => filesFromDataTransfer(e.dataTransfer));
  });
  document.getElementById("departmentMonth").addEventListener("change", e => { UI.departmentMonth = e.target.value; renderDepartment(); });
  document.getElementById("departmentFilter").addEventListener("change", e => { UI.departmentFilter = e.target.value; renderDepartment(); });
  document.getElementById("deptMonth").addEventListener("change", e => { UI.deptMonth = e.target.value; renderDept(); });
  document.getElementById("deptFilter").addEventListener("change", e => { UI.deptFilter = e.target.value; UI.subFilter = "all"; renderDept(); });
  document.getElementById("subFilter").addEventListener("change", e => { UI.subFilter = e.target.value; renderDept(); });
  document.getElementById("btnXlsx").addEventListener("click", exportDeptXlsx);
  document.getElementById("docMonth").addEventListener("change", e => { UI.docMonth = e.target.value; renderDoctor(); });
  document.getElementById("docSelect").addEventListener("change", e => { UI.docId = e.target.value; renderDoctor(); });
  document.getElementById("btnExportAllMobilePublications").addEventListener("click", exportAllMobilePublications);
  document.getElementById("btnCancelMobileExport").addEventListener("click", cancelMobileExport);
  document.getElementById("btnExportMobilePublication").addEventListener("click", exportMobilePublication);
  document.getElementById("repMonth").addEventListener("change", e => { UI.repMonth = e.target.value; });
  document.getElementById("btnExportAllPdf").addEventListener("click", openPdfExportDialog);
  document.getElementById("btnExportViewerPackage").addEventListener("click", openViewerExportDialog);
  document.getElementById("pdfExportDialogList").addEventListener("change", updatePdfExportDialogState);
  document.getElementById("pdfExportSelectAll").addEventListener("click", () => setAllPdfExportDialogChoices(true));
  document.getElementById("pdfExportClearAll").addEventListener("click", () => setAllPdfExportDialogChoices(false));
  document.getElementById("pdfExportDialogClose").addEventListener("click", closePdfExportDialog);
  document.getElementById("pdfExportDialogCancel").addEventListener("click", closePdfExportDialog);
  document.getElementById("pdfExportDialogStart").addEventListener("click", () => { startPdfExportFromDialog(); });
  document.getElementById("viewerExportDialogClose").addEventListener("click", closeViewerExportDialog);
  document.getElementById("viewerExportDialogCancel").addEventListener("click", closeViewerExportDialog);
  document.getElementById("viewerExportStart").addEventListener("click", () => exportViewerPackage("html"));
  document.getElementById("viewerExportZip").addEventListener("click", () => exportViewerPackage("zip"));
  document.getElementById("viewerExportDepartmentFilter").addEventListener("change", () => filterViewerExportDoctors(false));
  document.getElementById("viewerExportSpecializationFilter").addEventListener("change", () => filterViewerExportDoctors(false));
  document.getElementById("viewerExportSelectAll").addEventListener("click", selectFullViewerExport);
  document.getElementById("viewerExportFullHtml").addEventListener("click", exportFullViewerPackage);
  document.getElementById("viewerExportSelectFiltered").addEventListener("click", () => filterViewerExportDoctors(true));
  document.getElementById("viewerExportClearDoctors").addEventListener("click", () => {
    document.querySelectorAll('#viewerExportDoctors input[data-viewer-export-doctor]').forEach(input => { input.checked = false; });
    updateViewerExportStatus();
  });
  document.getElementById("viewerExportDoctors").addEventListener("change", updateViewerExportStatus);
  document.getElementById("viewerExportPeriods").addEventListener("change", updateViewerExportStatus);
  document.getElementById("viewerExportHeadScope").addEventListener("change", updateViewerExportStatus);
  document.getElementById("btnSaveSession").addEventListener("click", saveSessionState);
  document.getElementById("btnExport").addEventListener("click", exportDB);
  document.getElementById("btnImport").addEventListener("click", () => document.getElementById("importInput").click());
  document.getElementById("importInput").addEventListener("change", e => { if (e.target.files[0]) importDBFile(e.target.files[0]); e.target.value = ""; });
  document.getElementById("btnClear").addEventListener("click", clearDB);
  document.getElementById("btnAutosave").addEventListener("click", connectAutosave);
  if (DESKTOP_API) {
    document.getElementById("btnScanInput").addEventListener("click", desktopScanInput);
    document.getElementById("btnReprocessAppointments").addEventListener("click", desktopReprocessAppointments);
    document.getElementById("btnReprocessPrimaryReturn").addEventListener("click", desktopReprocessPrimaryReturn);
    document.getElementById("btnChooseWorkspace").addEventListener("click", desktopChooseWorkspace);
    document.querySelectorAll("[data-choose-folder]").forEach(button => button.addEventListener("click", () => desktopChooseFolder(button.dataset.chooseFolder)));
    document.querySelectorAll("[data-open-path]").forEach(button => button.addEventListener("click", () => DESKTOP_API.openPath(button.dataset.openPath).catch(error => toast(error.message, true))));
    document.getElementById("btnBackupNow").addEventListener("click", () => desktopBackupNow(false));
    document.getElementById("btnExportBackup").addEventListener("click", () => desktopBackupNow(true));
    document.getElementById("btnRestoreBackup").addEventListener("click", desktopRestoreBackup);
    document.getElementById("btnCheckUpdates").addEventListener("click", desktopCheckUpdates);
    document.getElementById("btnInstallUpdate").addEventListener("click", desktopInstallUpdateFile);
    DESKTOP_API.onUpdateStatus(status => {
      if (!DESKTOP_STATE) return;
      DESKTOP_STATE.update = status;
      renderUpdateStatus(status);
    });
  }
  switchTab("data");
}

document.addEventListener("toggle", event => {
  const details = event.target;
  if (!(details instanceof HTMLDetailsElement)) return;
  if (details.closest('[data-report-export="true"]')) return;
  if (details.dataset.pageBlock && details.isConnected) {
    UI.openPageBlocks[details.dataset.pageBlock] = details.open;
  }
  if (details.dataset.listKey) {
    if (details.classList.contains("doctor-semantic-section")) {
      rememberDoctorSectionToggle(details.dataset.listKey, details.open);
    } else {
      rememberListToggle(details.dataset.listKey, details.open);
    }
  }
}, true);

document.addEventListener("DOMContentLoaded", () => {
  initApp().catch(error => {
    console.error("application init failed", error);
    if (DESKTOP_API && DESKTOP_API.reportRendererError) {
      DESKTOP_API.reportRendererError({ message: error.message, stack: error.stack, source: "initApp" });
    }
    toast("Не удалось запустить приложение: " + error.message, true);
  });
});

window.addEventListener("error", event => {
  if (!DESKTOP_API || !DESKTOP_API.reportRendererError) return;
  DESKTOP_API.reportRendererError({
    message: event.message,
    stack: event.error && event.error.stack,
    source: `${event.filename || "renderer"}:${event.lineno || 0}`,
  });
});

window.addEventListener("unhandledrejection", event => {
  if (!DESKTOP_API || !DESKTOP_API.reportRendererError) return;
  const reason = event.reason;
  DESKTOP_API.reportRendererError({
    message: reason && reason.message ? reason.message : String(reason || "Необработанная ошибка Promise"),
    stack: reason && reason.stack,
    source: "unhandledrejection",
  });
});
