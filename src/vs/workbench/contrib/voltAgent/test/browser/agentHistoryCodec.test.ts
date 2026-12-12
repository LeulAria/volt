/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { placeMessageMentions } from '../../browser/composer/agentMentionImages.js';
import { mentionIconClasses } from '../../browser/composer/agentMentions.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { AgentHistoryCodec, assistantSummary, summaryProse } from '../../browser/history/agentHistoryCodec.js';
import type { IAgentAssistantMessage, IAgentUserMessage } from '../../browser/editor/agentEditor.js';

function codec(): AgentHistoryCodec {
	return new AgentHistoryCodec({
		putAttachment: async () => 'attachment:none',
		getAttachment: async () => undefined,
		attachmentResource: () => undefined,
	} as unknown as IAgentHistoryService);
}

/** Through the history log and back: JSON, as the log stores it. */
function viaLog<T>(value: T): unknown {
	return JSON.parse(JSON.stringify(value));
}

suite('Agent history codec', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('a finished reply keeps its thoughts and their timing after a reload', async () => {
		const reply: IAgentAssistantMessage = {
			kind: 'agent',
			id: 'turn-1',
			title: '',
			steps: [],
			segments: [
				{ kind: 'thought', text: 'Checking the config first.', startedAt: 1_000, updatedAt: 5_000 },
				{ kind: 'text', text: 'Done.' },
			],
			blockState: {},
			startedAt: 900,
			endedAt: 6_000,
		};
		const stored = viaLog(await codec().freezeAssistant(reply));
		const thawed = await codec().thawAssistant(stored, true);
		assert.deepStrictEqual(thawed?.segments, reply.segments);
	});

	test('a proof card on a reply comes back as a proof card after a reload', async () => {
		const reply: IAgentAssistantMessage = {
			kind: 'agent',
			id: 'turn-proof',
			title: '',
			steps: [],
			segments: [
				{ kind: 'block', block: { id: 'visual-aaaaaaaajson', type: 'visual', status: 'complete', kind: 'proof', title: 'Checkout with a code', ref: 'volt-attachment:aaaaaaaa.json' } },
				{ kind: 'text', text: 'The discount applies.' },
			],
			blockState: {},
			startedAt: 900,
			endedAt: 6_000,
		};
		const stored = viaLog(await codec().freezeAssistant(reply));
		const thawed = await codec().thawAssistant(stored, true);
		assert.deepStrictEqual(thawed?.segments, reply.segments);
	});

	test('a cited quote round-trips with its source and comment', async () => {
		const user: IAgentUserMessage = {
			kind: 'user',
			id: 'turn-2',
			text: 'Why this? "uses a cache" ',
			mentions: [{
				kind: 'selection',
				label: '"uses a cache"',
				value: '```chat_selection\n```',
				citation: { agentId: 'chat-1', messageId: 'turn-1', quote: 'uses a cache', prefix: 'It ', suffix: ' so', start: 3, comment: 'Which one?' },
			}],
		};
		const stored = viaLog(await codec().freezeUser(user));
		const thawed = await codec().thawUser(stored);
		assert.deepStrictEqual(thawed?.mentions?.[0].citation, user.mentions![0].citation);
	});

	test('a media reference round-trips as a chip: its label in the text, the agent\'s reference and the file behind it', async () => {
		const label = `03_stamps.mp4 ${String.fromCharCode(0xb7)} 0:07.50${String.fromCharCode(0x2013)}0:11.20`;
		const user: IAgentUserMessage = {
			kind: 'user',
			id: 'turn-4',
			text: `${label} make this part slower`,
			mentions: [{
				kind: 'media',
				label,
				value: 'In /tmp/ad.voltstudio, clip clip-e0fdae ("03_stamps.mp4", 0:07.50-0:11.20 on Scenes):',
				resource: URI.file('/tmp/ad.voltstudio'),
			}],
		};
		const stored = viaLog(await codec().freezeUser(user));
		const thawed = await codec().thawUser(stored);
		const mention = thawed?.mentions?.[0];
		assert.strictEqual(mention?.kind, 'media');
		assert.strictEqual(mention?.label, label);
		assert.strictEqual(mention?.value, user.mentions![0].value);
		assert.strictEqual(mention?.resource?.toString(), URI.file('/tmp/ad.voltstudio').toString());
		// The sent message shows the chip over its label, never the reference.
		const { text, placed } = placeMessageMentions(thawed!.text, thawed!.mentions);
		assert.strictEqual(text, user.text);
		assert.deepStrictEqual(placed.map(item => [item.index, item.mention.kind]), [[0, 'media']]);
		// A Studio project by the Studio's icon, a video by the camera.
		assert.ok(mentionIconClasses(mention!, undefined!, undefined!).includes('studio'));
		assert.ok(!mentionIconClasses({ kind: 'media', resource: URI.file('/tmp/take.mp4') }, undefined!, undefined!).includes('studio'));
	});

	test('an image pasted into a steering message is stored by reference and comes back with its bytes', async () => {
		const bytes = new Uint8Array([137, 80, 78, 71]);
		const attachments = new Map<string, { bytes: Uint8Array; mime: string }>();
		const history = {
			putAttachment: async (data: Uint8Array, mime: string) => {
				attachments.set('attachment:shot', { bytes: data, mime });
				return 'attachment:shot';
			},
			getAttachment: async (ref: string) => attachments.get(ref),
			attachmentResource: () => undefined,
		} as unknown as IAgentHistoryService;
		const reply: IAgentAssistantMessage = {
			kind: 'agent',
			id: 'turn-3',
			title: '',
			steps: [],
			segments: [{ kind: 'text', text: 'Working.' }],
			blockState: {},
			steers: [
				{ text: 'like this image.png', at: 1, mentions: [{ kind: 'image', label: 'image.png', image: { id: 'img-1', mime: 'image/png', bytes, name: 'image.png' } }] },
				{ text: 'and keep going', at: 1 },
			],
		};
		const stored = viaLog(await new AgentHistoryCodec(history).freezeAssistant(reply)) as { steers: { mentions?: { image?: { ref?: string; bytes?: unknown } }[] }[] };
		assert.strictEqual(stored.steers[0].mentions?.[0].image?.ref, 'attachment:shot');
		assert.strictEqual(stored.steers[0].mentions?.[0].image?.bytes, undefined, 'no bytes in the log');
		const thawed = await new AgentHistoryCodec(history).thawAssistant(stored, true);
		assert.deepStrictEqual(thawed?.steers?.map(steer => steer.text), ['like this image.png', 'and keep going']);
		assert.deepStrictEqual(Array.from(thawed?.steers?.[0].mentions?.[0].image?.bytes ?? []), Array.from(bytes));
		assert.strictEqual(thawed?.steers?.[1].mentions, undefined);
	});

	test('a reply\'s summary is the agent\'s own words: its latest line while it works, its final message once done', () => {
		const reply = (extra: Partial<IAgentAssistantMessage>): IAgentAssistantMessage => ({ kind: 'agent', title: '', steps: [], segments: [], blockState: {}, ...extra });
		const edit = { kind: 'activity' as const, item: { kind: 'edit', label: 'Edited', path: '/p/login.ts' } as never };
		const live = reply({
			activity: { status: 'Editing login.ts', expanded: false, streaming: true, items: [] },
			segments: [{ kind: 'text', text: 'I\'ll read the code first.\n\nNow the **fix** in `login.ts`.' }, edit],
		});
		assert.strictEqual(assistantSummary(live, ''), 'Now the fix in login.ts.');
		assert.strictEqual(assistantSummary(reply({ activity: { status: 'Running tests', expanded: false, streaming: true, items: [] } }), ''), 'Running tests', 'nothing said yet: the live status');
		const done = reply({ outcome: 'done', segments: [{ kind: 'text', text: 'Looking.' }, edit, { kind: 'text', text: '## Done\n\nFixed the [login bug](https://x.test/1).\n\n```ts\nconst a = 1;\n```\n\n- Tests pass' }] });
		assert.strictEqual(assistantSummary(done, ''), 'Done \u00b7 Fixed the login bug. \u00b7 Tests pass');
		assert.strictEqual(assistantSummary(reply({ outcome: 'done', segments: [edit] }), ''), 'Edited login.ts', 'no prose: the files it touched');
		assert.strictEqual(assistantSummary(reply({ outcome: 'failed', failure: { message: 'Connection reset' }, segments: [{ kind: 'text', text: 'Hm.' }] }), ''), 'Connection reset');
		assert.strictEqual(summaryProse('| a | b |\n|---|---|'), undefined);
	});
});
