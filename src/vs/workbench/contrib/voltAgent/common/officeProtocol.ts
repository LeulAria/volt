/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// What the artifact tab and the editors' page (extensions/volt-office/src) say to each other. The page
// keeps the original of these types in extensions/volt-office/src/protocol.ts: change both.

export type OfficeKind = 'sheet' | 'slides' | 'doc' | 'pdf';

/** A place in a file, as the view that made it finds it again. */
export type OfficeAnchor =
	| { readonly type: 'cells'; readonly sheet: string; readonly ref: string }
	| { readonly type: 'shape'; readonly slide: number; readonly element?: string }
	| { readonly type: 'text'; readonly quote: string; readonly page?: number }
	| { readonly type: 'region'; readonly page: number; readonly x: number; readonly y: number; readonly w: number; readonly h: number };

export interface OfficeSelection {
	/** What the chip says: `Revenue!B2:C5`, `Slide 3 - Title`, `Page 2`. */
	readonly label: string;
	/** The text or values it holds, shortened. */
	readonly quote?: string;
	readonly anchor: OfficeAnchor;
	/** Where it is in this page, to put the comment box beside. */
	readonly at: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
	/** Picked with Select on: the comment box opens at once. */
	readonly picked: boolean;
	/** One cell or shape, clicked while working in the file: offered quietly, at the side of it that is free. */
	readonly single?: 'left' | 'right';
	/** A picture of a region. */
	readonly image?: Uint8Array;
}

export interface OfficePin {
	readonly number: number;
	readonly anchor: OfficeAnchor;
}

export type HostMessage =
	/**
	 * `again`: the same file, changed by someone else; the user stays where they are in it.
	 * `advanced`: the user wants every tool in the toolbar, not only the everyday ones.
	 */
	| { readonly type: 'open'; readonly kind: OfficeKind; readonly name: string; readonly bytes: Uint8Array; readonly readOnly: boolean; readonly dark: boolean; readonly again?: boolean; readonly advanced?: boolean }
	| { readonly type: 'compare'; readonly kind: OfficeKind; readonly before: Uint8Array; readonly after: Uint8Array; readonly beforeName: string; readonly afterName: string; readonly beforeLabel: string; readonly afterLabel: string; readonly dark: boolean }
	/** `seq` reached the disk (or did not). */
	| { readonly type: 'stored'; readonly seq: number; readonly ok: boolean }
	/** The file in another format it can be edited in (`.xls` as `.xlsx`): answered by `converted`. */
	| { readonly type: 'convert' }
	/** Save now whatever is not saved: answered by `flushed`. */
	| { readonly type: 'flush'; readonly id: number }
	| { readonly type: 'theme'; readonly dark: boolean }
	| { readonly type: 'pick'; readonly on: boolean }
	| { readonly type: 'reveal'; readonly anchor: OfficeAnchor }
	| { readonly type: 'pins'; readonly pins: readonly OfficePin[] }
	| { readonly type: 'undo'; readonly redo: boolean }
	| { readonly type: 'export'; readonly format: 'pdf' | 'csv' }
	| { readonly type: 'tool'; readonly id: number; readonly call: OfficeToolCall; readonly bytes?: Uint8Array };

export interface OfficeToolCall {
	readonly op: 'help' | 'read' | 'edit' | 'create' | 'export';
	readonly format: 'xlsx' | 'pptx' | 'docx' | 'pdf';
	/** `help`: names or words to look up. */
	readonly query?: string;
	/** `read`: one tool by name. */
	readonly tool?: string;
	readonly input?: unknown;
	/** `edit` and `create`: steps, all or none. */
	readonly steps?: readonly { readonly do: string; readonly args?: unknown }[];
	/** `edit`: slides (from 0) or pages (from 1) to answer a picture of, once changed. */
	readonly look?: readonly number[];
	/** `export`: what to write. */
	readonly to?: 'pdf' | 'csv' | 'png';
	/** Names the file as it is now, so the page may answer from the copy it kept. */
	readonly key?: string;
}

export type ViewMessage =
	| { readonly type: 'ready' }
	| { readonly type: 'opened'; readonly ms: number }
	| { readonly type: 'failed'; readonly message: string }
	| { readonly type: 'dirty'; readonly dirty: boolean }
	| { readonly type: 'history'; readonly undo: boolean; readonly redo: boolean }
	/** `asked`: the user pressed Cmd+S, so it is a version of its own. */
	| { readonly type: 'save'; readonly seq: number; readonly bytes: Uint8Array; readonly asked: boolean }
	| { readonly type: 'converted'; readonly bytes: Uint8Array }
	/** `summary`: what changed since the last one, in a line. */
	| { readonly type: 'flushed'; readonly id: number; readonly summary?: string }
	| { readonly type: 'selection'; readonly selection: OfficeSelection | null }
	| { readonly type: 'ask'; readonly selection: OfficeSelection }
	/** Show Advanced Tools was turned on or off. */
	| { readonly type: 'advanced'; readonly on: boolean }
	| { readonly type: 'reveal-pin'; readonly number: number }
	| { readonly type: 'link'; readonly href: string }
	| { readonly type: 'download'; readonly name: string; readonly bytes: Uint8Array }
	| { readonly type: 'tool-result'; readonly id: number; readonly text?: string; readonly error?: string; readonly bytes?: Uint8Array; readonly image?: string; readonly images?: readonly string[]; readonly missing?: boolean };
