import { t } from '../i18n';
import { TranslationDict } from '../i18n/types';
import { CalloutType, TextBoxStyle } from '../types';

export interface CalloutInfo {
	type: CalloutType;
	/** Close to Obsidian's callout colours. */
	color: string;
	/** Lucide icon, 24×24 viewBox, stroked (width 2, round caps and joins). */
	icon: string;
	/** Default title. */
	key: keyof TranslationDict;
}

/** Longest title kept (characters). */
export const MAX_CALLOUT_TITLE = 200;

/**
 * The callout types in menu order. The icon paths are Lucide's shapes
 * (pencil, bookmark, flame, lightbulb, help-circle, list, alert-triangle,
 * quote); circles and lines are written as path commands.
 */
export const CALLOUTS: readonly CalloutInfo[] = [
	{
		type: 'note',
		color: '#086ddd',
		key: 'text_callout_note',
		icon:
			'M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z' +
			'M15 5l4 4',
	},
	{
		type: 'keypoint',
		color: '#7852ee',
		key: 'text_callout_keypoint',
		icon: 'M19 21l-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z',
	},
	{
		type: 'important',
		color: '#e93147',
		key: 'text_callout_important',
		icon:
			'M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5' +
			'a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z',
	},
	{
		type: 'tip',
		color: '#00bfbc',
		key: 'text_callout_tip',
		icon:
			'M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5' +
			'M9 18h6M10 22h4',
	},
	{
		type: 'question',
		color: '#e0ac00',
		key: 'text_callout_question',
		icon: 'M2 12a10 10 0 1 0 20 0a10 10 0 1 0-20 0M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3M12 17h.01',
	},
	{
		type: 'example',
		color: '#08b94e',
		key: 'text_callout_example',
		icon: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
	},
	{
		type: 'warning',
		color: '#ec7500',
		key: 'text_callout_warning',
		icon: 'M21.73 18l-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3zM12 9v4M12 17h.01',
	},
	{
		type: 'quote',
		color: '#9e9e9e',
		key: 'text_callout_quote',
		icon:
			'M3 21c3 0 7-1 7-8V5c0-1.25-.756-2.017-2-2H4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2 1 0 1 0 1 1v1c0 1-1 2-2 2s-1 .008-1 1.031V20c0 1 0 1 1 1z' +
			'M15 21c3 0 7-1 7-8V5c0-1.25-.757-2.017-2-2h-4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2h.75c0 2.25.25 4-2.75 4v3c0 1 0 1 1 1z',
	},
];

export { CALLOUT_BAR_WIDTH } from './text-metrics';

/** The box's callout, or undefined for a normal box or an unknown type (a crafted or newer file). */
export function calloutOf(style: TextBoxStyle): CalloutInfo | undefined {
	const type = style.callout;
	return typeof type === 'string' ? CALLOUTS.find((c) => c.type === type) : undefined;
}

/** The user's own title as stored: plain text on one line, at most 200 characters (code points). */
export function cleanCalloutTitle(title: unknown): string {
	if (typeof title !== 'string') return '';
	// By code points: an emoji or other astral character is never cut in half
	return Array.from(title.replace(/[\r\n\t]+/g, ' ')).slice(0, MAX_CALLOUT_TITLE).join('');
}

/** Whether a typed title stores the same as the stored one (blank-only means the default title). */
export function sameCalloutTitle(a: unknown, b: unknown): boolean {
	return cleanCalloutTitle(a).trim() === cleanCalloutTitle(b).trim();
}

/** The header title: the user's own, or the translated type name. Empty for a normal box. */
export function calloutTitle(style: TextBoxStyle): string {
	const c = calloutOf(style);
	if (!c) return '';
	const own = cleanCalloutTitle(style.calloutTitle);
	return own.trim() ? own : t(c.key);
}

/** The design fields a type sets: light background in its colour, no border, radius 4, padding 10. */
export function calloutStyle(type: CalloutType): Partial<TextBoxStyle> {
	const c = CALLOUTS.find((x) => x.type === type);
	if (!c) return {};
	return {
		callout: type,
		background: c.color,
		backgroundOpacity: 0.1,
		borderColor: undefined,
		borderWidth: 0,
		radius: 4,
		padding: 10,
	};
}

/**
 * The style with the type chosen in the menu; `null` (None) removes the
 * callout and its title but keeps the design fields.
 */
export function withCallout(style: TextBoxStyle, type: CalloutType | null): TextBoxStyle {
	const next: TextBoxStyle = { ...style, ...(type ? calloutStyle(type) : {}) };
	if (!type) {
		delete next.callout;
		delete next.calloutTitle;
	}
	delete next.preset;
	for (const k of Object.keys(next) as (keyof TextBoxStyle)[]) {
		if (next[k] === undefined) delete next[k];
	}
	return next;
}

/** The callout fields of a style (kept when a preset is picked). */
export function calloutFields(style: TextBoxStyle): Pick<TextBoxStyle, 'callout' | 'calloutTitle'> {
	const out: Pick<TextBoxStyle, 'callout' | 'calloutTitle'> = {};
	const c = calloutOf(style);
	if (!c) return out;
	out.callout = c.type;
	const title = cleanCalloutTitle(style.calloutTitle);
	if (title.trim()) out.calloutTitle = title;
	return out;
}

/** The style with the user's title; an empty (or blank) title means the default title. */
export function withCalloutTitle(style: TextBoxStyle, title: string): TextBoxStyle {
	const clean = cleanCalloutTitle(title);
	const next: TextBoxStyle = { ...style };
	if (clean.trim()) next.calloutTitle = clean;
	else delete next.calloutTitle;
	return next;
}
