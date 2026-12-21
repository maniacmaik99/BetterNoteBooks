/** One call on the recording context, with the drawing state at that moment. */
export interface Call {
	op: string;
	args: unknown[];
	fillStyle: unknown;
	strokeStyle: unknown;
	globalAlpha: unknown;
	globalCompositeOperation: unknown;
	lineWidth: unknown;
	font: unknown;
}

/** A 2D context that accepts every call and logs it. */
export function recordingContext(width = 100, height = 100): { ctx: CanvasRenderingContext2D; calls: Call[]; values: Record<string, unknown> } {
	const calls: Call[] = [];
	const values: Record<string, unknown> = {
		canvas: { width, height },
		fillStyle: '#000000',
		strokeStyle: '#000000',
		globalAlpha: 1,
		globalCompositeOperation: 'source-over',
		lineWidth: 1,
		font: '10px sans-serif',
		// Not logged: a fixed 6 px per character is enough for layout in tests
		measureText: (text: string) => ({ width: text.length * 6 }),
	};
	const ctx = new Proxy(values, {
		get: (target, prop: string) => {
			if (prop in target) return target[prop];
			return (...args: unknown[]) => {
				calls.push({
					op: prop,
					args,
					fillStyle: target.fillStyle,
					strokeStyle: target.strokeStyle,
					globalAlpha: target.globalAlpha,
					globalCompositeOperation: target.globalCompositeOperation,
					lineWidth: target.lineWidth,
					font: target.font,
				});
			};
		},
		set: (target, prop: string, value) => {
			target[prop] = value;
			return true;
		},
	}) as unknown as CanvasRenderingContext2D;
	return { ctx, calls, values };
}

/** Node has no Path2D: a path that accepts every call is enough. */
export function installPath2D(): void {
	(globalThis as { Path2D?: unknown }).Path2D ??= class {
		moveTo(): void {}
		lineTo(): void {}
		quadraticCurveTo(): void {}
		bezierCurveTo(): void {}
		arc(): void {}
		ellipse(): void {}
		rect(): void {}
		closePath(): void {}
		addPath(): void {}
	};
}
