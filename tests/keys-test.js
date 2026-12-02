/*
 * Tests for the keyboard part of main.js (alignment and selection commands, spreadsheet
 * shortcuts) against a small stand-in for Obsidian's Live Preview table editor.
 * It checks the plugin's own logic; it cannot check Obsidian itself.
 *   osascript -l JavaScript tests/keys-test.js main.js
 */
ObjC.import('Foundation');
function readFile(p) { return $.NSString.stringWithContentsOfFileEncodingError(p, $.NSUTF8StringEncoding, null).js; }
function run(argv) {
  const src = readFile(argv[0]);
  class Base {}
  const notices = [];
  const stub = {
    Plugin: Base, PluginSettingTab: Base, Setting: Base, MarkdownView: Base, TFile: Base,
    Notice: class { constructor(text) { notices.push(text); } },
    Menu: class { showAtMouseEvent() {} }, setIcon() {}, Platform: { isMacOS: true },
  };
  const req = (name) => { if (name === 'obsidian') return stub; throw new Error('no ' + name); };
  const module = { exports: {} };
  new Function('require', 'module', 'exports', src)(req, module, module.exports);
  const P = module.exports.default;
  const out = [];
  let fails = 0;
  const eq = (name, got, want) => {
    const g = JSON.stringify(got), w = JSON.stringify(want);
    if (g === w) out.push('ok   ' + name); else { fails++; out.push('FAIL ' + name + '\n     got  ' + g + '\n     want ' + w); }
  };

  /* A note with one table, an editor view over it, and a table widget like Obsidian's. */
  function world(lines, at) {
    const w = { lines: lines.slice(), dispatched: 0, selected: null };
    const box = { contains: (t) => t === w.target };
    const tableEl = {
      isConnected: true, rows: [], contains: () => true, dataset: { tcsId: '1' }, ownerDocument: { name: 'doc' },
      closest: (sel) => (sel === '.cm-table-widget' ? box : null),
      querySelectorAll: () => w.widget.selectedCells.map((c) => c.el),
    };
    w.tableEl = tableEl;
    const rows = [];
    lines.filter((l, i) => i !== 1).forEach((l, r) => {
      const tr = { cells: [] };
      const n = l.split('|').length - 2;
      const row = [];
      for (let c = 0; c < n; c++) {
        const el = { parentElement: tr };
        el.closest = (sel) => (sel === 'td, th' ? el : sel === 'table' ? tableEl : null);
        tr.cells.push(el);
        row.push({ row: r, col: c, el });
      }
      tableEl.rows.push(tr);
      rows.push(row);
    });
    w.widget = {
      tableEl, rows, alignments: rows[0].map(() => null), selectedCells: [], bounds: null,
      getCellAt: (r, c) => (rows[r] && rows[r][c]) || null,
      getSelectionBounds() { return this.bounds; },
      selectCells(a, b) {
        w.selected = [a.row, a.col, b.row, b.col];
        this.bounds = { minRow: Math.min(a.row, b.row), maxRow: Math.max(a.row, b.row), minCol: Math.min(a.col, b.col), maxCol: Math.max(a.col, b.col) };
        this.selectedCells = [];
        for (let r = this.bounds.minRow; r <= this.bounds.maxRow; r++) for (let c = this.bounds.minCol; c <= this.bounds.maxCol; c++) this.selectedCells.push(rows[r][c]);
      },
    };
    w.cellText = 'abc';
    w.cellSel = { from: 3, to: 3 };
    const cell = rows[at[0]][at[1]];
    w.target = { inCell: true };
    const cellCm = { get state() { return { selection: { main: w.cellSel }, doc: { length: w.cellText.length } }; } };
    w.editor = { editorComponent: { tableCell: { table: w.widget, cell, cm: cellCm } } };
    const starts = () => { let p = 0; return w.lines.map((l) => { const s = p; p += l.length + 1; return s; }); };
    w.view = {
      get state() { return { doc: { lines: w.lines.length, line: (n) => ({ from: starts()[n - 1], text: w.lines[n - 1] }) } }; },
      dispatch(tr) {
        w.dispatched++;
        let text = w.lines.join('\n');
        for (const ch of tr.changes.slice().sort((x, y) => y.from - x.from)) text = text.slice(0, ch.from) + ch.insert + text.slice(ch.to);
        w.lines = text.split('\n');
      },
    };
    const self = Object.create(P.prototype);
    self.settings = { sheetKeys: true, sheetKeysHint: true };
    self.saveSettings = () => { w.saved = (w.saved || 0) + 1; };
    self.typed = null;
    self.app = { workspace: { activeEditor: { editor: w.editor } } };
    self.liveSource = () => ({ view: w.view, table: P.core.parseTableAt({ count: w.lines.length, get: (i) => w.lines[i] }, 0) });
    self.refForTable = () => ({ startLine: 0, load: async () => ({ count: w.lines.length, get: (i) => w.lines[i] }) });
    w.plugin = self;
    w.key = (key, code, mods) => self.onSheetKey(Object.assign(
      { key, code, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, target: w.target, keyCode: 0 }, mods || {}));
    return w;
  }
  const T = ['| A | B | C |', '| --- | --- | --- |', '| 1 | 2 | 3 |', '| 4 | 5 | 6 |'];
  const CMD = { metaKey: true };

  // Alignment keys on the cell with the cursor
  let w = world(T, [1, 1]);
  eq('⌘E is taken', w.key('e', 'KeyE', CMD), false);
  eq('⌘E centres the cell', w.lines[2], '| 1 | 2 %%{align:center}%% | 3 |');
  eq('⌘R then right', [w.key('r', 'KeyR', CMD), w.lines[2]], [false, '| 1 | 2 %%{align:right}%% | 3 |']);
  eq('⌘L then left', [w.key('l', 'KeyL', CMD), w.lines[2]], [false, '| 1 | 2 %%{align:left}%% | 3 |']);
  eq('other lines untouched', [w.lines[0], w.lines[1], w.lines[3]], [T[0], T[1], T[3]]);

  // Keys that must stay with Obsidian
  w = world(T, [1, 1]);
  eq('⌘B is not ours', [w.key('b', 'KeyB', CMD), w.dispatched], [undefined, 0]);
  eq('Ctrl+E on a Mac is not ours', [w.key('e', 'KeyE', { ctrlKey: true }), w.dispatched], [undefined, 0]);
  w.plugin.settings.sheetKeys = false;
  eq('setting off: nothing is taken', [w.key('e', 'KeyE', CMD), w.key(' ', 'Space', { shiftKey: true }), w.dispatched, w.selected], [undefined, undefined, 0, null]);
  w = world(T, [1, 1]);
  w.plugin.app.workspace.activeEditor = { editor: { editorComponent: { tableCell: null } } };
  eq('outside a table: nothing is taken', [w.key('e', 'KeyE', CMD), w.key(' ', 'Space', { shiftKey: true })], [undefined, undefined]);
  w = world(T, [1, 1]);
  eq('focus elsewhere (a search box): nothing is taken', [w.plugin.onSheetKey({ key: 'e', code: 'KeyE', metaKey: true, target: { other: true } }), w.dispatched], [undefined, 0]);
  eq('input method composing: nothing is taken', w.key('e', 'KeyE', { metaKey: true, isComposing: true }), undefined);

  // Selection keys
  w = world(T, [2, 1]);
  eq('Shift+Space selects the row', [w.key(' ', 'Space', { shiftKey: true }), w.selected], [false, [2, 0, 2, 2]]);
  eq('then Ctrl+Space grows it to the table', [w.key(' ', 'Space', { ctrlKey: true }), w.selected], [false, [0, 0, 2, 2]]);
  w = world(T, [2, 1]);
  eq('Ctrl+Space selects the column', [w.key(' ', 'Space', { ctrlKey: true }), w.selected], [false, [0, 1, 2, 1]]);
  eq('⌘E on a selected column uses the alignment row', [w.key('e', 'KeyE', CMD), w.lines], [false, ['| A | B | C |', '| --- | :-: | --- |', '| 1 | 2 | 3 |', '| 4 | 5 | 6 |']]);

  // Shift+Space again: row -> column -> table -> row (the column key for a Mac whose
  // Control+Space belongs to macOS)
  w = world(T, [2, 1]);
  const SH = { shiftKey: true };
  eq('Shift+Space once: the row', [w.key(' ', 'Space', SH), w.selected], [false, [2, 0, 2, 2]]);
  eq('Shift+Space twice: the column of the cursor cell', [w.key(' ', 'Space', SH), w.selected], [false, [0, 1, 2, 1]]);
  eq('⌘E on that column uses the alignment row', [w.key('e', 'KeyE', CMD), w.lines[1]], [false, '| --- | :-: | --- |']);
  eq('Shift+Space three times: the table', [w.key(' ', 'Space', SH), w.selected], [false, [0, 0, 2, 2]]);
  eq('Shift+Space four times: the row again', [w.key(' ', 'Space', SH), w.selected], [false, [2, 0, 2, 2]]);
  w = world(T, [2, 1]);
  w.widget.selectCells(w.widget.getCellAt(0, 0), w.widget.getCellAt(0, 2));
  eq('a row that is not the cursor row stays as it is', [w.key(' ', 'Space', SH), w.selected], [false, [0, 0, 0, 2]]);
  w = world(T, [1, 1]);
  w.widget.selectCells(w.widget.getCellAt(1, 1), w.widget.getCellAt(2, 1));
  eq('a block grows to full rows', [w.key(' ', 'Space', SH), w.selected], [false, [1, 0, 2, 2]]);
  w = world(['| A | B |', '| --- | --- |'], [0, 1]);
  eq('one-row table: the row is the table', [w.key(' ', 'Space', SH), w.selected], [false, [0, 0, 0, 1]]);
  eq('one-row table: pressing again changes nothing and types nothing', [w.key(' ', 'Space', SH), w.selected], [false, [0, 0, 0, 1]]);
  w = world(['| A |', '| --- |', '| 1 |', '| 2 |'], [1, 0]);
  eq('one-column table: Shift+Space has no row to select', [w.key(' ', 'Space', SH), w.selected], [undefined, null]);
  eq('one-column table: Ctrl+Space selects the column', [w.key(' ', 'Space', { ctrlKey: true }), w.selected], [false, [0, 0, 2, 0]]);
  eq('one-column table: Shift+Space then types no space', [w.key(' ', 'Space', SH), w.selected], [false, [0, 0, 2, 0]]);
  w = world(T, [2, 1]);
  w.plugin.selectCells(w.plugin.liveCell(w.editor), 'row');
  w.plugin.selectCells(w.plugin.liveCell(w.editor), 'row');
  eq('the Select row command does not step on', w.selected, [2, 0, 2, 2]);

  // ⌘A: cell text first, table second
  w = world(T, [1, 0]);
  eq('first ⌘A is left to the editor', [w.key('a', 'KeyA', CMD), w.selected], [undefined, null]);
  w.cellSel = { from: 0, to: 3 };
  eq('second ⌘A selects the table', [w.key('a', 'KeyA', CMD), w.selected], [false, [0, 0, 2, 2]]);
  eq('third ⌘A is left to the editor again', w.key('a', 'KeyA', CMD), undefined);
  w = world(T, [1, 0]);
  w.cellText = '';
  w.cellSel = { from: 0, to: 0 };
  eq('⌘A in an empty cell selects the table at once', [w.key('a', 'KeyA', CMD), w.selected], [false, [0, 0, 2, 2]]);

  // Typing: a space with Shift still down must stay a space
  w = world(T, [1, 1]);
  w.key('A', 'KeyA', { shiftKey: true });
  eq('Shift+Space right after a capital letter types a space', [w.key(' ', 'Space', { shiftKey: true }), w.selected], [undefined, null]);
  w.plugin.typed = { at: Date.now() - 5000, shift: true };
  eq('Shift+Space after a pause selects the row', [w.key(' ', 'Space', { shiftKey: true }), w.selected], [false, [1, 0, 1, 2]]);
  w = world(T, [1, 1]);
  w.key('o', 'KeyO');
  eq('Shift+Space in a fast run of keys types a space', w.key(' ', 'Space', { shiftKey: true }), undefined);
  w.plugin.typed = { at: Date.now() - 600, shift: false };
  eq('Shift+Space a moment after a lower-case letter selects the row', w.key(' ', 'Space', { shiftKey: true }), false);

  // One-time explanation
  w = world(T, [1, 1]);
  w.plugin.settings.sheetKeysHint = false;
  notices.length = 0;
  w.key('e', 'KeyE', CMD);
  w.key('l', 'KeyL', CMD);
  eq('the explanation is shown once and remembered', [notices.length, /⌘E centres the cell/.test(notices[0] || ''), w.plugin.settings.sheetKeysHint, w.saved], [1, true, true, 1]);

  // A table with a single cell has nothing to select
  w = world(['| A |', '| --- |'], [0, 0]);
  eq('single cell: the key is left alone', [w.key(' ', 'Space', { shiftKey: true }), w.selected], [undefined, null]);

  // Commands (the same code paths without a key press)
  w = world(T, [2, 2]);
  const where = w.plugin.alignTargets(w.editor);
  eq('command target is the cell with the cursor', where.targets, [{ r: 2, c: 2 }]);
  w.plugin.runAlign(where, 'right');
  eq('command aligns it', w.lines[3], '| 4 | 5 | 6 %%{align:right}%% |');
  w.plugin.runAlign(w.plugin.alignTargets(w.editor), null);
  eq('reset command removes it', w.lines, T);
  eq('select command', [w.plugin.canSelect(w.plugin.liveCell(w.editor)), w.plugin.selectCells(w.plugin.liveCell(w.editor), 'column'), w.selected], [true, true, [0, 2, 2, 2]]);

  // Cell style panel: which cells it acts on
  const rc = (t) => (t ? t.targets.map((x) => [x.r, x.c]) : null);
  w = world(T, [2, 1]);
  let pt = w.plugin.panelTarget(null);
  eq('panel target: the cell with the cursor', [rc(pt), pt.colours, pt.tableEl === w.tableEl, pt.doc.name], [[[2, 1]], true, true, 'doc']);
  w.key(' ', 'Space', { shiftKey: true });
  eq('panel target: the selected row', rc(w.plugin.panelTarget(null)), [[2, 0], [2, 1], [2, 2]]);
  eq('panel target: a click on a selected cell keeps the selection', rc(w.plugin.panelTarget(w.widget.getCellAt(2, 0).el)), [[2, 0], [2, 1], [2, 2]]);
  eq('panel target: a click on a cell outside the selection is that cell', rc(w.plugin.panelTarget(w.widget.getCellAt(0, 2).el)), [[0, 2]]);
  w = world(T, [1, 0]);
  eq('panel target: a clicked cell wins over the cursor cell', rc(w.plugin.panelTarget(w.widget.getCellAt(2, 2).el)), [[2, 2]]);
  eq('panel target: a click outside any table falls back to the cursor cell', rc(w.plugin.panelTarget({ closest: () => null })), [[1, 0]]);
  w.plugin.app.workspace.activeEditor = { editor: { editorComponent: { tableCell: null } } };
  eq('panel target: cursor outside a table', w.plugin.panelTarget(null), null);
  w = world(T, [1, 0]);
  w.plugin.app.workspace.activeEditor.getMode = () => 'preview';
  eq('panel target: a note in Reading view does not use its hidden editor', w.plugin.panelTarget(null), null);
  eq('panel target: but a clicked cell there still counts', rc(w.plugin.panelTarget(w.widget.getCellAt(1, 1).el)), [[1, 1]]);
  w = world(T, [1, 0]);
  w.plugin.refForTable = () => null;
  eq('panel target: a table that cannot be found in the note', w.plugin.panelTarget(null), null);

  // Cell style panel: pinned, it stays open and follows; unpinned, it behaves as before
  const fakeEl = () => {
    const el = { classes: {}, inside: { panel: true } };
    el.contains = (t) => t === el.inside;
    el.toggleClass = (name, on) => { el.classes[name] = !!on; };
    return el;
  };
  const panel = (pinned) => {
    const ww = world(T, [1, 1]);
    ww.plugin.settings.pinPanel = pinned;
    const pop = new P.core.StylePopover(ww.plugin, Object.assign({ doc: ww.tableEl.ownerDocument, x: 10, y: 10 }, ww.plugin.panelTarget(null)));
    pop.el = fakeEl();
    pop.refreshed = 0;
    pop.refresh = () => { pop.refreshed++; };
    pop.closed = 0;
    pop.close = () => { pop.closed++; };
    pop.followed = [];
    pop.followSoon = (hint) => { pop.followed.push(hint); };
    ww.pop = pop;
    return ww;
  };
  const outside = { other: true };
  w = panel(false);
  w.pop.onDocPointer({ target: outside });
  eq('unpinned: a click outside closes the panel', w.pop.closed, 1);
  w.pop.onDocUp({ target: outside });
  w.pop.onKeyUp({ target: { closest: () => ({}) } });
  eq('unpinned: it does not follow', w.pop.followed, []);
  let escaped = 0;
  w.pop.onKey({ key: 'Escape', target: outside, preventDefault() { escaped++; }, stopPropagation() {} });
  eq('unpinned: Esc closes it', [w.pop.closed, escaped], [2, 1]);
  w = panel(true);
  w.pop.onDocPointer({ target: outside });
  eq('pinned: a click outside keeps it open', w.pop.closed, 0);
  w.pop.onDocUp({ target: outside });
  w.pop.onDocUp({ target: w.pop.el.inside });
  eq('pinned: a click outside is followed, a click in the panel is not', w.pop.followed, [outside]);
  w.pop.onKeyUp({ target: { closest: (sel) => (sel === '.markdown-source-view' ? {} : null) } });
  w.pop.onKeyUp({ target: { closest: () => null } });
  w.pop.onKeyUp({ target: w.pop.el.inside });
  eq('pinned: a key in the editor is followed, other keys are not', w.pop.followed.length, 2);
  w.pop.onKey({ key: 'Escape', target: outside, preventDefault() { escaped++; }, stopPropagation() {} });
  eq('pinned: Esc in the editor is left to the editor', [w.pop.closed, escaped], [0, 1]);
  w.pop.onKey({ key: 'Escape', target: w.pop.el.inside, preventDefault() { escaped++; }, stopPropagation() {} });
  eq('pinned: Esc inside the panel closes it', [w.pop.closed, escaped], [1, 2]);
  w = panel(true);
  w.pop.retarget(null);
  eq('pinned: no cell selected makes the panel wait', [w.pop.idle, w.pop.el.classes['is-idle'], w.pop.refreshed], [true, true, 1]);
  w.pop.pick('bg', 'red');
  eq('waiting: a colour click changes nothing', [w.dispatched, w.lines], [0, T]);
  w.key(' ', 'Space', { shiftKey: true });
  w.pop.retarget(w.plugin.panelTarget(null));
  eq('pinned: the panel takes over the newly selected cells', w.pop.targets.map((x) => [x.r, x.c]), [[1, 0], [1, 1], [1, 2]]);
  w = panel(true);
  w.pop.retarget(null);
  w.pop.togglePin();
  eq('unpinning a waiting panel closes it, and the choice is saved', [w.pop.pinned, w.plugin.settings.pinPanel, w.pop.closed, w.saved], [false, false, 1, 1]);
  w = panel(false);
  w.pop.togglePin();
  eq('pinning keeps it open, and the choice is saved', [w.pop.pinned, w.plugin.settings.pinPanel, w.pop.closed, w.saved], [true, true, 0, 1]);

  // An open, pinned panel is reused; otherwise a new one is opened
  w = panel(true);
  w.plugin.popover = w.pop;
  let again = null;
  w.pop.queue = (fn) => { again = fn; };
  w.plugin.showPanel({ targets: [] }, {});
  eq('showPanel: a pinned panel is pointed at the new cells', typeof again, 'function');

  // Registration: our handler goes in front of Obsidian's hotkeys and is removed on unload
  const first = { func: 'obsidian hotkeys' };
  const scope = {
    keys: [first],
    register(m, k, func) { const h = { modifiers: m, key: k, func }; this.keys.push(h); return h; },
    unregister(h) { this.keys.splice(this.keys.indexOf(h), 1); },
  };
  const self = Object.create(P.prototype);
  const cleanups = [];
  self.app = { scope };
  self.register = (fn) => cleanups.push(fn);
  self.settings = { sheetKeys: true };
  self.installSheetKeys();
  eq('handler is asked before the hotkeys', [scope.keys.length, scope.keys[1] === first, scope.keys[0].key, scope.keys[0].modifiers], [2, true, null, null]);
  eq('handler survives a bad event', scope.keys[0].func(null), undefined);
  cleanups.forEach((fn) => fn());
  eq('handler is removed on unload', scope.keys, [first]);

  out.push(fails ? fails + ' FAILED' : 'all passed');
  return out.join('\n');
}
