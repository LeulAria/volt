/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../nls.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { INotificationService, Severity } from '../../../../../platform/notification/common/notification.js';
import { IOptimisticCommand } from '../../common/optimistic/optimisticCommand.js';
import { IVoltOptimisticService, VoltOptimisticService } from '../../common/optimistic/voltOptimistic.js';

/**
 * The window's optimistic layer. A command that failed for good (the server refused it, or it
 * could not be delivered after its retries) has its effect taken back already; when it has a name,
 * the user is told and can send it again from the notice.
 */
export class WorkbenchVoltOptimisticService extends VoltOptimisticService {

	constructor(@INotificationService private readonly notificationService: INotificationService) {
		super();
		this._register(this.commands.onDidFail(command => this.tell(command)));
	}

	private tell(command: IOptimisticCommand): void {
		if (!command.label) {
			// Its caller handles the failure itself (a prompt goes back into the composer).
			this.commands.dismiss(command.opId);
			return;
		}
		const why = command.error instanceof Error ? command.error.message : String(command.error ?? '');
		let retried = false;
		this.notificationService.prompt(
			Severity.Warning,
			why
				? localize('voltOptimistic.failedWhy', "{0} did not go through: {1}", command.label, why)
				: localize('voltOptimistic.failed', "{0} did not go through.", command.label),
			[{
				label: localize('voltOptimistic.retry', "Retry"),
				run: () => {
					retried = true;
					// Failing again brings this notice back.
					this.commands.retry(command.opId)?.catch(() => undefined);
				},
			}],
			{
				onCancel: () => {
					if (!retried) {
						this.commands.dismiss(command.opId);
					}
				},
			},
		);
	}
}

registerSingleton(IVoltOptimisticService, WorkbenchVoltOptimisticService, InstantiationType.Delayed);
