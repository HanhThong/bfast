import * as assert from 'assert';
import { normalizeSettings, parseSettings } from '../settings/bfastSettings';
import {
	compareSettingsVersions,
	effectiveSettingsVersion,
	LEGACY_SETTINGS_VERSION,
	parseSettingsVersion,
	pendingUpgrade,
	SETTINGS_VERSION,
	withSettingsVersion
} from '../settings/settingsVersion';

suite('BFAST settings version', () => {
	test('a file with no version is 0.1.0, and the current version is 0.2.0', () => {
		assert.strictEqual(LEGACY_SETTINGS_VERSION, '0.1.0');
		assert.strictEqual(SETTINGS_VERSION, '0.2.0');
		assert.strictEqual(effectiveSettingsVersion(undefined), '0.1.0');
		assert.strictEqual(effectiveSettingsVersion('0.2.0'), '0.2.0');
	});

	test('reads major.minor.patch and nothing else', () => {
		assert.strictEqual(parseSettingsVersion(' 0.2.0 '), '0.2.0');
		assert.strictEqual(parseSettingsVersion('0.2'), undefined);
		assert.strictEqual(parseSettingsVersion('v0.2.0'), undefined);
		assert.strictEqual(parseSettingsVersion(2), undefined);
		// An unreadable version is the legacy one: the upgrade adds only what is
		// missing, so running it on a file that did not need it costs nothing.
		assert.strictEqual(effectiveSettingsVersion('latest'), '0.1.0');
	});

	test('compares numerically, not as text', () => {
		assert.ok(compareSettingsVersions('0.10.0', '0.2.0') > 0);
		assert.ok(compareSettingsVersions('0.1.9', '0.2.0') < 0);
		assert.strictEqual(compareSettingsVersions('1.0.0', '1.0.0'), 0);
	});

	test('every 0.1.x file upgrades to 0.2.0 by adding the design skills', () => {
		for (const version of [undefined, '0.1.0', '0.1.7']) {
			assert.deepStrictEqual(pendingUpgrade(version), {
				from: version ?? '0.1.0',
				to: '0.2.0',
				steps: ['design-skills']
			});
		}
	});

	test('a current file, or one from a newer BFAST, is left alone', () => {
		assert.strictEqual(pendingUpgrade('0.2.0'), undefined);
		assert.strictEqual(pendingUpgrade('0.3.0'), undefined);
	});

	test('the version is read and written first, and a file without one stays without one', () => {
		const parsed = parseSettings({ version: '0.2.0', trackerFolder: '.tracker', userName: 'Ada' });
		assert.strictEqual(parsed.version, '0.2.0');
		assert.deepStrictEqual(Object.keys(normalizeSettings(parsed)), ['version', 'trackerFolder', 'userName']);

		const legacy = parseSettings({ trackerFolder: '.tracker', userName: 'Ada' });
		assert.ok(!('version' in legacy));
		assert.ok(!('version' in normalizeSettings(legacy)));
		assert.ok(!('version' in normalizeSettings({ ...legacy, version: 'garbage' })));
	});

	// The upgrade writes a committed file nobody asked it to touch: it may move
	// the one field it owns and nothing else.
	test('setting the version keeps every other key and value exactly, at the file\'s indentation', () => {
		const text = [
			'{',
			'    "trackerFolder": "docs/tracker",',
			'    "userName": "Ada",',
			'    "ai": { "concurrency": 0, "futureKnob": true },',
			'    "teamNote": "kept by hand"',
			'}',
			''
		].join('\n');
		const written = withSettingsVersion(text, '0.2.0');
		const parsed = JSON.parse(written);
		assert.deepStrictEqual(Object.keys(parsed), ['version', 'trackerFolder', 'userName', 'ai', 'teamNote']);
		assert.strictEqual(parsed.version, '0.2.0');
		// An out-of-range value the parse would drop, and a key it does not know.
		assert.deepStrictEqual(parsed.ai, { concurrency: 0, futureKnob: true });
		assert.strictEqual(parsed.teamNote, 'kept by hand');
		assert.ok(written.startsWith('{\n    "version": "0.2.0",\n    "trackerFolder"'));
		assert.ok(written.endsWith('}\n'));
	});

	test('an existing version is replaced, and CRLF stays CRLF', () => {
		const written = withSettingsVersion('{\r\n  "userName": "Ada",\r\n  "version": "0.1.0"\r\n}\r\n', '0.2.0');
		assert.strictEqual(written, '{\r\n  "version": "0.2.0",\r\n  "userName": "Ada"\r\n}\r\n');
	});

	test('a file that is not a JSON object is refused, never rewritten', () => {
		assert.throws(() => withSettingsVersion('[1, 2]', '0.2.0'));
		assert.throws(() => withSettingsVersion('{ broken', '0.2.0'));
	});
});
