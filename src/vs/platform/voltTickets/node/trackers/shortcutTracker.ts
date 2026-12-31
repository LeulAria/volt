/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { VoltTicketError } from '../../common/voltTickets.js';
import { ITrackerAdapter } from './trackerAdapter.js';

const pending = (): Promise<never> => Promise.reject(new VoltTicketError('unsupported', 'Shortcut is not available in this build of Volt yet.'));

/** Shortcut: a placeholder until its adapter is written. Every call is refused. */
export class ShortcutTracker implements ITrackerAdapter {
	readonly provider = 'shortcut' as const;
	account = pending;
	workspaces = pending;
	containers = pending;
	groupings = pending;
	containerMeta = pending;
	issues = pending;
	issue = pending;
	updateIssue = pending;
	addComment = pending;
	linkPullRequest = pending;
	createIssue = pending;
	deleteIssue = pending;
	linkIssues = pending;
}
