// The service tabs of a board's Tests tab: each service's unit and e2e suite,
// its runs and the tests in them, and the gestures that start and stop one.
//
// One file per webview concern, joined in `index.ts`. See the note there.

import type { TestRunRecord } from '../../data/types';
import type { SuiteKind } from '../../settings/testServices';
import type { ServiceRow, SuiteNotice, SuiteState } from '../../testing/serviceReport';
import type { SuiteTestFile } from '../suiteTests';

/**
 * Which suite a message is about. `id` is the board's ticket, as everywhere on
 * the tab; `service` and `suite` are there because several can run at once.
 */
interface SuiteAddress {
	id: string;
	service: string;
	suite: SuiteKind;
}

/**
 * What this part of the webview sends to the extension host, which checks the
 * service and the suite against the settings and a run against the names it
 * would have written — the webview never names a command or a folder.
 */
export type ServicesToHost =
	| ({ type: 'servicesRun' } & SuiteAddress)
	| ({ type: 'servicesCancel' } & SuiteAddress)
	| ({ type: 'servicesRuns' } & SuiteAddress)
	| ({ type: 'servicesOutput'; run: string } & SuiteAddress)
	| ({ type: 'servicesTests'; run: string } & SuiteAddress)
	/** Open a run's whole log in an editor, or show its folder. */
	| ({ type: 'servicesOpenRun'; run: string; what: 'log' | 'folder' } & SuiteAddress)
	/**
	 * Open the file a test is in, at a line. The path is the report's, relative
	 * to the service's folder; the host opens it only inside the workspace.
	 */
	| ({ type: 'servicesSource'; file: string; line?: number } & SuiteAddress);

/** What the extension host sends back. */
export type HostToServices =
	/**
	 * Every service in the settings, with each suite's latest run, live state and
	 * what its last run left in memory. Sent after each `testsReport` answer, to
	 * every board but a test case's. There is no request of its own: the two are
	 * read at the same moments.
	 */
	| { type: 'servicesReport'; id: string; services: ServiceRow[] }
	/**
	 * One suite moved. `live` is absent once it ended, and then `latest` is the
	 * run it filed, or `notice` why there is none — carried here rather than left
	 * to the next report, because a stopped suite writes no file and the results
	 * watcher has nothing to see. Output never travels: it is the channel's.
	 */
	| ({
			type: 'servicesProgress';
			live?: SuiteState;
			latest?: TestRunRecord;
			notice?: SuiteNotice;
	  } & SuiteAddress)
	/** A start that was refused, and why. */
	| ({ type: 'servicesError'; message: string } & SuiteAddress)
	/** The newest runs first; `total` counts the ones not read too. */
	| ({ type: 'servicesRuns'; runs: TestRunRecord[]; total: number } & SuiteAddress)
	| ({ type: 'servicesOutput'; run: string; text: string; truncated: boolean } & SuiteAddress)
	/** `files` is empty when the run kept no list of its tests. */
	| ({ type: 'servicesTests'; run: string; files: SuiteTestFile[] } & SuiteAddress);
