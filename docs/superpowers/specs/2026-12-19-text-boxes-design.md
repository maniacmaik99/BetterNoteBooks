# Text boxes – design

Date: 2026-12-19, revised 2026-12-21 · Release target: 1.9 (first half; page-to-note links follow separately)

## Intent

Students want typed text on notebook pages for two jobs:

1. **Filling in PDFs**: type answers and remarks on imported worksheets and lecture scripts.
2. **Making exercise sheets**: legible, structured content, easier to read than handwriting, and nicely designed.

Editing should feel like Word: select text, down to a single letter, and give it a font, a size, a colour or a highlight, make it bold, italic, underlined or struck through. Markdown habits still work as shortcuts. Typed text must look the same on the page, in page thumbnails, in embeds inside Markdown notes and in PDF/PNG exports, because exercise sheets get exported and printed.

## Goals

- **Text tool.** A **Text** tool: tap on a page to create a box, or drag to set its width. The height grows with the content.
- **Formatted editor, like Word (Approach B, chosen).** While a box is being edited, you already see the formatted text:
  - **Per selection, down to a single letter:**
    - font family and font size;
    - text colour and highlight (background) colour;
    - bold, italic, underline and strikethrough.
    - With nothing selected, a choice applies to what you type next, like Word.
  - **Per paragraph:**
    - alignment: left, centre, right or justified;
    - normal text;
    - headings 1–3;
    - bullet list, numbered list and checkbox list, with up to 3 indent levels.
  - **Markdown shortcuts while typing:**
    - At the start of a line, `# `, `## ` and `### ` make a heading.
    - Also at the start of a line, `- ` or `* ` makes a bullet list, `1. ` a numbered list, and `- [ ] ` a checkbox.
    - `**text**` becomes bold and `*text*` italic as soon as the closing marker is typed.
    - **Paste:** plain text that contains Markdown is converted. Other formatting is dropped and only the text kept.
- **Per box (box settings):**
  - **Default font family and size** for text that has no font or size of its own. New boxes take them from the Text tool's options.
  - **Font family list** (used both per box and per selection):
    - Sans: Arial, Helvetica, Liberation Sans;
    - Serif: Times New Roman, Liberation Serif;
    - Georgia, Verdana, Courier New;
    - plus Obsidian's text font, which is the default.
    - Where Arial or Times are missing (common on Linux), the metric-compatible Liberation fonts are used. The fallback list is fixed per entry, so wrapping stays stable.
  - **Font size:** a typed number in points, like in Word (e.g. `16`), plus a dropdown of common sizes (8–72), for the box default and for selections.
    - Sizes are points at print size: on an A4 page (794 CSS px = 210 mm), 1 pt = 4/3 px.
    - Sizes stay exactly as set. Resizing the box or scaling it with the lasso never changes them: only the box changes, and the text rewraps.
  - **Default text colour**, used where no run colour is set.
  - **Box design:**
    - corner radius: square, slightly rounded or round;
    - border colour and width (with "none" as an option);
    - background colour and background opacity (0–100 %);
    - inner padding.
  - **Design presets:** modern ready-made styles, chosen with one click. Each preset only sets the box-design fields and the default text colour; the user can change them afterwards.
    - **Plain:** no border, no background. This is the default and good for filling in PDFs.
    - **Note:** soft blue background, rounded.
    - **Key point:** soft yellow background with an amber border, rounded.
    - **Task:** white background with a grey border, rounded.
    - **Warning:** soft red background with a red border.
    - **Quote:** light grey background, square corners, italic default.
    - **Card:** white background, rounded, a subtle shadow-like border.
- **Box actions** (through the Text and Lasso tools, see Interaction):
  - move, change width, rotate (the existing ↻ button) and lock;
  - put it in front of or behind the ink (default **behind**, so the text can be annotated with a pen);
  - delete;
  - duplicate via lasso copy and paste;
  - undo and redo for every change.
- **One renderer for everything.** The same code draws a box:
  - on the page canvas;
  - in thumbnails and embeds (`drawWholePage`);
  - in PNG export;
  - in PDF export, as a high-resolution lossless image, so it is sharp when printed.

## Callouts (added 2026-12-21 at the user's request)

- **Type dropdown:** the Design menu gets a **Type** dropdown at the top, like Obsidian callouts. The choices are:
  - None (a normal box, the default);
  - Note, Key point, Important, Tip, Question, Example, Warning, Quote.
- **Look of a callout box:**
  - a header line with a vector icon and a bold title in the callout colour;
  - a coloured accent bar on the left;
  - a light background in the callout colour.
- **Title:** it defaults to the translated type name, for example "Merksatz". The user can type their own title in a field in the Design menu; an empty field means the default title.
- **Customising:** choosing a type sets the design fields (background, opacity, border, corners, padding). The user can change them afterwards, like any box.
- **Everywhere:** the header is part of the layout. It appears identically in the editor, on the canvas, in thumbnails, embeds and in PNG/PDF export.

## Non-goals

- Formulas, tables, links, images inside boxes and inline code. Formulas may come later on request.
- Selectable or searchable text inside exported PDFs. That would need embedded fonts for 14 languages, a separate large project.
- Fonts the user installs themselves (only the fixed font list), superscript and subscript.
- Toggling checkboxes by tapping on the rendered box outside of editing (v1: toggle while editing).

## Anti-goals

These would make the feature a failure even if it works technically:

- The page, the thumbnail and the export look different, or the text jumps when editing ends: different wrapping or formatting between the editor and the canvas.
- Typing lags, or the pen stops feeling instant on pages with text.
- Text input breaks for IME (Chinese, Japanese and so on) or right-to-left languages.
- Notebooks written by 1.9 lose data when opened and saved by 1.8.x. Old versions ignore the new field and keep it, because the engine preserves unknown page fields.

## Constraints

- **No GPU dependency.** Rendering stays CPU canvas, and only boxes on visible pages are drawn.
- **Fonts:** each family entry is a fixed CSS font stack. The same stack is used by the editor and by the canvas. On another device a different installed fallback may wrap slightly differently. This is accepted: the box keeps its width, not its line breaks.
- **Every new UI string** goes into all 14 locales; the build fails otherwise.
- **Lint and file size:** the existing ESLint rules for Obsidian apply (no static style assignment, sentence case, and so on). `page-canvas.ts` is already 2,700 lines, so text-box logic goes into new modules under `src/text/`.
- **Tests** with node:test and tsx, as before. Unit tests cover:
  - the content model and its operations (apply a mark to a range, split and merge blocks, shortcuts);
  - Markdown conversion;
  - layout and wrapping;
  - the hit test;
  - engine and undo;
  - the serialize round trip.

## Approaches considered

1. **Plain textarea with raw Markdown, own canvas renderer.** Native editing, but colour per selection would need visible markup such as `<span style="color:…">`. That doesn't feel like Word.
2. **Formatted editor (contenteditable driven by our own content model), own canvas renderer (chosen).**
   - **How it works:** the stored content is a structured model, not a Markdown string. The editor shows the model as formatted HTML; every edit is read back into the model and normalised. The canvas renderer draws from the same model with the same metrics.
   - **Gain:** it feels like Word, keeps native typing, IME, spellcheck and right-to-left text, and gives one renderer for display and export.
   - **Cost:** an editor controller, plus a model with tests.
3. **Canvas-only, including editing (own caret).** Rejected: very error-prone for IME, right-to-left text and selection.

The user chose 2 and asked for all of these in 1.9:
- Word-like typed font sizes;
- every text format per selection, down to single letters: font, size, colour, highlight, bold, italic, underline and strikethrough;
- alignment;
- font families;
- box designs with presets.

## Design

### Data

New optional field on `NotebookPage`: `texts?: PageText[]`.

```ts
interface TextRun {
  text: string;
  bold?: true; italic?: true; underline?: true; strike?: true;
  color?: string;      // missing = box default colour
  highlight?: string;  // background colour behind the run
  font?: string;       // font id; missing = box default font
  size?: number;       // points; missing = box default size (headings scale it)
}
type Align = 'left' | 'center' | 'right' | 'justify';   // on every block, missing = start of the text direction

type TextBlock =
  | { type: 'p'; align?: Align; runs: TextRun[] }
  | { type: 'h'; level: 1 | 2 | 3; align?: Align; runs: TextRun[] }
  | { type: 'li'; list: 'bullet' | 'number' | 'check'; indent: 0 | 1 | 2; checked?: boolean; align?: Align; runs: TextRun[] };

interface TextBoxStyle {
  radius: number;            // page px (0 = square)
  borderColor?: string;      // missing = no border
  borderWidth: number;       // page px
  background?: string;       // missing = transparent
  backgroundOpacity: number; // 0..1
  padding: number;           // page px
  preset?: string;           // id of the preset it came from (for the picker's highlight only)
}

interface PageText {
  id: string;
  x: number; y: number;      // top-left of the box, page units (CSS px)
  width: number;             // outer width, page units
  blocks: TextBlock[];
  fontFamily: string;        // default font id ('default' = Obsidian text font)
  fontSize: number;          // default size in points (12)
  color: string;             // default text colour (hex)
  style: TextBoxStyle;
  rotation?: number;         // radians, clockwise, about the box centre (like PageImage)
  layer?: 'front';           // missing = behind the ink
  isLocked?: boolean;
}
```

- The height is not stored. It is computed by the layout, which is the single source of truth for hit tests, handles and export.
- If old notebooks lack `texts`, that means `[]`.
- Numbers in numbered lists are computed from consecutive items at the same indent level.

### Content model (`src/text/text-model.ts`)

These are pure functions on `TextBlock[]`, all unit-tested:

- **Positions:** positions are `{ block, offset }`. `offset` counts characters across the block's runs.
- **Marks:** `applyMark(blocks, range, mark)` sets any run property on a range: bold, italic, underline, strike, colour, highlight, font or size. It splits and merges runs. Toggling a flag (bold, italic, underline, strike) on a range that already has it everywhere removes it. `marksAt(blocks, range)` returns the common value of each property, or "mixed", for the formatting bar's display.
- **Blocks:** `setBlockType(blocks, range, type)` changes the block type, `setAlign(blocks, range, align)` the alignment, and `indent` / `outdent` change the indent level.
- **Clean-up:** `normalize(blocks)` merges adjacent runs that have the same marks and drops empty runs. It keeps one empty paragraph if everything is empty.
- **Markdown in:** `fromMarkdown(md)` converts pasted Markdown.
- **Markdown out:** `toMarkdown(blocks)` writes plain text with Markdown markers for copy and for future use. Colour is lost there.
- **Shortcuts:** `applyShortcuts(block, caret)` is called after typing. It detects the line-start and inline Markdown shortcuts listed under Goals and returns the changed block and the new caret.

### Editor (`src/text/text-editor.ts`)

- **Element:** a `contenteditable` element placed exactly over the box. It has the same CSS transform (position, rotation, zoom), width, padding, font stack, size, line height and box design. The canvas hides that box while it is edited.
- **Rendering the model:**
  - `<p>` and `<h1>`–`<h3>` for blocks;
  - `<ul>`/`<ol>`-like markup or styled `<div>`s for list items, at the builder's choice, as long as the metrics match the layout;
  - `<span>` with inline style for runs.
- **Reading edits back:**
  - On `input` (except during IME composition, `compositionstart`/`compositionend`), the editor reads the DOM back into the model, normalises it and applies the shortcuts.
  - It re-renders only when the structure changed, and restores the caret.
- **Pending marks:** with a collapsed selection, picking any run property (font, size, colour, highlight, bold, italic, underline, strike) sets it for the next typed text, like Word.
- **Keys:**
  - Enter splits a block; in a list it continues the list, and Enter on an empty list item ends the list.
  - Backspace at the start of a list item or heading turns it into a paragraph.
  - Tab / Shift+Tab indent and outdent list items.
  - Ctrl+B, Ctrl+I and Ctrl+U toggle bold, italic and underline.
  - Esc commits.
- **Clipboard:**
  - Paste takes `text/plain` only and runs it through `fromMarkdown`.
  - Copy puts `toMarkdown` of the selection into `text/plain`.
- **Direction:** `dir="auto"` per block element.

### Layout (`src/text/text-layout.ts`)

`layoutText(box, measure): Layout`

- `measure` is injected: canvas `measureText` in the app, a fake in tests.
- **Wrapping:** the content width is the box width minus padding and border. Word wrapping breaks at spaces; words that are too long break by character.
- **Sizes:**
  - Each run's size is its own size, or the box default. In headings it is multiplied by H1 ×1.6, H2 ×1.35, H3 ×1.15, and heading runs are bold.
  - Runs of different sizes share a baseline. A line's height is 1.35 × the largest size on that line. Paragraph spacing is 0.4 × the block's largest size.
  - The editor's CSS uses exactly these values.
- **Alignment:** left, centre and right shift each line. Justify spreads the spaces on every line except the last line of a block.
- **Decorations:** underline and strikethrough are drawn as lines under or through the run, with a thickness relative to the run size. A highlight fills the run's line box behind the text.
- **Lists:** list items hang-indent behind their marker: `•`, `1.`, or a checkbox drawn as a small square, ticked when checked. Each indent level adds 1.5 em.
- **Output:** lines with positioned runs, plus the content height. The box height is the content height plus padding and border.
- **Right to left:**
  - A block whose first strong character is RTL is right-aligned and drawn with `direction = 'rtl'`.
  - Mixed text inside a single run is ordered by the canvas's own bidi handling.
  - *(Builder's call: no full Unicode bidi algorithm. In an RTL line that mixes differently formatted runs, the runs are placed right to left in logical order.)*

### Rendering (`src/text/text-render.ts`)

`drawTextBox(ctx, box, layout)`

- **What it draws:**
  - the box background (colour and opacity) with the corner radius;
  - the border;
  - the runs, each with its own font, size, weight, style, colour, highlight, underline and strikethrough (box defaults otherwise);
  - the list markers.
- **Rotation:** everything turns about the box centre.
- **Used by:**
  - the page canvas, in the layer order below;
  - `drawWholePage`, which covers thumbnails, embeds and PNG;
  - PDF export.
- **PDF export:**
  - Each box is rasterised at 3× page scale and placed with the existing `drawImage`, honouring its rotation.
  - The image is stored **losslessly**, as a new Flate-compressed RGB image type with its alpha as an SMask. `pdf-writer.ts` already has `deflated()` and uses it for the alpha mask. JPEG would leave ringing around letter edges in print.
- **Layer order everywhere:** paper → images behind → text behind → highlighter → ink → images in front → text in front.

### Font list (`src/text/fonts.ts`)

Each entry has `{ id, label, stack }`, for example:

- `arial`: `Arial, "Liberation Sans", Helvetica, sans-serif`;
- `times`: `"Times New Roman", "Liberation Serif", Times, serif`;
- `default`: the computed value of `--font-text`.

Before the first layout the code waits for `document.fonts.ready`.

### Interaction

Boxes are drawn on the canvas; they never catch pointers the way unlocked images do.

- **Which tools see boxes:**
  - All interaction is hit-tested in the canvas pointer handler, and only for the **Text** and **Lasso** tools.
  - With the pen, highlighter, eraser or shape tool, boxes are just paper: you write over them.
  - *(Builder's call: no double-tap and no long-press on boxes. Double taps with ink tools would leave dots, and a finger long press keeps opening the radial menu, as the user wants.)*
- **Toolbar:** a new tool button **Text** (icon `type`). Its options popover sets the defaults for new boxes: font family, font size and design preset.
- **Creating** with the Text tool:
  - Tap on empty paper (no box under the pointer) to create a box at that point. The default width runs to the right margin: page width − x − 40 px, at least 120 px.
  - Press and drag horizontally to set the width instead.
  - A new box opens directly in edit mode.
- **Editing** with the Text tool: tap a box to open it. While editing, the box shows its frame and controls:
  - a drag area on the frame's top edge, to move the box;
  - a right-edge handle for the width, so the text rewraps while the size stays the same;
  - the ↻ rotate button;
  - a **formatting bar** above the box (kept inside the visible area like the existing floating bars):
    - font family and font size (a number input with a dropdown), both for the selection;
    - **B**, *I*, underline and strikethrough;
    - text colour and highlight colour (the palette colours plus "more…");
    - paragraph type (normal, H1, H2, H3, bullet, numbered, checkbox) and alignment;
    - The bar shows the selection's current values; a mixed value shows as empty.
    - **Design**, a popover with the presets plus corner, border colour and width, background colour, opacity and padding;
    - front/behind, lock and delete.
  - Tap outside, or press Esc, to commit. Committing an empty box deletes it.
  - **Undo steps:**
    - An edit session is one undo step.
    - Moving, resizing, rotating, a box-setting change or a design change is one step each.
    - While the editor is open, Ctrl+Z inside it is the browser's native text undo. The notebook's undo applies after commit.
- **Toolbar palette while editing:** a tap on a toolbar palette colour acts like the bar's text colour: it applies to the selection or the pending mark. It also becomes the pen colour, as before.
- **Lasso:**
  - A tap on a box with the Lasso tool selects just that box.
  - Freehand lasso selections include boxes whose centre lies inside.
  - **Lasso actions on boxes:**
    - move, rotate, delete, copy and paste;
    - recolour sets the box's default text colour and clears the run colours (highlights stay);
    - scale changes position and width only, never the font size.
- **Lock:**
  - A locked box can't be moved, resized, rotated, edited, restyled or deleted.
  - The lasso skips it.
  - A Text-tool tap on a locked box shows only a bar with **Unlock**.
- **Eraser:** it never deletes text boxes. Boxes are deleted only from the bar, with the lasso, or by emptying them.
- **Stylus-only mode:** a finger can open, edit and commit existing boxes, but it does not create new ones, because a resting palm must not spawn boxes. The pen creates boxes as usual.

### Undo

Every create, edit commit, move, resize, rotate, style change, layer change and delete is one undo step, using the existing page snapshot mechanism (`snapshotPage`).

### Export and embeds

- PNG export, thumbnails and embeds get text through `drawWholePage`.
- PDF export (`drawPdfPage`) gets the boxes as pre-rendered lossless images, in the layer order above.

### i18n

New keys for:

- the tool name and tip;
- every formatting-bar control;
- the paragraph types;
- the font and size labels;
- the Design popover and its fields;
- the preset names;
- lock, unlock and delete;
- the empty-box placeholder.

All of them go into all 14 locales.

## Left to the builder

- **Exact visual styling:**
  - the frame and handles;
  - the bar layout;
  - the preset colours, which must be modern and readable on white paper and on PDF scans;
  - the checkbox glyph drawing.
- **Editor details:**
  - the DOM structure for list items;
  - caret restoration;
  - how to keep the editor's metrics identical to the canvas. Test this by comparing line breaks for sample texts.
- **Performance:** caching the layout per box, keyed by the blocks, the width and the box defaults.
- **Data compatibility (settled):** `serialize` and `deserialize` keep unknown page fields, so 1.8.x does not lose `texts`. Add a round-trip test anyway.
