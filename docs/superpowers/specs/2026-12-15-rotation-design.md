# Rotating shapes, images and lasso selections

## Intent
The user wants to rotate shapes and images "like in GoodNotes", and to add it to the shape-fix push (branch `fix/shapes`).
- They chose approach C: a rotate handle on a single shape or image, plus rotation of a lasso selection.
- The rotate button sits centred above the object and turns with it.

## Goals
- A selected shape shows a round rotate button (lucide `rotate-cw`) centred above it, in the object's own frame. The same holds for an image whose bar is open, and for a lasso selection.
- Dragging the button rotates the object around its centre.
  - The button follows the drag.
  - It snaps to multiples of 45° when within 4°.
  - A small label shows the angle while dragging.
- Each finished rotation is one undo step.
- Rotation shows everywhere the object is drawn or hit:
  - page canvas, thumbnails and embeds (`page-thumbnail.ts`), PNG export and PDF export (`pdf-writer.ts`);
  - tap hit-testing, the eraser and lasso selection;
  - bounding boxes and redraw regions, and the floating bars.
- Rotated objects stay editable:
  - Shape handles work in the shape's own frame: a rotated rectangle keeps its corner and edge handles; a rotated ellipse keeps its width and height handles.
  - Images can still be moved, resized (the bottom-right handle, in the image's frame) and cropped (crop modal, the rotation is kept).

## Non-goals
- Rotating freehand ink on its own: only through the lasso.
- Skew.
- Rotation by typed angle.
- Rotating the page.

## Anti-goals
- Objects must not jump or drift on rotate, on release, or when a handle is dragged afterwards.
- Old notebooks must open unchanged.

## Approaches considered
- **A:** handle on the single object only.
- **B:** lasso only.
- **C (chosen):** both.

## Data model (builder's call, recorded)
- `GeometricShape.rotation?: number` and `PageImage.rotation?: number`, in radians, clockwise in page coordinates (canvas `rotate()` sense). Missing means 0.
- **Shape handles stay in world (page) coordinates.** Rotating a shape rotates all its handles (and `center`) around the shape centre and adds the angle to `rotation`.
  - For lines, triangles and polygons, `rotation` is only the frame used to place the rotate button and the bar. Their outline comes from the handles.
  - For rectangles and ellipses it is also the frame in which handle drags are computed:
    1. Transform the handles and the pointer into the local frame (rotate by -rotation about the shape centre).
    2. Run the existing axis-aligned logic (rectangle corner/edge logic, `dragEllipseHandle`).
    3. Transform back.
  - Ellipses render with `ctx.ellipse(..., rotation)`.
  - **Shape centre:** `center` for circles, otherwise the centre of the handles' bounding box in the local frame.
- **Images keep `x, y, width, height` as the unrotated box.** `rotation` turns it around the box centre.
  - Resizing keeps the world position of the image's local top-left corner fixed.
  - Moving translates.
  - Old plugin versions ignore the field and show the image unrotated.

## Lasso
- The selection box gets the same rotate button, centred above it.
- While dragging, the box and the selection turn live:
  - freehand points are rotated about the selection centre;
  - shapes rotate as above;
  - images rotate their centre about the selection centre and add to `rotation`.
- **On release**, the selection box re-fits to the new axis-aligned bounds, with the button above it. This is a builder's call: it keeps lasso scaling axis-aligned and simple.
- **Lasso scaling of rotated objects** (non-uniform sx, sy):
  - The centre moves by sx, sy.
  - The size scales uniformly by √(sx·sy), so rotated rectangles and ellipses stay rectangles and ellipses.
  - Unrotated objects scale as today.

## Constraints
- Keep the no-GPU performance goal: no per-frame full redraws; use region redraws (rotated bounds).
- All UI text goes through i18n in 14 locales.
- One undo step per gesture.

## Left to the builder
- The exact button offset (about 28 screen px above the top edge, constant on screen via `--bnb-ui-scale`).
- The look of the angle label.
- The file split.

## Calls settled after the builder check
- **Cropping a rotated image** keeps the world position of the local top-left corner, as resizing does.
- **The lasso angle label and snapping** are relative to the start of the drag. A single object shows its absolute angle.
- **The shape centre for lines, triangles and polygons** is the centre of the handles' bounds in the local frame. It does not move under rotation, so a later handle drag does not drift.
