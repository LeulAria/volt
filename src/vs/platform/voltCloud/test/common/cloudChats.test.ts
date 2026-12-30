/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { chatTarScript, checkChatTarEntries, CLOUD_CHAT_INDEX_MARKER, ICloudChatIndex, ICloudChatMeta, isCloudChatId, mergeFetchedChats, parseChatIndex, parseChatList, parseTarListing, planChatFetch } from '../../common/cloudChats.js';

const A = '0b6f2c1e-1111-4a2b-9c3d-aaaaaaaaaaaa';
const B = '0b6f2c1e-2222-4a2b-9c3d-bbbbbbbbbbbb';
const C = '0b6f2c1e-3333-4a2b-9c3d-cccccccccccc';
const ORIGIN = { id: 'w3f9a1c', label: 'AWS · t4g.large' };

function meta(id: string, extra: Partial<ICloudChatMeta> = {}): ICloudChatMeta {
	return { id, title: `Chat ${id.slice(9, 13)}`, updatedAt: 10, status: 'done', createdAt: 1, workspaceId: 'ws', workspaceLabel: 'work', workspaceFolder: '/home/volt/work', turnCount: 2, preview: 'hi', ...extra };
}

function index(...sessions: ICloudChatMeta[]): ICloudChatIndex {
	return { version: 1, sessions };
}

const file = (path: string) => ({ type: '-', path });

suite('Volt cloud chats', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('chat ids are file names and shell words, nothing more', () => {
		assert.deepStrictEqual(
			[A, 'abc_1.2-3', '..', '.hidden', 'a/b', 'a b', `a'b`, 'a:b', '', 'x'.repeat(129), '$(id)', 7].map(isCloudChatId),
			[true, true, false, false, false, false, false, false, false, false, false, false]);
	});

	test('the machine listing gives the logged chats and the index', () => {
		const out = `${A}.jsonl\n${A}.draft.json\n${B}.jsonl\nnot a chat.jsonl\n${CLOUD_CHAT_INDEX_MARKER}\n${JSON.stringify(index(meta(A), meta(B), { id: 1 } as unknown as ICloudChatMeta))}\n`;
		const listed = parseChatList(out);
		assert.deepStrictEqual(listed.logged, [A, B]);
		assert.deepStrictEqual(listed.index?.sessions.map(m => m.id), [A, B]);
		assert.deepStrictEqual(parseChatList(`${A}.jsonl\n${CLOUD_CHAT_INDEX_MARKER}\nnot json`), { logged: [A], index: undefined });
		assert.strictEqual(parseChatIndex('{"sessions":[]}'), undefined);
	});

	test('the plan takes every chat, or the ones asked for with the chats under them', () => {
		const remote = index(meta(A), meta(B, { parentId: A }), meta(C, { parentId: B }), meta('gone', { parentId: A }));
		assert.deepStrictEqual(planChatFetch([A, B, C], remote), { ids: [A, B, C], failed: [] });
		const plan = planChatFetch([A, B, C], remote, [A, 'missing', '../etc', A]);
		assert.deepStrictEqual([...plan.ids].sort(), [A, B, C]);
		assert.deepStrictEqual(plan.failed.map(f => f.id), ['missing', '../etc']);
		assert.deepStrictEqual(planChatFetch([A, B, C], remote, [C]).ids, [C]);
		assert.deepStrictEqual(planChatFetch([], undefined).ids, []);
	});

	test('the pack command quotes checked ids and reads only chat history', () => {
		const script = chatTarScript([A, B]);
		assert.ok(script.includes(`for id in '${A}' '${B}';`));
		assert.ok(script.startsWith('cd "$HOME"/.config/volt-server/User/agentSessions || exit 3;'));
		assert.ok(script.endsWith('tar -czf - --no-recursion -T -'));
		assert.throws(() => chatTarScript([A, `x'; rm -rf ~; '`]));
		assert.throws(() => chatTarScript(['$(id)']));
		assert.throws(() => chatTarScript([]));
	});

	test('tar listings pair names with kinds', () => {
		const names = `sessions/${A}.jsonl\nattachments/0123456789abcdef.png\nsessions/${B}.jsonl\nsessions/${C}.jsonl\n`;
		const verbose = [
			`-rw-r--r--  0 volt   volt     120 Dec 27 10:00 sessions/${A}.jsonl`,
			`-rw-r--r-- volt/volt        9 2026-12-27 10:00 attachments/0123456789abcdef.png`,
			`lrwxrwxrwx  0 volt   volt       0 Dec 27 10:00 sessions/${B}.jsonl -> /etc/passwd`,
			`hrw-r--r-- volt/volt        0 2026-12-27 10:00 sessions/${C}.jsonl link to sessions/${A}.jsonl`,
		].join('\n');
		assert.deepStrictEqual(parseTarListing(names, verbose).map(e => e.type), ['-', '-', 'l', 'l']);
		assert.throws(() => parseTarListing(names, verbose.split('\n').slice(1).join('\n')));
	});

	test('only plain chat files of the chats asked for are accepted', () => {
		const ok = checkChatTarEntries([file(`sessions/${A}.jsonl`), file(`sessions/${A}.draft.json`), file(`sessions/${B}.partial.json`), file('attachments/0123456789abcdef.png')], [A, B]);
		assert.deepStrictEqual([...ok.sessions], [[A, [`sessions/${A}.jsonl`, `sessions/${A}.draft.json`]], [B, [`sessions/${B}.partial.json`]]]);
		assert.deepStrictEqual(ok.attachments, ['attachments/0123456789abcdef.png']);

		const refused = [
			file('/etc/passwd'),
			file(`../sessions/${A}.jsonl`),
			file(`sessions/../../${A}.jsonl`),
			file(`sessions/./${A}.jsonl`),
			file(`sessions//${A}.jsonl`),
			file(`sessions\\${A}.jsonl`),
			file(`C:/sessions/${A}.jsonl`),
			file(`sessions/${C}.jsonl`), // not asked for
			file('index.json'),
			file('sessions/'),
			file(`sessions/${A}.jsonl.sh`),
			file(`sessions/${A}/x.jsonl`),
			file('sessions/..jsonl'),
			file('attachments/secret.token.json'),
			file('attachments/../index.json'),
			file('credentials.json'),
			file(`canvases/${A}.json`),
			{ type: 'l', path: `sessions/${A}.jsonl` },
			{ type: 'd', path: 'sessions' },
			{ type: 'h', path: `sessions/${A}.jsonl` },
		];
		for (const entry of refused) {
			assert.throws(() => checkChatTarEntries([entry], [A, B]), /was refused/, entry.path);
		}
		assert.throws(() => checkChatTarEntries([file(`sessions/${A}.jsonl`), file(`sessions/${A}.jsonl`)], [A]), /twice/);
	});

	test('fetched chats are merged into the local index and marked with their machine', () => {
		const mine = meta('local-1', { title: 'Mine', updatedAt: 99 });
		const local = index(mine);
		const remote = index(meta(A, { status: 'running', pinned: true }), meta(B), meta(C));
		const result = mergeFetchedChats(local, remote, [A, B], ORIGIN);
		assert.deepStrictEqual(result.merged, [A, B]);
		assert.deepStrictEqual(result.clashes, []);
		assert.deepStrictEqual(result.index?.sessions.map(m => m.id), ['local-1', A, B]);
		assert.strictEqual(result.index?.sessions[0], mine);
		const a = result.index?.sessions[1];
		assert.deepStrictEqual({ status: a?.status, machine: a?.machine, pinned: a?.pinned, folder: a?.workspaceFolder }, { status: 'interrupted', machine: ORIGIN, pinned: undefined, folder: '/home/volt/work' });
		assert.deepStrictEqual(local.sessions, [mine], 'the input is not changed');
	});

	test('a local chat with the same id is kept unless this machine brought it', () => {
		const own = meta(A, { title: 'Local chat' });
		const before = meta(B, { title: 'Old copy', machine: ORIGIN, archived: true });
		const other = meta(C, { title: 'From another machine', machine: { id: 'wother', label: 'AWS' } });
		const remote = index(meta(A, { title: 'Theirs' }), meta(B, { title: 'New copy', updatedAt: 50 }), meta(C, { title: 'Theirs too' }));
		const result = mergeFetchedChats(index(own, before, other), remote, [A, B, C], ORIGIN);
		assert.deepStrictEqual(result.clashes, [A, C]);
		assert.deepStrictEqual(result.merged, [B]);
		assert.deepStrictEqual(result.index?.sessions.map(m => [m.title, m.archived]), [['Local chat', undefined], ['New copy', true], ['From another machine', undefined]]);
	});

	test('nothing to merge writes nothing', () => {
		// Not in the machine's index yet: the history rebuilds the entry from the log.
		assert.deepStrictEqual(mergeFetchedChats(index(), index(), [A], ORIGIN), { index: undefined, merged: [], clashes: [] });
		const first = mergeFetchedChats(undefined, index(meta(A)), [A], ORIGIN);
		assert.deepStrictEqual([first.index?.version, first.index?.sessions.length], [1, 1]);
	});
});
