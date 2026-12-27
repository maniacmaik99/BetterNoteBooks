// The recorded scenes. Each one gets a fresh notebook in the demo vault.
import { makeWorksheet } from './assets/make-worksheet.mjs';
import { connect } from './cdp.mjs';
import { textToStrokes, textWidth } from './handwriting.mjs';
import { closeModals, drag, drawStrokes, install, sleep, tapAt, tapButton } from './stage.mjs';

const INK = '#242424';

/**
 * Opens a fresh notebook. Shape recognition is off unless a scene shows it:
 * a pen held still between two recorded frames would otherwise snap letters.
 */
async function notebook(s, name, { shapes = false, sidebar = false, zoom = 1.3 } = {}) {
	await install(s);
	await closeModals(s);
	await s.evaluate(`app.plugins.plugins.betternotebooks.settings.shapeRecognitionEnabled = ${shapes}; true`);
	await s.evaluate(`__demo.open(${JSON.stringify(name)})`);
	await install(s);
	await s.evaluate(`(async () => {
		const v = __demo.view();
		v.selectTool('pen');
		v.selectColor('${INK}');
		const toggle = __demo.btn('Toggle topics & pages sidebar');
		const open = !!v.containerEl.querySelector('.betternotebook-sidebar:not(.is-collapsed)')?.offsetParent;
		if (toggle && open !== ${sidebar}) toggle.click();
		v.zoomController.setZoom(${zoom});
		v.containerEl.querySelector('.betternotebook-scroll-container')?.scrollTo(0, 0);
		__demo.cursor(-50, -50, 'hide');
		await new Promise((r) => setTimeout(r, 400));
		return true;
	})()`);
}

async function write(s, frame, text, x, y, { size = 26, seed = 1, perFrame = 14 } = {}) {
	await drawStrokes(s, textToStrokes(text, { x, y, size, seed }), frame, { perFrame });
}

/** Puts the open notebook at a zoom, scrolled to the top, sidebar closed. */
async function frameView(s, { zoom = 1.3, sidebar = false } = {}) {
	await s.evaluate(`(async () => {
		const v = __demo.view();
		const toggle = __demo.btn('Toggle topics & pages sidebar');
		const open = !!v.containerEl.querySelector('.betternotebook-sidebar:not(.is-collapsed)')?.offsetParent;
		if (toggle && open !== ${sidebar}) toggle.click();
		v.zoomController.setZoom(${zoom});
		v.containerEl.querySelector('.betternotebook-scroll-container')?.scrollTo(0, 0);
		await new Promise((r) => setTimeout(r, 400));
		return true;
	})()`);
}

/** Writes without recording (for set-up content). */
async function writeQuietly(s, text, x, y, opts = {}) {
	await drawStrokes(s, textToStrokes(text, { x, y, size: opts.size ?? 26, seed: opts.seed ?? 1 }), async () => {}, { perFrame: 200 });
	await s.evaluate(`__demo.cursor(-50, -50, 'hide'); true`);
}

/** A hand-drawn closed loop around a centre (for circles and lasso). */
function loop(cx, cy, rx, ry, { turns = 1.06, wobble = 3, n = 70, start = -2.2 } = {}) {
	const pts = [];
	for (let k = 0; k <= n; k++) {
		const a = start + (k / n) * Math.PI * 2 * turns;
		const w = Math.sin(k * 0.7) * wobble;
		pts.push({ x: cx + (rx + w) * Math.cos(a), y: cy + (ry + w) * Math.sin(a), pressure: 0.5 });
	}
	return pts;
}

/** Draws a stroke and keeps the pen still until the shape snaps. */
async function drawAndHold(s, frame, pts, { holdMs = 1100 } = {}) {
	await s.evaluate(`__demo.pen('pointerdown', ${JSON.stringify(pts[0])})`);
	for (let k = 1; k < pts.length; k += 3) {
		await s.evaluate(`for (const p of ${JSON.stringify(pts.slice(k, k + 3))}) __demo.pen('pointermove', p, { pressure: 0.5 })`);
		await frame();
	}
	const end = Date.now() + holdMs;
	while (Date.now() < end) await frame();
	await s.evaluate(`__demo.pen('pointerup', ${JSON.stringify(pts[pts.length - 1])})`);
	await frame(4);
}

/** Types into the focused text box, a few characters per frame. */
async function type(s, frame, text, { perFrame = 2 } = {}) {
	const chars = [...text];
	for (let k = 0; k < chars.length; k += perFrame) {
		for (const ch of chars.slice(k, k + perFrame)) await s.send('Input.insertText', { text: ch });
		await frame();
	}
}

/** Presses a key in the focused text box (modifiers: 2 = Ctrl). Enter needs its char event to split blocks. */
async function key(s, frame, name, modifiers = 0) {
	const codes = { Enter: ['Enter', 13], Escape: ['Escape', 27], b: ['KeyB', 66] };
	const [code, vk] = codes[name];
	await s.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: name, code, windowsVirtualKeyCode: vk, modifiers });
	if (name === 'Enter') await s.send('Input.dispatchKeyEvent', { type: 'char', key: 'Enter', text: '\r', windowsVirtualKeyCode: 13 });
	await s.send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code, windowsVirtualKeyCode: vk, modifiers });
	await frame(2);
}

const pageOf = (s, sel) => s.evaluate(`__demo.pageOf(${JSON.stringify(sel)})`);

export const scenes = {
	/** Writing, then highlighting under the ink. */
	async handwriting(s, frame) {
		await notebook(s, 'Mathematics/Linear Algebra');
		await frame(6);
		await write(s, frame, 'Linear Algebra - Lecture 3', 60, 90, { size: 34, perFrame: 16 });
		const lines = ['Eigenvalues and eigenvectors', 'A v = k v  with  v != 0', 'det(A - k I) = 0'];
		for (const [i, l] of lines.entries()) await write(s, frame, l, 60, 160 + i * 52, { seed: i + 2, perFrame: 16 });
		await tapButton(s, frame, 'Highlighter');
		await tapButton(s, frame, '#eab308');
		const y = 160 + 2 * 52 - 9;
		const w = textWidth(lines[2], 26);
		await drag(s, frame, { x: 52, y }, { x: 68 + w, y: y + 1 }, { steps: 14, hold: 2 });
		await s.evaluate(`__demo.cursor(-50, -50, 'hide'); true`);
		await frame(25);
	},

	/** Draw and hold: a circle snaps, becomes an ellipse and turns; a line snaps and bends. */
	async shapes(s, frame) {
		await notebook(s, 'Mathematics/Geometry', { shapes: true });
		await writeQuietly(s, 'Shapes', 60, 80, { size: 32 });
		await frame(5);
		await drawAndHold(s, frame, loop(230, 260, 80, 78));
		await tapAt(s, frame, { x: 310, y: 260 });
		const bottom = await pageOf(s, '[data-handle-id="h_rad_y"]');
		await drag(s, frame, bottom, { x: bottom.x, y: bottom.y - 38 }, { steps: 12, pointerType: 'mouse' });
		const rot = await pageOf(s, '.betternotebook-rotate-handle');
		const c = { x: 230, y: 260 };
		const r = Math.hypot(rot.x - c.x, rot.y - c.y);
		await drag(s, frame, rot, { x: c.x + r * Math.sin(Math.PI / 4), y: c.y - r * Math.cos(Math.PI / 4) }, { steps: 14, pointerType: 'mouse', hold: 4 });
		await tapAt(s, frame, { x: 600, y: 600 }, { linger: 4 });
		const line = [];
		for (let k = 0; k <= 40; k++) line.push({ x: 420 + k * 6, y: 220 + k * 2.2 + Math.sin(k / 3) * 2, pressure: 0.5 });
		await drawAndHold(s, frame, line);
		await tapAt(s, frame, { x: 540, y: 264 });
		const mid = await pageOf(s, '.betternotebook-shape-handle.role-mid');
		await drag(s, frame, mid, { x: mid.x - 25, y: mid.y + 70 }, { steps: 14, pointerType: 'mouse', hold: 4 });
		await tapAt(s, frame, { x: 600, y: 650 }, { linger: 2 });
		await s.evaluate(`__demo.cursor(-50, -50, 'hide'); true`);
		await frame(22);
	},

	/** Snapping to angles, and a line that stretches, bends and moves by its handles. */
	async angles(s, frame) {
		const caption = (text) => s.evaluate(`__demo.caption(${JSON.stringify(text)}); true`);
		const mouse = { pointerType: 'mouse' };
		const line = (x0, y0, x1, y1) => Array.from({ length: 40 }, (_, k) => ({ x: x0 + ((x1 - x0) * k) / 39, y: y0 + ((y1 - y0) * k) / 39 + Math.sin(k / 3) * 2, pressure: 0.5 }));
		const button = async (sel) => {
			await s.evaluate(`__demo.hover(document.querySelector(${JSON.stringify(sel)})); true`);
			await frame(5);
			await s.evaluate(`__demo.tap(document.querySelector(${JSON.stringify(sel)})); true`);
			await frame(6);
		};
		await notebook(s, 'Mathematics/Angles', { shapes: true });
		try {
			await caption('Hold a line: nearly level becomes level');
			await drawAndHold(s, frame, line(90, 330, 400, 341));
			await frame(6);

			await caption('Pull an end: it shows the angle and snaps');
			const end = await pageOf(s, '.betternotebook-shape-handle.role-end');
			const mid = { x: 340, y: 235 };
			await drag(s, frame, end, mid, { steps: 14, ...mouse, hold: 6 });
			await drag(s, frame, mid, { x: 312, y: 116 }, { steps: 14, ...mouse, hold: 10 });

			await caption('Pull the middle: it only bends');
			const m = await pageOf(s, '.betternotebook-shape-handle.role-mid');
			await drag(s, frame, m, { x: m.x + 45, y: m.y + 45 }, { steps: 12, ...mouse, hold: 5 });

			await caption('The arrows move the whole line');
			const g = await pageOf(s, '.betternotebook-shape-handle.role-move');
			await drag(s, frame, g, { x: g.x + 230, y: g.y + 30 }, { steps: 14, ...mouse, hold: 5 });

			await caption('Choose the angles, or switch it off');
			await button('.betternotebook-toolbar-group.angles .small-caret');
			await frame(22);
			await s.evaluate(`document.querySelector('.is-angle-popover')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); __demo.view().closeAllPopovers(); true`);
			await button('.betternotebook-angle-btn');
			await frame(10);
			await button('.betternotebook-angle-btn');
			await s.evaluate(`__demo.cursor(-50, -50, 'hide'); true`);
			await frame(8);
		} finally {
			await caption('');
			await s.evaluate(`(() => { const p = __demo.view().plugin; p.settings.angleSnapEnabled = true; p.applyLiveSettings(); void p.saveSettings(); return true; })()`);
		}
	},

	/** Lasso: select, move and turn handwriting and shapes together. */
	async lasso(s, frame) {
		await notebook(s, 'Biology/Cell Biology');
		await writeQuietly(s, 'Cell structure', 60, 85, { size: 32 });
		await writeQuietly(s, 'nucleus', 110, 190, { seed: 3 });
		await writeQuietly(s, 'membrane', 110, 240, { seed: 4 });
		await drawStrokes(s, [loop(330, 215, 55, 45, { wobble: 2 })], async () => {}, { perFrame: 200 });
		await frame(5);
		await tapButton(s, frame, 'Lasso tool');
		await drawStrokes(s, [loop(245, 212, 190, 80, { wobble: 4, n: 60, turns: 1.02 })], frame, { perFrame: 3 });
		await frame(8);
		await drag(s, frame, { x: 245, y: 212 }, { x: 320, y: 360 }, { steps: 14, hold: 3 });
		const rot = await pageOf(s, '.betternotebook-lasso-overlay .betternotebook-rotate-handle');
		const box = await s.evaluate(`__demo.pageOf('.betternotebook-lasso-box')`);
		const r = Math.hypot(rot.x - box.x, rot.y - box.y);
		await drag(s, frame, rot, { x: box.x + r * Math.sin(-0.35), y: box.y - r * Math.cos(-0.35) }, { steps: 14, pointerType: 'mouse', hold: 4 });
		await s.evaluate(`__demo.cursor(-50, -50, 'hide'); true`);
		await frame(22);
	},

	/** The pen's side button opens the radial menu: hold, slide to a colour, let go. */
	async radial(s, frame) {
		// The side button may be set to another tool in the demo vault
		const setBarrel = (v) => s.evaluate(`(() => { const c = app.plugins.plugins.betternotebooks.settings, old = c.penBarrelAction; c.penBarrelAction = ${JSON.stringify(v)}; return old; })()`);
		const old = await setBarrel('radial');
		try {
			await notebook(s, 'History/French Revolution');
			await writeQuietly(s, 'The French Revolution', 60, 90, { size: 32 });
			await writeQuietly(s, '1789  Storming of the Bastille', 60, 165, { seed: 5 });
			await frame(6);
			const side = { buttons: 2, button: 2 };
			// Pick blue: the menu opens under the pen, colours sit on the outer ring
			const at = { x: 420, y: 300 };
			await s.evaluate(`__demo.hover(${JSON.stringify(at)})`);
			await frame(5);
			await drag(s, frame, at, { x: at.x + 58, y: at.y - 58 }, { ...side, steps: 10, hold: 6 });
			await frame(4);
			await write(s, frame, 'Declaration of the Rights of Man', 60, 217, { seed: 6, perFrame: 16 });
			// Pick the highlighter from the inner ring
			const at2 = { x: 470, y: 330 };
			await s.evaluate(`__demo.hover(${JSON.stringify(at2)})`);
			await frame(5);
			await drag(s, frame, at2, { x: at2.x + 38, y: at2.y - 29 }, { ...side, steps: 10, hold: 6 });
			await frame(3);
			// …and yellow from the outer ring
			const at3 = { x: 500, y: 250 };
			await s.evaluate(`__demo.hover(${JSON.stringify(at3)})`);
			await frame(4);
			await drag(s, frame, at3, { x: at3.x, y: at3.y + 82 }, { ...side, steps: 10, hold: 6 });
			await frame(3);
			const w = textWidth('1789  Storming of the Bastille', 26);
			await drag(s, frame, { x: 54, y: 156 }, { x: 66 + w, y: 157 }, { steps: 14, hold: 2 });
			await s.evaluate(`__demo.cursor(-50, -50, 'hide'); true`);
			await frame(22);
		} finally {
			await setBarrel(old);
		}
	},

	/** A worksheet PDF becomes notebook pages: fill it in, then export it again. */
	async pdf(s, frame) {
		await notebook(s, 'Physics/Mechanics');
		// Drop the notebook of an earlier run, so the import gets the same name again
		await s.evaluate(`(async () => { for (const f of app.vault.getFiles().filter((f) => f.path.startsWith('Notebooks/Physics Worksheet'))) await app.vault.delete(f); return true; })()`);
		await makeWorksheet(s);
		await frame(4);
		await s.evaluate(`(() => { const pl = app.plugins.plugins.betternotebooks; pl.openPdfImport(app.vault.getAbstractFileByPath('Physics Worksheet.pdf')); return true; })()`);
		await sleep(400);
		await frame(10);
		const cta = `[...document.querySelectorAll('.modal .betternotebook-modal-footer .mod-cta')].pop()`;
		await s.evaluate(`__demo.hover(${cta})`);
		await frame(6);
		await s.evaluate(`__demo.tap(${cta})`);
		await frame(2);
		// Wait for the pages, recording the hand-over
		for (let k = 0; k < 40; k++) {
			const ready = await s.evaluate(`(() => { const v = __demo.view(); return !!v && v.file?.basename !== 'Physics' && v.pageCanvases.size > 0; })()`);
			if (ready) break;
			await sleep(150);
		}
		await install(s);
		await s.evaluate(`__demo.view().selectTool('pen'); __demo.view().selectColor('#1a56db'); __demo.cursor(-50, -50, 'hide'); true`);
		await frameView(s, { zoom: 1.1 });
		await frame(10);
		await write(s, frame, 'a = 24 / 8 = 3 m/s', 110, 300, { seed: 7, perFrame: 16 });
		await write(s, frame, '2', 114 + textWidth('a = 24 / 8 = 3 m/s', 26), 288, { size: 15, seed: 7 });
		await write(s, frame, 's = (0 + 24) / 2 x 8 = 96 m', 110, 345, { seed: 8, perFrame: 16 });
		await write(s, frame, 't = 2.0 s', 110, 548, { seed: 9, perFrame: 14 });
		await s.evaluate(`__demo.view().selectColor('#d92525'); true`);
		const x0 = 110 + textWidth('s = (0 + 24) / 2 x 8 = ', 26);
		const wv = textWidth('96 m', 26);
		await drawStrokes(s, [loop(x0 + wv / 2, 336, wv / 2 + 14, 22, { wobble: 1.5, n: 50 })], frame, { perFrame: 4 });
		await frame(8);
		// Export the filled-in sheet (stops at the dialog: saving opens a system file picker)
		await s.evaluate(`__demo.view().openExport(); true`);
		await sleep(300);
		await frame(6);
		const exp = `[...document.querySelectorAll('.modal .betternotebook-modal-footer .mod-cta')].pop()`;
		await s.evaluate(`__demo.hover(${exp})`);
		await frame(22);
		await s.evaluate(`__demo.cursor(-50, -50, 'hide'); true`);
		await closeModals(s);
	},

	/** Text boxes: a heading by Markdown shortcut, formatting, a key-point callout, then handwriting next to them. */
	async textboxes(s, frame) {
		await notebook(s, 'Mathematics/Geometry');
		await frame(6);
		await tapButton(s, frame, 'Text');
		await tapAt(s, frame, { x: 60, y: 70 });
		await type(s, frame, '# Exercise 1');
		await key(s, frame, 'Enter');
		await type(s, frame, 'Find the angle ');
		await key(s, frame, 'b', 2);
		await type(s, frame, 'x');
		await key(s, frame, 'b', 2);
		await type(s, frame, ' in the triangle.');
		await frame(6);
		// Make "x" red: select it, pick red in the palette
		await s.evaluate(`(() => {
			const ed = document.querySelector('.betternotebook-text-editor');
			const w = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT);
			for (let n; (n = w.nextNode()); ) if (n.data === 'x') { const r = document.createRange(); r.selectNodeContents(n); getSelection().removeAllRanges(); getSelection().addRange(r); return true; }
			return false;
		})()`);
		await frame(4);
		await tapButton(s, frame, '#d92525');
		// The angle in a bigger size from the size list
		await s.evaluate(`(() => {
			const ed = document.querySelector('.betternotebook-text-editor');
			const w = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT);
			for (let n; (n = w.nextNode()); ) { const i = n.data.indexOf('angle'); if (i >= 0) { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 5); getSelection().removeAllRanges(); getSelection().addRange(r); return true; } }
			return false;
		})()`);
		await frame(4);
		const toggle = `document.querySelector('.betternotebook-text-bar .betternotebook-size-combo-toggle')`;
		await s.evaluate(`__demo.hover(${toggle})`);
		await frame(3);
		await s.evaluate(`__demo.tap(${toggle})`);
		await frame(8);
		const item = `[...document.querySelectorAll('.betternotebook-size-list-item')].find((i) => i.textContent.trim() === '20')`;
		await s.evaluate(`__demo.hover(${item})`);
		await frame(4);
		await s.evaluate(`__demo.tap(${item})`);
		await frame(10);
		await key(s, frame, 'Escape');
		await frame(6);
		// A second box becomes a "Key point" callout (red from the palette also became the pen colour: back to ink)
		await tapButton(s, frame, INK, { linger: 3 });
		await tapAt(s, frame, { x: 60, y: 250 });
		const design = `[...document.querySelectorAll('.betternotebook-text-bar button')].find((b) => (b.getAttribute('aria-label') || '').startsWith('Design'))`;
		await s.evaluate(`__demo.hover(${design})`);
		await frame(3);
		await s.evaluate(`__demo.tap(${design})`);
		await frame(8);
		const sel = `document.querySelector('.betternotebook-text-callout-type')`;
		await s.evaluate(`__demo.hover(${sel})`);
		await frame(6);
		await s.evaluate(`(() => { const el = ${sel}; el.value = 'keypoint'; el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
		await frame(12);
		await s.evaluate(`__demo.tap(${design})`);
		await s.evaluate(`document.querySelector('.betternotebook-text-editor')?.focus(); true`);
		await frame(3);
		await type(s, frame, 'The angles of a triangle add up to 180°.');
		await frame(6);
		await key(s, frame, 'Escape');
		await s.evaluate(`__demo.view().selectTool('pen'); __demo.view().selectColor('#1a56db'); true`);
		await frame(4);
		// Handwriting right next to the text
		await write(s, frame, 'x = 180 - 60 - 70 = 50', 60, 400, { seed: 5, perFrame: 16 });
		await s.evaluate(`__demo.cursor(-50, -50, 'hide'); true`);
		await frame(25);
	},

	/** Notebooks live in folders: one per subject, switched from the toolbar. */
	async folders(s, frame) {
		// A few notebooks per subject (empty ones are enough for the menus)
		await install(s);
		await s.evaluate(`(async () => {
			const want = ['Mathematics/Analysis', 'Mathematics/Statistics', 'Biology/Genetics', 'Biology/Ecology', 'History/Ancient Rome', 'Chemistry/Organic Chemistry', 'Physics/Optics'];
			for (const n of want) {
				const path = 'Notebooks/' + n + '.bnp';
				const dir = path.slice(0, path.lastIndexOf('/'));
				if (!app.vault.getAbstractFileByPath(dir)) await app.vault.createFolder(dir).catch(() => {});
				if (!app.vault.getAbstractFileByPath(path)) await app.vault.create(path, '');
			}
			return true;
		})()`);
		// The Biology notebook with notes is the one opened last in its folder
		await notebook(s, 'Biology/Cell Biology');
		await writeQuietly(s, 'Cell structure', 60, 85, { size: 32 });
		await writeQuietly(s, 'nucleus', 110, 190, { seed: 3 });
		await writeQuietly(s, 'membrane', 110, 240, { seed: 4 });
		await drawStrokes(s, [loop(330, 215, 55, 45, { wobble: 2 })], async () => {}, { perFrame: 200 });
		await s.evaluate(`__demo.view().save?.(); true`);
		await sleep(400);
		await notebook(s, 'Mathematics/Linear Algebra');
		s.clip = { x: 0, y: 0, width: 760, height: 470 };
		await writeQuietly(s, 'Linear Algebra - Lecture 3', 60, 90, { size: 34 });
		await writeQuietly(s, 'Eigenvalues and eigenvectors', 60, 160, { seed: 2 });
		await frame(8);
		await tapButton(s, frame, 'Choose folder', { linger: 14 });
		const item = (label) => `[...document.querySelectorAll('.menu .menu-item')].find((e) => e.textContent.trim().endsWith(${JSON.stringify(label)}))`;
		await s.evaluate(`__demo.hover(${item('Biology')})`);
		await frame(6);
		await s.evaluate(`(() => { const el = ${item('Biology')}; const r = el.getBoundingClientRect(); __demo.cursor(r.left + r.width / 2, r.top + r.height / 2, 'press'); el.click(); })()`);
		await sleep(900);
		await install(s);
		await frameView(s);
		await frame(10);
		await tapButton(s, frame, 'Switch or manage notebook', { linger: 18 });
		await s.evaluate(`__demo.cursor(-50, -50, 'hide'); true`);
		await closeModals(s);
		await s.evaluate(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`);
		await frame(2);
		s.clip = null;
	},

	/** A handout: lasso a formula into the note, add the whole page, keep writing: both follow. */
	async embed(s, frame) {
		// The recording uses the clipboard: keep the user's content and put it back afterwards
		await s.evaluate(`(() => { const { clipboard } = require('electron'); window.__clipSaved = { text: clipboard.readText(), image: clipboard.readImage() }; return true; })()`);
		s.viewport = { width: 1200, height: 680 };
		const NOTE = 'Eigenvalues - summary.md';
		const md = `app.workspace.getLeavesOfType('markdown')[0].view`;
		const press = (el) => s.evaluate(`(() => { const el = ${el}; const r = el.getBoundingClientRect(); __demo.cursor(r.left + r.width / 2, r.top + r.height / 2, 'press'); el.click(); return true; })()`);
		/** Inserts text at the end of the note: typed text, or the copied link. */
		const append = (js) => s.evaluate(`(() => { const e = ${md}.editor; const end = () => e.setCursor(e.lastLine(), e.getLine(e.lastLine()).length); end(); e.replaceSelection(${js}); end(); return true; })()`);
		/** Types into the note, a few letters per frame. */
		const type = async (text, perFrame = 3) => {
			for (let k = 0; k < text.length; k += perFrame) {
				await append(JSON.stringify(text.slice(k, k + perFrame)));
				await frame();
			}
		};
		/** Pastes at the text cursor, with a key hint next to it. */
		const paste = async (js) => {
			await s.evaluate(`(() => { ${md}.editor.focus(); const c = ${md}.contentEl.querySelector('.cm-cursor-primary, .cm-active.cm-line')?.getBoundingClientRect(); const r = ${md}.contentEl.getBoundingClientRect(); __demo.keys('Ctrl + V', (c?.left ?? r.left + 60) + 24, (c?.top ?? r.top + 200) - 4); return true; })()`);
			await frame(9);
			await append(js);
			await s.evaluate(`__demo.keys(''); true`);
			await sleep(900);
		};
		/** What happens in this step, at the bottom of the window. */
		const caption = (text) => s.evaluate(`(() => { __demo.caption(${JSON.stringify(text)}); const el = document.getElementById('bnb-demo-caption'); if (el) { el.style.top = 'auto'; el.style.bottom = '22px'; el.style.fontSize = '19px'; el.style.padding = '9px 22px'; } return true; })()`);
		/** Obsidian's own interface (tabs, file list), which the demo vault hides for the other recordings. */
		const chrome = (on) => s.evaluate(`(async () => {
			app.customCss.setCssEnabledStatus('demo', ${!on});
			document.getElementById('bnb-embed-style')?.remove();
			if (${on}) {
				const st = document.head.createEl('style', { attr: { id: 'bnb-embed-style' } });
				st.textContent = '.status-bar, .workspace-ribbon, .titlebar { display: none !important; }';
				app.workspace.leftSplit.expand();
				app.workspace.leftSplit.setSize(210);
				const files = app.workspace.getLeavesOfType('file-explorer')[0];
				if (files) app.workspace.revealLeaf(files);
			} else app.workspace.leftSplit.collapse();
			await new Promise((r) => setTimeout(r, 500));
			return true;
		})()`);
		try {
			// Set-up: the handwriting, and an ordinary note
			await notebook(s, 'Mathematics/Linear Algebra', { sidebar: false, zoom: 0.85 });
			await writeQuietly(s, 'Eigenvalues', 60, 100, { size: 34 });
			await writeQuietly(s, 'A = [2 1; 1 2]', 60, 175, { seed: 2 });
			await writeQuietly(s, 'det(A - k I) = 0', 90, 270, { seed: 4 });
			await writeQuietly(s, '(2 - k)^2 - 1 = 0', 90, 320, { seed: 5 });
			await writeQuietly(s, 'k = 1', 90, 370, { seed: 7 });
			await s.evaluate(`__demo.btn('Save now')?.click(); __demo.quiet(true); true`);
			await sleep(500);
			await chrome(true);
			await s.evaluate(`(async () => {
				const old = app.vault.getAbstractFileByPath(${JSON.stringify(NOTE)});
				if (old) await app.vault.modify(old, ''); else await app.vault.create(${JSON.stringify(NOTE)}, '');
				await __demo.show(null, { type: 'markdown', state: { file: ${JSON.stringify(NOTE)}, mode: 'source', source: false } });
				return true;
			})()`);
			await install(s);
			await s.evaluate(`${md}.editor.focus(); true`);

			// 1. An ordinary Obsidian note, typed as always
			await caption('Your normal Obsidian note');
			await frame(12);
			await type('The **eigenvalues** of a matrix tell how far it stretches a vector.\n\nTo find them, set the determinant to zero:\n\n', 4);
			await frame(10);

			// 2. The notebook next to it: circle, embed, paste
			await s.evaluate(`(async () => {
				const file = app.vault.getAbstractFileByPath('Notebooks/Mathematics/Linear Algebra.bnp');
				const leaf = app.workspace.createLeafBySplit(app.workspace.getLeavesOfType('markdown')[0], 'vertical', true);
				await leaf.openFile(file);
				app.workspace.leftSplit.collapse(); // room for both
				await new Promise((r) => setTimeout(r, 1000));
				return true;
			})()`);
			await install(s);
			await frameView(s, { sidebar: false, zoom: 0.9 });
			await caption('Circle your handwriting and choose “Embed in note”');
			await s.evaluate(`__demo.view().selectTool('lasso'); true`);
			await frame(16);
			await drawStrokes(s, [loop(225, 325, 190, 98)], frame, { perFrame: 5 });
			await sleep(300);
			await frame(6);
			const embed = `[...document.querySelectorAll('.betternotebook-lasso-floating-bar button')].find((b) => b.title === 'Embed in note')`;
			await s.evaluate(`__demo.hover(${embed}); true`);
			await frame(10);
			await press(embed);
			await sleep(400);
			await frame(12);
			await caption('Paste it into your note');
			await s.evaluate(`__demo.cursor(-50, -50, 'hide'); true`);
			await paste(`require('electron').clipboard.readText()`);
			await frame(22);

			// 3. The note goes on below the handwriting
			await caption('Keep typing around it');
			await type('\n\nBoth solutions are **positive**, so nothing is flipped.', 3);
			await frame(12);

			// 4. Handwriting added inside the frame shows up in the note
			await caption('Change your handwriting: the note follows');
			await s.evaluate(`__demo.view().selectTool('pen'); __demo.view().selectColor('#1a56db'); true`);
			await write(s, frame, 'and k = 3', 168, 370, { seed: 6, size: 24, perFrame: 10 });
			await s.evaluate(`__demo.cursor(-50, -50, 'hide'); __demo.btn('Save now')?.click(); true`);
			await sleep(1200);
			await frame(24);

			// 5. The finished note on its own
			await s.evaluate(`(async () => { app.workspace.getLeavesOfType('drawing-view').forEach((l) => l.detach()); const v = ${md}; await v.leaf.setViewState({ type: 'markdown', state: { file: ${JSON.stringify(NOTE)}, mode: 'preview' } }); await new Promise((r) => setTimeout(r, 1500)); return true; })()`);
			await caption('Handwriting and text in one note');
			await frame(40);
		} finally {
			s.viewport = null;
			await caption('');
			await s.evaluate(`__demo.quiet(false); true`);
			await chrome(false);
			await install(s);
			await s.evaluate(`(() => { const { clipboard } = require('electron'); const c = window.__clipSaved; if (c) { if (!c.image.isEmpty()) clipboard.writeImage(c.image); else clipboard.writeText(c.text); } __demo.keys(''); return true; })()`);
		}
	},

	/** Study tape: cover the answers, write a hint on the strip, tap to look; an embedded page shows no tape. */
	async tape(s, frame) {
		s.viewport = { width: 1040, height: 640 };
		const NOTE = 'Cell biology - handout.md';
		const FILE = 'Notebooks/Biology/Cell biology.bnp';
		const caption = (text) => s.evaluate(`(() => { __demo.caption(${JSON.stringify(text)}); const el = document.getElementById('bnb-demo-caption'); if (el) { el.style.top = 'auto'; el.style.bottom = '20px'; el.style.fontSize = '20px'; el.style.padding = '9px 22px'; } return true; })()`);
		/** Obsidian's tabs and file list, which the demo vault hides for the other recordings. */
		const chrome = (on) => s.evaluate(`(async () => {
			app.customCss.setCssEnabledStatus('demo', ${!on});
			document.getElementById('bnb-embed-style')?.remove();
			if (${on}) {
				document.head.createEl('style', { attr: { id: 'bnb-embed-style' } }).textContent = '.status-bar, .workspace-ribbon, .titlebar { display: none !important; }';
				app.workspace.leftSplit.expand();
				app.workspace.leftSplit.setSize(210);
				const files = app.workspace.getLeavesOfType('file-explorer')[0];
				if (files) app.workspace.revealLeaf(files);
			} else app.workspace.leftSplit.collapse();
			await new Promise((r) => setTimeout(r, 500));
			return true;
		})()`);
		const strip = (x0, x1, y) => Array.from({ length: 31 }, (_, k) => ({ x: x0 + ((x1 - x0) * k) / 30, y: y + Math.sin(k / 6), pressure: 0.5 }));
		const rows = [['Makes energy:', 'mitochondria'], ['Holds the DNA:', 'nucleus'], ['Builds proteins:', 'ribosomes']];
		const Y = (i) => 170 + i * 75;
		const colour = async (n) => {
			await s.evaluate(`(() => { const b = document.querySelectorAll('.betternotebook-toolbar .betternotebook-color-btn')[${n}]; const r = b.getBoundingClientRect(); __demo.cursor(r.left + r.width / 2, r.top + r.height / 2, 'press'); b.click(); return true; })()`);
			await frame(5);
		};
		const hide = () => s.evaluate(`__demo.cursor(-50, -50, 'hide'); true`);
		try {
			await notebook(s, 'Biology/Cell biology', { zoom: 1.15 });
			await s.evaluate(`(() => { __demo.quiet(true); const c = app.plugins.plugins.betternotebooks.settings; c.tapeWidthSlots = [38, 60]; c.tapeActiveSlotIndex = 0; return true; })()`);
			await writeQuietly(s, 'The cell', 60, 90, { size: 36 });
			for (const [i, [q, a]] of rows.entries()) {
				await writeQuietly(s, q, 60, Y(i), { seed: i + 2, size: 28 });
				await s.evaluate(`__demo.view().selectColor('#1a56db'); true`);
				await writeQuietly(s, a, 330, Y(i), { seed: i + 7, size: 28 });
				await s.evaluate(`__demo.view().selectColor('${INK}'); true`);
			}
			await caption('Your notes with the answers');
			await frame(16);

			await caption('Cover the answers with study tape');
			await tapButton(s, frame, 'Study tape');
			for (const i of [0, 1, 2]) {
				await colour(i);
				await drawStrokes(s, [strip(325, 540, Y(i) - 11)], frame, { perFrame: 3 });
				await frame(3);
			}

			await caption('Write a hint on the tape');
			await tapButton(s, frame, 'Pen');
			await write(s, frame, 'starts with m', 345, Y(0), { size: 22, seed: 4, perFrame: 8 });
			await hide();
			await sleep(1600);
			await frame(8);

			await caption('Tap to check yourself, tap again to cover');
			await tapAt(s, frame, { x: 440, y: Y(0) - 8 }, { linger: 18 });
			await tapAt(s, frame, { x: 440, y: Y(0) - 8 }, { linger: 10 });
			await tapAt(s, frame, { x: 420, y: Y(2) - 8 }, { linger: 14 });
			await tapAt(s, frame, { x: 420, y: Y(2) - 8 }, { linger: 6 });

			await caption('Or uncover the whole page at once');
			await s.evaluate(`__demo.hover(document.querySelector('.betternotebook-tape-all')); true`);
			await frame(6);
			await s.evaluate(`__demo.tap(document.querySelector('.betternotebook-tape-all')); true`);
			await frame(18);
			await s.evaluate(`__demo.tap(document.querySelector('.betternotebook-tape-all')); __demo.cursor(-50, -50, 'hide'); true`);
			await frame(8);

			// An ordinary note with the same page: the tape stays in the notebook
			await s.evaluate(`(async () => { await __demo.view().saveNotebookExplicit(); return true; })()`);
			await chrome(true);
			await s.evaluate(`(async () => {
				const text = 'This page is from my notebook:\\n\\n![[${FILE}#1]]\\n';
				const old = app.vault.getAbstractFileByPath(${JSON.stringify(NOTE)});
				if (old) await app.vault.modify(old, text); else await app.vault.create(${JSON.stringify(NOTE)}, text);
				await __demo.show(null, { type: 'markdown', state: { file: ${JSON.stringify(NOTE)}, mode: 'preview' } });
				await new Promise((r) => setTimeout(r, 1500));
				return true;
			})()`);
			await caption('In Obsidian notes and exports: no tape');
			await frame(42);
		} finally {
			s.viewport = null;
			await caption('');
			await s.evaluate(`__demo.quiet(false); true`);
			await chrome(false);
			await install(s);
		}
	},

	/** The same notebook and its menus in several languages. */
	async languages(s, frame) {
		const langs = [['en', 'English'], ['de', 'German'], ['es', 'Spanish'], ['zh', 'Chinese'], ['hi', 'Hindi'], ['ar', 'Arabic']];
		await notebook(s, 'Mathematics/Linear Algebra', { sidebar: true, zoom: 0.9 });
		await writeQuietly(s, 'Linear Algebra - Lecture 3', 60, 90, { size: 34 });
		await writeQuietly(s, 'Eigenvalues and eigenvectors', 60, 160, { seed: 2 });
		await s.evaluate(`(() => { const v = __demo.view(); for (const p of ['grid', 'cornell']) v.addNewPage('a4', p); v.save?.(); return true; })()`);
		await sleep(600);
		try {
			for (const [code, name] of langs) {
				await setPluginLanguage(s, code);
				await s.evaluate(`(async () => {
					await __demo.show(app.vault.getAbstractFileByPath('Notebooks/Mathematics/Linear Algebra.bnp'));
					return true;
				})()`);
				await install(s);
				await frameView(s, { sidebar: true, zoom: 0.9 });
				await s.evaluate(`__demo.caption(${JSON.stringify(name)}); __demo.quiet(true); true`);
				// Right-to-left languages mirror the layout: show the right-hand side
				s.clip = { x: code === 'ar' ? 1280 - 760 : 0, y: 0, width: 760, height: 470 };
				await frame(8);
				const nb = `document.querySelector('.betternotebook-notebook-selector-btn:not(.betternotebook-folder-selector-btn)')`;
				await s.evaluate(`__demo.hover(${nb})`);
				await frame(3);
				await s.evaluate(`__demo.tap(${nb})`);
				await frame(16);
				await s.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
				await s.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
				await s.evaluate(`__demo.cursor(-50, -50, 'hide'); true`);
			}
		} finally {
			s.clip = null;
			await s.evaluate(`__demo.caption(''); __demo.quiet(false); true`);
			await setPluginLanguage(s, 'en');
		}
	},

	/** Settings: find out what the pen's buttons send, then give one a job. */
	async penbuttons(s, frame) {
		await install(s);
		// Start from "side button does nothing", so the change is visible
		await s.evaluate(`(async () => {
			const pl = app.plugins.plugins.betternotebooks;
			pl.settings.penBarrelAction = 'none';
			await pl.saveSettings();
			app.setting.open();
			app.setting.openTabById('betternotebooks');
			await new Promise((r) => setTimeout(r, 700));
			// Obsidian shows settings in a window of its own, with its own document
			__demo.doc = app.setting.win.document;
			__demo.q = (sel) => __demo.doc.querySelector(sel);
			__demo.place = async () => {
				const pad = __demo.q('.betternotebook-pen-detector');
				const first = pad.previousElementSibling.previousElementSibling.previousElementSibling;
				const scroller = first.closest('.vertical-tab-content');
				scroller.scrollTop += first.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 24;
				await new Promise((r) => setTimeout(r, 150));
				const a = first.getBoundingClientRect();
				const b = pad.getBoundingClientRect();
				return { x: Math.floor(b.left - 16), y: Math.floor(a.top - 12), width: Math.ceil(b.width + 32), height: Math.ceil(b.bottom - a.top + 28) };
			};
			return true;
		})()`);
		// Find the settings window by a title only this run gives it
		const marker = `bnb-demo-settings-${process.pid}-${Date.now()}`;
		await s.evaluate(`app.setting.win.document.title = ${JSON.stringify(marker)}; true`);
		let win = null;
		for (let k = 0; k < 20 && !win; k++) {
			win = await connect((t) => t.type === 'page' && t.title === marker).catch(() => null);
			if (!win) await sleep(250);
		}
		s.shooter = win;
		await win.send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 900, deviceScaleFactor: 2, mobile: false });
		await sleep(400);
		s.clip = await s.evaluate('__demo.place()');
		const pad = `__demo.q('.betternotebook-pen-detector')`;
		const centre = (el) => `(() => { const r = ${el}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`;
		await frame(14);
		await s.evaluate(`(() => { const c = ${centre(pad)}; __demo.cursor(c.x, c.y, 'pen'); })()`);
		await frame(6);
		// The side button arrives as button 2 / buttons bit 2
		await s.evaluate(`(() => { const p = ${pad}; const c = ${centre(pad)}; __demo.cursor(c.x, c.y, 'press'); const o = { bubbles: true, cancelable: true, pointerId: 11, pointerType: 'pen', clientX: c.x, clientY: c.y, button: 2, buttons: 2, pressure: 0.5 }; p.dispatchEvent(new PointerEvent('pointermove', { ...o, button: -1 })); p.dispatchEvent(new PointerEvent('pointerdown', o)); p.dispatchEvent(new PointerEvent('pointerup', { ...o, buttons: 0, pressure: 0 })); __demo.cursor(c.x, c.y, 'pen'); })()`);
		await frame(22);
		const assign = `${pad}.previousElementSibling.querySelectorAll('button')[0]`;
		await s.evaluate(`(() => { const c = ${centre(assign)}; __demo.cursor(c.x, c.y, 'pen'); })()`);
		await frame(8);
		await s.evaluate(`(() => { const c = ${centre(assign)}; __demo.cursor(c.x, c.y, 'press'); ${assign}.click(); })()`);
		await frame(2);
		// The settings page redraws after saving: put the same rows back in view
		s.clip = await s.evaluate(`(async () => { const c = await __demo.place(); __demo.cursor(-50, -50, 'hide'); const sel = __demo.q('.betternotebook-pen-detector').previousElementSibling.previousElementSibling.previousElementSibling.querySelector('select'); sel?.closest('.setting-item')?.addClass('bnb-demo-flash'); return c; })()`);
		await frame(26);
		await s.evaluate(`__demo.doc.getElementById('bnb-demo-cursor')?.remove(); __demo.doc = null; app.setting.close(); true`);
		win?.close();
		s.shooter = null;
		s.clip = null;
	},

};

/** Picks the plugin language through its settings dropdown (the plugin keeps the language module private). */
async function setPluginLanguage(s, code) {
	await s.evaluate(`(async () => {
		app.setting.open();
		app.setting.openTabById('betternotebooks');
		await new Promise((r) => setTimeout(r, 500));
		const sel = app.setting.win.document.querySelector('.vertical-tab-content select');
		sel.value = ${JSON.stringify(code)};
		sel.dispatchEvent(new Event('change'));
		await new Promise((r) => setTimeout(r, 400));
		app.setting.close();
		await new Promise((r) => setTimeout(r, 600));
		return true;
	})()`);
}

/** Still image: one notebook with pages on several paper types. */
export async function stills(s, outDir, { still }) {
	await install(s);
	await s.evaluate(`__demo.quiet(true); true`);
	// 1. Topics & pages: one notebook, several paper types
	await notebook(s, 'Mathematics/Linear Algebra', { sidebar: true, zoom: 0.9 });
	await writeQuietly(s, 'Linear Algebra - Lecture 3', 60, 90, { size: 34 });
	await writeQuietly(s, 'Eigenvalues and eigenvectors', 60, 160, { seed: 2 });
	await writeQuietly(s, 'A v = k v  with  v != 0', 60, 212, { seed: 3 });
	await writeQuietly(s, 'det(A - k I) = 0', 60, 264, { seed: 4 });
	await s.evaluate(`(async () => {
		const v = __demo.view();
		for (const p of ['grid', 'cornell', 'dotted', 'music', 'weekly']) v.addNewPage('a4', p);
		await new Promise((r) => setTimeout(r, 900));
		v.containerEl.querySelector('.betternotebook-scroll-container')?.scrollTo(0, 0);
		await new Promise((r) => setTimeout(r, 300));
		return true;
	})()`);
	// A sketch on the grid page
	await install(s);
	const axes = [
		[{ x: 120, y: 520 }, { x: 640, y: 520 }],
		[{ x: 380, y: 760 }, { x: 380, y: 260 }],
	].map((l) => l.map((p) => ({ ...p, pressure: 0.5 })));
	const parabola = [];
	for (let k = -40; k <= 40; k++) parabola.push({ x: 380 + k * 5.5, y: 500 - ((k * k) / 1600) * 220 + 0, pressure: 0.5 });
	await drawStrokes(s, [...axes.map((l) => densifyLine(l)), parabola.map((p) => ({ ...p, y: 760 - (500 - p.y) - 240 }))], async () => {}, { perFrame: 400, i: 1 });
	await s.evaluate(`__demo.cursor(-50, -50, 'hide'); __demo.view().save?.(); true`);
	await sleep(800);
	await still(s, `${outDir}/pages.png`);

	await s.evaluate(`__demo.quiet(false); true`);
}

function densifyLine([a, b]) {
	const n = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 3);
	return Array.from({ length: n + 1 }, (_, k) => ({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n, pressure: 0.5 }));
}
