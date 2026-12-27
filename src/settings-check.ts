import { isPenButtonAction } from './engine/mouse-buttons';
import { ANGLE_STEPS, MAX_ANGLE_RANGE } from './utils/angle-snap';
import { BetterNotebookSettings, DEFAULT_SETTINGS, PAGE_PATTERNS } from './types';

/**
 * Settings come from a file that can be damaged, edited by hand or synced from another version.
 * One wrong value must not keep notebooks from opening: it is replaced by its default.
 */

type Check = (value: unknown) => boolean;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text: Check = (v) => typeof v === 'string';
const flag: Check = (v) => typeof v === 'boolean';
const color: Check = (v) => typeof v === 'string' && /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(v);
const between = (min: number, max: number): Check => (v) => typeof v === 'number' && v >= min && v <= max;
const oneOf = (...allowed: unknown[]): Check => (v) => allowed.includes(v);
const fraction = between(0, 1);
/** Widths and radii in px; far more than any slider offers, but nothing that cannot be drawn. */
const size = between(0.1, 2000);
const slot = oneOf(0, 1);
const dash = oneOf('solid', 'dashed', 'dotted');

const CHECKS: { [K in keyof BetterNotebookSettings]-?: Check } = {
	defaultColor: color,
	defaultWidth: size,
	smoothingFactor: fraction,
	pressureSensitivity: between(0, 10),
	defaultPageFormat: oneOf('a4', 'a3', 'a5', 'letter'),
	defaultOrientation: oneOf('portrait', 'landscape'),
	defaultBackground: oneOf(...PAGE_PATTERNS),
	autosaveIntervalSeconds: between(0, 86400),
	customColors: Array.isArray,
	shapeRecognitionEnabled: flag,
	shapeHoldDurationMs: between(0, 10000),
	eraserMode: oneOf('stroke', 'precision'),
	eraserRadius: size,
	defaultDashStyle: dash,
	penDashStyle: dash,
	highlighterDashStyle: dash,
	shapeDashStyle: dash,
	defaultOpacity: fraction,
	defaultShapeFill: flag,
	defaultShapeFillOpacity: fraction,
	stylusOnlyMode: flag,
	zoomAdaptiveStrokeWidth: flag,
	notebooksFolder: text,
	lastActiveNotebookPath: text,
	penWidthSlots: Array.isArray,
	penActiveSlotIndex: slot,
	eraserRadiusSlots: Array.isArray,
	eraserActiveSlotIndex: slot,
	language: text,
	renderQuality: oneOf('performance', 'balanced', 'quality'),
	penBarrelAction: isPenButtonAction,
	penEraserAction: isPenButtonAction,
	radialLongPress: flag,
	mouseRightAction: isPenButtonAction,
	toolbarHidden: flag,
	showPageThumbnails: flag,
	storeImagesAsFiles: flag,
	showClips: flag,
	angleSnapEnabled: flag,
	angleSnapStep: oneOf(...ANGLE_STEPS),
	angleSnapRange: between(1, MAX_ANGLE_RANGE),
	showAngles: flag,
	tapeColors: Array.isArray,
	tapeColor: color,
	tapeWidthSlots: Array.isArray,
	tapeActiveSlotIndex: slot,
	textDefaults: isObject,
};

/** An emptied list stays empty; a list with nothing usable in it becomes the default. */
function colorsOf(stored: string[], fallback: string[]): string[] {
	const usable = stored.filter(color);
	return usable.length > 0 || stored.length === 0 ? usable : fallback;
}

function pairOf(stored: readonly number[], fallback: [number, number]): [number, number] {
	return [size(stored[0]) ? stored[0]! : fallback[0], size(stored[1]) ? stored[1]! : fallback[1]];
}

/** Complete, usable settings from what was stored. Unknown keys are kept; nothing is shared with DEFAULT_SETTINGS. */
export function checkSettings(stored: unknown): BetterNotebookSettings {
	const defaults = structuredClone(DEFAULT_SETTINGS);
	const settings = { ...defaults, ...(isObject(stored) ? stored : {}) };
	for (const key of Object.keys(CHECKS) as (keyof BetterNotebookSettings)[]) {
		if (!CHECKS[key](settings[key])) Object.assign(settings, { [key]: defaults[key] });
	}
	settings.customColors = colorsOf(settings.customColors, defaults.customColors);
	settings.tapeColors = colorsOf(settings.tapeColors, defaults.tapeColors);
	settings.penWidthSlots = pairOf(settings.penWidthSlots, defaults.penWidthSlots);
	settings.eraserRadiusSlots = pairOf(settings.eraserRadiusSlots, defaults.eraserRadiusSlots);
	settings.tapeWidthSlots = pairOf(settings.tapeWidthSlots, defaults.tapeWidthSlots);
	return settings;
}
