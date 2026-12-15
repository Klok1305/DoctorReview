"use strict";
/* ============================================================
 * ЯДРО: состояние, хранилище, утилиты, сопоставление ФИО
 * ============================================================ */

const APP_VERSION = 4;
const LS_KEY = "dpi_app_db_v1"; // ключ не меняем — миграция по полю version
const LS_NOTES_KEY = "dpi_app_dynamic_notes";
const PORTABLE_JSON_FORMAT = "klinvekt-portable-json";
const DESKTOP_API = window.desktopAPI || null;
let bundledXlsxSource = null;
let DESKTOP_STATE = null;
let desktopSnapshotNeeded = true;
const desktopSaveQueue = [];
let desktopWriterPromise = null;
let rendererImportMutation = null;
let desktopDataRevision = 0;
let browserSnapshotId = null;

function loadBundledLibrary(id, globalName) {
  if (globalThis[globalName]) return globalThis[globalName];
  const source = document.getElementById(id);
  if (!source) throw new Error(`Bundled library source is missing: ${id}`);
  if (id === "lib-xlsx") bundledXlsxSource = source.textContent;
  const script = document.createElement("script");
  script.textContent = source.textContent;
  document.head.appendChild(script);
  script.remove();
  source.remove();
  if (!globalThis[globalName]) throw new Error(`Bundled library failed to load: ${globalName}`);
  return globalThis[globalName];
}

const MONTH_NAMES = ["Январь","Февраль","Март","Апрель","Май","Июнь","Июль","Август","Сентябрь","Октябрь","Ноябрь","Декабрь"];

/* ============================================================
 * СХЕМА v3: у каждого отделения — свой ПРОФИЛЬ:
 *   нормативы сегментации · период первички · «экспертность»
 *   (аппараты ИЛИ услуги) · таксономия категорий · правила ·
 *   ручные переопределения номенклатуры · баллы и веса · подразделения.
 * Профиль наследует недостающие поля от «По умолчанию».
 * ============================================================ */

function defaultBenchmarks() {
  return {
    revenue: 3000000,   // ₽ продажи/мес (пусто = метрика не оценивается)
    avgCheck: 25000,    // ₽ средний чек на пациента
    schedLoad: 75,      // % занятость расписания
    pervichka: 40,      // % возвращаемость первички
    ownRecords: 10,     // собственные записи врача в 1С / все визиты за месяц, %
    courseIdx: 30,      // % курсовое лечение
    akbShare: 40,       // % активная база от всей базы
    riskShare: 25,      // % в зоне риска (МЕНЬШЕ = лучше)
    churn: 30,          // % потерянных от базы за 3 года (МЕНЬШЕ = лучше)
    hwShare: 35,        // % доля экспертной группы в выручке
    crossShare: 8,      // % доля выручки от перенаправлений
    nazConv: 30,        // % конверсия назначений
    rating: 4.8, nps: 70, reviews: 5,
  };
}
function defaultScoring() {
  return {
    weights: { v1: 15, v2: 25, v3: 25, v4: 10, v5: 20, v6: 5 },
    enabled: { v1: true, v2: true, v3: true, v4: true, v5: true, v6: false },
    benchmarks: defaultBenchmarks(),
  };
}

const REFERRAL_REVENUE_FIXED_TYPES = ["Товары", "Приемы", "Анализы"];

function defaultReferralRevenuePolicy() {
  return {
    mode: "all",
    includeTypes: { "Товары": true, "Приемы": true, "Анализы": true },
    includeExternalServices: true,
    includeUnassignedServices: false,
    excludedServiceDepartments: [],
  };
}

function externalReferralRevenuePolicy(excludedServiceDepartments = []) {
  return Object.assign(defaultReferralRevenuePolicy(), {
    mode: "external",
    excludedServiceDepartments: [...new Set(excludedServiceDepartments.map(value => String(value || "").trim()).filter(Boolean))],
  });
}

function normalizeReferralRevenuePolicy(raw) {
  const def = defaultReferralRevenuePolicy();
  const source = raw && typeof raw === "object" ? raw : {};
  const mode = ["all", "external", "custom"].includes(source.mode) ? source.mode : def.mode;
  const includeTypes = {};
  for (const type of REFERRAL_REVENUE_FIXED_TYPES) {
    includeTypes[type] = source.includeTypes && Object.prototype.hasOwnProperty.call(source.includeTypes, type)
      ? source.includeTypes[type] === true
      : def.includeTypes[type];
  }
  return {
    mode,
    includeTypes,
    includeExternalServices: source.includeExternalServices !== false,
    includeUnassignedServices: source.includeUnassignedServices === true,
    excludedServiceDepartments: [...new Set((Array.isArray(source.excludedServiceDepartments)
      ? source.excludedServiceDepartments : []).map(value => String(value || "").trim()).filter(Boolean))],
  };
}

/* Базовый (наследуемый) профиль отделения */
function defaultProfile() {
  return {
    // нормативы сегментации базы и курсового
    // A — фактическая общая база. Каждая группа B–F имеет собственные
    // настраиваемые пороги количества визитов и длительности.
    loyalVisits: 3, loyalM: 12,
    activeVisits: 3, activeM: 6,
    newRiskVisits: 2, newRiskM: 6,
    sleepVisits: 3, sleepM: 6,
    lostVisits: 2, lostM: 12,
    courseX: 4, courseM: 6, corePct: 80,
    pervichkaM: 3, // период возвращаемости первички для балла и динамики (мес)
    // «Экспертность» (Вектор 2): mode: devices | services | none
    expertise: {
      title: "Отслеживаемые услуги",
      mode: "services",
      group: "",            // группа таксономии, чья доля = «доля экспертных услуг» (пусто = сумма привязанных позиций)
      items: [],            // [{name, syn:[...], core:true}]
      rules: [],            // ручные привязки: [подстрока номенклатуры, имя позиции]
      hints: [],            // маркеры «похоже на экспертное, но не привязано»
    },
    // «Междисциплинарный подход» (Вектор 3): настраиваемые фокусы в отчёте «Назначения»
    crossFocus: {
      title: "Фокусы междисциплинарного подхода",
      items: [],            // [{name, syn:[...], core:true}]
      rules: [],            // ручные привязки: [подстрока назначения, имя фокуса]
    },
    // Какие выполненные направления входят в денежные показатели Вектора 3.
    // Группировка при этом всегда показывает полный состав «Выработки».
    referralRevenuePolicy: defaultReferralRevenuePolicy(),
    // таксономия категорий выручки: группа -> подгруппы
    groups: {
      "Приемы": [],
      "Процедуры": [],
      "Анализы": [],
      "Товары": ["Аптека и процедурка", "Косметика", "БАДы"],
      "Другие услуги": ["Прочие"],
    },
    // правила: [подстрока, группа, подгруппа, вид("товар"|"услуга"|"")]
    rules: [
      ["анализ", "Анализы", "", ""],
      ["взятие крови", "Анализы", "", ""],
      ["исследован", "Анализы", "", ""],
      ["прием", "Приемы", "", ""],
      ["консультац", "Приемы", "", ""],
      ["аптека", "Товары", "Аптека и процедурка", ""],
      ["введение препарата", "Товары", "Аптека и процедурка", ""],
      ["капельн", "Товары", "Аптека и процедурка", ""],
      ["косметика", "Товары", "Косметика", ""],
      ["бад", "Товары", "БАДы", "товар"],
      ["пищевая", "Товары", "БАДы", "товар"],
      ["процедур", "Процедуры", "", "услуга"],
    ],
    // ручные переопределения номенклатуры (редактор в настройках):
    // ключ = точное имя позиции (lower) -> {type, group, sub, expertItem}
    overrides: {},
    scoring: defaultScoring(),
    subdivisions: [],   // подразделения внутри отделения (УЗИ, Маммологи…)
    matchers: [],       // подстроки специализаций 1С, по которым врач попадает в отделение
  };
}

/* --- Готовые профили отделений (из шаблонов заведующей). ---
   Это стартовые настройки: всё редактируется в приложении. */
function profileCosmetology() {
  const p = defaultProfile();
  p.matchers = ["косметолог", "аппаратная косметология", "эстетист", "дермат"];
  p.expertise = {
    title: "Аппараты", mode: "devices", group: "Аппараты",
    items: [
      { name: "Альтера", syn: ["альтера", "ulthera"], core: true },
      { name: "Ультраформер", syn: ["ультраформер", "ультрафо", "ultraformer"], core: true },
      { name: "Хармони", syn: ["хармони", "harmony"], core: true },
      { name: "BBL", syn: ["bbl", "ббл"], core: true },
      { name: "Эксилис", syn: ["эксилис", "exilis", "cool flame"], core: true },
      { name: "Кутера", syn: ["кутера", "cutera"], core: true },
      { name: "Дека", syn: ["дека тач", "deka"], core: true },
      { name: "Пиксель/Эрайзер", syn: ["пиксель", "эрайзер", "pixel", "eraser"], core: false },
      { name: "Джет пил", syn: ["джет пил", "jet peel", "джетпил"], core: false },
      { name: "НИЛИ", syn: ["нили"], core: false },
      { name: "Микротоки", syn: ["микроток"], core: false },
    ],
    rules: [],
    hints: ["аппаратная косметология", "лазерн", "лазер ", "фракционн", "радиоволнов", "ультразвуков", "фотоомоложение", "ipl", "смас", "rf-лифтинг", "элос"],
  };
  p.groups = {
    "Аппараты": [],
    "Инъекции": ["Ботулинотерапия", "Контурная/биоревит./мезо", "Мелсмон", "Лаеннек", "Прочие инъекции"],
    "Накожные применения": [],
    "Приемы": [],
    "Анализы": [],
    "Товары": ["Аптека и процедурка", "Косметика", "Мелсмон (товар)", "БАДы"],
    "Другие услуги": ["Маски и пилинги", "Удаление", "Эпиляция", "Тело", "Прочие"],
  };
  p.rules = cosmetologyRules();
  return p;
}
function profileGynecology() {
  const p = defaultProfile();
  // Плановые наблюдения чаще имеют годовой цикл.
  p.activeM = 12;
  p.newRiskM = 12;
  p.sleepM = 18;
  p.lostM = 24;
  p.matchers = ["гинеколог"];
  p.expertise = {
    title: "Аппараты", mode: "devices", group: "Аппараты",
    items: [
      { name: "Ultra Femme", syn: ["ultra femme", "ультра фемм", "ultrafemme"], core: true },
      { name: "Дека", syn: ["дека", "deka"], core: true },
      { name: "Magic", syn: ["magic", "маджик"], core: true },
      { name: "НИЛИ", syn: ["нили"], core: true },
    ],
    rules: [],
    hints: ["лазерн", "радиоволнов", "аппаратн"],
  };
  p.groups = {
    "Приемы": [],
    "Аппараты": [],
    "Инъекции": ["Мелсмон", "Лаеннек", "Прочие инъекции"],
    "УЗИ": [],
    "Гинекологические процедуры": ["Кольпоскопия", "Пайпель", "Прочие"],
    "Анализы": ["Генетические", "Обычные"],
    "Товары": ["Аптека и процедурка", "Косметика", "БАДы"],
    "Другие услуги": ["Прочие"],
  };
  p.rules = [
    ["узи", "УЗИ", "", ""],
    ["кольпоскоп", "Гинекологические процедуры", "Кольпоскопия", ""],
    ["пайпель", "Гинекологические процедуры", "Пайпель", ""],
    ["гинеколог", "Гинекологические процедуры", "Прочие", "услуга"],
    ["генетич", "Анализы", "Генетические", ""],
    ["анализ", "Анализы", "Обычные", ""],
    ["взятие крови", "Анализы", "Обычные", ""],
    ["мэлсмон", "Инъекции", "Мелсмон", "услуга"],
    ["мелсмон", "Инъекции", "Мелсмон", "услуга"],
    ["лаеннек", "Инъекции", "Лаеннек", ""],
    ["лаенек", "Инъекции", "Лаеннек", ""],
    ["инъекц", "Инъекции", "Прочие инъекции", ""],
    ["введение препарата", "Инъекции", "Прочие инъекции", "услуга"],
    ["прием", "Приемы", "", ""],
    ["консультац", "Приемы", "", ""],
    ["аптека", "Товары", "Аптека и процедурка", ""],
    ["косметика", "Товары", "Косметика", ""],
    ["бад", "Товары", "БАДы", "товар"],
  ];
  return p;
}
function profileSurgery() {
  const p = defaultProfile();
  // Для эпизодической хирургической помощи удержание базы не является
  // универсально сопоставимым KPI; при необходимости вектор можно включить вручную.
  p.scoring.enabled.v4 = false;
  p.matchers = ["хирург", "флеболог", "маммолог", "онкодермат", "дермотоонко"];
  p.expertise = {
    title: "Аппаратные процедуры", mode: "services", group: "Аппаратные процедуры",
    items: [
      { name: "Кутера", syn: ["кутера", "cutera"], core: true },
      { name: "Склеротерапия", syn: ["склеротерап"], core: true },
      { name: "ВАБ", syn: ["ваб", "вакуумная аспирац"], core: true },
    ],
    rules: [],
    hints: [],
  };
  p.groups = {
    "Приемы": [],
    "Аппаратные процедуры": [],
    "Дерматологические процедуры": ["Дермотоонкология", "Косметология"],
    "УЗИ": [],
    "Маммология процедуры": [],
    "Процедурный": [],
    "Анализы": [],
    "Товары": ["Аптека и процедурка", "Косметика", "БАДы"],
    "Другие услуги": ["Прочие"],
  };
  p.rules = [
    ["дермотоонко", "Дерматологические процедуры", "Дермотоонкология", ""],
    ["косметология процедуры", "Дерматологические процедуры", "Косметология", ""],
    ["узи", "УЗИ", "", ""],
    ["маммолог", "Маммология процедуры", "", "услуга"],
    ["мэлсмон", "Процедурный", "", "услуга"],
    ["мелсмон", "Процедурный", "", "услуга"],
    ["введение препарата", "Процедурный", "", "услуга"],
    ["процедурный кабинет", "Процедурный", "", ""],
    ["капельн", "Процедурный", "", "услуга"],
    ["анализ", "Анализы", "", ""],
    ["взятие крови", "Анализы", "", ""],
    ["прием", "Приемы", "", ""],
    ["консультац", "Приемы", "", ""],
    ["аптека", "Товары", "Аптека и процедурка", ""],
    ["косметика", "Товары", "Косметика", ""],
    ["бад", "Товары", "БАДы", "товар"],
  ];
  return p;
}
function profileTherapy() {
  const p = defaultProfile();
  p.matchers = ["терап", "эндокрин", "кардио", "невролог", "гастро", "психиат", "уролог"];
  p.expertise = {
    title: "Диагностика и процедуры", mode: "services", group: "",
    items: [
      { name: "УЗИ", syn: ["узи"], core: true },
      { name: "ЭхоКГ", syn: ["эхокг", "эхо-кг", "эхокардиограф"], core: true },
      { name: "Велоэргометрия", syn: ["велоэргометр"], core: true },
      { name: "Биоимпеданс", syn: ["биоимпеданс"], core: true },
      { name: "Ботулинотерапия", syn: ["ботулин", "диспорт", "ксеомин", "миотокс"], core: true },
      { name: "Бруксизм", syn: ["бруксизм"], core: true },
    ],
    rules: [],
    hints: [],
  };
  p.groups = {
    "Приемы": [],
    "Функциональная диагностика": ["УЗИ", "ЭхоКГ", "Велоэргометрия", "Прочая ФД"],
    "Неврологические процедуры": ["Ботулинотерапия", "Бруксизм", "Прочие"],
    "Анализы": [],
    "Товары": ["Аптека и процедурка", "Косметика", "БАДы"],
    "Другие услуги": ["Прочие"],
  };
  p.rules = [
    ["эхокг", "Функциональная диагностика", "ЭхоКГ", ""],
    ["велоэргометр", "Функциональная диагностика", "Велоэргометрия", ""],
    ["узи", "Функциональная диагностика", "УЗИ", ""],
    ["экг", "Функциональная диагностика", "Прочая ФД", ""],
    ["холтер", "Функциональная диагностика", "Прочая ФД", ""],
    ["спирометр", "Функциональная диагностика", "Прочая ФД", ""],
    ["биоимпеданс", "Функциональная диагностика", "Прочая ФД", ""],
    ["бруксизм", "Неврологические процедуры", "Бруксизм", ""],
    ["ботулин", "Неврологические процедуры", "Ботулинотерапия", ""],
    ["анализ", "Анализы", "", ""],
    ["взятие крови", "Анализы", "", ""],
    ["прием", "Приемы", "", ""],
    ["консультац", "Приемы", "", ""],
    ["аптека", "Товары", "Аптека и процедурка", ""],
    ["введение препарата", "Товары", "Аптека и процедурка", "услуга"],
    ["капельн", "Товары", "Аптека и процедурка", ""],
    ["косметика", "Товары", "Косметика", ""],
    ["бад", "Товары", "БАДы", "товар"],
  ];
  return p;
}
function profilePhysiotherapy() {
  const p = defaultProfile();
  // Курсовые услуги предполагают более короткий цикл возврата.
  p.loyalVisits = 4;
  p.sleepVisits = 4;
  p.activeM = 3;
  p.newRiskM = 3;
  p.sleepM = 4;
  p.lostM = 6;
  p.matchers = ["физио", "массаж", "остеопат", "реабилит", "мануальн"];
  p.expertise = {
    title: "Аппараты", mode: "devices", group: "Аппараты",
    items: [
      { name: "Айкун", syn: ["айкун", "icoone"], core: true },
      { name: "Эксилис", syn: ["эксилис", "exilis", "cool flame"], core: true },
      { name: "Вангвиш", syn: ["вангвиш", "vanquish"], core: true },
      { name: "УВТ", syn: ["увт", "ударно-волнов"], core: true },
      { name: "Эмскальпт", syn: ["эмскальпт", "emsculpt"], core: true },
      { name: "НИЛИ", syn: ["нили"], core: true },
      { name: "Прессотерапия", syn: ["прессотерап"], core: true },
      { name: "Сопрано", syn: ["сопрано", "soprano"], core: true },
    ],
    rules: [],
    hints: ["аппаратн", "лазерн"],
  };
  p.groups = {
    "Приемы": [],
    "Аппараты": [],
    "Ручные процедуры": ["Массаж", "Юмейхо", "Кинезиотейпирование", "Остеопатия", "Уходовые", "Прочие"],
    "Накожные применения": [],
    "Анализы": [],
    "Товары": ["Аптека и процедурка", "Косметика", "БАДы"],
    "Другие услуги": ["Прочие"],
  };
  p.rules = [
    ["массаж", "Ручные процедуры", "Массаж", ""],
    ["юмейхо", "Ручные процедуры", "Юмейхо", ""],
    ["кинезиотейп", "Ручные процедуры", "Кинезиотейпирование", ""],
    ["кинейзотейп", "Ручные процедуры", "Кинезиотейпирование", ""],
    ["остеопат", "Ручные процедуры", "Остеопатия", ""],
    ["уход", "Ручные процедуры", "Уходовые", "услуга"],
    ["пдрн", "Накожные применения", "", ""],
    ["накожн", "Накожные применения", "", ""],
    ["анализ", "Анализы", "", ""],
    ["прием", "Приемы", "", ""],
    ["консультац", "Приемы", "", ""],
    ["аптека", "Товары", "Аптека и процедурка", ""],
    ["косметика", "Товары", "Косметика", ""],
    ["бад", "Товары", "БАДы", "товар"],
  ];
  p.referralRevenuePolicy = externalReferralRevenuePolicy(["Физиотерапия", "Косметология"]);
  return p;
}

const CLINIC_STRUCTURE_VERSION = 2;
const CARDIOLOGY_DIAGNOSTICS_DEPARTMENT = "Кардиология и Функциональная диагностика";
const CLINIC_DEPARTMENT_SPECS = Object.freeze({
  "Хирургия": ["Маммология", "Флебология"],
  "Терапия": ["Эндокринология", "Неврология", "Психотерапия"],
  "Косметология": ["Косметология", "Эстетисты"],
  "Физиотерапия": ["Специалисты по телу", "Остеопатия"],
  "Гинекология": ["Гинекология", "Урология"],
  [CARDIOLOGY_DIAGNOSTICS_DEPARTMENT]: ["Кардиология", "Функциональная диагностика"],
});

const CLINIC_DEPARTMENT_HEAD_SURNAMES = Object.freeze({
  [CARDIOLOGY_DIAGNOSTICS_DEPARTMENT]: "пан",
});

const CLINIC_DOCTOR_STRUCTURE = Object.freeze([
  { surnames: ["пудовкина", "чернигова", "гайнутдинова", "лушникова"], department: "Косметология", specialization: "Косметология" },
  { surnames: ["кожикина", "римашевская"], department: "Косметология", specialization: "Эстетисты" },
  { surnames: ["кузьменко", "лятифова", "бережная"], department: "Гинекология", specialization: "Гинекология" },
  { surnames: ["королева"], department: "Гинекология", specialization: "Урология" },
  { surnames: ["дубровская"], department: "Хирургия", specialization: "Флебология" },
  { surnames: ["самсонова", "никифорова"], department: "Хирургия", specialization: "Маммология" },
  { surnames: ["перцхелия"], department: CARDIOLOGY_DIAGNOSTICS_DEPARTMENT, specialization: "Функциональная диагностика" },
  { surnames: ["бузина", "гоголева", "мановицкая", "жуйков"], department: "Терапия", specialization: "Эндокринология" },
  { surnames: ["пан", "провоторова", "провторова", "ахильгова"], department: CARDIOLOGY_DIAGNOSTICS_DEPARTMENT, specialization: "Кардиология" },
  { surnames: ["федроов", "федоров"], department: "Терапия", specialization: "Неврология" },
  { surnames: ["кузьменков"], department: "Терапия", specialization: "Психотерапия" },
]);

const CLINIC_STAFF = Object.freeze([
  "Пудовкина", "Чернигова", "Гайнутдинова", "Лушникова", "Кожикина", "Римашевская",
  "Кузьменко", "Лятифова", "Бережная", "Королева", "Дубровская", "Самсонова", "Никифорова", "Перцхелия",
  "Бузина", "Гоголева", "Мановицкая", "Жуйков", "Пан", "Провоторова", "Ахильгова", "Федроов", "Кузьменков",
]);

function defaultDoctors() {
  const doctors = {};
  CLINIC_STAFF.forEach((name, index) => {
    const displayName = name === "Пан" ? "Пан Константин Александрович" : name;
    doctors[`clinic_${String(index + 1).padStart(2, "0")}`] = {
      name: displayName,
      aliases: name === "Федроов" ? ["Федоров"]
        : (name === "Пан" ? ["Пан"] : (name === "Провоторова" ? ["Провторова"] : [])),
    };
  });
  return doctors;
}

function clinicDepartmentHeadDoctorIds(doctors) {
  const entries = Object.entries(doctors || {});
  const result = {};
  for (const [departmentName, surname] of Object.entries(CLINIC_DEPARTMENT_HEAD_SURNAMES)) {
    const match = entries.find(([, doctor]) => [doctor.name, ...((doctor && doctor.aliases) || [])]
      .some(name => fioTokens(name).includes(surname)));
    if (match) result[departmentName] = match[0];
  }
  return result;
}

function ensureClinicDoctors() {
  if (!DB.doctors || typeof DB.doctors !== "object") DB.doctors = {};
  let added = false;
  const knownNames = doctor => [doctor.name, ...(doctor.aliases || [])].map(name => fioTokens(name)[0]).filter(Boolean);
  for (const [suggestedId, staff] of Object.entries(defaultDoctors())) {
    const surnameVariants = new Set(knownNames(staff));
    const exists = Object.values(DB.doctors).some(doctor => knownNames(doctor).some(surname => surnameVariants.has(surname)));
    if (exists) continue;
    let id = suggestedId;
    let suffix = 2;
    while (DB.doctors[id]) id = `${suggestedId}_${suffix++}`;
    DB.doctors[id] = staff;
    added = true;
  }
  return added;
}

function cloneProfile(profile, matchers) {
  const copy = JSON.parse(JSON.stringify(profile));
  if (matchers) copy.matchers = matchers.slice();
  return copy;
}

function clinicSpecializationProfiles() {
  const esthetists = cloneProfile(profileCosmetology(), ["эстетист"]);
  esthetists.referralRevenuePolicy = externalReferralRevenuePolicy(["Физиотерапия", "Косметология"]);
  esthetists.inheritReferralRevenuePolicy = false;
  const profiles = {
    "По умолчанию": defaultProfile(),
    "Маммология": cloneProfile(profileSurgery(), ["маммолог", "онкодермат", "дермотоонко"]),
    "Флебология": cloneProfile(profileSurgery(), ["флеболог"]),
    "Эндокринология": cloneProfile(profileTherapy(), ["эндокрин"]),
    "Кардиология": cloneProfile(profileTherapy(), ["кардио"]),
    "Функциональная диагностика": cloneProfile(profileTherapy(), ["функциональн", "узд", "узи", "ультразвуков", "эхокг", "экг", "холтер"]),
    "Неврология": cloneProfile(profileTherapy(), ["невролог"]),
    "Психотерапия": cloneProfile(profileTherapy(), ["психотерап", "психиат"]),
    "Косметология": cloneProfile(profileCosmetology(), ["косметолог", "дермат"]),
    "Эстетисты": esthetists,
    "Специалисты по телу": cloneProfile(profilePhysiotherapy(), ["массаж", "реабилит", "специалист по телу", "физио"]),
    "Остеопатия": cloneProfile(profilePhysiotherapy(), ["остеопат", "мануальн"]),
    "Гинекология": cloneProfile(profileGynecology(), ["гинеколог", "акушер"]),
    "Урология": cloneProfile(profileTherapy(), ["уролог"]),
  };
  for (const [name, profile] of Object.entries(profiles)) {
    if (name !== "По умолчанию") {
      profile.inheritGoals = true;
      if (profile.inheritReferralRevenuePolicy == null) profile.inheritReferralRevenuePolicy = true;
    }
  }
  return profiles;
}

function clinicDepartmentProfiles() {
  const therapy = profileTherapy();
  therapy.matchers = therapy.matchers.filter(matcher => !["уролог", "кардио"].includes(matcher));
  const gynecology = profileGynecology();
  gynecology.matchers = [...gynecology.matchers, "уролог"];
  const cardiologyDiagnostics = profileTherapy();
  cardiologyDiagnostics.matchers = ["кардио", "функциональн", "узд", "узи", "ультразвуков", "эхокг", "экг", "холтер"];
  return {
    "Хирургия": profileSurgery(),
    "Терапия": therapy,
    "Косметология": profileCosmetology(),
    "Физиотерапия": profilePhysiotherapy(),
    "Гинекология": gynecology,
    [CARDIOLOGY_DIAGNOSTICS_DEPARTMENT]: cardiologyDiagnostics,
  };
}

function knownDoctorStructure(rawName) {
  const tokens = new Set(fioTokens(rawName));
  return CLINIC_DOCTOR_STRUCTURE.find(rule => rule.surnames.some(surname => tokens.has(surname))) || null;
}

function defaultSettings() {
  return {
    showScores: true,
    weightsV: 4, // версия схемы (v3-профили)
    structureV: CLINIC_STRUCTURE_VERSION,
    departments: JSON.parse(JSON.stringify(CLINIC_DEPARTMENT_SPECS)),
    departmentProfiles: clinicDepartmentProfiles(),
    departmentUsesSpecializations: {
      "Хирургия": true,
      "Терапия": true,
      "Косметология": true,
      "Физиотерапия": true,
      "Гинекология": true,
      [CARDIOLOGY_DIAGNOSTICS_DEPARTMENT]: true,
    },
    departmentHeadDoctorIds: clinicDepartmentHeadDoctorIds(defaultDoctors()),
    interdisciplinaryHomeDepartments: {},
    interdisciplinaryGroupDepartments: {},
    referralRevenuePolicyV: 1,
    depts: clinicSpecializationProfiles(),
  };
}

/* Верхний уровень структуры клиники.
 * settings.departments: отделение -> дочерние специализации.
 * settings.departmentProfiles: собственные настройки отделений.
 * settings.depts оставлено как хранилище профилей специализаций для совместимости. */
function departmentGroups() {
  const known = Object.keys((DB.settings && DB.settings.depts) || {}).filter(name => name !== "По умолчанию");
  const configured = (DB.settings && DB.settings.departments && typeof DB.settings.departments === "object" && !Array.isArray(DB.settings.departments))
    ? DB.settings.departments : {};
  const result = {};
  const assigned = new Set();
  const profileNames = Object.keys((DB.settings && DB.settings.departmentProfiles) || {});
  const departmentNames = [...new Set([...Object.keys(configured), ...profileNames])];
  for (const name of departmentNames) {
    const values = configured[name];
    const cleanName = String(name || "").trim();
    if (!cleanName) continue;
    const specs = [];
    for (const value of (Array.isArray(values) ? values : [])) {
      const spec = String(value || "").trim();
      if (!known.includes(spec) || assigned.has(spec)) continue;
      assigned.add(spec);
      specs.push(spec);
    }
    result[cleanName] = specs;
  }
  const unassigned = known.filter(v => !assigned.has(v));
  if (unassigned.length) result["Без отделения"] = [...new Set([...(result["Без отделения"] || []), ...unassigned])];
  if (!Object.keys(result).length) result["Общее отделение"] = [];
  return result;
}

/* Домашнее отделение задаётся один раз для точной строки номенклатуры или
 * фокуса Вектора 3 и действует во всех профилях. Ключ нормализован, чтобы
 * регистр названия не создавал несколько настроек одной и той же услуги. */
function interdisciplinaryServiceKey(name) {
  return String(name || "").trim().toLocaleLowerCase("ru-RU");
}

function nomenclatureCodeKey(name) {
  const match = /\(([^()]*)\)\s*$/.exec(String(name || ""));
  if (!match || !/\d/.test(match[1])) return "";
  return match[1].replace(/\s+/g, "").toLocaleUpperCase("ru-RU");
}

function nomenclatureMatchKeys(name) {
  const source = String(name || "").replace(/\s+/g, " ").trim();
  const code = nomenclatureCodeKey(source);
  const exact = source.toLocaleLowerCase("ru-RU");
  const withoutCode = source.replace(/\s*\([^()]*\)\s*$/, "").trim().toLocaleLowerCase("ru-RU");
  return [...new Set([
    code ? `code:${code}` : "",
    exact ? `exact:${exact}` : "",
    withoutCode ? `name:${withoutCode}` : "",
  ].filter(Boolean))];
}

function interdisciplinaryServiceConfigKeys(name) {
  return [...new Set([
    ...nomenclatureMatchKeys(name).map(interdisciplinaryServiceKey),
    interdisciplinaryServiceKey(name),
  ].filter(Boolean))];
}

function interdisciplinaryServiceStorageKey(name) {
  return interdisciplinaryServiceConfigKeys(name)[0] || "";
}

function interdisciplinaryHomeDepartment(focus) {
  const focusName = focus && typeof focus === "object" ? focus.name : focus;
  const configured = (DB.settings && DB.settings.interdisciplinaryHomeDepartments) || {};
  let configuredValue = "";
  for (const key of interdisciplinaryServiceConfigKeys(focusName)) {
    if (configured[key]) { configuredValue = configured[key]; break; }
  }
  const value = String(configuredValue || (focus && focus.homeDepartment) || "").trim();
  return value && Object.prototype.hasOwnProperty.call(departmentGroups(), value) ? value : "";
}

function interdisciplinaryGroupKey(path) {
  return (Array.isArray(path) ? path : [])
    .map(value => String(value || "").replace(/\s+/g, " ").trim().toLocaleLowerCase("ru-RU"))
    .filter(Boolean)
    .join("\u001f");
}

function interdisciplinaryGroupDepartment(path) {
  const parts = (Array.isArray(path) ? path : []).map(value => String(value || "").trim()).filter(Boolean);
  const configured = (DB.settings && DB.settings.interdisciplinaryGroupDepartments) || {};
  for (let length = parts.length; length > 0; length--) {
    const departmentName = String(configured[interdisciplinaryGroupKey(parts.slice(0, length))] || "").trim();
    if (departmentName && Object.prototype.hasOwnProperty.call(departmentGroups(), departmentName)) return departmentName;
  }
  return "";
}

function resolvedInterdisciplinaryHomeDepartment(nomenclatureName, focus, groupPath) {
  return interdisciplinaryHomeDepartment(nomenclatureName)
    || interdisciplinaryGroupDepartment(groupPath)
    || interdisciplinaryHomeDepartment(focus);
}

function departmentUsesSpecializations(name) {
  const flags = (DB.settings && DB.settings.departmentUsesSpecializations) || {};
  return flags[name] === true;
}

function departmentForSpecialization(specName) {
  for (const [name, specs] of Object.entries(departmentGroups())) {
    if (specs.includes(specName)) return name;
  }
  return null;
}

function departmentSpecializations(name) {
  const groups = departmentGroups();
  const effective = deptName => {
    const specs = groups[deptName] || [];
    return departmentUsesSpecializations(deptName) ? [...new Set([deptName, ...specs])] : [deptName];
  };
  if (!name || name === "all") return [...new Set(Object.keys(groups).flatMap(effective))];
  return effective(name);
}

function mergeMetricProfile(base, own) {
  if (!own || own === base) return base;
  const merged = Object.assign({}, base, own);
  merged.expertise = Object.assign({}, base.expertise, own.expertise || {});
  merged.crossFocus = Object.assign({}, base.crossFocus, own.crossFocus || {});
  merged.referralRevenuePolicy = normalizeReferralRevenuePolicy(own.referralRevenuePolicy || base.referralRevenuePolicy);
  merged.scoring = {
    weights: Object.assign({}, base.scoring.weights, (own.scoring || {}).weights || {}),
    enabled: Object.assign({}, base.scoring.enabled, (own.scoring || {}).enabled || {}),
    benchmarks: Object.assign({}, base.scoring.benchmarks, (own.scoring || {}).benchmarks || {}),
  };
  return merged;
}

function specializationProfile(parentName, specializationName) {
  const base = departmentProfile(parentName);
  const own = specializationName && DB.settings.depts ? DB.settings.depts[specializationName] : null;
  const merged = mergeMetricProfile(base, own || base);
  if (own && own.inheritReferralRevenuePolicy === true) {
    merged.referralRevenuePolicy = normalizeReferralRevenuePolicy(base.referralRevenuePolicy);
  }
  if (!own || own.inheritGoals !== true) return merged;
  merged.scoring.benchmarks = Object.assign({}, base.scoring.benchmarks);
  return merged;
}

function departmentProfile(deptName) {
  const profiles = (DB.settings && DB.settings.departmentProfiles) || {};
  const fallback = ((DB.settings && DB.settings.depts) || {})["По умолчанию"] || defaultProfile();
  const own = deptName && profiles[deptName] ? profiles[deptName] : null;
  return mergeMetricProfile(fallback, own || fallback);
}

/* Полный профиль: специализация хранит свои нормативы/веса и при необходимости наследует цели отделения. */
function deptProfile(profileName) {
  const specializations = (DB.settings && DB.settings.depts) || {};
  const own = profileName && specializations[profileName] ? specializations[profileName] : null;
  const parent = departmentForSpecialization(profileName);
  if (parent && own) return specializationProfile(parent, profileName);
  const departments = (DB.settings && DB.settings.departmentProfiles) || {};
  if (profileName && departments[profileName]) return departmentProfile(profileName);
  const base = specializations["По умолчанию"] || defaultProfile();
  return mergeMetricProfile(base, own || base);
}

function profileMatchesJob(profile, jobText) {
  const hay = String(jobText || "").toLowerCase();
  return hay && (profile.matchers || []).some(m => hay.includes(String(m).toLowerCase()));
}

/* Отделение врача: ручной выбор -> старая связь -> должность -> резервное отделение. */
function resolvedDepartmentName(docId) {
  const doc = DB.doctors[docId];
  const groups = departmentGroups();
  if (!doc) return "Не распределено";
  if (!doc.structureManual) {
    const known = knownDoctorStructure(doc.name);
    if (known && groups[known.department]) return known.department;
  }
  if (doc.department && groups[doc.department]) return doc.department;
  if (doc.dept && groups[doc.dept]) return doc.dept;
  for (const candidate of [doc.specialization, doc.dept]) {
    const parent = candidate ? departmentForSpecialization(candidate) : null;
    if (parent) return parent;
  }
  for (const [deptName, specs] of Object.entries(groups)) {
    for (const specName of specs) {
      const p = DB.settings.depts[specName];
      if (p && profileMatchesJob(p, doc.spec)) return deptName;
    }
    if (profileMatchesJob(departmentProfile(deptName), doc.spec)) return deptName;
  }
  return "Не распределено";
}

/* Специализация применяется только когда она включена у выбранного отделения. */
function resolvedSpecializationName(docId) {
  const doc = DB.doctors[docId];
  if (!doc) return null;
  const departmentName = resolvedDepartmentName(docId);
  if (!departmentUsesSpecializations(departmentName)) return null;
  const specs = departmentGroups()[departmentName] || [];
  if (!doc.structureManual) {
    const known = knownDoctorStructure(doc.name);
    if (known && known.department === departmentName && specs.includes(known.specialization)) return known.specialization;
  }
  for (const candidate of [doc.specialization, doc.dept]) {
    if (candidate && specs.includes(candidate)) return candidate;
  }
  for (const specName of specs) {
    const p = DB.settings.depts[specName];
    if (p && profileMatchesJob(p, doc.spec)) return specName;
  }
  return null;
}

/* Историческое имя функции: теперь возвращает эффективный профиль врача. */
function resolvedDeptName(docId) {
  return resolvedSpecializationName(docId) || resolvedDepartmentName(docId);
}

function doctorStructureLabel(docId) {
  const departmentName = resolvedDepartmentName(docId);
  const specializationName = resolvedSpecializationName(docId);
  return specializationName ? `${departmentName} · ${specializationName}` : departmentName;
}

function doctorMetricSettingsFromProfile(profile) {
  return {
    scoring: {
      benchmarks: Object.assign({}, profile.scoring.benchmarks),
    },
  };
}

function profileForDoctor(docId) {
  const departmentName = resolvedDepartmentName(docId);
  const specializationName = resolvedSpecializationName(docId);
  const base = specializationName ? specializationProfile(departmentName, specializationName) : departmentProfile(departmentName);
  const doc = DB.doctors[docId];
  const own = doc && doc.metricSettings;
  if (!own || typeof own !== "object") return base;
  const merged = Object.assign({}, base);
  const ownScoring = own.scoring || {};
  merged.scoring = {
    weights: Object.assign({}, base.scoring.weights),
    enabled: Object.assign({}, base.scoring.enabled),
    benchmarks: Object.assign({}, base.scoring.benchmarks, ownScoring.benchmarks || {}),
  };
  return merged;
}

/* палитра групп: закреплена за позицией группы в таксономии отделения */
const GROUP_PALETTE = ["#2563eb", "#7c3aed", "#059669", "#d97706", "#0d9488", "#db2777", "#94a3b8", "#9333ea", "#65a30d", "#dc2626", "#0891b2", "#64748b"];
function groupColor(profile, group) {
  const order = Object.keys(profile.groups);
  const i = order.indexOf(group);
  return GROUP_PALETTE[(i >= 0 ? i : order.length) % GROUP_PALETTE.length];
}

function cosmetologyRules() {
  return [
    // Инъекции
    ["ботулинотерап", "Инъекции", "Ботулинотерапия", ""],
    ["диспорт", "Инъекции", "Ботулинотерапия", ""],
    ["ксеомин", "Инъекции", "Ботулинотерапия", ""],
    ["релатокс", "Инъекции", "Ботулинотерапия", ""],
    ["лантокс", "Инъекции", "Ботулинотерапия", ""],
    ["миотокс", "Инъекции", "Ботулинотерапия", ""],
    ["ботокс", "Инъекции", "Ботулинотерапия", ""],
    ["лаеннек", "Инъекции", "Лаеннек", ""],
    ["лаенек", "Инъекции", "Лаеннек", ""],
    ["мэлсмон", "Товары", "Мелсмон (товар)", "товар"],
    ["мелсмон", "Товары", "Мелсмон (товар)", "товар"],
    ["мэлсмон", "Инъекции", "Мелсмон", ""],
    ["мелсмон", "Инъекции", "Мелсмон", ""],
    ["плацентарн", "Инъекции", "Мелсмон", ""],
    ["контурная пластика", "Инъекции", "Контурная/биоревит./мезо", ""],
    ["контурной пластики", "Инъекции", "Контурная/биоревит./мезо", ""],
    ["биоревитализ", "Инъекции", "Контурная/биоревит./мезо", ""],
    ["биорепарац", "Инъекции", "Контурная/биоревит./мезо", ""],
    ["мезотерап", "Инъекции", "Контурная/биоревит./мезо", ""],
    ["мезо-", "Инъекции", "Контурная/биоревит./мезо", ""],
    ["мезоскальпт", "Инъекции", "Контурная/биоревит./мезо", ""],
    ["коллагенотерап", "Инъекции", "Контурная/биоревит./мезо", ""],
    ["коллост", "Инъекции", "Контурная/биоревит./мезо", ""],
    ["гиалуронидаза", "Инъекции", "Контурная/биоревит./мезо", ""],
    ["ферментная терапия", "Инъекции", "Контурная/биоревит./мезо", ""],
    ["энзимная терапия", "Инъекции", "Контурная/биоревит./мезо", ""],
    ["плазмотерап", "Инъекции", "Контурная/биоревит./мезо", ""],
    ["полимолочн", "Инъекции", "Контурная/биоревит./мезо", ""],
    ["микроигл", "Инъекции", "Контурная/биоревит./мезо", ""],
    ["канюля", "Инъекции", "Контурная/биоревит./мезо", ""],
    ["дипроспан", "Инъекции", "Прочие инъекции", ""],
    ["лонгидаза", "Инъекции", "Прочие инъекции", ""],
    ["инъекц", "Инъекции", "Прочие инъекции", ""],
    // Накожные применения (включая ПДРН — по шаблону заведующей)
    ["пдрн", "Накожные применения", "", ""],
    ["накожн", "Накожные применения", "", ""],
    ["нар. прим", "Накожные применения", "", ""],
    ["нар прим", "Накожные применения", "", ""],
    ["наруж. прим", "Накожные применения", "", ""],
    // Анализы
    ["анализ", "Анализы", "", ""],
    ["взятие крови", "Анализы", "", ""],
    ["ихла", "Анализы", "", ""],
    ["гематологическ", "Анализы", "", ""],
    ["диагностик", "Анализы", "", ""],
    // Приемы
    ["прием", "Приемы", "", ""],
    ["консультац", "Приемы", "", ""],
    // Товары и процедурка
    ["аптека", "Товары", "Аптека и процедурка", ""],
    ["процедурный кабинет", "Товары", "Аптека и процедурка", ""],
    ["процедуры введения", "Товары", "Аптека и процедурка", ""],
    ["введение препарата", "Товары", "Аптека и процедурка", ""],
    ["введения лекарств", "Товары", "Аптека и процедурка", ""],
    ["внутривен", "Товары", "Аптека и процедурка", ""],
    ["внутримышеч", "Товары", "Аптека и процедурка", ""],
    ["капельн", "Товары", "Аптека и процедурка", ""],
    ["косметика", "Товары", "Косметика", ""],
    ["бад", "Товары", "БАДы", "товар"],
    ["пищевая", "Товары", "БАДы", "товар"],
    ["концентрат пищевой", "Товары", "БАДы", ""],
    ["добавка к пище", "Товары", "БАДы", ""],
    // Другие услуги
    ["пилинг", "Другие услуги", "Маски и пилинги", "услуга"],
    ["маска", "Другие услуги", "Маски и пилинги", "услуга"],
    ["маски и пилинги", "Другие услуги", "Маски и пилинги", ""],
    ["демакияж", "Другие услуги", "Маски и пилинги", ""],
    ["чистка", "Другие услуги", "Маски и пилинги", "услуга"],
    ["уход", "Другие услуги", "Маски и пилинги", "услуга"],
    ["дмк ", "Другие услуги", "Маски и пилинги", "услуга"],
    ["удаление", "Другие услуги", "Удаление", ""],
    ["эпиляц", "Другие услуги", "Эпиляция", ""],
    ["массаж", "Другие услуги", "Тело", ""],
    ["водородотерап", "Другие услуги", "Прочие", ""],
  ];
}

let DB = {
  version: APP_VERSION,
  settings: defaultSettings(),
  doctors: defaultDoctors(),   // id -> {name, aliases:[], spec, department, specialization}
  months: {},    // 'YYYY-MM' -> {vyrabotka:{}, kb:{docId:{win:{...}}}, naznach:{docId:{slice:{...}}}, pervichka:{}, prostoy:{}, zapis:{}, manual6:{}}
  dynamicNotes: {}, // ручные пояснения к точкам роста и риска
  fileLog: [],
};

/* ---------- утилиты ---------- */

function fmtMoney(v) {
  if (v == null || isNaN(v)) return "—";
  return Math.round(v).toLocaleString("ru-RU") + " ₽";
}
function fmtNum(v, d = 0) {
  if (v == null || isNaN(v)) return "—";
  return v.toLocaleString("ru-RU", { maximumFractionDigits: d, minimumFractionDigits: 0 });
}
function fmtPct(v, d = 1) {
  if (v == null || isNaN(v)) return "—";
  return v.toLocaleString("ru-RU", { maximumFractionDigits: d }) + "%";
}
function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function monthLabel(key) {
  if (!key) return "—";
  const [y, m] = key.split("-").map(Number);
  return MONTH_NAMES[m - 1] + " " + y;
}
function parseRuNumber(v) {
  if (v == null || v === "") return null;
  if (typeof v === "number") return v;
  const s = String(v).replace(/ /g, "").replace(/\s/g, "").replace(",", ".");
  const n = parseFloat(s);
  return isNaN(n) ? null : n;
}
function parseHoursMin(v) {
  if (v == null || v === "") return null;
  if (typeof v === "number") return Math.round(v * 24 * 60);
  const s = String(v).replace(/\s/g, ""); // 1С группирует тысячи часов: «1 234:56».
  const m = s.match(/^(\d+):(\d{1,2})(?::\d{1,2})?$/);
  if (m) return parseInt(m[1]) * 60 + parseInt(m[2]);
  const n = parseRuNumber(s);
  return n == null ? null : Math.round(n * 60);
}
function minToHours(min) {
  if (min == null) return "—";
  return Math.floor(min / 60) + ":" + String(min % 60).padStart(2, "0");
}
function extractPeriod(text) {
  const m = String(text).match(/(\d{2})\.(\d{2})\.(\d{4})\s*[-–]\s*(\d{2})\.(\d{2})\.(\d{4})/);
  if (!m) return null;
  return { from: { d: +m[1], m: +m[2], y: +m[3] }, to: { d: +m[4], m: +m[5], y: +m[6] } };
}
function periodMonthKey(p) { return p.to.y + "-" + String(p.to.m).padStart(2, "0"); }
function periodMonths(p) { return (p.to.y - p.from.y) * 12 + (p.to.m - p.from.m) + 1; }
function daysInMonth(year, month) { return new Date(year, month, 0).getDate(); }
function isFullMonthPeriod(p) {
  if (!p || !p.from || !p.to) return false;
  if (p.from.m < 1 || p.from.m > 12 || p.to.m < 1 || p.to.m > 12) return false;
  if (p.from.d !== 1 || p.to.d !== daysInMonth(p.to.y, p.to.m)) return false;
  const fromIndex = p.from.y * 12 + p.from.m;
  const toIndex = p.to.y * 12 + p.to.m;
  return toIndex >= fromIndex;
}
function periodStr(p) {
  if (!p) return "—";
  const f = n => String(n).padStart(2, "0");
  return `${f(p.from.d)}.${f(p.from.m)}.${p.from.y} – ${f(p.to.d)}.${f(p.to.m)}.${p.to.y}`;
}
function prevMonthKey(monthKey, back = 1) {
  let [y, m] = monthKey.split("-").map(Number);
  m -= back;
  while (m <= 0) { m += 12; y--; }
  return y + "-" + String(m).padStart(2, "0");
}

/* ---------- ФИО ---------- */

function normFio(raw) {
  return String(raw || "")
    .replace(/\(.*?\)/g, " ")
    .replace(/[«»"']/g, " ")
    .replace(/\.{2,}\s*$/, "")
    .replace(/ё/gi, "е")
    .toLowerCase()
    .replace(/[^а-яa-z\- ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
function fioTokens(raw) {
  return normFio(raw).split(" ").filter(Boolean);
}
function tokenMatch(a, b) {
  if (a === b) return 1;
  const min = Math.min(a.length, b.length);
  if (min >= 4 && (a.startsWith(b) || b.startsWith(a))) return 0.9;
  return 0;
}
function fioScore(rawA, rawB) {
  const ta = fioTokens(rawA), tb = fioTokens(rawB);
  if (!ta.length || !tb.length) return 0;
  if (tokenMatch(ta[0], tb[0]) === 0) return 0;
  if (ta.length === 1 || tb.length === 1) return 0.9; // карточка штатного расписания содержит только фамилию
  const n = Math.min(ta.length, tb.length, 3);
  let sum = 0;
  for (let i = 0; i < n; i++) sum += tokenMatch(ta[i], tb[i]);
  return sum / Math.max(Math.min(ta.length, 3), Math.min(tb.length, 3));
}
function resolveDoctor(rawName) {
  const norm = normFio(rawName);
  if (!norm) return null;
  let bestId = null, bestScore = 0;
  for (const [id, doc] of Object.entries(DB.doctors)) {
    for (const alias of [doc.name, ...doc.aliases]) {
      const s = fioScore(alias, rawName);
      if (s > bestScore) { bestScore = s; bestId = id; }
    }
  }
  if (bestId && bestScore >= 0.85) {
    const doc = DB.doctors[bestId];
    const cleaned = cleanupFioDisplay(rawName);
    if (!doc.aliases.includes(cleaned) && cleaned !== doc.name) doc.aliases.push(cleaned);
    const tNew = fioTokens(cleaned).length, tOld = fioTokens(doc.name).length;
    if (tNew > tOld || (tNew === tOld && cleaned.length > doc.name.length)) doc.name = cleaned;
    return bestId;
  }
  const id = "d" + (Object.keys(DB.doctors).length + 1) + "_" + norm.split(" ")[0];
  DB.doctors[id] = { name: cleanupFioDisplay(rawName), aliases: [] };
  return id;
}
function cleanupFioDisplay(raw) {
  return String(raw).replace(/\.{2,}\s*$/, "").replace(/\s+/g, " ").trim();
}
function doctorName(id) {
  return DB.doctors[id] ? DB.doctors[id].name : "?";
}
function doctorIsEmployed(id) {
  return Boolean(DB.doctors[id]) && DB.doctors[id].dismissed !== true;
}

/* ---------- хранилище ---------- */

function emptyMonth() {
  return { vyrabotka: {}, kb: {}, naznach: {}, pervichka: {}, primaryPatients: {}, prostoy: {}, zapis: {}, manual6: {}, importedReports: {} };
}
function ensureMonth(key) {
  if (!DB.months[key]) DB.months[key] = emptyMonth();
  const m = DB.months[key];
  for (const k of ["vyrabotka", "kb", "naznach", "pervichka", "primaryPatients", "prostoy", "zapis", "manual6"]) {
    if (!m[k]) m[k] = {};
  }
  if (!m.importedReports || typeof m.importedReports !== "object" || Array.isArray(m.importedReports)) m.importedReports = {};
  return m;
}

function monthReportImported(month, reportType) {
  if (!month || !reportType) return false;
  if (month.importedReports && month.importedReports[reportType] === true) return true;
  // Старые базы не содержат отдельного признака импорта, но непустой слот
  // однозначно означает, что соответствующий отчёт уже загружался.
  const slot = month[reportType];
  return Boolean(slot && typeof slot === "object" && Object.keys(slot).length);
}

function setMonthReportImported(month, reportType, imported) {
  if (!month || !reportType) return;
  if (!month.importedReports || typeof month.importedReports !== "object" || Array.isArray(month.importedReports)) month.importedReports = {};
  if (imported) month.importedReports[reportType] = true;
  else delete month.importedReports[reportType];
}

/* Миграция базы: старые снимки обновляются без изменения исходных отчётов. */
function migrateDB(parsed) {
  if (!parsed || !parsed.months) return null;
  if (parsed.version === APP_VERSION || parsed.version === 3) {
    if (!parsed.dynamicNotes || typeof parsed.dynamicNotes !== "object") parsed.dynamicNotes = {};
    return parsed;
  }

  if (parsed.version === 2) {
    // данные не меняются; глобальные настройки v2 переносим в профили
    const old = parsed.settings || {};
    const def = defaultSettings();
    const settings = { showScores: old.showScores !== false, weightsV: def.weightsV, depts: def.depts };
    // косметологический профиль наследует ручные наработки v2
    const cosmo = settings.depts["Косметология"];
    if (Array.isArray(old.devices) && old.devices.length) {
      cosmo.expertise.items = old.devices.map(d => ({ name: d.name, syn: d.syn || [d.name.toLowerCase()], core: d.core !== false }));
    }
    if (Array.isArray(old.deviceRules)) cosmo.expertise.rules = old.deviceRules;
    if (Array.isArray(old.deviceHints) && old.deviceHints.length) cosmo.expertise.hints = old.deviceHints;
    if (Array.isArray(old.categoryRules) && old.categoryRules.length) cosmo.rules = old.categoryRules;
    if (old.benchmarks) {
      for (const dn of Object.keys(settings.depts)) {
        settings.depts[dn].scoring.benchmarks = Object.assign({}, defaultBenchmarks(), old.benchmarks);
      }
    }
    // нормативы отделений v2 (плоские) — в одноимённые профили
    for (const [dn, oldD] of Object.entries(old.depts || {})) {
      if (!settings.depts[dn]) settings.depts[dn] = Object.assign(defaultProfile(), { }); // новое отделение из v2
      const p = settings.depts[dn];
      for (const k of ["minVisits", "loyalVisits", "loyalM", "activeVisits", "activeM", "newRiskVisits", "newRiskM", "sleepVisits", "sleepM", "lostVisits", "lostM", "courseX", "courseM", "corePct"]) {
        if (oldD[k] != null) p[k] = oldD[k];
      }
      if (oldD.lostM == null && oldD.riskM != null) p.lostM = oldD.riskM;
      if (oldD.hasDevices === false) p.expertise = Object.assign({}, p.expertise, { mode: "none" });
    }
    return { version: APP_VERSION, settings, doctors: parsed.doctors || {}, months: parsed.months, dynamicNotes: parsed.dynamicNotes || {}, fileLog: parsed.fileLog || [] };
  }

  if (parsed.version === 1) {
    const migrated = {
      version: APP_VERSION,
      settings: defaultSettings(),
      doctors: parsed.doctors || {},
      months: {},
      dynamicNotes: parsed.dynamicNotes || {},
      fileLog: parsed.fileLog || [],
    };
    for (const [mk, m] of Object.entries(parsed.months)) {
      const nm = emptyMonth();
      for (const [docId, v] of Object.entries(m.vyrabotka || {})) {
        nm.vyrabotka[docId] = {
          period: v.period,
          items: (v.items || []).map(it => ({
            cat: it.cat, n: it.n,
            qOwn: it.f === "own" ? (it.q || 0) : 0,
            sOwn: it.f === "own" ? (it.s || 0) : 0,
            qRef: it.f === "ref" ? (it.q || 0) : 0,
            sRef: it.f === "ref" ? (it.s || 0) : 0,
            goods: 0,
          })),
        };
      }
      for (const [docId, kb] of Object.entries(m.kb || {})) {
        const win = String(kb.windowM || 12);
        nm.kb[docId] = {};
        nm.kb[docId][win] = { clients: kb.clients, period: kb.period };
      }
      nm.pervichka = m.pervichka || {};
      nm.primaryPatients = m.primaryPatients || {};
      nm.prostoy = m.prostoy || {};
      nm.zapis = m.zapis || {};
      nm.manual6 = m.manual6 || {};
      migrated.months[mk] = nm;
    }
    return migrated;
  }
  return null;
}

function normalizeProfileRecord(raw, inherited) {
  const def = inherited || defaultProfile();
  const source = raw && typeof raw === "object" ? raw : {};
  const p = Object.assign({}, def, source);
  p.expertise = Object.assign({}, def.expertise, source.expertise || {});
  if (!Array.isArray(p.expertise.items)) p.expertise.items = [];
  if (!Array.isArray(p.expertise.rules)) p.expertise.rules = [];
  if (!Array.isArray(p.expertise.hints)) p.expertise.hints = [];
  p.crossFocus = Object.assign({}, def.crossFocus, source.crossFocus || {});
  if (!Array.isArray(p.crossFocus.items)) p.crossFocus.items = [];
  if (!Array.isArray(p.crossFocus.rules)) p.crossFocus.rules = [];
  p.referralRevenuePolicy = normalizeReferralRevenuePolicy(source.referralRevenuePolicy || def.referralRevenuePolicy);
  if (source.inheritReferralRevenuePolicy != null) p.inheritReferralRevenuePolicy = source.inheritReferralRevenuePolicy === true;
  if (!p.groups || !Object.keys(p.groups).length) p.groups = JSON.parse(JSON.stringify(def.groups));
  if (!Array.isArray(p.rules)) p.rules = (def.rules || []).slice();
  if (!p.overrides) p.overrides = {};
  const baseScoring = def.scoring || defaultScoring();
  const os = source.scoring || {};
  p.scoring = {
    weights: Object.assign({}, defaultScoring().weights, baseScoring.weights || {}, os.weights || {}),
    enabled: Object.assign({}, defaultScoring().enabled, baseScoring.enabled || {}, os.enabled || {}),
    benchmarks: Object.assign({}, defaultBenchmarks(), baseScoring.benchmarks || {}, os.benchmarks || {}),
  };
  if (!Array.isArray(p.subdivisions)) p.subdivisions = [];
  if (!Array.isArray(p.matchers)) p.matchers = [];
  const legacyLoyalVisits = Number(source.minVisits);
  p.loyalVisits = Number(source.loyalVisits) >= 1
    ? Number(source.loyalVisits)
    : (legacyLoyalVisits >= 1 ? legacyLoyalVisits : Number(def.loyalVisits) || 3);
  p.loyalM = Number(source.loyalM) > 0 ? Number(source.loyalM) : Number(def.loyalM) || 12;
  p.activeVisits = Number(p.activeVisits) >= 1 ? Number(p.activeVisits) : def.activeVisits;
  p.activeM = Number(p.activeM) > 0 ? Number(p.activeM) : def.activeM;
  p.newRiskVisits = Number(source.newRiskVisits) >= 1 ? Number(source.newRiskVisits) : Number(def.newRiskVisits) || 2;
  const legacyLostM = Number(source.riskM);
  p.lostM = Number(source.lostM) > 0
    ? Number(source.lostM)
    : (legacyLostM > 0 ? legacyLostM : Number(def.lostM) || 12);
  p.newRiskM = Number(source.newRiskM) > 0
    ? Number(source.newRiskM)
    : Math.min(p.activeM, p.lostM);
  p.sleepM = Number(source.sleepM) > 0
    ? Number(source.sleepM)
    : Math.max(p.activeM, Math.round((p.activeM + p.lostM) / 2));
  p.sleepVisits = Number(source.sleepVisits) >= 1
    ? Number(source.sleepVisits)
    : p.loyalVisits;
  p.lostVisits = Number(source.lostVisits) >= 1 ? Number(source.lostVisits) : Number(def.lostVisits) || 2;
  // Отдельные согласованные границы Admin; старые нормативы KPI и публикации сохраняются.
  const partition = source.clientBasePartition || def.clientBasePartition || {};
  const partitionNumber = (value, fallback, min, max) => Number.isInteger(Number(value)) && Number(value) >= min && Number(value) <= max ? Number(value) : Math.max(min, Math.min(max, Math.round(fallback)));
  p.clientBasePartition = {
    loyalVisits: partitionNumber(partition.loyalVisits, p.activeVisits, 2, 50),
    activeM: partitionNumber(partition.activeM, p.activeM, 1, 36),
    lostM: partitionNumber(partition.lostM, p.lostM, 1, 36),
    lostAnyVisits: partition.lostAnyVisits === true,
  };
  // Совместимость со старыми сохранениями и внешними проверками: riskM раньше означал срок потери.
  p.riskM = p.lostM;
  // minVisits оставляем только как совместимый псевдоним для старых пользовательских снимков.
  p.minVisits = p.loyalVisits;
  for (const override of Object.values(p.overrides)) {
    if (override && typeof override === "object") delete override.showQty;
  }
  p.courseX = Number(p.courseX) >= 2 ? Number(p.courseX) : def.courseX;
  p.courseM = Number(p.courseM) > 0 ? Number(p.courseM) : def.courseM;
  p.pervichkaM = Number(p.pervichkaM) > 0 ? Number(p.pervichkaM) : def.pervichkaM;
  return p;
}

/* v2 выделяет кардиологию и функциональную диагностику из прежних
 * отделений. Пользовательские настройки профилей сохраняются: профиль
 * «Кардиология» переносится как есть, а прежний профиль «УЗИ» становится
 * стартовой точкой для «Функциональной диагностики». */
function upgradeCardiologyDiagnosticsStructure(defaults) {
  const copy = value => JSON.parse(JSON.stringify(value));
  const departments = (DB.settings.departments && typeof DB.settings.departments === "object" && !Array.isArray(DB.settings.departments))
    ? copy(DB.settings.departments) : copy(defaults.departments);
  const profiles = (DB.settings.depts && typeof DB.settings.depts === "object")
    ? copy(DB.settings.depts) : copy(defaults.depts);
  const departmentProfiles = (DB.settings.departmentProfiles && typeof DB.settings.departmentProfiles === "object")
    ? copy(DB.settings.departmentProfiles) : {};
  const flags = (DB.settings.departmentUsesSpecializations && typeof DB.settings.departmentUsesSpecializations === "object")
    ? copy(DB.settings.departmentUsesSpecializations) : {};

  for (const [departmentName, specs] of Object.entries(departments)) {
    departments[departmentName] = (Array.isArray(specs) ? specs : [])
      .filter(specName => !["Кардиология", "УЗИ", "Функциональная диагностика"].includes(specName));
  }
  departments[CARDIOLOGY_DIAGNOSTICS_DEPARTMENT] = ["Кардиология", "Функциональная диагностика"];

  if (!profiles["Кардиология"]) profiles["Кардиология"] = copy(defaults.depts["Кардиология"]);
  const functionalSeed = profiles["Функциональная диагностика"] || profiles["УЗИ"] || defaults.depts["Функциональная диагностика"];
  profiles["Функциональная диагностика"] = copy(functionalSeed);
  profiles["Функциональная диагностика"].matchers = defaults.depts["Функциональная диагностика"].matchers.slice();
  profiles["Функциональная диагностика"].inheritGoals = true;
  delete profiles["УЗИ"];

  if (!departmentProfiles[CARDIOLOGY_DIAGNOSTICS_DEPARTMENT]) {
    departmentProfiles[CARDIOLOGY_DIAGNOSTICS_DEPARTMENT] = copy(defaults.departmentProfiles[CARDIOLOGY_DIAGNOSTICS_DEPARTMENT]);
  }
  flags[CARDIOLOGY_DIAGNOSTICS_DEPARTMENT] = true;

  for (const doctor of Object.values(DB.doctors || {})) {
    if (!doctor || typeof doctor !== "object") continue;
    const oldSpecialization = doctor.specialization || doctor.dept;
    if (oldSpecialization === "Кардиология") {
      doctor.department = CARDIOLOGY_DIAGNOSTICS_DEPARTMENT;
      doctor.specialization = "Кардиология";
      doctor.dept = "Кардиология";
    } else if (oldSpecialization === "УЗИ") {
      doctor.department = CARDIOLOGY_DIAGNOSTICS_DEPARTMENT;
      doctor.specialization = "Функциональная диагностика";
      doctor.dept = "Функциональная диагностика";
    }
  }

  DB.settings.departments = departments;
  DB.settings.departmentProfiles = departmentProfiles;
  DB.settings.departmentUsesSpecializations = flags;
  DB.settings.depts = profiles;
  DB.settings.structureV = CLINIC_STRUCTURE_VERSION;
  return true;
}

function upgradeClinicStructure(defaults) {
  const sourceVersion = Number(DB.settings.structureV || 0);
  if (sourceVersion >= CLINIC_STRUCTURE_VERSION) return false;
  if (sourceVersion === 1) return upgradeCardiologyDiagnosticsStructure(defaults);
  const sourceProfiles = (DB.settings.depts && typeof DB.settings.depts === "object") ? DB.settings.depts : {};
  const sourceDepartments = (DB.settings.departments && typeof DB.settings.departments === "object" && !Array.isArray(DB.settings.departments)) ? DB.settings.departments : {};
  const sourceDepartmentProfiles = (DB.settings.departmentProfiles && typeof DB.settings.departmentProfiles === "object") ? DB.settings.departmentProfiles : {};
  const sourceFlags = (DB.settings.departmentUsesSpecializations && typeof DB.settings.departmentUsesSpecializations === "object") ? DB.settings.departmentUsesSpecializations : {};
  const sourceBySpecialization = {
    "Маммология": "Хирургия", "Флебология": "Хирургия",
    "Эндокринология": "Терапия", "Кардиология": "Терапия", "Функциональная диагностика": "УЗИ", "Неврология": "Терапия", "Психотерапия": "Терапия",
    "Эстетисты": "Косметология", "Специалисты по телу": "Физиотерапия", "Остеопатия": "Физиотерапия",
    "Урология": "Терапия",
  };
  const copy = value => JSON.parse(JSON.stringify(value));
  const targetDepartments = copy(defaults.departments);
  const targetDepartmentProfiles = {};
  const targetFlags = {};
  const targetProfiles = {
    "По умолчанию": copy(sourceProfiles["По умолчанию"] || defaults.depts["По умолчанию"]),
  };

  for (const [departmentName, specs] of Object.entries(targetDepartments)) {
    const departmentSeed = sourceProfiles[departmentName] || sourceDepartmentProfiles[departmentName] || defaults.departmentProfiles[departmentName];
    targetDepartmentProfiles[departmentName] = copy(departmentSeed);
    targetDepartmentProfiles[departmentName].matchers = (defaults.departmentProfiles[departmentName].matchers || []).slice();
    targetFlags[departmentName] = true;
    for (const specName of specs) {
      const sourceName = sourceBySpecialization[specName];
      const seed = sourceProfiles[specName] || (sourceName && sourceProfiles[sourceName]) || defaults.depts[specName];
      targetProfiles[specName] = copy(seed);
      targetProfiles[specName].matchers = (defaults.depts[specName].matchers || []).slice();
      targetProfiles[specName].inheritGoals = true;
    }
  }

  // Не удаляем созданные пользователем отделения и профили во время перехода.
  const oldServiceDepartments = new Set(["Общее отделение", "Без специализации", "Без отделения"]);
  for (const [departmentName, specs] of Object.entries(sourceDepartments)) {
    if (oldServiceDepartments.has(departmentName) || targetDepartments[departmentName]) continue;
    targetDepartments[departmentName] = Array.isArray(specs) ? specs.slice() : [];
    targetDepartmentProfiles[departmentName] = copy(sourceDepartmentProfiles[departmentName] || sourceProfiles[departmentName] || defaults.depts["По умолчанию"]);
    targetFlags[departmentName] = sourceFlags[departmentName] === true;
  }
  const legacyGeneralProfiles = new Set(["Хирургия", "Терапия", "Физиотерапия", "УЗИ"]);
  for (const [profileName, profile] of Object.entries(sourceProfiles)) {
    if (profileName === "По умолчанию" || targetProfiles[profileName] || legacyGeneralProfiles.has(profileName)) continue;
    targetProfiles[profileName] = copy(profile);
  }

  DB.settings.departments = targetDepartments;
  DB.settings.departmentProfiles = targetDepartmentProfiles;
  DB.settings.departmentUsesSpecializations = targetFlags;
  DB.settings.depts = targetProfiles;
  DB.settings.structureV = CLINIC_STRUCTURE_VERSION;
  return true;
}

/* Профили после загрузки/импорта: нормализовать старую плоскую схему и
   достроить отделение -> опциональные специализации. */
function normalizeProfiles() {
  const defaults = defaultSettings();
  const sourceStructureVersion = Number(DB.settings.structureV || 0);
  const structureUpgraded = upgradeClinicStructure(defaults);
  let metricScopeUpgraded = false;
  const referralRevenuePolicyUpgrade = Number(DB.settings.referralRevenuePolicyV || 0) < 1;
  if (!DB.settings.depts || typeof DB.settings.depts !== "object") DB.settings.depts = defaults.depts;
  for (const dn of Object.keys(DB.settings.depts)) {
    DB.settings.depts[dn] = normalizeProfileRecord(DB.settings.depts[dn], defaultProfile());
  }

  const configured = (DB.settings.departments && typeof DB.settings.departments === "object" && !Array.isArray(DB.settings.departments))
    ? DB.settings.departments : defaults.departments;
  const rawDepartmentProfiles = (DB.settings.departmentProfiles && typeof DB.settings.departmentProfiles === "object" && !Array.isArray(DB.settings.departmentProfiles))
    ? DB.settings.departmentProfiles : {};
  const allDepartmentNames = [...new Set([...Object.keys(configured), ...Object.keys(rawDepartmentProfiles)])];
  const assigned = new Set();
  const normalizedDepartments = {};
  for (const rawName of allDepartmentNames) {
    const name = String(rawName || "").trim();
    if (!name) continue;
    const specs = [];
    for (const value of (Array.isArray(configured[rawName]) ? configured[rawName] : [])) {
      const spec = String(value || "").trim();
      if (!DB.settings.depts[spec] || assigned.has(spec)) continue;
      assigned.add(spec);
      specs.push(spec);
    }
    normalizedDepartments[name] = specs;
  }
  if (!Object.keys(normalizedDepartments).length) normalizedDepartments["Общее отделение"] = [];
  const unassigned = Object.keys(DB.settings.depts).filter(spec => spec !== "По умолчанию" && !assigned.has(spec));
  if (unassigned.length) normalizedDepartments["Без отделения"] = [...new Set([...(normalizedDepartments["Без отделения"] || []), ...unassigned])];
  DB.settings.departments = normalizedDepartments;

  const sourceHomeDepartments = (DB.settings.interdisciplinaryHomeDepartments
    && typeof DB.settings.interdisciplinaryHomeDepartments === "object"
    && !Array.isArray(DB.settings.interdisciplinaryHomeDepartments))
    ? DB.settings.interdisciplinaryHomeDepartments : {};
  const normalizedHomeDepartments = {};
  for (const [rawFocusName, rawDepartmentName] of Object.entries(sourceHomeDepartments)) {
    const focusKey = interdisciplinaryServiceKey(rawFocusName);
    const departmentName = String(rawDepartmentName || "").trim();
    if (!focusKey || !normalizedDepartments[departmentName]) continue;
    normalizedHomeDepartments[focusKey] = departmentName;
  }
  if (JSON.stringify(sourceHomeDepartments) !== JSON.stringify(normalizedHomeDepartments)) metricScopeUpgraded = true;
  DB.settings.interdisciplinaryHomeDepartments = normalizedHomeDepartments;

  const sourceGroupDepartments = (DB.settings.interdisciplinaryGroupDepartments
    && typeof DB.settings.interdisciplinaryGroupDepartments === "object"
    && !Array.isArray(DB.settings.interdisciplinaryGroupDepartments))
    ? DB.settings.interdisciplinaryGroupDepartments : {};
  const normalizedGroupDepartments = {};
  for (const [rawGroupKey, rawDepartmentName] of Object.entries(sourceGroupDepartments)) {
    const groupKey = String(rawGroupKey || "").trim().toLocaleLowerCase("ru-RU");
    const departmentName = String(rawDepartmentName || "").trim();
    if (!groupKey || !normalizedDepartments[departmentName]) continue;
    normalizedGroupDepartments[groupKey] = departmentName;
  }
  if (JSON.stringify(sourceGroupDepartments) !== JSON.stringify(normalizedGroupDepartments)) metricScopeUpgraded = true;
  DB.settings.interdisciplinaryGroupDepartments = normalizedGroupDepartments;

  const normalizedDepartmentProfiles = {};
  for (const [name, specs] of Object.entries(normalizedDepartments)) {
    const legacySingle = specs.length === 1 ? DB.settings.depts[specs[0]] : null;
    const seed = rawDepartmentProfiles[name] || defaults.departmentProfiles[name] || legacySingle || DB.settings.depts["По умолчанию"] || defaultProfile();
    normalizedDepartmentProfiles[name] = normalizeProfileRecord(seed, DB.settings.depts["По умолчанию"] || defaultProfile());
  }
  DB.settings.departmentProfiles = normalizedDepartmentProfiles;

  if (referralRevenuePolicyUpgrade) {
    if (normalizedDepartmentProfiles["Физиотерапия"]) {
      normalizedDepartmentProfiles["Физиотерапия"].referralRevenuePolicy = externalReferralRevenuePolicy(["Физиотерапия", "Косметология"]);
    }
    for (const specs of Object.values(normalizedDepartments)) {
      for (const specName of specs) {
        const profile = DB.settings.depts[specName];
        if (profile && profile.inheritReferralRevenuePolicy == null) profile.inheritReferralRevenuePolicy = true;
      }
    }
    if (DB.settings.depts["Эстетисты"]) {
      DB.settings.depts["Эстетисты"].inheritReferralRevenuePolicy = false;
      DB.settings.depts["Эстетисты"].referralRevenuePolicy = externalReferralRevenuePolicy(["Физиотерапия", "Косметология"]);
    }
    DB.settings.referralRevenuePolicyV = 1;
    metricScopeUpgraded = true;
  }

  // Переход от общей настройки профиля к явным уровням:
  // нормативы/веса принадлежат специализации, а цели могут наследоваться от отделения.
  for (const [departmentName, specs] of Object.entries(normalizedDepartments)) {
    const departmentBenchmarks = normalizedDepartmentProfiles[departmentName].scoring.benchmarks;
    for (const specName of specs) {
      const profile = DB.settings.depts[specName];
      if (!profile) continue;
      if (profile.inheritGoals == null) {
        const sameGoals = JSON.stringify(profile.scoring.benchmarks) === JSON.stringify(departmentBenchmarks);
        profile.inheritGoals = profile.inheritMetrics === true || sameGoals;
        metricScopeUpgraded = true;
      }
      if (Object.prototype.hasOwnProperty.call(profile, "inheritMetrics")) {
        delete profile.inheritMetrics;
        metricScopeUpgraded = true;
      }
    }
  }

  const oldFlags = (DB.settings.departmentUsesSpecializations && typeof DB.settings.departmentUsesSpecializations === "object")
    ? DB.settings.departmentUsesSpecializations : {};
  DB.settings.departmentUsesSpecializations = {};
  for (const [name, specs] of Object.entries(normalizedDepartments)) {
    DB.settings.departmentUsesSpecializations[name] = Object.prototype.hasOwnProperty.call(oldFlags, name)
      ? oldFlags[name] === true
      : specs.some(spec => spec !== "По умолчанию");
  }

  // Старое doctor.dept означало специализацию. Сохраняем его, но добавляем
  // однозначные поля новой модели.
  for (const doctor of Object.values(DB.doctors || {})) {
    if (!doctor || typeof doctor !== "object") continue;
    if (!doctor.department && doctor.dept) {
      if (normalizedDepartments[doctor.dept]) doctor.department = doctor.dept;
      else {
        const parent = Object.keys(normalizedDepartments).find(name => normalizedDepartments[name].includes(doctor.dept));
        if (parent) {
          doctor.department = parent;
          if (!doctor.specialization) doctor.specialization = doctor.dept;
        }
      }
    }
    if (!doctor.specialization && doctor.dept && doctor.department && (normalizedDepartments[doctor.department] || []).includes(doctor.dept)) {
      doctor.specialization = doctor.dept;
    }
    if (structureUpgraded && !doctor.structureManual && knownDoctorStructure(doctor.name)) {
      doctor.department = null;
      doctor.specialization = null;
      doctor.dept = null;
    }
  }
  const rosterExpanded = ensureClinicDoctors();
  const panDoctorEntry = Object.entries(DB.doctors || {}).find(([, doctor]) =>
    [doctor.name, ...((doctor && doctor.aliases) || [])].some(name => fioTokens(name).includes("пан")));
  let departmentHeadsUpgraded = false;
  if (panDoctorEntry) {
    const [panDoctorId, panDoctor] = panDoctorEntry;
    if (fioTokens(panDoctor.name).length === 1) {
      if (!Array.isArray(panDoctor.aliases)) panDoctor.aliases = [];
      if (!panDoctor.aliases.includes(panDoctor.name)) panDoctor.aliases.push(panDoctor.name);
      panDoctor.name = "Пан Константин Александрович";
      departmentHeadsUpgraded = true;
    }
    const configuredHeads = (DB.settings.departmentHeadDoctorIds
      && typeof DB.settings.departmentHeadDoctorIds === "object"
      && !Array.isArray(DB.settings.departmentHeadDoctorIds))
      ? DB.settings.departmentHeadDoctorIds : {};
    const normalizedHeads = {};
    for (const [departmentName, doctorId] of Object.entries(configuredHeads)) {
      if (normalizedDepartments[departmentName] && DB.doctors[doctorId]) normalizedHeads[departmentName] = doctorId;
    }
    if (sourceStructureVersion < 2 && !normalizedHeads[CARDIOLOGY_DIAGNOSTICS_DEPARTMENT]) {
      normalizedHeads[CARDIOLOGY_DIAGNOSTICS_DEPARTMENT] = panDoctorId;
    }
    if (JSON.stringify(configuredHeads) !== JSON.stringify(normalizedHeads)) departmentHeadsUpgraded = true;
    DB.settings.departmentHeadDoctorIds = normalizedHeads;
  }
  return structureUpgraded || metricScopeUpgraded || rosterExpanded || departmentHeadsUpgraded;
}

function applyLoadedDatabase(parsed) {
  const db = migrateDB(parsed);
  if (!db) return false;
  const versionUpgraded = db.version !== APP_VERSION;
  delete db.localSnapshotId;
  DB = db;
  DB.version = APP_VERSION;
  if (DB.settings.showScores == null) DB.settings.showScores = true;
  const normalized = normalizeProfiles();
  for (const mk of Object.keys(DB.months)) ensureMonth(mk);
  if (normalized || versionUpgraded) {
    if (DESKTOP_API) desktopSnapshotNeeded = true;
    setTimeout(() => { saveLocal(); }, 0);
  }
  return true;
}

async function flushDesktopSaveQueue() {
  if (!DESKTOP_API || !desktopSaveQueue.length) return false;
  let job;
  try {
    while ((job = desktopSaveQueue.shift())) {
      let summary;
      if (job.mutation) {
        job.mutation.expectedRevision = desktopDataRevision;
        summary = job.records == null
          ? await DESKTOP_API.saveDatabaseMutation(job.mutation)
          : await DESKTOP_API.saveImport({ mutation: job.mutation, records: job.records });
      } else {
        summary = job.records == null
          ? await DESKTOP_API.saveDatabase(job.snapshot)
          : await DESKTOP_API.saveImport({ snapshot: job.snapshot, records: job.records });
        desktopSnapshotNeeded = false;
      }
      if (summary && Number.isInteger(Number(summary.dataRevision))) desktopDataRevision = Number(summary.dataRevision);
      if (DESKTOP_STATE) DESKTOP_STATE.summary = summary;
      job.waiters.forEach(resolve => resolve(true));
    }
    setAutosaveStatus(`сохранено в SQLite (${autosaveTime()})`);
    updateHeaderStatus();
    return true;
  } catch (error) {
    desktopSnapshotNeeded = true;
    if (job) job.waiters.forEach(resolve => resolve(false));
    // Не записываем более поздний снимок, который может зависеть от отказавшего импорта.
    for (const pending of desktopSaveQueue.splice(0)) pending.waiters.forEach(resolve => resolve(false));
    console.error("desktop database save failed", error);
    setAutosaveStatus("ошибка сохранения SQLite: " + error.message);
    toast("⚠ Не удалось сохранить рабочую базу: " + error.message, true);
    return false;
  }
}

function startDesktopSaveWriter() {
  if (!desktopWriterPromise) {
    const writer = Promise.resolve().then(flushDesktopSaveQueue);
    desktopWriterPromise = writer;
    writer.finally(() => {
      if (desktopWriterPromise === writer) desktopWriterPromise = null;
      if (desktopSaveQueue.length) startDesktopSaveWriter();
    });
  }
}

function queueDesktopSnapshot(snapshot, records = null) {
  const saved = new Promise(resolve => {
    const tail = desktopSaveQueue[desktopSaveQueue.length - 1];
    // Обычные ожидающие снимки объединяются; импорт — отдельная атомарная команда.
    if (records == null && tail && tail.records == null && !tail.mutation) {
      tail.snapshot = snapshot;
      tail.waiters.push(resolve);
    } else {
      desktopSaveQueue.push({ snapshot, records, waiters: [resolve] });
    }
  });
  setAutosaveStatus("сохранение в SQLite…");
  startDesktopSaveWriter();
  return saved;
}

function mergeDesktopMutations(target, source) {
  if (Object.prototype.hasOwnProperty.call(source, "settings")) target.settings = source.settings;
  if (Object.prototype.hasOwnProperty.call(source, "dynamicNotes")) target.dynamicNotes = source.dynamicNotes;
  if (Object.prototype.hasOwnProperty.call(source, "fileLog")) target.fileLog = source.fileLog;
  target.doctors = Object.assign(target.doctors || {}, source.doctors || {});
  target.months = Object.assign(target.months || {}, source.months || {});
  const mergeDeletes = (key, values, updateKey) => {
    const merged = new Set([...(target[key] || []), ...(values || [])]);
    for (const id of Object.keys(source[updateKey] || {})) merged.delete(id);
    target[key] = [...merged];
  };
  mergeDeletes("deleteDoctors", source.deleteDoctors, "doctors");
  mergeDeletes("deleteMonths", source.deleteMonths, "months");
  return target;
}

function queueDesktopMutation(mutation, records = null) {
  const saved = new Promise(resolve => {
    const tail = desktopSaveQueue[desktopSaveQueue.length - 1];
    if (records == null && tail && tail.records == null && tail.mutation) {
      mergeDesktopMutations(tail.mutation, mutation);
      tail.waiters.push(resolve);
    } else {
      desktopSaveQueue.push({ mutation, records, waiters: [resolve] });
    }
  });
  setAutosaveStatus("сохранение изменений в SQLite…");
  startDesktopSaveWriter();
  return saved;
}

function cloneDatabasePart(value) {
  return JSON.parse(JSON.stringify(value));
}

function desktopMutationFor(options = {}, importRecords = null) {
  const mutation = { version: DB.version, doctors: {}, months: {}, deleteDoctors: [], deleteMonths: [] };
  const copyCollection = (source, selection, output, deleted) => {
    const keys = selection === true ? Object.keys(source) : Array.isArray(selection) ? [...new Set(selection.map(String))] : [];
    for (const key of keys) {
      if (Object.prototype.hasOwnProperty.call(source, key)) output[key] = cloneDatabasePart(source[key]);
      else deleted.push(key);
    }
  };
  if (importRecords) {
    const monthKeys = importRecords.map(record => record && record.log && record.log.slot && record.log.slot.mk).filter(Boolean);
    copyCollection(DB.months, monthKeys, mutation.months, mutation.deleteMonths);
    // Общие отчёты могут создать или дополнить несколько карточек врачей.
    if (monthKeys.length) copyCollection(DB.doctors, true, mutation.doctors, mutation.deleteDoctors);
    mutation.fileLog = cloneDatabasePart(DB.fileLog || []);
  } else {
    if (options.settings) mutation.settings = cloneDatabasePart(DB.settings);
    copyCollection(DB.doctors, options.doctors, mutation.doctors, mutation.deleteDoctors);
    copyCollection(DB.months, options.months, mutation.months, mutation.deleteMonths);
    if (options.dynamicNotes) mutation.dynamicNotes = cloneDatabasePart(DB.dynamicNotes || {});
    if (options.fileLog) mutation.fileLog = cloneDatabasePart(DB.fileLog || []);
    for (const id of options.deleteDoctors || []) if (!mutation.deleteDoctors.includes(String(id))) mutation.deleteDoctors.push(String(id));
    for (const key of options.deleteMonths || []) if (!mutation.deleteMonths.includes(String(key))) mutation.deleteMonths.push(String(key));
  }
  return mutation;
}

async function withImportMutation(action) {
  if (rendererImportMutation) throw new Error("Изменение импорта уже выполняется");
  let release;
  const mutation = { requested: false, promise: new Promise(resolve => { release = resolve; }) };
  rendererImportMutation = mutation;
  try {
    return await action();
  } finally {
    rendererImportMutation = null;
    // После commit или отката сохраняем изменения, сделанные другими контролами.
    release(mutation.requested ? await saveLocal() : true);
  }
}

async function savePendingChanges() {
  if (!DESKTOP_API) return saveLocal();
  if (rendererImportMutation) await rendererImportMutation.promise;
  while (desktopWriterPromise) await desktopWriterPromise;
  return desktopSnapshotNeeded ? saveLocal() : true;
}

function saveBrowserNotes() {
  try {
    localStorage.setItem(LS_NOTES_KEY, JSON.stringify({ snapshotId: browserSnapshotId, notes: DB.dynamicNotes || {} }));
    setAutosaveStatus(`комментарии сохранены в браузере (${autosaveTime()})`);
    return true;
  } catch (error) {
    toast("Не удалось сохранить комментарий в браузере: " + error.message, true);
    return false;
  }
}

function saveLocal(request = null) {
  const importRecords = Array.isArray(request) ? request : null;
  const options = !importRecords && request && typeof request === "object" ? request : null;
  const previousCalculationRevision = typeof metricsCalculationRevision === "number" ? metricsCalculationRevision : null;
  if (typeof invalidateMetricsCache === "function") {
    const cacheChange = importRecords
      ? {
        months: importRecords.map(record => record && record.log && record.log.slot && record.log.slot.mk).filter(Boolean),
        // Импорт может дополнить карточки врачей и тем самым состав сводного отделения.
        departmentScope: true,
      }
      : options;
    invalidateMetricsCache(cacheChange);
  } else if (typeof clearMetricsCache === "function") {
    clearMetricsCache();
  }
  if (typeof cancelSpecializationPreparation === "function" && previousCalculationRevision !== metricsCalculationRevision) cancelSpecializationPreparation();
  const notesOnly = options?.dynamicNotes === true && Object.keys(options).length === 1;
  if (!DESKTOP_API && notesOnly && browserSnapshotId !== undefined) return Promise.resolve(saveBrowserNotes());
  if (rendererImportMutation && importRecords == null && !(notesOnly && DESKTOP_API?.saveDatabaseMutation)) {
    rendererImportMutation.requested = true;
    return rendererImportMutation.promise;
  }
  if (DESKTOP_API) {
    if ((options || importRecords) && typeof DESKTOP_API.saveDatabaseMutation === "function") {
      try {
        return queueDesktopMutation(desktopMutationFor(options || {}, importRecords), importRecords);
      } catch (e) {
        desktopSnapshotNeeded = true;
        console.warn("database mutation serialization failed", e);
        toast("⚠ Не удалось подготовить изменения базы к сохранению: " + e.message, true);
        return Promise.resolve(false);
      }
    }
  }
  let snapshot;
  try {
    snapshot = JSON.stringify(DB);
  } catch (e) {
    if (DESKTOP_API) desktopSnapshotNeeded = true;
    console.warn("database serialization failed", e);
    toast("⚠ Не удалось подготовить базу к сохранению: " + e.message, true);
    updateHeaderStatus();
    return Promise.resolve(false);
  }
  if (DESKTOP_API) {
    return queueDesktopSnapshot(snapshot, importRecords);
  }
  let localSaved = false;
  browserSnapshotId = undefined;
  try {
    // Метка связывает отдельное сохранение комментариев с этой локальной базой.
    const snapshotId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    localStorage.setItem(LS_KEY, `{"localSnapshotId":"${snapshotId}",${snapshot.slice(1)}`);
    browserSnapshotId = snapshotId;
    localSaved = true;
    if (localStorage.getItem(LS_NOTES_KEY) != null) localStorage.removeItem(LS_NOTES_KEY);
  } catch (e) {
    console.warn("localStorage save failed", e);
    toast("⚠ Не удалось сохранить в браузере (переполнение?) — сохраните базу в файл!", true);
  }
  // Тот же снимок немедленно передаётся последовательной записи в подключённый файл.
  const fileSave = queueAutosaveSnapshot(snapshot);
  updateHeaderStatus();
  return Promise.resolve(fileSave).then(fileSaved => localSaved || Boolean(fileSaved));
}
function loadLocal() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      browserSnapshotId = parsed?.localSnapshotId ?? null;
      if (!applyLoadedDatabase(parsed)) return;
    }
    const savedNotes = JSON.parse(localStorage.getItem(LS_NOTES_KEY));
    if (savedNotes?.snapshotId === browserSnapshotId && savedNotes.notes && typeof savedNotes.notes === "object") {
      DB.dynamicNotes = savedNotes.notes;
    }
  } catch (e) {
    console.warn("localStorage load failed", e);
  }
}

async function loadDesktopDatabase() {
  if (!DESKTOP_API) return null;
  DESKTOP_STATE = await DESKTOP_API.initialize();
  desktopDataRevision = Number(DESKTOP_STATE && DESKTOP_STATE.summary && DESKTOP_STATE.summary.dataRevision || 0);
  const snapshot = DESKTOP_STATE.snapshot;
  if (snapshot && Array.isArray(snapshot.monthKeys) && typeof DESKTOP_API.loadDatabaseMonths === "function") {
    snapshot.months = snapshot.months || {};
    for (let index = 0; index < snapshot.monthKeys.length; index += 24) {
      const selection = await DESKTOP_API.loadDatabaseMonths(snapshot.monthKeys.slice(index, index + 24));
      if (Number(selection && selection.dataRevision) !== desktopDataRevision) {
        throw new Error("Рабочая база изменилась во время загрузки. Перезапустите приложение");
      }
      Object.assign(snapshot.months, selection.months || {});
    }
    delete snapshot.monthKeys;
  }
  desktopSnapshotNeeded = !snapshot;
  if (snapshot && !applyLoadedDatabase(snapshot)) {
    throw new Error("Рабочая база создана несовместимой версией приложения");
  }
  if (DESKTOP_STATE.config) setAutosaveStatus(`SQLite · ${DESKTOP_STATE.config.databasePath}`);
  return DESKTOP_STATE;
}

/* Склейка карточек сотрудников (данные складываются — корректно для филиалов) */
function mergeDoctors(ids) {
  ids = ids.filter(id => DB.doctors[id]);
  if (ids.length < 2) return null;
  const target = ids.reduce((a, b) => (DB.doctors[b].name.length > DB.doctors[a].name.length ? b : a));
  for (const id of ids) {
    if (id === target) continue;
    const src = DB.doctors[id], tgt = DB.doctors[target];
    for (const al of [src.name, ...(src.aliases || [])]) {
      if (al !== tgt.name && !tgt.aliases.includes(al)) tgt.aliases.push(al);
    }
    if (!tgt.dept && src.dept) tgt.dept = src.dept;
    if (!tgt.department && src.department) tgt.department = src.department;
    if (!tgt.specialization && src.specialization) tgt.specialization = src.specialization;
    if (!tgt.structureManual && src.structureManual) tgt.structureManual = true;
    if (src.dismissed === true) tgt.dismissed = true;
    if (!tgt.subdept && src.subdept) tgt.subdept = src.subdept;
    if (!tgt.spec && src.spec) tgt.spec = src.spec;
    if (!tgt.metricSettings && src.metricSettings) tgt.metricSettings = src.metricSettings;
    for (const m of Object.values(DB.months)) {
      if (m.vyrabotka[id]) {
        if (m.vyrabotka[target]) m.vyrabotka[target].items.push(...m.vyrabotka[id].items);
        else m.vyrabotka[target] = m.vyrabotka[id];
        delete m.vyrabotka[id];
      }
      if (m.kb[id]) {
        if (!m.kb[target]) m.kb[target] = {};
        for (const [win, data] of Object.entries(m.kb[id])) {
          if (m.kb[target][win]) m.kb[target][win].clients.push(...data.clients);
          else m.kb[target][win] = data;
        }
        delete m.kb[id];
      }
      if (m.naznach && m.naznach[id]) {
        if (!m.naznach[target]) m.naznach[target] = {};
        for (const [sl, data] of Object.entries(m.naznach[id])) {
          if (m.naznach[target][sl]) {
            const targetData = m.naznach[target][sl];
            targetData.items.push(...data.items);
            targetData.patientAssignments = [...(targetData.patientAssignments || []), ...(data.patientAssignments || [])];
            targetData.patientDetailsAvailable = targetData.patientDetailsAvailable === true && data.patientDetailsAvailable === true;
          }
          else m.naznach[target][sl] = data;
        }
        delete m.naznach[id];
      }
      if (m.primaryPatients?.perDoc?.[id]) {
        const source = m.primaryPatients.perDoc[id], dest = m.primaryPatients.perDoc[target];
        if (dest) {
          dest.patients.push(...source.patients);
          for (const key of Object.keys(dest.totals || {})) dest.totals[key] = dest.totals[key] != null && source.totals?.[key] != null ? dest.totals[key] + source.totals[key] : null;
        } else m.primaryPatients.perDoc[target] = source;
        delete m.primaryPatients.perDoc[id];
      }
      if (m.prostoy[id]) {
        if (m.prostoy[target]) {
          const a = m.prostoy[target], b = m.prostoy[id];
          for (const k of ["normaMin", "factMin", "zayavkiMin", "zayavkiNvMin"]) {
            if (a[k] != null || b[k] != null) a[k] = (a[k] || 0) + (b[k] || 0);
          }
          a.schedPct = null;
          a.schedNvPct = null;
        } else m.prostoy[target] = m.prostoy[id];
        delete m.prostoy[id];
      }
      if (m.zapis[id]) {
        if (m.zapis[target]) {
          for (const k of ["created", "zapis", "okaz", "other", "total"]) m.zapis[target][k] += m.zapis[id][k];
        } else m.zapis[target] = m.zapis[id];
        delete m.zapis[id];
      }
      for (const sl of Object.values(m.pervichka)) {
        if (sl.perDoc[id]) {
          if (sl.perDoc[target]) {
            for (const k of ["visits", "first", "ret", "notRet"]) sl.perDoc[target][k] += sl.perDoc[id][k];
          } else sl.perDoc[target] = sl.perDoc[id];
          delete sl.perDoc[id];
        }
      }
      if (m.manual6 && m.manual6[id]) {
        if (!m.manual6[target]) m.manual6[target] = m.manual6[id];
        delete m.manual6[id];
      }
    }
    delete DB.doctors[id];
  }
  return target;
}

/* ---------- автосохранение в файл (Chrome/Edge) ---------- */
let autosaveHandle = null;
let autosaveStatus = "";
let autosavePendingSnapshot = null;
let autosavePendingRevision = 0;
let autosaveWrittenRevision = 0;
let autosaveWriterPromise = null;
let autosaveInteractivePermission = false;

function autosaveTime() {
  return new Date().toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}
function setAutosaveStatus(text) {
  autosaveStatus = text;
  const el = document.getElementById("autosaveStatus");
  if (el) el.textContent = text;
}
function discardAutosaveSnapshot() {
  autosavePendingSnapshot = null;
  autosaveWrittenRevision = autosavePendingRevision;
}

/* Каждая правка ставит свежий снимок в очередь сразу. Пока идёт запись,
   промежуточные снимки объединяются, но последняя версия никогда не теряется. */
function queueAutosaveSnapshot(snapshot, interactive = false) {
  if (!autosaveHandle) {
    setAutosaveStatus(`сохранено локально (${autosaveTime()}) · файл автосохранения не подключён`);
    return Promise.resolve(false);
  }
  autosavePendingSnapshot = snapshot;
  autosavePendingRevision++;
  if (interactive) autosaveInteractivePermission = true;
  setAutosaveStatus(`сохранено локально · запись в ${autosaveHandle.name}…`);
  if (!autosaveWriterPromise) {
    const writer = flushAutosaveQueue();
    autosaveWriterPromise = writer;
    writer.finally(() => {
      if (autosaveWriterPromise === writer) autosaveWriterPromise = null;
    });
  }
  return autosaveWriterPromise;
}

function idbOpen() {
  return new Promise((res, rej) => {
    const r = indexedDB.open("dpi_app_fs", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("kv");
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function idbSet(k, v) {
  const db = await idbOpen();
  return new Promise((res, rej) => {
    const tx = db.transaction("kv", "readwrite");
    tx.objectStore("kv").put(v, k);
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
  });
}
async function idbGet(k) {
  const db = await idbOpen();
  return new Promise((res, rej) => {
    const tx = db.transaction("kv", "readonly");
    const rq = tx.objectStore("kv").get(k);
    rq.onsuccess = () => res(rq.result);
    rq.onerror = () => rej(rq.error);
  });
}
async function restoreAutosave() {
  if (DESKTOP_API) {
    setAutosaveStatus("SQLite · автоматическое сохранение включено");
    return;
  }
  try {
    const h = await idbGet("autosaveHandle");
    if (h) {
      autosaveHandle = h;
      setAutosaveStatus("подключено: " + h.name + " · проверка записи…");
      // При запуске синхронизируем файл с актуальной локальной базой.
      await writeAutosave(false);
    }
  } catch (e) { /* нет дескриптора */ }
}
async function connectAutosave() {
  if (DESKTOP_API) {
    try {
      const result = await DESKTOP_API.createBackup();
      toast("Резервная копия создана: " + result.path);
      setAutosaveStatus(`SQLite · копия ${autosaveTime()}`);
    } catch (error) {
      toast("Не удалось создать резервную копию: " + error.message, true);
    }
    return;
  }
  if (!window.showSaveFilePicker) {
    toast("Автосохранение в файл поддерживают Chrome и Edge. Пользуйтесь кнопкой «Сохранить базу в файл».", true);
    return;
  }
  try {
    // Для уже выбранного файла кнопка служит быстрым сохранением и повторным запросом разрешения.
    if (autosaveHandle) {
      const saved = await writeAutosave(true);
      if (saved) {
        toast("База сохранена в " + autosaveHandle.name + ". Автосохранение активно.");
        renderAll();
        return;
      }
    }
    autosaveHandle = await window.showSaveFilePicker({
      suggestedName: "база_оценки_врачей.json",
      types: [{ description: "База оценки врачей", accept: { "application/json": [".json"] } }],
    });
    await idbSet("autosaveHandle", autosaveHandle);
    setAutosaveStatus("подключено: " + autosaveHandle.name);
    const saved = await writeAutosave(true);
    if (!saved) throw new Error("не получено разрешение на запись");
    toast("Изменения данных будут записываться в " + autosaveHandle.name + " автоматически");
    renderAll();
  } catch (e) {
    if (e.name !== "AbortError") toast("Не удалось подключить автосохранение: " + e.message, true);
  }
}
async function writeAutosave(interactive) {
  let snapshot;
  try {
    snapshot = JSON.stringify(DB);
  } catch (e) {
    setAutosaveStatus("ошибка подготовки базы: " + e.message);
    return false;
  }
  return queueAutosaveSnapshot(snapshot, !!interactive);
}
async function flushAutosaveQueue() {
  if (!autosaveHandle || !autosavePendingSnapshot) return false;
  try {
    let perm = await autosaveHandle.queryPermission({ mode: "readwrite" });
    if (perm !== "granted" && autosaveInteractivePermission) {
      perm = await autosaveHandle.requestPermission({ mode: "readwrite" });
    }
    autosaveInteractivePermission = false;
    if (perm !== "granted") {
      setAutosaveStatus("локально сохранено · для записи в файл нажмите «Автосохранение» и разрешите доступ");
      discardAutosaveSnapshot();
      return false;
    }

    while (autosavePendingSnapshot && autosaveWrittenRevision < autosavePendingRevision) {
      const revision = autosavePendingRevision;
      const snapshot = autosavePendingSnapshot;
      const w = await autosaveHandle.createWritable();
      try {
        await w.write(snapshot);
        await w.close();
      } catch (e) {
        try { if (typeof w.abort === "function") await w.abort(); } catch (_) { /* уже закрыт */ }
        throw e;
      }
      autosaveWrittenRevision = revision;
    }
    if (autosaveWrittenRevision >= autosavePendingRevision) autosavePendingSnapshot = null;
    setAutosaveStatus("сохранено: браузер + " + autosaveHandle.name + " (" + autosaveTime() + ")");
    return true;
  } catch (e) {
    console.warn("autosave failed", e);
    setAutosaveStatus("локально сохранено · ошибка записи в файл: " + e.message);
    discardAutosaveSnapshot();
    return false;
  }
}

async function exportDB() {
  if (DESKTOP_API) {
    try {
      if (!await saveLocal()) throw new Error("Текущие изменения не записаны в SQLite");
      const result = await DESKTOP_API.exportJson(JSON.stringify(DB, null, 1));
      if (!result.canceled) {
        const comments = Number(result.counts && result.counts.comments || 0);
        toast(`Полная JSON-копия сохранена: ${result.path}. Комментариев: ${comments}. Файл содержит PIN Viewer и персональные данные — храните его в защищённой папке.`);
      }
    } catch (error) {
      toast("Не удалось сохранить JSON-копию: " + error.message, true);
    }
    return;
  }
  const blob = new Blob([JSON.stringify(DB, null, 1)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  const d = new Date();
  a.download = `база_оценки_врачей_${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
}

function importDBFile(file) {
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const parsed = JSON.parse(reader.result);
      const portable = parsed && parsed.format === PORTABLE_JSON_FORMAT;
      const snapshot = portable ? parsed.snapshot : parsed;
      if (!migrateDB(snapshot)) throw new Error("не похоже на файл базы или версия данных не поддерживается");
      if (DESKTOP_API) {
        if (!await saveLocal()) throw new Error("текущая база не сохранена; импорт отменён");
        if (portable) {
          if (typeof DESKTOP_API.importJson !== "function") throw new Error("эта версия приложения не поддерживает полную JSON-копию");
          const restored = await DESKTOP_API.importJson(String(reader.result));
          if (!applyLoadedDatabase(restored.snapshot)) throw new Error("версия данных не поддерживается");
          desktopDataRevision = restored.summary.dataRevision;
          if (DESKTOP_STATE) DESKTOP_STATE.summary = restored.summary;
          if (typeof refreshViewerPublicationAccess === "function") await refreshViewerPublicationAccess();
          renderAll();
          const headCount = Object.keys(restored.departmentHeads || {}).length;
          toast(`Полная база восстановлена: месяцев — ${Object.keys(DB.months).length}, врачей — ${Object.keys(DB.doctors).length}, комментариев — ${Number(restored.comments || 0)}, заведующих — ${headCount}.`);
          return;
        }
        await DESKTOP_API.createBackup();
      } else if (portable) {
        throw new Error("полную JSON-копию можно восстановить только в настольном приложении");
      }
      if (!applyLoadedDatabase(snapshot)) throw new Error("версия данных не поддерживается");
      if (!await saveLocal()) throw new Error("импортированные данные не удалось записать");
      renderAll();
      toast("База загружена: месяцев — " + Object.keys(DB.months).length + ", врачей — " + Object.keys(DB.doctors).length);
    } catch (e) {
      toast("Ошибка чтения базы: " + e.message, true);
    }
  };
  reader.readAsText(file);
}

async function clearDB() {
  if (!confirm("Удалить все загруженные данные и начать заново? Настройки сохранятся.")) return;
  if (DESKTOP_API) {
    try {
      if (!await saveLocal()) throw new Error("последние изменения не записаны");
      await DESKTOP_API.createBackup();
    } catch (error) {
      toast("Очистка отменена: не удалось создать резервную копию — " + error.message, true);
      return;
    }
  }
  const st = DB.settings;
  DB = { version: APP_VERSION, settings: st, doctors: defaultDoctors(), months: {}, dynamicNotes: {}, fileLog: [] };
  await saveLocal();
  renderAll();
}

/* ---------- уведомления ---------- */
let toastTimer = null;
function toast(msg, isErr) {
  let el = document.getElementById("toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "toast";
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    el.setAttribute("aria-atomic", "true");
    el.title = "Нажмите, чтобы закрыть";
    el.addEventListener("click", () => { el.style.display = "none"; });
    el.style.cssText = "position:fixed;bottom:24px;left:50%;transform:translateX(-50%);background:#1c2333;color:#fff;padding:10px 22px;border-radius:10px;font-size:13px;z-index:200;box-shadow:0 6px 24px rgba(0,0,0,.25);max-width:80%;";
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.setAttribute("aria-live", isErr ? "assertive" : "polite");
  el.style.background = isErr ? "#b91c1c" : "#1c2333";
  el.style.display = "block";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.style.display = "none"; }, isErr ? 10000 : 5000);
}

function updateHeaderStatus() {
  const el = document.getElementById("headerStatus");
  if (!el) return;
  const months = Object.keys(DB.months).length;
  const docs = Object.keys(DB.doctors).length;
  const storage = DESKTOP_API ? " · SQLite" : "";
  el.textContent = (months ? `в базе: ${months} мес., ${docs} сотр.` : "база пуста") + storage;
}
