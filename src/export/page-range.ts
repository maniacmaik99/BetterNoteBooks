/**
 * Parses a page selection such as `1-3, 5` into sorted page numbers without
 * duplicates. Returns null if it is empty, malformed or outside 1..pageCount.
 */
export function parsePageRange(input: string, pageCount: number): number[] | null {
	// Accept Arabic, Persian, Hindi and Bengali digits too
	const text = input.replace(/[\u0660-\u0669\u06f0-\u06f9\u0966-\u096f\u09e6-\u09ef]/g, (digit) => {
		const code = digit.charCodeAt(0);
		const zero = [0x09e6, 0x0966, 0x06f0, 0x0660].find((z) => code >= z)!;
		return String(code - zero);
	});
	const pages = new Set<number>();
	for (const part of text.split(/[,;،]/)) {
		const match = /^\s*(\d+)(?:\s*[-–]\s*(\d+))?\s*$/.exec(part);
		if (!match) return null;
		const from = Number(match[1]);
		const to = Number(match[2] ?? match[1]);
		if (from < 1 || to < from || to > pageCount) return null;
		for (let n = from; n <= to; n++) pages.add(n);
	}
	return [...pages].sort((a, b) => a - b);
}
