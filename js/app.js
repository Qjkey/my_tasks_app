/**
 * Планер — UI на модели v2 (дни + lists в KV).
 */

import {
  DAYS,
  DAY_SHORT,
  DESC_MAX,
  capitalize,
  dayNameFromDate,
  toDateKey,
  dateKeyForDayName,
  emptyStore,
  resolveDayItems,
  setItemStatus,
  itemIsDone,
  groupDayBySlots,
  getDayItems,
  getDaySlots,
  ensureDay,
  ensureRecurAnchors,
} from "./model.js";
import { loadStore, saveStore, applyTemplate, getCodeText } from "./storage.js";
import {
  evaluateStreak,
  weekStatus,
  pluralDays,
  ensureWeekTaskStatuses,
  isDayFullyDone,
} from "./streak.js";
import {
  isHomeworkList,
  isHomeworkUrgent,
  homeworkListHasUrgent,
} from "./homework.js";
import {
  storedToEditorHtml,
  plainTextFromHtml,
  bindNoteEditor,
  applyNoteFormat,
  ensureEditorHasLine,
  renumberNoteLines,
} from "./notes-editor.js";

const DELETE_ICON = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
  <polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
  <line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/>
</svg>`;

const CHEVRON_ICON = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.5">
  <polyline points="6 9 12 15 18 9"></polyline>
</svg>`;

const INFO_ICON = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2">
  <circle cx="12" cy="12" r="9"/><line x1="12" y1="10" x2="12" y2="16"/><circle cx="12" cy="7" r="0.8" fill="currentColor" stroke="none"/>
</svg>`;

const state = {
  store: null,
  /** false после ошибки чтения KV — запрет любых PUT, чтобы не затереть данные */
  kvWritable: false,
  selectedDay: dayNameFromDate(new Date()),
  editMode: false,
  listsEditMode: false,
  notesEditMode: false,
  editingNoteId: null,
  noteContentEditMode: false,
  noteDraftOriginal: "",
  addTarget: null, // null | { listId } | { newList: true }
  expanded: new Set(),
  descOpen: new Set(),
  tab: "week",
  celebrating: false,
};

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

function tg() {
  return window.Telegram?.WebApp || null;
}

function initTelegram() {
  const w = tg();
  if (!w) return;
  w.ready();
  w.expand();
  document.body.classList.add("tg-expand");

  const secondary =
    w.themeParams?.secondary_bg_color ||
    getComputedStyle(document.documentElement).getPropertyValue("--tg-theme-secondary-bg-color").trim() ||
    "#1a1d21";
  try {
    w.setHeaderColor(secondary);
    w.setBackgroundColor(secondary);
  } catch (_) {}

  try {
    w.MainButton.hide();
  } catch (_) {}

  try {
    w.BackButton.hide();
    w.BackButton.onClick(() => {
      if (state.editingNoteId) {
        closeNoteEditor();
        return;
      }
      setTab("week");
    });
  } catch (_) {}

  try {
    w.SettingsButton?.hide?.();
    w.SettingsButton?.onClick?.(() => {
      if (state.editingNoteId) toggleNoteContentEdit();
    });
  } catch (_) {}
}

function syncTelegramChrome() {
  const w = tg();
  if (!w) return;
  try {
    if (state.editingNoteId) {
      w.BackButton.show();
      try {
        w.SettingsButton?.show?.();
      } catch (_) {}
      document.title = "Заметка";
      return;
    }
    try {
      w.SettingsButton?.hide?.();
    } catch (_) {}
    if (state.tab === "streak" || state.tab === "lists" || state.tab === "notes") {
      w.BackButton.show();
      document.title =
        state.tab === "streak" ? "Огонёк" : state.tab === "notes" ? "Заметки" : "Списки";
    } else {
      w.BackButton.hide();
      document.title = "Планер";
    }
  } catch (_) {}
}

function syncNoteContentEditUi() {
  const ed = getNoteEditorEl();
  const bar = $(".note-format-bar");
  const chip = $("#note-id-chip");
  const on = !!state.noteContentEditMode;
  const open = !!state.editingNoteId;
  document.body.classList.toggle("note-content-edit", on);
  if (ed) {
    ed.contentEditable = on ? "true" : "false";
    ed.classList.toggle("readonly", !on);
  }
  if (chip && state.editingNoteId) {
    chip.textContent = `$${state.editingNoteId}`;
  }
  if (bar) {
    bar.hidden = !open;
    bar.classList.toggle("fmt-tools-on", on);
  }
  if (on) setTimeout(() => ed?.focus(), 30);
}

/** Ссылка на заметку в описании: `$3` */
function parseNoteRef(subtitle) {
  const m = String(subtitle || "")
    .trim()
    .match(/^\$(\d+)$/);
  return m ? m[1] : null;
}

function noteFirstLine(noteId) {
  const note = state.store?.notes?.[String(noteId)];
  if (!note) return "";
  const plain = notePreviewText(note.text).trim();
  if (!plain) return "Пустая заметка";
  return plain.split(/\n/)[0].trim().slice(0, 80);
}


function toggleNoteContentEdit(force) {
  if (!state.editingNoteId) return;
  state.noteContentEditMode =
    typeof force === "boolean" ? force : !state.noteContentEditMode;
  syncNoteContentEditUi();
  tg()?.HapticFeedback?.impactOccurred?.("light");
}

function syncSideNav() {
  $$(".side-nav-item").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.nav === state.tab);
  });
}

function openDrawer() {
  const drawer = $("#side-drawer");
  if (!drawer) return;
  syncSideNav();
  drawer.classList.add("open");
  drawer.setAttribute("aria-hidden", "false");
  $$("#btn-menu, #btn-lists-menu, #btn-notes-menu").forEach((b) =>
    b?.setAttribute("aria-expanded", "true")
  );
}

function closeDrawer() {
  const drawer = $("#side-drawer");
  if (!drawer) return;
  drawer.classList.remove("open");
  drawer.setAttribute("aria-hidden", "true");
  $$("#btn-menu, #btn-lists-menu, #btn-notes-menu").forEach((b) =>
    b?.setAttribute("aria-expanded", "false")
  );
}

function toggleDrawer() {
  const drawer = $("#side-drawer");
  if (drawer?.classList.contains("open")) closeDrawer();
  else openDrawer();
}

function itemId(index) {
  return `i${index}`;
}

function subId(index, subIndex) {
  return `i${index}_s${subIndex}`;
}

function listViewId(listId) {
  return `L${listId}`;
}

function listSubId(listId, subIndex) {
  return `L${listId}_s${subIndex}`;
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderDayMenu() {
  const menu = $("#day-menu");
  menu.innerHTML = DAYS.map(
    (d) =>
      `<button type="button" role="option" data-day="${d}" class="${d === state.selectedDay ? "selected" : ""}">${capitalize(d)}</button>`
  ).join("");
}

/** info рядом с названием (когда есть стрелка) */
function infoInline(id, subtitle, placeTrailing) {
  const text = String(subtitle || "").trim();
  if (!text || state.editMode || state.listsEditMode || placeTrailing) return "";
  const noteId = parseNoteRef(text);
  if (noteId) {
    return `<button type="button" class="info-btn" data-note-open="${escapeHtml(noteId)}" aria-label="Заметка">${INFO_ICON}</button>`;
  }
  return `<button type="button" class="info-btn" data-desc-toggle="${id}" aria-label="Описание">${INFO_ICON}</button>`;
}

/** info на месте стрелки (нет подзадач) */
function infoTrailing(id, subtitle) {
  const text = String(subtitle || "").trim();
  if (!text || state.editMode || state.listsEditMode) return "";
  const noteId = parseNoteRef(text);
  if (noteId) {
    return `<button type="button" class="info-btn trailing" data-note-open="${escapeHtml(noteId)}" aria-label="Заметка">${INFO_ICON}</button>`;
  }
  return `<button type="button" class="info-btn trailing" data-desc-toggle="${id}" aria-label="Описание">${INFO_ICON}</button>`;
}

function descBlock(id, text) {
  if (!text || parseNoteRef(text)) return "";
  const open = state.descOpen.has(id);
  return `<div class="task-desc ${open ? "open" : ""}" data-desc-for="${id}">
    <div class="task-desc-inner">${escapeHtml(text)}</div>
  </div>`;
}

function trailingSlot(opts) {
  const { id, hasSubs, subtitle, deleteAttr, doneCount, total, urgent } = opts;
  if (state.editMode) {
    if (hasSubs) {
      return `<div class="row-trailing edit-trailing">
        <button type="button" class="expand-btn" data-expand="${id}" aria-label="Открыть список">${CHEVRON_ICON}</button>
        <button type="button" class="delete-btn" ${deleteAttr} aria-label="Удалить">${DELETE_ICON}</button>
      </div>`;
    }
    return `<button type="button" class="delete-btn" ${deleteAttr} aria-label="Удалить">${DELETE_ICON}</button>`;
  }
  if (hasSubs) {
    const progClass = [
      doneCount >= total ? "complete" : "",
      urgent ? "urgent" : "",
    ]
      .filter(Boolean)
      .join(" ");
    return `<div class="row-trailing">
      <span class="sub-progress ${progClass}">${doneCount}/${total}</span>
      <button type="button" class="expand-btn" data-expand="${id}" aria-label="Подзадачи">${CHEVRON_ICON}</button>
    </div>`;
  }
  if (String(subtitle || "").trim()) {
    return infoTrailing(id, subtitle);
  }
  return `<span class="row-spacer"></span>`;
}

function subProgress(tasks) {
  const total = tasks?.length || 0;
  const doneCount = (tasks || []).filter((t) => t.status).length;
  return { doneCount, total };
}

function homeworkMetaForItem(item) {
  if (!(item.kind === "listref" || item.fromList) || item.listId == null) {
    return { isHw: false, listUrgent: false };
  }
  const list = state.store.lists?.[String(item.listId)];
  if (!isHomeworkList(list)) return { isHw: false, listUrgent: false };
  return {
    isHw: true,
    listUrgent: homeworkListHasUrgent(list),
  };
}

function renderTaskCard(item) {
  const id = itemId(item.index);
  const hasSubs = item.tasks?.length > 0;
  // в edit и вне — раскрытие только вручную (стрелка)
  const expanded = state.expanded.has(id);
  const done = itemIsDone(item);
  const desc = item.subtitle || "";
  const { doneCount, total } = subProgress(item.tasks);
  const { isHw, listUrgent } = homeworkMetaForItem(item);

  const subs = hasSubs
    ? `<div class="subtasks"><div class="subtasks-inner">
        ${item.tasks
          .map((s, si) => {
            const sid = subId(item.index, si);
            const subDesc = s.subtitle || "";
            const subDone = !!s.status;
            const urgent = isHw && !subDone && isHomeworkUrgent(s);
            return `<div class="sub-block" data-sub-wrap="${sid}">
              <div class="task-row sub" data-item-index="${item.index}" data-sub-index="${si}">
                <button type="button" class="check ${subDone ? "done" : ""} ${urgent ? "urgent" : ""}" data-toggle-item="${item.index}" data-toggle-sub="${si}" aria-label="Готово"></button>
                <div class="title-wrap">
                  <span class="task-title ${subDone ? "done" : ""}">${escapeHtml(s.title)}</span>
                </div>
                ${
                  state.editMode
                    ? `<button type="button" class="delete-btn sub-delete" data-delete-item="${item.index}" data-delete-sub="${si}" aria-label="Удалить подзадачу">${DELETE_ICON}</button>`
                    : subDesc
                      ? infoTrailing(sid, subDesc)
                      : `<span class="row-spacer"></span>`
                }
              </div>
              ${descBlock(sid, subDesc)}
            </div>`;
          })
          .join("")}
      </div></div>`
    : "";

  return `<article class="task-card ${expanded ? "expanded" : ""}" data-id="${id}" data-index="${item.index}" data-kind="${item.kind || "daily"}">
    <div class="task-row">
      <button type="button" class="check ${done ? "done" : ""}" data-toggle-item="${item.index}" ${hasSubs ? 'data-parent-toggle="1"' : ""} aria-label="Готово"></button>
      <div class="title-wrap">
        <span class="task-title ${done ? "done" : ""}">${escapeHtml(item.title)}</span>
        ${infoInline(id, desc, !hasSubs)}
      </div>
      ${trailingSlot({
        id,
        hasSubs,
        subtitle: desc,
        deleteAttr: `data-delete-item="${item.index}"`,
        doneCount,
        total,
        urgent: listUrgent,
      })}
    </div>
    ${descBlock(id, desc)}
    ${subs}
  </article>`;
}

function slotPosClass(i, len) {
  if (len === 1) return "slot-only";
  if (i === 0) return "slot-first";
  if (i === len - 1) return "slot-last";
  return "slot-mid";
}

function renderSlotBlock(slot, { showStart = false, showEnd = false } = {}) {
  const hasTime = slot.start && slot.end;
  const active = !!slot.active && hasTime;
  const cards =
    slot.items.length > 0
      ? slot.items
          .map((item, i) => {
            const card = renderTaskCard(item);
            return card.replace(
              'class="task-card',
              `class="task-card ${slotPosClass(i, slot.items.length)}`
            );
          })
          .join("")
      : `<div class="slot-rest ${slotPosClass(0, 1)}">Отдых</div>`;

  const rail = hasTime
    ? `<div class="slot-rail" aria-hidden="true">
        ${
          showStart
            ? `<span class="slot-time start ${active ? "accent" : ""}">${escapeHtml(slot.start)}</span>`
            : `<span class="slot-rail-spacer"></span>`
        }
        <div class="slot-line ${active ? "active" : ""}"></div>
        ${
          showEnd
            ? `<span class="slot-time end ${active ? "accent" : ""}">${escapeHtml(slot.end)}</span>`
            : `<span class="slot-rail-spacer"></span>`
        }
      </div>`
    : `<div class="slot-rail empty" aria-hidden="true"></div>`;

  return `<section class="slot-block ${active ? "active" : ""}" data-slot-id="${escapeHtml(String(slot.id))}">
    ${rail}
    <div class="slot-cards">${cards}</div>
  </section>`;
}

function renderSlotBoundary(time, accent) {
  if (!time) return "";
  return `<div class="slot-boundary" aria-hidden="true">
    <span class="slot-time ${accent ? "accent" : ""}">${escapeHtml(time)}</span>
    <span class="slot-boundary-gap"></span>
  </div>`;
}

function renderTasks(opts = {}) {
  const { scrollToActive = false } = opts;
  const list = $("#task-list");
  const dateKey = dateKeyForDayName(state.selectedDay);
  const groups = groupDayBySlots(state.store, state.selectedDay, dateKey);

  $("#current-day-label").textContent = capitalize(state.selectedDay);

  const parts = [];
  groups.forEach((slot, i) => {
    const isFirst = i === 0;
    const isLast = i === groups.length - 1;
    parts.push(
      renderSlotBlock(slot, {
        showStart: isFirst && !!slot.start,
        showEnd: isLast && !!slot.end,
      })
    );
    if (!isLast && slot.end) {
      const next = groups[i + 1];
      const accent = !!(slot.active || next?.active);
      parts.push(renderSlotBoundary(slot.end, accent));
    }
  });

  list.innerHTML = parts.join("");

  if (scrollToActive) {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => scrollTaskListToActive());
    });
  }
}

function scrollTaskListToActive() {
  const list = $("#task-list");
  if (!list) return;
  const active = list.querySelector(".slot-block.active");
  if (!active) return;

  // начало слота: у первого — в rail блока, у остальных — boundary перед ним
  let anchor = active;
  const prev = active.previousElementSibling;
  if (prev?.classList.contains("slot-boundary")) anchor = prev;

  const max = Math.max(0, list.scrollHeight - list.clientHeight);
  const listRect = list.getBoundingClientRect();
  const anchorRect = anchor.getBoundingClientRect();
  const target = list.scrollTop + (anchorRect.top - listRect.top);
  list.scrollTop = Math.min(Math.max(0, Math.round(target)), max);
}

function renderStreak() {
  evaluateStreak(state.store, new Date());
  const streak = state.store.streak;
  const count = streak.count || 0;
  const countEl = $("#streak-count");
  if (countEl) {
    countEl.textContent = pluralDays(count);
    countEl.classList.toggle("streak-zero", count === 0);
  }
  $(".flame-wrap")?.classList.toggle("streak-zero", count === 0);

  const head = $("#week-calendar-head");
  const row = $("#week-calendar-row");
  if (!head || !row) return;

  head.innerHTML = DAY_SHORT.map((d) => `<span>${d}</span>`).join("");

  const todayKey = toDateKey(new Date());
  const days = weekStatus(state.store, new Date());
  row.innerHTML = days
    .map((d) => {
      const cls = [
        "day-dot",
        d.status === "done" ? "done" : "",
        d.status === "missed" ? "missed" : "",
        d.key === todayKey ? "today" : "",
      ]
        .filter(Boolean)
        .join(" ");
      return `<div class="${cls}" title="${d.key}"></div>`;
    })
    .join("");
}

function setTab(tab) {
  state.tab = tab;
  if (tab !== "lists" && state.listsEditMode) toggleListsEdit(false);
  if (tab !== "notes" && state.notesEditMode) toggleNotesEdit(false);
  if (tab !== "week" && state.editMode) toggleEdit(false);
  closeDrawer();
  $("#tab-week")?.classList.toggle("active", tab === "week");
  $("#tab-streak")?.classList.toggle("active", tab === "streak");
  $("#tab-lists")?.classList.toggle("active", tab === "lists");
  const notes = $("#tab-notes");
  if (notes) {
    notes.hidden = tab !== "notes";
    notes.classList.toggle("active", tab === "notes");
  }
  syncSideNav();
  syncTelegramChrome();
  if (tab === "streak") renderStreak();
  if (tab === "lists") renderLists();
  if (tab === "notes") renderNotes();
  if (tab === "week") renderTasks();
}

function notePreviewText(stored) {
  return plainTextFromHtml(stored || "");
}

function renderNotes() {
  const root = $("#notes-root");
  if (!root) return;
  if (!state.store.notes) state.store.notes = {};

  const entries = Object.entries(state.store.notes).sort((a, b) => {
    const ta = a[1]?.updatedAt || "";
    const tb = b[1]?.updatedAt || "";
    return tb.localeCompare(ta) || Number(b[0]) - Number(a[0]);
  });

  if (!entries.length) {
    root.innerHTML = state.notesEditMode
      ? `<p class="lists-empty soft">Нажмите «Добавить», чтобы создать заметку</p>`
      : `<p class="lists-empty soft">Пока нет заметок</p>`;
    return;
  }

  root.innerHTML = `<div class="notes-grid">${entries
    .map(([id, note]) => {
      const text = notePreviewText(note.text);
      const empty = !text;
      return `<article class="note-card ${empty ? "empty" : ""}" data-note-id="${escapeHtml(id)}">
        ${
          state.notesEditMode
            ? `<button type="button" class="delete-btn note-delete" data-delete-note="${escapeHtml(id)}" aria-label="Удалить">${DELETE_ICON}</button>`
            : ""
        }
        <div class="note-card-preview">${escapeHtml(text)}</div>
      </article>`;
    })
    .join("")}</div>`;
}

function nextNoteId() {
  const ids = Object.keys(state.store.notes || {})
    .map(Number)
    .filter((n) => !Number.isNaN(n));
  return String((ids.length ? Math.max(...ids) : 0) + 1);
}

function toggleNotesEdit(force) {
  const next = typeof force === "boolean" ? force : !state.notesEditMode;
  state.notesEditMode = next;
  document.body.classList.toggle("notes-edit-mode", state.notesEditMode);
  $("#btn-notes-edit")?.classList.toggle("active", state.notesEditMode);
  $("#notes-edit-toolbar")?.classList.toggle("hidden", !state.notesEditMode);
  renderNotes();
}

function getNoteEditorEl() {
  return $("#note-editor");
}

function syncNoteEditorEmpty() {
  const ed = getNoteEditorEl();
  if (!ed) return;
  const plain = plainTextFromHtml(ed.innerHTML);
  ed.dataset.empty = plain ? "0" : "1";
}

function openNoteEditor(noteId) {
  if (!state.store.notes) state.store.notes = {};
  const note = state.store.notes[String(noteId)];
  if (!note) return;
  state.editingNoteId = String(noteId);
  state.noteContentEditMode = false;
  const ed = getNoteEditorEl();
  if (ed) {
    ed.innerHTML = storedToEditorHtml(note.text || "");
    ensureEditorHasLine(ed);
    renumberNoteLines(ed);
    // после нормализации DOM браузером — чтобы ложный dirty не срабатывал
    state.noteDraftOriginal = ed.innerHTML;
    syncNoteEditorEmpty();
    bindNoteEditor(ed, { onChange: syncNoteEditorEmpty });
  } else {
    state.noteDraftOriginal = note.text || "";
  }
  openModal("modal-note");
  syncNoteContentEditUi();
  syncTelegramChrome();
}

/** Выход из заметки: сохранить только если содержимое изменилось */
function closeNoteEditor() {
  const id = state.editingNoteId;
  if (!id) return;
  const ed = getNoteEditorEl();
  const html = ed?.innerHTML || "";
  const changed = html !== state.noteDraftOriginal;
  if (changed && state.store.notes?.[id]) {
    state.store.notes[id].text = html;
    state.store.notes[id].updatedAt = new Date().toISOString();
  }
  state.editingNoteId = null;
  state.noteContentEditMode = false;
  state.noteDraftOriginal = "";
  document.body.classList.remove("note-content-edit");
  const bar = $(".note-format-bar");
  if (bar) {
    bar.hidden = true;
    bar.classList.remove("fmt-tools-on");
  }
  $("#modal-note")?.classList.add("hidden");
  renderNotes();
  syncTelegramChrome();
  if (changed) persist({ skipCelebrate: true });
}

function addNote() {
  if (!state.store.notes) state.store.notes = {};
  const id = nextNoteId();
  state.store.notes[id] = { text: "", updatedAt: new Date().toISOString() };
  renderNotes();
  openNoteEditor(id);
  persist({ skipCelebrate: true });
}

function deleteNote(noteId) {
  if (!state.store.notes?.[String(noteId)]) return;
  delete state.store.notes[String(noteId)];
  renderNotes();
  persist({ skipCelebrate: true });
  tg()?.HapticFeedback?.impactOccurred?.("medium");
}

function renderLists() {
  const root = $("#lists-root");
  if (!root) return;

  const entries = Object.entries(state.store.lists || {}).sort(
    (a, b) => Number(a[0]) - Number(b[0])
  );

  if (!entries.length) {
    root.innerHTML = state.listsEditMode
      ? `<p class="lists-empty soft">Нажмите «Добавить», чтобы создать список</p>`
      : `<p class="lists-empty">Пока нет адаптивных списков.<br/>В коде после дней добавьте:<br/><code>[{1}] { Покупки }</code><br/><code>    - { Молоко }</code><br/>А в дне закрепите: <code>[{1}]</code></p>`;
    return;
  }

  root.innerHTML = entries
    .map(([listId, list], i) => {
      const id = listViewId(listId);
      const open = state.expanded.has(id);
      const tasks = list.tasks || [];
      const done = !!list.status;
      const { doneCount, total } = subProgress(tasks);
      const hasSubs = tasks.length > 0 || state.listsEditMode;
      const draftMark = list.draft ? " draft-list" : "";
      const isHw = isHomeworkList(list);
      const listUrgent = isHw && homeworkListHasUrgent(list);

      const pos = slotPosClass(i, entries.length);
      return `<article class="task-card ${pos} ${open ? "expanded" : ""}${draftMark}" data-id="${id}" data-list-id="${listId}" data-kind="list">
        <div class="task-row">
          <button type="button" class="check ${done ? "done" : ""}" data-list-toggle="${listId}" data-parent-toggle="1" aria-label="Готово"></button>
          <div class="title-wrap">
            <span class="task-title ${done ? "done" : ""}">${escapeHtml(list.title)}</span>
            ${infoInline(id, list.subtitle || "", !(tasks.length > 0) || state.listsEditMode)}
          </div>
          ${
            state.listsEditMode
              ? `<div class="row-trailing edit-trailing">
                  <button type="button" class="expand-btn" data-expand="${id}" aria-label="Открыть список">${CHEVRON_ICON}</button>
                  <button type="button" class="delete-btn" data-delete-list="${listId}" aria-label="Удалить список">${DELETE_ICON}</button>
                </div>`
              : tasks.length > 0
                ? `<div class="row-trailing">
                    <span class="sub-progress ${doneCount >= total ? "complete" : ""} ${listUrgent ? "urgent" : ""}">${doneCount}/${total}</span>
                    <button type="button" class="expand-btn" data-expand="${id}" aria-label="Пункты">${CHEVRON_ICON}</button>
                  </div>`
                : list.subtitle
                  ? infoTrailing(id, list.subtitle)
                  : `<span class="row-spacer"></span>`
          }
        </div>
        ${descBlock(id, list.subtitle || "")}
        <div class="subtasks"><div class="subtasks-inner">
          ${
            tasks
              .map((s, si) => {
                const sid = listSubId(listId, si);
                const subDesc = s.subtitle || "";
                const urgent = isHw && !s.status && isHomeworkUrgent(s);
                return `<div class="sub-block">
                  <div class="task-row sub" data-list-id="${listId}" data-sub-index="${si}">
                    <button type="button" class="check ${s.status ? "done" : ""} ${urgent ? "urgent" : ""}" data-list-toggle="${listId}" data-list-sub="${si}" aria-label="Готово"></button>
                    <div class="title-wrap">
                      <span class="task-title ${s.status ? "done" : ""}">${escapeHtml(s.title)}</span>
                    </div>
                    ${
                      state.listsEditMode
                        ? `<button type="button" class="delete-btn sub-delete" data-delete-list="${listId}" data-delete-list-sub="${si}" aria-label="Удалить пункт">${DELETE_ICON}</button>`
                        : subDesc
                          ? infoTrailing(sid, subDesc)
                          : `<span class="row-spacer"></span>`
                    }
                  </div>
                  ${descBlock(sid, subDesc)}
                </div>`;
              })
              .join("") ||
            (state.listsEditMode
              ? ""
              : `<p class="lists-empty soft">Пустой список</p>`)
          }
          ${
            state.listsEditMode
              ? `<button type="button" class="add-sub-row" data-add-list-sub="${listId}">+ Добавить задачу</button>`
              : ""
          }
        </div></div>
      </article>`;
    })
    .join("");
}

function collapseDayExpanded() {
  for (const id of [...state.expanded]) {
    if (String(id).startsWith("i")) state.expanded.delete(id);
  }
  for (const id of [...state.descOpen]) {
    if (String(id).startsWith("i")) state.descOpen.delete(id);
  }
}

function collapseListsExpanded() {
  for (const id of [...state.expanded]) {
    if (String(id).startsWith("L")) state.expanded.delete(id);
  }
}

function toggleEdit(force) {
  const next = typeof force === "boolean" ? force : !state.editMode;
  if (!state.editMode && next) {
    // вход в редактор — все группы/списки свёрнуты
    collapseDayExpanded();
  }
  // выход из редактирования — свернуть все группы/подзадачи как до edit
  if (state.editMode && !next) {
    collapseDayExpanded();
  }
  state.editMode = next;
  document.body.classList.toggle("edit-mode", state.editMode);
  $("#btn-edit").classList.toggle("active", state.editMode);
  $("#edit-toolbar").classList.toggle("hidden", !state.editMode);
  renderTasks();
}

function nextListId() {
  const ids = Object.keys(state.store.lists || {})
    .map(Number)
    .filter((n) => !Number.isNaN(n));
  return String((ids.length ? Math.max(...ids) : 0) + 1);
}

/** Убрать черновики без задач; снять draft у сохранённых */
function finalizeDraftLists() {
  const lists = state.store.lists || {};
  for (const [id, list] of Object.entries(lists)) {
    if (!list.draft) continue;
    if (!(list.tasks && list.tasks.length)) {
      delete lists[id];
    } else {
      delete list.draft;
    }
  }
}

function toggleListsEdit(force) {
  const next = typeof force === "boolean" ? force : !state.listsEditMode;
  if (state.listsEditMode && !next) {
    finalizeDraftLists();
    collapseListsExpanded();
    state.listsEditMode = false;
    document.body.classList.remove("lists-edit-mode");
    $("#btn-lists-edit")?.classList.remove("active");
    $("#lists-edit-toolbar")?.classList.add("hidden");
    renderLists();
    persist({ skipCelebrate: true });
    return;
  }
  if (!state.listsEditMode && next) {
    collapseListsExpanded();
  }
  state.listsEditMode = next;
  document.body.classList.toggle("lists-edit-mode", state.listsEditMode);
  $("#btn-lists-edit")?.classList.toggle("active", state.listsEditMode);
  $("#lists-edit-toolbar")?.classList.toggle("hidden", !state.listsEditMode);
  renderLists();
}

function closeNotePickMenu() {
  const menu = $("#note-pick-menu");
  const btn = $("#btn-pick-note");
  if (menu) menu.classList.add("hidden");
  if (btn) btn.setAttribute("aria-expanded", "false");
}

function renderNotePickMenu() {
  const menu = $("#note-pick-menu");
  if (!menu) return;
  const entries = Object.entries(state.store.notes || {}).sort(
    (a, b) => Number(a[0]) - Number(b[0])
  );
  if (!entries.length) {
    menu.innerHTML = `<div class="note-pick-empty">Нет заметок</div>`;
    return;
  }
  menu.innerHTML = entries
    .map(([id]) => {
      const line = noteFirstLine(id);
      return `<button type="button" class="note-pick-item" role="option" data-pick-note="${escapeHtml(id)}">
        <span class="note-pick-id">$${escapeHtml(id)}</span>${escapeHtml(line)}
      </button>`;
    })
    .join("");
}

function toggleNotePickMenu() {
  const menu = $("#note-pick-menu");
  const btn = $("#btn-pick-note");
  if (!menu || !btn) return;
  const open = menu.classList.contains("hidden");
  if (open) {
    renderNotePickMenu();
    menu.classList.remove("hidden");
    btn.setAttribute("aria-expanded", "true");
  } else {
    closeNotePickMenu();
  }
}

function openAddNewListModal() {
  state.addTarget = { newList: true };
  $("#modal-add-title").textContent = "Новый список";
  $("#add-task-input").value = "";
  $("#add-task-input").placeholder = "Название списка";
  $("#add-task-desc").value = "";
  $("#add-task-desc").placeholder = "Описание (необязательно, до 256)";
  closeNotePickMenu();
  openModal("modal-add");
  setTimeout(() => $("#add-task-input").focus(), 50);
}

function playPressAnim(card) {
  if (!card || card.classList.contains("dragging")) return;
  card.classList.remove("press-anim");
  void card.offsetWidth;
  card.classList.add("press-anim");
  const done = () => {
    card.classList.remove("press-anim");
    card.removeEventListener("animationend", done);
  };
  card.addEventListener("animationend", done);
}

function refreshDoneUI() {
  const items = resolveDayItems(state.store, state.selectedDay);
  for (const item of items) {
    const card = $(`.task-card[data-index="${item.index}"]`);
    if (!card) continue;
    const done = itemIsDone(item);
    const mainCheck = card.querySelector(":scope > .task-row .check");
    const mainTitle = card.querySelector(":scope > .task-row .task-title");
    mainCheck?.classList.toggle("done", done);
    mainTitle?.classList.toggle("done", done);

    const { isHw, listUrgent } = homeworkMetaForItem(item);
    const prog = card.querySelector(":scope > .task-row .sub-progress");
    if (prog && item.tasks?.length) {
      const { doneCount, total } = subProgress(item.tasks);
      prog.textContent = `${doneCount}/${total}`;
      prog.classList.toggle("complete", doneCount >= total);
      prog.classList.toggle("urgent", !!listUrgent);
    }

    (item.tasks || []).forEach((s, si) => {
      const row = card.querySelector(`.task-row.sub[data-sub-index="${si}"]`);
      if (!row) return;
      const urgent = isHw && !s.status && isHomeworkUrgent(s);
      row.querySelector(".check")?.classList.toggle("done", !!s.status);
      row.querySelector(".check")?.classList.toggle("urgent", !!urgent);
      row.querySelector(".task-title")?.classList.toggle("done", !!s.status);
    });
  }
}

async function persist(opts = {}) {
  const { skipCelebrate = false } = opts;
  if (!state.kvWritable) {
    tg()?.showAlert?.(
      "Нет связи с хранилищем. Изменения не сохранены — перезапустите приложение при стабильном интернете."
    );
    return;
  }

  const todayKey = toDateKey(new Date());
  const todayName = dayNameFromDate(new Date());
  const wasDone = !!state.store.streak?.history?.[todayKey];

  const before = state.store.streak?.count || 0;
  evaluateStreak(state.store, new Date());
  const after = state.store.streak?.count || 0;
  const nowDone = !!state.store.streak?.history?.[todayKey];

  try {
    await saveStore(state.store);
  } catch (err) {
    console.error(err);
    tg()?.showAlert?.("Не удалось сохранить в KV. Проверьте привязку PLANER_KV.");
  }

  renderStreak();

  if (!skipCelebrate && !wasDone && nowDone && isDayFullyDone(state.store, todayName, todayKey)) {
    playStreakCelebration();
  } else if (after > before) {
    tg()?.HapticFeedback?.notificationOccurred?.("success");
  }
}

function ensureCelebrateLayer() {
  let layer = $("#celebrate-layer");
  if (layer) return layer;
  layer = document.createElement("div");
  layer.id = "celebrate-layer";
  layer.className = "celebrate-layer hidden";
  layer.innerHTML = `
    <div class="celebrate-blur" aria-hidden="true"></div>
    <canvas id="confetti-canvas" class="confetti-canvas"></canvas>
  `;
  document.body.appendChild(layer);
  return layer;
}

function runConfetti(durationMs = 2200) {
  const canvas = $("#confetti-canvas");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const resize = () => {
    canvas.width = Math.floor(window.innerWidth * dpr);
    canvas.height = Math.floor(window.innerHeight * dpr);
    canvas.style.width = `${window.innerWidth}px`;
    canvas.style.height = `${window.innerHeight}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  resize();

  const colors = ["#ff6b00", "#ff9f0a", "#ffd60a", "#3390ec", "#ff453a", "#ffffff"];
  const parts = [];
  const spawn = (side) => {
    for (let i = 0; i < 28; i++) {
      const fromLeft = side === "left";
      parts.push({
        x: fromLeft ? -10 : window.innerWidth + 10,
        y: Math.random() * window.innerHeight * 0.75,
        vx: (fromLeft ? 1 : -1) * (3 + Math.random() * 6),
        vy: -2 + Math.random() * 4,
        g: 0.08 + Math.random() * 0.1,
        w: 4 + Math.random() * 5,
        h: 6 + Math.random() * 8,
        rot: Math.random() * Math.PI,
        vr: (Math.random() - 0.5) * 0.3,
        color: colors[(Math.random() * colors.length) | 0],
      });
    }
  };
  spawn("left");
  spawn("right");

  const start = performance.now();
  let raf = 0;
  const tick = (t) => {
    const elapsed = t - start;
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    for (const p of parts) {
      p.x += p.vx;
      p.vy += p.g;
      p.y += p.vy;
      p.rot += p.vr;
      p.vx *= 0.995;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.fillStyle = p.color;
      ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      ctx.restore();
    }
    if (elapsed < durationMs) raf = requestAnimationFrame(tick);
    else ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
  };
  raf = requestAnimationFrame(tick);
  return () => cancelAnimationFrame(raf);
}

function playStreakCelebration() {
  if (state.celebrating) return;
  state.celebrating = true;

  setTab("streak");
  renderStreak();

  const layer = ensureCelebrateLayer();
  layer.classList.remove("hidden");
  document.body.classList.add("celebrating");

  const wrap = $(".flame-wrap");
  const countEl = $("#streak-count");
  const todayDot = $("#week-calendar-row .day-dot.today");

  wrap?.classList.add("flame-muted");
  wrap?.classList.remove("flame-ignite");
  countEl?.classList.remove("streak-pop");
  todayDot?.classList.remove("dot-pop");

  try {
    tg()?.HapticFeedback?.notificationOccurred?.("success");
    tg()?.HapticFeedback?.impactOccurred?.("heavy");
  } catch (_) {}

  const stopConfetti = runConfetti(2400);

  requestAnimationFrame(() => {
    setTimeout(() => {
      wrap?.classList.remove("flame-muted");
      wrap?.classList.add("flame-ignite");
      countEl?.classList.add("streak-pop");
      todayDot?.classList.add("done", "dot-pop");
      try {
        tg()?.HapticFeedback?.impactOccurred?.("medium");
      } catch (_) {}
    }, 180);
  });

  setTimeout(() => {
    stopConfetti?.();
    layer.classList.add("hidden");
    document.body.classList.remove("celebrating");
    wrap?.classList.remove("flame-muted", "flame-ignite");
    countEl?.classList.remove("streak-pop");
    todayDot?.classList.remove("dot-pop");
    state.celebrating = false;
  }, 2800);
}

const FS_ICON_EXPAND = `<polyline points="15 3 21 3 21 9"></polyline>
            <polyline points="9 21 3 21 3 15"></polyline>
            <line x1="21" y1="3" x2="14" y2="10"></line>
            <line x1="3" y1="21" x2="10" y2="14"></line>`;

const FS_ICON_COLLAPSE = `<polyline points="4 14 10 14 10 20"></polyline>
            <polyline points="20 10 14 10 14 4"></polyline>
            <line x1="10" y1="14" x2="3" y2="21"></line>
            <line x1="14" y1="10" x2="21" y2="3"></line>`;

function setCodeFullscreen(on) {
  const modal = $("#modal-code");
  const btn = $("#btn-code-fullscreen");
  const icon = $("#icon-code-fs");
  if (!modal || !btn) return;
  modal.classList.toggle("modal-fullscreen", !!on);
  btn.setAttribute("aria-pressed", on ? "true" : "false");
  btn.title = on ? "Обычный режим" : "На весь экран";
  btn.setAttribute("aria-label", on ? "Обычный режим" : "На весь экран");
  if (icon) icon.innerHTML = on ? FS_ICON_COLLAPSE : FS_ICON_EXPAND;
}

function openModal(id) {
  if (id === "modal-code") setCodeFullscreen(false);
  $(`#${id}`).classList.remove("hidden");
}

function closeModal(id) {
  if (id === "modal-code") setCodeFullscreen(false);
  if (id === "modal-note" && state.editingNoteId) {
    closeNoteEditor();
    return;
  }
  $(`#${id}`).classList.add("hidden");
  if (id === "modal-add") {
    $("#add-task-input").placeholder = "Название задачи";
    $("#add-task-desc").placeholder = "Описание (необязательно, до 256)";
    closeNotePickMenu();
  }
}

function openAddModal(target = null) {
  state.addTarget = target;
  const isList = !!target?.listId;
  if (isList) {
    const list = state.store.lists?.[String(target.listId)];
    $("#modal-add-title").textContent = list?.title
      ? `Задача: ${list.title}`
      : "Новая задача списка";
    $("#add-task-input").placeholder = "Название задачи";
  } else {
    $("#modal-add-title").textContent = "Новая задача";
    $("#add-task-input").placeholder = "Название задачи";
  }
  $("#add-task-input").value = "";
  $("#add-task-desc").value = "";
  closeNotePickMenu();
  openModal("modal-add");
  setTimeout(() => $("#add-task-input").focus(), 50);
}

function addTask(title, description = "") {
  title = title.trim();
  if (!title) return;
  description = String(description || "").trim().slice(0, DESC_MAX);

  if (state.addTarget?.newList) {
    if (!state.store.lists) state.store.lists = {};
    const id = nextListId();
    state.store.lists[id] = {
      title,
      subtitle: description,
      status: 0,
      tasks: [],
      draft: true,
    };
    state.expanded.add(listViewId(id));
    state.addTarget = null;
    renderLists();
    return;
  }

  if (state.addTarget?.listId != null) {
    const list = state.store.lists?.[String(state.addTarget.listId)];
    if (!list) return;
    if (!list.tasks) list.tasks = [];
    list.tasks.push({
      title,
      subtitle: description,
      status: 0,
      createdAt: toDateKey(new Date()),
    });
    state.expanded.add(listViewId(state.addTarget.listId));
    state.addTarget = null;
    renderLists();
    if (!list.draft) persist({ skipCelebrate: true });
    return;
  }

  const day = state.selectedDay;
  ensureDay(state.store, day);
  const slots = getDaySlots(state.store, day);
  const slotId = slots[0]?.id ?? null;
  getDayItems(state.store, day).unshift({
    title,
    subtitle: description,
    status: 0,
    kind: "once",
    slotId,
    tasks: [],
  });
  renderTasks();
  persist();
}

function deleteItem(index) {
  const day = state.selectedDay;
  const arr = getDayItems(state.store, day);
  if (index < 0 || index >= arr.length) return;
  arr.splice(index, 1);
  state.expanded.clear();
  state.descOpen.clear();
  renderTasks();
  persist();
  tg()?.HapticFeedback?.impactOccurred?.("medium");
}

function deleteSub(itemIndex, subIndex) {
  const day = state.selectedDay;
  const raw = getDayItems(state.store, day)[itemIndex];
  if (!raw) return;

  if (raw.kind === "listref" && raw.listId != null) {
    const list = state.store.lists?.[String(raw.listId)];
    if (list?.tasks) list.tasks.splice(subIndex, 1);
  } else if (raw.tasks) {
    raw.tasks.splice(subIndex, 1);
  }

  renderTasks();
  persist();
  tg()?.HapticFeedback?.impactOccurred?.("medium");
}

function deleteList(listId) {
  delete state.store.lists[String(listId)];
  for (const day of DAYS) {
    const items = getDayItems(state.store, day);
    ensureDay(state.store, day).items = items.filter(
      (x) => !(x.kind === "listref" && String(x.listId) === String(listId))
    );
  }
  state.expanded.delete(listViewId(listId));
  renderLists();
  persist();
  tg()?.HapticFeedback?.impactOccurred?.("medium");
}

function deleteListSub(listId, subIndex) {
  const list = state.store.lists?.[String(listId)];
  if (!list?.tasks) return;
  list.tasks.splice(subIndex, 1);
  renderLists();
  persist();
  tg()?.HapticFeedback?.impactOccurred?.("medium");
}

function openAddListSubModal(listId) {
  const entries = Object.entries(state.store.lists || {}).sort(
    (a, b) => Number(a[0]) - Number(b[0])
  );
  if (!entries.length) {
    tg()?.showAlert?.("Сначала добавьте список в коде задач.");
    return;
  }
  if (listId != null && state.store.lists[String(listId)]) {
    openAddModal({ listId: String(listId) });
    return;
  }
  if (entries.length === 1) {
    openAddModal({ listId: entries[0][0] });
    return;
  }
  openAddModal({ listId: entries[0][0] });
}

function setListStatus(listId, status, subIndex = null) {
  const list = state.store.lists?.[String(listId)];
  if (!list) return;
  if (subIndex == null) {
    list.status = status ? 1 : 0;
    // пункты не трогаем — галочка только на самом списке
  } else if (list.tasks?.[subIndex]) {
    list.tasks[subIndex].status = status ? 1 : 0;
  }
}

function bindEvents() {
  $("#day-selector").addEventListener("click", () => {
    const menu = $("#day-menu");
    const open = menu.classList.toggle("hidden") === false;
    $("#day-selector").classList.toggle("open", open);
    $("#day-selector").setAttribute("aria-expanded", open ? "true" : "false");
  });

  $("#day-menu").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-day]");
    if (!btn) return;
    state.selectedDay = btn.dataset.day;
    $("#day-menu").classList.add("hidden");
    $("#day-selector").classList.remove("open");
    renderDayMenu();
    renderTasks();
  });

  document.addEventListener("click", (e) => {
    if (!e.target.closest("#day-selector") && !e.target.closest("#day-menu")) {
      $("#day-menu").classList.add("hidden");
      $("#day-selector").classList.remove("open");
    }
  });

  $("#btn-edit").addEventListener("click", () => toggleEdit());
  $("#btn-done-edit").addEventListener("click", () => toggleEdit(false));
  $("#btn-add-task").addEventListener("click", () => openAddModal(null));
  $("#btn-menu")?.addEventListener("click", () => toggleDrawer());
  $("#btn-lists-menu")?.addEventListener("click", () => toggleDrawer());
  $("#btn-notes-menu")?.addEventListener("click", () => toggleDrawer());
  $("#btn-notes-edit")?.addEventListener("click", () => toggleNotesEdit());
  $("#btn-notes-add")?.addEventListener("click", () => addNote());
  $("#modal-note")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-note-fmt]");
    if (!btn) return;
    e.preventDefault();
    applyNoteFormat(getNoteEditorEl(), btn.dataset.noteFmt);
    syncNoteEditorEmpty();
  });
  // не давать панели уводить фокус с редактора
  $$(".note-fmt-btn").forEach((b) => {
    b.addEventListener("mousedown", (e) => e.preventDefault());
  });
  $("#btn-lists-edit")?.addEventListener("click", () => toggleListsEdit());
  $("#btn-lists-done")?.addEventListener("click", () => toggleListsEdit(false));
  $("#btn-lists-add")?.addEventListener("click", () => openAddNewListModal());

  $("#notes-root")?.addEventListener("click", (e) => {
    const del = e.target.closest("[data-delete-note]");
    if (del) {
      e.stopPropagation();
      deleteNote(del.dataset.deleteNote);
      return;
    }
    const card = e.target.closest("[data-note-id]");
    if (!card) return;
    playPressAnim(card);
    openNoteEditor(card.dataset.noteId);
  });

  $("#side-drawer")?.addEventListener("click", (e) => {
    if (e.target.closest("[data-close-drawer]")) {
      closeDrawer();
      return;
    }
    const nav = e.target.closest("[data-nav]");
    if (nav) {
      const tab = nav.dataset.nav;
      playPressAnim(nav);
      // дать отыграть card-press до закрытия панели
      setTimeout(() => setTab(tab), 220);
    }
  });

  $("#task-list").addEventListener("click", (e) => {
    const delSub = e.target.closest("[data-delete-sub]");
    if (delSub) {
      e.stopPropagation();
      deleteSub(Number(delSub.dataset.deleteItem), Number(delSub.dataset.deleteSub));
      return;
    }

    const del = e.target.closest("[data-delete-item]");
    if (del && !del.dataset.deleteSub) {
      e.stopPropagation();
      deleteItem(Number(del.dataset.deleteItem));
      return;
    }

    const noteOpen = e.target.closest("[data-note-open]");
    if (noteOpen) {
      e.stopPropagation();
      const nid = noteOpen.dataset.noteOpen;
      if (!state.store.notes?.[nid]) {
        tg()?.showAlert?.(`Заметка $${nid} не найдена`);
        return;
      }
      openNoteEditor(nid);
      return;
    }

    const descToggle = e.target.closest("[data-desc-toggle]");
    if (descToggle) {
      e.stopPropagation();
      const id = descToggle.dataset.descToggle;
      if (state.descOpen.has(id)) state.descOpen.delete(id);
      else state.descOpen.add(id);
      const block = $(`.task-desc[data-desc-for="${id}"]`);
      if (block) block.classList.toggle("open", state.descOpen.has(id));
      return;
    }

    const card = e.target.closest(".task-card");

    const expand = e.target.closest("[data-expand]");
    if (expand) {
      e.stopPropagation();
      const id = expand.dataset.expand;
      if (state.expanded.has(id)) state.expanded.delete(id);
      else state.expanded.add(id);
      if (card) {
        playPressAnim(card);
        card.classList.toggle("expanded", state.expanded.has(id));
      } else {
        renderTasks();
      }
      return;
    }

    if (state.editMode) return;

    const toggle = e.target.closest("[data-toggle-item]");
    if (toggle) {
      const index = Number(toggle.dataset.toggleItem);
      const sub = toggle.dataset.toggleSub;
      const items = resolveDayItems(state.store, state.selectedDay);
      const item = items.find((t) => t.index === index);
      if (!item) return;

      if (toggle.dataset.parentToggle === "1" && item.tasks?.length && sub == null) {
        const next = !itemIsDone(item);
        setItemStatus(state.store, state.selectedDay, index, next ? 1 : 0);
      } else if (sub != null) {
        const si = Number(sub);
        const cur = !!item.tasks?.[si]?.status;
        setItemStatus(state.store, state.selectedDay, index, cur ? 0 : 1, si);
      } else {
        const next = !itemIsDone(item);
        setItemStatus(state.store, state.selectedDay, index, next ? 1 : 0);
      }

      if (card) playPressAnim(card);
      refreshDoneUI();
      if (item.fromList || item.kind === "listref") {
        // прогресс пунктов мог измениться
        if (state.tab === "lists") renderLists();
      }
      persist();
      tg()?.HapticFeedback?.impactOccurred?.("light");
    }
  });

  $("#lists-root")?.addEventListener("click", (e) => {
    const addSub = e.target.closest("[data-add-list-sub]");
    if (addSub) {
      e.stopPropagation();
      openAddListSubModal(addSub.dataset.addListSub);
      return;
    }

    const delSub = e.target.closest("[data-delete-list-sub]");
    if (delSub) {
      e.stopPropagation();
      deleteListSub(delSub.dataset.deleteList, Number(delSub.dataset.deleteListSub));
      return;
    }

    const delList = e.target.closest("[data-delete-list]");
    if (delList && delList.dataset.deleteListSub == null) {
      e.stopPropagation();
      deleteList(delList.dataset.deleteList);
      return;
    }

    const noteOpen = e.target.closest("[data-note-open]");
    if (noteOpen) {
      e.stopPropagation();
      const nid = noteOpen.dataset.noteOpen;
      if (!state.store.notes?.[nid]) {
        tg()?.showAlert?.(`Заметка $${nid} не найдена`);
        return;
      }
      openNoteEditor(nid);
      return;
    }

    const descToggle = e.target.closest("[data-desc-toggle]");
    if (descToggle) {
      e.stopPropagation();
      const id = descToggle.dataset.descToggle;
      if (state.descOpen.has(id)) state.descOpen.delete(id);
      else state.descOpen.add(id);
      const block = $(`.task-desc[data-desc-for="${id}"]`);
      if (block) block.classList.toggle("open", state.descOpen.has(id));
      return;
    }

    const expand = e.target.closest("[data-expand]");
    if (expand) {
      e.stopPropagation();
      const id = expand.dataset.expand;
      if (state.expanded.has(id)) state.expanded.delete(id);
      else state.expanded.add(id);
      const card = e.target.closest(".task-card");
      if (card) card.classList.toggle("expanded", state.expanded.has(id));
      else renderLists();
      return;
    }

    if (state.listsEditMode) return;

    const toggle = e.target.closest("[data-list-toggle]");
    if (!toggle) return;

    const listId = toggle.dataset.listToggle;
    const list = state.store.lists?.[String(listId)];
    if (!list) return;
    const card = e.target.closest(".task-card");
    const sub = toggle.dataset.listSub;

    if (toggle.dataset.parentToggle === "1" && sub == null) {
      setListStatus(listId, list.status ? 0 : 1);
    } else if (sub != null) {
      const si = Number(sub);
      const cur = !!list.tasks?.[si]?.status;
      setListStatus(listId, cur ? 0 : 1, si);
    }

    if (card) playPressAnim(card);
    renderLists();
    refreshDoneUI();
    persist();
    tg()?.HapticFeedback?.impactOccurred?.("light");
  });

  $$("[data-close]").forEach((el) => {
    el.addEventListener("click", () => closeModal(el.dataset.close));
  });

  $("#btn-confirm-add").addEventListener("click", () => {
    addTask($("#add-task-input").value, $("#add-task-desc").value);
    closeModal("modal-add");
  });

  $("#btn-pick-note")?.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleNotePickMenu();
  });

  $("#note-pick-menu")?.addEventListener("click", (e) => {
    const item = e.target.closest("[data-pick-note]");
    if (!item) return;
    e.stopPropagation();
    const id = item.dataset.pickNote;
    const desc = $("#add-task-desc");
    if (desc) {
      desc.value = `$${id}`;
      desc.focus();
    }
    closeNotePickMenu();
    tg()?.HapticFeedback?.impactOccurred?.("light");
  });

  document.addEventListener("click", (e) => {
    if (!e.target.closest(".modal-desc-row")) closeNotePickMenu();
  });

  $("#add-task-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      addTask($("#add-task-input").value, $("#add-task-desc").value);
      closeModal("modal-add");
    }
  });

  $("#btn-paste-code").addEventListener("click", () => {
    $("#code-textarea").value = getCodeText(state.store);
    openModal("modal-code");
  });

  $("#btn-code-info")?.addEventListener("click", () => {
    openModal("modal-code-help");
  });

  $("#btn-code-fullscreen")?.addEventListener("click", () => {
    const modal = $("#modal-code");
    if (!modal) return;
    setCodeFullscreen(!modal.classList.contains("modal-fullscreen"));
  });

  $("#btn-save-code").addEventListener("click", async () => {
    const text = $("#code-textarea").value;
    applyTemplate(state.store, text);
    closeModal("modal-code");
    toggleEdit(false);
    renderTasks();
    if (state.tab === "lists") renderLists();
    await persist();
    tg()?.HapticFeedback?.notificationOccurred?.("success");
  });
}

function ensureProfileFields() {
  if (!state.store.profile) state.store.profile = { name: "", motto: "" };
  return state.store.profile;
}

/** Первый запуск: спросить имя и мотивацию через prompt */
async function ensureProfile() {
  const p = ensureProfileFields();

  // без успешной загрузки KV — не спрашиваем и не пишем (иначе затрём базу)
  if (!state.kvWritable) {
    if (!String(p.name || "").trim()) p.name = "Друг";
    if (!String(p.motto || "").trim()) p.motto = "Действие рождает мотивацию";
    return p;
  }

  let changed = false;

  if (!String(p.name || "").trim()) {
    const raw = window.prompt("Ваше имя (для надписи «Имя, С возвращением»):", "");
    const name = String(raw || "").trim();
    if (name) {
      p.name = name;
      changed = true;
    } else {
      p.name = "Друг";
      changed = true;
    }
  }

  if (!String(p.motto || "").trim()) {
    const raw = window.prompt("Мотивационная надпись:", "Действие рождает мотивацию");
    const motto = String(raw || "").trim();
    p.motto = motto || "Действие рождает мотивацию";
    changed = true;
  }

  if (changed) {
    try {
      await saveStore(state.store);
    } catch (_) {}
  }
  return p;
}

function sleep(ms, shouldAbort) {
  return new Promise((resolve) => {
    if (shouldAbort?.()) {
      resolve();
      return;
    }
    const t0 = Date.now();
    const id = setInterval(() => {
      if (shouldAbort?.() || Date.now() - t0 >= ms) {
        clearInterval(id);
        resolve();
      }
    }, 40);
  });
}

/** Ждём загрузку Macintosh Skeletal, чтобы не мигал системный шрифт */
async function waitWelcomeFont() {
  try {
    if (!document.fonts?.load) return;
    await Promise.race([
      document.fonts.load('400 3rem "Macintosh Skeletal"'),
      sleep(8000),
    ]);
    await document.fonts.ready;
  } catch (_) {}
}

/** Приветственный экран уже в DOM; только анимация текста → пауза 3с → уход.
 *  Два тапа по экрану — сразу пропустить анимацию. */
async function playWelcomeSplash() {
  const p = ensureProfileFields();
  const splash = $("#welcome-splash");
  const greetEl = $("#welcome-greeting");
  const mottoEl = $("#welcome-motto");
  if (!splash || !greetEl || !mottoEl) {
    document.body.classList.remove("welcome-active");
    return;
  }

  const line1 = `${p.name},`;
  const line2 = "С возвращением";
  const full = `${line1}\n${line2}`;
  let skipped = false;
  let lastTap = 0;

  const onTap = () => {
    const now = Date.now();
    if (now - lastTap < 400) skipped = true;
    lastTap = now;
  };
  splash.addEventListener("pointerup", onTap);

  splash.hidden = false;
  splash.classList.remove("leaving");
  splash.setAttribute("aria-hidden", "false");
  greetEl.textContent = "";
  greetEl.classList.remove("font-ready");
  mottoEl.textContent = p.motto;
  mottoEl.classList.remove("show");

  await waitWelcomeFont();
  greetEl.classList.add("font-ready");

  if (!skipped) {
    const chars = [...full];
    const step = Math.max(28, Math.min(55, Math.floor(900 / Math.max(chars.length, 1))));
    for (let i = 0; i < chars.length; i++) {
      if (skipped) break;
      greetEl.textContent += chars[i];
      await sleep(step, () => skipped);
    }
  }

  greetEl.textContent = full;
  mottoEl.classList.add("show");

  if (!skipped) await sleep(3000, () => skipped);

  splash.classList.add("leaving");
  await sleep(skipped ? 200 : 550);
  splash.removeEventListener("pointerup", onTap);

  splash.classList.remove("leaving");
  splash.hidden = true;
  splash.setAttribute("aria-hidden", "true");
  greetEl.textContent = "";
  greetEl.classList.remove("font-ready");
  mottoEl.classList.remove("show");
  document.body.classList.remove("welcome-active");
}

async function boot() {
  initTelegram();
  renderDayMenu();
  bindEvents();
  const fontReady = waitWelcomeFont();

  state.kvWritable = false;
  try {
    const loaded = await loadStore();
    state.store = loaded.store;
    state.kvWritable = loaded.ok === true;
  } catch (err) {
    console.error(err);
    state.store = emptyStore();
    state.kvWritable = false;
    tg()?.showAlert?.(
      "Не удалось загрузить данные. База не изменена — откройте планер при стабильном интернете."
    );
  }

  if (state.kvWritable) {
    ensureRecurAnchors(state.store);
    await ensureProfile();
    evaluateStreak(state.store, new Date());
    ensureWeekTaskStatuses(state.store, new Date());
    try {
      await saveStore(state.store);
    } catch (_) {}
  } else {
    // только UI, без записи в KV
    ensureProfileFields();
    if (!String(state.store.profile?.name || "").trim()) {
      state.store.profile.name = "Друг";
    }
    if (!String(state.store.profile?.motto || "").trim()) {
      state.store.profile.motto = "Действие рождает мотивацию";
    }
  }

  state.selectedDay = dayNameFromDate(new Date());
  // сброс раскрытий списков при старте
  for (const id of [...state.expanded]) {
    if (String(id).startsWith("L") || String(id).startsWith("i")) {
      state.expanded.delete(id);
    }
  }
  renderDayMenu();
  renderTasks({ scrollToActive: true });
  renderStreak();
  syncTelegramChrome();

  await fontReady;
  await playWelcomeSplash();

  // обновлять активный слот раз в минуту
  setInterval(() => {
    if (state.tab === "week" && state.store && !state.celebrating) {
      renderTasks();
    }
  }, 60_000);
}

boot();
