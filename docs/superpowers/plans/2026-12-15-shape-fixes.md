# Shape Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Reliable shape selection, floating bars that stay in view, and editable ellipses.

**Architecture:** Pure helpers in `src/utils`, used by `page-canvas.ts`:
- `geometry.ts`: curve points and ellipse hit-test.
- `ellipse-edit.ts`: radius edits.
- `floating-bar.ts`: bar placement.

**Tech Stack:** TypeScript, node:test + tsx.

**Spec:** docs/superpowers/specs/2026-12-15-shape-fixes-design.md

## Global Constraints
- Circle snap ratio 0.08; recognizer round ratio 0.10; minimum radius 8.
- Line is curved when the mid handle is at least 4 px from the chord middle; control point = 2*mid - chordMid (as the renderer does).
- Bar margin 14 screen px, gap 14 screen px; page px = screen px / zoom.

## Review Focus
- An ellipse whose radius handle is dragged across the centre (negative distance) must still have a positive radius.
- A bar wider than the visible area must be centred in the view, not thrown to one side.
- A shape taller than the view: the bar must still be visible.
- Embeds and views without a scroll container: fall back to the page.
- Deselecting by tapping empty space with the finger must still not start drawing.

### Task 1: Hit-testing along curves and ellipses
**Files:** `src/utils/geometry.ts`, `tests/geometry.test.ts`
- Produces: `lineShapePoints(start, mid|undefined, end, segments = 24): {x,y}[]`
- `isPointNearStroke`:
  - The line branch tests segments of `lineShapePoints`.
  - The circle branch tests `(dx/(rx+t))² + (dy/(ry+t))² <= 1`.
- Tests:
  - A tap on a strongly curved line at t=0.25 hits. It misses before the fix.
  - A point inside the ellipse width but outside its height misses.

### Task 2: Ellipse editing and recognizer
**Files:** create `src/utils/ellipse-edit.ts`; modify `src/utils/shape-recognizer.ts`, `src/engine/page-canvas.ts`; test `tests/ellipse-edit.test.ts`, `tests/shape-recognizer.test.ts`
- Produces:
  - `snapCircle(rx, ry): {rx, ry}`
  - `setEllipseRadii(shape, rx, ry)`, which writes the radii and both radius handles.
  - `dragEllipseHandle(shape, handleId, x, y)`
  - `scaleEllipse(shape, rx0, ry0, factor)`
- Tests:
  - Dragging `h_rad_x` changes `radiusX` only.
  - A drag across the centre gives a positive radius.
  - Within 8 % it snaps round.
  - Scaling keeps the ratio.
  - The recognizer keeps a 15 %-ellipse and rounds a 5 % one.

### Task 3: Floating bar placement
**Files:** create `src/utils/floating-bar.ts`; modify `src/engine/page-canvas.ts`, `src/ui/drawing-view.ts`; test `tests/floating-bar.test.ts`
- Produces: `placeFloatingBar({box, barWidth, barHeight, visible, margin, gap}): {x, y, below}`. All values are in page px; `visible` is the page ∩ viewport.
- Tests:
  - The bar goes above when there is room, and below when the visible top is too close.
  - It is clamped left and right inside the visible area.
  - A bar wider than the view is centred in the view.
  - When neither above nor below fits, the bar is pinned at the visible top.
- `PageCanvas.refreshFloatingBars()` is called from the view's scroll handler.

### Task 4: A tap on another shape selects it
**Files:** `src/engine/page-canvas.ts`
- After deselecting, a finger tap returns only if no other unlocked shape is hit.
- Ruling: no unit test (PageCanvas needs a DOM); verified by the user in Obsidian.
