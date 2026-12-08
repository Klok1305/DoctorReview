"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const build = path.resolve(__dirname, "../build");
const scripts = ["app-core.js", "app-metrics.js", "cloud-report-data.js", "leadership-conclusions.js", "app-ui.js"];

function leadershipContext() {
  const context = vm.createContext({ window: { addEventListener() {} }, document: { addEventListener() {} },
    Intl, console, saved: [] });
  for (const script of scripts) vm.runInContext(fs.readFileSync(path.join(build, script), "utf8"), context, { filename: script });
  vm.runInContext(`
DB.doctors = {
  first: { name: "Первый Специалист Тестовый", department: "Первое отделение", specialization: "Консультации", structureManual: true },
  second: { name: "Второй Специалист Тестовый", department: "Первое отделение", specialization: "Диагностика", structureManual: true },
  third: { name: "Третий Специалист Тестовый", department: "Второе отделение", specialization: "Массаж", structureManual: true },
  fourth: { name: "Четвёртый Специалист Тестовый", department: "Первое отделение", specialization: "Консультации", structureManual: true },
  dismissed: { name: "Уволенный Специалист Тестовый", department: "Первое отделение", specialization: "Консультации", structureManual: true, dismissed: true },
};
DB.settings.departments = { "Первое отделение": ["Консультации", "Диагностика"], "Второе отделение": ["Массаж"] };
DB.settings.departmentUsesSpecializations = { "Первое отделение": true, "Второе отделение": true };
DB.settings.depts = { "По умолчанию": defaultProfile(), "Консультации": defaultProfile(),
  "Диагностика": defaultProfile(), "Массаж": defaultProfile() };
const previous = "2026-10", current = "2026-11", future = "2026-12";
for (const month of [previous, current, future]) {
  const entry = emptyMonth();
  for (const id of Object.keys(DB.doctors)) entry.vyrabotka[id] = {};
  DB.months[month] = entry;
}
DB.dynamicNotes = {
  "doctor|2026-10|first": "По перенаправлениям часть назначений терялась до записи.",
  "doctor|2026-11|first": { format: "rich-v1", html: "<b>Отметка &amp; текст</b><br>По перенаправлениям стало лучше." },
  "doctor|2026-12|first": "Перенаправления у будущего месяца теста.",
  "doctor|2026-11|third": "Комментарий адресован другому врачу.",
  "doctor|2026-11|dismissed": "Комментарий уволенному врачу.",
};
const commentsByPeriod = { [current]: [
  { scopeType: "doctor", scopeId: "first", periodKey: current, blockKey: "doctor.appointments",
    bodyText: "Комментарий к назначениям.\\nЕщё одна строка.", status: "published" },
  { scopeType: "doctor", scopeId: "first", periodKey: current, blockKey: "doctor.overview",
    bodyText: "Архивный комментарий", status: "archived" },
] };
const selections = Object.fromEntries(leadershipConclusionSelections(current)
  .filter(entry => ["first", "Первое отделение", "Консультации"].includes(entry.scopeId))
  .map(entry => [entry.scopeType, entry]));
const firstNote = leadershipNoteKeys(selections.doctor);
const blockNote = leadershipNoteKeys(selections.doctor, "doctor.appointments");
const physicianConclusion = () => buildLeadershipConclusion(selections.doctor, commentsByPeriod);
`, context);
  return context;
}

function get(context, expression) {
  return JSON.parse(JSON.stringify(vm.runInContext(expression, context)));
}

test("one physician, specialization and department share a scoped roster and import full authored report comments", () => {
  const context = leadershipContext();
  assert.deepEqual(get(context, "selections.department.doctorIds"), ["second", "first", "fourth"]);
  assert.deepEqual(get(context, "selections.specialization.doctorIds"), ["first", "fourth"]);
  const doctor = get(context, "physicianConclusion()");
  assert.deepEqual(doctor.physicianNotes, [
    { blockKey: "", title: "Выводы и комментарии", text: "Отметка & текст\nПо перенаправлениям стало лучше.", comment: "" },
    { blockKey: "doctor.appointments", title: "Назначения и направления", text: "Комментарий к назначениям.\nЕщё одна строка.", comment: "" },
  ]);
  assert.deepEqual(get(context, 'leadershipConclusionSelections(current, new Set(["second", "dismissed"])).map(({ scopeId }) => scopeId)'),
    ["Первое отделение", "Диагностика", "second"]);
});

test("the leadership copy and supplement persist separately per report block and can be restored to the report", async () => {
  const context = leadershipContext();
  vm.runInContext(`
saveLocal = async change => {
  saved.push({ change, notes: { ...DB.dynamicNotes } });
  return true;
};
DB.dynamicNotes[firstNote.commentKey] = "Старый комментарий руководству";
`, context);
  assert.equal(get(context, "physicianConclusion().physicianNotes[0].comment"), "Старый комментарий руководству");
  assert.equal(await vm.runInContext(`saveLeadershipFields([
    [firstNote.copyKey, "Уточнено для главврача"],
    [blockNote.commentKey, "Проверить назначения"],
  ])`, context), true);

  const reopened = leadershipContext();
  reopened.notes = JSON.parse(JSON.stringify(context.saved[0].notes));
  vm.runInContext("DB.dynamicNotes = notes", reopened);
  assert.equal(get(reopened, "physicianConclusion().physicianNotes[0].text"), "Уточнено для главврача");
  assert.equal(get(reopened, "physicianConclusion().physicianNotes[1].comment"), "Проверить назначения");
  assert.match(get(reopened, 'reportNarrativeText(DB.dynamicNotes["doctor|2026-11|first"])'), /Отметка & текст/u);
  assert.match(get(reopened, "commentsByPeriod[current][0].bodyText"), /Комментарий к назначениям/u);
  vm.runInContext('DB.dynamicNotes["doctor|2026-11|first"] = "Новый текст из отчёта"; saveLocal = async () => true;', reopened);
  assert.equal(get(reopened, "physicianConclusion().physicianNotes[0].text"), "Уточнено для главврача");
  assert.equal(await vm.runInContext("saveLeadershipFields([[firstNote.copyKey, undefined]])", reopened), true);
  assert.equal(get(reopened, "physicianConclusion().physicianNotes[0].text"), "Новый текст из отчёта");
  assert.equal(get(reopened, "physicianConclusion().physicianNotes[0].comment"), "Старый комментарий руководству");
});

test("failed leadership saves roll back before the next editor's snapshot is written", async () => {
  const context = leadershipContext();
  const results = await vm.runInContext(`
saveLocal = async () => {
  saved.push({ ...DB.dynamicNotes });
  return saved.length > 1;
};
Promise.all([
  saveLeadershipFields([[firstNote.copyKey, "Не записывается"], [firstNote.commentKey, "Тоже не записывается"]]),
  saveLeadershipFields([[blockNote.commentKey, "Остаётся"]]),
]);
`, context);
  assert.deepEqual([...results], [false, true]);
  assert.doesNotMatch(JSON.stringify(context.saved[1]), /не записывается/iu);
  assert.equal(get(context, "physicianConclusion().physicianNotes[1].comment"), "Остаётся");
});

test("referral dynamics use relevant dated observations from the selected and preceding months", () => {
  const context = leadershipContext();
  const trend = () => get(context, "physicianConclusion().summary");
  assert.match(trend(), /стало лучше.*Октябрь 2026.*Ноябрь 2026/u);
  assert.doesNotMatch(trend(), /будущего месяца/u);
  for (const [comment, expected] of [
    ["По перенаправлениям стало хуже.", "стало хуже"],
    ["Перенаправления остались на прежнем уровне.", "без изменений"],
    ["Нужно улучшить работу с перенаправлениями.", "недостаточно наблюдений"],
    ["По перенаправлениям стало лучше. Конверсия назначений снизилась.", "динамика неоднозначна"],
  ]) {
    context.observation = comment;
    vm.runInContext("DB.dynamicNotes[firstNote.copyKey] = observation", context);
    assert.match(trend(), new RegExp(`Перенаправления — ${expected}`, "u"));
  }
  vm.runInContext('delete DB.dynamicNotes["doctor|2026-10|first"]', context);
  assert.match(trend(), /недостаточно наблюдений/u);
});
