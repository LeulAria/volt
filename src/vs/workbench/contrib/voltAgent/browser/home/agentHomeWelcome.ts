/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../../base/browser/dom.js';
import { DisposableStore, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { Link } from '../../../../../platform/opener/browser/link.js';
import { createVoltButton } from '../chrome/voltButton.js';

export interface IAgentHomeWelcomeAction {
	readonly label: string;
	readonly commandId: string;
	readonly args?: readonly unknown[];
}

/**
 * What a sidebar section says while it has nothing to list: VS Code's welcome view (its classes,
 * styled by parts/views/media/views.css) with one button and, when there is a second way in, a link.
 * The section is not a view of its own, so the views registry's welcome content cannot reach it.
 */
export function showAgentHomeWelcome(parent: HTMLElement, text: string, primary: IAgentHomeWelcomeAction, link: IAgentHomeWelcomeAction | undefined, instantiationService: IInstantiationService, commandService: ICommandService): IDisposable {
	const store = new DisposableStore();
	const pane = append(parent, $('.pane.volt-agent-home-welcome'));
	store.add(toDisposable(() => pane.remove()));
	const content = append(append(append(pane, $('.pane-body.welcome')), $('.welcome-view')), $('.welcome-view-content'));
	append(content, $('p')).textContent = text;
	const button = store.add(createVoltButton(append(content, $('.button-container')), 'primary'));
	button.label = primary.label;
	store.add(button.onDidClick(() => void commandService.executeCommand(primary.commandId, ...(primary.args ?? []))));
	if (link) {
		store.add(instantiationService.createInstance(Link, append(content, $('p')), { label: link.label, href: `command:${link.commandId}` }, { opener: () => void commandService.executeCommand(link.commandId, ...(link.args ?? [])) }));
	}
	return store;
}
