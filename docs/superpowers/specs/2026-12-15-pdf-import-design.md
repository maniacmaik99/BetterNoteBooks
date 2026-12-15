# PDF import and annotation — design

Status: approved pending user review, 2026-12-15. Release 1.7. Builds on notebook folders (PR #16).

## Intent

The user studies with lecture PDFs (slides, worksheets, scripts) and wants to write on them with the stylus in Obsidian, on a laptop without a GPU. Annotated PDFs are reread in Obsidian and also handed in as submissions, so the exported PDF must carry the handwriting and look clean.

## Goals

- Import a PDF either as a **new notebook** or **into the open notebook** (the user's choice in the import dialog).
- Every imported PDF page becomes a notebook page whose background is that PDF page. Everything a page already supports works on top: pen, highlighter, eraser, shapes, lasso, images (insert, move, crop, lock).
- Pages keep the PDF page's size and orientation (slides stay landscape).
- PDF export keeps the original PDF pages as they are (text stays selectable and searchable, sharp, small files) with the annotations drawn on top as vectors.
- Smooth on CPU-only laptops, also for long PDFs.

## Non-goals

- Handwriting search / OCR (the user does not want it).
- Editing the PDF's own content (text, forms, links, its existing annotations).
- Keeping the imported pages in sync with later changes to the PDF file: the notebook points at the file, and if the file is replaced, pages show the new content (not reconciled further).

## Anti-goals

- Copying PDF pages into the notebook file as images (bloats `.bnp` files and the user's sync).
- Anything that breaks vault sync (remotely-secure to the user's own server) or needs plugin-private storage: the PDF is a normal vault file next to the notebook.
- Slow writing on PDF pages (the PDF must never be re-rendered while drawing).

## Constraints

- Obsidian plugin, TypeScript, esbuild single `main.js`; must keep working on mobile (Obsidian mobile also provides `loadPdfJs`).
- Rendering via Obsidian's bundled PDF.js (`loadPdfJs()` from `obsidian`); no second copy of PDF.js in the bundle.
- Every new UI text in all 14 locales.
- Folders: an imported PDF and its notebook live in the chosen notebook folder.

## Approaches (export)

1. **Raster:** render each PDF page to an image at ~200 dpi and put it under the vector annotations with the existing PDF writer. No new dependency, but text is no longer selectable, slightly softer, and files grow to roughly 10–15 MB for 40 slides.
2. **Keep the original pages (chosen by the user).** Use `pdf-lib` to copy the original pages into the output and lay the annotations on top as vectors. Selectable text, sharp, small files; costs about 500 KB of bundle size (today ~675 KB).

Display has one sensible way: render with Obsidian's PDF.js into a cached bitmap per page, at the page's current zoom resolution.

## Design

### Data model

- `PageBackground` gains `'pdf'`.
- `NotebookPage` gains `pdf?: { path: string; page: number }` (vault path of the PDF, 1-based page number) and `size?: { width: number; height: number }` (CSS px at 96 dpi; when set, it overrides `format`/`orientation` for the page's dimensions).
- `getPageDimensions` (or a new `pageDimensions(page)`) returns `size` when present. PDF points convert as `px = pt / 0.75`, using the page's rotated (displayed) size.
- Pages created from a PDF keep `format`/`orientation` set to the closest values for code that still reads them.

### Import

- Entry points: a toolbar/notebook-menu item "PDF importieren…", a command, and the file explorer's context menu on a `.pdf` ("Mit BetterNoteBooks beschriften").
- Source: a PDF from the vault (fuzzy picker) or from the computer (file dialog). A PDF from the computer is copied into the target folder (free name if taken: "Skript 2.pdf"). A vault PDF outside the notebooks folder is **moved** into the target folder with `fileManager.renameFile` (the user's choice, so a module's PDF and notebooks sit together; Obsidian updates links to it in other notes). A vault PDF that is already somewhere inside the notebooks folder stays where it is (it is already filed, and other notebooks may use it).
- Dialog: "Neues Notizbuch" or "In dieses Notizbuch einfügen", plus a page range field (`1-3, 5`, same parser as export; empty = all pages).
- New notebook: named after the PDF (free name if taken), created in the current folder, one page per selected PDF page.
- Insert: pages go after the current page, in PDF order.
- Import stores references only; no rendering happens at import time beyond reading page count and sizes.

### Display

- A PDF page's background is drawn from a cached bitmap rendered with PDF.js at `zoom × devicePixelRatio` (same resolution rule and debounce as the existing adaptive canvas resolution). While zooming, the old bitmap is scaled; re-rendering happens when the gesture ends.
- Only pages near the viewport are rendered; bitmaps of pages far away are dropped (memory bound for long PDFs). One loaded PDF document is shared by all its pages; it is released when the view closes.
- Drawing never triggers a PDF re-render.
- Thumbnails in the sidebar and page embeds in notes show the PDF page too (low-resolution render).
- Missing PDF (deleted, renamed outside Obsidian, not yet synced): the page shows a plain background with a short notice on the page ("PDF nicht gefunden: <path>"); annotations stay visible and editable.
- Renaming or moving a PDF inside Obsidian (by the import, the file explorer or a folder rename) updates `pdf.path` in **every** notebook that references it: the plugin listens to the vault `rename` event, and for a `.pdf` (or a folder containing PDFs) rewrites the references in all notebooks below the notebooks folder; open views update their in-memory document too. Notebooks are only rewritten when they actually reference the old path.

### Export

- PDF export: build the annotation layer with the existing `PdfDocument` writer (PDF pages get no paper pattern and no background), then with `pdf-lib`: for each exported page that has a PDF background, copy the original page and draw the annotation page on top as an embedded page; pages without a PDF background are taken from the annotation document as they are. Page order follows the export selection.
- PNG export: render the PDF page as the background, then the annotations, at the existing PNG export resolution.
- "With paper lines" does not apply to PDF pages.

### Rules settled after the builder check (designer's calls)

- **Editing a PDF page** (page settings modal): format and orientation are fixed by the PDF and shown disabled. The background list offers "PDF-Seite" plus the patterns; choosing a pattern keeps `pdf` and `size` stored, so the user can switch back to the PDF.
- **Duplicating a PDF page** references the same PDF page again (a copy with its own annotations).
- **"+ neue Seite" after a PDF page** creates a blank page with the same size as that page and the default pattern (room for notes next to a slide, as in GoodNotes).
- **Mixed page sizes** in one notebook already work today (pages can differ in format and orientation; the zoom controller fits the widest page). PDF pages use the same layout.
- **Page box:** a PDF page is shown and exported by its CropBox (what PDF viewers show), with its `/Rotate` applied. The annotation layer is placed on the CropBox of the rotated page in the export, so ink lands exactly where it was drawn.
- **Ink past the page edge** is clipped to the page, as on screen today.
- **The PDF's own annotations and links:** shown as PDF.js renders them (appearance streams). In the export they are kept, except links that jump inside the original document (`/Dest`, `/GoTo` actions), which are removed because their targets no longer match.
- **Import without an open notebook** (file explorer context menu): a new notebook goes into the PDF's folder when that folder is inside the notebooks folder, otherwise into the notebooks folder itself.

## Left to the builder

- `pdf-lib` vs. its maintained fork `@cantoo/pdf-lib` (pick the one with the smaller bundle that copies and embeds pages correctly; record the choice).
- Exact cache sizes and how far around the viewport pages are rendered.
- How the import dialog looks (follow the export modal's style).
- Handling of encrypted/password PDFs: refuse with a notice.
