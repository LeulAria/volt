/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as net from 'net';
import * as tls from 'tls';
import { NodeSocket } from '../../../../base/parts/ipc/node/ipc.net.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { isTlsConnection } from '../../../node/extensionHostConnection.js';

suite('extensionHostConnection: TLS connections', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('a plain socket can be handed to the extension host', () => {
		const raw = new net.Socket();
		const socket = new NodeSocket(raw, 'test');
		try {
			assert.strictEqual(isTlsConnection(socket), false);
		} finally {
			socket.dispose();
			raw.destroy();
		}
	});

	test('a TLS socket (a Volt server network listener) goes through a pipe instead', () => {
		const raw = new tls.TLSSocket(new net.Socket());
		const socket = new NodeSocket(raw, 'test');
		try {
			assert.strictEqual(isTlsConnection(socket), true);
		} finally {
			socket.dispose();
			raw.destroy();
		}
	});
});
