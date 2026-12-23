# Note Excerpts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Embed a marked rectangle of a notebook page in a Markdown note, shown on the page as a movable frame.

**Architecture:** Excerpts ("clips") are plain data on `NotebookPage`, with pure helpers in `src/clips/page-clips.ts`. A DOM layer (`src/engine/clip-layer.ts`) draws and edits the frames, so nothing reaches the canvas or an export. The existing page embed renders the clip through `drawWholePage` with a view rectangle.

**Tech Stack:** TypeScript, Obsidian API, canvas 2D, node:test via tsx, CDP checks against the demo vault.

**Spec:** `docs/superpowers/specs/2026-12-23-note-excerpts-design.md`

## Global Constraints
- Page items are never mutated once in history: clone, then replace.
- Visible text goes through `t()`; every key exists in all 14 locales.
- Buttons never move. Desktop and tablet mode are both checked.
- Every new button, menu entry and dialog is listed in `scripts/demo/features.mjs`.
- Link form: `![[Notebook.bnp#clip-<id>]]`. Setting: `showClips`, default `true`.
- Nothing is pushed, and no README GIF goes public, before the user has seen it.

## Review Focus
1. A clip id made of digits (`clip-12`) must not open page 12 (Task 2).
2. A page made smaller after the clip was created: the clip is cut to the page, never drawn with a zero or negative size (Task 2).
3. A drag ended by pointercancel or a tool change leaves one closed undo step (Task 4).
4. Undo of "create" while that frame is selected: its bar and handles disappear (Task 4).
5. A clip deleted while its note is open: the note shows the message, and shows the excerpt again after undo (Task 5).

---

### Task 1: Lasso selects at 60 % for everything
**Files:** Modify `src/utils/lasso-geometry.ts`; Test `tests/lasso-geometry.test.ts`

Handwriting already needs only 60 %. Lines (both ends), triangles (all corners), arcs and strokes of up to 3 points need 100 %. The user asked for a looser rule, so these move to 60 %. Nothing becomes stricter; the corner rule stays as an alternative.

**Interfaces:** Produces `LASSO_MIN_SHARE = 0.6`.

- [ ] Failing tests, freehand and rectangle: a line 65 % inside is selected and one 50 % inside is not; a triangle with one tip outside is selected; a 3-point stroke with 2 points inside is selected; a square with 3 corners inside is still selected.
- [ ] Implement: sample the outline by length and compare with `LASSO_MIN_SHARE`.
- [ ] `npm test` passes; commit.

### Task 2: Clip data, links and undo
**Files:** Create `src/clips/page-clips.ts`; Modify `src/types.ts`, `src/engine/notebook-engine.ts`, `src/ui/page-embed.ts`; Test `tests/page-clips.test.ts`

**Interfaces:** Produces
- `interface PageClip { id: string; name: string; x: number; y: number; width: number; height: number }`, `NotebookPage.clips?: PageClip[]`, `BetterNotebookSettings.showClips: boolean`
- `clipSubpath(id: string): string` → `#clip-<id>`
- `findClip(doc, subpath): { page: NotebookPage; clip: PageClip } | null`; `isClipRef(subpath): boolean`
- `fitClip(clip, dims): PageClip` (inside the page, at least `MIN_CLIP = 24`)
- `resizeClip(clip, corner: 'tl'|'tr'|'br'|'bl', x, y, dims): PageClip`
- `itemsInClip(page, clip, layoutOf): { strokes; images; texts }` (centre inside, unlocked)
- `createClip(doc, name, rect): PageClip`, `sanitizeClips(value: unknown): PageClip[]`, `copyClips(clips): PageClip[]`

- [ ] Failing tests: link lookup incl. `clip-12`, after reorder and rename; missing clip is null; undo/redo of a clip change; a duplicated page has new clip ids; `deserialize` drops broken entries; fit, resize and membership rules.
- [ ] Implement; `PageSnapshot` gains `clips`. `findEmbeddedPage` resolves clip refs before page numbers.
- [ ] `npm test` passes; commit.

### Task 3: Texts and setting
**Files:** Modify `src/i18n/types.ts`, all of `src/i18n/locales/*.ts`

**Interfaces:** Produces keys `lasso_embed_note`, `clip_name`, `clip_copy_link`, `clip_rename`, `clip_remove`, `clip_removed`, `clip_always_show`, `clip_link_copied`, `clip_not_found`.

- [ ] Add all keys in 14 languages; `npm test` passes; commit with Task 4.

### Task 4: Frames on the page
**Files:** Create `src/engine/clip-layer.ts`; Modify `src/engine/lasso-manager.ts`, `src/engine/page-canvas.ts`, `src/ui/drawing-view.ts`, `src/ui/lasso-popover.ts`, `styles.css`, `scripts/demo/features.mjs`; Test `tests/clip-layer.test.ts`

**Interfaces:**
- Consumes Task 2 helpers.
- Produces `class ClipLayer { render(); select(id|null); setZoom(z); setLassoActive(on); setAlwaysShown(on); createFrom(rect); flash(id); destroy() }`, `LassoManagerCallbacks.embedSelection?(rect)`, `PageCanvasEvents.onCopyClipLink?(clip)`, `PageCanvasEvents.clipsShown?()`, `DrawingView.scrollToClip(pageId, clip)`.

- [ ] Failing tests: creating is one undo step and copies the link; the same selection again only copies; dragging the label moves clip and contents in one step, locked items stay; pointercancel closes the step; resizing leaves strokes alone; removing keeps the ink; undo of create drops bar and handles.
- [ ] Implement layer, lasso button before "Paste", popover switch, styles (including tablet overrides).
- [ ] `npm test`, `npm run build`, `npx eslint .` pass; commit.

### Task 5: Excerpt in the note and in its PDF
**Files:** Modify `src/engine/page-thumbnail.ts`, `src/ui/page-embed.ts`, `styles.css`; Test `tests/page-embed-clip.test.ts`

**Interfaces:** `drawWholePage(..., pdf, view?: { x; y; width; height; hidePattern: boolean })`.

- [ ] In the demo vault, export a note with an embedded page to PDF with the current build. Record whether the page is missing.
- [ ] Failing tests: the view shifts the drawing by the clip origin and skips the pattern; PDF and image backgrounds stay; no caption for clips; a missing clip shows `clip_not_found`.
- [ ] Implement. If the export was blank, draw at once when the embed is inside a print container.
- [ ] Export again and look at the PDF (excerpt and whole page); commit.

### Task 6: Checks in Obsidian
**Files:** Modify `scripts/demo/checks/lasso-text.mjs`, `scripts/demo/checks/pages-files.mjs`, `scripts/demo/ui-check.mjs`, `scripts/demo/features.mjs`

- [ ] Steps: create an excerpt from the lasso bar and see it in a note; move, resize, rename and remove a frame; the switch hides frames for the pen and shows them for the lasso.
- [ ] `ui-check.mjs` covers label, clip bar and switch, desktop and tablet.
- [ ] Full `function-check.mjs` and `ui-check.mjs` pass; commit.

### Task 7: README, changelog, GIF
**Files:** Modify `README.md`, `CHANGELOG.md`, `scripts/demo/scenes.mjs`, `docs/media/embed.gif`

- [ ] One section for whole pages and excerpts; the roadmap entry about links to notes goes.
- [ ] Record the new GIF, show it to the user, and wait for approval before any push.
