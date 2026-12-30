/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../../base/common/event.js';
import { IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';

export const AGENT_PULL_REQUESTS_CONTAINER_ID = 'workbench.view.voltPullRequests';
export const AGENT_PULL_REQUESTS_VIEW_ID = 'workbench.view.voltPullRequests.list';

let viewSession: string | undefined;
const viewSessionEmitter = new Emitter<void>();

/** The chat whose pull requests the list shows; the files sidebar sets it for the chat it serves. */
export function setPullRequestsViewSession(sessionId: string | undefined): void {
	if (viewSession !== sessionId) {
		viewSession = sessionId;
		viewSessionEmitter.fire();
	}
}

export function pullRequestsViewSession(): string | undefined {
	return viewSession;
}

export const onDidChangePullRequestsViewSession: Event<void> = viewSessionEmitter.event;

let pageFolder: string | undefined;
const pageFolderEmitter = new Emitter<void>();

/**
 * The project folder the Pull Requests page shows. The agent sidebar's project list sets it (the
 * page follows); the page sets it when its own repository picker changes (the list follows).
 */
export function setPullRequestsPageFolder(folder: string | undefined): void {
	if (pageFolder !== folder) {
		pageFolder = folder;
		pageFolderEmitter.fire();
	}
}

export function pullRequestsPageFolder(): string | undefined {
	return pageFolder;
}

export const onDidChangePullRequestsPageFolder: Event<void> = pageFolderEmitter.event;

let sidePanel: HTMLElement | undefined;
const sidePanelEmitter = new Emitter<void>();

/**
 * The Pull Requests page's list of pull requests (search, view, filters, the rows), which the agent
 * sidebar's Pull Requests section shows: picking a row opens it on the page. The page owns it and
 * clears it when it goes.
 */
export function setPullRequestsSidePanel(panel: HTMLElement | undefined): void {
	if (sidePanel !== panel) {
		sidePanel = panel;
		sidePanelEmitter.fire();
	}
}

export function pullRequestsSidePanel(): HTMLElement | undefined {
	return sidePanel;
}

export const onDidChangePullRequestsSidePanel: Event<void> = sidePanelEmitter.event;

/** Lines selected in a pull request's Code tab, for the review chat beside it. */
export interface IPrCodeSelection {
	readonly path: string;
	readonly startLine: number;
	readonly endLine: number;
	readonly code: string;
}

type PrCodeSelectionHandler = (editorNode: HTMLElement, selection: IPrCodeSelection) => boolean;
const codeSelectionHandlers = new Set<PrCodeSelectionHandler>();

/** A pull request view takes Add to Chat for the diff it shows (true when the editor was its own). */
export function registerPrCodeSelectionHandler(handler: PrCodeSelectionHandler): IDisposable {
	codeSelectionHandlers.add(handler);
	return toDisposable(() => codeSelectionHandlers.delete(handler));
}

/** Add to Chat in a pull request's Code tab: its view adds the lines to its review chat. False when no view owns the editor. */
export function addPrCodeSelectionToChat(editorNode: HTMLElement, selection: IPrCodeSelection): boolean {
	for (const handler of codeSelectionHandlers) {
		if (handler(editorNode, selection)) {
			return true;
		}
	}
	return false;
}

let pendingPageOpen: { readonly folder: string; readonly number: number } | undefined;
const pendingPageOpenEmitter = new Emitter<void>();

/**
 * A pull request picked in the agent sidebar's Pull Requests section: the page opens it once it
 * shows `folder` and has read its list ({@link takePullRequestsPageOpen}).
 */
export function requestPullRequestsPageOpen(folder: string, number: number): void {
	pendingPageOpen = { folder, number };
	pendingPageOpenEmitter.fire();
}

/** The pull request asked for in `folder`, once: taking it clears it. */
export function takePullRequestsPageOpen(folder: string | undefined, has: (number: number) => boolean): number | undefined {
	if (!pendingPageOpen || pendingPageOpen.folder !== folder || !has(pendingPageOpen.number)) {
		return undefined;
	}
	const { number } = pendingPageOpen;
	pendingPageOpen = undefined;
	return number;
}

export const onDidRequestPullRequestsPageOpen: Event<void> = pendingPageOpenEmitter.event;
