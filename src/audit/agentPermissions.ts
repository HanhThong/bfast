// Whether Claude Code would run a command here without asking, read from its
// own settings. docs/audit/full-audit.md §Whether the agent asks is the spec.
//
// In Local Docker the agent has the user's rights, and its question is what
// stands between a sentence hidden in the code and this machine. Claude Code
// starts in auto mode unless it is told otherwise, so not asking is the rule.
//
// Read forgivingly: a file that is missing or broken says nothing. `vscode`-free.

import { readFile } from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import type { ImplementAgentId } from '../settings/implementSettings';

export interface PermissionSources {
	agent: ImplementAgentId;
	/** The workspace folder. */
	root: string;
	/** What VS Code's settings say to the Claude Code extension. */
	extension?: { initialMode?: string; allowBypass?: boolean };
	/** Injected by tests. */
	home?: string;
	managed?: string;
}

interface ClaudeSettings {
	/** For a person: `~/.claude/settings.json`. */
	name: string;
	mode?: string;
	allow: string[];
	/** Whether it is to ask before every command, which goes above any mode and any `allow`. */
	asks: boolean;
	noAuto: boolean;
}

/** Rules that let any command through, or one that is as good as any. */
const EVERY_COMMAND = /^Bash(\((:?\*)?\))?$/;
const AS_GOOD_AS_ANY = /^Bash\((docker|podman|sudo)\b/;

const TO_MANUAL = 'Switch it to Manual mode, with Shift+Tab or its mode button, before you press Enter.';

/** Why it may not ask and what to do about it, for each reason. Empty when it asks, and for an agent this knows nothing of. */
export async function unaskedCommands(sources: PermissionSources): Promise<string[]> {
	const { agent, root } = sources;
	if (agent !== 'claude-code' && agent !== 'claude-code-cli') {
		return [];
	}
	const home = sources.home ?? (process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'));
	const [managed, local, project, user] = await Promise.all([
		read(sources.managed ?? managedFile(), 'your organization’s settings'),
		read(path.join(root, '.claude', 'settings.local.json'), '.claude/settings.local.json'),
		read(path.join(root, '.claude', 'settings.json'), '.claude/settings.json'),
		read(path.join(home, 'settings.json'), tilde(path.join(home, 'settings.json')))
	]);
	const all = [managed, local, project, user];
	if (all.some((file) => file.asks)) {
		return [];
	}
	const mode = agent === 'claude-code' ? extensionMode(sources, managed, user) : cliMode(managed, local, project, user);
	const starts = mode ?? (all.some((file) => file.noAuto) ? 'default' : 'auto');
	return [
		...(starts === 'bypassPermissions' ? [`It starts in bypass permissions mode, which runs everything. ${TO_MANUAL}`] : []),
		...(starts === 'auto' ? [`It starts in auto mode, which runs most commands by itself. ${TO_MANUAL}`] : []),
		...all.flatMap(({ name, allow }) => {
			const rule =
				allow.find((entry) => EVERY_COMMAND.test(entry)) ?? allow.find((entry) => AS_GOOD_AS_ANY.test(entry));
			return rule
				? [
						`\`${rule}\` is allowed in ${name}${
							EVERY_COMMAND.test(rule) ? ', which is every command' : ''
						}. Take that rule out.`
					]
				: [];
		})
	];
}

/** A terminal session: the first file that says, but for the two modes a project cannot give itself. */
function cliMode(
	managed: ClaudeSettings,
	local: ClaudeSettings,
	project: ClaudeSettings,
	user: ClaudeSettings
): string | undefined {
	const own = [local, project].map((file) => file.mode);
	const mode =
		managed.mode ?? own.find((entry) => entry && entry !== 'auto' && entry !== 'bypassPermissions') ?? user.mode;
	return mode ?? (own.includes('bypassPermissions') ? 'default' : undefined);
}

/** The extension never reads a project's files for this, and has a switch of its own for the last mode. */
function extensionMode(
	{ extension }: PermissionSources,
	managed: ClaudeSettings,
	user: ClaudeSettings
): string | undefined {
	const mode = extension?.initialMode ?? managed.mode ?? user.mode;
	return mode === 'bypassPermissions' && !extension?.allowBypass ? 'default' : mode;
}

async function read(file: string, name: string): Promise<ClaudeSettings> {
	let raw: Record<string, unknown> = {};
	try {
		raw = object(JSON.parse(await readFile(file, 'utf8')));
	} catch {
		// Not there, or not readable: Claude Code goes on without it too.
	}
	const permissions = object(raw.permissions);
	const rules = (value: unknown): string[] =>
		Array.isArray(value)
			? value.filter((rule): rule is string => typeof rule === 'string').map((rule) => rule.trim())
			: [];
	return {
		name,
		...(typeof permissions.defaultMode === 'string' ? { mode: permissions.defaultMode } : {}),
		allow: rules(permissions.allow),
		asks: rules(permissions.ask).some((rule) => EVERY_COMMAND.test(rule)),
		noAuto: permissions.disableAutoMode === 'disable' || raw.disableAutoMode === 'disable'
	};
}

function managedFile(): string {
	switch (process.platform) {
		case 'darwin':
			return '/Library/Application Support/ClaudeCode/managed-settings.json';
		case 'win32':
			return 'C:\\Program Files\\ClaudeCode\\managed-settings.json';
		default:
			return '/etc/claude-code/managed-settings.json';
	}
}

const tilde = (file: string): string => {
	const home = os.homedir();
	return file.startsWith(home + path.sep) ? `~${file.slice(home.length)}` : file;
};

const object = (value: unknown): Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
