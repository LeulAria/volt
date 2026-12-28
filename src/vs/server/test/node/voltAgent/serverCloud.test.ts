/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter } from '../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../../platform/log/common/log.js';
import { AgentServerMethod, AgentServerProtocol, IAgentServerCallContext } from '../../../../platform/voltAgentServer/common/protocolServer.js';
import { ICloudMachine, ICloudSetupStatus, IVoltCloudService, VOLT_CLOUD_REMOTE_METHODS } from '../../../../platform/voltCloud/common/voltCloud.js';
import { VoltCloudService } from '../../../../platform/voltCloud/node/voltCloudService.js';
import { ServerCloud, ServerCloudCipher } from '../../../node/voltAgent/serverCloud.js';

suite('Volt agent server: cloud machines', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const owner = { client: { role: 'owner' } } as IAgentServerCallContext;
	const device = { client: { role: 'device' } } as IAgentServerCallContext;

	function start() {
		const store = disposables.add(new DisposableStore());
		const methods = new Map<string, Record<string, AgentServerMethod>>();
		const published: unknown[] = [];
		const protocol = {
			registerMethods: (service: string, table: Record<string, AgentServerMethod>) => {
				methods.set(service, table);
				return toDisposable(() => methods.delete(service));
			},
			publish: (_topic: string, data: unknown) => published.push(data),
		} as unknown as AgentServerProtocol;
		const onDidChangeMachine = store.add(new Emitter<ICloudMachine>());
		const onDidChangeSetup = store.add(new Emitter<ICloudSetupStatus>());
		const calls: string[] = [];
		const service = new Proxy({ onDidChangeMachine: onDidChangeMachine.event, onDidChangeSetup: onDidChangeSetup.event } as Record<string, unknown>, {
			get: (target, name: string) => target[name] ?? ((...args: unknown[]) => {
				calls.push(`${name}(${args.map(arg => JSON.stringify(arg)).join(',')})`);
				return Promise.resolve(name === 'listMachines' ? [{ id: 'w0a1b2c' }] : { ok: name });
			}),
		}) as unknown as IVoltCloudService & Pick<VoltCloudService, 'tunnelTarget'>;
		store.add(new ServerCloud(protocol, { dir: '/nowhere', chatHistoryRoot: '/nowhere', secrets: { get: async () => undefined, set: async () => undefined }, appRoot: '', isOwner: () => false, service }, new NullLogService()));
		const call = (ctx: IAgentServerCallContext, ...params: unknown[]) => Promise.resolve().then(() => methods.get('cloud')!.call(ctx, ...params));
		return { call, calls, published, onDidChangeMachine, onDidChangeSetup };
	}

	test('only the owner calls the service, and only the methods a page may', async () => {
		const { call, calls } = start();
		await assert.rejects(call(device, 'listMachines', []), /Only Volt on this computer/);
		await assert.rejects(call(device, 'launch', [{ instanceType: 't4g.medium' }]), /Only Volt on this computer/);
		assert.deepStrictEqual(calls, []);

		assert.deepStrictEqual(await call(owner, 'listMachines', []), [{ id: 'w0a1b2c' }]);
		await call(owner, 'terminate', ['w0a1b2c']);
		assert.deepStrictEqual(calls, ['listMachines()', 'terminate("w0a1b2c")']);

		// What would hand a machine's tokens or this server's internals to a page is not offered.
		for (const method of ['connection', 'tunnelTicket', 'forwardPort', 'tunnelTarget', 'dispose', 'constructor', '__proto__', 42]) {
			await assert.rejects(call(owner, method, ['w0a1b2c']), /Not a cloud method/);
		}
		assert.strictEqual(calls.length, 2);
		assert.ok(!VOLT_CLOUD_REMOTE_METHODS.some(method => method === 'connection' || method === 'tunnelTicket'));
	});

	test('the service starts with the first call and its changes go to the pages', async () => {
		const { call, published, onDidChangeMachine, onDidChangeSetup } = start();
		onDidChangeMachine.fire({ id: 'early' } as ICloudMachine);
		assert.deepStrictEqual(published, []);
		await call(owner, 'getSetup', [true]);
		onDidChangeMachine.fire({ id: 'w0a1b2c', state: 'ready' } as ICloudMachine);
		onDidChangeSetup.fire({ ready: true } as unknown as ICloudSetupStatus);
		assert.deepStrictEqual(published, [{ kind: 'cloud.machine', machine: { id: 'w0a1b2c', state: 'ready' } }, { kind: 'cloud.setup', setup: { ready: true } }]);
	});

	test('the cipher: one key kept in the secret storage, ciphertext that cannot be altered', async () => {
		const stored = new Map<string, string>();
		const secrets = { get: async (key: string) => stored.get(key), set: async (key: string, value: string) => { stored.set(key, value); } };
		const cipher = new ServerCloudCipher(secrets);
		const sealed = await cipher.encrypt('AKIA-secret');
		assert.ok(!sealed.includes('AKIA'));
		assert.notStrictEqual(sealed, await cipher.encrypt('AKIA-secret'), 'a fresh nonce each time');
		assert.strictEqual(await cipher.decrypt(sealed), 'AKIA-secret');
		assert.deepStrictEqual([...stored.keys()], ['volt.cloud.key']);
		// A second server start reads the same key.
		assert.strictEqual(await new ServerCloudCipher(secrets).decrypt(sealed), 'AKIA-secret');
		const parts = sealed.split('.');
		parts[3] = Buffer.from('other').toString('base64url');
		await assert.rejects(cipher.decrypt(parts.join('.')));
		await assert.rejects(cipher.decrypt('plain'));
		await assert.rejects(new ServerCloudCipher({ get: async () => undefined, set: async () => undefined }).decrypt(sealed), 'another key does not open it');
	});
});
