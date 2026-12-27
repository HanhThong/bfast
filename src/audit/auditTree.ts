// The rows of security reviews and audits in the Code Quality section.
//
// The section is the scan feature's tree, so these are a `TreeSection` it is
// handed: the audit feature says what its rows are, and the scan tree never
// learns what a review is. docs/audit/README.md §The sidebar is the spec.

import * as vscode from 'vscode';
import { auditStatus, checkedFindings, type AuditStatus } from './auditRun';
import type { AuditSession } from './auditSession';
import { auditRowText } from './auditText';
import { shortDate } from './auditSkills';
import type { ReviewOutcome, ReviewReport } from './reviewReport';
import type { ReviewStore } from './reviewStore';
import { WORKSPACE_TARGET } from './reviewTarget';
import { outcomeText, rowText, type ReviewTone } from './reviewText';

export type AuditTreeNode =
	| { kind: 'audit' }
	| { kind: 'reviews' }
	| {
			kind: 'review';
			/** Absent for the workspace. */
			ticketId?: string;
			outcome: ReviewOutcome;
			finishedAt: string;
			/** Computed when read, so a poll can compare rows. */
			text: string;
			tone: ReviewTone;
	  }
	| { kind: 'audits' }
	| {
			kind: 'auditRun';
			runId: string;
			label: string;
			/** The branch, when it was not the one open here. */
			branch?: string;
			createdAt: string;
			status: AuditStatus;
			text: string;
			tone: ReviewTone;
			/** Whether there is a confirmed finding to run again. */
			confirmed: boolean;
			/** Whether its sandbox is still up. */
			sandbox: boolean;
	  };

const KINDS: readonly string[] = ['audit', 'reviews', 'review', 'audits', 'auditRun'];

export class AuditTree {
	constructor(
		private readonly deps: {
			reviews: Pick<ReviewStore, 'targets' | 'list' | 'report'>;
			audits: Pick<AuditSession, 'rows' | 'sandboxRuns'>;
			/** When the shipped skill was written upstream; ISO 8601, or empty. */
			skillDate: string;
		}
	) {}

	owns(node: { kind: string }): node is AuditTreeNode {
		return KINDS.includes(node.kind);
	}

	roots(): AuditTreeNode[] {
		return [{ kind: 'audit' }];
	}

	async children(node: AuditTreeNode): Promise<AuditTreeNode[]> {
		switch (node.kind) {
			case 'audit':
				return [{ kind: 'reviews' }, { kind: 'audits' }];
			case 'reviews':
				return this.reviews();
			case 'audits':
				return this.audits();
			case 'review':
			case 'auditRun':
				return [];
		}
	}

	item(node: AuditTreeNode): vscode.TreeItem {
		switch (node.kind) {
			case 'audit':
				return this.rootItem();
			case 'reviews': {
				const item = new vscode.TreeItem('Reviews', vscode.TreeItemCollapsibleState.Expanded);
				item.contextValue = 'securityReviews';
				item.tooltip = 'The last security review of each environment, and of the workspace.';
				return item;
			}
			case 'audits': {
				const item = new vscode.TreeItem('Audits', vscode.TreeItemCollapsibleState.Expanded);
				item.contextValue = 'securityAudits';
				item.tooltip = 'Every security audit of this workspace, newest first.';
				return item;
			}
			case 'review':
				return reviewItem(node);
			case 'auditRun':
				return auditItem(node);
		}
	}

	/** The last review of each target: the workspace's last, tickets in id order. */
	private async reviews(): Promise<AuditTreeNode[]> {
		const { reviews } = this.deps;
		const rows = await Promise.all(
			(await reviews.targets()).map(async (target) => {
				const [last] = await reviews.list(target);
				if (!last) {
					return undefined;
				}
				const report: ReviewReport = await reviews.report(last);
				// A folder name writes a rank's `#` as `_`, so the id is the record's.
				const ticketId = last.ticketId ?? (target === WORKSPACE_TARGET ? undefined : target);
				return {
					kind: 'review' as const,
					...(ticketId ? { ticketId } : {}),
					outcome: last.outcome,
					finishedAt: last.finishedAt,
					text: rowText(last.outcome, report),
					tone: outcomeText(last.outcome, report).tone
				};
			})
		);
		return rows
			.filter((row): row is NonNullable<typeof row> => row !== undefined)
			.sort(
				(a, b) =>
					Number(a.ticketId === undefined) - Number(b.ticketId === undefined) ||
					(a.ticketId ?? '').localeCompare(b.ticketId ?? '', undefined, { numeric: true })
			);
	}

	/** Newest first. */
	private async audits(): Promise<AuditTreeNode[]> {
		const [rows, sandboxes] = await Promise.all([
			this.deps.audits.rows(),
			this.deps.audits.sandboxRuns()
		]);
		return rows.map(({ run, files, attacks, replays }) => {
			const status = auditStatus(run.record, files, Date.now());
			return {
				kind: 'auditRun' as const,
				runId: run.runId,
				label: run.record.label,
				...(run.record.ref && run.record.branch ? { branch: run.record.branch } : {}),
				createdAt: run.record.createdAt,
				status,
				...auditRowText(run.record, files, status, replays, attacks),
				confirmed: checkedFindings(files).some((finding) => finding.verdict === 'confirmed'),
				sandbox: sandboxes.includes(run.runId)
			};
		});
	}

	private rootItem(): vscode.TreeItem {
		const item = new vscode.TreeItem(
			'Security',
			vscode.TreeItemCollapsibleState.Expanded
		);
		item.contextValue = 'securityAudit';
		item.iconPath = new vscode.ThemeIcon('shield');
		item.description = ['Experimental', shortDate(this.deps.skillDate)].filter(Boolean).join(' · ');
		item.tooltip =
			'Experimental: a finding can be wrong, and a real defect can be missed. ' +
			'It uses the open-source security-audit-skill by Cloudflare, Inc., in the version of that date. ' +
			'BFAST is not affiliated with Cloudflare.';
		item.command = {
			command: 'bfast.openSettings',
			title: 'Open Settings',
			arguments: ['audit']
		};
		return item;
	}
}

function reviewItem(node: Extract<AuditTreeNode, { kind: 'review' }>): vscode.TreeItem {
	const label = node.ticketId ?? WORKSPACE_TARGET;
	const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
	item.description = node.text;
	item.iconPath = toneIcon(node.tone);
	item.contextValue = `securityReview:${node.outcome}`;
	const at = new Date(node.finishedAt);
	item.tooltip = `${label} — ${node.text}${
		Number.isNaN(at.getTime()) ? '' : `\nReviewed ${at.toLocaleString()}`
	}`;
	item.command = {
		command: 'bfast.openSecurityReview',
		title: 'Open Security Review',
		arguments: [node]
	};
	return item;
}

function auditItem(node: Extract<AuditTreeNode, { kind: 'auditRun' }>): vscode.TreeItem {
	const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.None);
	const at = new Date(node.createdAt);
	const known = !Number.isNaN(at.getTime());
	const day = known ? `${at.getDate()} ${at.toLocaleString('en', { month: 'short' })}` : '';
	item.description = [node.branch, node.text, day].filter(Boolean).join(' · ');
	item.iconPath =
		node.status === 'running'
			? new vscode.ThemeIcon('sync~spin')
			: node.status === 'waiting'
				? new vscode.ThemeIcon('ellipsis')
				: toneIcon(node.tone);
	// `auditRun:<status>[:confirmed][:sandbox]`, which the menus match on.
	item.contextValue = [
		`auditRun:${node.status}`,
		...(node.confirmed ? ['confirmed'] : []),
		...(node.sandbox ? ['sandbox'] : [])
	].join(':');
	item.tooltip = `${node.label}${node.branch ? `, ${node.branch}` : ''} — ${node.text}${known ? `\nStarted ${at.toLocaleString()}` : ''}${
		node.sandbox ? '\nIts sandbox is still up.' : ''
	}`;
	item.command = {
		command: 'bfast.openSecurityAudit',
		title: 'Open Security Audit',
		arguments: [node]
	};
	return item;
}

function toneIcon(tone: ReviewTone): vscode.ThemeIcon {
	switch (tone) {
		case 'ok':
			return new vscode.ThemeIcon('pass', new vscode.ThemeColor('charts.green'));
		case 'attention':
			return new vscode.ThemeIcon('warning', new vscode.ThemeColor('charts.yellow'));
		case 'failed':
			return new vscode.ThemeIcon('error', new vscode.ThemeColor('charts.red'));
		case 'quiet':
			return new vscode.ThemeIcon('circle-slash');
	}
}
