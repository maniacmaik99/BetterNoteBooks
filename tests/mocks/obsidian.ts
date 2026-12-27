export class Notice {
	/** Every notice shown, for tests. */
	static shown: string[] = [];
	constructor(public message: string, public duration?: number) {
		Notice.shown.push(String(message));
	}
	setMessage(message: string): this {
		this.message = message;
		return this;
	}
	hide(): void {}
}

/** Records its entries; tests pick one with `Menu.last.pick('title')`. */
export class MenuItem {
	title = '';
	icon = '';
	disabled = false;
	checked: boolean | null = null;
	run: (() => unknown) | null = null;
	setTitle(t: string): this { this.title = t; return this; }
	setIcon(i: string): this { this.icon = i; return this; }
	setDisabled(d: boolean): this { this.disabled = d; return this; }
	setChecked(c: boolean | null): this { this.checked = c; return this; }
	setSection(): this { return this; }
	onClick(f: () => unknown): this { this.run = f; return this; }
}
export class Menu {
	static last: Menu | null = null;
	items: MenuItem[] = [];
	shown = false;
	addItem(f: (i: MenuItem) => unknown): this { const i = new MenuItem(); f(i); this.items.push(i); return this; }
	addSeparator(): this { return this; }
	setUseNativeMenu(): this { return this; }
	onHide(): void {}
	hide(): void { this.shown = false; }
	showAtMouseEvent(): this { this.shown = true; Menu.last = this; return this; }
	showAtPosition(): this { return this.showAtMouseEvent(); }
	titles(): string[] { return this.items.map((i) => i.title); }
	pick(title: string): unknown {
		const item = this.items.find((i) => i.title === title);
		if (!item) throw new Error(`no menu entry "${title}" in ${this.titles().join(', ')}`);
		return item.run?.();
	}
}

/** Settings rows are recorded; their controls keep the callbacks for tests. */
export class Setting {
	static all: Setting[] = [];
	name = '';
	desc = '';
	controls: { kind: string; value?: unknown; change?: (v: never) => unknown; click?: () => unknown }[] = [];
	settingEl = { toggle(): void {}, addClass(): void {}, remove(): void {} };
	constructor(public containerEl?: unknown) { Setting.all.push(this); }
	setName(n: string): this { this.name = n; return this; }
	setDesc(d: string): this { this.desc = String(d); return this; }
	setHeading(): this { return this; }
	setClass(): this { return this; }
	private control(kind: string, f: (c: never) => unknown): this {
		const state: Setting['controls'][number] = { kind };
		const c: Record<string, unknown> = new Proxy({}, {
			get: (_t, k: string) => (v: never) => {
				if (k === 'setValue') state.value = v;
				if (k === 'onChange') state.change = v;
				if (k === 'onClick') state.click = v;
				return c;
			},
		});
		f(c as never);
		this.controls.push(state);
		return this;
	}
	addToggle(f: (c: never) => unknown): this { return this.control('toggle', f); }
	addText(f: (c: never) => unknown): this { return this.control('text', f); }
	addTextArea(f: (c: never) => unknown): this { return this.control('text', f); }
	addDropdown(f: (c: never) => unknown): this { return this.control('dropdown', f); }
	addSlider(f: (c: never) => unknown): this { return this.control('slider', f); }
	addButton(f: (c: never) => unknown): this { return this.control('button', f); }
	addExtraButton(f: (c: never) => unknown): this { return this.control('button', f); }
	addColorPicker(f: (c: never) => unknown): this { return this.control('color', f); }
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

export class FuzzySuggestModal<T> extends Modal {
	declare item: T;
}
export class SuggestModal<T> extends Modal {
	declare item: T;
}
export class PluginSettingTab {}
export class TextFileView extends ItemView {}
export class FileView extends ItemView {}
export class Scope {
	keys: string[] = [];
	register(_m: string[], key: string): void {
		this.keys.push(key);
	}
}
