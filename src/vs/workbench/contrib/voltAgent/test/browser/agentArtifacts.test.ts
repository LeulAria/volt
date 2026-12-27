/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Emitter } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IVoltArtifact, IVoltArtifactCapture, IVoltArtifactStore, IVoltArtifactVersion } from '../../../../../platform/voltArtifacts/common/voltArtifacts.js';
import { IVoltGitService } from '../../../../../platform/voltGit/common/voltGit.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { IVoltEvent, IVoltEventEnvelope } from '../../../../services/voltRuntime/common/events.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { IAgentRuntimeService } from '../../../../services/voltRuntime/common/runtime.js';
import { IVoltSessionContextService } from '../../../../services/voltRuntime/common/sessionContext.js';
import { artifactFolder, groupArtifacts, versionDescription, versionsNewestFirst } from '../../browser/artifacts/agentArtifactModel.js';
import { AgentArtifactTracker, VOLT_ARTIFACTS_ENABLED_SETTING } from '../../browser/artifacts/agentArtifactTracker.js';
import { IAgentCheckpoint, IAgentCheckpointService, IAgentSnapshotChange } from '../../browser/review/agentCheckpointService.js';

function artifact(path: string, updatedAt = 1, versions: Partial<IVoltArtifactVersion>[] = [{}]): IVoltArtifact {
	const name = path.slice(path.lastIndexOf('/') + 1);
	const list = versions.map((version, index) => ({ id: `${path}#${index + 1}`, artifactId: path, versionNumber: index + 1, fileName: name, storagePath: '', mimeType: '', size: 1, contentHash: '', createdAt: updatedAt, origin: 'agent' as const, ...version }));
	const kind = name.endsWith('.png') ? 'image' as const : name.endsWith('.xlsx') ? 'spreadsheet' as const : 'document' as const;
	return { id: path, name, kind, mimeType: '', originalPath: path, ...(path.startsWith('/p/') ? { rootPath: '/p' } : {}), currentVersionId: list[list.length - 1].id, createdAt: 1, updatedAt, versions: list };
}

suite('Agent artifacts: list', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const outline = (groups: ReturnType<typeof groupArtifacts>) => groups.map(group => `${group.label ?? '-'}: ${group.artifacts.map(item => item.name).join(', ')}`);
	const all = [artifact('/p/README.md', 1), artifact('/p/docs/reports/b.pdf', 5), artifact('/p/docs/reports/a.xlsx', 2), artifact('/p/art/c.png', 9), artifact('/Users/me/Desktop/Deck.pdf', 3)];

	test('by folder, newest first: the project\'s own files come last', () => {
		assert.deepStrictEqual(outline(groupArtifacts(all, 'folder', 'modified', '/Users/me')), ['art: c.png', 'docs/reports: b.pdf, a.xlsx', '~/Desktop: Deck.pdf', '-: README.md']);
		assert.deepStrictEqual(outline(groupArtifacts(all, 'folder', 'name', '/Users/me')), ['~/Desktop: Deck.pdf', 'art: c.png', 'docs/reports: a.xlsx, b.pdf', '-: README.md']);
	});

	test('by type, and flat', () => {
		assert.deepStrictEqual(outline(groupArtifacts(all, 'type', 'name')), ['Documents: b.pdf, Deck.pdf, README.md', 'Spreadsheets: a.xlsx', 'Images: c.png']);
		assert.deepStrictEqual(outline(groupArtifacts(all, 'none', 'type')), ['-: README.md, b.pdf, Deck.pdf, a.xlsx, c.png']);
		assert.deepStrictEqual(groupArtifacts([], 'none', 'name'), []);
	});

	test('a folder whose name starts like the project\'s is not in it', () => {
		assert.strictEqual(artifactFolder({ ...artifact('/p/a.md'), originalPath: '/project/a.md' }, undefined), '/project');
	});

	test('versions say how they came to be, newest first', () => {
		const item = artifact('/p/a.pdf', 1, [{ origin: 'original' }, { changeDescription: 'Shorter intro' }, { origin: 'external' }, { origin: 'restore', restoredFrom: 2 }]);
		assert.deepStrictEqual(versionsNewestFirst(item).map(version => versionDescription(item, version)), ['Restored from v2', 'Edited outside the chat', 'Shorter intro', 'Before the agent\'s changes']);
		assert.strictEqual(versionDescription(artifact('/p/a.pdf'), artifact('/p/a.pdf').versions[0]), 'Initial generation');
	});
});

suite('Agent artifacts: finding what a turn made', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	let events: Emitter<IVoltEventEnvelope>;
	let captured: IVoltArtifactCapture[];
	let reconciled: string[];
	let released: string[];
	let known: IVoltArtifact[];
	let changed: string[];
	let changedOutside: string[];
	let snapshot: Partial<IAgentSnapshotChange>[];
	let tracker: AgentArtifactTracker;
	let configuration: TestConfigurationService;

	setup(() => {
		events = disposables.add(new Emitter());
		captured = [];
		reconciled = [];
		released = [];
		known = [];
		changed = [];
		changedOutside = [];
		snapshot = [];
		configuration = new TestConfigurationService();
		const checkpointsChanged = disposables.add(new Emitter<string>());
		tracker = disposables.add(new AgentArtifactTracker(
			{ onDidEmit: events.event, workingFolder: () => '/p' } as unknown as IAgentRuntimeService,
			{
				list: async () => known,
				capture: async request => {
					captured.push(request);
					return undefined;
				},
				reconcile: async root => { reconciled.push(root); },
				changedUnder: async () => changed,
				changedAmong: async paths => paths.filter(path => changedOutside.includes(path)),
				hold: async path => `held:${path}`,
				release: async copies => { released.push(...copies); },
			} as Partial<IVoltArtifactStore> as IVoltArtifactStore,
			{ rootFor: () => URI.file('/p') } as unknown as IVoltSessionContextService,
			{ readTranscript: async () => ({ turns: [{ user: { turn: 'm7', text: 'add a price table' } }] }) } as unknown as IAgentHistoryService,
			{
				onDidChange: checkpointsChanged.event,
				getCheckpoints: () => [{ turnId: 'm7', running: false } as IAgentCheckpoint],
				getChanges: async () => snapshot as IAgentSnapshotChange[],
			} as Partial<IAgentCheckpointService> as IAgentCheckpointService,
			{ readBlob: async (request: { sha: string }) => VSBuffer.fromString(`blob ${request.sha}`) } as unknown as IVoltGitService,
			{ resolvedUserHome: URI.file('/Users/me') } as unknown as IPathService,
			configuration,
			new NullLogService(),
		));
	});

	const emit = (event: IVoltEvent, sessionId = 'agent-1') => events.fire({ seq: 0, runId: 'r', sessionId, timestamp: 0, event });
	async function turn(...during: IVoltEvent[]): Promise<IVoltArtifactCapture[]> {
		emit({ type: 'run.start', runId: 'r', mode: 'agent' as never });
		during.forEach(event => emit(event));
		emit({ type: 'run.end', runId: 'r', reason: 'done' });
		await tracker.whenIdle();
		return captured;
	}
	const shell = (input: string): IVoltEvent => ({ type: 'tool.start', callId: 'c', name: 'Bash', kind: 'execute', input });

	test('a file a script wrote is stored with its chat, message and request', async () => {
		changed = ['/p/out.pdf'];
		assert.deepStrictEqual(await turn(shell('python3 make.py')), [{
			path: '/p/out.pdf', rootPath: '/p', origin: 'agent', sessionId: 'agent-1', messageId: 'm7', changeDescription: 'Add a price table', before: undefined,
		}]);
		assert.deepStrictEqual(reconciled, ['/p']);
	});

	test('a turn that made nothing stores nothing', async () => {
		changed = ['/p/src/index.ts'];
		assert.deepStrictEqual(await turn(shell('npm test')), []);
	});

	test('what the file held before comes from the turn\'s checkpoint', async () => {
		changed = ['/p/plan.md'];
		snapshot = [{ uri: URI.file('/p/plan.md'), path: 'plan.md', kind: 'modified', oldBlob: 'abc', repoRoot: '/p', turnId: 'm7' }];
		const [capture] = await turn(shell('cat > plan.md'));
		assert.deepStrictEqual(capture.before, { base64: 'YmxvYiBhYmM=' });
	});

	test('a file the checkpoint saw appear had nothing before', async () => {
		changed = ['/p/plan.md'];
		snapshot = [{ uri: URI.file('/p/plan.md'), path: 'plan.md', kind: 'added', newBlob: 'abc', repoRoot: '/p', turnId: 'm7' }];
		assert.strictEqual((await turn(shell('cat > plan.md')))[0].before, undefined);
	});

	test('a file git ignores is held before the tool that names it runs', async () => {
		changed = ['/p/renders/demo.mp4'];
		const [capture] = await turn(shell('ffmpeg -i a.mov renders/demo.mp4'));
		assert.deepStrictEqual(capture.before, { path: 'held:/p/renders/demo.mp4' });
		assert.deepStrictEqual(released.sort(), ['held:/p/a.mov', 'held:/p/renders/demo.mp4']);
	});

	test('an artifact with a history needs no copy of what it held', async () => {
		changed = ['/p/demo.mp4'];
		known = [artifact('/p/demo.mp4')];
		assert.strictEqual((await turn(shell('ffmpeg demo.mp4')))[0].before, undefined);
	});

	test('a file left outside the project is found by its name; scratch files only when handed over', async () => {
		changedOutside = ['/Users/me/Desktop/Deck.pdf', '/tmp/shot.png', '/tmp/final.png'];
		const captures = await turn(shell('make --out ~/Desktop/Deck.pdf && cp x /tmp/shot.png && cp y /tmp/final.png'), { type: 'text.delta', id: 't', delta: 'The picture is /tmp/final.png' });
		assert.deepStrictEqual(captures.map(capture => [capture.path, capture.rootPath]).sort(), [['/Users/me/Desktop/Deck.pdf', undefined], ['/tmp/final.png', undefined]]);
	});

	test('what a tool reports it wrote is found in folders the scan leaves out', async () => {
		const wrote = (path: string): IVoltEvent => ({ type: 'file.change', uri: URI.file(path), kind: 'create', existed: false });
		changedOutside = ['/p/.build/deck/deck.pdf', '/p/.build/deck/slides/01.png', '/p/.build/deck/present/index.html', '/p/src/index.html', '/p/report.html'];
		const captures = await turn(
			wrote('/p/.build/deck/deck.pdf'), wrote('/p/.build/deck/slides/01.png'),
			{ type: 'host.tool', name: 'motion_render', args: { kind: 'site' }, text: 'Wrote /p/.build/deck/present: index.html, the kit and 2 files the page names.' }, wrote('/p/.build/deck/present/index.html'),
			// Code of the project, and a page the reply hands over.
			wrote('/p/src/index.html'), wrote('/p/report.html'), { type: 'text.delta', id: 't', delta: 'The numbers are in report.html and index.ts' });
		assert.deepStrictEqual(captures.map(capture => capture.path).sort(), ['/p/.build/deck/deck.pdf', '/p/.build/deck/present/index.html', '/p/.build/deck/slides/01.png', '/p/report.html']);
		assert.ok(captures.every(capture => capture.rootPath === '/p'));
	});

	test('an artifact in a temporary folder gets its next version, whatever the reply says', async () => {
		changedOutside = ['/tmp/Deck.pptx'];
		known = [artifact('/private/tmp/Deck.pptx')];
		assert.deepStrictEqual((await turn(shell('edit "/tmp/Deck.pptx"'), { type: 'text.delta', id: 't', delta: 'The title is larger.' })).map(capture => capture.path), ['/tmp/Deck.pptx']);
	});

	test('a version keeps how it was made, from the tool that wrote it', async () => {
		changed = ['/p/film.mp4'];
		const captures = await turn({ type: 'host.tool', name: 'motion_render', args: { kind: 'video' }, text: 'Wrote /p/film.mp4: 1920x1080.\nFrom /p/film.html.\nChecked: nothing to fix.' });
		assert.deepStrictEqual(captures.map(capture => capture.made), [{ tool: 'motion_render', source: '/p/film.html', facts: ['1920x1080'], checked: true, problems: [] }]);
	});

	test('a harness subagent\'s work belongs to the chat that ran it', async () => {
		changed = ['/p/dist/report.pdf'];
		assert.strictEqual((await turn({ type: 'subagent.event', childId: 'x', event: shell('render dist/report.pdf') })).length, 1);
	});

	test('a file another running chat speaks of is left to it', async () => {
		changed = ['/p/theirs.pdf', '/p/mine.pdf'];
		emit({ type: 'run.start', runId: 'other', mode: 'agent' as never }, 'agent-2');
		emit(shell('make theirs.pdf'), 'agent-2');
		assert.deepStrictEqual((await turn()).map(capture => capture.path), ['/p/mine.pdf']);
	});

	test('nothing is looked at when it is turned off', async () => {
		await configuration.setUserConfiguration(VOLT_ARTIFACTS_ENABLED_SETTING, false);
		changed = ['/p/out.pdf'];
		assert.deepStrictEqual([await turn(), reconciled], [[], []]);
	});
});
