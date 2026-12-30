/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { addDisposableListener } from '../../../../../../base/browser/dom.js';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { fileTools } from '../../../common/fileTools.js';
import { promptChat } from '../../artifacts/agentArtifactComments.js';
import { IVoltCommentDisplay, VoltCommentComposer } from '../../chrome/voltCommentComposer.js';
import type { IAgentDisplayMention } from '../../composer/agentMentions.js';
import { IVoltBrowserComments } from '../../preview/browserCommentStore.js';
import { IStudioReference } from './studioActions.js';

/**
 * The comment box on a Studio project: what to do with the clips or the range selected, with `@` for
 * the edits by name. It is sent to the project's chat at once, or kept with the others that chat's
 * composer sends together (Batch edits).
 */
export class StudioAskBox extends Disposable {

	private readonly composer: VoltCommentComposer;
	private reference: IStudioReference | undefined;

	constructor(
		private readonly host: HTMLElement,
		private readonly resource: URI,
		private readonly chat: () => string | undefined,
		@IInstantiationService instantiationService: IInstantiationService,
		@IVoltBrowserComments private readonly comments: IVoltBrowserComments,
		@INotificationService private readonly notificationService: INotificationService,
	) {
		super();
		const tools = fileTools('video');
		this.composer = this._register(instantiationService.createInstance(VoltCommentComposer, host, {
			placeholder: localize('voltStudio.askPlaceholder', "Describe an edit, @ for tools"),
			fileTools: () => tools,
			onAdd: (text, display) => this.keep(text, display),
			onSend: (text, display) => void this.send(text, display),
		}));
		// The Studio's own keys (T adds a text, Delete removes the clip) are not for words typed here.
		this._register(addDisposableListener(this.composer.element, 'keydown', e => e.stopPropagation()));
	}

	open(reference: IStudioReference): void {
		this.reference = reference;
		const frame = this.host.getBoundingClientRect();
		const clip = this.host.querySelector('.volt-stl-clip.selected')?.getBoundingClientRect();
		const left = clip ? Math.max(0, clip.left - frame.left) : frame.width / 2;
		const right = clip ? Math.min(frame.width, clip.right - frame.left) : left + 1;
		this.composer.show({ x: left, y: clip ? clip.top - frame.top : frame.height / 2, width: Math.max(1, right - left), height: clip?.height ?? 1 }, reference.label);
	}

	private mentions(reference: IStudioReference, display: IVoltCommentDisplay): IAgentDisplayMention[] {
		return [{ kind: 'media', label: reference.label, value: reference.value, resource: this.resource }, ...display.mentions];
	}

	private keep(text: string, display: IVoltCommentDisplay): void {
		const reference = this.reference;
		if (reference) {
			this.comments.add({
				viewId: `artifact:studio:${this.resource.toString()}`,
				sessionId: this.chat(),
				url: this.resource.fsPath,
				refs: [{ label: reference.label, payload: reference.value, bounds: { x: 0, y: 0, w: 0, h: 0 } }],
				text: display.text,
				prompt: `${reference.value}${text}`,
				displayText: `${reference.label} ${display.text}`,
				mentions: this.mentions(reference, display),
			});
		}
	}

	private async send(text: string, display: IVoltCommentDisplay): Promise<void> {
		const reference = this.reference;
		if (!reference || !text) {
			return;
		}
		const sent = await promptChat(this.chat(), `${reference.value}${text}`, { text: `${reference.label} ${display.text}`, mentions: this.mentions(reference, display) });
		if (!sent) {
			this.keep(text, display);
			this.notificationService.info(localize('voltStudio.noChat', "Open a chat to send this to. It is kept with your comments."));
		}
	}
}
