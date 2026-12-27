/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { githubIssue, IVoltTicketRef, ticketKey } from '../../../../../platform/voltTickets/common/voltTickets.js';
import { IAgentTicketLink, linkedChats, parseTicketLinks, serializeTicketLinks, spinOffContext, spinOffPrompt, TICKET_ACTIVITY_RANK, ticketActivity, ticketProgress, ticketWorkflow, looksLikeTesting, toTicketSnapshot } from '../../common/agentTickets.js';

suite('Agent tickets', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const ref = (id: string): IVoltTicketRef => ({ provider: 'github', host: 'github.com', scope: 'acme/app', id });
	const link = (id: string): IAgentTicketLink => ({ key: ticketKey(ref(id)), ref: ref(id), linkedAt: 1, source: 'user' });

	test('links survive the store file and bad entries are dropped', () => {
		const ticket = githubIssue({ number: 21, title: 'A', body: `x${' y'.repeat(600)}`, state: 'open', comments: 3 }, [], 'github.com', 'acme/app')!;
		const links = new Map<string, IAgentTicketLink>([['a', { ...link('21'), snapshot: toTicketSnapshot(ticket), readAt: 5, from: 'p', source: 'inherited' }]]);
		const read = parseTicketLinks(serializeTicketLinks(links));
		assert.deepStrictEqual([...read], [...links]);
		assert.ok(read.get('a')!.snapshot!.excerpt.length <= 600);
		assert.strictEqual(read.get('a')!.snapshot!.commentCount, 3);
		assert.strictEqual(parseTicketLinks('{"chats":{"a":{"ref":{"provider":"github","host":"github.com","id":"1"}},"b":7}}').size, 0);
		assert.strictEqual(parseTicketLinks('not json').size, 0);
		assert.strictEqual(parseTicketLinks(undefined).size, 0);
	});

	test('linked chats: the starter, the spun off, then the same ticket, each once', () => {
		const links = new Map<string, IAgentTicketLink>([['me', link('21')], ['child', link('21')], ['other', link('21')], ['elsewhere', link('22')], ['gone', link('21')]]);
		const origins = [{ id: 'me', by: 'parent' }, { id: 'child', by: 'me' }, { id: 'child2', by: 'me' }, { id: 'x', by: 'y' }];
		const exists = (id: string) => id !== 'gone';
		assert.deepStrictEqual(linkedChats('me', links, origins, exists), [
			{ id: 'parent', relation: 'parent' },
			{ id: 'child', relation: 'child' },
			{ id: 'child2', relation: 'child' },
			{ id: 'other', relation: 'ticket' },
		]);
		assert.deepStrictEqual(linkedChats('elsewhere', links, origins, exists), []);
		assert.deepStrictEqual(linkedChats('nobody', new Map(), [], exists), []);
	});

	test('a spun-off chat is told the task first, then where it works, the ticket and the background', () => {
		const text = spinOffPrompt({ task: ' Fix the flaky test ', parentTitle: 'Pin "the" header', parentId: 'p1', where: 'You share its checkout.', ticketBlock: '<volt_ticket>t</volt_ticket>', digest: '2 turns.' });
		assert.ok(text.startsWith('Fix the flaky test\n\n'), text);
		assert.ok(text.indexOf('You share its checkout.') < text.indexOf('<volt_ticket>'), text);
		assert.ok(text.indexOf('<volt_ticket>') < text.indexOf('<spun_off_from'), text);
		assert.ok(text.includes('thread_id p1'), text);
		assert.ok(!text.includes('"the"'), 'quotes in the title cannot break the attribute');
		assert.ok(!spinOffPrompt({ task: 'x', parentTitle: 'P', parentId: 'p', where: 'w' }).includes('spun_off_from'));
	});

	test('an empty spun-off chat is told where it came from, where it works, the ticket and the background in one block', () => {
		const text = spinOffContext({ parentTitle: 'Pin <the> "header"', parentId: 'p1', where: 'You share its checkout.', ticketBlock: '<volt_ticket>t</volt_ticket>', digest: '2 turns.' });
		assert.ok(text.startsWith('<spun_off_from title="Pin  the   header " thread_id="p1">'), text);
		assert.ok(text.endsWith('</spun_off_from>'), text);
		assert.ok(text.includes('their message is the task'), text);
		assert.ok(text.indexOf('You share its checkout.') < text.indexOf('<volt_ticket>'), text);
		assert.ok(text.indexOf('<volt_ticket>') < text.indexOf('2 turns.'), text);
		assert.strictEqual(spinOffContext({ parentTitle: 'P', parentId: 'p', where: 'w' }).split('\n').length, 3, 'nothing read yet: only where it came from and works');
	});

	test('a ticket shows whose turn it is: waiting on the user, unread reply, working, idle', () => {
		const chat = (status: string, extra: { attention?: string; unread?: boolean; turnCount?: number } = {}) => ({ status, turnCount: 1, ...extra });
		assert.strictEqual(ticketActivity([]), 'none');
		assert.strictEqual(ticketActivity([chat('idle'), chat('running', { attention: 'question' })]), 'needsYou', 'a question beats work');
		assert.strictEqual(ticketActivity([chat('running'), chat('done', { unread: true })]), 'review', 'an unread reply beats another chat working');
		assert.strictEqual(ticketActivity([chat('running', { unread: true })]), 'working', 'a running chat is not a reply yet');
		assert.strictEqual(ticketActivity([chat('done', { unread: true, turnCount: 0 })]), 'idle', 'a draft has nothing to read');
		assert.strictEqual(ticketActivity([chat('done')]), 'idle');
		assert.ok(TICKET_ACTIVITY_RANK.needsYou < TICKET_ACTIVITY_RANK.working && TICKET_ACTIVITY_RANK.working < TICKET_ACTIVITY_RANK.none);
	});

	test('progress: no chat, a chat, a pull request in review, merged, closed', () => {
		const states = (input: Parameters<typeof ticketProgress>[0]) => { const p = ticketProgress(input); return [p.stage, ...p.steps.map(step => step.state)].join(' '); };
		assert.strictEqual(states({ state: 'open', chats: 0, pullRequests: [] }), 'todo todo todo todo todo');
		assert.strictEqual(states({ state: 'open', chats: 2, pullRequests: [] }), 'working current todo todo todo');
		assert.strictEqual(states({ state: 'started', chats: 1, pullRequests: ['closed', 'open'] }), 'review done current todo todo');
		assert.strictEqual(states({ state: 'open', chats: 1, pullRequests: ['merged'] }), 'merged done done current todo', 'merged, the tracker not closed yet');
		assert.strictEqual(states({ state: 'done', chats: 1, pullRequests: ['merged'] }), 'done done done done done');
		assert.strictEqual(ticketProgress({ state: 'canceled', chats: 0, pullRequests: [] }).stage, 'done', 'closed in the tracker ends it, work or not');
	});

	test('workflow: backlog, agent, test, review, pull request, done, and why it waits on you', () => {
		const flow = (input: Partial<Parameters<typeof ticketWorkflow>[0]>) => {
			const w = ticketWorkflow({ state: 'open', chats: [], pullRequests: [], ...input });
			return [w.stage, w.group, w.wait ?? '-'].join(' ');
		};
		const chat = (status: string, extra: { attention?: string; testing?: boolean; turnCount?: number } = {}) => ({ status, turnCount: 1, ...extra });
		assert.strictEqual(flow({}), 'backlog backlog -');
		assert.strictEqual(flow({ state: 'started' }), 'backlog backlog -', 'started in the tracker but no agent on it');
		assert.strictEqual(flow({ chats: [chat('idle', { turnCount: 0 })] }), 'backlog backlog -', 'an empty chat is not work yet');
		assert.strictEqual(flow({ chats: [chat('running')] }), 'agent working -');
		assert.strictEqual(flow({ chats: [chat('running', { testing: true })] }), 'test working -');
		assert.strictEqual(flow({ chats: [chat('running', { attention: 'approval' })] }), 'agent needsYou approval');
		assert.strictEqual(flow({ chats: [chat('done')] }), 'review needsYou review', 'finished work waits for a review');
		assert.strictEqual(flow({ chats: [chat('error'), chat('cancelled')] }), 'agent needsYou stopped');
		assert.strictEqual(flow({ chats: [chat('error'), chat('done')] }), 'review needsYou review', 'one finished chat is enough to review');
		assert.strictEqual(flow({ chats: [chat('done')], pullRequests: [{ state: 'open', checks: 'pending' }] }), 'pr inPr -');
		assert.strictEqual(flow({ chats: [chat('done')], pullRequests: [{ state: 'open', checks: 'success', reviewDecision: 'approved', mergeable: 'mergeable' }] }), 'pr inPr mergeable');
		assert.strictEqual(flow({ chats: [chat('done')], pullRequests: [{ state: 'open', checks: 'failure' }] }), 'pr needsYou checksFailed');
		assert.strictEqual(flow({ chats: [chat('running')], pullRequests: [{ state: 'open', checks: 'failure' }] }), 'pr inPr -', 'the agent is fixing it');
		assert.strictEqual(flow({ pullRequests: [{ state: 'open', reviewDecision: 'changesRequested' }] }), 'pr needsYou changesRequested');
		assert.strictEqual(flow({ pullRequests: [{ state: 'draft', checks: 'success' }] }), 'pr inPr -', 'a draft is not ready to merge');
		assert.strictEqual(flow({ chats: [chat('done')], pullRequests: [{ state: 'closed' }] }), 'review needsYou review', 'a closed pull request is set aside');
		assert.strictEqual(flow({ pullRequests: [{ state: 'merged' }] }), 'done done -');
		assert.strictEqual(flow({ state: 'canceled', chats: [chat('running')] }), 'done done -');
		const steps = ticketWorkflow({ state: 'open', chats: [chat('done')], pullRequests: [] }).steps.map(step => step.state).join(' ');
		assert.strictEqual(steps, 'done done done current todo todo');
		assert.ok(looksLikeTesting('Running npm test'));
		assert.ok(looksLikeTesting('Checking /checkout in the browser check'));
		assert.ok(!looksLikeTesting('Editing src/latest.ts'));
	});
});
