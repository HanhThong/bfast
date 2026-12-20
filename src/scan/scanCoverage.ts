// What a scan is given of the project's test coverage, and why it is given
// none. docs/tests/services.md §SonarQube is the spec.
//
// The one place Code Quality and Run Tests meet, and it is an argument: the
// coverage comes in as `ScanCoverageAccess`, handed over in `extension.ts` the
// way `resolveDirectory` is, so neither feature imports the other.
//
// No `vscode` import.

import type { ScanCoverage, ScanProvider } from './scanProvider';
import type { ScanCoveragePlan, ScanTargetRef } from './scanReport';

/** The project's merged coverage, as a scan needs it. */
export interface ScanCoverageAccess {
	/** The analysis property it goes under, read at call time. */
	property(): string;
	/** Whether anything has been measured at all. */
	measured(): Promise<boolean>;
	/**
	 * The merged report cut down to one folder: its files alone, with paths
	 * relative to it, and without those whose source has changed since they were
	 * measured — `leftOut` counts them. `undefined` when nothing was measured there.
	 */
	reportFor(
		directory: string
	): Promise<{ lcov: string; at: string; files: number; leftOut: number } | undefined>;
}

/**
 * What this scan will be handed, for the tab to say beforehand and for the
 * runner to send. Nothing at all when nothing has been measured: a project with
 * no coverage needs no sentence about it. Never rejects — coverage that cannot
 * be read costs the analysis its figure, not the analysis.
 */
export async function planCoverage(
	access: ScanCoverageAccess | undefined,
	provider: Pick<ScanProvider, 'coverageSource'>,
	target: Pick<ScanTargetRef, 'ticketId' | 'directory'>
): Promise<{ plan?: ScanCoveragePlan; coverage?: ScanCoverage }> {
	try {
		if (!access || !provider.coverageSource || target.directory === '' || !(await access.measured())) {
			return {};
		}
		if (target.ticketId !== undefined) {
			// The tests ran on the workspace's code. On another branch's, a covered
			// line may be a different line, and a wrong figure is worse than none.
			return { plan: { kind: 'ticket' } };
		}
		const property = access.property();
		const source = await provider.coverageSource(target.directory, property);
		if (source !== 'bfast') {
			return { plan: { kind: 'named', by: source, property } };
		}
		const report = await access.reportFor(target.directory);
		if (!report) {
			return {};
		}
		const { lcov, at, files, leftOut } = report;
		return {
			plan: { kind: 'report', at, files, leftOut },
			...(files > 0 ? { coverage: { lcov, property } } : {})
		};
	} catch {
		return {};
	}
}
