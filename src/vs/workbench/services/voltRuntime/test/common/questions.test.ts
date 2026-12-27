/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { answeredQuestions, cursorAskQuestionResult, displayOptions, elicitationResult, elicitationToQuestions, IAgentQuestionResponse, parseQuestionDraft, questionResponseText } from '../../common/questions.js';

suite('Agent questions', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const draft = parseQuestionDraft({
		title: 'Game setup',
		questions: [
			{ id: 'mode', prompt: 'Who plays?', options: [{ id: 'hot', label: 'Two players' }, { id: 'cpu', label: 'Vs computer' }] },
			{ id: 'extras', prompt: 'Which extras?', allow_multiple: true, options: [{ id: 'score', label: 'Scoreboard' }, { id: 'strike', label: 'Win line' }] },
		],
	})!;

	const answered: IAgentQuestionResponse = {
		outcome: 'answered',
		answers: [
			{ questionId: 'mode', optionIds: ['cpu'] },
			{ questionId: 'extras', optionIds: ['score', 'strike'], other: 'Responsive' },
		],
		note: 'Chalk font please',
	};

	test('parses the ask_question tool input', () => {
		assert.strictEqual(draft.title, 'Game setup');
		assert.deepStrictEqual(draft.questions.map(q => [q.id, q.multiple, q.options.length, q.allowOther]), [['mode', false, 2, true], ['extras', true, 2, true]]);
		assert.strictEqual(parseQuestionDraft({ questions: [] }), undefined);
		assert.strictEqual(parseQuestionDraft('nope'), undefined);
	});

	test('accepts Cursor\'s ask_question shape and fills missing ids', () => {
		const cursor = parseQuestionDraft({ toolCallId: 't', questions: [{ prompt: 'Color?', options: [{ label: 'Red' }, { label: 'Red' }], allowMultiple: true }] })!;
		assert.strictEqual(cursor.questions[0].id, 'q1');
		assert.strictEqual(cursor.questions[0].multiple, true);
		assert.notStrictEqual(cursor.questions[0].options[0].id, cursor.questions[0].options[1].id);
	});

	test('the Answers card joins multi-select picks and Other like Cursor', () => {
		assert.deepStrictEqual(answeredQuestions(draft, answered), [
			{ question: 'Who plays?', answer: 'Vs computer' },
			{ question: 'Which extras?', answer: 'Scoreboard, Win line, Responsive' },
		]);
		assert.deepStrictEqual(answeredQuestions(draft, { outcome: 'skipped', answers: [] }), []);
	});

	test('tool text carries every answer and the extra details', () => {
		const text = questionResponseText(draft, answered);
		assert.ok(text.includes('Who plays? → Vs computer'));
		assert.ok(text.includes('Which extras? → Scoreboard, Win line, Responsive'));
		assert.ok(text.includes('Additional details from the user: Chalk font please'));
		assert.ok(questionResponseText(draft, { outcome: 'skipped', answers: [] }).includes('skipped'));
	});

	test('Cursor extension result uses option ids and rides free text along', () => {
		const result = cursorAskQuestionResult(draft, answered);
		assert.deepStrictEqual(result, {
			outcome: {
				outcome: 'answered',
				answers: [
					{ questionId: 'mode', selectedOptionIds: ['cpu'] },
					{ questionId: 'extras', selectedOptionIds: ['score', 'strike', 'Other: Responsive', 'Additional details: Chalk font please'] },
				],
			},
		});
		assert.deepStrictEqual(cursorAskQuestionResult(draft, { outcome: 'cancelled', answers: [] }), { outcome: { outcome: 'cancelled' } });
	});

	test('reads claude-agent-acp\'s AskUserQuestion form and answers it', () => {
		const form = elicitationToQuestions({
			mode: 'form',
			message: 'Please answer the following questions.',
			requestedSchema: {
				type: 'object',
				properties: {
					question_0: { type: 'string', title: 'Mode', description: 'Who plays?', oneOf: [{ const: 'Two players', title: 'Two players' }, { const: 'Vs computer', title: 'Vs computer' }] },
					question_0_custom: { type: 'string', title: 'Other' },
					question_1: { type: 'array', description: 'Extras?', items: { anyOf: [{ const: 'Score', title: 'Score' }, { const: 'Undo', title: 'Undo' }] } },
					question_1_custom: { type: 'string', title: 'Other' },
				},
			},
		})!;
		assert.deepStrictEqual(form.questions.map(q => [q.id, q.prompt, q.multiple, q.allowOther, q.options.map(o => o.id)]), [
			['question_0', 'Who plays?', false, true, ['Two players', 'Vs computer']],
			['question_1', 'Extras?', true, true, ['Score', 'Undo']],
		]);
		const result = elicitationResult(form, {
			outcome: 'answered',
			answers: [{ questionId: 'question_0', optionIds: ['Vs computer'] }, { questionId: 'question_1', optionIds: ['Undo'], other: 'Hints' }],
			note: 'Fast please',
		});
		assert.deepStrictEqual(result, { action: 'accept', content: { question_0: 'Vs computer', question_1: ['Undo'], question_1_custom: 'Hints\nFast please' } });
		assert.deepStrictEqual(elicitationResult(form, { outcome: 'skipped', answers: [] }), { action: 'decline' });
	});

	test('a dismissed tray lets every wire carry on; a stop still cancels', () => {
		const dismissed: IAgentQuestionResponse = { outcome: 'cancelled', dismissed: true, answers: [] };
		const stopped: IAgentQuestionResponse = { outcome: 'cancelled', answers: [] };
		assert.ok(questionResponseText(draft, dismissed).startsWith('The user dismissed the questions.'));
		const cursor = cursorAskQuestionResult(draft, dismissed).outcome;
		assert.strictEqual(cursor.outcome, 'skipped');
		assert.ok(cursor.outcome === 'skipped' && cursor.reason?.includes('dismissed'));
		assert.deepStrictEqual(cursorAskQuestionResult(draft, stopped), { outcome: { outcome: 'cancelled' } });
		// claude-agent-acp aborts the tool call (and the turn) on cancel; decline lets the model go on.
		assert.deepStrictEqual(elicitationResult(draft, dismissed), { action: 'decline' });
		assert.deepStrictEqual(elicitationResult(draft, stopped), { action: 'cancel' });
	});

	test('files attached to an answer reach the agent as saved paths on every wire', () => {
		const withFiles: IAgentQuestionResponse = {
			outcome: 'answered',
			answers: [
				{ questionId: 'mode', optionIds: ['cpu'], attachments: [{ kind: 'image', name: 'board.png', size: 2048, path: '/att/1.png' }] },
				// A file alone is an answer.
				{ questionId: 'extras', optionIds: [], attachments: [{ kind: 'file', name: 'spec.pdf', size: 2.1 * 1024 * 1024, mime: 'application/pdf', path: '/att/2.pdf' }] },
			],
		};
		const text = questionResponseText(draft, withFiles);
		assert.ok(text.includes('- Who plays? → Vs computer\n  [Image "board.png" is saved at: /att/1.png]'), text);
		assert.ok(text.includes('- Which extras? → (see the attached files)\n  [File "spec.pdf" (PDF, 2.1 MB) is saved at: /att/2.pdf]'), text);

		const card = answeredQuestions(draft, withFiles);
		assert.deepStrictEqual(card.map(item => [item.question, item.answer, item.attachments?.map(file => file.name)]), [
			['Who plays?', 'Vs computer', ['board.png']],
			['Which extras?', '', ['spec.pdf']],
		]);

		const cursor = cursorAskQuestionResult(draft, withFiles).outcome;
		assert.ok(cursor.outcome === 'answered');
		assert.deepStrictEqual(cursor.answers[1].selectedOptionIds, ['[File "spec.pdf" (PDF, 2.1 MB) is saved at: /att/2.pdf]']);

		const form = elicitationToQuestions({
			mode: 'form',
			message: 'Pick a board',
			requestedSchema: { type: 'object', properties: { question_0: { type: 'string', oneOf: [{ const: 'A', title: 'A' }] }, question_0_custom: { type: 'string' } } },
		})!;
		assert.deepStrictEqual(elicitationResult(form, { outcome: 'answered', answers: [{ questionId: 'question_0', optionIds: [], attachments: [{ kind: 'image', name: 'b.png', size: 1, path: '/att/b.png' }] }] }), {
			action: 'accept',
			content: { question_0_custom: '[Image "b.png" is saved at: /att/b.png]' },
		});
	});

	test('leaves forms with free-form fields to the agent', () => {
		assert.strictEqual(elicitationToQuestions({ mode: 'form', message: 'Token?', requestedSchema: { type: 'object', properties: { token: { type: 'string' } } } }), undefined);
		assert.strictEqual(elicitationToQuestions({ mode: 'url', url: 'https://x' }), undefined);
	});

	test('an option is recommended by its field or by a "(Recommended)" label, which the label loses', () => {
		const parsed = parseQuestionDraft({ questions: [{ id: 'db', prompt: 'Database?', options: [{ id: 'pg', label: 'Postgres' }, { id: 'lite', label: 'SQLite (Recommended)' }, { id: 'my', label: 'MySQL', recommended: true }, { id: 'none', label: '(recommended)' }] }] })!;
		assert.deepStrictEqual(parsed.questions[0].options, [{ id: 'pg', label: 'Postgres' }, { id: 'lite', label: 'SQLite', recommended: true }, { id: 'my', label: 'MySQL', recommended: true }, { id: 'none', label: '(recommended)' }]);
		assert.deepStrictEqual(displayOptions(parsed.questions[0]).map(option => option.id), ['lite', 'my', 'pg', 'none']);
		assert.strictEqual(displayOptions(draft.questions[0]), draft.questions[0].options, 'no pick: the order as written');
		// Claude's AskUserQuestion marks its pick in the title; the answer still goes back by the option's own value.
		const form = elicitationToQuestions({ mode: 'form', message: 'Layout?', requestedSchema: { type: 'object', properties: { layout: { type: 'string', oneOf: [{ const: 'List', title: 'List' }, { const: 'Grid (Recommended)', title: 'Grid (Recommended)' }] } } } })!;
		assert.deepStrictEqual(form.questions[0].options, [{ id: 'List', label: 'List' }, { id: 'Grid (Recommended)', label: 'Grid', recommended: true }]);
		assert.strictEqual(questionResponseText(parsed, { outcome: 'answered', answers: [{ questionId: 'db', optionIds: ['lite'] }] }), 'The user answered:\n- Database? → SQLite');
	});
});
