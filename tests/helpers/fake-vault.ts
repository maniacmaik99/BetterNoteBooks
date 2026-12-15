import { App, TFile, TFolder } from 'obsidian';
import { file, folder } from './vault-tree';

/** In-memory vault with the calls NotebookStore uses. */
export function fakeVault(paths: string[] = []) {
	const nodes = new Map<string, TFile | TFolder>();
	const contents = new Map<TFile, string>();
	/** Paths whose text was changed by `process`. */
	const writes: string[] = [];
	const root = folder('/');
	nodes.set('/', root);
	const parentPath = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '/');
	const attach = (node: TFile | TFolder) => {
		const parent = nodes.get(parentPath(node.path));
		if (!(parent instanceof TFolder)) throw new Error(`no parent folder for ${node.path}`);
		node.parent = parent;
		parent.children.push(node);
		nodes.set(node.path, node);
	};
	const createFolder = async (p: string) => {
		if (nodes.has(p)) throw new Error('Folder already exists.');
		const f = folder(p);
		attach(f);
		return f;
	};
	const create = async (p: string, data: string) => {
		if (nodes.has(p)) throw new Error('File already exists.');
		const f = file(p, Date.now());
		attach(f);
		contents.set(f, data);
		return f;
	};
	const rename = async (node: TFile | TFolder, newPath: string) => {
		if (nodes.has(newPath)) throw new Error('Destination file already exists!');
		const oldPath = node.path;
		node.parent!.children = node.parent!.children.filter((c) => c !== node);
		// Move the node and everything below it
		for (const [p, n] of [...nodes]) {
			if (p === oldPath || p.startsWith(`${oldPath}/`)) {
				nodes.delete(p);
				n.path = newPath + p.slice(oldPath.length);
				nodes.set(n.path, n);
			}
		}
		const named = file(newPath);
		node.name = named.name;
		if (node instanceof TFile) {
			node.basename = named.basename;
			node.extension = named.extension;
		}
		const parent = nodes.get(parentPath(newPath)) as TFolder;
		node.parent = parent;
		parent.children.push(node);
	};
	for (const p of paths) {
		const isFolder = p.endsWith('/');
		const clean = isFolder ? p.slice(0, -1) : p;
		const parts = clean.split('/');
		for (let i = 1; i < parts.length; i++) {
			const dir = parts.slice(0, i).join('/');
			if (!nodes.has(dir)) attach(folder(dir));
		}
		if (!nodes.has(clean)) attach(isFolder ? folder(clean) : file(clean, 1));
	}
	const app = {
		vault: {
			getAbstractFileByPath: (p: string) => nodes.get(p) ?? null,
			createFolder,
			create,
			createBinary: async (p: string, _data: ArrayBuffer) => {
				if (nodes.has(p)) throw new Error('File already exists.');
				const f = file(p, Date.now());
				attach(f);
				return f;
			},
			read: async (f: TFile) => contents.get(f) ?? '',
			cachedRead: async (f: TFile) => contents.get(f) ?? '',
			process: async (f: TFile, fn: (data: string) => string) => {
				const next = fn(contents.get(f) ?? '');
				if (next !== contents.get(f)) writes.push(f.path);
				contents.set(f, next);
				return next;
			},
		},
		fileManager: {
			renameFile: rename,
			trashFile: async (node: TFile | TFolder) => {
				node.parent!.children = node.parent!.children.filter((c) => c !== node);
				for (const p of [...nodes.keys()]) {
					if (p === node.path || p.startsWith(`${node.path}/`)) nodes.delete(p);
				}
			},
		},
	} as unknown as App;
	const get = (p: string) => nodes.get(p) ?? null;
	/** Sets a file's text (creating the file if needed). */
	const write = (p: string, data: string) => {
		const parts = p.split('/');
		for (let i = 1; i < parts.length; i++) {
			const dir = parts.slice(0, i).join('/');
			if (!nodes.has(dir)) attach(folder(dir));
		}
		if (!nodes.has(p)) attach(file(p, 1));
		contents.set(nodes.get(p) as TFile, data);
	};
	const read = (p: string) => contents.get(nodes.get(p) as TFile);
	return { app, get, write, read, writes };
}
