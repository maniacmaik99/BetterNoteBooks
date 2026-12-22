// Checks drafted from the code, then run and verified in the demo window.
// Called by function-check.mjs with its helpers; see that file for how to run them.

export default async function run(ctx) {
	const { ev, sleep, esc, key, chord, command, step, selectToolByButton, openToolMenu, install, HELPERS, PATH, NAME } = ctx;
	let { s } = ctx;
	// Steps for scripts/demo/function-check.mjs: lasso (copy/paste, colour, select all, rotate) and text boxes.
	// Paste the HELPERS section (everything between the two ==== lines) above `async function run()` and the
	// `await step(...)` blocks inside it. Nothing here connects to Obsidian by itself.
	//
	// Free areas used (page px):
	//   left column  x 60-460 : copy/paste y 695-810, recolour y 815-885, select everything y 893-998
	//   right column x 470-750: rotate y 660-800 (lasso), all text-box steps y 800-1010 (swept clean by ltSweep)
	//
	// SUSPECT bugs found while reading the code (checks assert what a user expects, so they will fail until fixed):
	//  1. src/engine/lasso-manager.ts finishDrawing(): text boxes are only picked up when the lasso filter is
	//     "All" (`filter.all ? selectableTexts(...) : []`). The filter list has no "Text" row, so switching off
	//     any single row (e.g. "Highlighter") silently makes the lasso skip every text box, although the user only
	//     asked to leave out highlighter strokes. Asserted last in 'lasso selects everything'.
	//  2. (mild, not asserted) LassoManager.pasteClipboard(): a second paste lands exactly on top of the first
	//     paste (same +30/+30 offset), so repeated pastes stack invisibly.
	//  3. (mild, not asserted) recolorTextBox() wipes the colour of individually coloured words, not only the
	//     box default; the lasso "Color" button therefore destroys deliberate per-word colours.

	// ============================================================ HELPERS (paste above run()) ====
	const ltQ = JSON.stringify;
	const ltRgb = (c) => {
		let h = String(c ?? '').trim().toLowerCase();
		if (/^#[0-9a-f]{3}$/.test(h)) h = '#' + [...h.slice(1)].map((x) => x + x).join('');
		const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/.exec(h);
		if (m) return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
		const r = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(h);
		return r ? [Number(r[1]), Number(r[2]), Number(r[3])] : null;
	};
	const ltSame = (a, b) => {
		const x = ltRgb(a), y = ltRgb(b);
		return !!x && !!y && x.every((v, i) => Math.abs(v - y[i]) <= 2);
	};
	const ltTexts = () => ev(`__fc.page().texts ?? []`);
	const ltBox = (id) => ev(`(__fc.page().texts ?? []).find(t => t.id === ${ltQ(id)}) ?? null`);
	const ltSel = () => ev(`(() => { const s = __demo.pc().lassoManager.getActiveSelection(); return s ? { strokes: s.strokes.map(x => x.id), texts: s.texts.map(x => x.id), images: s.images.length, bbox: { ...s.bbox } } : null })()`);
	const ltStrokeById = (id) => ev(`__fc.page().strokes.find(s => s.id === ${ltQ(id)}) ?? null`);
	/** Plain text of a box model. */
	const ltPlain = (box) => box.blocks.map((b) => b.runs.map((r) => r.text).join('')).join('\n');
	/** The one value `key` has over every character of `word` (null = unset), or 'mixed'. */
	function ltWordProp(box, word, key) {
		const chars = [];
		for (const b of box.blocks) for (const r of b.runs) for (let k = 0; k < r.text.length; k++) chars.push(r);
		const text = ltPlain(box);
		const i = text.indexOf(word);
		if (i < 0) return '(word missing)';
		const vals = new Set(chars.slice(i, i + word.length).map((r) => (typeof r[key] === 'string' ? r[key].toLowerCase() : (r[key] ?? null))));
		return vals.size === 1 ? [...vals][0] : 'mixed';
	}
	/** spec: [[word, key, expected], ...]; returns a problem string or null. */
	function ltExpectProps(box, spec) {
		for (const [word, key, want] of spec) {
			const got = ltWordProp(box, word, key);
			if (got !== want) return `"${word}" has ${key} = ${got}, expected ${want}`;
		}
		return null;
	}

	/** Scrolls the page so page y0..y1 is on screen (below the toolbar); returns a problem string or null. */
	async function ltShow(y0, y1) {
		await ev(`__demo.pc().pageEl.scrollIntoView({ block: 'end' }); true`);
		await sleep(350);
		const r = await ev(`({ a: __demo.toClient({ x: 100, y: ${y0} }).y, b: __demo.toClient({ x: 100, y: ${y1} }).y, h: innerHeight })`);
		if (r.a < 90 || r.b > r.h - 8) return `page area y ${y0}..${y1} is not visible (client y ${Math.round(r.a)}..${Math.round(r.b)}, window ${r.h})`;
		return null;
	}
	async function ltPen(colourIdx) {
		await selectToolByButton('pen');
		if (colourIdx != null) await ev(`document.querySelectorAll('.betternotebook-toolbar .betternotebook-color-btn')[${colourIdx}]?.click(); true`);
	}
	/** A pen line; returns the new stroke's id. */
	async function ltLine(x0, y0, x1, y1, colourIdx) {
		await ltPen(colourIdx);
		await ev(`__fc.draw(__fc.line(${x0}, ${y0}, ${x1}, ${y1}, 10))`);
		return ev(`__fc.last().id`);
	}
	/** Freehand lasso round a rectangle; returns the selection (or null). */
	async function ltLasso(x0, y0, x1, y1) {
		await selectToolByButton('lasso');
		await ev(`__fc.draw(__fc.rect(${x0}, ${y0}, ${x1 - x0}, ${y1 - y0}, 6), { pointerType: 'mouse' })`);
		await sleep(350);
		return ltSel();
	}
	/** Drops the lasso selection by pressing outside of it with the lasso tool. */
	async function ltDeselect() {
		await selectToolByButton('lasso');
		await ev(`__fc.draw([{ x: 752, y: 640 }, { x: 754, y: 642 }, { x: 756, y: 644 }], { pointerType: 'mouse' })`);
		await sleep(250);
	}
	/** Clicks a lasso floating-bar button by its tooltip (src/i18n/locales/en.ts lasso_*). */
	const ltBar = (title) => ev(`(() => { const b = [...document.querySelectorAll('.betternotebook-lasso-floating-bar button')].find(b => b.title === ${ltQ(title)}); b?.click(); return !!b })()`);
	const LT_COPY = 'Copy to clipboard', LT_PASTE = 'Paste copied items', LT_COLOR = 'Color';

	// ---- text boxes ----
	/** Taps a page point with the mouse and the Text tool selected (after the pen's 300 ms "pen nearby" window). */
	async function ltTap(x, y) {
		await selectToolByButton('text');
		await sleep(450);
		await ev(`__demo.pen('pointerdown', { x: ${x}, y: ${y} }, { pointerType: 'mouse' }); __demo.pen('pointerup', { x: ${x}, y: ${y} }, { pointerType: 'mouse', buttons: 0 }); true`);
		await sleep(550);
	}
	/** Creates a box by dragging out its width with the Text tool, types `text`; the box stays open for editing. */
	async function ltNewText(x, y, w, text) {
		await selectToolByButton('text');
		await sleep(450);
		const n0 = (await ltTexts()).length;
		await ev(`__fc.draw(__fc.line(${x}, ${y}, ${x + w}, ${y}, 8), { pointerType: 'mouse' })`);
		await sleep(500);
		if (text) {
			await s.send('Input.insertText', { text });
			await sleep(250);
		}
		const r = await ev(`({ n: (__fc.page().texts ?? []).length, id: (__fc.page().texts ?? []).at(-1)?.id, editing: !!document.querySelector('.betternotebook-text-editor') })`);
		if (r.n !== n0 + 1) return { problem: `dragging with the Text tool made ${r.n - n0} boxes (expected 1)` };
		if (!r.editing) return { problem: 'the new box is not open for editing' };
		return { id: r.id };
	}
	/** Opens an existing box for editing with a tap (Text tool). */
	async function ltOpen(id) {
		const b = await ltBox(id);
		if (!b) return false;
		await ltTap(b.x + 8, b.y + 8);
		return ev(`!!document.querySelector('.betternotebook-text-editor')`);
	}
	/** Ends editing with Escape (falls back to switching tool); true when no editor is left. */
	async function ltCommit() {
		if (!(await ev(`!!document.querySelector('.betternotebook-text-editor')`))) return true;
		await ev(`document.querySelector('.betternotebook-text-editor')?.focus(); true`);
		await esc();
		if (await ev(`!!document.querySelector('.betternotebook-text-editor')`)) {
			await selectToolByButton('pen');
			await sleep(300);
		}
		await sleep(300);
		return ev(`!document.querySelector('.betternotebook-text-editor')`);
	}
	/** Removes every box whose top-left lies in the text columns (x 470-750, y 800-1010), through the UI. */
	async function ltSweep() {
		for (let i = 0; i < 5; i++) {
			await ltCommit();
			const t = await ev(`(__fc.page().texts ?? []).find(t => t.x >= 470 && t.x < 750 && t.y >= 800 && t.y < 1010) ?? null`);
			if (!t) return;
			await ltTap(t.x + 8, t.y + 8);
			await ev(`document.querySelector('.betternotebook-text-bar.is-locked button')?.click(); true`);
			await sleep(450);
			await ev(`[...document.querySelectorAll('.betternotebook-text-bar button')].find(b => b.title === 'Delete text box')?.click(); true`);
			await sleep(350);
		}
	}
	/** Selects `word` inside the open editor with the real DOM selection (fires selectionchange). */
	async function ltSelectWord(word) {
		const ok = await ev(`(() => { const ed = document.querySelector('.betternotebook-text-editor'); if (!ed) return false; ed.focus(); const w = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) { const i = n.data.indexOf(${ltQ(word)}); if (i >= 0) { window.getSelection().setBaseAndExtent(n, i, n, i + ${word.length}); return true; } } return false })()`);
		await sleep(220);
		return ok;
	}
	/** Collapses the caret to the end of the editor text. */
	async function ltCaretToEnd() {
		await ev(`(() => { const ed = document.querySelector('.betternotebook-text-editor'); ed.focus(); const w = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT); let last = null, n; while ((n = w.nextNode())) last = n; const s = window.getSelection(); if (last) s.setBaseAndExtent(last, last.data.length, last, last.data.length); return true })()`);
		await sleep(200);
	}
	/** Computed look of the span that shows `word` in the editor. */
	const ltLook = (word) => ev(`(() => { const ed = document.querySelector('.betternotebook-text-editor'); if (!ed) return null; const w = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) { if (n.data.indexOf(${ltQ(word)}) >= 0) { const cs = getComputedStyle(n.parentElement); return { color: cs.color, bg: cs.backgroundColor, size: parseFloat(cs.fontSize), family: cs.fontFamily, weight: parseInt(cs.fontWeight, 10), italic: cs.fontStyle === 'italic', underline: cs.textDecorationLine.includes('underline') } } } return null })()`);
	/** Clicks a button of the open text bar by its label (aria-label/title). */
	const ltBarBtn = (label, prefix = false) => ev(`(() => { const L = ${ltQ(label)}; const b = [...document.querySelectorAll('.betternotebook-text-bar:not(.is-locked) button')].find(b => { const l = b.getAttribute('aria-label') || b.title || ''; return ${prefix} ? l.startsWith(L) : l === L }); b?.click(); return !!b })()`);
	const ltBarState = (label, prefix = false) => ev(`(() => { const L = ${ltQ(label)}; const b = [...document.querySelectorAll('.betternotebook-text-bar:not(.is-locked) button')].find(b => { const l = b.getAttribute('aria-label') || b.title || ''; return ${prefix} ? l.startsWith(L) : l === L }); return b ? { label: b.getAttribute('aria-label') || b.title, active: b.classList.contains('is-active') } : null })()`);
	/** Clicks an item of the open bar panel by its text or aria-label. */
	const ltPanelItem = (m) => ev(`(() => { const b = [...document.querySelectorAll('.betternotebook-text-panel button')].find(b => b.textContent.trim() === ${ltQ(m)} || b.getAttribute('aria-label') === ${ltQ(m)}); b?.click(); return !!b })()`);
	/** Clicks the i-th coloured swatch (none/more excluded) of the n-th swatch row in the open panel; returns its hex or null. */
	const ltSwatch = (row, i) => ev(`(() => { const r = document.querySelectorAll('.betternotebook-text-panel .betternotebook-text-swatches')[${row}]; const sw = r ? [...r.querySelectorAll('.betternotebook-text-swatch:not(.is-none):not(.is-more)')] : []; const b = sw[${i}]; b?.click(); return b ? b.title : null })()`);
	/** Clicks the "none" swatch of the n-th swatch row. */
	const ltSwatchNone = (row) => ev(`(() => { const r = document.querySelectorAll('.betternotebook-text-panel .betternotebook-text-swatches')[${row}]; const b = r?.querySelector('.betternotebook-text-swatch.is-none'); b?.click(); return !!b })()`);
	// ============================================================ end HELPERS ====

	// ============================================================ STEPS (paste inside run()) ====

	await step('lasso copies and pastes', async () => {
		const bad = await ltShow(695, 810);
		if (bad) return bad;
		const s1 = await ltLine(80, 710, 200, 710, 0);
		const s2 = await ltLine(80, 730, 200, 730, 1);
		const made = await ltNewText(80, 748, 150, 'Copy me');
		if (made.problem) return made.problem;
		await ltCommit();
		const before = await ev(`({ strokes: __fc.page().strokes.map(s => ({ id: s.id, color: s.style.color, pts: s.points.map(p => [p.x, p.y]) })), texts: JSON.parse(JSON.stringify(__fc.page().texts)) })`);
		const sel = await ltLasso(60, 695, 240, 795);
		if (!sel || !sel.strokes.includes(s1) || !sel.strokes.includes(s2) || !sel.texts.includes(made.id)) return `lasso did not select both strokes and the text box (${JSON.stringify(sel && { strokes: sel.strokes.length, texts: sel.texts.length })})`;
		const n0 = await ev(`__fc.count()`);

		if (!(await ltBar(LT_COPY))) return 'no "Copy to clipboard" button in the lasso bar';
		await sleep(300);
		const afterCopy = await ev(`__fc.count()`);
		if (afterCopy.strokes !== n0.strokes || afterCopy.texts !== n0.texts) return `copying changed the page: ${JSON.stringify(n0)} -> ${JSON.stringify(afterCopy)}`;
		if (!(await ev(`[...document.querySelectorAll('.betternotebook-lasso-floating-bar button')].some(b => b.title === ${ltQ(LT_PASTE)})`))) return 'after copying the bar offers no "Paste copied items" button';

		if (!(await ltBar(LT_PASTE))) return 'paste button vanished';
		await sleep(400);
		const afterPaste = await ev(`__fc.count()`);
		if (afterPaste.strokes !== n0.strokes + 2) return `paste added ${afterPaste.strokes - n0.strokes} strokes, expected 2`;
		if (afterPaste.texts !== n0.texts + 1) return `paste added ${afterPaste.texts - n0.texts} text boxes, expected 1`;
		// originals untouched
		const now = await ev(`({ strokes: __fc.page().strokes.map(s => ({ id: s.id, color: s.style.color, pts: s.points.map(p => [p.x, p.y]) })), texts: JSON.parse(JSON.stringify(__fc.page().texts)) })`);
		for (const id of [s1, s2]) {
			const a = before.strokes.find((x) => x.id === id), b = now.strokes.find((x) => x.id === id);
			if (!b || JSON.stringify(a.pts) !== JSON.stringify(b.pts)) return 'pasting moved or changed an original stroke';
		}
		const origText = now.texts.find((t) => t.id === made.id);
		const oldText = before.texts.find((t) => t.id === made.id);
		if (!origText || origText.x !== oldText.x || origText.y !== oldText.y) return 'pasting moved the original text box';
		// the copies: same look, same shape, shifted so they are visible next to the originals
		for (const id of [s1, s2]) {
			const a = before.strokes.find((x) => x.id === id);
			const copy = now.strokes.find((x) => !before.strokes.some((o) => o.id === x.id) && x.color === a.color && x.pts.length === a.pts.length && Math.abs((x.pts[1][0] - x.pts[0][0]) - (a.pts[1][0] - a.pts[0][0])) < 0.01);
			if (!copy) return 'no pasted stroke with the same colour and shape as an original';
			const dx = copy.pts[0][0] - a.pts[0][0], dy = copy.pts[0][1] - a.pts[0][1];
			if (Math.abs(dx) + Math.abs(dy) < 5) return 'the pasted stroke lies exactly on top of the original';
			if (!copy.pts.every((p, k) => Math.abs(p[0] - a.pts[k][0] - dx) < 0.01 && Math.abs(p[1] - a.pts[k][1] - dy) < 0.01)) return 'the pasted stroke is distorted, not just moved';
		}
		const copyText = now.texts.find((t) => t.id !== made.id && JSON.stringify(t.blocks) === JSON.stringify(oldText.blocks));
		if (!copyText) return 'no pasted text box with the same text';
		if (Math.abs(copyText.x - oldText.x) + Math.abs(copyText.y - oldText.y) < 5) return 'the pasted text box lies exactly on top of the original';
		if (copyText.width !== oldText.width || copyText.color !== oldText.color) return 'the pasted text box looks different (width or colour)';
		// the pasted items are the new selection (the bar is there to move them)
		const sel2 = await ltSel();
		if (!sel2 || sel2.strokes.length !== 2 || sel2.texts.length !== 1) return 'after pasting the pasted items are not selected';
		if (sel2.strokes.includes(s1) || sel2.texts.includes(made.id)) return 'after pasting the originals are selected instead of the copies';
		// pasting again works (clipboard is kept)
		if (!(await ltBar(LT_PASTE))) return 'no paste button for a second paste';
		await sleep(400);
		const again = await ev(`__fc.count()`);
		if (again.strokes !== afterPaste.strokes + 2 || again.texts !== afterPaste.texts + 1) return `second paste: ${JSON.stringify(afterPaste)} -> ${JSON.stringify(again)}`;
		await ltDeselect();
	});

	await step('lasso recolours the selection', async () => {
		const bad = await ltShow(815, 890);
		if (bad) return bad;
		const a = await ltLine(80, 830, 160, 830, 0);
		const b = await ltLine(180, 830, 260, 830, 1);
		const c = await ltLine(340, 830, 420, 830, 0); // outside the lasso
		const made = await ltNewText(80, 850, 180, 'Tint me');
		if (made.problem) return made.problem;
		await ltCommit();
		const orig = await ev(`(() => { const get = id => __fc.page().strokes.find(s => s.id === id); return { a: get(${ltQ(a)}).style.color, b: get(${ltQ(b)}).style.color, c: get(${ltQ(c)}).style.color, cPts: JSON.stringify(get(${ltQ(c)}).points), text: __fc.page().texts.find(t => t.id === ${ltQ(made.id)}).color } })()`);
		const sel = await ltLasso(60, 815, 300, 888);
		if (!sel || !sel.strokes.includes(a) || !sel.strokes.includes(b) || !sel.texts.includes(made.id)) return 'lasso did not select the two strokes and the text box';
		if (sel.strokes.includes(c)) return 'the stroke outside the lasso was selected';
		if (!(await ltBar(LT_COLOR))) return 'no "Color" button in the lasso bar';
		await sleep(250);
		const swatches = await ev(`[...document.querySelectorAll('.betternotebook-lasso-color-popup .betternotebook-lasso-color-swatch')].map(b => b.style.backgroundColor)`);
		if (swatches.length < 3) return `the colour popup shows ${swatches.length} colours`;
		const taken = [orig.a, orig.b, orig.c, orig.text];
		const pick = swatches.findIndex((sw) => !taken.some((t) => ltSame(t, sw)));
		if (pick < 0) return 'every popup colour is already used by the test items';
		await ev(`document.querySelectorAll('.betternotebook-lasso-color-popup .betternotebook-lasso-color-swatch')[${pick}].click(); true`);
		await sleep(400);
		const want = swatches[pick];
		const now = await ev(`(() => { const get = id => __fc.page().strokes.find(s => s.id === id); const t = __fc.page().texts.find(t => t.id === ${ltQ(made.id)}); return { a: get(${ltQ(a)}).style.color, b: get(${ltQ(b)}).style.color, c: get(${ltQ(c)}).style.color, cPts: JSON.stringify(get(${ltQ(c)}).points), text: t.color, runColors: t.blocks.flatMap(bl => bl.runs.map(r => r.color ?? null)) } })()`);
		if (!ltSame(now.a, want) || !ltSame(now.b, want)) return `selected strokes have ${now.a} / ${now.b}, expected ${want}`;
		if (!ltSame(now.c, orig.c)) return `the unselected stroke changed colour: ${orig.c} -> ${now.c}`;
		if (now.cPts !== orig.cPts) return 'the unselected stroke moved';
		if (!ltSame(now.text, want)) return `the selected text box has colour ${now.text}, expected ${want}`;
		if (now.runColors.some((rc) => rc && !ltSame(rc, want))) return 'a word of the selected text box kept an old colour';
		// the change is one undo step
		await ev(`__fc.click('Undo')`);
		await sleep(350);
		const back = await ev(`(() => { const get = id => __fc.page().strokes.find(s => s.id === id); return { a: get(${ltQ(a)}).style.color, b: get(${ltQ(b)}).style.color, text: __fc.page().texts.find(t => t.id === ${ltQ(made.id)}).color } })()`);
		if (!ltSame(back.a, orig.a) || !ltSame(back.b, orig.b) || !ltSame(back.text, orig.text)) return `Undo did not restore the old colours (${back.a}, ${back.b}, ${back.text})`;
		await ltDeselect();
		await ltPen(0);
	});

	await step('lasso selects everything', async () => {
		const bad = await ltShow(890, 1000);
		if (bad) return bad;
		const pen = await ltLine(80, 905, 200, 905, 0);
		await selectToolByButton('highlighter');
		await ev(`__fc.draw(__fc.line(80, 930, 200, 930, 10))`);
		const hl = await ev(`__fc.last().id`);
		await selectToolByButton('shape');
		await ev(`__fc.draw(__fc.rect(80, 950, 140, 40))`);
		const shape = await ev(`(() => { const l = __fc.last(); return l.shape ? l.id : null })()`);
		if (!shape) return 'the shape tool did not make a shape out of the box (test setup)';
		const made = await ltNewText(250, 905, 180, 'Select me');
		if (made.problem) return made.problem;
		await ltCommit();
		const openPopover = async () => {
			await selectToolByButton('lasso');
			await ev(`document.querySelector('.betternotebook-tool-dropdown-wrapper.is-active .betternotebook-tool-caret-btn')?.click(); true`);
			await sleep(350);
			return ev(`!!document.querySelector('.betternotebook-lasso-popover')`);
		};
		const closePopover = async () => {
			await ev(`document.querySelector('.betternotebook-lasso-popover-close')?.click(); true`);
			await sleep(250);
		};
		const allBtn = () => ev(`(() => { const b = document.querySelector('.betternotebook-lasso-popover .betternotebook-lasso-all-btn'); return b ? { on: b.classList.contains('is-active'), text: b.textContent.trim(), title: b.title } : null })()`);
		const rows = () => ev(`[...document.querySelectorAll('.betternotebook-lasso-popover .betternotebook-lasso-filter-row')].map(r => ({ label: r.querySelector('.betternotebook-lasso-filter-label')?.textContent.trim(), on: !!r.querySelector('.betternotebook-switch.is-checked') }))`);
		let problem = null;
		try {
			// 1. "All" is on: one lasso takes everything inside it
			if (!(await openPopover())) return 'the lasso menu did not open';
			let ab = await allBtn();
			if (!ab) return 'no "Select all (unfiltered)" button in the lasso menu';
			if (!ab.on) {
				await ev(`document.querySelector('.betternotebook-lasso-popover .betternotebook-lasso-all-btn').click(); true`);
				await sleep(250);
				ab = await allBtn();
				if (!ab.on) return 'the "all" button does not switch the filter on';
			}
			if ((await rows()).some((r) => !r.on)) return '"All" is on but a filter row is switched off';
			await closePopover();
			const sel = await ltLasso(60, 893, 450, 998);
			if (!sel) return 'nothing selected with "All" on';
			for (const [name, id] of [['pen stroke', pen], ['highlighter stroke', hl], ['shape', shape]]) if (!sel.strokes.includes(id)) return `with "All" on the lasso missed the ${name}`;
			if (!sel.texts.includes(made.id)) return 'with "All" on the lasso missed the text box';
			await ltDeselect();

			// 2. Switch the Highlighter row off: pen, shape (and text) stay selectable, the highlighter does not
			if (!(await openPopover())) return 'the lasso menu did not open (2)';
			const clicked = await ev(`(() => { const r = [...document.querySelectorAll('.betternotebook-lasso-popover .betternotebook-lasso-filter-row')].find(r => r.textContent.includes('Highlighter')); r?.click(); return !!r })()`);
			if (!clicked) return 'no "Highlighter" row in the lasso menu';
			await sleep(250);
			const afterRow = await rows();
			if (afterRow.find((r) => r.label === 'Highlighter')?.on !== false) return 'the Highlighter row did not switch off';
			ab = await allBtn();
			if (ab.on) return '"All" still shows on although a row is off';
			await closePopover();
			const sel2 = await ltLasso(60, 893, 450, 998);
			if (!sel2) return 'nothing selected with the Highlighter filter off';
			if (sel2.strokes.includes(hl)) return 'the highlighter stroke was selected although Highlighter is switched off';
			if (!sel2.strokes.includes(pen) || !sel2.strokes.includes(shape)) return 'with only Highlighter off the lasso missed the pen stroke or the shape';
			await ltDeselect();
			// SUSPECT 1: the filter list has no text row, a text box should not vanish from the lasso when Highlighter is off
			if (!sel2.texts.includes(made.id)) problem = 'SUSPECT: with the Highlighter filter off the lasso no longer selects text boxes (the filter has no text row)';
		} finally {
			// 3. "All" button turns everything on again, whatever happened above
			await ltDeselect().catch(() => undefined);
			if (await openPopover()) {
				const cur = await allBtn();
				if (cur && !cur.on) await ev(`document.querySelector('.betternotebook-lasso-popover .betternotebook-lasso-all-btn').click(); true`);
				await sleep(250);
				const fin = await allBtn();
				const rws = await rows();
				if (!fin?.on || rws.some((r) => !r.on)) problem ??= 'the "All" button did not switch every filter row back on';
				await closePopover();
			}
		}
		return problem;
	});

	await step('lasso rotates the selection', async () => {
		const bad = await ltShow(650, 800);
		if (bad) return bad;
		const h = await ltLine(550, 750, 670, 750, 0);
		const d = await ltLine(520, 785, 700, 785, 0); // stays outside
		const made = await ltNewText(520, 708, 140, 'Turn me');
		if (made.problem) return made.problem;
		await ltCommit();
		const sel = await ltLasso(500, 695, 720, 768);
		if (!sel || !sel.strokes.includes(h) || !sel.texts.includes(made.id)) return 'lasso did not select the stroke and the text box';
		if (sel.strokes.includes(d)) return 'the stroke below the lasso was selected';
		const C = { x: (sel.bbox.minX + sel.bbox.maxX) / 2, y: (sel.bbox.minY + sel.bbox.maxY) / 2 };
		const h0 = await ltStrokeById(h);
		const d0 = await ltStrokeById(d);
		const first = h0.points[0], last = h0.points[h0.points.length - 1];
		// grab the Rotate button (aria-label "Rotate") and turn it a quarter circle clockwise round the selection
		const hnd = await ev(`(() => { const el = document.querySelector('.betternotebook-lasso-overlay .betternotebook-rotate-handle[aria-label="Rotate"]'); if (!el) return null; const r = el.getBoundingClientRect(); const cx = r.left + r.width / 2, cy = r.top + r.height / 2; const hit = document.elementFromPoint(cx, cy); const pc = __demo.pc(); const c = pc.canvas.getBoundingClientRect(); const k = c.width / pc.cssWidth; return { x: (cx - c.left) / k, y: (cy - c.top) / k, hit: hit === el || el.contains(hit) } })()`);
		if (!hnd) return 'no Rotate button on the lasso selection';
		if (!hnd.hit) return 'the Rotate button is covered by something else';
		const R = Math.hypot(hnd.x - C.x, hnd.y - C.y);
		const a0 = Math.atan2(hnd.y - C.y, hnd.x - C.x);
		const arc = [{ x: hnd.x, y: hnd.y }];
		for (let k = 1; k <= 9; k++) arc.push({ x: C.x + R * Math.cos(a0 + (k * Math.PI) / 18), y: C.y + R * Math.sin(a0 + (k * Math.PI) / 18) });
		await ev(`__fc.draw(${ltQ(arc)}, { pointerType: 'mouse' })`);
		await sleep(400);
		const h1 = await ltStrokeById(h);
		const turn = (p) => ({ x: C.x - (p.y - C.y), y: C.y + (p.x - C.x) }); // 90 degrees clockwise (y points down)
		const wantFirst = turn(first), wantLast = turn(last);
		const o1 = h1.points[0], o2 = h1.points[h1.points.length - 1];
		if (Math.hypot(o1.x - wantFirst.x, o1.y - wantFirst.y) > 3 || Math.hypot(o2.x - wantLast.x, o2.y - wantLast.y) > 3) return `the stroke is not turned 90 degrees clockwise about the selection centre: ${JSON.stringify([o1, o2].map((p) => [Math.round(p.x), Math.round(p.y)]))}, expected ${JSON.stringify([wantFirst, wantLast].map((p) => [Math.round(p.x), Math.round(p.y)]))}`;
		if (Math.abs(o2.x - o1.x) > 3 || Math.abs(o2.y - o1.y) < 110) return 'the horizontal stroke did not become vertical';
		const box = await ltBox(made.id);
		const rot = box.rotation ?? 0;
		if (Math.abs(rot - Math.PI / 2) > 0.03) return `the text box rotation is ${rot} rad, expected about ${(Math.PI / 2).toFixed(3)}`;
		const d1 = await ltStrokeById(d);
		if (JSON.stringify(d1.points) !== JSON.stringify(d0.points)) return 'the unselected stroke moved or turned';
		if (JSON.stringify(box.blocks) !== JSON.stringify((await ev(`__fc.page().texts.find(t => t.id === ${ltQ(made.id)}).blocks`)))) return 'text changed';
		// one undo step brings everything back
		await ev(`__fc.click('Undo')`);
		await sleep(350);
		const h2 = await ltStrokeById(h);
		const box2 = await ltBox(made.id);
		if (Math.hypot(h2.points[0].x - first.x, h2.points[0].y - first.y) > 1) return 'Undo did not turn the stroke back';
		if (box2.rotation) return 'Undo did not turn the text box back';
		await ltDeselect();
	});

	await step('text box moves, resizes and deletes', async () => {
		const bad = await ltShow(800, 1000);
		if (bad) return bad;
		await ltSweep();
		const made = await ltNewText(490, 830, 220, 'Move me');
		if (made.problem) return made.problem;
		const id = made.id;
		const handle = (sel, fx) => ev(`(() => { const el = document.querySelector(${ltQ(sel)}); if (!el) return null; const r = el.getBoundingClientRect(); const cx = r.left + r.width * ${fx}, cy = r.top + r.height / 2; const hit = document.elementFromPoint(cx, cy); const pc = __demo.pc(); const c = pc.canvas.getBoundingClientRect(); const k = c.width / pc.cssWidth; return { x: (cx - c.left) / k, y: (cy - c.top) / k, hit: hit === el || el.contains(hit) } })()`);
		const drag = async (sel, fx, dx, dy) => {
			const p = await handle(sel, fx);
			if (!p) return `no ${sel} on the open text box`;
			if (!p.hit) return `${sel} is covered by something else at its centre`;
			await ev(`__fc.draw(__fc.line(${p.x}, ${p.y}, ${p.x + dx}, ${p.y + dy}, 10), { pointerType: 'mouse' })`);
			await sleep(350);
			return null;
		};
		try {
			const b0 = await ltBox(id);
			// move: the handle is titled "Drag to move"
			if (!(await ev(`!!document.querySelector('.betternotebook-text-move[title="Drag to move"]')`))) return 'no "Drag to move" handle';
			let pr = await drag('.betternotebook-text-move', 0.2, 30, 25);
			if (pr) return pr;
			const b1 = await ltBox(id);
			if (Math.abs(b1.x - (b0.x + 30)) > 2 || Math.abs(b1.y - (b0.y + 25)) > 2) return `box moved to ${Math.round(b1.x)},${Math.round(b1.y)}, expected ${b0.x + 30},${b0.y + 25}`;
			if (Math.abs(b1.width - b0.width) > 0.5) return 'moving changed the width';
			// width: the handle is titled "Drag to change the width"; the left edge stays
			if (!(await ev(`!!document.querySelector('.betternotebook-text-width-handle[title="Drag to change the width"]')`))) return 'no "Drag to change the width" handle';
			pr = await drag('.betternotebook-text-width-handle', 0.5, -80, 0);
			if (pr) return pr;
			const b2 = await ltBox(id);
			if (Math.abs(b2.width - (b1.width - 80)) > 2) return `width ${Math.round(b2.width)}, expected ${Math.round(b1.width - 80)}`;
			if (Math.abs(b2.x - b1.x) > 1 || Math.abs(b2.y - b1.y) > 1) return 'resizing moved the box (the left edge must stay)';
			pr = await drag('.betternotebook-text-width-handle', 0.5, 100, 0);
			if (pr) return pr;
			const b3 = await ltBox(id);
			if (Math.abs(b3.width - (b2.width + 100)) > 2) return `widening gave ${Math.round(b3.width)}, expected ${Math.round(b2.width + 100)}`;
			// dragged far to the left the box stays a usable narrow box
			pr = await drag('.betternotebook-text-width-handle', 0.5, -600, 0);
			if (pr) return pr;
			const b4 = await ltBox(id);
			if (!(b4.width >= 20 && b4.width <= 120)) return `after dragging far left the width is ${Math.round(b4.width)} (expected a small positive width)`;
			if (ltPlain(b4) !== 'Move me') return 'moving/resizing changed the text';
			// delete: the bar button "Delete text box"
			const before = (await ltTexts()).length;
			if (!(await ev(`(() => { const b = [...document.querySelectorAll('.betternotebook-text-bar button')].find(b => b.title === 'Delete text box'); b?.click(); return !!b })()`))) return 'no "Delete text box" button';
			await sleep(400);
			if ((await ltTexts()).length !== before - 1) return 'the box is still on the page after "Delete text box"';
			if (await ev(`!!document.querySelector('.betternotebook-text-editor') || !!document.querySelector('.betternotebook-text-bar')`)) return 'the editor or its bar stayed open after deleting';
			// Undo brings it back exactly as it was
			await ev(`__fc.click('Undo')`);
			await sleep(400);
			const back = await ltBox(id);
			if (!back) return 'Undo did not bring the deleted box back';
			if (Math.abs(back.x - b4.x) > 1 || Math.abs(back.y - b4.y) > 1 || Math.abs(back.width - b4.width) > 1 || ltPlain(back) !== 'Move me') return 'the restored box differs from the deleted one';
		} finally {
			await ltCommit();
			await ltSweep();
		}
	});

	await step('text formatting: bold, italic, underline, heading, alignment', async () => {
		const bad = await ltShow(800, 1000);
		if (bad) return bad;
		await ltSweep();
		const made = await ltNewText(490, 830, 240, 'alpha beta gamma');
		if (made.problem) return made.problem;
		const id = made.id;
		try {
			// alpha: Ctrl+U on the keyboard; beta: Bold button; gamma: Italic button
			if (!(await ltSelectWord('alpha'))) return 'cannot select "alpha"';
			await chord('u', 2);
			if (!(await ltSelectWord('beta'))) return 'cannot select "beta"';
			if (!(await ltBarBtn('Bold'))) return 'no "Bold" button';
			if (!(await ltSelectWord('gamma'))) return 'cannot select "gamma"';
			if (!(await ltBarBtn('Italic'))) return 'no "Italic" button';
			let look = await ltLook('alpha');
			if (!look.underline) return 'Ctrl+U did not underline the selected word';
			if (look.weight >= 600 || look.italic) return 'Ctrl+U also made the word bold or italic';
			look = await ltLook('beta');
			if (look.weight < 600) return 'the Bold button did not make the selected word bold';
			if (look.italic || look.underline) return 'bold also changed italic or underline';
			look = await ltLook('gamma');
			if (!look.italic) return 'the Italic button did not make the selected word italic';
			if (look.weight >= 600) return 'italic made the word bold';
			// the buttons show the state of the selection
			await ltSelectWord('beta');
			const boldOn = await ltBarState('Bold'), italicOn = await ltBarState('Italic');
			if (!boldOn?.active) return 'the Bold button does not show it is on while a bold word is selected';
			if (italicOn?.active) return 'the Italic button shows on for a word that is not italic';
			// Bold again switches it off, and once more on
			await ltBarBtn('Bold');
			await sleep(200);
			if ((await ltLook('beta')).weight >= 600) return 'clicking Bold on a bold word did not switch bold off';
			await ltSelectWord('beta');
			await ltBarBtn('Bold');
			await sleep(200);
			if ((await ltLook('beta')).weight < 600) return 'Bold did not switch on again';
			// heading + alignment for the paragraph
			if (!(await ltBarBtn('Paragraph type', true))) return 'no "Paragraph type" button';
			await sleep(200);
			if (!(await ltPanelItem('Heading 2'))) return 'no "Heading 2" entry in the paragraph menu';
			await sleep(250);
			if (!(await ltBarBtn('Alignment', true))) return 'no "Alignment" button';
			await sleep(200);
			if (!(await ltPanelItem('Center'))) return 'no "Center" entry in the alignment menu';
			await sleep(250);
			if (!(await ltCommit())) return 'could not end editing';
			const box = await ltBox(id);
			if (!box) return 'the box vanished';
			if (ltPlain(box) !== 'alpha beta gamma') return `the text changed to "${ltPlain(box)}"`;
			const blk = box.blocks[0];
			if (blk.type !== 'h' || blk.level !== 2) return `paragraph is ${blk.type}${blk.level ?? ''}, expected heading 2`;
			if (blk.align !== 'center') return `alignment is ${blk.align}, expected center`;
			const p = ltExpectProps(box, [
				['alpha', 'underline', true], ['alpha', 'bold', null], ['alpha', 'italic', null],
				['beta', 'bold', true], ['beta', 'underline', null], ['beta', 'italic', null],
				['gamma', 'italic', true], ['gamma', 'bold', null], ['gamma', 'underline', null],
			]);
			if (p) return `after changing paragraph type and alignment: ${p}`;
			// reopening shows paragraph type and alignment on the buttons; switch back to normal text, right aligned
			if (!(await ltOpen(id))) return 'could not reopen the box';
			await sleep(300);
			const para = await ltBarState('Paragraph type', true), al = await ltBarState('Alignment', true);
			if (!para || !/Heading 2/.test(para.label)) return `the paragraph button says "${para?.label}", expected Heading 2`;
			if (!al || !/Center/.test(al.label)) return `the alignment button says "${al?.label}", expected Center`;
			await ltBarBtn('Paragraph type', true);
			await sleep(200);
			if (!(await ltPanelItem('Normal text'))) return 'no "Normal text" entry';
			await sleep(250);
			await ltBarBtn('Alignment', true);
			await sleep(200);
			if (!(await ltPanelItem('Align right'))) return 'no "Align right" entry';
			await sleep(250);
			await ltCommit();
			const box2 = await ltBox(id);
			if (box2.blocks[0].type !== 'p') return `Normal text gave ${box2.blocks[0].type}`;
			if (box2.blocks[0].align !== 'right') return `alignment is ${box2.blocks[0].align}, expected right`;
			const p2 = ltExpectProps(box2, [['beta', 'bold', true], ['gamma', 'italic', true], ['alpha', 'underline', true]]);
			if (p2) return `the formatting got lost when going back to normal text: ${p2}`;
		} finally {
			await ltCommit();
			await ltSweep();
		}
	});

	await step('text size and font', async () => {
		const bad = await ltShow(800, 1000);
		if (bad) return bad;
		await ltSweep();
		const made = await ltNewText(490, 830, 240, 'alpha beta gamma');
		if (made.problem) return made.problem;
		const id = made.id;
		const sizeField = () => ev(`document.querySelector('.betternotebook-text-bar .betternotebook-text-size')?.value ?? null`);
		try {
			const h0 = await ev(`document.querySelector('.betternotebook-text-editor').offsetHeight`);
			// size from the list: the chevron button is titled "Font sizes"
			if (!(await ltSelectWord('beta'))) return 'cannot select "beta"';
			if (!(await ltBarBtn('Font sizes'))) return 'no "Font sizes" button';
			await sleep(250);
			if (!(await ev(`(() => { const b = [...document.querySelectorAll('.betternotebook-size-list-item')].find(b => b.textContent.trim() === '28'); b?.click(); return !!b })()`))) return 'no 28 in the font size list';
			await sleep(300);
			const lb = await ltLook('beta');
			if (Math.abs(lb.size - (28 * 4) / 3) > 0.6) return `"beta" is shown at ${lb.size}px, expected ${(28 * 4 / 3).toFixed(1)}px (28 pt)`;
			const la = await ltLook('alpha');
			if (Math.abs(la.size - 16) > 0.6) return `"alpha" is shown at ${la.size}px, expected 16px (12 pt): only the selection must change`;
			const h1 = await ev(`document.querySelector('.betternotebook-text-editor').offsetHeight`);
			if (!(h1 > h0 + 8)) return `the box did not grow with the bigger word (height ${h0} -> ${h1})`;
			// the size field shows the size of the selection
			await ltSelectWord('beta');
			if ((await sizeField()) !== '28') return `size field shows "${await sizeField()}" for the 28 pt word`;
			await ltSelectWord('alpha');
			if ((await sizeField()) !== '12') return `size field shows "${await sizeField()}" for a 12 pt word`;
			// a typed size: 15 + Enter
			await ltSelectWord('gamma');
			await ev(`(() => { const i = document.querySelector('.betternotebook-text-bar .betternotebook-text-size'); i.focus(); i.select(); return true })()`);
			await s.send('Input.insertText', { text: '15' });
			await key('Enter', 'Enter', 13);
			await sleep(300);
			if (Math.abs((await ltLook('gamma')).size - 20) > 0.6) return `a typed size of 15 shows "gamma" at ${(await ltLook('gamma')).size}px, expected 20px`;
			// text that is no size is ignored and the field shows the real size again
			await ltSelectWord('gamma');
			await ev(`(() => { const i = document.querySelector('.betternotebook-text-bar .betternotebook-text-size'); i.focus(); i.select(); return true })()`);
			await s.send('Input.insertText', { text: 'abc' });
			await key('Enter', 'Enter', 13);
			await sleep(300);
			if (Math.abs((await ltLook('gamma')).size - 20) > 0.6) return 'typing "abc" as size changed the text size';
			await ltSelectWord('gamma');
			if ((await sizeField()) !== '15') return `after "abc" the size field shows "${await sizeField()}", expected 15`;
			// a mixed selection shows an empty field
			await ev(`document.querySelector('.betternotebook-text-editor').focus(); document.execCommand('selectAll'); true`);
			await sleep(250);
			if ((await sizeField()) !== '') return `with sizes 12/28/15 selected the size field shows "${await sizeField()}", expected empty`;
			// font: the select "Font"
			await ltSelectWord('alpha');
			const set = await ev(`(() => { const sel = document.querySelector('.betternotebook-text-bar select.betternotebook-text-font'); if (!sel || ![...sel.options].some(o => o.value === 'courier')) return false; sel.value = 'courier'; sel.dispatchEvent(new Event('change', { bubbles: true })); return true })()`);
			if (!set) return 'no Font select with Courier';
			await sleep(300);
			if (!/courier/i.test((await ltLook('alpha')).family)) return `"alpha" is shown in ${(await ltLook('alpha')).family}, expected Courier`;
			if (/courier/i.test((await ltLook('beta')).family)) return 'the other words changed font too';
			await ltSelectWord('alpha');
			const shown = await ev(`document.querySelector('.betternotebook-text-bar select.betternotebook-text-font').value`);
			if (shown !== 'courier') return `the font select shows "${shown}" for the Courier word`;
			if (!(await ltCommit())) return 'could not end editing';
			const box = await ltBox(id);
			const p = ltExpectProps(box, [
				['beta', 'size', 28], ['gamma', 'size', 15], ['alpha', 'size', null],
				['alpha', 'font', 'courier'], ['beta', 'font', null], ['gamma', 'font', null],
			]);
			if (p) return p;
			if (box.fontSize !== 12 || box.fontFamily !== 'default') return `the box defaults changed (${box.fontSize} pt, ${box.fontFamily}); only the selection should`;
		} finally {
			await ltCommit();
			await ltSweep();
		}
	});

	await step('text colour and highlight', async () => {
		const bad = await ltShow(800, 1000);
		if (bad) return bad;
		await ltSweep();
		const made = await ltNewText(490, 830, 240, 'alpha beta gamma');
		if (made.problem) return made.problem;
		const id = made.id;
		const openPanel = async (label) => {
			if (!(await ltBarBtn(label))) return false;
			await sleep(250);
			return ev(`!!document.querySelector('.betternotebook-text-panel .betternotebook-text-swatches')`);
		};
		try {
			// text colour for "beta"
			if (!(await ltSelectWord('beta'))) return 'cannot select "beta"';
			if (!(await openPanel('Text color'))) return 'the "Text color" button opened no colour panel';
			const base = await ltLook('alpha');
			const hex1 = await ltSwatch(0, 2);
			if (!hex1) return 'no palette swatch in the colour panel';
			await sleep(300);
			if (!ltSame((await ltLook('beta')).color, hex1)) return `"beta" is ${(await ltLook('beta')).color}, expected ${hex1}`;
			if (!ltSame((await ltLook('alpha')).color, base.color) || !ltSame((await ltLook('gamma')).color, base.color)) return 'other words changed colour too';
			await ltSelectWord('beta');
			const swatchVar = await ev(`document.querySelector('.betternotebook-text-bar .betternotebook-text-color-btn[aria-label="Text color"]').style.getPropertyValue('--bn-swatch')`);
			if (!ltSame(swatchVar, hex1)) return `the colour button shows ${swatchVar} for a ${hex1} word`;
			// highlight for "gamma"
			await ltSelectWord('gamma');
			if (!(await openPanel('Highlight'))) return 'the "Highlight" button opened no panel';
			const hex2 = await ltSwatch(0, 4);
			await sleep(300);
			const g = await ltLook('gamma');
			if (!ltSame(g.bg, hex2)) return `"gamma" background is ${g.bg}, expected ${hex2}`;
			if (!ltSame(g.color, base.color)) return 'highlighting changed the text colour';
			const a = await ltLook('alpha');
			if (ltRgb(a.bg) && a.bg !== 'rgba(0, 0, 0, 0)' && ltSame(a.bg, hex2)) return 'the highlight spread to other words';
			// "No highlight" and "Box color" take them off again
			await ltSelectWord('gamma');
			await openPanel('Highlight');
			if (!(await ltSwatchNone(0))) return 'no "No highlight" swatch';
			await sleep(300);
			const g2 = await ltLook('gamma');
			if (g2.bg !== 'rgba(0, 0, 0, 0)' && g2.bg !== 'transparent') return `"gamma" still has background ${g2.bg} after "No highlight"`;
			await ltSelectWord('beta');
			await openPanel('Text color');
			if (!(await ltSwatchNone(0))) return 'no "Box color" swatch';
			await sleep(300);
			if (!ltSame((await ltLook('beta')).color, base.color)) return `"Box color" did not give "beta" the box colour back (${(await ltLook('beta')).color})`;
			// "More…" opens the full picker
			await ltSelectWord('alpha');
			await openPanel('Text color');
			const more = await ev(`(() => { const b = document.querySelector('.betternotebook-text-panel .betternotebook-text-swatch.is-more'); b?.click(); return !!b })()`);
			if (!more) return 'no "More…" swatch';
			await sleep(400);
			const modal = await ev(`(() => { const i = document.querySelector('.modal .betternotebook-hex-input'); if (!i) return false; i.value = '#123456'; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); document.querySelector('.modal .betternotebook-modal-footer .mod-cta')?.click(); return true })()`);
			if (!modal) return '"More…" opened no colour picker';
			await sleep(400);
			if (!ltSame((await ltLook('alpha')).color, '#123456')) return `after the picker "alpha" is ${(await ltLook('alpha')).color}, expected #123456`;
			// a colour of the toolbar palette colours the selection while a box is edited
			await ltSelectWord('beta');
			const tb = await ev(`(() => { const b = document.querySelectorAll('.betternotebook-toolbar .betternotebook-color-btn')[3]; if (!b) return null; b.click(); return b.title.split(/\\s/)[0] })()`);
			if (!tb) return 'no toolbar colour button to try';
			await sleep(300);
			if (!ltSame((await ltLook('beta')).color, tb)) return `toolbar colour ${tb} did not colour the selected word (it is ${(await ltLook('beta')).color})`;
			if (!(await ltCommit())) return 'could not end editing';
			const box = await ltBox(id);
			const p = ltExpectProps(box, [['alpha', 'color', '#123456'], ['beta', 'color', tb.toLowerCase()], ['gamma', 'color', null], ['gamma', 'highlight', null], ['alpha', 'highlight', null]]);
			if (p) return `saved text: ${p}`;
		} finally {
			await ltCommit();
			await ltSweep();
			await ltPen(0);
		}
	});

	await step('text design: preset, border, background, callout', async () => {
		const bad = await ltShow(800, 1000);
		if (bad) return bad;
		await ltSweep();
		const made = await ltNewText(490, 830, 240, 'Design test');
		if (made.problem) return made.problem;
		const id = made.id;
		const style = async () => (await ltBox(id)).style;
		const label = (text) => ev(`(() => { const l = [...document.querySelectorAll('.betternotebook-text-panel .betternotebook-text-panel-label')].find(l => l.textContent.trim() === ${ltQ(text)}); return !!l })()`);
		try {
			if (!(await ltBarBtn('Design'))) return 'no "Design" button';
			await sleep(300);
			if (!(await label('Presets'))) return 'the Design panel has no Presets section';
			// presets
			if (!(await ev(`(() => { const b = document.querySelector('.betternotebook-text-preset[title="Key point"]'); b?.click(); return !!b })()`))) return 'no "Key point" preset';
			await sleep(300);
			let st = await style();
			if (!st.background || !(st.borderWidth > 0)) return `"Key point" gave no background/border (${JSON.stringify(st)})`;
			if (!(await ev(`!!document.querySelector('.betternotebook-text-preset.is-active[title="Key point"]')`))) return 'the chosen preset is not highlighted in the panel';
			if (!(await ev(`(() => { const b = document.querySelector('.betternotebook-text-preset[title="Plain"]'); b?.click(); return !!b })()`))) return 'no "Plain" preset';
			await sleep(300);
			st = await style();
			if (st.background || st.borderWidth !== 0) return `"Plain" still has a background or border (${JSON.stringify(st)})`;
			// border colour, width, none
			const bc = await ltSwatch(0, 3);
			if (!bc) return 'no border colour swatch';
			await sleep(300);
			st = await style();
			if (!ltSame(st.borderColor, bc) || !(st.borderWidth > 0)) return `border colour ${st.borderColor}/${st.borderWidth}, expected ${bc} with a visible width`;
			if (!(await ltPanelItem('3'))) return 'no border width 3';
			await sleep(300);
			st = await style();
			if (st.borderWidth !== 3) return `border width ${st.borderWidth}, expected 3`;
			if (!(await ltSwatchNone(0))) return 'no "None" swatch for the border';
			await sleep(300);
			st = await style();
			if (st.borderWidth !== 0 || st.borderColor) return `after "None" the border is still there (${st.borderWidth}, ${st.borderColor})`;
			// background colour, opacity, none
			const bg = await ltSwatch(1, 5);
			if (!bg) return 'no background swatch';
			await sleep(300);
			st = await style();
			if (!ltSame(st.background, bg)) return `background ${st.background}, expected ${bg}`;
			const op = await ev(`(() => { const r = document.querySelector('.betternotebook-text-panel input.betternotebook-text-opacity'); if (!r) return false; r.value = '40'; r.dispatchEvent(new Event('input', { bubbles: true })); r.dispatchEvent(new Event('change', { bubbles: true })); return true })()`);
			if (!op) return 'no "Background opacity" slider';
			await sleep(300);
			st = await style();
			if (Math.abs(st.backgroundOpacity - 0.4) > 0.01) return `background opacity ${st.backgroundOpacity}, expected 0.4`;
			if (!(await ltSwatchNone(1))) return 'no "None" swatch for the background';
			await sleep(300);
			st = await style();
			if (st.background) return `after "None" the background is still ${st.background}`;
			// corners and padding
			if (!(await ltPanelItem('Round'))) return 'no "Round" corner button';
			await sleep(300);
			if (!((await style()).radius > 0)) return 'Round corners did not round the box';
			if (!(await ltPanelItem('Square'))) return 'no "Square" corner button';
			await sleep(300);
			if ((await style()).radius !== 0) return 'Square corners did not square the box';
			if (!(await ltPanelItem('16'))) return 'no padding 16';
			await sleep(300);
			if ((await style()).padding !== 16) return `padding ${(await style()).padding}, expected 16`;
			// callout: type, title, none
			const typ = await ev(`(() => { const s = document.querySelector('.betternotebook-text-panel select.betternotebook-text-callout-type'); if (!s || ![...s.options].some(o => o.value === 'tip')) return false; s.value = 'tip'; s.dispatchEvent(new Event('change', { bubbles: true })); return true })()`);
			if (!typ) return 'no callout Type select with Tip';
			await sleep(400);
			st = await style();
			if (st.callout !== 'tip') return `callout type is ${st.callout}, expected tip`;
			if (!(await ev(`!!document.querySelector('.betternotebook-text-editor [data-bn-callout="tip"]')`))) return 'the open box shows no callout header';
			const hasTitleField = await ev(`(() => { const i = document.querySelector('.betternotebook-text-panel input.betternotebook-text-callout-title'); if (!i) return false; i.focus(); i.select(); return true })()`);
			if (!hasTitleField) return 'no callout "Title" field after choosing a type';
			await s.send('Input.insertText', { text: 'My tip title' });
			await key('Enter', 'Enter', 13);
			await sleep(400);
			st = await style();
			if (st.calloutTitle !== 'My tip title') return `callout title is "${st.calloutTitle}", expected "My tip title"`;
			const header = await ev(`document.querySelector('.betternotebook-text-editor [data-bn-callout]')?.textContent.trim() ?? null`);
			if (!header || !header.includes('My tip title')) return `the callout header reads "${header}"`;
			const none = await ev(`(() => { const s = document.querySelector('.betternotebook-text-panel select.betternotebook-text-callout-type'); if (!s) return false; s.value = ''; s.dispatchEvent(new Event('change', { bubbles: true })); return true })()`);
			if (!none) return 'callout Type select vanished';
			await sleep(400);
			st = await style();
			if (st.callout || st.calloutTitle) return `choosing None left the callout (${st.callout}, ${st.calloutTitle})`;
			if (await ev(`!!document.querySelector('.betternotebook-text-editor [data-bn-callout]')`)) return 'the callout header is still shown after None';
			// everything survives ending the edit. A callout type brings its own look; "None" only removes the
			// callout itself, so the box keeps the look it shows now
			const shown = await style();
			if (!(await ltCommit())) return 'could not end editing';
			const box = await ltBox(id);
			if (!box || ltPlain(box) !== 'Design test') return 'the text is gone after the design changes';
			if (JSON.stringify(box.style) !== JSON.stringify(shown)) return `saved style ${JSON.stringify(box.style)} differs from the one shown ${JSON.stringify(shown)}`;
		} finally {
			await ltCommit();
			await ltSweep();
		}
	});

	await step('text box in front, behind, locked', async () => {
		const bad = await ltShow(800, 1000);
		if (bad) return bad;
		await ltSweep();
		const top = 830;
		// a thick dark stroke across where the box will be
		await ltPen(0);
		await ev(`(() => { const ws = document.querySelectorAll('.betternotebook-toolbar .betternotebook-width-btn'); ws[ws.length - 1]?.click(); return true })()`);
		const ink = await ev(`__fc.v().currentStyle.color`);
		await ev(`__fc.draw(__fc.line(600, ${top + 14}, 720, ${top + 14}, 12))`);
		const made = await ltNewText(490, top, 240, 'Layer test');
		if (made.problem) return made.problem;
		const id = made.id;
		// an opaque white box ("Card" preset), so in front it hides the ink below it
		if (!(await ltBarBtn('Design'))) return 'no "Design" button';
		await sleep(250);
		if (!(await ev(`(() => { const b = document.querySelector('.betternotebook-text-preset[title="Card"]'); b?.click(); return !!b })()`))) return 'no "Card" preset';
		await sleep(300);
		const pixel = () => ev(`(() => { const pc = __demo.pc(); const k = pc.canvas.width / pc.cssWidth; const d = pc.ctx.getImageData(Math.round(660 * k), Math.round(${top + 14} * k), 1, 1).data; return [d[0], d[1], d[2]] })()`);
		const near = (px, c) => px.every((v, i) => Math.abs(v - c[i]) <= 45);
		const inkRgb = ltRgb(ink);
		try {
			const layerLabel = (await ltBarState('In front of the ink'))?.label;
			if (!layerLabel) return 'a new box (behind the ink) has no "In front of the ink" button';
			await ltCommit();
			await sleep(500);
			let px = await pixel();
			if (!near(px, inkRgb)) return `by default the box is not behind the ink: pixel ${px} where the ink ${ink} crosses it`;
			// in front
			if (!(await ltOpen(id))) return 'could not reopen the box';
			if (!(await ltBarBtn('In front of the ink'))) return 'no "In front of the ink" button';
			await sleep(300);
			if (!(await ltBarState('Behind the ink'))) return 'after "In front of the ink" the button does not offer "Behind the ink"';
			await ltCommit();
			await sleep(500);
			if ((await ltBox(id)).layer !== 'front') return 'the box is not marked as in front';
			px = await pixel();
			if (!near(px, [255, 255, 255])) return `in front of the ink the white box should hide the stroke, pixel is ${px}`;
			// behind again
			if (!(await ltOpen(id))) return 'could not reopen the box (2)';
			if (!(await ltBarBtn('Behind the ink'))) return 'no "Behind the ink" button';
			await sleep(300);
			await ltCommit();
			await sleep(500);
			px = await pixel();
			if (!near(px, inkRgb)) return `behind the ink the stroke should show again, pixel is ${px}`;
			// lock
			if (!(await ltOpen(id))) return 'could not reopen the box (3)';
			if (!(await ltBarBtn('Lock'))) return 'no "Lock" button';
			await sleep(400);
			if (!(await ltBox(id)).isLocked) return 'the box is not locked after "Lock"';
			if (await ev(`!!document.querySelector('.betternotebook-text-editor')`)) return 'a locked box is still open for editing';
			// tapping a locked box does not edit it, it offers "Unlock"
			await ltTap(500, top + 8);
			if (await ev(`!!document.querySelector('.betternotebook-text-editor')`)) return 'a locked box opened for editing when tapped';
			const unlockText = await ev(`document.querySelector('.betternotebook-text-bar.is-locked button')?.textContent.trim() ?? null`);
			if (!unlockText || !unlockText.includes('Unlock')) return `tapping a locked box shows "${unlockText}", expected an Unlock button`;
			// the lasso leaves a locked box alone
			await ev(`document.querySelector('.betternotebook-text-bar.is-locked')?.remove(); true`);
			const sel = await ltLasso(480, top - 10, 745, top + 50);
			const lassoTook = !!sel && sel.texts.includes(id);
			await ltDeselect();
			if (lassoTook) return 'the lasso selected a locked text box (it could be moved or deleted)';
			// unlock
			await ltTap(500, top + 8);
			if (!(await ev(`(() => { const b = document.querySelector('.betternotebook-text-bar.is-locked button'); b?.click(); return !!b })()`))) return 'no Unlock button after tapping the locked box';
			await sleep(500);
			if ((await ltBox(id)).isLocked) return 'the box is still locked after "Unlock"';
			if (!(await ev(`!!document.querySelector('.betternotebook-text-editor')`))) return 'after "Unlock" the box did not open for editing';
			await ltCommit();
		} finally {
			await ltCommit();
			await ltSweep();
			await ltPen(0);
		}
	});

	await step('text copy, cut and paste inside a text box', async () => {
		const bad = await ltShow(800, 1000);
		if (bad) return bad;
		await ltSweep();
		const made = await ltNewText(490, 830, 240, 'one two three');
		if (made.problem) return made.problem;
		const id = made.id;
		// Real ClipboardEvents with a DataTransfer, sent to the editor (the OS clipboard is not reachable from here)
		const copyOrCut = (type) => ev(`(() => { const ed = document.querySelector('.betternotebook-text-editor'); const dt = new DataTransfer(); const e = new ClipboardEvent(${ltQ(type)}, { clipboardData: dt, bubbles: true, cancelable: true }); ed.dispatchEvent(e); return dt.getData('text/plain') })()`);
		const paste = (text) => ev(`(() => { const ed = document.querySelector('.betternotebook-text-editor'); const dt = new DataTransfer(); dt.setData('text/plain', ${ltQ(text)}); const e = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }); ed.dispatchEvent(e); return e.defaultPrevented })()`);
		const edText = async () => { await sleep(250); return ev(`document.querySelector('.betternotebook-text-editor')?.textContent ?? null`); };
		try {
			const n0 = await ev(`__fc.count()`);
			// copy
			if (!(await ltSelectWord('two'))) return 'cannot select "two"';
			const copied = await copyOrCut('copy');
			if (copied !== 'two') return `copy put "${copied}" on the clipboard, expected "two"`;
			if ((await edText()) !== 'one two three') return `copying changed the text to "${await edText()}"`;
			// cut
			await ltSelectWord('one');
			const cut = await copyOrCut('cut');
			if (cut !== 'one') return `cut put "${cut}" on the clipboard, expected "one"`;
			if ((await edText()) !== ' two three') return `after cutting "one" the text is "${await edText()}", expected " two three"`;
			// paste at the end
			await ltCaretToEnd();
			await paste('one');
			if ((await edText()) !== ' two threeone') return `pasting at the end gave "${await edText()}", expected " two threeone"`;
			// paste over a selection replaces it
			await ltSelectWord('two');
			await paste('TWO');
			if ((await edText()) !== ' TWO threeone') return `pasting over "two" gave "${await edText()}", expected " TWO threeone"`;
			// pasting into a text box never pastes a lasso clipboard or an image onto the page
			const n1 = await ev(`__fc.count()`);
			if (JSON.stringify(n1) !== JSON.stringify(n0)) return `pasting into the box changed the page: ${JSON.stringify(n0)} -> ${JSON.stringify(n1)}`;
			if (!(await ltCommit())) return 'could not end editing';
			const box = await ltBox(id);
			if (!box || ltPlain(box) !== ' TWO threeone') return `saved text is "${box && ltPlain(box)}"`;
		} finally {
			await ltCommit();
			await ltSweep();
		}
	});
	// ============================================================ end STEPS ====

}
