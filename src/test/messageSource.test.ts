import * as assert from 'assert';
import { hostWindows, isFromHost } from '../shared/messageSource';

suite('BFAST webview message source', () => {
	const shell = { name: 'shell' };
	const board = { name: 'board' };
	const page = { name: 'ui design page' };

	// What VS Code 1.150 actually does: the document's `parent` is the document
	// itself, and only `frameElement` leads to the shell.
	test('the shell is found through the frame element when parent points at itself', () => {
		const hosts = hostWindows(board, board, shell);
		assert.deepStrictEqual(hosts, [shell]);
		assert.strictEqual(isFromHost(shell, hosts), true);
	});

	test('a real parent is the host too, when the frame element is hidden', () => {
		assert.strictEqual(isFromHost(shell, hostWindows(board, shell, null)), true);
	});

	// A UI design page runs script in a sandboxed frame inside the board and
	// can post anything to it; it must never read as the host.
	test('a message from a frame inside the document, or from itself, is not', () => {
		const hosts = hostWindows(board, board, shell);
		assert.strictEqual(isFromHost(page, hosts), false);
		assert.strictEqual(isFromHost(board, hosts), false);
		assert.strictEqual(isFromHost(null, hosts), false);
	});

	test('a document that can see no shell accepts nothing', () => {
		assert.deepStrictEqual(hostWindows(board, board, undefined), []);
		assert.strictEqual(isFromHost(board, []), false);
	});
});
