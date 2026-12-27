// Study tape: tape, tap, write on it, erase by layer, bar, header button, lasso, notes and export.
// Called by function-check.mjs with its helpers. The page is emptied for the checks and put back afterwards.

export default async function run(ctx) {
	const { ev, sleep, esc, step, selectToolByButton, s, PATH } = ctx;
	const js = JSON.stringify;
	const NOTE = 'FC tape note (temporary).md';
	const until = async (x, ms = 6000) => {
		for (const t0 = Date.now(); ; await sleep(100)) {
			const r = await ev(x);
			if (r || Date.now() - t0 > ms) return r;
		}
	};
	const state = () => ev(`(()=>{ const p=__fc.page(); return { strokes:p.strokes.length, tapes:(p.tapes??[]).map(t=>({id:t.id,color:t.color,width:t.width,ink:t.strokes.length,x:t.points[0].x,y:t.points[0].y})), open:document.querySelectorAll('.betternotebook-tape-strip.is-open').length } })()`);
	const at = (x, y) => ev(`(()=>{ const q=__demo.toClient({x:${x},y:${y}}); return { x:q.x, y:q.y } })()`);
	const mouse = async (points, button = 'left', pointerType = 'mouse') => {
		const bit = button === 'right' ? 2 : 1;
		const send = (type, p, buttons) => s.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button, buttons, clickCount: 1, pointerType, force: buttons ? 0.5 : 0 });
		await send('mouseMoved', points[0], 0);
		await send('mousePressed', points[0], bit);
		for (const p of points.slice(1)) await send('mouseMoved', p, bit);
		await send('mouseReleased', points.at(-1), 0);
		await sleep(250);
	};
	const touch = (type, p) => s.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [{ x: p.x, y: p.y, id: 1, radiusX: 10, radiusY: 10 }] : [] });
	const finger = async (p, ms) => {
		await touch('touchStart', p);
		await sleep(ms);
		await touch('touchEnd');
		await sleep(300);
	};
	const pen = (x0, y0, x1, y1) => ev(`__fc.draw(__fc.line(${x0}, ${y0}, ${x1}, ${y1}, 12, 1))`);
	const penTap = (x, y) => ev(`(async()=>{ const p={x:${x},y:${y}}; __demo.pen('pointerdown',p,{}); await new Promise(r=>setTimeout(r,40)); __demo.pen('pointerup',p,{buttons:0}); await new Promise(r=>setTimeout(r,150)); return true })()`);
	const centre = (sel) => ev(`(()=>{ document.querySelectorAll('.notice').forEach(n=>n.remove()); const e=document.querySelector(${js(sel)}); if(!e) return null; const r=e.getBoundingClientRect(); return { x:r.left+r.width/2, y:r.top+r.height/2 } })()`);
	const press = async (sel) => {
		const p = await centre(sel);
		if (p) await mouse([p]);
		return !!p;
	};
	/** Empty page, one red line at y 200, one strip over it. */
	const begin = async () => {
		await ev(`(()=>{ const v=__fc.v(), p=__fc.page(); window.__tape ??= { strokes:p.strokes, images:p.images, texts:p.texts, clips:p.clips, stylus:v.stylusOnlyMode }; p.strokes=[]; p.images=[]; p.texts=[]; p.tapes=[]; delete p.clips; v.openTapes?.clear?.(); __demo.pc().refresh();
			p.strokes.push({ id:'under', points:Array.from({length:21},(_,k)=>({x:150+k*10,y:200,pressure:.5,time:k})), style:{ color:'#ff0000', width:6, tool:'pen', smoothing:0 } }); __demo.pc().refresh();
			const c=v.scrollContainerEl, b=c.getBoundingClientRect(), q=__demo.toClient({x:300,y:260}); c.scrollTop += q.y-(b.top+b.height/2); return true })()`);
		await sleep(300);
		await selectToolByButton('tape');
		// Earlier checks may have left another colour or size
		await ev(`document.querySelectorAll('.betternotebook-toolbar .betternotebook-color-btn')[0].click(); document.querySelectorAll('.betternotebook-toolbar .betternotebook-width-btn')[0].click(); true`);
		await pen(120, 200, 420, 200);
		const st = await state();
		return st.tapes.length === 1 && st.strokes === 1 ? null : `taping gave ${js(st)}`;
	};
	const end = async () => {
		await esc();
		await ev(`(()=>{ const v=__fc.v(), p=__fc.page(), o=window.__tape; if(!o) return true; p.strokes=o.strokes; p.images=o.images; p.texts=o.texts; delete p.tapes; if (o.clips) p.clips=o.clips; v.setStylusOnlyMode(o.stylus); __demo.pc().refresh(); v.scheduleSave(); window.__tape=undefined; return true })()`);
		await selectToolByButton('pen');
		await sleep(200);
	};
	/** Runs a check on the prepared page and puts the page back. */
	const onTape = (fn) => async () => {
		try {
			return (await begin()) ?? (await fn());
		} finally {
			await end();
		}
	};
	/** Colour of the page element seen at a point (page px), from a screenshot of that spot. */
	const seen = async (x, y) => {
		const p = await at(x, y);
		const { data } = await s.send('Page.captureScreenshot', { format: 'png', clip: { x: p.x - 2, y: p.y - 2, width: 4, height: 4, scale: 1 } });
		return ev(`(async()=>{ const b=await createImageBitmap(await (await fetch('data:image/png;base64,${data}')).blob()); const c=document.createElement('canvas'); c.width=b.width; c.height=b.height; const g=c.getContext('2d'); g.drawImage(b,0,0); return [...g.getImageData(b.width>>1,b.height>>1,1,1).data].slice(0,3) })()`);
	};
	const red = (c) => c[0] > 180 && c[1] < 110 && c[2] < 110;
	const yellow = (c) => c[0] > 240 && c[1] > 215 && c[2] > 140 && c[2] < 200;

	await step('study tape covers, a tap uncovers and covers again', onTape(async () => {
		const tape = (await state()).tapes[0];
		if (tape.color.toLowerCase() !== '#fde9a9') return `the strip is ${tape.color}`;
		await sleep(200);
		if (!yellow(await seen(250, 200))) return `one sees ${await seen(250, 200)} instead of the strip`;
		await mouse([await at(300, 205)]);
		if ((await state()).open !== 1) return 'a click did not uncover it';
		if (!red(await seen(250, 200))) return `uncovered, one sees ${await seen(250, 200)} instead of the red line`;
		await mouse([await at(300, 205)]);
		const st = await state();
		if (st.open !== 0) return 'a second click did not cover it';
		return st.tapes.length === 1 && st.strokes === 1 ? null : `the clicks changed the page: ${js(st)}`;
	}));

	await step('study tape: writing goes on the strip, the eraser takes only what one sees', onTape(async () => {
		await selectToolByButton('pen');
		await pen(200, 195, 240, 205);
		await pen(300, 140, 300, 260);
		let st = await state();
		if (st.tapes[0].ink !== 2 || st.strokes !== 3) return `after writing: ${js(st)}, expected 2 pieces on the strip and 3 strokes on the page`;
		await penTap(230, 192);
		st = await state();
		if (st.open !== 0 || st.tapes[0].ink !== 3) return `the dot of an i right after writing: ${js(st)}`;
		await sleep(1700);
		await penTap(230, 192);
		if ((await state()).open !== 1) return 'later a tap of the pen does not uncover';
		await penTap(230, 192);
		await selectToolByButton('eraser');
		await pen(180, 200, 250, 200);
		st = await state();
		if (st.tapes.length !== 1) return 'the eraser removed the strip';
		if (st.tapes[0].ink >= 3) return 'the eraser left the writing on the strip';
		if (await ev(`!__fc.page().strokes.some(s=>s.id==='under')`)) return 'the eraser reached under the covered strip';
		await mouse([await at(400, 210)]);
		await pen(180, 200, 250, 200);
		return (await ev(`__fc.page().strokes.some(s=>s.id==='under')`)) ? 'uncovered, the eraser does not reach the page' : null;
	}));

	await step('study tape: colours and widths of its own', onTape(async () => {
		const pen0 = await ev(`__fc.v().currentStyle.color`);
		await selectToolByButton('tape');
		await ev(`document.querySelectorAll('.betternotebook-toolbar .betternotebook-color-btn')[2].click(); [...document.querySelectorAll('.betternotebook-toolbar .betternotebook-width-btn')].at(-1).click(); true`);
		const want = await ev(`(()=>{ const s=__fc.v().plugin.settings; return { color:s.tapeColor, width:s.tapeWidthSlots[1], zoom:s.zoomAdaptiveStrokeWidth?__fc.v().zoomController.zoom:1 } })()`);
		await pen(120, 320, 420, 320);
		const got = (await state()).tapes[1];
		await ev(`document.querySelectorAll('.betternotebook-toolbar .betternotebook-color-btn')[0].click(); document.querySelectorAll('.betternotebook-toolbar .betternotebook-width-btn')[0].click(); true`);
		if (!got) return 'no second strip';
		if (want.color.toLowerCase() !== '#bfddf5' || got.color !== want.color) return `strip ${got.color}, chosen ${want.color}`;
		if (Math.abs(got.width - want.width / want.zoom) > 0.5) return `width ${got.width}, chosen ${want.width}`;
		return (await ev(`__fc.v().currentStyle.color`)) === pen0 ? null : 'the pen colour changed';
	}));

	await step('study tape: right click and a finger held open its bar', onTape(async () => {
		await selectToolByButton('pen');
		await pen(200, 195, 240, 205);
		await mouse([await at(350, 200)], 'right');
		if (!(await centre('.betternotebook-tape-bar'))) return 'a right click opened no bar';
		if (await ev(`!!document.querySelector('.betternotebook-radial')`)) return 'the radial menu opened as well';
		await press('.betternotebook-tape-bar [data-action="color"]');
		if (!(await press('.betternotebook-lasso-color-popup .betternotebook-lasso-color-swatch:nth-child(2)'))) return 'no colours to choose from';
		if ((await state()).tapes[0].color.toLowerCase() !== '#f8c8dc') return 'the colour did not change';
		await esc();
		await sleep(1600);
		await finger(await at(350, 200), 800);
		if (!(await centre('.betternotebook-tape-bar'))) return 'a finger held on the strip opened no bar';
		if ((await state()).open) return 'holding uncovered the strip';
		if (!(await press('.betternotebook-tape-bar [data-action="clear"]'))) return 'no button to clear the writing';
		if ((await state()).tapes[0].ink !== 0) return 'the writing is still on the strip';
		if (!(await centre('.betternotebook-tape-bar'))) await mouse([await at(350, 200)], 'right');
		await press('.betternotebook-tape-bar [data-action="delete"]');
		if ((await state()).tapes.length) return 'the strip is still there';
		await ev(`__fc.v().historyStep(false); true`);
		return (await state()).tapes.length === 1 ? null : 'undo did not bring the strip back';
	}));

	await step('study tape: a finger uncovers, also with stylus only', onTape(async () => {
		await selectToolByButton('pen');
		await sleep(1600); // right after the pen, fingers count as a resting hand
		for (const only of [true, false]) {
			await ev(`__fc.v().setStylusOnlyMode(${only}); true`);
			await finger(await at(300, 200), 60);
			if ((await state()).open !== 1) return `stylus only ${only ? 'on' : 'off'}: a finger does not uncover`;
			await finger(await at(300, 200), 60);
			const st = await state();
			if (st.open !== 0) return `stylus only ${only ? 'on' : 'off'}: a finger does not cover`;
			if (st.strokes !== 1 || st.tapes[0].ink) return 'the finger left a dot';
		}
		return null;
	}));

	await step('study tape: button above the page uncovers and covers all', onTape(async () => {
		await selectToolByButton('tape');
		await pen(120, 300, 420, 300);
		await ev(`__fc.v().scrollContainerEl.scrollTop=0; true`);
		await sleep(300);
		for (const [action, open] of [['uncover-all', 2], ['cover-all', 0]]) {
			if (!(await press(`.betternotebook-tape-all[data-action="${action}"]`))) return `no button "${action}"`;
			if ((await state()).open !== open) return `"${action}" leaves ${(await state()).open} open`;
		}
		await ev(`__fc.v().historyStep(false); __fc.v().historyStep(false); true`);
		await sleep(200);
		return (await centre('.betternotebook-tape-all')) ? 'without strips the button is still there' : null;
	}));

	await step('study tape: the lasso moves, recolours and deletes a strip', onTape(async () => {
		await selectToolByButton('lasso');
		await ev(`__fc.draw(__fc.rect(90, 150, 380, 100, 8), { pointerType:'mouse' })`);
		await sleep(300);
		const p = await at(270, 200);
		await mouse([p, { x: p.x + 5, y: p.y + 5 }, await at(270, 260)]);
		let st = await state();
		if (Math.abs(st.tapes[0].y - 260) > 3) return `the strip is at y ${st.tapes[0].y}, expected 260`;
		if ((await ev(`__fc.page().strokes[0].points[0].y`)) < 255) return 'the content under it stayed behind';
		await press('.betternotebook-lasso-floating-bar .is-danger');
		st = await state();
		if (st.tapes.length || st.strokes) return `after deleting: ${js(st)}`;
		await ev(`__fc.v().historyStep(false); true`);
		return (await state()).tapes.length === 1 ? null : 'undo did not bring the strip back';
	}));

	await step('study tape covers a picture instead of moving it', onTape(async () => {
		await ev(`(()=>{ const c=document.createElement('canvas'); c.width=c.height=8; const g=c.getContext('2d'); g.fillStyle='#2266cc'; g.fillRect(0,0,8,8); __fc.page().images=[{ id:'fc-pic', src:c.toDataURL(), x:180, y:290, width:120, height:80 }]; __demo.pc().refresh(); return true })()`);
		await sleep(400);
		const pic = () => ev(`(()=>{ const p=__fc.page(); return { x:p.images[0].x, y:p.images[0].y, tapes:p.tapes.length } })()`);
		await mouse([await at(200, 330), await at(280, 332), await at(380, 330)]);
		let r = await pic();
		if (r.tapes !== 2 || r.x !== 180 || r.y !== 290) return `mouse: ${js(r)}`;
		// Real pen input: made-up events cannot be captured by the page
		await mouse([await at(200, 352), await at(280, 354), await at(380, 352)], 'left', 'pen');
		r = await pic();
		if (r.tapes !== 3 || r.x !== 180) return `pen: ${js(r)}`;
		return null;
	}));
	await step('study tape stays out of notes', onTape(async () => {
		await ev(`(async()=>{ await __fc.v().saveNotebookExplicit(); const o=app.vault.getAbstractFileByPath(${js(NOTE)}); if(o) await app.vault.delete(o); await app.vault.create(${js(NOTE)}, ${js(`![[${PATH}#1]]\n`)}); return true })()`);
		try {
			await ev(`__demo.show(null, { type:'markdown', state:{ file:${js(NOTE)}, mode:'preview' } })`);
			const count = `(()=>{ const c=document.querySelector('.markdown-preview-view .betternotebook-embed canvas'); if(!c?.width) return null; const d=c.getContext('2d').getImageData(0,0,c.width,c.height).data; let red=0, tape=0; for(let k=0;k<d.length;k+=4){ if(d[k]>200&&d[k+1]<80&&d[k+2]<80) red++; if(d[k]===253&&d[k+1]===233&&d[k+2]===169) tape++; } return red ? { red, tape } : null })()`;
			const r = await until(count);
			if (!r) return 'the covered line is not visible in the note';
			return r.tape ? `${r.tape} pixels of tape in the note` : null;
		} finally {
			await ev(`(async()=>{ await __demo.show(app.vault.getAbstractFileByPath(${js(PATH)})); const f=app.vault.getAbstractFileByPath(${js(NOTE)}); if(f) await app.vault.delete(f); return true })()`);
			await ctx.install(s);
			await ev(ctx.HELPERS);
			await sleep(500);
			// The view was opened anew: the page put aside belongs to the new one
			await ev(`(()=>{ window.__tape && (window.__tape.stylus = __fc.v().stylusOnlyMode); return true })()`);
		}
	}));

	await step('study tape in the export only with the switch', onTape(async () => {
		const can = await ev(`(()=>{ try { const r=window.require('electron').remote, orig=r.dialog.showSaveDialog; window.__tapeDialog=orig; r.dialog.showSaveDialog=async()=>({ canceled:false, filePath: window.__tapeFile }); return true } catch { return false } })()`);
		if (!can) return null; // no save dialog to replace: the unit tests cover it
		try {
			for (const on of [false, true]) {
				await ev(`(()=>{ const fs=window.require('fs'); window.__tapeFile=window.require('os').tmpdir()+'/fc-tape-${on}.png'; if(fs.existsSync(window.__tapeFile)) fs.unlinkSync(window.__tapeFile); app.commands.executeCommandById('betternotebooks:export-notebook'); return true })()`);
				if (!(await until(`!!document.querySelector('.modal select')`, 3000))) return 'the export dialog did not open';
				const row = await ev(`(()=>{ const sel=document.querySelectorAll('.modal select'); const set=(e,v)=>{ e.value=v; e.dispatchEvent(new Event('change',{bubbles:true})) }; set(sel[0],'png'); set(sel[1],'current'); const r=[...document.querySelectorAll('.modal .setting-item')].find(x=>x.querySelector('.setting-item-name')?.textContent==='Include tape'); if(!r) return null; const t=r.querySelector('.checkbox-container'); const was=t.classList.contains('is-enabled'); if(${on}) t.click(); return { was } })()`);
				if (!row) return 'no switch "Include tape"';
				if (row.was) return 'the switch is on when the dialog opens';
				await sleep(150);
				await ev(`[...document.querySelectorAll('.modal button')].find(b=>b.textContent.trim()==='Export').click(); true`);
				const px = await until(`(async()=>{ const fs=window.require('fs'); if(!fs.existsSync(window.__tapeFile)||!fs.statSync(window.__tapeFile).size) return null; const b=await createImageBitmap(new Blob([fs.readFileSync(window.__tapeFile)])).catch(()=>null); if(!b) return null; const c=document.createElement('canvas'); c.width=b.width; c.height=b.height; const g=c.getContext('2d'); g.drawImage(b,0,0); return [...g.getImageData(Math.round(250*b.width/__demo.pc().cssWidth), Math.round(200*b.width/__demo.pc().cssWidth),1,1).data].slice(0,3) })()`, 20000);
				if (!px) return 'no picture was written';
				if (on ? !yellow(px) : !red(px)) return `switch ${on ? 'on' : 'off'}: the covered spot is ${px}`;
			}
			return null;
		} finally {
			await ev(`(()=>{ window.require('electron').remote.dialog.showSaveDialog=window.__tapeDialog; const fs=window.require('fs'), d=window.require('os').tmpdir(); for (const f of ['true','false']) try { fs.unlinkSync(d+'/fc-tape-'+f+'.png') } catch {} return true })()`);
		}
	}));
}
