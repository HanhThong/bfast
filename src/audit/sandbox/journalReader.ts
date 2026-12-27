// The journal's files, read from where the last read stopped. An audit runs for
// hours, and its log is read twice a second.

import { readFile } from 'fs/promises';
import * as path from 'path';
import { LineTail } from '../lineTail';
import { attacks, Journal, logName, type Attack, type JournalCommand } from './journal';

/** The most of one command's output the tab is given. The script itself cuts at 200,000 characters. */
export const MAX_OUTPUT_LINES = 2_000;

export class JournalReader {
	private readonly journal = new Journal();
	private readonly events: LineTail;
	/** One read at a time: two would take the same bytes in twice. */
	private reading: Promise<boolean> = Promise.resolve(false);

	constructor(readonly folder: string) {
		this.events = new LineTail(path.join(folder, 'events.jsonl'));
	}

	get commands(): JournalCommand[] {
		return this.journal.commands;
	}

	attacks(now: number): Attack[] {
		return attacks(this.journal.commands, now);
	}

	/** Takes in what was written since; answers whether anything was. */
	read(): Promise<boolean> {
		this.reading = this.reading.catch(() => false).then(() => this.readOn());
		return this.reading;
	}

	private async readOn(): Promise<boolean> {
		const lines = await this.events.read();
		return lines.length > 0 && this.journal.add(lines);
	}

	/** The last lines of what a command printed. */
	async output(n: number): Promise<string> {
		const text = await readFile(path.join(this.folder, ...logName(n).split('/')), 'utf8').catch(
			() => ''
		);
		return plainText(text).split('\n').slice(-MAX_OUTPUT_LINES).join('\n');
	}

	/** Where a kept script lies, or `undefined` when its place is not in the journal. */
	scriptFile(command: Pick<JournalCommand, 'script'>): string | undefined {
		if (!command.script) {
			return undefined;
		}
		const kept = path.join(this.folder, 'attacks');
		const file = path.resolve(this.folder, command.script);
		return file.startsWith(kept + path.sep) ? file : undefined;
	}
}

/**
 * Output as characters: it comes from an app under attack, so colour codes and
 * every other control character go.
 */
export function plainText(text: string): string {
	return (
		text
			.replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]/g, '')
			.replace(/\r\n?/g, '\n')
			.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')
	);
}
