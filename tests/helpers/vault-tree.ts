import { TFile, TFolder } from 'obsidian';

/** Builds a folder node; children get their parent set. */
export function folder(path: string, children: (TFile | TFolder)[] = []): TFolder {
	const f = new TFolder();
	f.path = path;
	f.name = path.split('/').pop() ?? path;
	for (const c of children) c.parent = f;
	f.children = children;
	return f;
}

/** Builds a file node with the given modification time. */
export function file(path: string, mtime = 0): TFile {
	const f = new TFile();
	f.path = path;
	f.name = path.split('/').pop() ?? path;
	const dot = f.name.lastIndexOf('.');
	f.basename = dot > 0 ? f.name.slice(0, dot) : f.name;
	f.extension = dot > 0 ? f.name.slice(dot + 1) : '';
	f.stat = { mtime };
	return f;
}
