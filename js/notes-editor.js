/**
 * Rich-редактор заметок: блоки строк + панель форматирования.
 */

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function bodyHtml(text) {
  const t = String(text || "");
  return t ? escapeHtml(t).replace(/\n/g, "<br>") : "<br>";
}

export function createNoteLine(kind = "p", text = "", checked = false) {
  const line = document.createElement("div");
  line.className = "note-line";
  line.dataset.kind = kind;

  if (kind === "check") {
    line.dataset.checked = checked ? "1" : "0";
    if (checked) line.classList.add("checked");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `check note-check-btn${checked ? " done" : ""}`;
    btn.contentEditable = "false";
    btn.tabIndex = -1;
    btn.setAttribute("aria-label", "Готово");
    const body = document.createElement("span");
    body.className = "note-line-body";
    body.innerHTML = bodyHtml(text);
    line.append(btn, body);
    return line;
  }

  if (kind === "bullet" || kind === "number") {
    const mark = document.createElement("span");
    mark.className = kind === "number" ? "note-mark note-num" : "note-mark";
    mark.contentEditable = "false";
    mark.textContent = kind === "bullet" ? "•" : "1.";
    const body = document.createElement("span");
    body.className = "note-line-body";
    body.innerHTML = bodyHtml(text);
    line.append(mark, body);
    return line;
  }

  const body = document.createElement("span");
  body.className = kind === "h" ? "note-line-body note-heading" : "note-line-body";
  body.innerHTML = bodyHtml(text);
  line.append(body);
  return line;
}

export function plainTextFromHtml(html) {
  const d = document.createElement("div");
  d.innerHTML = html || "";
  return (d.innerText || "").replace(/\u00a0/g, " ").trim();
}

export function storedToEditorHtml(stored) {
  const raw = String(stored || "");
  if (!raw.trim()) {
    return createNoteLine("p").outerHTML;
  }
  if (raw.includes("note-line")) return raw;

  return raw
    .split("\n")
    .map((line) => createNoteLine("p", line).outerHTML)
    .join("");
}

export function renumberNoteLines(editor) {
  let n = 0;
  for (const line of editor.querySelectorAll(".note-line")) {
    if (line.dataset.kind === "number") {
      n += 1;
      const mark = line.querySelector(".note-num");
      if (mark) mark.textContent = `${n}.`;
    } else {
      n = 0;
    }
  }
}

function lineBody(line) {
  return line?.querySelector?.(".note-line-body");
}

function isLineEmpty(line) {
  const body = lineBody(line);
  if (!body) return true;
  const t = (body.innerText || "").replace(/\u00a0/g, " ").replace(/\n/g, "").trim();
  return !t;
}

function placeCaretInBody(line, atEnd = true) {
  const body = lineBody(line);
  if (!body) return;
  const range = document.createRange();
  const sel = window.getSelection();
  if (atEnd) {
    range.selectNodeContents(body);
    range.collapse(false);
  } else {
    range.setStart(body, 0);
    range.collapse(true);
  }
  sel?.removeAllRanges();
  sel?.addRange(range);
}

function currentNoteLine() {
  const sel = window.getSelection();
  if (!sel?.anchorNode) return null;
  const node =
    sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement;
  return node?.closest?.(".note-line") || null;
}

function caretAtBodyStart(line) {
  const body = lineBody(line);
  const sel = window.getSelection();
  if (!body || !sel?.rangeCount) return false;
  const range = sel.getRangeAt(0);
  if (!body.contains(range.startContainer)) return false;
  if (!range.collapsed) return false;
  const pre = range.cloneRange();
  pre.selectNodeContents(body);
  pre.setEnd(range.startContainer, range.startOffset);
  return !(pre.toString() || "").length;
}

function convertLineKind(line, kind) {
  if (!line) return;
  const text = (lineBody(line)?.innerText || "").replace(/\n$/, "");
  const checked = line.dataset.checked === "1";
  const next = createNoteLine(kind, text, checked);
  line.replaceWith(next);
  placeCaretInBody(next);
  return next;
}

export function applyNoteFormat(editor, fmt) {
  if (!editor) return;
  editor.focus();

  if (fmt === "bold") {
    document.execCommand("bold");
    return;
  }
  if (fmt === "italic") {
    document.execCommand("italic");
    return;
  }

  let line = currentNoteLine();
  if (!line) {
    line = editor.querySelector(".note-line") || createNoteLine("p");
    if (!line.parentElement) {
      editor.innerHTML = "";
      editor.append(line);
    }
  }

  if (fmt === "heading") {
    const nextKind = line.dataset.kind === "h" ? "p" : "h";
    convertLineKind(line, nextKind);
    renumberNoteLines(editor);
    return;
  }

  if (fmt === "bullet" || fmt === "number" || fmt === "check") {
    const nextKind = line.dataset.kind === fmt ? "p" : fmt;
    convertLineKind(line, nextKind);
    renumberNoteLines(editor);
  }
}

export function bindNoteEditor(editor, { onChange } = {}) {
  if (!editor || editor.dataset.bound === "1") return;
  editor.dataset.bound = "1";

  const emit = () => {
    renumberNoteLines(editor);
    onChange?.();
  };

  editor.addEventListener("click", (e) => {
    const btn = e.target.closest(".note-check-btn");
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    const line = btn.closest(".note-line");
    if (!line) return;
    const on = line.dataset.checked !== "1";
    line.dataset.checked = on ? "1" : "0";
    line.classList.toggle("checked", on);
    btn.classList.toggle("done", on);
    emit();
  });

  editor.addEventListener("keydown", (e) => {
    const line = currentNoteLine();
    if (!line) return;
    const kind = line.dataset.kind || "p";

    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if ((kind === "bullet" || kind === "number" || kind === "check") && isLineEmpty(line)) {
        const next = convertLineKind(line, "p");
        renumberNoteLines(editor);
        placeCaretInBody(next);
        emit();
        return;
      }

      const body = lineBody(line);
      const sel = window.getSelection();
      let after = "";
      if (body && sel?.rangeCount) {
        const range = sel.getRangeAt(0);
        if (body.contains(range.startContainer)) {
          const rest = document.createRange();
          rest.selectNodeContents(body);
          rest.setStart(range.endContainer, range.endOffset);
          after = rest.toString();
          rest.deleteContents();
          if (!(body.innerText || "").replace(/\u00a0/g, " ").trim()) {
            body.innerHTML = "<br>";
          }
        }
      }

      const newKind =
        kind === "bullet" || kind === "number" || kind === "check" ? kind : kind === "h" ? "p" : "p";
      const neu = createNoteLine(newKind, after, false);
      line.after(neu);
      renumberNoteLines(editor);
      placeCaretInBody(neu, false);
      emit();
      return;
    }

    if (e.key === "Backspace") {
      if (
        (kind === "bullet" || kind === "number" || kind === "check") &&
        caretAtBodyStart(line)
      ) {
        e.preventDefault();
        convertLineKind(line, "p");
        renumberNoteLines(editor);
        emit();
        return;
      }

      if (kind === "p" && isLineEmpty(line) && caretAtBodyStart(line)) {
        const prev = line.previousElementSibling;
        if (prev?.classList.contains("note-line")) {
          e.preventDefault();
          line.remove();
          placeCaretInBody(prev, true);
          renumberNoteLines(editor);
          emit();
        }
      }
    }
  });

  editor.addEventListener("input", () => emit());
}

export function ensureEditorHasLine(editor) {
  if (!editor.querySelector(".note-line")) {
    editor.innerHTML = "";
    editor.append(createNoteLine("p"));
  }
}
