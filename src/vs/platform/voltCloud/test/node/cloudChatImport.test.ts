/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from '../../../../base/common/path.js';
import { isWindows } from '../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { chatTarScript, ICloudChatIndex, parseChatIndex } from '../../common/cloudChats.js';
import { importChatArchive } from '../../node/cloudChatImport.js';

const A = '0b6f2c1e-1111-4a2b-9c3d-aaaaaaaaaaaa';
const B = '0b6f2c1e-2222-4a2b-9c3d-bbbbbbbbbbbb';
const PNG = '0123456789abcdef0123456789abcdef.png';
const MACHINE = { id: 'w3f9a1c', label: 'AWS · t4g.large' };

function run(file: string, args: string[], env?: NodeJS.ProcessEnv): Promise<void> {
	return new Promise((resolve, reject) => execFile(file, args, { env: env ?? process.env }, (error, _out, stderr) => error ? reject(new Error(stderr || error.message)) : resolve()));
}

function entry(id: string, title: string) {
	return { id, title, createdAt: 1, updatedAt: 5, workspaceId: 'ws', workspaceLabel: 'work', workspaceFolder: '/home/volt/work', turnCount: 1, preview: 'hi', status: 'done' };
}

(isWindows ? suite.skip : suite)('Volt cloud chat import', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	let dir: string;
	let home: string;
	let historyRoot: string;
	let remoteRoot: string;
	let remoteIndex: ICloudChatIndex | undefined;

	setup(async () => {
		dir = await fs.mkdtemp(join(tmpdir(), 'volt-chat-import-'));
		home = join(dir, 'machine-home');
		remoteRoot = join(home, '.config/volt-server/User/agentSessions');
		historyRoot = join(dir, 'local/agentSessions');
		await fs.mkdir(join(remoteRoot, 'sessions'), { recursive: true });
		await fs.mkdir(join(remoteRoot, 'attachments'), { recursive: true });
		await fs.mkdir(join(historyRoot, 'sessions'), { recursive: true });
		await fs.writeFile(join(remoteRoot, 'sessions', `${A}.jsonl`), `{"type":"header","id":"${A}"}\n{"type":"user","image":"volt-attachment:${PNG}"}\n`);
		await fs.writeFile(join(remoteRoot, 'sessions', `${A}.draft.json`), '{"text":"next"}');
		await fs.writeFile(join(remoteRoot, 'sessions', `${B}.jsonl`), `{"type":"header","id":"${B}"}\n`);
		await fs.writeFile(join(remoteRoot, 'attachments', PNG), 'png-bytes');
		await fs.writeFile(join(remoteRoot, 'attachments', 'ffffffffffffffff.png'), 'not referenced');
		// Things beside the history that must never travel.
		await fs.writeFile(join(home, '.config/volt-server/User/secrets.json'), 'secret');
		const text = JSON.stringify({ version: 1, sessions: [entry(A, 'Build the todo app'), entry(B, 'Fix tests')] });
		await fs.writeFile(join(remoteRoot, 'index.json'), text);
		remoteIndex = parseChatIndex(text);
	});

	teardown(async () => {
		await fs.rm(dir, { recursive: true, force: true });
	});

	/** Runs the real pack command against the fake machine home. */
	async function pack(ids: string[]): Promise<string> {
		const archive = join(dir, 'chats.tgz');
		await run('/bin/sh', ['-c', `${chatTarScript(ids)} > '${archive}'`], { ...process.env, HOME: home });
		return archive;
	}

	test('copies the chats, their attachments and their index entries', async () => {
		await fs.writeFile(join(historyRoot, 'index.json'), JSON.stringify({ version: 1, sessions: [entry('local-1', 'Mine')] }));
		const result = await importChatArchive({ archive: await pack([A, B]), historyRoot, ids: [A, B], remoteIndex, machine: MACHINE });
		assert.deepStrictEqual(result, { chatIds: [A, B], failed: [] });
		assert.deepStrictEqual((await fs.readdir(join(historyRoot, 'sessions'))).sort(), [`${A}.draft.json`, `${A}.jsonl`, `${B}.jsonl`]);
		assert.deepStrictEqual(await fs.readdir(join(historyRoot, 'attachments')), [PNG]);
		assert.strictEqual(await fs.readFile(join(historyRoot, 'attachments', PNG), 'utf8'), 'png-bytes');
		assert.deepStrictEqual((await fs.readdir(historyRoot)).sort(), ['attachments', 'index.json', 'sessions']);
		const index = parseChatIndex(await fs.readFile(join(historyRoot, 'index.json'), 'utf8'));
		assert.deepStrictEqual(index?.sessions.map(m => [m.id, m.title, m.machine]), [['local-1', 'Mine', undefined], [A, 'Build the todo app', MACHINE], [B, 'Fix tests', MACHINE]]);
	});

	test('a local chat with the same id is left alone and reported; the machine\'s own copy is refreshed', async () => {
		await fs.writeFile(join(historyRoot, 'sessions', `${A}.jsonl`), 'local chat');
		await fs.writeFile(join(historyRoot, 'sessions', `${B}.jsonl`), 'old copy');
		await fs.writeFile(join(historyRoot, 'sessions', `${B}.draft.json`), 'old draft');
		await fs.writeFile(join(historyRoot, 'index.json'), JSON.stringify({ version: 1, sessions: [entry(A, 'Local'), { ...entry(B, 'Old'), machine: MACHINE }] }));
		const result = await importChatArchive({ archive: await pack([A, B]), historyRoot, ids: [A, B], remoteIndex, machine: MACHINE });
		assert.deepStrictEqual(result.chatIds, [B]);
		assert.deepStrictEqual(result.failed.map(f => f.id), [A]);
		assert.strictEqual(await fs.readFile(join(historyRoot, 'sessions', `${A}.jsonl`), 'utf8'), 'local chat');
		assert.ok((await fs.readFile(join(historyRoot, 'sessions', `${B}.jsonl`), 'utf8')).includes('header'));
		assert.deepStrictEqual((await fs.readdir(join(historyRoot, 'sessions'))).sort(), [`${A}.jsonl`, `${B}.jsonl`]);
		const index = parseChatIndex(await fs.readFile(join(historyRoot, 'index.json'), 'utf8'));
		assert.deepStrictEqual(index?.sessions.map(m => m.title), ['Local', 'Fix tests']);
	});

	test('a log here that no index knows is not written over', async () => {
		await fs.writeFile(join(historyRoot, 'sessions', `${A}.jsonl`), 'unindexed local chat');
		const result = await importChatArchive({ archive: await pack([A]), historyRoot, ids: [A], remoteIndex, machine: MACHINE });
		assert.deepStrictEqual([result.chatIds, result.failed.map(f => f.id)], [[], [A]]);
		assert.strictEqual(await fs.readFile(join(historyRoot, 'sessions', `${A}.jsonl`), 'utf8'), 'unindexed local chat');
	});

	test('an unreadable local index is left as it is', async () => {
		await fs.writeFile(join(historyRoot, 'index.json'), 'not json');
		const result = await importChatArchive({ archive: await pack([B]), historyRoot, ids: [B], remoteIndex, machine: MACHINE });
		assert.deepStrictEqual(result.chatIds, [B]);
		assert.strictEqual(await fs.readFile(join(historyRoot, 'index.json'), 'utf8'), 'not json');
	});

	test('an archive with anything else is refused before it is unpacked', async () => {
		const evil = join(dir, 'evil');
		await fs.mkdir(join(evil, 'sessions'), { recursive: true });
		await fs.writeFile(join(evil, 'sessions', `${A}.jsonl`), 'x');
		await fs.symlink(join(dir, 'outside'), join(evil, 'sessions', `${B}.jsonl`));
		const linked = join(dir, 'linked.tgz');
		await run('tar', ['-czf', linked, '-C', evil, `sessions/${A}.jsonl`, `sessions/${B}.jsonl`]);
		await assert.rejects(importChatArchive({ archive: linked, historyRoot, ids: [A, B], remoteIndex, machine: MACHINE }), /not a plain file/);

		await fs.writeFile(join(evil, 'credentials.json'), 'x');
		const extra = join(dir, 'extra.tgz');
		await run('tar', ['-czf', extra, '-C', evil, `sessions/${A}.jsonl`, 'credentials.json']);
		await assert.rejects(importChatArchive({ archive: extra, historyRoot, ids: [A], remoteIndex, machine: MACHINE }), /not chat history/);

		const unasked = join(dir, 'unasked.tgz');
		await run('tar', ['-czf', unasked, '-C', evil, `sessions/${A}.jsonl`]);
		await assert.rejects(importChatArchive({ archive: unasked, historyRoot, ids: [B], remoteIndex, machine: MACHINE }), /not asked for/);
		assert.deepStrictEqual(await fs.readdir(join(historyRoot, 'sessions')), []);
		assert.strictEqual(await fs.stat(join(dir, 'outside')).catch(() => undefined), undefined);
	});
});
