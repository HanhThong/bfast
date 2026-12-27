// The sandbox's compose file: what `docker compose config --format json` says
// about the user's stack in, a *new* file or the reasons there is none out.
// docs/audit/sandbox.md §What is kept, dropped and refused is the table.
//
// An allow-list, never a deny-list: a key nobody has listed is refused, so a new
// Compose release cannot open a hole, and what was checked here is exactly what
// runs. Pure: where a path really leads is asked of the caller.

export const AUDIT_LABEL = 'bfast.audit';

/** Passed through as they are. */
export const KEPT_KEYS: readonly string[] = [
	'image',
	'command',
	'entrypoint',
	'environment',
	'working_dir',
	'user',
	'depends_on',
	'healthcheck',
	'init',
	'tmpfs',
	'expose',
	'hostname',
	'platform',
	'read_only',
	'tty',
	'stdin_open',
	'stop_signal',
	'stop_grace_period'
];

/** Read here and written anew. */
const REWRITTEN_KEYS = ['build', 'volumes', 'networks', 'restart'];

/** Harmless to lose: BFAST replaces it, or it means nothing in a sealed copy. */
export const DROPPED_KEYS: readonly string[] = [
	'ports',
	'container_name',
	'labels',
	'annotations',
	'logging',
	'deploy',
	'extra_hosts',
	'profiles',
	'pull_policy',
	'develop',
	'attach',
	'scale',
	// Its values are in `environment` by now; the file itself was checked first.
	'env_file',
	// The service's own limits, which BFAST's replace.
	'cpus',
	'mem_limit',
	'mem_reservation',
	'memswap_limit',
	'pids_limit',
	'ulimits',
	'shm_size',
	'cap_drop'
];

const KEPT_BUILD_KEYS = ['context', 'dockerfile', 'dockerfile_inline', 'target', 'args'];
const DROPPED_BUILD_KEYS = ['pull', 'tags', 'platforms', 'labels', 'no_cache'];

const CAPABILITIES = ['CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'KILL', 'SETGID', 'SETUID'];
const GB = 1024 ** 3;

/** A path of the model inside the copy, relative and `/`-separated (empty for the root itself). */
export type Inside = (path: string) => string | undefined;

export interface ComposeCopyOptions {
	id: string;
	/** The copy's compose project. */
	project: string;
	inside: Inside;
	/** Where a path `inside` answered lies on this machine: the model may have been read elsewhere. */
	at: (relative: string) => string;
	/** Docker's whole memory, in bytes; the stack gets at most half. */
	memory: number;
	/** The number BFAST gave the environment's main port, to find who publishes it. */
	mainPort?: number;
	/** The addresses its network gets. Left out, Docker chooses, and may cut somebody off. */
	subnet?: string;
}

export interface ComposeCopy {
	file: ComposeFile;
	/** Where an attack starts: the service that publishes the main port. */
	entry: { service: string; port: number };
	/** Every name another service may use for one, its own first. */
	aliases: Record<string, string[]>;
	/** Mounted folders that must exist in the copy before it starts. */
	folders: string[];
}

export interface ComposeFile {
	name: string;
	services: Record<string, Record<string, unknown>>;
	volumes: Record<string, Record<string, unknown>>;
	networks: Record<string, Record<string, unknown>>;
}

export type ComposeCopyResult =
	| { ok: true; copy: ComposeCopy }
	/** Each names the service and the key. */
	| { ok: false; refused: string[] };

export const sourceVolume = (project: string): string => `${project}_source`;
export const runVolume = (project: string): string => `${project}_run`;

export function copyCompose(raw: unknown, options: ComposeCopyOptions): ComposeCopyResult {
	const model = object(raw);
	const labels = { [AUDIT_LABEL]: options.id };
	const refused: string[] = [];
	const refuse = (where: string, why: string): void => void refused.push(`${where}: ${why}`);

	const services = Object.entries(object(model.services));
	if (services.length === 0) {
		refuse('services', 'the compose file has none');
	}

	const volumes: Record<string, Record<string, unknown>> = {};
	for (const [name, value] of Object.entries(object(model.volumes))) {
		const volume = object(value);
		if (volume.external) {
			refuse(`volume ${name}`, 'is external, so the copy would share it');
		}
		if (volume.driver !== undefined && volume.driver !== 'local') {
			refuse(`volume ${name}`, `uses the driver ${String(volume.driver)}`);
		}
		if (!isNothing(volume.driver_opts)) {
			refuse(`volume ${name}`, 'has driver_opts, which can make it a folder of this machine');
		}
		volumes[name] = { labels };
	}
	for (const [name, value] of Object.entries(object(model.networks))) {
		if (object(value).external) {
			refuse(`network ${name}`, 'is external, so the copy would share it');
		}
	}

	// A service may run an image another one builds, by its tag.
	const built = new Map<unknown, string>();
	for (const [name, value] of services) {
		const service = object(value);
		if (service.build && service.image !== undefined && !built.has(service.image)) {
			built.set(service.image, imageName(options.project, name));
		}
	}

	const folders = new Set<string>();
	const aliases: Record<string, string[]> = {};
	const copied: ComposeFile['services'] = {};
	const memory = Math.min(2 * GB, Math.floor(options.memory / 2 / Math.max(1, services.length)));

	for (const [name, value] of services) {
		const service = object(value);
		const out: Record<string, unknown> = {};
		for (const [key, setting] of Object.entries(service)) {
			if (KEPT_KEYS.includes(key)) {
				out[key] = setting;
			} else if (
				!REWRITTEN_KEYS.includes(key) &&
				!DROPPED_KEYS.includes(key) &&
				!key.startsWith('x-') &&
				!isNothing(setting)
			) {
				refuse(name, `\`${key}\` is not something a sealed copy can have`);
			}
		}

		if (service.build) {
			const build = object(service.build);
			const kept: Record<string, unknown> = { labels };
			for (const [key, setting] of Object.entries(build)) {
				if (KEPT_BUILD_KEYS.includes(key)) {
					kept[key] = setting;
				} else if (!DROPPED_BUILD_KEYS.includes(key) && !isNothing(setting)) {
					refuse(name, `\`build.${key}\` is not something a sealed copy can have`);
				}
			}
			const context = text(build.context);
			const dockerfile = text(build.dockerfile);
			const contextIn = options.inside(context);
			const dockerfileIn = dockerfile ? options.inside(join(context, dockerfile)) : undefined;
			if (contextIn === undefined) {
				refuse(name, `it is built from ${context || 'nowhere'}, outside the repository`);
			} else if (dockerfile && dockerfileIn === undefined) {
				refuse(name, `its Dockerfile ${dockerfile} is outside the repository`);
			} else {
				kept.context = options.at(contextIn);
				if (dockerfileIn !== undefined) {
					kept.dockerfile = options.at(dockerfileIn);
				}
			}
			out.build = kept;
			out.image = imageName(options.project, name);
		} else if (built.has(service.image)) {
			out.image = built.get(service.image);
		}

		const mounts = array(service.volumes).flatMap((entry, index): Record<string, unknown>[] => {
			const mount = object(entry);
			const target = text(mount.target);
			const readOnly = mount.read_only === true ? { read_only: true } : {};
			switch (mount.type) {
				case 'bind': {
					const source = text(mount.source);
					const relative = options.inside(source);
					if (relative === undefined) {
						refuse(
							name,
							source.endsWith('docker.sock')
								? 'it gets the Docker socket, and a copy with it would not be sealed'
								: `it mounts ${source}, which is outside the repository`
						);
						return [];
					}
					if (relative) {
						folders.add(relative);
					}
					return [
						{
							type: 'volume',
							source: mount.read_only === true ? 'bfast_source' : 'bfast_run',
							target,
							...readOnly,
							volume: { nocopy: true, ...(relative ? { subpath: relative } : {}) }
						}
					];
				}
				case 'volume': {
					let source = text(mount.source);
					if (!source) {
						// An anonymous volume carries no label, so it gets a name.
						source = `bfast_${name}_${index}`;
						volumes[source] = { labels };
					}
					const about = object(mount.volume);
					return [
						{
							type: 'volume',
							source,
							target,
							...readOnly,
							volume: {
								...(about.nocopy === true ? { nocopy: true } : {}),
								...(text(about.subpath) ? { subpath: text(about.subpath) } : {})
							}
						}
					];
				}
				case 'tmpfs':
					return [{ type: 'tmpfs', target, tmpfs: object(mount.tmpfs) }];
				default:
					refuse(name, `a mount of type ${String(mount.type)} is not something a sealed copy can have`);
					return [];
			}
		});

		aliases[name] = [
			...new Set([
				name,
				...(text(service.container_name) ? [text(service.container_name)] : []),
				...Object.values(object(service.networks)).flatMap((network) =>
					array(object(network).aliases).map(text).filter(Boolean)
				)
			])
		];

		copied[name] = {
			...out,
			...(mounts.length > 0 ? { volumes: mounts } : {}),
			networks: { default: { aliases: aliases[name] } },
			labels,
			// Not `always`: a reboot must not bring the copy back.
			restart: 'on-failure:3',
			cap_drop: ['ALL'],
			cap_add: CAPABILITIES,
			security_opt: ['no-new-privileges:true'],
			mem_limit: memory,
			memswap_limit: memory,
			cpus: 2,
			pids_limit: 512,
			ulimits: { fsize: 2 * GB, core: 0 },
			// The engine writes the log, so a driver could send it out of a sealed network.
			logging: { driver: 'json-file', options: { 'max-size': '10m', 'max-file': '2' } }
		};
	}

	const entry = entryPoint(services, options.mainPort);
	if (!entry && services.length > 0) {
		refuse('ports', 'no service publishes one, so there is no way in to attack');
	}
	if (refused.length > 0 || !entry) {
		return { ok: false, refused };
	}

	return {
		ok: true,
		copy: {
			file: {
				name: options.project,
				services: copied,
				volumes: {
					...volumes,
					bfast_source: { external: true, name: sourceVolume(options.project) },
					bfast_run: { external: true, name: runVolume(options.project) }
				},
				networks: {
					default: {
						labels,
						...(options.subnet ? { ipam: { config: [{ subnet: options.subnet }] } } : {})
					}
				}
			},
			entry,
			aliases,
			folders: [...folders]
		}
	};
}

/** Files a service reads its environment from, which must be checked before Compose opens them. */
export function environmentFiles(raw: unknown): { service: string; path: string }[] {
	return Object.entries(object(object(raw).services)).flatMap(([service, value]) =>
		array(object(value).env_file).map((entry) => ({
			service,
			path: typeof entry === 'string' ? entry : text(object(entry).path)
		}))
	);
}

/** Whoever publishes the main port; with no such port, the first service that publishes any. */
function entryPoint(
	services: [string, unknown][],
	mainPort: number | undefined
): { service: string; port: number } | undefined {
	const published = services.flatMap(([service, value]) =>
		array(object(value).ports)
			.map(object)
			.filter((port) => typeof port.target === 'number' && port.protocol !== 'udp')
			.map((port) => ({ service, port: port.target as number, published: String(port.published) }))
	);
	const entry =
		published.find((port) => mainPort !== undefined && port.published === String(mainPort)) ??
		published[0];
	return entry && { service: entry.service, port: entry.port };
}

const imageName = (project: string, service: string): string => `${project}-${service}:audit`;

const join = (folder: string, file: string): string =>
	/^([\\/]|[A-Za-z]:)/.test(file) ? file : `${folder}/${file}`;

function isNothing(value: unknown): boolean {
	return (
		value === null ||
		value === undefined ||
		value === false ||
		value === '' ||
		(typeof value === 'object' && Object.keys(value).length === 0)
	);
}

function object(value: unknown): Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

function array(value: unknown): unknown[] {
	return Array.isArray(value) ? value : [];
}

function text(value: unknown): string {
	return typeof value === 'string' ? value : '';
}
