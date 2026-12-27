// Checks drafted from the code, then run and verified in the demo window.
// Called by function-check.mjs with its helpers; see that file for how to run them.

export default async function run(ctx) {
	const { ev, sleep, esc, key, chord, command, step, selectToolByButton, openToolMenu, install, HELPERS, PATH, NAME } = ctx;
	let { s } = ctx;
	// Draft steps for scripts/demo/function-check.mjs: images, radial menu, stylus-only, pen diagnostics, settings.
	// Paste the helper block ("ii*" functions) once above the steps, everything inside `async function run() { ... }`
	// (the helpers use ev, s, sleep, command, esc, key, selectToolByButton from function-check.mjs).
	//
	// SUSPECT bugs found while reading the code (the checks are written to fail on them, not weakened):
	//  1. src/ui/image-crop-modal.ts: title "Bild zuschneiden", description "Passe den Zuschnittrahmen ..." and the
	//     notices "Bild erfolgreich zugeschnitten" / "Fehler beim Zuschneiden" are hard coded German, not t(...).
	//     The crop step reports it (UI language is English).
	//  2. src/engine/page-canvas.ts attachImageInteractions: the resize clamps the height with Math.max(30, ...) while the
	//     width has a minimum of 50. A wide image (400x200 -> 50x25) therefore gets 50x30 and loses its aspect ratio.
	//     The resize step shrinks the image to the minimum and checks the aspect.
	//  3. src/settings.ts: "Stylus-only mode" and "Zoom-adaptive stroke width" only write plugin.settings. An open notebook
	//     reads them once (view constructor / PageCanvas creation), so the setting changes nothing until reopening.
	//     Stylus-only changes only via the command; zoom-adaptive never for existing pages. The settings step checks the effect.
	//  4. src/ui/pen-diagnostics.ts: the overlay title "Pen diagnostics" and "Press the pen buttons on the page..." are
	//     hard coded English (not i18n). The diagnostics step only checks the English text; mentioned as minor.
	//  5. Render quality has no cheap observable effect on a normal A4 page (the pixel budget only binds at high zoom):
	//     the settings step only checks the stored value and the value the page canvas reads (pc.ink()).
	//
	// Assumptions / unsure selectors:
	//  - The demo vault has no image, so the steps create (and delete) Notebooks/fc-image-test.png (400x200, red|blue).
	//  - Image overlay handles/buttons (.betternotebook-image-resize-handle, -crop-btn, -lock-btn, -delete-btn) are only
	//    displayed while the mouse hovers the image: the steps move the real mouse over it first.
	//  - Crop modal handle: .betternotebook-crop-handle.se, apply: .betternotebook-crop-footer .mod-cta.
	//  - Settings rows are found by their English name (.setting-item-name).
	//  - Reads private fields (pc.imageElements, pc.ink(), pc.zoomAdaptive, view.activePageId, view.stylusOnlyMode): fine to read.
	//  - A page canvas is assumed to be at index = page position (pageCanvases is a Map in insertion order).

	// ======================================================================= helpers (paste once above the steps)

	const IMG_PATH = 'Notebooks/fc-image-test.png';

	/** Client rect centre of an element expression evaluated in the page, null when missing/hidden. */
	const iiRect = (js) => ev(`(()=>{ const e = ${js}; if (!e) return null; const r = e.getBoundingClientRect(); if (!r.width && !r.height) return null; return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, l: r.left, t: r.top, r: r.right, b: r.bottom } })()`);
	const iiHover = async (x, y) => { await s.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 }); await sleep(120); };
	const iiClick = async (x, y) => {
		await iiHover(x, y);
		await s.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
		await s.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
		await sleep(250);
	};
	/** Real mouse drag in small steps (the image drag waits for a long press to be ruled out). */
	const iiDrag = async (a, b, steps = 14) => {
		await iiHover(a.x, a.y);
		await s.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: a.x, y: a.y, button: 'left', buttons: 1, clickCount: 1 });
		await sleep(30);
		for (let k = 1; k <= steps; k++) {
			await s.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x + ((b.x - a.x) * k) / steps, y: a.y + ((b.y - a.y) * k) / steps, button: 'left', buttons: 1 });
			await sleep(25);
		}
		await s.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: b.x, y: b.y, button: 'left', buttons: 0, clickCount: 1 });
		await sleep(300);
	};
	/** A finger dragging across the screen (CDP touch events). */
	const iiTouch = async (a, b, steps = 12) => {
		await s.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: a.x, y: a.y, id: 1, radiusX: 8, radiusY: 8 }] });
		for (let k = 1; k <= steps; k++) {
			await s.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: a.x + ((b.x - a.x) * k) / steps, y: a.y + ((b.y - a.y) * k) / steps, id: 1, radiusX: 8, radiusY: 8 }] });
			await sleep(30);
		}
		await s.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
		await sleep(400);
	};
	/** Polls an in-page expression until it is truthy (returns the last value). */
	const iiWait = async (js, ms = 3000) => {
		const end = Date.now() + ms;
		let v;
		while (Date.now() < end) { v = await ev(js); if (v) return v; await sleep(100); }
		return v;
	};
	const iiFocus = async () => { await ev(`app.workspace.setActiveLeaf(__fc.v().leaf, { focus: true }); true`); await sleep(100); };
	const iiSetting = (key, val) => ev(`(async()=>{ const p=app.plugins.plugins.betternotebooks; p.settings[${JSON.stringify(key)}]=${JSON.stringify(val)}; await p.saveSettings(); return true })()`);
	const iiGetSetting = (key) => ev(`app.plugins.plugins.betternotebooks.settings[${JSON.stringify(key)}]`);
	/** Adds a page with the real "Add new page" button, scrolls it into view; returns { idx, id }. */
	async function iiAddPage() {
		const before = await ev(`__fc.pages()`);
		if (!(await ev(`__fc.click('Add new page')`))) throw new Error('no "Add new page" button');
		await sleep(700);
		const n = await ev(`__fc.pages()`);
		if (n !== before + 1) throw new Error(`add page: ${before} -> ${n}`);
		const id = await ev(`__fc.v().engine.getPages().at(-1).id`);
		await ev(`__demo.pc(${n - 1}).pageEl.scrollIntoView({ block: 'center' }); true`);
		await sleep(500);
		return { idx: n - 1, id };
	}
	async function iiDropPage(id) {
		await ev(`(()=>{ const v=__fc.v(); if (v.engine.getPages().some(p=>p.id===${JSON.stringify(id)}) && v.engine.getPages().length>1) v.deletePage(${JSON.stringify(id)}); return true })()`);
		await sleep(400);
	}
	/** Creates the test PNG in the vault when missing. Returns true when this call created it. */
	async function iiEnsurePng() {
		if (await ev(`!!app.vault.getAbstractFileByPath(${JSON.stringify(IMG_PATH)})`)) return false;
		await ev(`(async()=>{
			const c=document.createElement('canvas'); c.width=400; c.height=200; const x=c.getContext('2d');
			x.fillStyle='#ff0000'; x.fillRect(0,0,200,200); x.fillStyle='#0000ff'; x.fillRect(200,0,200,200);
			const blob = await new Promise((r)=>c.toBlob(r,'image/png'));
			await app.vault.createBinary(${JSON.stringify(IMG_PATH)}, await blob.arrayBuffer());
			return true })()`);
		await sleep(500);
		return true;
	}
	/** [r,g,b,a] of the page canvas at a fraction of the image (to see that it is really drawn). */
	const iiPixel = (idx, id, fx = 0.25, fy = 0.5) => ev(`(()=>{ const pc=__demo.pc(${idx}); const im=pc.page.images.find(i=>i.id===${JSON.stringify(id)}); if(!im||!pc.canvas.width) return null; const k=pc.canvas.width/pc.cssWidth; return [...pc.canvas.getContext('2d').getImageData(Math.round((im.x+im.width*${fx})*k), Math.round((im.y+im.height*${fy})*k), 1, 1).data] })()`);
	/** Inserts the test image the way the paste handler does, for steps that test something else (setup only). */
	async function iiPasteInsert(idx) {
		const before = await ev(`__fc.count(${idx}).images`);
		await ev(`(async()=>{
			const c=document.createElement('canvas'); c.width=400; c.height=200; const x=c.getContext('2d');
			x.fillStyle='#ff0000'; x.fillRect(0,0,200,200); x.fillStyle='#0000ff'; x.fillRect(200,0,200,200);
			const blob = await new Promise((r)=>c.toBlob(r,'image/png'));
			const dt = new DataTransfer(); dt.items.add(new File([blob], 'fc.png', { type: 'image/png' }));
			__fc.v().containerEl.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
			return true })()`);
		await iiWait(`__fc.count(${idx}).images === ${before + 1}`);
		return ev(`__fc.page(${idx}).images.at(-1).id`);
	}

	// ======================================================================= steps

	await step('insert an image from the vault', async () => {
		const wasFiles = await iiGetSetting('storeImagesAsFiles');
		const created = await iiEnsurePng();
		let page;
		try {
			await iiSetting('storeImagesAsFiles', true);
			page = await iiAddPage();
			const n0 = await ev(`__fc.count(${page.idx}).images`);
			// toolbar: image source menu -> "Choose image from vault…"
			const caret = await iiRect(`__fc.btn('Choose image source')`);
			if (!caret) return 'no image source button in the toolbar';
			await iiClick(caret.x, caret.y);
			const item = await iiRect(`[...document.querySelectorAll('.menu .menu-item')].find(i=>/Choose image from vault/.test(i.textContent))`);
			if (!item) return `the image menu has no "Choose image from vault…" entry (at the button: ${await ev(`(()=>{ const e=document.elementFromPoint(${caret.x},${caret.y}); return e ? (e.closest('.notice, .modal-container, .menu, button') ?? e).outerHTML.slice(0,200) : 'nothing' })()`)}, button now at ${JSON.stringify(await iiRect(`__fc.btn('Choose image source')`))}, before ${JSON.stringify(caret)})`;
			await iiClick(item.x, item.y);
			await sleep(400);
			if (!(await ev(`!!document.querySelector('.modal-container .prompt-input')`))) return 'the vault image dialog did not open';
			await s.send('Input.insertText', { text: 'fc-image-test' });
			await sleep(400);
			const sugg = await iiRect(`[...document.querySelectorAll('.prompt .suggestion-item')].find(i=>/fc-image-test\\.png/.test(i.textContent))`);
			if (!sugg) return 'the dialog does not list the vault image after typing its name';
			await iiClick(sugg.x, sugg.y);
			const grew = await iiWait(`__fc.count(${page.idx}).images === ${n0 + 1}`, 4000);
			if (!grew) return `images on the page: ${n0} -> ${await ev(`__fc.count(${page.idx}).images`)} after choosing the vault image`;
			if (await ev(`!!document.querySelector('.modal-container .prompt-input')`)) return 'the dialog stayed open after choosing an image';
			const im = await ev(`(()=>{ const i=__fc.page(${page.idx}).images.at(-1); return { id: i.id, vaultPath: i.vaultPath ?? null, w: i.width, h: i.height, src: (i.src||'').slice(0, 11) } })()`);
			if (im.vaultPath !== IMG_PATH) return `with "Save images as files" on the image should point at the vault file, vaultPath = ${im.vaultPath}`;
			if (!(im.w > 0 && im.h > 0)) return `image has size ${im.w}x${im.h}`;
			if (Math.abs(im.w / im.h - 2) > 0.05) return `400x200 image inserted with ${im.w}x${im.h} (aspect should stay 2)`;
			if (!(await ev(`!!__demo.pc(${page.idx}).pageEl.querySelector('.betternotebook-image-wrapper[data-image-id="${im.id}"]')`))) return 'no image element on the page';
			const loaded = await iiWait(`(()=>{ const e=__demo.pc(${page.idx}).imageElements.get(${JSON.stringify(im.id)}); return !!e && e.complete && e.naturalWidth > 0 })()`, 4000);
			if (!loaded) return 'the image never loaded (no decoded image element)';
			const px = await iiWait(`1`, 10) && await (async () => { for (let k = 0; k < 20; k++) { const p = await iiPixel(page.idx, im.id); if (p && p[3] > 0 && p[0] > 180 && p[1] < 80 && p[2] < 80) return p; await sleep(150); } return await iiPixel(page.idx, im.id); })();
			if (!px || !(px[0] > 180 && px[1] < 80 && px[2] < 80)) return `the page canvas does not show the red half of the image (pixel ${JSON.stringify(px)})`;
			// saved as a path: after a save the notebook file keeps the vault path and no data URL
			await ev(`__fc.click('Save now')`);
			await sleep(900);
			const onDisk = await ev(`(async()=>{ const f=app.vault.getAbstractFileByPath(${JSON.stringify(PATH)}); const d=JSON.parse(await app.vault.read(f)); const im=d.pages.flatMap(p=>p.images ?? []).find(i=>i.vaultPath===${JSON.stringify(IMG_PATH)}); return im ? { src: String(im.src ?? '').slice(0, 5) } : null })()`);
			if (!onDisk) return 'the saved notebook has no image with the vault path';
			if (onDisk.src.startsWith('data:')) return 'with "Save images as files" the notebook still embeds the image data';
		} finally {
			if (page) await iiDropPage(page.id);
			await iiSetting('storeImagesAsFiles', wasFiles);
			if (created) await ev(`(async()=>{ const f=app.vault.getAbstractFileByPath(${JSON.stringify(IMG_PATH)}); if (f) await app.vault.delete(f); return true })()`);
		}
	});

	await step('pasting an image from the clipboard inserts it', async () => {
		const wasFiles = await iiGetSetting('storeImagesAsFiles');
		let page;
		try {
			await iiSetting('storeImagesAsFiles', false);
			page = await iiAddPage();
			await iiFocus();
			const n0 = await ev(`__fc.count(${page.idx}).images`);
			const id = await iiPasteInsert(page.idx);
			const n1 = await ev(`__fc.count(${page.idx}).images`);
			if (n1 !== n0 + 1) return `images on the page: ${n0} -> ${n1} after Ctrl+V with an image in the clipboard`;
			const im = await ev(`(()=>{ const i=__fc.page(${page.idx}).images.at(-1); return { w: i.width, h: i.height, png: (i.src||'').startsWith('data:image') } })()`);
			if (!im.png) return 'the pasted image has no image data';
			if (Math.abs(im.w / im.h - 2) > 0.05) return `pasted 400x200 image has size ${im.w}x${im.h}`;
			const loaded = await iiWait(`(()=>{ const e=__demo.pc(${page.idx}).imageElements.get(${JSON.stringify(id)}); return !!e && e.complete && e.naturalWidth > 0 })()`, 4000);
			if (!loaded) return 'the pasted image is not rendered';
			// pasting a second time adds a second image (paste works repeatedly)
			await iiPasteInsert(page.idx);
			if ((await ev(`__fc.count(${page.idx}).images`)) !== n0 + 2) return 'a second paste did not add a second image';
			// a clipboard without an image adds nothing
			await ev(`(()=>{ const dt=new DataTransfer(); dt.setData('text/plain','hello'); __fc.v().containerEl.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true})); return true })()`);
			await sleep(400);
			if ((await ev(`__fc.count(${page.idx}).images`)) !== n0 + 2) return 'pasting plain text added an image';
		} finally {
			if (page) await iiDropPage(page.id);
			await iiSetting('storeImagesAsFiles', wasFiles);
		}
	});

	await step('image resizes, locks, crops and deletes', async () => {
		const wasFiles = await iiGetSetting('storeImagesAsFiles');
		let page;
		const notes = [];
		try {
			await iiSetting('storeImagesAsFiles', false);
			page = await iiAddPage();
			await iiFocus();
			await selectToolByButton('pen');
			const id = await iiPasteInsert(page.idx);
			const sel = `__demo.pc(${page.idx}).pageEl.querySelector('.betternotebook-image-wrapper[data-image-id="${id}"]')`;
			const img = () => ev(`(()=>{ const i=__fc.page(${page.idx}).images.find(i=>i.id===${JSON.stringify(id)}); return i ? { x: i.x, y: i.y, w: i.width, h: i.height, locked: !!i.isLocked, orig: !!i.originalSrc, src: i.src, originalSrc: i.originalSrc ?? null } : null })()`);
			const showImage = async () => { await ev(`${sel}?.scrollIntoView({ block: 'center' }); true`); await sleep(300); };
			/** Moves the real mouse over the image so its handles and buttons appear. */
			const hoverImage = async () => { await showImage(); const r = await iiRect(sel); if (!r) throw new Error('image element not found'); await iiHover(r.x, r.y); await sleep(200); return r; };

			await showImage();
			const i0 = await img();
			if (!i0) return 'no image after pasting';
			const aspect = i0.w / i0.h;

			// --- resize: handle drag grows it and keeps the aspect
			await hoverImage();
			let h = await iiRect(`${sel}?.querySelector('.betternotebook-image-resize-handle')`);
			if (!h) return 'no resize handle while hovering the image';
			await iiDrag({ x: h.x, y: h.y }, { x: h.x + 50, y: h.y + 10 });
			const i1 = await img();
			if (!(i1.w > i0.w + 5)) return `dragging the resize handle right did not widen the image (${i0.w} -> ${i1.w})`;
			if (Math.abs(i1.w / i1.h - aspect) > 0.03) return `resize changed the aspect ratio: ${aspect.toFixed(3)} -> ${(i1.w / i1.h).toFixed(3)}`;
			// shrinking works, aspect kept down to the smallest size
			await hoverImage();
			h = await iiRect(`${sel}?.querySelector('.betternotebook-image-resize-handle')`);
			await iiDrag({ x: h.x, y: h.y }, { x: h.x - 600, y: h.y - 100 }, 20);
			const i2 = await img();
			if (!(i2.w < i1.w - 5)) return `dragging the resize handle left did not shrink the image (${i1.w} -> ${i2.w})`;
			// SUSPECT: height is clamped to >= 30 while width goes down to 50, a 2:1 image becomes 50x30
			if (Math.abs(i2.w / i2.h - aspect) > 0.05) notes.push(`at the smallest size the aspect is lost: ${i2.w}x${i2.h} (was ${aspect.toFixed(2)}:1)`);

			// --- moving an unlocked image works (control for the locked check)
			await hoverImage();
			const r = await iiRect(sel);
			await iiDrag({ x: r.x, y: r.y }, { x: r.x + 30, y: r.y + 30 });
			const i3 = await img();
			if (!(Math.abs(i3.x - i2.x) > 5 || Math.abs(i3.y - i2.y) > 5)) return 'dragging an unlocked image did not move it';

			// --- lock: badge appears, image no longer moves
			await hoverImage();
			const lockBtn = await iiRect(`${sel}?.querySelector('.betternotebook-image-lock-btn')`);
			if (!lockBtn) return 'no lock button on the hovered image';
			await iiClick(lockBtn.x, lockBtn.y);
			const i4 = await img();
			if (!i4.locked) return 'the lock button did not lock the image';
			if (!(await ev(`!!${sel}?.querySelector('.betternotebook-image-lock-badge')`))) return 'a locked image shows no lock badge';
			const rl = await iiRect(sel);
			await iiDrag({ x: rl.x, y: rl.y }, { x: rl.x + 60, y: rl.y + 40 });
			const i5 = await img();
			if (Math.abs(i5.x - i4.x) > 0.5 || Math.abs(i5.y - i4.y) > 0.5) return `a locked image was moved (${i4.x},${i4.y} -> ${i5.x},${i5.y})`;
			if (i5.w !== i4.w || i5.h !== i4.h) return 'a locked image was resized';
			// unlock through the badge: the real mouse goes to the corner where the badge shows
			const corner = await ev(`(()=>{ const r=${sel}.getBoundingClientRect(); return { x: r.right - 4, y: r.top + 4 } })()`);
			await iiHover(corner.x, corner.y);
			await sleep(300);
			const badge = await iiRect(`${sel}?.querySelector('.betternotebook-image-lock-badge')`);
			if (!badge) return 'the lock badge disappeared';
			await iiClick(badge.x, badge.y);
			if ((await img()).locked) return 'clicking the lock badge did not unlock the image';

			// --- crop through the image's right click menu (real mouse)
			await hoverImage();
			const rc = await iiRect(sel);
			await s.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rc.x, y: rc.y, button: 'right', buttons: 2, clickCount: 1 });
			await s.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rc.x, y: rc.y, button: 'right', buttons: 0, clickCount: 1 });
			await sleep(400);
			const cropItem = await iiRect(`[...document.querySelectorAll('.menu .menu-item')].find(i=>/Crop image/.test(i.textContent))`);
			if (!cropItem) return 'right click on the image shows no "Crop image…" entry';
			await iiClick(cropItem.x, cropItem.y);
			await sleep(600);
			if (!(await iiWait(`!!document.querySelector('.betternotebook-crop-modal-content') && document.querySelector('.betternotebook-crop-box')?.getBoundingClientRect().width > 20`))) return 'the crop dialog did not open';
			const title = await ev(`document.querySelector('.betternotebook-crop-modal-content h2')?.textContent ?? ''`);
			// SUSPECT: hard coded German title in an English UI
			if (/zuschneiden|Bild/i.test(title) || /Passe den Zuschnitt/i.test(await ev(`document.querySelector('.betternotebook-crop-desc')?.textContent ?? ''`))) notes.push(`crop dialog is not translated (title "${title}")`);
			const se = await iiRect(`document.querySelector('.betternotebook-crop-handle.se')`);
			if (!se) return 'crop dialog has no corner handle';
			const before = await img();
			await iiDrag({ x: se.x, y: se.y }, { x: se.x - 60, y: se.y - 25 });
			const apply = await iiRect(`document.querySelector('.betternotebook-crop-footer .mod-cta')`);
			if (!apply) return 'no "Crop & apply" button';
			if (!/Crop/.test(await ev(`document.querySelector('.betternotebook-crop-footer .mod-cta').textContent`))) return 'apply button is not labelled "Crop & apply"';
			await iiClick(apply.x, apply.y);
			await sleep(700);
			const noticeText = await ev(`[...document.querySelectorAll('.notice')].map(n=>n.textContent).join(' | ')`);
			if (/zugeschnitten|Zuschneiden/i.test(noticeText)) notes.push(`crop notice is German: "${noticeText}"`);
			if (await ev(`!!document.querySelector('.betternotebook-crop-modal-content')`)) return 'the crop dialog stayed open after "Crop & apply"';
			const i6 = await img();
			if (!i6.orig) return 'cropping did not keep the original image for "Restore original"';
			if (i6.src === before.src) return 'cropping did not change the image';
			const dims = await ev(`new Promise((res)=>{ const a=new Image(); a.onload=()=>{ const b=new Image(); b.onload=()=>res({ nw: a.naturalWidth, nh: a.naturalHeight, ow: b.naturalWidth, oh: b.naturalHeight }); b.src=${JSON.stringify(i6.originalSrc)}; }; a.src=${JSON.stringify(i6.src)}; })`);
			if (!(dims.nw < dims.ow && dims.nh < dims.oh)) return `cropped image is ${dims.nw}x${dims.nh}, the original ${dims.ow}x${dims.oh}: nothing was cut off`;
			if (Math.abs(i6.w / i6.h - dims.nw / dims.nh) > 0.05) return `shown size ${i6.w}x${i6.h} does not match the cropped pixels ${dims.nw}x${dims.nh}`;
			// restore original
			await hoverImage();
			const cropBtn = await iiRect(`${sel}?.querySelector('.betternotebook-image-crop-btn')`);
			if (!cropBtn) return 'no crop button on the hovered image';
			await iiClick(cropBtn.x, cropBtn.y);
			await sleep(600);
			const restore = await iiRect(`[...document.querySelectorAll('.betternotebook-crop-footer button')].find(b=>/Restore original/.test(b.textContent))`);
			if (!restore) return 'the crop dialog of a cropped image has no "Restore original" button';
			await iiClick(restore.x, restore.y);
			await sleep(900);
			const i7 = await img();
			if (i7.src !== i6.originalSrc) return '"Restore original" did not bring the original image back';

			// --- delete with the image's delete button
			await hoverImage();
			const del = await iiRect(`${sel}?.querySelector('.betternotebook-image-delete-btn')`);
			if (!del) return 'no delete button on the hovered image';
			const n0 = await ev(`__fc.count(${page.idx}).images`);
			await iiClick(del.x, del.y);
			if ((await ev(`__fc.count(${page.idx}).images`)) !== n0 - 1) return 'the delete button did not remove the image';
			if (await ev(`!!${sel}`)) return 'the image element is still on the page after deleting';
			if (notes.length) return notes.join('; ');
		} finally {
			if (page) await iiDropPage(page.id);
			await iiSetting('storeImagesAsFiles', wasFiles);
		}
	});

	await step('radial menu command', async () => {
		await iiFocus();
		if (await ev(`!!document.querySelector('.betternotebook-radial')`)) await esc();
		await command('open-radial-menu');
		const open = await iiWait(`!!document.querySelector('.betternotebook-radial')`, 1500);
		if (!open) return 'the command "Open radial tool menu" opened no radial menu';
		const segs = await ev(`document.querySelectorAll('.betternotebook-radial-seg.is-tool').length`);
		if (segs < 3) return `radial menu shows only ${segs} tools`;
		await esc();
		await sleep(300);
		if (await ev(`!!document.querySelector('.betternotebook-radial')`)) return 'Escape did not close the radial menu';
		// a second time works as well (menu is rebuilt)
		await command('open-radial-menu');
		if (!(await iiWait(`!!document.querySelector('.betternotebook-radial')`, 1500))) return 'the command did not open the menu the second time';
	});

	await step('stylus-only mode: a finger scrolls instead of drawing', async () => {
		const orig = await iiGetSetting('stylusOnlyMode');
		let page;
		try {
			page = await iiAddPage();
			await iiFocus();
			await selectToolByButton('pen');
			const setMode = async (on) => {
				if ((await ev(`__fc.v().stylusOnlyMode`)) !== on) { await iiFocus(); await command('toggle-stylus-only-mode'); await sleep(400); }
				return (await ev(`__fc.v().stylusOnlyMode`)) === on;
			};
			const total = () => ev(`__fc.v().engine.getPages().reduce((n,p)=>n+p.strokes.length, 0)`);
			const centre = () => ev(`(()=>{ const r=__fc.v().scrollContainerEl.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height * 0.7 } })()`);

			if (!(await setMode(true))) return 'the stylus-only command did not switch the mode on';
			if ((await iiGetSetting('stylusOnlyMode')) !== true) return 'stylus-only mode was not stored in the settings';
			await ev(`__fc.v().scrollContainerEl.scrollTop = Math.max(0, __fc.v().scrollContainerEl.scrollTop - 200); true`);
			await sleep(300);
			let c = await centre();
			const n0 = await total();
			const sc0 = await ev(`__fc.v().scrollContainerEl.scrollTop`);
			await iiTouch({ x: c.x, y: c.y }, { x: c.x, y: c.y - 200 });
			const n1 = await total();
			const sc1 = await ev(`__fc.v().scrollContainerEl.scrollTop`);
			if (n1 !== n0) return `with stylus-only mode on a finger drag drew ${n1 - n0} stroke(s)`;
			if (!(sc1 > sc0 + 20)) return `a finger drag did not scroll the page (scrollTop ${sc0} -> ${sc1})`;
			// the pen still draws in this mode
			await ev(`__demo.pc(${page.idx}).pageEl.scrollIntoView({ block: 'start' }); true`);
			await sleep(300);
			await ev(`__fc.draw(__fc.line(100, 350, 300, 350), { i: ${page.idx} })`);
			if ((await total()) !== n1 + 1) return `the pen does not draw in stylus-only mode (${JSON.stringify(await ev(`(()=>{ const pc=__demo.pc(${page.idx}); const c=__demo.toClient({x:100,y:150}, ${page.idx}); const top=document.elementFromPoint(c.x,c.y); return { idx: ${page.idx}, pages: __fc.pages(), top: top?.className, tool: __fc.tool(), strokes: __fc.count(${page.idx}) } })()`))})`;

			if (!(await setMode(false))) return 'the stylus-only command did not switch the mode off';
			await ev(`__demo.pc(${page.idx}).pageEl.scrollIntoView({ block: 'center' }); true`);
			await sleep(300);
			c = await centre();
			const m0 = await total();
			await iiTouch({ x: c.x - 80, y: c.y }, { x: c.x + 80, y: c.y });
			if ((await total()) !== m0 + 1) return `with stylus-only mode off a finger drag added ${(await total()) - m0} strokes (expected 1)`;
		} finally {
			if ((await ev(`__fc.v().stylusOnlyMode`)) !== orig) { await iiFocus(); await command('toggle-stylus-only-mode'); await sleep(300); }
			if (page) await iiDropPage(page.id);
		}
	});

	await step('pen diagnostics command shows and hides the overlay', async () => {
		const shown = () => ev(`!!document.querySelector('.betternotebook-pen-diagnostics')`);
		if (await shown()) await command('toggle-pen-diagnostics');
		await sleep(200);
		await command('toggle-pen-diagnostics');
		await sleep(300);
		if (!(await shown())) return 'the command did not show the pen diagnostics overlay';
		const head = await ev(`document.querySelector('.betternotebook-pen-diagnostics')?.textContent ?? ''`);
		if (!/diagnostics/i.test(head)) return `overlay has no title ("${head.slice(0, 40)}")`;
		// it lists the pointer events it receives
		await ev(`for (const type of ['pointerdown','pointerup']) document.body.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 31, pointerType: 'pen', button: 0, buttons: type === 'pointerdown' ? 1 : 0, pressure: type === 'pointerdown' ? 0.5 : 0 })); true`);
		await sleep(200);
		const list = await ev(`document.querySelector('.betternotebook-pen-diagnostics-list')?.textContent ?? ''`);
		if (!/pointerdown pen/.test(list)) return `overlay did not log a pen pointerdown ("${list.slice(0, 80)}")`;
		// its close button hides it, the command shows it again, the command hides it
		const close = await iiRect(`document.querySelector('.betternotebook-pen-diagnostics button')`);
		if (!close) return 'overlay has no close button';
		await iiClick(close.x, close.y);
		if (await shown()) return 'the close button did not hide the overlay';
		await command('toggle-pen-diagnostics');
		await sleep(300);
		if (!(await shown())) return 'the command did not show the overlay again after closing it with the button';
		await command('toggle-pen-diagnostics');
		await sleep(300);
		if (await shown()) return 'running the command again did not hide the overlay';
	});

	await step('settings change what they say', async () => {
		const KEYS = ['language', 'smoothingFactor', 'pressureSensitivity', 'renderQuality', 'penBarrelAction', 'penEraserAction', 'showPageThumbnails', 'storeImagesAsFiles', 'radialLongPress', 'zoomAdaptiveStrokeWidth', 'stylusOnlyMode'];
		const snap = await ev(`(()=>{ const st=app.plugins.plugins.betternotebooks.settings; const o={}; for (const k of ${JSON.stringify(KEYS)}) o[k]=st[k]; return o })()`);
		const NAMES = ['Language', 'Stroke smoothing', 'Pressure sensitivity', 'Rendering quality', 'Default page format', 'Default page orientation', 'Default background pattern', 'Default stroke width', 'Default color', 'Shape recognition (draw & hold)', 'Shape hold duration (ms)', 'Stylus-only mode (palm rejection)', 'Pen side button', 'Pen eraser end / eraser button', 'Right mouse button', 'Detect pen buttons', 'Page thumbnails', 'Save images as files', 'Tool menu', 'Tool menu by long press', 'Zoom-adaptive stroke width', 'Notebooks folder in vault'];
		const container = `app.setting.activeTab.containerEl`;
		const row = (name) => `[...${container}.querySelectorAll('.setting-item')].find(r=>r.querySelector('.setting-item-name')?.textContent.trim()===${JSON.stringify(name)})`;
		const openSettings = async () => {
			await ev(`app.setting.open(); app.setting.openTabById('betternotebooks'); true`);
			await sleep(700);
			return ev(`app.setting.activeTab?.id === 'betternotebooks'`);
		};
		const closeSettings = async () => { await ev(`app.setting.close(); true`); await sleep(400); };
		const setControl = async (name, kind, value) => {
			await ev(`${row(name)}?.scrollIntoView({ block: 'center' }); true`);
			await sleep(150);
			if (kind === 'toggle') {
				// Obsidian may show its settings in a window of their own: mouse input over CDP only reaches the
				// main window, so click the toggle element itself
				const ok = await ev(`(()=>{ const c=${row(name)}?.querySelector('.checkbox-container'); if (!c) return false; c.click(); return true })()`);
				if (!ok) return false;
			} else if (kind === 'select') {
				const ok = await ev(`(()=>{ const sel=${row(name)}?.querySelector('select'); if(!sel) return false; sel.value=${JSON.stringify(value)}; sel.dispatchEvent(new Event('change',{bubbles:true})); return sel.value===${JSON.stringify(value)} })()`);
				if (!ok) return false;
			} else if (kind === 'slider') {
				const ok = await ev(`(()=>{ const i=${row(name)}?.querySelector('input[type=range]'); if(!i) return false; i.value=${JSON.stringify(String(value))}; i.dispatchEvent(new Event('input',{bubbles:true})); i.dispatchEvent(new Event('change',{bubbles:true})); return true })()`);
				if (!ok) return false;
			}
			await sleep(350);
			return true;
		};
		const stored = (k) => iiGetSetting(k);
		const problems = [];
		const expectStored = async (k, want, label) => {
			const got = await stored(k);
			const ok = typeof want === 'number' ? Math.abs(got - want) < 0.001 : got === want;
			if (!ok) problems.push(`${label}: stored ${k} = ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);
			return ok;
		};
		let page;
		let settingsOpen = false;
		try {
			// 1. every setting is rendered
			if (!(await openSettings())) return 'the BetterNoteBooks settings tab did not open';
			settingsOpen = true;
			const names = await ev(`[...${container}.querySelectorAll('.setting-item .setting-item-name')].map(n=>n.textContent.trim())`);
			const missing = NAMES.filter((n) => !names.includes(n));
			if (missing.length) return `settings missing from the tab: ${missing.join(', ')} (found ${names.length}: ${names.join(', ')})`;
			if (names.length !== NAMES.length) return `${names.length} settings shown, ${NAMES.length} expected (${names.filter((n) => !NAMES.includes(n)).join(', ')})`;
			const descEmpty = await ev(`[...${container}.querySelectorAll('.setting-item')].filter(r=>!r.querySelector('.setting-item-description')?.textContent.trim()).map(r=>r.querySelector('.setting-item-name')?.textContent.trim())`);
			if (descEmpty.length) problems.push(`settings without description: ${descEmpty.join(', ')}`);

			// 2. language: stored, labels change, restored at once
			const origLang = snap.language;
			const nameBefore = (await ev(`${container}.querySelector('.setting-item .setting-item-name')?.textContent.trim()`));
			if (!(await setControl('Language', 'select', 'de'))) return 'no language dropdown';
			await expectStored('language', 'de', 'language dropdown');
			const nameDe = await ev(`${container}.querySelector('.setting-item .setting-item-name')?.textContent.trim()`);
			if (nameDe === nameBefore) problems.push(`the settings tab keeps "${nameDe}" after choosing German`);
			const toolbarDe = await ev(`__fc.v().containerEl.querySelector('.betternotebook-toolbar [title="Undo"]') ? 'english' : 'changed'`);
			if (toolbarDe === 'english') problems.push('the toolbar still has English tooltips after choosing German');
			// back at once: first row is the language dropdown whatever the language
			await ev(`(()=>{ const sel=${container}.querySelector('.setting-item select'); sel.value=${JSON.stringify(origLang)}; sel.dispatchEvent(new Event('change',{bubbles:true})); return true })()`);
			await sleep(500);
			await expectStored('language', origLang, 'language restore');
			const nameBack = await ev(`${container}.querySelector('.setting-item .setting-item-name')?.textContent.trim()`);
			if (nameBack !== nameBefore) problems.push(`language not restored: first setting is "${nameBack}", was "${nameBefore}"`);

			// 3. change the others
			const barrelNew = snap.penBarrelAction === 'lasso' ? 'none' : 'lasso';
			const eraserNew = snap.penEraserAction === 'highlighter' ? 'none' : 'highlighter';
			const qualityNew = snap.renderQuality === 'performance' ? 'quality' : 'performance';
			const smoothNew = Math.abs((snap.smoothingFactor ?? 0.35) - 0.8) < 0.01 ? 0.6 : 0.8;
			const pressureNew = Math.abs((snap.pressureSensitivity ?? 2) - 3.5) < 0.05 ? 1.5 : 3.5;
			const changes = [
				['Page thumbnails', 'toggle', null, 'showPageThumbnails', !snap.showPageThumbnails],
				['Save images as files', 'toggle', null, 'storeImagesAsFiles', !snap.storeImagesAsFiles],
				['Tool menu by long press', 'toggle', null, 'radialLongPress', !snap.radialLongPress],
				['Zoom-adaptive stroke width', 'toggle', null, 'zoomAdaptiveStrokeWidth', !snap.zoomAdaptiveStrokeWidth],
				['Stylus-only mode (palm rejection)', 'toggle', null, 'stylusOnlyMode', !snap.stylusOnlyMode],
				['Rendering quality', 'select', qualityNew, 'renderQuality', qualityNew],
				['Pen side button', 'select', barrelNew, 'penBarrelAction', barrelNew],
				['Pen eraser end / eraser button', 'select', eraserNew, 'penEraserAction', eraserNew],
				['Stroke smoothing', 'slider', smoothNew, 'smoothingFactor', smoothNew],
				['Pressure sensitivity', 'slider', pressureNew, 'pressureSensitivity', pressureNew],
			];
			for (const [name, kind, val, key, want] of changes) {
				if (!(await setControl(name, kind, val))) { problems.push(`no control for "${name}"`); continue; }
				await expectStored(key, want, name);
			}
			// thumbnails: the sidebar shows / hides them right away
			const thumbs = () => ev(`({ cls: !!document.querySelector('.betternotebook-sidebar.has-thumbnails'), frames: document.querySelectorAll('.betternotebook-sidebar .betternotebook-page-thumb-frame').length, cards: document.querySelectorAll('.betternotebook-sidebar .betternotebook-page-card').length })`);
			const t1 = await thumbs();
			if (t1.cls !== !snap.showPageThumbnails || (t1.frames > 0) !== !snap.showPageThumbnails) problems.push(`page thumbnails ${snap.showPageThumbnails ? 'off' : 'on'}: sidebar shows ${t1.frames} thumbnails (has-thumbnails ${t1.cls})`);
			if (!snap.showPageThumbnails && t1.frames !== t1.cards) problems.push(`page thumbnails on: ${t1.frames} thumbnails for ${t1.cards} pages`);
			// values the page canvas reads
			const live = await ev(`(()=>{ const ink = __demo.pc(0).ink(); return { q: ink.renderQuality, barrel: ink.penBarrelAction, eraser: ink.penEraserAction, smooth: ink.smoothing, pressure: ink.pressureSensitivity, long: ink.radialLongPress } })()`);
			if (live.q !== qualityNew) problems.push(`render quality: pages read ${live.q}, set ${qualityNew}`);
			if (live.barrel !== barrelNew) problems.push(`pen side button: pages read ${live.barrel}, set ${barrelNew}`);
			if (live.eraser !== eraserNew) problems.push(`pen eraser: pages read ${live.eraser}, set ${eraserNew}`);
			if (Math.abs(live.smooth - smoothNew) > 0.001) problems.push(`smoothing: pages read ${live.smooth}, set ${smoothNew}`);
			if (Math.abs(live.pressure - pressureNew) > 0.001) problems.push(`pressure: pages read ${live.pressure}, set ${pressureNew}`);
			if (live.long !== !snap.radialLongPress) problems.push(`long press: pages read ${live.long}, set ${!snap.radialLongPress}`);

			// 4. effects on the page itself, with the dialog closed
			await closeSettings();
			settingsOpen = false;
			page = await iiAddPage();
			await iiFocus();
			await selectToolByButton('pen');
			// smoothing + pressure end up in a pen stroke
			await ev(`__fc.draw(__fc.line(100, 150, 300, 150), { i: ${page.idx}, pointerType: 'pen' })`);
			const st = await ev(`(()=>{ const s=__fc.last(${page.idx}); return s ? { smooth: s.style.smoothing, pressure: s.style.pressureSensitivity ?? null } : null })()`);
			if (!st) problems.push('no stroke after drawing with the changed settings');
			else {
				if (Math.abs(st.smooth - smoothNew) > 0.001) problems.push(`stroke smoothing ${st.smooth}, setting ${smoothNew}`);
				if (st.pressure === null || Math.abs(st.pressure - pressureNew) > 0.001) problems.push(`stroke pressure sensitivity ${st.pressure}, setting ${pressureNew}`);
			}
			// zoom-adaptive stroke width: at zoom > 1 the stroke is thinner only when it is on
			await ev(`__fc.click('Zoom in')`);
			await sleep(500);
			const z = await ev(`__fc.v().zoomController.zoom`);
			await ev(`__demo.pc(${page.idx}).pageEl.scrollIntoView({ block: 'start' }); true`);
			await sleep(400);
			await ev(`__fc.draw(__fc.line(100, 220, 300, 220), { i: ${page.idx}, pointerType: 'mouse' })`);
			const w = await ev(`({ stroke: __fc.last(${page.idx}).style.width, pen: __fc.v().currentStyle.width })`);
			const adaptiveNow = !snap.zoomAdaptiveStrokeWidth;
			const wantW = adaptiveNow ? w.pen / z : w.pen;
			if (!(z > 1.01)) problems.push('zoom in did not zoom');
			else if (Math.abs(w.stroke - wantW) > 0.02) problems.push(`zoom-adaptive stroke width ${adaptiveNow ? 'on' : 'off'}: at zoom ${z.toFixed(2)} a ${w.pen} pen drew width ${w.stroke.toFixed(2)}, expected ${wantW.toFixed(2)} (open notebook ignores the setting)`);
			await ev(`__fc.click('Zoom out')`);
			await sleep(400);
			// stylus-only: finger drag
			const stylusNow = !snap.stylusOnlyMode;
			if ((await ev(`__fc.v().stylusOnlyMode`)) !== stylusNow) problems.push(`stylus-only setting ${stylusNow ? 'on' : 'off'}: the open notebook is still in the other mode (view.stylusOnlyMode = ${!stylusNow})`);
			const total = () => ev(`__fc.v().engine.getPages().reduce((n,p)=>n+p.strokes.length, 0)`);
			await ev(`__demo.pc(${page.idx}).pageEl.scrollIntoView({ block: 'center' }); true`);
			await sleep(300);
			const c = await ev(`(()=>{ const r=__fc.v().scrollContainerEl.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height * 0.7 } })()`);
			const n0 = await total();
			await iiTouch({ x: c.x - 60, y: c.y }, { x: c.x + 60, y: c.y });
			const drew = (await total()) - n0;
			if (stylusNow && drew !== 0) problems.push(`stylus-only set on in the settings, a finger still drew ${drew} stroke(s)`);
			if (!stylusNow && drew !== 1) problems.push(`stylus-only set off in the settings, a finger drag drew ${drew} strokes (expected 1)`);
			await iiDropPage(page.id);
			page = null;

			// 5. restore everything through the same controls
			if (!(await openSettings())) problems.push('settings did not reopen for restoring');
			else {
				settingsOpen = true;
				for (const [name, kind, , key] of changes) {
					const orig = snap[key];
					const val = kind === 'toggle' ? null : orig;
					if (kind === 'toggle') {
						if ((await stored(key)) !== orig) await setControl(name, 'toggle', null);
					} else await setControl(name, kind, val);
				}
				for (const k of KEYS) await expectStored(k, snap[k], `restore ${k}`);
				await closeSettings();
				settingsOpen = false;
			}
			if (problems.length) return problems.join('; ');
		} finally {
			if (settingsOpen) await closeSettings();
			if (page) await iiDropPage(page.id);
			// last resort: put the stored values back directly (language through the view too)
			const now = await ev(`(()=>{ const st=app.plugins.plugins.betternotebooks.settings; const o={}; for (const k of ${JSON.stringify(KEYS)}) o[k]=st[k]; return o })()`);
			const dirty = KEYS.filter((k) => now[k] !== snap[k]);
			if (dirty.length) {
				if (dirty.includes('language')) {
					await ev(`app.setting.open(); app.setting.openTabById('betternotebooks'); true`);
					await sleep(600);
					await ev(`(()=>{ const sel=app.setting.activeTab.containerEl.querySelector('.setting-item select'); sel.value=${JSON.stringify(snap.language)}; sel.dispatchEvent(new Event('change',{bubbles:true})); return true })()`);
					await sleep(500);
					await ev(`app.setting.close(); true`);
				}
				await ev(`(async()=>{ const p=app.plugins.plugins.betternotebooks; Object.assign(p.settings, ${JSON.stringify(snap)}); await p.saveSettings(); p.refreshAllViews(); return true })()`);
				if (dirty.includes('stylusOnlyMode') && (await ev(`__fc.v().stylusOnlyMode`)) !== snap.stylusOnlyMode) { await iiFocus(); await command('toggle-stylus-only-mode'); }
			}
			await ev(`app.setting.close(); true`).catch(() => undefined);
		}
	});

}
