# Bild-Menü und Bild-Ebene Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Long-pressing an image opens its menu (lock, front/back, crop, delete); an image can lie above the ink.

**Architecture:** `PageImage.layer?: 'front'`; one helper splits a page's images into behind/front, used by the three drawing paths (page canvas, `drawWholePage`, `drawPdfPage`). A small timer-injected `LongPress` detector drives the menu on image wrappers and, for locked images, on finger touches on the canvas.

**Tech Stack:** TypeScript, Obsidian API, node:test + tsx.

**Spec:** docs/superpowers/specs/2026-12-15-image-menu-design.md

## Global Constraints
- Long press: 500 ms (`RADIAL_LONG_PRESS_MS`), movement over 10 px (`RADIAL_LONG_PRESS_SLOP`) cancels.
- Missing `layer` = behind the ink; existing notebooks unchanged.
- Front images cover highlighter, pen and shapes everywhere: page, thumbnails, embeds, PNG and PDF export.
- New texts in all 14 locales.

## Review Focus
- Locked image + pen: pen keeps writing (no menu), shape hold-recognition unaffected.
- Locked image + finger long press: image menu, not the radial menu; elsewhere the radial menu still opens.
- Unlocked image: drag started before 500 ms never opens the menu; the menu never leaves a drag/edit half-open (no empty undo step).
- Partial redraws (erasing, drawing near a front image) keep the front image on top.
- Lasso-moved/copied images keep their layer.

---

### Task 1: Image layer in all drawing paths

**Files:**
- Modify: `src/types.ts` (PageImage), `src/engine/page-canvas.ts` (redrawRegion image/stroke loop), `src/engine/page-thumbnail.ts` (`drawWholePage`), `src/export/notebook-export.ts` (`drawPdfPage`, `buildPdf` placed list)
- Create: `src/utils/image-layers.ts`
- Test: `tests/image-layers.test.ts`

**Interfaces:**
- Produces: `PageImage.layer?: 'front'`; `splitImageLayers<T extends { layer?: 'front' }>(images: T[]): { behind: T[]; front: T[] }` (order kept).

- [ ] Step 1: tests — `splitImageLayers` keeps order and splits; `drawPdfPage` with a recording `PdfPage` proxy: a behind image's `drawImage` comes before the first stroke call, a front image's after the last; same for `drawWholePage` with a recording ctx proxy (`canvas: {width,height}`).
- [ ] Step 2: run `npm test` — FAIL (module missing / order wrong).
- [ ] Step 3: implement; in `drawPdfPage` the `images` list entries carry `at.layer`.
- [ ] Step 4: `npm test` PASS, `npm run build`, lint no new warnings.
- [ ] Step 5: commit `feat: images can lie above the ink`.

### Task 2: Long-press image menu

**Files:**
- Create: `src/engine/long-press.ts`
- Modify: `src/engine/page-canvas.ts` (`buildImageMenu`, `renderImages`/`attachImageInteractions`, `trackTouchDown`), i18n locales (`img_to_front`, `img_to_back`)
- Test: `tests/long-press.test.ts`

**Interfaces:**
- Produces: `class LongPress { constructor(onFire: (x: number, y: number) => void, timers?: { set(fn: () => void, ms: number): number; clear(id: number): void }); down(id: number, x: number, y: number): void; move(id: number, x: number, y: number): void; up(id: number): void; cancel(): void }` — fires once after 500 ms if the pointer stayed within 10 px.
- `buildImageMenu` gains "In den Vordergrund"/"In den Hintergrund" (icons `bring-to-front`/`send-to-back`) toggling `layer` via `editImage` (one undo step).

- [ ] Step 1: tests — fires after 500 ms without movement; not after 11 px movement; not after up; second pointer is ignored while one is down; fires once.
- [ ] Step 2: run — FAIL (module missing).
- [ ] Step 3: implement `LongPress`; wire: unlocked wrapper pointerdown → `down`, pointermove → `move` (a drag beyond the slop cancels), pointerup/cancel → `up`; on fire: end the drag without an edit (`mode = 'none'`, release capture) and show `buildImageMenu` at the point. Locked images: in `trackTouchDown`, if a finger lands on `findImageAt` with `isLocked`, the timer opens the image menu instead of the radial menu (cancel any started stroke). Pen on locked images unchanged.
- [ ] Step 4: `npm test` PASS, build, lint; i18n test passes for all locales.
- [ ] Step 5: commit `feat: long-press an image for its menu, with front/back`.
