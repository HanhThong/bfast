// What the palette's pick lists and what the notification says. The flow
// itself is `serviceSuites.test.ts`.

import * as assert from 'assert';
import { suiteChoices, suiteStateText } from '../testing/suiteCommands';

suite('Run Service Tests command', () => {
	test('the pick lists every suite that has a command, in the settings’ order', () => {
		assert.deepStrictEqual(
			suiteChoices({
				services: [
					{
						id: 'api',
						name: 'API',
						folder: 'services/api',
						unit: { command: 'pnpm test' },
						e2e: { command: 'pnpm e2e' }
					},
					// A test case command and a coverage file are not a suite to run.
					{ id: 'web', folder: 'services/web', unit: { coverage: 'x' }, e2e: { testCommand: 'x {{id}}' } },
					{ id: 'jobs', folder: 'jobs', unit: { command: 'go test ./...' } }
				]
			}),
			[
				{
					serviceId: 'api',
					suite: 'unit',
					label: 'API — unit tests',
					description: 'pnpm test (in services/api)'
				},
				{
					serviceId: 'api',
					suite: 'e2e',
					label: 'API — e2e tests',
					description: 'pnpm e2e (in services/api)'
				},
				{
					serviceId: 'jobs',
					suite: 'unit',
					label: 'jobs — unit tests',
					description: 'go test ./... (in jobs)'
				}
			]
		);
		assert.deepStrictEqual(suiteChoices(undefined), []);
	});

	test('the notification says where a suite has got to', () => {
		assert.match(suiteStateText({ status: 'preparing' }), /compose services/);
		assert.match(suiteStateText({ status: 'waiting' }), /another test run/);
		assert.match(suiteStateText({ status: 'running', startedAt: '' }), /running/);
	});
});
