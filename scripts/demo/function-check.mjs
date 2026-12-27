// Uses every function of the notebook view once and checks the result, as on desktop and as on iPad
// (Obsidian's tablet emulation): tools, colours, widths, line styles, hold-to-straighten, shapes,
// eraser, undo/redo, lasso, text, radial menu, right mouse button, pages, zoom, save and reload,
// export. Works in a throwaway notebook that it deletes again.
//   node scripts/demo/function-check.mjs   (Obsidian running with --remote-debugging-port=9222)
// Exits 1 on any failure. Pair it with ui-check.mjs, which checks how things look.
import { install, sleep } from './stage.mjs';
import { connectDemo, openDemoVault } from './vault.mjs';

const NAME = 'Function check (temporary)';
const PATH = `Notebooks/${NAME}.bnp`;
// node function-check.mjs [--only=<part of a step name>[|<another part>]] [--mode=desktop|tablet]
const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const ONLY = arg('only');
const MODES = arg('mode') ? [arg('mode')] : ['desktop', 'tablet'];
const failures = [];
const passed = [];
let mode = 'desktop';

let s = await connectDemo().catch(() => null);
s ??= await openDemoVault();
const ev = (x) => s.evaluate(x);
const key = async (k, code = k, vk = 0) => {
	for (const type of ['rawKeyDown', 'keyUp']) await s.send('Input.dispatchKeyEvent', { type, key: k, code, windowsVirtualKeyCode: vk });
	await sleep(200);
};
const esc = () => key('Escape', 'Escape', 27);
/** Ctrl (2) / Shift (8) + a letter, as a real keyboard sends it. */
const chord = async (letter, modifiers) => {
	const vk = letter.toUpperCase().charCodeAt(0);
	for (const type of ['rawKeyDown', 'keyUp']) await s.send('Input.dispatchKeyEvent', { type, key: letter, code: `Key${letter.toUpperCase()}`, windowsVirtualKeyCode: vk, modifiers });
	await sleep(250);
};
const command = (id) => ev(`app.commands.executeCommandById('betternotebooks:${id}')`);

/** One function: runs it, records pass or the reason it failed, never stops the run. */
async function step(name, fn) {
	if (ONLY && !ONLY.split('|').some((part) => name.includes(part))) return;
	// A message of the step before ("Show in folder") may lie over the toolbar and catch the next click
	await ev(`document.querySelectorAll('.notice').forEach((n) => n.remove()); true`).catch(() => undefined);
	const t0 = Date.now();
	try {
		// A check that waits for something that never comes must not stall the whole run
		let timer;
		const problem = await Promise.race([fn(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('took longer than 90 s')), 90000); })]).finally(() => clearTimeout(timer));
		if (problem) failures.push(`[${mode}] ${name}: ${problem}`);
		else passed.push(`[${mode}] ${name}`);
	} catch (e) {
		failures.push(`[${mode}] ${name}: ${String(e.message ?? e).split('\n')[0]}`);
	}
	const last = failures.at(-1)?.startsWith(`[${mode}] ${name}:`) ? '✗' : '✓';
	console.log(`  ${last} [${mode}] ${name} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
	await esc();
	await ev(`document.body.click(); true`).catch(() => undefined);
}

// In-page helpers: page state, real toolbar buttons, drawing with page coordinates
const HELPERS = `
	window.__fc = {
		v: () => __demo.view(),
		page: (i = 0) => __demo.pc(i).page,
		count: (i = 0) => { const p = __demo.pc(i).page; return { strokes: p.strokes.length, texts: (p.texts ?? []).length, images: (p.images ?? []).length }; },
		last: (i = 0) => { const ss = __demo.pc(i).page.strokes; return ss[ss.length - 1] ?? null; },
		pages: () => __demo.view().engine.getPages().length,
		tool: () => __demo.view().currentStyle.tool,
		btn: (label) => __demo.btn(label),
		click(el) { if (typeof el === 'string') el = this.btn(el); if (!el) return false; el.click(); return true; },
		toolButtons: () => [...document.querySelectorAll('.betternotebook-toolbar .betternotebook-tool-dropdown-wrapper > .betternotebook-tool-btn')],
		async draw(pts, opts = {}) {
			// Like a user: bring the start point into view first when it is off screen or under a button
			const sc = __demo.view().scrollContainerEl;
			const box = sc.getBoundingClientRect();
			const c = __demo.toClient(pts[0], opts.i ?? 0);
			const over = document.elementFromPoint(c.x, c.y);
			if (c.y < box.top + 90 || c.y > box.bottom - 90 || over?.closest('button, .betternotebook-toolbar')) {
				sc.scrollTop += c.y - (box.top + box.height / 2);
				await new Promise((r) => setTimeout(r, 200));
			}
			__demo.pen('pointerdown', pts[0], opts);
			for (const p of pts.slice(1)) { __demo.pen('pointermove', p, { ...opts, buttons: opts.buttons ?? 1 }); await new Promise((r) => setTimeout(r, 6)); }
			if (opts.holdMs) await new Promise((r) => setTimeout(r, opts.holdMs));
			__demo.pen('pointerup', pts[pts.length - 1], { ...opts, buttons: 0 });
			await new Promise((r) => setTimeout(r, 120));
		},
		line(x0, y0, x1, y1, n = 20, wobble = 0) {
			return Array.from({ length: n + 1 }, (_, k) => ({ x: x0 + ((x1 - x0) * k) / n, y: y0 + ((y1 - y0) * k) / n + (k % 2 ? wobble : -wobble) }));
		},
		rect(x, y, w, h, n = 10) {
			const c = [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y + 2]];
			const out = [];
			for (let i = 1; i < c.length; i++) for (let k = 0; k < n; k++) out.push({ x: c[i - 1][0] + ((c[i][0] - c[i - 1][0]) * k) / n, y: c[i - 1][1] + ((c[i][1] - c[i - 1][1]) * k) / n });
			out.push({ x: c[4][0], y: c[4][1] });
			return out;
		},
		strokesNear(x, y, r = 6) { return __demo.pc().page.strokes.filter((s) => s.points.some((p) => Math.hypot(p.x - x, p.y - y) < r)).length; },
	};
	true`;

// ---------------------------------------------------------------- the functions

async function selectToolByButton(tool) {
	const idx = await ev(`(()=>{ const bs=__fc.toolButtons(); for (let i=0;i<bs.length;i++){ bs[i].click(); if (__fc.tool()==='${tool}') return i; } return -1 })()`);
	await sleep(120);
	// Clicking the active tool again opens its menu: close it, drawing starts from a clean state
	if (await ev(`!!document.querySelector('.betternotebook-tool-popover')`)) await esc();
	return idx;
}

async function openToolMenu() {
	if (!(await ev(`!!document.querySelector('.betternotebook-tool-popover')`))) await ev(`document.querySelector('.betternotebook-tool-dropdown-wrapper.is-active .betternotebook-tool-caret-btn').click(); true`);
	await sleep(300);
}

async function run() {
	await step('every tool button selects its tool', async () => {
		const seen = await ev(`(()=>{ const out=[]; for (const b of __fc.toolButtons()) { b.click(); out.push(__fc.tool()); } return out })()`);
		const want = ['pen', 'highlighter', 'eraser', 'shape', 'text', 'lasso', 'tape'];
		const missing = want.filter((t) => !seen.includes(t));
		return missing.length ? `no button for ${missing.join(', ')} (buttons give ${seen.join(', ')})` : null;
	});

	await step('pen draws with the chosen colour and width', async () => {
		await selectToolByButton('pen');
		const want = await ev(`(()=>{ const cs=document.querySelectorAll('.betternotebook-toolbar .betternotebook-color-btn'); cs[2].click(); const ws=document.querySelectorAll('.betternotebook-toolbar .betternotebook-width-btn'); ws[ws.length-1].click(); return { color: __fc.v().currentStyle.color, width: __fc.v().currentStyle.width } })()`);
		const before = await ev(`__fc.count().strokes`);
		await ev(`__fc.draw(__fc.line(80, 120, 300, 140))`);
		const st = await ev(`(()=>{ const s=__fc.last(); return { n: __fc.count().strokes, tool: s.style.tool, color: s.style.color, width: s.style.width } })()`);
		if (st.n !== before + 1) return `stroke count ${before} -> ${st.n}`;
		if (st.tool !== 'pen') return `stroke tool ${st.tool}`;
		if (st.color.toLowerCase() !== want.color.toLowerCase()) return `colour ${st.color}, chosen ${want.color}`;
		if (Math.abs(st.width - want.width) > 0.01) return `width ${st.width}, chosen ${want.width}`;
		await ev(`document.querySelectorAll('.betternotebook-toolbar .betternotebook-color-btn')[0].click(); true`);
	});

	await step('line style from the pen menu is used', async () => {
		await selectToolByButton('pen');
		await openToolMenu();
		const ok = await ev(`(()=>{ const b=document.querySelectorAll('.betternotebook-tool-popover .betternotebook-line-style-btn'); if (b.length<2) return false; b[1].click(); return true })()`);
		if (!ok) return 'line style buttons not found';
		await esc();
		await ev(`__fc.draw(__fc.line(80, 170, 300, 170))`);
		const dash = await ev(`__fc.last().style.dashStyle ?? __fc.last().shape?.dashStyle ?? null`);
		// back to solid
		await openToolMenu();
		await ev(`document.querySelectorAll('.betternotebook-tool-popover .betternotebook-line-style-btn')[0]?.click(); true`);
		return dash && dash !== 'solid' ? null : `stroke has line style ${dash}`;
	});

	await step('holding the pen straightens a line', async () => {
		await selectToolByButton('pen');
		await ev(`__fc.draw(__fc.line(80, 220, 320, 225, 24, 4), { holdMs: 1100 })`);
		const shape = await ev(`__fc.last().shape?.type ?? null`);
		return shape === 'line' ? null : `held line became ${shape ?? 'freehand'}`;
	});

	await step('holding the pen works again on the next line', async () => {
		await ev(`__fc.draw(__fc.line(80, 260, 320, 262, 24, 4), { holdMs: 1100 })`);
		const shape = await ev(`__fc.last().shape?.type ?? null`);
		return shape === 'line' ? null : `second held line became ${shape ?? 'freehand'}`;
	});

	// The line just drawn is still selected: its bar deletes it, so later steps find a clean spot
	const removeLine = async () => {
		await ev(`document.querySelector('.betternotebook-shape-floating-bar button.is-danger')?.click(); true`);
		await sleep(150);
	};
	const heldLine = async (y0, y1) => {
		await selectToolByButton('pen');
		await ev(`__fc.draw(__fc.line(80, ${y0}, 320, ${y1}, 24, 0), { holdMs: 900 })`);
		return ev(`(()=>{ const h=__fc.last().shape?.handles ?? []; const a=h.find(x=>x.role==='start'), b=h.find(x=>x.role==='end'); return a && b ? Math.round((b.y-a.y)*10)/10 : null })()`);
	};

	await step('the magnet button switches snapping on and off', async () => {
		const magnet = () => ev(`(()=>{ const b=document.querySelector('.betternotebook-angle-btn'); if (!b) return null; b.click(); return b.classList.contains('is-active') })()`);
		const was = await ev(`document.querySelector('.betternotebook-angle-btn')?.classList.contains('is-active') ?? null`);
		if (was !== true) return `magnet button starts ${was}`;
		const count = await ev(`__fc.count().strokes`);
		const on = await heldLine(420, 427);
		await removeLine();
		if (on !== 0) return `a held line 1.7° off level ends ${on}px lower`;
		if ((await magnet()) !== false) return 'button still looks active after switching off';
		const off = await heldLine(450, 457);
		await removeLine();
		const stored = await ev(`__fc.v().plugin.settings.angleSnapEnabled`);
		if ((await magnet()) !== true) return 'button does not switch back on';
		if (stored !== false) return 'switching off was not stored';
		if ((await ev(`__fc.count().strokes`)) !== count) return 'the test lines were not removed';
		return Math.abs(off - 7) < 1 ? null : `switched off the line still ends ${off}px lower, drawn 7`;
	});

	await step('the angle menu sets step, range and display', async () => {
		const before = await ev(`(()=>{ const s=__fc.v().plugin.settings; return { angleSnapEnabled: s.angleSnapEnabled, angleSnapStep: s.angleSnapStep, angleSnapRange: s.angleSnapRange, showAngles: s.showAngles } })()`);
		try {
			await ev(`document.querySelector('.betternotebook-toolbar-group.angles .small-caret').click(); true`);
			await sleep(250);
			const set = await ev(`(()=>{ const p=document.querySelector('.is-angle-popover'); if (!p) return null;
				p.querySelectorAll('.betternotebook-lasso-seg-btn')[0].click();
				const r=p.querySelector('input[type=range]'); const max=r.max; r.value='5'; r.dispatchEvent(new Event('input', { bubbles: true }));
				const rows=p.querySelectorAll('.betternotebook-lasso-filter-row'); rows[rows.length-1].click();
				const s=__fc.v().plugin.settings; return { max, step: s.angleSnapStep, range: s.angleSnapRange, show: s.showAngles, hidden: !!document.querySelector('.betternotebook-view-root.is-hiding-angles') } })()`);
			if (!set) return 'the caret opened no angle menu';
			if (set.step !== 15 || set.range !== 5 || set.max !== '5' || set.show !== false || !set.hidden) return `menu stored ${JSON.stringify(set)}`;
			await esc();
		} finally {
			await ev(`Object.assign(__fc.v().plugin.settings, ${JSON.stringify(before)}); void __fc.v().plugin.saveSettings(); __fc.v().plugin.applyLiveSettings(); true`);
		}
		return (await ev(`!!document.querySelector('.betternotebook-view-root.is-hiding-angles')`)) ? 'angles stay hidden' : null;
	});

	await step('a line moves, bends and stretches by its handles', async () => {
		await heldLine(490, 490);
		const id = await ev(`__fc.last().id`);
		const at = () => ev(`Object.fromEntries((__fc.page().strokes.find(s=>s.id===${JSON.stringify(id)})?.shape?.handles ?? []).map(h=>[h.role,[Math.round(h.x),Math.round(h.y)]]))`);
		const drag = async (sel, dx, dy) => {
			const p = await ev(`(()=>{ const el=document.querySelector('.betternotebook-shape-overlay ${sel}'); if (!el) return null; const r=el.getBoundingClientRect(); const x=r.left+r.width/2, y=r.top+r.height/2; const z=__demo.toClient({x:100,y:0}).x-__demo.toClient({x:0,y:0}).x; return { x, y, z: z/100, hit: document.elementFromPoint(x,y)?.closest('.betternotebook-shape-handle')===el } })()`);
			if (!p) return `${sel} is missing`;
			if (!p.hit) return `${sel} is covered`;
			const mouse = (type, x, y, buttons) => s.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1, pointerType: 'mouse' });
			await mouse('mousePressed', p.x, p.y, 1);
			for (let i = 1; i <= 5; i++) await mouse('mouseMoved', p.x + (dx * p.z * i) / 5, p.y + (dy * p.z * i) / 5, 1);
			await mouse('mouseReleased', p.x + dx * p.z, p.y + dy * p.z, 0);
			await sleep(150);
			return null;
		};
		const near = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= 2.5;
		const a = await at();
		let err = await drag('.role-move', 40, 30);
		if (err) return err;
		const b = await at();
		if (!['start', 'mid', 'end'].every((k) => near(b[k], [a[k][0] + 40, a[k][1] + 30]))) return `moved from ${JSON.stringify(a)} to ${JSON.stringify(b)}`;
		err = await drag('.role-end', 20, 60);
		if (err) return err;
		const c = await at();
		if (!near(c.start, b.start) || !near(c.end, [b.end[0] + 20, b.end[1] + 60])) return `end pulled: ${JSON.stringify(c)}`;
		if (!near(c.mid, [(c.start[0] + c.end[0]) / 2, (c.start[1] + c.end[1]) / 2])) return 'pulling an end bent the line';
		err = await drag('.role-mid', 0, 50);
		if (err) return err;
		const d = await at();
		await removeLine();
		if (!near(d.start, c.start) || !near(d.end, c.end)) return 'bending moved the ends';
		return near(d.mid, [c.mid[0], c.mid[1] + 50]) ? null : `middle at ${d.mid}`;
	});

	await step('highlighter draws a highlighter stroke', async () => {
		await selectToolByButton('highlighter');
		await ev(`__fc.draw(__fc.line(80, 300, 300, 300))`);
		const tool = await ev(`__fc.last().style.tool`);
		return tool === 'highlighter' ? null : `stroke tool ${tool}`;
	});

	await step('shape tool turns a drawn box into a rectangle', async () => {
		await selectToolByButton('shape');
		await ev(`__fc.draw(__fc.rect(400, 100, 160, 100))`);
		const shape = await ev(`__fc.last().shape?.type ?? null`);
		return shape === 'rectangle' ? null : `box became ${shape ?? 'freehand'}`;
	});

	await step('eraser (whole strokes) removes a stroke', async () => {
		await selectToolByButton('pen');
		await ev(`__fc.draw(__fc.line(420, 300, 560, 300))`);
		await selectToolByButton('eraser');
		await ev(`__fc.v().setEraserMode('stroke'); true`);
		await ev(`__fc.draw(__fc.line(490, 270, 490, 330))`);
		const left = await ev(`__fc.strokesNear(450, 300)`);
		return left === 0 ? null : 'the stroke is still there';
	});

	await step('undo brings the erased stroke back, redo erases it again', async () => {
		await ev(`__fc.click('Undo')`);
		await sleep(200);
		const back = await ev(`__fc.strokesNear(450, 300)`);
		await ev(`__fc.click('Redo')`);
		await sleep(200);
		const gone = await ev(`__fc.strokesNear(450, 300)`);
		if (back !== 1) return 'undo did not restore the stroke';
		if (gone !== 0) return 'redo did not erase it again';
	});

	await step('precision eraser cuts a gap into a stroke', async () => {
		await selectToolByButton('pen');
		await ev(`__fc.draw(__fc.line(420, 360, 560, 360, 40))`);
		await selectToolByButton('eraser');
		await ev(`__fc.v().setEraserMode('precision'); true`);
		await ev(`__fc.draw(__fc.line(490, 330, 490, 390))`);
		const r = await ev(`({ mid: __fc.strokesNear(490, 360, 3), left: __fc.strokesNear(425, 360), right: __fc.strokesNear(555, 360) })`);
		await ev(`__fc.v().setEraserMode('stroke'); true`);
		if (r.mid !== 0) return 'nothing erased in the middle';
		if (!r.left || !r.right) return 'the ends were erased too';
	});

	await step('lasso selects, duplicates and deletes', async () => {
		await selectToolByButton('pen');
		await ev(`__fc.draw(__fc.line(100, 420, 200, 420))`);
		const n0 = await ev(`__fc.count().strokes`);
		await selectToolByButton('lasso');
		await ev(`__fc.draw(__fc.rect(80, 400, 140, 40, 8), { pointerType: 'mouse' })`);
		await sleep(300);
		const bar = await ev(`[...document.querySelectorAll('.betternotebook-lasso-floating-bar button')].map(b=>b.getAttribute('aria-label')||b.title||'')`);
		if (!bar.length) return 'no lasso bar after selecting';
		const dup = await ev(`(()=>{ const b=[...document.querySelectorAll('.betternotebook-lasso-floating-bar button')].find(b=>/duplicate/i.test(b.getAttribute('aria-label')||b.title||'')); b?.click(); return !!b })()`);
		await sleep(300);
		const n1 = await ev(`__fc.count().strokes`);
		if (!dup) return 'no duplicate button';
		if (n1 !== n0 + 1) return `duplicate: ${n0} -> ${n1} strokes`;
		const del = await ev(`(()=>{ const b=document.querySelector('.betternotebook-lasso-floating-bar button.is-danger'); b?.click(); return !!b })()`);
		await sleep(300);
		const n2 = await ev(`__fc.count().strokes`);
		if (!del) return 'no delete button';
		if (n2 !== n0) return `delete: ${n1} -> ${n2} strokes (expected ${n0})`;
	});

	await step('text tool writes a text box', async () => {
		const n0 = await ev(`__fc.count().texts`);
		await selectToolByButton('text');
		await ev(`__demo.pen('pointerdown',{x:100,y:500},{pointerType:'mouse'}); __demo.pen('pointerup',{x:100,y:500},{pointerType:'mouse',buttons:0}); true`);
		await sleep(500);
		await s.send('Input.insertText', { text: 'Function check' });
		await sleep(200);
		await esc();
		await selectToolByButton('pen');
		await sleep(300);
		const r = await ev(`({ n: __fc.count().texts, has: JSON.stringify(__fc.page().texts ?? []).includes('Function check') })`);
		if (r.n !== n0 + 1) return `text boxes ${n0} -> ${r.n}`;
		if (!r.has) return 'typed text not in the box';
	});

	await step('right click opens the radial menu, picking a tool there selects it', async () => {
		await selectToolByButton('pen');
		const at = await ev(`__demo.toClient({x: 680, y: 420})`);
		for (const type of ['mousePressed', 'mouseReleased']) await s.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'right', buttons: type === 'mousePressed' ? 2 : 0, clickCount: 1 });
		await sleep(400);
		const open = await ev(`!!document.querySelector('.betternotebook-radial')`);
		if (!open) return 'radial menu did not open';
		const seg = await ev(`(()=>{ const segs=[...document.querySelectorAll('.betternotebook-radial-seg.is-tool:not(.is-active)')]; const s=segs[0]; if(!s) return null; const r=s.getBoundingClientRect(); return { x: r.left + r.width/2, y: r.top + r.height/2 } })()`);
		if (!seg) return 'no tool in the radial menu';
		for (const type of ['mousePressed', 'mouseReleased']) await s.send('Input.dispatchMouseEvent', { type, x: seg.x, y: seg.y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 });
		await sleep(400);
		const r = await ev(`({ open: !!document.querySelector('.betternotebook-radial'), tool: __fc.tool() })`);
		if (r.tool === 'pen') return 'picking a tool in the radial menu changed nothing';
		if (r.open) return 'radial menu stayed open after picking';
		// The study tape is the last tool, before undo and redo
		for (const type of ['mousePressed', 'mouseReleased']) await s.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'right', buttons: type === 'mousePressed' ? 2 : 0, clickCount: 1 });
		await sleep(400);
		const tape = await ev(`(()=>{ const e=[...document.querySelectorAll('.betternotebook-radial-seg.is-tool')].at(-3); if(!e) return null; const r=e.getBoundingClientRect(); return { x: r.left + r.width/2, y: r.top + r.height/2 } })()`);
		if (!tape) return 'no study tape in the radial menu';
		for (const type of ['mousePressed', 'mouseReleased']) await s.send('Input.dispatchMouseEvent', { type, x: tape.x, y: tape.y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 });
		await sleep(400);
		const tool = await ev(`__fc.tool()`);
		if (tool !== 'tape') return `picking the study tape gave ${tool}`;
	});

	await step('right mouse button can hold the eraser', async () => {
		await selectToolByButton('pen');
		await ev(`__fc.draw(__fc.line(420, 480, 560, 480))`);
		await ev(`(async()=>{ const p=app.plugins.plugins.betternotebooks; p.settings.mouseRightAction='eraser'; await p.saveSettings(); return true })()`);
		const a = await ev(`__demo.toClient({x: 490, y: 450})`), b = await ev(`__demo.toClient({x: 490, y: 510})`);
		await s.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: a.x, y: a.y, button: 'right', buttons: 2, clickCount: 1 });
		for (let k = 1; k <= 10; k++) await s.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x, y: a.y + ((b.y - a.y) * k) / 10, button: 'right', buttons: 2 });
		await s.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: b.x, y: b.y, button: 'right', buttons: 0, clickCount: 1 });
		await sleep(400);
		const r = await ev(`({ left: __fc.strokesNear(450, 480), tool: __fc.tool(), menu: !!document.querySelector('.menu') })`);
		await ev(`(async()=>{ const p=app.plugins.plugins.betternotebooks; p.settings.mouseRightAction='radial'; await p.saveSettings(); return true })()`);
		if (r.left !== 0) return 'the stroke was not erased';
		if (r.tool !== 'pen') return `tool afterwards is ${r.tool}, not pen`;
		if (r.menu) return 'a context menu opened';
	});

	await step('a finger long press opens the radial menu every time', async () => {
		const at = await ev(`__demo.toClient({x: 680, y: 520})`);
		for (let i = 1; i <= 3; i++) {
			await s.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at.x, y: at.y, id: 1, radiusX: 10, radiusY: 10 }] });
			await sleep(800);
			const open = await ev(`!!document.querySelector('.betternotebook-radial')`);
			await s.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
			await sleep(300);
			await esc();
			if (!open) return `long press ${i} of 3 did not open it`;
		}
	});

	await step('pages: add, duplicate, delete', async () => {
		const p0 = await ev(`__fc.pages()`);
		await ev(`__fc.click('Add new page')`);
		await sleep(500);
		const p1 = await ev(`__fc.pages()`);
		if (p1 !== p0 + 1) return `add: ${p0} -> ${p1} pages`;
		await ev(`__fc.v().duplicatePage(__fc.v().engine.getPages()[0].id); true`);
		await sleep(500);
		const p2 = await ev(`({ n: __fc.pages(), strokes: __fc.v().engine.getPages().at(-1).strokes.length, first: __fc.v().engine.getPages()[0].strokes.length })`);
		if (p2.n !== p1 + 1) return `duplicate: ${p1} -> ${p2.n} pages`;
		const ids = await ev(`__fc.v().engine.getPages().map(p=>p.id)`);
		for (const id of ids.slice(1)) await ev(`__fc.v().deletePage(${JSON.stringify(id)}); true`);
		await sleep(400);
		const p3 = await ev(`__fc.pages()`);
		if (p3 !== 1) return `delete: ${p2.n} -> ${p3} pages`;
		const ind = await ev(`[...document.querySelectorAll('.betternotebook-toolbar *')].map(e=>e.childElementCount===0?e.textContent:'').find(t=>/\\d+\\s*\\/\\s*\\d+/.test(t)) ?? ''`);
		if (!/1\s*\/\s*1/.test(ind)) return `page indicator shows "${ind}"`;
	});

	await step('zoom in and out', async () => {
		const z0 = await ev(`__fc.v().zoomController.zoom`);
		await ev(`__fc.click('Zoom in')`);
		await sleep(300);
		const z1 = await ev(`__fc.v().zoomController.zoom`);
		await ev(`__fc.click('Zoom out')`);
		await sleep(300);
		const z2 = await ev(`__fc.v().zoomController.zoom`);
		if (!(z1 > z0)) return `zoom in: ${z0} -> ${z1}`;
		if (Math.abs(z2 - z0) > 0.01) return `zoom out did not return: ${z2} vs ${z0}`;
	});


	// ------------------------------------------------ group 1: drawing extras and toolbar

	await step('colour row pages through more colours', async () => {
		// "More colors" scrolls the row on, "Previous colors" scrolls it back
		const pos = () => ev(`document.querySelector('.betternotebook-color-slider-viewport').scrollLeft`);
		const max = await ev(`(()=>{ const v=document.querySelector('.betternotebook-color-slider-viewport'); return v.scrollWidth - v.clientWidth })()`);
		if (max <= 0) return 'all colours fit, nothing to page (add colours to test)';
		const a = await pos();
		if (!(await ev(`__fc.click('More colors')`))) return 'no "More colors" button';
		await sleep(600);
		const b = await pos();
		await ev(`__fc.click('Previous colors')`);
		await sleep(600);
		const c = await pos();
		if (!(b > a)) return `"More colors" did not move the row (${a} -> ${b})`;
		if (!(c < b)) return `"Previous colors" did not move it back (${b} -> ${c})`;
	});

	await step('add a colour with the colour picker and remove it', async () => {
		// The picker adds the typed colour to the row and draws with it; right click removes it again
		if (!(await ev(`__fc.click('Add color')`))) return 'no "Add color" button';
		await sleep(400);
		const ok = await ev(`(()=>{ const i=document.querySelector('.modal .betternotebook-hex-input'); if(!i) return false; i.value='#123456'; i.dispatchEvent(new Event('input',{bubbles:true})); i.dispatchEvent(new Event('change',{bubbles:true})); return true })()`);
		if (!ok) return 'colour picker did not open';
		await ev(`document.querySelector('.modal .betternotebook-modal-footer .mod-cta').click(); true`);
		await sleep(400);
		const r = await ev(`({ btn: !!document.querySelector('.betternotebook-toolbar .betternotebook-color-btn[title^="#123456"]'), color: __fc.v().currentStyle.color.toLowerCase(), saved: JSON.stringify(app.plugins.plugins.betternotebooks.settings).toLowerCase().includes('#123456') })`);
		if (!r.btn) return 'the new colour is not in the row';
		if (r.color !== '#123456') return `drawing colour is ${r.color}`;
		if (!r.saved) return 'the new colour was not saved';
		const at = await ev(`(()=>{ const b=document.querySelector('.betternotebook-toolbar .betternotebook-color-btn[title^="#123456"]'); const r=b.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2} })()`);
		for (const type of ['mousePressed', 'mouseReleased']) await s.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'right', buttons: type === 'mousePressed' ? 2 : 0, clickCount: 1 });
		await sleep(400);
		const item = await ev(`(()=>{ const i=[...document.querySelectorAll('.menu .menu-item')].find(i=>/#123456/i.test(i.textContent)); i?.click(); return !!i })()`);
		await sleep(400);
		if (!item) return 'right click showed no remove entry';
		const gone = await ev(`!document.querySelector('.betternotebook-toolbar .betternotebook-color-btn[title^="#123456"]') && !JSON.stringify(app.plugins.plugins.betternotebooks.settings).toLowerCase().includes('#123456')`);
		await ev(`document.querySelectorAll('.betternotebook-toolbar .betternotebook-color-btn')[0].click(); true`);
		if (!gone) return 'right click did not remove the colour';
	});

	await step('smoothing from the pen menu is stored', async () => {
		// "0" draws without smoothing, "Broad" smooths more than "Medium"
		await selectToolByButton('pen');
		const pick = async (label) => { await openToolMenu(); const ok = await ev(`(()=>{ const b=[...document.querySelectorAll('.betternotebook-tool-popover .betternotebook-lasso-seg-btn')].find(b=>b.textContent.trim()===${JSON.stringify(label)}); b?.click(); return !!b })()`); await esc(); return ok; };
		const was = await ev(`[...document.querySelectorAll('.betternotebook-tool-popover .betternotebook-lasso-seg-btn')].find(b=>b.classList.contains('is-active'))?.textContent.trim() ?? 'Medium'`);
		const vals = {};
		for (const label of ['0', 'Medium', 'Broad']) {
			if (!(await pick(label))) return `no "${label}" button`;
			await ev(`__fc.draw(__fc.line(80, 560, 200, 560))`);
			vals[label] = await ev(`__fc.last().style.smoothing`);
			await ev(`__fc.v().historyStep(false); true`);
		}
		await pick(was);
		if (vals['0'] !== 0) return `"0" stored smoothing ${vals['0']}`;
		if (!(vals['Broad'] > vals['Medium'] && vals['Medium'] > 0)) return `smoothing 0/Medium/Broad = ${vals['0']}/${vals['Medium']}/${vals['Broad']}`;
	});

	await step('shape bar fills, dashes, locks, edits and deletes a shape', async () => {
		await selectToolByButton('shape');
		await ev(`__fc.draw(__fc.rect(600, 100, 120, 80))`);
		const id = await ev(`__fc.last().id`);
		const shape = () => ev(`(()=>{ const s=__fc.page().strokes.find(s=>s.id===${JSON.stringify(id)}); return s ? { fill: !!s.shape?.hasFill, dash: s.shape?.dashStyle ?? s.style.dashStyle ?? 'solid', locked: !!s.isLocked } : null })()`);
		const bar = (title) => ev(`(()=>{ const b=[...document.querySelectorAll('.betternotebook-shape-floating-bar button')].find(b=>b.title===${JSON.stringify(title)}); b?.click(); return !!b })()`);
		const tips = await ev(`[...document.querySelectorAll('.betternotebook-shape-floating-bar button')].map(b=>b.title)`);
		if (!tips.length) return 'no shape bar after drawing a shape';
		const [editTip, dashTip, fillTip, lockTip, delTip] = await ev(`(()=>{ const bs=[...document.querySelectorAll('.betternotebook-shape-floating-bar button')]; return [bs[0]?.title, bs[1]?.title, bs.find(b=>!b.classList.contains('is-danger') && b!==bs[0] && b!==bs[1] && bs.indexOf(b) < bs.length-2)?.title, bs[bs.length-2]?.title, bs[bs.length-1]?.title] })()`);
		const f0 = (await shape()).fill;
		await bar(fillTip); await sleep(200);
		const f1 = (await shape()).fill;
		await bar(fillTip); await sleep(200);
		const f2 = (await shape()).fill;
		if (f1 === f0) return 'fill button did not change the fill';
		if (f2 !== f0) return 'fill button does not switch back';
		await bar(dashTip); await sleep(200);
		if ((await shape()).dash === 'solid') return 'line style button did not change the line';
		await bar(editTip); await sleep(400);
		const modal = await ev(`!!document.querySelector('.modal')`);
		await esc();
		if (!modal) return 'edit button opened no dialog';
		await ev(`__demo.pen('pointerdown',{x:600,y:100},{pointerType:'mouse'}); __demo.pen('pointerup',{x:600,y:100},{pointerType:'mouse',buttons:0}); true`);
		await sleep(300);
		await bar(lockTip); await sleep(300);
		if (!(await shape()).locked) return 'lock button did not lock the shape';
		// a locked shape cannot be erased
		await selectToolByButton('eraser');
		await ev(`__fc.v().setEraserMode('stroke'); __fc.draw(__fc.line(660, 80, 660, 200))`);
		if (!(await shape())) return 'a locked shape was erased';
		// unlock through its badge, then delete
		const badge = await ev(`(()=>{ const b=document.querySelector('[title=${JSON.stringify("")}]'); const x=[...document.querySelectorAll('.betternotebook-view-root [title]')].find(e=>/locked/i.test(e.title) && e.getClientRects().length); x?.click(); return !!x })()`);
		await sleep(300);
		if (!badge) return 'no badge on the locked shape';
		await selectToolByButton('shape');
		await ev(`__demo.pen('pointerdown',{x:600,y:100},{pointerType:'mouse'}); __demo.pen('pointerup',{x:600,y:100},{pointerType:'mouse',buttons:0}); true`);
		await sleep(300);
		if ((await shape()).locked) return 'the badge did not unlock the shape';
		await bar(delTip); await sleep(300);
		if (await shape()) return 'delete button did not delete the shape';
	});

	await step('eraser size and mode command', async () => {
		await selectToolByButton('eraser');
		await openToolMenu();
		await ev(`[...document.querySelectorAll('.betternotebook-tool-popover .betternotebook-lasso-seg-btn')].find(b=>/Broad/.test(b.textContent)).click(); true`);
		await esc();
		const radius = await ev(`__fc.v().currentStyle.eraserRadius ?? app.plugins.plugins.betternotebooks.settings.eraserRadius`);
		const m0 = await ev(`__fc.v().currentStyle.eraserMode`);
		await command('toggle-eraser-mode');
		const m1 = await ev(`__fc.v().currentStyle.eraserMode`);
		await command('toggle-eraser-mode');
		const m2 = await ev(`__fc.v().currentStyle.eraserMode`);
		await openToolMenu();
		await ev(`[...document.querySelectorAll('.betternotebook-tool-popover .betternotebook-lasso-seg-btn')].find(b=>/Medium/.test(b.textContent)).click(); true`);
		await esc();
		if (radius !== 28) return `eraser size is ${radius}, chose 28`;
		if (m1 === m0) return 'the command did not switch the eraser mode';
		if (m2 !== m0) return 'switching twice did not return';
	});

	await step('keyboard undo and redo', async () => {
		await selectToolByButton('pen');
		await ev(`__fc.draw(__fc.line(80, 600, 200, 600))`);
		const n = await ev(`__fc.count().strokes`);
		await ev(`app.workspace.setActiveLeaf(__fc.v().leaf, { focus: true }); document.activeElement?.blur?.(); true`);
		await chord('z', 2);
		const afterUndo = await ev(`__fc.count().strokes`);
		await chord('y', 2);
		const afterRedo = await ev(`__fc.count().strokes`);
		await chord('z', 2);
		await chord('z', 2 | 8);
		const afterShiftRedo = await ev(`__fc.count().strokes`);
		if (afterUndo !== n - 1) return `Ctrl+Z: ${n} -> ${afterUndo}`;
		if (afterRedo !== n) return `Ctrl+Y: ${afterUndo} -> ${afterRedo}`;
		if (afterShiftRedo !== n) return `Ctrl+Shift+Z did not redo`;
	});

	await step('clear page empties the page, undo brings it back', async () => {
		// Removes every stroke at once (no question asked: undo is the safety net); text boxes stay
		await selectToolByButton('pen');
		await ev(`__fc.draw(__fc.line(80, 640, 200, 640))`);
		const before = await ev(`__fc.count()`);
		await selectToolByButton('eraser');
		await openToolMenu();
		await ev(`document.querySelector('.betternotebook-tool-popover .betternotebook-tool-action-btn.is-danger').click(); true`);
		await sleep(400);
		const after = await ev(`__fc.count()`);
		if (after.strokes !== 0) return `${after.strokes} strokes left`;
		if (after.texts !== before.texts) return 'text boxes were removed too';
		await ev(`__fc.click('Undo')`);
		await sleep(300);
		if ((await ev(`__fc.count().strokes`)) !== before.strokes) return 'undo did not bring the strokes back';
		await command('clear-active-page');
		await sleep(300);
		const cmd = await ev(`__fc.count().strokes`);
		await ev(`__fc.click('Undo')`);
		await sleep(300);
		if (cmd !== 0) return 'the command did not clear the page';
		if ((await ev(`__fc.count().strokes`)) !== before.strokes) return 'undo after the command did not bring the strokes back';
	});

	await step('tool menu closes with its close button', async () => {
		await selectToolByButton('pen');
		await openToolMenu();
		await ev(`document.querySelector('.betternotebook-tool-popover .betternotebook-lasso-popover-close').click(); true`);
		await sleep(250);
		return (await ev(`!!document.querySelector('.betternotebook-tool-popover')`)) ? 'menu still open' : null;
	});

	await step('toolbar hides and shows again', async () => {
		const shown = () => ev(`(()=>{ const t=document.querySelector('.betternotebook-toolbar'); return !!t && t.getClientRects().length>0 && t.getBoundingClientRect().height>20 })()`);
		await ev(`__fc.click('Hide toolbar')`);
		await sleep(300);
		const hidden = !(await shown());
		const showBtn = await ev(`(()=>{ const b=[...document.querySelectorAll('.betternotebook-view-root [title], .betternotebook-view-root [aria-label]')].find(e=>/show toolbar/i.test(e.title||e.getAttribute('aria-label')||'') && e.getClientRects().length); b?.click(); return !!b })()`);
		await sleep(300);
		const back = await shown();
		await command('toggle-toolbar');
		await sleep(300);
		const cmdHidden = !(await shown());
		await command('toggle-toolbar');
		await sleep(300);
		const cmdBack = await shown();
		if (!hidden) return 'hide did not hide the toolbar';
		if (!showBtn) return 'no button to show it again';
		if (!back) return 'show did not bring it back';
		if (!cmdHidden || !cmdBack) return 'the toggle command does not hide and show it';
	});

	await step('sidebar opens and closes', async () => {
		const open = () => ev(`(()=>{ const sb=document.querySelector('.betternotebook-sidebar'); return !!sb && sb.getClientRects().length>0 && sb.getBoundingClientRect().width>40 })()`);
		const a = await open();
		await ev(`__fc.click('Toggle topics')`);
		await sleep(400);
		const b = await open();
		await ev(`__fc.click('Toggle topics')`);
		await sleep(400);
		const c = await open();
		if (a === b) return 'the sidebar button changed nothing';
		if (c !== a) return 'a second click did not restore it';
	});

	// Groups drafted per area (scripts/demo/checks/)
	const ctx = { ev, s, sleep, esc, key, chord, command, step, selectToolByButton, openToolMenu, install, HELPERS, PATH, NAME };
	for (const group of ['lasso-text', 'excerpts', 'tape', 'images-input', 'pages-files']) {
		const mod = await import(`./checks/${group}.mjs`);
		await mod.default(ctx);
	}

	await step('save writes everything to the file, reopening shows it again', async () => {
		const want = await ev(`JSON.stringify(__fc.count())`);
		await ev(`__fc.click('Save now')`);
		await sleep(800);
		const onDisk = await ev(`(async()=>{ const f=app.vault.getAbstractFileByPath(${JSON.stringify(PATH)}); const d=JSON.parse(await app.vault.read(f)); const p=d.pages[0]; return JSON.stringify({ strokes: p.strokes.length, texts: (p.texts ?? []).length, images: (p.images ?? []).length }) })()`);
		if (onDisk !== want) return `file has ${onDisk}, page shows ${want}`;
		await ev(`(async()=>{ const f=app.vault.getAbstractFileByPath(${JSON.stringify(PATH)}); await __demo.show(f); return true })()`);
		await sleep(800);
		await install(s);
		await ev(HELPERS);
		const again = await ev(`JSON.stringify(__fc.count())`);
		if (again !== want) return `after reopening ${again}, before ${want}`;
	});

	await step('export dialog opens', async () => {
		await ev(`__fc.v().openExport(); true`);
		await sleep(500);
		const r = await ev(`(()=>{ const m=document.querySelector('.modal-container .modal'); return m ? m.querySelectorAll('button').length : -1 })()`);
		await esc();
		if (r < 0) return 'no export dialog';
		if (r === 0) return 'export dialog has no buttons';
	});
}

// ---------------------------------------------------------------- run in both modes

const restore = await ev(`(()=>{ const st=app.plugins.plugins.betternotebooks.settings; return { shapes: st.shapeRecognitionEnabled, right: st.mouseRightAction } })()`);
try {
	for (mode of MODES) {
		await ev(`app.emulateMobile(${mode === 'tablet'}); true`);
		await sleep(2500);
		if (mode === 'tablet') await ev(`document.body.classList.add('is-tablet'); document.body.classList.remove('is-phone'); true`);
		await install(s);
		await ev(`(async()=>{ const p=app.plugins.plugins.betternotebooks; p.settings.shapeRecognitionEnabled=true; p.settings.mouseRightAction='radial'; await p.saveSettings(); return true })()`);
		await ev(`__demo.open(${JSON.stringify(NAME)})`);
		await sleep(800);
		await install(s);
		await ev(HELPERS);
		// Touch input over CDP waits for a painted frame: on a hidden workspace the window paints none
		// and every touch check would hang. Touch the throwaway page once and fail fast instead.
		const at = await ev(`__demo.toClient({x: 700, y: 60})`);
		const n0 = await ev(`__fc.count().strokes`);
		const paints = await Promise.race([
			s.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at.x, y: at.y, id: 9 }] })
				.then(() => s.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }))
				.then(() => true),
			sleep(3000).then(() => false),
		]);
		if (!paints) {
			console.log('The Obsidian window is not being painted (hidden workspace or minimised): touch checks would hang. Show it, then run again.');
			process.exitCode = 2;
			break;
		}
		while ((await ev(`__fc.count().strokes`)) > n0) await ev(`__fc.v().historyStep(false); true`);
		await run();
	}
} finally {
	await ev(`(async()=>{
		const p=app.plugins.plugins.betternotebooks; p.settings.shapeRecognitionEnabled=${restore.shapes}; p.settings.mouseRightAction=${JSON.stringify(restore.right ?? 'radial')}; await p.saveSettings();
		app.workspace.getLeavesOfType('drawing-view').forEach(l=>{ if (l.view.file?.path===${JSON.stringify(PATH)}) l.detach(); });
		const f=app.vault.getAbstractFileByPath(${JSON.stringify(PATH)}); if (f) await app.vault.delete(f);
		document.getElementById('bnb-demo-cursor')?.remove();
		return true })()`).catch(() => undefined);
	// Leaving the tablet emulation reloads the window: reopen the demo notebook afterwards
	await ev(`app.emulateMobile(false); true`).catch(() => undefined);
	await sleep(3500);
	s = await connectDemo().catch(() => s);
	await s.evaluate(`(async()=>{ const g=app.vault.getFiles().find(f=>/Geometry\\.bnp$/.test(f.path)); if (g) await app.workspace.getLeaf(false).openFile(g); return true })()`).catch(() => undefined);
}

console.log(`Function check: ${passed.length} passed, ${failures.length} failed`);
for (const f of failures) console.log('  ✗ ' + f);
process.exit(process.exitCode || (failures.length ? 1 : 0));
