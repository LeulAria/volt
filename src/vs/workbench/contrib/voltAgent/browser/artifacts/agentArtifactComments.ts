/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append } from '../../../../../base/browser/dom.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Disposable, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IVoltArtifact, IVoltArtifactVersion, versionLabel } from '../../../../../platform/voltArtifacts/common/voltArtifacts.js';
import { fileTools, FileToolKind, IFileToolGroup } from '../../common/fileTools.js';
import { OfficeAnchor, OfficePin, OfficeSelection } from '../../common/officeProtocol.js';
import { IVoltAnnotationItem } from '../chrome/voltAnnotations.js';
import { IVoltCommentDisplay, placeBesideAnchor, VoltCommentComposer } from '../chrome/voltCommentComposer.js';
import { setAgentTooltip } from '../chrome/agentTooltip.js';
import type { IAgentDisplayMention } from '../composer/agentMentions.js';
import { IBrowserComment, IVoltBrowserComments } from '../preview/browserCommentStore.js';
import { agentToolsSessionOnScreen } from '../workspace/agentSurfaceHost.js';
import { IAgentArtifactService } from './agentArtifactService.js';
import { officeKind } from './agentOfficeView.js';

/** Sends a prompt to a chat, opening it if needed; false when there is none. Set by the artifacts' contribution, as the chat editor cannot be imported here. */
export type ArtifactChatPrompter = (chat: string | undefined, text: string, display: { readonly text: string; readonly mentions: IAgentDisplayMention[] }) => Promise<boolean>;

let chatPrompter: ArtifactChatPrompter | undefined;

export function setArtifactChatPrompter(prompter: ArtifactChatPrompter): IDisposable {
	chatPrompter = prompter;
	return toDisposable(() => {
		if (chatPrompter === prompter) {
			chatPrompter = undefined;
		}
	});
}

/** Sends a comment to a chat, for other editors with a comment box (the Studio); false when there is none. */
export async function promptChat(chat: string | undefined, text: string, display: { readonly text: string; readonly mentions: IAgentDisplayMention[] }): Promise<boolean> {
	return await chatPrompter?.(chat, text, display) ?? false;
}

const VIEW_PREFIX = 'artifact:';

/**
 * Comments on parts of an artifact, made and sent as the browser's are: select something (or turn
 * Select on and click it), write in the same box, and send it now or with the others in the batch.
 * They wait in the browser comments' store, so the chat's composer offers them too.
 */
export class AgentArtifactComments extends Disposable {

	private readonly _onDidChange = this._register(new Emitter<void>());
	/** The batch changed. */
	readonly onDidChange = this._onDidChange.event;

	private readonly composer: VoltCommentComposer;
	private readonly pill: HTMLButtonElement;
	private artifact: IVoltArtifact | undefined;
	private version: IVoltArtifactVersion | undefined;
	private selection: OfficeSelection | undefined;
	/** What the open box is about: the selection may go while the user writes. */
	private about: OfficeSelection | undefined;
	/** The comment being edited, when the box was opened from the batch. */
	private editing: string | undefined;
	/** By comment id: where it points, for its pin and for going back to it. */
	private readonly anchors = new Map<string, OfficeAnchor>();

	constructor(
		private readonly host: HTMLElement,
		/** Shows a place in the file again. */
		private readonly reveal: (anchor: OfficeAnchor) => void,
		@IInstantiationService instantiationService: IInstantiationService,
		@IVoltBrowserComments private readonly comments: IVoltBrowserComments,
		@IAgentArtifactService private readonly artifacts: IAgentArtifactService,
		@INotificationService private readonly notificationService: INotificationService,
	) {
		super();
		this.pill = append(host, $('button.volt-artifact-ask.hidden')) as HTMLButtonElement;
		this.pill.type = 'button';
		this.pill.appendChild(renderIcon(Codicon.commentDiscussion));
		append(this.pill, $('span')).textContent = localize('voltArtifacts.ask', "Ask Agent");
		this.pill.setAttribute('aria-label', localize('voltArtifacts.askAbout', "Ask the Agent About This"));
		setAgentTooltip(this.pill, localize('voltArtifacts.askAbout', "Ask the Agent About This"));
		this._register(toDisposable(() => this.pill.remove()));
		// Kept from taking the selection it is about.
		this._register(addDisposableListener(this.pill, 'mousedown', e => e.preventDefault()));
		this._register(addDisposableListener(this.pill, 'click', () => this.selection && this.open(this.selection)));
		this.composer = this._register(instantiationService.createInstance(VoltCommentComposer, host, {
			onAdd: (text, display) => this.keep(text, display),
			onSend: (text, display) => void this.send(text, display),
			placeholder: localize('voltArtifacts.askPlaceholder', "Describe a change, @ for tools"),
			fileTools: () => this.tools(),
			onClose: () => this.editing = undefined,
			onDelete: () => {
				if (this.editing) {
					this.comments.remove(this.editing);
				}
				this.editing = undefined;
			},
		}));
		this._register(comments.onDidChange(() => this._onDidChange.fire()));
	}

	private tools(): readonly IFileToolGroup[] {
		const name = this.version?.fileName ?? '';
		const kind: FileToolKind | undefined = officeKind(name) ?? (/\.(md|markdown|mdx)$/i.test(name) ? 'markdown' : undefined);
		return kind ? fileTools(kind) : [];
	}

	show(artifact: IVoltArtifact, version: IVoltArtifactVersion): void {
		if (this.artifact?.id !== artifact.id) {
			this.hide();
		}
		this.artifact = artifact;
		this.version = version;
	}

	hide(): void {
		this.select(undefined);
		this.composer.hide();
		this.editing = undefined;
	}

	/** What is selected now. Picked with Select on, the box opens at once; otherwise a button offers it. */
	select(selection: OfficeSelection | undefined): void {
		if (!selection) {
			this.selection = undefined;
			this.pill.classList.add('hidden');
			return;
		}
		this.selection = selection;
		if (selection.picked) {
			this.open(selection);
			return;
		}
		this.pill.classList.remove('hidden');
		// One cell or shape is also just where the user works: a small button, out of the way.
		this.pill.classList.toggle('small', !!selection.single);
		const { x, y, w, h } = selection.at;
		const size = { width: this.pill.offsetWidth, height: this.pill.offsetHeight };
		const bounds = { left: 0, top: 0, right: this.host.clientWidth, bottom: this.host.clientHeight };
		const beside = placeBesideAnchor({ x, y, width: w, height: h }, size, bounds, [], 6, 6);
		// In one cell, where its row has room, so the cells around it stay free to click; past the handles of a shape.
		const shape = selection.anchor.type === 'shape';
		const { left, top } = shape && w ? { left: Math.min(x + w + 14, bounds.right - size.width - 6), top: y + (h - size.height) / 2 }
			: selection.single && w && x + w - size.width - 4 > x
				? { left: selection.single === 'left' ? x + 3 : Math.min(x + w, bounds.right) - size.width - 3, top: y + (h - size.height) / 2 }
				: beside;
		this.pill.style.left = `${Math.round(left)}px`;
		this.pill.style.top = `${Math.round(top)}px`;
	}

	open(selection: OfficeSelection): void {
		this.about = selection;
		this.editing = undefined;
		this.pill.classList.add('hidden');
		const { x, y, w, h } = selection.at;
		this.composer.show({ x, y, width: Math.max(1, w), height: Math.max(1, h) }, selection.label);
	}

	private get viewId(): string {
		return `${VIEW_PREFIX}${this.artifact?.id ?? ''}`;
	}

	private pending(): readonly IBrowserComment[] {
		return this.artifact ? this.comments.pending({ viewId: this.viewId }) : [];
	}

	items(): readonly IVoltAnnotationItem[] {
		return this.pending().map(comment => ({ id: comment.id, number: comment.number, text: comment.text }));
	}

	pins(): readonly OfficePin[] {
		return this.pending().flatMap(comment => {
			const anchor = this.anchors.get(comment.id);
			return anchor ? [{ number: comment.number, anchor }] : [];
		});
	}

	openItem(id: string): void {
		const comment = this.comments.get(id);
		const anchor = this.anchors.get(id);
		if (anchor) {
			this.reveal(anchor);
		}
		if (comment) {
			this.editing = id;
			this.composer.show({ x: this.host.clientWidth / 2, y: this.host.clientHeight / 3, width: 1, height: 1 }, comment.refs[0]?.label ?? '', { text: comment.text, mentions: comment.mentions.filter(mention => mention.kind === 'tool'), deletable: true });
		}
	}

	openNumber(number: number): void {
		const comment = this.pending().find(candidate => candidate.number === number);
		if (comment) {
			this.openItem(comment.id);
		}
	}

	remove(id: string): void {
		this.comments.remove(id);
	}

	clear(): void {
		for (const comment of this.pending()) {
			this.comments.remove(comment.id);
		}
	}

	private chat(): string | undefined {
		return agentToolsSessionOnScreen() ?? this.version?.sessionId ?? this.artifact?.sessionId;
	}

	private keep(text: string, display: IVoltCommentDisplay): IBrowserComment | undefined {
		const artifact = this.artifact;
		const version = this.version;
		if (this.editing) {
			const comment = this.comments.get(this.editing);
			this.editing = undefined;
			if (comment) {
				const label = comment.refs[0]?.label ?? '';
				const place = comment.mentions.filter(mention => mention.kind === 'file' || mention.kind === 'image');
				this.comments.update(comment.id, { text: display.text, prompt: `${comment.refs[0]?.payload ?? ''}\n${text}`, displayText: `${label} ${display.text}`, mentions: [...place, ...display.mentions] });
			}
			return comment;
		}
		const selection = this.about;
		if (!artifact || !version || !selection) {
			return undefined;
		}
		const path = artifact.originalPath;
		const label = `${artifact.name} \u00b7 ${selection.label}`;
		const older = version.id !== artifact.currentVersionId;
		const payload = [
			`<file_selection path="${path}" version="${versionLabel(version)}${older ? ' (an older version; the file itself is newer)' : ''}" at="${selection.label}">`,
			...(selection.quote ? [selection.quote] : []),
			'</file_selection>',
		].join('\n');
		const mentions: IAgentDisplayMention[] = [
			{ kind: 'file', label, resource: this.artifacts.fileResource(artifact), value: payload },
			...(selection.image ? [{ kind: 'image' as const, label: `${selection.label}.png`, image: { id: generateUuid(), mime: 'image/png', bytes: selection.image, name: `${selection.label}.png` } }] : []),
			...display.mentions,
		];
		const comment = this.comments.add({
			viewId: this.viewId,
			sessionId: this.chat(),
			url: path,
			refs: [{ label, payload, bounds: { ...selection.at }, ...(selection.quote ? { snippet: selection.quote.slice(0, 80) } : {}) }],
			text: display.text,
			prompt: `${payload}\n${text}`,
			displayText: `${label} ${display.text}`,
			mentions,
		});
		this.anchors.set(comment.id, selection.anchor);
		this._onDidChange.fire();
		return comment;
	}

	/** This comment, with any that wait, to the chat. */
	async send(text?: string, display: IVoltCommentDisplay = { text: text ?? '', mentions: [] }): Promise<void> {
		if (text) {
			this.keep(text, display);
		}
		const waiting = this.pending();
		const message = this.comments.take({ viewId: this.viewId });
		if (!message) {
			return;
		}
		if (await chatPrompter?.(this.chat(), message.agentText, { text: message.displayText, mentions: message.mentions })) {
			return;
		}
		// No chat to take them: they wait again.
		waiting.forEach(comment => this.comments.update(comment.id, { status: 'open' }));
		this.notificationService.info(localize('voltArtifacts.noChat', "Open a chat to send your comments to."));
	}
}

/** The comments of an artifact, by their view id: worded as being on a file, not a page. */
export function isArtifactComment(viewId: string): boolean {
	return viewId.startsWith(VIEW_PREFIX);
}
