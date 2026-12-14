"use strict";

const LEADERSHIP_SURNAMES = ["щербатова", "пан", "шеин"];
const SCOPE_TYPES = new Set(["department", "specialization", "doctor"]);
const ENTRY_FIELDS = new Set([
  "periodKey", "scopeType", "scopeId", "title", "summary", "themes", "comment",
  "doctorIds", "specialization", "physicianNotes",
]);

function findLeadershipRecipients(doctors) {
  const matches = new Map(LEADERSHIP_SURNAMES.map(surname => [surname, []]));
  for (const { doctorId, displayName } of doctors) {
    const surname = String(displayName || "").normalize("NFKC").trim().toLocaleLowerCase("ru-RU")
      .replace(/ё/g, "е").split(/[\s,]+/, 1)[0];
    if (matches.has(surname)) matches.get(surname).push(String(doctorId));
  }
  // A surname shared by two active staff accounts waits for identity clarification.
  return [...matches.values()].filter(ids => ids.length === 1).map(([id]) => id);
}

function validateLeadershipEntries(entries, { periods = null, scopes = null } = {}) {
  if (!Array.isArray(entries) || entries.length > 50000) throw new Error("Некорректный список выводов руководству");
  const entriesByKey = new Map();
  for (const entry of entries) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)
      || Object.keys(entry).some(key => !ENTRY_FIELDS.has(key))
      || typeof entry.periodKey !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(entry.periodKey)
      || (periods && !periods.has(entry.periodKey)) || !SCOPE_TYPES.has(entry.scopeType)
      || typeof entry.scopeId !== "string" || !entry.scopeId.trim() || entry.scopeId.length > 240
      || typeof entry.title !== "string" || !entry.title.trim() || entry.title.length > 600
      || (scopes && scopes[entry.scopeType].get(entry.scopeId) !== entry.title)
      || typeof entry.summary !== "string" || entry.summary.length > 10000
      || typeof entry.comment !== "string" || entry.comment.length > 10000
      || !Array.isArray(entry.themes) || entry.themes.length > 24) {
      throw new Error("Некорректный вывод руководству");
    }
    for (const theme of entry.themes) {
      if (!theme || typeof theme !== "object" || Array.isArray(theme)
        || Object.keys(theme).some(key => key !== "label" && key !== "count")
        || typeof theme.label !== "string" || !theme.label.trim() || theme.label.length > 240
        || !Number.isSafeInteger(theme.count) || theme.count < 1) {
        throw new Error("Некорректная тема в выводе руководству");
      }
    }
    if (Object.hasOwn(entry, "physicianNotes")) {
      if (entry.scopeType !== "doctor" || !Array.isArray(entry.physicianNotes) || entry.physicianNotes.length > 200) {
        throw new Error("Некорректный список комментариев врача");
      }
      const blocks = new Set();
      for (const note of entry.physicianNotes) {
        if (!note || typeof note !== "object" || Array.isArray(note)
          || Object.keys(note).some(key => !["blockKey", "title", "text", "comment"].includes(key))
          || typeof note.blockKey !== "string" || note.blockKey.length > 240 || blocks.has(note.blockKey)
          || typeof note.title !== "string" || !note.title.trim() || note.title.length > 240
          || typeof note.text !== "string" || note.text.length > 100000
          || typeof note.comment !== "string" || note.comment.length > 10000) {
          throw new Error("Некорректный комментарий врача для выводов");
        }
        blocks.add(note.blockKey);
      }
    }
    if (Object.hasOwn(entry, "specialization") && (entry.scopeType !== "doctor"
      || typeof entry.specialization !== "string" || entry.specialization.length > 240
      || (scopes && entry.specialization !== (scopes.roster.get(entry.scopeId)?.specialization || "")))) {
      throw new Error("Некорректная специализация в выводах");
    }
    if (Object.hasOwn(entry, "doctorIds") && (entry.scopeType === "doctor" || !Array.isArray(entry.doctorIds)
      || entry.doctorIds.length > 50000 || new Set(entry.doctorIds).size !== entry.doctorIds.length
      || entry.doctorIds.some(id => typeof id !== "string" || !id.trim() || id.length > 240))) {
      throw new Error("Некорректный список врачей в выводах");
    }
    const key = JSON.stringify([entry.periodKey, entry.scopeType, entry.scopeId]);
    if (entriesByKey.has(key)) throw new Error("Повтор вывода руководству");
    entriesByKey.set(key, entry);
  }
  for (const { periodKey, scopeType, scopeId, doctorIds = [] } of entries) {
    for (const id of doctorIds) {
      if (!entriesByKey.has(JSON.stringify([periodKey, "doctor", id]))
        || (scopes && scopes.roster.get(id)?.[scopeType] !== scopeId)) {
        throw new Error("Врач не входит в выбранную группу выводов");
      }
    }
  }
  return entries;
}

function leadershipScopes(doctors) {
  return {
    doctor: new Map(doctors.map(({ doctorId, displayName }) => [doctorId, displayName])),
    department: new Map(doctors.map(({ department }) => department).filter(Boolean).map(name => [name, name])),
    specialization: new Map(doctors.map(({ specialization }) => specialization).filter(Boolean).map(name => [name, name])),
    roster: new Map(doctors.map(doctor => [doctor.doctorId, doctor])),
  };
}

function leadershipPrivacyPages(leadership) {
  return (leadership?.entries || []).map(({ periodKey, summary, themes, comment, physicianNotes }) => ({
    kind: "leadership", periodKey, report: { summary, themes, comment, physicianNotes },
  }));
}

module.exports = { findLeadershipRecipients, validateLeadershipEntries, leadershipScopes, leadershipPrivacyPages };
