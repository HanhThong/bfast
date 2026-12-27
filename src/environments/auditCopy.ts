// The sealed copy of a stack that a security audit attacks, as far as the
// Environments section knows one. docs/audit/sandbox.md §In the sidebar is the
// spec.
//
// A row and nothing more: BFAST makes the copy for an audit and removes it
// after, so it has no marker, no place in the store's queue, and none of an
// environment's gestures. Start on one would open the network it was cut off
// from.

import type { EnvironmentDescriptor } from './environmentProvider';

export interface AuditCopy {
	/** Its compose project, which the names of its containers begin with. */
	projectName: string;
	/** The audit it belongs to. */
	runId: string;
	/** What that audit is of, and when it was started, ISO 8601. */
	label: string;
	createdAt: string;
	/** The branch whose code is in it, when that is known. */
	branch?: string;
	/** It lies in a virtual machine, whose Docker is not this one: its containers cannot be listed. */
	vm?: boolean;
	/** `left`: no audit uses it any more, and removing it failed. */
	state: 'preparing' | 'running' | 'left';
	/** What goes on in it, in a few words. */
	about: string;
}

/**
 * What the provider and a log tab need to find its containers. Not an
 * environment: the store does not know this id, so nothing can act on it.
 */
export function auditCopyDescriptor(copy: AuditCopy): EnvironmentDescriptor {
	return {
		id: auditCopyName(copy),
		scope: 'ticket',
		kind: 'docker-compose',
		branch: copy.branch ?? '',
		worktreePath: '',
		projectName: copy.projectName,
		ports: {},
		createdAt: copy.createdAt
	};
}

export const auditCopyName = (copy: Pick<AuditCopy, 'label'>): string => `Audit of ${copy.label}`;
