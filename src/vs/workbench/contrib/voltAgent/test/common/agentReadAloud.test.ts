/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { clampReadAloudSpeed, localSpeechPieces, speakableMarkdown, splitSpeech, splitSpeechQuickStart } from '../../common/agentReadAloud.js';

suite('Agent read aloud', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('reads prose and leaves code blocks out', () => {
		const spoken = speakableMarkdown([
			'## What I changed',
			'',
			'The **parser** now uses `splitSpeech` from [the helper](https://example.com/a).',
			'',
			'```ts',
			'const a = { b: 1 };',
			'```',
			'',
			'- First item',
			'2. Second item!',
		].join('\n'));
		assert.strictEqual(spoken, [
			'What I changed.',
			'The parser now uses splitSpeech from the helper.',
			'First item.',
			'Second item!',
		].join('\n'));
	});

	test('reads a table row by row, without its rule', () => {
		assert.strictEqual(
			speakableMarkdown('| Option | Size |\n|---|---:|\n| Kokoro | 90 MB |'),
			'Option, Size.\nKokoro, 90 MB.',
		);
	});

	test('drops an unclosed code block, bare links and images', () => {
		assert.strictEqual(speakableMarkdown('See https://example.com/x for more.\n![shot](a.png)\n```sh\nnpm run build'), 'See for more.');
		assert.strictEqual(speakableMarkdown('```\nonly code\n```'), '');
	});

	test('keeps snake_case names and stars in math', () => {
		assert.strictEqual(speakableMarkdown('Set max_token_count to 2 * 3 * 4.'), 'Set max_token_count to 2 * 3 * 4.');
	});

	test('splits speech at sentence ends and keeps every word', () => {
		const text = 'One short sentence. Another one here! And a third?\nA new line.';
		assert.deepStrictEqual(splitSpeech(text, 40), ['One short sentence. Another one here!', 'And a third? A new line.']);
		const long = Array.from({ length: 30 }, (_, index) => `word${index}`).join(' ');
		const chunks = splitSpeech(long, 50);
		assert.ok(chunks.every(chunk => chunk.length <= 50));
		assert.strictEqual(chunks.join(' '), long);
		assert.deepStrictEqual(splitSpeech(''), []);
	});

	test('keeps the words around a dot inside a name or a number', () => {
		assert.deepStrictEqual(
			splitSpeech('The reader in agentReadAloud.ts took 3.5 ms. Next, e.g. on Ubuntu 24.04, it runs.', 60),
			['The reader in agentReadAloud.ts took 3.5 ms.', 'Next, e.g. on Ubuntu 24.04, it runs.'],
		);
		assert.deepStrictEqual(splitSpeech('Done... Really?! Yes'), ['Done... Really?! Yes']);
	});

	test('starts with a short piece and grows, cutting at sentence ends, then commas, then words', () => {
		const text = 'The cart now applies the coupon before tax, and the total matches the checkout page. I also added a test that covers an expired coupon. Two files changed, the cart reducer and its test. Nothing else was touched and the build passes on my machine.';
		const chunks = splitSpeechQuickStart(text, [48, 70, 100]);
		assert.deepStrictEqual(chunks, [
			'The cart now applies the coupon before tax,',
			'and the total matches the checkout page.',
			'I also added a test that covers an expired coupon. Two files changed, the cart reducer and its test.',
			'Nothing else was touched and the build passes on my machine.',
		]);
		assert.strictEqual(chunks.join(' '), text);
		assert.deepStrictEqual(splitSpeechQuickStart('On it.'), ['On it.']);
		assert.deepStrictEqual(splitSpeechQuickStart('Hi.\nWhat should I work on?'), ['Hi. What should I work on?']);
		assert.deepStrictEqual(splitSpeechQuickStart(''), []);
		// A dot inside a name ends nothing, and a word longer than the limit is still said.
		assert.deepStrictEqual(splitSpeechQuickStart('See agentReadAloud.ts for it now', [20]), ['See', 'agentReadAloud.ts', 'for it now']);
		assert.deepStrictEqual(splitSpeechQuickStart('abcdefghij', [4]), ['abcd', 'efgh', 'ij']);
	});

	test('a fast voice reads the first sentence alone, keeps lines apart, joins very short ones and pauses by what ends', () => {
		const text = 'I found the cause of the slow startup. The host waited for the watcher. Every window sat idle.\nThe cache keeps four hundred entries now.\nAll of the tests pass on this machine.';
		assert.deepStrictEqual(localSpeechPieces(text, true), [
			{ text: 'I found the cause of the slow startup.', pause: 0.14 },
			{ text: 'The host waited for the watcher. Every window sat idle.', pause: 0.3 },
			{ text: 'The cache keeps four hundred entries now.', pause: 0.3 },
			{ text: 'All of the tests pass on this machine.', pause: 0.3 },
		]);
		// A few words are never made on their own while there is a neighbour.
		assert.deepStrictEqual(localSpeechPieces('Done. What I changed.\nMoved the watcher start into the first paint.\nShip it?', true), [
			{ text: 'Done. What I changed. Moved the watcher start into the first paint. Ship it?', pause: 0.3 },
		]);
		assert.deepStrictEqual(localSpeechPieces('On it.', true), [{ text: 'On it.', pause: 0.3 }]);
		// A sentence longer than a piece is cut at a clause mark, with hardly a pause.
		const long = `${'word '.repeat(30)}here, ${'word '.repeat(20)}end.`;
		const pieces = localSpeechPieces(long, true);
		assert.ok(pieces[0].text.endsWith('here,'));
		assert.strictEqual(pieces[0].pause, 0.03);
		assert.strictEqual(pieces.map(piece => piece.text).join(' '), long);
		assert.deepStrictEqual(localSpeechPieces('', true), []);
	});

	test('clamps the speed', () => {
		assert.strictEqual(clampReadAloudSpeed(5), 2);
		assert.strictEqual(clampReadAloudSpeed(0.1), 0.5);
		assert.strictEqual(clampReadAloudSpeed('fast'), 1);
	});
});
