import { TFile, TFolder } from 'obsidian';

/** A vault folder that can hold notebooks, as the folder picker shows it. */
export interface NotebookFolder {
	/** Vault path of the folder. */
	path: string;
	/** '' for the notebooks folder itself, else its path below it ("Computer science / Exercises"). */
	label: string;
}

export function isNotebookFile(f: unknown): f is TFile {
	return f instanceof TFile && f.name.endsWith('.bnp');
}

function isVisibleFolder(f: unknown): f is TFolder {
	return f instanceof TFolder && !f.name.startsWith('.');
}

/**
 * Label of a folder relative to the notebooks folder: '' for the root,
 * "A / B" below it, and the plain vault path for folders outside it.
 */
export function folderLabel(rootPath: string, folderPath: string): string {
	if (folderPath === rootPath) return '';
	const prefix = `${rootPath}/`;
	if (!folderPath.startsWith(prefix)) return folderPath;
	return folderPath.slice(prefix.length).split('/').join(' / ');
}

/** The notebooks folder followed by all its visible subfolders, sorted by label. */
export function listFolders(root: TFolder): NotebookFolder[] {
	const below: NotebookFolder[] = [];
	const walk = (folder: TFolder): void => {
		for (const child of folder.children) {
			if (!isVisibleFolder(child)) continue;
			below.push({ path: child.path, label: folderLabel(root.path, child.path) });
			walk(child);
		}
	};
	walk(root);
	below.sort((a, b) => a.label.localeCompare(b.label));
	return [{ path: root.path, label: '' }, ...below];
}

const newestFirst = (a: TFile, b: TFile): number => b.stat.mtime - a.stat.mtime;

/** Notebooks directly in a folder, most recently edited first. */
export function notebooksIn(folder: TFolder): TFile[] {
	return folder.children.filter(isNotebookFile).sort(newestFirst);
}

/** Notebooks in a folder and all its visible subfolders, most recently edited first. */
export function allNotebooks(root: TFolder): TFile[] {
	const out: TFile[] = [];
	const walk = (folder: TFolder): void => {
		for (const child of folder.children) {
			if (isNotebookFile(child)) out.push(child);
			else if (isVisibleFolder(child)) walk(child);
		}
	};
	walk(root);
	return out.sort(newestFirst);
}

/** How many notebooks and other files a folder holds, counting all its subfolders. */
export function folderContents(folder: TFolder): { notebooks: number; otherFiles: number } {
	let notebooks = 0;
	let otherFiles = 0;
	const walk = (f: TFolder): void => {
		for (const child of f.children) {
			if (isNotebookFile(child)) notebooks++;
			else if (child instanceof TFile) otherFiles++;
			else if (child instanceof TFolder) walk(child);
		}
	};
	walk(folder);
	return { notebooks, otherFiles };
}
