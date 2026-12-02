# Table Styler

An Obsidian plugin for Markdown tables: fix column widths, give cells background and text colours, align single cells, and select rows, columns or the whole table from the keyboard.

- **Column widths.** Drag the right edge of a column to fix its width; double-click the edge to make it automatic again. Or type a width in the panel, or fix every column at its current width in one click.
- **Cell colours.** Right-click a cell and choose **Cell style…**. Apply a background or text colour to the cell, the whole row, the whole column, or a block of selected cells.
- **Cell alignment.** Align one cell, a row, a column or a block of cells left, centre or right, from the panel or with a key.
- **Keyboard selection.** Select the current row, the current column or the whole table without the mouse.
- **A panel that stays with you.** Drag the Cell style panel by its title bar, pin it so it stays open while you select other cells, and open it with a key.
- **Your own palette.** Each colour section has a Common row you can edit (pencil button: × removes, + adds) and a Recent row with the last five colours you used, custom colours included.
- **Readable text.** On a custom fill, text turns white on dark colours and near-black on light ones, unless the cell has its own text colour.
- **Theme aware.** The named colours (red, orange, yellow, green, cyan, blue, purple, pink, gray) are soft tints that follow your light or dark theme.

Colours and alignment are edited in Live Preview and Source mode. Reading view shows them and lets you adjust column widths.

## How styles are stored

Styles live inside the table cells as Obsidian comments, which Reading view hides:

```markdown
| Sample %%{width:120px}%% | Yield                |
| ------------------------ | -------------------- |
| MOF-5 %%{bg:green}%%     | 82 % %%{color:red}%% |
| ZIF-8 %%{bg:#1e3a8a}%%   | 64 % %%{align:right}%% |
```

- `bg` and `color` take a palette name (`red`, `blue`, ...) or any CSS colour (`#e0f2fe`, `black`, `rgb(...)`).
- `align` is `left`, `center` or `right` for that one cell. When you align a whole column, the plugin writes Markdown's own alignment row instead (`:---`, `:---:`, `---:`), which other Markdown apps understand too.
- `width` is read from the header cell only and fixes the whole column (`120px`, `12em`, `30%`; a bare number means pixels).

Because each style sits in its own cell, it moves with the cell when rows or columns are moved, sorted or inserted, by Obsidian's table editor or by hand. You can also edit the comments directly in Source mode. Without the plugin, the table still renders normally and the comments stay hidden.

## The Cell style panel

- **Open it** by right-clicking a cell and choosing **Cell style…**, or with the command **Toggle cell style panel**. Give that command a key in Settings → Hotkeys: it then opens the panel beside the table, and the same key closes it.
- **Move it** by dragging its title bar.
- **Pin it** with the pin button in the title bar. A pinned panel stays open while you work in the note and follows the cells you select, so you can style one group of cells after another. While no table cell is selected it is greyed out. Close it with × or the command. Your choice is remembered.
- Not pinned, the panel closes when you click somewhere else or press Esc.

## Keyboard

While the cursor is in a table in Live Preview, these spreadsheet shortcuts work:

| Action | Mac | Windows and Linux |
| --- | --- | --- |
| Select row | Shift + Space | Shift + Space |
| Select column | Shift + Space twice, or Control + Space | Shift + Space twice, or Ctrl + Space |
| Select table | ⌘ + A, twice | Ctrl + A, twice |
| Align left | ⌘ + L | Ctrl + L |
| Align centre | ⌘ + E | Ctrl + E |
| Align right | ⌘ + R | Ctrl + R |

- The alignment keys act on the selected cells, or on the cell with the cursor.
- The first ⌘/Ctrl + A selects the text of the cell, as always. The second one selects the table.
- Shift + Space pressed again moves from the row to the column of the same cell, a third time to the whole table, and a fourth time back to the row.
- With a block of cells selected, Shift + Space grows the selection to full rows and Ctrl + Space to full columns.
- While you are typing, Shift + Space is a normal space.
- While the shortcuts are on, ⌘/Ctrl + E does not switch to Reading view when the cursor is in a table. You can turn the shortcuts off in the plugin's settings.
- On a Mac with more than one input source, macOS itself uses Control + Space to switch between them, so that key never reaches Obsidian. Press Shift + Space twice instead, or give **Select column** a key of your own (see below).
- These keys are built into the plugin and only work inside a table, so Settings → Hotkeys does not list them.

Every action is also a command: **Toggle cell style panel**, **Align cells left**, **Align cells centre**, **Align cells right**, **Reset cell alignment**, **Select row**, **Select column** and **Select table**. They appear in Settings → Hotkeys without a key; add your own there if you like, and it works next to the built-in one. The alignment commands also work in Source mode; the selection commands need Live Preview.

## Installing

Table Styler is in Obsidian's community plugin list:

1. In Obsidian, open Settings → Community plugins and choose **Browse**.
2. Search for **Table Styler**.
3. Choose **Install**, then **Enable**.

If community plugins are still turned off in your vault, Obsidian asks you to turn them on first.

To install it by hand instead, download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/TtWang3024/obsidian-table-styler/releases/latest), put them in `<your vault>/.obsidian/plugins/table-styler/`, then enable **Table Styler** under Settings → Community plugins.

## Settings

- **Background strength**: how strong the palette tints are.
- **Automatic text colour**: white or dark text on custom fills.
- **Spreadsheet shortcuts in tables**: turns the keys listed under Keyboard on or off.
- **Colour lists**: reset the common colours and clear the recent ones.

## Development

`main.js` is written by hand as plain CommonJS; there is no build step. The parser, the CSS logic and the keyboard handling have unit tests that run with the JavaScript engine built into macOS:

```bash
osascript -l JavaScript tests/core-test.js main.js
osascript -l JavaScript tests/keys-test.js main.js
```

## Credits

The idea of keeping table data inside the note itself comes from [Advanced Tables](https://github.com/tgrosinger/advanced-tables-obsidian) by Tony Grosinger. No code was copied from it.

## Licence

MIT
