# Notebook Folders Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Notebooks can live in vault subfolders of the notebooks folder, and the view's toolbar picks a folder first, then a notebook in it.

**Architecture:** Pure folder helpers over Obsidian's `TFolder` tree in a new `src/storage/notebook-folders.ts`; `NotebookStore` gains folder-aware create/rename/move and folder create/rename; `DrawingView` gets a folder picker next to the existing notebook picker and filters that picker by the open notebook's folder.

**Tech Stack:** TypeScript, Obsidian API (`TFolder`, `TFile`, `Vault`, `FileManager`, `Menu`), node:test via `npm test` (tsx, `obsidian` mapped to `tests/mocks/obsidian.ts`).

**Spec:** `docs/superpowers/specs/2026-12-15-notebook-folders-design.md`

## Global Constraints

- Folders are plain vault folders below the notebooks folder (`NotebookStore.getFolder()`); no plugin database, no folder data in settings or in `.bnp` files.
- The plugin never moves a notebook unless the user picks "In Ordner verschieben…"; existing notebooks stay where they are.
- No deleting folders from the plugin.
- Use `app.fileManager.renameFile` for every rename or move (keeps links and is what sync sees as a rename).
- Every new i18n key is defined in all 14 locales (`ar bn ckb de en es fr hi kmr pt ru sdh ur zh`); the build fails otherwise.
- Name sanitizing: reuse the existing rule `replace(/[\\/:*?"<>|]/g, '_').trim()`; an empty result is rejected.

## Review Focus

1. **Folder name with `/` or other illegal characters** ("IT/Sicherheit"): becomes one folder "IT_Sicherheit", never a nested pair. → test in Task 2.
2. **Renaming a notebook that sits in a subfolder** keeps it in that subfolder (today it jumps to the root). → test in Task 2.
3. **New folder or rename to a name that already exists**: no overwrite, no crash; the store throws `FolderExistsError` and the UI shows a notice. → test in Task 2.
4. **Moving a notebook into a folder that already holds one with the same name**: it gets a free name ("Vorlesung 2"), nothing is overwritten. → test in Task 2.
5. **Notebook opened from outside the notebooks folder** (e.g. via the file explorer from another vault folder): the folder picker shows that folder's vault path and lists its notebooks; nothing breaks. → test in Task 1.

---

### Task 1: Folder helpers

**Files:**
- Create: `src/storage/notebook-folders.ts`
- Modify: `tests/mocks/obsidian.ts` (add `parent: TFolder | null = null` and `extension = ''` to `TFile`; add `name = ''` and `parent: TFolder | null = null` to `TFolder`)
- Test: `tests/notebook-folders.test.ts`

**Interfaces:**
- Produces:
  - `export interface NotebookFolder { path: string; label: string }` (`path` is the vault path; `label` is `''` for the root, else the path relative to the root with ` / ` between segments, or the full vault path when outside the root)
  - `export function isNotebookFile(f: unknown): f is TFile` — `TFile` whose name ends in `.bnp`
  - `export function listFolders(root: TFolder): NotebookFolder[]` — root first, then every descendant folder depth-first, sorted by label with `localeCompare`; skips folders whose name starts with `.`
  - `export function folderLabel(rootPath: string, folderPath: string): string`
  - `export function notebooksIn(folder: TFolder): TFile[]` — direct children only, newest `stat.mtime` first
  - `export function allNotebooks(root: TFolder): TFile[]` — recursive, newest first

- [ ] **Step 1: Write the failing tests** — build a tree with a small helper (`folder(path, children)`, `file(path, mtime)`) setting `parent`/`children`:
  - `listFolders` on `Notebooks/{IT Sicherheit/{Übungen/}, Mathe/, .trash/}` returns labels `['', 'IT Sicherheit', 'IT Sicherheit / Übungen', 'Mathe']` with paths `['Notebooks', 'Notebooks/IT Sicherheit', 'Notebooks/IT Sicherheit/Übungen', 'Notebooks/Mathe']`.
  - `folderLabel('Notebooks', 'Notebooks') === ''`, `folderLabel('Notebooks', 'Notebooks/A/B') === 'A / B'`, `folderLabel('Notebooks', 'Uni/Skripte') === 'Uni/Skripte'` (outside root, Review Focus 5), `folderLabel('Notebooks', 'Notebooks2') === 'Notebooks2'` (prefix is not containment).
  - `notebooksIn` returns only `.bnp` direct children, newest first, ignoring a `.pdf` and a subfolder's notebooks.
  - `allNotebooks` returns notebooks from all levels, newest first.

- [ ] **Step 2: Run** `npm test` — Expected: FAIL, module `../src/storage/notebook-folders` not found.

- [ ] **Step 3: Implement the five exports** in `src/storage/notebook-folders.ts` (use `instanceof TFolder` / `TFile` from `obsidian`).

- [ ] **Step 4: Run** `npm test` — Expected: all pass.

- [ ] **Step 5: Commit** `feat: helpers to list notebook folders`

### Task 2: Folder-aware store

**Files:**
- Modify: `src/storage/notebook-store.ts`
- Test: `tests/notebook-store.test.ts`

**Interfaces:**
- Consumes: Task 1 exports.
- Produces (all on `NotebookStore`):
  - `export class FolderExistsError extends Error` (exported from `notebook-store.ts`)
  - `getRootFolder(): Promise<TFolder>` — `ensureFolderExists()` then the `TFolder`
  - `listNotebookFiles(folderPath?: string): Promise<TFile[]>` — with a path: `notebooksIn` of that folder (keep the existing `.bnp.json` migration, applied to that folder); without: `allNotebooks(root)` (so `resolveOrCreateActiveNotebook` and the "open notebook file" command find notebooks in subfolders)
  - `createNewNotebookFile(title?, format?, orientation?, background?, folderPath?: string): Promise<TFile>` — creates in `folderPath ?? root`
  - `renameNotebookFile(file: TFile, newTitle: string): Promise<string>` — target stays in `file.parent.path`
  - `moveNotebook(file: TFile, folderPath: string): Promise<TFile>` — no-op when already there; on a name clash uses `` `${basename} ${n}` `` with n = 2, 3, …
  - `createFolder(name: string, parentPath?: string): Promise<TFolder>` — under `parentPath ?? root`; throws `FolderExistsError` if taken
  - `renameFolder(folder: TFolder, newName: string): Promise<string>` — same parent; throws `FolderExistsError` if taken; refuses the root (throws `Error`)
  - Every name passes the sanitizer from Global Constraints; an empty result throws `Error('empty name')`.

- [ ] **Step 1: Write the failing tests** with an in-memory fake `app` (`vault.getAbstractFileByPath`, `vault.createFolder`, `vault.create`, `fileManager.renameFile` that moves the node in the tree and updates `path`/`name`/`basename`/`parent`; settings stub with `notebooksFolder: 'Notebooks'`):
  - `createFolder('IT/Sicherheit')` creates `Notebooks/IT_Sicherheit` (Review Focus 1).
  - `createFolder('Mathe')` twice → second rejects with `FolderExistsError` (Review Focus 3); same for `renameFolder` onto an existing name.
  - `renameFolder(root, 'x')` rejects.
  - `createNewNotebookFile('V1', undefined, undefined, undefined, 'Notebooks/Mathe')` creates `Notebooks/Mathe/V1.bnp`.
  - `renameNotebookFile` on `Notebooks/Mathe/V1.bnp` to `V2` gives `Notebooks/Mathe/V2.bnp` (Review Focus 2).
  - `moveNotebook` of `Notebooks/V1.bnp` into `Notebooks/Mathe` that already holds `V1.bnp` gives `Notebooks/Mathe/V1 2.bnp` (Review Focus 4); moving into its own folder returns the same file unchanged.
  - `listNotebookFiles('Notebooks/Mathe')` lists only Mathe's notebooks; `listNotebookFiles()` lists all.

- [ ] **Step 2: Run** `npm test` — Expected: FAIL (methods missing / rename goes to root).

- [ ] **Step 3: Implement** the methods above in `NotebookStore`.

- [ ] **Step 4: Run** `npm test` and `npm run build` — Expected: all pass, build clean.

- [ ] **Step 5: Commit** `feat: create, rename and move notebooks in folders`

### Task 3: Folder picker in the toolbar

**Files:**
- Modify: `src/ui/drawing-view.ts` (`renderNotebookSelector` ~2330, `openNotebooksMenu` ~2359, `promptCreateNewNotebook`, `updateNotebookTitleUI`)
- Modify: `styles.css` (folder button next to `.betternotebook-notebook-selector-btn`, same look)
- Modify: `src/i18n/types.ts` and all 14 files in `src/i18n/locales/`

**Interfaces:**
- Consumes: Task 1 (`listFolders`, `folderLabel`), Task 2 store methods and `FolderExistsError`.

**i18n keys (German text is fixed; others translated):**

| key | de |
|---|---|
| `folder_none` | `Ohne Ordner` |
| `folder_select_tip` | `Ordner wählen` |
| `folder_new` | `Neuer Ordner` |
| `folder_rename` | `Ordner umbenennen` |
| `folder_name_prompt` | `Name des Ordners` |
| `folder_exists` | `Ein Ordner mit diesem Namen existiert schon.` |
| `folder_empty_new_notebook` | `Dieser Ordner ist leer. Neues Notizbuch anlegen?` |
| `notebook_move_to_folder` | `In Ordner verschieben` |
| `notice_notebook_moved` | `Notizbuch verschoben nach` |

- [ ] **Step 1: Add the keys** to `src/i18n/types.ts` and all 14 locales. Run `npm run build` and `npm test` (`i18n.test.ts` checks completeness) — Expected: pass.

- [ ] **Step 2: Folder button.** In `renderNotebookSelector`, before the notebook button, a button `betternotebook-folder-selector-btn` (icon `folder`, label = `folderLabel(root, this.file.parent.path)` or `t('folder_none')` when `''`, chevron). `updateNotebookTitleUI()` also updates this label.

- [ ] **Step 3: Folder menu** (`openFoldersMenu(e)`, Obsidian `Menu`, `setUseNativeMenu(false)` like the notebook menu): one item per `listFolders(root)` (✓ on the current one; when the open notebook is outside the root, its folder is listed first with its vault path). Choosing a folder: save, then open `listNotebookFiles(path)[0]`; if empty, open the `folder_empty_new_notebook` prompt that creates a notebook there. Then a separator, `folder_new…` (PromptModal → `createFolder(name, root)` → switch to it, which hits the empty-folder prompt), and `folder_rename…` (hidden for the root; `renameFolder`). `FolderExistsError` → `new Notice(t('folder_exists'))`.

- [ ] **Step 4: Notebook menu.** `openNotebooksMenu` lists `listNotebookFiles(this.file.parent.path)`; `promptCreateNewNotebook` passes the current folder path; add `notebook_move_to_folder…` opening a menu of `listFolders(root)` (current one disabled) → `moveNotebook`, then `Notice` with `notice_notebook_moved` + label, and `updateNotebookTitleUI()`.

- [ ] **Step 5: Keep labels fresh.** Register `app.vault.on('rename', …)` in the view (via `this.registerEvent`) to call `updateNotebookTitleUI()` when the open file or one of its parent folders is renamed.

- [ ] **Step 6: Verify** `npm run build`, `npx eslint src`, `npm test` pass. Copy `main.js`, `styles.css`, `manifest.json` to the vault plugin folder and have the user check in Obsidian: create folder "Test" → empty prompt → notebook created inside; move a notebook into it and back; rename the folder; rename a notebook inside it (stays inside); open a notebook from the file explorer (picker follows). Remove the test folder and notebooks afterwards.

- [ ] **Step 7: Commit** `feat: pick a folder, then a notebook in it` and open the PR.
