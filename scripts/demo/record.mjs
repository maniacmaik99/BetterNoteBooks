// Records the demo GIFs: node scripts/demo/record.mjs [scene ...]
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { closeDemoVault, createDemoVault, openDemoVault } from './vault.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { record, still } from './stage.mjs';
import { scenes, stills } from './scenes.mjs';

const OUT = resolve(import.meta.dirname, '../../docs/media');
await mkdir(OUT, { recursive: true });
const wanted = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const keepOpen = process.argv.includes('--keep-open');
const fresh = process.argv.includes('--fresh');

if (fresh) await createDemoVault();
const session = await openDemoVault();
try {
	for (const name of wanted.length ? wanted : [...Object.keys(scenes), 'stills']) {
		if (name === 'stills') {
			await stills(session, OUT, { still, run: promisify(execFile) });
			console.log('stills done');
			continue;
		}
		const { gif, frames } = await record(session, name, (frame) => scenes[name](session, frame), { outDir: OUT });
		console.log(`${name}: ${frames} frames → ${gif}`);
	}
} finally {
	if (keepOpen) session.close();
	else await closeDemoVault(session);
}
