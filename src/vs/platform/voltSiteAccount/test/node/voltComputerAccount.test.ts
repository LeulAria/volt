/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { join } from '../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { readComputerAccount } from '../../node/voltComputerAccount.js';

suite('Volt computer account (for the browser workbench)', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const file = join('/data', 'agentServer', 'peer', 'account.json');
	const reader = (files: Record<string, string>) => async (path: string) => {
		const text = new Map(Object.entries(files)).get(path);
		if (text === undefined) {
			throw new Error('ENOENT');
		}
		return text;
	};

	test('the saved account is read from the peer folder, without its token', async () => {
		const account = await readComputerAccount('/data', reader({
			[file]: JSON.stringify({ version: 1, url: 'https://getvolt.dev/p2p', token: 'secret-session', email: 'ada@example.com', name: 'Ada', image: 'https://example.com/ada.png', expiresAt: 1 }),
		}));
		assert.deepStrictEqual(account, { email: 'ada@example.com', url: 'https://getvolt.dev/p2p', name: 'Ada', image: 'https://example.com/ada.png' });
		assert.ok(!JSON.stringify(account).includes('secret-session'), 'the token never leaves the computer');
	});

	test('signed out, never signed in, or a broken file: no account', async () => {
		assert.strictEqual(await readComputerAccount('/data', reader({ [file]: '{}' })), undefined, 'signing out leaves {}');
		assert.strictEqual(await readComputerAccount('/data', reader({})), undefined, 'no file');
		assert.strictEqual(await readComputerAccount('/data', reader({ [file]: 'not json' })), undefined);
		assert.strictEqual(await readComputerAccount('/data', reader({ [file]: JSON.stringify({ url: 'https://getvolt.dev/p2p', email: 'ada@example.com' }) })), undefined, 'an account counts only with its token, as volt-peer whoami');
	});
});
