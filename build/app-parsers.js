"use strict";
/* ============================================================
 * ПАРСЕРЫ выгрузок 1С
 * Колонки и уровни группировок определяются по шапке файла,
 * поэтому переживают смену настройки отчёта в 1С.
 * ============================================================ */

function sheetToRows(ws) {
  return fixMojibake(XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null }));
}

/* 1С иногда пишет .xls с неверной кодовой страницей: кириллица cp1251
   прочитывается как латиница-1 («Ïàðàìåòðû»). Определяем и чиним. */
function fixMojibake(rows) {
  let latinExt = 0, cyr = 0;
  for (const row of rows.slice(0, 40)) {
    for (const v of row || []) {
      if (typeof v !== "string") continue;
      for (let i = 0; i < v.length; i++) {
        const c = v.charCodeAt(i);
        if (c >= 0x0400 && c <= 0x04FF) cyr++;
        else if (c >= 0xC0 && c <= 0xFF) latinExt++;
      }
    }
  }
  if (latinExt < 20 || cyr > latinExt) return rows;
  const dec = new TextDecoder("windows-1251");
  const fix = s => {
    for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) > 0xFF) return s; // не latin1 — не трогаем
    return dec.decode(Uint8Array.from(s, ch => ch.charCodeAt(0)));
  };
  return rows.map(row => (row || []).map(v => (typeof v === "string" ? fix(v) : v)));
}
function cellStr(v) {
  return v == null ? "" : String(v).trim();
}
function rowText(row) {
  return (row || []).map(cellStr).join(" | ");
}
function getRowLevels(ws) {
  if (!ws["!rows"]) return null;
  const has = ws["!rows"].some(r => r && r.level != null && r.level > 0);
  return has ? ws["!rows"].map(r => (r ? (r.level || 0) : 0)) : null;
}

function detectReportType(rows) {
  const head = rows.slice(0, 60).map(rowText).join("\n").toLowerCase();
  if (head.includes("количество первичных") && head.includes("источник информации") && head.includes("количество итого")) return "primaryPatients";
  if (head.includes("посещение и возвращаемость")) return "pervichka";
  if (head.includes("направивший врач") && head.includes("количество назначено")) return "naznach";
  if (head.includes("форма участия")) return "vyrabotka";
  if (head.includes("давность посещения")) return "kb";
  if (head.includes("продолжительность по графику")) return "prostoy";
  if (head.includes("записи на прием") && head.includes("прочие события")) return "zapis";
  return null;
}

function extractHeaderInfo(rows) {
  let period = null, otborName = null;
  for (let i = 0; i < Math.min(rows.length, 20); i++) {
    const t = rowText(rows[i]);
    if (!period) {
      const p = extractPeriod(t);
      if (p) period = p;
    }
    if (/Отбор/i.test(t)) {
      const q = t.match(/(?:Направивший врач|Сотрудник|Врач)\s*(?::|=|Равно)?\s*["«]([^"»]+)["»]/i);
      const names = [...t.matchAll(/["«]([^"»]+)["»]/g)].map(match => match[1])
        .filter(value => !/^(Назначение|Направление|Сотрудник|По направлению)$/i.test(value));
      if (q || names.length) otborName = q ? q[1] : names[0];
    }
    // июньская выработка: «Сотрудник: Пудовкина Юлия Геннадьевна»
    if (!otborName) {
      const m = t.match(/Сотрудник:\s*([А-ЯЁа-яё][^|]{5,60})/);
      if (m) otborName = m[1].trim();
    }
  }
  return { period, otborName };
}

function findRowIdx(rows, pred, from = 0, to = 80) {
  for (let i = from; i < Math.min(rows.length, to); i++) {
    if (pred(rows[i] || [])) return i;
  }
  return -1;
}

/* ============================================================
 * ВЫРАБОТКА — гибкий парсер (форматы «апрель» и «июнь»)
 *
 * Апрель: уровни [Форма участия > Сотрудник > Товар/Услуги > Категория],
 *   позиции в колонке «Номенклатура», колонки: Количество, Сумма.
 * Июнь:   уровни [Сотрудник > Филиал > Форма участия > Категория выработки],
 *   позиции в колонке A, колонки: Количество, Сумма услуги, Сумма товары,
 *   Сумма услуги/товары «прочее участие» (= выполненные направления врача).
 *
 * Итог: items [{form, sourceForm, cat, n, q, sOwn, sRef, goods}], где
 *   form  — форма участия ('' = врач выполнил сам, включая «По направлению»;
 *           'Ассистент' и т.п. = прочее участие),
 *   sourceForm — исходный блок 1С: «Сотрудник», «Направление» или
 *                «По направлению»; нужен и для строк с нулевой суммой,
 *   sOwn/sRef — суммы из основных колонок и колонок «прочее участие».
 *   Бизнес-разнос выполняется по sourceForm: «Сотрудник» и
 *   «По направлению» относятся к В2, «Направление» — к В3,
 *   goods — товарная позиция (для классификации).
 * ============================================================ */

function isVyrabotkaReferralForm(form) {
  return cellStr(form).toLowerCase() === "направление";
}

function isVyrabotkaOwnReferralForm(form) {
  return cellStr(form).toLowerCase() === "по направлению";
}

function normalizeVyrabotkaOwnForm(form) {
  return isVyrabotkaOwnReferralForm(form) ? "" : cellStr(form);
}

function vyrabotkaSourceForm(form) {
  const value = cellStr(form);
  if (isVyrabotkaReferralForm(value)) return "Направление";
  if (isVyrabotkaOwnReferralForm(value)) return "По направлению";
  return value || "Сотрудник";
}

function parseVyrabotka(rows, info, ws) {
  // --- шапка: строка с «Номенклатура» и колонки по названиям ---
  let hIdx = -1, nomenCol = -1;
  outer:
  for (let i = 0; i < Math.min(rows.length, 30); i++) {
    const r = rows[i] || [];
    for (let c = 0; c < r.length; c++) {
      if (cellStr(r[c]) === "Номенклатура") { hIdx = i; nomenCol = c; break outer; }
    }
  }
  if (hIdx < 0) throw new Error("не найдена шапка с колонкой «Номенклатура»");
  const cols = { qty: -1, sum: -1, sUsl: -1, sTov: -1, sUslRef: -1, sTovRef: -1 };
  const hnorm = v => cellStr(v).replace(/\s+/g, " "); // переносы строк в шапке → пробел
  for (let i = Math.max(0, hIdx - 5); i <= hIdx + 1; i++) {
    const r = rows[i] || [];
    for (let c = 0; c < r.length; c++) {
      const v = hnorm(r[c]);
      if (v === "Количество") cols.qty = c;
      else if (v === "Сумма") cols.sum = c;
      else if (v === "Сумма услуги") cols.sUsl = c;
      else if (v === "Сумма товары") cols.sTov = c;
      else if (v === "Сумма услуги прочее участие") cols.sUslRef = c;
      else if (v === "Сумма товары прочее участие") cols.sTovRef = c;
    }
  }
  if (cols.qty < 0) throw new Error("не найдена колонка «Количество»");
  const juneFmt = cols.sUsl >= 0; // формат с раздельными суммами
  if (!juneFmt && cols.sum < 0) throw new Error("не найдена колонка «Сумма»");
  const leafByNomenCol = nomenCol > 0; // апрельский формат: номенклатура в отдельной колонке

  // --- строки данных до «Итого» ---
  const data = [];
  let itogo = null;
  for (let i = hIdx + 1; i < rows.length; i++) {
    const r = rows[i] || [];
    const a = cellStr(r[0]);
    if (a === "Итого") {
      itogo = { q: parseRuNumber(r[cols.qty]), s: juneFmt ? (parseRuNumber(r[cols.sUsl]) || 0) + (parseRuNumber(r[cols.sTov]) || 0) : parseRuNumber(r[cols.sum]) };
      break;
    }
    if (a === "Сотрудник" || a === "Специализация") continue; // повторы шапки
    data.push({ i, r, a });
  }
  if (!data.length) throw new Error("нет данных после шапки");

  const readSums = r => {
    if (juneFmt) {
      const services = parseRuNumber(r[cols.sUsl]), goods = parseRuNumber(r[cols.sTov]);
      const referredServices = parseRuNumber(r[cols.sUslRef]), referredGoods = parseRuNumber(r[cols.sTovRef]);
      return {
        sOwn: (services || 0) + (goods || 0),
        sRef: (referredServices || 0) + (referredGoods || 0),
        goods: goods > 0 || referredGoods > 0,
        revenueMissing: ![services, goods, referredServices, referredGoods].some(Number.isFinite),
      };
    }
    const sum = parseRuNumber(r[cols.sum]);
    return { sOwn: sum || 0, sRef: 0, goods: false, revenueMissing: !Number.isFinite(sum) };
  };

  let result = null, checked = false;

  if (leafByNomenCol) {
    // апрельский формат: лист = заполненная колонка «Номенклатура»
    const r0 = buildItemsApril(data, cols, nomenCol, info, readSums);
    result = r0;
    checked = validateVy(r0.items, itogo);
  } else {
    // июньский формат: уровни группировок
    const levels = getRowLevels(ws);
    const candidates = [];
    if (levels) {
      for (const shift of [0, 1]) {
        candidates.push(() => buildItemsJune(data, cols, readSums, info,
          row => (levels[row.i + shift] || 0)));
      }
    }
    // резерв: лист = строка с кодом номенклатуры в скобках на конце
    candidates.push(() => buildItemsJune(data, cols, readSums, info, null));
    for (const make of candidates) {
      const r0 = make();
      if (r0.items.length && validateVy(r0.items, itogo)) { result = r0; checked = true; break; }
      if (!result && r0.items.length) result = r0;
    }
  }
  if (!result || !result.items.length) throw new Error("не удалось выделить позиции");
  if (!result.doctorRaw) throw new Error("не удалось определить сотрудника (нет «Отбор»/«Сотрудник:» в шапке)");
  return { doctorRaw: result.doctorRaw, items: result.items, checked };
}

function validateVy(items, itogo) {
  if (!itogo || itogo.q == null) return false;
  const q = items.reduce((a, it) => a + (it.q || 0), 0);
  const s = items.reduce((a, it) => a + (it.sOwn || 0) + (it.sRef || 0), 0);
  const sRef = items.reduce((a, it) => a + (it.sRef || 0), 0);
  const okQ = Math.abs(q - itogo.q) < 0.5;
  // в апрельском формате «Итого» включает направления в той же колонке суммы;
  // в июньском — own-суммы отдельно. Допускаем оба варианта.
  const okS = itogo.s == null || Math.abs(s - itogo.s) < 1 || Math.abs((s - sRef) - itogo.s) < 1;
  return okQ && okS;
}

/* Апрельский формат: иерархия Форма участия > Сотрудник > Товар/Услуги > Категория, лист по колонке номенклатуры */
function buildItemsApril(data, cols, nomenCol, info, readSums) {
  const items = [];
  let form = "", sectionGoods = false, doctorRaw = info.otborName || null;
  for (const { r, a } of data) {
    const nomen = cellStr(r[nomenCol]);
    const q = parseRuNumber(r[cols.qty]);
    if (nomen) {
      const sums = readSums(r);
      const isRefForm = isVyrabotkaReferralForm(form);
      items.push({
        form: isRefForm ? "" : normalizeVyrabotkaOwnForm(form),
        sourceForm: vyrabotkaSourceForm(form),
        cat: a || "",
        n: nomen, q: q || 0,
        sOwn: isRefForm ? 0 : sums.sOwn,
        sRef: (isRefForm ? sums.sOwn : 0) + sums.sRef,
        ...(sums.revenueMissing ? { revenueMissing: true } : {}),
        goods: sums.goods || sectionGoods,
      });
      continue;
    }
    if (!a) { form = form || ""; continue; } // пустая строка формы участия = основной исполнитель
    if (isVyrabotkaReferralForm(a)) { form = "Направление"; continue; }
    if (isVyrabotkaOwnReferralForm(a)) { form = "По направлению"; continue; }
    if (a === "Товар") { sectionGoods = true; continue; }
    if (a === "Услуги") { sectionGoods = false; continue; }
    if (doctorRaw && fioScore(a, doctorRaw) >= 0.85) { doctorRaw = a; continue; }
    if (!doctorRaw && fioTokens(a).length >= 2 && fioTokens(a).length <= 4 && q != null) { doctorRaw = a; continue; }
    // иначе категория — позиции берут её из своей колонки A
  }
  return { items, doctorRaw };
}

/* Июньский формат: Сотрудник > Филиал > Форма участия > Категория выработки, лист в колонке A.
   getLv — уровень группировки строки (или null: резервная эвристика по коду в скобках). */
function buildItemsJune(data, cols, readSums, info, getLv) {
  const items = [];
  let doctorRaw = info.otborName || null;
  const looksLeaf = a => /\([^()]*\d[^()]*\)\s*$/.test(a); // «… (СЛ000014161)», «… (343)», «… (291/4)»
  const looksFilial = a => /^(ооо|ип|ао|зао)\s/i.test(a) || /^«.*»/.test(a);

  if (getLv) {
    // определяем максимальный уровень (листья) по строкам с именем и количеством
    let maxLv = 0;
    for (const row of data) {
      if (row.a && parseRuNumber(row.r[cols.qty]) != null) maxLv = Math.max(maxLv, getLv(row));
    }
    if (maxLv === 0) return { items: [], doctorRaw };
    const stack = {};
    for (const row of data) {
      const lv = getLv(row);
      const q = parseRuNumber(row.r[cols.qty]);
      if (lv >= maxLv && row.a) {
        // лист
        const sums = readSums(row.r);
        const form = stack[maxLv - 2] != null ? stack[maxLv - 2] : "";
        const isRefForm = isVyrabotkaReferralForm(form);
        items.push({
          form: isRefForm ? "" : normalizeVyrabotkaOwnForm(form),
          sourceForm: vyrabotkaSourceForm(form),
          cat: stack[maxLv - 1] || "",
          n: row.a, q: q || 0,
          sOwn: isRefForm ? 0 : sums.sOwn,
          sRef: (isRefForm ? sums.sOwn : 0) + sums.sRef,
          ...(sums.revenueMissing ? { revenueMissing: true } : {}),
          goods: sums.goods,
        });
      } else if (lv < maxLv) {
        stack[lv] = row.a; // может быть пустым (форма участия = основной исполнитель)
        for (let d = lv + 1; d < maxLv; d++) delete stack[d];
        if (row.a && doctorRaw && fioScore(row.a, doctorRaw) >= 0.85) doctorRaw = row.a;
        else if (row.a && !doctorRaw && !looksFilial(row.a) && fioTokens(row.a).length >= 2 && fioTokens(row.a).length <= 4) doctorRaw = row.a;
      }
    }
    return { items, doctorRaw };
  }

  // резерв без уровней: лист — по коду в скобках; группы — стек по эвристике
  let form = "", cat = "";
  for (const row of data) {
    const { r, a } = row;
    const q = parseRuNumber(r[cols.qty]);
    if (a && looksLeaf(a)) {
      const sums = readSums(r);
      const isRefForm = isVyrabotkaReferralForm(form);
      items.push({
        form: isRefForm ? "" : normalizeVyrabotkaOwnForm(form),
        sourceForm: vyrabotkaSourceForm(form),
        cat, n: a, q: q || 0,
        sOwn: isRefForm ? 0 : sums.sOwn,
        sRef: (isRefForm ? sums.sOwn : 0) + sums.sRef,
        ...(sums.revenueMissing ? { revenueMissing: true } : {}),
        goods: sums.goods,
      });
      continue;
    }
    if (!a) { if (q != null) form = ""; continue; } // безымянная форма участия
    if (isVyrabotkaReferralForm(a)) { form = "Направление"; continue; }
    if (isVyrabotkaOwnReferralForm(a)) { form = "По направлению"; continue; }
    if (doctorRaw && fioScore(a, doctorRaw) >= 0.85) { doctorRaw = a; continue; }
    if (looksFilial(a)) { form = ""; continue; }
    if (["Ассистент", "Направил", "Прочее участие"].includes(a)) { form = a; continue; }
    cat = a; // категория выработки
  }
  return { items, doctorRaw };
}

/* ============================================================
 * НАЗНАЧЕНИЯ (по врачу, за 1 или 3 месяца)
 * Иерархия: Направивший врач > [необязательные группы] > Номенклатура > документы.
 * Колонки: Количество назначено | Количество выполнено | Продажи (Кол-во, Сумма)
 * ============================================================ */
function naznachTotalsMatch(items, totals) {
  if (!totals) return false;
  const sums = items.reduce((acc, item) => {
    acc.assigned += item.a;
    acc.done += item.d;
    acc.soldQ += item.sq;
    acc.soldSum += item.ss;
    return acc;
  }, { assigned: 0, done: 0, soldQ: 0, soldSum: 0 });
  return Math.abs(sums.assigned - totals.assigned) < 0.5
    && Math.abs(sums.done - totals.done) < 0.5
    && Math.abs(sums.soldQ - totals.soldQ) < 0.5
    && Math.abs(sums.soldSum - totals.soldSum) < 1;
}

function selectNaznachItems(candidates, detailItems, ws, totals) {
  const variants = [];
  const fromDetails = [...detailItems.values()];
  if (fromDetails.length) variants.push(fromDetails);

  const levels = ws ? getRowLevels(ws) : null;
  let deepest = null;
  if (levels) {
    for (const shift of [0, 1]) {
      const byLevel = new Map();
      for (const row of candidates) {
        const level = levels[row.i + shift] || 0;
        if (!byLevel.has(level)) byLevel.set(level, []);
        byLevel.get(level).push(row.item);
      }
      const orderedLevels = [...byLevel.keys()].sort((a, b) => b - a);
      for (const level of orderedLevels) {
        const items = byLevel.get(level);
        if (!deepest && items.length) deepest = items;
        variants.push(items);
      }
    }
  }

  const all = candidates.map(row => row.item);
  variants.push(all);
  return variants.find(items => naznachTotalsMatch(items, totals))
    || fromDetails
    || deepest
    || all;
}

function isNaznachGoodsGroup(value) {
  return /^товары(?:\s|\(|$)/i.test(cellStr(value));
}

/* В плоской настройке отчёта 1С отдельной строки «Товары» нет.
 * Товарную номенклатуру можно восстановить по её коду: актуальные карточки
 * имеют префикс «СЛ», старые карточки — короткие серии «О»/«Ж».
 * Часть услуг тоже заведена в серии «СЛ», поэтому сначала исключаем их
 * по выполненному количеству и устойчивым названиям медицинских услуг. */
function isNaznachServiceNomenclature(value, completed = 0) {
  if ((Number(completed) || 0) > 0) return true;
  const name = cellStr(value).toLowerCase().replace(/\s+/g, " ");
  return /^(?:нг\d+\s+)?(?:онлайн\s+)?(?:прием(?:\s|\(|$)|консультац)/i.test(name)
    || /(?:^|[\s.])(?:узи|уздг)(?:\s|$|[(/])/i.test(name)
    || /(эхокардио|эхо-кг|холтер|велоэргометр)/i.test(name)
    || /(пункционн[а-яё]*\s+биопс|под контролем узи)/i.test(name)
    || /(введение препарата|инъекц|капельн|внутривенн|внутримышечн)/i.test(name)
    || /(установка системы|мониторинг[а-яё]*\s+глюкоз)/i.test(name)
    || /(?:^|\s)(?:массаж|осмотр)(?:\s|$|[(/])/i.test(name)
    || /(ультразвуков[а-яё]*\s+исследован|ударно-волнов|электромагнитн[а-яё]*\s+стимуляц)/i.test(name);
}

function isNaznachGoodsNomenclature(value, completed = 0) {
  if (isNaznachServiceNomenclature(value, completed)) return false;
  const name = cellStr(value);
  return /\((?:с[лl]|s[лl])\s*\d{4,}\)\s*$/i.test(name)
    || /\([оoж]\s*\d{2,}\)\s*$/i.test(name);
}

function parseNaznacheniya(rows, info, ws) {
  const hIdx = findRowIdx(rows, r => rowText(r).includes("Количество назначено"));
  if (hIdx < 0) throw new Error("не найдена шапка «Количество назначено»");
  const hr = (rows[hIdx] || []).map(cellStr);
  const cA = hr.findIndex(v => v === "Количество назначено");
  const cAssignedSum = hr.findIndex(v => /^(?:Сумма назначений|Сумма назначено|Назначено,\s*₽)$/i.test(v));
  const cD = hr.findIndex(v => v === "Количество выполнено");
  const cP = hr.findIndex(v => v === "Продажи");
  if (cA < 0 || cD < 0) throw new Error("не найдены колонки назначено/выполнено");
  // «Продажи» — объединённая: ниже строка «Количество | Сумма»
  let cPQ = cP, cPS = cP < 0 ? -1 : cP + 1;
  const sub = (rows[hIdx + 1] || []).map(cellStr);
  const subQ = cP < 0 ? -1 : sub.findIndex((v, i) => i >= cP && v === "Количество");
  if (subQ >= 0) { cPQ = subQ; cPS = sub.findIndex((v, i) => i > subQ && v === "Сумма"); if (cPS < 0) cPS = subQ + 1; }
  if (hr[cPS] || (subQ >= 0 && sub[cPS] && sub[cPS] !== "Сумма")) cPS = -1;
  // При группировке документов не выдаём неполную сумму за итог по услуге.
  function addAmounts(item, row, assigned, soldQ) {
    const sales = parseRuNumber(row[cPS]);
    item.ss += sales || 0;
    if (cPS < 0 || (soldQ && sales == null)) item.salesAmountMissing = true;
    if (cAssignedSum >= 0 && item.assignedSum !== null) {
      const amount = parseRuNumber(row[cAssignedSum]);
      item.assignedSum = assigned && amount == null ? null : (item.assignedSum || 0) + (amount || 0);
    }
  }
  let cDetailNomen = -1, cPatient = -1, cPatientId = -1, cExecutor = -1;
  for (let i = hIdx; i <= Math.min(hIdx + 3, rows.length - 1); i++) {
    const labels = (rows[i] || []).map(cellStr);
    const nomenclature = labels.findIndex(v => v === "Номенклатура");
    if (nomenclature >= 0) cDetailNomen = nomenclature;
    const patient = labels.findIndex(v => /^(Клиент|Пациент|ФИО пациента)$/i.test(v));
    if (patient >= 0) cPatient = patient;
    const patientId = labels.findIndex(v => /^(ID|Идентификатор|Код) (клиента|пациента)$/i.test(v));
    if (patientId >= 0) cPatientId = patientId;
    const executor = labels.findIndex(v => /врач\s*[-–]?\s*исполнитель/i.test(v));
    if (executor >= 0) cExecutor = executor;
  }
  const patientAssignments = [];
  let missingPatientNames = false;
  const roleText = rows.slice(0, hIdx).map(rowText).join(" ").toLowerCase();
  const referralRole = /трудовая роль/.test(roleText) ? /трудовая роль[^|]*назначени[^|]*направление/.test(roleText) : false;

  const detailRe = /^(Прием|Оказание услуг|Заявка|Событие|Документ|Обращение|Чек|Счет|Лист)\s/;
  let doctorRaw = info.otborName || null;
  let docTotals = null;
  const candidates = [];
  // В новых вариантах отчёта промежуточные группы тоже содержат итоги.
  // Строки документов хранят фактическую номенклатуру — агрегируем их в первую очередь.
  const detailItems = new Map();
  const levels = ws ? getRowLevels(ws) : null;
  const hierarchy = {};
  const rememberHierarchy = (rowIndex, label) => {
    const level = levels ? (levels[rowIndex] || 0) : 0;
    for (const key of Object.keys(hierarchy)) {
      if (Number(key) >= level) delete hierarchy[key];
    }
    hierarchy[level] = label;
  };
  const inGoodsGroup = () => Object.values(hierarchy).some(isNaznachGoodsGroup);
  const sourceGroupPath = nomenclature => Object.entries(hierarchy)
    .sort((a, b) => Number(a[0]) - Number(b[0]))
    .map(([, label]) => cellStr(label))
    .filter(label => label
      && label !== nomenclature
      && !(doctorRaw && fioScore(label, doctorRaw) >= 0.85));
  for (let i = hIdx + 1; i < rows.length; i++) {
    const r = rows[i] || [];
    const a = cellStr(r[0]);
    if (!a) continue;
    if (a === "Итого") break;
    if (a === "Номенклатура/Специализация" || a === "Документ" || a === "Направивший врач") continue;
    const detailNomen = cDetailNomen >= 0 ? cellStr(r[cDetailNomen]) : "";
    if (detailNomen) {
      const goods = inGoodsGroup();
      const name = cPatient >= 0 ? cellStr(r[cPatient]) : "";
      if (!name && (parseRuNumber(r[cA]) > 0 || (cellStr(r[cA]) && parseRuNumber(r[cA]) == null))) missingPatientNames = true;
      if (name) patientAssignments.push({ name, patientId: cPatientId >= 0 ? cellStr(r[cPatientId]) || null : null,
        n: detailNomen, executor: cExecutor >= 0 ? cellStr(r[cExecutor]) : "",
        assigned: parseRuNumber(r[cA]), goods: Boolean(goods || isNaznachGoodsNomenclature(detailNomen, parseRuNumber(r[cD]) || 0)) });
      const groupPath = sourceGroupPath(detailNomen);
      const detailKey = `${goods ? "goods" : "service"}\u0000${groupPath.join("\u0001")}\u0000${detailNomen}`;
      let item = detailItems.get(detailKey);
      if (!item) {
        item = { n: detailNomen, a: 0, d: 0, sq: 0, ss: 0, goods, groupPath };
        detailItems.set(detailKey, item);
      }
      const assigned = parseRuNumber(r[cA]) || 0;
      const soldQ = parseRuNumber(r[cPQ]) || 0;
      item.a += assigned;
      item.d += parseRuNumber(r[cD]) || 0;
      item.sq += soldQ;
      addAmounts(item, r, assigned, soldQ);
      continue;
    }
    if (detailRe.test(a)) continue;
    rememberHierarchy(i, a);
    const assigned = parseRuNumber(r[cA]) || 0;
    const done = parseRuNumber(r[cD]) || 0;
    const soldQ = parseRuNumber(r[cPQ]) || 0;
    const soldSum = parseRuNumber(r[cPS]) || 0;
    // строка врача
    if ((doctorRaw && fioScore(a, doctorRaw) >= 0.85) || (!doctorRaw && !docTotals && fioTokens(a).length >= 2 && fioTokens(a).length <= 4 && assigned > 0)) {
      doctorRaw = a;
      docTotals = { assigned, done, soldQ, soldSum };
      continue;
    }
    if (assigned === 0 && done === 0 && soldQ === 0 && soldSum === 0) continue;
    const item = { n: a, a: assigned, d: done, sq: soldQ, ss: 0, goods: inGoodsGroup(), groupPath: sourceGroupPath(a) };
    addAmounts(item, r, assigned, soldQ);
    candidates.push({ i, item });
  }
  if (!doctorRaw) throw new Error("не удалось определить направившего врача");
  const items = selectNaznachItems(candidates, detailItems, ws, docTotals);
  for (const item of items) {
    item.goods = Boolean(item.goods || isNaznachGoodsNomenclature(item.n, item.d));
  }
  if (!items.length) throw new Error("не найдено ни одной позиции назначений");
  const checked = naznachTotalsMatch(items, docTotals);
  return { doctorRaw, items, totals: docTotals, checked, patientAssignments,
    patientDetailsAvailable: cPatient >= 0 && cDetailNomen >= 0 && referralRole && !missingPatientNames };
}

/* Пациенты по врачам: только строки пациентов, без итогов клиники/врача и услуг. */
function parsePrimaryPatients(rows, info, ws) {
  const hIdx = findRowIdx(rows, row => row.some(value => cellStr(value) === "Количество первичных"));
  if (hIdx < 0) throw new Error("не найдена шапка первичных пациентов");
  const headers = rows[hIdx].map(cellStr);
  const col = label => headers.indexOf(label);
  const C = { primary: col("Количество первичных"), primaryClinic: col("Количество первичных клиника"),
    visits: col("Количество итого"), revenue: col("Сумма") };
  const sourceHeader = rows.slice(hIdx, hIdx + 5).find(row => row.some(value => cellStr(value) === "Источник информации"));
  const sourceCol = sourceHeader ? sourceHeader.findIndex(value => cellStr(value) === "Источник информации") : -1;
  const levels = getRowLevels(ws || {});
  if (!levels || sourceCol < 0 || Object.values(C).some(index => index < 0)) throw new Error("для отчёта первичных пациентов нужны уровни Клиника → Врач → Клиент → Услуга и подписанные колонки");
  const numeric = (row, index) => cellStr(row[index]) === "" ? 0 : parseRuNumber(row[index]);
  const perDoc = [];
  let doctor = null;
  for (let i = hIdx + 1; i < rows.length; i++) {
    const row = rows[i] || [], name = cellStr(row[0]), level = levels[i] || 0;
    if (!name || ["Врач", "Клиент", "Услуга", "Итого"].includes(name)) continue;
    if (level === 0) {
      doctor = null;
    } else if (level === 1) {
      doctor = { raw: name, patients: [], totals: Object.fromEntries(Object.entries(C).map(([key, index]) => [key, numeric(row, index)])) };
      perDoc.push(doctor);
    } else if (level === 2 && doctor) {
      doctor.patients.push({ name, source: cellStr(row[sourceCol]),
        ...Object.fromEntries(Object.entries(C).map(([key, index]) => [key, numeric(row, index)])) });
    }
  }
  if (!perDoc.length || !perDoc.some(doctor => doctor.patients.length)) throw new Error("не найдены пациенты по врачам");
  // Итог клиники считает уникальных людей и не складывается по врачам.
  const checked = perDoc.every(doctor => Object.keys(C).every(key => doctor.totals[key] != null
    && doctor.patients.every(patient => patient[key] != null)
    && Math.abs(doctor.patients.reduce((sum, patient) => sum + patient[key], 0) - doctor.totals[key]) < .02));
  return { perDoc, checked };
}

/* ---------- КЛИЕНТСКАЯ БАЗА / ДАВНОСТЬ ПОСЕЩЕНИЙ (по врачу, любое окно) ---------- */
function parseKB(rows, info) {
  const hIdx = findRowIdx(rows, r => cellStr(r[0]).replace(/\s/g, "") === "№п/п");
  if (hIdx < 0) throw new Error("не найдена шапка «№ п/п»");
  const hr = (rows[hIdx] || []).map(cellStr);
  const cSum = hr.findIndex(v => v === "Сумма");
  const cVis = hr.findIndex(v => v.includes("Количество посещений"));
  const cRec = hr.findIndex(v => v.includes("Давность"));
  const cName = hr.findIndex(v => /^(Клиент|Пациент|ФИО)$/i.test(v));
  const cId = hr.findIndex(v => /^(ID|Идентификатор|Код клиента|Код пациента|GUID)$/i.test(v));
  const clients = [];
  for (let i = hIdx + 1; i < rows.length; i++) {
    const r = rows[i] || [];
    const num = parseRuNumber(r[0]);
    const name = cellStr(r[cName >= 0 ? cName : 1]);
    if (num == null || !name) {
      if (cellStr(r[0]) === "Итого" || rowText(r).trim() === "") continue;
      if (clients.length) break;
      continue;
    }
    clients.push({
      name,
      patientId: cId >= 0 ? (cellStr(r[cId]) || null) : null,
      s: parseRuNumber(r[cSum >= 0 ? cSum : 4]) || 0,
      v: parseRuNumber(r[cVis >= 0 ? cVis : 5]) || 0,
      r: parseRuNumber(r[cRec >= 0 ? cRec : 8]),
    });
  }
  if (!info.otborName) throw new Error("не удалось определить сотрудника (нет строки «Отбор»)");
  if (!clients.length) throw new Error("не найдено ни одного клиента");
  return { doctorRaw: info.otborName, clients };
}

/* ---------- ВОЗВРАЩАЕМОСТЬ ПЕРВИЧКИ (общая, окно 1/3/6/12 мес) ---------- */
function parsePervichka(rows, info, ws = {}) {
  const hIdx = findRowIdx(rows, r => cellStr(r[0]) === "Врач");
  if (hIdx < 0) throw new Error("не найдена шапка «Врач»");
  // Новые настройки 1С могут сдвинуть колонки. Старые файлы без подписей читаем по прежним позициям.
  const headers = [rows[hIdx]];
  for (const row of rows.slice(hIdx + 1, hIdx + 4)) {
    if (cellStr(row[0]) && cellStr(row[0]) !== "Клиент") break;
    headers.push(row);
  }
  const column = (pattern, fallback) => {
    for (const row of headers) {
      const found = row.findIndex(value => {
        const label = cellStr(value).toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ");
        return !/%|процент|доля/.test(label) && pattern.test(label);
      });
      if (found >= 0) return found;
    }
    return fallback;
  };
  const C = {
    visits: column(/(?:количество|число|всего).*посещ|^посещени[еяй](?:\s|$)|^визитов$/, 6),
    first: column(/первичн|^первые\s+посещ|^впервые/, 9),
    ret: column(/^(?:(?:количество|число)\s+)?вернул|^возврат/, 11),
    notRet: column(/не\s*вернул|не\s*возврат/, 12),
  };
  const levels = getRowLevels(ws);
  const dataRows = [];
  let itogoFirst = null;
  for (let i = hIdx + 1; i < rows.length; i++) {
    const r = rows[i] || [];
    const name = cellStr(r[0]);
    if (!name) continue;
    if (name === "Клиент") continue;
    const values = Object.fromEntries(Object.entries(C).map(([key, index]) => [key, parseRuNumber(r[index])]));
    if (Object.values(values).every(value => value == null)) continue;
    // В 1С пустая числовая ячейка обозначает ноль. Непустой некорректный текст остаётся null.
    for (const [key, index] of Object.entries(C)) if (cellStr(r[index]) === "") values[key] = 0;
    const row = { i, raw: name, ...values };
    if (name === "Итого") { if (itogoFirst == null) itogoFirst = row.first; continue; }
    dataRows.push(row);
  }
  const body = dataRows;
  if (!body.length) throw new Error("нет данных после шапки");
  const candidates = [];
  if (levels) {
    for (const shift of [0, 1]) {
      const lv = d => levels[d.i + shift] || 0;
      const minLv = Math.min(...body.map(lv));
      candidates.push(body.filter(d => lv(d) === minLv));
    }
  }
  // Плоская таблица содержит только врачей: greedy раньше принимал следующих врачей за пациентов.
  candidates.push(body);
  {
    const greedy = [];
    let k = 0;
    while (k < body.length) {
      const doc = body[k];
      greedy.push(doc);
      k++;
      let acc = 0;
      while (k < body.length && acc < doc.first) {
        acc += body[k].first;
        k++;
      }
    }
    candidates.push(greedy);
  }
  let perDoc = null;
  if (itogoFirst != null) {
    perDoc = candidates.find(c => c.length && Math.abs(c.reduce((a, d) => a + d.first, 0) - itogoFirst) < 0.5);
  }
  if (!perDoc && !levels && !rows.slice(hIdx + 1).some(row => cellStr(row[0]) === "Клиент")) perDoc = body;
  if (!perDoc) perDoc = candidates.find(c => c.length && c.length < body.length) || candidates[candidates.length - 1];
  if (!perDoc || !perDoc.length) throw new Error("не удалось выделить строки врачей");
  return { perDoc, checked: itogoFirst != null && Math.abs(perDoc.reduce((sum, row) => sum + row.first, 0) - itogoFirst) < 0.5 };
}

/* ---------- ПРОСТОЙ / ЗАГРУЗКА РАСПИСАНИЯ (общая, за месяц) ---------- */
function parseProstoy(rows) {
  const hIdx = findRowIdx(rows, r => cellStr(r[0]) === "Сотрудник" && rowText(r).includes("Продолжительность по графику"));
  if (hIdx < 0) throw new Error("не найдена шапка «Сотрудник … Продолжительность по графику»");
  // колонки по объединённой шапке (две строки)
  const hr1 = (rows[hIdx] || []).map(cellStr);
  const hr2 = (rows[hIdx + 1] || []).map(cellStr);
  const cGraf = hr1.findIndex(v => v.includes("Продолжительность по графику"));
  const cPatientTime = hr1.findIndex(v => v.includes("Время работы с пациентом"));
  const patientTimeEnd = hr1.findIndex((v, c) => c > cPatientTime && v);
  const cActual = cPatientTime < 0 ? -1 : hr2.findIndex((v, c) => v === "Факт" && c >= cPatientTime && (patientTimeEnd < 0 || c < patientTimeEnd));
  // Объединённый заголовок начинается с «Нормы»; фактическое время — отдельная подколонка.
  // Старые выгрузки без подколонок содержат время прямо под основным заголовком.
  const cFact = cActual >= 0 ? cActual : cPatientTime;
  const cJournal = hr1.findIndex(v => v.includes("Загруженность по журналу"));
  let cZayavki = -1, cSched = -1, cZayavkiNv = -1, cSchedNv = -1;
  for (let c = 0; c < hr2.length; c++) {
    const v = hr2[c];
    if (v === "Занято заявками" && cZayavki < 0 && (cJournal < 0 || c >= cJournal)) cZayavki = c;
    else if (v.startsWith("Занятость расписания") && !v.includes("не выполненные") && cSched < 0) cSched = c;
    else if (v.startsWith("Занято заявками, вкл")) cZayavkiNv = c;
    else if (v.includes("вкл. не выполненные, %") || (v.startsWith("Занятость расписания, вкл"))) cSchedNv = c;
  }
  const perDoc = [];
  for (let i = hIdx + 2; i < rows.length; i++) {
    const r = rows[i] || [];
    const name = cellStr(r[0]);
    if (!name || name === "Итого") continue;
    const norma = parseHoursMin(r[cGraf >= 0 ? cGraf : 5]);
    const fact = parseHoursMin(r[cFact >= 0 ? cFact : 6]);
    const zayavki = parseHoursMin(r[cZayavki >= 0 ? cZayavki : 11]);
    const schedPct = parseRuNumber(r[cSched >= 0 ? cSched : 12]);
    const zayavkiNv = parseHoursMin(r[cZayavkiNv >= 0 ? cZayavkiNv : 13]);
    const schedNvPct = parseRuNumber(r[cSchedNv >= 0 ? cSchedNv : 14]);
    if (norma == null && fact == null && zayavki == null && schedPct == null) continue;
    perDoc.push({ raw: name, spec: cellStr(r[3]), normaMin: norma, factMin: fact, zayavkiMin: zayavki, schedPct, zayavkiNvMin: zayavkiNv, schedNvPct });
  }
  if (!perDoc.length) throw new Error("не найдено строк с данными");
  return { perDoc };
}

/* ---------- СОБСТВЕННАЯ ЗАПИСЬ В 1С (общая, за месяц) ---------- */
function parseZapis(rows) {
  const hIdx = findRowIdx(rows, r => cellStr(r[0]) === "Сотрудник" && rowText(r).includes("Записи на прием"));
  if (hIdx < 0) throw new Error("не найдена шапка «Сотрудник … Записи на прием»");
  const hr = rows[hIdx].map(cellStr);
  const col = name => hr.findIndex(v => v === name);
  const cCreated = col("Созданные клиенты"), cZapis = col("Записи на прием"), cOkaz = col("Оказания услуг"), cOther = col("Прочие события"), cTotal = col("Итого");
  if (cZapis < 0) throw new Error("не найдена колонка «Записи на прием»");
  let cDate = (rows[hIdx + 1] || []).map(cellStr).findIndex(v => v === "Дата выполнения");
  if (cDate < 0) cDate = 9;
  const perDoc = [];
  for (let i = hIdx + 2; i < rows.length; i++) {
    const r = rows[i] || [];
    const name = cellStr(r[0]);
    if (!name) continue;
    if (cellStr(r[cDate])) continue;
    if (name === "Итого") break;
    if (name === "Сотрудник не заполнен") continue;
    const total = parseRuNumber(r[cTotal]);
    if (total == null) continue;
    if (/^(Заявка|Событие|Документ|Обращение|Лист|Чек)/.test(name)) continue;
    perDoc.push({
      raw: name,
      created: parseRuNumber(r[cCreated]) || 0,
      zapis: parseRuNumber(r[cZapis]) || 0,
      okaz: parseRuNumber(r[cOkaz]) || 0,
      other: parseRuNumber(r[cOther]) || 0,
      total: total || 0,
    });
  }
  if (!perDoc.length) throw new Error("не найдено строк сотрудников");
  return { perDoc };
}

/* ---------- обработка файла ---------- */

function acceptSlotReplacement(label, existing, nextValue, log, options = {}) {
  if (existing == null) return true;
  try {
    if (JSON.stringify(existing) === JSON.stringify(nextValue)) {
      log.status = "пропущено";
      log.skipReason = "identical";
      log.note = `${label}: в базе уже есть идентичные данные`;
      return false;
    }
  } catch (_) { /* comparison is only an optimization */ }
  if (options.replaceExisting) {
    log.replaced = true;
    return true;
  }
  if (!confirm(`${label}: за этот период данные уже загружены.\n\nЗаменить их новой версией? Предыдущее состояние останется в резервной копии перед импортом.`)) {
    log.status = "пропущено";
    log.skipReason = "kept-existing";
    log.note = `${label}: пользователь оставил предыдущую версию`;
    return false;
  }
  log.replaced = true;
  return true;
}

function finalizeFileLog(log) {
  DB.fileLog.unshift(Object.assign({ ts: Date.now() }, log));
  if (DB.fileLog.length > 300) DB.fileLog.length = 300;
  return log;
}

let xlsxParseWorker = null;
let xlsxParseActive = null;
const xlsxParseQueue = [];
let xlsxParseSequence = 0;

function xlsxParseAbortError() {
  const error = new Error("Импорт остановлен пользователем");
  error.name = "AbortError";
  return error;
}

function createXlsxParseWorker() {
  const source = bundledXlsxSource || document.getElementById("lib-xlsx")?.textContent;
  if (!source) throw new Error("Не найден встроенный парсер XLSX");
  const code = `${source}\n${fixMojibake.toString()}\nself.onmessage = function(event) {
    const { id, buffer } = event.data;
    try {
      self.postMessage({ id, progress: "read" });
      const book = XLSX.read(buffer, { type: "array", cellStyles: true });
      const sheet = book.Sheets[book.SheetNames[0]];
      if (!sheet) throw new Error("В файле нет листа с данными");
      self.postMessage({ id, progress: "rows" });
      const rows = fixMojibake(XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: null }));
      self.postMessage({ id, rows, rowLevels: sheet["!rows"] || null });
    } catch (error) {
      self.postMessage({ id, error: error.message || String(error) });
    }
  };`;
  const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
  try { return new Worker(url); }
  finally { URL.revokeObjectURL(url); }
}

function pumpXlsxParseQueue() {
  if (xlsxParseActive || !xlsxParseQueue.length) return;
  if (!xlsxParseWorker) {
    try {
      xlsxParseWorker = createXlsxParseWorker();
      xlsxParseWorker.onmessage = event => {
        const message = event.data || {};
        const job = xlsxParseActive;
        if (!job || message.id !== job.id) return;
        if (message.progress) {
          const progress = document.getElementById("importProgress");
          if (progress) progress.textContent = `${job.name}: ${message.progress === "read" ? "читаем книгу" : "разбираем строки"}…`;
          return;
        }
        xlsxParseActive = null;
        if (message.error) job.reject(new Error(message.error));
        else job.resolve({ rows: message.rows, ws: { "!rows": message.rowLevels } });
        pumpXlsxParseQueue();
      };
      xlsxParseWorker.onerror = event => {
        const error = new Error(event.message || "Ошибка фонового разбора XLSX");
        xlsxParseWorker.terminate();
        xlsxParseWorker = null;
        if (xlsxParseActive) xlsxParseActive.reject(error);
        xlsxParseActive = null;
        for (const job of xlsxParseQueue.splice(0)) job.reject(error);
      };
    } catch (error) {
      for (const job of xlsxParseQueue.splice(0)) job.reject(error);
      return;
    }
  }
  const job = xlsxParseQueue.shift();
  xlsxParseActive = job;
  xlsxParseWorker.postMessage({ id: job.id, buffer: job.buffer }, [job.buffer]);
}

function cancelXlsxParse() {
  if (xlsxParseWorker) xlsxParseWorker.terminate();
  xlsxParseWorker = null;
  if (xlsxParseActive) xlsxParseActive.reject(xlsxParseAbortError());
  xlsxParseActive = null;
  for (const job of xlsxParseQueue.splice(0)) job.reject(xlsxParseAbortError());
}

async function readXlsxRows(file) {
  const buffer = await file.arrayBuffer();
  if (fileImportCancelRequested) throw xlsxParseAbortError();
  if (typeof Worker !== "function") {
    loadBundledLibrary("lib-xlsx", "XLSX");
    const book = XLSX.read(buffer, { type: "array", cellStyles: true });
    const ws = book.Sheets[book.SheetNames[0]];
    return { rows: sheetToRows(ws), ws };
  }
  if (xlsxParseQueue.length >= 2) throw new Error("Очередь разбора XLSX занята");
  return new Promise((resolve, reject) => {
    xlsxParseQueue.push({ id: ++xlsxParseSequence, name: file.name, buffer, resolve, reject });
    pumpXlsxParseQueue();
  });
}

function isReputationFile(name) {
  return /\.html?$/i.test(name);
}

function isImportReport(name) {
  return /\.xlsx?$/i.test(name) || isReputationFile(name);
}

function reputationImportFields() {
  return [...REPUTATION_PLATFORMS.flatMap(({ key }) => [key, key + "Reviews"]), "reviews", "reviewsMinimum"];
}

function parseReputationHtml(html) {
  // Содержимое шаблона остаётся вне страницы: нужны только тексты ячеек.
  const template = document.createElement("template");
  template.innerHTML = html;
  const periods = new Set();
  for (const heading of template.content.querySelectorAll("h1,title")) {
    const period = cellStr(heading.textContent).match(/(?:^|\s)за\s+([а-яё]+)\s+(\d{4})(?!\d)/i);
    if (!period) continue;
    const month = MONTH_NAMES.findIndex(name => normFio(name) === normFio(period[1])) + 1;
    if (month) periods.add(period[2] + "-" + String(month).padStart(2, "0"));
  }
  if (periods.size !== 1) throw new Error("Укажите один отчётный месяц и год в заголовке отчёта об отзывах");
  const [monthKey] = periods;
  const month = normFio(MONTH_NAMES[Number(monthKey.slice(-2)) - 1]);
  const platformKey = new Map(REPUTATION_PLATFORMS.map(({ key, name }) => [normFio(name).replace(/ /g, ""), key]));
  platformKey.set("докту", "doctu");

  const maps = [];
  for (const table of template.content.querySelectorAll("table")) {
    const headers = table.tHead?.rows;
    if (headers?.length !== 2) continue;
    const groups = [...headers[0].cells];
    if (groups.length !== REPUTATION_PLATFORMS.length + 2 || normFio(groups[0].textContent) !== "фио"
        || normFio(groups[1].textContent) !== "филиалы") continue;
    const fields = [...headers[1].cells].map(cell => normFio(cell.textContent));
    const keys = groups.slice(2).map(group => platformKey.get(normFio(group.textContent).replace(/ /g, "")));
    if (fields.length !== keys.length * 3 || new Set(keys).size !== keys.length
        || keys.some((key, index) => !key || groups[index + 2].colSpan !== 3
          || fields[index * 3] !== "рейтинг" || fields[index * 3 + 1] !== "всего" || fields[index * 3 + 2] !== month)) continue;
    maps.push({ keys, rows: [...table.tBodies].flatMap(body => [...body.rows]) });
  }
  if (maps.length !== 1) throw new Error("Нужна одна таблица по четырём площадкам с колонками «Рейтинг», «Всего» и месяцем из заголовка");
  const [{ keys, rows }] = maps;
  if (!rows.length) throw new Error("Таблица отзывов пуста");

  const data = rows.map((row, index) => {
    const cells = [...row.cells].map(cell => cellStr(cell.textContent));
    const name = cells[0];
    if (cells.length !== 2 + keys.length * 3 || fioTokens(name).length < 2) {
      throw new Error(`Некорректная строка врача №${index + 1} в таблице отзывов`);
    }
    const number = (text, maximum, allowMinimum = false) => {
      const clean = text.replace(/\s/g, "");
      if (/^(?:н\/д|[—–-])?$/i.test(clean)) return null;
      const exact = !clean.startsWith("≥");
      const value = Number(clean.replace(/^≥/, "").replace(",", "."));
      const valid = maximum != null ? /^[0-9](?:[.,]\d+)?$/.test(clean) && value <= maximum
        : /^≥?\d+$/.test(clean) && Number.isSafeInteger(value) && (exact || allowMinimum);
      if (!valid) throw new Error(`Некорректный показатель репутации в строке №${index + 1}`);
      return { value, exact };
    };
    const values = {};
    const monthly = keys.map((key, offset) => {
      const col = 2 + offset * 3;
      values[key] = number(cells[col], 5)?.value ?? null;
      values[key + "Reviews"] = number(cells[col + 1])?.value ?? null;
      return number(cells[col + 2], null, true);
    });
    const total = monthly.reduce((sum, item) => sum + (item?.value ?? 0), 0);
    if (!Number.isSafeInteger(total)) throw new Error(`Сумма новых отзывов слишком велика в строке №${index + 1}`);
    const complete = monthly.every(item => item?.exact === true);
    values.reviews = complete ? total : null;
    values.reviewsMinimum = !complete && monthly.some(Boolean) ? total : null;
    return { name, values };
  });
  return { monthKey, data };
}

function applyReputationImport(html, log, options) {
  const { monthKey, data } = parseReputationHtml(html);
  log.month = monthKey;
  log.period = monthLabel(monthKey);

  const doctorNames = new Map();
  for (const [id, doctor] of Object.entries(DB.doctors)) {
    for (const label of [doctor.name, ...(Array.isArray(doctor.aliases) ? doctor.aliases : [])]) {
      const name = normFio(label);
      if (!name.includes(" ")) continue;
      if (!doctorNames.has(name)) doctorNames.set(name, new Set());
      doctorNames.get(name).add(id);
    }
  }
  const rowsByDoctor = new Map();
  const unmatched = [];
  for (const row of data) {
    const match = doctorNames.get(normFio(row.name));
    if (match?.size !== 1) { unmatched.push(row.name); continue; }
    const [id] = match;
    if (!rowsByDoctor.has(id)) rowsByDoctor.set(id, []);
    rowsByDoctor.get(id).push(row);
  }

  const records = DB.months[monthKey]?.manual6 || {};
  const fields = reputationImportFields();
  const previous = Object.create(null);
  const changes = [];
  let noData = 0;
  for (const [id, rows] of rowsByDoctor) {
    if (rows.length !== 1) { unmatched.push(...rows.map(row => row.name)); continue; }
    const [{ values }] = rows;
    if (fields.every(key => values[key] == null)) { noData++; continue; }
    const existing = Object.hasOwn(records, id) ? records[id] : {};
    if (fields.every(key => (existing[key] ?? null) === values[key])) continue;
    previous[id] = Object.fromEntries([...fields, "reviewImportId"].filter(key => Object.hasOwn(existing, key)).map(key => [key, existing[key]]));
    changes.push([id, { ...existing, ...values }]);
  }
  const skipped = unmatched.length ? `; не сопоставлено по ФИО: ${unmatched.length} (${unmatched.slice(0, 5).join(", ")}${unmatched.length > 5 ? " и другие" : ""})` : "";
  const empty = noData ? `; без подтверждённых данных: ${noData}` : "";
  log.doctor = `карточек: ${changes.length}`;
  if (!changes.length) {
    log.status = "пропущено";
    if (!unmatched.length && noData < data.length) log.skipReason = "identical";
    log.note = (log.skipReason === "identical" ? "В базе уже есть идентичные данные" : "Нет новых данных для карточек") + skipped + empty;
    return;
  }
  if (Object.values(previous).some(entry => fields.some(key => entry[key] != null))
      && !acceptSlotReplacement(`Отзывы · ${log.period} · карточек: ${changes.length}`, previous, changes, log, options)) {
    log.note += skipped + empty;
    return;
  }

  const importId = crypto.randomUUID();
  const m = ensureMonth(monthKey);
  m.manual6 = { ...m.manual6, ...Object.fromEntries(changes.map(([id, values]) => [id, { ...values, reviewImportId: importId }])) };
  log.slot = { t: "reputation", mk: monthKey, importId, previous };
  log.status = "загружено";
  log.note = `Обновлены карточки: ${changes.length}` + skipped + empty;
}

async function processFile(file, options = {}) {
  const log = { name: file.name, type: null, doctor: null, period: null, month: null, status: "ошибка", note: "" };
  try {
    if (isReputationFile(file.name)) {
      log.type = "reputation";
      if (options.onlyType && options.onlyType !== log.type) {
        log.status = "пропущено";
        log.skipReason = "filtered-type";
        log.note = "Другой тип отчёта — данные не изменены";
        return log;
      }
      const html = await file.text();
      if (fileImportCancelRequested) throw xlsxParseAbortError();
      applyReputationImport(html, log, options);
      return finalizeFileLog(log);
    }
    const { rows, ws } = await readXlsxRows(file);
    const type = detectReportType(rows);
    if (!type) throw new Error("не удалось распознать тип отчёта 1С");
    log.type = type;
    if (options.onlyType && type !== options.onlyType) {
      log.status = "пропущено";
      log.skipReason = "filtered-type";
      log.note = "Другой тип отчёта — при переобработке назначений не изменён";
      return log;
    }
    const info = extractHeaderInfo(rows);
    if (!info.period) throw new Error("не найдена строка «Период: …»");
    if (!isFullMonthPeriod(info.period)) {
      throw new Error(`период ${periodStr(info.period)} неполный: расчёты принимают только целые календарные месяцы`);
    }
    log.period = periodStr(info.period);
    const nMonths = periodMonths(info.period);
    const monthKey = periodMonthKey(info.period);
    log.month = monthKey;

    if (type === "vyrabotka") {
      const res = parseVyrabotka(rows, info, ws);
      const docId = resolveDoctor(res.doctorRaw);
      log.doctor = doctorName(docId);
      const m = ensureMonth(monthKey);
      const nextValue = { items: res.items, period: info.period };
      if (!acceptSlotReplacement(`Выработка · ${log.doctor} · ${monthKey}`, m.vyrabotka[docId], nextValue, log)) return finalizeFileLog(log);
      m.vyrabotka[docId] = nextValue;
      log.slot = { t: "vyrabotka", mk: monthKey, doc: docId };
      log.status = "загружено";
      log.note = `позиций: ${res.items.length}` + (res.checked ? " ✓ сверено с «Итого»" : " ⚠ не сошлось с «Итого» — проверьте");
    } else if (type === "naznach") {
      const res = parseNaznacheniya(rows, info, ws);
      const docId = resolveDoctor(res.doctorRaw);
      log.doctor = doctorName(docId);
      const slice = String(nMonths);
      const m = ensureMonth(monthKey);
      if (!m.naznach[docId]) m.naznach[docId] = {};
      const nextValue = { period: info.period, items: res.items, totals: res.totals,
        patientAssignments: res.patientAssignments, patientDetailsAvailable: res.patientDetailsAvailable };
      if (!acceptSlotReplacement(`Назначения · ${log.doctor} · ${monthKey} · ${slice} мес.`, m.naznach[docId][slice], nextValue, log, options)) return finalizeFileLog(log);
      m.naznach[docId][slice] = nextValue;
      log.slot = { t: "naznach", mk: monthKey, doc: docId, sl: slice };
      log.status = "загружено";
      log.note = `назначения за ${slice} мес., позиций: ${res.items.length}` + (res.checked ? " ✓ сверено" : "");
    } else if (type === "kb") {
      const res = parseKB(rows, info);
      const docId = resolveDoctor(res.doctorRaw);
      log.doctor = doctorName(docId);
      const m = ensureMonth(monthKey);
      if (!m.kb[docId]) m.kb[docId] = {};
      const nextValue = { clients: res.clients, period: info.period };
      if (!acceptSlotReplacement(`Давность посещений · ${log.doctor} · ${monthKey} · ${nMonths} мес.`, m.kb[docId][String(nMonths)], nextValue, log)) return finalizeFileLog(log);
      m.kb[docId][String(nMonths)] = nextValue;
      log.slot = { t: "kb", mk: monthKey, doc: docId, sl: String(nMonths) };
      log.status = "загружено";
      log.note = `клиентов: ${res.clients.length}, окно ${nMonths} мес.`;
    } else if (type === "pervichka") {
      const res = parsePervichka(rows, info, ws);
      const slice = String(nMonths);
      const perDoc = {};
      for (const d of res.perDoc) {
        const id = resolveDoctor(d.raw);
        if (id) perDoc[id] = { visits: d.visits, first: d.first, ret: d.ret, notRet: d.notRet };
      }
      const m = ensureMonth(monthKey);
      const nextValue = { period: info.period, perDoc };
      if (!acceptSlotReplacement(`Возвращаемость первички · ${monthKey} · ${slice} мес.`, m.pervichka[slice], nextValue, log)) return finalizeFileLog(log);
      m.pervichka[slice] = nextValue;
      log.slot = { t: "pervichka", mk: monthKey, sl: slice };
      log.status = "загружено";
      log.doctor = "все (" + res.perDoc.length + ")";
      log.note = `срез ${slice} мес.` + (res.checked ? " ✓ сверено с «Итого»" : "");
    } else if (type === "primaryPatients") {
      if (nMonths !== 1) throw new Error("отчёт первичных пациентов нужен за один календарный месяц");
      const res = parsePrimaryPatients(rows, info, ws);
      const perDoc = {};
      for (const doctor of res.perDoc) {
        const id = resolveDoctor(doctor.raw);
        if (!perDoc[id]) perDoc[id] = { patients: [], totals: { primary: 0, primaryClinic: 0, visits: 0, revenue: 0 } };
        perDoc[id].patients.push(...doctor.patients);
        for (const key of Object.keys(perDoc[id].totals)) perDoc[id].totals[key] = perDoc[id].totals[key] != null && doctor.totals[key] != null ? perDoc[id].totals[key] + doctor.totals[key] : null;
      }
      const m = ensureMonth(monthKey), nextValue = { period: info.period, perDoc, checked: res.checked };
      if (!acceptSlotReplacement(`Пациенты по врачам · ${monthKey}`, m.primaryPatients?.perDoc ? m.primaryPatients : null, nextValue, log, options)) return finalizeFileLog(log);
      m.primaryPatients = nextValue;
      log.slot = { t: "primaryPatients", mk: monthKey };
      log.status = "загружено";
      log.doctor = `все (${res.perDoc.length})`;
      log.note = `пациентов: ${res.perDoc.reduce((sum, doctor) => sum + doctor.patients.length, 0)}` + (res.checked ? " ✓ сверено с итогами врачей" : " ⚠ проверьте итоги");
    } else if (type === "prostoy") {
      const res = parseProstoy(rows);
      const m = ensureMonth(monthKey);
      if (Object.keys(m.prostoy).length && !acceptSlotReplacement(`Загрузка расписания · ${monthKey}`, m.prostoy, res.perDoc, log)) return finalizeFileLog(log);
      m.prostoy = {};
      for (const d of res.perDoc) {
        const id = resolveDoctor(d.raw);
        m.prostoy[id] = { spec: d.spec, normaMin: d.normaMin, factMin: d.factMin, zayavkiMin: d.zayavkiMin, schedPct: d.schedPct, zayavkiNvMin: d.zayavkiNvMin, schedNvPct: d.schedNvPct };
        if (d.spec && DB.doctors[id] && !DB.doctors[id].spec) DB.doctors[id].spec = d.spec;
      }
      log.slot = { t: "prostoy", mk: monthKey };
      log.status = "загружено";
      log.doctor = "все (" + res.perDoc.length + ")";
    } else if (type === "zapis") {
      const res = parseZapis(rows);
      const m = ensureMonth(monthKey);
      if (monthReportImported(m, "zapis") && !acceptSlotReplacement(`Собственная запись в 1С · ${monthKey}`, m.zapis, res.perDoc, log)) return finalizeFileLog(log);
      m.zapis = {};
      for (const d of res.perDoc) {
        const id = resolveDoctor(d.raw);
        m.zapis[id] = { created: d.created, zapis: d.zapis, okaz: d.okaz, other: d.other, total: d.total };
      }
      setMonthReportImported(m, "zapis", true);
      log.slot = { t: "zapis", mk: monthKey };
      log.status = "загружено";
      log.doctor = "все (" + res.perDoc.length + ")";
    }
  } catch (e) {
    if (e && e.name === "AbortError") throw e;
    log.note = e.message;
    console.error("processFile", file.name, e);
  }
  return finalizeFileLog(log);
}

/* ---------- ZIP и папки ---------- */
async function expandZips(fileList, archives) {
  const out = [];
  for (const f of [...fileList]) {
    if (fileImportCancelRequested) break;
    if (/\.zip$/i.test(f.name)) {
      try {
        loadBundledLibrary("lib-jszip", "JSZip");
        if (DESKTOP_API) await ensureDesktopFileSource(f);
        const zip = await JSZip.loadAsync(await f.arrayBuffer());
        const extractedFiles = [];
        for (const [path, entry] of Object.entries(zip.files)) {
          if (fileImportCancelRequested) return out;
          if (entry.dir) continue;
          if (!isImportReport(path) && !/\.json$/i.test(path)) continue;
          const blob = await entry.async("blob");
          const extracted = new File([blob], path.split("/").pop());
          if (DESKTOP_API) {
            const sha256 = await sha256Blob(blob);
            Object.defineProperty(extracted, "__source", {
              value: {
                path: `${f.__source && f.__source.path ? f.__source.path : f.name}::${path}`,
                name: extracted.name,
                size: blob.size,
                modifiedAt: f.__source && f.__source.modifiedAt,
                sha256,
                container: f.__source || null,
              },
              configurable: true,
            });
          }
          extractedFiles.push(extracted);
        }
        archives?.set(f, extractedFiles);
        for (const extracted of extractedFiles) out.push(extracted);
      } catch (e) {
        toast("Не удалось открыть архив " + f.name + ": " + e.message, true);
      }
    } else {
      out.push(f);
    }
  }
  return out;
}

async function sha256Blob(blob) {
  const data = await blob.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

async function ensureDesktopFileSource(file) {
  if (!DESKTOP_API) return null;
  if (file.__source && file.__source.sha256) return file.__source;
  const source = {
    path: file.__source?.path || null,
    name: file.name,
    size: file.size,
    modifiedAt: file.lastModified ? new Date(file.lastModified).toISOString() : null,
    sha256: await sha256Blob(file),
  };
  Object.defineProperty(file, "__source", { value: source, configurable: true });
  return source;
}

function filesFromDataTransfer(dt) {
  const entries = [];
  if (dt.items) {
    for (const it of dt.items) {
      const e = it.webkitGetAsEntry && it.webkitGetAsEntry();
      if (e) entries.push(e);
    }
  }
  if (!entries.length) return Promise.resolve([...(dt.files || [])]);
  const out = [];
  const walk = async entry => {
    if (entry.isFile) {
      const f = await new Promise((res, rej) => entry.file(res, rej));
      out.push(f);
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      let batch;
      do {
        batch = await new Promise((res, rej) => reader.readEntries(res, rej));
        for (const e of batch) await walk(e);
      } while (batch.length);
    }
  };
  return (async () => {
    for (const e of entries) await walk(e);
    return out;
  })();
}

let fileImportInProgress = false;
let fileImportCancelRequested = false;

function setFileImportProgress(message, completed, total) {
  const status = document.getElementById("importProgress");
  const bar = document.getElementById("importProgressBar");
  if (status) status.textContent = message;
  if (bar) {
    bar.hidden = !message;
    if (total > 0) {
      bar.max = total;
      bar.value = completed;
    } else bar.removeAttribute("value");
  }
}

function cancelFileImport() {
  if (!fileImportInProgress) return;
  fileImportCancelRequested = true;
  cancelXlsxParse();
  if (typeof cancelSpecializationPreparation === "function") cancelSpecializationPreparation();
  const progress = document.getElementById("importProgress");
  if (progress) progress.textContent = "Останавливаем после текущего файла…";
}

function yieldImportEvents() {
  return new Promise(resolve => {
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => resolve());
    else setTimeout(resolve, 0);
  });
}

async function handleFiles(fileList, options = {}) {
  if (fileImportInProgress) {
    toast("Импорт уже выполняется — дождитесь его завершения");
    return null;
  }
  fileImportInProgress = true;
  fileImportCancelRequested = false;
  if (typeof stopReportPreparation === "function") stopReportPreparation();
  if (typeof cancelSpecializationPreparation === "function") cancelSpecializationPreparation();
  const controlIds = ["btnPickFiles", "btnPickDir", "btnScanInput", "btnProcessImports", "btnClearPendingImports", "btnPrepareReports", "btnReprocessAppointments", "btnReprocessPrimaryReturn"];
  const controls = controlIds.map(id => document.getElementById(id)).filter(Boolean);
  const previousDisabled = controls.map(control => control.disabled);
  controls.forEach(control => { control.disabled = true; });
  const dropzone = document.getElementById("dropzone");
  const cancelButton = document.getElementById("btnCancelImport");
  if (dropzone) dropzone.setAttribute("aria-busy", "true");
  if (cancelButton) cancelButton.classList.remove("hidden");
  setFileImportProgress("Подготавливаем файлы…");
  try {
    const files = typeof fileList === "function" ? await fileList() : fileList;
    if (files.length && !fileImportCancelRequested) return await handleFilesBatch(files, options);
    return null;
  } catch (error) {
    console.error("file import failed", error);
    toast("Импорт не завершён: " + error.message, true);
    return null;
  } finally {
    controls.forEach((control, index) => { control.disabled = previousDisabled[index]; });
    if (dropzone) dropzone.removeAttribute("aria-busy");
    if (cancelButton) cancelButton.classList.add("hidden");
    setFileImportProgress("");
    fileImportInProgress = false;
    fileImportCancelRequested = false;
    if (typeof renderPendingImports === "function") renderPendingImports();
    renderAll();
  }
}

async function handleFilesBatch(fileList, options = {}) {
  const archives = new Map();
  const expanded = await expandZips(fileList, archives);
  if (fileImportCancelRequested) return;
  let files = expanded.filter(f => isImportReport(f.name));
  const jsons = expanded.filter(f => /\.json$/i.test(f.name));
  const archiveByMember = new Map();
  if (options.onFileHandled) {
    for (const [archive, members] of archives) {
      const reports = members.filter(file => isImportReport(file.name));
      const state = { file: archive, remaining: reports.length };
      if (!state.remaining) options.onFileHandled(archive);
      for (const report of reports) archiveByMember.set(report, state);
    }
  }
  const markHandled = file => {
    const archive = archiveByMember.get(file);
    if (!archive || --archive.remaining === 0) options.onFileHandled?.(archive ? archive.file : file);
  };
  if (jsons.length === 1 && !files.length) { importDBFile(jsons[0]); return; }
  if (!files.length) { toast("Не найдено выгрузок Excel или HTML с отзывами", true); return; }
  let duplicateSkipped = 0;
  if (DESKTOP_API) {
    const unique = [];
    for (const file of files) {
      if (fileImportCancelRequested) return;
      const source = await ensureDesktopFileSource(file);
      if (!options.forceReimport && !file.__forceReimport && await DESKTOP_API.hasImportedSource(source.sha256)) {
        duplicateSkipped++;
        markHandled(file);
      } else unique.push(file);
    }
    files = unique;
  }
  if (fileImportCancelRequested) return;
  if (!files.length) {
    toast(`Новых файлов нет. Уже обработано ранее: ${duplicateSkipped}`);
    return;
  }
  let ok = 0, err = 0, skipped = duplicateSkipped;
  let loadedExcel = false;
  let batchId = null;
  if (DESKTOP_API) {
    if (!await saveLocal()) throw new Error("Текущая база не сохранена; импорт отменён");
    const batch = await DESKTOP_API.beginImport({ totalFiles: files.length + duplicateSkipped });
    batchId = batch.batchId;
    toast("Перед импортом создана резервная копия");
  }
  const containers = new Map();
  for (const file of files) {
    const container = file.__source && file.__source.container;
    if (!container || !container.sha256) continue;
    const state = containers.get(container.sha256) || { source: container, remaining: 0, failed: false };
    state.remaining++;
    containers.set(container.sha256, state);
  }
  let unprocessed = 0;
  for (let index = 0; index < files.length; index++) {
    if (fileImportCancelRequested) {
      unprocessed = files.length - index;
      break;
    }
    const f = files[index];
    setFileImportProgress(`Обрабатываем файл ${index + 1} из ${files.length} · ${f.name}`, index, files.length);
    await yieldImportEvents();
    const source = DESKTOP_API ? await ensureDesktopFileSource(f) : null;
    let saved;
    try {
      saved = await withImportMutation(async () => {
      const before = JSON.parse(JSON.stringify({ doctors: DB.doctors, months: DB.months, fileLog: DB.fileLog }));
      const log = await processFile(f, options);
      if (log.status !== "загружено") {
        DB.doctors = before.doctors;
        DB.months = before.months;
      }
      const records = [];
      if (DESKTOP_API && log.skipReason !== "filtered-type") records.push({ batchId, source, log });
      const container = source && source.container;
      const state = container && containers.get(container.sha256);
      if (state) {
        state.remaining--;
        if (log.status !== "загружено" && log.skipReason !== "identical") state.failed = true;
        if (!state.remaining && !state.failed) records.push({
          batchId, source: state.source,
          log: { name: state.source.name, status: "архив обработан", note: "Все поддерживаемые файлы архива обработаны" },
        });
      }
      // Фильтр типа не меняет базу и не подтверждает успешную обработку источника.
      setFileImportProgress(`Сохраняем файл ${index + 1} из ${files.length} · ${f.name}`, index, files.length);
      const committed = log.skipReason === "filtered-type" || await saveLocal(records);
      if (!committed) {
        DB.doctors = before.doctors;
        DB.months = before.months;
        DB.fileLog = before.fileLog;
        log.status = "ошибка";
        log.note = "Файл не записан в рабочую базу; изменения отменены. Повторите импорт после устранения ошибки сохранения.";
        delete log.slot;
        delete log.replaced;
        finalizeFileLog(log);
        err++;
        if (typeof clearMetricsCache === "function") clearMetricsCache();
        return false;
      }
      if (log.status === "загружено") {
        ok++;
        if (!isReputationFile(f.name)) loadedExcel = true;
      } else if (log.status === "пропущено") skipped++;
      else err++;
      return true;
      });
    } catch (error) {
      if (error && error.name === "AbortError") {
        unprocessed = files.length - index;
        break;
      }
      throw error;
    }
    if (!saved) {
      unprocessed = files.length - index - 1;
      break;
    }
    markHandled(f);
    await yieldImportEvents();
  }
  if (DESKTOP_API) {
    try {
      await DESKTOP_API.finishImport({ batchId, counts: { loaded: ok, errors: err, skipped, unprocessed } });
    } catch (error) {
      console.error("import batch completion failed", error);
      err++;
      toast("Не удалось записать итог импорта: " + error.message, true);
    }
  }
  if (!DESKTOP_API && loadedExcel && !fileImportCancelRequested && typeof prepareSpecializationYear === "function") {
    const month = DB.months[UI.deptMonth] ? UI.deptMonth : monthKeysSorted().at(-1);
    if (month) {
      const label = `Готовим сводки специализаций за ${month.slice(0, 4)} год`;
      document.getElementById("btnCancelImport")?.classList.add("hidden");
      setFileImportProgress(label + "…");
      try {
        await prepareSpecializationYear(month, ({ completed, total }) => {
          setFileImportProgress(`${label} · обработано ${completed} из ${total} месяцев`, completed, total);
        });
      } catch (error) {
        console.warn("Specialization preparation after import:", error);
      }
    }
  }
  const summary = `Обработано файлов: ${files.length - unprocessed}. Загружено: ${ok}` + (skipped ? `, пропущено: ${skipped}` : "") + (err ? `, с ошибками: ${err}` : "") + (unprocessed ? `. Импорт остановлен; осталось файлов: ${unprocessed}` : "");
  toast(options.summaryLabel ? `${options.summaryLabel}. ${summary}` : summary, err > 0);
  return { files: files.length, loaded: ok, errors: err, skipped, unprocessed };
}
