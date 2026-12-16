// Minimal Chrome DevTools Protocol client for the running Obsidian
// (start Obsidian with --remote-debugging-port=9222).
const PORT = process.env.CDP_PORT ?? 9222;

export async function targets() {
	return (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
}

/** Connects to the first page target matching `pick`. */
export async function connect(pick) {
	const list = (await targets()).filter((t) => t.type === 'page');
	const target = list.find(pick);
	if (!target) throw new Error(`no target: ${list.map((t) => t.title).join(' | ')}`);
	const ws = new WebSocket(target.webSocketDebuggerUrl);
	await new Promise((resolve, reject) => {
		ws.addEventListener('open', resolve);
		ws.addEventListener('error', reject);
	});
	let id = 0;
	const pending = new Map();
	ws.addEventListener('message', (ev) => {
		const msg = JSON.parse(ev.data);
		const p = pending.get(msg.id);
		if (!p) return;
		pending.delete(msg.id);
		if (msg.error) p.reject(new Error(msg.error.message));
		else p.resolve(msg.result);
	});
	const send = (method, params = {}) =>
		new Promise((resolve, reject) => {
			const my = ++id;
			pending.set(my, { resolve, reject });
			ws.send(JSON.stringify({ id: my, method, params }));
		});
	return {
		target,
		send,
		/** Evaluates an expression (or async IIFE source) in the page and returns its value. */
		async evaluate(expression) {
			const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
			if (r.exceptionDetails) {
				throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
			}
			return r.result.value;
		},
		/** PNG screenshot as a Buffer. */
		async screenshot(clip) {
			const r = await send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip: { ...clip, scale: 1 } } : {}) });
			return Buffer.from(r.data, 'base64');
		},
		close() {
			ws.close();
		},
	};
}
