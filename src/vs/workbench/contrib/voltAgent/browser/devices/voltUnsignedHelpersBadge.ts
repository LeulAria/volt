/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { IStatusbarService, StatusbarAlignment } from '../../../../services/statusbar/browser/statusbar.js';

/**
 * A build from sources may compile Volt's native helpers at runtime and runs them unsigned (the
 * unsigned helpers developer mode, see helperIntegrity.ts). The status bar says so for as long as
 * the window runs; packaged builds run only the signed helpers in their bundle and show nothing.
 */
class VoltUnsignedHelpersBadge extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.voltUnsignedHelpersBadge';

	constructor(
		@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService,
		@IStatusbarService statusbarService: IStatusbarService,
	) {
		super();
		if (environmentService.isBuilt) {
			return;
		}
		const text = localize('voltHelpers.unsigned', "Unsigned helpers");
		this._register(statusbarService.addEntry({
			name: text,
			text: `$(unverified) ${text}`,
			ariaLabel: text,
			tooltip: localize('voltHelpers.unsignedTooltip', "Developer mode: Volt runs from sources, so its native helpers (speech, desktop control) may be compiled here and are not signed. Packaged builds run only signed helpers from the app bundle, checked before every launch."),
			kind: 'warning',
		}, VoltUnsignedHelpersBadge.ID, StatusbarAlignment.LEFT, -1000));
	}
}

registerWorkbenchContribution2(VoltUnsignedHelpersBadge.ID, VoltUnsignedHelpersBadge, WorkbenchPhase.AfterRestored);
