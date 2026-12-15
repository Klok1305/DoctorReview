(function (root) {
  "use strict";
  const headings = {
    "Выручка с перенаправлениями": ["Выручка", "с перенаправлениями"],
    "Доля перенаправлений от выручки": ["Доля перенаправлений", "от выручки"],
    "Возвращаемость первички за 3 месяца": ["Возвращаемость первички", "за 3 месяца"],
    "Возвращаемость первички за 6 месяцев": ["Возвращаемость первички", "за 6 месяцев"],
    "Активные пациенты": ["Активные", "пациенты"],
    "Активные лояльные": ["Активные", "лояльные"],
    "Потерянные пациенты": ["Потерянные", "пациенты"],
    "Загрузка отделения за месяц": ["Загрузка отделения", "за месяц"],
    "К прошлому месяцу": ["К прошлому", "месяцу"],
  };
  function tableHeaderLines(value) {
    const label = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
    if (Object.prototype.hasOwnProperty.call(headings, label)) return headings[label];
    const month = /^(Январь|Февраль|Март|Апрель|Май|Июнь|Июль|Август|Сентябрь|Октябрь|Ноябрь|Декабрь) (\d{4})$/.exec(label);
    return month ? [month[1], month[2]] : [label];
  }
  const escape = value => value.replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
  function tableHeaderHtml(value) {
    const lines = tableHeaderLines(value);
    return lines.length === 1 ? escape(lines[0])
      : lines.map(line => `<span class="report-table-heading-line">${escape(line)}</span>`).join("\n");
  }
  const deviceNumber = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 });
  function publishedDeviceMeasure(value) {
    const text = String(value ?? "").replace(/\s/g, "").replace(/(?:шт\.?|₽)$/, "").replace(",", ".");
    return /^-?\d+(?:\.\d+)?$/.test(text) && Number.isFinite(Number(text)) ? Number(text) : null;
  }
  function deviceHeatMaxima(cells) {
    return cells.reduce((max, { q, s }) => ({
      q: Math.max(max.q, Number.isFinite(q) ? Math.abs(q) : 0),
      s: Math.max(max.s, Number.isFinite(s) ? Math.abs(s) : 0),
    }), { q: 0, s: 0 });
  }
  function deviceHeatCellHtml({ q, s }, maxima = null, variant = "bars") {
    const line = (value, key, unit) => {
      const hasValue = Number.isFinite(value);
      const width = hasValue && maxima?.[key] ? Math.min(100, Math.abs(value) / maxima[key] * 100) : 0;
      const label = hasValue ? `${deviceNumber.format(key === "s" ? Math.round(value) : value)} ${unit}` : "—";
      if (variant === "tiles") {
        const level = hasValue && value < 0 ? "negative" : width === 100 ? 5 : Math.ceil(width / 25);
        return `<span class="device-heat-line device-heat-${key}" data-heat="${level}"><span>${label}</span></span>`;
      }
      return `<span class="device-heat-line device-heat-${key}"><span>${label}</span>${maxima ? `<span class="device-heat-track${width ? "" : " is-empty"}" aria-hidden="true"><span class="device-heat-fill${value < 0 ? " is-negative" : ""}" style="width:${width.toFixed(2)}%"></span></span>` : ""}</span>`;
    };
    return `<span class="device-heat-cell">${line(q, "q", "шт.")}${line(s, "s", "₽")}</span>`;
  }
  function deviceHeatLegendHtml(hint = "") {
    return `<p class="device-heat-legend"><span class="device-heat-q">Процедуры</span><span class="device-heat-s">Выручка</span>${hint ? escape(hint) : ""}</p>`;
  }
  function deviceMonthCardsHtml(cards, copyTable) {
    const detailsAvailable = cards.some(card => card.doctors?.length);
    return `<div data-device-month-cards>${detailsAvailable ? deviceHeatLegendHtml() : ""}<div class="device-month-grid">${cards.map((card, index) => {
      const id = `tblDeviceMonth${index}`;
      const doctors = card.doctors || [];
      const maxima = deviceHeatMaxima(doctors);
      return `<article class="device-month-card" data-device-month-card><header><h3>${escape(card.name)}</h3><div class="device-month-summary">${deviceHeatCellHtml(card)}</div></header>
        ${doctors.length ? `<details class="collapsible-list"><summary class="collapsible-list-summary"><span>По специалистам</span><span class="collapse-hint"></span></summary>
          <div class="collapsible-list-body">${copyTable ? `<div class="device-month-copy">${copyTable(id)}</div>` : ""}
          <table class="data device-month-table" id="${id}"><thead><tr><th scope="col">Специалист</th><th scope="col" class="num">Шт. и ₽</th></tr></thead><tbody>
          ${doctors.map(doctor => `<tr><td>${escape(doctor.name)}</td><td class="num">${deviceHeatCellHtml(doctor, maxima)}</td></tr>`).join("")}</tbody></table></div></details>` : ""}</article>`;
    }).join("")}</div></div>`;
  }
  function splitDeviceHistoryCharts(charts = []) {
    return charts.flatMap(chart => chart.series.map((series, index) => ({
      ...chart, id: `${chart.id}-${index}`, title: series.label, series: [series],
    })));
  }
  const historyMoney = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 });
  function deviceHistoryTableHtml(charts = []) {
    const labels = charts[0]?.labels || [];
    const series = charts.flatMap(chart => chart.series);
    if (!labels.length || !series.length) return "";
    const measure = (rubles, count) => `${Number.isFinite(rubles) ? `${historyMoney.format(rubles)} ₽` : "—"}${Number.isFinite(count) ? `<br><small class="muted">${deviceNumber.format(count)} шт.</small>` : ""}`;
    const columns = series.map(item => {
      const months = labels.map((_, i) => ({ rubles: item.values[i], count: publishedDeviceMeasure(item.pointNotes?.[i]) }));
      const observed = months.filter(month => Number.isFinite(month.rubles) || Number.isFinite(month.count));
      const revenues = observed.map(month => month.rubles).filter(Number.isFinite);
      return { label: item.label, months, best: Math.max(0, ...revenues),
        total: revenues.length ? revenues.reduce((sum, value) => sum + value, 0) : null,
        count: observed.length && observed.every(month => Number.isFinite(month.count)) ? observed.reduce((sum, month) => sum + month.count, 0) : null };
    });
    return `<table class="data device-history-values"><thead><tr><th scope="col">Месяц</th>${columns.map(column => `<th scope="col" class="num">${escape(column.label)}</th>`).join("")}</tr></thead>
      <tbody>${labels.map((label, i) => `<tr><th scope="row">${escape(label)}</th>${columns.map(({ months, best }) => {
        const { rubles, count } = months[i];
        const peak = best > 0 && rubles === best;
        return `<td class="num${peak ? " period-best" : ""}"${peak ? ' title="Лучший месяц по выручке"' : ""}>${measure(rubles, count)}</td>`;
      }).join("")}</tr>`).join("")}</tbody>
      <tfoot><tr><th scope="row">Итого</th>${columns.map(column => `<td class="num">${measure(column.total, column.count)}</td>`).join("")}</tr></tfoot></table>`;
  }
  function deviceHistoryDetailsHtml(charts, combined = false) {
    const table = deviceHistoryTableHtml(charts);
    return table ? `<details class="chart-data"${combined ? " data-device-history-summary" : ""}><summary>Точные значения по месяцам</summary><div class="chart-data-scroll">${table}</div></details>` : "";
  }
  const clientBaseGroups = [
    { key: "active", label: "Активные лояльные", color: "#afe7e9", lowerBetter: false },
    { key: "loyalSleep", label: "Лояльные спящие", color: "#64748b", lowerBetter: true },
    { key: "newRisk", label: "Новые в риске", color: "#fbbf24", lowerBetter: true },
    { key: "lost", label: "Потерянные", color: "#a80000", lowerBetter: true },
  ];
  const overlappingClientBaseGroups = [
    { key: "loyal", label: "Лояльные", color: "#2563eb", lowerBetter: false },
    { key: "active", label: "Активные", color: "#16a34a", lowerBetter: false },
    { key: "newRisk", label: "Новые, риск", color: "#d97706", lowerBetter: true },
    { key: "loyalSleep", label: "Лояльные, спящие", color: "#94a3b8", lowerBetter: true },
    { key: "lost", label: "Потерянные", color: "#dc2626", lowerBetter: true },
  ];
  function clientBaseDefinitionsHtml(definitions) {
    const rules = definitions ? (definitions.rows?.length ? `<ul>${definitions.rows.map(([label, rule]) => `<li><b>${escape(label)}:</b> ${escape(rule.endsWith(".") ? rule : rule + ".")}</li>`).join("")}</ul>` : "") : `<ul>
      <li><b>Активные лояльные:</b> достигли порога лояльности, последний визит в пределах срока активности.</li>
      <li><b>Лояльные спящие:</b> достигли порога лояльности, последний визит за пределами срока активности.</li>
      <li><b>Новые в риске:</b> не достигли порога лояльности, срок потери ещё не превышен.</li>
      <li><b>Потерянные:</b> последний визит за пределами срока потери, с учётом настройки потери лояльных.</li></ul>`;
    return `<section class="client-base-table-note small muted" data-client-base-definitions><h3>Что означают группы?</h3>${rules}
      ${definitions?.note ? `<p>${escape(definitions.note)}</p>` : ""}
      <p>Каждый пациент относится ровно к одной из четырёх групп. Проценты считаются от всей базы выбранного периода; сумма групп равна общей базе. Число визитов берётся из выбранной выгрузки, давность — с последнего визита. Пороги задаются в настройках специализации.</p></section>`;
  }
  const primarySourceGroups = ["Все рекомендации", "Интернет", "Агрегаторы", "Социальные сети", "Прочее"]
    .map((label, i) => ({ label, color: ["#16a34a", "#2563eb", "#7c3aed", "#d97706", "#94a3b8"][i] }));
  const anchorRepeatLabel = "Пациент Якорной";
  const number = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 });
  const pct = value => Number.isFinite(value) ? number.format(value) + "%" : "—";
  function clientBaseShareCellHtml(share, count) {
    return `<strong class="client-base-cell-share">${pct(share)}</strong>${count ? `<small class="client-base-cell-count">${escape(count)} чел.</small>` : ""}`;
  }
  function clientBaseAveragesHtml(labels, sharesByDoctor) {
    if (!labels.length) return "";
    const items = labels.map((label, index) => {
      const values = sharesByDoctor.map(shares => shares[index]).filter(Number.isFinite);
      const average = values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
      return `<span class="client-base-average"><span>${escape(label)}</span> <strong>${pct(average)}</strong>${values.length < sharesByDoctor.length ? ` <small>${values.length} из ${sharesByDoctor.length} врачей</small>` : ""}</span>`;
    }).join("");
    return `<div class="client-base-averages" data-client-base-averages><span class="client-base-averages-label">Среднее по врачам</span>${items}</div>`;
  }
  const publishedReportCount = value => /^\d[\d\s]*$/.test(value) ? Number(value.replace(/\s/g, "")) : null;
  function publishedClientBaseShare(total, count, share) {
    if (!/^\d+(?:[,.]\d+)?%$/.test(share)) return null;
    const saved = Number(share.slice(0, -1).replace(",", "."));
    // Published percentages are rounded. Recover full precision when the saved counts agree.
    const base = publishedReportCount(total), patients = publishedReportCount(count);
    const exact = base > 0 && patients != null ? patients / base * 100 : null;
    return exact != null && pct(exact) === pct(saved) ? exact : saved;
  }
  function periodValueStates(values, lowerBetter = false) {
    // Compare displayed precision, so equal-looking percentages have equal colours.
    const rounded = values.map(value => Number.isFinite(value) ? Math.round(value * 10) / 10 : null);
    const known = rounded.filter(Number.isFinite), min = Math.min(...known), max = Math.max(...known);
    return rounded.map(value => value == null || min === max ? "" : value === (lowerBetter ? min : max) ? "period-best" : value === (lowerBetter ? max : min) ? "period-worst" : "");
  }
  function clientBaseShareTableHtml(labels, series) {
    return `<div class="client-base-share-history" data-client-base-share-history><div class="client-base-table-heading"><h3>Доли по месяцам</h3><span class="period-colour-key"><span class="period-best">Лучшее</span><span class="period-worst">Худшее</span></span></div>
      <div class="primary-patients-scroll"><table class="data client-base-share-table" data-client-base-share-table><thead><tr><th>Группа пациентов</th>${labels.map(label => `<th class="num">${tableHeaderHtml(label)}</th>`).join("")}</tr></thead><tbody>${series.map((row, index) => {
        const values = row.values, states = periodValueStates(values, row.lowerBetter ?? clientBaseGroups[index]?.lowerBetter);
        return `<tr data-client-base-group="${escape(row.key || clientBaseGroups[index]?.key || "")}" data-period-values="${escape(JSON.stringify(values))}"><th scope="row">${escape(String(row.label))}</th>${values.map((value, i) => `<td class="num ${states[i]}"${states[i] ? ` aria-label="${states[i] === "period-best" ? "Лучшее" : "Худшее"} за период: ${pct(value)}"` : ""}>${pct(value)}</td>`).join("")}</tr>`;
      }).join("")}</tbody></table></div></div>`;
  }
  function clientBaseCompositionHtml(values, period = "", options = {}) {
    const groups = options.groups || clientBaseGroups, title = options.title || "Состав клиентской базы";
    const valid = values.length === groups.length && values.every(value => Number.isFinite(value) && value >= 0);
    const total = valid ? values.reduce((sum, value) => sum + value, 0) : null;
    let angle = -Math.PI / 2;
    const position = (a, radius) => [130 + Math.cos(a) * radius, 130 + Math.sin(a) * radius].map(value => value.toFixed(3)).join(",");
    const sectors = total > 0 ? values.map((value, index) => {
      if (!value) return "";
      const start = angle, sweep = value / total * Math.PI * 2;
      angle += sweep;
      const label = `${groups[index].label}: ${number.format(value)} чел. · ${pct(value / total * 100)}`;
      const shape = value === total ? `<circle cx="130" cy="130" r="112" fill="${groups[index].color}"><title>${escape(label)}</title></circle>`
        : `<path d="M130,130 L${position(start, 112)} A112,112 0 ${sweep > Math.PI ? 1 : 0},1 ${position(angle, 112)} Z" fill="${groups[index].color}" stroke="#fff" stroke-width="2"><title>${escape(label)}</title></path>`;
      return shape + (value / total >= .05 ? `<text x="${position(start + sweep / 2, 74).split(",")[0]}" y="${position(start + sweep / 2, 74).split(",")[1]}" text-anchor="middle" dominant-baseline="middle" class="client-base-sector-label">${pct(value / total * 100)}</text>` : "");
    }).join("") : "";
    const showLegend = total > 0 || (total === 0 && options.showZeroCounts);
    const legend = showLegend ? `<ul class="client-base-pie-legend">${groups.map((group, index) => `<li><span class="client-base-pie-key" style="background:${group.color}"></span><span>${escape(group.label)}</span><b>${number.format(values[index])} чел.</b>${total > 0 ? `<strong>${pct(values[index] / total * 100)}</strong>` : ""}</li>`).join("")}</ul>` : "";
    return `<section class="client-base-composition" ${options.groups ? 'data-primary-source-composition' : 'data-client-base-composition'} data-client-base-values="${escape(JSON.stringify(values))}"><h3>${escape(title)}${period ? ` · ${escape(String(period))}` : ""}</h3>${total > 0 ? `<div class="client-base-pie-layout"><svg viewBox="0 0 260 260" role="img" aria-label="${escape(title)}"><title>${options.groups ? "Первичные пациенты" : "Клиентская база"}: ${number.format(total)} чел.</title>${sectors}</svg>${legend}</div>` : `<p class="muted">${total === 0 ? (options.groups ? "В этом периоде первичных пациентов нет." : "В этом месяце пациентов нет.") : escape(options.missingText || "За выбранный период нет данных.")}</p>${legend}`}</section>`;
  }
  function primarySourcesHtml(sources, month, year) {
    return `<section data-primary-sources><h3>Источники первичных пациентов</h3><div class="primary-source-charts">${[["year", `С начала ${year} года — ${month}`], ["month", `За последний месяц · ${month}`]].map(([key, period]) => {
      const data = sources[key];
      return `<div data-primary-source-period="${key}">${clientBaseCompositionHtml(data.counts, "", { groups: primarySourceGroups, title: period })}
        ${anchorRepeatPatientsHtml(data.anchorRepeatCount)}
        ${!data.complete ? '<p class="notice blue">Неполные данные первичности: показаны только пациенты загруженных отчётов с подтверждённой первичностью.</p>' : ""}
        ${data.unresolved.length ? `<p class="small muted">Прочее: ${data.unresolved.map(item => `${escape(item.label)} — ${number.format(item.count)}`).join("; ")}. Эти пациенты входят в общее количество и знаменатель процентов.</p>` : ""}</div>`;
    }).join("")}</div></section>`;
  }
  function anchorRepeatPatientsHtml(count) {
    return count > 0 ? `<p class="small muted" data-anchor-repeat><b>«${anchorRepeatLabel}»</b> · ${number.format(count)} чел. (повторные)</p>` : "";
  }
  const specializationSourceOrder = [0, 1, 3, 2, 4];
  function specializationPrimarySourceGroups() {
    return specializationSourceOrder.map(index => ({ ...primarySourceGroups[index],
      label: index === 0 ? "Рекомендации" : index === 4 ? "Прочие" : primarySourceGroups[index].label }));
  }
  function specializationPrimarySourcesHtml(counts, anchorRepeatCount, showZeroCounts) {
    return `<div class="specialization-primary-sources" data-specialization-primary-sources>${clientBaseCompositionHtml(specializationSourceOrder.map(index => counts[index]), "", {
      groups: specializationPrimarySourceGroups(), showZeroCounts, title: "Источники первичных пациентов", missingText: "Для общей разбивки нужны данные по всем врачам выборки.",
    })}${anchorRepeatPatientsHtml(anchorRepeatCount)}</div>`;
  }
  function specializationPrimarySummaryHtml(rows, counts, { tableId = "tblSpecPrimary", totalLabel = null, anchorRepeatCount = null, showZeroCounts = false } = {}) {
    const lastRow = rows.at(-1);
    const total = lastRow && (lastRow[0] === totalLabel || /^Итого по (?:специализации|выборке)$/i.test(lastRow[0])) ? lastRow : null;
    const doctors = total ? rows.slice(0, -1) : rows;
    return `<div class="specialization-primary-summary${counts ? " has-sources" : ""}" data-specialization-primary-summary>
      <table class="data specialization-primary-table" id="${escape(tableId)}"><thead><tr><th scope="col">Специалист</th><th scope="col" class="num">Первичных</th></tr></thead>
      <tbody>${doctors.map(([name, count]) => `<tr><td>${escape(name)}</td><td class="num">${escape(count)}</td></tr>`).join("")}</tbody>
      ${total ? `<tfoot><tr><th scope="row">${escape(total[0])}</th><td class="num">${escape(total[1])}</td></tr></tfoot>` : ""}</table>
      ${counts ? specializationPrimarySourcesHtml(counts, anchorRepeatCount, showZeroCounts) : ""}</div>`;
  }
  function reportHelpHtml(body, title = "Справка о расчётах") {
    return body ? `<details class="report-help" data-report-help><summary>${escape(title)}</summary><div class="report-help-body">${body}</div></details>` : "";
  }
  const api = { tableHeaderLines, tableHeaderHtml, publishedDeviceMeasure, deviceHeatMaxima, deviceHeatCellHtml, deviceHeatLegendHtml, deviceMonthCardsHtml, splitDeviceHistoryCharts,
    deviceHistoryTableHtml, deviceHistoryDetailsHtml,
    clientBaseGroups, overlappingClientBaseGroups, clientBaseDefinitionsHtml, primarySourceGroups, primarySourcesHtml, anchorRepeatLabel, specializationSourceOrder, specializationPrimarySourceGroups, specializationPrimarySummaryHtml, periodValueStates,
    clientBaseShareTableHtml, clientBaseCompositionHtml, clientBaseShareCellHtml, clientBaseAveragesHtml, publishedReportCount, publishedClientBaseShare, reportHelpHtml };
  if (typeof module === "object" && module.exports) module.exports = api;
  root.klinvektReportPresentation = api;
})(typeof globalThis === "object" ? globalThis : this);
