# Shape fixes: selection, floating bar placement, ellipses

## Why
Reported by the user while testing:
- Tapping a line sometimes shows no bar.
- The bar slides out of view at the top, left or right.
- Circles can only be perfectly round; ellipses are not possible.

## Causes found
1. With a shape selected, a finger tap on another shape only deselects; a second tap is needed.
2. Curved lines are hit-tested as two straight pieces through the mid handle. The drawn quadratic curve lies up to about 18 px away, so taps (and the eraser) miss.
3. The bar is clamped to the page, not to the visible part of the scroll container. Zoomed or scrolled, it lands outside the view.
4. Every radius handle drag and draw-and-hold sets radiusX = radiusY. The recognizer makes shapes round below 22 % difference. Hit-testing uses radiusX only.

## Design (approved)
- A tap on another shape selects it directly.
- Curved lines are hit-tested along the real curve.
- Floating bars (shape and image) stay inside the visible area on all four sides:
  - The bar sits above the shape, below it if there is no room above.
  - If neither fits, it is pinned at the top of the view.
  - The bar follows on scroll.
- Ellipses:
  - The right handle sets the width only, the bottom handle the height only.
  - Under 8 % difference the shape snaps to a circle.
  - Draw-and-hold scales and keeps the proportions.
  - The recognizer rounds only below 10 % difference.
  - Hit-testing uses the real ellipse.

## Non-goals
- Rotated ellipses.

## Approaches
Fixing in place versus a new ellipse shape type: we use the existing `circle` type, which already carries `radiusX` and `radiusY` and renders ellipses. No data migration is needed.
