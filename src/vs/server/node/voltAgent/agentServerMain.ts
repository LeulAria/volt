/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { randomBytes } from 'crypto';
import { promises as fs } from 'fs';
import type * as http from 'http';
import type { Socket } from 'net';
import { hostname } from 'os';
import minimist from 'minimist';
import { Emitter } from '../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { FileAccess, Schemas } from '../../../base/common/network.js';
import { extname, join } from '../../../base/common/path.js';
import { joinPath } from '../../../base/common/resources.js';
import { URI } from '../../../base/common/uri.js';
import { ITextModelService } from '../../../editor/common/services/resolverService.js';
import { ILanguageFeaturesService } from '../../../editor/common/services/languageFeatures.js';
import { LanguageFeaturesService } from '../../../editor/common/services/languageFeaturesService.js';
import { CommandsRegistry, ICommandService } from '../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { ConfigurationService } from '../../../platform/configuration/common/configurationService.js';
import { NativeParsedArgs } from '../../../platform/environment/common/argv.js';
import { IEnvironmentService, INativeEnvironmentService } from '../../../platform/environment/common/environment.js';
import { NativeEnvironmentService } from '../../../platform/environment/node/environmentService.js';
import { IFileService } from '../../../platform/files/common/files.js';
import { FileService } from '../../../platform/files/common/fileService.js';
import { DiskFileSystemProvider } from '../../../platform/files/node/diskFileSystemProvider.js';
import { SyncDescriptor } from '../../../platform/instantiation/common/descriptors.js';
import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { InstantiationService } from '../../../platform/instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../platform/instantiation/common/serviceCollection.js';
import { ILogService, LogLevel, parseLogLevel } from '../../../platform/log/common/log.js';
import { LogService } from '../../../platform/log/common/logService.js';
import { IMarkerService } from '../../../platform/markers/common/markers.js';
import { MarkerService } from '../../../platform/markers/common/markerService.js';
import { INotificationService } from '../../../platform/notification/common/notification.js';
import { NullPolicyService } from '../../../platform/policy/common/policy.js';
import { IProductService } from '../../../platform/product/common/productService.js';
import product from '../../../platform/product/common/product.js';
import { VOLT_USAGE_PROVIDERS, VoltUsageProvider } from '../../../platform/voltUsage/common/voltUsage.js';
import { ResetCreditError } from '../../../platform/voltUsage/node/usageAccounts.js';
import { MACHINE_REDEEM_PATH, MACHINE_USAGE_PATH } from '../../../platform/voltUsage/node/usageMachines.js';
import { VoltUsageService } from '../../../platform/voltUsage/node/voltUsageService.js';
import { IRequestService } from '../../../platform/request/common/request.js';
import { RequestService } from '../../../platform/request/node/requestService.js';
import { ISecretStorageService } from '../../../platform/secrets/common/secrets.js';
import { getResolvedShellEnv } from '../../../platform/shell/node/shellEnv.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../platform/workspace/common/workspace.js';
import { AGENT_SERVER_RESTART_EXIT_CODE, AgentServerCloseCode, ICollectionDelta, IAgentServerRuntimeInfo, IVoltLinkTunnelOptions, IVoltSshTunnelOptions, VOLT_EXTHOST_TICKET_PATH, VOLT_LOCAL_LINK_PATH, VOLT_PAIRING_CODE_PATH, VOLT_SANDBOX_WORKLOADS_PATH } from '../../../platform/voltAgentServer/common/protocol.js';
import { AgentServerProtocol, IClientCallOptions } from '../../../platform/voltAgentServer/common/protocolServer.js';
import { SessionTopicData } from '../../../platform/voltAgentServer/common/sessionPatch.js';
import { agentServerPaths, clearAgentServerRuntime, ensureAgentServerToken, isProcessAlive, preferredAgentServerPort, writeAgentServerRuntime } from '../../../platform/voltAgentServer/node/agentServerFiles.js';
import { acceptWebSocket } from '../../../platform/voltAgentServer/node/webSocket.js';
import { bearerToken, createListenerServer, createTlsListenerServer, hostAllowed, IHostRule, ListenerAuth, listenPreferred, loopbackHostNames, secretsEqual } from '../../../platform/voltListeners/node/listenerAuth.js';
import { loadOrCreateListenerIdentity } from '../../../platform/voltListeners/node/listenerTls.js';
import { IVoltArtifactStore, VOLT_ARTIFACTS_FOLDER } from '../../../platform/voltArtifacts/common/voltArtifacts.js';
import { VoltArtifactStore } from '../../../platform/voltArtifacts/node/voltArtifactStore.js';
import { IVoltGitService } from '../../../platform/voltGit/common/voltGit.js';
import { VoltGitService } from '../../../platform/voltGit/node/voltGitService.js';
import { IVoltCodeIndexService } from '../../../platform/voltCodeIndex/common/voltCodeIndex.js';
import { VoltCodeIndexService } from '../../../platform/voltCodeIndex/node/voltCodeIndexService.js';
import { IVoltHostMcpService } from '../../../platform/voltHostMcp/common/voltHostMcp.js';
import { VoltHostMcpService } from '../../../platform/voltHostMcp/node/voltHostMcpService.js';
import { IVoltStdioService } from '../../../platform/voltStdio/common/voltStdio.js';
import { VoltStdioService } from '../../../platform/voltStdio/node/voltStdioService.js';
import { AgentTurnHostContribution } from '../../../workbench/contrib/voltAgent/browser/orchestration/agentTurnHost.js';
import { CloudTaskChats } from '../../../workbench/contrib/voltAgent/browser/cloud/cloudTaskChats.js';
import { HarnessSubagentChats } from '../../../workbench/contrib/voltAgent/browser/orchestration/harnessSubagentChats.js';
import { AgentThreadToolService } from '../../../workbench/contrib/voltAgent/browser/orchestration/agentThreadToolService.js';
import { IAgentChatForkService } from '../../../workbench/contrib/voltAgent/browser/orchestration/agentChatFork.js';
import { AgentChatSearchService, IAgentChatSearchService } from '../../../workbench/contrib/voltAgent/browser/search/agentChatSearchService.js';
import { IAgentRunGroupService } from '../../../workbench/services/voltRuntime/common/runGroups/runGroups.js';
import { AgentWorkspaceMover } from '../../../workbench/contrib/voltAgent/browser/orchestration/agentWorkspaceMover.js';
import { CHECKPOINT_BEGIN_TURN_COMMAND_ID, IAgentCheckpointService } from '../../../workbench/contrib/voltAgent/browser/review/agentCheckpointService.js';
import { IAgentEditsService } from '../../../workbench/contrib/voltAgent/browser/review/agentEditsService.js';
import { AGENT_SCRATCH_WORKSPACE_ID, scratchProjectLabel } from '../../../workbench/contrib/voltAgent/browser/home/agentHomeWorkspace.js';
import { attachSessionToProject, bindingFromProject } from '../../../workbench/contrib/voltAgent/browser/workspace/agentShell.js';
import { IAgentWorkspaceService } from '../../../workbench/contrib/voltAgent/browser/workspace/agentWorkspace.js';
import { ToolEngineConnection } from '../../../workbench/services/voltRuntime/browser/toolIntel/toolEngineConnection.js';
import { VoltHostMcpBridge } from '../../../workbench/contrib/voltAgent/common/voltHostMcpBridge.js';
import { ILifecycleService } from '../../../workbench/services/lifecycle/common/lifecycle.js';
import { IPathService } from '../../../workbench/services/path/common/pathService.js';
import { ISearchService } from '../../../workbench/services/search/common/search.js';
import { ITextFileService } from '../../../workbench/services/textfile/common/textfiles.js';
import { AgentWorktreeService } from '../../../workbench/services/voltRuntime/browser/git/agentWorktreeService.js';
import { AgentWorktreeSetupService } from '../../../workbench/services/voltRuntime/browser/git/agentWorktreeSetupService.js';
import { VoltBrowserAccessService } from '../../../workbench/services/voltRuntime/browser/browserAccessService.js';
import { VoltMemoryService } from '../../../workbench/services/voltRuntime/browser/memory/voltMemoryService.js';
import { isAgentProgress, openProgressEntries, PROGRESS_SET_METHOD, restoreOpenProgress, setOpenProgress } from '../../../workbench/services/voltRuntime/common/jobs/agentProgress.js';
import { IVoltBrowserAccessService } from '../../../workbench/services/voltRuntime/common/browserAccess.js';
import { IVoltMemoryService } from '../../../workbench/services/voltRuntime/common/memory/voltMemory.js';
import { VoltTrajectoryService } from '../../../workbench/services/voltRuntime/browser/trajectoryService.js';
import { IVoltTrajectoryService } from '../../../workbench/services/voltRuntime/common/trajectory.js';
import { VoltHooksService } from '../../../workbench/services/voltRuntime/browser/hooks/voltHooksService.js';
import { IVoltHooksService } from '../../../workbench/services/voltRuntime/common/hooks/voltHooks.js';
import { IWorkspaceTrustManagementService } from '../../../platform/workspace/common/workspaceTrust.js';
import { setMcpTrustAttestedByApproval } from '../../../workbench/services/voltRuntime/common/harness/mcpApprovals.js';
import { IAgentWorktreeSetupService } from '../../../workbench/services/voltRuntime/common/git/worktreeSetupPlan.js';
import { AgentHistoryService, setAgentHistoryAppender } from '../../../workbench/services/voltRuntime/browser/history/agentHistoryService.js';
import { VoltHostToolService } from '../../../workbench/services/voltRuntime/browser/host/hostToolService.js';
import { setImageCodecFallback } from '../../../workbench/services/voltRuntime/browser/host/imageCodec.js';
import { nodeImageCodec } from '../../../workbench/services/voltRuntime/node/imageCodecNode.js';
import { AgentOrchestratorService } from '../../../workbench/services/voltRuntime/browser/orchestration/agentOrchestratorService.js';
import { AgentOrchestraService, IAgentOrchestraService } from '../../../workbench/services/voltRuntime/browser/orchestration/agentOrchestraService.js';
import { AgentCloudTasksService, IAgentCloudTasksService } from '../../../workbench/services/voltRuntime/browser/cloud/agentCloudTasksService.js';
import { VoltSessionContextService } from '../../../workbench/services/voltRuntime/browser/sessionContextService.js';
import { VoltWindowScopeService } from '../../../workbench/services/voltWindowScope/common/voltWindowScopeService.js';
import { IVoltWindowScopeService } from '../../../workbench/services/voltWindowScope/common/voltWindowScope.js';
import { AgentRuntimeService } from '../../../workbench/services/voltRuntime/browser/voltRuntimeService.js';
import { IAgentWorktreeService } from '../../../workbench/services/voltRuntime/common/git/agentWorktree.js';
import { IAgentHistoryService } from '../../../workbench/services/voltRuntime/common/history/agentHistory.js';
import { IVoltHostToolService } from '../../../workbench/services/voltRuntime/common/hostTools.js';
import { IAgentOrchestratorService } from '../../../workbench/services/voltRuntime/common/orchestration/orchestrator.js';
import { IAgentRuntimeService } from '../../../workbench/services/voltRuntime/common/runtime.js';
import { IVoltSessionContextService } from '../../../workbench/services/voltRuntime/common/sessionContext.js';
import { IVoltProjectSpacesService } from '../../../workbench/services/voltRuntime/common/projectSpaces.js';
import { VoltProjectSpacesService } from '../../../workbench/services/voltRuntime/common/projectSpacesService.js';
import { RunModeTracker } from '../../../workbench/services/voltRuntime/common/hostSessionResolver.js';
import { AgentServerApi, createCollections } from './serverApi.js';
import { ServerVoice } from './serverVoice.js';
import { VoltVoiceChatService } from '../../../platform/voltVoiceChat/node/voltVoiceChatService.js';
import { ServerFeatureEnablement } from './serverFeatureEnablement.js';
import { ServerAgentWorkspaceService } from './serverAgentWorkspace.js';
import { IAgentServerClients } from './serverClients.js';
import { ChildLedger } from '../../../platform/voltStdio/node/childLedger.js';
import { ServerCodeIntel, WindowFolders } from './serverCodeIntel.js';
import { restartWhenStale } from './serverDevRestart.js';
import { isBunRuntime } from '../../../base/node/voltBunRuntime.js';
import { stopWhenIdle } from './serverIdleExit.js';
import { setBeaconProcessProbe } from '../../../workbench/services/voltRuntime/browser/jobs/workbenchBeacons.js';
import { setRuntimeCodeIntelFactory } from '../../../workbench/services/voltRuntime/browser/host/codeIntelHost.js';
import { ServerEditsJournal } from './serverEditsJournal.js';
import { importDesktopStorage, ServerCommandService, ServerConsoleLogger, ServerLifecycleService, ServerNotificationService, ServerPathService, ServerSearchService, ServerSecretStorageService, ServerStorageService, ServerTextModelService, serverTextFileService, ServerWorkspaceContextService, ServerWorkspaceTrustService } from './serverPlatformServices.js';
import { ServerSessionHost } from './serverSessionHost.js';
import { ServerTerminals } from './serverTerminals.js';
import { ServerChannels } from './serverChannels.js';
import { ServerMissionControl } from './serverMissionControl.js';
import { ServerRelay } from './serverRelay.js';
import { ServerRelayAddress } from './serverRelayAddress.js';
import { ServerCloud } from './serverCloud.js';
import { VOLT_SESSION_SOCKET_TOKEN } from '../../../platform/voltCloud/common/voltCloud.js';
import { IVoltRelayService } from '../../../platform/voltRelay/common/voltRelay.js';
import { VoltRelayService } from '../../../platform/voltRelay/node/voltRelayService.js';
import { AutomationHookSync, hookedTriggers } from '../../../workbench/contrib/voltAgent/browser/automations/automationHookSync.js';
import { ServerProjectEnv } from './serverProjectEnv.js';
import { ServerDocuments } from './serverDocuments.js';
import { ServerAgentCheckpointService } from './serverCheckpoints.js';
import { ServerMemoryReducer } from './serverMemoryReducer.js';
import { ProjectEnvVoltStdioService } from '../../../workbench/services/voltRuntime/common/projectEnvStdio.js';
import { AutomationService } from '../../../workbench/contrib/voltAgent/browser/automations/automationService.js';
import { AgentCustomizeService, IAgentCustomizeService } from '../../../workbench/contrib/voltAgent/browser/customize/agentCustomizeService.js';
import { IAutomationService } from '../../../workbench/services/voltRuntime/common/automations/automations.js';
import { ServerAgentRunGroupService } from './serverRunGroups.js';
import { IPairingHttpContext, isLoopbackAddress, machineLabel, ServerPairing } from './serverPairing.js';
import { handleSignIn } from './serverSignIn.js';
import { ServerTunnels } from './serverTunnels.js';
import { staticFileTag } from './serverStaticCheck.js';
import { ServerWorkbench } from './serverWorkbench.js';
import { OnDemandSweep } from './onDemandSweep.js';
import { ServerRender } from './serverRender.js';
import { COMPRESSIBLE, CompressedCopies, preferredEncoding } from './serverCompression.js';
import { VOLT_SOURCE_CONTROL_HOSTS_SETTING } from '../../../platform/voltPullRequests/common/voltPrHosts.js';
import { IVoltPullRequestService } from '../../../platform/voltPullRequests/common/voltPullRequests.js';
import { VoltPullRequestService } from '../../../platform/voltPullRequests/node/voltPullRequestService.js';

/** Settings keys the server takes over from the desktop's storage the first time it starts. */
const IMPORTED_STORAGE_PREFIXES = ['volt.runtime.', 'volt.agent.', 'volt.pullRequests.', 'volt.access.'];
const IMPORT_DONE_KEY = 'volt.agentServer.importedDesktopStorage';
const SERVER_VERSION = '1';

interface IServerArgs {
	readonly userDataDir: string;
	readonly host: string;
	readonly port: number | undefined;
	readonly logLevel: LogLevel;
}

function parseArgs(argv: string[]): IServerArgs {
	const args = minimist(argv, { string: ['user-data-dir', 'host', 'port', 'log'] });
	const userDataDir = args['user-data-dir'] || process.env['VOLT_AGENT_SERVER_USER_DATA_DIR'];
	if (!userDataDir) {
		throw new Error('--user-data-dir is required');
	}
	return {
		userDataDir,
		host: args.host || process.env['VOLT_AGENT_SERVER_HOST'] || '127.0.0.1',
		port: args.port ? Number(args.port) : undefined,
		logLevel: parseLogLevel(args.log || process.env['VOLT_AGENT_SERVER_LOG'] || 'info') ?? LogLevel.Info,
	};
}

export async function main(argv: string[]): Promise<void> {
	const args = parseArgs(argv);
	const paths = agentServerPaths(args.userDataDir);
	compressedCopies = new CompressedCopies(join(paths.dir, 'compressed'));
	// The compile cache its launcher set is for this process: agents, terminals and dev servers started here don't write to it.
	if (process.env['NODE_COMPILE_CACHE'] === paths.compileCacheDir) {
		delete process.env['NODE_COMPILE_CACHE'];
	}
	const disposables = new DisposableStore();
	const logService = disposables.add(new LogService(new ServerConsoleLogger(args.logLevel)));
	logService.info(`[volt agent server] starting (pid ${process.pid}) for ${args.userDataDir}`);

	const token = await ensureAgentServerToken(paths);
	const epoch = randomBytes(8).toString('hex');
	const pairing = disposables.add(await ServerPairing.load(paths.dir, logService));
	// The port is known once the server listens; pairing links are made after that.
	let httpContext: IPairingHttpContext = { port: 0, network: args.host !== '127.0.0.1' && args.host !== 'localhost', serverVersion: SERVER_VERSION };

	//#region Platform services

	const services = new ServiceCollection();
	const productService: IProductService = { _serviceBrand: undefined, ...product };
	const parsedArgs: NativeParsedArgs = { _: [], 'user-data-dir': args.userDataDir };
	const environmentService = new NativeEnvironmentService(parsedArgs, productService);
	const fileService = disposables.add(new FileService(logService));
	const diskProvider = disposables.add(new DiskFileSystemProvider(logService));
	disposables.add(fileService.registerProvider(Schemas.file, diskProvider));
	// The desktop addresses its user data dir with this scheme; on disk it is the same folder.
	disposables.add(fileService.registerProvider(Schemas.vscodeUserData, diskProvider));
	const configurationService = disposables.add(new ConfigurationService(joinPath(environmentService.userRoamingDataHome, 'settings.json'), fileService, new NullPolicyService(), logService));
	await configurationService.initialize();
	const storageService = disposables.add(new ServerStorageService(paths.storageDir));
	await storageService.initialize();
	if (!storageService.getBoolean(IMPORT_DONE_KEY, StorageScope.APPLICATION, false)) {
		const imported = await importDesktopStorage(storageService, args.userDataDir, IMPORTED_STORAGE_PREFIXES).catch(err => {
			logService.warn('[volt agent server] could not import the desktop settings', err);
			return 0;
		});
		storageService.store(IMPORT_DONE_KEY, true, StorageScope.APPLICATION, StorageTarget.MACHINE);
		logService.info(`[volt agent server] imported ${imported} settings from the desktop`);
	}
	const secretStorage = disposables.add(new ServerSecretStorageService(`Volt Agent Server (${paths.label})`, join(paths.dir, 'secrets.json')));
	const lifecycleService = disposables.add(new ServerLifecycleService());
	const resolveEnv = () => getResolvedShellEnv(configurationService, logService, { _: [] }, process.env)
		.then(resolved => ({ ...process.env, ...resolved }))
		.catch(err => {
			logService.warn('[volt agent server] could not resolve the shell environment', err);
			return process.env;
		});
	const notificationService = new ServerNotificationService(logService);

	services.set(ILogService, logService);
	services.set(IProductService, productService);
	services.set(IEnvironmentService, environmentService);
	services.set(INativeEnvironmentService, environmentService);
	services.set(IFileService, fileService);
	services.set(IConfigurationService, configurationService);
	services.set(IStorageService, storageService);
	services.set(ISecretStorageService, secretStorage);
	services.set(ILifecycleService, lifecycleService);
	services.set(IRequestService, new SyncDescriptor(RequestService, ['local']));
	services.set(IWorkspaceContextService, new ServerWorkspaceContextService());
	services.set(IPathService, new ServerPathService());
	services.set(ISearchService, new ServerSearchService() as unknown as ISearchService);
	services.set(ITextFileService, serverTextFileService as unknown as ITextFileService);
	services.set(IMarkerService, new MarkerService());
	services.set(ITextModelService, new ServerTextModelService() as unknown as ITextModelService);
	services.set(ILanguageFeaturesService, new LanguageFeaturesService());
	services.set(INotificationService, notificationService as unknown as INotificationService);
	services.set(ICommandService, new SyncDescriptor(ServerCommandService));
	// Agent CLIs and commands a killed server left running would otherwise run forever, unowned.
	const childrenFile = join(paths.dir, 'children.json');
	const reaped = await ChildLedger.reapOrphans(childrenFile);
	if (reaped) {
		logService.info(`[volt agent server] stopped ${reaped} agent process group(s) the previous server left running`);
	}
	const childLedger = disposables.add(new ChildLedger(childrenFile));
	const stdioService = disposables.add(new VoltStdioService(logService, configurationService, args.userDataDir, childLedger));
	// Project Settings > Environment reaches what runs here too (windows send the settings; ServerProjectEnv).
	services.set(IVoltStdioService, new ProjectEnvVoltStdioService(stdioService));
	services.set(IVoltGitService, disposables.add(new VoltGitService(resolveEnv, logService, { shadowRoot: join(args.userDataDir, 'volt-checkpoints') })));
	services.set(IVoltHostMcpService, disposables.add(new VoltHostMcpService(logService)));
	services.set(IVoltArtifactStore, disposables.add(new VoltArtifactStore(join(args.userDataDir, 'User', 'globalStorage', VOLT_ARTIFACTS_FOLDER), logService)));
	// The phone's git and pull request screens (ServerGit), and the browser workbench's own channel, share one.
	const pullRequests = disposables.add(new VoltPullRequestService(resolveEnv, logService, 'gh', {
		hostSettings: () => configurationService.getValue(VOLT_SOURCE_CONTROL_HOSTS_SETTING),
	}));
	services.set(IVoltPullRequestService, pullRequests);
	// Its own index folder: the desktop's index process may be writing to the desktop one.
	const codeIndex = disposables.add(new VoltCodeIndexService(join(args.userDataDir, 'volt-index-server'), logService));
	services.set(IVoltCodeIndexService, codeIndex);
	// The relay connection and the local webhook URL live here (the main process leaves them alone in this mode).
	const relay = disposables.add(new VoltRelayService(args.userDataDir, logService));
	services.set(IVoltRelayService, relay);

	//#endregion

	//#region Protocol and the hosted agent services

	const sendDelta = new Emitter<ICollectionDelta>();
	disposables.add(sendDelta);
	const collections = createCollections(delta => sendDelta.fire(delta));
	const protocol = disposables.add(new AgentServerProtocol({
		token,
		// The socket is the agent: a usage-only token (another computer's Usage page) can't open it.
		authorize: deviceToken => pairing.authorize(deviceToken, 'agent'),
		epoch,
		serverVersion: SERVER_VERSION,
		pid: process.pid,
		snapshot: () => ({ collections: Object.fromEntries([...collections].map(([name, col]) => [name, col.snapshot()])) }),
	}));
	disposables.add(sendDelta.event(delta => protocol.publish('col', delta)));
	const clientsChanged = disposables.add(new Emitter<void>());
	disposables.add(protocol.onDidChangeClients(() => {
		clientsChanged.fire();
		for (const client of protocol.listClients()) {
			if (client.deviceId) {
				pairing.touch(client.deviceId);
			}
		}
	}));
	// Set once the session host exists: which connections have a chat open.
	let holdersOf: (sessionId: string) => ReadonlySet<number> = () => new Set();
	const clients: IAgentServerClients = {
		_serviceBrand: undefined,
		onDidChange: clientsChanged.event,
		list: () => protocol.listClients(),
		has: capability => !!protocol.clientWith(capability),
		call: <T>(capability: Parameters<AgentServerProtocol['callClient']>[0], method: string, ...params: unknown[]) => protocol.callClient<T>(capability, method, params),
		callWith: <T>(capability: Parameters<AgentServerProtocol['callClient']>[0], options: IClientCallOptions, method: string, ...params: unknown[]) => protocol.callClient<T>(capability, method, params, options),
		callForChat: <T>(capability: Parameters<AgentServerProtocol['callClient']>[0], sessionId: string | undefined, method: string, ...params: unknown[]) => {
			const holders = sessionId ? holdersOf(sessionId) : undefined;
			return protocol.callClient<T>(capability, method, params, holders?.size ? { prefer: connectionId => holders.has(connectionId) } : undefined);
		},
		holders: sessionId => holdersOf(sessionId),
	};
	services.set(IAgentServerClients, clients);
	// Its chat-ownership beacons name this process, so the next server takes over at once after a crash.
	setBeaconProcessProbe({ pid: process.pid, alive: isProcessAlive });
	// Language servers live in a window: the runtime's code tools ask the one that has the file's folder open.
	const windowFolders = new WindowFolders();
	disposables.add(protocol.registerMethod('codeIntel.setFolders', (ctx, folders) => {
		if (ctx.client.role === 'owner') {
			windowFolders.set(ctx.client.connectionId, folders);
		}
		return true;
	}));
	disposables.add(protocol.onDidChangeClients(() => windowFolders.retain(new Set(protocol.listClients().map(client => client.connectionId)))));
	setRuntimeCodeIntelFactory(() => new ServerCodeIntel(clients, configurationService, fileService, windowFolders));
	disposables.add(notificationService.onDidNotify(notification => protocol.publish('server', {
		kind: 'notification',
		severity: notification.severity,
		message: typeof notification.message === 'string' ? notification.message : String(notification.message),
	})));

	services.set(IWorkspaceTrustManagementService, new ServerWorkspaceTrustService() as unknown as IWorkspaceTrustManagementService);
	// No folder is trusted here: a project's MCP approval, which a window grants only under its Workspace Trust, stands for it.
	setMcpTrustAttestedByApproval();
	services.set(IVoltHooksService, new SyncDescriptor(VoltHooksService));
	services.set(IVoltHostToolService, new SyncDescriptor(VoltHostToolService));
	// Node has no canvas: the image tools (image_inspect, compare, screenshot scaling) decode PNG with zlib.
	setImageCodecFallback(nodeImageCodec);
	// The server has no windows: it keeps and lists every chat and project.
	services.set(IVoltWindowScopeService, new SyncDescriptor(VoltWindowScopeService, [undefined, undefined, undefined]));
	services.set(IVoltSessionContextService, new SyncDescriptor(VoltSessionContextService));
	services.set(IVoltProjectSpacesService, new SyncDescriptor(VoltProjectSpacesService));
	// Chat logs are on this machine's disk: a turn appends its records (synced) instead of rewriting the log.
	setAgentHistoryAppender(appendDurably);
	services.set(IAgentHistoryService, new SyncDescriptor(AgentHistoryService));
	services.set(IAgentWorktreeService, new SyncDescriptor(AgentWorktreeService));
	services.set(IAgentRuntimeService, new SyncDescriptor(AgentRuntimeService));
	services.set(IAgentOrchestratorService, new SyncDescriptor(AgentOrchestratorService));
	services.set(IAgentWorkspaceService, new SyncDescriptor(ServerAgentWorkspaceService));
	// The thread tools (send to, wait for, fork and search other chats) and what they use: served
	// here so agents coordinating chats work with no window open.
	services.set(IAgentChatSearchService, new SyncDescriptor(AgentChatSearchService));
	services.set(IAgentRunGroupService, new SyncDescriptor(ServerAgentRunGroupService));
	services.set(IAgentChatForkService, new SyncDescriptor(AgentThreadToolService));
	// Teams, councils and remote machine runs: their tools run beside the orchestrator they drive.
	services.set(IAgentCloudTasksService, new SyncDescriptor(AgentCloudTasksService));
	services.set(IAgentOrchestraService, new SyncDescriptor(AgentOrchestraService));
	// It watches each chat's work tree itself (the server has no workspace folders), so unchanged projects reuse the last snapshot.
	services.set(IAgentCheckpointService, new SyncDescriptor(ServerAgentCheckpointService));
	services.set(IAgentWorktreeSetupService, new SyncDescriptor(AgentWorktreeSetupService));
	services.set(IVoltBrowserAccessService, new SyncDescriptor(VoltBrowserAccessService));
	services.set(IVoltMemoryService, new SyncDescriptor(VoltMemoryService));
	// The runtime records each model request's timeline here.
	services.set(IVoltTrajectoryService, new SyncDescriptor(VoltTrajectoryService));
	// Automations expand the `/skill` names in their instructions through it.
	services.set(IAgentCustomizeService, new SyncDescriptor(AgentCustomizeService));
	// Scheduled automations fire here, so they run with no window open (windows claim the same slots, so each runs once).
	services.set(IAutomationService, new SyncDescriptor(AutomationService));

	const instantiationService = disposables.add(new InstantiationService(services, true));
	services.set(IInstantiationService, instantiationService);
	// Before any run resumes: the commands it starts get their project's environment.
	disposables.add(instantiationService.createInstance(ServerProjectEnv, protocol));
	// And the agents read the windows' unsaved changes (their edits go into those buffers).
	disposables.add(instantiationService.createInstance(ServerDocuments, protocol));

	const editsJournal = disposables.add(instantiationService.createInstance(ServerEditsJournal, join(paths.dir, 'edits-journal.json'), collections.get('edits')!));
	await editsJournal.load();
	services.set(IAgentEditsService, editsJournal as unknown as IAgentEditsService);

	// The turn host asks for a checkpoint before every turn.
	disposables.add(CommandsRegistry.registerCommand(CHECKPOINT_BEGIN_TURN_COMMAND_ID, async (accessor, request: { sessionId?: string; turnId?: string } | undefined) => {
		if (request?.sessionId && request.turnId) {
			await accessor.get(IAgentCheckpointService).beginTurn(request.sessionId, request.turnId);
		}
	}, 'internal'));

	// Volt's windows take patches as edits; the phone app and older clients take changed messages whole.
	const sessionHost = disposables.add(instantiationService.createInstance(ServerSessionHost, (data: SessionTopicData, full?: () => SessionTopicData) => {
		protocol.publish('sessionEdits', data);
		protocol.publishIfHeard('session', full ?? (() => data));
	}));
	holdersOf = sessionId => sessionHost.holders(sessionId);
	const [history, orchestrator] = instantiationService.invokeFunction(accessor => [accessor.get(IAgentHistoryService), accessor.get(IAgentOrchestratorService)] as const);
	// A chat's Progress list lives in the windows; the turns started here tell the agent about one left open.
	// Saved here too: a turn this server resumes after a restart starts before any window reconnects.
	const progressFile = join(args.userDataDir, 'volt-open-progress.json');
	try {
		restoreOpenProgress(JSON.parse(await fs.readFile(progressFile, 'utf8')));
	} catch {
		// None saved yet, or unreadable: the windows send theirs as they connect.
	}
	let progressWrite = Promise.resolve();
	disposables.add(protocol.registerMethod(PROGRESS_SET_METHOD, (_ctx, chatId, progress) => {
		if (typeof chatId === 'string') {
			setOpenProgress(chatId, isAgentProgress(progress) ? progress : undefined);
			const data = JSON.stringify(openProgressEntries());
			progressWrite = progressWrite.then(() => fs.writeFile(progressFile, data)).catch(err => logService.warn('[volt agent server] could not save the open Progress lists', err));
		}
		return true;
	}));
	await history.whenReady;
	await orchestrator.whenReady;
	disposables.add(instantiationService.createInstance(AgentTurnHostContribution));
	// Harness subagents' chats are written here, where their parent's run streams and the transcripts live.
	const subagentChats = disposables.add(instantiationService.createInstance(HarnessSubagentChats));
	// A cloud task is written into the chat that sent it, from the relay's log of it.
	disposables.add(instantiationService.createInstance(CloudTaskChats));
	disposables.add(protocol.registerMethod('subagents.draw', (_ctx, taskId) => subagentChats.draw(String(taskId))));
	// Moves to another checkout run here: a window's mover does not reach the server's orchestrator.
	disposables.add(instantiationService.createInstance(AgentWorkspaceMover));
	instantiationService.invokeFunction(accessor => accessor.get(IAgentChatForkService));
	instantiationService.invokeFunction(accessor => accessor.get(IAgentOrchestraService));
	// The browser menu's per-chat "Let Agents Use the Browser" lives in a window's storage: it sends its copy.
	instantiationService.invokeFunction(accessor => {
		const browserAccess = accessor.get(IVoltBrowserAccessService);
		disposables.add(protocol.registerMethod('browserAccess.setChoices', (ctx, choices, merge) => {
			// A paired phone must not lift a block the user set on this computer.
			if (ctx.client.role !== 'owner') {
				throw Object.assign(new Error('Only Volt on this computer can change browser access.'), { code: 'Forbidden' });
			}
			// A browser tab keeps its own copy, which knows only the chats changed in it: those are laid over what is here.
			const next: Record<string, boolean> = merge === true ? { ...browserAccess.chatChoices() } : {};
			for (const [sessionId, allowed] of Object.entries(choices && typeof choices === 'object' && !Array.isArray(choices) ? choices : {})) {
				if (typeof allowed === 'boolean') {
					next[sessionId] = allowed;
				}
			}
			browserAccess.setChatChoices(next);
			return true;
		}));
	});
	// Features a window turned off lose their tools here too, before the host MCP server first lists
	// them; the global choice holds while no window is open (customize.md 6.1d).
	disposables.add(new ServerFeatureEnablement(protocol, instantiationService.invokeFunction(accessor => accessor.get(IVoltHostToolService)), storageService));
	disposables.add(instantiationService.createInstance(ToolEngineConnection));
	disposables.add(instantiationService.createInstance(VoltHostMcpBridge));
	// Mode and folder per chat for the host tools (a window's browser automation did this).
	instantiationService.invokeFunction(accessor => accessor.get(IVoltHostToolService).setSessionResolver(disposables.add(new RunModeTracker(accessor.get(IAgentRuntimeService)))));
	// Voice chat keys and call records, one folder per machine (the desktop's main process uses it too):
	// the browser workbench's channel and paired phones' calls (`voice.*`).
	const voiceChat = new VoltVoiceChatService(resolveEnv, logService, join(args.userDataDir, 'volt-voice'));
	disposables.add(instantiationService.createInstance(ServerVoice, protocol, voiceChat));
	// The heap's garbage goes back once the server is quiet (after startup and after the last run).
	disposables.add(new ServerMemoryReducer(instantiationService.invokeFunction(accessor => accessor.get(IAgentRuntimeService)).onDidEmit, undefined, undefined, undefined, undefined, sessionHost.onDidLeaveGarbage));
	disposables.add(instantiationService.createInstance(AgentServerApi, protocol, collections, sessionHost, editsJournal, async (secrets: Record<string, string>) => {
		const imported: string[] = [];
		for (const [key, value] of Object.entries(secrets)) {
			if (typeof value === 'string' && value && !await secretStorage.get(key)) {
				await secretStorage.set(key, value);
				imported.push(key);
			}
		}
		if (imported.length) {
			logService.info(`[volt agent server] imported ${imported.length} provider key(s) from the desktop`);
		}
		return imported;
	}));
	// The agents' terminals run here, in the server's own pty: dev servers outlive every window.
	const terminals = disposables.add(instantiationService.createInstance(ServerTerminals, protocol, collections.get('terminals')!, join(paths.dir, 'terminals.json'), resolveEnv, childLedger));
	const automations = instantiationService.invokeFunction(accessor => accessor.get(IAutomationService));
	void automations.whenReady.catch(err => logService.warn('[volt agent server] automations did not load', err));
	// Webhook triggers run here: deliveries the relay held while nothing was connected, and ones posted to the local URL.
	disposables.add(new ServerRelay(protocol, relay));
	const hookSync = disposables.add(instantiationService.createInstance(AutomationHookSync));
	// Chat apps (Telegram, Slack, Discord and more): nothing runs until one is connected.
	const channels = disposables.add(instantiationService.createInstance(ServerChannels, protocol, {
		dir: paths.dir,
		environmentId: pairing.environmentId,
		whenReady: automations.whenReady,
		attachChat: (chatId, project) => instantiationService.invokeFunction(accessor => attachSessionToProject(accessor.get(IVoltSessionContextService), accessor.get(IAgentWorkspaceService), accessor.get(IAgentHistoryService), chatId, project)),
		relay,
	}));
	hookSync.setDeliveryHandler(delivery => channels.takeDelivery(delivery));
	// The one chat for all of Volt: here, so it answers with no window open.
	disposables.add(new ServerMissionControl(protocol, {
		dir: paths.dir,
		bindScratch: (sessionId, folder) => instantiationService.invokeFunction(accessor => {
			const sessionContext = accessor.get(IVoltSessionContextService);
			const project = sessionContext.registerScratchProject(URI.file(folder), scratchProjectLabel());
			if (sessionContext.bindSession(sessionId, project.id)) {
				history.pinSessionWorkspace(sessionId, { id: AGENT_SCRATCH_WORKSPACE_ID, label: project.displayName, folders: [folder] });
				accessor.get(IAgentWorkspaceService).bindProject(sessionId, bindingFromProject(project));
			}
		}),
	}, history));
	const ownerOnly = (role: string) => {
		if (role !== 'owner') {
			throw Object.assign(new Error('Only Volt on this computer can pair or remove devices.'), { code: 'Forbidden' });
		}
	};
	disposables.add(protocol.registerMethods('pairing', {
		createCode: ctx => {
			ownerOnly(ctx.client.role);
			return pairing.createCode(httpContext);
		},
		environment: () => pairing.descriptor(httpContext),
		devices: ctx => pairing.list(new Set(protocol.listClients().map(client => client.deviceId).filter((id): id is string => !!id)), ctx.client.deviceId),
		rename: (ctx, id, label) => {
			if (ctx.client.deviceId !== id) {
				ownerOnly(ctx.client.role);
			}
			return pairing.rename(String(id), String(label ?? ''));
		},
		revoke: async (ctx, id) => {
			// A device may always remove itself (sign out); only the owner removes others.
			if (ctx.client.deviceId !== id) {
				ownerOnly(ctx.client.role);
			}
			const revoked = await pairing.revoke(String(id));
			if (revoked) {
				setTimeout(() => protocol.closeWhere(client => client.deviceId === id, AgentServerCloseCode.Unauthorized, 'device removed'), 50);
			}
			return revoked;
		},
	}));
	disposables.add(protocol.registerMethods('server', {
		info: () => ({ pid: process.pid, epoch, version: SERVER_VERSION, environmentId: pairing.environmentId, userDataDir: args.userDataDir, clients: protocol.listClients() }),
		shutdown: ctx => {
			ownerOnly(ctx.client.role);
			setTimeout(() => void stop(0), 10);
			return true;
		},
	}));

	//#endregion

	//#region HTTP

	// The checkout in dev, the app's Resources/app when packaged (where this module is bundled into out/).
	const appRoot = FileAccess.asFileUri('').fsPath.replace(/[\\/]out[\\/]?$/, '');
	// Usage and limits: the browser workbench's Usage page, and other machines reading this one's (`/api/usage`).
	const usage = new VoltUsageService(resolveEnv, logService, join(args.userDataDir, 'volt-usage'));
	// Volt's workbench for browsers (VS Code's server, started with the first page load).
	const workbench = disposables.add(instantiationService.createInstance(ServerWorkbench, {
		userDataDir: args.userDataDir,
		serverDir: paths.dir,
		label: machineLabel(),
		environmentId: () => pairing.environmentId,
		authorize: deviceToken => pairing.authorize(deviceToken, 'agent'),
		refresh: deviceToken => pairing.refresh(deviceToken),
		resolveEnv,
		git: instantiationService.invokeFunction(accessor => accessor.get(IVoltGitService)),
		codeIndex,
		sendFile,
		usage,
		voiceChat,
		pullRequests,
		plugins: stdioService,
		ownPorts: () => [httpContext.port, httpContext.tls?.port, tunnelPort].filter((port): port is number => !!port),
	}));
	httpContext = { ...httpContext, workbench: workbench.available };
	// Cloud machines for Volt in a browser: the desktop's service, kept in the server's own folder.
	const cloud = disposables.add(new ServerCloud(protocol, {
		dir: join(paths.dir, 'voltCloud'),
		chatHistoryRoot: join(args.userDataDir, 'User', 'agentSessions'),
		secrets: secretStorage,
		appRoot,
		isOwner: req => workbench.sessionAuth(req)?.role === 'owner',
	}, logService));
	// Pages, diagrams and formulas for the phone and browser apps, and KaTeX's files for them.
	const render = disposables.add(new ServerRender(protocol, history, logService));
	// The names each listener answers to. Any other Host (a DNS-rebound name pointing a web page at
	// this port) is refused before a route runs; the routes still authenticate every request.
	let tunnelPort = 0;
	const loopbackHosts = (): IHostRule => ({ names: loopbackHostNames(httpContext.port) });
	const plainHosts = (): IHostRule => httpContext.network ? { names: [...loopbackHostNames(httpContext.port), ...machineHostNames()], anyIpLiteral: true, suffixes: ['.ts.net'] } : loopbackHosts();
	const networkHosts = (): IHostRule => ({ names: [...loopbackHostNames(httpContext.tls?.port ?? 0), ...machineHostNames()], anyIpLiteral: true, suffixes: ['.ts.net'] });
	// A computer paired over Volt Link opens this listener at a loopback port of its own (`volt-link
	// connect`), so with the link on a loopback Host is accepted on any port. Rebinding cannot forge
	// that: a page on another site reaches a listener only under its own host name.
	const linkLoopbackHosts = (): string[] => tunnels.current('link')?.state === 'on' ? ['127.0.0.1', 'localhost'] : [];
	const tunnelHosts = (): IHostRule => ({ names: [...loopbackHostNames(tunnelPort), ...linkLoopbackHosts(), ...tunnels.urls().map(tunnel => hostOf(tunnel.url)).filter((host): host is string => !!host)] });
	const onUpgrade = (hosts: () => IHostRule) => (req: http.IncomingMessage, socket: Socket, head: Buffer) => {
		if (!hostAllowed(req.headers.host, hosts())) {
			ListenerAuth.rejectUpgrade(socket, { ok: false, status: 403, error: 'host_not_allowed' });
			return;
		}
		const url = new URL(req.url ?? '/', 'http://localhost');
		// A cloud machine's workbench and sockets, for the owner's browser (the machine's session stays here).
		if (cloud.handleUpgrade(req, socket, head)) {
			return;
		}
		if (url.pathname !== '/ws' && workbench.handleUpgrade(req, socket)) {
			return;
		}
		if (url.pathname !== '/ws' || !originAllowed(req.headers.origin, req.headers.host)) {
			socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
			return;
		}
		const ws = acceptWebSocket(req, socket);
		if (ws) {
			// A page that was given no token (a machine's page behind another Volt's proxy, and that
			// page's connection home) is known by the session cookie its own origin sent with the upgrade.
			const session = req.headers.origin && req.headers.origin !== 'vscode-file://vscode-app' ? workbench.sessionAuth(req) : undefined;
			protocol.accept(ws, session ? { auth: session, sessionToken: VOLT_SESSION_SOCKET_TOKEN } : undefined);
		}
	};
	const serve = (context: () => IPairingHttpContext, hosts: () => IHostRule) => (req: http.IncomingMessage, res: http.ServerResponse) => {
		if (!hostAllowed(req.headers.host, hosts())) {
			ListenerAuth.reject(res, { ok: false, status: 403, error: 'host_not_allowed' });
			return;
		}
		if (cloud.handleHttp(req, res)) {
			return;
		}
		void serveHttp(req, res, token, epoch, pairing, workbench, render, context(), usage, logService);
	};
	const server = createListenerServer(serve(() => httpContext, plainHosts));
	server.on('upgrade', onUpgrade(plainHosts));
	// Cloudflare and SSH tunnels forward to a second listener on loopback, opened with the first
	// tunnel: the same routes, but its requests never count as this computer's own browser.
	let tunnelListener: Promise<number> | undefined;
	const tunnels = disposables.add(new ServerTunnels({
		dir: paths.dir,
		environmentId: () => pairing.environmentId,
		resolveEnv,
		port: () => httpContext.tls?.port ?? httpContext.port,
		network: httpContext.network,
		childLedger,
		logService,
		appRoot,
		listen: () => tunnelListener ??= (async () => {
			const tunnelServer = createListenerServer(serve(() => ({ ...httpContext, viaTunnel: true }), tunnelHosts));
			tunnelServer.on('upgrade', onUpgrade(tunnelHosts));
			disposables.add(toDisposable(() => tunnelServer.close()));
			tunnelPort = await listenPreferred(tunnelServer, '127.0.0.1', httpContext.port + 1, true);
			logService.info(`[volt agent server] tunnels forward to http://127.0.0.1:${tunnelPort}`);
			return tunnelPort;
		})().catch(err => {
			tunnelListener = undefined;
			throw err;
		}),
	}));
	const relayAddress = disposables.add(new ServerRelayAddress({
		dir: paths.dir,
		environmentId: () => pairing.environmentId,
		label: machineLabel(),
		relay,
		tunnel: { onDidChange: tunnels.onDidChange, current: () => tunnels.current('cloudflare'), link: () => tunnels.current('link'), start: () => tunnels.start('cloudflare'), stop: () => tunnels.stop('cloudflare') },
		logService,
	}));
	httpContext = { ...httpContext, tunnelUrls: () => tunnels.urls(), relayLink: () => relayAddress.url(), onCode: (code, expiresAt) => tunnels.linkInvite(code, expiresAt) };
	disposables.add(protocol.registerMethods('connect', {
		status: async ctx => {
			ownerOnly(ctx.client.role);
			return { ...await tunnels.status(), relay: relayAddress.status() };
		},
		listener: ctx => {
			ownerOnly(ctx.client.role);
			return tunnels.ensureListener();
		},
		start: async (ctx, kind, options) => {
			ownerOnly(ctx.client.role);
			if (kind === 'relay') {
				return relayAddress.start();
			}
			if (kind !== 'cloudflare' && kind !== 'ssh' && kind !== 'link') {
				throw new Error(`Unknown tunnel: ${String(kind)}`);
			}
			if (kind === 'cloudflare') {
				await relayAddress.tunnelTaken(false);
			}
			return tunnels.start(kind, options as IVoltSshTunnelOptions | IVoltLinkTunnelOptions | undefined);
		},
		stop: async (ctx, kind) => {
			ownerOnly(ctx.client.role);
			if (kind === 'relay') {
				await relayAddress.stop();
			} else if (kind === 'cloudflare' || kind === 'ssh' || kind === 'link') {
				if (kind === 'cloudflare') {
					// Without the tunnel the relay's link leads nowhere.
					await relayAddress.tunnelTaken(true);
				}
				await tunnels.stop(kind);
			}
			return true;
		},
		linkRevoke: (ctx, options) => {
			ownerOnly(ctx.client.role);
			return tunnels.linkRevoke(String((options as { id?: unknown } | undefined)?.id ?? ''));
		},
		installCloudflared: ctx => {
			ownerOnly(ctx.client.role);
			return tunnels.installCloudflared();
		},
	}));
	// With network access on, devices pair over plain HTTP on the network, as the phone app expects
	// (it has no way to pin a self-signed certificate). A second listener also speaks TLS with this
	// server's own certificate for clients that can pin it. Routes for this computer only still
	// require a loopback peer.
	const port = await listenPreferred(server, args.host, args.port ?? preferredAgentServerPort(args.userDataDir), args.port === undefined);
	httpContext = { ...httpContext, port };
	let tlsPort: number | undefined;
	if (httpContext.network) {
		const identity = await loadOrCreateListenerIdentity(join(paths.dir, 'tls'), `Volt on ${machineLabel()}`);
		const tlsServer = createTlsListenerServer(identity, serve(() => ({ ...httpContext, viaNetwork: true }), networkHosts));
		tlsServer.on('upgrade', onUpgrade(networkHosts));
		disposables.add(toDisposable(() => tlsServer.close()));
		tlsPort = await listenPreferred(tlsServer, args.host, port + 2, true);
		httpContext = { ...httpContext, tls: { port: tlsPort, fingerprint: identity.fingerprint, fingerprintHex: identity.fingerprintHex } };
		logService.info(`[volt agent server] devices on the network connect to https://${args.host}:${tlsPort} (certificate SHA-256 ${identity.fingerprintHex})`);
	}
	void tunnels.resume().catch(err => logService.warn('[volt agent server] could not start the saved tunnels', err)).then(() => relayAddress.resume()).catch(err => logService.warn('[volt agent server] could not restore the relay link', err));
	const info: IAgentServerRuntimeInfo = {
		version: 1,
		pid: process.pid,
		host: args.host,
		port,
		epoch,
		serverVersion: SERVER_VERSION,
		startedAt: Date.now(),
		appRoot,
		...(product.commit ? { commit: product.commit } : {}),
		...(tlsPort ? { tlsPort } : {}),
	};
	await writeAgentServerRuntime(paths, info);
	logService.info(`[volt agent server] listening on http://${httpContext.network ? '127.0.0.1' : args.host}:${port} (epoch ${epoch})`);
	// A revoked device, or one whose token expired, is disconnected within 5 s (INV-08): its socket
	// and the browser workbench's connections opened with its cookie. Only while a device is connected:
	// the desktop's own server, with no device, does not wake for it.
	const sweep = disposables.add(new OnDemandSweep(DEVICE_SWEEP_MS, () => protocol.listClients().some(client => !!client.deviceId) || workbench.deviceSockets > 0, () => {
		protocol.closeWhere(client => !!client.deviceId && !pairing.isActive(client.deviceId), AgentServerCloseCode.Unauthorized, 'device removed or expired');
		workbench.closeInactive(deviceId => pairing.isActive(deviceId));
	}));
	disposables.add(protocol.onDidChangeClients(() => sweep.wake()));
	disposables.add(workbench.onDidAddDeviceSocket(() => sweep.wake()));
	sweep.wake();

	//#endregion

	let stopping = false;
	async function stop(code: number): Promise<void> {
		if (stopping) {
			return;
		}
		stopping = true;
		logService.info('[volt agent server] stopping');
		protocol.closeAll();
		server.close();
		try {
			await lifecycleService.shutdown();
			await workbench.releaseMachine();
			// Its terminals stop with the server: the next one lists them as stopped, restartable.
			// First, so no message arrives for chats that are being closed.
			channels.dispose();
			await channels.flush();
			await terminals.saveRecords();
			await editsJournal.flush();
			await history.flushAll();
			await storageService.close();
		} catch (err) {
			logService.error('[volt agent server] error while stopping', err);
		}
		await clearAgentServerRuntime(paths, process.pid).catch(() => undefined);
		disposables.dispose();
		process.exit(code);
	}
	disposables.add(toDisposable(() => server.close()));
	process.on('SIGTERM', () => void stop(0));
	process.on('SIGINT', () => void stop(0));
	const sessions = collections.get('sessions')!;
	const runsIdle = () => sessions.keys().every(key => (sessions.get(key) as { activeRun?: { status?: string } } | undefined)?.activeRun?.status !== 'running');
	// The Bun build carries its code inside the executable: recompiled `out/` files are not what it runs.
	if (process.env['VSCODE_DEV'] && !product.commit && !isBunRuntime) {
		disposables.add(restartWhenStale(join(appRoot, 'out'), runsIdle, () => void stop(AGENT_SERVER_RESTART_EXIT_CODE), logService));
	}
	const busy = () => terminals.hasLive()
		? 'an agent terminal is running'
		: tunnels.active
			? 'a tunnel is open for other devices'
			: channels.active
				? 'a chat app is connected'
				: automations.list().some(automation => automation.enabled && automation.triggers.some(trigger => trigger.provider === 'schedule'))
					? 'an automation is scheduled'
					: hookedTriggers(automations.list()).some(({ automation }) => automation.enabled)
						? 'an automation waits for webhooks'
						: undefined;
	disposables.add(stopWhenIdle({ clients: () => protocol.listClients().map(client => client.kind), onDidChangeClients: protocol.onDidChangeClients, runsIdle, orchestrator, network: args.host !== '127.0.0.1' && args.host !== 'localhost', busy, stop: () => void stop(0), logService }));
	process.on('uncaughtException', err => logService.error('[volt agent server] uncaught exception', err));
	process.on('unhandledRejection', err => logService.error('[volt agent server] unhandled rejection', err));
}

/** How often connections of revoked or expired devices are looked for (INV-08 allows 5 s). */
const DEVICE_SWEEP_MS = 2_000;

/** This computer's own names a device on the network may use (`Leuls-MacBook-Pro.local`). */
function machineHostNames(): string[] {
	const name = hostname().toLowerCase();
	const bare = name.replace(/\.(local|lan|home)$/, '');
	return [...new Set([name, bare, `${bare}.local`])];
}

/** `host:port` of a URL as a browser sends it in `Host` (the port only when not the scheme's default). */
function hostOf(url: string): string | undefined {
	try {
		return new URL(url).host.toLowerCase();
	} catch {
		return undefined;
	}
}

/**
 * The socket accepts the desktop renderer, the browser workbench served here, the phone app, and
 * Node clients (no Origin). An Origin authenticates nothing: every connection still has to present
 * a token in its hello. This only stops other web pages from trying.
 */
function originAllowed(origin: string | undefined, host: string | undefined): boolean {
	if (!origin) {
		return true;
	}
	if (origin === 'vscode-file://vscode-app') {
		return true;
	}
	try {
		return new URL(origin).host === host;
	} catch {
		return false;
	}
}

const MIME: Record<string, string> = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.svg': 'image/svg+xml',
	'.png': 'image/png',
	'.ttf': 'font/ttf',
	'.woff2': 'font/woff2',
	'.map': 'application/json; charset=utf-8',
	'.webmanifest': 'application/manifest+json; charset=utf-8',
	'.ico': 'image/x-icon',
	'.webp': 'image/webp',
	'.woff': 'font/woff',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.gif': 'image/gif',
	'.wasm': 'application/wasm',
	'.txt': 'text/plain; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.mp3': 'audio/mpeg',
	'.otf': 'font/otf',
	'.scm': 'text/plain; charset=utf-8',
};

/** Compressed copies of the served files (the app is a few MB); main() gives it a disk cache. */
let compressedCopies = new CompressedCopies(undefined);
/** Requests that came in through a tunnel: from loopback, but not from this computer's browser. */
const tunnelRequests = new WeakSet<http.IncomingMessage>();

/** This computer's own browser: over loopback, not through a tunnel. */
function fromThisComputer(req: http.IncomingMessage): boolean {
	return isLoopbackAddress(req.socket.remoteAddress) && !tunnelRequests.has(req);
}

async function serveHttp(req: http.IncomingMessage, res: http.ServerResponse, token: string, epoch: string, pairing: ServerPairing, workbench: ServerWorkbench, render: ServerRender, ctx: IPairingHttpContext, usage: VoltUsageService, logService: ILogService): Promise<void> {
	if (ctx.viaTunnel) {
		tunnelRequests.add(req);
	}
	if (await pairing.handleHttp(req, res, ctx)) {
		return;
	}
	if (req.url?.startsWith(MACHINE_USAGE_PATH)) {
		await serveUsage(req, res, bearer => secretsEqual(bearer, token) || !!pairing.authorize(bearer, 'usage'), usage, logService);
		return;
	}
	if (await workbench.handleHttp(req, res)) {
		return;
	}
	if (await render.handleHttp(req, res)) {
		return;
	}
	const url = new URL(req.url ?? '/', 'http://localhost');
	if (url.pathname === '/health') {
		// Answers only with the token, so a stray process on the port can't pass for the server.
		const ok = secretsEqual(bearerToken(req), token);
		res.writeHead(ok ? 200 : 401, { 'Content-Type': 'application/json' });
		res.end(JSON.stringify(ok ? { ok: true, pid: process.pid, epoch } : { ok: false }));
		return;
	}
	if (url.pathname === VOLT_PAIRING_CODE_PATH || url.pathname === VOLT_LOCAL_LINK_PATH) {
		// Tools on this computer (`npx volt-run pair`) make pairing codes with the server's own
		// token, and the desktop app makes the one-time nonce of the local web page it opens; Volt's
		// windows ask for codes over the socket. Never through a tunnel or the network listener.
		if (req.method !== 'POST') {
			sendJson(res, 405, { error: 'method_not_allowed' });
		} else if (ctx.viaTunnel || ctx.viaNetwork || !isLoopbackAddress(req.socket.remoteAddress) || !secretsEqual(bearerToken(req), token)) {
			sendJson(res, 401, { error: 'unauthorized' });
		} else {
			sendJson(res, 200, url.pathname === VOLT_LOCAL_LINK_PATH ? pairing.createLocalNonce() : pairing.createCode(ctx));
		}
		return;
	}
	if (url.pathname === VOLT_SANDBOX_WORKLOADS_PATH || url.pathname === `${VOLT_SANDBOX_WORKLOADS_PATH}/stop`) {
		// P6: the desktop app's window lists and stops the sandboxed hosts it asked this server for; only it (the server's own token, this computer).
		const stop = url.pathname !== VOLT_SANDBOX_WORKLOADS_PATH;
		if (req.method !== (stop ? 'POST' : 'GET')) {
			sendJson(res, 405, { error: 'method_not_allowed' });
		} else if (ctx.viaTunnel || ctx.viaNetwork || !isLoopbackAddress(req.socket.remoteAddress) || !secretsEqual(bearerToken(req), token)) {
			sendJson(res, 401, { error: 'unauthorized' });
		} else if (stop) {
			sendJson(res, 200, { stopped: await workbench.stopSandboxWorkload(url.searchParams.get('id') ?? '') });
		} else {
			sendJson(res, 200, { workloads: await workbench.sandboxWorkloads() });
		}
		return;
	}
	if (url.pathname === VOLT_EXTHOST_TICKET_PATH) {
		// P6: the desktop app runs its sandboxed extensions' hosts here; only it (the server's own token, this computer) gets a ticket.
		if (req.method !== 'POST') {
			sendJson(res, 405, { error: 'method_not_allowed' });
		} else if (ctx.viaTunnel || ctx.viaNetwork || !isLoopbackAddress(req.socket.remoteAddress) || !secretsEqual(bearerToken(req), token)) {
			sendJson(res, 401, { error: 'unauthorized' });
		} else if (!workbench.available) {
			sendJson(res, 404, { error: 'no_workbench' });
		} else {
			// The desktop's own extension folder, as its main process names it (the same user, this computer).
			const body = await readBody(req, 8 * 1024).catch(() => '');
			let extensionsDir: unknown;
			try {
				extensionsDir = body ? (JSON.parse(body) as { extensionsDir?: unknown }).extensionsDir : undefined;
			} catch {
				extensionsDir = undefined;
			}
			sendJson(res, 200, await workbench.issueExtensionHostTicket(typeof extensionsDir === 'string' ? extensionsDir : undefined));
		}
		return;
	}
	// The browser's way in: `/` and pairing links sign it in, then it continues to the workbench.
	if (handleSignIn(req, res, { label: machineLabel(), workbench: workbench.available, signedIn: request => workbench.signedIn(request) })) {
		return;
	}
	res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
	res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
	res.end(JSON.stringify(body));
}

/**
 * Another machine's Volt reading this one's usage: `GET /api/usage` answers this machine's own
 * usage and limits, `POST /api/usage/redeem` spends a reset credit for a login held here. Both
 * need the server's token or a paired device's, like the socket.
 */
async function serveUsage(req: http.IncomingMessage, res: http.ServerResponse, authorized: (bearer: string) => boolean, usage: VoltUsageService, logService: ILogService): Promise<void> {
	const bearer = bearerToken(req);
	if (!bearer || !authorized(bearer)) {
		sendJson(res, 401, { error: 'unauthorized' });
		return;
	}
	try {
		const url = new URL(req.url ?? '/', 'http://localhost');
		if (url.pathname === MACHINE_USAGE_PATH && req.method === 'GET') {
			sendJson(res, 200, await usage.getMachineReport(url.searchParams.get('force') === '1'));
			return;
		}
		if (url.pathname === MACHINE_REDEEM_PATH && req.method === 'POST') {
			const body = JSON.parse(await readBody(req, 4096)) as { provider?: unknown; accountId?: unknown };
			if (!VOLT_USAGE_PROVIDERS.includes(body.provider as VoltUsageProvider) || typeof body.accountId !== 'string') {
				sendJson(res, 400, { error: 'Bad request.', settled: true });
				return;
			}
			sendJson(res, 200, { outcome: await usage.redeemLocal(body.provider as VoltUsageProvider, body.accountId) });
			return;
		}
		sendJson(res, 404, { error: 'Not found.' });
	} catch (err) {
		logService.warn('[volt agent server] usage request failed', err);
		sendJson(res, 500, { error: err instanceof Error ? err.message : String(err), settled: err instanceof ResetCreditError ? err.settled : false });
	}
}

function readBody(req: http.IncomingMessage, limit: number): Promise<string> {
	return new Promise((resolve, reject) => {
		let body = '';
		req.setEncoding('utf8');
		req.on('data', (chunk: string) => {
			body += chunk;
			if (body.length > limit) {
				reject(new Error('Request too large.'));
				req.destroy();
			}
		});
		req.on('end', () => resolve(body));
		req.on('error', reject);
	});
}

/**
 * Sends a file with an ETag, compressed when the browser takes it, and cached for good when
 * `immutable` (its name changes with its content). Resolves false when there is no such file.
 */
async function sendFile(req: http.IncomingMessage, res: http.ServerResponse, served: string, immutable: boolean): Promise<boolean> {
	try {
		const stat = await fs.stat(served);
		if (!stat.isFile()) {
			return false;
		}
		// The tag a browser that keeps the workbench's files names them by (serverStaticCheck.ts).
		const etag = staticFileTag(stat);
		const headers: Record<string, string> = {
			'Content-Type': MIME[extname(served)] ?? 'application/octet-stream',
			'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
			'X-Content-Type-Options': 'nosniff',
			'ETag': etag,
			'Vary': 'Accept-Encoding',
		};
		if (req.headers['if-none-match'] === etag) {
			res.writeHead(304, headers).end();
			return true;
		}
		let data: Buffer | undefined;
		const encoding = COMPRESSIBLE.has(extname(served)) && stat.size > 1024 ? preferredEncoding(req.headers['accept-encoding']) : undefined;
		if (encoding) {
			// Another device (a phone over Wi-Fi or a tunnel) gets a large file's smallest copy once it is made.
			const local = fromThisComputer(req);
			const copy = compressedCopies.copy(served, stat.mtimeMs, encoding, !local);
			// Over loopback compressing only costs time (seconds for the workbench's bundle on a fresh
			// server): this computer's browser gets the file as it is until the copy is made.
			if (copy.ready || !local) {
				data = copy.ready ?? await copy.data;
				headers['Content-Encoding'] = encoding;
			}
		}
		data ??= await fs.readFile(served);
		headers['Content-Length'] = String(data.length);
		res.writeHead(200, headers);
		res.end(req.method === 'HEAD' ? undefined : data);
		return true;
	} catch {
		return false;
	}
}

/** Appends to a file and waits until the bytes are on disk. */
async function appendDurably(file: URI, text: string): Promise<void> {
	const handle = await fs.open(file.fsPath, 'a');
	try {
		await handle.appendFile(text, 'utf8');
		await handle.datasync();
	} finally {
		await handle.close();
	}
}
