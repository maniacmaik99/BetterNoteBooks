import { MiniNode } from '../../src/text/text-dom';

export interface TNode extends MiniNode {
	childNodes: TNode[];
	attrs: Record<string, string>;
}

export function el(name: string, attrs: Record<string, string> = {}, kids: TNode[] = []): TNode {
	return {
		nodeType: 1,
		nodeName: name.toUpperCase(),
		get textContent() {
			return kids.map((k) => k.textContent).join('');
		},
		childNodes: kids,
		attrs,
		getAttribute: (n) => attrs[n] ?? null,
	};
}

export function txt(text: string): TNode {
	return { nodeType: 3, nodeName: '#text', textContent: text, childNodes: [], attrs: {} };
}

function decode(s: string): string {
	return s
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/&amp;/g, '&');
}

/** Just enough HTML parsing for what blocksToHtml writes. */
export function parseHtml(html: string): TNode {
	const root = el('div');
	const stack: TNode[] = [root];
	const re = /<(\/?)([a-z0-9]+)((?:\s+[a-z-]+="[^"]*")*)\s*>|([^<]+)/gi;
	let m: RegExpExecArray | null;
	while ((m = re.exec(html))) {
		const top = stack[stack.length - 1]!;
		if (m[4] !== undefined) {
			top.childNodes.push(txt(decode(m[4])));
		} else if (m[1]) {
			stack.pop();
		} else {
			const attrs: Record<string, string> = {};
			for (const a of m[3]!.matchAll(/([a-z-]+)="([^"]*)"/gi)) attrs[a[1]!] = decode(a[2]!);
			const node = el(m[2]!, attrs);
			top.childNodes.push(node);
			if (m[2]!.toLowerCase() !== 'br') stack.push(node);
		}
	}
	return root;
}
