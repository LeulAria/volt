/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { VoltTicketProvider } from '../../common/voltTickets.js';
import { ITrackerOAuthGrant, ITrackerSecret, ITrackerSecretStore, ITrackerVaultRecord, TrackerVault, trackerVaultHoldsSecrets } from '../../node/trackers/trackerVault.js';

class MemoryStore implements ITrackerSecretStore {
	text: string | undefined;
	writes = 0;
	failWrites = false;
	active = 0;
	overlapped = false;

	constructor(text?: string) {
		this.text = text;
	}

	async read(): Promise<string | undefined> {
		return this.text;
	}

	async write(text: string): Promise<void> {
		this.active++;
		this.overlapped ||= this.active > 1;
		await new Promise(resolve => setTimeout(resolve, 1));
		this.active--;
		if (this.failWrites) {
			throw new Error('disk is full');
		}
		this.text = text;
		this.writes++;
	}
}

class RecordingLog extends NullLogService {
	readonly lines: string[] = [];
	override warn(message: string): void {
		this.lines.push(message);
	}
}

function connection(provider: VoltTicketProvider, host: string, secret: ITrackerSecret): ITrackerVaultRecord {
	return { connection: { id: `${provider}:${host}`, provider, host, auth: secret.oauth ? 'oauth' : 'token', health: 'ok', connectedAt: 1 }, secret };
}

const grant = (accessToken: string): ITrackerOAuthGrant => ({ provider: 'jira', clientId: 'client', clientSecret: 'shh', accessToken, refreshToken: 'refresh', expiresAt: 5, tokenUrl: 'https://auth.atlassian.com/oauth/token' });

suite('Volt tracker vault', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('keeps a connection with its secret and reads it back from the store', async () => {
		const store = new MemoryStore();
		const vault = new TrackerVault(store, new NullLogService());
		assert.deepStrictEqual(await vault.records(), []);
		await vault.put(connection('linear', 'linear.app', { token: 'lin_api_1' }));
		await vault.put(connection('trello', 'trello.com', { token: 't', apiKey: 'k' }));

		const again = new TrackerVault(store, new NullLogService());
		assert.deepStrictEqual((await again.records()).map(item => item.connection.id), ['linear:linear.app', 'trello:trello.com']);
		assert.deepStrictEqual((await again.record('trello:trello.com'))?.secret, { token: 't', apiKey: 'k' });
		assert.strictEqual(await again.record('jira:nowhere'), undefined);
	});

	test('a second put of the same connection replaces it', async () => {
		const vault = new TrackerVault(new MemoryStore(), new NullLogService());
		await vault.put(connection('linear', 'linear.app', { token: 'old' }));
		await vault.put(connection('linear', 'linear.app', { token: 'new' }));
		const records = await vault.records();
		assert.strictEqual(records.length, 1);
		assert.strictEqual(records[0].secret.token, 'new');
	});

	test('writes one after the other', async () => {
		const store = new MemoryStore();
		const vault = new TrackerVault(store, new NullLogService());
		await Promise.all([
			vault.put(connection('linear', 'linear.app', { token: 'a' })),
			vault.put(connection('trello', 'trello.com', { token: 'b', apiKey: 'k' })),
			vault.put(connection('jira', 'acme.atlassian.net', { token: 'c', email: 'a@b.co' })),
		]);
		assert.strictEqual(store.overlapped, false);
		assert.strictEqual(store.writes, 3);
		assert.strictEqual((await vault.records()).length, 3);
	});

	test('a change that cannot be written is not kept', async () => {
		const store = new MemoryStore();
		const vault = new TrackerVault(store, new NullLogService());
		store.failWrites = true;
		await assert.rejects(vault.put(connection('linear', 'linear.app', { token: 'a' })));
		assert.deepStrictEqual(await vault.records(), []);
		store.failWrites = false;
		await vault.put(connection('trello', 'trello.com', { token: 'b', apiKey: 'k' }));
		assert.deepStrictEqual((await vault.records()).map(item => item.connection.id), ['trello:trello.com']);
	});

	test('one grant serves several connections and goes with the last of them', async () => {
		const vault = new TrackerVault(new MemoryStore(), new NullLogService());
		await vault.putGrant('g1', grant('access-1'));
		await vault.put(connection('jira', 'a.atlassian.net', { oauth: { grantId: 'g1' } }));
		await vault.put(connection('jira', 'b.atlassian.net', { oauth: { grantId: 'g1' } }));
		await vault.putGrant('g1', { ...grant('access-2'), refreshToken: 'rotated' });
		assert.strictEqual((await vault.grant('g1'))?.refreshToken, 'rotated');

		await vault.remove('jira:a.atlassian.net');
		assert.strictEqual((await vault.grant('g1'))?.accessToken, 'access-2');
		await vault.remove('jira:b.atlassian.net');
		assert.strictEqual(await vault.grant('g1'), undefined);
	});

	test('update changes what a connection says and never its id', async () => {
		const vault = new TrackerVault(new MemoryStore(), new NullLogService());
		await vault.put(connection('linear', 'linear.app', { token: 'a' }));
		assert.strictEqual(await vault.update('linear:linear.app', item => ({ ...item, id: 'other', health: 'expired', problem: 'Refused.' })), true);
		assert.strictEqual(await vault.update('jira:none', item => item), false);
		const stored = await vault.record('linear:linear.app');
		assert.strictEqual(stored?.connection.health, 'expired');
		assert.strictEqual(stored?.secret.token, 'a');
	});

	test('remembers a connection the user hid, until it is connected again', async () => {
		const store = new MemoryStore();
		const vault = new TrackerVault(store, new NullLogService());
		await vault.setHidden('github:github.com', true);
		assert.strictEqual(await new TrackerVault(store, new NullLogService()).isHidden('github:github.com'), true);
		await vault.put({ connection: { id: 'github:github.com', provider: 'github', host: 'github.com', auth: 'cli', health: 'ok', connectedAt: 1 }, secret: {} });
		assert.strictEqual(await vault.isHidden('github:github.com'), false);
	});

	test('starts empty on damaged content, and the warning does not carry it', async () => {
		for (const content of ['{"connections": [{"secret": {"token": "lin_api_LEAK"', '"lin_api_LEAK"', '{"connections": "lin_api_LEAK"}']) {
			const log = new RecordingLog();
			const store = new MemoryStore(content);
			const vault = new TrackerVault(store, log);
			assert.deepStrictEqual(await vault.records(), []);
			assert.strictEqual(log.lines.length, 1);
			assert.ok(!log.lines[0].includes('LEAK'));
			await vault.put(connection('linear', 'linear.app', { token: 'fresh' }));
			assert.strictEqual((await new TrackerVault(store, new NullLogService()).records()).length, 1);
		}
	});

	test('tells a document with secrets from one without', async () => {
		const store = new MemoryStore();
		const vault = new TrackerVault(store, new NullLogService());
		await vault.put({ connection: { id: 'github:ghe.acme.dev', provider: 'github', host: 'ghe.acme.dev', auth: 'cli', health: 'ok', connectedAt: 1 }, secret: {} });
		assert.strictEqual(trackerVaultHoldsSecrets(store.text!), false);
		await vault.put(connection('linear', 'linear.app', { token: 'a' }));
		assert.strictEqual(trackerVaultHoldsSecrets(store.text!), true);
		assert.strictEqual(trackerVaultHoldsSecrets('not json'), true);
	});
});
