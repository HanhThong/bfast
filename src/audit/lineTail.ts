// A file others append lines to, read from where the last read stopped.
//
// `vscode`-free.

import { open, stat } from 'fs/promises';

export class LineTail {
	private offset = 0;
	/** The start of a line that was not finished at the last read. */
	private rest = Buffer.alloc(0);

	/** `most`: of a file that is longer when first read, only this many bytes at its end. */
	constructor(
		readonly file: string,
		private readonly most = Number.POSITIVE_INFINITY
	) {}

	/** The lines finished since the last read. One read at a time: two would take the same bytes. */
	async read(): Promise<string[]> {
		const size = await stat(this.file).then((about) => about.size, () => 0);
		if (size <= this.offset) {
			return [];
		}
		const skipped = this.offset === 0 && size > this.most;
		const from = skipped ? size - this.most : this.offset;
		const handle = await open(this.file, 'r');
		try {
			const chunk = Buffer.alloc(size - from);
			const { bytesRead } = await handle.read(chunk, 0, chunk.length, from);
			this.offset = from + bytesRead;
			// Kept as bytes: a cut can fall inside a character.
			const all = Buffer.concat([this.rest, chunk.subarray(0, bytesRead)]);
			const end = all.lastIndexOf('\n') + 1;
			this.rest = Buffer.from(all.subarray(end));
			const lines = all.toString('utf8', 0, end).split('\n').filter(Boolean);
			return skipped ? lines.slice(1) : lines;
		} finally {
			await handle.close();
		}
	}
}
