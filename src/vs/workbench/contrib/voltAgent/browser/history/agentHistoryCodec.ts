/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { decodeBase64, encodeBase64, VSBuffer } from '../../../../../base/common/buffer.js';
import { basename } from '../../../../../base/common/path.js';
import { URI, UriComponents } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IAgentHistoryService } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { ATTACHMENT_REF_PREFIX } from '../../../../services/voltRuntime/common/history/agentHistoryLog.js';
import type { IAgentAssistantMessage, IAgentUserMessage } from '../editor/agentEditor.js';
import type { IAgentDisplayMention, IAgentImagePayload, IAgentVideoPayload } from '../composer/agentMentions.js';
import type { IAgentVideoFrame, ITimeRange } from '../composer/agentVideoAttachments.js';
import { reviveCitation } from '../composer/agentCitation.js';
import { reviveTerminalQuote } from '../composer/agentTerminalQuote.js';
import { AgentSegment, IAgentActivityItem } from '../blocks/agentBlocks.js';

/** The bytes of stored images in use, by attachment reference (see `thawImage`). */
const storedImageBytes = new Map<string, WeakRef<Uint8Array>>();

/**
 * Translates the editor's in-memory message model to and from the JSON that
 * lives in the history log. Two things are not JSON-safe or too large to
 * inline: image bytes on mentions and data-URL snapshots on activity items.
 * Both become content-addressed attachment references; URIs become
 * {@link UriComponents}. A video keeps its poster and stills as references and
 * its clip by path (already on disk), never inline.
 */
export class AgentHistoryCodec {

	private readonly imageRefs = new WeakMap<Uint8Array, Promise<string>>();
	private readonly dataUrlRefs = new Map<string, Promise<string>>();

	constructor(private readonly history: IAgentHistoryService) { }

	//#region Freeze

	async freezeMentions(mentions: readonly IAgentDisplayMention[] | undefined): Promise<unknown[] | undefined> {
		if (!mentions?.length) {
			return undefined;
		}
		return Promise.all(mentions.map(async mention => ({
			...mention,
			resource: mention.resource ? mention.resource.toJSON() : undefined,
			image: mention.image ? await this.freezeImage(mention.image) : undefined,
			video: mention.video ? await this.freezeVideo(mention.video) : undefined,
		})));
	}

	async freezeUser(message: IAgentUserMessage): Promise<unknown> {
		return {
			...message,
			mentions: await this.freezeMentions(message.mentions),
		};
	}

	async freezeAssistant(message: IAgentAssistantMessage): Promise<unknown> {
		const items = message.activity?.items ?? [];
		const frozenItems = await Promise.all(items.map(item => this.freezeActivityItem(item)));
		const segments = await Promise.all(message.segments.map(async segment => segment.kind === 'activity'
			? { kind: 'activity', item: await this.freezeActivityItem(segment.item) }
			: segment));
		// A steer's pasted image is stored by reference, like a prompt's (its bytes are not JSON).
		const steers = message.steers?.some(steer => steer.mentions?.length)
			? await Promise.all(message.steers.map(async steer => steer.mentions?.length ? { ...steer, mentions: await this.freezeMentions(steer.mentions) } : steer))
			: message.steers;
		return {
			...message,
			segments,
			activity: message.activity ? { ...message.activity, items: frozenItems } : undefined,
			...(steers ? { steers } : {}),
		};
	}

	private async freezeActivityItem(item: IAgentActivityItem): Promise<IAgentActivityItem> {
		const image = item.image;
		if (!image || image.startsWith(ATTACHMENT_REF_PREFIX)) {
			return item;
		}
		const ref = await this.freezeDataUrl(image);
		// Once on disk the reference stands in for the pixels in memory too: a long run's screenshots
		// would otherwise stay base64 for the life of the chat. They are read back when shown (resolveActivityImage).
		if (ref.startsWith(ATTACHMENT_REF_PREFIX) && item.image === image) {
			item.image = ref;
		}
		return { ...item, image: ref };
	}

	private freezeImage(image: IAgentImagePayload): Promise<{ id: string; mime: string; ref: string; name?: string }> {
		return this.freezeBytes(image.bytes, image.mime).then(value => ({ id: image.id, mime: image.mime, ref: value, ...(image.name ? { name: image.name } : {}) }));
	}

	private freezeBytes(bytes: Uint8Array, mime: string): Promise<string> {
		let ref = this.imageRefs.get(bytes);
		if (!ref) {
			ref = this.history.putAttachment(bytes, mime);
			this.imageRefs.set(bytes, ref);
		}
		return ref;
	}

	private async freezeVideo(video: IAgentVideoPayload): Promise<IFrozenVideo> {
		const [poster, frames] = await Promise.all([
			video.poster ? this.freezeBytes(video.poster, 'image/jpeg') : undefined,
			video.frames ? Promise.all(video.frames.map(async frame => ({ time: frame.time, mime: frame.mime, ref: await this.freezeBytes(frame.bytes, frame.mime) }))) : undefined,
		]);
		return {
			id: video.id,
			mime: video.mime,
			name: video.name,
			size: video.size,
			path: video.path,
			duration: video.duration,
			trim: video.trim,
			poster,
			frames,
		};
	}

	private freezeDataUrl(dataUrl: string): Promise<string> {
		let ref = this.dataUrlRefs.get(dataUrl);
		if (!ref) {
			const parsed = parseDataUrl(dataUrl);
			const pending = parsed ? this.history.putAttachment(parsed.bytes, parsed.mime) : Promise.resolve(dataUrl);
			this.dataUrlRefs.set(dataUrl, pending);
			// Kept only while the write is in flight: a settled key would hold every screenshot's base64.
			const forget = () => {
				if (this.dataUrlRefs.get(dataUrl) === pending) {
					this.dataUrlRefs.delete(dataUrl);
				}
			};
			pending.then(forget, forget);
			ref = pending;
		}
		return ref;
	}

	//#endregion

	//#region Thaw

	async thawMentions(stored: unknown): Promise<IAgentDisplayMention[] | undefined> {
		if (!Array.isArray(stored) || !stored.length) {
			return undefined;
		}
		const mentions: IAgentDisplayMention[] = [];
		for (const raw of stored) {
			if (!raw || typeof raw !== 'object' || typeof (raw as { label?: unknown }).label !== 'string') {
				continue;
			}
			const item = raw as Omit<IAgentDisplayMention, 'video'> & { resource?: UriComponents; image?: { id: string; mime: string; ref?: string }; video?: Partial<IFrozenVideo> };
			mentions.push({
				...item,
				resource: item.resource ? URI.revive(item.resource) : undefined,
				image: item.image ? await this.thawImage(item.image) : undefined,
				video: item.video ? await this.thawVideo(item.video) : undefined,
				citation: reviveCitation(item.citation),
				terminalQuote: reviveTerminalQuote(item.terminalQuote),
			});
		}
		return mentions;
	}

	async thawUser(stored: unknown): Promise<IAgentUserMessage | undefined> {
		if (!stored || typeof stored !== 'object' || (stored as { kind?: unknown }).kind !== 'user') {
			return undefined;
		}
		const raw = stored as IAgentUserMessage;
		return {
			...raw,
			text: typeof raw.text === 'string' ? raw.text : '',
			mentions: await this.thawMentions(raw.mentions),
		};
	}

	/**
	 * @param settled when true the run is known to be over (loaded from disk),
	 * so anything still marked streaming is closed as interrupted.
	 */
	async thawAssistant(stored: unknown, settled: boolean, at?: number): Promise<IAgentAssistantMessage | undefined> {
		if (!stored || typeof stored !== 'object' || (stored as { kind?: unknown }).kind !== 'agent') {
			return undefined;
		}
		const raw = stored as IAgentAssistantMessage;
		// Snapshots keep their attachment references: one is read from disk only when someone opens
		// it (resolveActivityImage), so a chat full of screenshots opens without reading them all.
		const segments: AgentSegment[] = Array.isArray(raw.segments) ? raw.segments.slice() : [];
		const items: IAgentActivityItem[] = Array.isArray(raw.activity?.items) ? raw.activity!.items.slice() : [];
		const message: IAgentAssistantMessage = {
			...raw,
			title: typeof raw.title === 'string' ? raw.title : '',
			steps: Array.isArray(raw.steps) ? raw.steps : [],
			segments,
			blockState: raw.blockState && typeof raw.blockState === 'object' ? raw.blockState : {},
			activity: raw.activity ? { ...raw.activity, items } : undefined,
		};
		if (Array.isArray(raw.steers)) {
			message.steers = await Promise.all(raw.steers.map(async steer => {
				const mentions = steer.mentions?.length ? await this.thawMentions(steer.mentions).catch(() => undefined) : undefined;
				return { text: typeof steer.text === 'string' ? steer.text : '', at: steer.at, ...(mentions?.length ? { mentions } : {}) };
			}));
		}
		if (settled) {
			settleAssistant(message, at);
		}
		return message;
	}

	private async thawImage(image: { id: string; mime: string; ref?: string; name?: string; bytes?: unknown }): Promise<IAgentImagePayload | undefined> {
		if (image.ref) {
			// A stored attachment never changes (its name is its hash): every copy of the image in the
			// loaded chats shares one read. A prompt recorded again by each restart held 24 images of
			// 4 MB nine times over.
			let bytes = storedImageBytes.get(image.ref)?.deref();
			if (!bytes) {
				bytes = (await this.history.getAttachment(image.ref))?.bytes;
				if (bytes) {
					storedImageBytes.set(image.ref, new WeakRef(bytes));
				} else {
					storedImageBytes.delete(image.ref);
				}
			}
			return bytes ? {
				id: image.id,
				mime: image.mime,
				bytes,
				name: typeof image.name === 'string' ? image.name : undefined,
				path: this.history.attachmentResource(image.ref)?.fsPath,
				ref: image.ref,
			} : undefined;
		}
		return undefined;
	}

	private async thawVideo(video: Partial<IFrozenVideo>): Promise<IAgentVideoPayload | undefined> {
		if (typeof video.id !== 'string' || typeof video.mime !== 'string' || typeof video.name !== 'string') {
			return undefined;
		}
		const poster = typeof video.poster === 'string' ? (await this.history.getAttachment(video.poster))?.bytes : undefined;
		const frames = Array.isArray(video.frames)
			? (await Promise.all(video.frames.map(async (frame: NonNullable<IFrozenVideo['frames']>[number]): Promise<IAgentVideoFrame | undefined> => {
				const attachment = typeof frame?.ref === 'string' ? await this.history.getAttachment(frame.ref) : undefined;
				return attachment && typeof frame.time === 'number' ? { time: frame.time, mime: frame.mime, bytes: attachment.bytes } : undefined;
			}))).filter((frame): frame is IAgentVideoFrame => !!frame)
			: undefined;
		const trim = thawTrim(video.trim);
		return {
			id: video.id,
			mime: video.mime,
			name: video.name,
			size: typeof video.size === 'number' ? video.size : 0,
			path: typeof video.path === 'string' ? video.path : undefined,
			duration: typeof video.duration === 'number' ? video.duration : undefined,
			trim,
			poster,
			frames,
		};
	}

	//#endregion
}

/** An edited clip's parts of the original. Early builds stored one `{ start, end }`. */
function thawTrim(raw: unknown): { segments: ITimeRange[]; sourceName: string } | undefined {
	if (!raw || typeof raw !== 'object') {
		return undefined;
	}
	const trim = raw as { segments?: unknown; start?: unknown; end?: unknown; sourceName?: unknown };
	const isRange = (value: unknown): value is ITimeRange => !!value && typeof (value as ITimeRange).start === 'number' && typeof (value as ITimeRange).end === 'number';
	const segments = Array.isArray(trim.segments)
		? trim.segments.filter(isRange).map(range => ({ start: range.start, end: range.end }))
		: isRange(trim) ? [{ start: trim.start, end: trim.end }] : [];
	return segments.length ? { segments, sourceName: typeof trim.sourceName === 'string' ? trim.sourceName : '' } : undefined;
}

/** A video mention as stored: stills by attachment reference, the clip by path. */
interface IFrozenVideo {
	readonly id: string;
	readonly mime: string;
	readonly name: string;
	readonly size: number;
	readonly path?: string;
	readonly duration?: number;
	readonly trim?: { segments: readonly ITimeRange[]; sourceName: string };
	readonly poster?: string;
	readonly frames?: readonly { readonly time: number; readonly mime: string; readonly ref: string }[];
}

/** Close out a reply that was still streaming when it was persisted. */
export function settleAssistant(message: IAgentAssistantMessage, at?: number): void {
	const activity = message.activity;
	if (activity?.streaming) {
		activity.streaming = false;
		activity.expanded = false;
		activity.status = localize('voltAgent.interrupted', "Interrupted");
		message.cancelled = true;
	}
	if (message.endedAt === undefined && message.startedAt !== undefined) {
		message.endedAt = at ?? message.startedAt;
		message.durationMs = Math.max(0, message.endedAt - message.startedAt);
	}
	for (const segment of message.segments) {
		if (segment.kind === 'block' && segment.block.status === 'streaming') {
			segment.block.status = segment.block.type === 'approval' ? 'error' : 'complete';
		} else if (segment.kind === 'compaction' && segment.compaction.status === 'running') {
			// Cut off with its turn: whether the agent kept the summary is unknown.
			segment.compaction.status = 'cancelled';
		}
	}
}

/** Plain text of a user prompt as the model received it. */
export function userMessageText(message: IAgentUserMessage): string {
	return (message.agentText ?? message.text ?? '').trim();
}

/** Room for two lines in a list row; the index cuts it at a word (MAX_SUMMARY_LENGTH). */
const SUMMARY_PROSE_CHARS = 280;

/**
 * What the agent wrote as readable prose, without markdown: fenced code and tables go, links keep
 * their text, and paragraphs join with a middle dot. `fromEnd` keeps the last paragraph only (the
 * line the agent is narrating right now).
 */
export function summaryProse(text: string, fromEnd = false): string | undefined {
	const paragraphs = text
		.replace(/```[\s\S]*?(?:```|$)/g, '\n\n')
		.split(/\n\s*\n/)
		.map(paragraph => paragraph
			.split('\n')
			.filter(line => !/^\s*\|/.test(line) && !/^\s*(?:[-*_]\s*){3,}$/.test(line))
			.map(line => line.replace(/^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/, ''))
			.join(' ')
			.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
			.replace(/<[^>\n]{1,80}>/g, ' ')
			.replace(/(\*\*|__|~~|`)/g, '')
			.replace(/(^|\s)[*_]([^*_\s][^*_]*)[*_](?=[\s.,;:!?)]|$)/g, '$1$2')
			.replace(/\s+/g, ' ')
			.trim())
		.filter(Boolean);
	if (!paragraphs.length) {
		return undefined;
	}
	if (fromEnd) {
		return paragraphs[paragraphs.length - 1].slice(0, SUMMARY_PROSE_CHARS);
	}
	let prose = '';
	for (const paragraph of paragraphs) {
		prose = prose ? `${prose} \u00b7 ${paragraph}` : paragraph;
		if (prose.length >= SUMMARY_PROSE_CHARS) {
			break;
		}
	}
	return prose.slice(0, SUMMARY_PROSE_CHARS);
}

/** The reply's last stretch of prose: what the agent said after its last tool call. */
function lastProseSegment(message: IAgentAssistantMessage): string | undefined {
	for (let i = message.segments.length - 1; i >= 0; i--) {
		const segment = message.segments[i];
		if (segment.kind === 'text' && segment.text.trim()) {
			return segment.text;
		}
	}
	return undefined;
}

/**
 * The line a chat shows in lists, in the agent's own words where it has any. While the run is live:
 * what it last said it is doing, else its live status, else the files it touched. Once it ends: how
 * its final message starts (the outcome), else the files it touched.
 */
export function assistantSummary(message: IAgentAssistantMessage, plainText: string): string | undefined {
	// A failed run is listed by why it failed; the sidebar tells a usage limit apart from it.
	if (message.outcome === 'failed' && message.failure?.message) {
		return message.failure.message;
	}
	const streaming = !!message.activity?.streaming;
	const said = lastProseSegment(message);
	const prose = said ? summaryProse(said, streaming) : undefined;
	if (prose) {
		return prose;
	}
	// "Thinking" is the badge's word: the row keeps the prompt until the agent does or says something.
	if (streaming && message.activity?.status && !/^thinking\b/i.test(message.activity.status)) {
		return message.activity.status;
	}
	const items = collectActivityItems(message);
	const edited = uniqueFiles(items.filter(item => /^(edited|created|deleted|wrote)$/i.test(item.label)));
	if (edited.length) {
		return `${localize('voltAgent.history.edited', "Edited")} ${joinFiles(edited)}`;
	}
	const read = uniqueFiles(items.filter(item => item.kind === 'read' && item.path));
	if (read.length) {
		return `${localize('voltAgent.history.read', "Read")} ${joinFiles(read)}`;
	}
	return summaryProse(plainText);
}

function collectActivityItems(message: IAgentAssistantMessage): IAgentActivityItem[] {
	const seen = new Set<IAgentActivityItem>();
	const items: IAgentActivityItem[] = [];
	for (const item of message.activity?.items ?? []) {
		if (!seen.has(item)) {
			seen.add(item);
			items.push(item);
		}
	}
	for (const segment of message.segments) {
		if (segment.kind === 'activity' && !seen.has(segment.item)) {
			seen.add(segment.item);
			items.push(segment.item);
		}
	}
	return items;
}

function uniqueFiles(items: readonly IAgentActivityItem[]): string[] {
	const names: string[] = [];
	for (const item of items) {
		const name = item.path ? basename(item.path) : item.detail;
		if (name && !names.includes(name)) {
			names.push(name);
		}
	}
	return names;
}

function joinFiles(names: readonly string[]): string {
	return names.length <= 3 ? names.join(', ') : `${names.slice(0, 3).join(', ')} +${names.length - 3}`;
}

function parseDataUrl(dataUrl: string): { bytes: Uint8Array; mime: string } | undefined {
	const match = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(dataUrl);
	if (!match) {
		return undefined;
	}
	const mime = match[1] || 'application/octet-stream';
	try {
		if (match[2]) {
			return { bytes: decodeBase64(match[3]).buffer, mime };
		}
		return { bytes: VSBuffer.fromString(decodeURIComponent(match[3])).buffer, mime };
	} catch {
		return undefined;
	}
}

/**
 * An activity item's image as something an `<img>` can show: a data URL as is, a stored
 * reference read from disk now. Undefined when the attachment is gone.
 */
export async function resolveActivityImage(image: string | undefined, history: IAgentHistoryService): Promise<string | undefined> {
	if (!image?.startsWith(ATTACHMENT_REF_PREFIX)) {
		return image;
	}
	const attachment = await history.getAttachment(image);
	return attachment ? toDataUrl(attachment.bytes, attachment.mime) : undefined;
}

/** An activity item's image as bytes (for the image viewer): a data URL decoded, a stored reference read from disk. */
export async function readActivityImage(image: string | undefined, history: IAgentHistoryService): Promise<{ bytes: Uint8Array; mime: string } | undefined> {
	if (!image) {
		return undefined;
	}
	if (!image.startsWith(ATTACHMENT_REF_PREFIX)) {
		return parseDataUrl(image);
	}
	const attachment = await history.getAttachment(image);
	return attachment ? { bytes: attachment.bytes, mime: attachment.mime } : undefined;
}

function toDataUrl(bytes: Uint8Array, mime: string): string {
	return `data:${mime};base64,${encodeBase64(VSBuffer.wrap(bytes))}`;
}
