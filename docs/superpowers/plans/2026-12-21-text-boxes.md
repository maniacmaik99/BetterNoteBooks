# Text boxes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Word-like text boxes on notebook pages: a formatted editor with per-selection formats, Markdown shortcuts, font families and sizes, box designs and presets. They are rendered identically on the canvas, in thumbnails, embeds and PNG, and as lossless images in PDF exports.

**Architecture:**
- **Data:** a structured content model (`TextBlock[]` of `TextRun`s) is stored on `NotebookPage.texts`.
- **Pure modules** under `src/text/`, all unit-tested: model operations, Markdown conversion and shortcuts, fonts and layout, and the canvas renderer.
- **Editor:** a contenteditable editor (`src/text/text-editor.ts`) mirrors the model while a box is open.
- **Interaction:** `page-canvas.ts` only routes the Text tool to a new `TextBoxController` (`src/text/text-controller.ts`). The controller owns creating, editing, the frame, handles and the formatting bar.

**Tech Stack:**
- TypeScript, the Obsidian API, Canvas 2D;
- the existing PDF writer;
- node:test with tsx (`npm test` = `tsx --tsconfig tsconfig.test.json --test tests/*.test.ts`).

**Spec:** `docs/superpowers/specs/2026-12-19-text-boxes-design.md`

## Global Constraints

- **Data:** `NotebookPage.texts?: PageText[]`, and a missing field means `[]`.
  - Run properties: `bold`, `italic`, `underline`, `strike`, `color`, `highlight`, `font`, `size` (pt).
  - Block types: `p`, `h` (levels 1–3), `li` (`bullet` | `number` | `check`, `indent` 0–2, `checked`), each with an optional `align`.
- **Units:**
  - Sizes are points: 1 pt = 4/3 page px. The default size is 12 pt.
  - Heading factors: H1 ×1.6, H2 ×1.35, H3 ×1.15, and heading runs are bold.
  - Line height is 1.35 × the largest size on the line. Paragraph spacing is 0.4 × the block's largest size. Each list indent level is 1.5 em.
- **Size is never scaled:** resizing a box or scaling it with the lasso changes only position and width, never `fontSize` or a run's `size`.
- **Layer order everywhere:** paper → images behind → text behind → highlighter → ink → images in front → text in front.
- **Default box width:** a new box runs from the tap to the right margin, `pageWidth − x − 40`, at least 120 px.
- **Tools:** only the Text and Lasso tools hit-test boxes. The eraser never deletes boxes. In stylus-only mode a finger never creates a box.
- **Fonts:**
  - Font ids: `default` (Obsidian's `--font-text`), `arial`, `helvetica`, `times`, `georgia`, `verdana`, `courier`.
  - Arial and Times stacks include Liberation Sans and Liberation Serif.
- **Presets:** `plain` (the default), `note`, `key`, `task`, `warning`, `quote`, `card`.
- **i18n:** every new UI string goes into all 14 locale files.
- **Lint and tests:** `npm run lint` must report 0 errors, and `npm test` must be green after every task.
- **No GPU:** CPU canvas only. Layouts are cached per box.

## Review Focus

1. **Editor ↔ canvas metrics:** sample texts with mixed sizes and fonts must break lines at the same words in the editor and in the canvas layout, so the text doesn't jump on commit.
2. **IME and RTL:** while `isComposing`, the editor never rewrites the DOM. Arabic text stays right-aligned in both the editor and the canvas.
3. **Undo:**
   - An edit session, a move, a resize, a rotation, a style change and a delete are one undo step each.
   - Committing an empty new box leaves no undo step at all.
4. **1.8 compatibility:** a notebook with `texts` survives serialize and deserialize unchanged, and pages without `texts` still load.
5. **Stylus-only mode and lock:** a finger never creates a box. A locked box can't be moved, edited or deleted, and the lasso skips it.

---

### Task 1: Data model, engine snapshots and undo

**Files:**
- Modify: `src/types.ts`
  - add `TextRun`, `Align`, `TextBlock`, `TextBoxStyle`, `PageText`;
  - add `texts?: PageText[]` to `NotebookPage`.
- Modify: `src/engine/notebook-engine.ts`
  - `PageSnapshot` gets `texts`;
  - `snapshotPage`, `commitPageEdit`, `applySnapshot` and `duplicatePage` handle texts.
- Test: `tests/text-engine.test.ts`

**Interfaces:**
- Produces: the types above, exactly as in the spec's Data section.
- Produces: `PageSnapshot.texts: PageText[]`.
- Produces: `NotebookEngine.recordTextAdded(pageId, text)`, which works like `recordImageAdded`.

- [ ] **Step 1: Write failing tests**
  - `snapshot and undo restore texts`:
    - Add a text to `page.texts`, `commitPageEdit(snap)`, then `undo()`.
    - Expect `page.texts` to be `[]`. After `redo()`, expect it to hold 1 text.
  - `commitPageEdit with no text change records nothing`: expect it to return `false`.
  - `serialize round trip keeps texts`: a box with runs, every mark, every block type, align and style. After `serialize` and `deserialize` it must be deep-equal.
  - `a page without texts loads`: deserialize the JSON of a page with no `texts` key. `getPage(id).texts ?? []` must deep-equal `[]`.
  - `duplicatePage copies texts with new ids`.
- [ ] **Step 2: Run `npm test`**
  - Expected: the new tests FAIL (texts are not snapshotted).
- [ ] **Step 3: Implement the types and engine changes**
  - Compare texts with the same `sameItems` identity check as images.
  - Edits always replace a `PageText` object, never mutate it: the same rule as `editImage`.
- [ ] **Step 4: Run `npm test`**
  - Expected: PASS.
- [ ] **Step 5: Commit**
  - `git commit -m "feat(text): page text data and undo"`

### Task 2: Content model, Markdown and shortcuts

**Files:**
- Create: `src/text/text-model.ts`
- Create: `src/text/markdown.ts`
- Test: `tests/text-model.test.ts`
- Test: `tests/text-markdown.test.ts`

**Interfaces:**
- Produces (in `text-model.ts`):
  - `type Pos = { block: number; offset: number }`
  - `type Range = { start: Pos; end: Pos }`
  - `type Mark = Partial<Omit<TextRun, 'text'>>`
  - `blockText(b: TextBlock): string`
  - `applyMark(blocks: TextBlock[], range: Range, mark: Mark): TextBlock[]`
    - It toggles: a flag already set across the whole range is removed.
    - Passing `{ color: undefined }` clears the colour.
  - `marksAt(blocks: TextBlock[], range: Range): { [K in keyof Mark]-?: Mark[K] | 'mixed' }`
    - For a collapsed range: the marks of the character before the caret.
  - `setBlockType(blocks, range, type: { type: 'p' } | { type: 'h'; level: 1|2|3 } | { type: 'li'; list: 'bullet'|'number'|'check' }): TextBlock[]`
  - `setAlign(blocks, range, align: Align | undefined): TextBlock[]`
  - `indent(blocks, range): TextBlock[]` and `outdent(blocks, range): TextBlock[]`. They act on `li` only, clamped to 0..2.
  - `insertText(blocks, pos, text, marks: Mark): { blocks; pos }`
  - `splitBlock(blocks, pos): { blocks; pos }` (Enter)
    - An empty `li` becomes `p` instead of splitting.
    - Splitting a `li` creates a `li` of the same list and indent, unchecked.
    - Splitting a heading at its end creates a `p`.
  - `deleteBackward(blocks, pos): { blocks; pos }`
    - At offset 0 of a `li` or `h` it turns the block into a `p`.
    - At offset 0 of a `p` it merges the block into the previous one.
  - `normalize(blocks): TextBlock[]`
    - It merges adjacent runs whose marks are equal and drops empty runs.
    - Every block keeps at least one run: `{ text: '' }`.
    - An empty list becomes `[{ type: 'p', runs: [{ text: '' }] }]`.
  - `isEmpty(blocks): boolean`
  - `listNumbers(blocks): (number | null)[]`: numbering per consecutive `number` item at the same indent.
- Produces (in `markdown.ts`):
  - `fromMarkdown(md: string): TextBlock[]`
  - `toMarkdown(blocks: TextBlock[]): string`
  - `applyShortcuts(blocks: TextBlock[], pos: Pos): { blocks: TextBlock[]; pos: Pos } | null`

- [ ] **Step 1: Write failing tests (`text-model.test.ts`)**
  - Apply bold to `"Hello world"` over 6–11. Expect runs `[{text:'Hello '},{text:'world',bold:true}]`.
  - Apply bold to the same range again. Expect a single plain run.
  - Apply `{size: 20}` to one letter. Expect three runs, the middle one with `size: 20`.
  - Over a range of a bold and a plain run, `marksAt` gives `bold: 'mixed'`.
  - With a collapsed caret after a coloured run, `marksAt` returns that colour.
  - `splitBlock` at the end of `li` bullet indent 1 returns a new `li` bullet indent 1.
  - `splitBlock` on an empty `li` gives `p`.
  - `deleteBackward` at 0 of an `h` gives `p` with the same runs.
  - `indent` of a `p` is unchanged. `indent` of a `li` at indent 2 stays 2.
  - `listNumbers` for `[li number, li number, p, li number]` gives `[1, 2, null, 1]`.
  - `normalize` merges `[{text:'a',bold:true},{text:'b',bold:true},{text:''}]` into `[{text:'ab',bold:true}]`.
  - `insertText` with marks `{italic:true}` in the middle of a plain run inserts an italic run.
- [ ] **Step 2: Write failing tests (`text-markdown.test.ts`)**
  - `fromMarkdown` on `"# T\n- a\n  - b\n1. c\n- [x] d\nplain **bold** *it*"` gives:
    - `h1 "T"`;
    - `li bullet 0 "a"`, `li bullet 1 "b"`;
    - `li number 0 "c"`;
    - `li check checked "d"`;
    - `p` with runs `plain `, `bold`(bold), ` `, `it`(italic).
  - An unclosed `**x` stays the literal text `**x`.
  - `toMarkdown(fromMarkdown(s)) === s` for the string above.
  - `applyShortcuts`:
    - After typing `"# "` in an empty `p`, the block becomes `h1` with empty runs and the caret goes to offset 0.
    - `"- [ ] "` gives `li check`, and `"1. "` gives `li number`.
    - After typing `"**word**"` at the end of a block, the runs become `word`(bold) and the caret sits after the word.
    - `"*it*"` gives italic.
    - In `"a * b"` (asterisk with spaces) nothing changes: the function returns `null`.
- [ ] **Step 3: Run `npm test`**
  - Expected: FAIL (the modules don't exist).
- [ ] **Step 4: Implement both modules**
  - All functions are pure and return new arrays.
- [ ] **Step 5: Run `npm test`**
  - Expected: PASS.
- [ ] **Step 6: Commit**
  - `git commit -m "feat(text): content model, markdown and shortcuts"`

### Task 3: Fonts, presets and layout

**Files:**
- Create: `src/text/fonts.ts`
- Create: `src/text/presets.ts`
- Create: `src/text/text-layout.ts`
- Test: `tests/text-layout.test.ts`

**Interfaces:**
- Produces (in `fonts.ts`):
  - `FONTS: { id: string; label: string; stack: string }[]`, with the ids from Global Constraints.
  - `fontStack(id: string | undefined, defaultStack: string): string`. An unknown id gives `defaultStack`.
  - `ptToPx(pt: number): number`, which is `pt * 4 / 3`.
  - `cssFont(run, box, headingFactor, defaultStack): string`, giving `"italic bold 21.33px <stack>"`.
- Produces (in `presets.ts`):
  - `PRESETS: { id: string; style: TextBoxStyle; color: string; italic?: boolean }[]`
  - `defaultStyle(): TextBoxStyle`, which is `plain`: radius 0, no border, no background, padding 4.
- Produces (in `text-layout.ts`):
  - `type Measure = (text: string, font: string) => number`
  - `interface LaidRun { x: number; text: string; font: string; run: TextRun; width: number }`
  - `interface LaidLine { y: number; baseline: number; height: number; runs: LaidRun[]; rtl: boolean }`
  - `interface LaidMarker { x: number; baseline: number; kind: 'bullet' | 'number' | 'check'; label?: string; checked?: boolean; font: string; size: number }`
  - `interface Layout { width: number; height: number; contentX: number; contentY: number; lines: LaidLine[]; markers: LaidMarker[] }`
    - `height` is the outer box height: content + padding + border.
  - `layoutText(box: PageText, measure: Measure, defaultStack: string): Layout`
  - `layoutCached(box, measure, defaultStack): Layout`, a `WeakMap<PageText, Layout>`. Boxes are immutable (see Task 1).
  - `hitTestBox(texts: PageText[], x: number, y: number, layoutOf: (t: PageText) => Layout): PageText | null`
    - It respects rotation and searches top-most first: front layer, then later in the array first.

- [ ] **Step 1: Write failing tests**
  - Fake measure: `text.length * sizePx * 0.5`, where `sizePx` is parsed from the font string.
  - Width 100, size 12 pt (16 px): `"aaaa bbbb cccc"` wraps into 2 lines, the second starting with `cccc`.
  - Under a too-small width, one long word breaks by character.
  - A line with a 12 pt run and a 24 pt run has height `1.35 × 32` px, and both runs share the baseline.
  - A heading `h1` at 12 pt uses `19.2 pt` (= `25.6 px`) and is bold in the `font` string.
  - `align: 'center'`: the line's first run x is `(contentWidth − lineWidth) / 2`.
  - `align: 'justify'`: spaces are widened on every line except the last, and the last line stays at start.
  - **Lists:**
    - A `li` at indent 1 has content x = `1.5 em × 2` (marker column plus the indent).
    - A number marker label is `"2."` for the second item.
  - **RTL:** a block starting with Arabic text has `rtl: true` and is right-aligned.
  - **Height:** with padding 4 and borderWidth 1, `height` = content height + 10.
  - **Hit test:**
    - A box rotated 90° is hit at a point inside its rotated area and not at a point outside it.
    - With two overlapping boxes, the front one wins.
  - **Fonts:**
    - `fontStack('arial', D)` contains `Liberation Sans`.
    - `fontStack('nope', D) === D`.
    - `ptToPx(12) === 16`.
- [ ] **Step 2: Run `npm test`**
  - Expected: FAIL.
- [ ] **Step 3: Implement the layout as specified in the spec's Layout section**
  - **Preset colours:**
    - `note`: background `#e8f1fe`, radius 10, no border.
    - `key`: background `#fff6d6`, border `#f0b429` 1.5, radius 10.
    - `task`: background `#ffffff`, border `#cbd5e1` 1.5, radius 10.
    - `warning`: background `#fde8e8`, border `#e02424` 1.5, radius 8.
    - `quote`: background `#f3f4f6`, radius 0, italic.
    - `card`: background `#ffffff`, border `#e5e7eb` 1, radius 14.
    - **All presets:** padding 10 (plain 4) and opacity 1. The text colour is `#1f2937`, except `warning`, which uses `#9b1c1c`.
- [ ] **Step 4: Run `npm test`**
  - Expected: PASS.
- [ ] **Step 5: Commit**
  - `git commit -m "feat(text): fonts, presets and layout"`

### Task 4: Renderer, page and export integration

**Files:**
- Create: `src/text/text-render.ts`
- Modify: `src/engine/page-thumbnail.ts` (`drawWholePage`: text layers)
- Modify: `src/engine/page-canvas.ts`: draw the text layers in the same order; hide the box being edited.
- Modify: `src/export/pdf-writer.ts`: lossless image type.
- Modify: `src/export/notebook-export.ts`: rasterise boxes for the PDF and pass them to `drawPdfPage`.
- Test: `tests/text-render.test.ts`
- Test: `tests/export.test.ts` (extend)

**Interfaces:**
- Consumes:
  - Task 3: `layoutCached`, `Measure`, `cssFont`;
  - Task 1: the types.
- Produces (in `text-render.ts`):
  - `drawTextBox(ctx: CanvasRenderingContext2D, box: PageText, layout: Layout): void`
  - `drawTextLayer(ctx, texts: PageText[], layer: 'behind' | 'front', measure, defaultStack, skipId?: string): void`
  - `canvasMeasure(ctx): Measure`
  - `defaultFontStack(): string`, read from `--font-text` on `activeDocument.body`, falling back to `sans-serif`.
- Produces (in `pdf-writer.ts`): `PdfImage` gets an optional `rgb?: Uint8Array`.
  - When it is set, `build()` writes `/ColorSpace /DeviceRGB` deflated instead of the DCT JPEG; `jpeg` is then empty.
  - Without `CompressionStream`, the raw stream is written uncompressed.
  - The alpha `SMask` is unchanged.
- Produces (in `notebook-export.ts`): `drawPdfPage(out, page, images, withPattern, texts: { image: PdfImage; at: PageText; box: { x; y; width; height } }[] = [])`.

- [ ] **Step 1: Write failing tests**
  - **`text-render.test.ts`, with a recording fake ctx** that logs `fillText(text, x, y)`, `font`, `fillStyle`, `fillRect`, `stroke`, `translate` and `rotate`. Expect:
    - each run's text is drawn with its own `font` and colour (the run colour, or the box colour);
    - a highlight run calls `fillRect` before its `fillText`;
    - underline draws a line under the baseline;
    - a box with background `#ff0000` and opacity 0.5 fills with `globalAlpha` 0.5 before the text;
    - `rotation: Math.PI/2` translates to the box centre and rotates by π/2;
    - `drawTextLayer(..., 'front', ..., skipId)` skips the box being edited.
  - **`export.test.ts`:**
    - A `PdfDocument` with an `rgb` image contains `/FlateDecode` and `/DeviceRGB`, and does not contain `/DCTDecode` for that image.
    - `drawPdfPage` draws, in order: behind images → behind texts → highlighter → ink → front images → front texts. Check this through a fake `PdfPage` that records its calls.
- [ ] **Step 2: Run `npm test`**
  - Expected: FAIL.
- [ ] **Step 3: Implement**
  - Wire the text layers into `drawWholePage` and into the page canvas render pass, where images behind and in front are drawn.
  - **For PDF export:**
    - Draw each box onto an offscreen canvas at 3× scale, unrotated, at its layout size.
    - Read the RGBA and split it into `rgb` and `alpha`.
    - Place it with `drawImage(image, x, y, width, height, rotation)`.
- [ ] **Step 4: Run `npm test`, `npm run build`, `npm run lint`**
  - Expected: PASS, build OK, 0 lint errors.
- [ ] **Step 5: Commit**
  - `git commit -m "feat(text): render text boxes on pages, thumbnails and exports"`

### Task 5: Editor (contenteditable ↔ model)

**Files:**
- Create: `src/text/text-dom.ts`. It is pure: model ↔ DOM through a minimal node interface, so it can be tested without a browser.
- Create: `src/text/text-editor.ts`
- Test: `tests/text-dom.test.ts`

**Interfaces:**
- Consumes:
  - Task 2: all model, Markdown and shortcut functions;
  - Task 3: `cssFont` and `fontStack`.
- Produces (in `text-dom.ts`):
  - **Node shape:** `interface MiniNode { nodeType: 1 | 3; nodeName: string; textContent: string | null; childNodes: ArrayLike<MiniNode>; getAttribute?(n: string): string | null }`
  - `blocksToHtml(blocks, box, defaultStack): string`
    - Each block is a `div` with `data-type`, `data-level`, `data-list`, `data-indent`, `data-checked` and `data-align`.
    - Each run is a `span` with `data-b`, `data-i`, `data-u`, `data-s`, `data-color`, `data-hl`, `data-font` and `data-size`, plus inline CSS that matches the layout metrics.
    - The text is escaped.
  - `readBlocks(root: MiniNode): TextBlock[]`
    - It reads the data attributes back. Text nodes without a span get the marks of their nearest span parent, or none.
    - Unknown elements (pasted `<b>`, `<br>`) are flattened to text. A `<br>` inside a block is a soft line break, kept as `\n` in the run text.
  - `posFromDom(root, node, offset): Pos` and `domFromPos(root, pos): { node; offset }`
- Produces (in `text-editor.ts`): `class TextEditor`
  - `constructor(host: HTMLElement, box: PageText, opts: { defaultStack: string; onChange(blocks: TextBlock[]): void; onCommit(): void; onSelection(marks): void })`
  - `getBlocks(): TextBlock[]`
  - `applyMark(mark: Mark): void`. It acts on the selection; with a collapsed caret it sets a pending mark.
  - `setBlockType(...)`, `setAlign(...)`, `indent()`, `outdent()`
  - `focus()` and `destroy()`

- [ ] **Step 1: Write failing tests (`text-dom.test.ts`)**
  - Build `MiniNode` trees with a small helper in the test, e.g. `el('div', {'data-type':'p'}, [el('span', {'data-b':'1'}, [txt('Hi')])])`.
  - `readBlocks(parse(blocksToHtml(x)))` deep-equals `x` for a sample with every mark and block type. Use a tiny HTML-to-MiniNode helper in the test, or build the expected tree by hand.
  - A bare text node directly in a block div becomes a plain run.
  - A `<b>` element without data attributes is flattened to plain text.
  - `blocksToHtml` escapes `<script>` into text.
  - `posFromDom` and `domFromPos` round-trip for a caret inside the second span of the second block.
- [ ] **Step 2: Run `npm test`**
  - Expected: FAIL.
- [ ] **Step 3: Implement `text-dom.ts`, then `TextEditor`**
  - **Input:** on `input` (skipped while `e.isComposing`, re-run on `compositionend`): `readBlocks` → `normalize` → `applyShortcuts` at the caret. Re-render only if the structure or the shortcut result changed, then restore the caret.
  - **`beforeinput`:**
    - `insertParagraph` calls `splitBlock`, and `deleteContentBackward` at a block start calls `deleteBackward`.
    - `insertText` with pending marks calls `insertText` with those marks.
    - Each of these does `preventDefault()` and re-renders.
  - **Keys:** Tab/Shift+Tab indent and outdent, Ctrl+B/I/U, Esc commits.
  - **Paste:** `text/plain` only → `fromMarkdown` → spliced in at the caret.
  - **Copy:** `toMarkdown` of the selection.
  - **Direction:** `dir="auto"` on every block div.
  - **Checkboxes:** a click on a checkbox marker while editing toggles `checked`.
- [ ] **Step 4: Run `npm test`, `npm run build`**
  - Expected: PASS, build OK.
- [ ] **Step 5: Commit**
  - `git commit -m "feat(text): formatted editor"`

### Task 6: Text tool, box controller and formatting bar

**Files:**
- Create: `src/text/text-controller.ts`: create, open, commit, frame, move, width, rotate, lock, delete, layer.
- Create: `src/text/format-bar.ts`: the formatting bar and the Design popover.
- Modify:
  - `src/types.ts`: `DrawingTool` adds `'text'`;
  - settings `textDefaults: { font: string; size: number; preset: string }`.
- Modify: `src/engine/page-canvas.ts`: on pointer down with tool `text`, call `this.textController.pointerDown(e, pagePoint)`, and also on `isPenNearby`. Pass the palette colour to the controller while it is editing.
- Modify: `src/ui/drawing-view.ts`: the toolbar Text button, and route `selectColor` to the editor while it is open.
- Modify: `src/ui/tool-popovers.ts`: `TextPopover` for the defaults (font, size, preset).
- Modify: `styles.css`: the editor, frame, handles, bar and popover. Use classes and CSS variables only, no static style assignment.
- Test: `tests/text-controller.test.ts`

**Interfaces:**
- Consumes:
  - Task 1: the engine `snapshotPage`, `commitPageEdit` and `recordTextAdded`;
  - Task 3: `hitTestBox` and `layoutCached`;
  - Task 5: `TextEditor`;
  - `placeFloatingBar` and `pageAreaInView` from `src/utils/floating-bar.ts`;
  - `RotateGesture` from `src/engine/rotate-gesture.ts`.
- Produces: `class TextBoxController`
  - `constructor(deps: { page: () => NotebookPage; engine: NotebookEngine; overlay: HTMLElement; toClient(p); toPage(clientX, clientY); requestRender(); defaults(): { font; size; preset; color }; stylusOnly(): boolean })`
  - `pointerDown(e: PointerEvent, p: { x; y }): boolean`. It returns `true` when the event was handled.
  - `isEditing(): string | null`, which returns the open box id.
  - `applyColor(hex): void`
  - `commit(): void` and `destroy(): void`
- Produces: the pure helpers `defaultBoxWidth(pageWidth: number, x: number): number` and `createBox(p, defaults, width): PageText`. They are exported for tests.

- [ ] **Step 1: Write failing tests (`text-controller.test.ts`, pure helpers and decision logic)**
  - `defaultBoxWidth(794, 100) === 654` and `defaultBoxWidth(794, 700) === 120`.
  - `createBox` uses the defaults: font, size, preset style and colour, `blocks = [{ type: 'p', runs: [{ text: '' }] }]`, `layer` undefined.
  - Export a `shouldCreate(e: { pointerType }, stylusOnly: boolean): boolean`:
    - `('touch', true) === false`;
    - `('pen', true) === true`;
    - `('touch', false) === true`.
  - Export a `canEdit(box: PageText): boolean`, which is `!box.isLocked`.
  - Export a `resizeWidth(box, newWidth)`:
    - it returns a new box with the width clamped to at least 40;
    - `fontSize` and run `size`s are unchanged.
- [ ] **Step 2: Run `npm test`**
  - Expected: FAIL.
- [ ] **Step 3: Implement the controller, the bar and the wiring as in the spec's Interaction section**
  - **Sessions:**
    - Opening a box takes a `snapshotPage`. Commit replaces the box with the editor's `normalize`d blocks and calls `commitPageEdit` once.
    - An empty box on commit is removed. For a box that is new in this session, the snapshot was taken before it was added, so there is no undo step. For an existing box, removal is one step.
  - **Move, width, rotate and bar actions:** each is its own snapshot → commit.
  - **Bar:**
    - font select, size input with a datalist of 8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 72;
    - B, I, U and S;
    - text colour and highlight (palette plus "more…" through `ColorPickerModal`);
    - paragraph type and alignment;
    - Design popover (presets grid plus corner, border, background, opacity, padding);
    - front/behind, lock and delete.
    - The bar reflects `marksAt` and shows `'mixed'` as an empty field.
  - **Locked box:** a tap shows only an **Unlock** button.
- [ ] **Step 4: Run `npm test`, `npm run build`, `npm run lint`**
  - Expected: PASS, build OK, 0 errors.
- [ ] **Step 5: Manual check in the user's Obsidian (hot reload)**
  - Create, type, format with shortcuts, recolour one word, change a single letter's size, run Arabic text, use a preset, rotate and undo.
  - Delete the test notebook afterwards.
- [ ] **Step 6: Commit**
  - `git commit -m "feat(text): text tool, editor controller and formatting bar"`

### Task 7: Lasso support

**Files:**
- Modify: `src/engine/lasso-manager.ts`. The selection, the clipboard, move, rotate, scale, recolour, delete, paste and duplicate all include `texts`.
- Modify: `src/utils/lasso-geometry.ts` if the bounding-box helpers need text boxes.
- Test: `tests/text-lasso.test.ts`

**Interfaces:**
- Consumes:
  - Task 3: `layoutCached`;
  - Task 6: `resizeWidth`.
- Produces: `ActiveLassoSelection.texts: PageText[]`; the clipboard becomes `{ strokes; images; texts }`.
- Produces: the pure helpers in `src/utils/lasso-geometry.ts`:
  - `scaleTextBox(box, sx, sy, origin): PageText`. It changes position and width, and never sizes.
  - `textCenterInPolygon(box, layout, polygon): boolean`

- [ ] **Step 1: Write failing tests**
  - `scaleTextBox` with `sx=2` doubles the width and the distance from the origin. `fontSize` and every run `size` are unchanged.
  - `textCenterInPolygon` is true when the centre is inside and false when it is outside.
  - A locked box is never selected: test it through an exported filter `selectableTexts(texts)`.
  - Recolour sets `color` and removes the run `color`s, and keeps `highlight`.
- [ ] **Step 2: Run `npm test`**
  - Expected: FAIL.
- [ ] **Step 3: Implement**
  - A Lasso-tool tap on a box selects just that box: route it through `hitTestBox` before lasso drawing starts.
- [ ] **Step 4: Run `npm test`, `npm run lint`**
  - Expected: PASS, 0 errors.
- [ ] **Step 5: Commit**
  - `git commit -m "feat(text): lasso selects, moves, rotates and copies text boxes"`

### Task 8: Translations and docs

**Files:**
- Modify: `src/i18n/types.ts` and all 14 `src/i18n/locales/*.ts`.
- Modify: `README.md` (a feature section; the roadmap loses "Text boxes") and `CHANGELOG.md` (an Unreleased entry).
- Test: `tests/i18n.test.ts`. The existing completeness test must cover the new keys.

- [ ] **Step 1:** Add the keys from Tasks 6–7 to `types.ts`. The `i18n` test FAILS for missing locale entries.
- [ ] **Step 2:** Translate them in all 14 locales: de, en, zh, hi, es, fr, ar, bn, pt, ru, ur, ckb, kmr, sdh.
- [ ] **Step 3: Run `npm test`, `npm run build`, `npm run lint`**
  - Expected: all green.
- [ ] **Step 4: Commit**
  - `git commit -m "feat(text): translations and docs"`
