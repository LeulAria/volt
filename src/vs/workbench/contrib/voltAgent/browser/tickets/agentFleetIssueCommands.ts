/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ILocalizedString, localize, localize2 } from '../../../../../nls.js';
import { Action2, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { RawContextKey } from '../../../../../platform/contextkey/common/contextkey.js';

/**
 * The Issues tab's keys as commands: each acts on the tab that shows, on every issue selected in it.
 */

export type FleetIssueCommand = 'status' | 'priority' | 'assignee' | 'assignToMe' | 'labels' | 'open' | 'next' | 'previous' | 'details' | 'filter' | 'create' | 'primary';

export const FleetIssuesVisibleContext = new RawContextKey<boolean>('voltFleetIssuesVisible', false, localize('voltFleetIssues.visibleContext', "Whether Fleet's Tracker tab is showing."));

export interface IFleetIssueCommandTarget {
	runCommand(command: FleetIssueCommand): void;
}

let shown: IFleetIssueCommandTarget | undefined;

/** The commands act on `target` until the result is disposed. */
export function setShownFleetIssues(target: IFleetIssueCommandTarget): IDisposable {
	shown = target;
	return toDisposable(() => {
		if (shown === target) {
			shown = undefined;
		}
	});
}

const COMMANDS: readonly { readonly command: FleetIssueCommand; readonly title: ILocalizedString }[] = [
	{ command: 'status', title: localize2('voltFleetIssues.command.status', "Change Issue Status") },
	{ command: 'priority', title: localize2('voltFleetIssues.command.priority', "Change Issue Priority") },
	{ command: 'assignee', title: localize2('voltFleetIssues.command.assignee', "Assign Issue") },
	{ command: 'assignToMe', title: localize2('voltFleetIssues.command.assignToMe', "Assign Issue to Me") },
	{ command: 'labels', title: localize2('voltFleetIssues.command.labels', "Change Issue Labels") },
	{ command: 'open', title: localize2('voltFleetIssues.command.open', "Open Issue") },
	{ command: 'next', title: localize2('voltFleetIssues.command.next', "Next Issue") },
	{ command: 'previous', title: localize2('voltFleetIssues.command.previous', "Previous Issue") },
	{ command: 'details', title: localize2('voltFleetIssues.command.details', "Show or Hide Issue Details") },
	{ command: 'filter', title: localize2('voltFleetIssues.command.filter', "Filter Issues") },
	{ command: 'create', title: localize2('voltFleetIssues.command.create', "New Issue") },
	{ command: 'primary', title: localize2('voltFleetIssues.command.primary', "Start Agent on Issue or Take Its Next Step") },
];

for (const { command, title } of COMMANDS) {
	registerAction2(class extends Action2 {
		constructor() {
			super({ id: `volt.fleet.issues.${command}`, visibility: 'internal', title, category: localize2('volt', "Volt"), f1: true, precondition: FleetIssuesVisibleContext });
		}
		override run(): void {
			shown?.runCommand(command);
		}
	});
}
