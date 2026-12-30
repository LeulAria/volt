/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IVoltLinkState, resolveVoltLink, voltLinkTicketRef } from '../../common/voltLinkResolver.js';

suite('voltLinkResolver', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const state = (over: Partial<IVoltLinkState> = {}): IVoltLinkState => ({
		ready: true,
		ownEnv: 'mac',
		activeProject: 'p1',
		hasProject: id => id === 'p1' || id === 'p2',
		chat: id => ({ open: { project: 'p2' }, closed: { folder: '/work/closed' } } as Record<string, { project?: string; folder?: string }>)[id],
		...over,
	});

	test('warm: the chat opens in its project', () => {
		assert.deepStrictEqual(resolveVoltLink({ kind: 'session', id: 'open', env: 'mac' }, state()), { kind: 'open', chat: 'open', project: 'p2' });
		assert.deepStrictEqual(resolveVoltLink({ kind: 'file', path: 'a.ts', chat: 'open', project: 'p1' }, state()), { kind: 'open', chat: 'open', project: 'p2' });
	});

	test('cold: the link waits for the chats, then opens', () => {
		const chats = new Set<string>();
		const cold = state({ ready: false, chat: id => chats.has(id) ? { project: 'p1' } : undefined });
		assert.deepStrictEqual(resolveVoltLink({ kind: 'session', id: 'open' }, cold), { kind: 'wait' });
		assert.deepStrictEqual(resolveVoltLink({ kind: 'inbox' }, cold), { kind: 'wait' });
		chats.add('open');
		assert.deepStrictEqual(resolveVoltLink({ kind: 'session', id: 'open' }, { ...cold, ready: true }), { kind: 'open', chat: 'open', project: 'p1' });
	});

	test('closed project: its folder opens again first', () => {
		assert.deepStrictEqual(resolveVoltLink({ kind: 'session', id: 'closed' }, state()), { kind: 'open', chat: 'closed', reopenFolder: '/work/closed' });
	});

	test('deleted chat or project', () => {
		assert.deepStrictEqual(resolveVoltLink({ kind: 'session', id: 'gone' }, state()), { kind: 'missing', what: 'chat' });
		assert.deepStrictEqual(resolveVoltLink({ kind: 'project', id: 'gone' }, state()), { kind: 'missing', what: 'project' });
		assert.deepStrictEqual(resolveVoltLink({ kind: 'file', path: 'a.ts', chat: 'gone', project: 'p1' }, state()), { kind: 'open', project: 'p1' }, 'the file is still in its project');
		assert.deepStrictEqual(resolveVoltLink({ kind: 'file', path: 'a.ts', project: 'gone' }, state()), { kind: 'missing', what: 'project' }, 'never the same path in another project');
	});

	test('other computer: said at once, even before the chats are loaded', () => {
		assert.deepStrictEqual(resolveVoltLink({ kind: 'session', id: 'open', env: 'work-pc' }, state({ ready: false })), { kind: 'otherComputer', env: 'work-pc' });
		assert.deepStrictEqual(resolveVoltLink({ kind: 'session', id: 'open', env: 'work-pc' }, state({ ownEnv: undefined })), { kind: 'open', chat: 'open', project: 'p2' }, 'unknown own id: looked for here');
	});

	test('notes, automations, memories and skills open without a chat or project', () => {
		for (const link of [{ kind: 'note', id: 'n' }, { kind: 'automation', id: 'a' }, { kind: 'memory', name: 'm' }, { kind: 'skill', name: 's' }] as const) {
			assert.deepStrictEqual(resolveVoltLink(link, state()), { kind: 'open' }, link.kind);
		}
	});

	test('tickets', () => {
		assert.deepStrictEqual(voltLinkTicketRef('github', 'o/r#12'), { provider: 'github', host: 'github.com', scope: 'o/r', id: '12' });
		assert.deepStrictEqual(voltLinkTicketRef('linear', 'ENG-1'), { provider: 'linear', host: 'linear.app', id: 'ENG-1' });
		assert.deepStrictEqual(voltLinkTicketRef('jira', 'OPS-1', 'acme.atlassian.net'), { provider: 'jira', host: 'acme.atlassian.net', id: 'OPS-1' });
		assert.strictEqual(voltLinkTicketRef('jira', 'OPS-1'), undefined);
		assert.strictEqual(voltLinkTicketRef('github', '12'), undefined);
		assert.strictEqual(voltLinkTicketRef('nope', 'x'), undefined);
	});
});
