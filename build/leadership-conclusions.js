"use strict";

const LEADERSHIP_COMMENT_LIMIT = 10000;
const LEADERSHIP_REFERRAL_TOPIC = /перенаправлен|междисциплинар|направлен[а-я]* (?:между специалист|к (?:друг[а-я]* )?(?:врач|специалист))|конверси[а-я]* назначен|назначен[а-я]* (?:до запис|до выполнен)|выполнен[а-я]* назначен/u;
const LEADERSHIP_REFERRAL_DIRECTIONS = [
  ["стало лучше", /стало лучше|улучш[а-я]*|чаще|вырос[а-я]*|увеличил[а-я]*|стало больше/u],
  ["стало хуже", /стало хуже|ухудш[а-я]*|реже|снизил[а-я]*|упал[а-я]*|стало меньше/u],
  ["без изменений", /без изменен[а-я]*|не изменил[а-я]*|на прежнем уровне|остал[а-я]* прежн[а-я]*/u],
];

function leadershipConclusionSelections(periodKey, allowedDoctors = null) {
  const doctors = doctorsInMonth(periodKey).filter(id => DB.doctors[id] && DB.doctors[id].dismissed !== true
    && (!allowedDoctors || allowedDoctors.has(id)));
  const namedScopes = (scopeType, nameForDoctor) => {
    const groups = new Map();
    for (const id of doctors) {
      const name = nameForDoctor(id);
      if (!name) continue;
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(id);
    }
    return [...groups].sort(([first], [second]) => first.localeCompare(second, "ru"))
      .map(([scopeId, doctorIds]) => ({ periodKey, scopeType, scopeId, title: scopeId, doctorIds }));
  };
  return [
    ...namedScopes("department", resolvedDepartmentName),
    ...namedScopes("specialization", resolvedSpecializationName),
    ...doctors.map(scopeId => ({
      periodKey, scopeType: "doctor", scopeId, title: doctorName(scopeId),
      specialization: resolvedSpecializationName(scopeId) || "",
    })),
  ];
}

function leadershipNoteKeys({ periodKey, scopeType, scopeId }, blockKey = "") {
  const parts = ["leadership", periodKey, scopeType, scopeId];
  if (blockKey) parts.push("block", blockKey);
  return { commentKey: JSON.stringify(parts), copyKey: JSON.stringify([...parts, "copy"]) };
}

function leadershipNoteText(value) {
  return typeof value === "string" ? value.replace(/\r\n?/g, "\n") : "";
}

function leadershipPhysicianNotes(selection, commentsByPeriod) {
  const { periodKey, scopeId } = selection;
  const narrative = DB.dynamicNotes?.[`doctor|${periodKey}|${scopeId}`];
  const narrativeText = reportNarrativeText(narrative);
  const comments = mobilePublicationComments(commentsByPeriod[periodKey], scopeId, periodKey);
  return [{ blockKey: "", title: "Выводы и комментарии", text: narrativeText }, ...comments]
    .map(({ blockKey, title, text }) => ({
      ...leadershipNoteKeys(selection, blockKey), blockKey, title, source: leadershipNoteText(text),
    }));
}

function leadershipNoteValues({ copyKey, commentKey, source = "" }) {
  const savedCopy = DB.dynamicNotes?.[copyKey];
  return {
    text: typeof savedCopy === "string" ? leadershipNoteText(savedCopy) : source,
    comment: leadershipNoteText(DB.dynamicNotes?.[commentKey]),
  };
}

function leadershipHistoryMonths(periodKey) {
  return [periodKey, prevMonthKey(periodKey), prevMonthKey(periodKey, 2)];
}

function leadershipReferralTrend(selection, commentsByPeriod) {
  const topicSentences = periodKey => leadershipPhysicianNotes({ ...selection, periodKey }, commentsByPeriod)
    .flatMap(note => Object.values(leadershipNoteValues(note)))
    .flatMap(text => text.split(/(?<=[.!?])\s+|\n+/u))
    .map(sentence => ({ text: sentence.trim(), normalized: sentence.toLocaleLowerCase("ru").replace(/ё/g, "е") }))
    .filter(({ normalized }) => LEADERSHIP_REFERRAL_TOPIC.test(normalized));
  const [periodKey, ...previousMonths] = leadershipHistoryMonths(selection.periodKey);
  const current = topicSentences(periodKey);
  const previous = previousMonths.map(month => ({ month, sentences: topicSentences(month) }))
    .find(({ sentences }) => sentences.length);
  if (!current.length && !previous) return "";
  const insufficient = "Перенаправления — недостаточно наблюдений для вывода.";
  if (!current.length || !previous) return insufficient;

  const earlierText = new Set(previous.sentences.map(({ normalized }) => normalized.trim()));
  const directions = new Map();
  for (const { text, normalized } of current) {
    if (/(?:нужно|надо|планиру[а-я]*|рекоменд[а-я]*|цель|важно|(?:не|нет|не было|никаких) (?:стало (?:лучше|хуже)|улучш[а-я]*|ухудш[а-я]*|вырос[а-я]*|снизил[а-я]*))/u.test(normalized)) continue;
    if (/(?:невыполнен|отказ|срыв|ошиб|потер)/u.test(normalized)
      && !/(?:стало лучше|стало хуже|улучш|ухудш|без изменен)/u.test(normalized)) continue;
    for (const [direction, pattern] of LEADERSHIP_REFERRAL_DIRECTIONS) {
      if (direction !== "без изменений" && earlierText.has(normalized.trim())) continue;
      if (pattern.test(normalized) && !directions.has(direction)) directions.set(direction, text);
    }
  }
  const excerpt = (month, sentence) => {
    const text = sentence.text ?? sentence;
    return `${monthLabel(month)} — «${text.length > 240 ? text.slice(0, 237) + "…" : text}».`;
  };
  const firstObservation = excerpt(previous.month, previous.sentences[0]);
  if (!directions.size) return `${insufficient} ${firstObservation} ${excerpt(periodKey, current[0])}`;
  if (directions.size > 1) {
    const observations = [...new Set(directions.values())].slice(0, 2).map(text => excerpt(periodKey, text));
    return `Перенаправления — динамика неоднозначна. ${firstObservation} ${observations.join(" ")}`;
  }
  const [[direction, observation]] = directions;
  return `Перенаправления — ${direction}. ${firstObservation} ${excerpt(periodKey, observation)}`;
}

function buildLeadershipConclusion(selection, commentsByPeriod) {
  // Keep the summary and themes fields for already published Viewer formats.
  const base = { ...selection, summary: "", themes: [], comment: leadershipNoteValues(leadershipNoteKeys(selection)).comment };
  if (selection.scopeType !== "doctor") return base;
  const physicianNotes = leadershipPhysicianNotes(selection, commentsByPeriod).map(note => {
    const { blockKey, title } = note;
    return { blockKey, title, ...leadershipNoteValues(note) };
  });
  return { ...base, summary: leadershipReferralTrend(selection, commentsByPeriod), physicianNotes };
}

let leadershipSaveQueue = Promise.resolve();
function saveLeadershipFields(changes) {
  const notes = DB.dynamicNotes;
  const saved = leadershipSaveQueue.then(async () => {
    if (notes !== DB.dynamicNotes) return false;
    const previous = changes.map(([key]) => [key, notes[key]]);
    const apply = ([key, value]) => {
      if (value === undefined) delete notes[key];
      else notes[key] = value;
    };
    changes.forEach(apply);
    try {
      if (await saveLocal({ dynamicNotes: true })) return true;
    } catch (error) {
      console.warn("Leadership comment save:", error);
    }
    previous.forEach(apply);
    return false;
  });
  leadershipSaveQueue = saved.catch(() => {});
  return saved;
}

const leadershipDrafts = new Map();
const leadershipSaving = new Set();
const leadershipEditors = new Map();
let leadershipEditorNotes = null;
let leadershipRead = null;

function cancelLeadershipRead() {
  leadershipRead = null;
}

function leadershipNoteEditor(note, { canEditSource, onSaved }) {
  const { commentKey, copyKey, source } = note;
  const form = document.getElementById("leadershipNoteTemplate").content.firstElementChild.cloneNode(true);
  const heading = form.querySelector("h4");
  heading.hidden = !note.showTitle;
  heading.textContent = note.title || "";
  const sourceField = form.querySelector("[data-leadership-source]");
  const sourceLabel = sourceField.closest("label");
  const sourceCaption = sourceLabel.querySelector("span");
  const commentField = form.querySelector("[data-leadership-comment]");
  const saveButton = form.querySelector("[type=submit]");
  const restore = form.querySelector("[data-leadership-restore]");
  const status = form.querySelector("[role=status]");
  sourceLabel.hidden = !canEditSource;
  commentField.maxLength = LEADERSHIP_COMMENT_LIMIT;

  const sync = (message = "") => {
    const stored = leadershipNoteValues(note);
    const draft = leadershipDrafts.get(commentKey);
    const current = draft ?? stored;
    const saving = leadershipSaving.has(commentKey);
    if (sourceField.value !== current.text) sourceField.value = current.text;
    if (commentField.value !== current.comment) commentField.value = current.comment;
    sourceCaption.textContent = current.text === source ? "Текст из отчёта врача" : "Версия для главврача";
    sourceField.disabled = commentField.disabled = restore.disabled = saving;
    restore.hidden = !canEditSource || current.text === source;
    saveButton.disabled = saving || !draft;
    status.textContent = message || (saving ? "Сохраняется…" : draft ? "Есть несохранённые изменения" : "");
  };
  const updateDraft = () => {
    const stored = leadershipNoteValues(note);
    const draft = { text: sourceField.value, comment: commentField.value };
    if (draft.text !== stored.text || draft.comment !== stored.comment) leadershipDrafts.set(commentKey, draft);
    else leadershipDrafts.delete(commentKey);
    sync();
  };
  form.addEventListener("input", updateDraft);
  restore.addEventListener("click", () => {
    sourceField.value = source;
    updateDraft();
  });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const draft = leadershipDrafts.get(commentKey);
    if (!draft || leadershipSaving.has(commentKey)) return;
    const notes = DB.dynamicNotes;
    const stored = leadershipNoteValues(note);
    const changes = [[commentKey, draft.comment.trim() || undefined]];
    if (canEditSource && draft.text !== stored.text) {
      changes.push([copyKey, draft.text === source ? undefined : draft.text]);
    }
    leadershipSaving.add(commentKey);
    sync();
    const saved = await saveLeadershipFields(changes);
    if (notes !== DB.dynamicNotes) return;
    leadershipSaving.delete(commentKey);
    if (saved) leadershipDrafts.delete(commentKey);
    const editor = leadershipEditors.get(commentKey);
    editor?.sync(saved ? "Сохранено" : "Не удалось сохранить изменения");
    if (saved) editor?.onSaved?.();
  });
  leadershipEditors.set(commentKey, { sync, onSaved });
  sync();
  return form;
}

function renderLeadershipCards(selected, selections, commentsByPeriod) {
  const root = document.getElementById("leadershipBody");
  const content = document.createDocumentFragment();
  const doctorCard = doctor => {
    const card = document.createElement("article");
    card.className = "card leadership-doctor";
    const title = document.createElement(selected.scopeType === "department" ? "h4" : "h3");
    title.textContent = doctor.title;
    const trend = document.createElement("p");
    trend.className = "leadership-trend";
    const showTrend = () => {
      trend.textContent = leadershipReferralTrend(doctor, commentsByPeriod);
      trend.hidden = !trend.textContent;
    };
    const notes = leadershipPhysicianNotes(doctor, commentsByPeriod);
    card.append(title, ...notes.map(note => leadershipNoteEditor(
      { ...note, showTitle: notes.length > 1 }, { canEditSource: true, onSaved: showTrend }
    )), trend);
    showTrend();
    return card;
  };

  if (selected.scopeType === "doctor") {
    content.append(doctorCard(selected));
  } else {
    const group = document.createElement("section");
    group.className = "card";
    const title = document.createElement("h3");
    title.textContent = selected.title;
    group.append(title, leadershipNoteEditor(leadershipNoteKeys(selected), { canEditSource: false }));
    content.append(group);
    const doctorIds = new Set(selected.doctorIds);
    const doctors = selections.filter(item => item.scopeType === "doctor" && doctorIds.has(item.scopeId));
    if (selected.scopeType === "department") {
      const groups = Map.groupBy(doctors, doctor => doctor.specialization || "Без специализации");
      for (const [name, members] of [...groups].sort(([first], [second]) => first.localeCompare(second, "ru"))) {
        const section = document.createElement("section");
        const heading = document.createElement("h3");
        heading.className = "leadership-specialization";
        heading.textContent = name;
        section.append(heading, ...members.map(doctorCard));
        content.append(section);
      }
    } else {
      content.append(...doctors.map(doctorCard));
    }
  }
  root.replaceChildren(content);
  root.hidden = false;
}

async function renderLeadership() {
  if (!DESKTOP_API) return;
  const notes = DB.dynamicNotes ||= {};
  if (leadershipEditorNotes !== notes) {
    leadershipEditorNotes = notes;
    leadershipDrafts.clear();
    leadershipSaving.clear();
  }
  leadershipEditors.clear();
  const request = {};
  leadershipRead = request;
  const period = document.getElementById("leadershipPeriod");
  const scope = document.getElementById("leadershipScope");
  const subject = document.getElementById("leadershipSubject");
  const periods = monthKeysSorted();
  const periodKey = periods.includes(period.value) ? period.value : periods.at(-1);
  period.replaceChildren(...periods.map(month => new Option(monthLabel(month), month)));
  if (periodKey) period.value = periodKey;
  const selections = periodKey ? leadershipConclusionSelections(periodKey) : [];
  const matching = selections.filter(item => item.scopeType === scope.value);
  const selected = matching.find(item => item.scopeId === subject.value) || matching[0];
  subject.replaceChildren(...matching.map(item => new Option(item.title, item.scopeId)));
  if (selected) subject.value = selected.scopeId;
  period.disabled = scope.disabled = !periods.length;
  subject.disabled = !selected;

  const root = document.getElementById("leadershipBody");
  const status = document.getElementById("leadershipStatus");
  root.hidden = true;
  root.replaceChildren();
  status.hidden = false;
  status.textContent = periods.length ? "За выбранный месяц нет врачей в этой выборке." : "Загрузите отчёты на вкладке «Данные».";
  if (!selected) return;

  status.textContent = "Загружаются комментарии…";
  const months = leadershipHistoryMonths(periodKey).filter(month => DB.months[month]);
  let commentsByPeriod = {};
  let message = "";
  try {
    commentsByPeriod = await loadMobilePublicationComments(months);
  } catch (error) {
    console.warn("Leadership report comments:", error);
    message = "Не удалось загрузить комментарии к отдельным блокам отчёта.";
  }
  if (leadershipRead !== request || notes !== DB.dynamicNotes) return;
  status.textContent = message;
  status.hidden = !message;
  renderLeadershipCards(selected, selections, commentsByPeriod);
}

function bindLeadershipControls() {
  for (const id of ["leadershipPeriod", "leadershipScope", "leadershipSubject"]) {
    document.getElementById(id).addEventListener("change", renderLeadership);
  }
}
