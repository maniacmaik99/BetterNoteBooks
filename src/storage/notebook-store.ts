import { App, TAbstractFile, TFile, TFolder, normalizePath } from 'obsidian';
import type BetterNotebookPlugin from '../main';
import { t } from '../i18n';
import { NotebookEngine } from '../engine/notebook-engine';
import { NotebookDocument, PageDimensions, PageFormat, PageOrientation, PageBackground } from '../types';
import { rewritePdfPaths } from '../pdf/pdf-references';
import { allNotebooks, notebooksIn } from './notebook-folders';

/** Name of a new notebook when none is given. */
/** Name for a notebook nobody named yet, in the user's language. */
export const defaultNotebookName = (): string => t('notebook_new_name');

/** Thrown when a folder would get a name that another folder already has. */
export class FolderExistsError extends Error {
	constructor(path: string) {
		super(`Folder already exists: ${path}`);
		this.name = 'FolderExistsError';
	}
}

/** Makes a user-typed name safe as a file or folder name. */
function safeName(name: string): string {
	const safe = name.replace(/[\\/:*?"<>|]/g, '_').trim();
	if (!safe) throw new Error('empty name');
	// A leading dot hides the folder in Obsidian; '.' and '..' are not names
	if (safe.startsWith('.')) throw new Error('invalid name');
	return safe;
}

/** Joins a folder path and a name; the vault root has the path '/'. */
function joinPath(folderPath: string, name: string): string {
	return normalizePath(folderPath === '/' ? name : `${folderPath}/${name}`);
}

export class NotebookStore {
	/**
	 * Whether a folder already holds a child with this name. Case is ignored,
	 * because Windows and macOS treat "Mathe" and "mathe" as the same name.
	 */
	private nameTaken(folderPath: string, name: string, except?: TAbstractFile): boolean {
		const folder = this.app.vault.getAbstractFileByPath(folderPath === '/' ? '/' : normalizePath(folderPath));
		if (!(folder instanceof TFolder)) return this.app.vault.getAbstractFileByPath(joinPath(folderPath, name)) !== null;
		const lower = name.toLowerCase();
		return folder.children.some((c) => c !== except && c.name.toLowerCase() === lower);
	}

	private app: App;
	private plugin?: BetterNotebookPlugin;
	private currentFilePath: string | null = null;

	constructor(app: App, plugin?: BetterNotebookPlugin) {
		this.app = app;
		this.plugin = plugin;
	}

	public getCurrentFilePath(): string | null {
		return this.currentFilePath;
	}

	public setCurrentFilePath(path: string | null): void {
		this.currentFilePath = path;
	}

	/**
	 * Resolves the target folder path in the vault.
	 * Checks existing 'Notebooks' or 'notebooks' folder to preserve vault organization.
	 */
	public getFolder(): string {
		let configured = this.plugin?.settings?.notebooksFolder?.trim();
		// Settings can come from another device; the folder must stay inside the vault
		if (configured?.split(/[\\/]/).includes('..')) configured = undefined;
		if (configured) {
			const folderAbstract = this.app.vault.getAbstractFileByPath(
				normalizePath(configured),
			);
			if (folderAbstract instanceof TFolder) return configured;
		}

		// Check if 'Notebooks' exists
		const upper = this.app.vault.getAbstractFileByPath('Notebooks');
		if (upper instanceof TFolder) return 'Notebooks';

		// Check if 'notebooks' exists
		const lower = this.app.vault.getAbstractFileByPath('notebooks');
		if (lower instanceof TFolder) return 'notebooks';

		return configured || 'Notebooks';
	}

	/**
	 * Ensures the notebooks directory exists in the vault without throwing on collision.
	 */
	public async ensureFolderExists(): Promise<string> {
		const folderName = this.getFolder();
		const folderPath = normalizePath(folderName);
		const existing = this.app.vault.getAbstractFileByPath(folderPath);
		if (!existing) {
			try {
				await this.app.vault.createFolder(folderPath);
			} catch {
				// Folder may already exist on physical disk adapter
			}
		}
		return folderPath;
	}

	/**
	 * Resolves or creates the active notebook file.
	 */
	public async resolveOrCreateActiveNotebook(): Promise<TFile> {
		await this.ensureFolderExists();

		// 1. Try last active notebook path from settings
		const lastPath = this.plugin?.settings?.lastActiveNotebookPath;
		if (lastPath) {
			const candidatePath = normalizePath(
				lastPath.endsWith('.bnp.json')
					? lastPath.replace(/\.bnp\.json$/, '.bnp')
					: lastPath,
			);
			const abstractFile = this.app.vault.getAbstractFileByPath(candidatePath);
			if (abstractFile instanceof TFile) {
				this.currentFilePath = abstractFile.path;
				return abstractFile;
			}
		}

		// 2. Try any existing notebook file in folder
		const files = await this.listNotebookFiles();
		if (files.length > 0 && files[0]) {
			this.currentFilePath = files[0].path;
			return files[0];
		}

		// 3. Fallback: create default notebook
		const newFile = await this.createNewNotebookFile(defaultNotebookName());
		this.currentFilePath = newFile.path;
		return newFile;
	}

	/**
	 * Creates a new notebook file in the notebooks folder and returns the TFile.
	 */
	public async createNewNotebookFile(
		title?: string,
		format?: PageFormat,
		orientation?: PageOrientation,
		background?: PageBackground,
		folderPath?: string,
	): Promise<TFile> {
		const folder = folderPath ? normalizePath(folderPath) : await this.ensureFolderExists();
		// No usable name: fall back to the default name
		let safeTitle = defaultNotebookName();
		try {
			safeTitle = safeName(title ?? '');
		} catch {
			// keep the default
		}

		// A taken name gets a number: "New notebook 2", "New notebook 3", …
		let finalTitle = safeTitle;
		for (let n = 2; this.nameTaken(folder, `${finalTitle}.bnp`); n++) {
			finalTitle = `${safeTitle} ${n}`;
		}

		const engine = new NotebookEngine(
			undefined,
			format || this.plugin?.settings?.defaultPageFormat || 'a4',
			orientation || this.plugin?.settings?.defaultOrientation || 'portrait',
			background || this.plugin?.settings?.defaultBackground || 'ruled',
		);
		const doc = engine.getDocument();
		doc.title = finalTitle;

		const targetPath = normalizePath(`${folder}/${finalTitle}.bnp`);
		const file = await this.app.vault.create(targetPath, engine.serialize());
		this.currentFilePath = file.path;
		return file;
	}

	/**
	 * Renames a notebook file in the vault.
	 */
	public async renameNotebookFile(
		file: TFile,
		newTitle: string,
	): Promise<string> {
		// Stays in its own folder
		const folder = file.parent?.path ?? (await this.ensureFolderExists());
		const newPath = joinPath(folder, `${safeName(newTitle)}.bnp`);

		if (file.path !== newPath) {
			await this.app.fileManager.renameFile(file, newPath);
			this.currentFilePath = newPath;
		}
		return newPath;
	}

	/** The notebooks folder, created if it is missing. */
	public async getRootFolder(): Promise<TFolder> {
		const path = normalizePath(await this.ensureFolderExists());
		const folder = this.app.vault.getAbstractFileByPath(path);
		if (!(folder instanceof TFolder)) throw new Error(`Not a folder: ${path}`);
		return folder;
	}

	/**
	 * Lists the notebooks directly in one folder, or with no folder given,
	 * every notebook in the notebooks folder and its subfolders.
	 * Legacy .bnp.json files are renamed to .bnp so Obsidian's file explorer shows them.
	 */
	public async listNotebookFiles(folderPath?: string): Promise<TFile[]> {
		const root = await this.getRootFolder();
		const folder = folderPath ? this.app.vault.getAbstractFileByPath(normalizePath(folderPath)) : root;
		if (!(folder instanceof TFolder)) return [];

		for (const child of [...folder.children]) {
			if (child instanceof TFile && child.name.endsWith('.bnp.json')) {
				const migratedPath = joinPath(folder.path, child.name.replace(/\.bnp\.json$/, '.bnp'));
				if (!this.app.vault.getAbstractFileByPath(migratedPath)) {
					try {
						await this.app.fileManager.renameFile(child, migratedPath);
					} catch {
						// ignore
					}
				}
			}
		}

		return folderPath ? notebooksIn(folder) : allNotebooks(root);
	}

	/** Creates a folder below the notebooks folder (or below parentPath). */
	public async createFolder(name: string, parentPath?: string): Promise<TFolder> {
		const parent = parentPath ?? (await this.getRootFolder()).path;
		const safe = safeName(name);
		const path = joinPath(parent, safe);
		if (this.nameTaken(parent, safe)) throw new FolderExistsError(path);
		await this.app.vault.createFolder(path);
		const created = this.app.vault.getAbstractFileByPath(path);
		if (!(created instanceof TFolder)) throw new Error(`Folder was not created: ${path}`);
		return created;
	}

	/** Renames a folder in place. The notebooks folder itself is not renamed here. */
	public async renameFolder(folder: TFolder, newName: string): Promise<string> {
		const root = await this.getRootFolder();
		if (!folder.parent || folder.path === '/') throw new Error('The vault root cannot be renamed');
		if (folder.path === root.path) throw new Error('The notebooks folder is renamed in the settings');
		const safe = safeName(newName);
		const newPath = joinPath(folder.parent.path, safe);
		if (newPath === folder.path) return newPath;
		if (this.nameTaken(folder.parent.path, safe, folder)) throw new FolderExistsError(newPath);
		await this.app.fileManager.renameFile(folder, newPath);
		return newPath;
	}

	/**
	 * Moves a folder below the notebooks folder, with everything in it, to the
	 * trash (Obsidian's trash setting decides: system trash or .trash).
	 */
	public async deleteFolder(folder: TFolder): Promise<void> {
		const root = await this.getRootFolder();
		if (!folder.path.startsWith(`${root.path}/`)) {
			throw new Error('Only folders inside the notebooks folder can be deleted here');
		}
		await this.app.fileManager.trashFile(folder);
	}

	/**
	 * Points every notebook below the notebooks folder at a renamed PDF (or a
	 * renamed folder holding PDFs). Notebooks in `skip` (open ones, which
	 * update themselves) are left alone; files without a match are not written.
	 * Returns how many notebooks changed.
	 */
	public async rewritePdfReferences(oldPath: string, newPath: string, skip?: Set<string>): Promise<number> {
		let changed = 0;
		const inJson = JSON.stringify(oldPath).slice(1, -1);
		for (const file of await this.listNotebookFiles()) {
			if (skip?.has(file.path)) continue;
			// Cheap check first: most notebooks do not mention the path at all
			if (!(await this.app.vault.cachedRead(file)).includes(inJson)) continue;
			await this.app.vault.process(file, (raw) => {
				let doc: NotebookDocument;
				try {
					doc = JSON.parse(raw) as NotebookDocument;
				} catch {
					return raw;
				}
				if (!rewritePdfPaths(doc, oldPath, newPath)) return raw;
				changed++;
				return JSON.stringify(doc, null, raw.startsWith('{\n') ? 2 : undefined);
			});
		}
		return changed;
	}

	/**
	 * Puts a PDF where its notebook lives. From the computer: copied into
	 * `targetFolder`. From the vault: moved there when it lies outside the
	 * notebooks folder, left where it is when it is already filed inside it.
	 * Taken names get a number ("Skript 2.pdf").
	 */
	public async placePdf(
		source: { vaultFile: TFile } | { name: string; data: ArrayBuffer },
		targetFolder: string,
	): Promise<TFile> {
		const target = normalizePath(targetFolder);
		const freePath = (base: string) => {
			let name = base;
			for (let n = 2; this.nameTaken(target, `${name}.pdf`); n++) name = `${base} ${n}`;
			return joinPath(target, `${name}.pdf`);
		};
		if ('vaultFile' in source) {
			const file = source.vaultFile;
			const root = await this.getRootFolder();
			if (file.path.startsWith(`${root.path}/`)) return file;
			await this.app.fileManager.renameFile(file, freePath(file.basename));
			return file;
		}
		let base = source.name.replace(/\.pdf$/i, '');
		try {
			base = safeName(base);
		} catch {
			base = 'PDF';
		}
		return this.app.vault.createBinary(freePath(base), source.data);
	}

	/** Writes a new notebook whose pages are the given PDF pages. */
	public async createPdfNotebook(
		title: string,
		folderPath: string,
		pdfPath: string,
		pages: { page: number; size: PageDimensions }[],
	): Promise<TFile> {
		const file = await this.createNewNotebookFile(title, undefined, undefined, undefined, folderPath);
		await this.app.vault.process(file, (raw) => {
			const engine = new NotebookEngine(NotebookEngine.deserialize(raw));
			const [blank] = engine.getPages();
			engine.insertPdfPages(null, pdfPath, pages);
			if (blank) engine.deletePage(blank.id);
			return engine.serialize();
		});
		return file;
	}

	/** Moves a notebook to the trash (Obsidian's trash setting decides where). */
	public async deleteNotebook(file: TFile): Promise<void> {
		if (!file.name.endsWith('.bnp')) throw new Error('Not a notebook');
		await this.app.fileManager.trashFile(file);
	}

	/** Moves a notebook into a folder; a name that is taken there gets a number ("Name 2"). */
	public async moveNotebook(file: TFile, folderPath: string): Promise<TFile> {
		const target = normalizePath(folderPath);
		if ((file.parent?.path ?? '/') === target) return file;
		let name = file.basename;
		for (let n = 2; this.nameTaken(target, `${name}.bnp`); n++) {
			name = `${file.basename} ${n}`;
		}
		const newPath = joinPath(target, `${name}.bnp`);
		const wasCurrent = this.currentFilePath === file.path;
		await this.app.fileManager.renameFile(file, newPath);
		if (wasCurrent) this.currentFilePath = newPath;
		const moved = this.app.vault.getAbstractFileByPath(newPath);
		return moved instanceof TFile ? moved : file;
	}

	/**
	 * Resolves an image file from the vault to a usable resource URL.
	 */
	public getResourceUrl(file: TFile): string {
		return this.app.vault.getResourcePath(file);
	}
}
