import { writeFile } from 'node:fs/promises';
// Opens a fresh demo vault, saves one screenshot, closes it again: node scripts/demo/smoke.mjs <out.png>
import { closeDemoVault, createDemoVault, openDemoVault } from './vault.mjs';
if (!process.argv[2]) throw new Error('usage: node scripts/demo/smoke.mjs <out.png>');
await createDemoVault();
let s = null;
try {
	s = await openDemoVault();
	console.log(await s.evaluate(`({ title: document.title, plugin: !!app.plugins.plugins.betternotebooks, w: innerWidth, h: innerHeight })`));
	await writeFile(process.argv[2], await s.screenshot());
} finally {
	await closeDemoVault(s);
}
