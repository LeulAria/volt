/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Volt on a computer, used from a browser: its chats, the terminals its agents run, its files and
// its projects. Everything shown here is Volt's own state, mirrored by `@volt/client-core` over
// the peer connection; every action runs on the computer.

import {
	approvalsFor, buildRows, chatTerminals, type IChatListItem, type ITerminalInfo, isTerminalLive, selectChatItems, selectProjects, terminalStatusLabel,
	type TranscriptRow, type VoltClient
} from '@volt/client-core';
import { ago, bytesLabel, clear, h, replace } from '../dom';
import type { RemoteSession } from '../session';

type Tab = 'chats' | 'terminal' | 'files' | 'projects' | 'connection';
const TABS: readonly { id: Tab; label: string }[] = [
	{ id: 'chats', label: 'Chats' }, { id: 'terminal', label: 'Terminal' }, { id: 'files', label: 'Files' }, { id: 'projects', label: 'Projects' }, { id: 'connection', label: 'Connection' },
];
/** The chat id Volt files this browser's own commands under. */
const TERMINAL_OWNER = 'volt-web-terminal';

interface IView {
	readonly element: HTMLElement;
	dispose(): void;
}

function errorText(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

/** Calls a method of Volt's agent server that the client has no named wrapper for. */
function call<T>(client: VoltClient, method: string, params: readonly unknown[]): Promise<T> {
	return (client as unknown as { connection: { call<R>(method: string, params: readonly unknown[], options?: { timeoutMs?: number }): Promise<R> } }).connection.call<T>(method, params, { timeoutMs: 20_000 });
}

export function mountRemote(root: HTMLElement, session: RemoteSession): () => void {
	let tab: Tab = 'chats';
	let view: IView | undefined;
	let viewClient: VoltClient | undefined;
	const tabs = h('nav', { class: 'tabs', role: 'tablist' });
	const body = h('div', { class: 'remote-body' });
	root.append(tabs, body);

	const show = () => {
		const client = session.client;
		const live = !!client?.getStatus().ready;
		replace(tabs, ...TABS.map(item => h('button', {
			class: `tab${item.id === tab ? ' active' : ''}`, role: 'tab', 'aria-selected': String(item.id === tab), 'data-tab': item.id,
			onclick: () => { tab = item.id; view?.dispose(); view = undefined; show(); },
		}, item.label)));
		if (view && viewClient === client) {
			return;
		}
		view?.dispose();
		view = undefined;
		viewClient = client;
		clear(body);
		if (tab === 'connection') {
			view = connectionView(session);
		} else if (!client || !live) {
			body.append(h('div', { class: 'empty', 'data-testid': 'remote-waiting' }, session.link.state === 'ready' ? 'Loading Volt from your computer…' : 'Connecting to your computer…'));
			return;
		} else {
			view = tab === 'chats' ? chatsView(client) : tab === 'terminal' ? terminalView(client) : tab === 'files' ? filesView(client) : projectsView(client);
		}
		body.append(view.element);
	};
	const off = session.onChange(show);
	show();
	return () => {
		off();
		view?.dispose();
		clear(root);
	};
}

//#region Chats

function chatsView(client: VoltClient): IView {
	const element = h('div', { class: 'split' });
	const list = h('div', { class: 'list', 'data-testid': 'chat-list' });
	const detail = h('div', { class: 'detail' });
	element.append(list, detail);
	let openId: string | undefined;
	let release: (() => void) | undefined;
	const offs: (() => void)[] = [];

	const renderList = () => {
		const cols = client.getCollections();
		const items = selectChatItems(cols).filter(item => !item.archived).sort((a, b) => b.updatedAt - a.updatedAt);
		replace(list,
			h('div', { class: 'list-head' }, h('strong', null, `${items.length} chat${items.length === 1 ? '' : 's'}`), h('button', { class: 'small', 'data-testid': 'new-chat', onclick: () => open(undefined) }, 'New chat')),
			...items.map((item: IChatListItem) => h('button', { class: `row${item.id === openId ? ' active' : ''}`, 'data-chat': item.id, onclick: () => open(item.id) },
				h('span', { class: 'row-title' }, h('span', { class: `dot ${item.status}` }), item.title || 'New chat'),
				h('span', { class: 'row-meta' }, [item.projectName, item.statusLabel, ago(item.updatedAt)].filter(Boolean).join(' · ')),
				item.preview ? h('span', { class: 'row-preview' }, item.preview) : null)),
			items.length ? null : h('div', { class: 'empty' }, 'No chats yet. Start one here: it runs on your computer.'));
	};

	const renderRows = (rows: readonly TranscriptRow[]): HTMLElement[] => rows.map(row => {
		switch (row.kind) {
			case 'user': return h('div', { class: 'msg user' }, row.text);
			case 'markdown': return h('div', { class: 'msg assistant' }, row.text);
			case 'code': return h('pre', { class: 'code' }, row.code);
			case 'thought': return h('details', { class: 'steps' }, h('summary', null, 'Thought'), h('div', null, row.text));
			case 'steps': return h('details', { class: 'steps' }, h('summary', null, row.summary || 'Worked'), ...row.items.map(item => h('div', { class: 'step' }, `${item.title}${item.detail ? ` ${item.detail}` : ''}`)));
			case 'file': return h('div', { class: 'note' }, `${row.verb} ${row.path}`);
			case 'error': return h('div', { class: 'note error' }, row.message);
			case 'notice': return h('div', { class: `note ${row.severity}` }, row.title, row.description ? `: ${row.description}` : '');
			case 'working': return h('div', { class: 'note working' }, row.status || 'Working…');
			case 'system': return h('div', { class: 'note' }, `${row.title} ${row.body}`);
			case 'divider': return h('div', { class: 'note' }, row.label);
			default: return h('span', { hidden: true });
		}
	});

	const open = (chatId: string | undefined) => {
		release?.();
		offs.splice(0).forEach(off => off());
		openId = chatId;
		renderList();
		const transcript = h('div', { class: 'transcript', 'data-testid': 'transcript' });
		const approvals = h('div', { class: 'approvals' });
		const input = h('textarea', { class: 'composer-input', rows: '2', placeholder: chatId ? 'Message Volt on your computer' : 'What should Volt do?', 'aria-label': 'Message', 'data-testid': 'composer' });
		const projects = selectProjects(client.getCollections());
		const project = h('select', { class: 'select', 'aria-label': 'Project', 'data-testid': 'chat-project' }, ...projects.map(p => h('option', { value: p.id }, p.name)));
		const status = h('span', { class: 'hint' });
		const send = () => {
			const text = input.value.trim();
			if (!text) {
				return;
			}
			try {
				if (openId) {
					client.send({ threadId: openId, text });
				} else if (!project.value) {
					status.textContent = 'Add a project first (Projects tab).';
					return;
				} else {
					const created = client.startChat({ projectId: project.value, text });
					input.value = '';
					open(created);
					return;
				}
				input.value = '';
				status.textContent = '';
			} catch (err) {
				status.textContent = errorText(err);
			}
		};
		input.addEventListener('keydown', event => {
			if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
				event.preventDefault();
				send();
			}
		});
		replace(detail,
			h('div', { class: 'detail-head' }, h('strong', null, chatId ? selectChatItems(client.getCollections()).find(item => item.id === chatId)?.title || 'Chat' : 'New chat'),
				chatId ? h('button', { class: 'small', onclick: () => void client.stop(chatId).catch(() => undefined) }, 'Stop') : null),
			transcript, approvals,
			h('div', { class: 'composer' }, chatId ? null : project, input, h('button', { class: 'primary', 'data-testid': 'send', onclick: send }, 'Send')), status);
		if (!chatId) {
			replace(transcript, h('div', { class: 'empty' }, projects.length ? 'Pick a project and say what to do. The agent runs on your computer.' : 'Add a project first (Projects tab).'));
			return;
		}
		release = client.retainTranscript(chatId);
		const render = () => {
			const state = client.getTranscript(chatId);
			const rows = buildRows(state?.messages ?? [], client.getPending(chatId));
			const atEnd = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 80;
			replace(transcript, ...(rows.length ? renderRows(rows) : [h('div', { class: 'empty' }, state?.status === 'loading' ? 'Loading…' : 'Nothing here yet.')]));
			if (atEnd) {
				transcript.scrollTop = transcript.scrollHeight;
			}
			replace(approvals, ...approvalsFor(client.getCollections(), chatId).map(request => h('div', { class: 'approval' },
				h('span', null, request.preview?.title ?? request.action, request.resource?.value ? `: ${request.resource.value}` : ''),
				h('button', { class: 'small primary', onclick: () => void client.respondToApproval(request.id, 'allow') }, 'Allow'),
				h('button', { class: 'small', onclick: () => void client.respondToApproval(request.id, 'deny') }, 'Deny'))));
		};
		offs.push(client.subscribe(`transcript:${chatId}`, render), client.subscribe(`pending:${chatId}`, render), client.subscribe('col:runtime', render));
		render();
	};

	const offList = [client.subscribe('col:history', renderList), client.subscribe('col:orch.threads', renderList), client.subscribe('col:sessions', renderList)];
	renderList();
	open(undefined);
	return { element, dispose: () => { release?.(); offs.forEach(off => off()); offList.forEach(off => off()); } };
}

//#endregion

//#region Terminal

function terminalView(client: VoltClient): IView {
	const element = h('div', { class: 'split' });
	const list = h('div', { class: 'list' });
	const output = h('pre', { class: 'terminal', 'data-testid': 'terminal-output', 'aria-live': 'polite' });
	const command = h('input', { class: 'input mono', placeholder: 'Command to run on your computer, e.g. git status', 'aria-label': 'Command', 'data-testid': 'terminal-command', autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false' });
	const projects = selectProjects(client.getCollections());
	const cwd = h('select', { class: 'select', 'aria-label': 'Folder', 'data-testid': 'terminal-cwd' }, h('option', { value: '' }, 'Home folder'), ...projects.map(p => h('option', { value: p.path }, p.name)));
	const status = h('span', { class: 'hint', 'data-testid': 'terminal-status' });
	let stream: { dispose(): void } | undefined;
	let shown: string | undefined;

	const show = (id: string) => {
		stream?.dispose();
		shown = id;
		const opened = client.openTerminal(id);
		const off = opened.onChange(state => {
			output.textContent = state.text;
			output.dataset.exit = state.exitCode === undefined ? '' : String(state.exitCode);
			output.scrollTop = output.scrollHeight;
		});
		output.textContent = opened.current.text;
		stream = { dispose: () => { off(); (opened as unknown as { dispose?: () => void }).dispose?.(); } };
		renderList();
	};
	const renderList = () => {
		const terminals = chatTerminals(client.getCollection('terminals'), TERMINAL_OWNER);
		const others = Object.values(client.getCollection('terminals') ?? {}).filter((t): t is ITerminalInfo => !!t && (t as ITerminalInfo).chatId !== TERMINAL_OWNER && (t as ITerminalInfo).viewable !== false);
		const row = (info: ITerminalInfo) => h('button', { class: `row${info.id === shown ? ' active' : ''}`, 'data-terminal': info.id, onclick: () => show(info.id) },
			h('span', { class: 'row-title mono' }, h('span', { class: `dot ${isTerminalLive(info.status) ? 'working' : info.status === 'failed' ? 'failed' : 'idle'}` }), info.command),
			h('span', { class: 'row-meta' }, `${terminalStatusLabel(info)} · ${ago(info.startedAt)}`));
		replace(list, h('div', { class: 'list-head' }, h('strong', null, 'Your commands')), ...terminals.map(row),
			terminals.length ? null : h('div', { class: 'empty' }, 'Commands you run from here are listed with their output.'),
			others.length ? h('div', { class: 'list-head' }, h('strong', null, 'Agents\' terminals')) : null, ...others.map(row));
	};
	const run = async () => {
		const text = command.value.trim();
		if (!text) {
			return;
		}
		status.textContent = 'Starting…';
		try {
			const info = await call<ITerminalInfo>(client, 'terminals.start', [TERMINAL_OWNER, { command: text, label: text.slice(0, 40), ...(cwd.value ? { cwd: cwd.value } : {}) }]);
			status.textContent = '';
			command.value = '';
			show(info.id);
		} catch (err) {
			status.textContent = errorText(err);
		}
	};
	command.addEventListener('keydown', event => event.key === 'Enter' && void run());
	element.append(list, h('div', { class: 'detail' },
		h('div', { class: 'composer' }, cwd, command, h('button', { class: 'primary', 'data-testid': 'terminal-run', onclick: () => void run() }, 'Run')), status, output,
		h('p', { class: 'hint' }, 'The command runs in a terminal Volt manages on your computer. Typing into a running terminal stays on the computer itself.')));
	const off = client.subscribe('col:terminals', renderList);
	renderList();
	return { element, dispose: () => { off(); stream?.dispose(); } };
}

//#endregion

//#region Files

function filesView(client: VoltClient): IView {
	const element = h('div', { class: 'split' });
	const list = h('div', { class: 'list', 'data-testid': 'file-list' });
	const detail = h('div', { class: 'detail' });
	element.append(list, detail);
	let disposed = false;

	const openFile = async (path: string) => {
		replace(detail, h('div', { class: 'empty' }, 'Loading…'));
		try {
			const file = await client.readFile(path) as unknown as { text?: string; mtime?: number; size?: number; binary?: boolean; truncated?: boolean };
			if (disposed) {
				return;
			}
			const editor = h('textarea', { class: 'editor mono', spellcheck: 'false', 'aria-label': path, 'data-testid': 'file-editor', value: file.text ?? '' });
			const status = h('span', { class: 'hint', 'data-testid': 'file-status' }, file.binary ? 'This file is not text.' : `${bytesLabel(file.size)}${file.truncated ? ', shown in part' : ''}`);
			let mtime = file.mtime;
			const save = async () => {
				status.textContent = 'Saving…';
				try {
					const saved = await client.writeFile(path, editor.value, mtime !== undefined ? { mtime } : {});
					mtime = saved.mtime;
					status.textContent = `Saved on your computer (${bytesLabel(saved.size)}).`;
				} catch (err) {
					status.textContent = errorText(err);
				}
			};
			replace(detail, h('div', { class: 'detail-head' }, h('strong', { class: 'mono' }, path),
				file.binary || file.truncated ? null : h('button', { class: 'small primary', 'data-testid': 'file-save', onclick: () => void save() }, 'Save')), editor, status);
		} catch (err) {
			replace(detail, h('div', { class: 'empty error' }, errorText(err)));
		}
	};

	const openDir = async (path: string | undefined, trail: readonly { name: string; path: string | undefined }[]) => {
		replace(list, h('div', { class: 'empty' }, 'Loading…'));
		try {
			const crumbs = h('div', { class: 'crumbs' }, ...trail.map((crumb, index) => h('button', { class: 'crumb', onclick: () => void openDir(crumb.path, trail.slice(0, index + 1)) }, crumb.name)));
			if (path === undefined) {
				const roots = await client.listRoots();
				replace(list, crumbs, ...roots.map(root => h('button', { class: 'row', 'data-path': root.path, onclick: () => void openDir(root.path, [...trail, { name: root.name, path: root.path }]) },
					h('span', { class: 'row-title' }, root.name), h('span', { class: 'row-meta mono' }, root.path))),
					roots.length ? null : h('div', { class: 'empty' }, 'No project folders yet. Add one in the Projects tab.'));
				return;
			}
			const entries = [...await client.listDir(path)].sort((a, b) => Number(b.kind === 'dir') - Number(a.kind === 'dir') || a.name.localeCompare(b.name));
			const name = h('input', { class: 'input', placeholder: 'New file name', 'aria-label': 'New file name', 'data-testid': 'new-file-name' });
			const create = async () => {
				if (name.value.trim()) {
					const created = await client.createFile(`${path}/${name.value.trim()}`, 'file').catch(err => { name.setCustomValidity(errorText(err)); name.reportValidity(); return undefined; });
					if (created) {
						await openDir(path, trail);
						await openFile(created.path);
					}
				}
			};
			replace(list, crumbs, h('div', { class: 'composer' }, name, h('button', { class: 'small', 'data-testid': 'new-file', onclick: () => void create() }, 'New file')),
				...entries.map(entry => h('button', { class: 'row', 'data-path': entry.path, onclick: () => void (entry.kind === 'dir' ? openDir(entry.path, [...trail, { name: entry.name, path: entry.path }]) : openFile(entry.path)) },
					h('span', { class: 'row-title mono' }, entry.kind === 'dir' ? `${entry.name}/` : entry.name))),
				entries.length ? null : h('div', { class: 'empty' }, 'This folder is empty.'));
		} catch (err) {
			replace(list, h('div', { class: 'empty error' }, errorText(err)));
		}
	};
	void openDir(undefined, [{ name: 'Projects', path: undefined }]);
	replace(detail, h('div', { class: 'empty' }, 'Pick a file. Edits are saved on your computer.'));
	return { element, dispose: () => { disposed = true; } };
}

//#endregion

//#region Projects

function projectsView(client: VoltClient): IView {
	const element = h('div', { class: 'single' });
	const list = h('div', { class: 'list wide', 'data-testid': 'project-list' });
	const path = h('input', { class: 'input mono', placeholder: 'Folder on your computer, e.g. ~/code/my-app', 'aria-label': 'Folder path', 'data-testid': 'project-path', autocapitalize: 'off', spellcheck: 'false' });
	const status = h('span', { class: 'hint', 'data-testid': 'project-status' });
	const add = async () => {
		if (!path.value.trim()) {
			return;
		}
		status.textContent = 'Adding…';
		try {
			const added = await client.addProject(path.value.trim());
			status.textContent = added ? `Added ${added.name}.` : 'Volt did not add that folder.';
			path.value = '';
		} catch (err) {
			status.textContent = errorText(err);
		}
	};
	const render = () => {
		const projects = selectProjects(client.getCollections());
		replace(list, ...projects.map(project => h('div', { class: 'row static', 'data-project': project.id },
			h('span', { class: 'row-title' }, project.name), h('span', { class: 'row-meta mono' }, project.path),
			h('span', { class: 'row-meta' }, `${project.chats} chat${project.chats === 1 ? '' : 's'}${project.lastActiveAt ? ` · active ${ago(project.lastActiveAt)}` : ''}`))),
			projects.length ? null : h('div', { class: 'empty' }, 'No projects yet. Add a folder of your computer.'));
	};
	element.append(h('div', { class: 'composer' }, path, h('button', { class: 'primary', 'data-testid': 'project-add', onclick: () => void add() }, 'Add project')), status, list);
	const offs = [client.subscribe('col:projects', render), client.subscribe('col:history', render)];
	render();
	return { element, dispose: () => offs.forEach(off => off()) };
}

//#endregion

//#region Connection

function connectionView(session: RemoteSession): IView {
	const element = h('div', { class: 'single', 'data-testid': 'connection' });
	const facts = h('dl', { class: 'facts' });
	const fact = (label: string, value: string, id?: string) => [h('dt', null, label), h('dd', id ? { 'data-fact': id } : null, value)];
	const render = async () => {
		const stats = await session.link.stats().catch(() => undefined);
		const end = (side?: { type?: string; address?: string; port?: number; protocol?: string }) => side?.type ? `${side.type} ${side.address ?? ''}${side.port ? `:${side.port}` : ''} ${side.protocol ?? ''}`.trim() : 'unknown';
		const client = session.client?.getStatus();
		replace(facts,
			...fact('Computer', session.computer.name),
			...fact('Peer connection', session.link.state === 'ready' ? 'Connected' : session.link.error?.message ?? session.link.state, 'state'),
			...fact('Path', !stats?.local ? 'Not connected' : stats.relayed ? 'Relayed through TURN (still encrypted end to end)' : 'Direct, device to computer', 'path'),
			...fact('This device\'s address', end(stats?.local), 'local'),
			...fact('Computer\'s address', end(stats?.remote), 'remote'),
			...fact('Round trip', stats?.rttMs !== undefined ? `${stats.rttMs} ms` : stats?.iceRttMs !== undefined ? `${stats.iceRttMs} ms` : 'measuring', 'rtt'),
			...fact('Encryption', stats?.dtls?.cipher ? `${stats.dtls.version === 'FEFD' ? 'DTLS 1.2' : stats.dtls.version === 'FEFC' ? 'DTLS 1.3' : 'DTLS'} ${stats.dtls.cipher}` : 'DTLS', 'cipher'),
			...fact('Sent / received', stats?.bytesSent !== undefined ? `${bytesLabel(stats.bytesSent)} / ${bytesLabel(stats.bytesReceived)}` : '', 'bytes'),
			...fact('Connected in', stats?.timings?.readyMs !== undefined ? `${stats.timings.readyMs} ms` : '', 'setup'),
			...fact('Reconnects', String(Math.max(0, (stats?.connects ?? 1) - 1)), 'reconnects'),
			...fact('Volt on the computer', client?.live ? 'Live' : client?.connection.error?.message ?? client?.connection.phase ?? 'starting', 'volt'));
	};
	element.append(facts, h('div', { class: 'actions' }, h('button', { class: 'small', 'data-testid': 'reconnect', onclick: () => session.link.restart() }, 'Reconnect')),
		h('p', { class: 'hint' }, 'Volt Web introduced this device and your computer. What you do here travels between the two of them, encrypted; Volt Web does not carry it and cannot read it.'));
	const timer = setInterval(() => void render(), 2000);
	void render();
	return { element, dispose: () => clearInterval(timer) };
}

//#endregion
