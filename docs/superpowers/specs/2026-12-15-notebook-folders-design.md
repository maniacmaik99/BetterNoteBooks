# Notebook folders — design

Status: approved by the user on 2026-12-15. Step before PDF import (1.7), which will place imported PDFs in a notebook's folder.

## Intent

The user keeps one folder of notebooks per study module (e.g. "IT Sicherheit"), as in GoodNotes. With lecture PDFs coming in 1.7, a flat list in `Notebooks/` gets messy fast. The toolbar should pick a folder first and then show only that folder's notebooks.

## Goals

- Notebooks can live in subfolders of the notebooks folder (`Notebooks/<Modul>/<Name>.bnp`).
- The view's toolbar has two pickers side by side: folder, then notebook (the notebook picker lists only the chosen folder).
- Folders can be created and renamed, and notebooks moved between them, from inside the plugin.

## Non-goals and anti-goals

- No plugin-specific storage or database: folders are plain vault folders, so the user's vault sync (remotely-secure, to their own server) and Obsidian's file explorer keep working unchanged. Anything that breaks sync is a failure.
- The plugin never moves existing notebooks on its own; they stay in `Notebooks/` and show up under "Ohne Ordner" (no folder).
- No deleting folders from the plugin (the file explorer does that), so nothing is lost by a mis-tap.

## Approaches

1. **Real vault folders under the notebooks folder (chosen).** Visible in the file explorer, synced like any file, and later PDFs sit next to their notebooks.
2. Virtual folders stored as a tag inside each `.bnp` or in plugin settings. Rejected: invisible in the file explorer, settings are per device and can diverge across synced devices, and PDFs would still be a flat pile.

## Design

**Folder picker** (`[📁 IT Sicherheit ▾]`)
- Entries: "Ohne Ordner" (notebooks directly in the notebooks folder), then every folder below it that the user may use, deeper ones shown with their path ("IT Sicherheit / Übungen"), sorted by name.
- Below: "Neuer Ordner…" and "Ordner umbenennen…" (not offered for "Ohne Ordner").
- Choosing a folder opens the most recently edited notebook in it; an empty folder offers to create a notebook there.

**Notebook picker** (`[📖 Vorlesung 3 ▾]`, today's notebooks menu)
- Lists only the notebooks in the chosen folder, most recently edited first.
- Keeps New, Rename and Export; adds "In Ordner verschieben…". New notebooks are created in the chosen folder.
- Rename keeps the notebook in its folder (today it moves it back to the notebooks folder: bug, fixed here).

**Following the open notebook:** the folder picker always shows the folder of the notebook that is open, also when it was opened from the file explorer.

**Translations:** every new text in all 14 locales (the build fails on a missing key).

## Left to the builder

- Exact menu styling (reuse the existing toolbar button and Obsidian `Menu` patterns).
- Handling of renamed or deleted folders while a view is open (refresh from vault events).
- Whether the "open notebook file" command and `resolveOrCreateActiveNotebook` need folder awareness beyond searching recursively.
