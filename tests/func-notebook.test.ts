/**
 * Notebook, pages, history and files, used the way a person uses them: adding, copying and
 * deleting pages, topics, page settings, undo/redo, opening old, damaged and hostile files,
 * notebooks and folders in the vault, pictures stored as files, and the page previews.
 */
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { App, Setting, TFile, TFolder } from 'obsidian';
import { getPageDisplayName, NotebookEngine } from '../src/engine/notebook-engine';
import { drawWholePage, PageThumbnails, THUMB_WIDTH } from '../src/engine/page-thumbnail';
import { downscaleImage, ImageFiles, MAX_IMAGE_SIDE, mimeForExtension } from '../src/storage/image-files';
import { allNotebooks, folderContents, folderLabel, isNotebookFile, listFolders, notebooksIn } from '../src/storage/notebook-folders';
import { FolderExistsError, NotebookStore } from '../src/storage/notebook-store';
import { PageSettingsModal } from '../src/ui/page-settings-modal';
import { disposePdfSource, pdfSourceFor } from '../src/pdf/pdf-source';
import { cloneImage, cloneStroke } from '../src/utils/clone';
import { newPageSize, pageDimensions } from '../src/utils/geometry';
import { defaultStyle } from '../src/text/presets';
import { setLanguage } from '../src/i18n';
import type BetterNotebookPlugin from '../src/main';
import type { NotebookDocument, NotebookPage, PageClip, PageImage, PageTape, PageText, Stroke } from '../src/types';
import { FakeElement } from './helpers/fake-dom';
import { fakeVault } from './helpers/fake-vault';
import { ink, pageRig, picture, rectShape } from './helpers/page-rig';
import { installPath2D, recordingContext } from './helpers/recording-context';
import { file, folder } from './helpers/vault-tree';

installPath2D();
setLanguage('en');

// ----------------------------------------------------
// Things on a page
// ----------------------------------------------------

const line = (id: string): Stroke => ink([[10, 10], [20, 20], [30, 10]], { id });
const photo = (id: string, over: Partial<PageImage> = {}): PageImage => picture(5, 6, 70, 50, { id, ...over });
const textBox = (id: string, text = 'Hello'): PageText => ({
	id, x: 40, y: 50, width: 200, blocks: [{ type: 'p', runs: [{ text }] }], fontFamily: 'default', fontSize: 12, color: '#112233', style: defaultStyle(),
});
const clip = (id: string): PageClip => ({ id, name: `Excerpt ${id}`, x: 10, y: 20, width: 100, height: 80 });
const tape = (id: string, strokes: Stroke[] = []): PageTape => ({
	id, points: [{ x: 10, y: 10, pressure: 0.5, time: 0 }, { x: 200, y: 10, pressure: 0.5, time: 1 }], width: 40, color: '#FDE9A9', strokes,
});

/** A notebook with pages p1, p2, …, each holding one stroke named after it. */
function notebook(n: number): NotebookEngine {
	const engine = new NotebookEngine();
	const doc = engine.getDocument();
	doc.pages = Array.from({ length: n }, (_, i): NotebookPage => ({
		id: `p${i + 1}`, pageNumber: i + 1, title: '', group: 'Standard', format: 'a4', orientation: 'portrait', background: 'ruled', strokes: [line(`s${i + 1}`)], images: [],
	}));
	return new NotebookEngine(doc);
}
const ids = (e: NotebookEngine) => e.getPages().map((p) => p.id);
const numbers = (e: NotebookEngine) => e.getPages().map((p) => p.pageNumber);
/** Changes a page like a tool does and records it as one step. */
function edit(e: NotebookEngine, pageId: string, change: (p: NotebookPage) => void): boolean {
	const before = e.snapshotPage(pageId)!;
	change(e.getPage(pageId)!);
	return e.commitPageEdit(before);
}
/** Opens notebook text the way the view does. */
const open = (raw: unknown): NotebookEngine => new NotebookEngine(NotebookEngine.deserialize(typeof raw === 'string' ? raw : JSON.stringify(raw)));
/** The raw file of a two-page notebook whose first page is changed. */
function rawWith(change: (page: Record<string, unknown>, doc: Record<string, unknown>) => void): Record<string, unknown> {
	const raw = JSON.parse(notebook(2).serialize()) as Record<string, unknown> & { pages: Record<string, unknown>[] };
	change(raw.pages[0]!, raw);
	return raw;
}
const plain = (v: unknown): unknown => JSON.parse(JSON.stringify(v));

// ----------------------------------------------------
// Pages
// ----------------------------------------------------

describe('adding pages', () => {
	it('a new page goes to the end and gets the next number', () => {
		const e = notebook(3);
		const page = e.createPage();
		assert.equal(ids(e)[3], page.id);
		assert.deepEqual(numbers(e), [1, 2, 3, 4]);
	});
	it('a new page is empty and has no title', () => {
		const page = notebook(1).createPage();
		assert.deepEqual([page.strokes, page.images, page.title], [[], [], '']);
	});
	it('takes format, orientation and paper that were chosen', () => {
		const page = notebook(1).createPage('a3', 'landscape', 'music');
		assert.deepEqual([page.format, page.orientation, page.background], ['a3', 'landscape', 'music']);
		assert.deepEqual(pageDimensions(page), { width: 1587, height: 1123 });
	});
	it('a new page without a topic goes into the first topic of the notebook', () => {
		const e = notebook(1);
		e.getDocument().groups = ['Mathe', 'Physik'];
		assert.equal(e.createPage().group, 'Mathe');
	});
	it('a new page can be put straight into a topic', () => {
		assert.equal(notebook(1).createPage('a4', 'portrait', 'ruled', 'Physik').group, 'Physik');
	});
	it('a page with an image as paper keeps that image', () => {
		const paper = photo('paper');
		const page = notebook(1).createPage('a4', 'portrait', 'image', undefined, paper);
		assert.equal(page.background, 'image');
		assert.equal(page.backgroundImage?.id, 'paper');
	});
	it('the size given for a page is copied, so changing the source later does not resize the page', () => {
		const size = { width: 500, height: 300 };
		const page = notebook(1).createPage('a4', 'landscape', 'ruled', undefined, undefined, { size });
		size.width = 1;
		assert.deepEqual(pageDimensions(page), { width: 500, height: 300 });
	});
	it('pages added in the same millisecond all have different ids', () => {
		const e = notebook(1);
		for (let i = 0; i < 200; i++) e.createPage();
		assert.equal(new Set(ids(e)).size, 201);
	});
	it('works in a notebook whose topic list got lost', () => {
		const e = notebook(1);
		(e.getDocument() as { groups?: string[] }).groups = undefined;
		assert.equal(e.createPage().group, 'Standard');
		assert.deepEqual(e.getDocument().groups, ['Standard']);
	});
	it('adding a page marks the notebook as changed', () => {
		const e = notebook(1);
		e.getDocument().updatedAt = 5;
		e.createPage();
		assert.ok(e.getDocument().updatedAt > 5);
	});
	it('a page after a PDF slide that was switched to lined paper still gets the slide size', () => {
		const slide = { ...notebook(1).getPages()[0]!, background: 'ruled' as const, pdf: { path: 'a.pdf', page: 1 }, size: { width: 960, height: 540 } };
		assert.deepEqual(newPageSize(slide), { width: 960, height: 540 });
	});
	it('the first page of an empty notebook has no size to copy', () => {
		assert.equal(newPageSize(undefined), undefined);
	});
});

describe('deleting pages', () => {
	it('deleting the first page moves the others up', () => {
		const e = notebook(3);
		assert.equal(e.deletePage('p1'), true);
		assert.deepEqual(ids(e), ['p2', 'p3']);
		assert.deepEqual(numbers(e), [1, 2]);
	});
	it('deleting the last page leaves the others alone', () => {
		const e = notebook(3);
		e.deletePage('p3');
		assert.deepEqual(ids(e), ['p1', 'p2']);
	});
	it('a refused delete of the only page leaves no undo step and does not mark the notebook changed', () => {
		const e = notebook(1);
		e.getDocument().updatedAt = 5;
		assert.equal(e.deletePage('p1'), false);
		assert.equal(e.canUndo(), false);
		assert.equal(e.getDocument().updatedAt, 5);
	});
	it('an unknown page cannot be deleted and nothing else is removed', () => {
		const e = notebook(2);
		assert.equal(e.deletePage('nope'), false);
		assert.deepEqual(ids(e), ['p1', 'p2']);
		assert.equal(e.canUndo(), false);
	});
	it('all pages but one can be deleted, and undo brings every one back in order', () => {
		const e = notebook(6);
		for (const id of ['p3', 'p1', 'p6', 'p2', 'p5']) assert.equal(e.deletePage(id), true);
		assert.deepEqual(ids(e), ['p4']);
		for (let i = 0; i < 5; i++) e.undo();
		assert.deepEqual(ids(e), ['p1', 'p2', 'p3', 'p4', 'p5', 'p6']);
		assert.deepEqual(numbers(e), [1, 2, 3, 4, 5, 6]);
	});
	it('a deleted page comes back with its text boxes, tapes, excerpts, topic and title', () => {
		const e = notebook(2);
		Object.assign(e.getPage('p2')!, { texts: [textBox('t')], tapes: [tape('tp')], clips: [clip('c')], group: 'Mathe', title: 'Integrals' });
		const before = plain(e.getPage('p2'));
		e.deletePage('p2');
		e.undo();
		assert.deepEqual(plain(e.getPage('p2')), before);
	});
	it('deleting a page keeps its topic in the topic list only if another page or the list has it', () => {
		const e = notebook(2);
		e.getPage('p2')!.group = 'Physik';
		assert.deepEqual(e.getGroups(), ['Physik', 'Standard']);
		e.deletePage('p2');
		assert.deepEqual(e.getGroups(), ['Standard']);
	});
});

describe('duplicating pages', () => {
	it('the copy of a page in the middle pushes the later pages down', () => {
		const e = notebook(3);
		const copy = e.duplicatePage('p2')!;
		assert.deepEqual(ids(e), ['p1', 'p2', copy.id, 'p3']);
		assert.deepEqual(numbers(e), [1, 2, 3, 4]);
		assert.equal(copy.pageNumber, 3);
	});
	it('a titled page gives a copy marked as copy; the original keeps its title', () => {
		const e = notebook(1);
		e.getPage('p1')!.title = 'Vectors';
		assert.equal(e.duplicatePage('p1')!.title, 'Vectors (copy)');
		assert.equal(e.getPage('p1')!.title, 'Vectors');
	});
	it('copies the whole look: format, orientation, paper, topic and paper image', () => {
		const e = notebook(1);
		Object.assign(e.getPage('p1')!, { format: 'a5', orientation: 'landscape', background: 'image', group: 'Mathe', backgroundImage: photo('paper') });
		const { format, orientation, background, group, backgroundImage } = e.duplicatePage('p1')!;
		assert.deepEqual([format, orientation, background, group, backgroundImage?.id], ['a5', 'landscape', 'image', 'Mathe', 'paper']);
	});
	it('text boxes of the copy have the same content but ids of their own', () => {
		const e = notebook(1);
		e.getPage('p1')!.texts = [textBox('a', 'One'), textBox('b', 'Two')];
		const texts = e.duplicatePage('p1')!.texts!;
		assert.deepEqual(texts.map((t) => t.blocks[0]!.runs[0]!.text), ['One', 'Two']);
		assert.equal(new Set(['a', 'b', ...texts.map((t) => t.id)]).size, 4);
	});
	it('changing the text of the copy leaves the original text alone', () => {
		const e = notebook(1);
		e.getPage('p1')!.texts = [textBox('a', 'One')];
		e.duplicatePage('p1')!.texts![0]!.blocks[0]!.runs[0]!.text = 'Changed';
		assert.equal(e.getPage('p1')!.texts![0]!.blocks[0]!.runs[0]!.text, 'One');
	});
	it('links to an excerpt keep pointing at the original: the copy has new excerpt ids', () => {
		const e = notebook(1);
		e.getPage('p1')!.clips = [clip('abc')];
		const [copied] = e.duplicatePage('p1')!.clips!;
		assert.notEqual(copied!.id, 'abc');
		assert.deepEqual({ ...copied, id: 'abc' }, clip('abc'));
	});
	it('tapes are copied with their writing, at the same place, with ids of their own', () => {
		const e = notebook(1);
		e.getPage('p1')!.tapes = [tape('tp', [line('w')])];
		const [copied] = e.duplicatePage('p1')!.tapes!;
		assert.notEqual(copied!.id, 'tp');
		assert.deepEqual(copied!.points.map((p) => [p.x, p.y]), [[10, 10], [200, 10]]);
		assert.deepEqual(copied!.strokes[0]!.points.map((p) => [p.x, p.y]), [[10, 10], [20, 20], [30, 10]]);
	});
	it('locked, front and rotated pictures stay so in the copy', () => {
		const e = notebook(1);
		e.getPage('p1')!.images = [photo('i', { isLocked: true, layer: 'front', rotation: 0.5 })];
		const [img] = e.duplicatePage('p1')!.images;
		assert.deepEqual([img!.isLocked, img!.layer, img!.rotation], [true, 'front', 0.5]);
	});
	it('drawing on the copy does not appear on the original', () => {
		const e = notebook(1);
		const copy = e.duplicatePage('p1')!;
		copy.strokes.push(line('new'));
		assert.deepEqual(e.getPage('p1')!.strokes.map((s) => s.id), ['s1']);
	});
	it('an unknown page cannot be duplicated and adds no undo step', () => {
		const e = notebook(1);
		assert.equal(e.duplicatePage('nope'), null);
		assert.equal(e.canUndo(), false);
	});
	it('a copy of a copy sits right after it', () => {
		const e = notebook(2);
		const a = e.duplicatePage('p1')!;
		const b = e.duplicatePage(a.id)!;
		assert.deepEqual(ids(e), ['p1', a.id, b.id, 'p2']);
	});
	it('a page of 5000 strokes is copied quickly', () => {
		const e = notebook(1);
		e.getPage('p1')!.strokes = Array.from({ length: 5000 }, (_, i) => line(`x${i}`));
		const start = Date.now();
		assert.equal(e.duplicatePage('p1')!.strokes.length, 5000);
		assert.ok(Date.now() - start < 5000);
	});
});

describe('page names', () => {
	const named = (title: string, pageNumber: number) => getPageDisplayName({ ...notebook(1).getPages()[0]!, title, pageNumber });
	it('an untitled page is called by its current number', () => assert.equal(named('', 7), 'Page 7'));
	it('a title that is only an old automatic page number follows the renumbering', () => assert.equal(named('Seite 3', 1), 'Page 1'));
	it('automatic names saved in another language are shown in the current one', () => {
		for (const old of ['página 4', '页面 4', 'صفحة 4', 'पृष्ठ 4']) assert.equal(named(old, 2), 'Page 2', old);
	});
	it('a real title that starts with the word page is kept', () => assert.equal(named('Page 3 of the script', 1), 'Page 3 of the script'));
	it('a title is shown exactly as typed', () => assert.equal(named('  <b>Über</b>  ', 1), '  <b>Über</b>  '));
});

describe('topics', () => {
	it('the topic list is sorted and has no doubles', () => {
		const e = notebook(3);
		['Physik', 'Mathe', 'Physik'].forEach((g, i) => e.setPageGroup(`p${i + 1}`, g));
		assert.deepEqual(e.getGroups(), ['Mathe', 'Physik', 'Standard']);
	});
	it('spaces around a topic name are dropped, so "Mathe " is not a second topic', () => {
		const e = notebook(2);
		e.setPageGroup('p1', '  Mathe ');
		e.setPageGroup('p2', 'Mathe');
		assert.equal(e.getPage('p1')!.group, 'Mathe');
		assert.deepEqual(e.getGroups(), ['Mathe', 'Standard']);
	});
	it('an empty topic name adds no topic', () => {
		const e = notebook(1);
		e.addGroup('   ');
		assert.deepEqual(e.getGroups(), ['Standard']);
	});
	it('a topic stays in the list after its last page left it', () => {
		const e = notebook(1);
		e.setPageGroup('p1', 'Mathe');
		e.setPageGroup('p1', 'Physik');
		assert.deepEqual(e.getGroups(), ['Mathe', 'Physik', 'Standard']);
	});
	it('moving an unknown page into a topic does not create the topic', () => {
		const e = notebook(1);
		e.setPageGroup('nope', 'Ghost');
		assert.deepEqual(e.getGroups(), ['Standard']);
	});
	it('adding a known topic again does not mark the notebook changed', () => {
		const e = notebook(1);
		e.addGroup('Mathe');
		e.getDocument().updatedAt = 5;
		e.addGroup('Mathe');
		assert.equal(e.getDocument().updatedAt, 5);
	});
	it('the topic of a page survives undo of an earlier drawing', () => {
		const e = notebook(1);
		edit(e, 'p1', (p) => p.strokes.push(line('x')));
		e.setPageGroup('p1', 'Mathe');
		e.undo();
		assert.equal(e.getPage('p1')!.group, 'Mathe');
	});
	for (const name of ['__proto__', 'constructor', '<img src=x onerror=alert(1)>', 'ä🙂 / \\ "x"']) {
		it(`the topic name ${JSON.stringify(name)} is just a name and survives saving`, () => {
			const e = notebook(1);
			e.setPageGroup('p1', name);
			const again = open(e.serialize());
			assert.ok(again.getGroups().includes(name));
			assert.equal(again.getPages()[0]!.group, name);
		});
	}
	it('PDF pages inserted after a page join its topic', () => {
		const e = notebook(2);
		e.setPageGroup('p1', 'Mathe');
		const [a] = e.insertPdfPages('p1', 'x.pdf', [{ page: 1, size: { width: 10, height: 20 } }]);
		assert.equal(a!.group, 'Mathe');
	});
	it('PDF pages at the end of the notebook go into the first topic', () => {
		const e = notebook(1);
		e.getDocument().groups = ['Zoo', 'Mathe'];
		assert.equal(e.insertPdfPages(null, 'x.pdf', [{ page: 1, size: { width: 10, height: 20 } }])[0]!.group, 'Zoo');
	});
});

// ----------------------------------------------------
// Undo and redo
// ----------------------------------------------------

describe('undo and redo', () => {
	it('nothing to undo or redo in a freshly opened notebook', () => {
		const e = notebook(2);
		assert.deepEqual([e.canUndo(), e.canRedo(), e.undo(), e.redo()], [false, false, null, null]);
	});

	const kinds: [string, (p: NotebookPage) => void, (p: NotebookPage) => string[]][] = [
		['a text box', (p) => { p.texts = [...(p.texts ?? []), textBox('n')]; }, (p) => (p.texts ?? []).map((x) => x.id)],
		['an excerpt', (p) => { p.clips = [...(p.clips ?? []), clip('n')]; }, (p) => (p.clips ?? []).map((x) => x.id)],
		['a tape', (p) => { p.tapes = [...(p.tapes ?? []), tape('n')]; }, (p) => (p.tapes ?? []).map((x) => x.id)],
		['a picture', (p) => { p.images.push(photo('n')); }, (p) => p.images.map((x) => x.id)],
		['a shape', (p) => { p.strokes.push(rectShape(0, 0, 50, 50, { id: 'n' })); }, (p) => p.strokes.filter((s) => s.shape).map((x) => x.id)],
	];
	for (const [name, add, list] of kinds) {
		it(`adding ${name} is one step: undo removes it, redo brings it back`, () => {
			const e = notebook(1);
			assert.equal(edit(e, 'p1', add), true);
			e.undo();
			assert.deepEqual(list(e.getPage('p1')!), []);
			assert.equal(e.canUndo(), false);
			e.redo();
			assert.deepEqual(list(e.getPage('p1')!), ['n']);
			assert.equal(e.canRedo(), false);
		});
	}
	it('clearing a page with everything on it is one step', () => {
		const e = notebook(1);
		const p = e.getPage('p1')!;
		Object.assign(p, { images: [photo('i')], texts: [textBox('t')], clips: [clip('c')], tapes: [tape('tp')] });
		const full = plain(p);
		edit(e, 'p1', (x) => Object.assign(x, { strokes: [], images: [], texts: [], clips: [], tapes: [] }));
		e.undo();
		assert.deepEqual(plain(e.getPage('p1')), full);
		assert.equal(e.canUndo(), false);
	});
	it('a text box, excerpt or tape added straight into the existing list is noticed and undone too', () => {
		const e = notebook(1);
		Object.assign(e.getPage('p1')!, { texts: [textBox('a')], clips: [clip('a')], tapes: [tape('a')] });
		assert.equal(edit(e, 'p1', (p) => p.texts!.push(textBox('b'))), true);
		assert.equal(edit(e, 'p1', (p) => p.clips!.push(clip('b'))), true);
		assert.equal(edit(e, 'p1', (p) => p.tapes!.push(tape('b'))), true);
		while (e.undo());
		const p = e.getPage('p1')!;
		assert.deepEqual([p.texts!.length, p.clips!.length, p.tapes!.length], [1, 1, 1]);
	});
	it('changing only the order of items is a step of its own', () => {
		const e = notebook(1);
		e.getPage('p1')!.images = [photo('a'), photo('b')];
		assert.equal(edit(e, 'p1', (p) => p.images.reverse()), true);
		e.undo();
		assert.deepEqual(e.getPage('p1')!.images.map((i) => i.id), ['a', 'b']);
	});
	it('replacing an item brings back the very object from before, untouched', () => {
		const e = notebook(1);
		const p = e.getPage('p1')!;
		const original = p.strokes[0]!;
		const copy = plain(original);
		edit(e, 'p1', (x) => { const moved = cloneStroke(original); moved.points.forEach((q) => { q.x += 100; }); x.strokes = [moved]; });
		e.undo();
		assert.equal(e.getPage('p1')!.strokes[0], original);
		assert.deepEqual(plain(original), copy);
	});
	it('drawing after an undo does not change what is stored for later undo steps', () => {
		const e = notebook(1);
		edit(e, 'p1', (p) => p.strokes.push(line('a')));
		edit(e, 'p1', (p) => p.strokes.push(line('b')));
		e.undo();
		edit(e, 'p1', (p) => p.strokes.push(line('c')));
		e.undo();
		e.undo();
		assert.deepEqual(e.getPage('p1')!.strokes.map((s) => s.id), ['s1']);
		e.redo();
		e.redo();
		assert.deepEqual(e.getPage('p1')!.strokes.map((s) => s.id), ['s1', 'a', 'c']);
	});
	it('undo on one page leaves drawings on other pages alone', () => {
		const e = notebook(2);
		edit(e, 'p1', (p) => p.strokes.push(line('a')));
		edit(e, 'p2', (p) => p.strokes.push(line('b')));
		const action = e.undo();
		assert.equal(action?.type === 'page_edit' && action.pageId, 'p2');
		assert.deepEqual(e.getPage('p1')!.strokes.map((s) => s.id), ['s1', 'a']);
		assert.deepEqual(e.getPage('p2')!.strokes.map((s) => s.id), ['s2']);
	});
	it('draw, delete the page, undo twice: page and drawing step both come back', () => {
		const e = notebook(2);
		edit(e, 'p2', (p) => p.strokes.push(line('x')));
		e.deletePage('p2');
		e.undo();
		assert.deepEqual(e.getPage('p2')!.strokes.map((s) => s.id), ['s2', 'x']);
		e.undo();
		assert.deepEqual(e.getPage('p2')!.strokes.map((s) => s.id), ['s2']);
	});
	it('a new page with a drawing disappears with two undos and returns complete with two redos', () => {
		const e = notebook(1);
		const page = e.createPage();
		edit(e, page.id, (p) => p.strokes.push(line('x')));
		e.undo();
		e.undo();
		assert.deepEqual(ids(e), ['p1']);
		e.redo();
		e.redo();
		assert.deepEqual(e.getPage(page.id)!.strokes.map((s) => s.id), ['x']);
	});
	it('removing one of ten inserted PDF pages and undoing everything ends where it began', () => {
		const e = notebook(2);
		const made = e.insertPdfPages('p1', 'a.pdf', Array.from({ length: 10 }, (_, i) => ({ page: i + 1, size: { width: 100, height: 200 } })));
		e.deletePage(made[4]!.id);
		assert.equal(e.getPages().length, 11);
		e.undo();
		assert.deepEqual(e.getPages().slice(1, 11).map((p) => p.pdf?.page), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
		e.undo();
		assert.deepEqual(ids(e), ['p1', 'p2']);
	});
	it('redo of inserted PDF pages puts them back at their place with their size', () => {
		const e = notebook(2);
		const made = e.insertPdfPages('p1', 'a.pdf', [{ page: 3, size: { width: 960, height: 540 } }]);
		e.undo();
		e.redo();
		assert.deepEqual(ids(e), ['p1', made[0]!.id, 'p2']);
		assert.deepEqual(numbers(e), [1, 2, 3]);
		assert.deepEqual(pageDimensions(e.getPages()[1]!), { width: 960, height: 540 });
	});
	it('a page that was duplicated and then deleted leaves its copy untouched through undo and redo', () => {
		const e = notebook(2);
		const copy = e.duplicatePage('p1')!;
		e.deletePage('p1');
		assert.deepEqual(ids(e), [copy.id, 'p2']);
		e.undo();
		assert.deepEqual(ids(e), ['p1', copy.id, 'p2']);
		e.redo();
		assert.deepEqual(ids(e), [copy.id, 'p2']);
	});
	it('page actions and drawings share one history of 35 steps', () => {
		const e = notebook(1);
		for (let i = 0; i < 20; i++) { e.createPage(); edit(e, 'p1', (p) => p.strokes.push(line(`d${i}`))); }
		let n = 0;
		while (e.undo()) n++;
		assert.equal(n, 35);
		assert.equal(e.getPages().length, 1 + 3, 'steps older than 35 stay as they are');
		assert.equal(e.getPage('p1')!.strokes.length, 1 + 2);
	});
	it('after 35 undos all 35 steps can be redone', () => {
		const e = notebook(1);
		for (let i = 0; i < 50; i++) edit(e, 'p1', (p) => p.strokes.push(line(`d${i}`)));
		while (e.undo());
		let n = 0;
		while (e.redo()) n++;
		assert.equal(n, 35);
		assert.equal(e.getPage('p1')!.strokes.length, 51);
	});
	it('undo and redo mark the notebook as changed, so it is saved', () => {
		const e = notebook(1);
		edit(e, 'p1', (p) => p.strokes.push(line('x')));
		e.getDocument().updatedAt = 5;
		e.undo();
		assert.ok(e.getDocument().updatedAt > 5);
		e.getDocument().updatedAt = 5;
		e.redo();
		assert.ok(e.getDocument().updatedAt > 5);
	});
	it('a failed undo at the start of the history does not mark the notebook as changed', () => {
		const e = notebook(1);
		e.getDocument().updatedAt = 5;
		e.undo();
		e.redo();
		assert.equal(e.getDocument().updatedAt, 5);
	});
	it('undo does not add empty excerpt or tape lists to the pages of old notebooks', () => {
		const e = notebook(1);
		edit(e, 'p1', (p) => p.strokes.push(line('x')));
		e.undo();
		assert.equal('clips' in e.getPage('p1')!, false);
		assert.equal('tapes' in e.getPage('p1')!, false);
	});
	it('the undo history is not written into the file', () => {
		const e = notebook(1);
		edit(e, 'p1', (p) => p.strokes.push(line('undone-stroke')));
		e.undo();
		assert.ok(!e.serialize().includes('undone-stroke'));
	});
	it('what is saved after undo and redo is what was on the page', () => {
		const e = notebook(1);
		edit(e, 'p1', (p) => { p.texts = [textBox('t', 'Kept')]; });
		const saved = open(e.serialize()).getPages()[0];
		e.undo();
		e.redo();
		assert.deepEqual(plain(open(e.serialize()).getPages()[0]), plain(saved));
	});
	it('a long random session can be undone and redone step by step with every state exact', () => {
		let seed = 12345;
		const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
		const e = notebook(3);
		const state = () => JSON.stringify(e.getPages().map((p) => [p.id, p.pageNumber, p.strokes.map((s) => s.id), p.images.map((i) => i.id), (p.texts ?? []).map((t) => t.id)]));
		const states = [state()];
		let n = 0;
		while (states.length < 36) {
			const page = e.getPages()[rnd(e.getPages().length)]!;
			const kind = rnd(7);
			let done = true;
			if (kind === 0) e.createPage();
			else if (kind === 1) done = e.deletePage(page.id);
			else if (kind === 2) e.duplicatePage(page.id);
			else if (kind === 3) e.insertPdfPages(page.id, 'a.pdf', [1, 2].map((q) => ({ page: q, size: { width: 9, height: 9 } })));
			else if (kind === 4) done = edit(e, page.id, (p) => { p.strokes = p.strokes.slice(1); });
			else done = edit(e, page.id, (p) => { p.strokes = [...p.strokes, line(`r${n++}`)]; p.images = [...p.images, photo(`q${n}`)]; });
			if (done) states.push(state());
		}
		for (let i = 34; i >= 0; i--) { e.undo(); assert.equal(state(), states[i], `undo to ${i}`); }
		for (let i = 1; i <= 35; i++) { e.redo(); assert.equal(state(), states[i], `redo to ${i}`); }
	});
	it('forty pen strokes on the page: 35 can be undone, five stay', () => {
		const rig = pageRig();
		for (let i = 0; i < 40; i++) rig.drag([[20, 20 + i * 10], [200, 20 + i * 10]], {}, 3);
		assert.equal(rig.strokes.length, 40);
		assert.equal(rig.steps(), 35);
		assert.equal(rig.page.strokes.length, 5);
		rig.destroy();
	});
	it('copies made for editing share nothing that an edit could change behind the history', () => {
		const shape = rectShape(0, 0, 40, 40);
		const before = plain(shape);
		const copy = cloneStroke(shape);
		copy.shape!.handles[0]!.x = 999;
		copy.style.color = '#ffffff';
		copy.points[0]!.y = 999;
		const img = photo('i');
		cloneImage(img).x = 999;
		assert.deepEqual(plain(shape), before);
		assert.equal(img.x, 5);
	});
});

// ----------------------------------------------------
// Files: old, damaged and hostile
// ----------------------------------------------------

describe('opening older notebooks', () => {
	it('a file from the first version (no images, topics or page settings) opens with its strokes', () => {
		const e = open({ id: 'n', title: 'Old', pages: [{ strokes: [line('a')] }, { strokes: [] }] });
		assert.deepEqual(numbers(e), [1, 2]);
		assert.equal(new Set(ids(e)).size, 2);
		assert.deepEqual(e.getPages()[0]!.strokes.map((s) => s.id), ['a']);
		assert.deepEqual(e.getPages().map((p) => [p.format, p.orientation, p.background]), [['a4', 'portrait', 'ruled'], ['a4', 'portrait', 'ruled']]);
		assert.deepEqual(e.getGroups(), ['Standard']);
	});
	it('a file without text boxes, excerpts and tapes saves without inventing them', () => {
		const e = open(notebook(1).serialize());
		const saved = JSON.parse(e.serialize()) as NotebookDocument;
		assert.deepEqual(Object.keys(saved.pages[0]!).filter((k) => ['texts', 'clips', 'tapes'].includes(k)), []);
	});
	it('an old page without topic is found under the topics after a topic is given', () => {
		const e = open({ id: 'n', title: 'Old', pages: [{ strokes: [] }] });
		e.setPageGroup(ids(e)[0]!, 'Mathe');
		assert.deepEqual(e.getGroups(), ['Mathe', 'Standard']);
	});
	it('embedded base64 pictures of old notebooks are kept as they are', () => {
		const e = open(rawWith((p) => { p.images = [photo('i')]; }));
		assert.equal(e.getPages()[0]!.images[0]!.src, 'data:image/png;base64,AAAA');
	});
	it('text in every script survives a save and reload', () => {
		const e = notebook(1);
		e.getPage('p1')!.title = 'Größe 漢字 عربي 🙂\u2028\u0000"\\';
		assert.equal(open(e.serialize()).getPages()[0]!.title, e.getPage('p1')!.title);
	});
	it('saving, loading and saving again gives the same file', () => {
		const e = notebook(2);
		Object.assign(e.getPage('p1')!, { texts: [textBox('t')], clips: [clip('c')], images: [photo('i')], tapes: [tape('tp', [line('w')])] });
		const once = open(e.serialize()).serialize();
		assert.equal(open(once).serialize(), once);
	});
	it('a notebook of 500 pages opens quickly', () => {
		const text = notebook(500).serialize();
		const start = Date.now();
		assert.equal(open(text).getPages().length, 500);
		assert.ok(Date.now() - start < 5000);
	});
	it('a notebook created with default page settings gets them on its first page', () => {
		const [p] = new NotebookEngine(undefined, 'letter', 'landscape', 'dotted').getPages();
		assert.deepEqual([p!.format, p!.orientation, p!.background], ['letter', 'landscape', 'dotted']);
	});
	it('missing page settings are filled with the user defaults when a document is opened directly', () => {
		const doc = { id: 'n', title: '', groups: ['A'], pages: [{ id: 'x' }] } as unknown as NotebookDocument;
		const [p] = new NotebookEngine(doc, 'a5', 'landscape', 'grid').getPages();
		assert.deepEqual([p!.format, p!.orientation, p!.background, p!.pageNumber, p!.strokes, p!.images], ['a5', 'landscape', 'grid', 1, [], []]);
	});
});

describe('opening damaged files', () => {
	const broken: [string, string][] = [
		['an empty file', ''], ['half a file', notebook(2).serialize().slice(0, 300)], ['a web page', '<html></html>'], ['the word null', 'null'],
		['a list', '[]'], ['a number', '42'], ['pages that are text', '{"pages":"x"}'], ['pages as an object', '{"pages":{"length":3}}'],
	];
	for (const [name, text] of broken) {
		it(`${name} is refused with an error instead of opening as an empty notebook`, () => {
			assert.throws(() => NotebookEngine.deserialize(text));
		});
	}
	it('text boxes that are no list are dropped, the drawing stays', () => {
		const p = open(rawWith((x) => { x.texts = { evil: true }; })).getPages()[0]!;
		assert.deepEqual([p.texts, p.strokes.length], [[], 1]);
	});
	it('one broken text box does not take the good one with it', () => {
		const p = open(rawWith((x) => { x.texts = [{ id: 'bad' }, null, 5, textBox('good')]; })).getPages()[0]!;
		assert.deepEqual(p.texts!.map((x) => x.id), ['good']);
	});
	it('excerpts with a repeated id, no size or a negative size are dropped', () => {
		const p = open(rawWith((x) => { x.clips = [clip('a'), clip('a'), { ...clip('b'), width: -5 }, { ...clip('c'), height: null }, 'x']; })).getPages()[0]!;
		assert.deepEqual(p.clips!.map((c) => c.id), ['a']);
	});
	it('a tape without usable points is dropped, a good one keeps its writing', () => {
		const p = open(rawWith((x) => { x.tapes = [{ ...tape('a'), points: [] }, { ...tape('b'), points: [{ x: 'NaN' }] }, tape('c', [line('w')])]; })).getPages()[0]!;
		assert.deepEqual(p.tapes!.map((x) => [x.id, x.strokes.length]), [['c', 1]]);
	});
	it('a picture without image data opens as an empty picture instead of failing', () => {
		const p = open(rawWith((x) => { x.images = [{ id: 'i', x: 0, y: 0, width: 10, height: 10, src: 7 }]; })).getPages()[0]!;
		assert.equal(p.images[0]!.src, '');
	});
	it('a paper image without data opens too', () => {
		const p = open(rawWith((x) => { x.background = 'image'; x.backgroundImage = { id: 'b' }; })).getPages()[0]!;
		assert.equal(p.backgroundImage!.src, '');
	});
	it('topics that are no list fall back to the default topic', () => {
		assert.deepEqual(open(rawWith((_p, d) => { d.groups = 'Mathe'; })).getGroups(), ['Standard']);
	});
	it('an empty page id gets a new one, so the page can be found again', () => {
		const e = open(rawWith((p) => { p.id = ''; }));
		const id = ids(e)[0]!;
		assert.ok(id);
		assert.equal(e.getPage(id), e.getPages()[0]);
	});
	it('an unknown page format is shown as A4', () => {
		const p = open(rawWith((x) => { x.format = 'b5'; })).getPages()[0]!;
		assert.deepEqual(pageDimensions(p), { width: 794, height: 1123 });
	});
	it('a missing page entry (null) does not make the notebook unusable', { todo: 'BUG: deserialize keeps null pages; topics, page lookup and saving views crash on them' }, () => {
		const raw = rawWith(() => undefined) as { pages: unknown[] };
		raw.pages.unshift(null);
		const e = open(raw);
		assert.deepEqual(e.getGroups(), ['Standard']);
		assert.equal(e.getPage('p2')?.strokes.length, 1);
	});
	it('a picture list that is no list costs the pictures, not the whole notebook', { todo: 'BUG: deserialize throws on images that are no list; the view then shows an empty notebook over the real file' }, () => {
		const e = open(rawWith((p) => { p.images = { a: 1 }; }));
		assert.deepEqual(e.getPages()[0]!.images, []);
		assert.equal(e.getPages()[0]!.strokes.length, 1);
	});
	it('a null picture is dropped, the other pictures stay', { todo: 'BUG: deserialize throws on a null picture, so the whole notebook does not open' }, () => {
		const e = open(rawWith((p) => { p.images = [null, photo('good')]; }));
		assert.deepEqual(e.getPages()[0]!.images.map((i) => i.id), ['good']);
	});
	const badStrokes: [string, unknown][] = [
		['null', null], ['a stroke without points', { id: 'x', style: { color: '#000000', width: 2, tool: 'pen', smoothing: 0 } }], ['a stroke without style', { id: 'x', points: [{ x: 1, y: 1 }] }],
	];
	for (const [name, bad] of badStrokes) {
		it(`${name} among the strokes does not stop the page from being drawn`, { todo: 'BUG: strokes are not checked on load; one damaged stroke breaks drawing the page, its preview and the export' }, () => {
			const p = open(rawWith((x) => { (x.strokes as unknown[]).unshift(bad); })).getPages()[0]!;
			const rec = recordingContext(794, 1123);
			drawWholePage(rec.ctx, p, 1, () => null, false);
			assert.ok(rec.calls.some((c) => c.op === 'stroke' && c.strokeStyle === '#242424'));
		});
	}
	it('pages whose saved numbers are wrong are numbered by their position', { todo: 'BUG: deserialize keeps doubled or wrong page numbers until a page is added or deleted' }, () => {
		const e = open(rawWith((p, d) => { p.pageNumber = 2; (d.pages as { pageNumber: number }[])[1]!.pageNumber = 2; }));
		assert.deepEqual(numbers(e), [1, 2]);
	});
	it('two pages with the same id stay two pages when a copy is added and undone', () => {
		const e = open(rawWith((_p, d) => { (d.pages as { id: string }[])[1]!.id = 'p1'; }));
		e.createPage();
		e.undo();
		assert.equal(e.getPages().length, 2);
	});
	it('deleting one of two pages with the same id, undo and redo removes only that one', { todo: 'BUG: doubled page ids are not repaired on load; redo of a delete removes both pages' }, () => {
		const e = open(rawWith((_p, d) => { (d.pages as { id: string }[])[1]!.id = 'p1'; (d.pages as unknown[]).push({ ...notebook(1).getPages()[0], id: 'p3' }); }));
		e.deletePage(ids(e)[0]!);
		e.undo();
		e.redo();
		assert.equal(e.getPages().length, 2);
	});
});

describe('hostile notebook files', () => {
	it('a __proto__ key in the file changes nothing outside the notebook', () => {
		const text = notebook(1).serialize().replace('"pages":[{', '"__proto__":{"polluted":1},"pages":[{"__proto__":{"polluted":1},');
		const e = open(text);
		e.duplicatePage('p1');
		assert.equal(({} as { polluted?: number }).polluted, undefined);
		assert.equal(([] as { polluted?: number }).polluted, undefined);
	});
	it('script text in titles, topics and names stays plain text through saving', () => {
		const evil = '</script><script>globalThis.pwned=1</script>';
		const e = open(rawWith((p, d) => { p.title = evil; p.group = evil; d.title = evil; p.clips = [{ ...clip('a'), name: evil }]; }));
		const again = open(e.serialize()).getPages()[0]!;
		assert.deepEqual([again.title, again.group, again.clips![0]!.name], [evil, evil, evil]);
		assert.equal((globalThis as { pwned?: number }).pwned, undefined);
	});
	it('an excerpt id that could break out of a link is refused', () => {
		const p = open(rawWith((x) => { x.clips = [{ ...clip('a'), id: 'a]] ![[secret' }, { ...clip('b'), id: '../x' }]; })).getPages()[0]!;
		assert.deepEqual(p.clips, []);
	});
	it('a tape cannot smuggle a colour that is no colour, and its width is limited', () => {
		const p = open(rawWith((x) => { x.tapes = [{ ...tape('a'), color: 'url(https://evil.example/x)', width: 1e300 }]; })).getPages()[0]!;
		assert.match(p.tapes![0]!.color, /^#[0-9a-f]{6}$/i);
		assert.ok(p.tapes![0]!.width <= 2000);
	});
	it('a text box as wide as the universe is cut to a sane width', () => {
		const p = open(rawWith((x) => { x.texts = [{ ...textBox('t'), width: 1e308 }]; })).getPages()[0]!;
		assert.ok(p.texts![0]!.width <= 20000);
	});
	it('an excerpt name of a million characters is shortened', () => {
		const p = open(rawWith((x) => { x.clips = [{ ...clip('a'), name: 'x'.repeat(1e6) }]; })).getPages()[0]!;
		assert.ok(p.clips![0]!.name.length <= 200);
	});
	const sizes: [string, unknown][] = [
		['gigantic', { width: 1e12, height: 1e12 }], ['negative', { width: -100, height: -100 }], ['zero', { width: 0, height: 0 }], ['made of text', { width: 'a', height: 'b' }], ['empty', {}],
	];
	for (const [name, size] of sizes) {
		it(`a page size that is ${name} becomes a usable size`, { todo: 'BUG: page.size is not checked on load; a huge one freezes Obsidian while the preview or export draws the paper lines, others give a page without size' }, () => {
			const p = open(rawWith((x) => { x.size = size; })).getPages()[0]!;
			const { width, height } = pageDimensions(p);
			assert.ok(width >= 1 && width <= 100000 && height >= 1 && height <= 100000, `${width} x ${height}`);
		});
	}
	it('an infinite page height (1e999 in the file) becomes a usable size', { todo: 'BUG: page.size is not checked on load; the preview then draws paper lines forever' }, () => {
		const p = open(notebook(1).serialize().replace('"strokes"', '"size":{"width":794,"height":1e999},"strokes"')).getPages()[0]!;
		assert.ok(Number.isFinite(pageDimensions(p).height));
	});
	it('the format "constructor" is an unknown format like any other', { todo: 'BUG: page format is looked up on a plain object; "constructor" gives a page without size' }, () => {
		const p = open(rawWith((x) => { x.format = 'constructor'; })).getPages()[0]!;
		assert.deepEqual(pageDimensions(p), { width: 794, height: 1123 });
	});
	it('a picture that points at a web server is not loaded from there', { todo: 'BUG: image src may be any URL; opening a shared notebook then contacts that server, although the README promises offline use' }, () => {
		const p = open(rawWith((x) => { x.images = [photo('i', { src: 'https://evil.example/track.png' })]; })).getPages()[0]!;
		assert.ok(!/^https?:/.test(p.images[0]!.src));
	});
	it('deeply nested rubbish in unknown fields does not stop the notebook from opening', () => {
		const text = notebook(1).serialize().replace(/^\{/, `{"junk":${'['.repeat(500)}${']'.repeat(500)},`);
		assert.equal(open(text).getPages().length, 1);
	});
	it('100000 broken excerpts and text boxes are sorted out without a freeze', () => {
		const start = Date.now();
		const p = open(rawWith((x) => { x.clips = Array(100000).fill({ id: 'a' }); x.texts = Array(100000).fill({ id: 'a' }); })).getPages()[0]!;
		assert.deepEqual([p.clips!.length, p.texts!.length], [0, 0]);
		assert.ok(Date.now() - start < 8000);
	});
});

// ----------------------------------------------------
// Page settings dialog
// ----------------------------------------------------

describe('page settings', () => {
	/** Opens the dialog; `set` changes a field by its row number, `apply` presses the button. */
	function dialog(page: NotebookPage, groups: string[] = [], pick: (done: (i: PageImage) => void) => void = () => undefined) {
		const el = Object.assign(new FakeElement(), { querySelectorAll: () => [] });
		const make = el.createDiv.bind(el);
		el.createDiv = ((o: never) => Object.assign(make(o), { querySelectorAll: () => [] })) as never;
		const saved: NotebookPage[] = [];
		const proto = Setting.prototype as unknown as { addExtraButton: (f: (b: unknown) => void) => unknown };
		const original = proto.addExtraButton;
		proto.addExtraButton = function (this: unknown, f) {
			const b: Record<string, unknown> = { extraSettingsEl: { toggle() {}, show() {} } };
			for (const k of ['setIcon', 'setTooltip', 'onClick']) b[k] = () => b;
			f(b);
			return this;
		};
		const all = Setting as unknown as { all: { controls: { value: unknown; change: (v: unknown) => void }[] }[] };
		const from = all.all.length;
		const modal = new PageSettingsModal({} as App, page, groups, pick, (p) => saved.push(p));
		Object.assign(modal, { contentEl: el });
		try { modal.onOpen(); } finally { proto.addExtraButton = original; }
		const rows = all.all.slice(from).map((s) => s.controls[0]!);
		const chips = el.findAll('betternotebook-chip');
		const press = (b: FakeElement) => b.listeners.get('click')!.forEach((f) => f({}));
		return { rows, saved, modal, chips, press, set: (row: number, v: unknown) => rows[row]!.change(v), apply: () => press(el.findAll('mod-cta')[0]!) };
	}
	const TITLE = 0, TOPIC = 1, FORMAT = 2, ORIENTATION = 3, PAPER = 4;
	const page = () => notebook(1).getPages()[0]!;

	it('shows the current settings of the page', () => {
		const d = dialog({ ...page(), title: 'T', group: 'G', format: 'a5', orientation: 'landscape', background: 'grid' });
		assert.deepEqual(d.rows.map((r) => r.value), ['T', 'G', 'a5', 'landscape', 'grid']);
	});
	it('apply changes title, topic, format, orientation and paper together and keeps the drawing', () => {
		const p = page();
		const d = dialog(p);
		([[TITLE, ' Limits '], [TOPIC, ' Mathe '], [FORMAT, 'a3'], [ORIENTATION, 'landscape'], [PAPER, 'cornell']] as const).forEach(([r, v]) => d.set(r, v));
		d.apply();
		assert.deepEqual([p.title, p.group, p.format, p.orientation, p.background], ['Limits', 'Mathe', 'a3', 'landscape', 'cornell']);
		assert.equal(p.strokes.length, 1);
		assert.deepEqual(d.saved, [p]);
	});
	it('closing without apply changes nothing', () => {
		const p = page();
		const before = plain(p);
		const d = dialog(p);
		d.set(TITLE, 'x');
		d.set(FORMAT, 'a3');
		d.set(PAPER, 'blank');
		d.modal.onClose();
		assert.deepEqual(plain(p), before);
		assert.deepEqual(d.saved, []);
	});
	it('an emptied title goes back to the page number', () => {
		const p = { ...page(), title: 'Old', pageNumber: 4 };
		const d = dialog(p);
		d.set(TITLE, '   ');
		d.apply();
		assert.equal(getPageDisplayName({ ...p, pageNumber: 2 }), 'Page 2');
	});
	it('strokes drawn while the dialog is open survive apply', () => {
		const p = page();
		const d = dialog(p);
		p.strokes = [...p.strokes, line('late')];
		d.set(PAPER, 'grid');
		d.apply();
		assert.deepEqual(p.strokes.map((s) => s.id), ['s1', 'late']);
	});
	it('a topic chip puts the page into that topic', () => {
		const p = page();
		const d = dialog(p, ['Mathe', 'Physik']);
		d.press(d.chips[1]!);
		d.apply();
		assert.equal(p.group, 'Physik');
	});
	it('choosing an image as paper keeps the old paper until an image was picked', () => {
		const p = page();
		const d = dialog(p);
		d.set(PAPER, 'image');
		d.apply();
		assert.equal(p.background, 'ruled');
	});
	it('a picked image becomes the paper', () => {
		const p = page();
		const d = dialog(p, [], (done) => done(photo('paper')));
		d.set(PAPER, 'image');
		d.apply();
		assert.deepEqual([p.background, p.backgroundImage?.id], ['image', 'paper']);
	});
	it('a PDF page can get lines and later its PDF back', () => {
		const p: NotebookPage = { ...page(), background: 'pdf', pdf: { path: 'a.pdf', page: 2 }, size: { width: 960, height: 540 } };
		const first = dialog(p);
		first.set(PAPER, 'ruled');
		first.apply();
		assert.deepEqual([p.background, p.pdf, p.size], ['ruled', { path: 'a.pdf', page: 2 }, { width: 960, height: 540 }]);
		const second = dialog(p);
		second.set(PAPER, 'pdf');
		second.apply();
		assert.equal(p.background, 'pdf');
	});
});

// ----------------------------------------------------
// Notebooks in the vault
// ----------------------------------------------------

function shelf(paths: string[], settings: Record<string, unknown> = { notebooksFolder: 'Notebooks' }) {
	const vault = fakeVault(paths);
	const store = new NotebookStore(vault.app, { settings } as unknown as BetterNotebookPlugin);
	return { ...vault, store, file: (p: string) => vault.get(p) as TFile, folder: (p: string) => vault.get(p) as TFolder };
}

describe('the notebooks folder', () => {
	it('uses the folder from the settings when it exists', () => assert.equal(shelf(['Uni/', 'Notebooks/'], { notebooksFolder: ' Uni ' }).store.getFolder(), 'Uni'));
	it('falls back to an existing Notebooks folder when the configured one is gone', () => assert.equal(shelf(['Notebooks/'], { notebooksFolder: 'Gone' }).store.getFolder(), 'Notebooks'));
	it('finds a lower-case notebooks folder', () => assert.equal(shelf(['notebooks/'], {}).store.getFolder(), 'notebooks'));
	it('is created under the configured name in an empty vault', async () => {
		const s = shelf([], { notebooksFolder: 'Uni' });
		assert.equal((await s.store.getRootFolder()).path, 'Uni');
		assert.ok(s.get('Uni') instanceof TFolder);
	});
	it('works without any settings', async () => {
		const vault = fakeVault();
		assert.equal((await new NotebookStore(vault.app).getRootFolder()).path, 'Notebooks');
	});
	it('a file that has the folder name is not taken for the folder', async () => {
		await assert.rejects(shelf(['Notebooks']).store.getRootFolder(), /Not a folder/);
	});
});

describe('opening a notebook at start', () => {
	it('the last used notebook opens again', async () => {
		const s = shelf(['Notebooks/A.bnp', 'Notebooks/B.bnp'], { notebooksFolder: 'Notebooks', lastActiveNotebookPath: 'Notebooks/B.bnp' });
		assert.equal((await s.store.resolveOrCreateActiveNotebook()).path, 'Notebooks/B.bnp');
		assert.equal(s.store.getCurrentFilePath(), 'Notebooks/B.bnp');
	});
	it('a last used notebook with the old .bnp.json ending is found under its new name', async () => {
		const s = shelf(['Notebooks/A.bnp', 'Notebooks/B.bnp'], { lastActiveNotebookPath: 'Notebooks/B.bnp.json' });
		assert.equal((await s.store.resolveOrCreateActiveNotebook()).path, 'Notebooks/B.bnp');
	});
	it('when the last one was deleted, the most recently edited notebook opens', async () => {
		const s = shelf(['Notebooks/A.bnp', 'Notebooks/Sub/B.bnp'], { lastActiveNotebookPath: 'Notebooks/Gone.bnp' });
		s.file('Notebooks/Sub/B.bnp').stat.mtime = 99;
		assert.equal((await s.store.resolveOrCreateActiveNotebook()).path, 'Notebooks/Sub/B.bnp');
	});
	it('an empty vault gets one new notebook that can be opened', async () => {
		const s = shelf([]);
		const made = await s.store.resolveOrCreateActiveNotebook();
		assert.equal(made.path, 'Notebooks/New notebook.bnp');
		assert.equal(open(s.read(made.path)).getPages().length, 1);
	});
});

describe('creating and naming notebooks', () => {
	it('a new notebook uses the default paper of the settings and carries its title', async () => {
		const s = shelf([], { defaultPageFormat: 'a5', defaultOrientation: 'landscape', defaultBackground: 'dotted' });
		const made = await s.store.createNewNotebookFile('Analysis');
		const doc = open(s.read(made.path)).getDocument();
		assert.equal(doc.title, 'Analysis');
		assert.deepEqual([doc.pages[0]!.format, doc.pages[0]!.orientation, doc.pages[0]!.background], ['a5', 'landscape', 'dotted']);
	});
	it('settings chosen in the dialog win over the defaults', async () => {
		const s = shelf([], { defaultPageFormat: 'a5', defaultBackground: 'dotted' });
		const made = await s.store.createNewNotebookFile('X', 'a3', 'portrait', 'music');
		const [p] = open(s.read(made.path)).getPages();
		assert.deepEqual([p!.format, p!.background], ['a3', 'music']);
	});
	it('five notebooks of the same name are numbered and none is overwritten', async () => {
		const s = shelf([]);
		const names: string[] = [];
		for (let i = 0; i < 5; i++) names.push((await s.store.createNewNotebookFile('V')).basename);
		assert.deepEqual(names, ['V', 'V 2', 'V 3', 'V 4', 'V 5']);
	});
	const names: [string, string][] = [
		['../../outside', 'New notebook'], ['a/../../b', 'a_.._.._b'], ['C:\\Windows\\x', 'C__Windows_x'], ['what? *now*', 'what_ _now_'], ['.hidden', 'New notebook'], ['  Mathe  ', 'Mathe'], ['<script>|x', '_script__x'],
	];
	for (const [typed, stored] of names) {
		it(`the name ${JSON.stringify(typed)} makes one file inside the notebooks folder`, async () => {
			const s = shelf([]);
			assert.equal((await s.store.createNewNotebookFile(typed)).path, `Notebooks/${stored}.bnp`);
			assert.equal(s.folder('Notebooks').children.length, 1);
		});
	}
	it('renaming to the same name does nothing', async () => {
		const s = shelf(['Notebooks/A.bnp']);
		assert.equal(await s.store.renameNotebookFile(s.file('Notebooks/A.bnp'), 'A'), 'Notebooks/A.bnp');
		assert.ok(s.get('Notebooks/A.bnp'));
	});
	it('renaming cannot move a notebook out of its folder', async () => {
		const s = shelf(['Notebooks/Sub/A.bnp', 'Notebooks/B.bnp']);
		assert.equal(await s.store.renameNotebookFile(s.file('Notebooks/Sub/A.bnp'), 'x/../../B'), 'Notebooks/Sub/x_.._.._B.bnp');
	});
	it('renaming to an empty or hidden name is refused and the notebook keeps its name', async () => {
		const s = shelf(['Notebooks/A.bnp']);
		for (const bad of ['', '   ', '..', '.x']) await assert.rejects(s.store.renameNotebookFile(s.file('Notebooks/A.bnp'), bad), Error, bad);
		assert.ok(s.get('Notebooks/A.bnp'));
	});
	it('renaming to a taken name never overwrites the other notebook', async () => {
		const s = shelf([]);
		s.write('Notebooks/A.bnp', 'a');
		s.write('Notebooks/B.bnp', 'b');
		await assert.rejects(s.store.renameNotebookFile(s.file('Notebooks/A.bnp'), 'B'));
		assert.deepEqual([s.read('Notebooks/A.bnp'), s.read('Notebooks/B.bnp')], ['a', 'b']);
	});
	it('a renamed notebook in the vault root stays there', async () => {
		const s = shelf(['A.bnp']);
		assert.equal(await s.store.renameNotebookFile(s.file('A.bnp'), 'B'), 'B.bnp');
	});
});

describe('moving, listing and deleting notebooks', () => {
	it('the open notebook stays the open one after it was moved', async () => {
		const s = shelf(['Notebooks/A.bnp', 'Notebooks/Sub/']);
		s.store.setCurrentFilePath('Notebooks/A.bnp');
		await s.store.moveNotebook(s.file('Notebooks/A.bnp'), 'Notebooks/Sub');
		assert.equal(s.store.getCurrentFilePath(), 'Notebooks/Sub/A.bnp');
	});
	it('moving another notebook does not change which one is open', async () => {
		const s = shelf(['Notebooks/A.bnp', 'Notebooks/B.bnp', 'Notebooks/Sub/']);
		s.store.setCurrentFilePath('Notebooks/A.bnp');
		await s.store.moveNotebook(s.file('Notebooks/B.bnp'), 'Notebooks/Sub');
		assert.equal(s.store.getCurrentFilePath(), 'Notebooks/A.bnp');
	});
	it('moving keeps the content', async () => {
		const s = shelf(['Notebooks/Sub/']);
		s.write('Notebooks/A.bnp', 'content');
		await s.store.moveNotebook(s.file('Notebooks/A.bnp'), 'Notebooks/Sub');
		assert.equal(s.read('Notebooks/Sub/A.bnp'), 'content');
		assert.equal(s.get('Notebooks/A.bnp'), null);
	});
	it('old .bnp.json notebooks are renamed so Obsidian shows them, with their content', async () => {
		const s = shelf([]);
		s.write('Notebooks/Old.bnp.json', 'content');
		assert.deepEqual((await s.store.listNotebookFiles()).map((f) => f.path), ['Notebooks/Old.bnp']);
		assert.equal(s.read('Notebooks/Old.bnp'), 'content');
	});
	it('an old .bnp.json is left alone when a .bnp of that name exists', async () => {
		const s = shelf([]);
		s.write('Notebooks/Old.bnp.json', 'old');
		s.write('Notebooks/Old.bnp', 'new');
		assert.equal((await s.store.listNotebookFiles()).length, 1);
		assert.deepEqual([s.read('Notebooks/Old.bnp.json'), s.read('Notebooks/Old.bnp')], ['old', 'new']);
	});
	it('a folder that does not exist has no notebooks', async () => assert.deepEqual(await shelf(['Notebooks/']).store.listNotebookFiles('Notebooks/Nope'), []));
	it('a file is not listed as if it were a folder', async () => assert.deepEqual(await shelf(['Notebooks/A.bnp']).store.listNotebookFiles('Notebooks/A.bnp'), []));
	it('delete refuses the backup of a notebook and a note', async () => {
		const s = shelf(['Notebooks/A.bnp.bak', 'Note.md']);
		await assert.rejects(s.store.deleteNotebook(s.file('Notebooks/A.bnp.bak')));
		await assert.rejects(s.store.deleteNotebook(s.file('Note.md')));
		assert.ok(s.get('Notebooks/A.bnp.bak') && s.get('Note.md'));
	});
	it('deleting goes through the trash, never through a final delete', async () => {
		const s = shelf(['Notebooks/A.bnp']);
		const trashed: string[] = [];
		((s.app as unknown as { fileManager: unknown }).fileManager as { trashFile: (f: TFile) => Promise<void> }).trashFile = async (f) => void trashed.push(f.path);
		await s.store.deleteNotebook(s.file('Notebooks/A.bnp'));
		assert.deepEqual(trashed, ['Notebooks/A.bnp']);
	});
});

describe('folders', () => {
	it('a folder can be created inside another one', async () => {
		const s = shelf(['Notebooks/Mathe/']);
		assert.equal((await s.store.createFolder('Woche 1', 'Notebooks/Mathe')).path, 'Notebooks/Mathe/Woche 1');
	});
	it('the same folder name may exist in two places', async () => {
		const s = shelf(['Notebooks/A/Exercises/', 'Notebooks/B/']);
		assert.equal((await s.store.createFolder('Exercises', 'Notebooks/B')).path, 'Notebooks/B/Exercises');
	});
	for (const name of ['..', '../..', './x', '.obsidian']) {
		it(`the folder name ${name} is refused, so nothing is made outside or hidden`, async () => {
			const s = shelf(['Notebooks/']);
			await assert.rejects(s.store.createFolder(name));
			assert.equal(s.folder('Notebooks').children.length, 0);
		});
	}
	it('renaming a folder takes its notebooks along', async () => {
		const s = shelf([]);
		s.write('Notebooks/A/Deep/N.bnp', 'x');
		await s.store.renameFolder(s.folder('Notebooks/A'), 'B');
		assert.equal(s.read('Notebooks/B/Deep/N.bnp'), 'x');
	});
	it('a renamed folder cannot be pushed into another folder by its name', async () => {
		const s = shelf(['Notebooks/A/', 'Notebooks/B/']);
		assert.equal(await s.store.renameFolder(s.folder('Notebooks/A'), 'B/A'), 'Notebooks/B_A');
	});
	it('renaming to the same name is quietly fine', async () => {
		const s = shelf(['Notebooks/A/']);
		assert.equal(await s.store.renameFolder(s.folder('Notebooks/A'), ' A '), 'Notebooks/A');
	});
	it('a folder whose name only begins like the notebooks folder cannot be deleted here', async () => {
		const s = shelf(['Notebooks/', 'Notebooks-Backup/x.bnp']);
		await assert.rejects(s.store.deleteFolder(s.folder('Notebooks-Backup')));
		assert.ok(s.get('Notebooks-Backup/x.bnp'));
	});
	it('labels do not confuse a sibling with a subfolder', () => assert.equal(folderLabel('Notebooks', 'Notebooks-Old/A'), 'Notebooks-Old/A'));
	it('deep folders are labelled with every level', () => assert.equal(folderLabel('N', 'N/a/b/c'), 'a / b / c'));
	it('notebooks in hidden folders are not listed', () => {
		const root = folder('N', [folder('N/.trash', [file('N/.trash/x.bnp')]), file('N/a.bnp')]);
		assert.deepEqual(allNotebooks(root).map((f) => f.path), ['N/a.bnp']);
		assert.equal(listFolders(root).length, 1);
	});
	it('the content count shown before deleting includes files in hidden folders', () => {
		const root = folder('N', [folder('N/.x', [file('N/.x/a.bnp'), file('N/.x/b.png')]), file('N/c.pdf')]);
		assert.deepEqual(folderContents(root), { notebooks: 1, otherFiles: 2 });
	});
	it('an empty folder counts nothing and lists nothing', () => {
		assert.deepEqual(folderContents(folder('N')), { notebooks: 0, otherFiles: 0 });
		assert.deepEqual(notebooksIn(folder('N')), []);
	});
	it('a folder named like a notebook is no notebook', () => {
		assert.equal(isNotebookFile(folder('x.bnp')), false);
		assert.equal(isNotebookFile(file('x.bnp')), true);
		assert.equal(isNotebookFile(file('x.bnp.json')), false);
	});
});

// ----------------------------------------------------
// Pictures as files
// ----------------------------------------------------

type G = Record<string, unknown>;
const g = globalThis as unknown as G;

describe('pictures stored as files', () => {
	const PNG = 'data:image/png;base64,iVBORw0KGgo=';
	let natural = { width: 10, height: 10 };
	let fails = false;
	let made: string[] = [];
	let revoked: string[] = [];
	const saved: G = {};
	beforeEach(() => {
		natural = { width: 10, height: 10 };
		fails = false;
		made = [];
		revoked = [];
		Object.assign(saved, { Image: g.Image, createEl: g.createEl, create: URL.createObjectURL, revoke: URL.revokeObjectURL, error: console.error });
		console.error = () => undefined;
		URL.createObjectURL = () => { const u = `blob:${made.length}`; made.push(u); return u; };
		URL.revokeObjectURL = (u: string) => void revoked.push(u);
		g.Image = class {
			onload: (() => void) | null = null;
			onerror: (() => void) | null = null;
			naturalWidth = natural.width;
			naturalHeight = natural.height;
			set src(_v: string) { queueMicrotask(() => (fails ? this.onerror : this.onload)?.()); }
		};
		g.createEl = () => {
			const c = { width: 0, height: 0, getContext: () => ({ drawImage: () => undefined }), toDataURL: (type: string) => `data:${type};base64,${c.width}x${c.height}` };
			return c;
		};
	});
	afterEach(() => {
		Object.assign(g, { Image: saved.Image, createEl: saved.createEl });
		URL.createObjectURL = saved.create as typeof URL.createObjectURL;
		URL.revokeObjectURL = saved.revoke as typeof URL.revokeObjectURL;
		console.error = saved.error as typeof console.error;
	});

	function disk(start: Record<string, string> = {}) {
		const files = new Map<string, { file: TFile; data: Uint8Array }>();
		const put = (path: string, data: Uint8Array) => { const f = file(path); files.set(path, { file: f, data }); return f; };
		for (const [p, d] of Object.entries(start)) put(p, new TextEncoder().encode(d));
		const reads: string[] = [];
		const state = { writeError: false, readError: false };
		const app = {
			vault: {
				getAbstractFileByPath: (p: string) => files.get(p)?.file ?? null,
				createBinary: async (p: string, d: ArrayBuffer) => { if (state.writeError) throw new Error('disk full'); return put(p, new Uint8Array(d)); },
				readBinary: async (f: TFile) => { reads.push(f.path); if (state.readError) throw new Error('not synced'); return files.get(f.path)!.data.slice().buffer; },
			},
			fileManager: { getAvailablePathForAttachment: async (name: string) => { let p = `att/${name}`; for (let i = 1; files.has(p); i++) p = `att/${i}-${name}`; return p; } },
			metadataCache: { getFirstLinkpathDest: (name: string) => [...files.values()].find((f) => f.file.name === name)?.file ?? null },
		} as unknown as App;
		return { app, files, reads, state, store: new ImageFiles(app) };
	}
	function docWith(...images: Partial<PageImage>[]): NotebookDocument {
		const doc = notebook(1).getDocument();
		doc.pages[0]!.images = images.map((o, i) => photo(`i${i}`, { src: PNG, ...o }));
		return doc;
	}
	const saveOf = (store: ImageFiles, doc: NotebookDocument) => JSON.parse(JSON.stringify(doc, store.replacer())) as NotebookDocument;

	const types: [string, string][] = [['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/webp', 'webp'], ['image/gif', 'gif'], ['image/svg+xml', 'svg'], ['image/bmp', 'bmp'], ['image/avif', 'avif']];
	for (const [mime, ext] of types) {
		it(`a pasted ${mime} becomes a .${ext} file that is read back as ${mime}`, async () => {
			const d = disk();
			const doc = docWith({ src: `data:${mime};base64,AAAA` });
			await d.store.externalize(doc, 'N/A.bnp', 'A');
			const path = doc.pages[0]!.images[0]!.vaultPath!;
			assert.ok(path.endsWith(`.${ext}`), path);
			assert.equal(mimeForExtension(path.split('.').pop()!), mime);
		});
	}
	it('an ending in capitals from a camera is understood', () => assert.equal(mimeForExtension('JPG'), 'image/jpeg'));
	it('the same picture on two pages is written once', async () => {
		const d = disk();
		const doc = docWith({}, {});
		await d.store.externalize(doc, 'A.bnp', 'A');
		assert.equal(d.files.size, 1);
		assert.equal(doc.pages[0]!.images[0]!.vaultPath, doc.pages[0]!.images[1]!.vaultPath);
	});
	it('two saves at the same moment write a picture once', async () => {
		const d = disk();
		const doc = docWith({});
		assert.deepEqual(await Promise.all([d.store.externalize(doc, 'A.bnp', 'A'), d.store.externalize(doc, 'A.bnp', 'A')]), [true, false]);
		assert.equal(d.files.size, 1);
	});
	it('when the disk is full the picture stays inside the notebook', async () => {
		const d = disk();
		d.state.writeError = true;
		const doc = docWith({});
		assert.equal(await d.store.externalize(doc, 'A.bnp', 'A'), false);
		assert.equal(saveOf(d.store, doc).pages[0]!.images[0]!.src, PNG);
	});
	it('a failed write is tried again on the next save', async () => {
		const d = disk();
		d.state.writeError = true;
		const doc = docWith({});
		await d.store.externalize(doc, 'A.bnp', 'A');
		d.state.writeError = false;
		assert.equal(await d.store.externalize(doc, 'A.bnp', 'A'), true);
		assert.equal(d.files.size, 1);
	});
	it('a picture whose file was deleted is written again from memory', async () => {
		const d = disk();
		const doc = docWith({});
		await d.store.externalize(doc, 'A.bnp', 'A');
		d.files.clear();
		const undone = docWith({});
		await d.store.externalize(undone, 'A.bnp', 'A');
		assert.equal(d.files.size, 1);
	});
	it('a text svg with umlauts is stored as UTF-8', async () => {
		const d = disk();
		await d.store.externalize(docWith({ src: `data:image/svg+xml,${encodeURIComponent('<svg>ü</svg>')}` }), 'A.bnp', 'A');
		assert.equal(new TextDecoder().decode([...d.files.values()][0]!.data), '<svg>ü</svg>');
	});
	const evilNames = ['../../.obsidian/plugins/x', 'a\\b', 'x"<>|?*', '   ', '[[link]]#^'];
	for (const name of evilNames) {
		it(`a notebook called ${JSON.stringify(name)} stores its pictures in the attachment folder under a safe name`, async () => {
			const d = disk();
			await d.store.externalize(docWith({}), 'A.bnp', name);
			const [path] = [...d.files.keys()];
			assert.match(path!, /^att\/[^\\/:*?"<>|#^[\]]+\.png$/);
		});
	}
	for (const src of ['data:text/html,<script>alert(1)</script>', 'data:application/javascript;base64,AAAA', 'data:image/png']) {
		it(`"${src.slice(0, 32)}" is never written into the vault`, async () => {
			const d = disk();
			const doc = docWith({ src });
			assert.equal(await d.store.externalize(doc, 'A.bnp', 'A'), false);
			assert.equal(d.files.size, 0);
			assert.equal(saveOf(d.store, doc).pages[0]!.images[0]!.src, src);
		});
	}
	it('a made-up image type cannot choose the file ending', { todo: 'BUG: EXT_BY_MIME is a plain object: "data:constructor,x" writes a file ending in function source text' }, async () => {
		const d = disk();
		await d.store.externalize(docWith({ src: 'data:constructor,x' }), 'A.bnp', 'A');
		assert.equal(d.files.size, 0);
	});
	it('one unreadable svg does not stop the other pictures from being stored', { todo: 'BUG: decodeURIComponent throws outside the try in ImageFiles.write; every later picture stays embedded' }, async () => {
		const d = disk();
		await d.store.externalize(docWith({ src: 'data:image/svg+xml,<svg width="100%"/>' }, {}), 'A.bnp', 'A').catch(() => undefined);
		assert.ok([...d.files.keys()].some((p) => p.endsWith('.png')));
	});
	it('a blob address is never saved, because it is dead after a restart', () => {
		const d = disk();
		const out = saveOf(d.store, docWith({ src: 'blob:1', vaultPath: 'att/a.png' })).pages[0]!.images[0]!;
		assert.deepEqual([out.src, out.vaultPath], [undefined, 'att/a.png']);
	});
	it('a picture that was moved to another folder is found by name and the new place is saved', async () => {
		const d = disk({ 'new/a.png': 'x' });
		const doc = docWith({ src: '', vaultPath: 'old/a.png' });
		assert.deepEqual([...(await d.store.loadDocument(doc, 'A.bnp'))], ['p1']);
		assert.equal(doc.pages[0]!.images[0]!.vaultPath, 'new/a.png');
	});
	it('a missing picture keeps its path, so it shows up once the file is synced', async () => {
		const d = disk();
		const doc = docWith({ src: '', vaultPath: 'att/a.png' });
		assert.equal((await d.store.loadDocument(doc, 'A.bnp')).size, 0);
		const [again] = NotebookEngine.deserialize(JSON.stringify(saveOf(d.store, doc))).pages;
		d.files.set('att/a.png', { file: file('att/a.png'), data: new Uint8Array(1) });
		const later = { ...doc, pages: [again!] };
		assert.equal((await d.store.loadDocument(later, 'A.bnp')).size, 1);
	});
	it('a file that cannot be read leaves the picture empty and loads the others', async () => {
		const d = disk({ 'att/a.png': 'x', 'att/b.png': 'y' });
		const vault = (d.app as unknown as { vault: { readBinary: (f: TFile) => Promise<ArrayBuffer> } }).vault;
		const read = vault.readBinary;
		vault.readBinary = async (f: TFile) => { if (f.path === 'att/a.png') throw new Error('locked'); return read(f); };
		const doc = docWith({ src: '', vaultPath: 'att/a.png' }, { src: '', vaultPath: 'att/b.png' });
		await d.store.loadDocument(doc, 'A.bnp');
		assert.deepEqual(doc.pages[0]!.images.map((i) => !!i.src), [false, true]);
	});
	it('a path that is no text does not stop the other pictures from loading', { todo: 'BUG: vaultPath is not checked on load; a number there makes loadDocument throw and later pictures stay blank' }, async () => {
		const d = disk({ 'att/b.png': 'y' });
		const doc = docWith({ src: '', vaultPath: 5 as never }, { src: '', vaultPath: 'att/b.png' });
		await d.store.loadDocument(doc, 'A.bnp').catch(() => undefined);
		assert.ok(doc.pages[0]!.images[1]!.src);
	});
	it('paths that leave the vault find nothing and read nothing', async () => {
		const d = disk({ 'att/a.png': 'x' });
		for (const p of ['../../../etc/passwd', '/etc/passwd', 'file:///etc/passwd', '..\\x.png']) assert.equal(await d.store.load(p, 'A.bnp'), null, p);
		assert.deepEqual(d.reads, []);
	});
	it('a picture used ten times is read from disk once', async () => {
		const d = disk({ 'att/a.png': 'x' });
		await d.store.loadDocument(docWith(...Array.from({ length: 10 }, () => ({ src: '', vaultPath: 'att/a.png' }))), 'A.bnp');
		assert.deepEqual(d.reads, ['att/a.png']);
	});
	it('the uncropped original of a picture is loaded too', async () => {
		const d = disk({ 'att/a.png': 'x', 'att/o.png': 'y' });
		const doc = docWith({ src: '', vaultPath: 'att/a.png', originalVaultPath: 'att/o.png' });
		await d.store.loadDocument(doc, 'A.bnp');
		assert.ok(doc.pages[0]!.images[0]!.originalSrc);
		assert.notEqual(doc.pages[0]!.images[0]!.originalSrc, doc.pages[0]!.images[0]!.src);
	});
	it('a loaded picture is not written a second time when saving', async () => {
		const d = disk({ 'att/a.png': 'x' });
		natural = { width: 4000, height: 3000 };
		const doc = docWith({ src: '', vaultPath: 'att/a.png' });
		await d.store.loadDocument(doc, 'A.bnp');
		assert.equal(await d.store.externalize(doc, 'A.bnp', 'A'), false);
		assert.equal(saveOf(d.store, doc).pages[0]!.images[0]!.src, undefined);
	});
	it('closing the notebook gives the memory of all pictures back', async () => {
		const d = disk({ 'att/a.png': 'x', 'att/b.png': 'y' });
		await d.store.loadDocument(docWith({ src: '', vaultPath: 'att/a.png' }, { src: '', vaultPath: 'att/b.png' }), 'A.bnp');
		d.store.dispose();
		assert.deepEqual(revoked.sort(), made.sort());
		assert.equal(made.length, 2);
	});
	it('a picture that is no picture is still kept with its file', async () => {
		fails = true;
		const d = disk({ 'att/a.png': 'garbage' });
		assert.deepEqual(await d.store.load('att/a.png', 'A.bnp'), { path: 'att/a.png', src: 'blob:0' });
	});
	const el = (w: number, h: number) => ({ naturalWidth: w, naturalHeight: h }) as HTMLImageElement;
	it('a photo larger than the limit is shrunk to it with its proportions', () => {
		assert.equal(downscaleImage(el(4000, 2000), 'blob:x'), 'data:image/jpeg;base64,1600x800');
		assert.equal(downscaleImage(el(1000, 8000), 'blob:x'), 'data:image/jpeg;base64,200x1600');
	});
	it('a picture exactly at the limit is not touched', () => assert.equal(downscaleImage(el(MAX_IMAGE_SIDE, 10), 'blob:x'), 'blob:x'));
	it('a large PNG stays a PNG, so its transparency survives', () => {
		assert.match(downscaleImage(el(3200, 3200), `data:image/png;base64,${'A'.repeat(100)}`), /^data:image\/png/);
	});
	it('a vector image is never turned into pixels', () => {
		const svg = `data:image/svg+xml;base64,${'A'.repeat(100)}`;
		assert.equal(downscaleImage(el(9000, 9000), svg), svg);
	});
	it('a shrunk version that would need more space than the original is not used', () => {
		assert.equal(downscaleImage(el(3000, 3000), 'data:image/gif,x'), 'data:image/gif,x');
	});
	it('a picture that did not load keeps its address', () => assert.equal(downscaleImage(el(0, 0), 'blob:x'), 'blob:x'));
});

// ----------------------------------------------------
// Page previews
// ----------------------------------------------------

describe('page previews in the sidebar', () => {
	let idle: (() => void)[] = [];
	let watch: ((e: unknown[]) => void) | null = null;
	let observed: unknown[] = [];
	let loads: { src: string; onload: () => void; complete: boolean; naturalWidth: number; naturalHeight: number; late: (() => void)[] }[] = [];
	const saved: G = {};
	beforeEach(() => {
		idle = [];
		observed = [];
		loads = [];
		Object.assign(saved, { window: g.window, createEl: g.createEl, Image: g.Image, IntersectionObserver: g.IntersectionObserver });
		g.window = { requestIdleCallback: (f: () => void) => idle.push(f), cancelIdleCallback: () => { idle = []; }, setTimeout };
		g.createEl = () => {
			const rec = recordingContext();
			const c = { width: 0, height: 0, style: {} as Record<string, string>, dataset: {}, rec, ownerDocument: { defaultView: { devicePixelRatio: 1 } }, getContext: () => rec.ctx };
			(rec.values as { canvas: unknown }).canvas = c;
			return c;
		};
		g.Image = class {
			src = ''; onload = () => undefined; complete = false; naturalWidth = 40; naturalHeight = 30; late: (() => void)[] = [];
			constructor() { loads.push(this as never); }
			addEventListener(_t: string, f: () => void) { this.late.push(f); }
		};
		g.IntersectionObserver = class {
			constructor(f: (e: unknown[]) => void) { watch = f; }
			observe(x: unknown) { observed.push(x); }
			unobserve(x: unknown) { observed = observed.filter((o) => o !== x); }
			disconnect() { observed = []; }
		};
	});
	afterEach(() => void Object.assign(g, saved));

	type Thumb = { width: number; height: number; style: Record<string, string>; rec: ReturnType<typeof recordingContext> };
	const runIdle = () => { const run = idle; idle = []; run.forEach((f) => f()); };
	const settle = () => { for (let i = 0; i < 50 && idle.length; i++) runIdle(); };
	const show = (t: unknown, isIntersecting = true) => watch!([{ target: t, isIntersecting }]);
	const drawings = (t: Thumb) => t.rec.calls.filter((c) => c.op === 'fillRect').length;
	function sidebar(n = 1, app?: App) {
		const e = notebook(n);
		const thumbs = new PageThumbnails((id) => e.getPage(id), app);
		return { e, thumbs, get: (id: string) => thumbs.get(id) as unknown as Thumb };
	}

	it('a preview outside the visible list is not drawn', () => {
		const s = sidebar();
		s.get('p1');
		settle();
		assert.equal(idle.length, 0);
		assert.equal(drawings(s.get('p1')), 0);
	});
	it('a preview is drawn once it scrolls into view, with the drawing on it', () => {
		const s = sidebar();
		const t = s.get('p1');
		show(t);
		settle();
		assert.equal(drawings(t), 1);
		assert.ok(t.rec.calls.some((c) => c.op === 'stroke' && c.strokeStyle === '#242424'));
	});
	it('previews keep the proportions of the page', () => {
		const s = sidebar(3);
		s.e.getPage('p2')!.orientation = 'landscape';
		s.e.getPage('p3')!.size = { width: 1000, height: 500 };
		const sizes = ['p1', 'p2', 'p3'].map((id) => { const t = s.get(id); show(t); settle(); return [t.width, t.height]; });
		assert.deepEqual(sizes, [[THUMB_WIDTH, 79], [THUMB_WIDTH, 40], [THUMB_WIDTH, 28]]);
	});
	it('only one preview is drawn per idle moment, so writing stays smooth', () => {
		const s = sidebar(4);
		const all = ['p1', 'p2', 'p3', 'p4'].map(s.get);
		all.forEach((t) => show(t));
		runIdle();
		assert.equal(all.filter((t) => drawings(t) > 0).length, 1);
		settle();
		assert.equal(all.filter((t) => drawings(t) > 0).length, 4);
	});
	it('ten changes before the next idle moment cost one redraw', () => {
		const s = sidebar();
		const t = s.get('p1');
		show(t);
		settle();
		for (let i = 0; i < 10; i++) s.thumbs.invalidate('p1');
		settle();
		assert.equal(drawings(t), 2);
	});
	it('an unchanged page is not redrawn when the list is built again', () => {
		const s = sidebar();
		const t = s.get('p1');
		show(t);
		settle();
		assert.equal(s.get('p1'), t);
		show(t);
		settle();
		assert.equal(drawings(t), 1);
	});
	it('a page changed while out of view is redrawn when it comes back', () => {
		const s = sidebar();
		const t = s.get('p1');
		show(t);
		settle();
		show(t, false);
		s.thumbs.invalidate('p1');
		settle();
		assert.equal(drawings(t), 1);
		show(t);
		settle();
		assert.equal(drawings(t), 2);
	});
	it('changing the paper size resizes the preview', () => {
		const s = sidebar();
		const t = s.get('p1');
		show(t);
		settle();
		s.e.getPage('p1')!.orientation = 'landscape';
		s.thumbs.invalidateAll();
		settle();
		assert.equal(t.height, 40);
		assert.equal(t.style.height, '40px');
	});
	it('previews of deleted pages are dropped and free their pixels', () => {
		const s = sidebar(2);
		const [a, b] = [s.get('p1'), s.get('p2')];
		[a, b].forEach((t) => show(t));
		settle();
		s.thumbs.prune(new Set(['p1']));
		assert.deepEqual([b.width, b.height, a.width], [0, 0, THUMB_WIDTH]);
		assert.notEqual(s.get('p2'), b);
	});
	it('a page deleted while its preview waits does not fail', () => {
		const s = sidebar(2);
		show(s.get('p2'));
		s.e.deletePage('p2');
		s.thumbs.prune(new Set(['p1']));
		assert.doesNotThrow(settle);
	});
	it('closing the sidebar stops waiting work and frees everything', () => {
		const s = sidebar();
		const t = s.get('p1');
		show(t);
		s.thumbs.destroy();
		settle();
		assert.equal(drawings(t), 0);
		assert.deepEqual(observed, []);
	});
	it('a picture that loads late appears in the preview', () => {
		const s = sidebar();
		s.e.getPage('p1')!.images = [photo('i')];
		const t = s.get('p1');
		show(t);
		settle();
		assert.equal(t.rec.calls.some((c) => c.op === 'drawImage'), false);
		loads[0]!.complete = true;
		loads[0]!.onload();
		settle();
		assert.equal(t.rec.calls.some((c) => c.op === 'drawImage'), true);
	});
	it('a picture shared by two pages is loaded once and appears on both', () => {
		const s = sidebar(2);
		const both = ['p1', 'p2'].map((id) => { s.e.getPage(id)!.images = [photo(id, { src: 'same' })]; const t = s.get(id); show(t); return t; });
		settle();
		assert.equal(loads.length, 1);
		loads[0]!.complete = true;
		loads[0]!.onload();
		loads[0]!.late.forEach((f) => f());
		settle();
		for (const t of both) assert.ok(t.rec.calls.some((c) => c.op === 'drawImage'));
	});
	it('a picture that is missing leaves the rest of the preview intact', () => {
		const s = sidebar();
		s.e.getPage('p1')!.images = [photo('i', { src: '' })];
		const t = s.get('p1');
		show(t);
		settle();
		assert.equal(loads.length, 0);
		assert.ok(t.rec.calls.some((c) => c.op === 'stroke' && c.strokeStyle === '#242424'));
	});
	it('without support for visibility every preview is simply drawn', () => {
		g.IntersectionObserver = undefined;
		const s = sidebar(2);
		const all = ['p1', 'p2'].map(s.get);
		settle();
		assert.deepEqual(all.map(drawings), [1, 1]);
	});

	describe('of PDF pages', () => {
		let attempts = 0;
		let answer: () => Promise<unknown> = async () => ({ pdf: true });
		const app = {} as App;
		beforeEach(() => {
			attempts = 0;
			answer = async () => ({ pdf: true });
			(pdfSourceFor(app) as unknown as { render: unknown }).render = () => { attempts++; return answer(); };
		});
		afterEach(() => disposePdfSource(app));
		const pdfSidebar = () => {
			const s = sidebar(1, app);
			Object.assign(s.e.getPage('p1')!, { background: 'pdf', pdf: { path: 'a.pdf', page: 1 }, size: { width: 700, height: 900 } });
			return s;
		};
		const tick = () => new Promise((r) => setTimeout(r, 0));

		it('the PDF page appears under the notes when it is rendered', async () => {
			const s = pdfSidebar();
			const t = s.get('p1');
			show(t);
			settle();
			await tick();
			settle();
			const ops = t.rec.calls.map((c) => c.op);
			assert.ok(ops.lastIndexOf('drawImage') > 0 && ops.lastIndexOf('drawImage') < ops.lastIndexOf('stroke'));
		});
		it('writing on a PDF page does not render the PDF again', async () => {
			const s = pdfSidebar();
			show(s.get('p1'));
			settle();
			await tick();
			settle();
			for (let i = 0; i < 5; i++) { s.thumbs.invalidate('p1'); settle(); }
			assert.equal(attempts, 1);
		});
		it('a preview whose PDF was missing appears once the PDF is there', { todo: 'BUG: PageThumbnails remembers a failed PDF render for good; the preview stays white until the sidebar is rebuilt' }, async () => {
			const s = pdfSidebar();
			const t = s.get('p1');
			answer = async () => { throw new Error('missing'); };
			show(t);
			settle();
			await tick();
			answer = async () => ({ pdf: true });
			s.thumbs.invalidate('p1');
			settle();
			await tick();
			settle();
			assert.ok(t.rec.calls.some((c) => c.op === 'drawImage'));
		});
	});
});
