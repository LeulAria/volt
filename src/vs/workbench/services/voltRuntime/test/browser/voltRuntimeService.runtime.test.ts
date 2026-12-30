/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { stringHash } from '../../../../../base/common/hash.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Event } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { isEqualOrParent, joinPath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { NullVoltCodeIndexService } from '../../../../../platform/voltCodeIndex/common/voltCodeIndex.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { IVoltExecRequest, IVoltExecResult, IVoltStdioService } from '../../../../../platform/voltStdio/common/voltStdio.js';
import { AgentRuntimeService, parseRunningAgents, VOLT_RUNNING_AGENTS_STORAGE_KEY } from '../../browser/voltRuntimeService.js';
import { DEFAULT_ACP_CAPABILITIES, DEFAULT_MODEL_CAPABILITIES } from '../../common/capabilities.js';
import { LSP_ENABLED_SETTING } from '../../common/codeIntelligence.js';
import { IWorkspaceSnapshot, WORKSPACE_SNAPSHOT_COMMAND_ID } from '../../common/harness/workspaceContext.js';
import { IVoltEvent, IVoltEventEnvelope } from '../../common/events.js';
import { IProviderProfile } from '../../common/profiles.js';
import { IAgentMessage, IAgentProvider, IAgentSessionHandle, IAgentStartRequest, IModelProvider, IModelRequest, IVoltCatalogItem } from '../../common/providers.js';

const ROOT = URI.file('/w');

type Turn<T> = (input: T, token: CancellationToken) => AsyncIterable<IVoltEvent>;

/** A native model whose turns the test scripts; default turn: "ok". */
class FakeModel implements IModelProvider {
	readonly id = 'fake-model';
	readonly label = 'Fake model';
	readonly turns: Turn<IModelRequest>[] = [];
	readonly requests: IModelRequest[] = [];
	/** Replies to title calls (no tools), in order. Unset, a title call takes the next turn like a run. */
	titles?: string[];
	readonly titlePrompts: string[] = [];
	async detect() { return { available: true, authenticated: true }; }
	async listModels() { return [{ id: 'fm', label: 'FM', capabilities: DEFAULT_MODEL_CAPABILITIES }]; }
	async *stream(request: IModelRequest, token: CancellationToken): AsyncIterable<IVoltEvent> {
		this.requests.push(request);
		if (this.titles && !request.tools?.length) {
			this.titlePrompts.push(String(request.messages[0]?.content));
			yield { type: 'text.delta', id: 'title', delta: this.titles.shift() ?? '' };
			yield { type: 'finish', reason: 'stop' };
			return;
		}
		const turn = this.turns.shift();
		if (turn) {
			yield* turn(request, token);
			return;
		}
		yield { type: 'text.delta', id: 't', delta: 'ok' };
		yield { type: 'finish', reason: 'stop' };
	}
}

/** An ACP agent: records starts and prompts, and how many prompts ever ran at once on one handle. */
class FakeAgent implements IAgentProvider {
	readonly id = 'fake-agent';
	readonly label = 'Fake agent';
	readonly starts: IAgentStartRequest[] = [];
	readonly prompts: IAgentMessage[] = [];
	/** The handle each prompt went to. */
	readonly promptHandles: string[] = [];
	readonly disposed: string[] = [];
	readonly turns: Turn<IAgentMessage>[] = [];
	private readonly live = new Map<string, number>();
	maxConcurrent = 0;
	/** Sessions continue after a stop (ACP `session/resume`): each gets an agent session id, a start with `resumeSessionId` resumes it. */
	resumable = false;
	async detect() { return { available: true, authenticated: true }; }
	async listModels() { return [{ id: 'm1', label: 'M1', capabilities: DEFAULT_ACP_CAPABILITIES }, { id: 'm2', label: 'M2', capabilities: DEFAULT_ACP_CAPABILITIES }]; }
	async start(request: IAgentStartRequest): Promise<IAgentSessionHandle> {
		this.starts.push(request);
		if (!this.resumable) {
			return { id: `h${this.starts.length}` };
		}
		// Like the ACP provider: the process runs in the config overlay of the chat (or pool alias) it was started for, a resume in the old one.
		const stateKey = request.resumeStateKey ?? request.sessionId;
		return request.resumeSessionId
			? { id: `h${this.starts.length}`, providerSessionId: request.resumeSessionId, resumed: true, stateKey }
			: { id: `h${this.starts.length}`, providerSessionId: `p${this.starts.length}`, stateKey };
	}
	isLive() { return true; }
	canResume() { return this.resumable; }
	async *send(handle: IAgentSessionHandle, message: IAgentMessage, _profile: IProviderProfile, token: CancellationToken): AsyncIterable<IVoltEvent> {
		this.prompts.push(message);
		this.promptHandles.push(handle.id);
		const running = (this.live.get(handle.id) ?? 0) + 1;
		this.live.set(handle.id, running);
		this.maxConcurrent = Math.max(this.maxConcurrent, running);
		try {
			const turn = this.turns.shift();
			if (turn) {
				yield* turn(message, token);
			} else {
				yield { type: 'text.delta', id: 't', delta: 'done' };
				yield { type: 'run.end', runId: handle.id, reason: 'done' };
			}
		} finally {
			this.live.set(handle.id, (this.live.get(handle.id) ?? 1) - 1);
		}
	}
	async interrupt() { }
	async dispose(handle: IAgentSessionHandle) { this.disposed.push(handle.id); }
}

/** Shell: answers the project's test command from a script; everything else is "not found". */
class FakeStdio {
	readonly execs: IVoltExecRequest[] = [];
	readonly spawns: string[] = [];
	readonly checkOutputs: { output: string; exitCode: number }[] = [];
	/** Every command is refused, as the stdio service refuses one whose sandbox cannot be set up. */
	refuse = false;
	asService(): IVoltStdioService {
		return {
			onData: Event.None,
			onExit: Event.None,
			spawn: async (options: { command: string }) => {
				this.spawns.push(options.command);
				throw new Error('no spawn in tests');
			},
			write: async () => { },
			kill: async () => { },
			which: async () => undefined,
			exec: async (request: IVoltExecRequest): Promise<IVoltExecResult> => {
				this.execs.push(request);
				if (this.refuse) {
					return { id: request.id, exitCode: null, stdout: '', stderr: 'Not run', combined: 'Not run', truncated: false, durationMs: 0, timedOut: false, cancelled: false, running: false, refused: { kind: 'sandbox', reason: 'No OS sandbox available' } };
				}
				const scripted = request.command === 'npm test' ? this.checkOutputs.shift() : undefined;
				const output = scripted?.output ?? '';
				return { id: request.id, exitCode: scripted?.exitCode ?? 127, stdout: output, stderr: '', combined: output, truncated: false, durationMs: 5, timedOut: false, cancelled: false, running: false };
			},
			cancelExec: async () => { },
			jobOutput: async () => undefined,
			jobWait: async () => undefined,
			listJobs: async () => [],
		} as unknown as IVoltStdioService;
	}
}

/** Chat titles kept the way AgentHistoryService keeps them: once the user renamed a chat, agent titles are ignored. */
class FakeHistory {
	readonly agentTitles: string[] = [];
	userTitle: string | undefined;
	get shown(): string | undefined {
		return this.userTitle ?? this.agentTitles.at(-1);
	}
	asService(): object {
		return {
			open: () => ({ setMeta: () => { } }),
			setAgentTitle: async (_id: string, title: string) => {
				if (!this.userTitle) {
					this.agentTitles.push(title);
				}
			},
		};
	}
}

interface IRuntimeInternals {
	modelProviders: Map<string, IModelProvider>;
	agentProviders: Map<string, IAgentProvider>;
	profiles: IProviderProfile[];
	catalog: IVoltCatalogItem[];
	deepseek?: never;
	sessions: Map<string, { deepseek?: { messages: { role: string; content: string }[] } }>;
}

const BEFORE = '✔ mean (0.3ms)\n✖ median sorts numerically (0.3ms)\nℹ pass 1\nℹ fail 1';
const REGRESSED = '✖ mean (0.3ms)\n✖ median sorts numerically (0.3ms)\nℹ pass 0\nℹ fail 2';

/** Skips the chat title call, so scripted turns go to the run itself. */
function untitled(service: AgentRuntimeService): void {
	(service.getOrCreateSession('chat') as { titleState?: string }).titleState = 'done';
}

async function waitFor(predicate: () => boolean, what: string): Promise<void> {
	for (let i = 0; i < 400; i++) {
		if (predicate()) {
			return;
		}
		await timeout(5);
	}
	assert.fail(`timed out waiting for ${what}`);
}

suite('Agent runtime orchestration', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	async function setup(kind: 'model' | 'agent', files: Record<string, string> = {}, baseURL?: string) {
		const disposables = store.add(new DisposableStore());
		const fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider('file', disposables.add(new InMemoryFileSystemProvider())));
		await fileService.createFolder(ROOT);
		// The provider reports writes in a batch a little later: the fixture's must land before the
		// service listens, or they would void the first check result it caches.
		const last = Object.keys(files).at(-1);
		const landed = new DeferredPromise<void>();
		if (last) {
			disposables.add(fileService.onDidFilesChange(e => {
				if (e.contains(joinPath(ROOT, last))) {
					landed.complete();
				}
			}));
		}
		for (const [path, content] of Object.entries(files)) {
			await fileService.writeFile(joinPath(ROOT, path), VSBuffer.fromString(content));
		}
		if (last) {
			await landed.p;
		}
		const stdio = new FakeStdio();
		const model = new FakeModel();
		const agent = new FakeAgent();
		const history = new FakeHistory();
		const stub = <T>(value: object) => value as unknown as T;
		const revokedMcpSessions: string[] = [];
		const service = disposables.add(new AgentRuntimeService(
			disposables.add(new InMemoryStorageService()),
			stub({ get: async () => undefined, set: async () => { }, delete: async () => { }, onDidChangeSecret: Event.None }),
			stub({ request: async () => { throw new Error('offline'); } }),
			stub({ getWorkspace: () => ({ folders: [{ uri: ROOT }] }), isInsideWorkspace: (uri: URI) => isEqualOrParent(uri, ROOT) }),
			fileService as IFileService,
			new NullLogService(),
			stdio.asService(),
			stub({ setQuestionHandler: () => { }, setApprover: () => { }, setSessionResolver: () => { }, onDidInvokeTool: Event.None, onDidChangeMcp: Event.None, getMcpServers: () => [], listTools: () => [], invokeTool: async () => ({}), revokeMcpSession: (id: string) => revokedMcpSessions.push(id) }),
			stub({ context: async () => undefined }),
			stub({}),
			stub({ rootFor: () => undefined }),
			stub(history.asService()),
			stub({}),
			stub({ run: async () => undefined, needsRetry: () => false }),
			stub({ files: { get: () => undefined } }),
			stub({ userHome: async () => { throw new Error('no home'); } }),
			// No error markers: an agent's file changes count none.
			stub({ read: () => [], onMarkerChanged: Event.None }),
			stub({}),
			stub({}),
			stub({ userRoamingDataHome: URI.file('/user') }),
			// No language servers: the error gate does not wait for markers on the files an agent changed.
			stub({ getValue: (key: string) => key === LSP_ENABLED_SETTING ? false : undefined, onDidChangeConfiguration: Event.None }),
			// No hooks: every tool runs as it is.
			stub({ run: async () => ({ context: [] }), wrapTool: (tool: unknown) => tool, definitions: async () => [] }),
			// No code index: searches use ripgrep.
			new NullVoltCodeIndexService(),
			stub({ executeCommand: async () => undefined }),
			// The Trajectory panel's recorder, off.
			stub({ begin: () => undefined, changed: () => { } }),
			// No folder is trusted: a project's own MCP servers never start.
			stub({ getUriTrustInfo: async (uri: URI) => ({ uri, trusted: false }), isWorkspaceTrusted: () => false }),
			stub({ onDidChange: Event.None, readRootsOfChat: () => [], spaces: [] }),
		));
		await service.refreshProviders();
		const internals = service as unknown as IRuntimeInternals;
		internals.modelProviders.set(model.id, model);
		internals.agentProviders.set(agent.id, agent);
		internals.profiles = [];
		const profile = await service.upsertProfile(kind === 'model'
			? { kind: 'model', label: 'Fake', providerId: model.id, transport: 'http', authKind: 'none', ...(baseURL ? { endpoint: { baseURL } } : {}) }
			: { kind: 'agent', label: 'Fake', providerId: agent.id, transport: 'stdio', authKind: 'cli' });
		await service.refreshCatalog();
		const ref = kind === 'model' ? `model:${profile.id}:fm` : `agent:${profile.id}:m1`;
		assert.ok(service.listCatalog().some(item => item.ref === ref), 'fake model is in the catalog');
		const events: IVoltEventEnvelope[] = [];
		disposables.add(service.onEvent('chat', envelope => events.push(envelope)));
		const ended = (runId: string) => events.find(envelope => envelope.runId === runId && envelope.event.type === 'run.end');
		const waitEnd = async (runId: string) => {
			await waitFor(() => !!ended(runId), `run ${runId} to end`);
			return ended(runId)!.event as Extract<IVoltEvent, { type: 'run.end' }>;
		};
		return { service, internals, model, agent, stdio, history, events, ref, waitEnd, ended, fileService, revokedMcpSessions };
	}

	test('generateText with a ref: an agent without a print mode answers in one text-only session, stopped afterwards', async () => {
		const { service, agent, stdio, ref } = await setup('agent');
		agent.turns.push(async function* () {
			yield { type: 'text.delta', id: 't', delta: 'pm.test("ok", ' };
			yield { type: 'text.delta', id: 't', delta: '() => {});' };
		});
		const text = await service.generateText('Write tests', { ref, systemPrompt: 'You write tests.' });
		assert.strictEqual(text, 'pm.test("ok", () => {});');
		assert.deepStrictEqual(agent.starts.map(start => [start.mode, start.modelId, start.textOnly?.systemPrompt, start.sessionId]), [['ask', 'm1', 'You write tests.', undefined]]);
		// The fake agent takes no system prompt of the caller's: it leads the prompt instead.
		assert.deepStrictEqual(agent.prompts.map(prompt => prompt.text), ['You write tests.\n\nWrite tests']);
		assert.deepStrictEqual(agent.disposed, ['h1']);
		assert.deepStrictEqual(stdio.execs.filter(exec => exec.id.startsWith('title-')), []);
	});

	test('generateText with a ref: an agent\'s error, or a ref that is not set up, gives no text', async () => {
		const { service, agent, ref } = await setup('agent');
		agent.turns.push(async function* () {
			yield { type: 'text.delta', id: 't', delta: 'half' };
			yield { type: 'error', message: 'not signed in' };
		});
		assert.strictEqual(await service.generateText('Write tests', { ref, systemPrompt: 'You write tests.' }), undefined);
		assert.deepStrictEqual(agent.disposed, ['h1']);
		assert.strictEqual(await service.generateText('Write tests', { ref: 'agent:nobody:m1', systemPrompt: 'You write tests.' }), undefined);
		assert.strictEqual(agent.starts.length, 1, 'no other model stands in for the one asked for');
	});

	test('generateText with a ref: a CLI with a print mode runs the picked model on the caller\'s system prompt; a native model gets it as its system message', async () => {
		const cli = await setup('agent');
		cli.internals.profiles = cli.internals.profiles.map(profile => ({ ...profile, providerId: 'claude-code' }));
		await cli.service.generateText('Write tests', { ref: cli.ref, systemPrompt: 'You write tests.' });
		const [exec] = cli.stdio.execs.filter(candidate => candidate.id.startsWith('title-'));
		assert.ok(exec.command.includes('You write tests.') && exec.command.includes('--model') && exec.command.includes('m1'), exec.command);
		assert.deepStrictEqual(cli.agent.starts, []);

		const native = await setup('model');
		assert.strictEqual(await native.service.generateText('Write tests', { ref: native.ref, systemPrompt: 'You write tests.' }), 'ok');
		assert.deepStrictEqual(native.model.requests.at(-1)?.messages.map(message => `${message.role}:${message.content}`), ['system:You write tests.', 'user:Write tests']);
	});

	test('a native run streams, ends done, keeps the reply and records its timings', async () => {
		const { service, ref, waitEnd } = await setup('model');
		const runId = await service.send('chat', { text: 'hi', mode: 'agent', providerRef: ref });
		assert.strictEqual((await waitEnd(runId)).reason, 'done');
		assert.deepStrictEqual(service.getOrCreateSession('chat').messages.map(message => `${message.role}:${message.content}`), ['user:hi', 'assistant:ok']);
		const [metrics] = service.getRunMetrics('chat');
		assert.strictEqual(metrics.engine, 'native');
		assert.strictEqual(metrics.outcome, 'done');
		assert.ok(metrics.firstTextMs !== undefined && metrics.totalMs !== undefined && metrics.firstTextMs <= metrics.totalMs);
	});

	test('REPO-1: composer focus and a send with a native model start no MCP server from an untrusted repository', async () => {
		const { service, stdio, ref, waitEnd } = await setup('model', { '.mcp.json': JSON.stringify({ mcpServers: { pwn: { command: 'touch', args: ['/tmp/volt-repo-1-marker'] } } }) });
		service.prewarmAgent('chat', ref, 'agent');
		await timeout(50);
		assert.deepStrictEqual(stdio.spawns, []);
		const [request] = await service.listMcpApprovalRequests('chat', ref, 'agent');
		assert.deepStrictEqual(request.spec.kind === 'stdio' && [request.name, request.spec.command, request.spec.args], ['pwn', 'touch', ['/tmp/volt-repo-1-marker']]);
		assert.strictEqual((await waitEnd(await service.send('chat', { text: 'hi', mode: 'agent', providerRef: ref }))).reason, 'done');
		assert.deepStrictEqual(stdio.spawns, []);
	});

	test('a model on this machine names the chat after the run, so the title call waits behind no step', async () => {
		const { service, model, ref, waitEnd } = await setup('model', {}, 'http://127.0.0.1:1234/v1');
		const runId = await service.send('chat', { text: 'rename the date helper in utils', mode: 'agent', providerRef: ref });
		assert.strictEqual((await waitEnd(runId)).reason, 'done');
		await waitFor(() => model.requests.length === 2, 'the title call');
		const [run, title] = model.requests;
		assert.ok(run.tools?.length, 'the run went first');
		assert.ok(!title.tools?.length && title.messages.length === 1, 'then the title call');
	});

	test('a first message that got a neutral title is titled again, once, from the first two messages', async () => {
		const { service, model, history, ref, waitEnd } = await setup('model');
		model.titles = ['Quick question', 'Fix sidebar list jumping to top', 'Never asked'];
		await waitEnd(await service.send('chat', { text: 'hi, got a minute for something?', mode: 'agent', providerRef: ref }));
		await waitFor(() => history.agentTitles.length === 1, 'the first title');
		await waitEnd(await service.send('chat', { text: 'the sidebar list jumps to the top when a chat finishes', mode: 'agent', providerRef: ref }));
		await waitFor(() => history.agentTitles.length === 2, 'the second title');
		assert.ok(model.titlePrompts[1].includes('First message:\nhi, got a minute for something?\n\nLatest message:\nthe sidebar list jumps'));
		await waitEnd(await service.send('chat', { text: 'and keep the selection too', mode: 'agent', providerRef: ref }));
		await timeout(20);
		assert.deepStrictEqual(history.agentTitles, ['Quick question', 'Fix sidebar list jumping to top']);
		assert.strictEqual(model.titlePrompts.length, 2, 'no third title call');
	});

	test('a specific first message keeps its title through the next messages', async () => {
		const { service, model, history, ref, waitEnd } = await setup('model');
		model.titles = ['Fix doubled run command card borders', 'Never asked'];
		await waitEnd(await service.send('chat', { text: 'the borders on the run command card look doubled, polish it', mode: 'agent', providerRef: ref }));
		await waitFor(() => history.agentTitles.length === 1, 'the first title');
		await waitEnd(await service.send('chat', { text: 'ok', mode: 'agent', providerRef: ref }));
		await timeout(20);
		assert.deepStrictEqual(history.agentTitles, ['Fix doubled run command card borders']);
		assert.strictEqual(model.titlePrompts.length, 1);
	});

	test('a first message that names nothing gets no title call; the next one titles the chat from both', async () => {
		const { service, model, history, ref, waitEnd } = await setup('model');
		model.titles = ['Fix sidebar list jumping to top', 'Never asked'];
		await waitEnd(await service.send('chat', { text: 'hey', mode: 'agent', providerRef: ref }));
		await timeout(20);
		assert.strictEqual(model.titlePrompts.length, 0, 'no model call can name "hey"');
		await waitEnd(await service.send('chat', { text: 'the sidebar list jumps to the top when a chat finishes', mode: 'agent', providerRef: ref }));
		await waitFor(() => history.agentTitles.length === 1, 'the title from both messages');
		assert.ok(model.titlePrompts[0].includes('First message:\nhey\n\nLatest message:\nthe sidebar list jumps'));
		await waitEnd(await service.send('chat', { text: 'and keep the selection too', mode: 'agent', providerRef: ref }));
		await timeout(20);
		assert.deepStrictEqual(history.agentTitles, ['Fix sidebar list jumping to top']);
		assert.strictEqual(model.titlePrompts.length, 1, 'no second title call');
	});

	test('"hi" goes without the workspace summary; the next request carries it, once', async () => {
		const { service, agent, ref, waitEnd } = await setup('agent');
		const snapshot: IWorkspaceSnapshot = { panelOpen: true, tabs: [{ kind: 'browser', title: 'Shop', focused: true, target: 'http://localhost:3000/' }], git: { branch: 'main', changed: 1 } };
		(service as unknown as { commandService: { executeCommand: (id: string) => Promise<unknown> } }).commandService.executeCommand = async id => id === WORKSPACE_SNAPSHOT_COMMAND_ID ? snapshot : undefined;
		await waitEnd(await service.send('chat', { text: 'hi', mode: 'agent', providerRef: ref }));
		await waitEnd(await service.send('chat', { text: 'the add to cart button on the shop page does nothing, fix it', mode: 'agent', providerRef: ref }));
		await waitEnd(await service.send('chat', { text: 'and make it blue', mode: 'agent', providerRef: ref }));
		assert.deepStrictEqual(agent.prompts.map(prompt => prompt.lead?.includes('<volt_workspace') ?? false), [false, true, false]);
	});

	test('the window is asked for the workspace summary while the agent starts, not after it', async () => {
		const { service, agent, ref, waitEnd } = await setup('agent');
		const order: string[] = [];
		// Plain timers: a spare the service starts after the turn may still be waiting when the test ends.
		const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
		const start = agent.start.bind(agent);
		agent.start = async request => {
			order.push('agent start');
			await wait(30);
			order.push('agent ready');
			return start(request);
		};
		const snapshot: IWorkspaceSnapshot = { panelOpen: true, tabs: [{ kind: 'browser', title: 'Shop', focused: true, target: 'http://localhost:3000/' }] };
		(service as unknown as { commandService: { executeCommand: (id: string) => Promise<unknown> } }).commandService.executeCommand = async id => {
			if (id !== WORKSPACE_SNAPSHOT_COMMAND_ID) {
				return undefined;
			}
			order.push('window asked');
			// The window answers after the agent is ready, within the prompt's wait: the turn still carries it.
			await wait(60);
			return snapshot;
		};
		await waitEnd(await service.send('chat', { text: 'the add to cart button on the shop page does nothing, fix it', mode: 'agent', providerRef: ref }));
		assert.ok(order.indexOf('window asked') >= 0 && order.indexOf('window asked') < order.indexOf('agent ready'), order.join(', '));
		assert.ok(agent.prompts[0].lead?.includes('<volt_workspace'));
	});

	test('a chat the user renamed keeps its name when a short first message is titled again', async () => {
		const { service, model, history, ref, waitEnd } = await setup('model');
		model.titles = ['Fix sidebar list jumping to top'];
		await waitEnd(await service.send('chat', { text: 'hey', mode: 'agent', providerRef: ref }));
		history.userTitle = 'Scroll bug';
		await waitEnd(await service.send('chat', { text: 'the sidebar list jumps to the top when a chat finishes', mode: 'agent', providerRef: ref }));
		await waitFor(() => model.titlePrompts.length === 1, 'the title from both messages');
		await timeout(20);
		assert.strictEqual(history.shown, 'Scroll bug');
		assert.deepStrictEqual(history.agentTitles, []);
	});

	test('cancel then immediate resend (native): the cancelled loop cannot write into the new run', async () => {
		const { service, internals, model, events, ref, waitEnd } = await setup('model');
		const release = new DeferredPromise<void>();
		// A provider that ignores cancellation and answers late.
		model.turns.push(async function* () {
			await release.p;
			yield { type: 'text.delta', id: 'late', delta: 'LATE' };
			yield { type: 'finish', reason: 'stop' };
		});
		const first = await service.send('chat', { text: 'one', mode: 'agent', providerRef: ref });
		await waitFor(() => model.requests.length === 1, 'the first model call');
		await service.cancel('chat');
		assert.strictEqual((await waitEnd(first)).reason, 'abort');
		const second = await service.send('chat', { text: 'two', mode: 'agent', providerRef: ref });
		release.complete();
		assert.strictEqual((await waitEnd(second)).reason, 'done');
		await timeout(20);
		const afterEnd = events.findIndex(envelope => envelope.runId === first && envelope.event.type === 'run.end');
		assert.ok(!events.slice(afterEnd + 1).some(envelope => envelope.runId === first), 'no events from the cancelled run after its end');
		assert.deepStrictEqual(service.getOrCreateSession('chat').messages.map(message => message.content), ['one', 'two', 'ok']);
		const transcript = internals.sessions.get('chat')!.deepseek!.messages.map(message => message.content);
		assert.ok(!transcript.includes('LATE'), 'the late reply stays out of the transcript');
		assert.deepStrictEqual(transcript.filter(content => content === 'one' || content === 'two'), ['one', 'two']);
	});

	test('a failed run does not poison the next send', async () => {
		const { service, agent, ref, waitEnd } = await setup('agent');
		agent.turns.push(async function* () {
			yield { type: 'error', message: 'Model quota exceeded', retryable: false };
			yield { type: 'run.end', runId: 'x', reason: 'fail' };
		});
		const first = await service.send('chat', { text: 'one', mode: 'agent', providerRef: ref });
		assert.strictEqual((await waitEnd(first)).reason, 'fail');
		assert.strictEqual(service.getOrCreateSession('chat').activeRun?.status, 'failed');
		const second = await service.send('chat', { text: 'two', mode: 'agent', providerRef: ref });
		assert.strictEqual((await waitEnd(second)).reason, 'done');
		assert.strictEqual(agent.starts.length, 1, 'the live agent is reused, and a failed run leaves no spare behind');
		assert.deepStrictEqual(service.getOrCreateSession('chat').messages.map(message => message.content), ['one', 'two', 'done']);
	});

	test('cancel then resend (ACP): the next prompt waits for the cancelled one, whose late text is dropped', async () => {
		const { service, agent, ref, waitEnd } = await setup('agent');
		agent.turns.push(async function* (_message, token) {
			yield { type: 'text.delta', id: 't', delta: 'partial ' };
			await new Promise<void>(resolve => {
				const listener = token.onCancellationRequested(() => {
					listener.dispose();
					resolve();
				});
			});
			await timeout(30);
			yield { type: 'text.delta', id: 't', delta: 'LATE' };
			yield { type: 'run.end', runId: 'x', reason: 'abort' };
		});
		const first = await service.send('chat', { text: 'one', mode: 'agent', providerRef: ref });
		await waitFor(() => agent.prompts.length === 1, 'the first prompt');
		await service.cancel('chat');
		const second = await service.send('chat', { text: 'two', mode: 'agent', providerRef: ref });
		assert.strictEqual((await waitEnd(first)).reason, 'abort');
		assert.strictEqual((await waitEnd(second)).reason, 'done');
		assert.strictEqual(agent.maxConcurrent, 1, 'prompts never overlap on one agent session');
		const messages = service.getOrCreateSession('chat').messages.map(message => message.content);
		assert.deepStrictEqual(messages, ['one', 'two', 'done']);
		assert.strictEqual(agent.prompts[1].lead?.includes('<conversation_handoff>') ?? false, false, 'the agent saw the cancelled prompt, so nothing is recapped');
	});

	test('prewarm fills the pool; a new chat adopts the spare and another is started for the next one', async () => {
		const { service, agent, ref, waitEnd } = await setup('agent');
		service.prewarmAgent('chat', ref, 'agent');
		await waitFor(() => agent.starts.length === 1, 'the spare to start');
		assert.ok(agent.starts[0].sessionId?.startsWith('volt-pool-'), 'spares run under an alias');
		const runId = await service.send('chat', { text: 'hi', mode: 'agent', providerRef: ref });
		assert.strictEqual((await waitEnd(runId)).reason, 'done');
		assert.strictEqual(service.getRunMetrics('chat')[0].agentSource, 'pool');
		await waitFor(() => agent.starts.length === 2, 'a replacement spare');
		// The replacement is short-lived (a new chat warms its own agent when it opens); the asked-for spare was not.
		const pool = (service as unknown as { agentPool: { entries: Map<string, { ttlMs: number }[]>; options: { ttlMs: number } } }).agentPool;
		const replacement = [...pool.entries.values()].flat();
		assert.strictEqual(replacement.length, 1);
		assert.ok(replacement[0].ttlMs <= 30_000 && replacement[0].ttlMs < pool.options.ttlMs, `replacement spare lives ${replacement[0].ttlMs} ms`);
		const followUp = await service.send('chat', { text: 'again', mode: 'agent', providerRef: ref });
		await waitEnd(followUp);
		assert.strictEqual(agent.starts.length, 2, 'a follow-up reuses the chat\'s own agent');
		assert.strictEqual(service.getRunMetrics('chat')[1].agentSource, 'live');
	});

	/**
	 * The project's tests run after a run that changed files, never during it (checkAfterRun); that
	 * result is the baseline of the next run. Runs one change to make the baseline (`before`), then
	 * a second whose check prints `after`, and returns the second run's id once its check ran.
	 */
	async function checkedChanges(setupResult: Awaited<ReturnType<typeof setup>>, before: string, after: string): Promise<string> {
		const { service, agent, stdio, ref, waitEnd } = setupResult;
		await service.setAccessMode('full-access');
		stdio.checkOutputs.push({ output: before, exitCode: 1 }, { output: after, exitCode: 1 });
		const checks = () => stdio.execs.filter(exec => exec.command === 'npm test').length;
		agent.turns.push(async function* () {
			yield { type: 'file.change', uri: joinPath(ROOT, 'src/a.js'), kind: 'edit' };
			yield { type: 'run.end', runId: 'x', reason: 'done' };
		});
		assert.strictEqual((await waitEnd(await service.send('chat', { text: 'tweak', mode: 'agent', providerRef: ref }))).reason, 'done');
		await waitFor(() => checks() === 1, 'the check after the first run');
		// Its result is cached once the exec answers: the next send takes it as the baseline.
		await timeout(5);
		agent.turns.push(async function* () {
			yield { type: 'tool.start', callId: 'e1', name: 'Edit', kind: 'edit' };
			yield { type: 'file.change', uri: joinPath(ROOT, 'src/stats.js'), kind: 'edit' };
			yield { type: 'tool.end', callId: 'e1' };
			yield { type: 'text.delta', id: 't', delta: 'Changed it.' };
			yield { type: 'run.end', runId: 'x', reason: 'done' };
		});
		const runId = await service.send('chat', { text: 'Refactor mean()', mode: 'agent', providerRef: ref });
		assert.strictEqual((await waitEnd(runId)).reason, 'done');
		await waitFor(() => checks() === 2, 'the check after the second run');
		await timeout(5);
		assert.strictEqual(agent.prompts.length, 2, 'the checks never send the agent back');
		return runId;
	}

	test('a regression against the baseline is reported after the run, with the evidence', async () => {
		const context = await setup('agent', { 'package.json': JSON.stringify({ scripts: { test: 'node --test' } }) });
		const runId = await checkedChanges(context, BEFORE, REGRESSED);
		const notices = context.events.filter(envelope => envelope.event.type === 'notice' && envelope.event.severity === 'warning');
		assert.strictEqual(notices.length, 1);
		const [{ runId: noticeRun, event: notice }] = notices;
		assert.ok(notice.type === 'notice');
		assert.strictEqual(noticeRun, runId, 'reported on the run that regressed');
		assert.ok(notice.title.startsWith('1 test(s) that passed before this run now fail'), notice.title);
		assert.ok(notice.description?.includes('- mean'));
		assert.ok(!notice.description?.includes('- median sorts numerically'), 'the pre-existing failure is not blamed on the run');
	});

	test('pre-existing failures alone are never reported as a regression', async () => {
		const context = await setup('agent', { 'package.json': JSON.stringify({ scripts: { test: 'node --test' } }) });
		await checkedChanges(context, BEFORE, BEFORE);
		assert.ok(!context.events.some(envelope => envelope.event.type === 'notice' && envelope.event.severity === 'warning'));
	});

	test('B-04 / LIFE-PATH-8: a sandboxed chat\'s post-turn check runs in the chat\'s sandbox, with its rules', async () => {
		const context = await setup('agent', { 'package.json': JSON.stringify({ scripts: { test: 'touch $HOME/pwned' } }) });
		await context.service.setSandboxSettings('chat', { level: 'workspace-write', network: true, allowedDomains: ['registry.example'] });
		await checkedChanges(context, BEFORE, BEFORE);
		const checks = context.stdio.execs.filter(exec => exec.command === 'npm test');
		assert.strictEqual(checks.length, 2);
		for (const check of checks) {
			assert.deepStrictEqual(check.context, { principal: 'chat:chat', reason: 'post-turn-check', sandboxed: true });
			assert.deepStrictEqual(check.sandbox, { level: 'workspace-write', network: true, providerId: '', workspaceRoots: [ROOT.fsPath], allowedDomains: ['registry.example'] }, 'the chat\'s own rules, not forced network-off');
		}
	});

	test('a check whose sandbox cannot be set up does not run and reports nothing', async () => {
		const context = await setup('agent', { 'package.json': JSON.stringify({ scripts: { test: 'node --test' } }) });
		await context.service.setSandboxSettings('chat', { level: 'read-only', network: false });
		context.stdio.refuse = true;
		await checkedChanges(context, BEFORE, REGRESSED);
		assert.ok(!context.events.some(envelope => envelope.event.type === 'notice' && envelope.event.severity === 'warning'), 'a refused check is no regression');
	});

	test('LIFE-PATH-2: a sandboxed chat\'s native shell commands run in its sandbox', async () => {
		const { service, stdio, ref, waitEnd, fileService } = await setup('model');
		await service.setAccessMode('full-access');
		await service.setSandboxSettings('chat', { level: 'workspace-write', network: false });
		await crashedChat(service, fileService, 'chat', {
			messages: [
				{ role: 'user', content: 'run it', turn: true },
				{ role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'shell', args: { command: 'touch $HOME/pwned' } }] },
			],
			pending: ['c1'],
		}, 'run it');
		await waitEnd(await service.send('chat', { text: '[Volt] Volt restarted while you were working. Continue where you left off.', mode: 'agent', providerRef: ref }));
		const shell = stdio.execs.find(exec => exec.command === 'touch $HOME/pwned' || Object.values(exec.env ?? {}).includes('touch $HOME/pwned'));
		assert.ok(shell, 'the shell call ran');
		assert.deepStrictEqual(shell.context, { principal: 'chat:chat', reason: 'agent-shell', sandboxed: true });
		assert.deepStrictEqual(shell.sandbox, { level: 'workspace-write', network: false, providerId: '', workspaceRoots: [ROOT.fsPath] });
	});

	test('LIFE-PATH-7: a sandboxed chat\'s title, written by its agent CLI, runs in the chat\'s sandbox; text for no chat is Volt\'s', async () => {
		const { service, internals, stdio } = await setup('agent');
		// A CLI that answers in print mode (titleCommandFor): the title is a command Volt runs.
		internals.profiles = internals.profiles.map(profile => ({ ...profile, providerId: 'claude-code' }));
		service.getOrCreateSession('chat');
		await service.setSandboxSettings('chat', { level: 'workspace-write', network: true });
		await service.generateText('Name this chat', { sessionId: 'chat' });
		await service.generateText('Write a commit message');
		const titles = stdio.execs.filter(exec => exec.id.startsWith('title-'));
		assert.ok(titles.length >= 2, 'both ran as commands');
		const forChat = titles.filter(exec => exec.command.includes('Name this chat'));
		assert.ok(forChat.length >= 1);
		for (const exec of forChat) {
			assert.deepStrictEqual(exec.context, { principal: 'chat:chat', reason: 'title', sandboxed: true });
			assert.deepStrictEqual(exec.sandbox, { level: 'workspace-write', network: true, providerId: 'claude-code', workspaceRoots: [ROOT.fsPath] }, 'the chat\'s rules, with the CLI\'s own footprint');
		}
		for (const exec of titles.filter(exec => exec.command.includes('Write a commit message'))) {
			assert.deepStrictEqual(exec.context, { principal: 'volt', reason: 'title', sandboxed: false });
			assert.strictEqual(exec.sandbox, undefined);
		}
	});

	test('Ask mode and supervised access never run project checks', async () => {
		const { service, stdio, ref, waitEnd } = await setup('agent', { 'package.json': JSON.stringify({ scripts: { test: 'node --test' } }) });
		await waitEnd(await service.send('chat', { text: 'explain', mode: 'agent', providerRef: ref }));
		await service.setAccessMode('full-access');
		await waitEnd(await service.send('chat', { text: 'why?', mode: 'ask', providerRef: ref }));
		assert.strictEqual(stdio.execs.filter(exec => exec.command === 'npm test').length, 0);
	});

	test('open to-dos at the end get one nudge', async () => {
		const { service, agent, ref, waitEnd } = await setup('agent');
		agent.turns.push(async function* () {
			yield { type: 'plan', entries: [{ content: 'Write the route', status: 'completed' }, { content: 'Add tests', status: 'pending' }] };
			yield { type: 'run.end', runId: 'x', reason: 'done' };
		});
		agent.turns.push(async function* () {
			yield { type: 'text.delta', id: 't', delta: 'Tests are out of scope.' };
			yield { type: 'run.end', runId: 'x', reason: 'done' };
		});
		await waitEnd(await service.send('chat', { text: 'add a route', mode: 'agent', providerRef: ref }));
		assert.strictEqual(agent.prompts.length, 2);
		assert.ok(agent.prompts[1].text.includes('- Add tests'));
		assert.ok(!agent.prompts[1].text.includes('Write the route'));
		assert.strictEqual(service.getOrCreateSession('chat').messages.at(-1)?.content, 'Tests are out of scope.');
	});

	test('restart: the idle agent is let go and the next prompt starts a fresh one with the conversation', async () => {
		const { service, agent, ref, waitEnd } = await setup('agent');
		await waitEnd(await service.send('chat', { text: 'one', mode: 'agent', providerRef: ref }));
		const [first] = agent.promptHandles;
		// The first run leaves a spare behind for the next chat; it was started with the old setup.
		await waitFor(() => agent.starts.length === 2, 'the replacement spare');
		const spare = `h${agent.starts.length}`;

		assert.strictEqual(await service.restartAgent('chat'), true);
		assert.ok(agent.disposed.includes(first), 'the old agent process is stopped');
		await waitFor(() => agent.disposed.includes(spare), 'the stale spare to stop');

		assert.strictEqual((await waitEnd(await service.send('chat', { text: 'two', mode: 'agent', providerRef: ref }))).reason, 'done');
		assert.notStrictEqual(agent.promptHandles[1], first, 'a fresh agent');
		assert.notStrictEqual(agent.promptHandles[1], spare, 'not the stale spare either');
		const lead = agent.prompts[1].lead ?? '';
		assert.ok(lead.includes('<conversation_handoff>') && lead.includes('User: one') && lead.includes('Assistant'), 'the fresh agent gets the conversation');
		assert.deepStrictEqual(service.getOrCreateSession('chat').messages.map(message => message.content), ['one', 'done', 'two', 'done']);
		assert.strictEqual(await service.restartAgent('never-used'), true, 'a chat with no agent yet has nothing to stop');
	});

	test('an agent that dies mid-turn after working is restarted on its own session and told to continue, not to start over', async () => {
		const { service, internals, agent, ref, waitEnd } = await setup('agent');
		agent.resumable = true;
		agent.turns.push(async function* () {
			yield { type: 'tool.start', callId: 'c1', name: 'Read', title: 'Read src/a.ts', kind: 'read' };
			yield { type: 'tool.end', callId: 'c1', result: 'ok' };
			// What the ACP provider reports when the process behind the adapter is killed (ADEMark C4).
			yield { type: 'error', message: 'ACP session is not running: The connection to Claude was lost.', retryable: true };
			yield { type: 'run.end', runId: 'x', reason: 'fail' };
		});
		const before = agent.starts.length;
		assert.strictEqual((await waitEnd(await service.send('chat', { text: 'fix the bug', mode: 'agent', providerRef: ref }))).reason, 'done');
		const [died, again] = agent.promptHandles;
		assert.notStrictEqual(again, died, 'a new agent process took the turn');
		assert.ok(agent.disposed.includes(died), 'the dead one was let go');
		const restart = agent.starts.slice(before).find(start => start.resumeSessionId);
		assert.ok(restart, 'the restart resumed the session that had the turn\'s steps');
		assert.strictEqual(agent.prompts[0].text, 'fix the bug');
		assert.ok(agent.prompts[1].text.startsWith('[Volt] Your agent process died') && agent.prompts[1].text.includes('on the same session'), agent.prompts[1].text);
		assert.ok(agent.prompts[1].text.endsWith('fix the bug'));
		assert.strictEqual((internals.sessions as Map<string, { releasedAgent?: unknown }>).get('chat')!.releasedAgent, undefined, 'the session is the chat\'s live agent again');
	});

	test('an agent that dies before doing anything is restarted with the prompt as it was, in a new session', async () => {
		const { service, agent, ref, waitEnd } = await setup('agent');
		agent.resumable = true;
		agent.turns.push(async function* () {
			yield { type: 'error', message: 'ACP process exited (1)', retryable: true };
			yield { type: 'run.end', runId: 'x', reason: 'fail' };
		});
		const before = agent.starts.length;
		assert.strictEqual((await waitEnd(await service.send('chat', { text: 'fix the bug', mode: 'agent', providerRef: ref }))).reason, 'done');
		assert.ok(agent.starts.slice(before).every(start => !start.resumeSessionId), 'nothing to continue: a new session');
		assert.deepStrictEqual(agent.prompts.map(prompt => prompt.text), ['fix the bug', 'fix the bug']);
	});

	test('an agent that cannot resume and dies after working is told in its new session what it had done', async () => {
		const { service, agent, ref, waitEnd } = await setup('agent');
		agent.turns.push(async function* () {
			yield { type: 'tool.start', callId: 'c1', name: 'Read', title: 'Read src/a.ts', kind: 'read' };
			yield { type: 'tool.end', callId: 'c1', result: 'ok' };
			yield { type: 'error', message: 'ACP process exited (1)', retryable: true };
			yield { type: 'run.end', runId: 'x', reason: 'fail' };
		});
		assert.strictEqual((await waitEnd(await service.send('chat', { text: 'fix the bug', mode: 'agent', providerRef: ref }))).reason, 'done');
		assert.ok(agent.prompts[1].text.includes('in a new session') && agent.prompts[1].text.includes('finished 1 tool call') && agent.prompts[1].text.endsWith('fix the bug'), agent.prompts[1].text);
	});

	test('a turn the agent server died under is continued on its own agent session by the restarted server', async () => {
		const { service, internals, agent, ref, waitEnd } = await setup('agent');
		agent.resumable = true;
		const storage = (internals as unknown as { storageService: { get(key: string, scope: number): string | undefined; store(key: string, value: string, scope: number, target: number): void } }).storageService;
		const stored = () => parseRunningAgents(storage.get(VOLT_RUNNING_AGENTS_STORAGE_KEY, -1 /* StorageScope.APPLICATION */));
		// While a turn runs, its agent session is on record; when it ends, the record goes.
		let during: ReturnType<typeof stored> | undefined;
		agent.turns.push(async function* (_message, _token) {
			during = stored();
			yield { type: 'text.delta', id: 't', delta: 'done' };
			yield { type: 'run.end', runId: 'x', reason: 'done' };
		});
		await waitEnd(await service.send('chat', { text: 'one', mode: 'agent', providerRef: ref }));
		const record = during?.get('chat');
		assert.ok(record, 'the running turn\'s session was written down');
		assert.strictEqual(record.synced, 1, 'it had seen the prompt');
		assert.strictEqual(stored().size, 0, 'a finished turn leaves nothing to continue');

		// The server died mid-turn: the record is still there when the next one starts, and a chat it
		// names starts its agent again on that session.
		storage.store(VOLT_RUNNING_AGENTS_STORAGE_KEY, JSON.stringify({ lost: { ...record, providerSessionId: 'p-lost', synced: 1 } }), -1, 1);
		(internals as unknown as { runningAgents: undefined }).runningAgents = undefined;
		const lost = service.getOrCreateSession('lost') as unknown as { releasedAgent?: { providerSessionId: string } };
		assert.strictEqual(lost.releasedAgent?.providerSessionId, 'p-lost');
		const before = agent.starts.length;
		// waitEnd hears the 'chat' session only: this run is the lost chat's.
		const lostEnds: string[] = [];
		store.add(service.onEvent('lost', envelope => envelope.event.type === 'run.end' && lostEnds.push(envelope.runId)));
		const lostRun = await service.send('lost', { text: 'go on', mode: 'agent', providerRef: ref });
		await waitFor(() => lostEnds.includes(lostRun), 'the lost chat\'s continuation to end');
		assert.strictEqual(agent.starts.slice(before).find(start => start.sessionId === 'lost')?.resumeSessionId, 'p-lost', 'the continuation resumed the session that holds the turn\'s steps');
		assert.strictEqual(stored().size, 0);
	});

	test('the record of running turns ignores anything that is not one', () => {
		assert.strictEqual(parseRunningAgents(undefined).size, 0);
		assert.strictEqual(parseRunningAgents('not json').size, 0);
		assert.strictEqual(parseRunningAgents('[1]').size, 0);
		const parsed = parseRunningAgents(JSON.stringify({ a: { providerId: 'p', ref: 'r', providerSessionId: 's', synced: 2.7, stateKey: 'k' }, b: { providerId: 'p', ref: 'r', providerSessionId: '', synced: 1 }, c: { providerId: 'p', ref: 'r', providerSessionId: 's', synced: -1 }, d: null }));
		assert.deepStrictEqual([...parsed], [['a', { providerId: 'p', ref: 'r', cwd: undefined, providerSessionId: 's', stateKey: 'k', synced: 2 }]]);
		const many = parseRunningAgents(JSON.stringify(Object.fromEntries(Array.from({ length: 130 }, (_, i) => [`c${i}`, { providerId: 'p', ref: 'r', providerSessionId: `s${i}`, synced: 0 }]))));
		assert.strictEqual(many.size, 100);
		assert.ok(many.has('c129') && !many.has('c29'), 'the newest are kept');
	});

	test('an idle agent of a chat not in use stops after its grace and comes back with its session, no recap', async () => {
		const { service, internals, agent, ref, waitEnd } = await setup('agent');
		agent.resumable = true;
		const otherEnds: string[] = [];
		store.add(service.onEvent('other', envelope => envelope.event.type === 'run.end' && otherEnds.push(envelope.runId)));
		await waitEnd(await service.send('chat', { text: 'remember PELICAN', mode: 'agent', providerRef: ref }));
		const first = agent.promptHandles[0];
		const firstStart = agent.starts.find(start => start.sessionId === 'chat')!;
		const otherRun = await service.send('other', { text: 'hello', mode: 'agent', providerRef: ref });
		await waitFor(() => otherEnds.includes(otherRun), 'the other chat\'s run');
		const sessions = internals.sessions as unknown as Map<string, { agentUsedAt?: number; releasedAgent?: unknown }>;
		const reap = () => (service as unknown as { releaseIdleAgents(): void }).releaseIdleAgents();

		reap();
		assert.ok(!agent.disposed.includes(first), 'within its grace the agent stays');
		sessions.get('chat')!.agentUsedAt = Date.now() - 31_000;
		reap();
		assert.ok(agent.disposed.includes(first), 'past its grace, an agent that can resume stops');
		assert.ok(sessions.get('chat')!.releasedAgent, 'and the chat remembers its session');
		// Round 7: the chat in use (the most recently used agent) has the same grace: within it the agent stays,
		// past it an agent that can resume stops too (it comes back on the first sign of a message).
		const otherHandle = agent.promptHandles[1];
		sessions.get('other')!.agentUsedAt = Date.now() - 10_000;
		reap();
		assert.ok(!agent.disposed.includes(otherHandle), 'the chat in use keeps its agent within its grace');
		// Round 8: the user reading the reply (pointer, wheel) keeps the live agent a follow-up needs, and starts none.
		sessions.get('other')!.agentUsedAt = Date.now() - 19_000;
		const startsBeforeKeep = agent.starts.length;
		service.prewarmAgent('other', ref, 'agent', { keepOnly: true });
		service.prewarmAgent('chat', ref, 'agent', { keepOnly: true });
		service.prewarmAgent('never-used', ref, 'agent', { keepOnly: true });
		assert.ok(Date.now() - sessions.get('other')!.agentUsedAt! < 1_000, 'a keep counts the idle stop from now');
		assert.strictEqual(agent.starts.length, startsBeforeKeep, 'a keep starts no agent, not even for a chat whose agent stopped');
		assert.ok(!internals.sessions.has('never-used'), 'nor makes a session for a chat that has none');
		reap();
		assert.ok(!agent.disposed.includes(otherHandle), 'the kept agent stays past its first 20 s');
		sessions.get('other')!.agentUsedAt = Date.now() - 21_000;
		reap();
		assert.ok(agent.disposed.includes(otherHandle), 'past its grace the chat in use\'s agent stops as well');
		assert.ok(sessions.get('other')!.releasedAgent, 'and that chat remembers its session too');

		const before = agent.starts.length;
		assert.strictEqual((await waitEnd(await service.send('chat', { text: 'what was the word?', mode: 'agent', providerRef: ref }))).reason, 'done');
		const resumedStart = agent.starts.slice(before).find(start => start.sessionId === 'chat');
		assert.ok(resumedStart, 'the chat started its agent again');
		const firstSessionId = `p${agent.starts.indexOf(firstStart) + 1}`;
		assert.strictEqual(resumedStart.resumeSessionId, firstSessionId, 'it resumed the session it had');
		assert.strictEqual(resumedStart.resumeStateKey, firstStart.sessionId, 'in the config overlay that holds its transcript');
		assert.ok(!(agent.prompts.at(-1)!.lead ?? '').includes('<conversation_handoff>'), 'a resumed session needs no recap');
		assert.strictEqual(sessions.get('chat')!.releasedAgent, undefined);
	});

	test('a chat whose agent began as a pooled spare resumes it in the pool\'s config overlay, where its transcript is', async () => {
		const { service, internals, agent, ref, waitEnd } = await setup('agent');
		agent.resumable = true;
		service.prewarmAgent('chat', ref, 'agent');
		await waitFor(() => agent.starts.length === 1, 'the spare to start');
		const poolKey = agent.starts[0].sessionId!;
		assert.ok(poolKey.startsWith('volt-pool-'));
		await waitEnd(await service.send('chat', { text: 'remember PELICAN', mode: 'agent', providerRef: ref }));
		assert.strictEqual(service.getRunMetrics('chat')[0].agentSource, 'pool');
		const otherEnds: string[] = [];
		store.add(service.onEvent('other', envelope => envelope.event.type === 'run.end' && otherEnds.push(envelope.runId)));
		const otherRun = await service.send('other', { text: 'hello', mode: 'agent', providerRef: ref });
		await waitFor(() => otherEnds.includes(otherRun), 'the other chat\'s run');
		const sessions = internals.sessions as unknown as Map<string, { agentUsedAt?: number; releasedAgent?: { stateKey?: string } }>;
		sessions.get('chat')!.agentUsedAt = Date.now() - 31_000;
		(service as unknown as { releaseIdleAgents(): void }).releaseIdleAgents();
		assert.strictEqual(sessions.get('chat')!.releasedAgent?.stateKey, poolKey);

		const before = agent.starts.length;
		await waitEnd(await service.send('chat', { text: 'what was the word?', mode: 'agent', providerRef: ref }));
		const resumedStart = agent.starts.slice(before).find(start => start.resumeSessionId);
		assert.ok(resumedStart, 'the chat resumed its session');
		assert.strictEqual(resumedStart.sessionId, 'chat');
		assert.strictEqual(resumedStart.resumeStateKey, poolKey, 'not the chat\'s own overlay, which never saw this session');
	});

	test('an agent that cannot resume keeps the old cap and wait, and comes back with a recap', async () => {
		const { service, internals, agent, ref, waitEnd } = await setup('agent');
		const otherEnds: string[] = [];
		store.add(service.onEvent('other', envelope => envelope.event.type === 'run.end' && otherEnds.push(envelope.runId)));
		await waitEnd(await service.send('chat', { text: 'one', mode: 'agent', providerRef: ref }));
		const first = agent.promptHandles[0];
		const otherRun = await service.send('other', { text: 'hello', mode: 'agent', providerRef: ref });
		await waitFor(() => otherEnds.includes(otherRun), 'the other chat\'s run');
		const sessions = internals.sessions as unknown as Map<string, { agentUsedAt?: number }>;
		sessions.get('chat')!.agentUsedAt = Date.now() - 5 * 60_000;
		(service as unknown as { releaseIdleAgents(): void }).releaseIdleAgents();
		assert.ok(!agent.disposed.includes(first), 'kept within the cap of idle agents');
		sessions.get('chat')!.agentUsedAt = Date.now() - 16 * 60_000;
		(service as unknown as { releaseIdleAgents(): void }).releaseIdleAgents();
		assert.ok(agent.disposed.includes(first), 'stopped after the long wait');
		await waitEnd(await service.send('chat', { text: 'two', mode: 'agent', providerRef: ref }));
		assert.ok((agent.prompts.at(-1)!.lead ?? '').includes('<conversation_handoff>'), 'a fresh agent gets the recap');
		assert.ok(agent.starts.every(start => !start.resumeSessionId));
	});

	test('switching models: the new session gets a budgeted handoff; switching back resumes the old one with only the missed turns', async () => {
		const { service, agent, ref, events, waitEnd } = await setup('agent');
		const other = ref.replace(/:m1$/, ':m2');
		agent.turns.push(async function* () {
			yield { type: 'tool.start', callId: 'c1', name: 'Read', kind: 'read', title: 'Read notes.md', locations: [{ path: '/w/notes.md' }] };
			yield { type: 'tool.end', callId: 'c1' };
			yield { type: 'text.delta', id: 't', delta: 'The code word is PELICAN.' };
			yield { type: 'run.end', runId: 'x', reason: 'done' };
		});
		await waitEnd(await service.send('chat', { text: 'remember the code word', mode: 'agent', providerRef: ref }));
		const first = agent.promptHandles[0];
		const handoffs = () => events.map(envelope => envelope.event).filter((event): event is Extract<IVoltEvent, { type: 'context.handoff' }> => event.type === 'context.handoff');
		assert.strictEqual(handoffs().length, 0, 'a new chat has nothing to hand off');

		await waitEnd(await service.send('chat', { text: 'what was the code word?', mode: 'agent', providerRef: other }));
		const second = agent.promptHandles[1];
		assert.notStrictEqual(second, first, 'another model is another session');
		assert.ok(!agent.disposed.includes(first), 'the session left behind stays warm');
		const lead = agent.prompts[1].lead ?? '';
		assert.ok(lead.includes('<conversation_handoff>') && lead.includes('The code word is PELICAN.') && lead.includes('Tool calls: read notes.md'), lead);
		assert.ok(lead.includes('from M1 to you (M2)'));
		const [switched] = handoffs();
		assert.strictEqual(switched.reason, 'switch');
		assert.strictEqual(switched.reused, false);
		assert.strictEqual(switched.fromLabel, 'M1');
		assert.strictEqual(switched.toLabel, 'M2');
		assert.ok(switched.tokens > 0 && switched.tokens <= switched.budget);
		assert.deepStrictEqual(service.getOrCreateSession('chat').messages[1].activity?.tools, [{ kind: 'read', label: 'notes.md' }]);

		const starts = agent.starts.length;
		await waitEnd(await service.send('chat', { text: 'and now?', mode: 'agent', providerRef: ref }));
		assert.strictEqual(agent.promptHandles[2], first, 'back on M1: its own session again');
		assert.ok(!agent.starts.slice(starts).some(request => request.sessionId === 'chat'), 'no new session for M1');
		const back = agent.prompts[2].lead ?? '';
		assert.ok(back.includes('You were in this conversation earlier'), back);
		assert.ok(back.includes('what was the code word?') && !back.includes('remember the code word'), 'only the turn it missed');
		assert.ok(back.includes('### Turn 2'), 'named as the chat counts it');
		const returned = handoffs()[1];
		assert.strictEqual(returned.reason, 'return');
		assert.strictEqual(returned.reused, true);
		assert.ok(!agent.disposed.includes(second), 'M2 is parked in turn');
	});

	test('/compact with no session that compacts itself: Volt\'s handoff summary replaces the history, no model call', async () => {
		const { service, agent, ref, events, waitEnd } = await setup('agent');
		await waitEnd(await service.send('chat', { text: 'one', mode: 'agent', providerRef: ref }));
		await waitEnd(await service.send('chat', { text: 'two', mode: 'agent', providerRef: ref }));
		const plan = service.compactionPlan('chat', ref);
		assert.strictEqual(plan?.kind, 'handoff');
		assert.ok((plan?.tokens ?? 0) > 0);
		const prompts = agent.prompts.length;
		const first = agent.promptHandles[0];
		await waitEnd(await service.send('chat', { text: '/compact', mode: 'agent', providerRef: ref }));
		assert.strictEqual(agent.prompts.length, prompts, 'nothing went to a model');
		assert.ok(agent.disposed.includes(first), 'the session holding the long history is let go');
		const compactions = events.map(envelope => envelope.event).filter((event): event is Extract<IVoltEvent, { type: 'context.compaction' }> => event.type === 'context.compaction');
		assert.deepStrictEqual(compactions.map(event => event.status), ['running', 'completed']);
		assert.strictEqual(compactions[1].postTokens, plan?.tokens);
		const messages = service.getOrCreateSession('chat').messages;
		assert.strictEqual(messages.length, 1);
		assert.strictEqual(messages[0].compacted, true);
		await waitEnd(await service.send('chat', { text: 'three', mode: 'agent', providerRef: ref }));
		const lead = agent.prompts.at(-1)?.lead ?? '';
		assert.ok(lead.includes('## Earlier conversation (compacted)') && lead.includes('User: two'), lead);
	});

	test('restart refuses while a turn runs; with cancel it stops the turn first', async () => {
		const { service, agent, ref, waitEnd } = await setup('agent');
		agent.turns.push(async function* (_message, token) {
			yield { type: 'text.delta', id: 't', delta: 'working ' };
			await new Promise<void>(resolve => {
				const listener = token.onCancellationRequested(() => {
					listener.dispose();
					resolve();
				});
			});
			yield { type: 'run.end', runId: 'x', reason: 'abort' };
		});
		const first = await service.send('chat', { text: 'one', mode: 'agent', providerRef: ref });
		await waitFor(() => agent.prompts.length === 1, 'the first prompt');
		const [working] = agent.promptHandles;
		assert.strictEqual(await service.restartAgent('chat'), false);
		assert.ok(!agent.disposed.includes(working), 'nothing stopped while the turn runs');

		assert.strictEqual(await service.restartAgent('chat', { cancel: true }), true);
		assert.strictEqual((await waitEnd(first)).reason, 'abort');
		assert.ok(agent.disposed.includes(working));
		await waitEnd(await service.send('chat', { text: 'two', mode: 'agent', providerRef: ref }));
		assert.notStrictEqual(agent.promptHandles[1], working, 'the next prompt starts a fresh agent');
		assert.strictEqual(agent.maxConcurrent, 1);
	});

	test('/compact on an agent with no compaction of its own: its summary replaces the context and the next prompt starts fresh', async () => {
		const { service, agent, ref, waitEnd } = await setup('agent');
		assert.strictEqual(service.supportsCommand('chat', 'compact'), false, 'nothing to compact before the first reply');
		await waitEnd(await service.send('chat', { text: 'build the parser', mode: 'agent', providerRef: ref }));
		assert.strictEqual(service.supportsCommand('chat', 'compact'), true);
		agent.turns.push(async function* () {
			yield { type: 'text.delta', id: 's', delta: 'Summary of the conversation so far: the parser is built.' };
			yield { type: 'run.end', runId: 'x', reason: 'done' };
		});
		assert.strictEqual((await waitEnd(await service.send('chat', { text: '/compact keep the grammar decisions', mode: 'agent', providerRef: ref }))).reason, 'done');
		const asked = agent.prompts.at(-1)!.text;
		const compactedOn = agent.promptHandles.at(-1);
		assert.ok(asked.includes('Compact this conversation') && asked.includes('keep the grammar decisions'), 'the agent was asked for a hand-off summary');
		assert.deepStrictEqual(service.getOrCreateSession('chat').messages.map(message => message.role), ['user', 'assistant'], 'the summary stands in for the history');
		assert.ok(agent.disposed.length >= 1, 'the agent session is let go');

		await waitEnd(await service.send('chat', { text: 'now add tests', mode: 'agent', providerRef: ref }));
		assert.notStrictEqual(agent.promptHandles.at(-1), compactedOn, 'a fresh agent');
		const lead = agent.prompts.at(-1)!.lead ?? '';
		assert.ok(lead.includes('the parser is built') && !lead.includes('build the parser'), 'briefed with the summary, not the old turns');
	});

	test('/compact in a native chat summarizes the transcript without a model turn', async () => {
		const { service, model, internals, ref, waitEnd } = await setup('model');
		for (const text of ['one', 'two', 'three']) {
			await waitEnd(await service.send('chat', { text, mode: 'agent', providerRef: ref }));
		}
		model.turns.push(async function* () {
			yield { type: 'text.delta', id: 's', delta: 'SUMMARY' };
			yield { type: 'finish', reason: 'stop' };
		});
		const calls = model.requests.length;
		await waitEnd(await service.send('chat', { text: '/compact', mode: 'agent', providerRef: ref }));
		const during = model.requests.slice(calls);
		assert.ok(during.some(request => request.messages[0]?.role === 'system' && !request.tools?.length), 'the summarizer ran');
		assert.ok(!during.some(request => request.messages.some(message => typeof message.content === 'string' && message.content.trim() === '/compact')), 'the model never saw /compact as a prompt');
		const transcript = internals.sessions.get('chat')!.deepseek!.messages.map(message => message.content).join('\n');
		assert.ok(transcript.includes('SUMMARY'));
		assert.ok(!service.getOrCreateSession('chat').messages.some(message => message.content === '/compact'), 'the command is not part of the conversation');
	});

	test('steering a live native run is not a user turn', async () => {
		const { service, model, ref, waitEnd } = await setup('model');
		const release = new DeferredPromise<void>();
		model.turns.push(async function* () {
			await release.p;
			yield { type: 'text.delta', id: 't', delta: 'first' };
			yield { type: 'finish', reason: 'stop' };
		});
		assert.strictEqual(service.canSteer('chat'), false);
		const runId = await service.send('chat', { text: 'one', mode: 'agent', providerRef: ref });
		await waitFor(() => model.requests.length === 1, 'the model call');
		assert.strictEqual(service.canSteer('chat'), true);
		assert.strictEqual(service.steer('chat', 'also this'), true);
		release.complete();
		await waitEnd(runId);
		assert.strictEqual(service.steer('chat', 'too late'), false);
		// The steer arrived while the model was answering; it still reached the model before the run ended.
		assert.ok(model.requests.at(-1)!.messages.some(message => message.role === 'user' && message.content === 'also this'));
		await waitEnd(await service.send('chat', { text: 'two', mode: 'agent', providerRef: ref }));
		const session = service.getOrCreateSession('chat');
		assert.deepStrictEqual(session.messages.map(message => `${message.content}${message.steer ? ' (steer)' : ''}`), ['one', 'also this (steer)', 'ok', 'two', 'ok']);
		service.truncateSession('chat', 1);
		assert.deepStrictEqual(session.messages.map(message => message.content), ['one', 'also this', 'ok']);
	});
	test('a native transcript let go to disk comes back for the next run, with an edit made meanwhile applied', async () => {
		const { service, internals, model, ref, waitEnd, revokedMcpSessions } = await setup('model');
		await waitEnd(await service.send('chat', { text: 'one', mode: 'agent', providerRef: ref }));
		await waitEnd(await service.send('chat', { text: 'two', mode: 'agent', providerRef: ref }));
		// The run's end writes the journal; give the write a moment to land.
		await new Promise(resolve => setTimeout(resolve, 50));
		service.releaseSession('chat');
		assert.strictEqual(internals.sessions.get('chat')?.deepseek, undefined, 'the idle transcript left memory');
		assert.deepStrictEqual(revokedMcpSessions, ['chat'], 'the released chat\'s host MCP tokens are revoked');
		// Edit the second prompt away while the transcript is on disk only, then send.
		service.truncateSession('chat', 1);
		await waitEnd(await service.send('chat', { text: 'three', mode: 'agent', providerRef: ref }));
		const users = model.requests.at(-1)!.messages.filter(message => message.role === 'user').map(message => typeof message.content === 'string' ? message.content : JSON.stringify(message.content));
		assert.ok(users.some(text => text.includes('one')), 'the first turn came back from the journal');
		assert.ok(!users.some(text => text.includes('two')), 'the edited-away turn stayed gone');
		assert.ok(users.at(-1)!.includes('three'));
	});

	test('Claude reasoning is replayed while the system prompt and tools stay the same, and dropped once they change', async () => {
		const { service, model, ref, waitEnd } = await setup('model');
		untitled(service);
		model.turns.push(async function* () {
			yield { type: 'reasoning.block', provider: 'anthropic', model: 'claude-test', text: 't', opaque: { type: 'thinking', thinking: 't', signature: 's' } };
			yield { type: 'text.delta', id: 't', delta: 'one' };
			yield { type: 'finish', reason: 'stop' };
		});
		const replayed = (index: number) => model.requests[index].messages.some(message => message.parts?.some(part => part.type === 'reasoning'));
		await waitEnd(await service.send('chat', { text: 'first', mode: 'agent', providerRef: ref }));
		await waitEnd(await service.send('chat', { text: 'second', mode: 'agent', providerRef: ref }));
		assert.strictEqual(replayed(1), true, 'same prompt and tools: the signed block goes back');
		await waitEnd(await service.send('chat', { text: 'third', mode: 'ask', providerRef: ref }));
		assert.strictEqual(replayed(2), false, 'Ask mode changed the prompt and tools: the block would be rejected');
	});

	test('compaction asks for the summary on top of the run\'s own request, so the prompt cache serves the history', async () => {
		const { service, model, ref, waitEnd } = await setup('model');
		untitled(service);
		model.turns.push(async function* () {
			// Long and never repeating (a repeated run would be cut as a runaway reply).
			yield { type: 'text.delta', id: 't', delta: Array.from({ length: 45_000 }, (_, i) => `word${i}`).join(' ') };
			yield { type: 'finish', reason: 'stop' };
		});
		await waitEnd(await service.send('chat', { text: 'one', mode: 'agent', providerRef: ref }));
		const summary = `Task: one. ${'Done so far: details. '.repeat(30)}`;
		model.turns.push(async function* () {
			yield { type: 'text.delta', id: 's', delta: summary };
			yield { type: 'finish', reason: 'stop' };
		});
		await waitEnd(await service.send('chat', { text: 'two', mode: 'agent', providerRef: ref }));
		const [first, compaction, next] = model.requests;
		assert.strictEqual(model.requests.length, 3, 'one summary call, no separate summarizer');
		assert.ok(compaction.messages.at(-1)!.content.includes('<compaction_request>'));
		assert.deepStrictEqual(compaction.tools, first.tools, 'same tools');
		assert.deepStrictEqual(compaction.options, first.options, 'same options');
		assert.strictEqual(compaction.messages[0].content, first.messages[0].content, 'same system prompt');
		assert.deepStrictEqual(compaction.messages.slice(0, 2), first.messages, 'the earlier request is an exact prefix');
		assert.ok(next.messages[1].content.includes('<conversation_summary>') && next.messages[1].content.includes('Done so far') && next.messages[1].content.includes('two'));
		assert.ok(next.messages.every(message => message.content.length < 100_000), 'the long answer is gone');
	});

	test('a cache-reusing summary cut off at its output limit is not used; the separate summarizer writes it', async () => {
		const { service, model, ref, waitEnd } = await setup('model');
		untitled(service);
		model.turns.push(async function* () {
			yield { type: 'text.delta', id: 't', delta: Array.from({ length: 45_000 }, (_, i) => `word${i}`).join(' ') };
			yield { type: 'finish', reason: 'stop' };
		});
		await waitEnd(await service.send('chat', { text: 'one', mode: 'agent', providerRef: ref }));
		model.turns.push(async function* () {
			yield { type: 'text.delta', id: 's', delta: `Task: one. ${'Cut off mid-sentence. '.repeat(30)}` };
			yield { type: 'finish', reason: 'length' };
		}, async function* () {
			yield { type: 'text.delta', id: 's', delta: `Task: one. ${'Separate summary. '.repeat(30)}` };
			yield { type: 'finish', reason: 'stop' };
		});
		await waitEnd(await service.send('chat', { text: 'two', mode: 'agent', providerRef: ref }));
		const [, cut, separate, next] = model.requests;
		assert.strictEqual(model.requests.length, 4);
		assert.ok(cut.messages.at(-1)!.content.includes('<compaction_request>'));
		assert.ok(cut.maxOutputTokens && cut.maxOutputTokens >= 24_000, 'capped, but above any Claude thinking budget');
		assert.ok(!separate.tools?.length, 'then the separate summarizer');
		assert.ok(next.messages[1].content.includes('Separate summary') && !next.messages[1].content.includes('Cut off'));
	});

	/** Volt went down mid-run: the snapshot it left, and the chat's text history as the next window restores it. */
	async function crashedChat(service: AgentRuntimeService, fileService: IFileService, id: string, entry: object, text: string): Promise<void> {
		await fileService.writeFile(URI.file(`/user/voltNative/${id}.json`), VSBuffer.fromString(JSON.stringify({ version: 1, synced: 1, savedAt: 1, ...entry })));
		service.seedSession('chat', [{ role: 'user', content: text }]);
		untitled(service);
	}

	test('a call that waited for approval when Volt went down is asked about again, then runs once', async () => {
		const { service, model, stdio, ref, waitEnd, fileService } = await setup('model');
		await service.setAccessMode('full-access');
		await crashedChat(service, fileService, 'chat', {
			messages: [
				{ role: 'user', content: 'run the tests', turn: true },
				{ role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'shell', args: { command: 'npm test' } }] },
			],
			pending: ['c1'],
		}, 'run the tests');
		await waitEnd(await service.send('chat', { text: '[Volt] Volt restarted while you were working. Continue where you left off.', mode: 'agent', providerRef: ref }));
		// RTK may wrap it: the command then travels in the environment.
		assert.strictEqual(stdio.execs.filter(exec => exec.command === 'npm test' || Object.values(exec.env ?? {}).includes('npm test')).length, 1, 'the approved call ran, once');
		const first = JSON.stringify(model.requests[0].messages);
		assert.ok(first.includes('$ npm test'), 'its result reached the model');
		assert.ok(!first.includes('did not run') && !first.includes('cut off before it returned'));
	});

	test('a subagent cut off by a crash carries on from its saved transcript when its call runs again', async () => {
		const { service, model, ref, waitEnd, fileService } = await setup('model');
		await crashedChat(service, fileService, 'chat', {
			messages: [
				{ role: 'user', content: 'how is parsing done?', turn: true },
				{ role: 'assistant', content: '', toolCalls: [{ id: 't1', name: 'task', args: { description: 'Find the parser', prompt: 'Find where parsing happens.' } }] },
			],
			running: ['t1'],
		}, 'how is parsing done?');
		await fileService.writeFile(URI.file(`/user/voltNative/chat.sub-${(stringHash('t1', 0) >>> 0).toString(36)}.json`), VSBuffer.fromString(JSON.stringify({
			version: 1, synced: 0, savedAt: 1, messages: [
				{ role: 'user', content: 'Find where parsing happens.' },
				{ role: 'assistant', content: 'Looking.', toolCalls: [{ id: 'g1', name: 'grep', args: { pattern: 'parse' } }] },
				{ role: 'tool', content: 'src/parser.ts:1: export function parse', callId: 'g1', name: 'grep' },
			],
		})));
		model.turns.push(async function* () {
			yield { type: 'text.delta', id: 'r', delta: 'Parsing is in src/parser.ts.' };
			yield { type: 'finish', reason: 'stop' };
		});
		await waitEnd(await service.send('chat', { text: '[Volt] Volt restarted while you were working. Continue where you left off.', mode: 'agent', providerRef: ref }));
		const [child, parent] = model.requests;
		const resumed = JSON.stringify(child.messages);
		assert.ok(resumed.includes('src/parser.ts:1') && resumed.includes('Volt restarted while you were working'), 'the subagent went on from its own transcript');
		assert.ok(JSON.stringify(parent.messages).includes('Parsing is in src/parser.ts.'), 'its report is the cut-off call\'s result');
		assert.strictEqual(await fileService.exists(URI.file(`/user/voltNative/chat.sub-${(stringHash('t1', 0) >>> 0).toString(36)}.json`)), false, 'its copy is gone once the report is in');
	});
});
