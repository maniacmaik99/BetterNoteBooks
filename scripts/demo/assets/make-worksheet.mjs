// Prints worksheet.html to a PDF inside the demo vault, using Obsidian's own Electron.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export async function makeWorksheet(session, vaultPath = 'Physics Worksheet.pdf') {
	const html = readFileSync(join(import.meta.dirname, 'worksheet.html'), 'utf8');
	return session.evaluate(`(async () => {
		const { BrowserWindow } = require('@electron/remote');
		const w = new BrowserWindow({ show: false, width: 794, height: 1123 });
		await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(${JSON.stringify(html)}));
		const pdf = await w.webContents.printToPDF({ pageSize: 'A4', printBackground: true, margins: { marginType: 'none' } });
		w.destroy();
		const old = app.vault.getAbstractFileByPath(${JSON.stringify(vaultPath)});
		if (old) await app.vault.delete(old);
		await app.vault.createBinary(${JSON.stringify(vaultPath)}, pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength));
		return pdf.byteLength;
	})()`);
}
