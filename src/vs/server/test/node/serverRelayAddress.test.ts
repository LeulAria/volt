/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { timeout } from '../../../base/common/async.js';
import { Emitter } from '../../../base/common/event.js';
import { join } from '../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { NullLogService } from '../../../platform/log/common/log.js';
import { IVoltTunnelStatus } from '../../../platform/voltAgentServer/common/protocol.js';
import { IVoltRelayState } from '../../../platform/voltRelay/common/voltRelay.js';
import { ServerRelayAddress } from '../../node/voltAgent/serverRelayAddress.js';

suite('Agent server: fixed link on Volt Relay', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let dir: string;

	setup(async () => {
		dir = await fs.mkdtemp(join(tmpdir(), 'volt-relay-address-'));
	});
	teardown(() => fs.rm(dir, { recursive: true, force: true }));

	function create() {
		const relayState = store.add(new Emitter<IVoltRelayState>());
		const tunnelChange = store.add(new Emitter<void>());
		const calls: string[] = [];
		const world = {
			calls,
			failure: undefined as string | undefined,
			relay: { status: 'online', url: 'https://relay.example.com' } as IVoltRelayState,
			tunnel: undefined as IVoltTunnelStatus | undefined,
			link: undefined as IVoltTunnelStatus | undefined,
			setTunnel(tunnel: IVoltTunnelStatus | undefined) {
				world.tunnel = tunnel;
				tunnelChange.fire();
			},
			setRelay(state: IVoltRelayState) {
				world.relay = state;
				relayState.fire(state);
			},
		};
		const address = store.add(new ServerRelayAddress({
			dir,
			environmentId: () => 'env-1',
			label: 'My Mac',
			relay: {
				onDidChangeState: relayState.event,
				getState: async () => world.relay,
				request: async <T,>(method: string, path: string, body?: unknown) => {
					calls.push(`${method} ${path} ${(body as { url?: string } | undefined)?.url ?? ''}`.trim());
					if (world.failure) {
						throw new Error(world.failure);
					}
					return { link: 'https://relay.example.com/c/slug' } as T;
				},
			},
			tunnel: {
				onDidChange: tunnelChange.event,
				current: () => world.tunnel,
				link: () => world.link,
				start: async () => world.setTunnel({ kind: 'cloudflare', state: 'starting' }),
				stop: async () => {
					calls.push('stop tunnel');
					world.setTunnel(undefined);
				},
			},
			logService: new NullLogService(),
		}));
		return { world, address };
	}

	test('opens a tunnel, publishes it, and publishes again when its address changes', async () => {
		const { world, address } = create();
		assert.strictEqual((await address.start()).state, 'starting');
		assert.strictEqual(address.url(), undefined);
		world.setTunnel({ kind: 'cloudflare', state: 'on', url: 'https://one.example.com', reachable: true });
		await timeout(0);
		assert.strictEqual(address.url(), 'https://relay.example.com/c/slug');
		world.setTunnel({ kind: 'cloudflare', state: 'starting' });
		assert.strictEqual(address.url(), undefined);
		world.setTunnel({ kind: 'cloudflare', state: 'on', url: 'https://two.example.com', reachable: true });
		await timeout(0);
		assert.strictEqual(address.status().state, 'on');
		await address.stop();
		assert.deepStrictEqual(world.calls, ['PUT /address https://one.example.com', 'PUT /address https://two.example.com', 'DELETE /address', 'stop tunnel']);
	});

	test('publishes Volt Link\'s gateway address instead of the Cloudflare tunnel while it has one', async () => {
		const { world, address } = create();
		world.tunnel = { kind: 'cloudflare', state: 'on', url: 'https://one.example.com', reachable: true };
		await address.start();
		await timeout(0);
		world.link = { kind: 'link', state: 'on', link: { id: 'k', peers: [] } };
		world.setTunnel(world.tunnel);
		await timeout(0);
		assert.deepStrictEqual(world.calls, ['PUT /address https://one.example.com'], 'Volt Link without a gateway changes nothing');
		world.link = { kind: 'link', state: 'on', url: 'https://slug.gw.example.com', reachable: true, link: { id: 'k', gatewayUrl: 'https://slug.gw.example.com', peers: [] } };
		world.setTunnel(world.tunnel);
		await timeout(0);
		assert.strictEqual(address.status().state, 'on');
		world.link = undefined;
		world.setTunnel(world.tunnel);
		await timeout(0);
		assert.deepStrictEqual(world.calls, ['PUT /address https://one.example.com', 'PUT /address https://slug.gw.example.com', 'PUT /address https://one.example.com']);
	});

	test('with Volt Link\'s gateway up, the relay link needs no Cloudflare tunnel', async () => {
		const { world, address } = create();
		world.link = { kind: 'link', state: 'on', url: 'https://slug.gw.example.com', reachable: true, link: { id: 'k', gatewayUrl: 'https://slug.gw.example.com', peers: [] } };
		await address.start();
		await timeout(0);
		assert.deepStrictEqual([world.calls, world.tunnel, address.url()], [['PUT /address https://slug.gw.example.com'], undefined, 'https://relay.example.com/c/slug']);
	});

	test('waits until the tunnel answers before pointing the link at it', async () => {
		const { world, address } = create();
		await address.start();
		world.setTunnel({ kind: 'cloudflare', state: 'on', url: 'https://one.example.com' });
		await timeout(0);
		assert.deepStrictEqual([world.calls, address.status().state], [[], 'starting']);
		world.setTunnel({ kind: 'cloudflare', state: 'on', url: 'https://one.example.com', reachable: true });
		await timeout(0);
		assert.strictEqual(address.status().state, 'on');
	});

	test('leaves a tunnel that was already open alone', async () => {
		const { world, address } = create();
		world.tunnel = { kind: 'cloudflare', state: 'on', url: 'https://mine.example.com', reachable: true };
		await address.start();
		await timeout(0);
		await address.stop();
		assert.deepStrictEqual(world.calls, ['PUT /address https://mine.example.com', 'DELETE /address']);
	});

	test('comes back after a restart, and tells a relay that reconnected', async () => {
		const first = create();
		first.world.tunnel = { kind: 'cloudflare', state: 'on', url: 'https://one.example.com', reachable: true };
		await first.address.start();
		await timeout(0);
		const { world, address } = create();
		world.tunnel = { kind: 'cloudflare', state: 'on', url: 'https://one.example.com', reachable: true };
		await address.resume();
		await timeout(0);
		assert.strictEqual(address.status().state, 'on');
		world.setRelay({ ...world.relay, status: 'offline', error: 'The relay stopped answering.' });
		assert.deepStrictEqual([address.status().state, address.status().error, address.url()], ['error', 'The relay stopped answering.', undefined]);
		world.setRelay({ ...world.relay, status: 'online', error: undefined });
		await timeout(0);
		assert.strictEqual(address.status().state, 'on');
		assert.strictEqual(world.calls.length, 2);
	});

	test('explains an old relay and needs one at all', async () => {
		const { world, address } = create();
		world.failure = 'No route PUT /api/address.';
		world.tunnel = { kind: 'cloudflare', state: 'on', url: 'https://one.example.com', reachable: true };
		await address.start();
		await timeout(0);
		assert.match(address.status().error ?? '', /too old/);
		world.relay = { status: 'off' };
		await assert.rejects(address.start(), /Connect Volt to a relay first/);
	});
});
