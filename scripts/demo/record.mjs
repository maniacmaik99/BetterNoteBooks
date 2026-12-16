// Records the demo GIFs: node scripts/demo/record.mjs [scene ...] [--fresh] [--keep-open]
//   --fresh      recreate the demo vault first (needed on the first run)
//   --keep-open  leave the demo window open and the vault in Obsidian's vault list
//                (for quick reruns; run once without it to clean up)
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
let session = null;
try {
	session = await openDemoVault();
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
	if (keepOpen) session?.close();
	// Also forgets the vault when opening it failed half-way
	else await closeDemoVault(session);
}
