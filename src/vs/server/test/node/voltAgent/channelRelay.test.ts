/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { createHash, createHmac } from 'crypto';
import { Emitter, Event } from '../../../../base/common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { googleChatChannelProvider } from '../../../../platform/voltChannels/common/channels/googlechat.js';
import { lineChannelProvider } from '../../../../platform/voltChannels/common/channels/line.js';
import { whatsAppChannelProvider } from '../../../../platform/voltChannels/common/channels/whatsapp.js';
import { IVoltChannelProvider, IVoltChannelRequest } from '../../../../platform/voltChannels/common/voltChannels.js';
import { ChannelWorld, settle, until } from '../../../../platform/voltChannels/test/common/channelTestKit.js';
import { IVoltDeliveryOutcome, IVoltHeldDelivery, IVoltRelayState } from '../../../../platform/voltRelay/common/voltRelay.js';
import { ChannelRelay } from '../../../node/voltAgent/channelRelay.js';

suite('Volt agent server: chat apps through the relay', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	class FakeRelay {
		state: IVoltRelayState = { status: 'online', relayId: 'r1' };
		/** An older relay does not know about chat apps. */
		old = false;
		readonly changed = disposables.add(new Emitter<IVoltRelayState>());
		readonly onDidChangeState = this.changed.event;
		readonly calls: { method: string; path: string; body: Record<string, unknown> | undefined }[] = [];
		readonly acks: [string, IVoltDeliveryOutcome][] = [];
		getState = async () => this.state;
		request = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
			this.calls.push({ method, path, body: body as Record<string, unknown> | undefined });
			const sent = body as { rotate?: boolean; channel?: unknown } | undefined;
			return { ...(sent?.rotate ? { url: `https://relay.example.com/h/token${this.calls.length}` } : {}), ...(sent?.channel && !this.old ? { channel: {} } : {}) } as T;
		};
		ackDelivery = async (id: string, _source: 'relay' | 'local', outcome: IVoltDeliveryOutcome) => { this.acks.push([id, outcome]); };
		set(state: IVoltRelayState): void {
			this.state = state;
			this.changed.fire(state);
		}
		get hookId(): string {
			return this.calls.filter(call => call.method === 'PUT').at(-1)!.path.slice('/hooks/'.length);
		}
	}

	/** Records what it is handed, and answers with `status`. */
	function recorder(provider: IVoltChannelProvider) {
		const requests: IVoltChannelRequest[] = [];
		const answer = { status: 200 };
		const recording: IVoltChannelProvider = {
			descriptor: provider.descriptor,
			create: () => ({
				kind: provider.descriptor.kind, state: { kind: 'connected', account: 'Volt' }, onDidChangeState: Event.None, onDidReceive: Event.None, onDidAct: Event.None,
				start: () => undefined, dispose: () => undefined, send: async () => ({ messageId: '1' }), edit: async () => undefined,
				receive: async request => { requests.push(request); return { status: answer.status }; },
			}),
		};
		return { requests, answer, provider: recording };
	}

	function setup(...providers: IVoltChannelProvider[]) {
		const relay = new FakeRelay();
		const fetched: { url: string; body?: string }[] = [];
		const world: ChannelWorld = disposables.add(new ChannelWorld({
			providers,
			createIO: (memory, _redact, vault) => ({
				fetch: async (url, init) => {
					fetched.push({ url, body: init?.body });
					const text = JSON.stringify(url.endsWith('/bot/info') ? { userId: 'Ubot', displayName: 'Volt' } : url.includes('/profile/') ? { displayName: 'Ann' } : { sentMessages: [{ id: String(fetched.length) }] });
					return { status: 200, headers: { get: () => null }, text: async () => text };
				},
				socket: () => { throw new Error('not used'); },
				connect: () => Promise.reject(new Error('not used')),
				now: world.clock.now, delay: world.clock.delay, log: text => world.logs.push(text), memory, vault,
			}),
		}));
		const open = () => disposables.add(new ChannelRelay(world.host, relay, {
			get: async key => world.secrets.get(key),
			set: async (key, value) => { world.secrets.set(key, value); },
			delete: async key => { world.secrets.delete(key); },
		}, text => world.logs.push(text)));
		const channelRelay = open();
		const synced = async () => { await settle(); await channelRelay.whenSynced(); await settle(); await channelRelay.whenSynced(); };
		const webhook = async () => (await world.host.getState()).connections[0]?.webhook;
		return { relay, world, channelRelay, open, synced, webhook, fetched };
	}

	const delivery = (hookId: string, body: string, headers: Record<string, string>, more: Partial<IVoltHeldDelivery> = {}): IVoltHeldDelivery => ({ id: 'dlv_1', source: 'relay', hookId, receivedAt: 1, attempts: 1, body, headers, query: {}, ...more });

	test('a signed LINE message starts a chat; a forged one does nothing', async () => {
		const { relay, world, channelRelay, synced } = setup(lineChannelProvider);
		await world.host.connect('line', { token: 'line-token', channelSecret: 'line-secret' }, { defaultProject: 'p-volt' });
		await world.whenConnected('line');
		await synced();
		await world.store.setPerson({ kind: 'line', id: 'Uann', name: 'Ann', role: 'member', state: 'approved', at: 0 });

		// Not ASCII: the signature covers the bytes.
		const body = JSON.stringify({ events: [{ type: 'message', mode: 'active', webhookEventId: 'e1', source: { type: 'user', userId: 'Uann' }, message: { id: 'm1', type: 'text', text: 'Fix the café page \u{1f600}' } }] });
		const signature = createHmac('sha256', 'line-secret').update(body).digest('base64');
		assert.strictEqual(channelRelay.take(delivery(relay.hookId, body, { 'X-Line-Signature': createHmac('sha256', 'guess').update(body).digest('base64') }, { id: 'forged' })), true);
		await until('refused', () => relay.acks.length === 1);
		await world.idle();
		assert.deepStrictEqual([relay.acks[0][0], relay.acks[0][1].status, world.chats.started.length], ['forged', 'failed', 0]);

		channelRelay.take(delivery(relay.hookId, body, { 'X-Line-Signature': signature }));
		await until('a chat', () => world.chats.started.length === 1);
		assert.strictEqual(world.chats.started[0].title, 'Fix the café page \u{1f600}');
		assert.deepStrictEqual(relay.acks[1], ['dlv_1', { status: 'ran' }]);
		// The relay offers it again when an answer got lost: still one chat.
		channelRelay.take(delivery(relay.hookId, body, { 'X-Line-Signature': signature }));
		await until('answered', () => relay.acks.length === 3);
		await world.idle();
		assert.strictEqual(world.chats.started.length, 1);
		// Its loop ends a moment after it.
		world.stop();
		await settle();
	});

	test('the relay learns which headers to pass on, never an app secret', async () => {
		const google = recorder(googleChatChannelProvider);
		const { relay, world, channelRelay, synced } = setup(google.provider, recorder(whatsAppChannelProvider).provider);
		const values = (provider: IVoltChannelProvider) => Object.fromEntries(provider.descriptor.fields.map(field => [field.id, `value-of-${field.id}`]));
		await world.host.connect('googlechat', values(googleChatChannelProvider));
		await synced();
		assert.deepStrictEqual(relay.calls[0].body?.channel, { forwardHeaders: ['authorization'] });
		channelRelay.take(delivery(relay.hookId, '{"type":"MESSAGE"}', { Authorization: 'Bearer jwt' }));
		await until('handed over', () => google.requests.length === 1);
		const [{ method, headers, rawBody }] = google.requests;
		assert.deepStrictEqual([method, headers, new TextDecoder().decode(rawBody)], ['POST', { authorization: 'Bearer jwt' }, '{"type":"MESSAGE"}']);

		await world.host.connect('whatsapp', values(whatsAppChannelProvider));
		await synced();
		const verify = whatsAppChannelProvider.descriptor.webhook!.verifyField!;
		assert.deepStrictEqual(relay.calls.at(-1)!.body?.channel, { forwardHeaders: ['x-hub-signature-256'], verifyTokenHash: createHash('sha256').update(`value-of-${verify}`).digest('hex') });
		assert.ok(!JSON.stringify(relay.calls).includes('value-of-'));
	});

	test('an app keeps its address until it is disconnected', async () => {
		const { relay, world, channelRelay, open, synced, webhook } = setup(recorder(lineChannelProvider).provider);
		await world.host.connect('line', { token: 'token-1', channelSecret: 'secret-1' });
		await synced();
		const first = await webhook();
		assert.match(first!.url!, /^https:\/\/relay\.example\.com\/h\//);
		const { hookId } = relay;

		await world.host.connect('line', { token: 'token-2', channelSecret: 'secret-2' });
		await synced();
		// Volt restarts.
		channelRelay.dispose();
		const again = open();
		await again.whenSynced();
		assert.deepStrictEqual([await webhook(), relay.hookId], [first, hookId]);

		// Disconnected while the relay is away: removed once it is back.
		relay.set({ status: 'offline', relayId: 'r1' });
		await settle();
		await again.whenSynced();
		assert.match((await webhook())!.problem!, /not reachable/);
		await world.host.disconnect('line');
		await settle();
		await again.whenSynced();
		assert.ok(!relay.calls.some(call => call.method === 'DELETE'));
		relay.set({ status: 'online', relayId: 'r1' });
		await settle();
		await again.whenSynced();
		assert.strictEqual(relay.calls.at(-1)!.method, 'DELETE');
		assert.deepStrictEqual([...world.secrets.keys()], []);
		again.take(delivery(hookId, '{}', {}));
		await until('answered', () => relay.acks.length === 1);
		assert.match(relay.acks[0][1].error!, /not connected/);
	});

	test('says when there is no relay, or one that is too old', async () => {
		const { relay, world, synced, webhook } = setup(recorder(lineChannelProvider).provider);
		relay.state = { status: 'off' };
		await world.host.connect('line', { token: 'token-1', channelSecret: 'secret-1' });
		await synced();
		assert.match((await webhook())!.problem!, /Connect Volt to a relay/);
		relay.old = true;
		relay.set({ status: 'online', relayId: 'r1' });
		await synced();
		assert.match((await webhook())!.problem!, /too old/);
		assert.strictEqual((await webhook())!.url, undefined);
	});

	test('an app that is not ready gets the delivery again, up to a point; other hooks are left alone', async () => {
		const line = recorder(lineChannelProvider);
		const { relay, world, channelRelay, synced } = setup(line.provider);
		await world.host.connect('line', { token: 'token-1', channelSecret: 'secret-1' });
		await synced();
		line.answer.status = 503;
		channelRelay.take(delivery(relay.hookId, '{}', {}));
		await until('tried', () => line.requests.length === 1);
		await settle();
		assert.strictEqual(relay.acks.length, 0);
		channelRelay.take(delivery(relay.hookId, '{}', {}, { attempts: 5 }));
		await until('given up', () => relay.acks.length === 1);
		assert.strictEqual(relay.acks[0][1].status, 'failed');
		assert.strictEqual(channelRelay.take(delivery('hk-automation', '{}', {})), false);
		assert.strictEqual(channelRelay.take(delivery(relay.hookId, '{}', {}, { source: 'local' })), false);
	});
});
