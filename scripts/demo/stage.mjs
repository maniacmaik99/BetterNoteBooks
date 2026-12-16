// Helpers that run inside the demo window: open notebooks, move a visible
// pen tip, and send pen events to the page canvas.
import { execFile } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

const IN_PAGE = String.raw`
window.__demo = {
	view() {
		return app.workspace.getLeavesOfType('drawing-view').map((l) => l.view).find((v) => v.containerEl.isShown()) ?? null;
	},
	pc(i = 0) {
		return [...this.view().pageCanvases.values()][i];
	},
	async open(name) {
		// "Subject/Title" → Notebooks/Subject/Title.bnp, as the folder picker shows it
		const path = 'Notebooks/' + name + '.bnp';
		const dir = path.slice(0, path.lastIndexOf('/'));
		if (!app.vault.getAbstractFileByPath(dir)) await app.vault.createFolder(dir).catch(() => {});
		const old = app.vault.getAbstractFileByPath(path);
		if (old) await app.vault.delete(old);
		const file = await app.vault.create(path, '');
		await this.show(file);
		await new Promise((r) => setTimeout(r, 900));
		return true;
	},
	/** Opens a file in a fresh tab and closes every other tab. */
	async show(file, state) {
		const leaf = app.workspace.getLeaf('tab');
		if (state) await leaf.setViewState({ ...state, active: true });
		else await leaf.openFile(file);
		app.workspace.iterateAllLeaves((l) => { if (l !== leaf && l.getRoot() === app.workspace.rootSplit) l.detach(); });
		app.workspace.setActiveLeaf(leaf, { focus: true });
		await new Promise((r) => setTimeout(r, 900));
		return true;
	},
	/** A label in the top centre (e.g. the language name), '' removes it. */
	caption(text) {
		let el = document.getElementById('bnb-demo-caption');
		if (!text) { el?.remove(); return; }
		if (!el) {
			el = document.body.createDiv({ attr: { id: 'bnb-demo-caption' } });
			el.style.cssText = 'position:fixed;z-index:99998;left:50%;top:14px;transform:translateX(-50%);padding:6px 16px;border-radius:999px;background:rgba(30,30,30,.85);color:#fff;font:600 15px/1.4 system-ui,sans-serif;pointer-events:none;';
		}
		el.setText(text);
	},
	/** A key hint next to a point, e.g. "Ctrl + V"; '' removes it. */
	keys(text, x, y) {
		let el = document.getElementById('bnb-demo-keys');
		if (!text) { el?.remove(); return; }
		if (!el) {
			el = document.body.createDiv({ attr: { id: 'bnb-demo-keys' } });
			el.style.cssText = 'position:fixed;z-index:99998;padding:4px 10px;border-radius:6px;background:#fff;border:1px solid #cbd5e1;box-shadow:0 2px 0 #cbd5e1;color:#1f2937;font:600 14px/1.4 system-ui,sans-serif;pointer-events:none;';
		}
		el.style.left = x + 'px';
		el.style.top = y + 'px';
		el.setText(text);
	},
	/** Hides Obsidian's notices (for still images). */
	quiet(on = true) {
		document.body.toggleClass('bnb-demo-quiet', on);
		let st = document.getElementById('bnb-demo-quiet-style');
		if (!st) { st = document.head.createEl('style', { attr: { id: 'bnb-demo-quiet-style' } }); st.textContent = 'body.bnb-demo-quiet .notice-container { display: none !important; }'; }
	},
	toClient(p, i = 0) {
		const pc = this.pc(i);
		const r = pc.canvas.getBoundingClientRect();
		const s = r.width / pc.cssWidth;
		return { x: r.left + p.x * s, y: r.top + p.y * s };
	},
	cursor(x, y, mode = 'pen') {
		const doc = this.doc ?? document; // a popout window (settings) has its own document
		let el = doc.getElementById('bnb-demo-cursor');
		if (!el) {
			el = doc.body.createDiv({ attr: { id: 'bnb-demo-cursor' } });
			el.style.cssText = 'position:fixed;z-index:99999;pointer-events:none;width:14px;height:14px;margin:-7px 0 0 -7px;border-radius:50%;transition:transform .08s;';
		}
		el.style.left = x + 'px';
		el.style.top = y + 'px';
		el.style.display = mode === 'hide' ? 'none' : 'block';
		el.style.background = mode === 'press' ? 'rgba(30,30,30,.55)' : 'rgba(30,30,30,.25)';
		el.style.border = '2px solid rgba(255,255,255,.9)';
		el.style.boxShadow = '0 0 0 1px rgba(0,0,0,.35)';
		el.style.transform = mode === 'press' ? 'scale(.8)' : 'scale(1)';
	},
	pen(type, p, { pressure = 0.5, buttons, button = 0, pointerType = 'pen', i = 0, id = 11 } = {}) {
		const c = this.toClient(p, i);
		const pressed = type !== 'pointerup';
		this.cursor(c.x, c.y, type === 'pointerup' ? 'pen' : 'press');
		const ev = new PointerEvent(type, {
			bubbles: true, cancelable: true, pointerId: id, pointerType, isPrimary: true,
			clientX: c.x, clientY: c.y, pressure: pressed ? pressure : 0,
			button: type === 'pointermove' ? -1 : button,
			buttons: buttons ?? (pressed ? 1 : 0),
		});
		const target = type === 'pointerdown' ? (document.elementFromPoint(c.x, c.y) ?? this.pc(i).canvas) : (this._target ?? this.pc(i).canvas);
		if (type === 'pointerdown') this._target = target;
		target.dispatchEvent(ev);
		if (type === 'pointerup') this._target = null;
	},
	/** Moves the visible pen tip (no press) to a page point or an element. */
	hover(target, i = 0) {
		const c = target instanceof Element
			? (() => { const r = target.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()
			: this.toClient(target, i);
		this.cursor(c.x, c.y, 'pen');
		return c;
	},
	/** Taps an element like a finger/pen would (pointer events + click). */
	tap(el) {
		const c = this.hover(el);
		this.cursor(c.x, c.y, 'press');
		const opts = { bubbles: true, cancelable: true, clientX: c.x, clientY: c.y, pointerId: 12, pointerType: 'mouse', button: 0, buttons: 1 };
		el.dispatchEvent(new PointerEvent('pointerdown', opts));
		el.dispatchEvent(new PointerEvent('pointerup', { ...opts, buttons: 0 }));
		el.dispatchEvent(new MouseEvent('click', opts));
	},
	/** A button of the notebook view by the start of its tooltip. */
	btn(prefix) {
		return [...this.view().containerEl.querySelectorAll('[title], [aria-label]')].find((e) => e.offsetParent && (e.getAttribute('aria-label') || e.title || '').startsWith(prefix)) ?? null;
	},
	/** Page point at the centre of an element. */
	pageOf(el, i = 0) {
		if (typeof el === 'string') el = document.querySelector(el);
		const r = el.getBoundingClientRect();
		const pc = this.pc(i);
		const c = pc.canvas.getBoundingClientRect();
		const s = c.width / pc.cssWidth;
		return { x: (r.left + r.width / 2 - c.left) / s, y: (r.top + r.height / 2 - c.top) / s };
	},
	area() {
		const r = this.view().containerEl.getBoundingClientRect();
		return { x: r.left, y: r.top, width: r.width, height: r.height };
	},
};
true;
`;

/** Fixed 1280×800 viewport at 2× (independent of the window manager), plus the helpers. */
export async function install(session, { width, height } = {}) {
	// A scene may ask for a smaller window, so the interface looks larger in the GIF
	width ??= session.viewport?.width ?? 1280;
	height ??= session.viewport?.height ?? 800;
	await session.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: false });
	await session.evaluate(IN_PAGE);
	await sleep(300);
}

/** Records frames into a GIF. `scene(frame)` drives the window; `frame()` captures one frame. */
export async function record(session, name, scene, { fps = 15, width = 800, outDir } = {}) {
	const dir = join(outDir, `.frames-${name}`);
	await rm(dir, { recursive: true, force: true });
	await mkdir(dir, { recursive: true });
	let n = 0;
	await install(session);
	// The notebook view fills the window once a scene opened a notebook
	const full = () => ({ x: 0, y: 0, width: session.viewport?.width ?? 1280, height: session.viewport?.height ?? 800 });
	session.clip = null; // a scene may set a smaller area (e.g. a settings panel)
	const frame = async (repeat = 1) => {
		const png = await (session.shooter ?? session).screenshot(session.clip ?? full());
		for (let k = 0; k < repeat; k++) await writeFile(join(dir, `${String(n++).padStart(5, '0')}.png`), png);
	};
	await scene(frame);
	const gif = join(outDir, `${name}.gif`);
	await run('ffmpeg', [
		'-y', '-loglevel', 'error', '-framerate', String(fps), '-i', join(dir, '%05d.png'),
		'-vf', `scale=${width}:-2:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle`,
		'-loop', '0', gif,
	]);
	await rm(dir, { recursive: true, force: true });
	return { gif, frames: n };
}

/** Saves one still image of the notebook area. */
export async function still(session, file, { width = 1200 } = {}) {
	const clip = await session.evaluate('__demo.area()');
	const tmp = `${file}.raw.png`;
	await writeFile(tmp, await session.screenshot(clip));
	await run('ffmpeg', ['-y', '-loglevel', 'error', '-i', tmp, '-vf', `scale=${width}:-1:flags=lanczos`, file]);
	await rm(tmp);
}

/** Draws strokes point by point, a few points per frame. */
export async function drawStrokes(session, strokes, frame, { perFrame = 10, i = 0, pause = 0 } = {}) {
	for (const s of strokes) {
		const pts = s;
		await session.evaluate(`__demo.pen('pointerdown', ${JSON.stringify(pts[0])}, { pressure: ${pts[0].pressure ?? 0.5}, i: ${i} })`);
		for (let k = 1; k < pts.length; k += perFrame) {
			const batch = pts.slice(k, k + perFrame);
			await session.evaluate(`for (const p of ${JSON.stringify(batch)}) __demo.pen('pointermove', p, { pressure: p.pressure ?? 0.5, i: ${i} })`);
			await frame();
		}
		await session.evaluate(`__demo.pen('pointerup', ${JSON.stringify(pts[pts.length - 1])}, { i: ${i} })`);
		if (pause) await frame(pause);
	}
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Moves the pen tip to a toolbar button, taps it, and lingers. */
export async function tapButton(session, frame, prefix, { linger = 6 } = {}) {
	await session.evaluate(`__demo.hover(__demo.btn(${JSON.stringify(prefix)}))`);
	await frame(4);
	await session.evaluate(`__demo.tap(__demo.btn(${JSON.stringify(prefix)}))`);
	await frame(linger);
}

/** Presses at `from`, moves to `to` in `steps` frames, releases. Hits whatever lies under `from` (handles, buttons, canvas). */
export async function drag(session, frame, from, to, { steps = 12, hold = 0, pointerType = 'pen', buttons = 1, button = 0, i = 0, release = true } = {}) {
	const opts = (extra = '') => `{ pointerType: '${pointerType}', buttons: ${buttons}, button: ${button}, i: ${i}${extra} }`;
	await session.evaluate(`__demo.pen('pointerdown', ${JSON.stringify(from)}, ${opts()})`);
	await frame(2);
	for (let k = 1; k <= steps; k++) {
		const t = k / steps;
		const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
		const p = { x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e };
		await session.evaluate(`__demo.pen('pointermove', ${JSON.stringify(p)}, ${opts()})`);
		await frame();
	}
	if (hold) await frame(hold);
	if (release) await session.evaluate(`__demo.pen('pointerup', ${JSON.stringify(to)}, ${opts(', buttons: 0')})`);
	await frame(2);
}

/** A short tap at a page point (finger-like, does not draw). */
export async function tapAt(session, frame, p, { linger = 6, i = 0 } = {}) {
	await session.evaluate(`__demo.hover(${JSON.stringify(p)}, ${i})`);
	await frame(3);
	await session.evaluate(`__demo.pen('pointerdown', ${JSON.stringify(p)}, { pointerType: 'mouse', i: ${i} }); __demo.pen('pointerup', ${JSON.stringify(p)}, { pointerType: 'mouse', buttons: 0, i: ${i} })`);
	await frame(linger);
}

/** Closes any open Obsidian dialogs (left over from an aborted run) with Escape. */
export async function closeModals(session) {
	for (let k = 0; k < 4; k++) {
		if (!(await session.evaluate(`document.querySelectorAll('.modal-container').length`))) return;
		await session.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
		await session.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
		await sleep(200);
	}
}
