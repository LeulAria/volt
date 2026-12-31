/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IVoltAgentSession, IVoltAgentTranscript } from '../../../../../platform/voltEditorImport/common/agentSessions.js';
import { decodeLog, deriveMeta, encodeRecords, foldTranscript } from '../../../../services/voltRuntime/common/history/agentHistoryLog.js';
import { resumeFields } from '../../../../services/voltRuntime/browser/voltRuntimeService.js';
import { chatRecords, filterProjects, importedChatId, importLifecycle, importProjects, ImportSelection, importSources } from '../../browser/chatImport.js';

function session(id: string, folder: string, updatedAt: number, source: IVoltAgentSession['source'] = 'claude'): IVoltAgentSession {
	return { source, id, title: `Chat ${id}`, folder, gitRepo: true, createdAt: updatedAt - 100, updatedAt };
}

suite('Volt chat import', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('projects: those with chats first, newest on top, then recent folders', () => {
		const projects = importProjects(
			[{ path: '/w/api', name: 'api', exists: true, gitRepo: true }, { path: '/w/site', name: 'site', exists: true, gitRepo: false }],
			[session('1', '/w/old', 1000), session('2', '/w/api', 3000), session('3', '/w/api', 4000)]);
		assert.deepStrictEqual(projects.map(project => [project.name, project.chats.map(chat => chat.id)]), [['api', ['3', '2']], ['old', ['1']], ['site', []]]);
	});

	test('selection: a project stands for its chats, a chat brings its project', () => {
		const [api, site] = importProjects([{ path: '/w/site', name: 'site', exists: true, gitRepo: false }], [session('1', '/w/api', 1000), session('2', '/w/api', 2000)]);
		const selection = new ImportSelection(() => false);
		assert.strictEqual(selection.projectState(api), 'off');
		selection.setChats([api.chats[0]], true);
		assert.strictEqual(selection.projectState(api), 'mixed');
		assert.deepStrictEqual(selection.picked([api, site]).folders, ['/w/api']);
		selection.setProject(api, true);
		assert.strictEqual(selection.projectState(api), 'on');
		assert.strictEqual(selection.picked([api, site]).chats.length, 2);
		selection.setProject(api, false);
		assert.deepStrictEqual(selection.picked([api, site]), { folders: [], chats: [] });
		selection.setProject(site, true);
		assert.strictEqual(selection.projectState(site), 'on');
		assert.deepStrictEqual(selection.picked([api, site]).folders, ['/w/site']);
	});

	test('filter: by app and by words, and the chats by app', () => {
		const projects = importProjects([{ path: '/w/site', name: 'site', exists: true, gitRepo: false }],
			[session('1', '/w/api', 1000), session('2', '/w/api', 2000, 'cursor'), session('3', '/w/shop', 3000, 'cursor')]);
		const ids = (filter: Parameters<typeof filterProjects>[1]) => filterProjects(projects, filter).map(project => [project.name, project.chats.map(chat => chat.id)]);
		assert.deepStrictEqual(ids({ source: 'all', query: '' }), [['shop', ['3']], ['api', ['2', '1']], ['site', []]]);
		assert.deepStrictEqual(ids({ source: 'cursor', query: '' }), [['shop', ['3']], ['api', ['2']]]);
		assert.deepStrictEqual(ids({ source: 'all', query: 'API' }), [['api', ['2', '1']]], 'a project that matches keeps its chats');
		assert.deepStrictEqual(ids({ source: 'all', query: 'chat 1' }), [['api', ['1']]]);
		assert.deepStrictEqual(importSources(projects).map(group => [group.source, group.chats.map(chat => chat.id)]), [['claude', ['1']], ['cursor', ['3', '2']]]);
	});

	test('sidebar place: the one it had in its app, else settled once it is old', () => {
		const now = 100 * 86_400_000;
		const place = (state: IVoltAgentSession['state'], daysOld: number, days = 3) => importLifecycle({ state, updatedAt: now - daysOld * 86_400_000 }, now, days);
		assert.deepStrictEqual(place(undefined, 1), {});
		assert.deepStrictEqual(place(undefined, 5), { settled: true });
		assert.deepStrictEqual(place(undefined, 5, 0), {}, 'auto-settle is off');
		assert.deepStrictEqual(place({ settled: true }, 0), { settled: true });
		assert.deepStrictEqual(place({ archived: true, settled: true }, 0), { archived: true });
		assert.deepStrictEqual(place({ pinned: true }, 50), { pinned: true });
		assert.deepStrictEqual(place({ snoozedUntil: now + 5 }, 50), { snoozed: true, snoozedUntil: now + 5 });
		assert.deepStrictEqual(place({ active: true }, 50), { unsettledAt: now });
	});

	test('records: a chat with its own dates, title and origin, read back by the history', () => {
		const transcript: IVoltAgentTranscript = {
			model: 'claude-opus-5-5', resume: { providerId: 'claude-code', sessionId: 's' },
			turns: [
				{ prompt: 'fix it', at: 1000, endedAt: 4000, reply: [{ kind: 'text', text: 'Looking.' }, { kind: 'tool', tool: 'edit', name: 'Edit', detail: '/w/api/a.ts', path: '/w/api/a.ts' }, { kind: 'text', text: 'Fixed.' }] },
				{ prompt: 'thanks', at: 5000, endedAt: 5000, reply: [] },
			],
		};
		const records = chatRecords(session('s', '/w/api', 5000), transcript, { id: 'p', label: 'api', folders: ['/w/api'] })!;
		const decoded = decodeLog(new TextEncoder().encode(encodeRecords(records)));
		const read = foldTranscript(decoded.header!, decoded.entries);
		const meta = deriveMeta(read);
		assert.strictEqual(meta.id, importedChatId({ source: 'claude', id: 's' }));
		assert.deepStrictEqual([meta.title, meta.customTitle, meta.createdAt, meta.updatedAt, meta.turnCount, meta.workspaceId], ['Chat s', false, 4900, 5000, 2, 'p']);
		assert.deepStrictEqual(meta.importedFrom, { source: 'claude', turns: 2, model: 'claude-opus-5-5', providerId: 'claude-code', resume: { providerId: 'claude-code', sessionId: 's' } });
		assert.strictEqual(meta.status, 'done', 'an unanswered last prompt does not ask for attention');
		assert.strictEqual(read.turns[0].assistant?.text, 'Looking.\n\nFixed.');
		assert.strictEqual(chatRecords(session('s', '/w/api', 5000), { turns: [] }, { id: 'p', label: 'api', folders: [] }), undefined);
	});

	test('an imported session is carried on by any model of its agent, in any folder, and by no other agent', () => {
		const imported = { providerId: 'claude-code', ref: '', cwd: undefined, providerSessionId: 's', imported: true };
		assert.deepStrictEqual(resumeFields(imported, 'claude-code', 'agent:x:opus', '/w/api'), { resumeSessionId: 's', resumeImported: true });
		assert.deepStrictEqual(resumeFields(imported, 'codex', 'agent:y:gpt', '/w/api'), {});
	});
});
