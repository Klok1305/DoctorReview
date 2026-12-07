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

  function render(container, entry) {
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
    append("p", entry.summary);
    if (entry.themes.length) {
      append("h3", "Темы из предыдущих заключений");
      const list = append("ul", "");
      for (const { label, count } of entry.themes) append("li", `${label} · ${count}`, list);
    }
    if (entry.comment) {
      append("h3", "Комментарий");
      append("p", entry.comment).className = "leadership-comment";
    }
  }

  return { scopeKey, setScopes, render };
})();
