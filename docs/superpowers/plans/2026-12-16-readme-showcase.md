# README Showcase Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Recorded GIF demos plus a rewritten, professional README and a CHANGELOG.

**Architecture:**
- Node scripts in `scripts/demo/` drive a separate demo vault in the running Obsidian over CDP (port 9222).
- Recording is stop-motion: run a step, take a screenshot, repeat. ffmpeg turns the frames into GIFs.
- Handwriting comes from the Hershey script font (`hersheytext`, MIT, devDependency). It is turned into pen strokes with simulated pressure.

**Tech Stack:** Node 20+ (global WebSocket/fetch), CDP, ffmpeg, hersheytext.

**Spec:** docs/superpowers/specs/2026-12-16-readme-showcase-design.md

## Global Constraints
- No private data in any frame: a separate demo vault, the default theme, light mode. The demo vault is removed from Obsidian's vault list afterwards.
- GIFs go in `docs/media/`, about 800 px wide, each under about 3 MB.
- README copy is English, factual, and makes no claims about other products.
- `scripts/` is not shipped. Check that `esbuild` and `tsconfig` do not include it, and keep it out of lint, or make it lint clean.

## Review Focus
- The demo window must show only the demo vault: no file names from the user's vault, no other windows.
- Re-running the scripts must not touch the user's vault.
- Every GIF must load on GitHub (size, relative path).
- Every feature claim in the README must be true of 1.8.0. Announced features must be labelled as such.
- Plugin build and tests must be unaffected.

### Task 1: Demo vault and driver
**Files:**
- `scripts/demo/cdp.mjs`: connect to a target by URL or title, `evaluate`, `screenshot`.
- `scripts/demo/vault.mjs`:
  - Create `~/BetterNoteBooks-Demo` with the plugin copied in and enabled.
  - Open it via `ipcRenderer` `vault-open`.
  - Size the window to 1280×800, light theme.
  - Remove the vault entry on teardown.
- `scripts/demo/handwriting.mjs`: text to strokes (Hershey script) with pressure.
- **Steps:**
  1. Write the modules.
  2. Open the demo vault and screenshot an empty notebook. Expected: the PNG shows only the demo vault.
  3. Commit.

### Task 2: Scenes and GIFs
**Files:**
- `scripts/demo/scenes/*.mjs`, one per scene from the spec.
- `scripts/demo/record.mjs`: runs the scenes, writes frames, calls ffmpeg (palettegen/paletteuse).
- Output: `docs/media/*.gif` and `*.png`.
- **Steps:**
  1. Write the scenes.
  2. Record.
  3. Look at every GIF frame sample. Expected: each shows the feature, with no glitches and no private data.
  4. Check sizes.
  5. Commit.

### Task 3: README and CHANGELOG
**Files:** `README.md`, `CHANGELOG.md`.
- **Steps:**
  1. Move the "What's New" history into `CHANGELOG.md`.
  2. Rewrite the README following the spec's outline.
  3. Check every claim against the code and every image path.
  4. Commit.
