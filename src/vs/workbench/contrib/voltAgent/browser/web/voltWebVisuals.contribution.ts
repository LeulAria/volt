/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The agents' visual tools in the browser workbench: render_chart, html_render, html_preview, the
// galleries, the design canvas, the motion tools and the playgrounds, registered as the desktop
// registers them. What the desktop's main process does for them (hidden pages measured,
// screenshotted and printed, films drawn, playground files kept) the agent server does here, with
// its render helper (Volt's own Chromium) for the pages.

import { Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { joinPath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { ProxyChannel } from '../../../../../base/parts/ipc/common/ipc.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { BrandedService, IInstantiationService, ServiceIdentifier } from '../../../../../platform/instantiation/common/instantiation.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IVoltPlayground } from '../../../../../platform/voltBrowser/common/browserAgent.js';
import { IVoltPlaygroundStore, playgroundServerPath, VOLT_PLAYGROUNDS_CHANNEL_NAME } from '../../../../../platform/voltBrowser/common/playgrounds.js';
import { IVoltMotionService, VOLT_MOTION_CHANNEL_NAME } from '../../../../../platform/voltMotion/common/voltMotion.js';
import { IVoltVisualPreviewService, VOLT_VISUAL_PREVIEW_CHANNEL_NAME } from '../../../../../platform/voltVisualPreview/common/voltVisualPreview.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { IEditorGroupsService } from '../../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IBrowserWorkbenchEnvironmentService } from '../../../../services/environment/browser/environmentService.js';
import { IRemoteAgentService } from '../../../../services/remote/common/remoteAgentService.js';
import { IVoltHostToolCall, IVoltHostToolResult, IVoltHostToolService } from '../../../../services/voltRuntime/common/hostTools.js';
import { IAgentDevicesService } from '../devices/agentDevicesService.js';
import { MotionToolProvider } from '../motion/agentMotionTools.js';
import { AgentPlaygroundTools } from '../playground/agentPlaygroundTools.js';
import { AgentVisualsContribution } from '../visuals/agentVisualsContribution.js';

/** A machine service of the agent server, over the workbench's remote connection. */
function registerServerService<T>(id: ServiceIdentifier<T>, channelName: string): void {
	class ServerService {
		constructor(@IRemoteAgentService remoteAgentService: IRemoteAgentService) {
			const connection = remoteAgentService.getConnection();
			if (!connection) {
				throw new Error(`Volt's ${channelName} service needs the server connection.`);
			}
			return ProxyChannel.toService<T & object>(connection.getChannel(channelName)) as ServerService;
		}
	}
	registerSingleton(id, ServerService as unknown as new (...services: BrandedService[]) => T, InstantiationType.Delayed);
}

// Pages are measured, screenshotted and printed, and films drawn, by the agent server's render helper.
registerServerService(IVoltVisualPreviewService, VOLT_VISUAL_PREVIEW_CHANNEL_NAME);
registerServerService(IVoltMotionService, VOLT_MOTION_CHANNEL_NAME);

/**
 * screens_capture can also photograph simulators and phones, which the desktop app drives: a
 * browser tab captures web pages only. The visual tools get this in place of the desktop's service
 * (the rest of the window goes on without one): no device is ever there, and one asked for says why.
 */
class WebAgentDevicesService {
	constructor() {
		const none: Record<string, unknown> = {
			hosts: () => [],
			cached: () => [],
			list: () => Promise.resolve([]),
			keyOf: () => '',
			find: () => undefined,
			canStream: () => false,
			hideSimulatorApp: () => undefined,
			prewarmStream: () => Promise.resolve(),
			chatDevices: () => [],
			chatsUsing: () => [],
			attachToChat: () => undefined,
			detachFromChat: () => undefined,
		};
		return new Proxy(Object.create(null), {
			get: (_target, property) => {
				if (typeof property !== 'string' || property === 'then' || property === '_serviceBrand') {
					return undefined;
				}
				if (Object.prototype.hasOwnProperty.call(none, property)) {
					return none[property];
				}
				if (/^on[A-Z]/.test(property)) {
					return Event.None;
				}
				return () => Promise.reject(new Error(localize('volt.web.devices', "Simulators and devices need the Volt desktop app.")));
			},
		}) as WebAgentDevicesService;
	}
}
function machineTmpDir(environmentService: IBrowserWorkbenchEnvironmentService): URI {
	const config = (environmentService.options as { voltAgentServer?: { tmpDir?: string; userDataDir?: string } } | undefined)?.voltAgentServer;
	// `file:` is the machine's disk in Volt's browser workbench (web.main.ts).
	return config?.tmpDir ? URI.file(config.tmpDir) : joinPath(URI.file(config?.userDataDir ?? '/tmp'), 'tmp');
}

class WebAgentVisualsContribution extends AgentVisualsContribution {
	constructor(
		@IVoltHostToolService hostTools: IVoltHostToolService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IBrowserWorkbenchEnvironmentService environmentService: IBrowserWorkbenchEnvironmentService,
		@IEditorService editorService: IEditorService,
		@IEditorGroupsService editorGroupsService: IEditorGroupsService,
		@IConfigurationService configurationService: IConfigurationService,
	) {
		const withDevices = instantiationService.createChild(new ServiceCollection([IAgentDevicesService, new WebAgentDevicesService() as unknown as IAgentDevicesService]));
		super(joinPath(machineTmpDir(environmentService), 'volt-screens'), hostTools, withDevices, editorService, editorGroupsService, configurationService);
		this._register(withDevices);
	}
}

registerWorkbenchContribution2(AgentVisualsContribution.ID, WebAgentVisualsContribution, WorkbenchPhase.BlockRestore);

/**
 * A playground in a browser tab: the agent server keeps and serves it (under a path with its
 * secret, on the address this page came from), it opens in a new tab, and the agent gets what the
 * page looks like from the render helper, which loads it on the machine.
 */
class WebPlaygroundTools extends AgentPlaygroundTools {

	constructor(
		store: IVoltPlaygroundStore,
		commands: ICommandService,
		private readonly preview: IVoltVisualPreviewService,
		private readonly opener: IOpenerService,
		private readonly logService: ILogService,
	) {
		super(store, commands);
	}

	/** Where this browser (and the user) reaches the page: this server's address, not the machine's loopback. */
	protected override pageUrl(playground: IVoltPlayground, entry: string): string {
		return new URL(playgroundServerPath(playground, entry), mainWindow.location.origin).toString();
	}

	protected override describe(playground: IVoltPlayground): string {
		return super.describe({ ...playground, url: this.pageUrl(playground, '') });
	}

	protected override async open(_sessionId: string, playground: IVoltPlayground, entry: string, args: Record<string, unknown>, _call: IVoltHostToolCall | undefined, lines: string[]): Promise<IVoltHostToolResult> {
		const url = this.pageUrl(playground, entry);
		// A new tab (the browser asks first when it blocks pop-ups: a tool's call is not a click).
		void this.opener.open(URI.parse(url), { openExternal: true }).catch(err => this.logService.warn('[volt] the playground did not open in a tab', err));
		lines.push(`- Opened in a new browser tab: ${url}`);
		lines.push('- Its files are under that address, so link and fetch them with relative paths ("app.js", "api/stats"), not "/app.js".');
		return this.look(playground, entry, args, lines);
	}

	protected override async test(sessionId: string, playground: IVoltPlayground, entry: string, args: Record<string, unknown>, call: IVoltHostToolCall | undefined, lines: string[]): Promise<IVoltHostToolResult> {
		lines.push('- The steps did not run: they drive the in-app browser, which needs the Volt desktop app. The screenshot below is the page as it loads.');
		return this.open(sessionId, playground, entry, args, call, lines);
	}

	protected override async reload(_sessionId: string, playground: IVoltPlayground, args: Record<string, unknown>, _call: IVoltHostToolCall | undefined, lines: string[]): Promise<IVoltHostToolResult> {
		if (Array.isArray(args.steps) && args.steps.length) {
			lines.push('- The steps did not run: they drive the in-app browser, which needs the Volt desktop app.');
		}
		lines.push('- Reload its tab to see the change.');
		return this.look(playground, playground.files.includes('index.html') ? '' : playground.files.find(file => file.endsWith('.html')) ?? '', args, lines);
	}

	/** The page as it loads on the machine (its own loopback address): a screenshot, and what it logged. */
	private async look(playground: IVoltPlayground, entry: string, args: Record<string, unknown>, lines: string[]): Promise<IVoltHostToolResult> {
		const width = typeof args.width === 'number' ? Math.round(args.width) : 1280;
		const height = typeof args.height === 'number' ? Math.round(args.height) : (width <= 480 ? 844 : 900);
		let id: string | undefined;
		try {
			const page = await this.preview.openPage({ url: super.pageUrl(playground, entry), width, height, mobile: width <= 480 });
			id = page.id;
			lines.push(`- Page: "${page.title}" ${page.loaded ? 'loaded' : 'still loading'}${page.status ? ` (HTTP ${page.status})` : ''} at ${width}x${height}.`);
			const logged = await this.preview.takePageConsole(id);
			if (logged.length) {
				lines.push('- Console:', ...logged.slice(0, 20).map(message => `  - ${message.level}: ${message.text.slice(0, 400)}`));
			}
			const shot = await this.preview.capturePage(id, { quality: 80 });
			return { text: lines.join('\n'), image: `data:image/jpeg;base64,${shot.jpeg}` };
		} catch (err) {
			lines.push(`- Could not look at the page: ${err instanceof Error ? err.message : String(err)}`);
			return { text: lines.join('\n') };
		} finally {
			if (id) {
				void this.preview.closePage(id).catch(() => undefined);
			}
		}
	}
}

/** The motion tools and the playgrounds, as the desktop's agentMotion and agentPlayground contributions register them. */
class WebAgentMotionAndPlaygroundContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.voltWebAgentMotionAndPlayground';

	constructor(
		@IVoltHostToolService hostTools: IVoltHostToolService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IRemoteAgentService remoteAgentService: IRemoteAgentService,
		@ICommandService commands: ICommandService,
		@IVoltVisualPreviewService preview: IVoltVisualPreviewService,
		@IOpenerService opener: IOpenerService,
		@ILogService logService: ILogService,
	) {
		super();
		this._register(hostTools.registerToolProvider(this._register(instantiationService.createInstance(MotionToolProvider))));
		const connection = remoteAgentService.getConnection();
		if (connection) {
			const store = ProxyChannel.toService<IVoltPlaygroundStore>(connection.getChannel(VOLT_PLAYGROUNDS_CHANNEL_NAME));
			this._register(hostTools.registerToolProvider(new WebPlaygroundTools(store, commands, preview, opener, logService)));
		}
	}
}

registerWorkbenchContribution2(WebAgentMotionAndPlaygroundContribution.ID, WebAgentMotionAndPlaygroundContribution, WorkbenchPhase.BlockRestore);
