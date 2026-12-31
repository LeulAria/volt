/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { FLEET_FIND_KINDS } from '../../../common/orchestration/agentThreadTools.js';
import { capDetail, describeItem, IFleetItem, linesOf, MAX_FLEET_ITEMS, parseFindKinds, rankItems, scoreItem, VOLT_READ_CHARS } from '../../../common/orchestration/fleetItems.js';

suite('Fleet items', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const now = Date.UTC(2026, 0, 31);
	const day = 86_400_000;
	const item = (title: string, more: Partial<IFleetItem> = {}): IFleetItem => ({ kind: 'note', link: `volt://note/${title.replace(/\s/g, '-')}`, title, ...more });
	const titles = (items: readonly IFleetItem[], query: string) => rankItems(items, query, now).shown.map(entry => entry.item.title);

	test('words in the title count more than words in the text, and no match is left out', () => {
		assert.deepStrictEqual(titles([
			item('Groceries', { live: true, at: now }),
			item('Release plan', { text: 'the login redirect loops' }),
			item('Login redirect'),
		], 'login redirect'), ['Login redirect', 'Release plan']);
	});

	test('among equal matches, live and recent come first', () => {
		assert.deepStrictEqual(titles([
			item('Login old', { at: now - 60 * day }),
			item('Login recent', { at: now - day }),
			item('Login open', { at: now - day, live: true }),
		], 'login'), ['Login open', 'Login recent', 'Login old']);
	});

	test('the whole text is matched, and never shown', () => {
		const note = item('Standup', { text: 'Monday', body: 'we agreed to drop the login redirect' });
		const ranked = rankItems([note], 'login redirect', now).shown;
		assert.strictEqual(ranked.length, 1);
		assert.ok(!describeItem(ranked[0]).includes('agreed'));
	});

	test('a name written out wins over any wording', () => {
		const ticket = item('Cart total is wrong', { kind: 'ticket', link: 'volt://ticket/linear/ENG-12', names: ['ENG-12'] });
		const numbered = item('Cart', { kind: 'ticket', link: 'volt://ticket/github/acme%2Fshop%2312', names: ['#12'] });
		const space = item('Web shop', { kind: 'projectSpace', link: 'volt://project/p1', names: ['#web'] });
		const file = item('report', { kind: 'artifact', link: 'volt://artifact/a1', names: ['/work/out/report.html'] });
		const wordy = item('eng web login report', { text: 'eng web login report', live: true, at: now });
		const all = [wordy, ticket, numbered, space, file];
		assert.strictEqual(titles(all, 'what about eng-12?')[0], ticket.title);
		assert.strictEqual(titles(all, 'the login ticket #12')[0], numbered.title);
		assert.strictEqual(titles(all, 'login in #web')[0], space.title);
		assert.strictEqual(titles(all, '/work/out/report.html')[0], file.title);
		assert.strictEqual(titles(all, 'volt://artifact/a1')[0], file.title);
	});

	test('an everyday word is not taken for a name', () => {
		assert.strictEqual(scoreItem(item('Ideas', { names: ['project'] }), 'which project has the login bug', now), 0);
	});

	test('at most ten lines, however many match or are asked for', () => {
		const many = Array.from({ length: 40 }, (_, index) => item(`Login ${index}`, { at: now - index * day }));
		const ranked = rankItems(many, 'login', now, 50);
		assert.strictEqual(ranked.shown.length, MAX_FLEET_ITEMS);
		assert.strictEqual(ranked.total, 40);
		assert.strictEqual(rankItems(many, 'login', now, 3).shown.length, 3);
	});

	test('kinds without a request list the live and recent ones', () => {
		assert.deepStrictEqual(titles([item('Paused', { at: now }), item('On', { at: now, live: true })], ''), ['On', 'Paused']);
	});

	test('one line each, with the link and the score', () => {
		const line = describeItem({ item: item('A [draft]\nplan', { text: 'x'.repeat(400), state: 'edited' }), score: 3.25 });
		assert.ok(!line.includes('\n'));
		assert.ok(line.startsWith('- note [A draft plan](volt://note/A-[draft]-plan) · edited · xxx'), line);
		assert.ok(line.endsWith('… · score 3.3'), line);
		assert.ok(line.length < 300);
	});

	test('kinds: all when none is named, an unknown one is refused', () => {
		assert.deepStrictEqual([...parseFindKinds(undefined) as Set<string>], [...FLEET_FIND_KINDS]);
		assert.deepStrictEqual([...parseFindKinds(['note', 'ticket']) as Set<string>], ['note', 'ticket']);
		assert.deepStrictEqual([...parseFindKinds('note') as Set<string>], ['note']);
		assert.ok('error' in parseFindKinds(['notes']));
	});

	test('detail is capped, the note included', () => {
		assert.strictEqual(capDetail(' short ', 'More.'), 'short');
		const cut = capDetail('y'.repeat(VOLT_READ_CHARS * 2), 'Read the file.');
		assert.strictEqual(cut.length, VOLT_READ_CHARS);
		assert.ok(cut.endsWith('Read the file.]'));
	});

	test('the lines a file link names', () => {
		assert.strictEqual(linesOf('a\nb\r\nc\nd', 2, 3), 'b\nc');
		assert.strictEqual(linesOf('a\nb', 2), 'b');
		assert.strictEqual(linesOf('a\nb'), 'a\nb');
	});
});
