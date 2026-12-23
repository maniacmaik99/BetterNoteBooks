// Exports a note of the demo vault to PDF the way Obsidian's "Export to PDF" does, without its
// file dialog: node scripts/demo/note-pdf.mjs "<note path>" <output.pdf>
import { sleep } from './stage.mjs';
import { connectDemo } from './vault.mjs';

const [note, out] = process.argv.slice(2);
const s = await connectDemo();
try {
	await s.evaluate(`(async () => {
		const leaf = app.workspace.getLeaf('tab');
		window.__pdfLeaf = leaf;
		await leaf.openFile(app.vault.getAbstractFileByPath(${JSON.stringify(note)}));
		app.workspace.setActiveLeaf(leaf, { focus: true });
		const dialog = require('electron').remote.dialog;
		window.__save = dialog.showSaveDialog;
		dialog.showSaveDialog = async () => ({ canceled: false, filePath: ${JSON.stringify(out)} });
		dialog.showSaveDialogSync = () => ${JSON.stringify(out)};
		// Obsidian opens the finished file: not wanted here
		const { shell } = require('electron');
		window.__open = shell.openPath;
		shell.openPath = async () => '';
		app.commands.executeCommandById('workspace:export-pdf');
		return true;
	})()`);
	await sleep(700);
	console.log('dialog:', await s.evaluate(`(() => { const b = document.querySelector('.modal-container .mod-cta'); const t = b?.textContent; b?.click(); return t ?? 'none'; })()`));
	for (let i = 0; i < 20; i++) {
		await sleep(500);
		const p = await s.evaluate(`(() => { const e = document.querySelector('.print'); return e ? [...e.querySelectorAll('.betternotebook-embed')].map((x) => x.querySelector('canvas')?.width + ' ' + x.isConnected).join() || 'print without embeds' : null; })()`);
		if (p) console.log('print:', p);
		const { existsSync } = await import('node:fs');
		if (existsSync(out)) break;
	}
} finally {
	await s.evaluate(`(() => { require('electron').remote.dialog.showSaveDialog = window.__save; require('electron').shell.openPath = window.__open; window.__pdfLeaf?.detach(); return true; })()`);
	s.close();
}
