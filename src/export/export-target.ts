import { App, Platform, TFile, normalizePath } from 'obsidian';

/** Where an export goes. File names are given without a folder. */
export interface ExportTarget {
	write(fileName: string, data: ArrayBuffer): Promise<void>;
	/** File or folder to name in the success message. */
	location(): string;
	/** Shows the result in the system's file manager (desktop only). */
	reveal?(): void;
}

/** The parts of Electron and Node that Obsidian's desktop app offers to plugins. */
interface DesktopApi {
	dialog: {
		showSaveDialog(options: object): Promise<{ canceled: boolean; filePath?: string }>;
		showOpenDialog(options: object): Promise<{ canceled: boolean; filePaths: string[] }>;
	};
	shell: { showItemInFolder(path: string): void };
	app: { getPath(name: 'downloads'): string };
	fs: {
		promises: {
			writeFile(path: string, data: Uint8Array): Promise<void>;
			mkdir(path: string): Promise<unknown>;
		};
		existsSync(path: string): boolean;
	};
	path: { join(...parts: string[]): string; dirname(path: string): string };
}

const LAST_FOLDER_KEY = 'betternotebooks-export-folder';

function desktopApi(): DesktopApi | null {
	if (!Platform.isDesktopApp) return null;
	const req = (window as unknown as { require?: (id: string) => unknown }).require;
	if (!req) return null;
	try {
		const { remote } = req('electron') as { remote?: Pick<DesktopApi, 'dialog' | 'shell' | 'app'> };
		if (!remote) return null;
		return {
			dialog: remote.dialog,
			shell: remote.shell,
			app: remote.app,
			fs: req('fs') as DesktopApi['fs'],
			path: req('path') as DesktopApi['path'],
		};
	} catch {
		return null;
	}
}

export function savesToComputer(): boolean {
	return desktopApi() !== null;
}

/**
 * Desktop: asks with the system dialog where to save (a file, or a folder for
 * several files). Mobile has no such dialog, so files go next to the notebook.
 * Returns null if the user cancelled.
 */
export async function chooseExportTarget(
	app: App,
	notebook: TFile,
	name: string,
	extension: string,
	severalFiles: boolean,
): Promise<ExportTarget | null> {
	const api = desktopApi();
	if (!api) return vaultTarget(app, notebook, name, severalFiles);

	const stored: unknown = app.loadLocalStorage(LAST_FOLDER_KEY);
	const startFolder = typeof stored === 'string' && api.fs.existsSync(stored) ? stored : api.app.getPath('downloads');

	if (!severalFiles) {
		const result = await api.dialog.showSaveDialog({
			defaultPath: api.path.join(startFolder, `${name}.${extension}`),
			filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
			// Linux only asks before overwriting when told to
			properties: ['createDirectory', 'showOverwriteConfirmation'],
		});
		if (result.canceled || !result.filePath) return null;
		// Some Linux dialogs do not add the extension
		const chosen = result.filePath;
		const path = chosen.toLowerCase().endsWith(`.${extension}`) ? chosen : freeName(chosen, `.${extension}`, (p) => api.fs.existsSync(p));
		app.saveLocalStorage(LAST_FOLDER_KEY, api.path.dirname(path));
		return {
			write: (_fileName, data) => api.fs.promises.writeFile(path, new Uint8Array(data)),
			location: () => path,
			reveal: () => api.shell.showItemInFolder(path),
		};
	}

	const result = await api.dialog.showOpenDialog({
		defaultPath: startFolder,
		properties: ['openDirectory', 'createDirectory'],
	});
	const parent = result.filePaths[0];
	if (result.canceled || !parent) return null;
	app.saveLocalStorage(LAST_FOLDER_KEY, parent);
	const folder = freeName(api.path.join(parent, name), '', (p) => api.fs.existsSync(p));
	await api.fs.promises.mkdir(folder);
	return {
		write: (fileName, data) => api.fs.promises.writeFile(api.path.join(folder, fileName), new Uint8Array(data)),
		location: () => folder,
		reveal: () => api.shell.showItemInFolder(folder),
	};
}

async function vaultTarget(app: App, notebook: TFile, name: string, severalFiles: boolean): Promise<ExportTarget> {
	const taken = (path: string): boolean => app.vault.getAbstractFileByPath(path) !== null;
	const parent = notebook.parent?.path ?? '';
	let folder = parent;
	if (severalFiles) {
		folder = freeName(normalizePath(`${parent}/${name}`), '', taken);
		await app.vault.createFolder(folder);
	}
	let location = folder;
	return {
		write: async (fileName, data) => {
			const dot = fileName.lastIndexOf('.');
			const path = freeName(normalizePath(`${folder}/${fileName.slice(0, dot)}`), fileName.slice(dot), taken);
			await app.vault.createBinary(path, data);
			if (!severalFiles) location = path;
		},
		location: () => location,
	};
}

/** `base.pdf`, or `base 2.pdf` … if that is taken. */
export function freeName(base: string, extension: string, taken: (path: string) => boolean): string {
	let path = `${base}${extension}`;
	for (let n = 2; taken(path); n++) path = `${base} ${n}${extension}`;
	return path;
}
