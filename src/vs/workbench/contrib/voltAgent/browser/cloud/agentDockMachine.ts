/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { describeMachine, machineLabel } from '../../../../services/voltRuntime/common/cloud/cloudMachines.js';
import { DockGroup } from '../chrome/agentDockSections.js';
import { IAgentCloudMachinesService } from './agentCloudMachines.js';
import { createAwsIcon } from './cloudIcons.js';

/** Registered by the desktop cloud contribution (machine windows only). */
const BRING_CODE_COMMAND_ID = 'volt.cloud.bringCode';

/**
 * The chat's side toolbar, while the chat runs on a cloud machine: which machine (state, time left),
 * then what to do with it (open a window on it, bring its code here, remove it).
 */
export class AgentDockMachine extends Disposable {

	readonly section: HTMLElement;
	private readonly group: DockGroup;
	private readonly head: HTMLElement;
	private readonly headLabel: HTMLElement;
	private readonly headDetail: HTMLElement;
	private readonly openRow: HTMLButtonElement;
	private readonly bringRow: HTMLButtonElement;
	private sessionId: string | undefined;
	private machineId: string | undefined;

	constructor(
		parent: HTMLElement,
		@IAgentCloudMachinesService private readonly machines: IAgentCloudMachinesService,
		@ICommandService private readonly commandService: ICommandService,
		@INotificationService private readonly notificationService: INotificationService,
	) {
		super();
		this.section = append(parent, $('.volt-agent-dock-section.volt-agent-dock-machine.hidden'));
		this.group = this._register(new DockGroup(this.section, localize('voltAgent.dock.machine', "Machine")));
		const body = append(this.group.body, $('.volt-agent-dock-actions'));
		this.head = append(body, $('.volt-agent-dock-row.volt-agent-dock-machine-head'));
		this.head.appendChild(createAwsIcon(14));
		const text = append(this.head, $('span.volt-agent-dock-machine-text'));
		this.headLabel = append(text, $('span.volt-agent-dock-machine-label'));
		this.headDetail = append(text, $('span.volt-agent-dock-machine-detail'));
		this.openRow = this.row(body, Codicon.linkExternal, localize('voltAgent.dock.machineOpen', "Open Window"), () => {
			if (this.machineId) {
				return this.machines.openMachine(this.machineId);
			}
			return undefined;
		});
		this.bringRow = this.row(body, Codicon.cloudDownload, localize('voltAgent.dock.machineBring', "Bring Code to This Mac"), () => this.commandService.executeCommand(BRING_CODE_COMMAND_ID));
		const remove = this.row(body, Codicon.trash, localize('voltAgent.dock.machineRemove', "Remove Machine…"), () => {
			if (this.machineId) {
				return this.machines.remove(this.machineId);
			}
			return undefined;
		});
		remove.classList.add('volt-agent-dock-machine-remove');
		this._register(machines.onDidChange(() => this.render()));
	}

	/** The chat on screen. */
	setSession(sessionId: string | undefined): void {
		if (sessionId === this.sessionId) {
			return;
		}
		this.sessionId = sessionId;
		this.render();
	}

	private row(parent: HTMLElement, icon: ThemeIcon, label: string, run: () => Promise<unknown> | undefined): HTMLButtonElement {
		const button = append(parent, $('button.volt-agent-dock-row')) as HTMLButtonElement;
		button.type = 'button';
		button.appendChild(renderIcon(icon));
		append(button, $('span')).textContent = label;
		this._register(addDisposableListener(button, 'click', () => {
			run()?.catch(error => this.notificationService.error(error instanceof Error ? error.message : String(error)));
		}));
		return button;
	}

	private render(): void {
		const machine = this.machines.available && this.sessionId ? this.machines.machineOfChat(this.sessionId) : undefined;
		this.machineId = machine?.id;
		this.section.classList.toggle('hidden', !machine);
		if (!machine) {
			return;
		}
		const inMachineWindow = this.machines.windowMachineId === machine.id;
		this.headLabel.textContent = machineLabel(machine);
		this.headDetail.textContent = describeMachine(machine, Date.now());
		this.openRow.classList.toggle('hidden', inMachineWindow);
		this.bringRow.classList.toggle('hidden', !inMachineWindow);
	}
}
