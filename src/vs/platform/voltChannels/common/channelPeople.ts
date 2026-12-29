/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../nls.js';
import { ChannelStore, IChannelPersonRecord, VoltChannelRole } from './channelStore.js';
import { clipText } from './channelSupport.js';
import { IVoltChannelPerson, VoltChannelKind } from './voltChannels.js';

/** A code works this long. */
export const CHANNEL_CODE_TTL_MS = 10 * 60_000;
/** Strangers that may wait for the owner at once, over all apps: a public room cannot fill the list. */
export const MAX_PENDING_PEOPLE = 20;

export interface IChannelPairingOptions {
	readonly now: () => number;
	readonly newCode: () => string;
	readonly normalizeCode: (code: string) => string;
	/** Counts the codes shown to one sender. */
	readonly limiter: { blocked(source: string): boolean; fail(source: string): boolean };
}

/** A name for a list or a prompt: one line, without the characters markup is made of. */
export function safePersonName(name: string): string {
	return clipText(name.replace(/[\p{Cc}\p{Cf}<>"`[\]()*_~\\]/gu, ' ').replace(/\s+/g, ' ').trim(), 60) || localize('voltChannels.someone', "Someone");
}

/**
 * Who may use Volt from an app. The reverse of pairing a device: the stranger gets the code, in the
 * app, and the owner approves it in Volt. Nothing written in an app changes anything here.
 */
export class ChannelPeople {

	constructor(private readonly store: ChannelStore, private readonly options: IChannelPairingOptions) { }

	approved(kind: VoltChannelKind, id: string): IChannelPersonRecord | undefined {
		const person = this.store.person(kind, id);
		return person?.state === 'approved' ? person : undefined;
	}

	/** People as Volt lists them: a pending one only while their code works. */
	list(): readonly IChannelPersonRecord[] {
		return this.store.people.filter(person => person.state !== 'pending' || (person.codeExpiresAt ?? 0) > this.options.now());
	}

	/** The code to show a stranger, or undefined to say nothing (blocked, asked too often, too many waiting, or no room). */
	async codeFor(kind: VoltChannelKind, from: IVoltChannelPerson): Promise<string | undefined> {
		const known = this.store.person(kind, from.id);
		const source = `${kind}:${from.id}`;
		if (known && known.state !== 'pending' || this.options.limiter.blocked(source)) {
			return undefined;
		}
		const now = this.options.now();
		await this.store.removePeople(person => person.state === 'pending' && (person.codeExpiresAt ?? 0) <= now);
		const waiting = this.store.person(kind, from.id);
		if (!waiting && this.store.people.filter(person => person.state === 'pending').length >= MAX_PENDING_PEOPLE) {
			return undefined;
		}
		this.options.limiter.fail(source);
		if (waiting?.code) {
			return waiting.code;
		}
		const code = this.options.newCode();
		const kept = await this.store.setPerson({ kind, id: from.id, name: safePersonName(from.name), role: 'member', state: 'pending', code, codeExpiresAt: now + CHANNEL_CODE_TTL_MS, at: now });
		return kept ? code : undefined;
	}

	/** Approves the person whose code this is, as a member. */
	async approveCode(code: string): Promise<IChannelPersonRecord> {
		const wanted = this.options.normalizeCode(code);
		const person = this.list().find(item => item.state === 'pending' && !!item.code && this.options.normalizeCode(item.code) === wanted);
		if (!person) {
			throw new Error(localize('voltChannels.wrongCode', "That code is wrong or has expired. The person gets a new one with their next message."));
		}
		return this.set(person, 'approved', 'member');
	}

	/** Approves someone in the list, always as a member. Who is approved already keeps their role. */
	async approve(kind: VoltChannelKind, id: string): Promise<IChannelPersonRecord> {
		const person = this.list().find(item => item.kind === kind && item.id === id);
		if (!person) {
			throw new Error(localize('voltChannels.notWaiting', "That person is not waiting any more. They get a new code with their next message."));
		}
		return person.state === 'approved' ? person : this.set(person, 'approved', 'member');
	}

	/** A second decision about someone approved, by the app's stable id: a name or a code is not enough to make an owner. */
	async setRole(kind: VoltChannelKind, id: string, role: VoltChannelRole): Promise<IChannelPersonRecord> {
		const person = this.approved(kind, id);
		if (!person) {
			throw new Error(localize('voltChannels.notApproved', "Approve that person first."));
		}
		return this.set(person, 'approved', role);
	}

	async block(kind: VoltChannelKind, id: string): Promise<IChannelPersonRecord> {
		const person = this.store.person(kind, id);
		if (!person) {
			throw new Error(localize('voltChannels.unknownPerson', "Volt does not know that person."));
		}
		return this.set(person, 'blocked', 'member');
	}

	private async set(person: IChannelPersonRecord, state: 'approved' | 'blocked', role: VoltChannelRole): Promise<IChannelPersonRecord> {
		const projects = person.state === 'approved' && state === 'approved' ? person.projects : undefined;
		const next: IChannelPersonRecord = { kind: person.kind, id: person.id, name: person.name, role, state, ...(projects ? { projects } : {}), at: this.options.now() };
		await this.store.setPerson(next);
		return next;
	}

	/** Lets a member work in more projects than the app's own. Replaces what was allowed before. */
	async setProjects(kind: VoltChannelKind, id: string, projects: readonly string[]): Promise<void> {
		const person = this.approved(kind, id);
		if (!person) {
			throw new Error(localize('voltChannels.notApproved', "Approve that person first."));
		}
		await this.store.setPerson({ ...person, projects: projects.length ? [...new Set(projects)] : undefined });
	}

	/** Keeps the shown name in step; it never decides anything. */
	async renamed(person: IChannelPersonRecord, name: string): Promise<void> {
		const next = safePersonName(name);
		if (next !== person.name) {
			await this.store.setPerson({ ...person, name: next });
		}
	}
}
