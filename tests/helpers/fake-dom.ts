/**
 * A tiny stand-in for the HTMLElement parts that Obsidian-style plugin code
 * uses (createDiv, createEl, addClass ...), enough to build UI such as the
 * lasso overlay without a real DOM.
 */
type Listener = (e: unknown) => void;

export class FakeElement {
	children: FakeElement[] = [];
	parent: FakeElement | null = null;
	classes = new Set<string>();
	attrs = new Map<string, string>();
	listeners = new Map<string, Listener[]>();
	dataset: Record<string, string> = {};
	textContent = '';
	offsetWidth = 100;
	style = Object.assign(Object.create(null) as Record<string, string>, {
		setProperty(this: Record<string, string>, k: string, v: string) {
			this[k] = v;
		},
		removeProperty(this: Record<string, string>, k: string) {
			delete this[k];
		},
	});

	constructor(public tag = 'div') {}

	get classList() {
		return {
			add: (...c: string[]) => c.forEach((x) => this.classes.add(x)),
			remove: (...c: string[]) => c.forEach((x) => this.classes.delete(x)),
			contains: (c: string) => this.classes.has(c),
		};
	}

	get win(): unknown {
		return globalThis;
	}

	get ownerDocument(): { defaultView: unknown } {
		return { defaultView: { addEventListener() {}, removeEventListener() {} } };
	}

	private make(tag: string, o?: string | { cls?: string; text?: string; attr?: Record<string, string>; title?: string }): FakeElement {
		const el = new FakeElement(tag);
		const opts = typeof o === 'string' ? { cls: o } : (o ?? {});
		if (opts.cls) opts.cls.split(/\s+/).forEach((c) => el.classes.add(c));
		if (opts.text) el.textContent = opts.text;
		for (const [k, v] of Object.entries(opts.attr ?? {})) el.attrs.set(k, v);
		el.parent = this;
		this.children.push(el);
		return el;
	}

	createDiv(o?: Parameters<FakeElement['make']>[1]): FakeElement {
		return this.make('div', o);
	}
	createSpan(o?: Parameters<FakeElement['make']>[1]): FakeElement {
		return this.make('span', o);
	}
	createEl(tag: string, o?: Parameters<FakeElement['make']>[1]): FakeElement {
		return this.make(tag, o);
	}
	createSvg(tag: string, o?: Parameters<FakeElement['make']>[1]): FakeElement {
		return this.make(tag, o);
	}

	addClass(c: string): void {
		this.classes.add(c);
	}
	removeClass(c: string): void {
		this.classes.delete(c);
	}
	toggleClass(c: string, on: boolean): void {
		if (on) this.classes.add(c);
		else this.classes.delete(c);
	}
	hasClass(c: string): boolean {
		return this.classes.has(c);
	}
	setAttribute(k: string, v: string): void {
		this.attrs.set(k, v);
	}
	getAttribute(k: string): string | null {
		return this.attrs.get(k) ?? null;
	}
	/** Only `.class` selectors. */
	closest(sel: string): FakeElement | null {
		if (this.classes.has(sel.slice(1))) return this;
		return this.parent?.closest(sel) ?? null;
	}
	setText(t: string): void {
		this.textContent = t;
	}
	empty(): void {
		this.children.forEach((c) => (c.parent = null));
		this.children = [];
		this.textContent = '';
	}
	addEventListener(type: string, fn: Listener): void {
		this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
	}
	removeEventListener(type: string, fn: Listener): void {
		this.listeners.set(type, (this.listeners.get(type) ?? []).filter((f) => f !== fn));
	}
	remove(): void {
		if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
		this.parent = null;
	}
	contains(other: FakeElement): boolean {
		return other === this || this.children.some((c) => c.contains(other));
	}
	getBoundingClientRect() {
		return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 };
	}
	setPointerCapture(): void {}
	releasePointerCapture(): void {}

	/** Test helper: all descendants carrying a class. */
	findAll(cls: string): FakeElement[] {
		return this.children.flatMap((c) => [...(c.classes.has(cls) ? [c] : []), ...c.findAll(cls)]);
	}
}
