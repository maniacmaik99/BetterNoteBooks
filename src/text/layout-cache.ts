import { PageText } from '../types';
import { Layout, layoutText, Measure } from './text-layout';

interface Entry {
	stack: string;
	layout: Layout;
}

let cache = new WeakMap<PageText, Entry>();

/**
 * Layout of a box, cached per box object. Boxes are immutable, so an entry
 * stays valid until the default font stack changes (theme or font setting)
 * or fonts finish loading (`clearLayoutCache`).
 */
export function boxLayout(box: PageText, measure: Measure, defaultStack: string): Layout {
	const e = cache.get(box);
	if (e && e.stack === defaultStack) return e.layout;
	const layout = safeLayout(box, measure, defaultStack);
	cache.set(box, { stack: defaultStack, layout });
	return layout;
}

/** A box that cannot be laid out (damaged data) gets an empty layout: it is skipped, the page still works. */
function safeLayout(box: PageText, measure: Measure, defaultStack: string): Layout {
	try {
		return layoutText(box, measure, defaultStack);
	} catch (err) {
		console.error('BetterNoteBooks: a text box could not be laid out', err);
		const width = Number.isFinite(box.width) ? box.width : 0;
		return { width, height: 0, contentX: 0, contentY: 0, lines: [], markers: [] };
	}
}

/** Drops every cached layout, e.g. after web fonts loaded and metrics changed. */
export function clearLayoutCache(): void {
	cache = new WeakMap();
}

/**
 * Lets `to` use `from`'s cached layout. Only for a box that differs in
 * position or rotation, which the layout does not depend on (moving and
 * turning with the lasso replace the box on every pointer move).
 */
export function shareLayout(from: PageText, to: PageText): void {
	const e = cache.get(from);
	if (e) cache.set(to, e);
}
