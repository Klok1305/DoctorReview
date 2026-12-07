"use strict";

const LEADERSHIP_COMMENT_LIMIT = 10000;
const LEADERSHIP_THEMES = [
  { label: "Связь выручки с визитами и средним чеком", pattern: /(?:выручк|экономик)/u, context: /(?:визит|посещен|средн[а-я]* чек)/u },
  { label: "Возвращаемость и повторная запись", pattern: /(?:возвращаем|повторн[а-я]* (?:визит|запис)|первичн[а-я]* пациент)/u },
  { label: "Загрузка расписания и свободные окна", pattern: /(?:загрузк[а-я]* расписан|свободн[а-я]* ок(?:но|на|он)|(?:^|[^а-я])просто(?:и|й|ев|ями?)|загрузк[а-я]* прием)/u },
  { label: "Клиентская база и удержание", pattern: /(?:клиентск[а-я]* баз|удержани|активн[а-я]* пациент|потерянн[а-я]* пациент|реактивац)/u },
  { label: "Направления между специалистами", pattern: /(?:перенаправлен|междисциплинар|выполнен[а-я]* назначен|конверси[а-я]* назначен)/u },
  { label: "Репутация и обратная связь", pattern: /(?:отзыв|репутаци|рейтинг|\bnps\b)/u },
];

function leadershipDoctorAvailable(id, periodKey) {
  return Boolean(DB.doctors[id]) && DB.doctors[id].dismissed !== true
    && (!viewerReportDoctorScope || viewerReportDoctorScope.has(id)) && doctorHasDashboardData(id, periodKey);
}

function leadershipDoctorIds(periodKey, scopeType, scopeId) {
  if (scopeType === "doctor") return leadershipDoctorAvailable(scopeId, periodKey) ? [scopeId] : [];
  const ids = Object.keys(DB.months[periodKey]?.vyrabotka || {}).filter(id => leadershipDoctorAvailable(id, periodKey));
  if (scopeType === "department") return ids.filter(id => resolvedDepartmentName(id) === scopeId);
  if (scopeType === "specialization") return ids.filter(id => resolvedSpecializationName(id) === scopeId);
  return [];
}

function leadershipConclusionSelections(periodKey) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(periodKey) || !DB.months[periodKey]) return [];
  const doctors = doctorsInMonth(periodKey).filter(id => leadershipDoctorAvailable(id, periodKey));
  const namedScopes = (scopeType, getName) => [...new Set(doctors.map(getName).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, "ru"))
    .map(scopeId => ({ periodKey, scopeType, scopeId, title: scopeId }));
  return [
    ...namedScopes("department", resolvedDepartmentName),
    ...namedScopes("specialization", resolvedSpecializationName),
    ...doctors.map(scopeId => ({ periodKey, scopeType: "doctor", scopeId, title: doctorName(scopeId) })),
  ];
}

function leadershipCommentKey({ periodKey, scopeType, scopeId }) {
  return JSON.stringify(["leadership", periodKey, scopeType, scopeId]);
}

function leadershipNoteText(value) {
  if (typeof value === "string") return value.trim();
  return value?.format === "rich-v1" && typeof value.text === "string" ? value.text.trim() : "";
}

function leadershipNotesByDoctor() {
  const byDoctor = new Map();
  for (const [key, value] of Object.entries(DB.dynamicNotes || {})) {
    const match = /^doctor\|(\d{4}-(?:0[1-9]|1[0-2]))\|(.+)$/.exec(key);
    if (!match) continue;
    const [, periodKey, doctorId] = match;
    if (!leadershipDoctorAvailable(doctorId, periodKey)) continue;
    const text = leadershipNoteText(value).normalize("NFKC").toLocaleLowerCase("ru").replace(/ё/g, "е").replace(/\s+/g, " ");
    if (!text) continue;
    if (!byDoctor.has(doctorId)) byDoctor.set(doctorId, []);
    byDoctor.get(doctorId).push({ periodKey, text });
  }
  return byDoctor;
}

function leadershipThemes(periodKey, doctorIds, notesByDoctor) {
  const notes = new Set();
  for (const doctorId of doctorIds) {
    for (const note of notesByDoctor.get(doctorId) || []) {
      if (note.periodKey <= periodKey) notes.add(note.text);
    }
  }
  const fragments = [...notes].map(note => note.split(/[.!?;]+\s+/u));
  return LEADERSHIP_THEMES.map(({ label, pattern, context }) => ({
    label,
    count: fragments.filter(parts => parts.some(part => pattern.test(part) && (!context || context.test(part)))).length,
  })).filter(theme => theme.count >= 2).sort((a, b) => b.count - a.count).slice(0, 4);
}

function leadershipMetrics(doctorIds, periodKey, prepared) {
  const rows = doctorIds.map(id => prepared === undefined
    ? computeMetrics(id, periodKey)
    : prepared?.metrics?.get(JSON.stringify([id, periodKey])));
  if (!rows.length || rows.some(row => !row)) return null;
  const sum = get => {
    const values = rows.map(get);
    return values.every(Number.isFinite) ? values.reduce((total, value) => total + value, 0) : null;
  };
  const sales = sum(row => row.econ?.sales);
  const visits = sum(row => row.traffic?.visits);
  const busy = sum(row => row.loyalty?.sched?.busyMin);
  const capacity = sum(row => row.loyalty?.sched?.normaMin);
  const ratingSum = sum(row => row.rep?.avgRating);
  return {
    sales,
    visits,
    visitCheck: sales != null && visits > 0 ? sales / visits : null,
    load: rows.length === 1 ? rows[0].loyalty?.sched?.pct : busy != null && capacity > 0 ? busy / capacity * 100 : null,
    rating: ratingSum == null ? null : ratingSum / rows.length,
    reviews: sum(row => row.rep?.reviews),
  };
}

function leadershipSummary(current, previous, profile, comparableRoster) {
  const metrics = [
    { key: "sales", label: "Собственная выручка", format: fmtMoney, goal: "revenue" },
    { key: "visits", label: "Число визитов", format: fmtNum },
    { key: "visitCheck", label: "Средний чек за визит", format: fmtMoney },
    { key: "load", label: "Загрузка расписания", format: fmtPct, goal: "schedLoad", points: true },
    { key: "rating", label: "Средний рейтинг площадок", format: value => fmtNum(value, 2), goal: "rating" },
    { key: "reviews", label: "Новые отзывы", format: fmtNum, goal: "reviews" },
  ];
  const available = metrics.filter(({ key }) => Number.isFinite(current?.[key]));
  if (!available.length) return "Для числового вывода пока недостаточно данных за выбранный период.";
  const facts = available.map(({ key, label, format }) => `${label} — ${format(current[key])}.`);
  const changes = available.flatMap(({ key, label, points }) => {
    const reference = previous?.[key];
    if (!Number.isFinite(reference) || (!points && reference <= 0)) return [];
    const diff = current[key] - reference;
    const delta = points ? diff : diff / reference * 100;
    if (Math.abs(delta) < 0.1) return [];
    return [{ label, amount: delta, text: points ? `${fmtNum(delta, 1)} п. п.` : fmtPct(delta) }];
  }).sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount)).slice(0, 3);
  if (changes.length) facts.push(`Изменения к предыдущему месяцу — ${changes.map(change =>
    `${change.label.toLocaleLowerCase("ru")} ${change.amount > 0 ? "+" : ""}${change.text}`).join(", ")}.`);
  if (!comparableRoster) facts.push("Состав специалистов по месяцам различается. Для сравнения нужна одинаковая выборка.");

  const goals = profile?.scoring?.benchmarks || {};
  const misses = available.flatMap(({ key, label, goal, format }) => {
    const target = goal ? Number(goals[goal]) : NaN;
    return Number.isFinite(target) && target > 0 && current[key] < target
      ? [{ label, target: format(target), value: format(current[key]), gap: (target - current[key]) / target }]
      : [];
  }).sort((a, b) => b.gap - a.gap).slice(0, 2);
  if (misses.length) facts.push(`Приоритет для разбора — отклонение от заданных целей. ${misses.map(item =>
    `${item.label} — ${item.value} при цели ${item.target}.`).join(" ")}`);
  return facts.join(" ");
}

function buildLeadershipConclusion({ periodKey, scopeType, scopeId }, { prepared, notesByDoctor } = {}) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(periodKey)) return null;
  const ids = leadershipDoctorIds(periodKey, scopeType, scopeId);
  if (!ids.length) return null;
  const selection = { periodKey, scopeType, scopeId, title: scopeType === "doctor" ? doctorName(scopeId) : scopeId };
  const previousMonth = prevMonthKey(periodKey);
  const previousIds = leadershipDoctorIds(previousMonth, scopeType, scopeId);
  const sameRoster = !previousIds.length || (previousIds.length === ids.length && previousIds.every(id => ids.includes(id)));
  const profile = scopeType === "doctor" ? profileForDoctor(scopeId)
    : scopeType === "department" ? departmentProfile(scopeId) : deptProfile(scopeId);
  return {
    ...selection,
    summary: leadershipSummary(leadershipMetrics(ids, periodKey, prepared),
      sameRoster ? leadershipMetrics(previousIds, previousMonth, prepared) : null, profile, sameRoster),
    themes: leadershipThemes(periodKey, ids, notesByDoctor ?? leadershipNotesByDoctor()),
    comment: leadershipNoteText(DB.dynamicNotes?.[leadershipCommentKey(selection)]),
  };
}

async function saveLeadershipComment(selection, value) {
  const notes = DB.dynamicNotes ||= {};
  const key = leadershipCommentKey(selection);
  const text = value.trim().slice(0, LEADERSHIP_COMMENT_LIMIT);
  const old = notes[key];
  if (text) notes[key] = text;
  else delete notes[key];
  try {
    if (await saveLocal({ dynamicNotes: true })) return true;
  } catch (error) {
    console.warn("Leadership comment save:", error);
  }
  if (old === undefined) delete notes[key];
  else notes[key] = old;
  return false;
}

const leadershipDrafts = new Map();
const leadershipSaving = new Set();
let leadershipEditorNotes = null;
let leadershipSelection = null;
let leadershipRead = null;

function cancelLeadershipRead() {
  if (!leadershipRead) return;
  if (leadershipRead.requested) DESKTOP_API.cancelBackgroundOperation?.(leadershipRead.operationId)?.catch(() => {});
  leadershipRead = null;
}

function renderLeadershipComment() {
  const field = document.getElementById("leadershipComment");
  const button = document.getElementById("leadershipSaveComment");
  const status = document.getElementById("leadershipCommentStatus");
  const key = leadershipCommentKey(leadershipSelection);
  const saving = leadershipSaving.has(key);
  const dirty = leadershipDrafts.has(key);
  field.value = leadershipDrafts.get(key) ?? leadershipNoteText(DB.dynamicNotes?.[key]);
  button.disabled = saving || !dirty;
  status.textContent = saving ? "Сохраняется…" : dirty ? "Есть несохранённые изменения" : "";
}

function renderLeadershipConclusion(conclusion, status) {
  document.getElementById("leadershipSummary").textContent = conclusion.summary;
  document.getElementById("leadershipCalculationStatus").textContent = status;
  document.getElementById("leadershipPrepare").hidden = !status;
  const list = document.getElementById("leadershipThemes");
  list.replaceChildren(...conclusion.themes.map(theme => {
    const item = document.createElement("li");
    item.textContent = `${theme.label} · ${fmtNum(theme.count)}`;
    return item;
  }));
  list.hidden = !conclusion.themes.length;
  document.getElementById("leadershipNoThemes").hidden = Boolean(conclusion.themes.length);
}

async function renderLeadership() {
  if (!DESKTOP_API) return;
  cancelLeadershipRead();
  if (leadershipEditorNotes !== DB.dynamicNotes) {
    leadershipEditorNotes = DB.dynamicNotes;
    leadershipDrafts.clear();
    leadershipSaving.clear();
  }
  const selects = { period: document.getElementById("leadershipPeriod"), scope: document.getElementById("leadershipScope"),
    subject: document.getElementById("leadershipSubject") };
  const periods = monthKeysSorted();
  const periodKey = periods.includes(selects.period.value) ? selects.period.value : periods.at(-1);
  selects.period.replaceChildren(...periods.map(period => new Option(monthLabel(period), period)));
  if (periodKey) selects.period.value = periodKey;
  const subjects = periodKey ? leadershipConclusionSelections(periodKey) : [];
  const scopeType = selects.scope.value;
  const matching = subjects.filter(row => row.scopeType === scopeType);
  const selected = matching.find(row => row.scopeId === selects.subject.value) || matching[0];
  selects.subject.replaceChildren(...matching.map(row => new Option(row.title, row.scopeId)));
  if (selected) selects.subject.value = selected.scopeId;
  selects.period.disabled = !periods.length;
  selects.scope.disabled = !periods.length;
  selects.subject.disabled = !selected;
  leadershipSelection = selected || null;
  document.getElementById("leadershipBody").hidden = !selected;
  const empty = document.getElementById("leadershipEmpty");
  empty.hidden = Boolean(selected);
  empty.textContent = periods.length ? "За выбранный период нет отчётов этого уровня." : "Загрузите данные на вкладке «Данные».";
  if (!selected) return;

  document.getElementById("leadershipTitle").textContent = selected.title;
  renderLeadershipComment();
  const notesByDoctor = leadershipNotesByDoctor();
  const withoutMetrics = buildLeadershipConclusion(selected, { prepared: null, notesByDoctor });
  renderLeadershipConclusion({ ...withoutMetrics, summary: "" }, "");
  const calculationStatus = document.getElementById("leadershipCalculationStatus");
  calculationStatus.textContent = "Загружаются готовые расчёты…";
  const request = { operationId: crypto.randomUUID(), requested: false };
  leadershipRead = request;
  const revision = metricsCalculationRevision;
  try {
    while (desktopWriterPromise) await desktopWriterPromise;
    if (leadershipRead !== request) return;
    if (desktopSnapshotNeeded) {
      renderLeadershipConclusion(withoutMetrics, "Сохраните рабочую базу на вкладке «Данные», чтобы открыть готовые расчёты.");
      return;
    }
    const requestedRevision = desktopDataRevision;
    request.requested = true;
    const result = await DESKTOP_API.readPreparedReport({ operationId: request.operationId, selection: {
      month: periodKey, previousMonth: prevMonthKey(periodKey), doctorIds: leadershipDoctorIds(periodKey, scopeType, selected.scopeId),
      groups: [], activityKeys: [], primaryDoctorId: null,
    } });
    request.requested = false;
    if (result.dataRevision > desktopDataRevision && desktopWriterPromise) await desktopWriterPromise;
    if (leadershipRead !== request) return;
    if (revision !== metricsCalculationRevision) return renderLeadership();
    if (!result.prepared || !Number.isInteger(result.dataRevision) ||
        result.dataRevision < requestedRevision || result.dataRevision > desktopDataRevision) {
      if (result.needsRepair) reportYearsNeedingRepair.add(periodKey.slice(0, 4));
      renderLeadershipConclusion(withoutMetrics, "Для вывода по показателям подготовьте отчёты на вкладке «Данные».");
      return;
    }
    renderLeadershipConclusion(buildLeadershipConclusion(selected, { prepared: result.prepared, notesByDoctor }), "");
  } catch (error) {
    if (leadershipRead !== request) return;
    console.warn("Leadership report:", error);
    renderLeadershipConclusion(withoutMetrics, "Не удалось открыть готовые расчёты.");
  } finally {
    if (leadershipRead === request) leadershipRead = null;
  }
}

function bindLeadershipControls() {
  for (const id of ["leadershipPeriod", "leadershipScope", "leadershipSubject"]) {
    document.getElementById(id).addEventListener("change", renderLeadership);
  }
  document.getElementById("leadershipPrepare").addEventListener("click", () => switchTab("data"));
  const field = document.getElementById("leadershipComment");
  const status = document.getElementById("leadershipCommentStatus");
  const button = document.getElementById("leadershipSaveComment");
  field.addEventListener("input", () => {
    if (!leadershipSelection) return;
    const key = leadershipCommentKey(leadershipSelection);
    const dirty = field.value !== leadershipNoteText(DB.dynamicNotes?.[key]);
    const saving = leadershipSaving.has(key);
    if (dirty) leadershipDrafts.set(key, field.value);
    else leadershipDrafts.delete(key);
    button.disabled = saving || !dirty;
    if (!saving) status.textContent = dirty ? "Есть несохранённые изменения" : "";
  });
  button.addEventListener("click", async () => {
    const selection = leadershipSelection;
    if (!selection) return;
    const key = leadershipCommentKey(selection);
    if (leadershipSaving.has(key) || !leadershipDrafts.has(key)) return;
    const notes = DB.dynamicNotes;
    const value = leadershipDrafts.get(key);
    leadershipSaving.add(key);
    button.disabled = true;
    status.textContent = "Сохраняется…";
    const saved = await saveLeadershipComment(selection, value);
    if (notes !== DB.dynamicNotes) return;
    leadershipSaving.delete(key);
    if (saved && leadershipDrafts.get(key) === value) leadershipDrafts.delete(key);
    if (!saved && !leadershipDrafts.has(key)) leadershipDrafts.set(key, value);
    if (!leadershipSelection || leadershipCommentKey(leadershipSelection) !== key) return;
    renderLeadershipComment();
    if (!saved) status.textContent = "Не удалось сохранить комментарий";
    else if (!leadershipDrafts.has(key)) status.textContent = "Комментарий сохранён";
  });
}
