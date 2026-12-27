// What the security review's commands, its tab and its sidebar rows are handed.

import type * as vscode from 'vscode';
import type { ReviewRunDeps } from './reviewRunner';
import type { ReviewStore } from './reviewStore';

export interface ReviewServices {
	/** Everything a run needs but its listener. Settings inside are read at call time. */
	run: Omit<ReviewRunDeps, 'onProgress'>;
	reviews: ReviewStore;
	/** The "BFAST Code Quality" channel, shared with the scanner. Never given a finding. */
	output: vscode.OutputChannel;
	/** Repaints the Code Quality section. */
	refresh(): void;
	/** The ticket's title, or `undefined` when it does not resolve. */
	ticketTitle(ticketId: string): Promise<string | undefined>;
}
