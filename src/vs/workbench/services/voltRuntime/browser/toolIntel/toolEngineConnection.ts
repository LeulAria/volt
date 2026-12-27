/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { delimiter } from '../../../../../base/common/path.js';
import { env } from '../../../../../base/common/process.js';
import { isWindows } from '../../../../../base/common/platform.js';
import { joinPath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IPathService } from '../../../path/common/pathService.js';
import { IVoltHostToolService } from '../../common/hostTools.js';
import { TOOL_SLIM_LISTS_SETTING } from '../../common/toolIntel/toolListing.js';
import { ICatalogEntry } from '../../common/toolIntel/toolRouter.js';
import { loadInstructions } from '../prompt/instructionsLoader.js';

export const TOOL_ENGINE_SETTING = 'volt.agent.tools.engine';
const STORAGE_KEY = 'volt.toolIntel.ledger';

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'volt.agent.tools',
	title: localize('voltToolIntel.configTitle', "Agent Tools"),
	type: 'object',
	properties: {
		[TOOL_ENGINE_SETTING]: {
			type: 'boolean', default: true,
			description: localize('voltToolIntel.engine', "Repairs, shares and explains the calls agents make to Volt's tools, keeps very long results out of their context, and learns from what worked. Off: calls are only measured. Permissions apply the same either way."),
		},
		[TOOL_SLIM_LISTS_SETTING]: {
			type: 'boolean', default: true,
			description: localize('voltToolIntel.slimLists', "Gives agents that show their model every tool at once (Codex, Cursor and others) a short description of the less common tools; they read the full one when they need it. Applies to agents started from now on."),
		},
	},
});

/** Command line programs agents have good uses for, when they are installed. */
const PROGRAMS: readonly { readonly name: string; readonly description: string }[] = [
	{ name: 'gh', description: 'GitHub from the command line: pull requests, issues, releases, workflow runs and their logs, the API.' },
	{ name: 'git', description: 'Version control: status, diff, log, blame, branch, commit, worktree.' },
	{ name: 'rg', description: 'ripgrep: searches text in files. instant_grep gives the same results from an index.' },
	{ name: 'jq', description: 'Reads, filters and reshapes JSON.' },
	{ name: 'ffmpeg', description: 'Converts, cuts, joins and extracts audio and video.' },
	{ name: 'magick', description: 'ImageMagick: converts, resizes, crops and composites images.' },
	{ name: 'pandoc', description: 'Converts documents between Markdown, HTML, Word and PDF.' },
	{ name: 'docker', description: 'Containers: build, run, compose, logs. docker_ensure starts it.' },
	{ name: 'kubectl', description: 'Kubernetes clusters: pods, logs, deployments.' },
	{ name: 'aws', description: 'Amazon Web Services from the command line.' },
	{ name: 'gcloud', description: 'Google Cloud from the command line.' },
	{ name: 'vercel', description: 'Vercel deployments, logs and environment variables.' },
	{ name: 'psql', description: 'PostgreSQL client: runs SQL. The ide tool\'s db reads databases with structured results.' },
	{ name: 'sqlite3', description: 'SQLite client: runs SQL on a database file.' },
	{ name: 'xcodebuild', description: 'Builds and tests Xcode projects.' },
	{ name: 'adb', description: 'Android Debug Bridge: installs apps and reads logcat.' },
];

/**
 * What the tool engine needs from around it: its measurements between sessions, the user's settings, and
 * the skills and programs `tool_find` ranks beside Volt's tools. One where the agents run.
 */
export class ToolEngineConnection extends Disposable {

	private skills: { readonly folder: string; readonly at: number; readonly entries: Promise<readonly ICatalogEntry[]> } | undefined;
	private programs: Promise<readonly ICatalogEntry[]> | undefined;

	constructor(
		@IVoltHostToolService hostTools: IVoltHostToolService,
		@IStorageService storageService: IStorageService,
		@IConfigurationService configurationService: IConfigurationService,
		@IFileService private readonly fileService: IFileService,
		@IPathService private readonly pathService: IPathService,
	) {
		super();
		const engine = hostTools.engine;
		if (!engine) {
			return;
		}
		engine.restore(storageService.get(STORAGE_KEY, StorageScope.APPLICATION));
		const save = () => storageService.store(STORAGE_KEY, JSON.stringify(engine.ledger), StorageScope.APPLICATION, StorageTarget.MACHINE);
		const soon = this._register(new RunOnceScheduler(save, 5_000));
		this._register(engine.onDidRecord(() => { if (!soon.isScheduled()) { soon.schedule(); } }));
		this._register(toDisposable(() => { if (soon.isScheduled()) { save(); } }));
		const read = () => { engine.enabled = configurationService.getValue(TOOL_ENGINE_SETTING) !== false; };
		read();
		this._register(configurationService.onDidChangeConfiguration(e => { if (e.affectsConfiguration(TOOL_ENGINE_SETTING)) { read(); } }));
		this._register(engine.addSource({ id: 'skills', list: chat => this.listSkills(chat.cwd) }));
		this._register(engine.addSource({ id: 'programs', list: () => this.programs ??= this.listPrograms() }));
	}

	private listSkills(cwd: string | undefined): Promise<readonly ICatalogEntry[]> {
		const folder = cwd ?? '';
		if (this.skills?.folder !== folder || Date.now() - this.skills.at > 60_000) {
			const entries = this.pathService.userHome().then(home => loadInstructions(this.fileService, cwd ? URI.file(cwd) : undefined, home))
				.then(({ skills }) => skills.map((skill): ICatalogEntry => ({ name: skill.name, kind: 'skill', description: skill.description, use: `read ${skill.source.startsWith('file:') ? URI.parse(skill.source).fsPath : skill.source} and follow it` })));
			this.skills = { folder, at: Date.now(), entries };
		}
		return this.skills.entries;
	}

	/** Those of `PROGRAMS` found on the path. An agent server started at login has a short one, so the usual folders are added. */
	private async listPrograms(): Promise<readonly ICatalogEntry[]> {
		const folders = [...new Set([...(env['PATH'] ?? '').split(delimiter), ...(isWindows ? [] : ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'])])].filter(folder => folder.length > 1);
		const found = await Promise.all(PROGRAMS.map(async program => {
			for (const folder of folders) {
				if (await this.fileService.exists(joinPath(URI.file(folder), isWindows ? `${program.name}.exe` : program.name)).catch(() => false)) {
					return program;
				}
			}
			return undefined;
		}));
		return found.filter(program => program !== undefined).map(program => ({ ...program, kind: 'cli' as const, use: `in your shell: ${program.name} ...` }));
	}
}
