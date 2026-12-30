/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../media/voltCloudFlow.css';
import { $, addDisposableListener, append, EventType, getActiveElement, isHTMLElement } from '../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { fromNow } from '../../../../../base/common/date.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { ICloudMachine } from '../../../../../platform/voltCloud/common/voltCloud.js';
import { formatHourly, formatRunDuration, formatUsd, isLiveMachine, machineLabel, machineRunCost, machineStateLabel } from '../../../../services/voltRuntime/common/cloud/cloudMachines.js';
import { createVoltButton } from '../chrome/voltButton.js';
import { createAwsIcon } from './cloudIcons.js';

export type RemoveMachineChoice = 'save' | 'discard' | undefined;

export interface IRemoveMachineDialogOptions {
	readonly machine: ICloudMachine;
	/** Its code and chats can be brought home: it runs and answers. */
	readonly usable: boolean;
	/** The folder that was checked, e.g. /home/volt/work. */
	readonly remotePath: string;
	/** The check answered. False: Volt could not look. */
	readonly checked: boolean;
	/** "3 changed files and 2 commits not pushed"; undefined when all of it is pushed. */
	readonly unsaved: string | undefined;
	/** Asked while deleting a chat that ran on the machine: Cancel reads "Keep Machine". */
	readonly fromChat?: boolean;
}

interface IProviderBrand {
	/** "AWS": as in the machine's name. */
	readonly short: string;
	/** "Amazon Web Services" */
	readonly name: string;
	mark(size: number): Element;
}

/** One entry per provider a machine record can name. A new provider adds its mark here. */
const PROVIDERS: Record<ICloudMachine['provider'], IProviderBrand> = {
	aws: { short: 'AWS', name: 'Amazon Web Services', mark: size => createAwsIcon(size) },
	device: { short: localize('voltCloud.provider.deviceShort', "Computer"), name: localize('voltCloud.provider.device', "Your own computer"), mark: () => renderIcon(Codicon.deviceDesktop) },
};

function providerOf(machine: ICloudMachine): IProviderBrand {
	return PROVIDERS[machine.provider] ?? { short: machine.provider, name: machine.provider, mark: () => renderIcon(Codicon.vm) };
}

function line(parent: HTMLElement, icon: ThemeIcon, className = '.volt-cloud-remove-line'): HTMLElement {
	const row = append(parent, $(className));
	row.appendChild(renderIcon(icon));
	return append(row, $('span'));
}

/** Text with one path in it drawn as code: "Everything in {0} is pushed." */
function textWithPath(target: HTMLElement, text: string, path: string): void {
	const at = text.indexOf(path);
	if (at < 0) {
		target.textContent = text;
		return;
	}
	target.append(text.slice(0, at));
	append(target, $('code')).textContent = path;
	target.append(text.slice(at + path.length));
}

/**
 * Remove a machine: what it is (provider, size, region, how long it ran, what it cost), what
 * removing does, whether work is only on it, and the three ways out. Resolves `save` (bring code
 * and chats home, then remove), `discard` (remove now) or undefined (keep it). Esc and a click
 * outside keep it; Enter takes the primary action.
 */
export function showRemoveMachineDialog(container: HTMLElement, o: IRemoveMachineDialogOptions): Promise<RemoveMachineChoice> {
	return new Promise(resolve => {
		const { machine } = o;
		// A Volt Relay machine keeps nothing to bring home: each Run on task's result came back with it.
		const relay = machine.via === 'relay';
		const usable = o.usable && !relay;
		const provider = providerOf(machine);
		const label = machineLabel(machine);
		const now = Date.now();
		const store = new DisposableStore();
		const restoreFocus = getActiveElement();

		const backdrop = append(container, $('.volt-cloud-remove-backdrop'));
		const dialog = append(backdrop, $('.volt-cloud-remove'));
		dialog.setAttribute('role', 'alertdialog');
		dialog.setAttribute('aria-modal', 'true');
		dialog.tabIndex = -1;

		let done = false;
		const finish = (choice: RemoveMachineChoice) => {
			if (done) {
				return;
			}
			done = true;
			store.dispose();
			backdrop.remove();
			if (isHTMLElement(restoreFocus) && restoreFocus.isConnected) {
				restoreFocus.focus();
			}
			resolve(choice);
		};

		// Header: the provider's mark, the machine, where it is
		const head = append(dialog, $('.volt-cloud-remove-head'));
		const mark = append(head, $('.volt-cloud-remove-mark'));
		mark.appendChild(provider.mark(22));
		mark.title = provider.name;
		const titles = append(head, $('.volt-cloud-remove-titles'));
		const title = append(titles, $('h2.volt-cloud-remove-title'));
		title.id = 'volt-cloud-remove-title';
		title.textContent = o.fromChat
			? localize('voltCloud.removeDialog.titleFromChat', "Remove {0} too?", label)
			: localize('voltCloud.removeDialog.title', "Remove {0}?", label);
		dialog.setAttribute('aria-labelledby', title.id);
		append(titles, $('.volt-cloud-remove-subtitle')).textContent = [
			provider.name,
			machine.instanceId ?? machine.tailnetHost ?? machine.id,
		].filter(Boolean).join(' · ');
		const state = append(head, $('.volt-cloud-remove-state'));
		state.classList.toggle('live', isLiveMachine(machine.state));
		state.textContent = machineStateLabel(machine.state, machine.via);

		const body = append(dialog, $('.volt-cloud-remove-body'));

		// Facts: region, how long, what it cost, its rate
		const cost = machineRunCost(machine, now);
		const facts = append(body, $('.volt-cloud-remove-facts'));
		const fact = (name: string, value: string, tip?: string) => {
			const cell = append(facts, $('.volt-cloud-remove-fact'));
			append(cell, $('.volt-cloud-remove-fact-label')).textContent = name;
			const text = append(cell, $('.volt-cloud-remove-fact-value'));
			text.textContent = value;
			text.title = tip ?? value;
		};
		// allow-any-unicode-next-line
		const none = '–';
		fact(localize('voltCloud.removeDialog.provider', "Provider"), provider.short, provider.name);
		fact(localize('voltCloud.removeDialog.region', "Region"), machine.region ?? none);
		fact(localize('voltCloud.removeDialog.uptime', "Uptime"), formatRunDuration(cost.hours * 3_600_000));
		fact(
			localize('voltCloud.removeDialog.cost', "Cost so far"),
			cost.usd === undefined ? none : formatUsd(cost.usd),
			cost.usd === undefined
				? localize('voltCloud.removeDialog.costUnknown', "Its hourly price is not known.")
				: localize('voltCloud.removeDialog.costTip', "{0} × its hours. An estimate, not your bill.", formatHourly(machine.pricePerHour) ?? ''),
		);

		// What happens
		const lines = append(body, $('.volt-cloud-remove-lines'));
		if (relay) {
			line(lines, Codicon.check).textContent = localize('voltCloud.removeDialog.relayLine', "Its work came back with each Run on task. Nothing else is kept on it.");
		} else if (usable) {
			line(lines, Codicon.cloudDownload).textContent = localize('voltCloud.removeDialog.saveLine', "Save and Remove first copies the code and the chats to this Mac.");
		} else {
			line(lines, Codicon.circleSlash).textContent = localize('voltCloud.removeDialog.stoppedLine', "It is {0}, so its code and chats can't be brought here. Resume it first to save them.", machineStateLabel(machine.state, machine.via));
		}
		line(lines, Codicon.trash).textContent = machine.provider === 'device'
			? localize('voltCloud.removeDialog.forgetLine', "Volt forgets this computer. Nothing on it is deleted.")
			: localize('voltCloud.removeDialog.deleteLine', "The instance and its disk are deleted. Billing stops.");

		// Work that is only on the machine
		if (usable) {
			const kind = o.unsaved ? 'warn' : o.checked ? 'ok' : 'unknown';
			const status = append(body, $(`.volt-cloud-remove-status.${kind}`));
			status.appendChild(renderIcon(o.unsaved ? Codicon.warning : o.checked ? Codicon.passFilled : Codicon.question));
			const text = append(status, $('span'));
			textWithPath(text, o.unsaved
				? localize('voltCloud.removeDialog.unsaved', "Only on the machine: {0} in {1}.", o.unsaved, o.remotePath)
				: o.checked
					? localize('voltCloud.removeDialog.clean', "Everything in {0} is committed and pushed.", o.remotePath)
					: localize('voltCloud.removeDialog.unknown', "Could not check {0} for unpushed work.", o.remotePath), o.remotePath);
		}

		// The chats that ran on it
		const chats = machine.chats ?? [];
		if (chats.length) {
			append(body, $('.volt-cloud-remove-section')).textContent = chats.length === 1
				? localize('voltCloud.removeDialog.chat', "1 chat ran on it")
				: localize('voltCloud.removeDialog.chats', "{0} chats ran on it", chats.length);
			const list = append(body, $('.volt-cloud-remove-chats'));
			const shown = chats.slice(0, 5);
			for (const chat of shown) {
				const row = append(list, $('.volt-cloud-remove-chat'));
				row.appendChild(renderIcon(Codicon.comment));
				const name = append(row, $('.volt-cloud-remove-chat-title'));
				name.textContent = chat.title || chat.id;
				name.title = chat.title || chat.id;
				const meta = append(row, $('.volt-cloud-remove-chat-meta'));
				if (chat.broughtHomeAt) {
					meta.classList.add('volt-cloud-remove-chat-home');
					meta.textContent = localize('voltCloud.removeDialog.chatHome', "On this Mac");
				} else {
					meta.textContent = fromNow(chat.updatedAt, true);
				}
			}
			if (chats.length > shown.length) {
				const more = append(list, $('.volt-cloud-remove-chat'));
				append(more, $('.volt-cloud-remove-chat-meta')).textContent = localize('voltCloud.removeDialog.moreChats', "and {0} more", chats.length - shown.length);
			}
		} else if (!relay) {
			line(lines, Codicon.comment).textContent = localize('voltCloud.removeDialog.noChats', "No chats ran on it.");
		}

		// Actions: the destructive one apart on the left, the way out and the safe one on the right
		const foot = append(dialog, $('.volt-cloud-remove-foot'));
		const discard = store.add(createVoltButton(foot, 'danger'));
		discard.label = usable
			? localize('voltCloud.removeDialog.discard', "Remove Without Saving")
			: localize('voltCloud.removeDialog.remove', "Remove");
		store.add(discard.onDidClick(() => finish('discard')));
		append(foot, $('.volt-cloud-remove-foot-space'));
		const cancel = store.add(createVoltButton(foot, 'secondary'));
		cancel.label = o.fromChat ? localize('voltCloud.removeDialog.keep', "Keep Machine") : localize('voltCloud.removeDialog.cancel', "Cancel");
		store.add(cancel.onDidClick(() => finish(undefined)));
		const save = usable ? store.add(createVoltButton(foot, 'primary')) : undefined;
		if (save) {
			save.label = localize('voltCloud.removeDialog.save', "Save and Remove");
			store.add(save.onDidClick(() => finish('save')));
		}
		const buttons = [discard.element, cancel.element, ...(save ? [save.element] : [])];

		// Keys stay in the dialog: Esc keeps the machine, Enter saves and removes, Tab cycles the buttons.
		store.add(addDisposableListener(backdrop, EventType.KEY_DOWN, e => {
			const event = new StandardKeyboardEvent(e);
			if (event.keyCode === KeyCode.Escape) {
				event.preventDefault();
				event.stopPropagation();
				finish(undefined);
				return;
			}
			if (event.keyCode === KeyCode.Tab) {
				event.preventDefault();
				event.stopPropagation();
				const at = buttons.indexOf(getActiveElement() as HTMLElement);
				buttons[(at + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length].focus();
				return;
			}
			if (event.keyCode === KeyCode.Enter && !buttons.includes(getActiveElement() as HTMLElement)) {
				// A focused button answers Enter itself; from anywhere else it is the primary action.
				event.preventDefault();
				event.stopPropagation();
				if (save) {
					finish('save');
				}
				return;
			}
			event.stopPropagation();
		}));
		store.add(addDisposableListener(backdrop, EventType.MOUSE_DOWN, e => {
			if (e.target === backdrop) {
				e.preventDefault();
				finish(undefined);
			}
		}));

		// Enter on open is the primary action; with nothing to save, it is Cancel, never the removal.
		(save ?? cancel).focus();
	});
}
