"use strict";

const LEADERSHIP_SURNAMES = ["щербатова", "пан", "шеин"];
const SCOPE_TYPES = new Set(["department", "specialization", "doctor"]);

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
  const keys = new Set();
  for (const entry of entries) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)
      || Object.keys(entry).some(key => !["periodKey", "scopeType", "scopeId", "title", "summary", "themes", "comment"].includes(key))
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
    const key = JSON.stringify([entry.periodKey, entry.scopeType, entry.scopeId]);
    if (keys.has(key)) throw new Error("Повтор вывода руководству");
    keys.add(key);
  }
  return entries;
}

function leadershipScopes(doctors) {
  return {
    doctor: new Map(doctors.map(({ doctorId, displayName }) => [doctorId, displayName])),
    department: new Map(doctors.map(({ department }) => department).filter(Boolean).map(name => [name, name])),
    specialization: new Map(doctors.map(({ specialization }) => specialization).filter(Boolean).map(name => [name, name])),
  };
}

function leadershipPrivacyPages(leadership) {
  return (leadership?.entries || []).map(({ summary, themes, comment }) => ({ report: { summary, themes, comment } }));
}

module.exports = { findLeadershipRecipients, validateLeadershipEntries, leadershipScopes, leadershipPrivacyPages };
