import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { AngleSnap, angleSnapOf, cornerAngle, lineAngle, maxRangeFor, snapAngle, snapCorner, snapLineEnd } from '../src/utils/angle-snap';
import { checkSettings } from '../src/settings-check';

const S = (o: Partial<AngleSnap> = {}): AngleSnap => ({ enabled: true, step: 45, range: 3, ...o });
const O = { x: 100, y: 100 };
/** A point `r` away from O; `d` degrees anticlockwise from level. */
const at = (d: number, r = 200) => ({ x: O.x + r * Math.cos((d * Math.PI) / 180), y: O.y - r * Math.sin((d * Math.PI) / 180) });
const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} is not ${b}`);

describe('the end of a line', () => {
	for (const d of [0, 45, 90, 135, 180, 225, 270, 315]) {
		for (const off of [-2.5, 2.5]) {
			it(`${off}° beside ${d}° is caught`, () => {
				const p = snapLineEnd(O, at(d + off), S());
				assert.equal(p.snapped, true);
				near(p.angle, d % 180);
				near(Math.hypot(p.x - O.x, p.y - O.y), 200 * Math.cos((2.5 * Math.PI) / 180));
			});
		}
		it(`4° beside ${d}° stays free`, () => {
			const from = at(d + 4);
			const p = snapLineEnd(O, from, S());
			assert.deepEqual([p.x, p.y, p.snapped], [from.x, from.y, false]);
		});
	}
	it('a level line is exactly level, an upright one exactly upright', () => {
		assert.equal(snapLineEnd(O, at(2), S()).y, O.y);
		assert.equal(snapLineEnd(O, at(181), S()).y, O.y);
		assert.equal(snapLineEnd(O, at(88), S()).x, O.x);
	});
	it('most directions stay free with the default settings', () => {
		let free = 0;
		for (let d = 0; d < 360; d++) if (!snapLineEnd(O, at(d + 0.5), angleSnapOf({})).snapped) free++;
		assert.ok(free / 360 > 0.85, `${free} of 360`);
	});
	it('switched off nothing is caught, the angle is still told', () => {
		const p = snapLineEnd(O, at(1), S({ enabled: false }));
		assert.equal(p.snapped, false);
		near(p.angle, 1);
	});
	it('every step catches its own angles only', () => {
		for (const step of [15, 30, 45, 90]) {
			for (let d = 0; d < 180; d += 15) assert.equal(snapLineEnd(O, at(d + 1), S({ step })).snapped, d % step === 0, `${d}° with ${step}°`);
		}
	});
	it('small steps with a wide range still leave room in between', () => {
		assert.equal(maxRangeFor(15), 5);
		assert.equal(snapLineEnd(O, at(7.5), S({ step: 15, range: 10 })).snapped, false);
	});
	it('a line without length has no direction to catch', () => {
		const p = snapLineEnd(O, O, S());
		assert.deepEqual([p.x, p.y, p.snapped], [O.x, O.y, false]);
	});
});

describe('the angle that is shown', () => {
	it('a line reads like on a set square, whichever end is dragged', () => {
		for (const d of [0, 30, 90, 150]) {
			near(lineAngle(O, at(d)), d);
			near(lineAngle(at(d), O), d);
		}
	});
	it('just below level reads 180 or 0, never 180 for a level line', () => {
		assert.equal(lineAngle(O, at(179.99)), 0);
		assert.equal(lineAngle(O, { x: 0, y: 100 }), 0);
	});
	it('a corner reads its inner angle in either order', () => {
		near(cornerAngle(O, at(0), at(60)), 60);
		near(cornerAngle(O, at(60), at(0)), 60);
		near(cornerAngle(O, at(170), at(-170)), 20);
	});
});

describe('a corner between two others', () => {
	const a = { x: 100, y: 300 };
	const b = { x: 300, y: 300 };
	it('close to straight above one neighbour its side becomes upright', () => {
		const p = snapCorner({ x: 104, y: 180 }, a, b, S());
		assert.equal(p.snapped, true);
		assert.equal(p.x, 100);
		near(p.y, 180);
	});
	it('both sides can be caught at once', () => {
		const p = snapCorner({ x: 103, y: 102 }, a, b, S());
		near(p.x, 100);
		near(p.y, 100);
		near(p.angle, 45);
	});
	it('a triangle standing askew gets its right angle', () => {
		// Thales: every point of the circle over ab sees it under 90°
		const c = { x: 200, y: 300 };
		const dir = (65 * Math.PI) / 180;
		const p = snapCorner({ x: c.x + 102 * Math.cos(dir), y: c.y - 102 * Math.sin(dir) }, a, b, S());
		assert.equal(p.snapped, true);
		near(p.angle, 90);
		near(Math.hypot(p.x - c.x, p.y - c.y), 100);
	});
	it('an obtuse angle is caught on the side the corner is on', () => {
		const p0 = { x: 185, y: 258 };
		const p = snapCorner(p0, a, b, S({ range: 5 }));
		assert.equal(p.snapped, true);
		near(p.angle, 135);
		assert.ok(p.y < 300 && Math.hypot(p.x - p0.x, p.y - p0.y) < 10, JSON.stringify(p));
	});
	it('it never jumps far from the pen', () => {
		for (const step of [15, 30, 45, 90]) {
			for (let x = 0; x <= 400; x += 13) {
				for (let y = 40; y <= 560; y += 13) {
					const p = snapCorner({ x, y }, a, b, S({ step, range: 10 }));
					const reach = Math.max(Math.hypot(x - a.x, y - a.y), Math.hypot(x - b.x, y - b.y));
					assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.angle));
					assert.ok(Math.hypot(p.x - x, p.y - y) <= reach * 0.75 + 2, `(${x}, ${y}) with ${step}° goes to ${JSON.stringify(p)}`);
				}
			}
		}
	});
	it('neighbours on one spot do no harm', () => {
		const p = snapCorner({ x: 150, y: 190 }, a, a, S());
		assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
	});
	it('switched off the corner goes where the pen is', () => {
		const p = snapCorner({ x: 103, y: 102 }, a, b, S({ enabled: false }));
		assert.deepEqual([p.x, p.y, p.snapped], [103, 102, false]);
	});
});

describe('turning and settings', () => {
	it('exactly at the edge of the range still counts', () => {
		for (const d of [42, 48, 3, 87]) assert.ok(Math.abs(((snapAngle((d * Math.PI) / 180, S()) * 180) / Math.PI) % 45) < 1e-6, String(d));
	});
	it('a turn uses the same settings', () => {
		const d = (x: number) => (x * Math.PI) / 180;
		near(snapAngle(d(31), S({ step: 30 })), d(30));
		near(snapAngle(d(31), S()), d(31));
		near(snapAngle(d(44), S({ enabled: false })), d(44));
		assert.equal(snapAngle(d(359), S()), 0);
	});
	it('damaged settings fall back, good ones stay', () => {
		const bad = checkSettings({ angleSnapEnabled: 'yes', angleSnapStep: 0, angleSnapRange: -4, showAngles: 1 });
		assert.deepEqual([bad.angleSnapEnabled, bad.angleSnapStep, bad.angleSnapRange, bad.showAngles], [true, 45, 3, true]);
		const good = checkSettings({ angleSnapEnabled: false, angleSnapStep: 15, angleSnapRange: 5, showAngles: false });
		assert.deepEqual([good.angleSnapEnabled, good.angleSnapStep, good.angleSnapRange, good.showAngles], [false, 15, 5, false]);
	});
});
