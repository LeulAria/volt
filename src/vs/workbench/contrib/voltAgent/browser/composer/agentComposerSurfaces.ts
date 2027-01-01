/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Where each thing around the composer opens. On a desktop they are cards over the transcript,
// menus beside their chip and hover cards; a phone has no room for a card beside anything and no
// hover at all, so there every one of them is a bottom sheet a tap opens.

import { isVoltCompact, isVoltTouch } from '../../../../../base/browser/ui/voltMobile/voltViewport.js';

/** The things around the composer that open something. */
export type ComposerSurface =
	/** The context meter's ring ("49%"). */
	| 'contextUsage'
	/** The chart button beside it. */
	| 'sessionUsage'
	/** The branch under the composer. */
	| 'branch'
	/** "Worktree" beside the branch. */
	| 'environment'
	/** The permissions picker. */
	| 'access'
	/** The chat's pull request chip. */
	| 'pullRequest'
	/** The Changes chip. */
	| 'changes'
	/** The arrow on Changes and on Commit: the git actions one by one. */
	| 'gitOptions'
	/** "3 multitasks running". */
	| 'agents'
	/** "2 terminals running". */
	| 'terminals'
	/** A job the chat waits on, and the list of several. */
	| 'waiting'
	/** "Stopped by an error" and a usage limit, with their options. */
	| 'limit'
	/** "...": the chips the row had no room for. */
	| 'overflow';

/** How a surface shows on a desktop. */
export type ComposerSurfaceDesktop =
	/** A card floating over the transcript, above the composer. */
	| 'card'
	/** A menu beside its chip. */
	| 'menu'
	/** A card that shows while the pointer rests on the chip; a click does something else. */
	| 'hover'
	/** A tooltip only; a click does something else or nothing. */
	| 'tooltip'
	/** Nothing opens beside it: a click goes straight to a tab of the window. */
	| 'action';

const DESKTOP: Record<ComposerSurface, ComposerSurfaceDesktop> = {
	contextUsage: 'card',
	sessionUsage: 'card',
	branch: 'tooltip',
	environment: 'tooltip',
	access: 'menu',
	pullRequest: 'hover',
	changes: 'action',
	gitOptions: 'menu',
	agents: 'menu',
	terminals: 'menu',
	waiting: 'menu',
	limit: 'menu',
	overflow: 'menu',
};

export interface IComposerSurfaceEnvironment {
	/** A phone-sized window. */
	readonly compact: boolean;
	/** Fingers work the window (a phone, or a tablet with a touch screen). */
	readonly touch: boolean;
}

export function composerSurfaceDesktop(surface: ComposerSurface): ComposerSurfaceDesktop {
	return DESKTOP[surface];
}

/**
 * `sheet`: the surface opens as a bottom sheet on a tap. `desktop`: as {@link composerSurfaceDesktop}
 * says. Every surface is a sheet on a phone. On a touch tablet the desktop's cards and menus have
 * room and stay, but what only a resting pointer or a tooltip shows is a sheet there too: a finger
 * cannot hover.
 */
export function composerSurfacePresentation(surface: ComposerSurface, environment: IComposerSurfaceEnvironment): 'sheet' | 'desktop' {
	if (environment.compact) {
		return 'sheet';
	}
	const desktop = DESKTOP[surface];
	return environment.touch && (desktop === 'hover' || desktop === 'tooltip') ? 'sheet' : 'desktop';
}

/** Whether `surface` opens as a bottom sheet in this window. */
export function composerSurfaceIsSheet(surface: ComposerSurface): boolean {
	return composerSurfacePresentation(surface, { compact: isVoltCompact(), touch: isVoltTouch() }) === 'sheet';
}
