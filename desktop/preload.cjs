"use strict";

const { contextBridge, ipcRenderer } = require("electron");

const invoke = (channel, payload) => ipcRenderer.invoke(channel, payload);

async function loadDatabaseMonths(monthKeys) {
  if (!Array.isArray(monthKeys) || monthKeys.length > 24) throw new Error("Некорректный список месяцев");
  const keys = [...new Set(monthKeys.map(String))];
  const months = {};
  let dataRevision;
  for (const monthKey of keys.length ? keys : [null]) {
    const part = await invoke("database:load-months", { monthKey });
    if (dataRevision !== undefined && part.dataRevision !== dataRevision) {
      throw new Error("Рабочая база изменилась во время загрузки. Перезапустите приложение");
    }
    dataRevision = part.dataRevision;
    if (part.json != null) {
      try { months[monthKey] = JSON.parse(part.json); }
      catch (_) { months[monthKey] = {}; } // Same fallback as loadSnapshotSelection.
    }
  }
  return { months, dataRevision };
}

contextBridge.exposeInMainWorld("desktopAPI", Object.freeze({
  initialize: () => invoke("app:initialize"),
  loadDatabaseMonths,
  prepareReportYear: payload => invoke("reports:prepare-year", payload),
  readPreparedReport: payload => invoke("reports:read-view", payload),
  listComments: payload => invoke("comments:list", payload),
  saveComment: payload => invoke("comments:save", payload),
  getCommentHistory: id => invoke("comments:history", id),
  archiveComment: id => invoke("comments:archive", id),
  getViewerPublicationAccess: () => invoke("viewer-publication:access"),
  updateViewerDoctorAccess: payload => invoke("viewer-publication:update-doctor", payload),
  updateViewerDepartmentHead: payload => invoke("viewer-publication:update-department-head", payload),
  setViewerAdminPin: pin => invoke("viewer-publication:set-admin-pin", { pin }),
  exportViewerPackage: payload => invoke("viewer-publication:export", payload),
  exportViewerPins: payload => invoke("viewer-publication:export-pins", payload),
  exportViewerPinTransfer: payload => invoke("pins:export", payload),
  prepareViewerPinImport: payload => invoke("pins:preview", payload),
  applyViewerPinImport: payload => invoke("pins:apply", payload),
  discardViewerPinImport: token => invoke("pins:discard", token),
  restoreViewerPinBackup: () => invoke("pins:restore"),
  exportCloudPins: payload => invoke("pins:export-cloud", payload),
  exportMobilePublication: payload => invoke("mobile-publication:export", payload),
  exportMobilePublicationBundle: payload => invoke("mobile-publication:export-bundle", payload),
  getCloudConnection: () => invoke("cloud-publication:connection"),
  saveCloudConnection: payload => invoke("cloud-publication:save-connection", payload),
  exportCloudPublication: payload => invoke("cloud-publication:export", payload),
  chooseCloudExportFile: () => invoke("cloud-publication:choose-file"),
  discardCloudExportFile: token => invoke("cloud-publication:discard-file", token),
  cancelBackgroundOperation: operationId => invoke("background:cancel", operationId),
  onBackgroundProgress: callback => {
    if (typeof callback !== "function") return () => {};
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on("background:progress", listener);
    return () => ipcRenderer.removeListener("background:progress", listener);
  },
  saveDatabase: json => invoke("database:save", json),
  saveDatabaseMutation: payload => invoke("database:save-mutation", payload),
  saveImport: payload => invoke("database:save-import", payload),
  exportJson: json => invoke("database:export-json", json),
  importJson: json => invoke("database:import-json", json),

  chooseWorkspace: () => invoke("config:choose-workspace"),
  chooseFolder: kind => invoke("config:choose-folder", kind),
  openPath: kind => invoke("path:open", kind),

  pickInputFiles: () => invoke("files:pick-input"),
  scanInputFolder: () => invoke("files:scan-input"),
  listImportedSources: reportType => invoke("files:list-imported", reportType),
  readInputFile: filePath => invoke("files:read-input", filePath),
  hasImportedSource: sha256 => invoke("import:has-source", sha256),
  beginImport: payload => invoke("import:begin", payload),
  recordImport: payload => invoke("import:record", payload),
  finishImport: payload => invoke("import:finish", payload),

  beginExport: payload => invoke("export:begin", payload),
  renderPdf: payload => invoke("export:render-pdf", payload),
  writeExportFile: payload => invoke("export:write", payload),
  finishExport: payload => invoke("export:finish", payload),
  abortExport: token => invoke("export:abort", token),

  createBackup: () => invoke("backup:create"),
  exportBackup: () => invoke("backup:export"),
  restoreBackup: () => invoke("backup:restore"),
  reportRendererError: payload => ipcRenderer.send("app:renderer-error", payload),

  checkUpdates: () => invoke("update:check"),
  installDownloadedUpdate: () => invoke("update:install-downloaded"),
  installUpdateFile: () => invoke("update:install-file"),
  onUpdateStatus: callback => {
    if (typeof callback !== "function") return () => {};
    const listener = (_event, status) => callback(status);
    ipcRenderer.on("update:status", listener);
    return () => ipcRenderer.removeListener("update:status", listener);
  },
}));
