import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
	rotatePoint,
	imageBounds,
	imageCorners,
	pointInImage,
	resizeImageKeepingCorner,
	rotateImageAbout,
	imageCenter,
	shapeCenter,
	rotateShapeAbout,
	shapeLocalBox,
	withShapeLocalFrame,
	rotateButtonPoint,
} from '../src/utils/rotation';
import { snapAngle } from '../src/utils/angle-snap';
import { GeometricShape, PageImage } from '../src/types';

const near = (a: number, b: number, msg?: string) => assert.ok(Math.abs(a - b) < 1e-6, msg ?? `${a} != ${b}`);
const nearP = (p: { x: number; y: number }, q: { x: number; y: number }) => {
	near(p.x, q.x, `x ${p.x} != ${q.x}`);
	near(p.y, q.y, `y ${p.y} != ${q.y}`);
};

function img(rotation = 0): PageImage {
	return { id: 'i', src: '', x: 0, y: 0, width: 100, height: 50, rotation };
}

function rect(): GeometricShape {
	return {
		type: 'rectangle',
		isClosed: true,
		handles: [
			{ id: 'c1', x: 0, y: 0, role: 'corner' },
			{ id: 'c2', x: 100, y: 0, role: 'corner' },
			{ id: 'c3', x: 100, y: 50, role: 'corner' },
			{ id: 'c4', x: 0, y: 50, role: 'corner' },
		],
	};
}

describe('rotation math', () => {
	it('rotates a point clockwise in page coordinates', () => {
		nearP(rotatePoint({ x: 10, y: 0 }, { x: 0, y: 0 }, Math.PI / 2), { x: 0, y: 10 });
	});

	it('snaps to multiples of 45° within 4°, exactly', () => {
		assert.equal(snapAngle(0.03), 0);
		assert.equal(snapAngle(Math.PI / 4 + 0.05), Math.PI / 4);
		near(snapAngle(0.2), 0.2);
		assert.equal(snapAngle(2 * Math.PI - 0.01), 0);
	});

	it('bounds and hit-tests a rotated image by its real footprint', () => {
		const b = imageBounds(img(Math.PI / 2));
		near(b.minX, 25);
		near(b.minY, -25);
		near(b.maxX, 75);
		near(b.maxY, 75);
		assert.equal(pointInImage(img(Math.PI / 2), 50, 70), true);
		assert.equal(pointInImage(img(Math.PI / 2), 90, 25), false);
	});

	it('resizing a rotated image keeps its visible top-left corner', () => {
		const i = img(Math.PI / 2);
		const before = imageCorners(i)[0]!;
		resizeImageKeepingCorner(i, 200, 100);
		assert.equal(i.width, 200);
		assert.equal(i.height, 100);
		nearP(imageCorners(i)[0]!, before);
	});

	it('rotating an image about a point moves its centre and adds the angle', () => {
		const i = img(0);
		i.x = 100;
		i.y = 100;
		rotateImageAbout(i, { x: 0, y: 0 }, Math.PI);
		nearP(imageCenter(i), { x: -150, y: -125 });
		near(i.rotation ?? 0, Math.PI);
	});

	it('a rotated rectangle keeps its local size and centre', () => {
		const s = rect();
		const c = shapeCenter(s);
		rotateShapeAbout(s, c, Math.PI / 2);
		near(s.rotation ?? 0, Math.PI / 2);
		nearP(shapeCenter(s), c);
		const box = shapeLocalBox(s);
		near(box.maxX - box.minX, 100);
		near(box.maxY - box.minY, 50);
	});

	it('edits in the local frame keep the untouched corners in world space', () => {
		const s = rect();
		rotateShapeAbout(s, shapeCenter(s), Math.PI / 3);
		const bl = { ...s.handles.find((h) => h.id === 'c4')! };
		withShapeLocalFrame(s, { x: 0, y: 0 }, () => {
			const tr = s.handles.find((h) => h.id === 'c2')!;
			const br = s.handles.find((h) => h.id === 'c3')!;
			tr.x += 10;
			br.x += 10;
		});
		const after = s.handles.find((h) => h.id === 'c4')!;
		nearP(after, bl);
	});

	it('the local frame hands the pointer over in local coordinates', () => {
		const s = rect();
		rotateShapeAbout(s, shapeCenter(s), Math.PI / 2);
		let local = { x: 0, y: 0 };
		// world point right of the centre is "above" in the local frame of a +90° rotation
		withShapeLocalFrame(s, { x: 50 + 10, y: 25 }, (l) => (local = l));
		nearP(local, { x: 50, y: 25 - 10 });
	});

	it('an ellipse centre is its center', () => {
		const e: GeometricShape = {
			type: 'circle',
			isClosed: true,
			center: { x: 50, y: 50 },
			radiusX: 40,
			radiusY: 10,
			rotation: Math.PI / 2,
			handles: [],
		};
		nearP(shapeCenter(e), { x: 50, y: 50 });
		const box = shapeLocalBox(e);
		near(box.maxX - box.minX, 80);
		near(box.maxY - box.minY, 20);
	});

	it('places the rotate button above the local top edge, turned with the object', () => {
		nearP(rotateButtonPoint({ x: 0, y: 0 }, { minX: -50, minY: -25, maxX: 50, maxY: 25 }, Math.PI / 2, 28), {
			x: 53,
			y: 0,
		});
	});
});
