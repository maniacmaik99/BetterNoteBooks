// Excerpts of a page in notes: made with the lasso, edited on the page, shown in a note.
// Called by function-check.mjs with its helpers. Works at the bottom left of the page (y 640-760).

export default async function run(ctx) {
	const { ev, sleep, esc, step, selectToolByButton, openToolMenu, PATH } = ctx;
	const { s } = ctx;
	const js = JSON.stringify;
	const NOTE = 'FC excerpt note (temporary).md';
	const until = async (x, ms = 6000) => {
		for (const t0 = Date.now(); ; await sleep(100)) {
			const r = await ev(x);
			if (r || Date.now() - t0 > ms) return r;
		}
	};
	const clips = () => ev(`__fc.page().clips ?? []`);
	/** A real mouse: it hits whatever lies on top at that point. */
	const mouse = async (points) => {
		const send = (type, p, buttons) => s.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', buttons, clickCount: 1 });
		await send('mouseMoved', points[0], 0);
		await send('mousePressed', points[0], 1);
		for (const p of points.slice(1)) await send('mouseMoved', p, 1);
		await send('mouseReleased', points.at(-1), 0);
		await sleep(250);
	};
	const centre = (sel) => ev(`(()=>{ const e=document.querySelector(${js(sel)}); if(!e) return null; const r=e.getBoundingClientRect(); return { x: r.left+r.width/2, y: r.top+r.height/2 } })()`);
	const clickButton = async (sel, title) => {
		// The checks run so fast that notices pile up over the page
		await ev(`document.querySelectorAll('.notice').forEach(n=>n.remove()); true`);
		const at = await ev(`(()=>{ const b=[...document.querySelectorAll(${js(sel)})].find(b=>b.title===${js(title)}); if(!b) return null; const r=b.getBoundingClientRect(); return { x: r.left+r.width/2, y: r.top+r.height/2 } })()`);
		if (at) await mouse([at]);
		return !!at;
	};
	const show = async () => {
		await ev(`(()=>{ const c=__fc.v().scrollContainerEl, b=c.getBoundingClientRect(), p=__demo.toClient({x:100,y:700}); c.scrollTop += p.y-(b.top+b.height/2); return true })()`);
		await sleep(250);
	};
	/** Two strokes, lassoed and framed. Returns a problem or null. */
	const make = async () => {
		await selectToolByButton('pen');
		await ev(`(()=>{ const c=__fc.v().currentStyle; window.__fcStyle=c.color; __fc.v().selectColor('#ff0000'); return true })()`);
		await ev(`__fc.draw(__fc.line(90, 690, 240, 690))`);
		await ev(`__fc.draw(__fc.line(90, 715, 240, 715))`);
		await ev(`__fc.v().selectColor(window.__fcStyle); true`);
		if ((await ev(`__fc.last().style.color`)).toLowerCase() !== '#ff0000') return 'the test strokes are not red';
		await show();
		await selectToolByButton('lasso');
		await ev(`__fc.draw(__fc.rect(70, 665, 200, 75, 6), { pointerType: 'mouse' })`);
		await sleep(400);
		await ev(`(()=>{ const cb=navigator.clipboard; window.__fcClip=null; cb.writeText=async (t)=>{ window.__fcClip=t }; return true })()`);
		if (!(await clickButton('.betternotebook-lasso-floating-bar button', 'Embed in note'))) return 'no "Embed in note" button in the lasso bar';
		return (await clips()).length === 1 ? null : `${(await clips()).length} excerpts on the page after "Embed in note"`;
	};
	const clean = async (strokes) => {
		await ev(`(()=>{ delete navigator.clipboard.writeText; const v=__fc.v(), p=__fc.page(); v.plugin.settings.showClips=true; v.plugin.applyLiveSettings(); p.strokes=p.strokes.slice(0,${strokes}); p.clips=[]; __demo.pc().refresh(); v.scheduleSave(); return true })()`);
		await selectToolByButton('pen');
		await sleep(400);
	};

	await step('an excerpt from the lasso shows in a note', async () => {
		const n = await ev(`__fc.count().strokes`);
		const redIn = `(()=>{ const c=document.querySelector('.markdown-preview-view .betternotebook-embed.is-clip canvas'); if(!c?.width) return 0; const d=c.getContext('2d').getImageData(0,0,c.width,c.height).data; let r=0; for(let k=0;k<d.length;k+=4) if(d[k]>200&&d[k+1]<80&&d[k+2]<80) r++; return r })()`;
		try {
			const bad = await make();
			if (bad) return bad;
			const link = await until(`window.__fcClip`);
			const [clip] = await clips();
			if (!link?.startsWith('![[') || !link.includes(`.bnp#clip-${clip.id}`)) return `the copied link is "${link}"`;
			// Nobody presses "save" before pasting: copying the link must have written the excerpt (autosave takes 2 s)
			if (!(await until(`app.vault.adapter.read(__fc.v().file.path).then(t => t.includes(${js(clip.id)}))`, 700))) return 'the notebook was not saved when the link was copied';
			await ev(`(async()=>{ const o=app.vault.getAbstractFileByPath(${js(NOTE)}); if(o) await app.vault.delete(o); await app.vault.create(${js(NOTE)}, ${js(`# Handout\n\n${link}\n`)}); return true })()`);
			await ev(`__demo.show(null, { type: 'markdown', state: { file: ${js(NOTE)}, mode: 'preview' } })`);
			if (!((await until(redIn)) > 100)) return 'the handwriting is not visible in the note';
			const r = await ev(`(()=>{ const e=document.querySelector('.markdown-preview-view .betternotebook-embed'), c=e.querySelector('canvas'); const d=c.getContext('2d').getImageData(0,0,c.width,c.height).data; let ruling=0; for(let k=0;k<d.length;k+=4) if(d[k]===226&&d[k+1]===232&&d[k+2]===240) ruling++; return { ratio:c.width/c.height, ruling, caption:getComputedStyle(e.querySelector('.betternotebook-embed-caption')).display } })()`);
			if (Math.abs(r.ratio - clip.width / clip.height) > 0.03) return `shape ${r.ratio.toFixed(2)}, excerpt ${(clip.width / clip.height).toFixed(2)}`;
			if (r.ruling > 0) return 'the ruling of the paper shows in the note';
			if (r.caption !== 'none') return 'the excerpt has a caption';
			await mouse([await centre('.markdown-preview-view .betternotebook-embed canvas')]);
			if (!(await until(`app.workspace.activeLeaf?.view?.file?.path===${js(PATH)}`))) return 'a click did not open the notebook';
			return null;
		} finally {
			await ev(`(async()=>{ if(app.workspace.activeLeaf?.view?.file?.path!==${js(PATH)}) await __demo.show(app.vault.getAbstractFileByPath(${js(PATH)})); const f=app.vault.getAbstractFileByPath(${js(NOTE)}); if(f) await app.vault.delete(f); return true })()`);
			await ctx.install(s);
			await ev(ctx.HELPERS);
			await sleep(500);
			await clean(n);
		}
	});

	await step('an excerpt frame moves, resizes, renames and goes', async () => {
		const n = await ev(`__fc.count().strokes`);
		try {
			const bad = await make();
			if (bad) return bad;
			const [c0] = await clips();
			const x0 = await ev(`__fc.page().strokes[${n}].points[0].x`);
			const zoom = await ev(`__fc.v().zoomController.zoom`);
			const label = await centre('.betternotebook-clip-label');
			await mouse([label, { x: label.x + 20, y: label.y - 10 }, { x: label.x + 50 * zoom, y: label.y - 20 * zoom }]);
			const [c1] = await clips();
			const x1 = await ev(`__fc.page().strokes[${n}].points[0].x`);
			if (Math.abs(c1.x - c0.x - 50) > 2) return `dragging the label moved the frame by ${c1.x - c0.x}, expected 50`;
			if (Math.abs(x1 - x0 - 50) > 2) return `the handwriting moved by ${x1 - x0}, expected 50`;
			const corner = await centre('.betternotebook-clip-overlay .role-br');
			await mouse([corner, { x: corner.x + 30 * zoom, y: corner.y + 15 * zoom }]);
			const [c2] = await clips();
			if (Math.abs(c2.width - c1.width - 30) > 8 || c2.x !== c1.x) return `the corner changed the width by ${c2.width - c1.width}, expected 30`;
			if ((await ev(`__fc.page().strokes[${n}].points[0].x`)) !== x1) return 'resizing the frame moved the handwriting';
			if (!(await clickButton('.betternotebook-clip-bar button', 'Rename'))) return 'no "Rename" button';
			if (!(await until(`!!document.querySelector('.modal input[type=text]')`))) return '"Rename" opened no dialog';
			await ev(`(()=>{ const i=document.querySelector('.modal input[type=text]'); i.value='Trick'; i.dispatchEvent(new Event('input',{bubbles:true})); [...document.querySelectorAll('.modal button')].find(b=>b.textContent.trim()==='Apply').click(); return true })()`);
			await sleep(300);
			if ((await ev(`document.querySelector('.betternotebook-clip-label')?.textContent`)) !== 'Trick') return 'the new name is not on the label';
			await ev(`window.__fcClip=null; true`);
			if (!(await clickButton('.betternotebook-clip-bar button', 'Copy link')) || !(await until(`window.__fcClip`))) return '"Copy link" copied nothing';
			if (!(await clickButton('.betternotebook-clip-bar button', 'Remove frame'))) return 'no "Remove frame" button';
			if ((await clips()).length) return 'the frame is still there';
			if ((await ev(`__fc.count().strokes`)) !== n + 2) return 'removing the frame removed handwriting';
			await ev(`__fc.v().historyStep(false); true`);
			if ((await clips()).length !== 1) return 'undo did not bring the frame back';
			return null;
		} finally {
			await esc();
			await clean(n);
		}
	});

	await step('a finger moves an excerpt frame without scrolling', async () => {
		const n = await ev(`__fc.count().strokes`);
		const stylusOnly = await ev(`__fc.v().stylusOnlyMode`);
		try {
			// With "stylus only" a finger scrolls, also over a frame
			await ev(`__fc.v().setStylusOnlyMode(false); true`);
			const bad = await make();
			if (bad) return bad;
			await sleep(1500); // right after the pen, fingers count as a resting hand
			const [c0] = await clips();
			const zoom = await ev(`__fc.v().zoomController.zoom`);
			const scroll = `__fc.v().scrollContainerEl.scrollTop`;
			const top = await ev(scroll);
			const at = await centre('.betternotebook-clip-label');
			const touch = (type, p) => s.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [{ x: p.x, y: p.y, id: 1, radiusX: 10, radiusY: 10 }] : [] });
			await touch('touchStart', at);
			for (let k = 1; k <= 6; k++) await touch('touchMove', { x: at.x + 10 * k, y: at.y - 5 * k });
			await touch('touchEnd');
			await sleep(600);
			const [c1] = await clips();
			// On mobile, Obsidian opens its sidebar on a swipe to the right
			if (await ev(`!!document.querySelector('.workspace-drawer-backdrop')?.isShown()`)) {
				await ev(`app.workspace.leftSplit.collapse(); app.workspace.rightSplit.collapse(); true`);
				await sleep(600);
				return 'the drag opened the sidebar of Obsidian';
			}
			if ((await ev(scroll)) !== top) return 'the page scrolled under the finger';
			if (Math.abs(c1.x - c0.x - 60 / zoom) > 3) return `the frame moved by ${c1.x - c0.x}, expected ${60 / zoom}`;
			return null;
		} finally {
			await ev(`__fc.v().setStylusOnlyMode(${stylusOnly}); true`);
			await clean(n);
		}
	});

	await step('the lasso menu hides the excerpt frames', async () => {
		const n = await ev(`__fc.count().strokes`);
		const seen = `(()=>{ const f=document.querySelector('.betternotebook-clip-frame'); return !!f && f.getAnimations().length===0 && parseFloat(getComputedStyle(f).opacity)>0.1 })()`;
		const toggle = async () => {
			await openToolMenu();
			if (!(await ev(`!!document.querySelector('.is-clip-switch')`))) await ev(`document.querySelector('.betternotebook-tool-dropdown-wrapper.is-active .betternotebook-tool-caret-btn')?.click(); true`);
			await sleep(200);
			const ok = await ev(`(()=>{ const r=document.querySelector('.is-clip-switch'); r?.click(); return !!r })()`);
			await esc();
			return ok;
		};
		try {
			const bad = await make();
			if (bad) return bad;
			await selectToolByButton('pen');
			await sleep(300);
			if (!(await ev(seen))) return 'with the switch on, the pen shows no frame';
			// The pen writes right through frame and label
			const at = await ev(`(()=>{ const c=__fc.page().clips[0]; return { x:c.x+10, y:c.y-8 } })()`);
			const hit = await ev(`(()=>{ const p=__demo.toClient(${js(at)}); return document.elementFromPoint(p.x,p.y)?.className ?? '' })()`);
			if (!String(hit).includes('betternotebook-canvas')) return `the pen hits "${hit}" on the label instead of the page`;
			await selectToolByButton('lasso');
			if (!(await toggle())) return 'no switch in the lasso menu';
			await selectToolByButton('pen');
			await sleep(300);
			if (await ev(seen)) return 'with the switch off, the pen still shows the frame';
			await selectToolByButton('lasso');
			await sleep(300);
			if (!(await ev(seen))) return 'the lasso does not show the frame';
			await toggle();
			return (await ev(`__fc.v().plugin.settings.showClips`)) === true ? null : 'switching on again was not stored';
		} finally {
			await clean(n);
		}
	});
}
