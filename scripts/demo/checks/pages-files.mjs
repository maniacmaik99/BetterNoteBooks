// Checks drafted from the code, then run and verified in the demo window.
// Called by function-check.mjs with its helpers; see that file for how to run them.

export default async function run(ctx) {
	const { ev, sleep, esc, key, chord, command, step, selectToolByButton, openToolMenu, install, HELPERS, PATH, NAME } = ctx;
	let { s } = ctx;
	// Steps for scripts/demo/function-check.mjs: pages, notebooks, folders, export, PDF, embeds.
	// Paste the whole block (helpers first, then the steps) inside `async function run() { ... }`, after the
	// existing steps. Uses the module-level `s`, `ev`, `esc`, `sleep`, `install`, `command`, `step`, `HELPERS`,
	// `PATH`, `NAME` and `selectToolByButton` of function-check.mjs. Helpers are prefixed `pf`.
	//
	// SUSPECT bugs (the checks assert what a user expects, so they fail while the bug exists):
	//  1. Duplicating a page names it "<title> (Kopie)": German text in the English UI, and for an untitled page
	//     the card reads " (Kopie)" (engine.duplicatePage).
	//  2. The copy is appended at the END of the notebook instead of right after the original page.
	//  3. After deleting the active page the sidebar marks no card as active (drawing-view.deletePage never calls
	//     sidebar.setActivePageId) although the toolbar shows "Page 1 / n".
	//  4. PageSettingsModal edits the page model while you type; closing it with Escape (no "Apply") keeps the
	//     changes in the model (not redrawn, not saved) instead of discarding them.
	//  5. Renaming a notebook opens a dialog titled "Rename page" (uses sidebar_rename_page).
	//  6. The "new notebook" dialog suggests the German name "Neues Notizbuch" in the English UI
	//     (DEFAULT_NOTEBOOK_NAME).
	//  7. Command "Open notebook from vault" never shows a list: it silently opens the most recently edited notebook.
	//  8. Page settings cannot clear a topic ("" becomes "Default"); only the sidebar can remove it.
	//  UNSURE (not asserted): a topic stays in the topic list after the last page lost it (doc.groups keeps it).

	// ---------------------------------------------------------------- helpers
	const pfJs = JSON.stringify;
	const pfUntil = async (js, ms = 4000) => {
		const t0 = Date.now();
		for (;;) {
			const r = await ev(js);
			if (r) return r;
			if (Date.now() - t0 > ms) return r;
			await sleep(100);
		}
	};
	/** Clicks the element a JS expression returns; false if there is none. */
	const pfClick = (elJs) => ev(`(()=>{ const el=(${elJs}); if(!el) return false; el.click(); return true })()`);
	const pfMenuItemJs = (text) =>
		`[...document.querySelectorAll('.menu .menu-item')].find(i=>(i.querySelector('.menu-item-title')?.textContent ?? i.textContent).replace('✓','').trim().startsWith(${pfJs(text)}))`;
	const pfMenuClick = async (text) => {
		if (!(await pfUntil(`!!(${pfMenuItemJs(text)})`, 4000))) return false;
		return pfClick(pfMenuItemJs(text));
	};
	const pfModalOpen = () => ev(`!!document.querySelector('.modal-container .modal')`);
	const pfModalButtonJs = (text) => `[...document.querySelectorAll('.modal button')].find(b=>b.textContent.trim()===${pfJs(text)})`;
	const pfType = (sel, text) =>
		ev(`(()=>{ const i=document.querySelector(${pfJs(sel)}); if(!i) return false; i.focus(); i.value=${pfJs(text)}; i.dispatchEvent(new Event('input',{bubbles:true})); i.dispatchEvent(new Event('change',{bubbles:true})); return true })()`);
	/** Sets the modal dropdown that offers option `opt` to `val`. */
	const pfSelect = (opt, val) =>
		ev(`(()=>{ const sel=[...document.querySelectorAll('.modal select')].find(x=>[...x.options].some(o=>o.value===${pfJs(opt)})); if(!sel) return false; sel.value=${pfJs(val)}; sel.dispatchEvent(new Event('change',{bubbles:true})); return true })()`);
	const pfSelectValue = (opt) =>
		ev(`[...document.querySelectorAll('.modal select')].find(x=>[...x.options].some(o=>o.value===${pfJs(opt)}))?.value ?? null`);
	/** Types into the open PromptModal and presses Apply. */
	const pfPrompt = async (text) => {
		if (!(await pfUntil(`!!document.querySelector('.modal input[type=text]')`, 3000))) return false;
		await pfType('.modal input[type=text]', text);
		const ok = await pfClick(pfModalButtonJs('Apply'));
		await sleep(300);
		return ok;
	};
	const pfPages = () =>
		ev(`__fc.v().engine.getPages().map(p=>({ id:p.id, n:p.pageNumber, group:p.group, title:p.title, format:p.format, orientation:p.orientation, background:p.background, strokes:p.strokes.length, pdf:p.pdf ?? null, size:p.size ?? null }))`);
	const pfCards = () =>
		ev(`[...document.querySelectorAll('.betternotebook-sidebar .betternotebook-page-card')].map(c=>({ id:c.dataset.pageId, active:c.classList.contains('is-active'), title:c.querySelector('.betternotebook-page-card-title')?.textContent ?? '', group:c.querySelector('.betternotebook-badge.group')?.textContent ?? null, noGroup:!!c.querySelector('.betternotebook-badge.add-group'), format:c.querySelector('.betternotebook-badge.format')?.textContent ?? '' }))`);
	const pfCardJs = (id) => `document.querySelector('.betternotebook-sidebar .betternotebook-page-card[data-page-id="${id}"]')`;
	const pfCardBtnJs = (id, title) => `document.querySelector('.betternotebook-sidebar .betternotebook-page-card[data-page-id="${id}"] .betternotebook-card-btn[title=${pfJs(title)}]')`;
	const pfIndicator = () => ev(`document.querySelector('.betternotebook-page-counter-badge')?.textContent.trim() ?? ''`);
	const pfActive = () => ev(`__fc.v().activePageId`);
	const pfNotice = (text) => ev(`[...document.querySelectorAll('.notice')].some(n=>n.textContent.includes(${pfJs(text)}))`);
	/** Opens the sidebar if it is closed; returns whether it was open before and is open now. */
	const pfSidebar = async () => {
		const open = () => ev(`(()=>{ const sb=document.querySelector('.betternotebook-sidebar'); return !!sb && sb.getClientRects().length>0 && sb.getBoundingClientRect().width>40 })()`);
		const was = await open();
		if (!was) {
			await ev(`__fc.click('Toggle topics')`);
			await sleep(500);
		}
		return { was, now: await open() };
	};
	const pfSidebarBack = async (sb) => {
		if (!sb.was) {
			await ev(`__fc.click('Toggle topics')`);
			await sleep(400);
		}
	};
	const pfShowPath = async () => {
		await ev(`(async()=>{ const f=app.vault.getAbstractFileByPath(${pfJs(PATH)}); if (f) await __demo.show(f); return true })()`);
		await sleep(800);
		await install(s);
		await ev(HELPERS);
	};
	const pfEnsurePath = async () => {
		if ((await ev(`__demo.view()?.file?.path ?? null`)) !== PATH) await pfShowPath();
	};
	/** Clicks a page card (jump to page). */
	const pfClickCard = (id) => pfClick(pfCardJs(id));
	/** Deletes a page through its sidebar card: trash button, then the menu entry. */
	const pfDeleteViaCard = async (id) => {
		if (!(await pfClick(pfCardBtnJs(id, 'Delete page')))) return false;
		return pfMenuClick('Delete page');
	};
	/** Cheap picture of what a page canvas shows. */
	const pfPixels = (i = 0) =>
		ev(`(()=>{ const c=__demo.pc(${i}).canvas; const d=c.getContext('2d').getImageData(0,0,c.width,c.height).data; let h=0; for (let k=0;k<d.length;k+=61) h=(h*31 + d[k])>>>0; return h })()`);
	const pfDims = (i = 0) => ev(`(()=>{ const pc=__demo.pc(${i}); return { w: pc.cssWidth, h: pc.cssHeight, styleW: parseFloat(pc.pageEl.style.width) } })()`);
	const pfCleanStrokes = async (i, keep) => {
		await ev(`(()=>{ const pc=__demo.pc(${i}); pc.page.strokes.length=${keep}; pc.requestRedraw?.(null); __fc.v().scheduleSave(); return true })()`);
	};

	// ---------------------------------------------------------------- pages

	await step('sidebar page menu: duplicate and delete', async () => {
		await pfEnsurePath();
		const problems = [];
		const sb = await pfSidebar();
		let s0 = 0;
		try {
			if (!sb.now) return 'the sidebar did not open';
			// Throwaway notebook: reduce to one page, give it a stroke, add a second page
			for (const p of (await pfPages()).slice(1)) await ev(`__fc.v().deletePage(${pfJs(p.id)}); true`);
			await sleep(300);
			await ev(`__fc.click('Add new page')`);
			await sleep(700);
			const base = await pfPages();
			if (base.length !== 2) return `could not set up two pages (${base.length})`;
			const orig = base[0];
			s0 = orig.strokes;
			await pfClickCard(orig.id);
			await sleep(1000);
			await selectToolByButton('pen');
			await ev(`__fc.draw(__fc.line(100, 700, 300, 700))`);

			// Duplicate through the card button
			if (!(await pfClick(pfCardBtnJs(orig.id, 'Duplicate page')))) return 'no "Duplicate page" button on the page card';
			if (!(await pfUntil(`__fc.pages()===3`))) return `duplicate: still ${await ev('__fc.pages()')} pages`;
			await sleep(400);
			const after = await pfPages();
			const dup = after.find((p) => !base.some((b) => b.id === p.id));
			if (!dup) return 'duplicate: no new page id';
			const dupIdx = after.indexOf(dup);
			if (dup.strokes !== after[0].strokes || dup.strokes !== s0 + 1) problems.push(`the copy has ${dup.strokes} strokes, the original ${after[0].strokes}`);
			// SUSPECT: the copy goes to the end, a user expects it right after the original
			if (dupIdx !== 1) problems.push(`the copy is page ${dupIdx + 1}, expected right after the original (page 2)`);
			if (after.map((p) => p.n).join() !== '1,2,3') problems.push(`page numbers ${after.map((p) => p.n).join()}`);
			let cards = await pfCards();
			if (cards.length !== 3) problems.push(`${cards.length} cards for 3 pages`);
			const dupCard = cards.find((c) => c.id === dup.id);
			// SUSPECT: engine names the copy "<title> (Kopie)" (German)
			if (!dupCard) problems.push('no card for the copy');
			else if (/kopie/i.test(dupCard.title)) problems.push(`the copy is called "${dupCard.title.trim()}" (German word in the English UI)`);
			if (cards.find((c) => c.active)?.id !== dup.id) problems.push('the new copy is not the active card');

			// Delete the copy through the card's trash button + menu entry
			if (!(await pfDeleteViaCard(dup.id))) return [...problems, 'no "Delete page" button/menu entry on the card'].join('; ');
			if (!(await pfUntil(`__fc.pages()===2`))) return [...problems, `delete: still ${await ev('__fc.pages()')} pages`].join('; ');
			await sleep(400);
			const afterDel = await pfPages();
			if (afterDel.some((p) => p.id === dup.id)) problems.push('the deleted page is still in the notebook');
			if (afterDel.map((p) => p.n).join() !== '1,2') problems.push(`page numbers after delete ${afterDel.map((p) => p.n).join()}`);
			if (await ev(`__fc.v().pageCanvases.has(${pfJs(dup.id)})`)) problems.push('the deleted page is still drawn');
			cards = await pfCards();
			if (cards.length !== 2) problems.push(`${cards.length} cards after delete, expected 2`);
			// SUSPECT: no card is marked active after the active page was deleted
			const activeId = await pfActive();
			const activeCards = cards.filter((c) => c.active);
			if (activeCards.length !== 1 || activeCards[0].id !== activeId) problems.push(`after deleting the active page ${activeCards.length} cards are marked active (view: ${activeId})`);
			const ind = await pfIndicator();
			if (!/\/\s*2$/.test(ind)) problems.push(`page indicator "${ind}" after delete`);

			// Delete the blank page, then the last page must be refused
			if (!(await pfDeleteViaCard(afterDel[1].id))) return [...problems, 'second delete failed'].join('; ');
			if (!(await pfUntil(`__fc.pages()===1`))) return [...problems, 'could not get down to one page'].join('; ');
			await sleep(400);
			const lastId = (await pfPages())[0].id;
			await ev(`document.querySelectorAll('.notice').forEach(n=>n.remove()); true`);
			await pfDeleteViaCard(lastId);
			await sleep(600);
			if ((await ev(`__fc.pages()`)) !== 1) problems.push('the last remaining page was deleted');
			if (!(await pfNotice('Cannot delete the only remaining page'))) problems.push('no notice "Cannot delete the only remaining page."');
			if (!(await pfCards()).some((c) => c.id === lastId)) problems.push('the last page lost its card');
			return problems.length ? problems.join('; ') : null;
		} finally {
			await ev(`document.querySelector('.menu')?.remove(); true`);
			const left = await pfPages().catch(() => []);
			for (const p of left.slice(1)) await ev(`__fc.v().deletePage(${pfJs(p.id)}); true`).catch(() => undefined);
			await pfCleanStrokes(0, s0).catch(() => undefined);
			await pfSidebarBack(sb);
		}
	});

	await step('previous and next page, sidebar jumps to a page', async () => {
		await pfEnsurePath();
		const problems = [];
		const sb = await pfSidebar();
		const baseIds = (await pfPages()).map((p) => p.id);
		try {
			if (!sb.now) return 'the sidebar did not open';
			for (let k = 0; k < 2; k++) {
				await ev(`__fc.click('Add new page')`);
				await sleep(700);
			}
			const pages = await pfPages();
			if (pages.length !== baseIds.length + 2) return `could not add pages (${pages.length})`;
			const total = pages.length;
			const last = total - 1;
			const mid = Math.max(1, last - 1);
			const inView = (idx) =>
				ev(`(()=>{ const v=__fc.v(); const id=v.engine.getPages()[${idx}].id; const pc=v.pageCanvases.get(id); const c=v.scrollContainerEl.getBoundingClientRect(); const r=pc.pageEl.getBoundingClientRect(); const o=Math.min(r.bottom,c.bottom)-Math.max(r.top,c.top); return o > Math.min(r.height,c.height)*0.4 })()`);
			const disabled = (title) => ev(`(()=>{ const b=__fc.btn(${pfJs(title)}); return b ? b.disabled || b.classList.contains('is-disabled') : null })()`);
			const expectAt = async (idx, what) => {
				await sleep(1300);
				const ind = await pfIndicator();
				if (ind !== `Page ${idx + 1} / ${total}`) problems.push(`${what}: indicator "${ind}", expected "Page ${idx + 1} / ${total}"`);
				if ((await pfActive()) !== pages[idx].id) problems.push(`${what}: active page is not page ${idx + 1}`);
				const marked = (await pfCards()).filter((c) => c.active).map((c) => c.id);
				if (marked.length !== 1 || marked[0] !== pages[idx].id) problems.push(`${what}: sidebar marks ${marked.length} cards, expected only page ${idx + 1}`);
				if (!(await inView(idx))) problems.push(`${what}: page ${idx + 1} is not scrolled into view`);
			};
			// the new page is active; next is disabled at the end
			await expectAt(last, 'after adding');
			if ((await disabled('Next page')) !== true) problems.push('"Next page" is enabled on the last page');
			// previous
			if (!(await ev(`__fc.click('Previous page')`))) return 'no "Previous page" button';
			await expectAt(last - 1, 'Previous page');
			// to the first page
			for (let k = last - 1; k > 0; k--) {
				await ev(`__fc.click('Previous page')`);
				await sleep(500);
			}
			await expectAt(0, 'Previous page to the start');
			if ((await disabled('Previous page')) !== true) problems.push('"Previous page" is enabled on the first page');
			await ev(`__fc.click('Previous page')`);
			await sleep(400);
			if ((await pfActive()) !== pages[0].id) problems.push('"Previous page" moved away from the first page');
			// next
			await ev(`__fc.click('Next page')`);
			await expectAt(1, 'Next page');
			// sidebar card jumps
			await pfClickCard(pages[last].id);
			await expectAt(last, 'clicking the last card');
			await pfClickCard(pages[mid].id);
			await expectAt(mid, 'clicking a middle card');
			// the page indicator menu also jumps
			return problems.length ? problems.join('; ') : null;
		} finally {
			const now = await pfPages().catch(() => []);
			for (const p of now.filter((p) => !baseIds.includes(p.id))) await ev(`__fc.v().deletePage(${pfJs(p.id)}); true`).catch(() => undefined);
			await sleep(300);
			await pfSidebarBack(sb);
		}
	});

	await step('page settings change format and background', async () => {
		await pfEnsurePath();
		const problems = [];
		const sb = await pfSidebar();
		const first = (await pfPages())[0];
		const before = { format: first.format, orientation: first.orientation, background: first.background };
		try {
			await pfClickCard(first.id);
			await sleep(900);
			const dims0 = await pfDims(0);
			const hash0 = await pfPixels(0);
			const newFormat = before.format === 'a5' ? 'a3' : 'a5';
			const newOrient = before.orientation === 'landscape' ? 'portrait' : 'landscape';
			const newBg = before.background === 'grid' ? 'dotted' : 'grid';

			// 1. toolbar: "Page settings" -> "Change format & background"
			if (!(await ev(`__fc.click('Page settings')`))) return 'no "Page settings" button in the toolbar';
			if (!(await pfMenuClick('Change format & background'))) return 'no "Change format & background" entry in the page settings menu';
			if (!(await pfUntil(`!!document.querySelector('.modal select')`))) return 'the page settings dialog did not open';
			const head = await ev(`document.querySelector('.modal h2')?.textContent ?? ''`);
			if (!/Change format & background/.test(head) || !/Page 1\b/.test(head)) problems.push(`dialog heading "${head}"`);
			// the dialog shows the page's current values
			if ((await pfSelectValue('a4')) !== before.format) problems.push(`dialog shows format ${await pfSelectValue('a4')}, page has ${before.format}`);
			if ((await pfSelectValue('landscape')) !== before.orientation) problems.push('dialog shows the wrong orientation');
			if ((await pfSelectValue('grid')) !== before.background) problems.push(`dialog shows background ${await pfSelectValue('grid')}, page has ${before.background}`);

			// SUSPECT: closing with Escape must not change the page
			await pfSelect('grid', newBg);
			await esc();
			await sleep(300);
			const afterEsc = (await pfPages())[0];
			if (afterEsc.background !== before.background) {
				problems.push(`closing the dialog without Apply still changed the background to ${afterEsc.background}`);
				await ev(`__fc.v().engine.getPages()[0].background=${pfJs(before.background)}; true`);
			}

			// now really change it
			await ev(`__fc.click('Page settings')`);
			await pfMenuClick('Change format & background');
			await pfUntil(`!!document.querySelector('.modal select')`);
			await pfSelect('a4', newFormat);
			await pfSelect('landscape', newOrient);
			await pfSelect('grid', newBg);
			if (!(await pfClick(pfModalButtonJs('Apply')))) return [...problems, 'no "Apply" button'].join('; ');
			await sleep(900);
			const p1 = (await pfPages())[0];
			if (p1.format !== newFormat) problems.push(`format ${p1.format}, chose ${newFormat}`);
			if (p1.orientation !== newOrient) problems.push(`orientation ${p1.orientation}, chose ${newOrient}`);
			if (p1.background !== newBg) problems.push(`background ${p1.background}, chose ${newBg}`);
			const dims1 = await pfDims(0);
			if ((newOrient === 'landscape') !== (dims1.w > dims1.h)) problems.push(`page is drawn ${dims1.w}x${dims1.h} but orientation is ${newOrient}`);
			if (Math.abs(dims1.styleW - dims1.w) > 1) problems.push('page element width does not follow the new size');
			if (newFormat === 'a5' && !(dims1.w * dims1.h < dims0.w * dims0.h) && before.format === 'a4') problems.push(`A5 page (${dims1.w}x${dims1.h}) is not smaller than A4 (${dims0.w}x${dims0.h})`);
			if (newFormat === 'a3' && before.format === 'a4' && !(dims1.w * dims1.h > dims0.w * dims0.h)) problems.push('A3 page is not larger than A4');
			if ((await pfPixels(0)) === hash0) problems.push('the page looks the same after changing format and background');
			const card1 = (await pfCards()).find((c) => c.id === first.id);
			if (!card1 || card1.format !== newFormat.toUpperCase()) problems.push(`sidebar card shows format "${card1?.format}", expected ${newFormat.toUpperCase()}`);

			// 2. sidebar card: "Change format & background", back to the original values
			if (!(await pfClick(pfCardBtnJs(first.id, 'Change format & background')))) return [...problems, 'no "Change format & background" button on the card'].join('; ');
			if (!(await pfUntil(`!!document.querySelector('.modal select')`))) return [...problems, 'the card button opened no dialog'].join('; ');
			await pfSelect('a4', before.format);
			await pfSelect('landscape', before.orientation);
			await pfSelect('grid', before.background);
			await pfClick(pfModalButtonJs('Apply'));
			await sleep(900);
			const p2 = (await pfPages())[0];
			if (p2.format !== before.format || p2.orientation !== before.orientation || p2.background !== before.background) problems.push(`card dialog did not restore the page (${p2.format}/${p2.orientation}/${p2.background})`);
			const dims2 = await pfDims(0);
			if (Math.abs(dims2.w - dims0.w) > 1 || Math.abs(dims2.h - dims0.h) > 1) problems.push(`page size ${dims2.w}x${dims2.h} after restoring, was ${dims0.w}x${dims0.h}`);
			if ((await pfPixels(0)) !== hash0) problems.push('the restored page does not look like the original');
			return problems.length ? problems.join('; ') : null;
		} finally {
			// make sure the page has its old settings even if a check threw
			await ev(`(()=>{ const p=__fc.v().engine.getPages()[0]; p.format=${pfJs(before.format)}; p.orientation=${pfJs(before.orientation)}; p.background=${pfJs(before.background)}; __demo.pc(0).updateDimensions(); return true })()`).catch(() => undefined);
			await pfSidebarBack(sb);
		}
	});

	await step('new pages use the default page settings', async () => {
		await pfEnsurePath();
		const problems = [];
		const was = await ev(`(()=>{ const st=app.plugins.plugins.betternotebooks.settings; return { f: st.defaultPageFormat, o: st.defaultOrientation, b: st.defaultBackground } })()`);
		const baseIds = (await pfPages()).map((p) => p.id);
		const lastBefore = (await pfPages()).at(-1);
		if (lastBefore.pdf) return 'setup: the last page is a PDF page, which would give new pages its size';
		const newF = was.f === 'a5' ? 'a3' : 'a5';
		const newO = was.o === 'landscape' ? 'portrait' : 'landscape';
		const newB = was.b === 'dotted' ? 'grid' : 'dotted';
		try {
			if (!(await ev(`__fc.click('Page settings')`))) return 'no "Page settings" button';
			if (!(await pfMenuClick('Default page format'))) return 'no "Default page format..." entry in the page settings menu';
			if (!(await pfUntil(`!!document.querySelector('.modal select')`))) return 'the default page dialog did not open';
			// it shows the current defaults
			const shown = { f: await pfSelectValue('a4'), o: await pfSelectValue('landscape'), b: await pfSelectValue('grid') };
			if (shown.f !== was.f || shown.o !== was.o || shown.b !== was.b) problems.push(`dialog shows ${shown.f}/${shown.o}/${shown.b}, settings are ${was.f}/${was.o}/${was.b}`);
			await pfSelect('a4', newF);
			await pfSelect('landscape', newO);
			await pfSelect('grid', newB);
			await sleep(300);
			if (!(await pfClick(pfModalButtonJs('Done')))) return [...problems, 'no "Done" button'].join('; ');
			await sleep(600);
			const now = await ev(`(()=>{ const st=app.plugins.plugins.betternotebooks.settings; return { f: st.defaultPageFormat, o: st.defaultOrientation, b: st.defaultBackground } })()`);
			if (now.f !== newF || now.o !== newO || now.b !== newB) problems.push(`settings are ${now.f}/${now.o}/${now.b} after Done, chose ${newF}/${newO}/${newB}`);
			const disk = await ev(`(async()=>{ try { return JSON.parse(await app.vault.adapter.read(app.vault.configDir + '/plugins/betternotebooks/data.json')) } catch (e) { return null } })()`);
			if (!disk || disk.defaultBackground !== newB || disk.defaultPageFormat !== newF) problems.push('the new defaults were not written to the plugin data file');
			const addTitle = await ev(`[...document.querySelectorAll('.betternotebook-toolbar button[title^="Add new page"]')].map(b=>b.title).join(' | ')`);
			if (!addTitle.includes(newF.toUpperCase())) problems.push(`the toolbar button "${addTitle}" does not name the new default ${newF.toUpperCase()}`);

			await ev(`__fc.click('Add new page')`);
			await sleep(800);
			const pages = await pfPages();
			const added = pages.find((p) => !baseIds.includes(p.id));
			if (!added) return [...problems, 'adding a page did nothing'].join('; ');
			if (added.format !== newF) problems.push(`new page format ${added.format}, default ${newF}`);
			if (added.orientation !== newO) problems.push(`new page orientation ${added.orientation}, default ${newO}`);
			if (added.background !== newB) problems.push(`new page background ${added.background}, default ${newB}`);
			const idx = pages.indexOf(added);
			const dims = await pfDims(idx);
			if ((newO === 'landscape') !== (dims.w > dims.h)) problems.push(`new page is drawn ${dims.w}x${dims.h}, default orientation ${newO}`);
			return problems.length ? problems.join('; ') : null;
		} finally {
			const nowPages = await pfPages().catch(() => []);
			for (const p of nowPages.filter((p) => !baseIds.includes(p.id))) await ev(`__fc.v().deletePage(${pfJs(p.id)}); true`).catch(() => undefined);
			await ev(`(async()=>{ const pl=app.plugins.plugins.betternotebooks; pl.settings.defaultPageFormat=${pfJs(was.f)}; pl.settings.defaultOrientation=${pfJs(was.o)}; pl.settings.defaultBackground=${pfJs(was.b)}; await pl.saveSettings(); __fc.v().renderToolbar(); return true })()`).catch(() => undefined);
			await sleep(400);
		}
	});

	await step('sidebar topics and search filter', async () => {
		await pfEnsurePath();
		const problems = [];
		const sb = await pfSidebar();
		const baseIds = (await pfPages()).map((p) => p.id);
		const TOPIC = 'FC Topic';
		let origGroup = null;
		try {
			if (!sb.now) return 'the sidebar did not open';
			if (baseIds.length < 2) {
				await ev(`__fc.click('Add new page')`);
				await sleep(700);
			}
			const pages = await pfPages();
			const [p1] = pages;
			origGroup = p1.group;
			await pfClickCard(p1.id);
			await sleep(800);

			// assign a new topic through the badge menu
			const badgeJs = `${pfCardJs(p1.id)}.querySelector('.betternotebook-badge[title="Assign topic / group"]')`;
			if (!(await pfClick(badgeJs))) return 'no "Assign topic / group" badge on the page card';
			if (!(await pfMenuClick('+ Create new group'))) return 'no "+ Create new group..." entry in the topic menu';
			const h = await pfUntil(`document.querySelector('.modal h3')?.textContent`, 3000);
			if (h !== 'Create new group') problems.push(`topic dialog is titled "${h}"`);
			if (!(await pfPrompt(TOPIC))) return [...problems, 'topic dialog did not accept the name'].join('; ');
			if (!(await pfUntil(`__fc.v().engine.getPages()[0].group===${pfJs(TOPIC)}`))) return [...problems, `page 1 topic is "${(await pfPages())[0].group}", expected ${TOPIC}`].join('; ');
			let cards = await pfCards();
			if (cards[0].group !== TOPIC) problems.push(`card 1 shows topic "${cards[0].group}"`);

			// filter by topic through the search box dropdown
			await pfClick(`document.querySelector('.betternotebook-sidebar .betternotebook-search-input')`);
			await sleep(300);
			const itemJs = `[...document.querySelectorAll('.betternotebook-suggestion-item')].find(i=>i.textContent.startsWith(${pfJs(TOPIC)}))`;
			if (!(await pfClick(itemJs))) return [...problems, `the topic ${TOPIC} is not offered in the filter list`].join('; ');
			await sleep(400);
			cards = await pfCards();
			if (cards.length !== 1 || cards[0].id !== p1.id) problems.push(`topic filter shows ${cards.length} cards, expected only page 1`);
			const badge = await ev(`document.querySelector('.betternotebook-active-filter-badge')?.textContent ?? ''`);
			if (!badge.includes(TOPIC)) problems.push(`filter badge "${badge}" does not name the topic`);
			// clear filter
			if (!(await pfClick(`document.querySelector('.betternotebook-clear-filter-btn')`))) problems.push('no clear-filter button on the filter badge');
			await sleep(400);
			cards = await pfCards();
			if (cards.length !== pages.length) problems.push(`after clearing the filter ${cards.length} cards, expected ${pages.length}`);
			if (await ev(`!!document.querySelector('.betternotebook-active-filter-badge')`)) problems.push('the filter badge stays after clearing');

			// search box narrows the list
			const search = async (text) => {
				await pfType('.betternotebook-sidebar .betternotebook-search-input', text);
				await sleep(400);
				return pfCards();
			};
			const pageTwo = pages[1];
			cards = await search(`page ${pageTwo.n}`);
			if (!cards.some((c) => c.id === pageTwo.id) || cards.some((c) => c.id === p1.id)) problems.push(`search "page ${pageTwo.n}" shows ${cards.map((c) => c.title.trim()).join(', ')}`);
			cards = await search(TOPIC.toLowerCase());
			if (cards.length !== 1 || cards[0].id !== p1.id) problems.push(`search for the topic name shows ${cards.length} cards, expected page 1`);
			cards = await search('zzzz no such page');
			if (cards.length !== 0) problems.push('a search without matches still lists pages');
			if (!(await ev(`(document.querySelector('.betternotebook-empty-state')?.textContent ?? '').includes('No matching pages found')`))) problems.push('no "No matching pages found." text for an empty result');
			cards = await search('');
			if (cards.length !== pages.length) problems.push(`clearing the search leaves ${cards.length} of ${pages.length} cards`);

			// remove the topic through the badge menu
			await pfClick(badgeJs);
			if (!(await pfMenuClick('Remove group'))) return [...problems, 'no "Remove group" entry for a page with a topic'].join('; ');
			await sleep(500);
			const p1b = (await pfPages())[0];
			if (p1b.group) problems.push(`the page still has topic "${p1b.group}" after "Remove group"`);
			cards = await pfCards();
			if (cards[0].group === TOPIC) problems.push('the card still shows the removed topic');
			return problems.length ? problems.join('; ') : null;
		} finally {
			await ev(`(()=>{ document.querySelector('.betternotebook-sidebar .betternotebook-search-input').value=''; document.querySelector('.betternotebook-sidebar .betternotebook-search-input').dispatchEvent(new Event('input',{bubbles:true})); return true })()`).catch(() => undefined);
			await ev(`document.querySelector('.betternotebook-clear-filter-btn')?.click(); true`).catch(() => undefined);
			const now = await pfPages().catch(() => []);
			for (const p of now.filter((p) => !baseIds.includes(p.id))) await ev(`__fc.v().deletePage(${pfJs(p.id)}); true`).catch(() => undefined);
			// give the first page its old topic back and drop the test topic from the notebook
			await ev(`(()=>{ const v=__fc.v(); const e=v.engine; const p=e.getPages()[0]; if (p) e.setPageGroup(p.id, ${pfJs(origGroup ?? '')}); const d=e.getDocument(); if (d.groups) d.groups=d.groups.filter(g=>g!==${pfJs(TOPIC)}); v.sidebar.refresh(); v.scheduleSave(); return true })()`).catch(() => undefined);
			await pfSidebarBack(sb);
		}
	});

	// ---------------------------------------------------------------- notebooks and folders

	await step('notebooks: create, rename and switch', async () => {
		await pfEnsurePath();
		const problems = [];
		const dir = PATH.slice(0, PATH.lastIndexOf('/'));
		const A = 'FC nb alpha', A2 = 'FC nb alpha renamed', B = 'FC nb beta';
		const pathOf = (n) => `${dir}/${n}.bnp`;
		const throwaway = NAME;
		const exists = (p) => ev(`!!app.vault.getAbstractFileByPath(${pfJs(p)})`);
		const curPath = () => ev(`__demo.view()?.file?.path ?? null`);
		const selTitle = () => ev(`document.querySelector('.betternotebook-notebook-selector-btn[title="Switch or manage notebook"] .betternotebook-notebook-title')?.textContent ?? ''`);
		const openNbMenu = async () => {
			await pfClick(`document.querySelector('.betternotebook-notebook-selector-btn[title="Switch or manage notebook"]')`);
			return pfUntil(`!!(${pfMenuItemJs('Create new notebook')})`, 4000);
		};
		const switchTo = async (name) => {
			if (!(await openNbMenu())) return false;
			const ok = await pfClick(`[...document.querySelectorAll('.menu .menu-item')].find(i=>(i.querySelector('.menu-item-title')?.textContent ?? '').replace('✓','').trim()===${pfJs(name)})`);
			if (!ok) {
				await esc();
				return false;
			}
			return pfUntil(`__demo.view()?.file?.basename===${pfJs(name)}`, 4000);
		};
		const nbCount = () => ev(`app.vault.getFiles().filter(f=>f.extension==='bnp').length`);
		const before = new Set(await ev(`app.vault.getFiles().filter(f=>f.extension==='bnp').map(f=>f.path)`));
		const pages0 = await ev(`__fc.pages()`);
		try {
			// 1. create through the menu and the prompt dialog
			if (!(await openNbMenu())) return 'the notebook menu has no "Create new notebook..." entry';
			await pfMenuClick('Create new notebook');
			if (!(await pfUntil(`!!document.querySelector('.modal input[type=text]')`))) return 'no name dialog after "Create new notebook..."';
			const dlg = await ev(`({ title: document.querySelector('.modal h3')?.textContent ?? '', ph: document.querySelector('.modal input[type=text]')?.placeholder ?? '' })`);
			if (dlg.title !== 'Create new notebook') problems.push(`name dialog is titled "${dlg.title}"`);
			// SUSPECT: German suggested name in the English UI
			if (/neues notizbuch/i.test(dlg.ph)) problems.push(`the name dialog suggests "${dlg.ph}" (German)`);
			await pfPrompt(A);
			if (!(await pfUntil(`__demo.view()?.file?.path===${pfJs(pathOf(A))}`, 5000))) return [...problems, `after creating "${A}" the view shows ${await curPath()}`].join('; ');
			await sleep(600);
			if (!(await exists(pathOf(A)))) problems.push(`file ${pathOf(A)} was not created`);
			if ((await selTitle()) !== A) problems.push(`notebook button shows "${await selTitle()}", expected "${A}"`);
			if ((await ev(`__fc.pages()`)) !== 1) problems.push('a new notebook should start with one page');
			if (!(await exists(PATH))) problems.push('creating a notebook removed the old one');

			// 2. rename it
			if (!(await openNbMenu())) return [...problems, 'notebook menu did not open'].join('; ');
			if (!(await pfMenuClick('Rename notebook'))) return [...problems, 'no "Rename notebook..." entry'].join('; ');
			if (!(await pfUntil(`!!document.querySelector('.modal input[type=text]')`))) return [...problems, 'no rename dialog'].join('; ');
			const rd = await ev(`({ title: document.querySelector('.modal h3')?.textContent ?? '', val: document.querySelector('.modal input[type=text]')?.value ?? '' })`);
			// SUSPECT: dialog is titled "Rename page"
			if (/page/i.test(rd.title)) problems.push(`the rename dialog is titled "${rd.title}" (that is for a page, not a notebook)`);
			if (rd.val !== A) problems.push(`the rename dialog starts with "${rd.val}", the notebook is called "${A}"`);
			await pfPrompt(A2);
			if (!(await pfUntil(`__demo.view()?.file?.path===${pfJs(pathOf(A2))}`, 5000))) return [...problems, `after renaming the view shows ${await curPath()}`].join('; ');
			await sleep(500);
			if (await exists(pathOf(A))) problems.push('the old file name still exists after renaming');
			if (!(await exists(pathOf(A2)))) problems.push('the renamed file does not exist');
			if ((await selTitle()) !== A2) problems.push(`notebook button shows "${await selTitle()}" after renaming`);
			const tab = await ev(`__fc.v().leaf.tabHeaderInnerTitleEl?.textContent ?? ''`);
			if (tab !== A2) problems.push(`tab title "${tab}" after renaming`);

			// 3. switch back and forth
			if (!(await switchTo(throwaway))) return [...problems, `could not switch to "${throwaway}" through the menu`].join('; ');
			if ((await curPath()) !== PATH) problems.push(`switching shows ${await curPath()}, expected ${PATH}`);
			if ((await selTitle()) !== throwaway) problems.push(`notebook button shows "${await selTitle()}" after switching`);
			if ((await ev(`__fc.pages()`)) !== pages0) problems.push(`"${throwaway}" shows ${await ev('__fc.pages()')} pages after switching, had ${pages0}`);
			if (!(await switchTo(A2))) return [...problems, `could not switch to "${A2}"`].join('; ');
			if ((await curPath()) !== pathOf(A2)) problems.push('switching back to the renamed notebook failed');
			// the menu lists the notebooks of this folder, marks the open one
			await openNbMenu();
			const listed = await ev(`[...document.querySelectorAll('.menu .menu-item')].map(i=>(i.querySelector('.menu-item-title')?.textContent ?? '').trim())`);
			await esc();
			if (!listed.some((x) => x.startsWith('✓') && x.includes(A2))) problems.push(`the open notebook is not ticked in the menu (${listed.join(' | ')})`);
			if (!listed.some((x) => x.includes(throwaway))) problems.push(`"${throwaway}" is not listed in the menu`);

			// 4. commands
			await command('create-new-notebook');
			if (!(await pfUntil(`!!document.querySelector('.modal input[type=text]')`, 4000))) return [...problems, 'command "Create new notebook" opened no name dialog'].join('; ');
			await pfPrompt(B);
			if (!(await pfUntil(`__demo.view()?.file?.path===${pfJs(pathOf(B))}`, 5000))) return [...problems, `command "Create new notebook" did not open "${B}" (shows ${await curPath()})`].join('; ');
			if (!(await exists(pathOf(B)))) problems.push('command "Create new notebook" created no file');

			// "Open notebook from vault": from another notebook, it must bring a notebook of the vault up
			await switchTo(throwaway);
			await command('open-notebook-file');
			await sleep(1200);
			if (await ev(`!!document.querySelector('.prompt, .suggestion-container')`)) {
				await pfClick(`[...document.querySelectorAll('.suggestion-item')].find(i=>i.textContent.includes(${pfJs(B)})) ?? document.querySelector('.suggestion-item')`);
				await sleep(800);
			} else {
				// SUSPECT: no list to choose from, the command silently picks the newest notebook
				problems.push('command "Open notebook from vault" shows no list to choose from; it opens the newest notebook by itself');
			}
			const opened = await curPath();
			if (opened === PATH || !opened?.endsWith('.bnp')) problems.push(`command "Open notebook from vault" left "${opened}" open`);

			// "Open drawing view": with a notebook open it only brings it forward, no new tab
			const leaves0 = await ev(`app.workspace.getLeavesOfType('drawing-view').length`);
			await command('open-drawing-view');
			await sleep(800);
			const leaves1 = await ev(`app.workspace.getLeavesOfType('drawing-view').length`);
			if (leaves1 !== leaves0) problems.push(`"Open drawing view" changed the number of notebook tabs ${leaves0} -> ${leaves1}`);
			// and with none open it opens one, without creating notebooks
			const nb0 = await nbCount();
			await ev(`app.workspace.getLeavesOfType('drawing-view').forEach(l=>l.detach()); true`);
			await sleep(600);
			if (await ev(`app.workspace.getLeavesOfType('drawing-view').length`)) problems.push('setup: could not close the notebook tabs');
			await command('open-drawing-view');
			if (!(await pfUntil(`app.workspace.getLeavesOfType('drawing-view').length===1 && !!app.workspace.getLeavesOfType('drawing-view')[0].view.file`, 5000))) problems.push('"Open drawing view" opened no notebook when none was open');
			await sleep(800);
			if ((await nbCount()) !== nb0) problems.push(`"Open drawing view" changed the number of notebooks ${nb0} -> ${await nbCount()}`);
			await install(s);
			await ev(HELPERS);

			// 5. delete the two new notebooks through the menu and the confirm dialog
			for (const name of [B, A2]) {
				if ((await ev(`__demo.view()?.file?.basename ?? ''`)) !== name && !(await switchTo(name))) {
					problems.push(`could not open "${name}" to delete it`);
					continue;
				}
				if (!(await openNbMenu())) {
					problems.push('notebook menu did not open for delete');
					continue;
				}
				if (!(await pfMenuClick('Delete notebook'))) {
					problems.push('no "Delete notebook..." entry');
					continue;
				}
				if (!(await pfUntil(`!!document.querySelector('.modal .mod-warning')`, 3000))) {
					problems.push('no confirm dialog for deleting a notebook');
					continue;
				}
				const q = await ev(`document.querySelector('.modal h3')?.textContent ?? ''`);
				if (!q.includes(name)) problems.push(`the delete question "${q}" does not name "${name}"`);
				await pfClick(`document.querySelector('.modal .mod-warning')`);
				if (!(await pfUntil(`!app.vault.getAbstractFileByPath(${pfJs(pathOf(name))})`, 5000))) problems.push(`"${name}" still exists after confirming the delete`);
				await sleep(800);
				const nowOpen = await curPath();
				if (!nowOpen || nowOpen === pathOf(name)) problems.push(`after deleting "${name}" the view shows ${nowOpen}`);
			}
			// back to the throwaway notebook through the menu
			if ((await ev(`__demo.view()?.file?.path ?? ''`)) !== PATH && !(await switchTo(throwaway))) problems.push(`could not return to "${throwaway}"`);
			return problems.length ? problems.join('; ') : null;
		} finally {
			// remove whatever is left of this test, then show the throwaway notebook again
			await ev(`(async()=>{ const keep=new Set(${pfJs([...before])}); for (const f of app.vault.getFiles()) if (f.extension==='bnp' && !keep.has(f.path) && f.basename.startsWith('FC nb ')) await app.vault.delete(f); return true })()`).catch(() => undefined);
			await pfShowPath();
		}
	});

	await step('folders: switch subject', async () => {
		await pfEnsurePath();
		const problems = [];
		const dir = PATH.slice(0, PATH.lastIndexOf('/'));
		let temp = null;
		const folderBtn = `document.querySelector('.betternotebook-folder-selector-btn[title="Choose folder"]')`;
		const folderTitle = () => ev(`document.querySelector('.betternotebook-folder-selector-btn .betternotebook-notebook-title')?.textContent ?? ''`);
		const parentPath = () => ev(`__demo.view()?.file?.parent?.path ?? null`);
		const pickFolder = async (label) => {
			await pfClick(folderBtn);
			if (!(await pfUntil(`!!(${pfMenuItemJs('New folder')})`, 4000))) return false;
			const ok = await pfClick(`[...document.querySelectorAll('.menu .menu-item')].find(i=>(i.querySelector('.menu-item-title')?.textContent ?? '').replace('✓','').trim()===${pfJs(label)})`);
			if (!ok) await esc();
			return ok;
		};
		try {
			const startLabel = await folderTitle();
			// a subfolder of the notebooks folder that holds notebooks
			let target = await ev(`(()=>{ const root=app.vault.getAbstractFileByPath(${pfJs(dir)}); const c=root.children.find(c=>c.children && !c.name.startsWith('.') && c.children.some(f=>f.extension==='bnp')); return c ? { path: c.path, name: c.name, nbs: c.children.filter(f=>f.extension==='bnp').map(f=>f.basename) } : null })()`);
			if (!target) {
				temp = `${dir}/FC subject (temporary)`;
				await ev(`(async()=>{ await app.vault.createFolder(${pfJs(temp)}); await app.vault.create(${pfJs(temp + '/FC subject notebook.bnp')}, ''); return true })()`);
				await sleep(500);
				target = { path: temp, name: 'FC subject (temporary)', nbs: ['FC subject notebook'] };
			}
			// open the folder list: the current folder is ticked, the subject folder is offered
			await pfClick(folderBtn);
			if (!(await pfUntil(`!!(${pfMenuItemJs('New folder')})`, 4000))) return 'the folder menu did not open';
			const items = await ev(`[...document.querySelectorAll('.menu .menu-item')].map(i=>(i.querySelector('.menu-item-title')?.textContent ?? '').trim())`);
			await esc();
			if (!items.some((x) => x.startsWith('✓') && x.includes(startLabel))) problems.push(`the open folder "${startLabel}" is not ticked (${items.join(' | ')})`);
			if (!items.some((x) => x.replace('✓', '').trim() === target.name)) return [...problems, `folder "${target.name}" is not offered (${items.join(' | ')})`].join('; ');

			if (!(await pickFolder(target.name))) return [...problems, `could not choose "${target.name}"`].join('; ');
			if (!(await pfUntil(`__demo.view()?.file?.parent?.path===${pfJs(target.path)}`, 5000))) return [...problems, `after choosing "${target.name}" the open notebook is in ${await parentPath()}, expected ${target.path}`].join('; ');
			await sleep(600);
			if ((await folderTitle()) !== target.name) problems.push(`folder button shows "${await folderTitle()}", expected "${target.name}"`);
			// the notebook menu now lists this folder's notebooks only
			await pfClick(`document.querySelector('.betternotebook-notebook-selector-btn[title="Switch or manage notebook"]')`);
			await pfUntil(`!!(${pfMenuItemJs('Create new notebook')})`, 4000);
			const nbItems = await ev(`[...document.querySelectorAll('.menu .menu-item')].map(i=>(i.querySelector('.menu-item-title')?.textContent ?? '').replace('✓','').trim())`);
			await esc();
			for (const nb of target.nbs) if (!nbItems.includes(nb)) problems.push(`notebook "${nb}" of the folder is not listed (${nbItems.join(' | ')})`);
			if (nbItems.includes(NAME)) problems.push(`"${NAME}" from the other folder is listed under "${target.name}"`);

			// back to the first folder
			if (!(await pickFolder(startLabel))) return [...problems, `could not choose "${startLabel}" again`].join('; ');
			if (!(await pfUntil(`__demo.view()?.file?.parent?.path===${pfJs(dir)}`, 5000))) problems.push(`choosing "${startLabel}" shows ${await parentPath()}, expected ${dir}`);
			if ((await folderTitle()) !== startLabel) problems.push(`folder button shows "${await folderTitle()}" after returning`);
			return problems.length ? problems.join('; ') : null;
		} finally {
			await ev(`document.querySelector('.menu')?.remove(); true`).catch(() => undefined);
			await pfShowPath();
			if (temp) await ev(`(async()=>{ const f=app.vault.getAbstractFileByPath(${pfJs(temp)}); if (f) await app.vault.delete(f, true); return true })()`).catch(() => undefined);
		}
	});

	await step('renaming the notebook file keeps the view working', async () => {
		await pfEnsurePath();
		const problems = [];
		const NEW = `${PATH.slice(0, PATH.lastIndexOf('/'))}/Function check renamed (temp).bnp`;
		const newBase = 'Function check renamed (temp)';
		const rename = (from, to) => ev(`(async()=>{ const f=app.vault.getAbstractFileByPath(${pfJs(from)}); await app.fileManager.renameFile(f, ${pfJs(to)}); return true })()`);
		const onDisk = (p) => ev(`(async()=>{ const f=app.vault.getAbstractFileByPath(${pfJs(p)}); if(!f) return null; return JSON.parse(await app.vault.read(f)).pages[0].strokes.length })()`);
		const strokes0 = await ev(`__fc.page(0).strokes.length`);
		try {
			await rename(PATH, NEW);
			if (!(await pfUntil(`__demo.view()?.file?.path===${pfJs(NEW)}`, 4000))) return `the view still has ${await ev('__demo.view()?.file?.path')} after renaming`;
			await sleep(600);
			const sel = await ev(`document.querySelector('.betternotebook-notebook-selector-btn[title="Switch or manage notebook"] .betternotebook-notebook-title')?.textContent ?? ''`);
			if (sel !== newBase) problems.push(`notebook button shows "${sel}", expected "${newBase}"`);
			const tab = await ev(`__fc.v().leaf.tabHeaderInnerTitleEl?.textContent ?? ''`);
			if (tab !== newBase) problems.push(`tab title "${tab}", expected "${newBase}"`);
			if ((await ev(`__demo.view().getDisplayText()`)) !== newBase) problems.push('the view title is not the new name');
			if (!(await ev(`app.plugins.plugins.betternotebooks.settings.lastActiveNotebookPath===${pfJs(NEW)}`))) problems.push('the "last notebook" setting still points to the old path');
			// drawing and saving still work, into the new file
			await selectToolByButton('pen');
			await ev(`__fc.draw(__fc.line(120, 760, 320, 760))`);
			if ((await ev(`__fc.page(0).strokes.length`)) !== strokes0 + 1) problems.push('drawing after the rename added no stroke');
			await ev(`__fc.click('Save now')`);
			await sleep(900);
			if ((await onDisk(NEW)) !== strokes0 + 1) problems.push(`the new file has ${await onDisk(NEW)} strokes, expected ${strokes0 + 1}`);
			if (await ev(`!!app.vault.getAbstractFileByPath(${pfJs(PATH)})`)) problems.push('saving re-created the old file name');
			// back to the old name
			await rename(NEW, PATH);
			if (!(await pfUntil(`__demo.view()?.file?.path===${pfJs(PATH)}`, 4000))) problems.push('the view did not follow the rename back');
			await sleep(500);
			const sel2 = await ev(`document.querySelector('.betternotebook-notebook-selector-btn[title="Switch or manage notebook"] .betternotebook-notebook-title')?.textContent ?? ''`);
			if (sel2 !== NAME) problems.push(`notebook button shows "${sel2}" after renaming back`);
			await pfCleanStrokes(0, strokes0);
			await ev(`__fc.click('Save now')`);
			await sleep(900);
			if ((await onDisk(PATH)) !== strokes0) problems.push(`${PATH} has ${await onDisk(PATH)} strokes at the end, expected ${strokes0}`);
			return problems.length ? problems.join('; ') : null;
		} finally {
			const stray = await ev(`(!!app.vault.getAbstractFileByPath(${pfJs(NEW)})) && !app.vault.getAbstractFileByPath(${pfJs(PATH)})`).catch(() => false);
			if (stray) await rename(NEW, PATH).catch(() => undefined);
			await pfEnsurePath();
		}
	});

	// ---------------------------------------------------------------- export, PDF, embeds

	await step('export writes a file', async () => {
		await pfEnsurePath();
		const problems = [];
		const api = await ev(`(()=>{ try { return window.require?.('electron')?.remote ? 'dialog' : 'vault' } catch (e) { return 'vault' } })()`);
		const vaultFiles = () => ev(`app.vault.getFiles().map(f=>f.path)`);
		const created = [];
		const tmpFiles = [];
		const exportAs = async (format, pageChoice) => {
			const before = new Set(await vaultFiles());
			if (api === 'dialog') {
				const ok = await ev(`(()=>{ const r=window.require('electron').remote; const orig=r.dialog.showSaveDialog; window.__fcOrigDialog=orig; try { r.dialog.showSaveDialog = async (o)=>({ canceled:false, filePath: window.require('os').tmpdir() + '/fc-export-test.' + o.filters[0].extensions[0] }); return r.dialog.showSaveDialog !== orig } catch (e) { return false } })()`);
				if (!ok) return { skipped: 'the native save dialog cannot be replaced from the test' };
			}
			try {
				await pfClick(`document.querySelector('.betternotebook-notebook-selector-btn[title="Switch or manage notebook"]')`);
				if (!(await pfMenuClick('Export as PDF or image'))) return { error: 'no "Export as PDF or image..." entry in the notebook menu' };
				if (!(await pfUntil(`!!document.querySelector('.modal select')`, 3000))) return { error: 'the export dialog did not open' };
				if (!(await pfSelect('png', format))) return { error: 'no file format dropdown' };
				if (!(await pfSelect('current', pageChoice))) return { error: 'no pages dropdown' };
				if (!(await pfClick(pfModalButtonJs('Export')))) return { error: 'no "Export" button' };
				if (api === 'dialog') {
					const path = await pfUntil(`(()=>{ const fs=window.require('fs'); const p=window.require('os').tmpdir()+'/fc-export-test.${format}'; return fs.existsSync(p) && fs.statSync(p).size>0 ? p : false })()`, 25000);
					if (!path) return { error: `no ${format} file was written to the chosen place` };
					tmpFiles.push(path);
					const head = await ev(`Array.from(window.require('fs').readFileSync(${pfJs(path)}).subarray(0,8))`);
					const size = await ev(`window.require('fs').statSync(${pfJs(path)}).size`);
					return { head, size, where: path };
				}
				const found = await pfUntil(`(async()=>{ const had=new Set(${pfJs([...before])}); const f=app.vault.getFiles().find(f=>!had.has(f.path) && f.extension===${pfJs(format)}); return f ? f.path : false })()`, 25000);
				if (!found) return { error: `no ${format} file appeared in the vault` };
				created.push(found);
				await sleep(500);
				const head = await ev(`(async()=>{ const b=await app.vault.adapter.readBinary(${pfJs(found)}); return Array.from(new Uint8Array(b).subarray(0,8)) })()`);
				const size = await ev(`app.vault.getAbstractFileByPath(${pfJs(found)}).stat.size`);
				return { head, size, where: found };
			} finally {
				if (api === 'dialog') await ev(`(()=>{ const r=window.require('electron').remote; if (window.__fcOrigDialog) r.dialog.showSaveDialog = window.__fcOrigDialog; return true })()`).catch(() => undefined);
			}
		};
		try {
			const pdf = await exportAs('pdf', 'all');
			if (pdf.skipped) return pdf.skipped;
			if (pdf.error) problems.push(`PDF: ${pdf.error}`);
			else {
				if (String.fromCharCode(...pdf.head.slice(0, 5)) !== '%PDF-') problems.push(`PDF export ${pdf.where} does not start with %PDF-`);
				if (pdf.size < 500) problems.push(`PDF export is only ${pdf.size} bytes`);
			}
			await sleep(500);
			const png = await exportAs('png', 'current');
			if (png.skipped) return png.skipped;
			if (png.error) problems.push(`PNG: ${png.error}`);
			else {
				if (png.head.slice(0, 4).join() !== '137,80,78,71') problems.push(`PNG export ${png.where} has no PNG signature`);
				if (png.size < 500) problems.push(`PNG export is only ${png.size} bytes`);
			}
			if (!(await pfNotice('Exported:'))) problems.push('no "Exported:" notice');
			return problems.length ? problems.join('; ') : null;
		} finally {
			await ev(`document.querySelectorAll('.notice').forEach(n=>n.remove()); true`).catch(() => undefined);
			for (const p of created) await ev(`(async()=>{ const f=app.vault.getAbstractFileByPath(${pfJs(p)}); if (f) await app.vault.delete(f); return true })()`).catch(() => undefined);
			for (const p of tmpFiles) await ev(`(()=>{ try { window.require('fs').unlinkSync(${pfJs(p)}) } catch (e) {} return true })()`).catch(() => undefined);
			// an export that wrote somewhere unexpected inside the vault
			await ev(`(async()=>{ for (const f of app.vault.getFiles()) if (/^Function check \\(temporary\\).*\\.(pdf|png)$/.test(f.name)) await app.vault.delete(f); return true })()`).catch(() => undefined);
			await pfEnsurePath();
		}
	});

	await step('pdf import adds its pages', async () => {
		await pfEnsurePath();
		const problems = [];
		const dir = PATH.slice(0, PATH.lastIndexOf('/'));
		const PDF = `${dir}/FC import (temp).pdf`;
		const NOTEBOOK = `${dir}/FC import (temp).bnp`;
		const baseIds = (await pfPages()).map((p) => p.id);
		const sb = await pfSidebar();
		const exp = { created: false, collapsed: false };
		try {
			// a tiny two-page PDF, written into the notebooks folder (so the import leaves it where it is)
			await ev(`(async()=>{
				let pdf='%PDF-1.4\\n'; const offs=[];
				const add=(body)=>{ offs.push(pdf.length); pdf+=(offs.length)+' 0 obj\\n'+body+'\\nendobj\\n'; };
				const content=(txt)=>{ const t='BT /F1 36 Tf 72 700 Td ('+txt+') Tj ET'; return '<< /Length '+t.length+' >>\\nstream\\n'+t+'\\nendstream'; };
				const page=(c)=>'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 7 0 R >> >> /Contents '+c+' 0 R >>';
				add('<< /Type /Catalog /Pages 2 0 R >>'); add('<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>');
				add(page(4)); add(content('First page')); add(page(6)); add(content('Second page'));
				add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
				const x=pdf.length;
				pdf+='xref\\n0 '+(offs.length+1)+'\\n0000000000 65535 f \\n'+offs.map(o=>String(o).padStart(10,'0')+' 00000 n \\n').join('')+'trailer\\n<< /Size '+(offs.length+1)+' /Root 1 0 R >>\\nstartxref\\n'+x+'\\n%%EOF\\n';
				await app.vault.createBinary(${pfJs(PDF)}, new TextEncoder().encode(pdf).buffer);
				return true })()`);
			await sleep(600);
			if (!(await ev(`!!app.vault.getAbstractFileByPath(${pfJs(PDF)})`))) return 'setup: could not create the test PDF';
			if (!sb.now) return 'the sidebar did not open';

			// 1. command "Import PDF": insert into this notebook
			const first = (await pfPages())[0];
			await pfClickCard(first.id);
			await sleep(900);
			await command('import-pdf');
			if (!(await pfUntil(`!!document.querySelector('.modal select')`, 4000))) return 'command "Import PDF" opened no dialog';
			if (!(await pfSelect('insert', 'insert'))) return 'no target dropdown ("Insert into this notebook") although a notebook is open';
			if (!(await pfClick(pfModalButtonJs('From the vault')))) return 'no "From the vault" button';
			if (!(await pfUntil(`!!document.querySelector('.prompt-input')`, 3000))) return 'the vault PDF picker did not open';
			await pfType('.prompt-input', 'FC import');
			if (!(await pfUntil(`!!document.querySelector('.suggestion-item')`, 3000))) return 'the picker lists no PDF';
			if (!(await pfClick(`[...document.querySelectorAll('.suggestion-item')].find(i=>i.textContent.includes('FC import (temp).pdf'))`))) return 'the test PDF is not offered by the picker';
			await sleep(400);
			const desc = await ev(`document.querySelector('.modal .setting-item-description')?.textContent ?? ''`);
			if (!desc.includes('FC import (temp).pdf')) problems.push(`the dialog shows "${desc}" as the chosen PDF`);
			if (!(await pfClick(pfModalButtonJs('Import')))) return [...problems, 'no "Import" button'].join('; ');
			if (!(await pfUntil(`__fc.pages()===${baseIds.length + 2}`, 15000))) return [...problems, `import: ${baseIds.length} -> ${await ev('__fc.pages()')} pages, expected +2`].join('; ');
			await sleep(600);
			const after = await pfPages();
			const added = after.filter((p) => !baseIds.includes(p.id));
			if (added.length !== 2) return [...problems, `${added.length} new pages`].join('; ');
			if (!added.every((p) => p.background === 'pdf' && p.pdf?.path === PDF)) problems.push(`new pages do not use the PDF as background (${added.map((p) => p.background + ':' + p.pdf?.path).join(', ')})`);
			if (added.map((p) => p.pdf?.page).join() !== '1,2') problems.push(`PDF pages ${added.map((p) => p.pdf?.page).join()}, expected 1,2`);
			const at = after.findIndex((p) => p.id === added[0].id);
			if (at !== 1) problems.push(`the PDF pages start at page ${at + 1}, expected right after the current page (2)`);
			const d = await pfDims(at);
			if (!(d.h > d.w) || Math.abs(d.h / d.w - 842 / 595) > 0.03) problems.push(`PDF page is drawn ${d.w}x${d.h}, the PDF is 595x842`);
			const cards = await pfCards();
			if (cards.length !== after.length) problems.push(`${cards.length} sidebar cards for ${after.length} pages`);
			// the PDF page is really painted behind the page
			await pfClickCard(added[0].id);
			await pfUntil(`(()=>{ const pc=__demo.pc(${at}); const b=pc.pdfSlot?.bitmap?.value; return !!b && b.width>0 })()`, 8000);
			const shown = await ev(`(()=>{ const pc=__demo.pc(${at}); const b=pc.pdfSlot?.bitmap?.value; return { ok: !!b && b.width>0, err: pc.pdfError ?? null } })()`);
			if (!shown.ok) problems.push(`the PDF page is not drawn${shown.err ? ' (' + shown.err + ')' : ''}`);
			for (const p of added) await ev(`__fc.v().deletePage(${pfJs(p.id)}); true`);
			await sleep(500);

			// 2. file menu entry on a PDF: "Annotate with BetterNoteBooks" makes a notebook of it
			const ex = await ev(`(async()=>{ let leaf=app.workspace.getLeavesOfType('file-explorer')[0]; const created=!leaf; const collapsed=app.workspace.leftSplit.collapsed; if (!leaf) { leaf=app.workspace.getLeftLeaf(false); await leaf.setViewState({type:'file-explorer'}); } app.workspace.leftSplit.expand(); await app.workspace.revealLeaf(leaf); window.__fcExp=leaf; leaf.view.revealInFolder?.(app.vault.getAbstractFileByPath(${pfJs(PDF)})); return { created, collapsed } })()`);
			exp.created = ex.created;
			exp.collapsed = ex.collapsed;
			const rowJs = `[...document.querySelectorAll('.nav-file-title')].find(e=>e.dataset.path===${pfJs(PDF)})`;
			if (!(await pfUntil(`!!(${rowJs})`, 4000))) return [...problems, 'UNSURE: the PDF row is not visible in the file explorer'].join('; ');
			await ev(`(()=>{ const el=${rowJs}; const r=el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:r.left+6,clientY:r.top+6,button:2})); return true })()`);
			if (!(await pfMenuClick('Annotate with BetterNoteBooks'))) return [...problems, 'no "Annotate with BetterNoteBooks" entry in the file menu of a PDF'].join('; ');
			if (!(await pfUntil(`!!document.querySelector('.modal select, .modal .mod-cta')`, 3000))) return [...problems, 'the entry opened no import dialog'].join('; ');
			const desc2 = await ev(`document.querySelector('.modal .setting-item-description')?.textContent ?? ''`);
			if (!desc2.includes('FC import (temp).pdf')) problems.push(`the dialog does not preselect the PDF (shows "${desc2}")`);
			await pfClick(pfModalButtonJs('Import'));
			if (!(await pfUntil(`app.workspace.getLeavesOfType('drawing-view').some(l=>l.view.file?.path===${pfJs(NOTEBOOK)})`, 15000))) return [...problems, `no notebook ${NOTEBOOK} was created and opened from the PDF`].join('; ');
			await sleep(800);
			const doc = await ev(`(async()=>{ const f=app.vault.getAbstractFileByPath(${pfJs(NOTEBOOK)}); const d=JSON.parse(await app.vault.read(f)); return d.pages.map(p=>({ bg:p.background, path:p.pdf?.path, page:p.pdf?.page })) })()`);
			if (doc.length !== 2 || !doc.every((p) => p.bg === 'pdf' && p.path === PDF)) problems.push(`the new notebook has pages ${JSON.stringify(doc)}, expected the 2 PDF pages`);
			return problems.length ? problems.join('; ') : null;
		} finally {
			await ev(`document.querySelector('.menu')?.remove(); true`).catch(() => undefined);
			await ev(`(async()=>{ const l=window.__fcExp; if (l && ${exp.created}) l.detach(); if (${exp.collapsed}) app.workspace.leftSplit.collapse(); window.__fcExp=null; return true })()`).catch(() => undefined);
			// drop the PDF pages if a check stopped early, the new notebook and the PDF
			await pfShowPath();
			await ev(`(()=>{ const v=__fc.v(); for (const p of v.engine.getPages()) if (p.background==='pdf' && p.pdf?.path===${pfJs(PDF)}) v.deletePage(p.id); return true })()`).catch(() => undefined);
			await ev(`(async()=>{ for (const p of [${pfJs(NOTEBOOK)}, ${pfJs(PDF)}]) { const f=app.vault.getAbstractFileByPath(p); if (f) await app.vault.delete(f); } return true })()`).catch(() => undefined);
			await pfSidebarBack(sb);
			await pfEnsurePath();
		}
	});

	await step('a page embedded in a note renders', async () => {
		await pfEnsurePath();
		const problems = [];
		const NOTE = 'FC embed note (temporary).md';
		const sb = await pfSidebar();
		const style0 = await ev(`(()=>{ const c=__fc.v().currentStyle; return { color: c.color, width: c.width } })()`);
		const s0 = await ev(`__fc.page(0).strokes.length`);
		let clipBefore = null;
		try {
			if (!sb.now) return 'the sidebar did not open';
			// a fat red stroke makes the page recognisable in the embed
			await pfClickCard((await pfPages())[0].id);
			await sleep(900);
			await selectToolByButton('pen');
			await ev(`(()=>{ const c=__fc.v().currentStyle; c.color='#ff0000'; c.width=14; return true })()`);
			await ev(`__fc.draw(__fc.line(100, 300, 450, 300))`);
			await ev(`__fc.click('Save now')`);
			await sleep(900);
			const dims = await pfDims(0);
			const firstId = (await pfPages())[0].id;

			// copy the embed link from the page card
			clipBefore = await ev(`(async()=>{ try { return await navigator.clipboard.readText() } catch (e) { return null } })()`);
			await ev(`(()=>{ const cb=navigator.clipboard; window.__fcClip=null; window.__fcClipOrig=cb.writeText.bind(cb); cb.writeText=(t)=>{ window.__fcClip=t; return window.__fcClipOrig(t) }; return true })()`);
			if (!(await pfClick(pfCardBtnJs(firstId, 'Copy embed link')))) return 'no "Copy embed link" button on the page card';
			const link = await pfUntil(`window.__fcClip`, 3000);
			if (!link) return 'copying the embed link put nothing on the clipboard';
			if (!/^!\[\[[^\]|]*\.bnp#1(\|[^\]]*)?\]\]$/.test(link)) problems.push(`clipboard text "${link}" is not an embed of page 1 (![[Notebook.bnp#1]])`);
			if (!(await pfNotice('Embed link copied'))) problems.push('no "Embed link copied" notice');
			await ev(`(()=>{ delete navigator.clipboard.writeText; return true })()`);

			// a note with the link, shown in reading view
			await ev(`(async()=>{ const old=app.vault.getAbstractFileByPath(${pfJs(NOTE)}); if (old) await app.vault.delete(old); await app.vault.create(${pfJs(NOTE)}, ${pfJs('# Embed check\n\n' + link + '\n')}); return true })()`);
			await ev(`__demo.show(null, { type: 'markdown', state: { file: ${pfJs(NOTE)}, mode: 'preview' } })`);
			const embedJs = `document.querySelector('.markdown-preview-view .betternotebook-embed')`;
			if (!(await pfUntil(`!!${embedJs}`, 8000))) return [...problems, 'the note shows no BetterNoteBooks embed in reading view'].join('; ');
			if (!(await pfUntil(`(()=>{ const c=document.querySelector('.markdown-preview-view .betternotebook-embed canvas'); return !!c && c.width>0 && c.height>0 })()`, 8000))) return [...problems, 'the embed has no drawn canvas'].join('; ');
			await sleep(500);
			const r = await ev(`(()=>{
				const e=document.querySelector('.markdown-preview-view .betternotebook-embed'); const c=e.querySelector('canvas');
				const d=c.getContext('2d').getImageData(0,0,c.width,c.height).data; let red=0, opaque=0;
				for (let k=0;k<d.length;k+=4) { if (d[k+3]>0) opaque++; if (d[k]>200 && d[k+1]<80 && d[k+2]<80 && d[k+3]>200) red++; }
				return { w:c.width, h:c.height, red, opaque, total: d.length/4, caption: e.querySelector('.betternotebook-embed-caption')?.textContent ?? '', error: e.classList.contains('is-error') };
			})()`);
			if (r.error) problems.push(`the embed shows an error: ${r.caption}`);
			if (r.opaque < r.total * 0.5) problems.push('the embedded page is mostly empty');
			if (r.red < 20) problems.push('the red stroke of the page is not visible in the embed');
			if (Math.abs(r.h / r.w - dims.h / dims.w) > 0.02) problems.push(`embed ratio ${(r.h / r.w).toFixed(2)}, page ratio ${(dims.h / dims.w).toFixed(2)}`);
			if (!/Page 1/.test(r.caption)) problems.push(`embed caption "${r.caption}" does not say Page 1`);
			// a click opens the notebook
			await ev(`${embedJs}.click(); true`);
			if (!(await pfUntil(`app.workspace.activeLeaf?.view?.getViewType?.()==='drawing-view'`, 5000))) problems.push('clicking the embed did not open the notebook');
			else if ((await ev(`app.workspace.activeLeaf.view.file?.path`)) !== PATH) problems.push(`clicking the embed opened ${await ev('app.workspace.activeLeaf.view.file?.path')}`);
			return problems.length ? problems.join('; ') : null;
		} finally {
			await ev(`(()=>{ delete navigator.clipboard.writeText; return true })()`).catch(() => undefined);
			if (clipBefore !== null) await ev(`(async()=>{ try { await navigator.clipboard.writeText(${pfJs(clipBefore)}) } catch (e) {} return true })()`).catch(() => undefined);
			await pfShowPath();
			await ev(`(async()=>{ const f=app.vault.getAbstractFileByPath(${pfJs(NOTE)}); if (f) await app.vault.delete(f); return true })()`).catch(() => undefined);
			await pfCleanStrokes(0, s0).catch(() => undefined);
			await ev(`(()=>{ const c=__fc.v().currentStyle; c.color=${pfJs(style0.color)}; c.width=${style0.width}; return true })()`).catch(() => undefined);
			await ev(`__fc.click('Save now')`).catch(() => undefined);
			await sleep(700);
			await pfSidebarBack(sb);
		}
	});

}
