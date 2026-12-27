/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, EventType } from '../../../../base/browser/dom.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { setAgentTooltip } from '../../voltAgent/browser/chrome/agentTooltip.js';
import { createVoltButton } from '../../voltAgent/browser/chrome/voltButton.js';
import { createHttpAiModelButton } from './voltHttpAiModel.js';
import { createHttpAgentIcon } from './voltHttpIcons.js';

export interface IHttpAiComposerOptions {
	readonly title: string;
	/** Shown behind the (i) beside the title (an example, what the model is shown). */
	readonly info?: string;
	readonly placeholder: string;
	readonly inputLabel: string;
	readonly modelLabel: string;
	readonly draft: string;
	readonly onDraft: (value: string) => void;
	readonly collapsed: boolean;
	readonly onCollapsed: (collapsed: boolean) => void;
	readonly running: boolean;
	readonly onSend: (text: string) => void;
	readonly onStop: () => void;
	/** False while the panel shows something else under its head (a proposal to apply): no field then. */
	readonly showInput: boolean;
	/** Controls after the model picker, in the field's bottom bar (e.g. "Add to the flow"). */
	readonly bar?: (bar: HTMLElement) => void;
	/** A line under the field while the model works. */
	readonly status?: string;
	readonly error?: string;
}

export interface IHttpAiComposer {
	/** Under the head: what the panel shows in place of the field (a proposal), or nothing. */
	readonly body: HTMLElement;
	readonly input: HTMLTextAreaElement | undefined;
}

/**
 * A Volt Client "… with AI" panel drawn as Edit with AI is (voltHttpAiEdit.ts): a head line (fold chevron,
 * robot, title, (i)), then the chat composer's shape: the field, the model at the bottom left and a round
 * send (stop while the model works) at the right. Enter sends; Shift+Enter adds a line.
 */
export function renderHttpAiComposer(parent: HTMLElement, instantiationService: IInstantiationService, store: DisposableStore, options: IHttpAiComposerOptions): IHttpAiComposer {
	parent.classList.add('volt-http-ai-edit', 'volt-http-ai-composer');
	parent.classList.toggle('collapsed', options.collapsed);
	parent.classList.toggle('busy', options.running);

	const head = append(parent, $('.volt-http-ai-edit-head'));
	const fold = append(head, $('button.volt-http-icon-button.volt-http-ai-edit-fold')) as HTMLButtonElement;
	fold.type = 'button';
	fold.appendChild(renderIcon(options.collapsed ? Codicon.chevronRight : Codicon.chevronDown));
	const foldLabel = options.collapsed ? localize('voltHttp.aiComposerExpand', "Expand") : localize('voltHttp.aiComposerCollapse', "Collapse");
	fold.setAttribute('aria-label', foldLabel);
	fold.setAttribute('aria-expanded', String(!options.collapsed));
	setAgentTooltip(fold, foldLabel);
	store.add(addDisposableListener(fold, EventType.CLICK, () => options.onCollapsed(!options.collapsed)));
	append(head, $('span.volt-http-ai-edit-icon')).appendChild(createHttpAgentIcon(14));
	append(head, $('span.volt-http-ai-edit-title')).textContent = options.title;
	if (options.info) {
		const info = append(head, $('span.volt-http-ai-edit-info'));
		info.tabIndex = 0;
		info.setAttribute('role', 'img');
		info.setAttribute('aria-label', options.info);
		info.appendChild(renderIcon(Codicon.info));
		setAgentTooltip(info, options.info);
	}
	append(head, $('.volt-http-spacer'));

	const body = append(parent, $('.volt-http-ai-composer-body'));
	let input: HTMLTextAreaElement | undefined;
	if (options.showInput) {
		const box = append(parent, $('.volt-http-ai-edit-box'));
		const field = input = append(box, $('textarea.volt-http-ai-edit-input')) as HTMLTextAreaElement;
		field.rows = 2;
		field.spellcheck = false;
		field.placeholder = options.placeholder;
		field.setAttribute('aria-label', options.inputLabel);
		field.value = options.draft;
		field.disabled = options.running;
		const bar = append(box, $('.volt-http-ai-edit-bar'));
		const model = createHttpAiModelButton(bar, instantiationService, store, options.modelLabel);
		model.disabled = options.running;
		options.bar?.(bar);
		append(bar, $('.volt-http-spacer'));
		const send = store.add(createVoltButton(bar, 'primary', { supportIcons: true }));
		send.element.classList.add('volt-http-ai-edit-send');
		const sendLabel = options.running ? localize('voltHttp.aiComposerStop', "Stop") : localize('voltHttp.aiComposerSend', "Send");
		send.label = options.running ? '$(debug-stop)' : '$(arrow-up)';
		send.setTitle(sendLabel);
		send.element.setAttribute('aria-label', sendLabel);
		const syncEmpty = () => box.classList.toggle('empty', !field.value.trim());
		syncEmpty();
		store.add(addDisposableListener(field, EventType.INPUT, () => {
			options.onDraft(field.value);
			syncEmpty();
		}));
		const submit = () => {
			if (options.running) {
				options.onStop();
			} else if (field.value.trim()) {
				options.onSend(field.value);
			}
		};
		store.add(send.onDidClick(submit));
		store.add(addDisposableListener(field, EventType.KEY_DOWN, (event: KeyboardEvent) => {
			if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
				event.preventDefault();
				event.stopPropagation();
				submit();
			}
		}));
		// A click on the box's padding puts the caret in the field, as in the composer.
		store.add(addDisposableListener(box, EventType.MOUSE_DOWN, (event: MouseEvent) => {
			if (event.target === box || event.target === bar) {
				event.preventDefault();
				field.focus();
			}
		}));
	}

	const status = append(parent, $('.volt-http-ai-status'));
	status.setAttribute('role', 'status');
	if (options.status) {
		const spinner = append(status, $('span.volt-http-spinner'));
		spinner.appendChild(renderIcon(Codicon.loading));
		append(status, $('span')).textContent = options.status;
	}
	if (options.error) {
		append(parent, $('.volt-http-auto-inline-problem.error.volt-http-ai-composer-error')).textContent = options.error;
	}
	return { body, input };
}
