// The service tabs of a board's Tests tab: what each service's suites look like,
// the runs and the tests of one, and its Run and Stop. docs/tests/services.md
// §The board's Tests tab.
//
// Beside `testsController.ts` rather than in it: a batch belongs to a ticket and
// a board decides which batches concern it, where a suite belongs to none and
// every board but a test case's shows all of them.

import { isSafeEvidenceSegment } from '../shared/evidencePath';
import { unhandled } from '../platform/exhaustive';
import type { ServicesToHost } from '../shared/protocol';
import {
	findService,
	serviceLabel,
	suiteCommand,
	SUITE_KINDS,
	testServices,
	type SuiteKind,
	type TestService
} from '../settings/testServices';
import type { TestsSettings } from '../settings/testsSettings';
import type { ServiceRow, SuiteRow } from '../testing/serviceReport';
import type { ServiceSuites } from '../testing/serviceSuites';
import type { TestResultsStore } from '../testing/testResultsStore';
import { MAX_INLINE_OUTPUT_CHARS } from '../testing/testReport';
import type { BoardHost } from './boardHost';

/** What the tabs need of the tests module. */
export interface ServiceBoardServices {
	suites: ServiceSuites;
	results: Pick<TestResultsStore, 'listServiceRuns' | 'readServiceOutput' | 'readServiceTests'>;
	/** Read at call time, so a settings change reaches the next paint. */
	settings: () => TestsSettings | undefined;
	/** Opens a run's log in an editor, or reveals its folder. Checks where it leads. */
	openSuiteRun: (service: string, suite: SuiteKind, run: string, what: 'log' | 'folder') => Promise<void>;
	/** Opens a file of a service's folder at a line. Only inside the workspace. */
	openSuiteSource: (folder: string, file: string, line?: number) => Promise<void>;
}

/** How far back a board's run history goes: each one is a file to read. */
const MAX_HISTORY = 30;

export class ServicesController {
	/** The ticket whose board was last sent a report; progress goes nowhere else. */
	private reportedFor: string | undefined;
	/** Bumped by every suite event, so a report read across one is read again. */
	private revision = 0;

	private readonly unsubscribe: () => void;

	constructor(
		private readonly host: BoardHost,
		private readonly services: ServiceBoardServices
	) {
		this.unsubscribe = services.suites.onDidProgress((ref, event) => {
			if (event.kind === 'output') {
				// The channel's. Five open boards need not each carry a suite's log.
				return;
			}
			this.revision++;
			const id = this.host.ticketId();
			if (id === undefined || id !== this.reportedFor) {
				return;
			}
			this.host.post({
				type: 'servicesProgress',
				id,
				service: ref.serviceId,
				suite: ref.suite,
				...(event.kind === 'state'
					? { live: event.state }
					: {
							...(event.result.run ? { latest: event.result.run } : {}),
							...(event.notice ? { notice: event.notice } : {})
						})
			});
		});
	}

	dispose(): void {
		this.unsubscribe();
	}

	/** The board moved to another ticket, whose own report has yet to be asked for. */
	onTicketChanged(): void {
		this.reportedFor = undefined;
	}

	async handle(message: ServicesToHost): Promise<void> {
		// Both came from the webview; the host re-validates every message.
		const { id, service, suite } = message;
		const declared = findService(this.services.settings(), service);
		const known =
			id === this.host.ticketId() && SUITE_KINDS.includes(suite) && declared !== undefined;
		const readable = known && (!('run' in message) || isSafeEvidenceSegment(message.run));
		switch (message.type) {
			case 'servicesRun': {
				void this.host.pin();
				const started = known
					? await this.services.suites.start(service, suite)
					: ({ kind: 'refused', message: 'That service is no longer in the Tests settings.' } as const);
				if (started.kind === 'refused') {
					this.host.post({ type: 'servicesError', id, service, suite, message: started.message });
				}
				break;
			}

			case 'servicesCancel':
				// Not gated on the settings: a service removed while its suite runs
				// must still be stoppable, and an unknown key cancels nothing.
				this.services.suites.cancel(service, suite);
				break;

			case 'servicesOutput': {
				const output =
					readable
						? await this.services.results.readServiceOutput(
								service,
								suite,
								message.run,
								MAX_INLINE_OUTPUT_CHARS
							)
						: undefined;
				this.host.post({
					type: 'servicesOutput',
					id,
					service,
					suite,
					run: message.run,
					text: output?.text ?? '',
					truncated: output?.truncated ?? false
				});
				break;
			}

			case 'servicesRuns': {
				const listed = known
					? await this.services.results.listServiceRuns(service, suite, MAX_HISTORY)
					: { runs: [], total: 0 };
				this.host.post({ type: 'servicesRuns', id, service, suite, ...listed });
				break;
			}

			case 'servicesTests': {
				const files = readable
					? await this.services.results.readServiceTests(service, suite, message.run)
					: undefined;
				this.host.post({
					type: 'servicesTests',
					id,
					service,
					suite,
					run: message.run,
					files: files ?? []
				});
				break;
			}

			case 'servicesOpenRun':
				if (readable) {
					await this.services.openSuiteRun(service, suite, message.run, message.what);
				}
				break;

			case 'servicesSource':
				if (known && typeof message.file === 'string') {
					await this.services.openSuiteSource(declared.folder, message.file, message.line);
				}
				break;

			default:
				unhandled(message);
		}
	}

	/**
	 * Every service's whole state, for any board but a test case's: that one shows
	 * its own runs and no suite. Read again when a suite moved meanwhile, or a
	 * listing taken before the move would paint over the event that announced it.
	 */
	async postReport(id: string): Promise<void> {
		const type = (await this.host.store.getSummary(id))?.type;
		if (type === undefined || type === 'testcase') {
			return;
		}
		let rows: ServiceRow[];
		let read: number;
		do {
			read = this.revision;
			rows = await Promise.all(
				testServices(this.services.settings()).map((service) => this.row(service))
			);
		} while (read !== this.revision);
		if (this.host.isDisposed() || this.host.ticketId() !== id) {
			return;
		}
		this.reportedFor = id;
		this.host.post({ type: 'servicesReport', id, services: rows });
	}

	private async row(service: TestService): Promise<ServiceRow> {
		const [unit, e2e] = await Promise.all(SUITE_KINDS.map((suite) => this.suiteRow(service, suite)));
		return {
			id: service.id,
			label: serviceLabel(service),
			folder: service.folder,
			compose: service.e2e?.compose ?? [],
			suites: { unit, e2e }
		};
	}

	private async suiteRow(service: TestService, suite: SuiteKind): Promise<SuiteRow> {
		const { runs, total } = await this.services.results.listServiceRuns(service.id, suite, 1);
		const command = suiteCommand(service, suite);
		return {
			...(command !== undefined ? { command } : {}),
			report: service[suite]?.report !== undefined,
			...(runs[0] ? { latest: runs[0] } : {}),
			runCount: total,
			...this.services.suites.snapshot(service.id, suite)
		};
	}
}
