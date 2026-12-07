"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const build = path.resolve(__dirname, "../build");
const scripts = ["app-core.js", "app-metrics.js", "leadership-conclusions.js"];

function leadershipContext() {
  const context = vm.createContext({ window: {}, Intl, console, saved: [] });
  for (const script of scripts) vm.runInContext(fs.readFileSync(path.join(build, script), "utf8"), context, { filename: script });
  vm.runInContext(`
DB.doctors = {
  first: { name: "Первый Специалист Тестовый", department: "Первое отделение", specialization: "Консультации", structureManual: true },
  second: { name: "Второй Специалист Тестовый", department: "Первое отделение", specialization: "Диагностика", structureManual: true },
  third: { name: "Третий Специалист Тестовый", department: "Второе отделение", specialization: "Массаж", structureManual: true },
  dismissed: { name: "Уволенный Специалист Тестовый", department: "Первое отделение", specialization: "Консультации", structureManual: true, dismissed: true },
};
DB.settings.departments = { "Первое отделение": ["Консультации", "Диагностика"], "Второе отделение": ["Массаж"] };
DB.settings.departmentUsesSpecializations = { "Первое отделение": true, "Второе отделение": true };
DB.settings.depts = { "По умолчанию": defaultProfile(), "Консультации": defaultProfile(),
  "Диагностика": defaultProfile(), "Массаж": defaultProfile() };
DB.settings.departmentProfiles = { "Первое отделение": defaultProfile(), "Второе отделение": defaultProfile() };
const previous = "2026-10", current = "2026-11", future = "2026-12";
for (const month of [previous, current, future]) {
  const entry = emptyMonth();
  for (const id of Object.keys(DB.doctors)) entry.vyrabotka[id] = {};
  DB.months[month] = entry;
}
DB.dynamicNotes = {
  "doctor|2026-10|first": "Сопоставить выручку и число визитов. Нужна повторная запись. Синтетический Пациент — персональная строка.",
  "doctor|2026-11|first": { format: "rich-v1", html: "<b>Отметка</b>", text: "Рост выручки на фоне среднего чека. Следить за возвращаемостью." },
  "doctor|2026-11|second": "Проверить свободные окна в расписании.",
  "doctor|2026-11|third": "Стоит отследить свободные окна в расписании.",
  "doctor|2026-11|dismissed": "Проверить загрузку расписания и отзывы.",
  "doctor|2026-12|first": "Рейтинг и отзывы.",
  "doctor|2026-12|second": "Новые отзывы площадок.",
  "doctor|2026-10|second": "Проверить свободные окна в расписании.",
};
const makeMetrics = (sales, visits, busyMin, normaMin, avgRating, reviews) => ({
  econ: {sales}, traffic: {visits}, loyalty: {sched: {busyMin, normaMin, pct: busyMin / normaMin * 100}},
  rep: {avgRating, reviews},
});
const previousFirst = makeMetrics(100000, 50, 400, 800, 4.7, 4);
const currentFirst = makeMetrics(120000, 60, 480, 1000, 4.8, 0);
const previousSecond = makeMetrics(40000, 25, 300, 1000, 4.2, 1);
const currentSecond = makeMetrics(80000, 25, 500, 1000, 4.3, 5);
const prepared = { metrics: new Map([
  [JSON.stringify(["first", previous]), previousFirst],
  [JSON.stringify(["first", current]), currentFirst],
  [JSON.stringify(["second", previous]), previousSecond],
  [JSON.stringify(["second", current]), currentSecond],
  [JSON.stringify(["third", current]), makeMetrics(900000, 300, 800, 1000, 5, 9)],
]) };
const selections = {
  doctor: { periodKey: current, scopeType: "doctor", scopeId: "first" },
  department: { periodKey: current, scopeType: "department", scopeId: "Первое отделение" },
  specialization: { periodKey: current, scopeType: "specialization", scopeId: "Консультации" },
};
computeMetrics = () => { throw new Error("Готовые расчёты не должны вычисляться повторно"); };
`, context);
  return context;
}

function get(context, expression) {
  return JSON.parse(JSON.stringify(vm.runInContext(expression, context)));
}

test("the leadership conclusion uses current prepared figures and scoped, nonverbatim patterns in saved physician notes", () => {
  const context = leadershipContext();
  const department = get(context, "buildLeadershipConclusion(selections.department, {prepared})");
  assert.match(department.summary, /Собственная выручка — 200\s000 ₽/u);
  assert.match(department.summary, /Загрузка расписания — 49%/u);
  assert.match(department.summary, /Изменения к предыдущему месяцу/u);
  assert.deepEqual(department.themes, [
    { label: "Связь выручки с визитами и средним чеком", count: 2 },
    { label: "Возвращаемость и повторная запись", count: 2 },
  ]);
  assert.doesNotMatch(JSON.stringify(department), /Синтетический Пациент|Проверить свободные окна|Новые отзывы площадок/u);

  const doctor = get(context, "buildLeadershipConclusion(selections.doctor, {prepared})");
  assert.match(doctor.summary, /Новые отзывы — 0\./u);
  assert.match(doctor.summary, /собственная выручка \+20%/u);
  const specialization = get(context, "buildLeadershipConclusion(selections.specialization, {prepared})");
  assert.match(specialization.summary, /Собственная выручка — 120\s000 ₽/u);
  assert.match(get(context, "buildLeadershipConclusion(selections.doctor, {prepared: null})").summary, /недостаточно данных/u);
  assert.equal(get(context, "buildLeadershipConclusion({...selections.doctor, scopeId:'dismissed'}, {prepared})"), null);

  vm.runInContext('viewerReportDoctorScope = new Set(["second"])', context);
  assert.equal(get(context, "buildLeadershipConclusion(selections.doctor, {prepared})"), null);
  assert.deepEqual(get(context, "leadershipConclusionSelections(current)").map(({ scopeId }) => scopeId),
    ["Первое отделение", "Диагностика", "second"]);
  const restricted = get(context, "buildLeadershipConclusion(selections.department, {prepared})");
  assert.match(restricted.summary, /Собственная выручка — 80\s000 ₽/u);
  assert.deepEqual(restricted.themes, []);
});

test("leadership comments survive reopening, stay separate from the physician narrative and roll back on failed saves", async () => {
  const context = leadershipContext();
  vm.runInContext(`
let accepted = true;
saveLocal = async change => {
  saved.push({ change, notes: { ...DB.dynamicNotes } });
  return accepted;
};
`, context);
  assert.equal(await vm.runInContext('saveLeadershipComment(selections.doctor, "  Руководитель согласовал план.  ")', context), true);
  assert.deepEqual(JSON.parse(JSON.stringify(context.saved[0].change)), { dynamicNotes: true });

  const reopened = leadershipContext();
  reopened.notes = JSON.parse(JSON.stringify(context.saved[0].notes));
  vm.runInContext("DB.dynamicNotes = notes", reopened);
  assert.equal(get(reopened, "buildLeadershipConclusion(selections.doctor, {prepared}).comment"), "Руководитель согласовал план.");
  assert.equal(get(reopened, "buildLeadershipConclusion(selections.department, {prepared}).comment"), "");
  assert.match(get(reopened, 'DB.dynamicNotes["doctor|2026-11|first"].text'), /Рост выручки/u);

  vm.runInContext("accepted = false", context);
  assert.equal(await vm.runInContext('saveLeadershipComment(selections.doctor, "Не записывается")', context), false);
  assert.equal(get(context, "buildLeadershipConclusion(selections.doctor, {prepared}).comment"), "Руководитель согласовал план.");
  vm.runInContext("accepted = true", context);
  assert.equal(await vm.runInContext('saveLeadershipComment(selections.doctor, "")', context), true);
  assert.equal(get(context, "buildLeadershipConclusion(selections.doctor, {prepared}).comment"), "");
});
