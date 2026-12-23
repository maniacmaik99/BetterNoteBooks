// Copies the current build into the demo vault and reloads the plugin there:
//   npm run build && node scripts/demo/deploy.mjs
import { copyFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { sleep } from './stage.mjs';
import { connectDemo, DEMO_VAULT } from './vault.mjs';

const REPO = resolve(import.meta.dirname, '../..');
for (const f of ['main.js', 'styles.css', 'manifest.json']) await copyFile(join(REPO, f), join(DEMO_VAULT, '.obsidian/plugins/betternotebooks', f));
const s = await connectDemo();
await s.evaluate(`(async () => { await app.plugins.disablePlugin('betternotebooks'); await app.plugins.enablePlugin('betternotebooks'); return true; })()`);
await sleep(800);
console.log('deployed', await s.evaluate(`app.plugins.plugins.betternotebooks?.manifest.version`));
process.exit(0);
