# BetterNoteBooks for Obsidian

[![GitHub Release](https://img.shields.io/github/v/release/maniacmaik99/BetterNoteBooks?style=flat-square)](https://github.com/maniacmaik99/BetterNoteBooks/releases)
[![Obsidian Community Plugin](https://img.shields.io/badge/Obsidian-Community%20Plugin-7b68ee?style=flat-square&logo=obsidian)](https://obsidian.md/plugins?id=betternotebooks)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](LICENSE)

**Handwritten notebooks inside your Obsidian vault.** Write with a pen, highlight, draw shapes and annotate PDFs, on Windows, Linux and macOS. It runs smoothly without a dedicated graphics card.

BetterNoteBooks is for students and pupils who learn by hand and want their notes in the same place as the rest of their knowledge. If you are looking for a handwriting app like GoodNotes on Linux or Windows, this plugin brings that kind of notebook into Obsidian.

<p align="center">
  <img src="docs/media/handwriting.gif" alt="Writing lecture notes with a pen, then highlighting a line under the ink" width="800">
</p>

- **Free and open source** (MIT). No account, no subscription, no ads.
- **Your files, your vault.** Every notebook is a `.bnp` file in a folder you choose. Back it up or sync it like any other note.
- **Offline.** The plugin makes no network requests and collects no data.
- **14 languages**, including right-to-left layouts for Arabic, Urdu and two Kurdish variants (Sorani, Southern).

---

## Features

### Write and highlight

Pressure-sensitive pen and highlighter. The highlighter goes under the ink, so your writing stays crisp. Pick colours and two quick stroke widths from the toolbar. Undo and redo (also Ctrl+Z / Ctrl+Y) cover every change: strokes, shapes, images and pages.

### Annotate PDFs

Import a lecture script or worksheet from the vault or your computer, as a new notebook or into the open one. You can import all pages or only some (`1-3, 5`). Write on the pages, then export the result as a PDF or as images.

<p align="center">
  <img src="docs/media/pdf.gif" alt="Importing a worksheet PDF, writing the answers on it and opening the export dialog" width="800">
</p>

### Text boxes

Tap the page with the Text tool to add a text box and type. Formatting works like in a word processor and applies to the selected text: font, size in pt, colour, highlight, bold, italic, underline and strikethrough. Headings, bulleted and numbered lists and checklists are available too. Markdown shortcuts work while you type: `# ` for a heading, `- ` for a bullet, `- [ ] ` for a checklist item and `**bold**` for bold text.

Give a box a design: pick a preset (plain, note, key point, task, warning, quote, card) or set corners, border, background and padding yourself, and place the box in front of or behind the ink. Text boxes work with the lasso (move, resize, copy, delete) and appear in PDF and PNG export; in a PDF the text is rendered sharply, but it is not selectable.

Turn a box into a callout like in Obsidian: pick a type in the Design menu (note, key point, important, tip, question, example, warning, quote) for a header with an icon and title, a coloured bar and a light background; the title can be your own.

<p align="center">
  <img src="docs/media/textboxes.gif" alt="Typing an exercise with a heading shortcut, a bold red x and a bigger word, a Key point callout, then a handwritten answer below" width="800">
</p>

### Shapes that snap

Draw a circle, line, rectangle or triangle and keep the pen still for a moment: it becomes a clean shape. Then you can reshape it with its handles: stretch a circle into an ellipse, bend a line into a curve, or rotate a shape with the ↻ button above it.

<p align="center">
  <img src="docs/media/shapes.gif" alt="A hand-drawn circle snaps to a perfect circle, becomes an ellipse and is rotated; a line snaps straight and is bent" width="800">
</p>

### Angles that snap, only when you are close

Lines, corners and rotations snap to round angles, but only within a few degrees, so every other angle stays free. A line you hold straight becomes exactly level or upright, and the angle shows next to the pen while you drag. The magnet in the toolbar switches snapping on and off; the arrow beside it sets the angles (every 15°, 30°, 45° or 90°), how close you have to come, and whether the angle is shown.

A selected line stretches by its ends, bends by its middle and moves with the ✥ handle beside it.

<p align="center">
  <img src="docs/media/angles.gif" alt="A nearly level line becomes level when held; its end is pulled and snaps at 45 degrees, the middle bends it, the arrows move it, and the magnet menu sets the angles" width="800">
</p>

### Lasso: move, recolour, rotate

Circle any part of the page (handwriting, shapes, images and text boxes together) to move, resize, rotate, recolour, duplicate, copy or delete it.

<p align="center">
  <img src="docs/media/lasso.gif" alt="Selecting handwriting and a drawing with the lasso, moving and rotating them" width="800">
</p>

### Study tape: cover and quiz yourself

Stick a strip of tape over an answer, a formula or a label in a drawing, and quiz yourself later:

- **Tape** like you use the highlighter: draw over what you want to hide. Hold the pen still at the end for a straight strip. Pick a pastel colour or your own, and one of two widths.
- **Tap** a strip to see what is underneath, tap again to cover it. A button above the page uncovers or covers all strips at once.
- **Write on the tape**, for example a hint. The writing disappears with the tape when you uncover it. The eraser only takes what you see: the writing on a covered strip, or the page under an open one.
- **Long-press or right-click** a strip to change its colour, clear the writing on it or delete it. The lasso moves strips together with what they cover.

Tape is for studying in the notebook. When you embed a page in an Obsidian note, or export it as a PDF or image, it shows without tape. To keep the tape in an export, for a quiz to hand out, switch on **Include tape** in the export dialog.

<p align="center">
  <img src="docs/media/tape.gif" alt="Covering three answers with pastel tape, writing a hint on a strip, tapping it to see the answer, uncovering all, and the same page in an Obsidian note without tape" width="800">
</p>

### The pen's side button opens a tool menu

Hold the button on the side of your pen and a round menu opens under the tip. Slide to a colour or a tool and let go. No trip to the toolbar. Without a pen button, hold a finger still on the page or right-click with the mouse to open the same menu. The eraser end of a pen erases while you hold it.

On iPad, the Apple Pencil's double tap and squeeze do not reach Obsidian plugins, so use a long press with a finger there. The right mouse button can also hold the eraser, highlighter or lasso instead, just like the pen buttons.

<p align="center">
  <img src="docs/media/radial.gif" alt="Holding the pen's side button opens a round menu; sliding to blue and to the highlighter changes the tool" width="800">
</p>

Pens and drivers report their buttons differently. In the settings, hold a button and tap the test field: BetterNoteBooks shows how the button arrives, and you choose what it should do.

<p align="center">
  <img src="docs/media/penbuttons.gif" alt="Settings: the test field recognises the side button, and one click assigns it to the tool menu" width="700">
</p>

### Folders for every subject

Keep one folder per subject or semester and switch between them from the toolbar. Create, rename, move and delete notebooks and folders without leaving the notebook.

<p align="center">
  <img src="docs/media/folders.gif" alt="Switching from the Mathematics folder to Biology, then opening the notebook menu" width="700">
</p>

### Pages, topics and paper

A sidebar shows every page as a thumbnail. You can group pages into topics and search them. Choose A3, A4 or A5 paper with lined, grid, dotted, blank, Cornell, music or weekly-planner templates, or use your own image as paper. Add photos and documents to a page, then crop, lock or rotate them, and place them in front of the ink or behind it.

<p align="center">
  <img src="docs/media/pages.png" alt="A notebook with the page sidebar: lined, grid, Cornell, dotted, music and weekly pages" width="800">
</p>

### Your handwriting in Markdown notes

Writing a handout and want your handwritten explanation right between the typed text? Put a part of a page, or the whole page, into any Markdown note:

- **A part of a page**: circle it with the lasso, choose **Embed in note** and paste the link into your note. A frame on the page shows exactly what the note displays. Drag the frame's label to move it together with its contents, or drag a corner to change the area. The lasso menu can hide the frames while you write.
- **A whole page**: long-press or right-click the page in the sidebar, choose **Copy embed link** and paste it into your note.

There is no syntax to remember. The note updates as you keep writing in the notebook, selecting the handwriting opens the notebook at that place, and everything is included when you export the note to PDF.

<p align="center">
  <img src="docs/media/embed.gif" alt="Typing an ordinary Obsidian note, circling a formula in the notebook next to it, pasting it between the typed text, and the note updating as more is written" width="800">
</p>

### Your language

English, German, Spanish, French, Portuguese, Russian, Chinese, Hindi, Bengali, Arabic, Urdu and three Kurdish variants (Sorani, Kurmanji, Southern). Right-to-left languages mirror the whole interface.

<p align="center">
  <img src="docs/media/languages.gif" alt="The notebook and its menu in English, German, Spanish, Chinese, Hindi and Arabic (mirrored right to left)" width="760">
</p>

### Made for pens and touchscreens

- **Stylus-only mode**: your palm and fingers scroll and zoom, only the pen writes.
- **Smooth on ordinary laptops**: pages render only when they are on or near the screen, and rendering stays out of the way of your pen. A *Performance* setting helps on machines without a dedicated graphics card.
- **Precision and stroke eraser**, dashed and dotted lines, adjustable smoothing and pressure.

---

## Installation

### From Obsidian (recommended)

1. Open **Settings → Community plugins** and turn off **Restricted mode**.
2. Select **Browse**, search for `BetterNoteBooks`, then select **Install** and **Enable**.

### Manually

1. Download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/maniacmaik99/BetterNoteBooks/releases/latest).
2. Copy them into `<your vault>/.obsidian/plugins/betternotebooks/`.
3. Reload Obsidian and enable **BetterNoteBooks** under **Settings → Community plugins**.

## Quick start

1. Select the pencil icon in the left ribbon, or run **BetterNoteBooks: Create new notebook** from the command palette.
2. Write. Tap the pen, highlighter, eraser, shape or lasso tool in the toolbar; tap a tool again for its options.
3. To annotate a PDF, right-click it in the file list and choose **Annotate with BetterNoteBooks**, or run **Import PDF**.
4. Set your notebooks folder, default paper, pen buttons and language under **Settings → BetterNoteBooks**.

## Privacy

BetterNoteBooks works entirely offline. Notebooks (`.bnp`) and the images you add are stored in your vault. Files you import from your computer are read only when you pick them, and exports go where you choose to save them. It sends nothing anywhere and contains no telemetry.

## Ideas and bugs

Ideas and bug reports are welcome in the [issues](https://github.com/maniacmaik99/BetterNoteBooks/issues).

## What's new

**1.11.0**: study tape to cover answers and quiz yourself; a damaged notebook file is never overwritten; pictures from outside your vault are not loaded; many fixes for the lasso, shapes, pictures and fingers.

**1.10.0**: a marked part of a page in any Markdown note, always up to date and included in the PDF export.

**1.9.1**: the radial tool menu on the right mouse button; a finger long press that works every time; selected options visible again in the tool menus; every dialog in your language; iPad menus fixed; many smaller fixes, each found by the new check of every function.

**1.9.0**: text boxes with formatting, box designs and Obsidian-style callouts. See the [changelog](CHANGELOG.md) for every release.

## Development

```bash
npm install      # dependencies
npm run dev      # build and watch
npm run build    # production bundle
npm test         # unit tests
npm run lint     # lint
```

Before a release, two checks run against the demo vault in a running Obsidian (keep its window visible: a hidden window gets no touch input):

- `node scripts/demo/function-check.mjs` uses every function of the plugin once, on desktop and in Obsidian's tablet emulation, and checks the result a user would expect: the stroke is on the page, the setting is stored and applied, the file is written. It works in a throwaway notebook that it deletes afterwards. `--only=<part of a check name>` and `--mode=desktop|tablet` run a part of it.
- `scripts/demo/features.mjs` lists every function with the checks that cover it. A unit test fails when a command, menu entry, button, dialog, setting or shortcut in the code has no check, so a new function cannot ship untested.

`node scripts/demo/ui-check.mjs` checks the toolbar and the text menus in the demo vault, on desktop and in Obsidian's tablet emulation, at several pane widths: no overlapping or vanished icons, and no button that moves when the tool or the save status changes.

The GIFs above are recorded by `scripts/demo/record.mjs`. It drives a separate demo vault in a running Obsidian (started with `--remote-debugging-port=9222`). The handwriting uses the EMS Readability single-line font from the [hersheytext](https://github.com/techninja/hersheytext) package (SIL Open Font License).

## License

[MIT](LICENSE)
