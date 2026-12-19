# Text boxes – design

Date: 2026-12-19 · Release target: 1.9 (first half; page-to-note links follow separately)

## Intent

Students want typed text on notebook pages for two jobs:

1. **Filling in PDFs**: type answers and remarks on imported worksheets and lecture scripts.
2. **Making exercise sheets**: legible, structured content written as a kind of Markdown, easier to read than handwriting.

Typed text must look the same on the page, in page thumbnails, in embeds inside Markdown notes and in PDF/PNG exports, because exercise sheets get exported and printed.

## Goals

- A **Text** tool. Tap on a page to create a box; drag to set its width. The height grows with the content.
- Box content is **Markdown, basic forms only**:
  - headings `#`, `##`, `###`;
  - `**bold**` and `*italic*` (also `__` and `_`);
  - bullet lists (`-`, `*`), numbered lists (`1.`) and checkboxes `- [ ]` / `- [x]`;
  - plain paragraphs and line breaks.
- **Editing in a normal text field (Approach 1, chosen).** While a box is being edited, a real `<textarea>` shows the raw Markdown. This keeps native typing, selection, copy and paste, spellcheck, IME (Chinese and so on) and right-to-left text. When the box is not being edited, our own renderer draws the formatted text.
- **Font size as a typed number in points, like in Word** (e.g. `16`), with a small dropdown of common sizes (8–72). Sizes are points at print size: on an A4 page (794 CSS px = 210 mm), 1 pt = 4/3 px.
- **Colour** comes from the toolbar's colour palette.
- **Boxes offer what images offer** (through the Text and Lasso tools, see Interaction):
  - move, change width, rotate (the existing ↻ button), lock;
  - front/behind the ink (default: **behind the ink**, so the text can be annotated with a pen);
  - delete, duplicate (via lasso copy and paste);
  - lasso selection: move, scale, rotate, recolour, copy, paste, delete;
  - undo and redo for every change.
- **One renderer for everything.** The same code draws a box:
  - on the page canvas;
  - in thumbnails and embeds (`drawWholePage`);
  - in PNG export;
  - in PDF export, as a high-resolution image, so it is sharp when printed.

## Non-goals

- Formulas, tables, links, callouts, images inside boxes, inline code, full Obsidian Markdown. Formulas may come later on request.
- Selectable or searchable text inside exported PDFs. That would need embedded fonts for 14 languages, a separate large project.
- Toggling checkboxes by tapping on the rendered box (v1: edit the text).
- Text along paths, multiple columns, per-character fonts.

## Anti-goals

These would make the feature a failure even if it works technically:

- The page, the thumbnail and the export look different (different wrapping or formatting).
- Typing lags, or the pen stops feeling instant on pages with text.
- Text input breaks for IME or right-to-left languages.
- Notebooks written by 1.9 can't be opened by 1.8.x without data loss. Old versions ignore the new field and keep it when they save, because the engine preserves unknown page fields.

## Constraints

- **No GPU dependency.** Rendering stays CPU canvas, and only boxes on visible pages are drawn.
- **Fonts:** boxes use Obsidian's text font, read from the CSS variable `--font-text` at render time. The same font is used for the canvas and for export on that machine. On another device wrapping may differ slightly, because the box keeps its width but not its line breaks. This is accepted.
- **Every new UI string** goes into all 14 locales; the build fails otherwise.
- **Lint and file size:** the existing ESLint rules for Obsidian apply (no static style assignment, sentence case, and so on). `page-canvas.ts` is already 2,700 lines, so text-box logic goes into new modules.
- **Tests** with node:test and tsx, as before: the parser, layout and wrapping, the hit test and the engine/undo are unit-tested.

## Approaches considered

1. **Textarea for editing, own canvas renderer for display and export (chosen).** Native editing quality; a single renderer guarantees identical output everywhere. Cost: we write a small Markdown-subset parser and a line-layout engine.
2. **HTML display, separate renderer for export.** Faster to start, but two renderers drift apart, and the export stops matching the page.
3. **Canvas-only, including editing (own caret).** Rejected: very error-prone for IME, right-to-left text and selection.

The user chose 1 and asked for Word-like typed font sizes.

## Design

### Data

New optional field on `NotebookPage`: `texts?: PageText[]`.

```ts
interface PageText {
  id: string;
  x: number; y: number;        // top-left of the box, page units (CSS px)
  width: number;               // wrapping width, page units
  markdown: string;            // raw content
  fontSize: number;            // points (default 12)
  color: string;               // hex (default: current pen colour)
  rotation?: number;           // radians, clockwise, about the box centre (like PageImage)
  layer?: 'front';             // missing = behind the ink
  isLocked?: boolean;
}
```

The height is not stored. It is computed by the layout, which is the single source of truth for hit tests, handles and export. If old notebooks lack `texts`, that means `[]`.

### Parser (`src/text/markdown-lite.ts`)

`parseMarkdownLite(md): Block[]`

- A block is one of: heading (level 1–3), paragraph, list item (bullet, numbered with its number, or checkbox with its checked state), or blank line.
- Each block holds inline runs `{ text, bold, italic }`.
- Unclosed `**` or `*` stays literal text. Nested lists are kept: two spaces or one tab per indent level, at most 3 levels.

### Layout (`src/text/text-layout.ts`)

`layoutText(blocks, { width, fontSize, fontFamily, measure }): Layout`

- `measure` is injected (canvas `measureText` in the app, a fake in tests).
- Word wrapping breaks at spaces. Words that are too long are broken by character.
- **Sizes:**
  - Heading sizes relative to the base size: H1 ×1.6, H2 ×1.35, H3 ×1.15, all bold.
  - Line height is 1.35 × the size.
  - Paragraph spacing is 0.4 em.
- **Lists:** list items hang-indent behind their marker (`•`, `1.`, ☐/☑ drawn as small boxes).
- **Output:** lines with positioned runs, plus the total height.
- **Right to left:** a line whose first strong character is RTL is right-aligned and drawn with `direction = 'rtl'`. Mixed text inside a single run (Arabic with English words or numbers) is ordered by the canvas's own bidi handling. *(Builder's call: no full Unicode bidi algorithm. In an RTL line that mixes bold or italic runs, the runs are placed right to left in logical order. This is good enough for v1; a run whose text itself mixes directions still renders correctly.)*

### Rendering (`src/text/text-render.ts`)

`drawTextBox(ctx, box, layout)`

- Draws the runs with `ctx.font` (weight and style per run), the box colour and the rotation about the box centre.
- Used by:
  - the page canvas, as part of the image/ink layer order;
  - `drawWholePage`, which covers thumbnails, embeds and PNG;
  - PDF export: each box is rasterised at 3× page scale and placed with the existing `drawImage`, honouring its rotation. The image is stored **losslessly**: a new Flate-compressed RGB image type in `pdf-writer.ts`, which already has `deflated()` and uses it for the alpha mask. JPEG would leave ringing around letter edges in print.
- **Layer order everywhere:** paper → images behind → text behind → highlighter → ink → images in front → text in front.

### Interaction

Boxes are drawn on the canvas. They never catch pointers the way unlocked images do. All interaction is hit-tested in the canvas pointer handler, and only for the **Text** and **Lasso** tools. With the pen, highlighter, eraser or shape tool, boxes are just paper: you write over them. *(Builder's call: no double-tap and no long-press on boxes. Double taps with ink tools would leave dots, and a finger long press keeps opening the radial menu, as the user wants.)*

- **Toolbar:** a new tool button **Text** (icon `type`). Its options popover holds the font size: a number input plus a dropdown of common sizes, as in Word.
- **Creating** with the Text tool:
  - Tap on empty paper (no box under the pointer) to create a box at that point. The default width runs to the right margin (page width − x − 40 px, at least 120 px).
  - Press and drag horizontally to set the width instead.
  - A new box opens directly in edit mode.
- **Editing and selecting** with the Text tool:
  - Tap a box to open it for editing. This places a `<textarea>` exactly over the box (same font, size, colour, width and direction `dir="auto"`), with auto-growing height. The canvas hides that box while editing.
  - While editing, the box shows its **frame and controls**:
    - a drag area on the frame's top edge, to move the box;
    - a right-edge handle for the width;
    - the ↻ rotate button;
    - a bar with font size, front/behind, lock and delete.
  - Tap outside, or press Esc, to commit. Committing an empty box deletes it.
  - Each edit session is one undo step. Moving, resizing, rotating or a bar action is one step each.
- **Colour:** while a box is being edited, a tap on a palette colour recolours that box (one undo step) and also becomes the pen colour. Otherwise a new box uses the current colour.
- **Lasso:** a tap on a box with the Lasso tool selects just that box. Freehand lasso selections include boxes whose centre lies inside. Lasso actions apply to boxes:
  - move, rotate, delete, copy and paste;
  - recolour sets the box colour;
  - scale changes the width and the font size proportionally.
- **Lock:**
  - A locked box can't be moved, resized, rotated, edited, recoloured or deleted.
  - The lasso skips it.
  - A Text-tool tap on a locked box shows only the bar with **Unlock**.
- **Eraser:** it never deletes text boxes. Boxes are deleted only from the bar, with the lasso, or by emptying them.
- **Stylus-only mode:** a finger can open, edit and commit existing boxes, but it does not create new ones, because a resting palm must not spawn boxes. The pen creates boxes as usual.

### Undo

Every create, edit commit, move, resize, rotate, recolour, layer change and delete is one undo step, using the existing page snapshot mechanism (`snapshotPage`).

### Export and embeds

- PNG export, thumbnails and embeds get text through `drawWholePage`.
- PDF export (`drawPdfPage`) gets the boxes as pre-rendered images in the layer order above.

### i18n

New keys for:
- the tool name and tip;
- font size;
- the text-box bar's actions;
- the placeholder `Type Markdown…`;
- the notice when a box is emptied.

All of them go into all 14 locales.

## Left to the builder

- Exact styles: the selection frame, the textarea styling (it must match the canvas metrics closely enough that text doesn't jump on commit), checkbox glyph drawing.
- Whether the textarea needs a font-loading wait: `document.fonts.ready` before the first layout.
- Performance details: caching the layout per box, keyed by markdown, width, size and font.
- Settled: `serialize` and `deserialize` keep unknown page fields, so 1.8.x does not lose `texts`. Add a round-trip test anyway.
