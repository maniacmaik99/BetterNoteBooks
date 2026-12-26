import { BetterNotebookSettings, DEFAULT_TAPE_COLORS } from '../types';
import { MAX_TAPE_WIDTH } from './page-tapes';

/**
 * Colours and sizes of the study tape tool. The stored arrays may still be
 * those of DEFAULT_SETTINGS: every change assigns a new one.
 */

type TapeSettings = Pick<BetterNotebookSettings, 'tapeColors' | 'tapeColor' | 'tapeWidthSlots' | 'tapeActiveSlotIndex'>;

const DEFAULT_WIDTHS: [number, number] = [36, 60];
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

// A damaged data.json must not give a strip that is invisible or hides nothing
const isColor = (c: unknown): c is string => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c);
const isWidth = (w: unknown): w is number => typeof w === 'number' && w > 0 && w <= MAX_TAPE_WIDTH;

/** The colours to choose from; never empty. */
export function tapeColorsOf(s: TapeSettings): string[] {
	const colors = Array.isArray(s.tapeColors) ? s.tapeColors.filter(isColor) : [];
	return colors.length > 0 ? colors : [...DEFAULT_TAPE_COLORS];
}

export function tapeWidthsOf(s: TapeSettings): [number, number] {
	const stored: readonly unknown[] = Array.isArray(s.tapeWidthSlots) ? s.tapeWidthSlots : [];
	const width = (i: 0 | 1): number => {
		const w = stored[i];
		return isWidth(w) ? w : DEFAULT_WIDTHS[i];
	};
	return [width(0), width(1)];
}

/** What the next strip looks like (width in page px at zoom 1). */
export function tapeStyleOf(s: TapeSettings): { color: string; width: number } {
	const widths = tapeWidthsOf(s);
	return { color: isColor(s.tapeColor) ? s.tapeColor : tapeColorsOf(s)[0]!, width: widths[s.tapeActiveSlotIndex] ?? widths[0] };
}

export function selectTapeColor(s: TapeSettings, hex: string): void {
	s.tapeColor = hex;
}

/** As #rrggbb: the picker also takes short colours and see-through ones, a strip hides what is under it. */
function opaque(hex: string): string {
	const digits = hex.replace('#', '');
	return `#${digits.length >= 6 ? digits.slice(0, 6) : [...digits.slice(0, 3)].map((d) => d + d).join('')}`;
}

export function addTapeColor(s: TapeSettings, picked: string): void {
	const hex = opaque(picked);
	const colors = tapeColorsOf(s);
	if (!colors.some((c) => same(c, hex))) s.tapeColors = [...colors, hex];
	s.tapeColor = hex;
}

/** Removes a colour; removing the last one brings the pastel colours back. */
export function removeTapeColor(s: TapeSettings, hex: string): void {
	const left = tapeColorsOf(s).filter((c) => !same(c, hex));
	s.tapeColors = left.length > 0 ? left : [...DEFAULT_TAPE_COLORS];
	if (same(tapeStyleOf(s).color, hex)) s.tapeColor = s.tapeColors[0]!;
}

export function setTapeWidth(s: TapeSettings, slot: number, width: number): void {
	const [first, second] = tapeWidthsOf(s);
	s.tapeWidthSlots = slot === 0 ? [width, second] : [first, width];
}

/** Diameter of the dot on a size button. */
export function tapeDotSize(width: number): number {
	return Math.max(4, Math.min(18, Math.round(width * 0.25) + 2));
}
