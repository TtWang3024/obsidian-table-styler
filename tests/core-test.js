/*
 * Unit tests for the pure parts of main.js (table parsing, style tokens, CSS, colours).
 * No Node needed: run with the JavaScript engine built into macOS, from the plugin folder:
 *   osascript -l JavaScript tests/core-test.js main.js
 */
ObjC.import('Foundation');
function readFile(p) { return $.NSString.stringWithContentsOfFileEncodingError(p, $.NSUTF8StringEncoding, null).js; }
function run(argv) {
  const src = readFile(argv[0]);
  class Base {}
  const stub = {
    Plugin: Base, PluginSettingTab: Base, Setting: Base, MarkdownView: Base, Notice: Base, TFile: Base,
    Menu: class { showAtMouseEvent() {} }, setIcon() {}, Platform: { isMacOS: true },
  };
  const req = (name) => { if (name === 'obsidian') return stub; throw new Error('no ' + name); };
  const module = { exports: {} };
  new Function('require', 'module', 'exports', src)(req, module, module.exports);
  const P = module.exports.default;
  const C = P.core;
  const out = [];
  let fails = 0;
  const eq = (name, got, want) => {
    const g = JSON.stringify(got), w = JSON.stringify(want);
    if (g === w) out.push('ok   ' + name); else { fails++; out.push('FAIL ' + name + '\n     got  ' + g + '\n     want ' + w); }
  };
  const S = (text) => { const lines = text.split('\n'); return { count: lines.length, get: (i) => lines[i], lines }; };
  const cellsText = (line) => (C.cellRanges(line) || []).map((c) => line.slice(c.cs, c.ce));

  // Row splitting
  eq('split basic', cellsText('| a | b |'), ['a', 'b']);
  eq('split no outer pipes', cellsText('a | b'), ['a', 'b']);
  eq('split escaped pipe', cellsText('| a \\| x | b |'), ['a \\| x', 'b']);
  eq('split wikilink alias', cellsText('| [[N\\|alias]] | 2 |'), ['[[N\\|alias]]', '2']);
  eq('split empty cell', cellsText('| a |  | c |'), ['a', '', 'c']);
  eq('split callout prefix', cellsText('> | a | b |'), ['a', 'b']);
  eq('split crlf', cellsText('| a | b |\r'), ['a', 'b']);
  eq('no pipe', C.cellRanges('just text'), null);

  // Tokens
  eq('read token', C.readCell('Ann %%{bg:yellow; color:red}%%'), { bg: 'yellow', color: 'red' });
  eq('read aliases', C.readCell('x %%{background: #fff; text: blue; w: 120}%%'), { bg: '#fff', color: 'blue', width: '120' });
  eq('read percent width', C.readCell('Name %%{width:40%}%%'), { width: '40%' });
  eq('read two tokens, later wins', C.readCell('%%{bg:red}%% x %%{bg:blue}%%'), { bg: 'blue' });
  eq('plain comment ignored', C.readCell('x %%note%%'), {});
  eq('write adds token', C.writeCell('Ann', { bg: 'yellow' }), 'Ann %%{bg:yellow}%%');
  eq('write replaces token', C.writeCell('Ann %%{bg:yellow}%%', { bg: 'green', color: 'red' }), 'Ann %%{bg:green; color:red}%%');
  eq('write removes token', C.writeCell('Ann %%{bg:yellow}%%', {}), 'Ann');
  eq('write empty cell', C.writeCell('', { bg: 'red' }), '%%{bg:red}%%');
  eq('write keeps user comment', C.writeCell('x %%note%%', { bg: 'red' }), 'x %%note%% %%{bg:red}%%');

  // Table parsing and edits
  const doc = [
    'Intro',
    '',
    '| Name | Score |',
    '| :--- | ---: |',
    '| Ann %%{bg:yellow}%% | 12 |',
    '| Bob | 7 |',
    '',
    'After',
  ].join('\n');
  const s = S(doc);
  const t = C.parseTableAt(s, 2);
  eq('table bounds', [t.start, t.delimLine, t.end, t.rows.length, t.columns], [2, 3, 5, 3, 2]);
  eq('table styles', t.rows.map((r) => r.styles), [[{}, {}], [{ bg: 'yellow' }, {}], [{}, {}]]);
  eq('not a table at delimiter', C.parseTableAt(s, 3), null);
  eq('find around body line', C.findTableAround(s, 5).start, 2);
  eq('find around outside', C.findTableAround(s, 7), null);
  eq('tables in range', C.findTablesInRange(s, 0, 7).map((x) => x.start), [2]);

  const e1 = C.cellEdit(t, 0, 0, (st) => (st.width = '160px'));
  const e2 = C.cellEdit(t, 2, 1, (st) => (st.color = 'red'));
  const e3 = C.cellEdit(t, 1, 0, (st) => delete st.bg);
  const e4 = C.cellEdit(t, 1, 1, (st) => delete st.bg); // no-op
  eq('no-op edit is null', e4, null);
  const after = C.applyLineChanges(doc, [e1, e2, e3]);
  eq('edited text', after.split('\n').slice(2, 6), [
    '| Name %%{width:160px}%% | Score |',
    '| :--- | ---: |',
    '| Ann | 12 |',
    '| Bob | 7 %%{color:red}%% |',
  ]);
  const t2 = C.parseTableAt(S(after), 2);
  eq('reparse after edit', [t2.rows[0].styles[0], t2.rows[2].styles[1]], [{ width: '160px' }, { color: 'red' }]);

  // Two edits on one line in one batch
  const both = C.applyLineChanges(doc, [C.cellEdit(t, 2, 0, (st) => (st.bg = 'blue')), C.cellEdit(t, 2, 1, (st) => (st.bg = 'green'))]);
  eq('two edits one line', both.split('\n')[5], '| Bob %%{bg:blue}%% | 7 %%{bg:green}%% |');

  // Callout table
  const cdoc = '> [!note]\n> | a | b |\n> | - | - |\n> | 1 | 2 |\n';
  const ct = C.findTablesInRange(S(cdoc), 0, 4);
  eq('callout table found', ct.map((x) => [x.start, x.end]), [[1, 3]]);
  eq('callout edit', C.applyLineChanges(cdoc, [C.cellEdit(ct[0], 1, 1, (st) => (st.bg = 'red'))]).split('\n')[3], '> | 1 | 2 %%{bg:red}%% |');

  // Empty cell edit
  const edoc = '| a | b |\n| - | - |\n|   | x |';
  const et = C.parseTableAt(S(edoc), 0);
  eq('empty cell edit', C.applyLineChanges(edoc, [C.cellEdit(et, 1, 0, (st) => (st.bg = 'red'))]).split('\n')[2], '| %%{bg:red}%%  | x |');

  // Cursor rectangle
  eq('targets one cell', C.targetsBetween(t, { line: 4, ch: 3 }, { line: 4, ch: 3 }), [{ r: 1, c: 0 }]);
  eq('targets block', C.targetsBetween(t, { line: 2, ch: 2 }, { line: 5, ch: 9 }).length, 6);

  // Values
  eq('bg named', C.bgValue('red', 0.22), 'rgba(var(--color-red-rgb), 0.22)');
  eq('bg hex', C.bgValue('#e0f2fe', 0.22), '#e0f2fe');
  eq('bg injection rejected', C.bgValue('red;}body{display:none', 0.22), null);
  eq('fg named', C.fgValue('Blue'), 'var(--color-blue)');
  eq('width px default', C.widthValue('120'), '120px');
  eq('width percent', C.widthValue('40%'), '40%');
  eq('width junk', C.widthValue('12px;color:red'), null);

  // What each cell should look like
  const look = C.computeLook(t2, { strength: 0.2 }, null);
  eq('look widths', look.widths, ['160px', null]);
  eq('look cells', look.cells, [
    [{ bg: null, fg: null }, { bg: null, fg: null }],
    [{ bg: null, fg: null }, { bg: null, fg: null }],
    [{ bg: null, fg: null }, { bg: null, fg: 'var(--color-red)' }],
  ]);
  eq('look drag override', C.computeLook(t2, { strength: 0.2 }, { col: 1, width: 222 }).widths, ['160px', '222px']);
  const junk = C.parseTableAt(S('| a %%{width:9px;color:red}%% |\n| - |\n| b %%{bg:red;}body{x}%% |'), 0);
  eq('look ignores unsafe values', C.computeLook(junk, { strength: 0.2 }, null).cells[1][0], { bg: null, fg: null });


  // Colour parsing and automatic text colour
  eq('rgb from hex', C.colorToRgb('#1E3A8A'), { r: 30, g: 58, b: 138, a: 1 });
  eq('rgb from short hex', C.colorToRgb('#fff'), { r: 255, g: 255, b: 255, a: 1 });
  eq('rgb from rgba', C.colorToRgb('rgba(10, 20, 30, 0.5)'), { r: 10, g: 20, b: 30, a: 0.5 });
  eq('rgb from css4 rgb', C.colorToRgb('rgb(10 20 30 / 40%)'), { r: 10, g: 20, b: 30, a: 0.4 });
  eq('auto: navy hex -> white', C.autoTextColor('#1e3a8a'), '#ffffff');
  eq('auto: saturated red -> white', C.autoTextColor('#e93147'), '#ffffff');
  eq('auto: light yellow -> dark', C.autoTextColor('#ffd966'), '#1f1f1f');
  eq('auto: light blue -> dark', C.autoTextColor('#e0f2fe'), '#1f1f1f');
  eq('auto: palette name untouched', C.autoTextColor('blue'), null);
  eq('auto: transparent fill untouched', C.autoTextColor('#00000033'), null);
  eq('auto: keyword uses resolver', C.autoTextColor('rgb(0, 0, 0)'), '#ffffff');
  const dark = C.parseTableAt(S('| a | b |\n| - | - |\n| x %%{bg:#1e3a8a}%% | y %%{bg:#1e3a8a; color:yellow}%% |'), 0);
  eq('look auto white text, own colour wins', C.computeLook(dark, { strength: 0.2, autoText: true }, null).cells[1], [
    { bg: '#1e3a8a', fg: '#ffffff' },
    { bg: '#1e3a8a', fg: 'var(--color-yellow)' },
  ]);
  eq('look auto text off', C.computeLook(dark, { strength: 0.2, autoText: false }, null).cells[1][0], { bg: '#1e3a8a', fg: null });

  // Settings migration
  const migrated = C.normalizeSettings({ strength: 0.3, recent: ['#112233', 'not a colour', '#445566'] });
  eq('settings migrate', [migrated.recentBg, migrated.recentText, migrated.commonBg.length, migrated.autoText, 'recent' in migrated],
    [['#112233', '#445566'], ['#112233', '#445566'], 10, true, false]);
  eq('settings keep empty common', C.normalizeSettings({ commonBg: [], commonText: ['red', '#abc', 'bad;}'] }).commonText, ['red', '#abc']);

  // Palette upgrade: old 9-colour defaults gain black / white once; a later removal is respected.
  const OLD = ['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'pink', 'gray'];
  const up = C.normalizeSettings({ commonBg: OLD.slice(), commonText: OLD.slice() });
  eq('upgrade adds black and white', [up.commonBg.slice(-1)[0], up.commonText.slice(-1)[0], up.commonBg.length, up.paletteVersion], ['black', 'white', 10, 2]);
  const kept = C.normalizeSettings({ commonBg: OLD.slice(), commonText: OLD.slice(), paletteVersion: 2 });
  eq('upgrade runs only once', kept.commonBg.length, 9);
  const custom = C.normalizeSettings({ commonBg: ['red', '#123456'], commonText: OLD.slice(0, 3) });
  eq('edited lists untouched', [custom.commonBg, custom.commonText.length], [['red', '#123456'], 3]);
  const fresh = C.normalizeSettings({});
  eq('fresh defaults', [fresh.commonBg.length, fresh.commonText.length, fresh.commonBg[9], fresh.commonText[9]], [10, 10, 'black', 'white']);

  // Alignment tokens
  eq('align words', ['Left', 'centre', 'CENTER', 'end', 'justify', ''].map(C.alignValue), ['left', 'center', 'center', 'right', null, null]);
  eq('read align', C.readCell('x %%{align:right}%%'), { align: 'right' });
  eq('read text-align alias', C.readCell('x %%{text-align: center}%%'), { align: 'center' });
  eq('write order', C.writeCell('x', { width: '10px', align: 'center', bg: 'red' }), 'x %%{bg:red; align:center; width:10px}%%');

  // Markdown's own column alignment
  const AT = ['| A | B | C | D |', '| :-- | :-: | --: | --- |', '| 1 | 2 | 3 | 4 |', '| 5 | 6 %%{bg:red; align:left}%% | 7 | 8 |'];
  const at = () => C.parseTableAt(S(AT.join('\n')), 0);
  const aligned = (targets, align) => C.applyLineChanges(AT.join('\n'), C.alignChanges(at(), targets, align)).split('\n');
  eq('parse column alignment', at().aligns, ['left', 'center', 'right', null]);
  eq('delimiter keeps its width', [C.delimEdit(at(), 3, 'center').insert, C.delimEdit(at(), 1, null).insert, C.delimEdit(at(), 0, 'left')], [':-:', '---', null]);

  // One cell: a token, and only when it differs from its column
  eq('align one cell', aligned([{ r: 1, c: 3 }], 'right')[2], '| 1 | 2 | 3 | 4 %%{align:right}%% |');
  eq('align one cell, other lines untouched', aligned([{ r: 1, c: 3 }], 'right').filter((l, i) => i !== 2), AT.filter((l, i) => i !== 2));
  eq('same as its column: no token', aligned([{ r: 1, c: 0 }], 'left'), AT);
  eq('back to the column: token removed, colour kept', aligned([{ r: 2, c: 1 }], 'center')[3], '| 5 | 6 %%{bg:red}%% | 7 | 8 |');
  eq('reset one cell', aligned([{ r: 2, c: 1 }], null)[3], '| 5 | 6 %%{bg:red}%% | 7 | 8 |');
  eq('reset a cell that has no token', aligned([{ r: 1, c: 2 }], null), AT);

  // A whole column: the alignment row, and the cells lose their own alignment
  const colCells = (c) => [0, 1, 2].map((r) => ({ r, c }));
  eq('align whole column', aligned(colCells(1), 'right'), ['| A | B | C | D |', '| :-- | --: | --: | --- |', '| 1 | 2 | 3 | 4 |', '| 5 | 6 %%{bg:red}%% | 7 | 8 |']);
  eq('reset whole column', aligned(colCells(2), null)[1], '| :-- | :-: | --- | --- |');
  eq('column minus one row is not a whole column', aligned(colCells(3).slice(1), 'center'), ['| A | B | C | D |', '| :-- | :-: | --: | --- |', '| 1 | 2 | 3 | 4 %%{align:center}%% |', '| 5 | 6 %%{bg:red; align:left}%% | 7 | 8 %%{align:center}%% |']);
  const wholeT = [];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) wholeT.push({ r, c });
  eq('align whole table', aligned(wholeT, 'center'), ['| A | B | C | D |', '| :-: | :-: | :-: | :-: |', '| 1 | 2 | 3 | 4 |', '| 5 | 6 %%{bg:red}%% | 7 | 8 |']);
  eq('row across differently aligned columns', aligned([0, 1, 2, 3].map((c) => ({ r: 1, c })), 'center')[2], '| 1 %%{align:center}%% | 2 | 3 %%{align:center}%% | 4 %%{align:center}%% |');
  eq('targets outside the table are ignored', aligned([{ r: 9, c: 0 }, { r: 1, c: 9 }], 'center'), AT);

  // The look of an aligned cell
  const lookA = C.computeLook(at(), { strength: 0.2, autoText: true }, null);
  eq('look carries the alignment', [lookA.cells[2][1].align, 'align' in lookA.cells[1][0]], ['left', false]);
  eq('look ignores a bad alignment', 'align' in C.computeLook(C.parseTableAt(S('| a |\n| - |\n| b %%{align:sideways}%% |'), 0), { strength: 0.2 }, null).cells[1][0], false);

  // Spreadsheet shortcuts
  const kd = (key, code, mods) => Object.assign({ key, code, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false }, mods || {});
  eq('mac keys', [
    C.sheetKeyAction(kd('e', 'KeyE', { metaKey: true }), true),
    C.sheetKeyAction(kd('l', 'KeyL', { metaKey: true }), true),
    C.sheetKeyAction(kd('r', 'KeyR', { metaKey: true }), true),
    C.sheetKeyAction(kd('a', 'KeyA', { metaKey: true }), true),
    C.sheetKeyAction(kd(' ', 'Space', { shiftKey: true }), true),
    C.sheetKeyAction(kd(' ', 'Space', { ctrlKey: true }), true),
  ], ['align-center', 'align-left', 'align-right', 'select-table', 'select-row', 'select-column']);
  eq('windows keys', [
    C.sheetKeyAction(kd('e', 'KeyE', { ctrlKey: true }), false),
    C.sheetKeyAction(kd('a', 'KeyA', { ctrlKey: true }), false),
    C.sheetKeyAction(kd(' ', 'Space', { ctrlKey: true }), false),
    C.sheetKeyAction(kd('e', 'KeyE', { metaKey: true }), false),
  ], ['align-center', 'select-table', 'select-column', null]);
  eq('keys that are not shortcuts', [
    C.sheetKeyAction(kd('e', 'KeyE', { ctrlKey: true }), true),
    C.sheetKeyAction(kd('E', 'KeyE', { metaKey: true, shiftKey: true }), true),
    C.sheetKeyAction(kd('e', 'KeyE', { metaKey: true, altKey: true }), true),
    C.sheetKeyAction(kd(' ', 'Space'), true),
    C.sheetKeyAction(kd(' ', 'Space', { shiftKey: true, ctrlKey: true }), true),
    C.sheetKeyAction(kd('e', 'KeyE'), true),
    C.sheetKeyAction(kd('x', 'KeyX', { metaKey: true }), true),
  ], [null, null, null, null, null, null, null]);
  eq('non-Latin layout falls back to the physical key', C.sheetKeyAction(kd('у', 'KeyE', { ctrlKey: true }), false), 'align-center');
  eq('key labels', [C.sheetKeyLabel('align-center', true), C.sheetKeyLabel('align-center', false), C.sheetKeyLabel('select-row', true), C.sheetKeyLabel('select-table', true)], ['⌘E', 'Ctrl+E', 'Shift+Space', '⌘A']);
  eq('settings: shortcuts on by default, hint not shown', [C.normalizeSettings({}).sheetKeys, C.normalizeSettings({}).sheetKeysHint, C.normalizeSettings({ sheetKeys: false }).sheetKeys], [true, false, false]);


  // Shift+Space pressed again: row -> column -> table -> row
  const nextStep = (b, cell, lastRow, lastCol) => { const r = C.spaceStep(b, cell, lastRow, lastCol); return [r.what, r.fresh]; };
  const boundsOf = (minRow, maxRow, minCol, maxCol) => ({ minRow, maxRow, minCol, maxCol });
  const cursorCell = { row: 2, col: 1 };
  eq('spaceStep: nothing selected -> row', nextStep(null, cursorCell, 3, 2), ['row', false]);
  eq('spaceStep: own row -> column of the cell', nextStep(boundsOf(2, 2, 0, 2), cursorCell, 3, 2), ['column', true]);
  eq('spaceStep: column -> grows to the table', nextStep(boundsOf(0, 3, 1, 1), cursorCell, 3, 2), ['row', false]);
  eq('spaceStep: table -> row of the cell', nextStep(boundsOf(0, 3, 0, 2), cursorCell, 3, 2), ['row', true]);
  eq('spaceStep: another row -> stays', nextStep(boundsOf(0, 0, 0, 2), cursorCell, 3, 2), ['row', false]);
  eq('spaceStep: two full rows -> stays', nextStep(boundsOf(1, 2, 0, 2), cursorCell, 3, 2), ['row', false]);
  eq('spaceStep: a block -> full rows', nextStep(boundsOf(1, 2, 1, 1), cursorCell, 3, 2), ['row', false]);
  eq('spaceStep: one-row table never asks for a one-cell column', nextStep(boundsOf(0, 0, 0, 2), { row: 0, col: 1 }, 0, 2), ['row', true]);
  eq('spaceStep: no cursor cell -> row', nextStep(boundsOf(2, 2, 0, 2), null, 3, 2), ['row', false]);

  // Cell style panel: staying inside the window, and opening beside the table
  const spotOf = (p) => (p ? [p.x, p.y] : null);
  eq('clampBox: a free spot is kept', spotOf(C.clampBox(100, 50, 284, 400, 1200, 800, 8)), [100, 50]);
  eq('clampBox: pushed back from the right and bottom edge', spotOf(C.clampBox(1100, 700, 284, 400, 1200, 800, 8)), [908, 392]);
  eq('clampBox: pushed back from the left and top edge', spotOf(C.clampBox(-50, -20, 284, 400, 1200, 800, 8)), [8, 8]);
  eq('clampBox: a panel taller than the window starts at the top', spotOf(C.clampBox(100, 300, 284, 900, 1200, 800, 8)), [100, 8]);
  const boxOf = (left, top, right, bottom) => ({ left, top, right, bottom });
  eq('placeBeside: right of the table', spotOf(C.placeBeside(boxOf(300, 200, 700, 400), 284, 400, 1200, 800, 8, 12)), [712, 200]);
  eq('placeBeside: left when the right has no room', spotOf(C.placeBeside(boxOf(400, 200, 1100, 400), 284, 400, 1200, 800, 8, 12)), [104, 200]);
  eq('placeBeside: below a table as wide as the window', spotOf(C.placeBeside(boxOf(40, 100, 1150, 300), 284, 400, 1200, 800, 8, 12)), [40, 312]);
  eq('placeBeside: above when there is no room below', spotOf(C.placeBeside(boxOf(40, 450, 1150, 700), 284, 400, 1200, 800, 8, 12)), [40, 38]);
  eq('placeBeside: no room on any side', C.placeBeside(boxOf(40, 100, 1150, 700), 284, 400, 1200, 800, 8, 12), null);
  eq('placeBeside: a table scrolled above the window keeps the panel in view', spotOf(C.placeBeside(boxOf(300, -500, 700, 300), 284, 400, 1200, 800, 8, 12)), [712, 8]);
  eq('settings: the panel is not pinned by default', [C.normalizeSettings({}).pinPanel, C.normalizeSettings({ pinPanel: true }).pinPanel, C.normalizeSettings({ pinPanel: 'yes' }).pinPanel], [false, true, false]);
  out.push(fails ? fails + ' FAILED' : 'all passed');
  return out.join('\n');
}
