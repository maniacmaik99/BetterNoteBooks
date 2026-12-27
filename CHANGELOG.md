# Changelog

All notable changes to BetterNoteBooks. Releases: https://github.com/maniacmaik99/BetterNoteBooks/releases

## 1.12.0

- **Angles snap** – held lines (pen, highlighter, shape tool and study tape), line ends, the corners of triangles, polygons and diamonds, and everything you rotate snap to round angles when you come within a few degrees; all other angles stay free. The magnet in the toolbar switches it on and off, and its menu sets the step (15°, 30°, 45° or 90°) and the catch range.
- **Angle display** – while you drag a line end or a corner, its angle shows next to the pen. Can be switched off in the same menu.
- **Moving lines** – a selected line has a handle that moves it as a whole. Its ends still stretch it, its middle only bends it. Rotating a straight line now snaps to the slope of the line itself.

## 1.11.0

- **Study tape** – cover answers with strips of pastel tape and tap a strip to look underneath; a button above the page uncovers or covers all. You can write on the tape: the writing hides with it, and the eraser takes only what you see. An uncovered strip stays visible as a tint under the writing. It is in the toolbar and in the radial menu. Two widths, your own colours, and a bar (long press or right click) to recolour, clear or delete a strip. Pages embedded in Obsidian notes and exported as PDF or image show without tape; "Include tape" in the export dialog keeps it.
- **Damaged files are never overwritten** – a notebook cut off by a sync, or with a conflict marker in it, used to open as an empty notebook that was then saved over the file. Now a message says that it cannot be read, the file stays as it is, and the notebook comes back as soon as the file is whole again. Single damaged entries are repaired instead of making the whole notebook unreadable.
- **No contact with the internet** – picture addresses in a notebook that point outside the vault are not loaded. Names and folders from a file cannot lead outside the export or notebooks folder.
- **Pictures and lasso** – a resting hand or a second finger no longer disturbs a loop, a drag or undo; a drag ends when its release got lost; small drawings and dots can be moved; long loops on full pages are fast.
- **Fingers** – the pen writes at once after a pinch, and dragging a picture no longer scrolls the page as well. With "pen only", a finger on a picture scrolls.
- **Own windows** – tool options and the colour row work when a notebook is in a window of its own.
- **Shapes** – a shape held with a trembling pen keeps its form and size, short lines and small circles are recognised, dragging the end of a straight line keeps it straight, diamonds and trapezoids are edited corner by corner, and a hand resting on the page no longer moves a handle.
- **Undo** – undoing while you still erase or drag no longer mixes up the history. Touching a handle or just opening "Edit shape" leaves no empty step.
- **Text boxes** – italic text right before bold text survives copy and paste.

## 1.10.0

- **Excerpts in notes** – circle a part of a page with the lasso and choose "Embed in note": the link shows just that part in a Markdown note, without the paper's lines. A frame on the page shows what the note displays; it moves together with its contents, can be resized, renamed and removed, and the lasso menu can hide the frames while you write. Links stay valid when you reorder pages.
- **PDF export of notes** – embedded pages further down in a note were blank in Obsidian's PDF export. They are now always drawn, and a page is no longer cut across two sheets.
- **Lasso** – lines, triangles and very short strokes are selected when most of them is inside the loop; before, every end or corner had to be inside.
- **Tablets** – dragging a selection box, a handle or an excerpt frame to the right with a finger no longer opens Obsidian's sidebar. Swiping beside the page still does.
- **Action bars in narrow panes** – the lasso's action bar stays inside the visible page and wraps into rows; next to a note in split view its buttons were cut off. With "stylus only" off, a finger drags the selection box instead of scrolling.

## 1.9.1

- **Every language, everywhere** – the crop dialog, the "Edit shape" dialog, the pen diagnostics, the size slot menu, new notebook names ("New notebook") and copied pages ("… (copy)") showed German text in every language. A new test fails on any typed-in text outside the translations.
- **Page settings: cancel means cancel** – closing the page settings without "Apply" used to keep the changes half-applied (not shown, but saved later). Now nothing changes until you apply.
- **Duplicated pages** appear right after their original instead of at the end; an untitled page gives an untitled copy.
- **Sidebar** marks the active page again after you delete a page.
- **Rename notebook** dialog is titled "Rename notebook" (it said "Rename page").
- **Open notebook from vault** shows a list to choose from (it silently opened the newest notebook).
- **Lasso filter** has a row for text boxes. Switching off any other row (for example the highlighter) no longer drops every text box from the selection.
- **Image resizing** keeps the picture's proportions at the smallest size too (a wide image was squeezed to 50 × 30).
- **Pen diagnostics** – its close button no longer slips away from under the pointer while you click it.
- **Settings apply at once** – "Stylus only" and "Zoom-adaptive stroke width" now take effect in open notebooks, without reopening them.
- **Checks for every function** – `scripts/demo/function-check.mjs` uses every function once in Obsidian (desktop and iPad mode) and checks the result; `scripts/demo/features.mjs` lists every function with its checks, and a test fails when a command, menu entry, button, dialog, setting or shortcut has none.
- **Long press works every time** – holding a finger still opened the radial menu only once after loading. The finger was lifted over the menu, so the page never noticed it was gone, and counted every later long press as a second finger. Lifted fingers are now noticed anywhere in the window. This also stops the page from wrongly assuming a resting hand after the menu was used.
- **Selected options visible again** – in the pen, highlighter, eraser and shape menus you can see again which line style, smoothing and eraser mode is chosen. A broad button reset had wiped the highlight. A new test checks every selected state in the stylesheet against such resets, and the UI check script now opens every menu and fails when a selected option looks like the others.
- **Right mouse button** – a right click on an empty spot of the page opens the radial tool menu, like the pen's side button. In the settings it can hold the eraser, highlighter or lasso instead, or do nothing. Images, shapes and a lasso selection keep their own right-click menu. The settings now explain every way to open the radial menu (on iPad the Apple Pencil's double tap and squeeze never reach plugins).
- **Toolbar rows** – the toolbar now switches to two rows exactly when its buttons no longer fit side by side, instead of at a fixed window width. Icons no longer overlap just above that width (most visible on iPad), and switching tools no longer moves any button: the stroke widths keep their place (invisible) for text and lasso. The save status no longer shifts the page and zoom buttons on every save.
- **iPad menus** – the text box format bar, font size list, Design menu, Text tool menu and the lasso, shape and image bars look like on desktop again on iPad (Obsidian's mobile field styles had stretched the size field and pushed the bar's buttons past its edge).

## 1.9.0

- **Text boxes** – a new Text tool adds formatted text anywhere on a page. Format the selected text like in a word processor (font, size in pt, colour, highlight, bold, italic, underline, strikethrough), use headings, bulleted and numbered lists and checklists, and type Markdown shortcuts such as `# `, `- `, `- [ ] ` and `**bold**`.
- **Box designs** – seven presets (plain, note, key point, task, warning, quote, card) plus your own corners, border, background and padding; boxes can sit in front of or behind the ink and can be locked.
- **Callouts** – the Design menu's Type dropdown turns a box into a callout like in Obsidian (note, key point, important, tip, question, example, warning, quote): a header with icon and title (your own or the type's name), a coloured accent bar and a light background.
- **Lasso and export** – the lasso moves, resizes, copies and deletes text boxes, and they appear in PDF and PNG export (rendered sharply in the PDF, not selectable).
- **iPad toolbar** – the toolbar icons show again on iPad (they still worked when tapped, but Obsidian's tablet button padding had squeezed them to nothing).

## 1.8.1

- **License** – the repository's license file now says MIT, like the README (it still held the sample plugin's 0BSD text, which the plugin directory showed).
- **Plugin directory review** – fixes the findings of the automated review: no unused variables, no runtime `atob` (images decode with Obsidian's own helper), and the toolbar no longer uses a CSS property flagged as only partly supported.

## 1.8.0

- **Rotate shapes, images and selections** – a round ↻ button sits centred above a selected shape, an image (long-press it) or a lasso selection and turns with it. It snaps to 45° steps and shows the angle while you drag. Rotated objects stay fully editable (handles, resize, crop), and rotation shows in thumbnails, embeds and PDF/PNG export.
- **Image bar** – long-press an image for a bar like the shape bar: lock/unlock, bring in front of the ink or send behind it, crop, delete.
- **Ellipses** – the side handle changes only the width and the bottom handle only the height; close to round, the shape snaps back to a perfect circle.
- **Shape fixes** – tapping another shape selects it directly, bent lines react along their whole curve and leave no fragments when reshaped, and floating bars stay inside the visible area on every side, also while scrolling.

## 1.7.0

- **Annotate PDFs** – import a PDF from the vault or your computer (command, notebook menu, or right-click a PDF → *Annotate with BetterNoteBooks*) as a new notebook or after the current page, all pages or a selection such as `1-3, 5`. Pages stay sharp at every zoom and render only when visible, never while you write.
- **Export with the original** – PDF export keeps the original page with its selectable text and puts your notes on top, so you can hand in annotated worksheets directly. PNG export shows the PDF too.
- **PDFs follow renames** – renaming or moving a PDF updates every notebook that uses it.
- **Folders** – sort notebooks into folders (e.g. one per module): create, rename, delete, move notebooks between folders, delete notebooks.
- **Keyboard undo** – Ctrl+Z undoes, Ctrl+Shift+Z / Ctrl+Y redoes in notebooks.

## 1.6.1

- **Reliable pinch zoom on touchscreens** – zooming with two fingers no longer jumps, and palm rejection no longer mistakes every finger for a palm on devices that report one fixed contact size.
- **Menus stay the same size when zooming** – the bars above shapes, lines and selections, the handles and the image buttons keep their size on screen at every zoom level.

## 1.6.0

- **Export as PDF or PNG** – the whole notebook, the current page or a selection such as `1-3, 5`, with or without paper lines. Handwriting stays sharp in the PDF at any zoom. On desktop you choose where to save; on mobile the file is saved next to the notebook.
- **New page templates** – Cornell notes, music staves and a weekly planner.
- **Your own paper** – use any image from your vault as the page background.

## 1.5.1

- **All 14 languages are complete** – menus, settings and messages no longer fall back to English. Found a wrong or odd translation? Please [open an issue](https://github.com/maniacmaik99/BetterNoteBooks/issues).
- Page titles in the sidebar have more room next to the thumbnails.

## 1.5.0

- **Embed notebook pages in notes** – `![[Notebook.bnp#2]]` shows page 2 inside any note. Copy the link from the page's link button or right-click menu in the sidebar.
- Embeds update when the notebook changes and are only drawn while visible. Click one to open the notebook at that page.
- Pages can also be referenced by title, and `|400` limits the width.

## 1.4.0

- **Page thumbnails** in the sidebar. They are drawn lazily while visible and idle, so they cost nothing while writing.
- **Images as vault files** – images are saved in your attachment folder instead of inside the notebook. Notebooks stay small and sync faster; existing notebooks are converted on their next save.

## 1.3.0

- **Radial menu** – a pie menu for tools, colors, undo and redo. Open it with a pen button, a finger long-press, a command or the floating button.
- **Pen button mapping** – map the side button and eraser end to the radial menu, eraser, highlighter or lasso. A detector in the settings shows how your pen reports its buttons.
- **Hideable toolbar** – hide the toolbar completely for a distraction-free page.
- **Pen diagnostics** command to see raw pen input.

## 1.2.0

### ⚡ Runs smoothly without a GPU
- Canvas resolution is capped by a pixel budget instead of growing with zoom. New **Rendering quality** setting: Performance / Balanced / Quality.
- Pages outside the viewport release their memory; nearby pages render ahead of time.
- The stroke you are drawing lives on a small live layer, so the page is no longer copied on every pen movement.
- Redraws are limited to the changed area and batched once per frame (eraser, lasso, shape handles, images).
- Zooming with the mouse wheel or trackpad re-renders pages only after the gesture ends. Large inserted images are downscaled.

### ↩️ Reliable undo & redo
- Everything is undoable now: precision eraser, lasso move/scale/color/delete/paste, shape edits, image move/lock/crop, adding and deleting pages.
- No more duplicate stroke pieces after undoing the precision eraser.

### ✍️ Ink
- Pressure-sensitive pen width (stylus only) and input smoothing. The smoothing, pressure, shape recognition and hold-duration settings now actually take effect.
- The eraser no longer skips strokes on fast movements and can cut long straight segments.
- Highlighter opacity no longer changes the pen.

### 🎨 New interface
- Calm, theme-native design: follows your Obsidian theme and accent color, flat buttons even under themes that style all buttons.
- Toolbar in three areas (notebook · pen case · pages & view); on narrow panes the pen case moves to its own row instead of a scrollbar.
- Sidebar styled like Obsidian's file list.
- Right-to-left languages mirror correctly (sidebar side, tool order, directional icons, popovers).

### 🐞 More fixes
- Locking, cropping and deleting images sometimes did nothing.
- Pinch/pan was applied twice on touchscreens; deleting the last page broke its canvas; the save indicator now shows the real save state; a listener leak on toolbar re-render.


## 1.1.1

### 🖌️ Smooth Vector Inking & Zero Beading
- **Continuous Bézier Rendering**: Completely eliminated the "caterpillar / bead" artifact and stepped thickness jumps on pen strokes. Strokes now draw as flawless, unified vector paths.
- **120 FPS Buttery Smooth**: Non-destructive offscreen snapshotting provides lightning-fast, zero-lag inking even during rapid handwriting or scribbles.

### 🎛️ Direct Tool Popover Cards
- **Direct & Unnested UI**: Clicking the dropdown arrow (`▾`) or active tool button opens a clean, modern Popover Card (Pen, Highlighter, Eraser, Shapes, Lasso) without intermediate context menus.
- **Bespoke Vector SVG Line Previews**: Replaced generic icons with crisp, custom SVG line style previews (Solid, Dashed, Dotted) that glow with your active Obsidian theme accent color.

### 📏 Real-Time Dashed & Dotted Vector Lines
- **Live In-Progress Drawing**: Dashed and dotted styles now render in real time as you drag your stylus across all drawing tools (Pen, Highlighter, Shapes), without requiring gesture-holds.

### 🖍️ Non-Destructive Live Highlighter
- **No Dark Overlap Stacking**: Solved the issue where rapid highlighter dragging caused overlapping caps in multiply mode to compound into black. Highlighters remain luminous, translucent, and uniform throughout the entire stroke.
- **Full Settings Integration**: Added opacity controls (100%, 75%, 50%) and line style options to the Highlighter popover card.

### 🧪 Comprehensive Quality & Test Suite
- Added 53 comprehensive unit tests covering the notebook engine, spatial geometry, Ramer-Douglas-Peucker shape recognition, and lasso math.
- 0 lint errors, 100% Obsidian Developer Policy compliance.


## 1.1.0

### 🌐 Internationalization & RTL
- Added support for 14 languages with automatic locale detection and instant live language switching.
- Complete Right-to-Left (RTL) UI mirroring for Arabic, Urdu, Kurdish Sorani, and Southern Kurdish.
- Reading-direction marquee ticker animations that smoothly reveal overlong text on hover.
- Dynamic page title localization for clean display in every language.

### 🧲 Advanced Lasso Tool
- Freehand and rectangular selection modes with selective filtering (pen, highlighter, shapes, images).
- Floating action bar for instant color changing, duplicating, clipboard copying, pasting, and deletion.

### 🎨 Color Carousel & Toolbar Optimization
- Replaced overflowing color tracks with a compact, scrollable horizontal slider carousel.
- Clean navigation chevrons and custom color dialog with curated swatches, hex inputs, and eyedropper.

### ✏️ Quick Size Slots & Anthracite Eraser
- Dual quick-switch size slots for pen, highlighter, shapes, and eraser.
- Click or right-click size slots to open instant adjustment popovers.
- Fixed eraser cursor to only show when actively drawing/erasing, styled with an elegant anthracite indicator.

### 📑 Sidebar & Template Enhancements
- Localized sidebar search and topic grouping.
- Compact quick-template dropdown menu.
- Clean blank notebook startup layout.


