/**
 * Which PDF render a page waits for and the bitmap it shows. A render that
 * arrives after the page was hidden or the zoom changed is dropped, so hidden
 * pages hold no PDF pixels.
 */
export class PdfBackgroundSlot<T> {
	public bitmap: { value: T; key: string } | null = null;
	private wanted: string | null = null;

	/** True if a render for `key` should be started now. */
	public want(key: string): boolean {
		if (this.bitmap?.key === key || this.wanted === key) return false;
		this.wanted = key;
		return true;
	}

	/** Keeps a finished render if it is still the one wanted. */
	public deliver(key: string, value: T): boolean {
		if (this.wanted !== key) return false;
		this.wanted = null;
		this.bitmap = { value, key };
		return true;
	}

	/** A render failed: true if it was the one wanted (show the error). */
	public fail(key: string): boolean {
		if (this.wanted !== key) return false;
		this.wanted = null;
		return true;
	}

	/** The page was hidden: drop the bitmap and any render on its way. */
	public release(): void {
		this.bitmap = null;
		this.wanted = null;
	}
}
