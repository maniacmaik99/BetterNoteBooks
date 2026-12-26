# Study Tape Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Opaque strips over page content that a tap uncovers and covers, that can be written on, and that appear only inside the notebook.

**Architecture:** Tapes are immutable plain data on `NotebookPage`. All geometry, writing and erasing by layer lives in pure helpers (`src/tape/page-tapes.ts`, `src/utils/eraser.ts`). A display layer (`src/engine/tape-layer.ts`) shows each tape on a small canvas of its own above the page canvas, so covering and uncovering never redraws the page. Embeds and exports use `drawWholePage`/`drawPdfPage`, which leave tapes out unless asked.

**Tech Stack:** TypeScript, Obsidian API, canvas 2D, node:test via tsx, CDP checks against the demo vault.

**Spec:** `docs/superpowers/specs/2026-12-26-study-tape-design.md`

**Execution:** The user asked for as many agents as useful. Task 1 comes first. Tasks 2 to 5 touch separate files and run in parallel in one working tree. Tasks 6 and 7 follow. Agents do not commit; the coordinator commits per task. Only one process may drive the demo window.

## Global Constraints
- Page items are never mutated once in history: clone, then replace. Tapes (with their `strokes`) are always replaced as a whole.
- Visible text goes through `t()`; every key exists in all 14 locales (Task 1 adds all keys).
- Buttons never move. Desktop and tablet mode are both checked.
- Every new button, menu entry and dialog is listed in `scripts/demo/features.mjs`.
- Default tape colours: `#FDE9A9`, `#F8C8DC`, `#BFDDF5`, `#C5EBD0`, `#DCCEF5`, `#FBD3B6`.
- Default for every renderer outside the notebook is WITHOUT tape.
- Which tapes are open is never saved and is no undo step.
- Nothing is pushed, and no README GIF goes public, before the user has seen it.

## Review Focus
1. An eraser beside a covered tape whose circle reaches under it must not erase the hidden part (Task 1).
2. An unlocked image under a covered tape must not be dragged, cropped or deleted through the tape (Task 2).
3. A tap with the eraser on a tape uncovers it and erases nothing; no empty undo step (Task 2).
4. Undo while the bar of a tape is open, or undo of a tape that is uncovered: no stale bar, no stale strip (Task 2).
5. A pinch or palm that starts on a tape neither uncovers nor covers it (Task 2).

---

### Task 1: Data, geometry, engine, texts (coordinator)

**Files:** Create `src/tape/page-tapes.ts`, `tests/page-tapes.test.ts`. Modify `src/types.ts`, `src/engine/notebook-engine.ts`, `src/utils/eraser.ts`, `src/utils/lasso-geometry.ts` (export `shapeOutline`), `src/i18n/**`.

**Produces:**
```ts
// types.ts
type DrawingTool = … | 'tape';
interface PageTape { id: string; points: Point[]; width: number; color: string; strokes: Stroke[] }
NotebookPage.tapes?: PageTape[];            // later in the array = on top
LassoFilterSettings.tapes?: boolean;        // missing = on
BetterNotebookSettings: tapeColors: string[]; tapeColor: string; tapeWidthSlots: [number, number] /* [36, 60] */; tapeActiveSlotIndex: number
const DEFAULT_TAPE_COLORS: string[];
// page-tapes.ts   (open: ReadonlySet<string> = ids of uncovered tapes)
createTape(points: Point[], width: number, color: string): PageTape
copyTapes(tapes: PageTape[], dx?: number, dy?: number): PageTape[]       // new ids
sanitizeTapes(value: unknown): PageTape[]
tapeBody(tape): Stroke                                                   // the strip as a stroke, cached
tapeStrokes(tape): Stroke[]                                              // body, then highlighters, then ink: drawing order
tapeBox(tape): BoundingBox                                               // strip only
tapeInkBox(tape): BoundingBox                                            // strip and what is written on it
coveredTapeAt(tapes, open, x, y): PageTape | null                        // topmost covered
tapeAt(tapes, open, x, y): PageTape | null                               // what a tap hits: topmost covered, else topmost open
tapesTouched(tapes, points): string[]
writeOnLayers(tapes, open, stroke): { page: Stroke[]; tapes: PageTape[] | null }   // null = no tape changed
eraseOnLayers(page, open, x, y, radius, mode): { strokes: Stroke[] | null; tapes: PageTape[] | null; dirty: BoundingBox | null } | null
moveTape(t, dx, dy); scaleTape(t, origin, sx, sy); rotateTape(t, center, delta); recolorTape(t, color)
// eraser.ts
eraseStrokes(strokes, x, y, radius, mode, hidden?: (x, y) => boolean): { next: Stroke[]; dirty: BoundingBox } | null
```
`PageSnapshot.tapes`. i18n keys: `toolbar_tape`, `toolbar_tape_banner`, `tape_width`, `lasso_filter_tapes`, `tape_uncover_all`, `tape_cover_all`, `tape_color`, `tape_clear_ink`, `tape_delete`, `export_tape`, `export_tape_desc`.

- [ ] Tests: split at the edge (points keep order, pieces meet at the edge, stroke entirely on or off keeps its id), shape goes by its centre, topmost covered wins, open tape is ignored, eraser spares what is hidden in both modes and on both layers, scaling a horizontal strip vertically makes it thicker and horizontally does not, damaged entries dropped, copies get new ids, undo/redo and duplicate page.
- [ ] Implement, run `npx tsx --tsconfig tsconfig.test.json --test tests/page-tapes.test.ts`, then the full suite; commit.

### Task 2: Tape layer and page interaction

**Files:** Create `src/engine/tape-layer.ts`, `src/engine/tape-tap.ts` (pure tap decision), `tests/tape-layer.test.ts`, `tests/tape-tap.test.ts`. Modify `src/engine/page-canvas.ts`, `src/engine/mouse-buttons.ts`, `styles.css`.

**Consumes:** Task 1. **Produces for Task 4** (new optional `PageCanvasEvents`):
```ts
getTapeStyle?: () => { color: string; width: number };   // width in page px at zoom 1
getTapeColors?: () => string[];
openTapes?: Set<string>;                                  // owned by the view, survives page re-creation
```
**Produces for Task 3:** passes `getTapeColors` to `LassoManagerCallbacks`, and `openTapes`-independent `renderTapes: () => void` to both `LassoManagerCallbacks` and `ClipLayerHost`.

Behaviour:
- Overlay `betternotebook-tape-overlay` (pointer-events none, clipped to the page, above images, text and shape handles, below clip frames and lasso). One canvas per tape, sized to `tapeInkBox` at the page's scale; drawn from `tapeStrokes`. Reuse a canvas while tape object, scale and state are unchanged. Open: only the body, about 15 % opacity. Released with the page's backing store when the page is off screen.
- Tool `tape`: draws like the highlighter (smoothing, zoom factor, live layer), full opacity, no pressure. Hold straightens to a line from start to end, always a line, under the same setting as the highlighter. A press shorter than a real strip (path under 6 px) adds nothing. One undo step.
- The live layer lies above the tapes while a stroke is drawn on a page with tapes.
- Finished strokes go through `writeOnLayers`; a shape that landed on a tape gets no handles.
- Erasing goes through `eraseOnLayers`.
- Tap: at most 350 ms and 6 screen px of travel at any time, one pointer, no pen button action, not ignored as a palm, no pinch, no mouse emulated by a pen. Toggles `tapeAt`, with every tool, also in stylus-only mode; the started dot, erase, lasso or text gesture is discarded without an undo step. Not when the press began on a lasso selection, its handles, or an open text box. Decided on a window-level capture `pointerup`.
- Dot exception: pen, tool pen/highlighter/shape, and the last pen stroke that touched this tape ended less than 1500 ms ago.
- Nothing under a covered tape can be selected, dragged, right-clicked, hovered or long-pressed: `findShapeAt`/`findImageAt` return nothing there, and presses on the DOM of unlocked images under a covered tape go to the page.
- Long press with a finger (also with the radial long press switched off) and right click on a tape open a bar (look of `betternotebook-lasso-floating-bar`): `tape_color` (swatch popup of `getTapeColors`), `tape_clear_ink` (disabled when nothing is written), `tape_delete`. With the lasso tool and a filled clipboard, holding still pastes.
- Header button right above the page, `tape_uncover_all`/`tape_cover_all`, only when the page has tapes.
- `clearStrokes` removes tapes too. `refresh()` re-renders the tapes. Covering clears the active shape.

### Task 3: Lasso, filter, excerpt frames

**Files:** `src/engine/lasso-manager.ts`, `src/engine/clip-layer.ts`, `src/clips/page-clips.ts`, `src/ui/lasso-popover.ts`, new `tests/tape-lasso.test.ts`, existing clip tests.

- Selection holds `tapes: PageTape[]`; a tape is selected like a stroke (`isStrokeSelectedByLasso(tapeBody(t))`), filter row `tapes` (label `lasso_filter_tapes`, icon `sticky-note`) after text boxes.
- Move, scale, rotate, duplicate, copy, paste, delete; replace tapes on the page like text boxes; call `renderTapes` after each change. The clipboard field `tapes` is optional.
- Colour: a selection of only tapes offers `getTapeColors()` and recolours them; a mixed selection offers the pen colours and leaves the tapes' colour alone.
- `itemsInClip` returns `tapes` (centre of `tapeBox` inside); a dragged frame moves them in the same undo step.

### Task 4: Toolbar, colours, sizes

**Files:** `src/ui/drawing-view.ts`, `src/ui/tool-popovers.ts`, new `tests/tape-toolbar.test.ts` for whatever is pure.

- Tool button `tape` after the lasso, icon `sticky-note`, no caret and no options popover; banner notice `toolbar_tape_banner`.
- While `tape` is active the colour slots show `settings.tapeColors` with `settings.tapeColor` active; picking, adding and removing colours changes only these. `currentStyle.color` stays the pen colour. The radial menu shows the same colours. Switching tools re-renders the palette; no button moves.
- Size slots use `tapeWidthSlots`/`tapeActiveSlotIndex` (title `tape_width`), popover mode `tape`: range 10 to 120, step 1, presets 20, 36, 60, 90.
- Passes `getTapeStyle`, `getTapeColors`, `openTapes`. The set is emptied when another file is opened or the view is cleared, not when the same file is reloaded.
- "All" in the lasso filter includes `tapes` and `texts`.

### Task 5: Preview and export

**Files:** `src/engine/page-thumbnail.ts`, `src/export/notebook-export.ts`, `src/ui/export-modal.ts`, new `tests/tape-export.test.ts`.

- `drawWholePage(…, view?, withTapes = false)`: tapes last, through `tapeStrokes`. The sidebar thumbnail passes `true`; the page embed stays as it is.
- `ExportOptions.withTapes: boolean`; `drawPdfPage(…, texts, withTapes = false)`; PNG passes it on.
- Export dialog: toggle `export_tape`/`export_tape_desc` under the pattern toggle, off at every opening.
- Tests: embed, excerpt, PDF and PNG draw no tape by default; with the option strip and writing are drawn after everything else.

### Task 6: Checks in Obsidian, docs, scene

**Files:** `scripts/demo/features.mjs`, `scripts/demo/function-check.mjs`, `scripts/demo/ui-check.mjs`, `scripts/demo/scenes.mjs`, `README.md`, `CHANGELOG.md`.

- Function checks: tape and uncover, write on tape and compare, i-dot, eraser by layer, bar (long press by finger, right click), header button, lasso moves and recolours, export with and without the switch, embed in a note without tape, stylus-only finger tap.
- UI check: toolbar with the seventh tool at all widths, colour and size slots with tape, header button, bar.
- README section with GIF; it says that embedded pages in Obsidian notes and PDF and image exports show the content without tape. Roadmap entry removed. CHANGELOG "Unreleased".

### Task 7: Whole-branch review, fixes, GIF

- One fresh reviewer; fix Critical and Important findings with a failing test first. Record the GIF, show it, wait for the user's OK before anything is uploaded.
