import { test } from 'node:test';
import assert from 'node:assert/strict';
import { App, TFile } from 'obsidian';
import { ImageFiles } from '../src/storage/image-files';
import { NotebookEngine } from '../src/engine/notebook-engine';
import { NotebookDocument, PageImage } from '../src/types';

const PNG = 'data:image/png;base64,iVBORw0KGgo=';

function fakeApp() {
	const files = new Map<string, ArrayBuffer>();
	const app = {
		vault: {
			createBinary: async (path: string, data: ArrayBuffer) => {
				files.set(path, data);
				const f = new TFile();
				f.path = path;
				return f;
			},
			getAbstractFileByPath: (path: string) => {
				if (!files.has(path)) return null;
				const f = new TFile();
				f.path = path;
				(f as TFile & { extension: string }).extension = 'png';
				return f;
			},
			readBinary: async (f: TFile) => files.get(f.path)!,
		},
		fileManager: {
			getAvailablePathForAttachment: async (name: string) => `attachments/${name}`,
		},
		metadataCache: { getFirstLinkpathDest: () => null },
	};
	return { app: app as unknown as App, files };
}

function docWith(images: PageImage[]): NotebookDocument {
	const engine = new NotebookEngine();
	const doc = engine.getDocument();
	doc.pages[0]!.images = images;
	return doc;
}

const img = (over: Partial<PageImage> = {}): PageImage => ({ id: 'i1', src: PNG, x: 0, y: 0, width: 10, height: 10, ...over });

test('embedded images are written to files and left out of the saved notebook', async () => {
	const { app, files } = fakeApp();
	const store = new ImageFiles(app);
	const doc = docWith([img()]);
	assert.equal(await store.externalize(doc, 'Notebooks/A.bnp', 'A'), true);
	assert.equal(files.size, 1);
	const saved = JSON.parse(JSON.stringify(doc, store.replacer())) as NotebookDocument;
	const out = saved.pages[0]!.images[0]!;
	assert.ok(out.vaultPath?.startsWith('attachments/A-'));
	assert.equal(out.src, undefined);
	// A second save writes nothing new
	assert.equal(await store.externalize(doc, 'Notebooks/A.bnp', 'A'), false);
	assert.equal(files.size, 1);
});

test('a cropped image (new data, old file) gets its own file and keeps the original', async () => {
	const { app, files } = fakeApp();
	const store = new ImageFiles(app);
	const doc = docWith([img()]);
	await store.externalize(doc, 'A.bnp', 'A');
	const image = doc.pages[0]!.images[0]!;
	// what the crop does
	image.originalSrc = image.src;
	image.originalVaultPath = image.vaultPath;
	image.src = 'data:image/png;base64,AAAA';
	image.vaultPath = undefined;
	await store.externalize(doc, 'A.bnp', 'A');
	assert.equal(files.size, 2);
	const out = (JSON.parse(JSON.stringify(doc, store.replacer())) as NotebookDocument).pages[0]!.images[0]!;
	assert.equal(out.src, undefined);
	assert.equal(out.originalSrc, undefined);
	assert.notEqual(out.vaultPath, out.originalVaultPath);
});

test('images that only exist in memory are never lost when saving', () => {
	const { app } = fakeApp();
	const store = new ImageFiles(app);
	// data that is not in sync with its file must stay in the notebook
	const doc = docWith([img({ vaultPath: 'attachments/other.png' })]);
	const out = (JSON.parse(JSON.stringify(doc, store.replacer())) as NotebookDocument).pages[0]!.images[0]!;
	assert.equal(out.src, PNG);
});

test('notebooks saved with files load their images again', async () => {
	const { app } = fakeApp();
	const writer = new ImageFiles(app);
	const doc = docWith([img()]);
	await writer.externalize(doc, 'A.bnp', 'A');
	const json = JSON.stringify(doc, writer.replacer());

	const loaded = NotebookEngine.deserialize(json);
	assert.equal(loaded.pages[0]!.images[0]!.src, '');
	const reader = new ImageFiles(app);
	(globalThis as { URL: typeof URL }).URL.createObjectURL ??= () => 'blob:x';
	// Node has no Image: a small image that loads immediately
	(globalThis as Record<string, unknown>).Image ??= class {
		naturalWidth = 10;
		naturalHeight = 10;
		onload: (() => void) | null = null;
		set src(_v: string) {
			queueMicrotask(() => this.onload?.());
		}
	};
	const changed = await reader.loadDocument(loaded, 'A.bnp');
	assert.equal(changed.size, 1);
	assert.ok(loaded.pages[0]!.images[0]!.src.length > 0);
});

test('an undo that brings back the embedded image does not write a second file', async () => {
	const { app, files } = fakeApp();
	const store = new ImageFiles(app);
	const before = img();
	const snapshot = { ...before }; // undo history keeps an older copy
	const doc = docWith([before]);
	await store.externalize(doc, 'A.bnp', 'A');
	doc.pages[0]!.images = [snapshot]; // undo
	await store.externalize(doc, 'A.bnp', 'A');
	assert.equal(files.size, 1);
	assert.equal(snapshot.vaultPath, before.vaultPath);
});

test('a paper image is stored as a file and kept through save and load', async () => {
	const { app, files } = fakeApp();
	const store = new ImageFiles(app);
	const doc = docWith([]);
	doc.pages[0]!.background = 'image';
	doc.pages[0]!.backgroundImage = img({ id: 'paper' });
	await store.externalize(doc, 'Notebooks/A.bnp', 'A');
	assert.equal(files.size, 1);
	const json = JSON.stringify(doc, store.replacer());
	assert.ok(!json.includes('base64'));

	const loaded = NotebookEngine.deserialize(json);
	assert.equal(loaded.pages[0]!.background, 'image');
	assert.equal(loaded.pages[0]!.backgroundImage?.src, '');
	const changed = await store.loadDocument(loaded, 'Notebooks/A.bnp');
	assert.ok(changed.has(loaded.pages[0]!.id));
	assert.equal(loaded.pages[0]!.backgroundImage?.src, PNG);
});

test('an embedded base64 image is written byte for byte', async () => {
	const { app, files } = fakeApp();
	const store = new ImageFiles(app);
	// "iVBORw0KGgo=" is the PNG signature: 89 50 4E 47 0D 0A 1A 0A
	await store.externalize(docWith([{ id: 'i1', src: PNG, x: 0, y: 0, width: 10, height: 10 } as PageImage]), 'A.bnp', 'A');
	const [data] = [...files.values()];
	assert.deepEqual([...new Uint8Array(data!)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
});
