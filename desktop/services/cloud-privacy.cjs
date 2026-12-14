"use strict";

// Aho–Corasick: one pass through report text instead of one full package scan
// per patient. This module runs only in the local packaging worker. Patient
// patterns never become part of a publication or the server deployment.
function assertCloudPatientPrivacy(pages, patterns = [], { doctorNames = [], maskAppointmentLabels = false } = {}) {
  const knownDoctors = new Set(doctorNames);
  const nodes = [{ next: new Map(), fail: 0, matchLength: 0 }];
  for (const pattern of new Set(patterns)) {
    if (typeof pattern !== "string" || pattern.length < 4) continue;
    let state = 0;
    for (const char of pattern) {
      if (!nodes[state].next.has(char)) {
        nodes[state].next.set(char, nodes.length);
        nodes.push({ next: new Map(), fail: 0, matchLength: 0 });
      }
      state = nodes[state].next.get(char);
    }
    nodes[state].matchLength = pattern.length;
  }
  const queue = [...nodes[0].next.values()];
  for (let i = 0; i < queue.length; i++) {
    const current = queue[i];
    for (const [char, child] of nodes[current].next) {
      let failure = nodes[current].fail;
      while (failure && !nodes[failure].next.has(char)) failure = nodes[failure].fail;
      nodes[child].fail = nodes[failure].next.get(char) || 0;
      nodes[child].matchLength = Math.max(nodes[child].matchLength, nodes[nodes[child].fail].matchLength);
      queue.push(child);
    }
  }
  const reportTypes = { doctor: "отчёт врача", department: "отчёт отделения", specialization: "отчёт специализации",
    clinic: "отчёт клиники", leadership: "вкладка «Выводы»" };
  let location;
  let maskedLabels = 0;
  const nextState = (state, char) => {
    while (state && !nodes[state].next.has(char)) state = nodes[state].fail;
    return nodes[state].next.get(char) || 0;
  };
  // Imported catalog labels can contain the same fragment as a patient's name.
  // Mask that fragment while retaining the other words and the associated counts.
  function maskLabel(label) {
    const matches = [];
    let state = 0, end = 0;
    for (const char of label) {
      state = nextState(state, char);
      end += char.length;
      const length = nodes[state].matchLength;
      if (!length) continue;
      let start = end - length;
      while (matches.length && start <= matches.at(-1).end) {
        start = Math.min(start, matches.pop().start);
      }
      matches.push({ start, end });
    }
    if (!matches.length) return label;
    let result = "", cursor = 0;
    for (const { start, end } of matches) {
      result += label.slice(cursor, start) + "[…]";
      cursor = end;
    }
    return result + label.slice(cursor);
  }
  function maskTree(tree) {
    if (!Array.isArray(tree)) return;
    for (const item of tree) {
      if (!item || typeof item !== "object") continue;
      if (typeof item.label === "string") {
        const label = maskLabel(item.label);
        if (label !== item.label) {
          item.label = label;
          maskedLabels++;
        }
      }
      maskTree(item.children);
    }
  }
  const scan = (value, section = "") => {
    if (typeof value === "string") {
      let state = 0;
      for (const char of value) {
        state = nextState(state, char);
        if (nodes[state].matchLength) {
          const detail = section ? `, ${section}` : "";
          throw new Error(`Найдено имя или идентификатор пациента (${location}${detail}). Проверьте этот раздел перед публикацией.`);
        }
      }
    } else if (Array.isArray(value)) value.forEach(item => scan(item, section));
    else if (value && typeof value === "object") {
      for (const [key, nested] of Object.entries(value)) {
        // A doctor can also occur in the source patient register. Only the
        // explicitly labelled staff cell is exempt, never free text/comments.
        if (key === "rows" && value.columns?.[0] === "Врач") {
          nested.forEach(row => row.forEach((cell, index) => { if (index !== 0 || !knownDoctors.has(cell)) scan(cell, section); }));
        } else if (key === "author" && value.blockKey && knownDoctors.has(nested)) continue;
        else if (key === "comments") scan(nested, "комментарии");
        else if (key === "conclusion") scan(nested, value.conclusionManual ? "ручной вывод" : "автоматический анализ");
        else if (key === "vectors" || key === "dynamics" || key === "goals") {
          scan(nested, { vectors: "показатели по векторам", dynamics: "динамика", goals: "цели" }[key]);
        } else scan(nested, section);
      }
    }
  };
  // Titles, doctor IDs and scope metadata come from the allowed staff roster.
  if (nodes.length > 1) for (const page of pages) {
    const period = /^\d{4}-\d{2}$/.test(page.periodKey) ? `, ${page.periodKey}` : "";
    location = (reportTypes[page.kind] || "отчёт") + period;
    if (maskAppointmentLabels && page.kind === "doctor") {
      const appointments = page.report?.vectors?.find(vector => vector.id === "v3");
      for (const window of appointments?.windows || []) {
        for (const section of window.sections || []) {
          if (section.title === "Детали назначений") maskTree(section.tree);
        }
      }
    }
    scan(page.report || page.html);
  }
  return maskedLabels;
}
function cloudPrivacyPatterns(snapshot) {
  const patterns = new Set();
  for (const month of Object.values(snapshot.months || {})) {
    const remember = patient => {
      const name = String(patient.name || "").trim(), id = String(patient.patientId || "").trim();
      if (name.length >= 4) patterns.add(name);
      if (id.length >= 4 && !/^\d+$/.test(id)) patterns.add(id);
    };
    for (const doctor of Object.values(month.primaryPatients?.perDoc || {})) (doctor.patients || []).forEach(remember);
    for (const windows of Object.values(month.naznach || {})) for (const source of Object.values(windows || {})) (source.patientAssignments || []).forEach(remember);
    for (const windows of Object.values(month.kb || {})) {
      for (const base of Object.values(windows || {})) {
        for (const patient of base.clients || []) {
          remember(patient);
        }
      }
    }
  }
  return [...patterns];
}
module.exports = { assertCloudPatientPrivacy, cloudPrivacyPatterns };
