/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { raceTimeout } from '../../../../../base/common/async.js';
import { joinPath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IInstantiationService, ServiceIdentifier } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IVoltArtifact, IVoltArtifactStore } from '../../../../../platform/voltArtifacts/common/voltArtifacts.js';
import { buildVoltLink, VoltLink } from '../../../../../platform/voltLinks/common/voltLinks.js';
import { IVoltPullRequestService } from '../../../../../platform/voltPullRequests/common/voltPullRequests.js';
import { ticketContextBlock } from '../../../../../platform/voltTickets/common/voltTickets.js';
import { describeTrigger, IAutomationService } from '../../../../services/voltRuntime/common/automations/automations.js';
import { AGENT_TICKETS_COMMAND_ID, IAgentTicketsAnswer } from '../../../../services/voltRuntime/common/harness/workspaceContext.js';
import { IVoltMemoryService } from '../../../../services/voltRuntime/common/memory/voltMemory.js';
import { FleetItemKind, IFleetItem } from '../../../../services/voltRuntime/common/orchestration/fleetItems.js';
import { IVoltProjectSpacesService } from '../../../../services/voltRuntime/common/projectSpaces.js';
import { IVoltSessionContextService } from '../../../../services/voltRuntime/common/sessionContext.js';
import { INotesIndex, noteHtmlToMarkdown, parseNoteDocument, parseNotesIndex } from '../../common/notes/notesModel.js';
import { IAgentCustomizeService } from '../customize/agentCustomizeService.js';

/** How long one kind may take before fleet_find answers without it. */
const SOURCE_MS = 6_000;
const READ_MS = 20_000;
/** Notes whose whole text is searched, the last edited first; older ones by title and excerpt. */
const NOTES_READ = 80;
/** Bytes of a file read for its detail. */
export const DETAIL_BYTES = 512 * 1024;

export interface IFleetItems {
	readonly items: readonly IFleetItem[];
	/** What could not be checked, said to the agent so it does not take silence for "none". */
	readonly problems: readonly string[];
}

/**
 * Reads Volt's own things for fleet_find and volt_read, where the tools run: in the agent server
 * (no window needed, except for tickets, whose tracker logins a window holds) or in a window.
 */
export class FleetItemSources {

	constructor(
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@ICommandService private readonly commandService: ICommandService,
		@IEnvironmentService private readonly environmentService: IEnvironmentService,
		@IFileService private readonly fileService: IFileService,
		@ILogService private readonly logService: ILogService,
		@IVoltProjectSpacesService private readonly projectSpaces: IVoltProjectSpacesService,
		@IVoltSessionContextService private readonly sessionContext: IVoltSessionContextService,
	) { }

	/** A service only one of the two hosts has. */
	private service<T>(id: ServiceIdentifier<T>): T | undefined {
		return this.instantiationService.invokeFunction(accessor => accessor.getIfExists(id));
	}

	/** Everything of the kinds asked for. `confined`: a sandboxed chat, which gets its own artifacts, the projects and the skills. */
	async gather(kinds: ReadonlySet<string>, callerId: string, confined?: (chatId: string) => boolean): Promise<IFleetItems> {
		const problems: string[] = [];
		const read = async (kind: FleetItemKind, source: () => Promise<readonly IFleetItem[]>): Promise<readonly IFleetItem[]> => {
			if (!kinds.has(kind)) {
				return [];
			}
			const answer = await raceTimeout(source().catch(err => {
				this.logService.warn(`[volt threads] could not search ${kind}`, err);
				return undefined;
			}), SOURCE_MS);
			if (!answer) {
				problems.push(`Could not check: ${kind} (not known to be absent).`);
			}
			return answer ?? [];
		};
		const open = !confined;
		const found = await Promise.all([
			read('projectSpace', async () => this.projectItems()),
			read('skill', () => this.skillItems()),
			read('artifact', () => this.artifactItems(confined)),
			open ? read('note', () => this.noteItems()) : [],
			open ? read('automation', () => this.automationItems()) : [],
			open ? read('memory', () => this.memoryItems()) : [],
			open ? read('ticket', () => this.ticketItems(callerId, problems)) : [],
		]);
		return { items: found.flat(), problems };
	}

	/** An item's detail; undefined when it is not there. Chats, files and the Inbox are the caller's to read. */
	async read(link: VoltLink, callerId: string): Promise<string | undefined> {
		switch (link.kind) {
			case 'artifact': return this.readArtifact(link.id, link.version);
			case 'note': return this.readNote(link.id);
			case 'automation': return this.readAutomation(link.id);
			case 'memory': return this.readMemory(link.name);
			case 'skill': return this.readSkill(link.name);
			case 'project': return this.readProject(link.id);
			case 'ticket': {
				const answer = await raceTimeout(this.commandService.executeCommand<IAgentTicketsAnswer>(AGENT_TICKETS_COMMAND_ID, callerId, { tracker: link.tracker, key: link.key }), READ_MS);
				if (!answer) {
					throw new Error('No Volt window answered, and tickets are read through one. Say that; the ticket may well exist.');
				}
				if (answer.problems.length && !answer.ticket) {
					throw new Error(answer.problems.join(' '));
				}
				return answer.ticket && ticketContextBlock(answer.ticket, { bodyChars: 8_000, comments: 8 });
			}
			case 'pr': return this.readPullRequest(link.owner, link.repo, link.number);
		}
		return undefined;
	}

	//#region Projects

	private projectItems(): IFleetItem[] {
		return this.projectSpaces.spaces.map(space => {
			const folders = space.projectIds.map(id => this.sessionContext.getProject(id)).filter(project => !!project);
			return {
				kind: 'projectSpace',
				link: buildVoltLink({ kind: 'project', id: space.projectIds[0] ?? space.id }),
				title: space.name,
				names: [`#${space.handle}`, space.id, ...space.projectIds, ...folders.map(project => project.root.fsPath)],
				text: [`#${space.handle}`, ...folders.map(project => project.root.fsPath), ...space.trackers.map(tracker => `${tracker.tracker} ${tracker.scope}`)].join(' · '),
			};
		});
	}

	private readProject(id: string): string | undefined {
		const space = this.projectSpaces.spaces.find(candidate => candidate.id === id) ?? this.projectSpaces.spaceOfProject(id);
		const project = this.sessionContext.getProject(id);
		if (!space) {
			return project && `Project ${project.displayName}\nFolder: ${project.root.fsPath}`;
		}
		return [
			`Project ${space.name} (#${space.handle})`,
			...space.projectIds.map((folder, index) => `Folder${index ? ' (read only)' : ''}: ${this.sessionContext.getProject(folder)?.root.fsPath ?? `${folder} (closed)`}`),
			...space.assets.map(asset => `Asset: ${asset.fsPath}`),
			...space.trackers.map(tracker => `Tracker: ${tracker.tracker} ${tracker.scope}`),
			...(space.defaults.model ? [`Default model: ${space.defaults.model}`] : []),
			...(space.defaults.accessLevel ? [`Default access: ${space.defaults.accessLevel}`] : []),
			'Its chats: fleet_status with this project.',
		].join('\n');
	}

	//#endregion

	//#region Artifacts

	private async artifactItems(confined?: (chatId: string) => boolean): Promise<IFleetItem[]> {
		const artifacts = await this.service(IVoltArtifactStore)?.list() ?? [];
		return artifacts.filter(artifact => !confined || (!!artifact.sessionId && confined(artifact.sessionId))).map(artifact => ({
			kind: 'artifact',
			link: buildVoltLink({ kind: 'artifact', id: artifact.id }),
			title: artifact.name,
			names: [artifact.id, artifact.originalPath],
			text: [artifact.kind, artifact.originalPath, artifact.versions.at(-1)?.changeDescription ?? ''].filter(Boolean).join(' · '),
			at: artifact.updatedAt,
		}));
	}

	/** The chat an artifact came from, for the caller's own rule on whose things it may read. */
	async artifactChat(id: string): Promise<string | undefined> {
		return (await this.artifact(id))?.sessionId;
	}

	private async artifact(id: string): Promise<IVoltArtifact | undefined> {
		return (await this.service(IVoltArtifactStore)?.list())?.find(candidate => candidate.id === id);
	}

	private async readArtifact(id: string, version?: number): Promise<string | undefined> {
		const artifact = await this.artifact(id);
		const shown = version ? artifact?.versions.find(candidate => candidate.versionNumber === version) : artifact?.versions.at(-1);
		if (!artifact || !shown) {
			return undefined;
		}
		const head = [
			`Artifact ${artifact.name} (${artifact.kind}), version ${shown.versionNumber} of ${artifact.versions.length}`,
			`File: ${artifact.originalPath}`,
			...(artifact.sessionId ? [`Made in: ${buildVoltLink({ kind: 'session', id: artifact.sessionId })}`] : []),
			...(shown.changeDescription ? [`Last change: ${shown.changeDescription}`] : []),
		];
		const isText = /^text\/|json|xml|javascript|typescript|yaml|svg/.test(shown.mimeType);
		return [...head, '', isText ? await this.text(URI.file(shown.storagePath)) ?? '(Its content could not be read.)' : `(${shown.mimeType}, ${shown.size} bytes: not text.)`].join('\n');
	}

	//#endregion

	//#region Notes

	private get notesRoot(): URI {
		return joinPath(this.environmentService.userRoamingDataHome, 'voltNotes');
	}

	private async notesIndex(): Promise<INotesIndex | undefined> {
		const raw = await this.text(joinPath(this.notesRoot, 'index.json'), 8 * 1024 * 1024);
		return raw === undefined ? undefined : parseNotesIndex(JSON.parse(raw));
	}

	/** A note's text, from the file every window writes it to. The id comes from the index, never from a link. */
	private async noteText(id: string): Promise<string | undefined> {
		const raw = await this.text(joinPath(this.notesRoot, 'notes', `${id}.json`), 4 * 1024 * 1024);
		const document = raw === undefined ? undefined : parseNoteDocument(JSON.parse(raw), id);
		return document && noteHtmlToMarkdown(document.html);
	}

	private async noteItems(): Promise<IFleetItem[]> {
		const notes = [...(await this.notesIndex())?.notes ?? []].filter(note => !note.deleted).sort((a, b) => b.edited - a.edited);
		return Promise.all(notes.map(async (note, index): Promise<IFleetItem> => {
			const body = index < NOTES_READ ? await this.noteText(note.id).catch(() => undefined) : undefined;
			return {
				kind: 'note',
				link: buildVoltLink({ kind: 'note', id: note.id }),
				title: note.title || note.excerpt || 'Untitled note',
				names: [note.id],
				text: note.excerpt,
				...(body ? { body } : {}),
				at: note.edited,
			};
		}));
	}

	private async readNote(id: string): Promise<string | undefined> {
		const note = (await this.notesIndex())?.notes.find(candidate => candidate.id === id && !candidate.deleted);
		return note && [`Note ${note.title || 'Untitled note'}, edited ${new Date(note.edited).toISOString()}`, '', await this.noteText(note.id) ?? note.excerpt].join('\n');
	}

	//#endregion

	//#region Automations

	private async automationItems(): Promise<IFleetItem[]> {
		const service = this.service(IAutomationService);
		await service?.whenReady;
		return (service?.list() ?? []).map(automation => ({
			kind: 'automation',
			link: buildVoltLink({ kind: 'automation', id: automation.id }),
			title: automation.name,
			names: [automation.id],
			text: automation.triggers.map(trigger => describeTrigger(trigger)).join(', '),
			body: automation.instructions,
			state: automation.enabled ? automation.runs.some(run => run.status === 'running') ? 'running' : 'on' : 'off',
			live: automation.enabled,
			at: automation.updatedAt,
		}));
	}

	private async readAutomation(id: string): Promise<string | undefined> {
		const service = this.service(IAutomationService);
		await service?.whenReady;
		const automation = service?.get(id);
		if (!automation) {
			return undefined;
		}
		const next = Math.min(...Object.values(automation.nextRuns));
		const runs = [...automation.runs].sort((a, b) => b.at - a.at).slice(0, 8);
		return [
			`Automation ${automation.name} (${automation.enabled ? 'on' : 'off'})`,
			`Runs on: ${automation.triggers.map(trigger => describeTrigger(trigger)).join(', ') || 'nothing yet'}`,
			...(Number.isFinite(next) ? [`Next run: ${new Date(next).toISOString()}`] : []),
			'',
			'Instructions:',
			automation.instructions,
			'',
			'Last runs:',
			...(runs.length ? runs.map(run => `- ${new Date(run.at).toISOString()} · ${run.status} · ${run.label}${run.threadId ? ` · ${buildVoltLink({ kind: 'session', id: run.threadId })}` : ''}${run.error ? ` · ${run.error}` : ''}`) : ['- none']),
		].join('\n');
	}

	//#endregion

	//#region Memories and skills

	private async memoryItems(): Promise<IFleetItem[]> {
		return (await this.service(IVoltMemoryService)?.list('all') ?? []).map(memory => ({
			kind: 'memory',
			link: buildVoltLink({ kind: 'memory', name: memory.name }),
			title: memory.name,
			names: [memory.name],
			text: memory.description,
			body: memory.body,
			state: memory.scope,
		}));
	}

	/** Every scope's note of that name: a project's and the user's own may share one. */
	private async readMemory(name: string): Promise<string | undefined> {
		const notes = (await this.service(IVoltMemoryService)?.list('all') ?? []).filter(memory => memory.name === name);
		return notes.length ? notes.map(memory => `Memory ${memory.name} (${memory.scope}, ${memory.type}): ${memory.description}\n\n${memory.body}`).join('\n\n---\n\n') : undefined;
	}

	private async skillItems(): Promise<IFleetItem[]> {
		return (await this.service(IAgentCustomizeService)?.getItems() ?? []).filter(item => item.kind === 'skill').map(skill => ({
			kind: 'skill',
			link: buildVoltLink({ kind: 'skill', name: skill.name }),
			title: skill.name,
			names: [skill.name],
			text: skill.description,
			state: skill.scope,
		}));
	}

	private async readSkill(name: string): Promise<string | undefined> {
		const skill = (await this.service(IAgentCustomizeService)?.getItems() ?? []).find(item => item.kind === 'skill' && item.name === name);
		return skill && [`Skill ${skill.name} (${skill.scope}): ${skill.description}`, `File: ${skill.resource.fsPath}`, '', await this.text(skill.resource) ?? '(Its file could not be read.)'].join('\n');
	}

	//#endregion

	//#region Tickets and pull requests

	private async ticketItems(callerId: string, problems: string[]): Promise<IFleetItem[]> {
		const answer = await this.commandService.executeCommand<IAgentTicketsAnswer>(AGENT_TICKETS_COMMAND_ID, callerId).catch(() => undefined);
		if (!answer) {
			problems.push('Tickets were not checked: they are read through a Volt window and none answered.');
			return [];
		}
		problems.push(...answer.problems.map(problem => `Tickets: ${problem}`));
		return answer.tickets.map(({ ticket, project }) => ({
			kind: 'ticket',
			link: buildVoltLink({ kind: 'ticket', tracker: ticket.ref.provider, key: ticket.ref.scope ? `${ticket.ref.scope}#${ticket.ref.id}` : ticket.ref.id }),
			title: `${ticket.label} ${ticket.title}`,
			names: [ticket.label, ticket.key, ticket.url],
			text: [project, ...ticket.labels, ...ticket.assignees].filter(Boolean).join(' · '),
			state: ticket.stateName,
			live: true,
			...(ticket.updatedAt ? { at: ticket.updatedAt } : {}),
		}));
	}

	private async readPullRequest(owner: string, name: string, number: number): Promise<string | undefined> {
		const service = this.service(IVoltPullRequestService);
		const detail = service && await raceTimeout(service.detail({ repo: { host: 'github.com', owner, name }, number }), READ_MS);
		return detail && [
			`Pull request ${owner}/${name}#${number}: ${detail.title}`,
			`${detail.state} · by ${detail.author.login} · ${detail.headRefName} → ${detail.baseRefName} · +${detail.additions} -${detail.deletions} in ${detail.changedFiles} files`,
			`Checks: ${detail.checks.passed} passed, ${detail.checks.failed} failed, ${detail.checks.pending} pending${detail.checks.failing.length ? ` (failing: ${detail.checks.failing.join(', ')})` : ''}`,
			`Review: ${detail.reviewDecision ?? 'none'} · open threads: ${detail.threads.filter(thread => !thread.resolved).length}`,
			detail.url,
			'',
			detail.body,
			'',
			`Files: ${detail.files.slice(0, 60).map(file => file.path).join(', ')}`,
			...detail.conversation.slice(-6).map(comment => `\n${comment.author.login}: ${comment.body}`),
		].join('\n');
	}

	//#endregion

	/** A file's text, or undefined when it is missing or too large. */
	private async text(resource: URI, size = DETAIL_BYTES): Promise<string | undefined> {
		try {
			return (await this.fileService.readFile(resource, { limits: { size } })).value.toString();
		} catch {
			return undefined;
		}
	}
}
