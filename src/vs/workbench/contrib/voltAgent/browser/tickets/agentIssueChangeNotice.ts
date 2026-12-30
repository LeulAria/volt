/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isCancellationError } from '../../../../../base/common/errors.js';
import { localize } from '../../../../../nls.js';
import { INotificationService, Severity } from '../../../../../platform/notification/common/notification.js';
import { IVoltTicketRef, voltTicketErrorMessage } from '../../../../../platform/voltTickets/common/voltTickets.js';
import { IVoltTrackerIssueChange } from '../../../../../platform/voltTickets/common/voltTrackers.js';
import { IAgentTrackerService, TrackerChangeError } from './agentTrackers.js';

export interface IIssueChangeRequest {
	readonly ref: IVoltTicketRef;
	readonly label: string;
	readonly change: IVoltTrackerIssueChange;
}

/** Refusals already told: changes sent to the tracker as one reject with one error. */
const told = new WeakSet<TrackerChangeError>();

/**
 * Makes the user's changes, all at once and each shown before its tracker answers. What a tracker
 * refuses goes back by itself; the refusals are told once, together, with Retry sending the same again.
 */
export async function changeIssues(trackers: IAgentTrackerService, notifications: INotificationService, requests: readonly IIssueChangeRequest[]): Promise<void> {
	const results = await Promise.allSettled(requests.map(request => trackers.updateIssue(request.ref, request.change, 'user')));
	const failed: { readonly request: IIssueChangeRequest; readonly message: string }[] = [];
	results.forEach((result, index) => {
		if (result.status === 'fulfilled' || isCancellationError(result.reason)) {
			return;
		}
		const reason: unknown = result.reason;
		if (reason instanceof TrackerChangeError) {
			if (told.has(reason)) {
				return;
			}
			told.add(reason);
		}
		failed.push({ request: { ...requests[index], change: reason instanceof TrackerChangeError ? reason.change : requests[index].change }, message: voltTicketErrorMessage(reason) });
	});
	if (!failed.length) {
		return;
	}
	const first = failed[0];
	const message = failed.length === 1
		? localize('voltIssueChange.failed', "{0} was not changed. {1}", first.request.label, first.message)
		: localize('voltIssueChange.someFailed', "{0} issues were not changed. {1}: {2}", failed.length, first.request.label, first.message);
	notifications.prompt(Severity.Error, message, [{
		label: localize('voltIssueChange.retry', "Retry"),
		run: () => void changeIssues(trackers, notifications, failed.map(item => item.request)),
	}]);
}
