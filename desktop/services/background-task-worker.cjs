"use strict";

const { parentPort, workerData } = require("node:worker_threads");
const progress = value => parentPort.postMessage({ type: "progress", progress: value });

async function execute() {
  const { task, payload } = workerData;
  if (task === "report-year") {
    return require("./report-calculation-service.cjs").preparePersistedReportYear(payload, progress);
  }
  if (task === "report-view") {
    return require("./report-calculation-service.cjs").readPreparedReport(payload);
  }
  if (task === "database-save-mutation" || task === "database-save-snapshot") {
    const { DatabaseService } = require("./database.cjs");
    const database = new DatabaseService(payload.databasePath);
    try {
      progress({ stage: "sqlite", completed: 0, total: 1 });
      const result = task === "database-save-mutation"
        ? database.saveMutation(payload.value, payload.importRecords || [])
        : database.saveSnapshot(typeof payload.value === "string" ? JSON.parse(payload.value) : payload.value,
          payload.importRecords || []);
      progress({ stage: "sqlite", completed: 1, total: 1 });
      return result;
    } finally {
      database.close();
    }
  }
  if (task === "viewer-zip" || task === "viewer-html") {
    const service = require("./viewer-package-service.cjs");
    if (task === "viewer-html" && payload.leadership) {
      const { assertCloudPatientPrivacy } = require("./cloud-privacy.cjs");
      const { leadershipPrivacyPages } = require("./leadership-publication-service.cjs");
      assertCloudPatientPrivacy(leadershipPrivacyPages(payload.leadership), payload.privacyPatterns);
    }
    return task === "viewer-zip"
      ? service.createViewerPackage(payload, progress)
      : service.createStandaloneViewerHtml(payload, progress);
  }
  if (task === "mobile-bundle") {
    const service = require("./mobile-publication-service.cjs");
    const bundle = await service.createMobilePublicationBundleAsync({ ...payload, onProgress: progress });
    progress({ stage: "serialize", completed: 0, total: 1 });
    const serialized = service.serializeMobilePublicationBundle(bundle);
    progress({ stage: "serialize", completed: 1, total: 1 });
    return { serialized, doctors: bundle.doctors.length };
  }
  if (task === "cloud-publication") {
    const { createCloudPublication } = require("./cloud-publication-service.cjs");
    const { assertCloudPatientPrivacy } = require("./cloud-privacy.cjs");
    const { leadershipPrivacyPages } = require("./leadership-publication-service.cjs");
    progress({ stage: "privacy", completed: 0, total: 1 });
    const maskedAppointmentLabels = assertCloudPatientPrivacy([...payload.pages, ...leadershipPrivacyPages(payload.leadership)],
      payload.privacyPatterns, { doctorNames: payload.doctors.map(doctor => doctor.displayName), maskAppointmentLabels: true });
    progress({ stage: "cloud", completed: 0, total: 1 });
    const publication = createCloudPublication(payload);
    const serialized = JSON.stringify(publication);
    progress({ stage: "cloud", completed: 1, total: 1 });
    return { serialized, doctors: publication.doctors.length, pages: publication.pages.length, maskedAppointmentLabels };
  }
  if (task === "pin-transfer-encrypt" || task === "pin-transfer-decrypt") {
    const service = require("./pin-transfer-service.cjs");
    progress({ stage: "pins", completed: 0, total: 1 });
    const result = task === "pin-transfer-encrypt"
      ? await service.encryptPinTransfer(payload.value, payload.password)
      : await service.decryptPinTransfer(payload.serialized, payload.password);
    progress({ stage: "pins", completed: 1, total: 1 });
    return result;
  }
  throw new Error("Неизвестная фоновая операция");
}

execute().then(result => parentPort.postMessage({ type: "result", result }), error => {
  parentPort.postMessage({ type: "error", error: { name: error.name, message: error.message } });
});
