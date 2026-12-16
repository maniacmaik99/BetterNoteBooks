// Creates and opens a separate, empty demo vault, so recordings never show
// anything from the user's own vault.
import { access, cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { connect, targets } from './cdp.mjs';

const REPO = resolve(import.meta.dirname, '../..');
/** The vault's folder name is shown in the notebook's folder picker. */
const DEMO_NAME = 'Study Notes';
export const DEMO_VAULT = process.env.BNB_DEMO_VAULT ?? join(homedir(), 'BetterNoteBooks-Demo', DEMO_NAME);
/** Written into every demo vault: only a folder that has it is ever deleted. */
const MARKER = '.bnb-demo-vault';

const exists = (p) => access(p).then(() => true, () => false);

/**
 * The demo vault's main window. Found by the vault's folder on disk, never by
 * the window title (a real vault or note could share the name).
 */
export async function findDemoTarget() {
	for (const t of await targets()) {
		if (t.type !== 'page' || !t.url.startsWith('app://obsidian.md')) continue;
		const s = await connect((x) => x.id === t.id).catch(() => null);
		if (!s) continue;
		const base = await s.evaluate('window.app?.vault?.adapter?.basePath ?? null').catch(() => null);
		s.close();
		if (base === DEMO_VAULT) return t;
	}
	return null;
}

/** A CDP session on the demo vault's main window, or an error. */
export async function connectDemo() {
	const t = await findDemoTarget();
	if (!t) throw new Error(`no Obsidian window shows the demo vault ${DEMO_VAULT}`);
	return connect((x) => x.id === t.id);
}

/** Refuses any folder that is not a demo vault this script made. */
async function assertSafeToReplace() {
	if (!(await exists(DEMO_VAULT))) return;
	if (await exists(join(DEMO_VAULT, MARKER))) return;
	throw new Error(`${DEMO_VAULT} exists but is not a demo vault (no ${MARKER}); refusing to delete it`);
}

export async function createDemoVault() {
	await assertSafeToReplace();
	await rm(DEMO_VAULT, { recursive: true, force: true });
	await mkdir(DEMO_VAULT, { recursive: true });
	await writeFile(join(DEMO_VAULT, MARKER), 'Created by scripts/demo for the README recordings. Safe to delete.\n');
	const plugin = join(DEMO_VAULT, '.obsidian/plugins/betternotebooks');
	await mkdir(plugin, { recursive: true });
	for (const f of ['main.js', 'manifest.json', 'styles.css']) await cp(join(REPO, f), join(plugin, f));
	const obs = (name, data) => writeFile(join(DEMO_VAULT, '.obsidian', name), JSON.stringify(data, null, 2));
	await obs('community-plugins.json', ['betternotebooks']);
	await obs('app.json', { promptDelete: false, showViewHeader: true });
	await obs('core-plugins.json', ['file-explorer']);
	// The plugin speaks English in the recordings, whatever Obsidian's own language is
	await writeFile(join(plugin, 'data.json'), JSON.stringify({ language: 'en' }));
	// Hide Obsidian's own chrome around the notebook
	await mkdir(join(DEMO_VAULT, '.obsidian/snippets'), { recursive: true });
	await writeFile(
		join(DEMO_VAULT, '.obsidian/snippets/demo.css'),
		'.workspace-tab-header-container, .view-header, .status-bar, .workspace-ribbon, .titlebar, .titlebar-button-container { display: none !important; }\n',
	);
	await obs('appearance.json', { theme: 'moonstone', cssTheme: '', baseFontSize: 16, enabledCssSnippets: ['demo'] });
}

/** Opens the demo vault in a new Obsidian window and returns a CDP session on it. */
export async function openDemoVault() {
	if (!(await exists(join(DEMO_VAULT, MARKER)))) throw new Error(`${DEMO_VAULT} is not a demo vault: run with --fresh first`);
	const already = await findDemoTarget();
	if (!already) {
		const main = await connect((t) => t.url.startsWith('app://obsidian.md'));
		await main.evaluate(`require('electron').ipcRenderer.sendSync('vault-open', ${JSON.stringify(DEMO_VAULT)}, false)`);
		main.close();
	}
	let session = null;
	for (let i = 0; i < 60 && !session; i++) {
		await new Promise((r) => setTimeout(r, 500));
		const t = await findDemoTarget();
		if (t) session = await connect((x) => x.id === t.id);
	}
	if (!session) throw new Error('demo vault window did not open');
	// Wait for the workspace and the plugin
	for (let i = 0; i < 60; i++) {
		const ready = await session.evaluate(`!!(window.app && app.workspace?.layoutReady)`).catch(() => false);
		if (ready) break;
		await new Promise((r) => setTimeout(r, 500));
	}
	await session.evaluate(`(async () => {
		if (!app.plugins.isEnabled?.() && app.plugins.setEnable) await app.plugins.setEnable(true);
		if (!app.plugins.plugins.betternotebooks) await app.plugins.enablePluginAndSave('betternotebooks');
		// First open: trust the (demo) vault so its plugin runs
		const trust = [...document.querySelectorAll('.modal-container button')].find((b) => b === b.parentElement?.lastElementChild && b.closest('.modal-button-container'));
		if (trust) trust.click();
		await new Promise((r) => setTimeout(r, 1500));
		if (!app.plugins.plugins.betternotebooks) await app.plugins.enablePluginAndSave('betternotebooks');
		app.setting?.close?.();
		app.workspace.leftSplit?.collapse();
		app.workspace.rightSplit?.collapse();
		const win = require('@electron/remote').getCurrentWindow();
		win.setContentSize(1280, 800);
		win.center();
		return true;
	})()`);
	await new Promise((r) => setTimeout(r, 800));
	return session;
}

/** Closes the demo window and forgets the vault in Obsidian's vault list. */
export async function closeDemoVault(session) {
	// Opening may have failed half-way: look for the window ourselves
	session ??= await connectDemo().catch(() => null);
	await session?.evaluate(`require('@electron/remote').getCurrentWindow().close()`).catch(() => undefined);
	session?.close();
	// Any other Obsidian window can edit the vault list
	let main = null;
	for (let k = 0; k < 20 && !main; k++) {
		for (const t of await targets()) {
			if (t.type !== 'page' || !t.url.startsWith('app://obsidian.md')) continue;
			const s = await connect((x) => x.id === t.id).catch(() => null);
			if (!s) continue;
			const base = await s.evaluate('window.app?.vault?.adapter?.basePath ?? null').catch(() => null);
			if (base && base !== DEMO_VAULT) { main = s; break; }
			s.close();
		}
		if (!main) await new Promise((r) => setTimeout(r, 300));
	}
	if (!main) return;
	// Obsidian refuses to forget a vault while its window is still closing: retry for a few seconds
	for (let k = 0; k < 20; k++) {
		const left = await main.evaluate(`(() => {
			const { ipcRenderer } = require('electron');
			const vaults = ipcRenderer.sendSync('vault-list') || {};
			let left = 0;
			for (const v of Object.values(vaults)) {
				if (v.path !== ${JSON.stringify(DEMO_VAULT)}) continue;
				ipcRenderer.sendSync('vault-remove', v.path);
				left++;
			}
			return left;
		})()`).catch(() => 1);
		if (!left) break;
		await new Promise((r) => setTimeout(r, 300));
	}
	main.close();
}
