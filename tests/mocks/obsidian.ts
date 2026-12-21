export class Notice {
	constructor(public message: string, public duration?: number) {}
}

export class App {}
export class TFile {
	path = '';
	basename = '';
	name = '';
	extension = '';
	parent: TFolder | null = null;
	stat = { mtime: Date.now() };
}
export class TFolder {
	path = '';
	name = '';
	parent: TFolder | null = null;
	children: any[] = [];
	isRoot(): boolean {
		return this.path === '/' || this.path === '';
	}
}
export function normalizePath(path: string): string {
	return path.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\/|\/$/g, '');
}
export class Plugin {}
export class WorkspaceLeaf {}
export class ItemView {}

export function getLanguage(): string {
	return 'en';
}

export class Component {
	onload(): void {}
	onunload(): void {}
	load(): void {}
	unload(): void {}
	registerEvent(): void {}
	registerDomEvent(): void {}
}
export const Keymap = { isModEvent: (): boolean => false };
export function debounce<T extends (...args: never[]) => unknown>(fn: T): T {
	return fn;
}
export const Platform = { isDesktopApp: false };
export function loadPdfJs(): Promise<unknown> {
	return Promise.reject(new Error('PDF.js is not available in tests'));
}

/** Same contract as Obsidian's helper (the real one is provided by the app). */
export function base64ToArrayBuffer(base64: string): ArrayBuffer {
	const bytes = Buffer.from(base64, 'base64');
	return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/** Icons are not drawn in tests. */
export function setIcon(): void {}

/** Modals are never opened in tests. */
export class Modal {
	constructor(public app: App) {}
	open(): void {}
	close(): void {}
}

/** The editor's DOM is not built in tests. */
export function sanitizeHTMLToDom(): DocumentFragment {
	throw new Error('sanitizeHTMLToDom is not available in tests');
}
