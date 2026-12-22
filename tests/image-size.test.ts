import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { imageSizeForWidth, MIN_IMAGE_HEIGHT, MIN_IMAGE_WIDTH } from '../src/utils/rotation';

describe('image resize size', () => {
	it('follows the wanted width at the image aspect', () => {
		assert.deepEqual(imageSizeForWidth(300, 2), { width: 300, height: 150 });
	});

	it('a wide image keeps its aspect at the smallest size (was squeezed to 50x30)', () => {
		const s = imageSizeForWidth(10, 2);
		assert.equal(s.height, MIN_IMAGE_HEIGHT);
		assert.equal(s.width / s.height, 2);
	});

	it('a tall image stops at the smallest width, still at its aspect', () => {
		const s = imageSizeForWidth(10, 0.5);
		assert.equal(s.width, MIN_IMAGE_WIDTH);
		assert.equal(s.height, 100);
	});

	it('never goes below either minimum, whatever the aspect', () => {
		for (const aspect of [0.2, 0.6, 1, 1.7, 4]) {
			const s = imageSizeForWidth(-500, aspect);
			assert.ok(s.width >= MIN_IMAGE_WIDTH && s.height >= MIN_IMAGE_HEIGHT, `aspect ${aspect}: ${s.width}x${s.height}`);
			assert.ok(Math.abs(s.width / s.height - aspect) / aspect < 0.03, `aspect ${aspect} lost: ${s.width}x${s.height}`);
		}
	});

	it('a broken aspect does not give NaN', () => {
		const s = imageSizeForWidth(100, 0);
		assert.ok(Number.isFinite(s.width) && Number.isFinite(s.height));
	});
});
