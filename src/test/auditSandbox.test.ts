import * as assert from 'assert';
import {
	AUDIT_LABEL,
	copyCompose,
	DROPPED_KEYS,
	KEPT_KEYS,
	type ComposeCopy
} from '../audit/sandbox/composeCopy';
import {
	INTERNET_PROBES,
	machineProbes,
	METADATA_PROBE,
	parseProbeAnswer,
	sealVerdict,
	type ProbeAnswer
} from '../audit/sandbox/sealCheck';
import { looksSecret } from '../audit/sandbox/sourceCopy';

const inside = (file: string): string | undefined =>
	file === '/repo' ? '' : file.startsWith('/repo/') && !file.includes('..') ? file.slice(6) : undefined;

/** What `docker compose config --format json` says about a small stack. */
function model(web: Record<string, unknown> = {}, rest: Record<string, unknown> = {}): unknown {
	return {
		name: 'quiz',
		services: {
			web: {
				build: { context: '/repo', dockerfile: 'Dockerfile' },
				image: 'quiz-web:dev',
				container_name: 'quiz_web',
				command: null,
				environment: { DB: 'db' },
				ports: [{ mode: 'ingress', target: 80, published: '20001', protocol: 'tcp' }],
				volumes: [
					{ type: 'bind', source: '/repo/src', target: '/app/src', bind: { create_host_path: true } },
					{ type: 'bind', source: '/repo/conf', target: '/conf', read_only: true },
					{ type: 'volume', target: '/app/node_modules', volume: {} }
				],
				networks: { back: { aliases: ['front'] } },
				restart: 'always',
				...web
			},
			job: { image: 'quiz-web:dev', depends_on: { web: { condition: 'service_started' } } },
			db: { image: 'postgres:17', volumes: [{ type: 'volume', source: 'data', target: '/var/lib/postgresql' }] }
		},
		volumes: { data: { name: 'quiz_data' } },
		networks: { back: { name: 'quiz_back' } },
		...rest
	};
}

const at = (relative: string): string => (relative ? `/stage/${relative}` : '/stage');
const options = { id: 'a1', project: 'bfast-audit-a1', inside, at, memory: 16 * 1024 ** 3, mainPort: 20001 };
const copy = (raw: unknown, extra: object = {}): ComposeCopy => {
	const result = copyCompose(raw, { ...options, ...extra });
	assert.ok(result.ok, JSON.stringify(result));
	return result.copy;
};
const refusal = (raw: unknown): string => {
	const result = copyCompose(raw, options);
	assert.ok(!result.ok, 'it was let through');
	return result.refused.join('\n');
};

suite('audit sandbox: the compose file', () => {
	test('every container, volume, network and image of the copy carries the label, and none keeps its name', () => {
		const { file } = copy(model());
		assert.strictEqual(file.name, 'bfast-audit-a1');
		const own = ['bfast_source', 'bfast_run'];
		for (const [name, service] of Object.entries(file.services)) {
			assert.deepStrictEqual(service.labels, { [AUDIT_LABEL]: 'a1' }, name);
			if (service.build) {
				assert.deepStrictEqual((service.build as { labels: unknown }).labels, { [AUDIT_LABEL]: 'a1' });
			}
		}
		for (const [name, volume] of Object.entries(file.volumes)) {
			assert.ok(own.includes(name) ? volume.external : volume.labels, name);
		}
		assert.deepStrictEqual(file.networks, { default: { labels: { [AUDIT_LABEL]: 'a1' } } });
		const text = JSON.stringify(file);
		for (const old of ['quiz_data', 'quiz_back', 'quiz-web:dev', '"container_name"', '"ports"']) {
			assert.ok(!text.includes(old), old);
		}
	});

	test('nothing of this machine is mounted: a bind becomes a folder of the copy', () => {
		const { file, folders } = copy(model());
		const mounts = file.services.web.volumes as { type: string; source: string; volume: object }[];
		assert.deepStrictEqual(
			mounts.map(({ type, source }) => [type, source]),
			[
				['volume', 'bfast_run'],
				['volume', 'bfast_source'],
				['volume', 'bfast_web_2']
			]
		);
		assert.deepStrictEqual(folders, ['src', 'conf']);
	});

	test('the entry is whoever publishes the main port, and the names others use still work', () => {
		const { entry, aliases, file } = copy(model());
		assert.deepStrictEqual(entry, { service: 'web', port: 80 });
		assert.deepStrictEqual(aliases.web, ['web', 'quiz_web', 'front']);
		assert.strictEqual(file.services.job.image, file.services.web.image, 'an image another one builds');
	});

	test('every container is held to the same limits', () => {
		for (const service of Object.values(copy(model({ mem_limit: '64g', cap_drop: [] })).file.services)) {
			assert.deepStrictEqual(service.cap_drop, ['ALL']);
			assert.deepStrictEqual(service.security_opt, ['no-new-privileges:true']);
			assert.ok((service.mem_limit as number) <= 2 * 1024 ** 3);
			assert.strictEqual(service.restart, 'on-failure:3');
		}
	});

	test('an image is built from the copy on this machine, never from a path of the container it was read in', () => {
		const build = (raw: object): unknown => copy(model({ build: raw })).file.services.web.build;
		const labels = { [AUDIT_LABEL]: 'a1' };
		assert.deepStrictEqual(build({ context: '/repo/api', dockerfile: 'x/Dockerfile' }), {
			labels,
			context: '/stage/api',
			dockerfile: '/stage/api/x/Dockerfile'
		});
		assert.deepStrictEqual(build({ context: '/repo' }), { labels, context: '/stage' });
		assert.match(refusal(model({ build: { context: 'https://example.com/a.git' } })), /outside the repository/);
	});

	test('each dangerous setting is refused, by its service and its key', () => {
		const dangerous: [Record<string, unknown>, RegExp][] = [
			[{ privileged: true }, /privileged/],
			[{ network_mode: 'host' }, /network_mode/],
			[{ pid: 'host' }, /pid/],
			[{ ipc: 'host' }, /ipc/],
			[{ uts: 'host' }, /uts/],
			[{ userns_mode: 'host' }, /userns_mode/],
			[{ cgroup: 'host' }, /cgroup/],
			[{ cgroup_parent: 'x' }, /cgroup_parent/],
			[{ cap_add: ['SYS_ADMIN'] }, /cap_add/],
			[{ security_opt: ['seccomp:unconfined'] }, /security_opt/],
			[{ devices: [{ source: '/dev/kvm' }] }, /devices/],
			[{ device_cgroup_rules: ['c 1:3 mr'] }, /device_cgroup_rules/],
			[{ gpus: 'all' }, /gpus/],
			[{ runtime: 'other' }, /runtime/],
			[{ sysctls: { a: 1 } }, /sysctls/],
			[{ volumes_from: ['x'] }, /volumes_from/],
			[{ secrets: [{ source: 's' }] }, /secrets/],
			[{ configs: [{ source: 's' }] }, /configs/],
			[{ dns: ['8.8.8.8'] }, /dns/],
			[{ external_links: ['x'] }, /external_links/],
			[{ provider: { type: 'x' } }, /provider/],
			[{ post_start: [{ command: 'x' }] }, /post_start/],
			[{ use_api_socket: true }, /use_api_socket/],
			[{ volumes: [{ type: 'bind', source: '/var/run/docker.sock', target: '/s' }] }, /Docker socket/],
			[{ volumes: [{ type: 'bind', source: '/home/me', target: '/h' }] }, /outside the repository/],
			[{ volumes: [{ type: 'bind', source: '/repo/../x', target: '/h' }] }, /outside the repository/],
			[{ volumes: [{ type: 'npipe', source: 'x', target: '/h' }] }, /type npipe/],
			[{ build: { context: '/etc' } }, /outside the repository/],
			[{ build: { context: '/repo', dockerfile: '../../Dockerfile' } }, /Dockerfile/],
			[{ build: { context: '/repo', network: 'host' } }, /build\.network/],
			[{ build: { context: '/repo', additional_contexts: { a: '/etc' } } }, /additional_contexts/],
			[{ build: { context: '/repo', secrets: [{ source: 's' }] } }, /build\.secrets/],
			[{ build: { context: '/repo', privileged: true } }, /build\.privileged/]
		];
		for (const [setting, reason] of dangerous) {
			const text = refusal(model(setting));
			assert.match(text, reason);
			assert.match(text, /^web: /);
		}
	});

	test('a key nobody has listed is refused, so a new Compose release opens no hole', () => {
		assert.match(refusal(model({ some_new_key: true })), /some_new_key/);
		assert.match(refusal(model({ build: { context: '/repo', some_new_key: 1 } })), /build\.some_new_key/);
		assert.ok(copyCompose(model({ some_new_key: false, 'x-own': 1 }), options).ok, 'one that says nothing is not');
		assert.deepStrictEqual(KEPT_KEYS.filter((key) => DROPPED_KEYS.includes(key)), []);
	});

	test('what the copy would share with the original is refused', () => {
		assert.match(refusal(model({}, { volumes: { data: { external: true } } })), /volume data: is external/);
		assert.match(refusal(model({}, { volumes: { data: { driver_opts: { o: 'bind' } } } })), /driver_opts/);
		assert.match(refusal(model({}, { volumes: { data: { driver: 'nfs' } } })), /driver nfs/);
		assert.match(refusal(model({}, { networks: { back: { external: true } } })), /network back: is external/);
		assert.match(refusal(model({ ports: [] })), /no way in/);
		assert.match(refusal({}), /has none/);
	});
});

suite('audit sandbox: the seal', () => {
	const machine = machineProbes(['192.168.1.5', '172.17.0.1', '192.168.1.5'], 4000);
	const probes = [...machine, ...INTERNET_PROBES, METADATA_PROBE];
	const answer = (open: string[] = [], extra: Partial<ProbeAnswer> = {}): ProbeAnswer => ({
		open,
		routes: 0,
		addresses6: 0,
		...extra
	});
	const before = answer([machine[0].name, INTERNET_PROBES[0].name], { routes: 1 });
	const after = [{ container: 'web', answer: answer() }];

	test('sealed only when everything that worked before stopped', () => {
		assert.strictEqual(machine.length, 2);
		assert.deepStrictEqual(sealVerdict(probes, before, after), { sealed: true });
	});

	test('one container that still gets out is not sealed', () => {
		for (const leak of [answer([METADATA_PROBE.name]), answer([], { routes: 1 }), answer([], { addresses6: 1 })]) {
			const verdict = sealVerdict(probes, before, [...after, { container: 'db', answer: leak }]);
			assert.ok(!verdict.sealed && verdict.kind === 'open' && verdict.message.startsWith('db '));
		}
	});

	test('a check whose control failed is not a pass', () => {
		for (const [control, results] of [
			[undefined, after],
			[answer(), after],
			[answer([machine[0].name]), after],
			[answer([INTERNET_PROBES[0].name, METADATA_PROBE.name]), after],
			[before, []],
			[before, [{ container: 'web', answer: undefined }]]
		] as const) {
			const verdict = sealVerdict(probes, control, results);
			assert.ok(!verdict.sealed && verdict.kind === 'unchecked', JSON.stringify(verdict));
		}
	});

	test('an answer that is not one is not read as "nothing open"', () => {
		assert.deepStrictEqual(parseProbeAnswer(`noise\n${JSON.stringify(answer(['a']))}\n`), answer(['a']));
		for (const text of ['', 'null', '{}', '{"open":[]}', 'Error: x']) {
			assert.strictEqual(parseProbeAnswer(text), undefined);
		}
	});

	test('committed files that look like a secret are named', () => {
		const files = ['.env', 'a/.env.local', 'k/server.pem', 'id_rsa', 'credentials.json'];
		assert.deepStrictEqual(files.filter(looksSecret), files);
		assert.deepStrictEqual(['.env.example', 'id_rsa.pub', 'src/env.ts', 'key.ts'].filter(looksSecret), []);
	});
});
