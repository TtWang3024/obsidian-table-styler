/*
 * Table Styler: column widths, cell backgrounds and text colours for Markdown tables.
 *
 * Plain CommonJS, no build step. This file is the source.
 *
 * Styles live inside the table cells as Obsidian comments, which reading view hides:
 *
 *   | Name %%{width:160px}%% | Score             |
 *   | ---------------------- | ----------------- |
 *   | Ann %%{bg:yellow}%%    | 12 %%{color:red}%% |
 *
 * - bg / color: a palette name (red, orange, yellow, green, cyan, blue, purple, pink, gray),
 *   which follows the light or dark theme, or any CSS colour such as #e0f2fe.
 * - width: only read from the header cell; it fixes the width of the whole column.
 * - align: left, center or right for this one cell. A whole column uses Markdown's own
 *   alignment row (:--- / :---: / ---:) instead, so no token is needed for it.
 *
 * Because the token sits in the cell itself, it moves with the cell when rows or
 * columns are moved, sorted or inserted, by Obsidian's own table editor or by hand.
 * (Idea borrowed from Advanced Tables, which keeps its formulas in the note itself.)
 */
'use strict';

const obsidian = require('obsidian');
const { Plugin, Menu, MarkdownView, Notice, Platform, PluginSettingTab, Setting, TFile, setIcon } = obsidian;

let cmView = null;
try {
  cmView = require('@codemirror/view');
} catch (e) {
  cmView = null;
}

const LOG = '[table-styler]';

/* ------------------------------------------------------------------ */
/* Style tokens                                                        */
/* ------------------------------------------------------------------ */

// %%{ ... }%% where the body has no braces, pipes, newlines or "%%" (a single % is fine: width:40%).
const TOKEN_RE = /[ \t]*%%\{((?:[^{}%|\n]|%(?!%))*)\}%%/g;

const PALETTE = [
  ['red', 'Red'],
  ['orange', 'Orange'],
  ['yellow', 'Yellow'],
  ['green', 'Green'],
  ['cyan', 'Cyan'],
  ['blue', 'Blue'],
  ['purple', 'Purple'],
  ['pink', 'Pink'],
  ['gray', 'Gray'],
];
const NAMED = new Set(PALETTE.map((p) => p[0]));

const KEY_ALIASES = {
  bg: 'bg',
  background: 'bg',
  'background-color': 'bg',
  color: 'color',
  text: 'color',
  fg: 'color',
  width: 'width',
  w: 'width',
  align: 'align',
  'text-align': 'align',
};
const KEY_ORDER = ['bg', 'color', 'align', 'width'];

const ALIGN_WORDS = {
  left: 'left',
  start: 'left',
  center: 'center',
  centre: 'center',
  middle: 'center',
  right: 'right',
  end: 'right',
};

/** 'left' | 'center' | 'right', or null for anything else. */
function alignValue(v) {
  return ALIGN_WORDS[String(v || '').trim().toLowerCase()] || null;
}

function parseDecls(body) {
  const out = {};
  for (const part of body.split(';')) {
    const i = part.indexOf(':');
    if (i < 0) continue;
    const key = KEY_ALIASES[part.slice(0, i).trim().toLowerCase()];
    const value = part.slice(i + 1).trim();
    if (key && value) out[key] = value;
  }
  return out;
}

/** Style object of one cell's text; later tokens win. */
function readCell(text) {
  const style = {};
  TOKEN_RE.lastIndex = 0;
  let m;
  while ((m = TOKEN_RE.exec(text)) !== null) Object.assign(style, parseDecls(m[1]));
  return style;
}

function stripTokens(text) {
  return text.replace(TOKEN_RE, '').trim();
}

function formatToken(style) {
  const parts = [];
  for (const k of KEY_ORDER) if (style[k]) parts.push(k + ':' + style[k]);
  return parts.length ? '%%{' + parts.join('; ') + '}%%' : '';
}

/** New cell text: the visible text, then one token at the end (or none). */
function writeCell(text, style) {
  const clean = stripTokens(text);
  const token = formatToken(style);
  if (!token) return clean;
  return clean ? clean + ' ' + token : token;
}

/* Values come from note text and end up in a <style> element, so they are whitelisted. */

function isSafeColor(v) {
  if (/^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(v)) return true;
  if (/^(?:rgba?|hsla?)\([0-9.,%\s/+-]{1,60}\)$/i.test(v)) return true;
  if (/^[a-z]{3,24}$/i.test(v)) {
    try {
      return typeof CSS !== 'undefined' && !!CSS.supports && CSS.supports('color', v);
    } catch (e) {
      return false;
    }
  }
  return false;
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function bgValue(v, strength) {
  const name = String(v).toLowerCase();
  if (NAMED.has(name)) {
    if (name === 'gray') return 'rgba(var(--mono-rgb-100), ' + round2(strength * 0.55) + ')';
    return 'rgba(var(--color-' + name + '-rgb), ' + round2(strength) + ')';
  }
  return isSafeColor(v) ? v : null;
}

function fgValue(v) {
  const name = String(v).toLowerCase();
  if (NAMED.has(name)) return name === 'gray' ? 'var(--text-muted)' : 'var(--color-' + name + ')';
  return isSafeColor(v) ? v : null;
}

function colourLabel(v) {
  const named = PALETTE.find((p) => p[0] === v);
  if (named) return named[1];
  const s = String(v);
  return /^[a-z]+$/i.test(s) ? s[0].toUpperCase() + s.slice(1).toLowerCase() : s.toUpperCase();
}

/** Perceived brightness 0..255 (YIQ), or null when unknown. */
function brightnessOf(v, resolve) {
  if (NAMED.has(String(v).toLowerCase())) return null;
  const rgb = colorToRgb(v) || (resolve ? resolve(v) : null);
  return rgb ? (rgb.r * 299 + rgb.g * 587 + rgb.b * 114) / 1000 : null;
}

/** { r, g, b, a } for hex and rgb()/rgba() strings, else null. */
function colorToRgb(v) {
  const s = String(v).trim();
  let m = /^#([0-9a-f]{3,8})$/i.exec(s);
  if (m) {
    let h = m[1];
    if (h.length === 3 || h.length === 4) h = h.split('').map((c) => c + c).join('');
    if (h.length !== 6 && h.length !== 8) return null;
    return {
      r: parseInt(h.slice(0, 2), 16),
      g: parseInt(h.slice(2, 4), 16),
      b: parseInt(h.slice(4, 6), 16),
      a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1,
    };
  }
  m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/i.exec(s);
  if (m) {
    let a = m[4] === undefined ? 1 : Number(m[4]);
    if (m[5] === '%') a /= 100;
    return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a };
  }
  return null;
}

/**
 * Readable text colour for a custom background: white on dark fills, near-black on light
 * ones (which also keeps light fills readable in a dark theme). Palette names are soft
 * tints that follow the theme, so they keep the theme's text colour. `resolve` turns CSS
 * keywords or hsl() into rgb when a DOM is available.
 */
function autoTextColor(bg, resolve) {
  if (NAMED.has(String(bg).toLowerCase()) || !isSafeColor(bg)) return null;
  const rgb = colorToRgb(bg) || (resolve ? resolve(bg) : null);
  if (!rgb || rgb.a < 0.6) return null;
  const brightness = (rgb.r * 299 + rgb.g * 587 + rgb.b * 114) / 1000; // YIQ, 0..255
  return brightness < 140 ? '#ffffff' : '#1f1f1f';
}

function widthValue(v) {
  const m = /^(\d{1,4}(?:\.\d{1,2})?)\s*(px|em|rem|ch|%)?$/i.exec(String(v).trim());
  if (!m || Number(m[1]) <= 0) return null;
  return m[1] + (m[2] ? m[2].toLowerCase() : 'px');
}

/* ------------------------------------------------------------------ */
/* Markdown table parsing                                              */
/* A "src" is { count, get(i) } over 0-based lines.                    */
/* ------------------------------------------------------------------ */

/** Leading indentation and blockquote / callout markers ("> "). */
function prefixLength(line) {
  return /^(?:[ \t]*>)*[ \t]*/.exec(line)[0].length;
}

function isSpace(ch) {
  return ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n';
}

/**
 * Cells of one table row, split on unescaped pipes (GFM rules).
 * Each cell: { from, to } between the pipes, { cs, ce } the trimmed content.
 */
function cellRanges(line) {
  const a = prefixLength(line);
  let b = line.length;
  while (b > a && isSpace(line[b - 1])) b--;
  if (a >= b) return null;
  const pipes = [];
  for (let i = a; i < b; i++) {
    const ch = line[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === '|') pipes.push(i);
  }
  if (!pipes.length) return null;
  const bounds = pipes.slice();
  if (bounds[0] !== a) bounds.unshift(a - 1);
  if (bounds[bounds.length - 1] !== b - 1) bounds.push(b);
  const cells = [];
  for (let k = 0; k + 1 < bounds.length; k++) {
    const from = bounds[k] + 1;
    const to = bounds[k + 1];
    let cs = from;
    let ce = to;
    while (cs < ce && isSpace(line[cs])) cs++;
    while (ce > cs && isSpace(line[ce - 1])) ce--;
    if (cs === ce) cs = ce = Math.min(from + 1, to);
    cells.push({ from, to, cs, ce });
  }
  return cells.length ? cells : null;
}

function isDelimiterRow(line) {
  const cells = cellRanges(line);
  if (!cells) return null;
  for (const c of cells) {
    if (!/^:?-+:?$/.test(line.slice(c.cs, c.ce))) return null;
  }
  return cells;
}

/** Table whose header row is line `start`, or null. rows[0] is the header. */
function parseTableAt(src, start) {
  if (start < 0 || start + 1 >= src.count) return null;
  const headText = src.get(start);
  const head = cellRanges(headText);
  if (!head) return null;
  const delimText = src.get(start + 1);
  const delim = isDelimiterRow(delimText);
  if (!delim) return null;
  const rows = [{ line: start, text: headText, cells: head }];
  for (let i = start + 2; i < src.count; i++) {
    const text = src.get(i);
    if (text.slice(prefixLength(text)).trim() === '') break;
    const cells = cellRanges(text);
    if (!cells) break;
    rows.push({ line: i, text, cells });
  }
  for (const row of rows) row.styles = row.cells.map((c) => readCell(row.text.slice(c.cs, c.ce)));
  return {
    start,
    delimLine: start + 1,
    end: rows[rows.length - 1].line,
    columns: delim.length,
    rows,
    // Markdown's own column alignment, from the :--- row: 'left' | 'center' | 'right' | null.
    aligns: delim.map((c) => delimAlign(delimText.slice(c.cs, c.ce))),
    delim: { text: delimText, cells: delim },
  };
}

function delimAlign(text) {
  const left = text.startsWith(':');
  const right = text.endsWith(':');
  if (left && right) return 'center';
  if (right) return 'right';
  return left ? 'left' : null;
}

/** Edit that sets Markdown's own alignment of column `c` (null: no alignment), or null if unchanged. */
function delimEdit(table, c, align) {
  const cell = table.delim && table.delim.cells[c];
  if (!cell) return null;
  const old = table.delim.text.slice(cell.cs, cell.ce);
  const before = align === 'left' || align === 'center' ? ':' : '';
  const after = align === 'right' || align === 'center' ? ':' : '';
  // Keep the cell as wide as it was where possible, so the table's layout in the note stays put.
  const dashes = '-'.repeat(Math.max(1, old.length - before.length - after.length));
  const insert = before + dashes + after;
  return insert === old ? null : { line: table.delimLine, from: cell.cs, to: cell.ce, insert };
}

/** All tables that start inside [from, to], in order. */
function findTablesInRange(src, from, to) {
  const out = [];
  for (let s = Math.max(0, from); s <= Math.min(to, src.count - 1); s++) {
    const t = parseTableAt(src, s);
    if (t) {
      out.push(t);
      s = t.end;
    }
  }
  return out;
}

/** The table that contains `line`, or null. */
function findTableAround(src, line) {
  if (line < 0 || line >= src.count || !cellRanges(src.get(line))) return null;
  let top = line;
  while (top > 0 && cellRanges(src.get(top - 1))) top--;
  for (let s = top; s <= line; s++) {
    const t = parseTableAt(src, s);
    if (!t) continue;
    if (t.end >= line) return t;
    s = t.end;
  }
  return null;
}

/** One cell edit as { line, from, to, insert }, or null when nothing changes. */
function cellEdit(table, r, c, mutate) {
  const row = table.rows[r];
  if (!row) return null;
  const cell = row.cells[c];
  if (!cell) return null;
  const oldText = row.text.slice(cell.cs, cell.ce);
  const style = Object.assign({}, readCell(oldText));
  mutate(style);
  for (const k of Object.keys(style)) if (!style[k]) delete style[k];
  const insert = writeCell(oldText, style);
  if (insert === oldText) return null;
  return { line: row.line, from: cell.cs, to: cell.ce, insert };
}

/**
 * Edits that align the cells in `targets` ([{ r, c }]): 'left' | 'center' | 'right', or null
 * to go back to the default.
 *
 * A column that is covered from top to bottom uses Markdown's own column alignment (the
 * :--- row), which other Markdown apps understand too. Any other cell gets an `align` key
 * in its own token, and only when it differs from its column.
 */
function alignChanges(table, targets, align) {
  const want = align ? alignValue(align) : null;
  const picked = new Map(); // column -> Set of rows
  for (const t of targets) {
    if (!table.rows[t.r] || !table.rows[t.r].cells[t.c]) continue;
    if (!picked.has(t.c)) picked.set(t.c, new Set());
    picked.get(t.c).add(t.r);
  }
  const changes = [];
  for (const [c, rows] of picked) {
    const all = [];
    table.rows.forEach((row, r) => {
      if (row.cells[c]) all.push(r);
    });
    const whole = c < table.columns && all.every((r) => rows.has(r));
    let column = table.aligns[c] || null;
    if (whole) {
      changes.push(delimEdit(table, c, want));
      column = want;
    }
    for (const r of whole ? all : rows) {
      changes.push(
        cellEdit(table, r, c, (st) => {
          if (want && want !== column) st.align = want;
          else delete st.align;
        })
      );
    }
  }
  return changes.filter(Boolean).sort((x, y) => x.line - y.line || x.from - y.from);
}

/** Apply edits to a whole text (used for files that are not open in an editor). */
function applyLineChanges(text, changes) {
  const lines = text.split('\n');
  const sorted = changes.slice().sort((x, y) => (x.line - y.line) || (y.from - x.from));
  for (const ch of sorted) {
    const l = lines[ch.line];
    if (l === undefined) continue;
    lines[ch.line] = l.slice(0, ch.from) + ch.insert + l.slice(ch.to);
  }
  return lines.join('\n');
}

/** Rectangle of cells between two cursor positions. */
function targetsBetween(table, from, to) {
  const rowOf = (pos) => {
    if (pos.line <= table.start) return 0;
    if (pos.line > table.end) return table.rows.length - 1;
    if (pos.line === table.delimLine) return 0;
    const i = table.rows.findIndex((r) => r.line === pos.line);
    return i < 0 ? 0 : i;
  };
  const colOf = (r, pos) => {
    const cells = table.rows[r].cells;
    if (pos.line !== table.rows[r].line) return pos.line < table.rows[r].line ? 0 : cells.length - 1;
    for (let c = 0; c < cells.length; c++) if (pos.ch <= cells[c].to) return c;
    return cells.length - 1;
  };
  const r1 = rowOf(from);
  const r2 = rowOf(to);
  const c1 = colOf(r1, from);
  const c2 = colOf(r2, to);
  const out = [];
  for (let r = Math.min(r1, r2); r <= Math.max(r1, r2); r++) {
    for (let c = Math.min(c1, c2); c <= Math.max(c1, c2); c++) out.push({ r, c });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* How each rendered cell should look                                  */
/* ------------------------------------------------------------------ */

/**
 * The validated CSS values for every cell of a parsed table:
 * { widths: [value|null per column], cells: rows of [{ bg, fg }] }.
 * `drag` ({ col, width }) overrides one column while its edge is being dragged.
 */
function computeLook(table, opts, drag) {
  const widths = table.rows[0].styles.map((st) => (st.width ? widthValue(st.width) : null));
  if (drag) widths[drag.col] = drag.width + 'px';
  const cells = table.rows.map((row) =>
    row.styles.map((st) => {
      const bg = st.bg ? bgValue(st.bg, opts.strength) : null;
      let fg = st.color ? fgValue(st.color) : null;
      if (!fg && bg && opts.autoText) fg = autoTextColor(st.bg, opts.resolve);
      const look = { bg, fg };
      const align = st.align ? alignValue(st.align) : null;
      if (align) look.align = align;
      return look;
    })
  );
  return { widths, cells };
}

/*
 * The look is applied as a marker attribute plus a CSS variable on each cell, e.g.
 * data-tcs-bg + --tcs-bg, and styles.css turns those into real styles. Plugins may not
 * add <style> elements, and CSS variables keep themes in control of everything else.
 */
const CELL_VARS = [
  ['bg', 'data-tcs-bg', '--tcs-bg'],
  ['fg', 'data-tcs-fg', '--tcs-fg'],
  ['w', 'data-tcs-w', '--tcs-w'],
];
// Alignment has only three values, so the attribute carries it and styles.css needs no variable.
const ALIGN_ATTR = 'data-tcs-align';
const STYLED_CELLS = '[data-tcs-bg], [data-tcs-fg], [data-tcs-w], [' + ALIGN_ATTR + ']';

/** What we last wrote to each cell, so a check never rewrites (and never loops on) equal values. */
const appliedLook = new WeakMap();

/** Bring one cell in line with `want` ({ bg, fg, w, align }). Returns true when something changed. */
function setCellLook(cell, want) {
  let last = appliedLook.get(cell);
  if (!last) {
    last = {};
    appliedLook.set(cell, last);
  }
  let changed = false;
  for (const [key, attr, prop] of CELL_VARS) {
    const value = want[key] || null;
    if (value) {
      // Obsidian's table editor can wipe a cell's style attribute; then the variable is gone.
      if (last[key] !== value || !cell.style.getPropertyValue(prop)) {
        cell.setCssProps({ [prop]: value });
        changed = true;
      }
      if (!cell.hasAttribute(attr)) {
        cell.setAttribute(attr, '');
        changed = true;
      }
    } else if (last[key] || cell.hasAttribute(attr)) {
      cell.removeAttribute(attr);
      cell.style.removeProperty(prop);
      changed = true;
    }
    last[key] = value;
  }
  const align = want.align || null;
  if (align) {
    if (cell.getAttribute(ALIGN_ATTR) !== align) {
      cell.setAttribute(ALIGN_ATTR, align);
      changed = true;
    }
  } else if (cell.hasAttribute(ALIGN_ATTR)) {
    cell.removeAttribute(ALIGN_ATTR);
    changed = true;
  }
  return changed;
}

function clearCellLook(cell) {
  for (const [, attr, prop] of CELL_VARS) {
    cell.removeAttribute(attr);
    cell.style.removeProperty(prop);
  }
  cell.removeAttribute(ALIGN_ATTR);
  appliedLook.delete(cell);
}

/* ------------------------------------------------------------------ */
/* Spreadsheet shortcuts (pure part)                                   */
/* ------------------------------------------------------------------ */

const SHEET_KEYS = { a: 'select-table', l: 'align-left', e: 'align-center', r: 'align-right' };

/**
 * Which spreadsheet action a key press stands for, or null. `mac` picks Cmd instead of Ctrl.
 *   Shift+Space: row (again: column, table)    Ctrl+Space: column    Mod+A: table
 *   Mod+L / Mod+E / Mod+R: align
 * Alt is never part of it (Option types characters on a Mac; AltGr is Ctrl+Alt on Windows).
 */
function sheetKeyAction(e, mac) {
  if (!e || e.altKey) return null;
  if (e.code === 'Space' || e.key === ' ') {
    if (e.shiftKey && !e.ctrlKey && !e.metaKey) return 'select-row';
    if (e.ctrlKey && !e.shiftKey && !e.metaKey) return 'select-column';
    return null;
  }
  const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!mod || e.shiftKey) return null;
  let k = typeof e.key === 'string' ? e.key.toLowerCase() : '';
  // On a non-Latin keyboard layout the key is not a-z; fall back to the physical key.
  if (!/^[a-z]$/.test(k)) k = /^Key[A-Z]$/.test(e.code || '') ? e.code.slice(3).toLowerCase() : '';
  return SHEET_KEYS[k] || null;
}

/**
 * What Shift+Space selects next. Pressed again on the row of the cursor cell it moves on to
 * that cell's column, then to the whole table, then back to the row. This gives every Mac a
 * key for the column: macOS keeps Control+Space for itself when it has several input sources.
 *   bounds: the current selection { minRow, maxRow, minCol, maxCol }, or null
 *   cell:   the cell with the cursor { row, col }
 * Returns { what: 'row' | 'column', fresh }; fresh means "start again from the cursor cell".
 */
function spaceStep(bounds, cell, lastRow, lastCol) {
  if (!bounds || !cell) return { what: 'row', fresh: false };
  const allCols = bounds.minCol === 0 && bounds.maxCol === lastCol;
  const allRows = bounds.minRow === 0 && bounds.maxRow === lastRow;
  const ownRow = bounds.minRow === cell.row && bounds.maxRow === cell.row;
  if (allCols && allRows) return { what: 'row', fresh: true }; // table -> row
  if (allCols && ownRow) return { what: 'column', fresh: true }; // row -> column
  return { what: 'row', fresh: false }; // a column grows to the table, a block to full rows
}

const SHEET_ACTION_TEXT = {
  'select-row': 'selects the row',
  'select-column': 'selects the column',
  'select-table': 'selects the whole table',
  'align-left': 'aligns the cell to the left',
  'align-center': 'centres the cell',
  'align-right': 'aligns the cell to the right',
};

function sheetKeyLabel(action, mac) {
  if (action === 'select-row') return 'Shift+Space';
  if (action === 'select-column') return 'Ctrl+Space';
  const letter = Object.keys(SHEET_KEYS).find((k) => SHEET_KEYS[k] === action) || '';
  return (mac ? '⌘' : 'Ctrl+') + letter.toUpperCase();
}

/* ------------------------------------------------------------------ */
/* Editing back-ends: CodeMirror view, Obsidian editor, or the file   */
/* Each ref: { startLine, async load() -> src, async apply(changes) }  */
/* ------------------------------------------------------------------ */

function cmRef(view, startLine) {
  return {
    startLine,
    async load() {
      const doc = view.state.doc;
      return { count: doc.lines, get: (i) => doc.line(i + 1).text };
    },
    async apply(changes) {
      const doc = view.state.doc;
      view.dispatch({
        changes: changes.map((ch) => {
          const l = doc.line(ch.line + 1);
          return { from: l.from + ch.from, to: l.from + ch.to, insert: ch.insert };
        }),
        userEvent: 'input.table-styler',
      });
    },
  };
}

function editorRef(editor, startLine) {
  return {
    startLine,
    async load() {
      return { count: editor.lineCount(), get: (i) => editor.getLine(i) };
    },
    async apply(changes) {
      editor.transaction({
        changes: changes.map((ch) => ({
          from: { line: ch.line, ch: ch.from },
          to: { line: ch.line, ch: ch.to },
          text: ch.insert,
        })),
      });
    },
  };
}

/** onApplied(newText) runs after each write, with the note's new content. */
function fileRef(app, path, startLine, onApplied) {
  const file = app.vault.getAbstractFileByPath(path);
  if (!(file instanceof TFile)) return null;
  return {
    startLine,
    async load() {
      // Flush any pending edits of this note before reading it from disk.
      for (const leaf of app.workspace.getLeavesOfType('markdown')) {
        const v = leaf.view;
        if (v && v.file && v.file.path === path && typeof v.save === 'function') {
          try {
            await v.save();
          } catch (e) {
            /* ignore */
          }
        }
      }
      const lines = (await app.vault.read(file)).split('\n');
      return { count: lines.length, get: (i) => lines[i] };
    },
    async apply(changes) {
      const text = await app.vault.process(file, (data) => applyLineChanges(data, changes));
      if (onApplied && typeof text === 'string') onApplied(text);
    },
  };
}

/* ------------------------------------------------------------------ */
/* Popover                                                             */
/* ------------------------------------------------------------------ */

/** Keep a box of w x h inside a window of winW x winH, with `pad` to spare. */
function clampBox(x, y, w, h, winW, winH, pad) {
  const maxX = Math.max(pad, winW - w - pad);
  const maxY = Math.max(pad, winH - h - pad);
  return { x: Math.min(Math.max(pad, x), maxX), y: Math.min(Math.max(pad, y), maxY) };
}

/**
 * Where a w x h panel goes so that it sits next to `rect` (a table) without covering it:
 * right of it, else left of it, else below, else above. null when no side has the room.
 */
function placeBeside(rect, w, h, winW, winH, pad, gap) {
  const y = clampBox(0, rect.top, w, h, winW, winH, pad).y;
  if (rect.right + gap + w + pad <= winW) return { x: rect.right + gap, y };
  if (rect.left - gap - w >= pad) return { x: rect.left - gap - w, y };
  const x = clampBox(rect.left, 0, w, h, winW, winH, pad).x;
  if (rect.bottom + gap + h + pad <= winH) return { x, y: rect.bottom + gap };
  if (rect.top - gap - h >= pad) return { x, y: rect.top - gap - h };
  return null;
}

// Pinned panel: wait this long after a click or key before reading the new selection.
const FOLLOW_MS = 60;

class StylePopover {
  /**
   * opts: { doc, x, y, ref, targets: [{r,c}], tableEl (null in source mode), colours,
   *         near (a box to open beside), at ({ x, y }: open exactly here) }
   */
  constructor(plugin, opts) {
    this.plugin = plugin;
    this.doc = opts.doc || activeDocument;
    this.x = opts.x || 0;
    this.y = opts.y || 0;
    this.near = opts.near || null;
    this.at = opts.at || null;
    this.ref = opts.ref;
    this.targets = opts.targets;
    this.tableEl = opts.tableEl || null;
    this.scopeEl = this.tableEl ? this.tableEl.closest('.view-content') || this.doc.body : null;
    this.colours = opts.colours !== false; // false in Reading view: widths only
    this.segButtons = {};
    this.alignButtons = {};
    this.bgRow = null;
    this.fgRow = null;
    this.blocks = {};
    this.editing = false;
    this.editBtn = null;
    this.scope = 'cells';
    this.table = null;
    this.busy = Promise.resolve();
    this.pinned = !!plugin.settings.pinPanel; // stay open and follow the selected cells
    this.pinBtn = null;
    this.idle = false; // pinned, but no table cell is selected right now
    this.followTimer = 0;
    this.onDocPointer = this.onDocPointer.bind(this);
    this.onKey = this.onKey.bind(this);
    this.onDocUp = this.onDocUp.bind(this);
    this.onKeyUp = this.onKeyUp.bind(this);
  }

  async open() {
    this.table = await this.loadTable();
    if (!this.table) {
      new Notice('Table Styler: could not find this table in the note.');
      return;
    }
    if (this.plugin.popover) this.plugin.popover.close();
    this.plugin.popover = this;

    const el = (this.el = this.doc.body.createDiv({ cls: 'tcs-popover' }));
    el.addEventListener('pointerdown', (e) => e.stopPropagation());
    el.addEventListener('contextmenu', (e) => e.stopPropagation());
    // A click on a button must not take the focus, and with it the selected cells, out of
    // the editor. The inputs (width, colour picker) still take it.
    el.addEventListener('mousedown', (e) => {
      const t = e.target;
      if (!t || typeof t.closest !== 'function' || !t.closest('input, textarea, select')) e.preventDefault();
    });

    const head = el.createDiv({ cls: 'tcs-head' });
    head.addEventListener('pointerdown', (e) => this.startMove(e)); // the title bar moves the panel
    const title = head.createDiv({ cls: 'tcs-title' });
    title.createSpan({ text: this.colours ? 'Cell style' : 'Column width' });
    this.countEl = title.createSpan({ cls: 'tcs-count' });
    const buttons = head.createDiv({ cls: 'tcs-head-buttons' });
    this.pinBtn = buttons.createDiv({ cls: 'tcs-pin clickable-icon' });
    setIcon(this.pinBtn, 'pin');
    this.pinBtn.addEventListener('click', () => this.togglePin());
    this.showPin();
    if (this.colours) {
      const edit = (this.editBtn = buttons.createDiv({
        cls: 'tcs-edit clickable-icon',
        attr: { 'aria-label': 'Edit colour lists' },
      }));
      setIcon(edit, 'pencil');
      edit.addEventListener('click', () => this.toggleEditing());
    }
    const close = buttons.createDiv({ cls: 'tcs-close clickable-icon', attr: { 'aria-label': 'Close' } });
    setIcon(close, 'x');
    close.addEventListener('click', () => this.close());

    if (this.colours) {
      el.createDiv({ cls: 'tcs-label', text: 'Apply to' });
      const seg = el.createDiv({ cls: 'tcs-seg' });
      for (const [key, label] of [
        ['cells', 'Cell'],
        ['row', 'Row'],
        ['column', 'Column'],
      ]) {
        const b = seg.createEl('button', { text: label });
        b.addEventListener('click', () => {
          this.scope = key;
          this.refresh();
        });
        this.segButtons[key] = b;
      }

      el.createDiv({ cls: 'tcs-label', text: 'Background' });
      this.bgRow = el.createDiv({ cls: 'tcs-colour-block' });
      el.createDiv({ cls: 'tcs-label', text: 'Text colour' });
      this.fgRow = el.createDiv({ cls: 'tcs-colour-block' });

      const hint = el.createDiv({ cls: 'tcs-edit-hint' });
      hint.createDiv({ text: 'Click × to remove a colour, + to add a recent or custom one.' });
      const links = hint.createDiv({ cls: 'tcs-edit-links' });
      const reset = links.createSpan({ cls: 'tcs-link', text: 'Reset to default colours' });
      const clearRecent = links.createSpan({ cls: 'tcs-link', text: 'Clear recent' });
      reset.addEventListener('click', async () => {
        await this.plugin.resetPalettes();
        this.buildSwatches();
        this.refresh();
      });
      clearRecent.addEventListener('click', async () => {
        await this.plugin.clearRecent();
        this.buildSwatches();
        this.refresh();
      });

      this.buildSwatches();

      el.createDiv({ cls: 'tcs-label', text: 'Alignment' });
      const arow = el.createDiv({ cls: 'tcs-seg tcs-align-row' });
      for (const [value, label, icon] of [
        ['left', 'Align left', 'align-left'],
        ['center', 'Align centre', 'align-center'],
        ['right', 'Align right', 'align-right'],
        ['', 'Default alignment', null],
      ]) {
        const b = arow.createEl('button', { attr: { 'aria-label': label } });
        if (icon) setIcon(b, icon);
        else b.setText('Auto');
        b.addEventListener('click', () => this.queue(() => this.applyAlign(value || null)));
        this.alignButtons[value] = b;
      }
    }

    el.createDiv({ cls: 'tcs-label', text: this.colours ? 'Column width' : 'This column' });
    const wrow = el.createDiv({ cls: 'tcs-width-row' });
    this.widthInput = wrow.createEl('input', {
      type: 'number',
      attr: { min: '20', max: '2000', step: '10', placeholder: 'auto' },
    });
    wrow.createSpan({ cls: 'tcs-unit', text: 'px' });
    const setW = wrow.createEl('button', { text: 'Fix' });
    const autoW = wrow.createEl('button', { text: 'Auto' });
    setW.addEventListener('click', () => this.applyWidthFromInput());
    autoW.addEventListener('click', () => this.queue(() => this.applyWidth(null)));
    this.widthInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.applyWidthFromInput();
      }
    });

    const actions = el.createDiv({ cls: 'tcs-actions' });
    if (this.tableEl) {
      const lock = actions.createEl('button', { text: 'Fix all columns as shown' });
      lock.setAttribute('aria-label', 'Write the current width of every column into the table');
      lock.addEventListener('click', () => this.queue(() => this.lockAllWidths()));
    }
    const resetAll = actions.createEl('button', { text: 'All widths auto' });
    resetAll.addEventListener('click', () => this.queue(() => this.resetAllWidths()));
    if (this.colours) {
      const clear = actions.createEl('button', { text: 'Clear colours', cls: 'mod-warning' });
      clear.addEventListener('click', () =>
        this.queue(() =>
          this.applyStyle((st) => {
            delete st.bg;
            delete st.color;
          })
        )
      );
    }

    this.position();
    this.refresh();
    this.doc.addEventListener('pointerdown', this.onDocPointer, true);
    this.doc.addEventListener('keydown', this.onKey, true);
    this.doc.addEventListener('pointerup', this.onDocUp, true);
    this.doc.addEventListener('keyup', this.onKeyUp, true);
  }

  /* ---------- pin: stay open and follow the selected cells ---------- */

  showPin() {
    if (!this.pinBtn) return;
    this.pinBtn.toggleClass('is-active', this.pinned);
    this.pinBtn.setAttribute(
      'aria-label',
      this.pinned ? 'Pinned: stays open and follows the cells you select. Click to unpin' : 'Pin: keep open while you select other cells'
    );
  }

  togglePin() {
    this.pinned = !this.pinned;
    this.plugin.settings.pinPanel = this.pinned;
    this.plugin.saveSettings();
    this.showPin();
    if (!this.pinned && this.idle) this.close(); // nothing to act on and no longer following
  }

  onDocUp(e) {
    if (this.pinned && this.el && !this.el.contains(e.target)) this.followSoon(e.target);
  }

  onKeyUp(e) {
    if (!this.pinned || !this.el || this.el.contains(e.target)) return;
    const t = e.target;
    if (t && typeof t.closest === 'function' && t.closest('.markdown-source-view')) this.followSoon(null);
  }

  /** Read the selection again once Obsidian has dealt with the click or key. */
  followSoon(hint) {
    const win = this.doc.defaultView || window;
    win.clearTimeout(this.followTimer);
    this.followTimer = win.setTimeout(() => {
      if (!this.el || !this.pinned) return;
      const target = this.plugin.panelTarget(hint);
      this.queue(() => this.retarget(target));
    }, FOLLOW_MS);
  }

  /** Point the open panel at other cells. null: no table cell is selected right now. */
  async retarget(target) {
    if (!this.el) return;
    if (!target) {
      this.setIdle(true);
      return;
    }
    if (target.doc !== this.doc || target.colours !== this.colours || !!target.tableEl !== !!this.tableEl) {
      // Another kind of table (Reading view, Source mode, another window): the panel has
      // other controls there, so build it again where it stands.
      const box = this.el.getBoundingClientRect();
      const place = target.doc === this.doc ? { at: { x: box.left, y: box.top } } : this.plugin.placeFor(target);
      this.close();
      await new StylePopover(this.plugin, Object.assign({}, target, place)).open();
      return;
    }
    this.ref = target.ref;
    this.targets = target.targets;
    this.tableEl = target.tableEl || null;
    this.scopeEl = this.tableEl ? this.tableEl.closest('.view-content') || this.doc.body : null;
    const table = await this.loadTable();
    if (!this.el) return;
    if (!table) {
      this.setIdle(true);
      return;
    }
    this.table = table;
    this.setIdle(false);
  }

  setIdle(idle) {
    this.idle = !!idle;
    if (!this.el) return;
    this.el.toggleClass('is-idle', this.idle);
    this.refresh();
  }

  /* ---------- moving the panel by its title bar ---------- */

  startMove(e) {
    const t = e.target;
    if (e.button !== 0 || !this.el || (t && typeof t.closest === 'function' && t.closest('.clickable-icon'))) return;
    const head = e.currentTarget;
    const box = this.el.getBoundingClientRect();
    const dx = e.clientX - box.left;
    const dy = e.clientY - box.top;
    const move = (ev) => {
      if (this.el) this.moveTo(ev.clientX - dx, ev.clientY - dy);
    };
    const stop = () => {
      head.removeEventListener('pointermove', move);
      head.removeEventListener('pointerup', stop);
      head.removeEventListener('pointercancel', stop);
      if (this.el) this.el.removeClass('is-moving');
    };
    try {
      head.setPointerCapture(e.pointerId);
    } catch (err) {
      /* without capture the panel still follows while the pointer stays on the title bar */
    }
    head.addEventListener('pointermove', move);
    head.addEventListener('pointerup', stop);
    head.addEventListener('pointercancel', stop);
    this.el.addClass('is-moving');
  }

  moveTo(x, y) {
    const win = this.doc.defaultView || window;
    const p = clampBox(x, y, this.el.offsetWidth, this.el.offsetHeight, win.innerWidth, win.innerHeight, 8);
    this.el.setCssStyles({ left: p.x + 'px', top: p.y + 'px' });
  }

  /* ---------- colour rows: Common (editable) + Recent (last 5 used) ---------- */

  toggleEditing() {
    this.editing = !this.editing;
    this.el.toggleClass('is-editing', this.editing);
    setIcon(this.editBtn, this.editing ? 'check' : 'pencil');
    this.editBtn.setAttribute('aria-label', this.editing ? 'Done editing colours' : 'Edit colour lists');
    this.buildSwatches();
    this.refresh();
  }

  buildSwatches() {
    this.blocks = {};
    for (const [kind, block] of [
      ['bg', this.bgRow],
      ['color', this.fgRow],
    ]) {
      block.empty();
      const main = block.createDiv({ cls: 'tcs-swatches' });
      const recent = block.createDiv({ cls: 'tcs-recent-holder' });
      this.blocks[kind] = { main, recent };
      this.makeCustom(main, kind);
      this.fillMain(kind);
      this.renderRecent(kind);
    }
  }

  /** "None" + the common colours, placed before the custom picker (which is kept alive). */
  fillMain(kind) {
    const { main } = this.blocks[kind];
    const picker = main.querySelector('.tcs-swatch-custom');
    for (const child of Array.from(main.children)) if (child !== picker) child.remove();
    const add = (value, label, badge) => main.insertBefore(this.makeSwatch(main, kind, value, label, badge), picker);
    if (!this.editing) add('', kind === 'bg' ? 'No fill' : 'Automatic', null);
    for (const v of this.plugin.palette(kind)) add(v, colourLabel(v), this.editing ? 'remove' : null);
  }

  renderRecent(kind) {
    const { recent } = this.blocks[kind];
    recent.empty();
    const common = this.plugin.palette(kind);
    let list = this.plugin.recent(kind);
    if (this.editing) list = list.filter((v) => !common.includes(v));
    if (!list.length) return;
    // Same 6-column grid as the row above: the label takes the first column.
    const row = recent.createDiv({ cls: 'tcs-swatches tcs-recent' });
    row.createSpan({ cls: 'tcs-recent-label', text: 'Recent' });
    for (const v of list) this.makeSwatch(row, kind, v, colourLabel(v), this.editing ? 'add' : null);
  }

  makeSwatch(row, kind, value, label, badge) {
    const s = row.createDiv({ cls: 'tcs-swatch', attr: { 'aria-label': label } });
    s.dataset.value = value;
    const brightness = value ? brightnessOf(value, (v) => this.plugin.resolveColour(v)) : null;
    if (!value) {
      s.addClass('tcs-swatch-none');
    } else if (kind === 'bg') {
      const fill = bgValue(value, this.plugin.settings.strength);
      // A very light fill keeps the default rim (styles.css) so it stays visible.
      const rim = brightness !== null && brightness > 230 ? null : fgValue(value);
      if (fill) s.setCssProps({ '--tcs-swatch-bg': fill });
      if (rim) s.setCssProps({ '--tcs-swatch-rim': rim });
    } else {
      s.addClass('tcs-swatch-text');
      s.setText('A');
      const ink = fgValue(value);
      if (ink) s.setCssProps({ '--tcs-swatch-ink': ink });
      // White or very light text is shown on a dark chip so it can be seen.
      if (brightness !== null && brightness > 200) s.addClass('tcs-swatch-on-dark');
    }
    if (badge) {
      s.addClass('is-' + badge);
      s.createSpan({ cls: 'tcs-badge', text: badge === 'remove' ? '×' : '+' });
      s.setAttribute('aria-label', (badge === 'remove' ? 'Remove ' : 'Add ') + label);
    }
    s.addEventListener('click', async () => {
      if (badge) {
        await this.plugin.editPalette(kind, badge, value);
        this.fillMain(kind);
        this.renderRecent(kind);
        this.refresh();
        return;
      }
      this.pick(kind, value);
    });
    return s;
  }

  pick(kind, value, replaces) {
    if (this.idle) return;
    if (value) {
      this.plugin.rememberUse(kind, value, replaces);
      this.renderRecent(kind);
    }
    this.queue(() =>
      this.applyStyle((st) => {
        if (value) st[kind] = value;
        else delete st[kind];
      })
    );
  }

  /**
   * The rainbow swatch opens the system colour picker. While a picker session is open,
   * later values replace the earlier one (no trail of in-between colours in Recent).
   * In edit mode it adds the colour to the common list instead of applying it.
   */
  makeCustom(row, kind) {
    const editing = !!this.editing;
    const wrap = row.createEl('label', {
      cls: 'tcs-swatch tcs-swatch-custom',
      attr: { 'aria-label': editing ? 'Add a custom colour' : 'Custom colour' },
    });
    if (editing) {
      wrap.addClass('is-add');
      wrap.createSpan({ cls: 'tcs-badge', text: '+' });
    }
    const input = wrap.createEl('input', { type: 'color' });
    const current = this.commonValue(kind);
    input.value = current && /^#[0-9a-f]{6}$/i.test(current) ? current : '#ffd966';
    let timer = 0;
    let session = null;
    input.addEventListener('click', () => {
      session = null;
    });
    const commit = async () => {
      const v = input.value.toLowerCase();
      if (v === session) return;
      const previous = session;
      session = v;
      if (editing) {
        await this.plugin.editPalette(kind, 'add', v, previous);
        this.fillMain(kind);
        this.renderRecent(kind);
        this.refresh();
      } else {
        this.pick(kind, v, previous);
      }
    };
    input.addEventListener('input', () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(commit, 600);
    });
    input.addEventListener('change', () => {
      window.clearTimeout(timer);
      commit();
    });
  }

  position() {
    const el = this.el;
    const win = this.doc.defaultView || window;
    const pad = 8;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let spot = this.at;
    if (!spot && this.near) spot = placeBeside(this.near, w, h, win.innerWidth, win.innerHeight, pad, 12);
    if (!spot) {
      // At the click or the cursor: just below it, or above when there is no room below.
      let y = this.y + 6;
      if (y + h + pad > win.innerHeight) y = this.y - h - 6;
      spot = { x: this.x, y };
    }
    this.moveTo(spot.x, spot.y);
  }

  onDocPointer(e) {
    if (this.el && !this.pinned && !this.el.contains(e.target)) this.close();
  }

  onKey(e) {
    if (e.key !== 'Escape') return;
    // Pinned: Esc belongs to the editor, unless the focus is in the panel itself.
    if (this.pinned && !(this.el && this.el.contains(e.target))) return;
    e.preventDefault();
    e.stopPropagation();
    this.close();
  }

  close() {
    this.doc.removeEventListener('pointerdown', this.onDocPointer, true);
    this.doc.removeEventListener('keydown', this.onKey, true);
    this.doc.removeEventListener('pointerup', this.onDocUp, true);
    this.doc.removeEventListener('keyup', this.onKeyUp, true);
    (this.doc.defaultView || window).clearTimeout(this.followTimer);
    if (this.el) this.el.remove();
    this.el = null;
    if (this.plugin.popover === this) this.plugin.popover = null;
  }

  /** Run edits one after another so fast clicks never overlap. */
  queue(fn) {
    this.busy = this.busy.then(fn).catch((e) => {
      console.error(LOG, e);
      new Notice('Table Styler: ' + (e && e.message ? e.message : 'edit failed'));
    });
    return this.busy;
  }

  async loadTable() {
    const src = await this.ref.load();
    return parseTableAt(src, this.ref.startLine);
  }

  /** Cells the current "Apply to" choice covers. */
  expanded(table) {
    const out = [];
    const seen = new Set();
    const add = (r, c) => {
      const k = r + ':' + c;
      if (seen.has(k) || !table.rows[r] || !table.rows[r].cells[c]) return;
      seen.add(k);
      out.push({ r, c });
    };
    if (this.scope === 'row') {
      for (const r of new Set(this.targets.map((t) => t.r))) {
        for (let c = 0; c < table.rows[r].cells.length; c++) add(r, c);
      }
    } else if (this.scope === 'column') {
      for (const c of new Set(this.targets.map((t) => t.c))) {
        for (let r = 0; r < table.rows.length; r++) add(r, c);
      }
    } else {
      for (const t of this.targets) add(t.r, t.c);
    }
    return out;
  }

  columns() {
    return Array.from(new Set(this.targets.map((t) => t.c)));
  }

  async edit(collect) {
    if (this.idle) return;
    const table = await this.loadTable();
    if (!table) throw new Error('could not find this table any more');
    const changes = collect(table).filter(Boolean);
    if (changes.length) await this.ref.apply(changes);
    this.table = (await this.loadTable()) || table;
    this.refresh();
  }

  applyStyle(mutate) {
    return this.edit((table) => this.expanded(table).map((t) => cellEdit(table, t.r, t.c, mutate)));
  }

  applyAlign(align) {
    return this.edit((table) => alignChanges(table, this.expanded(table), align));
  }

  /** Alignment shared by the covered cells ('' = default), or null when they differ. */
  commonAlign() {
    const table = this.table;
    if (!table) return null;
    let value;
    for (const t of this.expanded(table)) {
      const own = (table.rows[t.r].styles[t.c] || {}).align;
      const v = (own && alignValue(own)) || table.aligns[t.c] || '';
      if (value === undefined) value = v;
      else if (value !== v) return null;
    }
    return value === undefined ? null : value;
  }

  applyWidth(width) {
    return this.edit((table) =>
      this.columns().map((c) =>
        cellEdit(table, 0, c, (st) => {
          if (width) st.width = width;
          else delete st.width;
        })
      )
    );
  }

  applyWidthFromInput() {
    const raw = this.widthInput.value.trim();
    if (!raw) return this.queue(() => this.applyWidth(null));
    const w = widthValue(raw);
    if (!w) {
      new Notice('Table Styler: width must be a number, e.g. 160');
      return;
    }
    return this.queue(() => this.applyWidth(w));
  }

  lockAllWidths() {
    const tableEl = this.plugin.findRendered(this.tableEl, this.ref.startLine, this.scopeEl);
    const head = tableEl && tableEl.rows[0];
    if (!head) {
      new Notice('Table Styler: the table is not visible right now.');
      return;
    }
    const widths = Array.from(head.cells).map((cell) => Math.round(cell.getBoundingClientRect().width));
    return this.edit((table) =>
      widths.map((w, c) => (w > 0 ? cellEdit(table, 0, c, (st) => (st.width = w + 'px')) : null))
    );
  }

  resetAllWidths() {
    return this.edit((table) => table.rows[0].cells.map((_, c) => cellEdit(table, 0, c, (st) => delete st.width)));
  }

  /** Shared value of a key across the covered cells, or null when they differ. */
  commonValue(kind) {
    const table = this.table;
    if (!table) return null;
    const cells = this.expanded(table);
    let value;
    for (const t of cells) {
      const v = (table.rows[t.r].styles[t.c] || {})[kind] || '';
      if (value === undefined) value = v;
      else if (value !== v) return null;
    }
    return value === undefined ? null : value;
  }

  refresh() {
    if (!this.el || !this.table) return;
    const cells = this.expanded(this.table);
    this.countEl.setText(this.idle ? 'no cell selected' : !this.colours || cells.length === 1 ? '' : cells.length + ' cells');
    if (this.segButtons.cells) this.segButtons.cells.setText(this.targets.length > 1 ? 'Selection' : 'Cell');
    for (const key of Object.keys(this.segButtons)) this.segButtons[key].toggleClass('is-active', key === this.scope);
    const mark = (row, kind) => {
      if (!row) return;
      const v = this.commonValue(kind);
      row.querySelectorAll('.tcs-swatch').forEach((s) => {
        s.toggleClass('is-active', v !== null && s.dataset.value !== undefined && s.dataset.value === v);
      });
    };
    mark(this.bgRow, 'bg');
    mark(this.fgRow, 'color');
    const align = this.commonAlign();
    for (const key of Object.keys(this.alignButtons)) this.alignButtons[key].toggleClass('is-active', key === align);
    const cols = this.columns();
    const widths = new Set(cols.map((c) => (this.table.rows[0].styles[c] || {}).width || ''));
    const doc = this.doc;
    if (doc.activeElement !== this.widthInput) {
      const only = widths.size === 1 ? Array.from(widths)[0] : '';
      const m = /^(\d+(?:\.\d+)?)px$/.exec(only);
      this.widthInput.value = m ? m[1] : '';
    }
  }
}

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

// With "none" first and the custom picker last, each list fills two rows of six.
const OLD_DEFAULT_COMMON = PALETTE.map((p) => p[0]);
const DEFAULT_COMMON_BG = OLD_DEFAULT_COMMON.concat(['black']);
const DEFAULT_COMMON_TEXT = OLD_DEFAULT_COMMON.concat(['white']);
const PALETTE_VERSION = 2;
const RECENT_MAX = 5;

const DEFAULT_SETTINGS = {
  strength: 0.22,
  autoText: true,
  commonBg: null, // filled with the defaults on first load
  commonText: null,
  recentBg: [],
  recentText: [],
  sheetKeys: true, // spreadsheet shortcuts inside Live Preview tables
  sheetKeysHint: false, // true once the one-time explanation has been shown
  pinPanel: false, // the Cell style panel stays open and follows the selected cells
};

// "While typing": a space pressed with Shift still held after a capital letter, or within a
// fast run of keys, is a space and not "select row".
const TYPING_RUN_MS = 350;
const TYPING_SHIFT_MS = 1500;

function isColourValue(v) {
  return typeof v === 'string' && (NAMED.has(v) || isSafeColor(v));
}

/** Fill defaults, drop invalid entries, and migrate the 0.1 "recent" list. */
function normalizeSettings(s) {
  const clean = (list, fallback) => (Array.isArray(list) ? Array.from(new Set(list.filter(isColourValue))) : fallback.slice());
  if (Array.isArray(s.recent)) {
    if (!Array.isArray(s.recentBg)) s.recentBg = s.recent.slice();
    if (!Array.isArray(s.recentText)) s.recentText = s.recent.slice();
  }
  delete s.recent;
  s.commonBg = clean(s.commonBg, DEFAULT_COMMON_BG);
  s.commonText = clean(s.commonText, DEFAULT_COMMON_TEXT);
  // Once: lists still equal to the 0.1 defaults gain black (background) and white (text).
  if (s.paletteVersion !== PALETTE_VERSION) {
    const isOld = (list) => list.length === OLD_DEFAULT_COMMON.length && list.every((v, i) => v === OLD_DEFAULT_COMMON[i]);
    if (isOld(s.commonBg)) s.commonBg = DEFAULT_COMMON_BG.slice();
    if (isOld(s.commonText)) s.commonText = DEFAULT_COMMON_TEXT.slice();
    s.paletteVersion = PALETTE_VERSION;
  }
  s.recentBg = clean(s.recentBg, []).slice(0, RECENT_MAX);
  s.recentText = clean(s.recentText, []).slice(0, RECENT_MAX);
  if (typeof s.autoText !== 'boolean') s.autoText = true;
  if (typeof s.strength !== 'number') s.strength = 0.22;
  if (typeof s.sheetKeys !== 'boolean') s.sheetKeys = true;
  s.sheetKeysHint = s.sheetKeysHint === true;
  s.pinPanel = s.pinPanel === true;
  return s;
}

function isMac() {
  return !!(Platform && Platform.isMacOS);
}

class TableStylerSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl)
      .setName('Background strength')
      .setDesc('How strong the palette backgrounds are. Custom colours are used exactly as picked.')
      .addSlider((s) =>
        s
          .setLimits(10, 60, 2)
          .setValue(Math.round(this.plugin.settings.strength * 100))
          .setDynamicTooltip()
          .onChange(async (v) => {
            this.plugin.settings.strength = v / 100;
            await this.plugin.saveSettings();
            this.plugin.refreshAll();
          })
      );

    new Setting(containerEl)
      .setName('Automatic text colour')
      .setDesc(
        'On custom background colours, use white text on dark fills and dark text on light fills, ' +
          'unless the cell has its own text colour.'
      )
      .addToggle((t) =>
        t.setValue(this.plugin.settings.autoText).onChange(async (v) => {
          this.plugin.settings.autoText = v;
          await this.plugin.saveSettings();
          this.plugin.refreshAll();
        })
      );

    const mod = isMac() ? '⌘' : 'Ctrl+';
    new Setting(containerEl)
      .setName('Spreadsheet shortcuts in tables')
      .setDesc(
        'While the cursor is in a table in Live Preview: Shift+Space selects the row; pressed again it moves on to ' +
          'the column, and then to the whole table. Ctrl+Space selects the column directly' +
          (isMac() ? ' (on a Mac with several input sources, macOS keeps that key for itself)' : '') + '. ' +
          mod + 'A selects the whole table (the first press selects the text of the cell). ' +
          mod + 'L, ' + mod + 'E and ' + mod + 'R align the selected cells left, centre and right. ' +
          'While this is on, ' + mod + 'E does not switch to Reading view when the cursor is in a table. ' +
          'These keys are built in, so Settings → Hotkeys does not list them. ' +
          'Every action is also a command there, and you can give it a key of your own as well.'
      )
      .addToggle((t) =>
        t.setValue(this.plugin.settings.sheetKeys).onChange(async (v) => {
          this.plugin.settings.sheetKeys = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName('Colour lists')
      .setDesc(
        'Edit the common colours with the pencil button in the Cell style panel. ' +
          'Reset restores the default colours and clears the recent ones.'
      )
      .addButton((b) =>
        b.setButtonText('Reset').onClick(async () => {
          await this.plugin.resetPalettes();
          await this.plugin.clearRecent();
          new Notice('Table Styler: colour lists reset.');
        })
      );

    const help = containerEl.createDiv({ cls: 'tcs-help' });
    help.createEl('p', {
      text:
        'In Live Preview or Source mode, right-click a table cell and choose "Cell style…" for colours, alignment ' +
        'and widths. Reading view shows them but only lets you change column widths. Drag the right edge ' +
        'of a column to fix its width; double-click the edge to make it automatic again.',
    });
    help.createEl('p', {
      text:
        'Drag the Cell style panel by its title bar to move it. Pin it (the pin button in its title bar) and it ' +
        'stays open and follows the cells you select. The command "Toggle cell style panel" opens and closes it ' +
        'from the keyboard once you give it a key in Settings → Hotkeys.',
    });
    help.createEl('p', { text: 'Styles are saved in the cell as a hidden comment, for example:' });
    help.createEl('pre', {
      text: '| Name %%{width:160px}%% | Score |\n| --- | --- |\n| Ann %%{bg:yellow; color:red}%% | 12 %%{align:right}%% |',
    });
  }
}

/* ------------------------------------------------------------------ */
/* Plugin                                                              */
/* ------------------------------------------------------------------ */

const EDGE_PX = 5;
const MIN_COL_PX = 36;

class TableStylerPlugin extends Plugin {
  async onload() {
    this.settings = normalizeSettings(Object.assign({}, DEFAULT_SETTINGS, await this.loadData()));
    this.colourCache = new Map();

    this.nextId = 1;
    this.entries = new WeakMap(); // tableEl -> { table, kind, host, ctx }
    this.wired = new WeakSet();
    this.drag = null;
    this.popover = null;
    this.refreshTimers = [];

    this.addSettingTab(new TableStylerSettingTab(this.app, this));

    // Reading view (and embeds that come with section info).
    this.registerMarkdownPostProcessor((el, ctx) => this.processReading(el, ctx));
    // Reading view reuses sections whose visible text is unchanged, so re-sync on
    // mode switches and file changes (e.g. colours changed in Live Preview).
    this.registerEvent(this.app.workspace.on('layout-change', () => this.scheduleReadingRefresh()));
    this.registerEvent(this.app.workspace.on('file-open', () => this.scheduleReadingRefresh()));
    this.registerEvent(this.app.vault.on('modify', () => this.scheduleReadingRefresh()));

    // Live preview: Obsidian draws tables as a CodeMirror widget.
    if (cmView) this.registerEditorExtension(this.liveExtension());
    else console.warn(LOG, '@codemirror/view not available; live preview styling is off');

    this.installMenuPatch();
    this.registerEvent(this.app.workspace.on('editor-menu', (menu, editor, info) => this.onEditorMenu(menu, editor, info)));
    this.registerDomEvent(activeDocument, 'contextmenu', (e) => this.onContextMenuFallback(e));
    this.registerEvent(
      this.app.workspace.on('window-open', (_ws, win) => {
        this.registerDomEvent(win.doc, 'contextmenu', (e) => this.onContextMenuFallback(e));
      })
    );

    // Opens the panel beside the table, or closes it when it is open. (The id is the one the
    // command had as "Style table cell(s) at cursor", so hotkeys set for it keep working.)
    this.addCommand({
      id: 'style-cells',
      name: 'Toggle cell style panel',
      icon: 'palette',
      checkCallback: (checking) => {
        if (this.popover && this.popover.el) {
          if (!checking) this.popover.close();
          return true;
        }
        const target = this.panelTarget(null);
        if (!target) return false;
        if (!checking) this.showPanel(target, this.placeFor(target));
        return true;
      },
    });

    // A pinned panel follows the selection; switching note or view changes it without a click.
    const refollow = () => {
      if (this.popover && this.popover.pinned) this.popover.followSoon(null);
    };
    this.registerEvent(this.app.workspace.on('active-leaf-change', refollow));
    this.registerEvent(this.app.workspace.on('layout-change', refollow));

    this.addCommand({
      id: 'clear-table',
      name: 'Clear all styles in table at cursor',
      icon: 'eraser',
      editorCheckCallback: (checking, editor) => {
        const found = this.tableAtCursor(editor);
        if (!found) return false;
        if (!checking) {
          const { table } = found;
          const changes = [];
          table.rows.forEach((row, r) =>
            row.cells.forEach((_, c) =>
              changes.push(
                cellEdit(table, r, c, (st) => {
                  delete st.bg;
                  delete st.color;
                  delete st.width;
                  delete st.align;
                })
              )
            )
          );
          const real = changes.filter(Boolean);
          if (real.length) editorRef(editor, table.start).apply(real);
          new Notice(real.length ? 'Table Styler: cleared ' + real.length + ' cell(s).' : 'Table Styler: nothing to clear.');
        }
        return true;
      },
    });

    // Alignment: the selected cells, or the cell with the cursor (Live Preview and Source mode).
    for (const [id, name, icon, align] of [
      ['align-left', 'Align cells left', 'align-left', 'left'],
      ['align-center', 'Align cells centre', 'align-center', 'center'],
      ['align-right', 'Align cells right', 'align-right', 'right'],
      ['align-default', 'Reset cell alignment', 'undo-2', null],
    ]) {
      this.addCommand({
        id,
        name,
        icon,
        editorCheckCallback: (checking, editor) => {
          const where = this.alignTargets(editor);
          if (!where) return false;
          if (!checking) this.runAlign(where, align);
          return true;
        },
      });
    }

    // Selection: Live Preview only, where Obsidian's table editor can select cells.
    for (const [id, name, what] of [
      ['select-row', 'Select row', 'row'],
      ['select-column', 'Select column', 'column'],
      ['select-table', 'Select table', 'table'],
    ]) {
      this.addCommand({
        id,
        name,
        icon: 'table',
        editorCheckCallback: (checking, editor) => {
          const live = this.liveCell(editor);
          if (!live || !this.canSelect(live)) return false;
          if (!checking) this.selectCells(live, what);
          return true;
        },
      });
    }

    this.typed = null; // { at, shift }: the last character key, to tell typing from a shortcut
    this.installSheetKeys();
  }

  onunload() {
    if (this.popover) this.popover.close();
    for (const t of this.refreshTimers) window.clearTimeout(t);
    for (const d of this.openDocuments()) {
      d.querySelectorAll(STYLED_CELLS).forEach((cell) => clearCellLook(cell));
      d.querySelectorAll('.tcs-col-edge').forEach((t) => t.removeClass('tcs-col-edge'));
      d.querySelectorAll('table[data-tcs-id]').forEach((t) => t.removeAttribute('data-tcs-id'));
    }
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  /* ---------- colour lists ---------- */

  palette(kind) {
    return kind === 'bg' ? this.settings.commonBg : this.settings.commonText;
  }

  recent(kind) {
    return kind === 'bg' ? this.settings.recentBg : this.settings.recentText;
  }

  /** op: 'add' | 'remove'. With `replaces`, an add swaps that colour out in place. */
  async editPalette(kind, op, value, replaces) {
    const key = kind === 'bg' ? 'commonBg' : 'commonText';
    let list = this.settings[key].slice();
    if (op === 'remove') {
      list = list.filter((v) => v !== value);
    } else if (isColourValue(value)) {
      if (replaces && list.includes(replaces)) list = list.map((v) => (v === replaces ? value : v));
      else list.push(value);
    }
    this.settings[key] = Array.from(new Set(list));
    await this.saveSettings();
  }

  /** Most recent first, at most RECENT_MAX. `replaces` drops an in-between picker value. */
  rememberUse(kind, value, replaces) {
    if (!isColourValue(value)) return;
    const key = kind === 'bg' ? 'recentBg' : 'recentText';
    const list = this.settings[key].filter((v) => v !== value && v !== replaces);
    list.unshift(value);
    this.settings[key] = list.slice(0, RECENT_MAX);
    this.saveSettings();
  }

  async resetPalettes() {
    this.settings.commonBg = DEFAULT_COMMON_BG.slice();
    this.settings.commonText = DEFAULT_COMMON_TEXT.slice();
    await this.saveSettings();
  }

  async clearRecent() {
    this.settings.recentBg = [];
    this.settings.recentText = [];
    await this.saveSettings();
  }

  /** rgb of any CSS colour (keywords, hsl) via the browser, cached. */
  resolveColour(v) {
    if (this.colourCache.has(v)) return this.colourCache.get(v);
    let rgb = null;
    try {
      const probe = activeDocument.body.createSpan();
      probe.setCssStyles({ color: v });
      rgb = probe.style.color ? colorToRgb(getComputedStyle(probe).color) : null;
      probe.remove();
    } catch (e) {
      rgb = null;
    }
    this.colourCache.set(v, rgb);
    return rgb;
  }

  lookOpts() {
    return {
      strength: this.settings.strength,
      autoText: this.settings.autoText,
      resolve: (v) => this.resolveColour(v),
    };
  }

  /* ---------- rendering ---------- */

  /** Remember a rendered table's source and bring its cells in line with it. */
  applyTable(tableEl, table, kind, host, ctx) {
    if (!tableEl.dataset.tcsId) tableEl.dataset.tcsId = String(this.nextId++);
    let entry = this.entries.get(tableEl);
    if (!entry) {
      entry = { table, kind, host, ctx: null };
      this.entries.set(tableEl, entry);
    }
    entry.table = table;
    entry.kind = kind;
    entry.host = host;
    entry.ctx = ctx || null;
    this.paint(tableEl, entry);
    this.wireTable(tableEl);
  }

  /** Map source cells onto DOM cells by position: row r of the source is tableEl.rows[r]. */
  paint(tableEl, entry) {
    const drag = this.drag && this.drag.table === tableEl ? this.drag : null;
    const look = computeLook(entry.table, this.lookOpts(), drag);
    const rows = tableEl.rows;
    for (let r = 0; r < rows.length; r++) {
      const cells = rows[r].cells;
      const lookRow = look.cells[r] || [];
      for (let c = 0; c < cells.length; c++) {
        const cl = lookRow[c] || {};
        setCellLook(cells[c], { bg: cl.bg, fg: cl.fg, w: look.widths[c], align: cl.align });
      }
    }
  }

  repaint(tableEl) {
    const entry = this.entries.get(tableEl);
    if (entry) this.paint(tableEl, entry);
  }

  refreshAll() {
    for (const d of this.openDocuments()) d.querySelectorAll('table[data-tcs-id]').forEach((t) => this.repaint(t));
  }

  processReading(el, ctx) {
    if (!el.querySelector('table') || el.closest('.cm-table-widget')) return;
    this.syncReading(el, ctx);
  }

  /**
   * Restyle the tables of one reading-view section from the note's current text.
   *
   * Reading view keeps a section's old DOM when its rendered HTML is unchanged, and our
   * %%{...}%% tokens never reach the HTML. So a style-only edit does not re-run the
   * post-processor; we have to re-read the section ourselves (on our own edits, mode
   * switches and file changes). getSectionInfo() always reports the section's current lines.
   */
  syncReading(host, ctx, text) {
    const tables = host.querySelectorAll('table');
    if (!tables.length) return;
    const info = ctx.getSectionInfo(host);
    if (!info) return;
    const lines = (typeof text === 'string' ? text : info.text).split('\n');
    const src = { count: lines.length, get: (i) => lines[i] };
    const found = findTablesInRange(src, info.lineStart, info.lineEnd);
    tables.forEach((tableEl, k) => {
      if (found[k]) this.applyTable(tableEl, found[k], 'reading', host, ctx);
    });
  }

  /** Re-sync every reading-view table on screen (twice: Obsidian re-parses asynchronously). */
  scheduleReadingRefresh() {
    for (const t of this.refreshTimers) window.clearTimeout(t);
    this.refreshTimers = [60, 500].map((ms) => window.setTimeout(() => this.refreshReading(), ms));
  }

  refreshReading() {
    const hosts = new Map();
    for (const d of this.openDocuments()) {
      d.querySelectorAll('table[data-tcs-id]').forEach((t) => {
        const entry = this.entries.get(t);
        if (entry && entry.kind === 'reading' && entry.ctx && t.isConnected) hosts.set(entry.host, entry.ctx);
      });
    }
    for (const [host, ctx] of hosts) {
      try {
        this.syncReading(host, ctx);
      } catch (e) {
        console.error(LOG, e);
      }
    }
  }

  openDocuments() {
    const docs = new Set([activeDocument]);
    this.app.workspace.iterateAllLeaves((leaf) => {
      const d = leaf.view && leaf.view.containerEl && leaf.view.containerEl.ownerDocument;
      if (d) docs.add(d);
    });
    return docs;
  }

  liveExtension() {
    const plugin = this;
    const { ViewPlugin } = cmView;
    return ViewPlugin.fromClass(
      class {
        constructor(view) {
          this.view = view;
          this.frame = 0;
          this.win = view.dom.ownerDocument.defaultView || window;
          // New or rebuilt widgets (childList), and Obsidian wiping a cell's style
          // attribute when it starts editing that cell (attributes: style).
          this.observer = new MutationObserver((records) => {
            for (const rec of records) {
              if (rec.type === 'childList' || (rec.target.closest && rec.target.closest('.cm-table-widget'))) {
                this.schedule();
                return;
              }
            }
          });
          this.observer.observe(view.contentDOM, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['style'],
          });
          this.schedule();
        }
        update(u) {
          if (u.docChanged || u.viewportChanged || u.geometryChanged) this.schedule();
        }
        schedule() {
          if (this.frame) return;
          this.frame = this.win.requestAnimationFrame(() => {
            this.frame = 0;
            try {
              plugin.scanLive(this.view);
            } catch (e) {
              console.error(LOG, e);
            }
          });
        }
        destroy() {
          this.observer.disconnect();
          if (this.frame) this.win.cancelAnimationFrame(this.frame);
        }
      }
    );
  }

  scanLive(view) {
    const widgets = view.contentDOM.querySelectorAll('.cm-table-widget');
    if (!widgets.length) return;
    const doc = view.state.doc;
    const src = { count: doc.lines, get: (i) => doc.line(i + 1).text };
    widgets.forEach((widget) => {
      if (widget.closest('.cm-editor') !== view.dom) return;
      const tableEl = widget.querySelector('table');
      if (!tableEl) return;
      const start = this.widgetLine(view, widget);
      if (start < 0) return;
      const table = this.parseNear(src, start);
      if (table) this.applyTable(tableEl, table, 'live', null);
    });
  }

  widgetLine(view, widget) {
    try {
      return view.state.doc.lineAt(view.posAtDOM(widget)).number - 1;
    } catch (e) {
      return -1;
    }
  }

  parseNear(src, line) {
    for (let s = line; s <= line + 2 && s < src.count; s++) {
      const t = parseTableAt(src, s);
      if (t) return t;
    }
    return null;
  }

  /** The rendered <table> for the table at `startLine` (Obsidian may have rebuilt it). */
  findRendered(oldEl, startLine, scopeEl) {
    if (oldEl && oldEl.isConnected) return oldEl;
    if (!scopeEl || !scopeEl.isConnected) return null;
    for (const t of Array.from(scopeEl.querySelectorAll('table[data-tcs-id]'))) {
      const entry = this.entries.get(t);
      if (entry && entry.table && entry.table.start === startLine) return t;
    }
    return null;
  }

  /* ---------- resolving a rendered table back to its source ---------- */

  refForTable(tableEl) {
    const widget = tableEl.closest('.cm-table-widget');
    if (widget) {
      const view = this.viewForWidget(widget);
      if (!view) return null;
      const line = this.widgetLine(view, widget);
      if (line < 0) return null;
      const doc = view.state.doc;
      const t = this.parseNear({ count: doc.lines, get: (i) => doc.line(i + 1).text }, line);
      return t ? cmRef(view, t.start) : null;
    }
    const entry = this.entries.get(tableEl);
    if (!entry || entry.kind !== 'reading' || !entry.ctx) return null;
    const { host, ctx } = entry;
    this.syncReading(host, ctx); // the table may have moved since it was drawn
    if (!entry.table) return null;
    return fileRef(this.app, ctx.sourcePath, entry.table.start, (text) => this.syncReading(host, ctx, text));
  }

  viewForWidget(widget) {
    const editorEl = widget.closest('.cm-editor');
    if (!editorEl) return null;
    if (cmView && cmView.EditorView && cmView.EditorView.findFromDOM) {
      const v = cmView.EditorView.findFromDOM(editorEl);
      if (v) return v;
    }
    let found = null;
    this.app.workspace.iterateAllLeaves((leaf) => {
      const v = leaf.view;
      if (!found && v instanceof MarkdownView && v.editor && v.editor.cm && v.editor.cm.dom === editorEl) found = v.editor.cm;
    });
    return found;
  }

  /* ---------- context menu ---------- */

  styleableCell(target) {
    if (!target || typeof target.closest !== 'function') return null;
    const cell = target.closest('td, th');
    if (!cell) return null;
    const tableEl = cell.closest('table');
    if (!tableEl || !tableEl.dataset.tcsId) return null;
    return { cell, tableEl };
  }

  installMenuPatch() {
    const plugin = this;
    const proto = Menu.prototype;
    const original = proto.showAtMouseEvent;
    if (typeof original !== 'function') return;
    let active = true;
    const patched = function (evt) {
      if (active) {
        try {
          plugin.extendMenu(this, evt);
        } catch (e) {
          console.error(LOG, e);
        }
      }
      return original.apply(this, arguments);
    };
    proto.showAtMouseEvent = patched;
    this.register(() => {
      active = false;
      if (proto.showAtMouseEvent === patched) proto.showAtMouseEvent = original;
    });
  }

  extendMenu(menu, evt) {
    if (!evt || evt.type !== 'contextmenu' || menu.tcsAdded) return;
    const hit = this.styleableCell(evt.target);
    if (!hit) return;
    menu.tcsAdded = true;
    evt.tcsHandled = true;
    this.addMenuItem(menu, this.allowsColours(hit.tableEl), () => this.openFromDom(hit.tableEl, hit.cell, evt));
  }

  /** Colours are edited in Live Preview and Source mode; Reading view only adjusts widths. */
  allowsColours(tableEl) {
    return !tableEl || !!tableEl.closest('.cm-table-widget');
  }

  addMenuItem(menu, colours, onClick) {
    menu.addSeparator();
    menu.addItem((item) =>
      item
        .setTitle(colours ? 'Cell style…' : 'Column width…')
        .setIcon(colours ? 'palette' : 'move-horizontal')
        .onClick(onClick)
    );
  }

  /** Reading view may show no menu at all for a table cell; then show our own. */
  onContextMenuFallback(evt) {
    const hit = this.styleableCell(evt.target);
    if (!hit || hit.tableEl.closest('.cm-table-widget')) return;
    const win = evt.view || window;
    win.setTimeout(() => {
      if (evt.tcsHandled) return;
      const menu = new Menu();
      menu.tcsAdded = true;
      menu.addItem((item) =>
        item.setTitle('Column width…').setIcon('move-horizontal').onClick(() => this.openFromDom(hit.tableEl, hit.cell, evt))
      );
      menu.showAtPosition({ x: evt.clientX, y: evt.clientY }, hit.cell.ownerDocument);
    }, 0);
  }

  /** Source mode: Obsidian's editor menu, cursor inside a table. */
  onEditorMenu(menu, editor, info) {
    if (menu.tcsAdded || !(info instanceof MarkdownView)) return;
    const state = info.getState ? info.getState() : {};
    if (info.getMode() !== 'source' || !state.source) return; // live preview goes through the DOM
    const found = this.tableAtCursor(editor);
    if (!found) return;
    menu.tcsAdded = true;
    this.addMenuItem(menu, true, () => this.openFromEditor(editor, found));
  }

  /* ---------- opening the popover ---------- */

  openFromDom(tableEl, cell, evt) {
    const selected = Array.from(tableEl.querySelectorAll('th.is-selected, td.is-selected'));
    const cells = selected.length > 1 && selected.includes(cell) ? selected : [cell];
    const target = this.targetFromCells(tableEl, cells);
    if (!target) {
      new Notice('Table Styler: could not find this table in the note.');
      return;
    }
    this.showPanel(target, { x: evt.clientX, y: evt.clientY });
  }

  tableAtCursor(editor) {
    const src = { count: editor.lineCount(), get: (i) => editor.getLine(i) };
    const cur = editor.getCursor();
    const table = findTableAround(src, cur.line);
    return table ? { table, src } : null;
  }

  openFromEditor(editor, found) {
    const target = this.targetFromEditor(editor, found);
    this.showPanel(target, this.placeFor(target));
  }

  /** Open the panel for `target`, or point an open, pinned panel at it (it stays where it is). */
  showPanel(target, place) {
    const open = this.popover;
    if (open && open.el && open.pinned) {
      open.queue(() => open.retarget(target));
      return;
    }
    new StylePopover(this, Object.assign({}, target, place)).open();
  }

  /** A panel target for cells of a rendered table (Live Preview or Reading view), or null. */
  targetFromCells(tableEl, cells) {
    const ref = this.refForTable(tableEl);
    if (!ref) return null;
    const index = (list, item) => Array.prototype.indexOf.call(list, item);
    const targets = cells
      .filter((c) => c && c.parentElement && tableEl.contains(c))
      .map((c) => ({ r: index(tableEl.rows, c.parentElement), c: index(c.parentElement.cells, c) }))
      .filter((t) => t.r >= 0 && t.c >= 0);
    if (!targets.length) return null;
    return { doc: tableEl.ownerDocument, ref, targets, tableEl, colours: this.allowsColours(tableEl) };
  }

  /** A panel target for the cursor or selection of an editor, read from the source text. */
  targetFromEditor(editor, found) {
    const cmv = editor.cm;
    return {
      doc: (cmv && cmv.dom && cmv.dom.ownerDocument) || activeDocument,
      ref: editorRef(editor, found.table.start),
      targets: targetsBetween(found.table, editor.getCursor('from'), editor.getCursor('to')),
      tableEl: null,
      colours: true,
      editor,
    };
  }

  /**
   * What the Cell style panel acts on right now, or null outside a table:
   *   Live Preview: the selected cells, else the clicked cell, else the cell with the cursor
   *   Reading view: the clicked cell (column width only)
   *   Source mode:  the cursor or selection
   * `hint` is the element that was clicked, if this follows a click.
   */
  panelTarget(hint) {
    const hit = hint ? this.styleableCell(hint) : null;
    const active = this.app.workspace.activeEditor;
    const editor = active && active.editor;
    // A note in Reading view keeps its (hidden) editor: do not read cells from that one.
    const editing = !!editor && (typeof active.getMode !== 'function' || active.getMode() === 'source');
    const live = editing ? this.liveCell(editor) : null;

    let tableEl = hit ? hit.tableEl : null;
    if (!tableEl && hint && typeof hint.closest === 'function') {
      // A click on a row or column handle is in the table widget but not in a cell.
      const box = hint.closest('.cm-table-widget');
      tableEl = box ? box.querySelector('table[data-tcs-id]') : null;
    }
    if (!tableEl && live) tableEl = live.tableEl;
    if (tableEl && tableEl.isConnected) {
      const selected = Array.from(tableEl.querySelectorAll('th.is-selected, td.is-selected'));
      const own = hit ? hit.cell : live && live.tableEl === tableEl ? live.cell.el : null;
      const cells = selected.length > 1 && (!hit || selected.includes(hit.cell)) ? selected : own ? [own] : [];
      const target = cells.length ? this.targetFromCells(tableEl, cells) : null;
      if (target) return target;
    }

    if (!editing || typeof editor.getCursor !== 'function' || typeof editor.lineCount !== 'function') return null;
    const found = this.tableAtCursor(editor);
    if (!found) return null;
    const target = this.targetFromEditor(editor, found);
    return target.targets.length ? target : null;
  }

  /** Where the panel opens when it is not opened by a click: beside the table. */
  placeFor(target) {
    if (target.tableEl) {
      const first = target.targets[0];
      const row = first && target.tableEl.rows[first.r];
      const cell = row && row.cells[first.c];
      const box = (cell || target.tableEl).getBoundingClientRect();
      return { near: target.tableEl.getBoundingClientRect(), x: box.left, y: box.bottom };
    }
    const win = (target.doc && target.doc.defaultView) || window;
    let x = win.innerWidth / 2 - 140;
    let y = win.innerHeight / 3;
    const editor = target.editor;
    const cmv = editor && editor.cm;
    if (cmv && typeof cmv.coordsAtPos === 'function') {
      try {
        const co = cmv.coordsAtPos(editor.posToOffset(editor.getCursor('to')));
        if (co) {
          x = co.left;
          y = co.bottom;
        }
      } catch (e) {
        /* keep the fallback position */
      }
    }
    return { x, y };
  }

  /* ---------- alignment and selection from the keyboard ---------- */

  /**
   * The Live Preview table cell that holds the cursor, as Obsidian's own table editor sees it:
   * { widget, cell, cm, tableEl }, or null. These objects are not part of Obsidian's public
   * API, so every use below checks that what it needs is really there.
   */
  liveCell(editor) {
    const active = this.app.workspace.activeEditor;
    const ed = editor || (active && active.editor);
    const comp = ed && ed.editorComponent;
    const tc = comp && comp.tableCell;
    if (!tc || !tc.table || !tc.cell) return null;
    const widget = tc.table;
    const tableEl = widget.tableEl;
    if (!tableEl || !tableEl.isConnected || !tc.cell.el) return null;
    return { widget, cell: tc.cell, cm: tc.cm || null, tableEl };
  }

  /** Source of a Live Preview table: { view, table }, or null. */
  liveSource(tableEl) {
    const widgetEl = tableEl.closest('.cm-table-widget');
    const view = widgetEl && this.viewForWidget(widgetEl);
    if (!view) return null;
    const line = this.widgetLine(view, widgetEl);
    if (line < 0) return null;
    const doc = view.state.doc;
    const table = this.parseNear({ count: doc.lines, get: (i) => doc.line(i + 1).text }, line);
    return table ? { view, table } : null;
  }

  /** Where an alignment command acts: { ref, table, targets }, or null outside a table. */
  alignTargets(editor, knownLive) {
    const live = knownLive || this.liveCell(editor);
    if (live) {
      const found = this.liveSource(live.tableEl);
      if (found) {
        const picked = Array.isArray(live.widget.selectedCells) ? live.widget.selectedCells : [];
        const cells = picked.length ? picked : [live.cell];
        const index = (list, item) => Array.prototype.indexOf.call(list, item);
        const targets = cells
          .map((cell) => cell && cell.el)
          .filter((el) => el && el.parentElement && live.tableEl.contains(el))
          .map((el) => ({ r: index(live.tableEl.rows, el.parentElement), c: index(el.parentElement.cells, el) }))
          .filter((t) => t.r >= 0 && t.c >= 0);
        if (targets.length) return { ref: cmRef(found.view, found.table.start), table: found.table, targets };
      }
    }
    if (!editor) return null;
    const found = this.tableAtCursor(editor);
    if (!found) return null;
    return {
      ref: editorRef(editor, found.table.start),
      table: found.table,
      targets: targetsBetween(found.table, editor.getCursor('from'), editor.getCursor('to')),
    };
  }

  runAlign(where, align) {
    const changes = alignChanges(where.table, where.targets, align);
    if (!changes.length) return;
    Promise.resolve(where.ref.apply(changes)).catch((e) => {
      console.error(LOG, e);
      new Notice('Table Styler: ' + (e && e.message ? e.message : 'edit failed'));
    });
  }

  canSelect(live) {
    const w = live.widget;
    return typeof w.selectCells === 'function' && typeof w.getCellAt === 'function' && Array.isArray(w.rows) && w.rows.length > 0;
  }

  tableEdges(w) {
    return {
      lastRow: w.rows.length - 1,
      lastCol: Math.max(0, (Array.isArray(w.alignments) ? w.alignments.length : w.rows[0].length) - 1),
    };
  }

  selectionBounds(w) {
    return typeof w.getSelectionBounds === 'function' ? w.getSelectionBounds() || null : null;
  }

  /**
   * Select the row(s), column(s) or whole table around the current selection, or around the
   * cursor cell alone when `fresh` is set, with the same call Obsidian makes when a row or
   * column handle is clicked.
   */
  selectCells(live, what, fresh) {
    const w = live.widget;
    const { lastRow, lastCol } = this.tableEdges(w);
    let b = fresh ? null : this.selectionBounds(w);
    if (!b) b = { minRow: live.cell.row, maxRow: live.cell.row, minCol: live.cell.col, maxCol: live.cell.col };
    let { minRow, maxRow, minCol, maxCol } = b;
    if (what !== 'column') {
      minCol = 0;
      maxCol = lastCol;
    }
    if (what !== 'row') {
      minRow = 0;
      maxRow = lastRow;
    }
    const from = w.getCellAt(minRow, minCol);
    const to = w.getCellAt(maxRow, maxCol);
    if (!from || !to || from === to) return false; // one single cell: nothing to select
    w.selectCells(from, to);
    return true;
  }

  /**
   * Spreadsheet shortcuts. Obsidian sends every key press through app.scope; a handler
   * registered for "any key" may pass (return nothing) or take the key (return false).
   */
  installSheetKeys() {
    const scope = this.app.scope;
    if (!scope || typeof scope.register !== 'function') return;
    const handler = scope.register(null, null, (evt) => {
      try {
        return this.onSheetKey(evt);
      } catch (e) {
        console.error(LOG, e);
        return undefined;
      }
    });
    // Obsidian's own hotkeys were registered first and would win (Mod+E switches to Reading
    // view). Inside a table our shortcut has to be asked first, so move it to the front.
    const keys = scope.keys;
    if (Array.isArray(keys) && keys.length > 1 && keys[keys.length - 1] === handler) {
      keys.pop();
      keys.unshift(handler);
    }
    this.register(() => scope.unregister(handler));
  }

  onSheetKey(evt) {
    if (!this.settings.sheetKeys || !evt || evt.defaultPrevented) return undefined;
    const now = Date.now();
    if (evt.isComposing || evt.keyCode === 229) {
      this.typed = { at: now, shift: false }; // an input method is composing text
      return undefined;
    }
    const mac = isMac();
    const action = sheetKeyAction(evt, mac);
    if (!action) {
      const isChar = typeof evt.key === 'string' && evt.key.length === 1 && !evt.ctrlKey && !evt.metaKey && !evt.altKey;
      if (isChar) this.typed = { at: now, shift: !!evt.shiftKey };
      return undefined;
    }
    const live = this.liveCell();
    if (!live) return undefined;
    const box = live.tableEl.closest('.cm-table-widget');
    if (!box || !evt.target || !box.contains(evt.target)) return undefined; // focus is somewhere else

    let done = false;
    if (action === 'select-row' || action === 'select-column' || action === 'select-table') {
      if (!this.canSelect(live)) return undefined;
      if (action === 'select-row' && this.midTyping(now)) {
        this.typed = { at: now, shift: true };
        return undefined; // Shift is still down from typing: this space is a space
      }
      if (action === 'select-table' && !this.wantsWholeTable(live)) return undefined;
      const bounds = this.selectionBounds(live.widget);
      let step = { what: action.slice('select-'.length), fresh: false };
      if (action === 'select-row') {
        const edges = this.tableEdges(live.widget);
        step = spaceStep(bounds, live.cell, edges.lastRow, edges.lastCol);
      }
      // With cells already selected the key stays ours even when nothing changes, so that it
      // can never type a space into the selection.
      done = this.selectCells(live, step.what, step.fresh) || !!bounds;
    } else {
      const where = this.alignTargets(null, live);
      if (where) {
        this.runAlign(where, action.slice('align-'.length));
        done = true;
      }
    }
    if (!done) return undefined;
    this.hintSheetKeys(action, mac);
    return false;
  }

  midTyping(now) {
    const t = this.typed;
    return !!t && (now - t.at < TYPING_RUN_MS || (t.shift && now - t.at < TYPING_SHIFT_MS));
  }

  /**
   * Mod+A keeps its usual meaning first (select the text of the cell). It selects the table
   * when that text is already selected, the cell is empty, or some cells are selected.
   */
  wantsWholeTable(live) {
    const w = live.widget;
    const picked = Array.isArray(w.selectedCells) ? w.selectedCells.length : 0;
    if (picked) return picked < w.rows.reduce((n, row) => n + row.length, 0);
    const state = live.cm && live.cm.state;
    if (!state) return false;
    const sel = state.selection.main;
    return sel.from === 0 && sel.to === state.doc.length;
  }

  /** Say once what happened, because these keys did something else before. */
  hintSheetKeys(action, mac) {
    if (this.settings.sheetKeysHint) return;
    this.settings.sheetKeysHint = true;
    this.saveSettings();
    new Notice(
      'Table Styler: inside a table, ' + sheetKeyLabel(action, mac) + ' ' + SHEET_ACTION_TEXT[action] +
        '. You can turn these spreadsheet shortcuts off in Settings → Table Styler.',
      12000
    );
  }

  /* ---------- column resizing by dragging the column edge ---------- */

  edgeColumn(tableEl, evt) {
    const t = evt.target;
    if (!t || typeof t.closest !== 'function') return -1;
    const cell = t.closest('td, th');
    if (!cell || cell.closest('table') !== tableEl) return -1;
    if (t.closest('.table-col-drag-handle, .table-row-drag-handle, .table-col-btn, .table-row-btn')) return -1;
    const rect = cell.getBoundingClientRect();
    const c = Array.prototype.indexOf.call(cell.parentElement.cells, cell);
    if (rect.right - evt.clientX <= EDGE_PX && rect.right - evt.clientX >= -2) return c;
    if (evt.clientX - rect.left <= EDGE_PX && c > 0) return c - 1;
    return -1;
  }

  wireTable(tableEl) {
    if (this.wired.has(tableEl)) return;
    this.wired.add(tableEl);

    tableEl.addEventListener('pointermove', (evt) => {
      if (this.drag) return;
      tableEl.toggleClass('tcs-col-edge', this.edgeColumn(tableEl, evt) >= 0);
    });
    tableEl.addEventListener('pointerleave', () => {
      if (!this.drag) tableEl.removeClass('tcs-col-edge');
    });

    tableEl.addEventListener(
      'pointerdown',
      (evt) => {
        if (evt.button !== 0 || !evt.isPrimary) return;
        const col = this.edgeColumn(tableEl, evt);
        if (col < 0) return;
        evt.preventDefault();
        evt.stopPropagation();
        this.startDrag(tableEl, col, evt);
      },
      true
    );

    // Double-click on a column edge: back to automatic width.
    tableEl.addEventListener(
      'dblclick',
      (evt) => {
        const col = this.edgeColumn(tableEl, evt);
        if (col < 0) return;
        evt.preventDefault();
        evt.stopPropagation();
        this.commitWidth(tableEl, col, null);
      },
      true
    );
  }

  startDrag(tableEl, col, evt) {
    const head = tableEl.rows[0];
    const headCell = head && head.cells[col];
    if (!headCell) return;
    const doc = tableEl.ownerDocument;
    const win = doc.defaultView || window;
    const startX = evt.clientX;
    const startW = headCell.getBoundingClientRect().width;
    this.drag = { table: tableEl, col, width: Math.round(startW), moved: false };
    doc.body.addClass('tcs-resizing');

    const move = (e) => {
      if (!this.drag) return;
      e.preventDefault();
      const dx = e.clientX - startX;
      if (Math.abs(dx) > 2) this.drag.moved = true;
      this.drag.width = Math.max(MIN_COL_PX, Math.round(startW + dx));
      this.repaint(tableEl);
    };
    const up = (e) => {
      win.removeEventListener('pointermove', move, true);
      win.removeEventListener('pointerup', up, true);
      win.removeEventListener('pointercancel', up, true);
      doc.body.removeClass('tcs-resizing');
      const drag = this.drag;
      this.drag = null;
      if (e && e.type === 'pointerup') {
        e.preventDefault();
        e.stopPropagation();
      }
      if (!drag || !drag.moved || e.type === 'pointercancel') {
        this.repaint(tableEl);
        return;
      }
      this.commitWidth(tableEl, col, drag.width + 'px', drag.width);
    };
    win.addEventListener('pointermove', move, true);
    win.addEventListener('pointerup', up, true);
    win.addEventListener('pointercancel', up, true);
  }

  async commitWidth(tableEl, col, width, holdPx) {
    // Keep showing the dragged width until the note re-renders with the new token.
    if (holdPx) this.drag = { table: tableEl, col, width: holdPx, moved: true, holding: true };
    try {
      const ref = this.refForTable(tableEl);
      if (!ref) throw new Error('could not find this table in the note');
      const src = await ref.load();
      const table = parseTableAt(src, ref.startLine);
      if (!table) throw new Error('could not find this table in the note');
      const change = cellEdit(table, 0, col, (st) => {
        if (width) st.width = width;
        else delete st.width;
      });
      if (change) await ref.apply([change]);
    } catch (e) {
      console.error(LOG, e);
      new Notice('Table Styler: ' + e.message);
    } finally {
      if (this.drag && this.drag.holding && this.drag.table === tableEl) this.drag = null;
      if (tableEl.isConnected) this.repaint(tableEl);
    }
  }
}

// Pure helpers, exposed for tests.
TableStylerPlugin.core = {
  readCell,
  writeCell,
  stripTokens,
  formatToken,
  parseDecls,
  cellRanges,
  parseTableAt,
  findTablesInRange,
  findTableAround,
  cellEdit,
  delimEdit,
  alignValue,
  alignChanges,
  sheetKeyAction,
  sheetKeyLabel,
  spaceStep,
  clampBox,
  placeBeside,
  applyLineChanges,
  targetsBetween,
  bgValue,
  fgValue,
  widthValue,
  isSafeColor,
  computeLook,
  colorToRgb,
  autoTextColor,
  normalizeSettings,
  StylePopover,
};

module.exports = TableStylerPlugin;
module.exports.default = TableStylerPlugin;
