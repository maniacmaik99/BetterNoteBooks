import { writeFile } from 'node:fs/promises';
import { createDemoVault, openDemoVault } from './vault.mjs';
await createDemoVault();
const s = await openDemoVault();
console.log(await s.evaluate(`({ title: document.title, plugin: !!app.plugins.plugins.betternotebooks, w: innerWidth, h: innerHeight })`));
await writeFile(process.argv[2] ?? '/tmp/demo-smoke.png', await s.screenshot());
s.close();
