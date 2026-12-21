import { TextBoxStyle } from '../types';

export interface TextPreset {
	id: string;
	style: TextBoxStyle;
	color: string;
	italic?: boolean;
}

const INK = '#1f2937';

function preset(
	id: string,
	background: string | undefined,
	borderColor: string | undefined,
	borderWidth: number,
	radius: number,
	extra: Partial<TextPreset> = {},
): TextPreset {
	const style: TextBoxStyle = { radius, borderWidth, backgroundOpacity: 1, padding: 10, preset: id };
	if (background) style.background = background;
	if (borderColor) style.borderColor = borderColor;
	return { id, style, color: INK, ...extra };
}

export function defaultStyle(): TextBoxStyle {
	return { radius: 0, borderWidth: 0, backgroundOpacity: 1, padding: 4, preset: 'plain' };
}

export const PRESETS: TextPreset[] = [
	{ id: 'plain', style: defaultStyle(), color: INK },
	preset('note', '#e8f1fe', undefined, 0, 10),
	preset('key', '#fff6d6', '#f0b429', 1.5, 10),
	preset('task', '#ffffff', '#cbd5e1', 1.5, 10),
	preset('warning', '#fde8e8', '#e02424', 1.5, 8, { color: '#9b1c1c' }),
	preset('quote', '#f3f4f6', undefined, 0, 0, { italic: true }),
	preset('card', '#ffffff', '#e5e7eb', 1, 14),
];
