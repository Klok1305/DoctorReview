"use strict";

const leadershipView = (() => {
  const labels = { department: "Отделения", specialization: "Специализации", doctor: "Врачи" };
  const scopeKey = ({ scopeType, scopeId }) => JSON.stringify([scopeType, scopeId]);

  function setScopes(select, entries, preferred) {
    const groups = Object.entries(labels).flatMap(([type, label]) => {
      const entriesForType = entries.filter(entry => entry.scopeType === type);
      if (!entriesForType.length) return [];
      const group = document.createElement("optgroup");
      group.label = label;
      group.append(...entriesForType.map(entry => new Option(entry.title, scopeKey(entry))));
      return [group];
    });
    select.replaceChildren(...groups);
    if (entries.some(entry => scopeKey(entry) === preferred)) select.value = preferred;
    select.disabled = !entries.length;
  }

  function render(container, entry, entries = []) {
    const append = (tag, text, parent = container) => {
      const element = document.createElement(tag);
      element.textContent = text;
      parent.append(element);
      return element;
    };
    container.replaceChildren();
    if (!entry) {
      append("p", "За этот период выводы не опубликованы.");
      return;
    }
    append("h2", entry.title);
    const renderNote = (conclusion, parent) => {
      if (conclusion.physicianNotes) {
        for (const { title, text, comment } of conclusion.physicianNotes) {
          const note = append("section", "", parent);
          if (conclusion.physicianNotes.length > 1) append("h4", title, note);
          const fields = append("div", "", note);
          fields.className = "leadership-note-fields";
          for (const [label, value, empty] of [
            ["Текст комментария к отчёту", text, "Комментарий в отчёте ещё не сохранён"],
            ["Дополнение для главврача", comment, "—"],
          ]) {
            const field = append("div", "", fields);
            append("strong", label, field);
            append("p", value || empty, field).className = "leadership-comment";
          }
        }
      } else if (conclusion.comment) {
        append("h3", "Дополнение для главврача", parent);
        append("p", conclusion.comment, parent).className = "leadership-comment";
      }
      if (conclusion.summary) append("p", conclusion.summary, parent).className = "leadership-comment";
      if (conclusion.themes?.length) {
        append("h3", "Темы из предыдущих заключений", parent);
        const list = append("ul", "", parent);
        for (const { label, count } of conclusion.themes) append("li", `${label} · ${count}`, list);
      }
    };
    renderNote(entry, container);
    if (!entry.doctorIds?.length) return;
    const doctorIds = new Set(entry.doctorIds);
    const doctors = entries.filter(item => item.scopeType === "doctor" && doctorIds.has(item.scopeId));
    const renderDoctor = (doctor, parent, heading) => {
      const card = append("article", "", parent);
      card.className = "leadership-doctor";
      append(heading, doctor.title, card);
      renderNote(doctor, card);
    };
    if (entry.scopeType === "department") {
      const groups = new Map();
      for (const doctor of doctors) {
        const name = doctor.specialization || "Без специализации";
        if (!groups.has(name)) groups.set(name, []);
        groups.get(name).push(doctor);
      }
      for (const [name, members] of [...groups].sort(([first], [second]) => first.localeCompare(second, "ru"))) {
        const group = append("section", "");
        append("h3", name, group);
        members.forEach(doctor => renderDoctor(doctor, group, "h4"));
      }
    } else {
      doctors.forEach(doctor => renderDoctor(doctor, container, "h3"));
    }
  }

  return { scopeKey, setScopes, render };
})();
