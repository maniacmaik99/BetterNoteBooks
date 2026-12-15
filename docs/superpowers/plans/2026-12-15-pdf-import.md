# PDF Import and Annotation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Import PDFs as notebook pages (new notebook or into the open one), write on them, and export PDFs that keep the original pages with the annotations on top.

**Architecture:** Pages get a `'pdf'` background that references a vault PDF and page number plus an explicit `size`. A shared `PdfSource` renders PDF pages with Obsidian's PDF.js into cached canvases for the page canvas, thumbnails and embeds. Export builds the annotation layer with the existing `PdfDocument` writer and merges it onto the original pages with pdf-lib.

**Tech Stack:** TypeScript, Obsidian API (`loadPdfJs`, `Vault`, `FileManager`, `Menu`, `Modal`, `FuzzySuggestModal`), pdf-lib (or `@cantoo/pdf-lib`), node:test via `npm test`.

**Spec:** `docs/superpowers/specs/2026-12-15-pdf-import-design.md`

**Prerequisite:** branch `feat/notebook-folders` (PR #16) merged into `main`; rebase `feat/pdf-import` onto `main` before Task 1. Uses `NotebookStore.getRootFolder`, `listNotebookFiles`, `createNewNotebookFile(…, folderPath)`, `nameTaken`, `joinPath`, `DEFAULT_NOTEBOOK_NAME`, `listFolders`, `allNotebooks` from that branch.

## Global Constraints

- PDF pages are stored as references `pdf: { path, page }` (vault path, 1-based); never as images in the `.bnp`.
- Rendering uses `loadPdfJs()` from `obsidian` only; PDF.js is not bundled.
- `px = pt / 0.75`; sizes use the CropBox with `/Rotate` applied.
- Drawing must never trigger a PDF render.
- Every rename or move goes through `app.fileManager.renameFile`.
- PDF from the computer: copied into the target folder (free name). Vault PDF outside the notebooks folder: moved into the target folder (free name). Vault PDF inside the notebooks folder: stays.
- New UI text in all 14 locales (`ar bn ckb de en es fr hi kmr pt ru sdh ur zh`).
- Do not restart the user's running Obsidian; hand builds over by copying `main.js`, `styles.css`, `manifest.json` into `/home/maiks/Dokumente/Obsidian/Obsidian Vault/.obsidian/plugins/betternotebooks/` and asking the user to toggle the plugin.

## Review Focus

1. **Rotated PDF page (`/Rotate 90`)**: shown upright with its displayed size, and in the export the ink lands exactly where it was drawn. → placement test in Task 6, manual check in Task 6.
2. **PDF missing or renamed while notebooks are closed**: references in all notebooks follow a rename; a deleted PDF shows the "PDF nicht gefunden" notice on the page, annotations stay editable. → tests in Task 2, manual check in Task 3.
3. **Password-protected or broken PDF**: import refuses with a notice, nothing is created or moved. → Task 4 step.
4. **Long PDF (100+ pages)**: import is instant (no rendering), scrolling renders only visible pages, memory stays bounded. → Task 3 step (cache bound) and manual check.
5. **Import twice / name clashes** ("Skript.pdf" already in the folder, notebook "Skript" exists): free names "Skript 2", nothing overwritten. → tests in Task 4.

---

### Task 1: Page model and sizes

**Files:** Modify `src/types.ts`, `src/utils/geometry.ts`, `src/engine/notebook-engine.ts`, `src/engine/stroke-renderer.ts`, every caller of `getPageDimensions` (`page-canvas.ts:217,298`, `page-thumbnail.ts:124,169`, `page-embed.ts:168`, `notebook-export.ts:58,97`). Test: `tests/pdf-pages.test.ts`.

**Interfaces — Produces:**
- `PageBackground = PagePattern | 'image' | 'pdf'`
- `NotebookPage.pdf?: PdfPageRef` with `export interface PdfPageRef { path: string; page: number }`; `NotebookPage.size?: PageDimensions`
- `pageDimensions(page: Pick<NotebookPage, 'format' | 'orientation' | 'size'>): PageDimensions` in `geometry.ts` (returns `size` when set, else `getPageDimensions(format, orientation)`)
- `pdfPageSize(view: [number, number, number, number], rotate: number): PageDimensions` in `geometry.ts` — `view` is the CropBox in pt; width/height swap for rotate 90/270; result in px (`/ 0.75`)
- `closestFormat(size: PageDimensions): { format: PageFormat; orientation: PageOrientation }`
- `NotebookEngine.createPage(format, orientation, background, group?, backgroundImage?, extra?: { pdf?: PdfPageRef; size?: PageDimensions })`
- `NotebookEngine.insertPdfPages(afterPageId: string | null, path: string, pages: { page: number; size: PageDimensions }[]): NotebookPage[]` — inserted after `afterPageId` (or appended), renumbered, background `'pdf'`, `format`/`orientation` from `closestFormat`

- [ ] **Step 1: Failing tests:** `pdfPageSize([0,0,595.5,842.25],0)` → `{width:794,height:1123}`; rotate 90 → `{width:1123,height:794}`; non-zero origin `[10,20,605.5,862.25]` gives the same as the first; `pageDimensions` prefers `size`; `insertPdfPages` after page 1 of a 3-page notebook gives pages `[p1, pdf1, pdf2, p2, p3]` with `pageNumber` 1..5; `duplicatePage` of a PDF page keeps `pdf` and `size`, own empty-copy semantics as today; new page via the existing "add page after current" path when current page has `size` gets the same `size`, background = default pattern, no `pdf`.
- [ ] **Step 2:** `npm test` → FAIL (exports missing).
- [ ] **Step 3:** Implement; replace all `getPageDimensions(page.format, page.orientation)` calls with `pageDimensions(page)`; `drawBackgroundPattern` draws nothing for `'pdf'` (white paper stays).
- [ ] **Step 4:** `npm test`, `npm run build` → pass.
- [ ] **Step 5:** Commit `feat: pages with PDF backgrounds and their own size`.

### Task 2: Keep PDF references right

**Files:** Create `src/pdf/pdf-references.ts`; modify `src/storage/notebook-store.ts`, `src/main.ts`, `src/ui/drawing-view.ts`. Test: `tests/pdf-references.test.ts` (extend `tests/helpers/fake-vault.ts` with `read`, `process`, `modify`).

**Interfaces — Produces:**
- `rewritePdfPaths(doc: NotebookDocument, oldPath: string, newPath: string): boolean` — rewrites `pdf.path` equal to `oldPath`, or starting with `oldPath + '/'` (folder rename); returns whether anything changed
- `NotebookStore.rewritePdfReferences(oldPath: string, newPath: string, skip?: Set<string>): Promise<number>` — for every notebook from `listNotebookFiles()` not in `skip`: `vault.process` that parses, rewrites, and returns the unchanged text when nothing matched; returns the number of notebooks changed
- Plugin: `vault.on('rename')` handler; for a `.pdf` file or a folder, calls `rewritePdfReferences(old, new, openNotebookPaths)`; each open `DrawingView` gets `onPdfRenamed(old, new)` which rewrites its in-memory document, saves, and re-renders affected pages.

- [ ] **Step 1: Failing tests:** file rename `Uni/a.pdf → Notebooks/IT/a.pdf` changes only notebooks referencing it (count 1 of 3, others' text byte-identical); folder rename `Notebooks/IT → Notebooks/ITS` rewrites `Notebooks/IT/a.pdf` to `Notebooks/ITS/a.pdf` but not `Notebooks/IT2/b.pdf`; notebooks in `skip` are untouched.
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3:** Implement; register the handler in `main.ts` `onload` with `this.registerEvent`.
- [ ] **Step 4:** `npm test`, `npm run build` → pass.
- [ ] **Step 5:** Commit `feat: follow renamed PDFs in every notebook`.

### Task 3: Show PDF pages

**Files:** Create `src/pdf/pdf-source.ts`; modify `src/main.ts` (one `PdfSource` per plugin), `src/engine/page-canvas.ts`, `src/engine/page-thumbnail.ts`, `src/ui/page-embed.ts`, `src/ui/page-settings-modal.ts`, i18n (types + 14 locales).

**Interfaces — Produces:**
- `class PdfSource { constructor(app: App); info(path: string): Promise<PdfInfo>; render(ref: PdfPageRef, scale: number): Promise<HTMLCanvasElement>; release(path: string): void; dispose(): void }` with `interface PdfInfo { pageCount: number; sizes: PageDimensions[] }` (sizes via `pdfPageSize(page.view, page.rotate)`); throws `PdfMissingError` when the file is not in the vault and `PdfLockedError` for password PDFs.
- Loading: `loadPdfJs()` once; `vault.readBinary` → `pdfjsLib.getDocument({ data })`; one document per path, kept until the last user calls `release`.
- Render cache: key `path#page@scale`, `scale` rounded to 1/8 steps (same rule as `PageCanvas.targetScale`); at most 12 canvases, least recently used dropped (`width = height = 0` on drop).
- i18n keys: `pdf_missing` (de: `PDF nicht gefunden:`), `page_bg_pdf` (de: `PDF-Seite`), `pdf_render_failed` (de: `PDF-Seite konnte nicht angezeigt werden.`).

- [ ] **Step 1:** Implement `PdfSource` (no unit test: PDF.js is not available in node; covered by the manual check).
- [ ] **Step 2: Page canvas.** For `background === 'pdf'`: when visible, request `render(ref, targetScale())` and keep the last canvas; draw it scaled to `cssWidth × cssHeight` under images and strokes; request only on visibility and on `updateResolution` (not during gestures, never from drawing); on `PdfMissingError` draw `pdf_missing` + path centred in grey; when the page becomes invisible, drop its canvas reference.
- [ ] **Step 3: Thumbnails and embeds** render with `scale = THUMB_WIDTH / width` (thumbnails) and the embed's width (embeds).
- [ ] **Step 4: Page settings modal:** on PDF pages, format and orientation dropdowns are disabled; background list adds `page_bg_pdf` (value `'pdf'`) only when `page.pdf` is set; picking a pattern keeps `pdf`/`size`.
- [ ] **Step 5:** `npm run build`, `npm test`, `npx eslint src` (no new warnings). Install into the vault; with a test notebook created by hand-editing a copy (one page `background:'pdf'`, `pdf:{path:'Notebooks/It Sicherheit.pdf',page:1}`, `size` from the PDF), the user checks: page shows the slide sharp at 100 % and 300 % after zoom ends; drawing on it stays smooth; sidebar thumbnail shows it; renaming the PDF in the explorer keeps it shown. Delete the test notebook afterwards.
- [ ] **Step 6:** Commit `feat: show PDF pages as page backgrounds`.

### Task 4: Import

**Files:** Create `src/pdf/pdf-import.ts`, `src/ui/pdf-import-modal.ts`; modify `src/storage/notebook-store.ts`, `src/ui/drawing-view.ts` (notebook menu item), `src/main.ts` (command `import-pdf`, `file-menu` item on `.pdf`), i18n. Test: `tests/pdf-import.test.ts`.

**Interfaces — Produces:**
- `NotebookStore.placePdf(source: { vaultFile: TFile } | { name: string; data: ArrayBuffer }, targetFolder: string): Promise<TFile>` — rules from Global Constraints; free names via `nameTaken` (`Skript 2.pdf`)
- `importTarget(open: { folderPath?: string } | null, pdfPath: string, rootPath: string): string` in `pdf-import.ts` — open view: its folder; else the PDF's folder if inside root, else root
- `importPdf(ctx, opts: { source; mode: 'new' | 'insert'; range: string; view?: DrawingView }): Promise<TFile>` — reads `PdfSource.info` first (fails before any file is created or moved), resolves the range with `parsePageRange` (empty = all), places the PDF, then creates the notebook (`createNewNotebookFile(pdfBasename, …, folder)`, free name) or calls `view.insertPdfPages` after the current page; opens the result.
- Modal: source buttons "Aus dem Vault" (`FuzzySuggestModal` over `.pdf` files) and "Vom Computer" (`<input type=file accept=.pdf>`); radio "Neues Notizbuch" / "In dieses Notizbuch einfügen" (second hidden without an open view); range field; Import button. Context menu skips the source step.
- i18n keys (de): `pdf_import` `PDF importieren`, `pdf_import_annotate` `Mit BetterNoteBooks beschriften`, `pdf_from_vault` `Aus dem Vault`, `pdf_from_computer` `Vom Computer`, `pdf_mode_new` `Neues Notizbuch`, `pdf_mode_insert` `In dieses Notizbuch einfügen`, `pdf_pages` `Seiten (leer = alle)`, `pdf_locked` `Dieses PDF ist passwortgeschützt und kann nicht importiert werden.`, `pdf_import_failed` `PDF konnte nicht importiert werden:`, `pdf_imported` `Seiten importiert:`.

- [ ] **Step 1: Failing tests** (fake vault): computer PDF `Skript.pdf` into `Notebooks/IT` that already has `Skript.pdf` → `Notebooks/IT/Skript 2.pdf`; vault PDF `Uni/Skript.pdf` → moved to `Notebooks/IT/Skript.pdf` via `renameFile`; vault PDF `Notebooks/Mathe/x.pdf` with target `Notebooks/IT` → stays; `importTarget` three cases; `parsePageRange('2-3', 5)` reused gives pages 2,3.
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3:** Implement store + `pdf-import.ts`; then modal, menu item, command and `file-menu` entry. `PdfLockedError` → `pdf_locked` notice; other errors → `pdf_import_failed` + message; nothing created or moved in both cases.
- [ ] **Step 4:** `npm test`, `npm run build`, `npx eslint src` → pass. Manual (user): import `It Sicherheit.pdf` via right-click as new notebook in its folder; import a PDF from the computer into an open notebook with range `1-2`; images, pen, shapes work on a PDF page. Remove test notebooks/PDFs afterwards.
- [ ] **Step 5:** Commit `feat: import PDFs as a new notebook or into the open one`.

### Task 5: Export onto the original pages

**Files:** `package.json` (dependency), create `src/export/pdf-merge.ts`; modify `src/export/notebook-export.ts`. Test: `tests/pdf-merge.test.ts` (fixtures built with pdf-lib in the test).

**Interfaces — Produces:**
- `annotationPlacement(crop: { x: number; y: number; width: number; height: number }, rotate: number): { x: number; y: number; rotate: number }` — origin and rotation (degrees CCW, pdf-lib `drawPage`) for the upright annotation page on the unrotated original:

  | rotate | x | y |
  |---|---|---|
  | 0 | crop.x | crop.y |
  | 90 | crop.x + crop.width | crop.y |
  | 180 | crop.x + crop.width | crop.y + crop.height |
  | 270 | crop.x | crop.y + crop.height |

  `rotate` in the result equals the page's `/Rotate`; `drawPage` width/height are the annotation page's displayed size.
- `mergeWithOriginals(annotations: Uint8Array, pages: NotebookPage[], readPdf: (path: string) => Promise<Uint8Array>): Promise<Uint8Array>` — output page i: PDF page → copy of original page `pages[i].pdf.page` with annotation page i embedded on top (clipped to the CropBox); other pages → annotation page i as is. Removes link annotations whose action is `/GoTo` or that have `/Dest`; keeps the rest. Each source PDF is loaded once.
- In `buildPdf`: PDF pages get no paper fill and no pattern in the annotation document; then `mergeWithOriginals` when any page has `pdf`. PNG export draws the PDF page via `PdfSource.render` before `drawWholePage`.

- [ ] **Step 1:** Add the library: try `@cantoo/pdf-lib` and `pdf-lib`, keep the one with the smaller `main.js` growth that passes Step 2's tests; record the choice and sizes in the ledger.
- [ ] **Step 2: Failing tests:** placement table above (4 cases); merge of a 2-page annotation doc with notebook pages `[pdf page 2 of a 3-page original (595×842 pt, MediaBox ≠ CropBox), plain A4]` → 2 output pages, first has the original's CropBox size and still contains the original's text operator (`Tj` in its content), second equals the annotation page size; an original with a URI link and a GoTo link keeps only the URI link; a `/Rotate 90` original keeps `/Rotate 90`.
- [ ] **Step 3:** `npm test` → FAIL.
- [ ] **Step 4:** Implement.
- [ ] **Step 5:** `npm test`, `npm run build`, `npx eslint src` → pass; report the `main.js` size before/after.
- [ ] **Step 6:** Manual (user): export the annotated `It Sicherheit` notebook as PDF; text in the PDF is selectable, ink sits where it was drawn; repeat with a rotated PDF. Remove test files afterwards.
- [ ] **Step 7:** Commit `feat: export PDF pages with the original page under the annotations`, open the PR.
