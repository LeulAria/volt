/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../base/common/event.js';
import { IOnboardingTryoutScenario, IOnboardingTryoutService, OnboardingTryoutAvailability, OnboardingTryoutResult } from '../../onboarding/common/onboardingTryout.js';

/** Volt offers no feature try-outs: VS Code's need its chat setup. The release notes ask for them all the same. */
export class VoltOnboardingTryoutService implements IOnboardingTryoutService {

	declare readonly _serviceBrand: undefined;

	readonly onDidChange = Event.None;

	getTryout(_id: string): IOnboardingTryoutScenario | undefined {
		return undefined;
	}

	getTryouts(): readonly IOnboardingTryoutScenario[] {
		return [];
	}

	getAvailability(_id: string): OnboardingTryoutAvailability {
		return { kind: 'hidden' };
	}

	async run(_id: string): Promise<OnboardingTryoutResult> {
		return { kind: 'cancelled' };
	}
}
