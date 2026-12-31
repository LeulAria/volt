/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { streamToBuffer, VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { basename, joinPath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { asJson, asText, IRequestService } from '../../../../../platform/request/common/request.js';
import { IVoltSkillsDirectoryService } from '../../../../../platform/voltMarketplace/common/voltMarketplace.js';
import { IAuthenticationService } from '../../../../services/authentication/common/authentication.js';
import { IVoltQueryCache } from '../../../../services/voltRuntime/browser/queryCache.js';
import { AgentCustomizationKind, readJsonFile, safeItemName } from './agentCustomize.js';
import { IAgentCustomizeService } from './agentCustomizeService.js';
import { frontmatterValue, parseFrontmatterDocument } from './agentFrontmatter.js';

export const IAgentMarketplaceService = createDecorator<IAgentMarketplaceService>('voltAgentMarketplaceService');

/** A skill listed on skills.sh. */
export interface ISkillsShSkill {
	/** `owner/repo/skillId`. */
	readonly id: string;
	/** `owner/repo` on GitHub (a few entries name another host). */
	readonly source: string;
	readonly skillId: string;
	readonly name: string;
	readonly installs: number;
}

/** A skill's SKILL.md and the files around it, found in its GitHub repository. */
export interface ISkillsShDetail {
	readonly skill: ISkillsShSkill;
	/** `owner/repo` on GitHub. */
	readonly repo: string;
	readonly description: string;
	/** Repository path of the skill folder. */
	readonly folder: string;
	readonly files: readonly string[];
	readonly ref: string;
	readonly url: string;
}

/** Where a file of a listing opens: its page on GitHub (in the browser beside the page), or a file on disk. */
export type MarketplaceLink = { readonly kind: 'url'; readonly url: string } | { readonly kind: 'file'; readonly resource: URI };

/** One MCP server, skill, subagent, rule, command or hook event a plugin brings. */
export interface IMarketplacePluginContent {
	readonly kind: AgentCustomizationKind;
	readonly name: string;
	readonly link: MarketplaceLink;
}

export interface IMarketplacePluginDetail {
	readonly contents: readonly IMarketplacePluginContent[];
	/** The plugin's folder or repository. */
	readonly page?: MarketplaceLink;
}

export type MarketplacePluginSource =
	| { readonly kind: 'path'; readonly path: string }
	| { readonly kind: 'github'; readonly repo: string; readonly ref?: string; readonly path?: string }
	| { readonly kind: 'unsupported'; readonly label: string };

export interface IMarketplacePlugin {
	readonly name: string;
	readonly description: string;
	readonly author: string;
	readonly category?: string;
	readonly homepage?: string;
	readonly source: MarketplacePluginSource;
	/** The marketplace it is listed in. */
	readonly marketplace: string;
	/** Installed for Claude Code, Cursor or Volt. */
	readonly installed: boolean;
	/** Installed into Volt's own plugins folder (can be removed from Volt). */
	readonly installedInVolt: boolean;
}

export interface IMarketplace {
	/** `claude-plugins-official`. */
	readonly name: string;
	/** "Claude Plugins Official". */
	readonly displayName: string;
	readonly description: string;
	readonly owner: string;
	/** Where it was registered: Claude Code's list, Volt's own, or one Volt lists out of the box (read from GitHub). */
	readonly registry: 'claude' | 'volt' | 'builtin';
	/** Its filter chip, when shorter than {@link displayName}: "Claude". */
	readonly shortName?: string;
	/** `owner/repo` on GitHub it was cloned from, when known. */
	readonly repo?: string;
	/** The folder holding `.claude-plugin/marketplace.json`; a built-in one's GitHub page. */
	readonly root: URI;
	readonly plugins: readonly IMarketplacePlugin[];
}

export type MarketplaceScope = { readonly kind: 'user' } | { readonly kind: 'workspace'; readonly folder: URI };

export interface IAgentMarketplaceService {
	readonly _serviceBrand: undefined;

	/** Marketplaces were added or removed, or a plugin was installed or removed. */
	readonly onDidChange: Event<void>;

	/** A skills.sh listing shown from the cache was fetched again and changed: draw it anew. */
	readonly onDidRefresh: Event<void>;

	/** skills.sh search; needs at least two characters. */
	searchSkills(query: string, limit: number, token: CancellationToken): Promise<readonly ISkillsShSkill[]>;

	/** The most installed skills on skills.sh, from a handful of broad searches. */
	popularSkills(token: CancellationToken): Promise<readonly ISkillsShSkill[]>;

	/** Finds the skill's folder in its repository and reads its description. Undefined when it is not on GitHub or cannot be found. */
	skillDetail(skill: ISkillsShSkill, token: CancellationToken): Promise<ISkillsShDetail | undefined>;

	/** Downloads the skill into `.volt/skills/<name>/` of the user or a workspace folder; returns its SKILL.md. */
	installSkill(skill: ISkillsShSkill, scope: MarketplaceScope, token: CancellationToken): Promise<URI>;

	/** Whether a skill with this name is already installed in the scope. */
	isSkillInstalled(skill: ISkillsShSkill, scope: MarketplaceScope): Promise<boolean>;

	/** skills.sh page of the skill. */
	skillPage(skill: ISkillsShSkill): URI;

	/** What a plugin brings (MCP servers, skills, commands…), read from its folder or repository. */
	pluginDetail(plugin: IMarketplacePlugin, token: CancellationToken): Promise<IMarketplacePluginDetail>;

	/** Plugin marketplaces registered with Claude Code or with Volt, with their plugins. */
	listMarketplaces(): Promise<readonly IMarketplace[]>;

	/** Installs a marketplace plugin into `~/.volt/plugins/<name>/`. */
	installPlugin(plugin: IMarketplacePlugin, token: CancellationToken): Promise<URI>;

	/** Removes a plugin Volt installed. */
	uninstallPlugin(name: string): Promise<void>;

	/** Registers a marketplace from a GitHub repository (`owner/repo` or a URL). */
	addMarketplaceFromGitHub(repository: string, token: CancellationToken): Promise<IMarketplace>;

	/** Registers a marketplace folder on disk (holding `.claude-plugin/marketplace.json`). */
	addMarketplaceFromDisk(folder: URI): Promise<IMarketplace>;

	/** Creates an empty team marketplace in `folder` and registers it. */
	createMarketplace(folder: URI, name: string): Promise<URI>;

	/** Forgets a marketplace Volt registered. */
	removeMarketplace(name: string): Promise<void>;
}

const SKILLS_SH = 'https://skills.sh';
const GITHUB_API = 'https://api.github.com';
const GITHUB_RAW = 'https://raw.githubusercontent.com';
const POPULAR_SEEDS = ['skill', 'react', 'test', 'git', 'design', 'docs', 'review', 'python'];

/** Query cache keys: the popular list, searches by query, and found skill folders by id. */
const POPULAR_KEY = 'marketplace.popular';
const SEARCH_KEY = 'marketplace.search:';
const DETAIL_KEY = 'marketplace.skill:';
const REMOTE_KEY = 'marketplace.remote:';

/**
 * Marketplaces listed without registering them first, read from GitHub. Claude Code registers
 * Anthropic's on first use of /plugin; when it has, its copy on disk is shown instead.
 */
const BUILTIN_MARKETPLACES: readonly { readonly repo: string; readonly name: string; readonly displayName: string; readonly shortName: string }[] = [
	{ repo: 'anthropics/claude-plugins-official', name: 'claude-plugins-official', displayName: 'Claude Plugins', shortName: 'Claude' },
];

interface IMarketplaceManifest {
	readonly name?: unknown;
	readonly description?: unknown;
	readonly owner?: { readonly name?: unknown };
	readonly metadata?: { readonly description?: unknown };
	readonly plugins?: unknown[];
}
/** Listings change slowly; a skill's folder even more so. */
const LISTING_STALE_MS = 30 * 60_000;
const DETAIL_STALE_MS = 24 * 60 * 60_000;
const MAX_DOWNLOAD_FILES = 400;
const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
/** Files listed when reading a plugin folder on disk. */
const MAX_LISTED_FILES = 2000;

interface IVoltMarketplaceRecord {
	readonly name: string;
	readonly source: { readonly kind: 'github'; readonly repo: string } | { readonly kind: 'local'; readonly path: string };
	readonly addedAt: number;
}

interface IGitTree {
	readonly sha: string;
	readonly truncated?: boolean;
	readonly tree: readonly { readonly path: string; readonly type: 'blob' | 'tree' | 'commit'; readonly size?: number }[];
}

function githubRepoOf(value: string): string | undefined {
	const trimmed = value.trim().replace(/\.git$/, '').replace(/\/+$/, '');
	const url = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+)/i.exec(trimmed);
	if (url) {
		return `${url[1]}/${url[2]}`;
	}
	const short = /^([\w.-]+)\/([\w.-]+)$/.exec(trimmed);
	return short ? `${short[1]}/${short[2]}` : undefined;
}

function pluginSourceOf(raw: unknown): MarketplacePluginSource {
	if (typeof raw === 'string') {
		return { kind: 'path', path: raw };
	}
	if (!raw || typeof raw !== 'object') {
		return { kind: 'unsupported', label: 'unknown' };
	}
	const source = raw as { source?: unknown; repo?: unknown; url?: unknown; path?: unknown; ref?: unknown; sha?: unknown };
	const ref = typeof source.sha === 'string' ? source.sha : typeof source.ref === 'string' ? source.ref : undefined;
	switch (source.source) {
		case 'github':
			return typeof source.repo === 'string' ? { kind: 'github', repo: source.repo, ref } : { kind: 'unsupported', label: 'github' };
		case 'url':
		case 'git': {
			const repo = typeof source.url === 'string' ? githubRepoOf(source.url) : undefined;
			return repo ? { kind: 'github', repo, ref } : { kind: 'unsupported', label: String(source.url ?? 'url') };
		}
		case 'git-subdir': {
			const repo = typeof source.url === 'string' ? githubRepoOf(source.url) : undefined;
			return repo && typeof source.path === 'string' ? { kind: 'github', repo, ref, path: source.path } : { kind: 'unsupported', label: 'git-subdir' };
		}
		default:
			return { kind: 'unsupported', label: String(source.source ?? 'unknown') };
	}
}

/** "claude-plugins-official" → "Claude Plugins Official". */
function titleOf(name: string): string {
	return name.split(/[-_\s]+/).filter(Boolean).map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
}

export class AgentMarketplaceService extends Disposable implements IAgentMarketplaceService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private readonly _onDidRefresh = this._register(new Emitter<void>());
	readonly onDidRefresh = this._onDidRefresh.event;

	private readonly trees = new Map<string, Promise<IGitTree | undefined>>();

	constructor(
		@IRequestService private readonly requestService: IRequestService,
		@IVoltSkillsDirectoryService private readonly skillsDirectory: IVoltSkillsDirectoryService,
		@IFileService private readonly fileService: IFileService,
		@IAuthenticationService private readonly authenticationService: IAuthenticationService,
		@IAgentCustomizeService private readonly customize: IAgentCustomizeService,
		@ILogService private readonly logService: ILogService,
		@IVoltQueryCache private readonly cache: IVoltQueryCache,
	) {
		super();
		// Listings show from the cache (IndexedDB across restarts) and refetch behind it.
		this._register(this.cache.onDidUpdate(key => {
			if (key === POPULAR_KEY || key.startsWith(SEARCH_KEY)) {
				this._onDidRefresh.fire();
			} else if (key.startsWith(REMOTE_KEY)) {
				this._onDidChange.fire();
			}
		}));
	}

	//#region skills.sh

	searchSkills(query: string, limit: number, token: CancellationToken): Promise<readonly ISkillsShSkill[]> {
		const q = query.trim();
		if (q.length < 2) {
			return Promise.resolve([]);
		}
		return this.cache.read({
			key: `${SEARCH_KEY}${q.toLowerCase()}|${limit}`,
			fetch: () => this.fetchSearch(q, limit),
			staleTime: LISTING_STALE_MS,
		});
	}

	/** skills.sh has no CORS headers: the main process asks it. */
	private async fetchSearch(query: string, limit: number): Promise<readonly ISkillsShSkill[]> {
		const skills = await this.skillsDirectory.search(query, limit);
		return skills.map(toSkill).filter((skill): skill is ISkillsShSkill => !!skill);
	}

	popularSkills(token: CancellationToken): Promise<readonly ISkillsShSkill[]> {
		return this.cache.read({
			key: POPULAR_KEY,
			fetch: async () => {
				const lists = await Promise.all(POPULAR_SEEDS.map(seed => this.fetchSearch(seed, 20).catch(() => [] as readonly ISkillsShSkill[])));
				const byId = new Map<string, ISkillsShSkill>();
				for (const skill of lists.flat()) {
					byId.set(skill.id, skill);
				}
				if (!byId.size) {
					// Offline: keep the last list rather than caching an empty one.
					throw new Error(localize('voltMarketplace.offline', "Couldn't reach skills.sh. Check your connection and try again."));
				}
				return [...byId.values()].sort((a, b) => b.installs - a.installs);
			},
			staleTime: LISTING_STALE_MS,
		});
	}

	skillPage(skill: ISkillsShSkill): URI {
		return URI.parse(`${SKILLS_SH}/${skill.source}/${skill.skillId}`);
	}

	skillDetail(skill: ISkillsShSkill, token: CancellationToken): Promise<ISkillsShDetail | undefined> {
		// A skill that could not be found is not cached, so the next look tries again.
		return this.cache.read({
			key: `${DETAIL_KEY}${skill.id}`,
			fetch: async () => {
				const detail = await this.findSkill(skill, token);
				if (!detail) {
					throw new Error('not found');
				}
				return detail;
			},
			staleTime: DETAIL_STALE_MS,
		}).catch(() => undefined);
	}

	private async findSkill(skill: ISkillsShSkill, token: CancellationToken): Promise<ISkillsShDetail | undefined> {
		const repo = githubRepoOf(skill.source);
		if (!repo) {
			return undefined;
		}
		const tree = await this.repoTree(repo, 'HEAD', token);
		const skillFiles = tree?.tree.filter(entry => entry.type === 'blob' && /(^|\/)SKILL\.md$/i.test(entry.path)).map(entry => entry.path) ?? [];
		const id = skill.skillId.toLowerCase();
		let path = skillFiles.find(file => folderName(file).toLowerCase() === id);
		if (!path && skillFiles.length === 1) {
			path = skillFiles[0];
		}
		let text: string | undefined;
		if (!path) {
			// A large repository's tree comes back cut short: try the usual places.
			for (const candidate of [`skills/${skill.skillId}/SKILL.md`, `${skill.skillId}/SKILL.md`, `.claude/skills/${skill.skillId}/SKILL.md`, `.agents/skills/${skill.skillId}/SKILL.md`]) {
				text = await this.rawText(repo, 'HEAD', candidate, token).catch(() => undefined);
				if (text) {
					path = candidate;
					break;
				}
			}
		}
		if (!path && skillFiles.length) {
			// Folder names differ from the listed id: match on the name in the front matter.
			for (const candidate of skillFiles.slice(0, 30)) {
				const content = await this.rawText(repo, 'HEAD', candidate, token).catch(() => undefined);
				if (content && frontmatterValue(parseFrontmatterDocument(content), 'name')?.toLowerCase() === id) {
					path = candidate;
					text = content;
					break;
				}
			}
		}
		if (!path) {
			return undefined;
		}
		text ??= await this.rawText(repo, 'HEAD', path, token);
		const doc = parseFrontmatterDocument(text ?? '');
		const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
		const prefix = folder ? `${folder}/` : '';
		const files = tree
			? tree.tree.filter(entry => entry.type === 'blob' && (!folder || entry.path.startsWith(prefix))).map(entry => entry.path)
			: [path];
		return {
			skill,
			repo,
			description: frontmatterValue(doc, 'description') ?? '',
			folder,
			// A skill at the repository root would take the whole repository: keep only its own file then.
			files: folder ? files : [path],
			ref: 'HEAD',
			url: `https://github.com/${repo}/tree/HEAD/${folder}`,
		};
	}

	private async skillsBase(scope: MarketplaceScope): Promise<URI> {
		if (scope.kind === 'workspace') {
			return joinPath(scope.folder, '.volt', 'skills');
		}
		const home = await this.customize.userHome();
		if (!home) {
			throw new Error(localize('voltMarketplace.noHome', "Volt could not find your home folder."));
		}
		return joinPath(home, '.volt', 'skills');
	}

	async isSkillInstalled(skill: ISkillsShSkill, scope: MarketplaceScope): Promise<boolean> {
		const name = safeItemName(skill.skillId);
		const items = await this.customize.getItems();
		if (items.some(item => item.kind === 'skill' && item.name.toLowerCase() === skill.name.toLowerCase() && (scope.kind === 'user' ? item.scope === 'user' && !item.plugin : item.folder?.toString() === scope.folder.toString()))) {
			return true;
		}
		return this.fileService.exists(joinPath(await this.skillsBase(scope), name, 'SKILL.md'));
	}

	async installSkill(skill: ISkillsShSkill, scope: MarketplaceScope, token: CancellationToken): Promise<URI> {
		const detail = await this.skillDetail(skill, token);
		const repo = githubRepoOf(skill.source);
		if (!detail || !repo) {
			throw new Error(localize('voltMarketplace.skillNotFound', "Couldn't find {0} in {1}. Open it on skills.sh to install it by hand.", skill.name, skill.source));
		}
		const target = joinPath(await this.skillsBase(scope), safeItemName(skill.skillId) || safeItemName(skill.name));
		const prefix = detail.folder ? `${detail.folder}/` : '';
		await this.downloadFiles(repo, detail.ref, detail.files.map(file => ({ path: file, relative: prefix ? file.slice(prefix.length) : basename(URI.file(`/${file}`)) })), target, token);
		void this.customize.refresh();
		return joinPath(target, 'SKILL.md');
	}

	//#endregion

	//#region Plugin marketplaces

	async listMarketplaces(): Promise<readonly IMarketplace[]> {
		const home = await this.customize.userHome();
		if (!home) {
			return [];
		}
		const [known, voltRecords, installed, items] = await Promise.all([
			readJsonFile(this.fileService, joinPath(home, '.claude', 'plugins', 'known_marketplaces.json')),
			this.voltRecords(home),
			readJsonFile(this.fileService, joinPath(home, '.claude', 'plugins', 'installed_plugins.json')),
			this.customize.getItems(),
		]);
		const installedKeys = new Set(Object.keys((installed as { plugins?: Record<string, unknown> } | undefined)?.plugins ?? {}));
		const installedNames = new Set(items.filter(item => item.kind === 'plugin' && item.plugin).map(item => item.plugin!.name));
		const voltNames = new Set(items.filter(item => item.kind === 'plugin' && item.plugin?.origin === 'volt').map(item => item.plugin!.name));
		const roots: { root: URI; registry: 'claude' | 'volt'; name: string; repo?: string }[] = [];
		if (known && typeof known === 'object') {
			for (const [name, entry] of Object.entries(known as Record<string, { installLocation?: unknown; source?: { repo?: unknown; url?: unknown } }>)) {
				if (typeof entry?.installLocation === 'string') {
					const repo = typeof entry.source?.repo === 'string' ? githubRepoOf(entry.source.repo) : typeof entry.source?.url === 'string' ? githubRepoOf(entry.source.url) : undefined;
					roots.push({ root: URI.file(entry.installLocation), registry: 'claude', name, repo });
				}
			}
		}
		for (const record of voltRecords) {
			const root = record.source.kind === 'local' ? URI.file(record.source.path) : joinPath(home, '.volt', 'marketplaces', record.name);
			if (!roots.some(candidate => candidate.name === record.name)) {
				roots.push({ root, registry: 'volt', name: record.name, repo: record.source.kind === 'github' ? record.source.repo : undefined });
			}
		}
		const read = (json: IMarketplaceManifest | undefined, name: string, remoteRepo?: string): Omit<IMarketplace, 'registry' | 'root'> | undefined => {
			if (!json || !Array.isArray(json.plugins)) {
				return undefined;
			}
			const marketplaceName = typeof json.name === 'string' ? json.name : name;
			const plugins = json.plugins.flatMap((raw): IMarketplacePlugin[] => {
				const plugin = raw as { name?: unknown; description?: unknown; author?: { name?: unknown } | string; category?: unknown; homepage?: unknown; source?: unknown };
				if (typeof plugin?.name !== 'string') {
					return [];
				}
				const author = typeof plugin.author === 'string' ? plugin.author : typeof plugin.author?.name === 'string' ? plugin.author.name : '';
				let source = pluginSourceOf(plugin.source);
				// Not on disk: a plugin kept in the marketplace's own repository comes from GitHub.
				if (remoteRepo && source.kind === 'path') {
					const path = source.path.replace(/^\.?\/+|\/+$/g, '');
					source = { kind: 'github', repo: remoteRepo, path: path || undefined };
				}
				return [{
					name: plugin.name,
					description: typeof plugin.description === 'string' ? plugin.description : '',
					author,
					category: typeof plugin.category === 'string' ? plugin.category : undefined,
					homepage: typeof plugin.homepage === 'string' ? plugin.homepage : undefined,
					source,
					marketplace: marketplaceName,
					installed: installedKeys.has(`${plugin.name}@${marketplaceName}`) || installedNames.has(plugin.name),
					installedInVolt: voltNames.has(plugin.name),
				}];
			});
			const owner = typeof json.owner?.name === 'string' ? json.owner.name : '';
			const description = typeof json.description === 'string' ? json.description : typeof json.metadata?.description === 'string' ? json.metadata.description : '';
			return { name: marketplaceName, displayName: titleOf(marketplaceName), description, owner, repo: remoteRepo, plugins };
		};
		const [local, builtin] = await Promise.all([
			Promise.all(roots.map(async ({ root, registry, name, repo }): Promise<IMarketplace | undefined> => {
				const marketplace = read(await readJsonFile(this.fileService, joinPath(root, '.claude-plugin', 'marketplace.json'), 4 * 1024 * 1024) as IMarketplaceManifest | undefined, name);
				const known = BUILTIN_MARKETPLACES.find(candidate => candidate.name === marketplace?.name);
				return marketplace && { ...marketplace, ...(known && { displayName: known.displayName, shortName: known.shortName }), registry, repo, root };
			})),
			Promise.all(BUILTIN_MARKETPLACES.filter(known => !roots.some(root => root.name === known.name)).map(async (known): Promise<IMarketplace | undefined> => {
				const json = await this.remoteManifest(known.repo).catch(err => {
					this.logService.info('[volt-marketplace] built-in marketplace unavailable', known.repo, err);
					return undefined;
				});
				const marketplace = read(json, known.name, known.repo);
				return marketplace && { ...marketplace, displayName: known.displayName, shortName: known.shortName, registry: 'builtin', root: URI.parse(`https://github.com/${known.repo}`) };
			})),
		]);
		// Claude's own comes first, before what the user added.
		return [...builtin, ...local].filter((marketplace): marketplace is IMarketplace => !!marketplace)
			.sort((a, b) => Number(!!b.shortName) - Number(!!a.shortName));
	}

	/** A built-in marketplace's manifest from GitHub, cached like the skills.sh listing (shows at once, refetches behind). */
	private remoteManifest(repo: string): Promise<IMarketplaceManifest> {
		return this.cache.read({
			key: `${REMOTE_KEY}${repo}`,
			fetch: async () => JSON.parse(await this.rawText(repo, 'HEAD', '.claude-plugin/marketplace.json', CancellationToken.None)) as IMarketplaceManifest,
			staleTime: LISTING_STALE_MS,
		});
	}

	async pluginDetail(plugin: IMarketplacePlugin, token: CancellationToken): Promise<IMarketplacePluginDetail> {
		const source = plugin.source;
		if (source.kind === 'github') {
			const ref = source.ref ?? 'HEAD';
			const prefix = source.path ? `${source.path.replace(/^\.?\/+|\/+$/g, '')}/` : '';
			const tree = await this.repoTree(source.repo, ref, token);
			if (!tree) {
				throw new Error(localize('voltMarketplace.repoUnavailable', "Couldn't read {0} on GitHub.", source.repo));
			}
			const files = tree.tree.filter(entry => entry.type === 'blob' && (!prefix || entry.path.startsWith(prefix))).map(entry => entry.path.slice(prefix.length));
			const contents = await pluginContents(files, file => githubLink(source.repo, ref, `${prefix}${file}`), file => this.rawText(source.repo, ref, `${prefix}${file}`, token));
			return { contents, page: { kind: 'url', url: `https://github.com/${source.repo}${prefix ? `/tree/${ref}/${prefix.slice(0, -1)}` : ''}` } };
		}
		if (source.kind === 'path') {
			const marketplace = (await this.listMarketplaces()).find(candidate => candidate.name === plugin.marketplace);
			if (!marketplace) {
				throw new Error(localize('voltMarketplace.missingMarketplace', "The {0} marketplace is not on this computer.", plugin.marketplace));
			}
			const path = source.path.replace(/^\.?\/+|\/+$/g, '');
			const folder = path ? joinPath(marketplace.root, ...path.split('/')) : marketplace.root;
			const files = await this.listFolder(folder);
			// A marketplace cloned from GitHub links to its files there, like a plugin from a repository.
			const repo = marketplace.repo;
			const link = (file: string): MarketplaceLink => repo
				? githubLink(repo, 'HEAD', path ? `${path}/${file}` : file)
				: { kind: 'file', resource: joinPath(folder, ...file.split('/')) };
			const contents = await pluginContents(files, link, async file => (await this.fileService.readFile(joinPath(folder, ...file.split('/')))).value.toString());
			return { contents, page: repo ? { kind: 'url', url: `https://github.com/${repo}${path ? `/tree/HEAD/${path}` : ''}` } : { kind: 'file', resource: folder } };
		}
		return { contents: [], page: plugin.homepage ? { kind: 'url', url: plugin.homepage } : undefined };
	}

	/** Paths under `folder`, relative to it; skips `.git` and `node_modules`. */
	private async listFolder(folder: URI): Promise<string[]> {
		const files: string[] = [];
		const walk = async (dir: URI, prefix: string, depth: number): Promise<void> => {
			if (depth > 6 || files.length >= MAX_LISTED_FILES) {
				return;
			}
			const stat = await this.fileService.resolve(dir).catch(() => undefined);
			for (const child of stat?.children ?? []) {
				if (files.length >= MAX_LISTED_FILES) {
					return;
				}
				if (child.isDirectory) {
					if (child.name !== '.git' && child.name !== 'node_modules') {
						await walk(child.resource, `${prefix}${child.name}/`, depth + 1);
					}
				} else {
					files.push(`${prefix}${child.name}`);
				}
			}
		};
		await walk(folder, '', 0);
		return files;
	}

	async installPlugin(plugin: IMarketplacePlugin, token: CancellationToken): Promise<URI> {
		const home = await this.customize.userHome();
		if (!home) {
			throw new Error(localize('voltMarketplace.noHome', "Volt could not find your home folder."));
		}
		const target = joinPath(home, '.volt', 'plugins', safeItemName(plugin.name) || 'plugin');
		const source = plugin.source;
		if (source.kind === 'path') {
			const marketplace = (await this.listMarketplaces()).find(candidate => candidate.name === plugin.marketplace);
			if (!marketplace) {
				throw new Error(localize('voltMarketplace.missingMarketplace', "The {0} marketplace is not on this computer.", plugin.marketplace));
			}
			const from = joinPath(marketplace.root, source.path.replace(/^\.\//, ''));
			if (!(await this.fileService.exists(from))) {
				throw new Error(localize('voltMarketplace.missingPlugin', "{0} is listed but its folder is missing from the marketplace.", plugin.name));
			}
			await this.fileService.copy(from, target, true);
		} else if (source.kind === 'github') {
			const ref = source.ref ?? 'HEAD';
			const tree = await this.repoTree(source.repo, ref, token);
			if (!tree) {
				throw new Error(localize('voltMarketplace.repoUnavailable', "Couldn't read {0} on GitHub.", source.repo));
			}
			const prefix = source.path ? `${source.path.replace(/^\.?\/+|\/+$/g, '')}/` : '';
			const files = tree.tree
				.filter(entry => entry.type === 'blob' && (!prefix || entry.path.startsWith(prefix)) && !entry.path.split('/').includes('.git'))
				.map(entry => ({ path: entry.path, relative: prefix ? entry.path.slice(prefix.length) : entry.path, size: entry.size }));
			await this.downloadFiles(source.repo, ref, files, target, token);
		} else {
			throw new Error(localize('voltMarketplace.unsupportedSource', "Volt can't install plugins from {0} sources yet.", source.label));
		}
		// Listeners read the marketplaces again, and a plugin counts as installed once Customize has seen its folder.
		await this.customize.refresh().catch(() => undefined);
		this._onDidChange.fire();
		return target;
	}

	async uninstallPlugin(name: string): Promise<void> {
		const home = await this.customize.userHome();
		if (!home) {
			return;
		}
		const target = joinPath(home, '.volt', 'plugins', safeItemName(name));
		if (await this.fileService.exists(target)) {
			await this.fileService.del(target, { recursive: true, useTrash: true });
		}
		await this.customize.refresh().catch(() => undefined);
		this._onDidChange.fire();
	}

	async addMarketplaceFromGitHub(repository: string, token: CancellationToken): Promise<IMarketplace> {
		const repo = githubRepoOf(repository);
		if (!repo) {
			throw new Error(localize('voltMarketplace.badRepo', "Enter a GitHub repository as owner/repo or its URL."));
		}
		const home = await this.requireHome();
		const text = await this.rawText(repo, 'HEAD', '.claude-plugin/marketplace.json', token);
		let json: { name?: unknown };
		try {
			json = JSON.parse(text) as typeof json;
		} catch {
			throw new Error(localize('voltMarketplace.noManifest', "{0} has no .claude-plugin/marketplace.json.", repo));
		}
		const name = safeItemName(typeof json.name === 'string' ? json.name : repo.split('/')[1]);
		const root = joinPath(home, '.volt', 'marketplaces', name);
		await this.fileService.writeFile(joinPath(root, '.claude-plugin', 'marketplace.json'), VSBuffer.fromString(text));
		// Plugins listed by relative path live in the same repository: download those folders too.
		const tree = await this.repoTree(repo, 'HEAD', token).catch(() => undefined);
		const relative = ((JSON.parse(text) as { plugins?: unknown[] }).plugins ?? [])
			.map(plugin => (plugin as { source?: unknown }).source)
			.filter((source): source is string => typeof source === 'string')
			.map(source => source.replace(/^\.?\/+|\/+$/g, ''));
		if (tree && relative.length) {
			const files = tree.tree
				.filter(entry => entry.type === 'blob' && relative.some(path => entry.path.startsWith(`${path}/`)))
				.map(entry => ({ path: entry.path, relative: entry.path, size: entry.size }));
			await this.downloadFiles(repo, 'HEAD', files, root, token).catch(err => this.logService.warn('[volt-marketplace] plugin folders not downloaded', err));
		}
		await this.saveRecord(home, { name, source: { kind: 'github', repo }, addedAt: Date.now() });
		return this.requireMarketplace(name);
	}

	async addMarketplaceFromDisk(folder: URI): Promise<IMarketplace> {
		const home = await this.requireHome();
		const json = await readJsonFile(this.fileService, joinPath(folder, '.claude-plugin', 'marketplace.json')) as { name?: unknown } | undefined;
		if (!json) {
			throw new Error(localize('voltMarketplace.noLocalManifest', "{0} has no .claude-plugin/marketplace.json.", basename(folder)));
		}
		const name = safeItemName(typeof json.name === 'string' ? json.name : basename(folder));
		await this.saveRecord(home, { name, source: { kind: 'local', path: folder.fsPath }, addedAt: Date.now() });
		return this.requireMarketplace(name);
	}

	async createMarketplace(folder: URI, name: string): Promise<URI> {
		const home = await this.requireHome();
		const safe = safeItemName(name) || 'team-marketplace';
		const manifest = joinPath(folder, '.claude-plugin', 'marketplace.json');
		if (!(await this.fileService.exists(manifest))) {
			const content = {
				name: safe,
				owner: { name: '' },
				metadata: { description: '' },
				plugins: [],
			};
			await this.fileService.writeFile(manifest, VSBuffer.fromString(`${JSON.stringify(content, undefined, '\t')}\n`));
		}
		await this.saveRecord(home, { name: safe, source: { kind: 'local', path: folder.fsPath }, addedAt: Date.now() });
		return manifest;
	}

	async removeMarketplace(name: string): Promise<void> {
		const home = await this.requireHome();
		const records = (await this.voltRecords(home)).filter(record => record.name !== name);
		await this.fileService.writeFile(joinPath(home, '.volt', 'marketplaces.json'), VSBuffer.fromString(`${JSON.stringify(records, undefined, '\t')}\n`));
		const copy = joinPath(home, '.volt', 'marketplaces', name);
		if (await this.fileService.exists(copy)) {
			await this.fileService.del(copy, { recursive: true, useTrash: true });
		}
		this._onDidChange.fire();
	}

	private async requireMarketplace(name: string): Promise<IMarketplace> {
		const marketplace = (await this.listMarketplaces()).find(candidate => candidate.name === name);
		if (!marketplace) {
			throw new Error(localize('voltMarketplace.notRead', "The marketplace was saved but could not be read."));
		}
		this._onDidChange.fire();
		return marketplace;
	}

	private async requireHome(): Promise<URI> {
		const home = await this.customize.userHome();
		if (!home) {
			throw new Error(localize('voltMarketplace.noHome', "Volt could not find your home folder."));
		}
		return home;
	}

	private async voltRecords(home: URI): Promise<IVoltMarketplaceRecord[]> {
		const json = await readJsonFile(this.fileService, joinPath(home, '.volt', 'marketplaces.json'));
		return Array.isArray(json) ? json.filter((record): record is IVoltMarketplaceRecord => !!record && typeof (record as IVoltMarketplaceRecord).name === 'string' && !!(record as IVoltMarketplaceRecord).source) : [];
	}

	private async saveRecord(home: URI, record: IVoltMarketplaceRecord): Promise<void> {
		const records = (await this.voltRecords(home)).filter(existing => existing.name !== record.name);
		records.push(record);
		await this.fileService.writeFile(joinPath(home, '.volt', 'marketplaces.json'), VSBuffer.fromString(`${JSON.stringify(records, undefined, '\t')}\n`));
	}

	//#endregion

	//#region GitHub

	private repoTree(repo: string, ref: string, token: CancellationToken): Promise<IGitTree | undefined> {
		const key = `${repo}@${ref}`;
		let pending = this.trees.get(key);
		if (!pending) {
			pending = this.githubHeaders()
				.then(headers => this.fetchJson<IGitTree>(`${GITHUB_API}/repos/${repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`, headers, token))
				.catch(err => {
					this.logService.info('[volt-marketplace] tree unavailable', repo, err);
					return undefined;
				});
			pending.then(tree => { if (!tree) { this.trees.delete(key); } });
			this.trees.set(key, pending);
		}
		return pending;
	}

	private async rawText(repo: string, ref: string, path: string, token: CancellationToken): Promise<string> {
		const context = await this.requestService.request({ callSite: 'volt.agentMarketplace', type: 'GET', url: `${GITHUB_RAW}/${repo}/${ref}/${path.split('/').map(encodeURIComponent).join('/')}`, headers: { 'User-Agent': 'Volt' } }, token);
		const status = context.res.statusCode ?? 0;
		if (status < 200 || status >= 300) {
			throw new Error(`GitHub returned ${status} for ${path}`);
		}
		return (await asText(context)) ?? '';
	}

	private async downloadFiles(repo: string, ref: string, files: readonly { path: string; relative: string; size?: number }[], target: URI, token: CancellationToken): Promise<void> {
		if (!files.length) {
			throw new Error(localize('voltMarketplace.nothingToDownload', "Nothing to download from {0}.", repo));
		}
		if (files.length > MAX_DOWNLOAD_FILES) {
			throw new Error(localize('voltMarketplace.tooManyFiles', "{0} has {1} files, more than Volt downloads at once ({2}).", repo, files.length, MAX_DOWNLOAD_FILES));
		}
		const total = files.reduce((sum, file) => sum + (file.size ?? 0), 0);
		if (total > MAX_DOWNLOAD_BYTES) {
			throw new Error(localize('voltMarketplace.tooLarge', "{0} is too large to download ({1} MB).", repo, Math.round(total / 1024 / 1024)));
		}
		// Fetch everything before writing, so a failed download leaves no half-installed folder.
		const contents: { relative: string; bytes: VSBuffer }[] = [];
		const queue = [...files];
		const workers = Array.from({ length: Math.min(6, queue.length) }, async () => {
			while (queue.length) {
				if (token.isCancellationRequested) {
					throw new Error('Cancelled');
				}
				const file = queue.shift()!;
				if ((file.size ?? 0) > MAX_FILE_BYTES || file.relative.split('/').some(part => part === '..' || !part)) {
					continue;
				}
				const context = await this.requestService.request({ callSite: 'volt.agentMarketplace', type: 'GET', url: `${GITHUB_RAW}/${repo}/${ref}/${file.path.split('/').map(encodeURIComponent).join('/')}`, headers: { 'User-Agent': 'Volt' } }, token);
				const status = context.res.statusCode ?? 0;
				if (status < 200 || status >= 300) {
					throw new Error(`GitHub returned ${status} for ${file.path}`);
				}
				contents.push({ relative: file.relative, bytes: await streamToBuffer(context.stream) });
			}
		});
		await Promise.all(workers);
		for (const content of contents) {
			await this.fileService.writeFile(joinPath(target, ...content.relative.split('/')), content.bytes);
		}
	}

	private async githubHeaders(): Promise<Record<string, string>> {
		const headers: Record<string, string> = { Accept: 'application/vnd.github+json', 'User-Agent': 'Volt' };
		try {
			const sessions = await this.authenticationService.getSessions('github', ['repo'], undefined, true);
			if (sessions[0]) {
				headers.Authorization = `token ${sessions[0].accessToken}`;
			}
		} catch {
			// Signed out: anonymous requests have a smaller hourly quota but work for public repositories.
		}
		return headers;
	}

	private async fetchJson<T>(url: string, headers: Record<string, string>, token: CancellationToken): Promise<T | undefined> {
		const context = await this.requestService.request({ callSite: 'volt.agentMarketplace', type: 'GET', url, headers: { 'User-Agent': 'Volt', ...headers } }, token);
		const status = context.res.statusCode ?? 0;
		if (status < 200 || status >= 300) {
			let message = '';
			try {
				message = String((JSON.parse(await asText(context) ?? '') as { message?: unknown } | null)?.message ?? '');
			} catch {
				// Not JSON.
			}
			throw new Error(message ? `${message} (${status})` : `Request failed (${status})`);
		}
		return (await asJson<T>(context)) ?? undefined;
	}

	//#endregion
}

export function githubLink(repo: string, ref: string, path: string): MarketplaceLink {
	return { kind: 'url', url: `https://github.com/${repo}/blob/${ref}/${path.split('/').map(encodeURIComponent).join('/')}` };
}

const CONTENT_ORDER: readonly AgentCustomizationKind[] = ['mcp', 'skill', 'subagent', 'rule', 'command', 'hook'];

/**
 * A plugin's MCP servers, skills, subagents, rules, commands and hook events, from the paths of
 * its files (relative to the plugin folder). `read` opens the JSON files that name servers and hooks.
 */
async function pluginContents(files: readonly string[], link: (file: string) => MarketplaceLink, read: (file: string) => Promise<string>): Promise<IMarketplacePluginContent[]> {
	const contents: IMarketplacePluginContent[] = [];
	const readJson = async (file: string): Promise<Record<string, unknown> | undefined> => {
		try {
			const json = JSON.parse(await read(file));
			return json && typeof json === 'object' && !Array.isArray(json) ? json : undefined;
		} catch {
			return undefined;
		}
	};
	const addKeys = (kind: AgentCustomizationKind, value: unknown, file: string) => {
		if (value && typeof value === 'object' && !Array.isArray(value)) {
			for (const name of Object.keys(value)) {
				if (!contents.some(content => content.kind === kind && content.name === name)) {
					contents.push({ kind, name, link: link(file) });
				}
			}
		}
	};
	for (const file of files) {
		const lower = file.toLowerCase();
		const name = basename(URI.file(`/${file}`)).replace(/\.(md|mdc)$/i, '');
		if (/(^|\/)skill\.md$/.test(lower)) {
			contents.push({ kind: 'skill', name: folderName(file) || name, link: link(file) });
		} else if (/^(\.claude\/)?agents\/.+\.md$/.test(lower)) {
			contents.push({ kind: 'subagent', name, link: link(file) });
		} else if (/^(\.cursor\/)?rules\/.+\.mdc?$/.test(lower)) {
			contents.push({ kind: 'rule', name, link: link(file) });
		} else if (/^(\.claude\/)?commands\/.+\.md$/.test(lower)) {
			contents.push({ kind: 'command', name, link: link(file) });
		}
	}
	// Servers and hooks are named inside JSON files: in their own file or in the plugin manifest.
	for (const file of files.filter(file => /^\.?mcp\.json$/i.test(file))) {
		const json = await readJson(file);
		addKeys('mcp', json?.mcpServers ?? json, file);
	}
	for (const file of files.filter(file => /^(hooks\/)?hooks\.json$/i.test(file))) {
		const json = await readJson(file);
		addKeys('hook', json?.hooks ?? json, file);
	}
	for (const file of files.filter(file => /^\.(claude|cursor)-plugin\/plugin\.json$/i.test(file))) {
		const json = await readJson(file);
		addKeys('mcp', json?.mcpServers, file);
		addKeys('hook', json?.hooks, file);
	}
	return contents
		.sort((a, b) => CONTENT_ORDER.indexOf(a.kind) - CONTENT_ORDER.indexOf(b.kind) || a.name.localeCompare(b.name));
}

function folderName(path: string): string {
	const parts = path.split('/');
	return parts.length > 1 ? parts[parts.length - 2] : '';
}

function toSkill(raw: unknown): ISkillsShSkill | undefined {
	const skill = raw as { id?: unknown; source?: unknown; skillId?: unknown; name?: unknown; installs?: unknown };
	if (typeof skill?.id !== 'string' || typeof skill.source !== 'string') {
		return undefined;
	}
	const skillId = typeof skill.skillId === 'string' ? skill.skillId : skill.id.split('/').pop() ?? skill.id;
	return {
		id: skill.id,
		source: skill.source,
		skillId,
		name: typeof skill.name === 'string' ? skill.name : skillId,
		installs: typeof skill.installs === 'number' ? skill.installs : 0,
	};
}

/** "17033" → "17K", for install counts. */
export function formatInstalls(count: number): string {
	if (count >= 1_000_000) {
		return `${(count / 1_000_000).toFixed(count >= 10_000_000 ? 0 : 1).replace(/\.0$/, '')}M`;
	}
	if (count >= 1_000) {
		return `${(count / 1_000).toFixed(count >= 10_000 ? 0 : 1).replace(/\.0$/, '')}K`;
	}
	return String(count);
}
