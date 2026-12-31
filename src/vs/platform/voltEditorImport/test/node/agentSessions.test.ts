/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { createHash } from 'crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { dirname, join } from '../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { claudeTranscript, codexTranscript, mainCheckout, titleFromPrompt, toolPart, typedPrompt } from '../../common/agentSessions.js';
import { cursorBubbles, cursorFolderName, cursorTime, geminiSession, piTranscript, t3Thread, threadState } from '../../common/agentSessionFormats.js';
import { AgentSessionReader } from '../../node/agentSessionReader.js';

const jsonl = (...entries: object[]) => entries.map(entry => JSON.stringify(entry)).join('\n') + '\n';
const AT = '2026-10-01T10:00:00.000Z';

function claudeUser(uuid: string, parentUuid: string | null, content: unknown, extra: object = {}): object {
	return { type: 'user', uuid, parentUuid, isSidechain: false, message: { role: 'user', content }, timestamp: AT, ...extra };
}

function claudeReply(uuid: string, parentUuid: string, ...content: object[]): object {
	return { type: 'assistant', uuid, parentUuid, isSidechain: false, message: { role: 'assistant', model: 'claude-opus-5-5', content }, timestamp: '2026-10-01T10:01:00.000Z' };
}

suite('Agent session parsing', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('prompts lose what the app wrapped around them', () => {
		assert.strictEqual(typedPrompt('<system-reminder>\nnoise\n</system-reminder>\nfix the bug'), 'fix the bug');
		assert.strictEqual(typedPrompt('<user_query>\nadd a test\n</user_query>'), 'add a test');
		assert.strictEqual(typedPrompt('# Context from my IDE setup:\n\n## Open tabs:\n- a.ts\n\n## My request for Codex:\nrename it'), 'rename it');
		assert.strictEqual(typedPrompt('<task-notification>\ndone\n</task-notification>'), '');
		assert.strictEqual(typedPrompt('<div> is not closed, why?'), '<div> is not closed, why?');
		assert.strictEqual(titleFromPrompt('[Image: a.png] make it blue'), 'make it blue');
		assert.strictEqual(titleFromPrompt('\n## Fix the login\nmore'), 'Fix the login');
	});

	test('Claude: replies, tools, and an edited prompt replacing the turns after it', () => {
		const transcript = claudeTranscript(jsonl(
			claudeUser('u1', null, 'first'),
			claudeReply('a1', 'u1', { type: 'thinking', thinking: 'hm' }, { type: 'text', text: 'On it.' }, { type: 'tool_use', name: 'Read', input: { file_path: '/w/a.ts' } }),
			claudeUser('r1', 'a1', [{ type: 'tool_result', content: 'x' }], { toolUseResult: {} }),
			claudeReply('a2', 'r1', { type: 'text', text: 'Done.' }),
			claudeUser('u2', 'a2', 'dropped'),
			claudeReply('a3', 'u2', { type: 'text', text: 'dropped reply' }),
			claudeUser('u3', 'a2', [{ type: 'text', text: 'second' }, { type: 'image', source: {} }]),
			claudeUser('n1', 'u3', 'finished', { origin: { kind: 'task-notification' } }),
		));
		assert.deepStrictEqual(transcript.turns.map(turn => turn.prompt), ['first', 'second\n[Image]']);
		assert.deepStrictEqual(transcript.turns[0].reply, [
			{ kind: 'text', text: 'On it.' },
			{ kind: 'tool', tool: 'read', name: 'Read', detail: '/w/a.ts', path: '/w/a.ts' },
			{ kind: 'text', text: 'Done.' },
		]);
		assert.strictEqual(transcript.turns[0].endedAt - transcript.turns[0].at, 60_000);
		assert.strictEqual(transcript.model, 'claude-opus-5-5');
	});

	test('Codex: injected context is no prompt, rolled back turns are gone', () => {
		const message = (role: string, text: string) => ({ type: 'response_item', timestamp: AT, payload: { type: 'message', role, content: [{ type: role === 'assistant' ? 'output_text' : 'input_text', text }] } });
		const transcript = codexTranscript(jsonl(
			{ type: 'turn_context', payload: { model: 'gpt-6' } },
			message('developer', 'rules'),
			message('user', '<environment_context>\n<cwd>/w</cwd>\n</environment_context>'),
			message('user', 'one'),
			{ type: 'response_item', payload: { type: 'function_call', name: 'exec_command', arguments: '{"cmd":"npm test"}' } },
			message('assistant', 'ok'),
			message('user', 'two'),
			{ type: 'event_msg', payload: { type: 'thread_rolled_back', num_turns: 1 } },
			message('user', 'three'),
		));
		assert.deepStrictEqual(transcript.turns.map(turn => turn.prompt), ['one', 'three']);
		assert.deepStrictEqual(transcript.turns[0].reply, [{ kind: 'tool', tool: 'run', name: 'exec_command', detail: 'npm test' }, { kind: 'text', text: 'ok' }]);
		assert.deepStrictEqual(toolPart('apply_patch', '*** Begin Patch\n*** Update File: src/a.ts\n@@'), { kind: 'tool', tool: 'edit', name: 'apply_patch', detail: 'src/a.ts', path: 'src/a.ts' });
	});

	test('Cursor: prompt times with their zone, folder names, and chats in the editor database', () => {
		assert.strictEqual(cursorTime('<timestamp>Tuesday, Sep 22, 2026, 9:15 PM (UTC+9)</timestamp>'), Date.parse('2026-09-22T12:15:00Z'));
		assert.strictEqual(cursorTime('<timestamp>Tuesday, Sep 22, 2026, 9:15 AM (UTC-3:30)</timestamp>'), Date.parse('2026-09-22T12:45:00Z'));
		assert.strictEqual(cursorTime('no stamp'), undefined);
		assert.strictEqual(cursorFolderName('/Users/me/Dektop 2/my.app_x'), 'Users-me-Dektop-2-my-app-x');
		const transcript = cursorBubbles('{"modelConfig":{"modelName":"gpt-6"}}', ['{"type":1,"text":"fix"}', undefined, '{"type":2,"text":"","toolFormerData":{"name":"read_file_v2","rawArgs":"{\\"path\\":\\"/w/a.ts\\"}"}}', '{"type":2,"text":"Fixed."}'], 1000, 3000);
		assert.deepStrictEqual(transcript, { model: 'gpt-6', turns: [{ prompt: 'fix', at: 3000, endedAt: 3000, reply: [{ kind: 'tool', tool: 'read', name: 'read_file_v2', detail: '/w/a.ts', path: '/w/a.ts' }, { kind: 'text', text: 'Fixed.' }] }] });
	});

	test('Gemini CLI: one document or appended records, with rewinds', () => {
		const message = (id: string, type: string, content: unknown, more: object = {}) => ({ id, type, timestamp: AT, content, ...more });
		const head = { sessionId: 's', projectHash: 'h', startTime: AT, lastUpdated: AT };
		const whole = geminiSession(JSON.stringify({ ...head, messages: [message('1', 'user', [{ text: 'one' }]), message('2', 'gemini', 'ok', { model: 'gemini-3', toolCalls: [{ name: 'run_shell_command', args: { command: 'ls' } }] }), message('3', 'info', 'x')] }, undefined, 2));
		assert.deepStrictEqual(whole?.transcript.turns.map(turn => [turn.prompt, turn.reply]), [['one', [{ kind: 'text', text: 'ok' }, { kind: 'tool', tool: 'run', name: 'run_shell_command', detail: 'ls' }]]]);
		const appended = geminiSession(jsonl(head, message('1', 'user', 'one'), message('2', 'gemini', 'o'), message('2', 'gemini', 'ok'), message('3', 'user', 'two'), { $rewindTo: '3' }, message('4', 'user', 'three'), { $set: { summary: 'Listing' } }));
		assert.deepStrictEqual([appended?.id, appended?.title, appended?.transcript.turns.map(turn => turn.prompt)], ['s', 'Listing', ['one', 'three']]);
		assert.deepStrictEqual(appended?.transcript.turns[0].reply, [{ kind: 'text', text: 'ok' }]);
	});

	test('Pi: the branch the session ends on', () => {
		const entry = (id: string, parentId: string | null, role: string, content: unknown) => ({ type: 'message', id, parentId, timestamp: AT, message: { role, content, ...(role === 'assistant' ? { model: 'm' } : {}) } });
		const transcript = piTranscript(jsonl({ type: 'session', id: 's', cwd: '/w' }, entry('a', null, 'user', 'one'), entry('b', 'a', 'assistant', [{ type: 'text', text: 'ok' }, { type: 'toolCall', name: 'bash', arguments: { command: 'ls' } }]),
			entry('c', 'b', 'user', 'left'), entry('d', 'b', 'user', [{ type: 'text', text: 'right' }])));
		assert.deepStrictEqual(transcript.turns.map(turn => turn.prompt), ['one', 'right']);
		assert.deepStrictEqual(transcript.turns[0].reply, [{ kind: 'text', text: 'ok' }, { kind: 'tool', tool: 'run', name: 'bash', detail: 'ls' }]);
	});

	test('T3 Code: where a thread sits, and which are not the user\'s', () => {
		assert.deepStrictEqual(threadState({ settledOverride: 'settled' }, 0), { settled: true });
		assert.deepStrictEqual(threadState({ settledOverride: 'active', settledAt: AT, pinned: AT }, 0), { pinned: true, active: true });
		assert.deepStrictEqual(threadState({ archivedAt: AT }, 0), { archived: true });
		assert.deepStrictEqual(threadState({ snoozedUntil: AT }, 0), { snoozedUntil: Date.parse(AT) });
		assert.strictEqual(threadState({ snoozedUntil: AT }, Date.parse(AT) + 1), undefined);
		assert.strictEqual(t3Thread('{"id":"x","lineage":{"parentThreadId":"p"}}', 0)?.hidden, true);
		assert.strictEqual(t3Thread('{"id":"import:claudeAgent:00000000-0000-4000-8000-000000000001"}', 0)?.importedId, '00000000-0000-4000-8000-000000000001');
	});

	test('a worktree belongs to its main checkout', () => {
		assert.strictEqual(mainCheckout('gitdir: /w/shop/.git/worktrees/fix\n'), '/w/shop');
		assert.strictEqual(mainCheckout('gitdir: ../.git/modules/lib\n'), undefined);
	});
});

suite('AgentSessionReader', function () {

	this.timeout(20_000);
	ensureNoDisposablesAreLeakedInTestSuite();

	let home: string;
	let shop: string;
	const put = async (path: string, text: string) => {
		await mkdir(dirname(join(home, path)), { recursive: true });
		await writeFile(join(home, path), text);
	};
	const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

	setup(async () => {
		home = await realpath(await mkdtemp(join(tmpdir(), 'volt-sessions-')));
		shop = join(home, 'code', 'shop');
		await mkdir(join(shop, '.git'), { recursive: true });
		await mkdir(join(shop, 'web'), { recursive: true });
	});

	teardown(() => rm(home, { recursive: true, force: true }));

	const reader = () => new AgentSessionReader({ home, tempRoots: [], env: {} });

	test('lists the user\'s chats of every app under their project, never Volt\'s own', async () => {
		const claude = (entrypoint: string, cwd: string) => jsonl({ type: 'attachment', entrypoint, cwd, timestamp: AT }, claudeUser('u1', null, 'fix login'), { type: 'ai-title', aiTitle: 'Login fix' });
		await put(`.claude/projects/a/${id(1)}.jsonl`, claude('cli', join(shop, 'web')));
		await put(`.claude/projects/a/${id(2)}.jsonl`, claude('sdk-ts', shop));
		await put(`.claude/projects/a/${id(3)}.jsonl`, claude('cli', join(home, 'gone')));
		await put(`.claude/projects/a/${id(4)}.jsonl`, claude('cli', home));
		await mkdir(join(home, '.someapp', 'scratch'), { recursive: true });
		await put(`.claude/projects/a/${id(8)}.jsonl`, claude('cli', join(home, '.someapp', 'scratch')));
		await put(`.claude/projects/a/${id(5)}.jsonl`, claude('cli', join(shop, '.claude', 'worktrees', 'gone')));
		const codex = (originator: string, source: unknown) => jsonl({ type: 'session_meta', payload: { cwd: shop, originator, source, timestamp: AT } },
			{ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'speed it up' }] } });
		await put(`.codex/sessions/2026/10/01/rollout-2026-10-01T10-00-00-${id(6)}.jsonl`, codex('codex-tui', 'cli'));
		await put(`.codex/sessions/2026/10/01/rollout-2026-10-01T10-00-00-${id(7)}.jsonl`, codex('volt', 'vscode'));
		await put(`.codex/sessions/2026/10/01/rollout-2026-10-01T10-00-00-${id(8)}.jsonl`, codex('codex-tui', { subagent: 'review' }));
		await put('.codex/session_index.jsonl', jsonl({ id: id(6), thread_name: 'Faster cart' }));
		const grok = async (n: number, text: string) => {
			await put(`.grok/sessions/s/${id(n)}/summary.json`, JSON.stringify({ info: { cwd: shop }, num_chat_messages: 5, created_at: AT, updated_at: '2026-10-01T11:00:00Z' }));
			await put(`.grok/sessions/s/${id(n)}/chat_history.jsonl`, jsonl({ type: 'user', content: [{ type: 'text', text }] }, { type: 'assistant', content: 'hello', tool_calls: [] }));
		};
		await grok(9, '<user_query>\nwrite docs\n</user_query>');
		await grok(0, '<user_query>\n[Volt] Answer shortly.\nwrite docs\n</user_query>');

		const sessions = await reader().list();
		assert.deepStrictEqual(sessions.map(session => `${session.source} ${session.id.slice(-1)} ${session.title}`).sort(), ['claude 1 Login fix', 'claude 5 Login fix', 'codex 6 Faster cart', 'grok 9 write docs']);
		assert.ok(sessions.every(session => session.folder === shop && session.gitRepo));
		const transcript = await reader().transcript('grok', id(9));
		assert.deepStrictEqual(transcript?.turns, [{ prompt: 'write docs', at: Date.parse('2026-10-01T11:00:00Z'), endedAt: Date.parse('2026-10-01T11:00:00Z'), reply: [{ kind: 'text', text: 'hello' }] }]);
		assert.deepStrictEqual(transcript.resume, { providerId: 'grok', sessionId: id(9) });
		assert.strictEqual(await reader().transcript('codex', 'nope'), undefined);
	});

	test('Synara: its own threads, without the ones it imported from a session already seen', async () => {
		await put(`.claude/projects/a/${id(2)}.jsonl`, jsonl({ type: 'attachment', entrypoint: 'sdk-ts', cwd: shop }, claudeUser('u1', null, 'volt chat')));
		const file = join(home, '.synara', 'userdata', 'state.sqlite');
		await mkdir(dirname(file), { recursive: true });
		const sqlite3 = (await import('@vscode/sqlite3')).default;
		await new Promise<void>((resolve, reject) => {
			const db = new sqlite3.Database(file);
			db.exec(`
				CREATE TABLE projection_projects (project_id TEXT, workspace_root TEXT, deleted_at TEXT);
				CREATE TABLE projection_threads (thread_id TEXT, project_id TEXT, title TEXT, created_at TEXT, updated_at TEXT, deleted_at TEXT, parent_thread_id TEXT, model_selection_json TEXT);
				CREATE TABLE projection_thread_messages (thread_id TEXT, role TEXT, text TEXT, created_at TEXT, updated_at TEXT);
				CREATE TABLE provider_session_runtime (thread_id TEXT, provider_name TEXT, resume_cursor_json TEXT);
				CREATE TABLE project_import_origins (thread_id TEXT, external_id TEXT);
				INSERT INTO projection_projects VALUES ('p', '${shop}', NULL);
				INSERT INTO projection_threads VALUES ('own', 'p', 'Checkout page', '${AT}', '${AT}', NULL, NULL, '{"model":"claude-opus-5-5"}'), ('copy', 'p', 'Volt chat', '${AT}', '${AT}', NULL, NULL, NULL), ('empty', 'p', 'New thread', '${AT}', '${AT}', NULL, NULL, NULL);
				INSERT INTO projection_thread_messages VALUES ('own', 'user', 'build it', '${AT}', '${AT}'), ('own', 'assistant', 'Built.', '${AT}', '${AT}'), ('copy', 'user', 'volt chat', '${AT}', '${AT}');
				INSERT INTO provider_session_runtime VALUES ('own', 'claudeAgent', '{"threadId":"own","resume":"${id(3)}"}');
				INSERT INTO project_import_origins VALUES ('copy', '${id(2)}');
			`, error => db.close(() => error ? reject(error) : resolve()));
		});
		const sessions = await reader().list();
		assert.deepStrictEqual(sessions.map(session => [session.source, session.id, session.title]), [['synara', 'own', 'Checkout page']]);
		const transcript = await reader().transcript('synara', 'own');
		assert.deepStrictEqual(transcript?.turns.map(turn => [turn.prompt, turn.reply]), [['build it', [{ kind: 'text', text: 'Built.' }]]]);
		assert.strictEqual(transcript.model, 'claude-opus-5-5');
		assert.deepStrictEqual([transcript.providerId, transcript.resume], ['claude-code', undefined], 'its CLI session is gone: nothing to carry on');
	});

	const sql = async (path: string, statements: string) => {
		const file = join(home, path);
		await mkdir(dirname(file), { recursive: true });
		const sqlite3 = (await import('@vscode/sqlite3')).default;
		await new Promise<void>((resolve, reject) => {
			const db = new sqlite3.Database(file);
			db.exec(statements, error => db.close(() => error ? reject(error) : resolve()));
		});
	};
	const list = async () => (await reader().list()).map(session => [session.source, session.id, session.title, session.folder === shop, session.state ?? null]);

	test('Cursor: transcripts by folder name, without Volt\'s runs', async () => {
		const chat = (text: string) => jsonl({ role: 'user', message: { content: [{ type: 'text', text }] } }, { role: 'assistant', message: { content: [{ type: 'text', text: 'Done.' }, { type: 'tool_use', name: 'StrReplace', input: { path: '/w/a.ts' } }] } }, { type: 'turn_ended', status: 'ok' });
		const folder = cursorFolderName(shop);
		await put(`.cursor/projects/${folder}/agent-transcripts/${id(1)}/${id(1)}.jsonl`, chat('<timestamp>Tuesday, Sep 22, 2026, 9:15 PM (UTC+0)</timestamp>\n<user_query>\nfix the cart\n</user_query>'));
		await put(`.cursor/projects/${folder}/agent-transcripts/${id(2)}/${id(2)}.jsonl`, chat('<user_query>\nfrom volt\n</user_query>'));
		await mkdir(join(home, '.cursor', 'acp-sessions', id(2)), { recursive: true });
		await put(`.cursor/projects/${folder}/agent-transcripts/${id(1)}/subagents/${id(3)}.jsonl`, chat('sub'));
		assert.deepStrictEqual(await list(), [['cursor', id(1), 'fix the cart', true, null]]);
		const transcript = await reader().transcript('cursor', id(1));
		assert.deepStrictEqual([transcript?.providerId, transcript?.turns[0].at, transcript?.turns[0].reply.length], ['cursor-acp', Date.parse('2026-09-22T21:15:00Z'), 2]);
	});

	test('T3 Code: threads with their state, its CLI sessions listed once', async () => {
		await put(`.claude/projects/a/${id(1)}.jsonl`, jsonl({ type: 'attachment', entrypoint: 'cli', cwd: shop }, claudeUser('u1', null, 'cart')));
		const thread = (thread: object) => `'${JSON.stringify({ projectId: 'p', modelSelection: { instanceId: 'claudeAgent', model: 'claude-opus-5-5' }, createdAt: AT, updatedAt: AT, ...thread })}'`;
		await sql('.t3/userdata/statev2.sqlite', `
			CREATE TABLE projection_projects (project_id TEXT, workspace_root TEXT); INSERT INTO projection_projects VALUES ('p', '${shop}');
			CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT, updated_at TEXT, deleted_at TEXT, payload_json TEXT);
			CREATE TABLE orchestration_v2_projection_messages (thread_id TEXT, role TEXT, created_at TEXT, payload_json TEXT);
			CREATE TABLE orchestration_v2_projection_provider_threads (thread_id TEXT, last_run_ordinal INTEGER, payload_json TEXT);
			CREATE TABLE orchestration_v2_projection_turn_items (thread_id TEXT, type TEXT, ordinal INTEGER, updated_at TEXT, payload_json TEXT);
			INSERT INTO orchestration_v2_projection_threads VALUES ('t', '${AT}', NULL, ${thread({ id: 't', title: 'Cart totals', settledOverride: 'settled' })}), ('sub', '${AT}', NULL, ${thread({ id: 'sub', title: 'Subagent', lineage: { parentThreadId: 't' } })}), ('none', '${AT}', NULL, ${thread({ id: 'none', title: 'Empty' })});
			INSERT INTO orchestration_v2_projection_messages VALUES ('t', 'user', '2026-10-01T10:00:00.000Z', '{"text":"cart"}'), ('t', 'assistant', '2026-10-01T10:02:00.000Z', '{"text":"Done."}'), ('sub', 'user', '${AT}', '{"text":"x"}');
			INSERT INTO orchestration_v2_projection_provider_threads VALUES ('t', 1, '{"nativeThreadRef":{"nativeId":"${id(1)}"}}');
			INSERT INTO orchestration_v2_projection_turn_items VALUES ('t', 'command_execution', 1, '${AT}', '{"startedAt":"2026-10-01T10:01:00.000Z","input":"npm test","output":"long"}');`);
		assert.deepStrictEqual(await list(), [['t3code', 't', 'Cart totals', true, { settled: true }]]);
		const transcript = await reader().transcript('t3code', 't');
		assert.deepStrictEqual(transcript?.turns[0].reply, [{ kind: 'tool', tool: 'run', name: 'shell', detail: 'npm test' }, { kind: 'text', text: 'Done.' }]);
		assert.deepStrictEqual(transcript.resume, { providerId: 'claude-code', sessionId: id(1) });
	});

	test('Antigravity: its newer conversations, without Volt\'s predictor', async () => {
		// Lengths under 128 fit one byte.
		const field = (n: number, value: Buffer | string | number): Buffer => typeof value === 'number'
			? Buffer.concat([varint(n * 8), varint(value)]) : Buffer.concat([varint(n * 8 + 2), varint(Buffer.from(value).length), Buffer.from(value)]);
		const varint = (value: number): Buffer => value < 128 ? Buffer.from([value]) : Buffer.concat([Buffer.from([value % 128 + 128]), varint(Math.floor(value / 128))]);
		const at = Date.parse(AT) / 1000;
		const when = field(5, field(1, field(1, at)));
		const conversation = (n: number, prompt: string) => sql(`.gemini/antigravity/conversations/${id(n)}.db`, `
			CREATE TABLE steps (idx INTEGER, step_type INTEGER, step_payload BLOB); CREATE TABLE trajectory_metadata_blob (id TEXT, data BLOB);
			INSERT INTO steps VALUES (0, 14, x'${Buffer.concat([when, field(19, field(2, prompt))]).toString('hex')}'), (1, 15, x'${Buffer.concat([when, field(20, Buffer.concat([field(1, 'Done.'), field(7, Buffer.concat([field(1, 'c'), field(2, 'run_command'), field(3, '{"CommandLine":"ls"}')]))]))]).toString('hex')}');
			INSERT INTO trajectory_metadata_blob VALUES ('main', x'${field(1, field(1, `file://${shop}`)).toString('hex')}');`);
		await conversation(1, 'style the page');
		await conversation(2, '/plan You are Volt\'s predictor');
		await put(`.gemini/antigravity/conversations/${id(3)}.pb`, 'encrypted');
		assert.deepStrictEqual(await list(), [['antigravity', id(1), 'style the page', true, null]]);
		assert.deepStrictEqual((await reader().transcript('antigravity', id(1)))?.turns, [{ prompt: 'style the page', at: at * 1000, endedAt: at * 1000, reply: [{ kind: 'text', text: 'Done.' }, { kind: 'tool', tool: 'run', name: 'run_command', detail: 'ls' }] }]);
	});

	test('Pi, Gemini CLI and archived Codex sessions', async () => {
		await put(`.pi/agent/sessions/--w--/2026_${id(1)}.jsonl`, jsonl({ type: 'session', version: 3, id: id(1), cwd: shop, timestamp: AT }, { type: 'message', id: 'a', parentId: null, message: { role: 'user', content: 'hi' } }, { type: 'session_info', id: 'b', parentId: 'a', name: 'Named' }));
		// Named only by the hash of a folder another app knows.
		await put(`.gemini/tmp/${createHash('sha256').update(shop).digest('hex')}/chats/session-2026-10-01T10-00-x.json`, JSON.stringify({ sessionId: id(2), startTime: AT, lastUpdated: AT, messages: [{ id: '1', type: 'user', timestamp: AT, content: 'hello gemini' }] }));
		await put(`.codex/archived_sessions/rollout-2026-10-01T10-00-00-${id(3)}.jsonl`, jsonl({ type: 'session_meta', payload: { cwd: shop, originator: 'codex-tui', source: 'cli', timestamp: AT } }, { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'old one' }] } }));
		assert.deepStrictEqual((await list()).sort(), [['codex', id(3), 'old one', true, { archived: true }], ['gemini', id(2), 'hello gemini', true, null], ['pi', id(1), 'Named', true, null]]);
	});
});
