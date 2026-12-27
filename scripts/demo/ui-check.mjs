// Checks the toolbar and the text menus in the demo vault, as on desktop and as on iPad (Obsidian's
// tablet emulation), at several pane widths. Run before every release that touches the UI:
//   node scripts/demo/ui-check.mjs        (Obsidian running with --remote-debugging-port=9222)
// Opens the demo vault if needed, leaves it as it was, exits 1 on any failure.
// Emulation is not a real iPad: confirm bigger UI changes on the device too.
import { install, sleep } from './stage.mjs';
import { connectDemo, openDemoVault } from './vault.mjs';

const WIDTHS = [1100, 1460, 1700];
const TOOLS = ['pen', 'text', 'highlighter', 'lasso', 'eraser', 'tape', 'shape', 'pen'];
const failures = [];
const fail = (mode, what) => failures.push(`[${mode}] ${what}`);

let s = await connectDemo().catch(() => null);
s ??= await openDemoVault();
const ev = (x) => s.evaluate(x);
const esc = async () => {
	for (const type of ['rawKeyDown', 'keyUp']) await s.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
	await sleep(250);
};

// Visible part of an element: clipped by every ancestor that does not let content overflow
const HELPERS = `
	// Measure final states, not the middle of a fade
	if (!document.getElementById('bn-ui-check-no-motion')) {
		const st = document.createElement('style');
		st.id = 'bn-ui-check-no-motion';
		st.textContent = '*, *::before, *::after { transition: none !important; animation: none !important; }';
		document.head.appendChild(st);
	}
	window.__uiVisible = (el) => {
		let r = el.getBoundingClientRect(); r = { l: r.left, t: r.top, r: r.right, b: r.bottom };
		for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
			const cs = getComputedStyle(a);
			if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue;
			const c = a.getBoundingClientRect();
			r = { l: Math.max(r.l, c.left), t: Math.max(r.t, c.top), r: Math.min(r.r, c.right), b: Math.min(r.b, c.bottom) };
		}
		return r.r - r.l > 1 && r.b - r.t > 1 ? r : null;
	};
	// Selected options (is-active / aria-pressed / aria-checked / aria-selected) must stand out from
	// their unselected siblings: a background that differs from what is behind it, a border, an outline,
	// a shadow, or clearly different text
	window.__uiSelectionProblems = (root) => {
		const rgb = (c) => { const m = c.match(/[0-9.]+/g); return m ? m.map(Number) : [0, 0, 0, 0]; };
		const alpha = (c) => { const v = rgb(c); return v.length > 3 ? v[3] : 1; };
		const dist = (a, b) => { const x = rgb(a), y = rgb(b); return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]); };
		const behind = (el) => { for (let a = el.parentElement; a; a = a.parentElement) { const c = getComputedStyle(a).backgroundColor; if (alpha(c) > 0.5) return c; } return 'rgb(255,255,255)'; };
		const sel = '.is-active, [aria-pressed="true"], [aria-checked="true"], [aria-selected="true"]';
		const problems = [];
		for (const a of root.querySelectorAll(sel)) {
			if (!a.getClientRects().length || a.closest('.is-placeholder')) continue;
			const sib = [...(a.parentElement?.children ?? [])].find((x) => x !== a && x.tagName === a.tagName && !x.matches(sel) && x.getClientRects().length && [...a.classList].some((c) => c !== 'is-active' && x.classList.contains(c)));
			if (!sib) continue;
			const A = getComputedStyle(a), S = getComputedStyle(sib);
			if (a instanceof SVGElement) {
				// Drawn menus: a colour segment is marked by a dot, a tool segment by its fill or outline
				const ok = a.classList.contains('is-color')
					? !!root.querySelector('.betternotebook-radial-color-mark')
					: dist(A.fill, S.fill) > 12 || dist(A.stroke, S.stroke) > 30 || A.strokeWidth !== S.strokeWidth || dist(A.color, S.color) > 90;
				if (!ok) problems.push(window.__uiName(a));
				continue;
			}
			const bgShows = alpha(A.backgroundColor) > 0.05 && dist(A.backgroundColor, behind(a)) > 12 && (dist(A.backgroundColor, S.backgroundColor) > 12 || alpha(S.backgroundColor) < 0.05);
			const border = parseFloat(A.borderTopWidth) > 0 && A.borderTopStyle !== 'none' && dist(A.borderTopColor, S.borderTopColor) > 30 && alpha(A.borderTopColor) > 0.3;
			const outline = A.outlineStyle !== 'none' && parseFloat(A.outlineWidth) > 0 && A.outlineStyle !== S.outlineStyle;
			const shadow = A.boxShadow !== 'none' && A.boxShadow !== S.boxShadow;
			// Text alone only counts when it is clearly coloured (a darker grey is not noticed)
			const chroma = (c) => { const v = rgb(c); return Math.max(v[0], v[1], v[2]) - Math.min(v[0], v[1], v[2]); };
			const text = dist(A.color, S.color) > 90 && chroma(A.color) > 60;
			if (!(bgShows || border || outline || shadow || text)) problems.push(window.__uiName(a));
		}
		// Unselected buttons stay flat (no theme shadow on them)
		for (const b of root.querySelectorAll('button')) {
			if (!b.getClientRects().length || b.matches(sel) || b.closest('.modal-container')) continue;
			if (/betternotebook-(color-btn|text-swatch|text-preset)/.test(b.className)) continue;
			if (getComputedStyle(b).boxShadow !== 'none') problems.push('raised (shadow on unselected button): ' + window.__uiName(b));
		}
		return problems;
	};
	window.__uiName = (b) => String(b.getAttribute('aria-label') || b.getAttribute('title') || b.getAttribute('class') || b.tagName).slice(0, 50);
	window.__uiToolbar = () => {
		const tb = document.querySelector('.betternotebook-view-root .betternotebook-toolbar');
		const btns = [...tb.querySelectorAll('button')].filter((b) => b.getClientRects().length && !b.closest('.is-placeholder'));
		const vis = btns.map((b) => [b, window.__uiVisible(b)]).filter(([, r]) => r);
		const overlaps = [];
		for (let i = 0; i < vis.length; i++) for (let j = i + 1; j < vis.length; j++) {
			const [a, ra] = vis[i], [b, rb] = vis[j];
			// a tool and its own dropdown caret share one control
			if (a.closest('.betternotebook-tool-dropdown-wrapper') && a.closest('.betternotebook-tool-dropdown-wrapper') === b.closest('.betternotebook-tool-dropdown-wrapper')) continue;
			if (a.contains(b) || b.contains(a)) continue;
			if (ra.l < rb.r - 1 && rb.l < ra.r - 1 && ra.t < rb.b - 1 && rb.t < ra.b - 1) overlaps.push(window.__uiName(a) + ' × ' + window.__uiName(b));
		}
		const noIcon = vis.filter(([b]) => b.querySelector('svg') && b.querySelector('svg').getBoundingClientRect().width < 8).map(([b]) => window.__uiName(b));
		// Colours scrolled out of the palette do not count: tools may have more or fewer of them
		const places = btns.filter((b) => !b.closest('.stroke-widths') && (!b.matches('.betternotebook-color-btn') || window.__uiVisible(b))).map((b) => { const r = b.getBoundingClientRect(); return Math.round(r.left) + ',' + Math.round(r.top); }).join(' ');
		return { overlaps, noIcon, places };
	};
	true`;

async function checkToolbar(mode) {
	for (const w of WIDTHS) {
		await ev(`document.querySelector('.betternotebook-view-root').style.width='${w}px'; true`);
		await sleep(250);
		let places = null;
		for (const tool of TOOLS) {
			await ev(`__demo.view().selectTool('${tool}'); true`);
			await sleep(150);
			for (const ci of tool === 'tape' ? [2, 0] : [0, 2]) { // the tape keeps its first colour
				await ev(`document.querySelectorAll('.betternotebook-color-btn')[${ci}]?.click(); true`);
				await sleep(100);
				const r = await ev(`window.__uiToolbar()`);
				if (w === WIDTHS[0] && ci === 0) for (const p of await ev(`window.__uiSelectionProblems(document.querySelector('.betternotebook-toolbar'))`)) fail(mode, `toolbar (${tool}): selected item not visible: ${p}`);
				for (const o of r.overlaps) fail(mode, `${w}px ${tool}: toolbar buttons overlap: ${o}`);
				for (const n of r.noIcon) fail(mode, `${w}px ${tool}: icon squeezed away: ${n}`);
				places ??= r.places;
				if (r.places !== places) fail(mode, `${w}px: toolbar buttons moved when switching to ${tool}`);
			}
		}
		// Saving must not move anything either (the status label changes its text)
		for (const status of ['saving', 'dirty', 'saved']) {
			await ev(`__demo.view().updateSaveStatus('${status}'); true`);
			await sleep(100);
			const r = await ev(`window.__uiToolbar()`);
			if (r.places !== places) fail(mode, `${w}px: toolbar buttons moved when the save status became ${status}`);
		}
	}
	await ev(`document.querySelector('.betternotebook-view-root').style.width=''; document.querySelectorAll('.betternotebook-color-btn')[0]?.click(); __demo.view().selectTool('pen'); true`);
}

async function checkToolPopovers(mode) {
	for (const tool of ['pen', 'highlighter', 'eraser', 'shape', 'text']) {
		await ev(`__demo.view().selectTool('${tool}'); true`);
		await sleep(150);
		await ev(`document.querySelector('.betternotebook-tool-dropdown-wrapper.is-active .betternotebook-tool-caret-btn')?.click(); true`);
		await sleep(350);
		const r = await ev(`(()=>{ const p=document.querySelector('.betternotebook-tool-popover'); return p ? window.__uiSelectionProblems(p) : null })()`);
		if (r === null) fail(mode, `${tool} menu did not open`);
		else for (const p of r) fail(mode, `${tool} menu: selected option not visible: ${p}`);
		await esc();
		await ev(`document.body.click(); true`);
	}
	await ev(`__demo.view().selectTool('pen'); true`);
	// Sidebar: the current page
	for (const p of await ev(`(()=>{ const sb=document.querySelector('.betternotebook-sidebar'); return sb && sb.getClientRects().length ? window.__uiSelectionProblems(sb) : [] })()`)) fail(mode, `sidebar: selected item not visible: ${p}`);
}

async function checkTextMenus(mode) {
	// Text tool popover
	await ev(`__demo.view().selectTool('text'); true`);
	await sleep(200);
	await ev(`document.querySelector('.betternotebook-tool-dropdown-wrapper.is-active .betternotebook-tool-caret-btn')?.click(); true`);
	await sleep(400);
	const pop = await ev(`(()=>{ const p=document.querySelector('.betternotebook-tool-popover.is-text-popover'); if(!p) return null;
		return [...p.querySelectorAll('select')].map(e=>({h:e.getBoundingClientRect().height, r:parseFloat(getComputedStyle(e).borderTopLeftRadius)})) })()`);
	for (const p of await ev(`(()=>{ const p=document.querySelector('.betternotebook-tool-popover.is-text-popover'); return p ? window.__uiSelectionProblems(p) : [] })()`)) fail(mode, `Text tool menu: selected option not visible: ${p}`);
	if (!pop) fail(mode, 'Text tool popover did not open');
	else for (const f of pop) if (f.h > 34 || f.r > 8) fail(mode, `Text tool popover field ${f.h}px tall, radius ${f.r}px`);
	await esc();
	await ev(`document.body.click(); true`);

	// Format bar of the first text box
	await ev(`__demo.view().selectTool('text'); true`);
	const t = await ev(`(()=>{const t=__demo.pc().page.texts[0]; return t && {x:t.x+20,y:t.y+10}})()`);
	if (!t) { fail(mode, 'demo page has no text box'); return; }
	await ev(`__demo.pen('pointerdown',${JSON.stringify(t)},{pointerType:'mouse'}); __demo.pen('pointerup',${JSON.stringify(t)},{pointerType:'mouse',buttons:0}); true`);
	await sleep(600);
	const bar = await ev(`(()=>{ const bar=document.querySelector('.betternotebook-text-bar'); if(!bar) return null; const b=bar.getBoundingClientRect();
		const out=[...bar.children].filter(c=>c.getClientRects().length).filter(c=>{const r=c.getBoundingClientRect(); return r.left<b.left-1||r.right>b.right+1}).map(c=>c.className.slice(0,40));
		const size=bar.querySelector('.betternotebook-text-size')?.getBoundingClientRect().width;
		const btnH=Math.max(...[...bar.querySelectorAll('.betternotebook-text-bar-btn')].map(e=>e.getBoundingClientRect().height));
		const seps=[...bar.querySelectorAll('.betternotebook-shape-bar-sep')].filter(e=>e.getBoundingClientRect().width<1).length;
		return {out,size,btnH,seps} })()`);
	if (!bar) { fail(mode, 'format bar did not open'); return; }
	for (const o of bar.out) fail(mode, `format bar item outside the bar: ${o}`);
	if (bar.size > 60) fail(mode, `font size field ${Math.round(bar.size)}px wide`);
	if (bar.btnH > 34) fail(mode, `format bar buttons ${bar.btnH}px tall`);
	if (bar.seps) fail(mode, `${bar.seps} format bar separators squeezed away`);

	// Size list
	await ev(`document.querySelector('.betternotebook-size-combo-toggle')?.click(); true`);
	await sleep(300);
	const list = await ev(`document.querySelector('.betternotebook-size-list')?.getBoundingClientRect().width ?? null`);
	for (const p of await ev(`(()=>{ const l=document.querySelector('.betternotebook-size-list'); return l ? window.__uiSelectionProblems(l) : [] })()`)) fail(mode, `size list: selected size not visible: ${p}`);
	if (list === null) fail(mode, 'size list did not open');
	else if (list > 100) fail(mode, `size list ${Math.round(list)}px wide`);
	await esc();

	// Design panel
	await ev(`[...document.querySelectorAll('.betternotebook-text-bar button')].find(e=>(e.getAttribute('aria-label')||'').startsWith('Design'))?.click(); true`);
	await sleep(400);
	const panel = await ev(`(()=>{ const p=document.querySelector('.betternotebook-text-panel'); if(!p) return null;
		return [...p.querySelectorAll('select')].map(e=>({h:e.getBoundingClientRect().height, r:parseFloat(getComputedStyle(e).borderTopLeftRadius)})) })()`);
	for (const p of await ev(`(()=>{ const p=document.querySelector('.betternotebook-text-panel'); return p ? window.__uiSelectionProblems(p) : [] })()`)) fail(mode, `Design panel: selected option not visible: ${p}`);
	if (!panel) fail(mode, 'Design panel did not open');
	else for (const f of panel) if (f.h > 34 || f.r > 8) fail(mode, `Design panel field ${f.h}px tall, radius ${f.r}px`);
	await esc();
	await esc();
	await ev(`__demo.view().selectTool('pen'); true`);
}

/** In a narrow pane (split view) every button of a bar must stay in view. */
async function checkBarInNarrowPane(mode, sel, what) {
	const cut = await ev(`(async()=>{
		const v=__demo.view(), c=v.scrollContainerEl, old=c.style.cssText;
		c.style.width='330px'; c.style.flex='none';
		__demo.pc().refreshFloatingBars(); await new Promise(r=>setTimeout(r,150)); __demo.pc().refreshFloatingBars();
		const p=c.getBoundingClientRect();
		const out=[...document.querySelectorAll('${sel} button')].filter(b=>{ const r=b.getBoundingClientRect(); return r.left<p.left-1 || r.right>p.right+1 }).map(b=>b.title);
		c.style.cssText=old; __demo.pc().refreshFloatingBars(); return out })()`);
	if (cut.length) fail(mode, `${what} in a narrow pane: cut off ${cut.join(', ')}`);
}

async function checkLassoBar(mode) {
	// Select everything on the page with a lasso loop, then measure the action bar
	await ev(`__demo.view().selectTool('lasso'); true`);
	await sleep(200);
	const loop = [[20, 20], [740, 20], [740, 700], [20, 700], [20, 25]];
	await ev(`__demo.pen('pointerdown',{x:20,y:20},{pointerType:'mouse'}); true`);
	for (let i = 1; i < loop.length; i++) {
		const [x0, y0] = loop[i - 1], [x1, y1] = loop[i];
		for (let k = 1; k <= 8; k++) await ev(`__demo.pen('pointermove',{x:${x0 + ((x1 - x0) * k) / 8},y:${y0 + ((y1 - y0) * k) / 8}},{pointerType:'mouse',buttons:1}); true`);
	}
	await ev(`__demo.pen('pointerup',{x:20,y:25},{pointerType:'mouse',buttons:0}); true`);
	await sleep(500);
	const bar = await ev(`(()=>{ const b=document.querySelector('.betternotebook-lasso-floating-bar'); if(!b) return null;
		return [...b.querySelectorAll('button')].map(e=>{const cs=getComputedStyle(e); return {h:e.getBoundingClientRect().height, p:parseFloat(cs.paddingLeft)}}) })()`);
	if (!bar) fail(mode, 'lasso action bar did not open');
	else for (const b of bar) if (b.h > 34 || b.p > 10) fail(mode, `lasso action button ${Math.round(b.h)}px tall, ${b.p}px side padding`);
	if (bar) await checkBarInNarrowPane(mode, '.betternotebook-lasso-floating-bar', 'lasso bar');
	await esc();
	await ev(`__demo.view().selectTool('pen'); true`);
}

async function checkClipFrame(mode) {
	// The frame of an excerpt: label, handles and action bar, and the switch in the lasso menu
	await ev(`(()=>{ navigator.clipboard.writeText = async () => {}; __demo.view().selectTool('lasso'); __demo.pc().clipLayer.createFrom({minX:120,minY:260,maxX:420,maxY:380}); return true })()`);
	await sleep(300);
	const r = await ev(`(()=>{
		const box = (e) => { const b=e.getBoundingClientRect(); return { l:b.left, t:b.top, r:b.right, b:b.bottom, h:b.height, w:b.width } };
		const bar = document.querySelector('.betternotebook-clip-bar'), label = document.querySelector('.betternotebook-clip-label');
		if (!bar || !label) return null;
		return { bar: box(bar), label: box(label), frame: box(document.querySelector('.betternotebook-clip-frame')), handles: document.querySelectorAll('.betternotebook-clip-overlay .betternotebook-lasso-handle').length,
			buttons: [...bar.querySelectorAll('button')].map((e) => ({ h: box(e).h, p: parseFloat(getComputedStyle(e).paddingLeft), icon: box(e.querySelector('svg')).w, cut: e.scrollWidth > e.clientWidth + 1 })) };
	})()`);
	if (!r) fail(mode, 'excerpt frame has no label or action bar');
	else {
		if (r.handles !== 4) fail(mode, `excerpt frame has ${r.handles} handles`);
		if (r.label.h < 14 || r.label.h > 26) fail(mode, `excerpt label is ${Math.round(r.label.h)}px tall`);
		if (Math.abs(r.label.l - r.frame.l) > 2 || Math.abs(r.label.b - r.frame.t) > 2) fail(mode, 'excerpt label does not sit on the top left corner');
		if (r.bar.b > r.label.t + 1 && r.bar.t < r.label.b) fail(mode, 'excerpt action bar covers the label');
		if (r.buttons.length !== 3) fail(mode, `excerpt action bar has ${r.buttons.length} buttons`);
		for (const b of r.buttons) if (b.h > 34 || b.p > 10 || b.icon < 8 || b.cut) fail(mode, `excerpt action button ${Math.round(b.h)}px tall, ${b.p}px padding, icon ${Math.round(b.icon)}px${b.cut ? ', text cut off' : ''}`);
	}
	await checkBarInNarrowPane(mode, '.betternotebook-clip-bar', 'excerpt bar');
	await ev(`document.querySelector('.betternotebook-tool-dropdown-wrapper.is-active .betternotebook-tool-caret-btn')?.click(); true`);
	await sleep(300);
	const sw = await ev(`(()=>{ const row=document.querySelector('.is-clip-switch'); if(!row) return null; const p=row.closest('.betternotebook-lasso-popover').getBoundingClientRect(), t=row.querySelector('.betternotebook-lasso-filter-label'), k=row.querySelector('.betternotebook-switch').getBoundingClientRect(); return { inside: k.right<=p.right && k.left>t.getBoundingClientRect().right-1 && p.bottom<=innerHeight, w:k.width } })()`);
	if (!sw) fail(mode, 'lasso menu has no switch for excerpt frames');
	else if (!sw.inside || sw.w < 20) fail(mode, 'the switch for excerpt frames does not fit the lasso menu');
	await esc();
	await ev(`(()=>{ delete navigator.clipboard.writeText; const v=__demo.view(); v.historyStep(false); const p=__demo.pc().page; if (!p.clips?.length) delete p.clips; v.selectTool('pen'); return true })()`);
	if (await ev(`!!__demo.pc().page.clips`)) fail(mode, 'undo left the excerpt frame on the page');
}

async function checkTape(mode) {
	// Study tape: button above the page and the bar of a strip
	await ev(`(()=>{ const p=__demo.pc().page; __demo.view().scrollContainerEl.scrollTop=0; __demo.pc().tapeLayer.host.edit(()=>[{ id:'ui-tape', points:[{x:140,y:200,pressure:.5,time:0},{x:420,y:200,pressure:.5,time:0}], width:36, color:'#FDE9A9', strokes:[] }]); __demo.pc().tapeLayer.openBar('ui-tape'); return true })()`);
	await sleep(300);
	const r = await ev(`(()=>{
		const box = (e) => { const b=e.getBoundingClientRect(); return { l:b.left, t:b.top, r:b.right, b:b.bottom, h:b.height, w:b.width } };
		const all=document.querySelector('.betternotebook-tape-all'), bar=document.querySelector('.betternotebook-tape-bar'), page=__demo.pc().pageEl;
		if (!all || !bar) return null;
		return { all:box(all), font:parseFloat(getComputedStyle(all).fontSize), page:box(page), label:box(page.querySelector('.betternotebook-page-label')), tool:box(document.querySelector('.betternotebook-toolbar')),
			buttons:[...bar.querySelectorAll('button')].map((e)=>({ h:box(e).h, p:parseFloat(getComputedStyle(e).paddingLeft), icon:box(e.querySelector('svg')).w, cut:e.scrollWidth>e.clientWidth+1 })) };
	})()`);
	if (!r) fail(mode, 'study tape: no button above the page or no bar');
	else {
		if (r.all.b > r.page.t || r.all.r > r.page.r + 1 || r.all.l < r.label.r) fail(mode, 'study tape: the button above the page lies over the page or its name');
		if (r.all.t < r.tool.b - 1) fail(mode, 'study tape: the toolbar covers the button above the page');
		if (r.font > 14 || r.all.h > 32) fail(mode, `study tape: button above the page ${Math.round(r.all.h)}px tall, text ${r.font}px`);
		if (r.buttons.length !== 3) fail(mode, `study tape: the bar has ${r.buttons.length} buttons`);
		for (const b of r.buttons) if (b.h > 34 || b.p > 10 || b.icon < 8 || b.cut) fail(mode, `study tape: bar button ${Math.round(b.h)}px tall, ${b.p}px padding, icon ${Math.round(b.icon)}px${b.cut ? ', text cut off' : ''}`);
	}
	await checkBarInNarrowPane(mode, '.betternotebook-tape-bar', 'study tape bar');
	await ev(`(()=>{ const v=__demo.view(); v.historyStep(false); const p=__demo.pc().page; if (!p.tapes?.length) delete p.tapes; return true })()`);
	if (await ev(`!!__demo.pc().page.tapes || !!document.querySelector('.betternotebook-tape-bar, .betternotebook-tape-strip')`)) fail(mode, 'undo left the strip or its bar on the page');
}

async function checkLongPress(mode) {
	// A finger held still opens the radial menu, every time: the finger is lifted over the menu,
	// and a touch end the page never heard once blocked every later long press
	await ev(`__demo.view().selectTool('pen'); true`);
	const at = await ev(`(()=>{ const c=__demo.pc().canvas.getBoundingClientRect(); return {x: c.right - 80, y: Math.min(c.bottom, innerHeight) - 100} })()`);
	for (let i = 1; i <= 3; i++) {
		await s.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at.x, y: at.y, id: 1, radiusX: 10, radiusY: 10 }] });
		await sleep(800);
		const open = await ev(`!!document.querySelector('.betternotebook-radial')`);
		await s.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
		await sleep(300);
		if (!open) fail(mode, `long press ${i} of 3 did not open the radial menu`);
		await esc();
		await sleep(200);
	}
}

async function checkRightClick(mode) {
	// A right click on an empty spot of the page opens the radial menu (default setting)
	await ev(`__demo.view().selectTool('pen'); true`);
	const at = await ev(`(()=>{ const c=__demo.pc().canvas.getBoundingClientRect(); return {x: c.right - 60, y: Math.min(c.bottom, innerHeight) - 80} })()`);
	for (const type of ['mousePressed', 'mouseReleased']) await s.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'right', buttons: type === 'mousePressed' ? 2 : 0, clickCount: 1 });
	await sleep(400);
	const open = await ev(`(()=>{ const r=document.querySelector('.betternotebook-radial'); if(!r) return null; const b=r.getBoundingClientRect(); return b.left>=0 && b.top>=0 && b.right<=innerWidth && b.bottom<=innerHeight })()`);
	for (const p of await ev(`(()=>{ const r=document.querySelector('.betternotebook-radial'); return r ? window.__uiSelectionProblems(r) : [] })()`)) fail(mode, `radial menu: selected tool not visible: ${p}`);
	if (open === null) fail(mode, 'a right click on the page did not open the radial menu');
	else if (!open) fail(mode, 'radial menu opened partly off screen');
	const ctx = await ev(`!!document.querySelector('.menu')`);
	if (ctx) fail(mode, 'a context menu opened together with the radial menu');
	await esc();
	await ev(`document.body.click(); true`);
}

const PAGE_COUNTS = `(()=>{ const p=__demo.pc().page; return [p.strokes.length, p.texts?.length ?? 0, p.shapes?.length ?? 0, p.images?.length ?? 0].join('/') })()`;
const before = {};
// A copy without study tape: strips somebody left on the demo page would cover what is checked here
const COPY = 'Notebooks/UI check (temporary).bnp';
const removeCopy = () => ev(`(async()=>{ const f=app.vault.getAbstractFileByPath('${COPY}'); if (!f) return true;
	app.workspace.getLeavesOfType('drawing-view').filter(l=>l.view.file===f).forEach(l=>l.detach()); await new Promise(r=>setTimeout(r,300)); await app.vault.delete(f); return true })()`);
try {
	await removeCopy();
	await ev(`(async()=>{ const f=app.vault.getFiles().find(f=>/Geometry\\.bnp$/.test(f.path)); const d=JSON.parse(await app.vault.read(f)); d.pages.forEach(p=>delete p.tapes); await app.vault.create('${COPY}', JSON.stringify(d)); return true })()`);
	for (const mode of ['desktop', 'tablet']) {
		await ev(`app.emulateMobile(${mode === 'tablet'}); true`);
		await sleep(2500);
		if (mode === 'tablet') await ev(`document.body.classList.add('is-tablet'); document.body.classList.remove('is-phone'); true`);
		await ev(`(async()=>{ const f=app.vault.getAbstractFileByPath('${COPY}'); const leaf=app.workspace.getLeaf(false); await leaf.openFile(f);
			// A recording can leave a split view behind, too narrow for these checks: keep one pane
			const rest=[]; app.workspace.iterateAllLeaves(l=>{ if (l!==leaf && l.getRoot()===app.workspace.rootSplit) rest.push(l) }); rest.forEach(l=>l.detach());
			return app.workspace.rootSplit.children.length })()`);
		await sleep(1500);
		await install(s);
		await ev(HELPERS);
		before[mode] = await ev(PAGE_COUNTS);
		await checkToolbar(mode);
		await checkToolPopovers(mode);
		await checkTextMenus(mode);
		await checkLassoBar(mode);
		await checkClipFrame(mode);
		await checkTape(mode);
		await checkRightClick(mode);
		await checkLongPress(mode);
		// The check only looks: it must not leave strokes, text boxes or shapes behind on the demo page
		const after = await ev(PAGE_COUNTS);
		if (before[mode] && after !== before[mode]) fail(mode, `the check changed the demo page (${before[mode]} -> ${after})`);
	}
} finally {
	await ev(`document.getElementById('bn-ui-check-no-motion')?.remove(); app.emulateMobile(false); true`).catch(() => undefined);
	await sleep(1500);
	await removeCopy().catch(() => undefined);
}

if (failures.length) {
	console.log(`UI check: ${failures.length} problem(s)`);
	for (const f of failures) console.log('  ✗ ' + f);
	process.exit(1);
}
console.log(`UI check passed: selected options visible everywhere, toolbar at ${WIDTHS.join('/')}px with ${TOOLS.length - 1} tools and every save status, text menus, lasso bar, right click, long press 3x, desktop and tablet`);
process.exit(0);
