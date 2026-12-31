/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../nls.js';
import type { IVoltChannelDescriptor, IVoltChannelField } from '../../../../../platform/voltChannels/common/voltChannels.js';
import type { IVoltChannelCatalogEntry, IVoltChannelConnection, IVoltChannelMember, IVoltChannelsState } from '../../../../../platform/voltChannels/common/voltChannelsService.js';

/** The words and decisions of the chat app surfaces (Library rows, the connect dialog, People), without any UI. */

/** `(kind?: VoltChannelKind)`: connects a chat app, or opens the one connected. */
export const CONNECT_CHANNEL_COMMAND_ID = 'volt.channels.connect';
/** `(kind?: VoltChannelKind)`: who may use Volt from the app, or from any app. */
export const CHANNEL_PEOPLE_COMMAND_ID = 'volt.channels.people';
/** `(kind?: VoltChannelKind)` */
export const SET_CHANNEL_PROJECT_COMMAND_ID = 'volt.channels.setDefaultProject';
/** `(kind?: VoltChannelKind)` */
export const DISCONNECT_CHANNEL_COMMAND_ID = 'volt.channels.disconnect';

const DOCS_SITE = 'https://getvolt.dev';

export function channelDocsUrl(descriptor: Pick<IVoltChannelDescriptor, 'docs'>): string {
	return new URL(descriptor.docs, DOCS_SITE).toString();
}

//#region The list of apps

export type ChannelGroup = 'connected' | 'beta' | 'preview' | 'unavailable';

export const CHANNEL_GROUPS: readonly ChannelGroup[] = ['connected', 'beta', 'preview', 'unavailable'];

export function channelGroup(entry: Pick<IVoltChannelCatalogEntry, 'kind' | 'stage' | 'unavailable'>, connections: readonly Pick<IVoltChannelConnection, 'kind'>[]): ChannelGroup {
	return entry.unavailable ? 'unavailable' : connections.some(({ kind }) => kind === entry.kind) ? 'connected' : entry.stage;
}

export function channelGroupLabel(group: ChannelGroup): string {
	switch (group) {
		case 'connected': return localize('voltChannels.group.connected', "Connected");
		case 'beta': return localize('voltChannels.group.beta', "Beta");
		case 'preview': return localize('voltChannels.group.preview', "Preview: not tried with a real account yet");
		case 'unavailable': return localize('voltChannels.group.unavailable', "Not available");
	}
}

/** The muted words after an app's name: how far it was checked, and what it needs. */
export function channelBadges(entry: Pick<IVoltChannelCatalogEntry, 'stage' | 'transport' | 'unavailable'>): string {
	if (entry.unavailable) {
		return localize('voltChannels.unavailable', "Not available");
	}
	return [
		entry.stage === 'beta' ? localize('voltChannels.beta', "Beta") : localize('voltChannels.preview', "Preview"),
		entry.transport === 'webhook' ? localize('voltChannels.needsRelay', "Needs a relay") : localize('voltChannels.outbound', "Works behind any router"),
	].join(' · ');
}

export type ChannelPillKind = 'beta' | 'preview' | 'outbound' | 'webhook' | 'unavailable';

export interface IChannelPill {
	readonly kind: ChannelPillKind;
	readonly label: string;
}

/** The same words as {@link channelBadges}, one pill each. */
export function channelPills(entry: Pick<IVoltChannelCatalogEntry, 'stage' | 'transport' | 'unavailable'>): readonly IChannelPill[] {
	if (entry.unavailable) {
		return [{ kind: 'unavailable', label: localize('voltChannels.unavailable', "Not available") }];
	}
	return [
		entry.stage === 'beta' ? { kind: 'beta', label: localize('voltChannels.beta', "Beta") } : { kind: 'preview', label: localize('voltChannels.preview', "Preview") },
		entry.transport === 'webhook' ? { kind: 'webhook', label: localize('voltChannels.needsRelay', "Needs a relay") } : { kind: 'outbound', label: localize('voltChannels.outbound', "Works behind any router") },
	];
}

/** Whether an app matches what was typed in the list's search: its name, words or badges. */
export function channelMatches(entry: Pick<IVoltChannelCatalogEntry, 'kind' | 'label' | 'description' | 'stage' | 'transport' | 'unavailable'>, query: string): boolean {
	const words = query.trim().toLowerCase().split(/\s+/).filter(word => !!word);
	const text = `${entry.label} ${entry.kind} ${entry.description} ${channelBadges(entry)}`.toLowerCase();
	return words.every(word => text.includes(word));
}

//#endregion

//#region A connection

export type ChannelTone = 'ok' | 'busy' | 'needsYou';

export interface IChannelStatus {
	readonly tone: ChannelTone;
	/** The state in a few words. */
	readonly label: string;
	/** What is wrong, in the app's or the relay's own words. */
	readonly problem?: string;
}

/** Connected, reconnecting, or needs the user. An app without its public address is not reachable, whatever its own state. */
export function channelStatus(connection: Pick<IVoltChannelConnection, 'state' | 'problem' | 'webhook'>): IChannelStatus {
	const { state } = connection;
	switch (state.kind) {
		case 'connecting': return { tone: 'busy', label: localize('voltChannels.connecting', "Connecting") };
		case 'retrying': return { tone: 'busy', label: localize('voltChannels.retrying', "Reconnecting"), problem: state.message };
		case 'error': return { tone: 'needsYou', label: localize('voltChannels.needsYou', "Needs you"), problem: state.message };
		case 'off': return { tone: 'needsYou', label: localize('voltChannels.off', "Off"), problem: connection.problem };
		case 'connected': return connection.webhook?.problem
			? { tone: 'needsYou', label: localize('voltChannels.needsYou', "Needs you"), problem: connection.webhook.problem }
			: { tone: 'ok', label: localize('voltChannels.connectedAs', "Connected as {0}", state.account), problem: connection.problem };
	}
}

export function pendingPeople(state: Pick<IVoltChannelsState, 'people'>, kind?: string): readonly IVoltChannelMember[] {
	return state.people.filter(person => person.state === 'pending' && (!kind || person.kind === kind));
}

/** The muted text on an app's row in the Library. People waiting come first when the app itself works. */
export function channelRowNote(connection: Pick<IVoltChannelConnection, 'kind' | 'state' | 'problem' | 'webhook'>, state: Pick<IVoltChannelsState, 'people'>): string {
	const status = channelStatus(connection);
	const waiting = pendingPeople(state, connection.kind).length;
	if (status.tone !== 'needsYou' && waiting) {
		return waiting === 1 ? localize('voltChannels.oneWaiting', "1 person waits for you") : localize('voltChannels.waiting', "{0} people wait for you", waiting);
	}
	return status.problem ? `${status.label}: ${status.problem}` : status.label;
}

//#endregion

//#region The form

/** The field a form starts with, or its message when it cannot be sent. A secret saved before may stay empty. */
export function missingChannelField(fields: readonly IVoltChannelField[], values: Readonly<Record<string, string>>, saved: boolean): IVoltChannelField | undefined {
	return fields.find(field => !field.optional && !values[field.id]?.trim() && !field.default && !(field.secret && saved));
}

/** Whether saving makes Volt forget the app's people and threads: another server or account means other people. */
export function forgetsPeople(fields: readonly IVoltChannelField[], values: Readonly<Record<string, string>>, connection: Pick<IVoltChannelConnection, 'values'> | undefined): boolean {
	return !!connection && fields.some(field => !field.secret && (values[field.id]?.trim() || field.default || '') !== (connection.values[field.id] ?? ''));
}

//#endregion

/** What to do right after the app connected, while Volt knows nobody in it. */
export function channelNextStep(entry: Pick<IVoltChannelCatalogEntry, 'kind' | 'label' | 'pairsInRooms'>): string {
	switch (entry.kind) {
		// Its messages are anonymous, so the host takes none of them.
		case 'ntfy': return localize('voltChannels.nextAnonymous', "ntfy does not say who wrote a message, so Volt starts and changes nothing from this topic.");
	}
	if (entry.pairsInRooms) {
		return localize('voltChannels.nextInRoom', "Now name the bot in the chat of {0}. It answers there with a code. Compare it under People, then approve yourself.", entry.label);
	}
	return localize('voltChannels.next', "Now write to Volt in a direct message in {0}. It answers with a code. Compare it under People, then approve yourself.", entry.label);
}

//#region People

/** The code as the person sees it in the app. */
export function channelCodeText(code: string): string {
	return code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
}

export type PersonAction = 'approve' | 'block' | 'makeOwner' | 'makeMember' | 'projects';

/** What can be done with someone. Approving never makes an owner, and an owner may use every project already. */
export function personActions(person: Pick<IVoltChannelMember, 'state' | 'role'>): readonly PersonAction[] {
	switch (person.state) {
		case 'pending': return ['approve', 'block'];
		case 'approved': return person.role === 'owner' ? ['makeMember', 'block'] : ['projects', 'makeOwner', 'block'];
		// Someone blocked by mistake: the list has no way back but approving them.
		case 'blocked': return ['approve'];
	}
}

const PERSON_ORDER: readonly IVoltChannelMember['state'][] = ['pending', 'approved', 'blocked'];

/** Who waits first, then by name. */
export function sortPeople(people: readonly IVoltChannelMember[]): IVoltChannelMember[] {
	return [...people].sort((a, b) => PERSON_ORDER.indexOf(a.state) - PERSON_ORDER.indexOf(b.state) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/** The line under someone's name. `projectName` is undefined for a project that is not open any more. */
export function personDetail(person: IVoltChannelMember, projectName: (id: string) => string | undefined, time: (at: number) => string): string {
	switch (person.state) {
		case 'pending': return person.code
			? localize('voltChannels.person.code', "Code {0}, works until {1}", channelCodeText(person.code), time(person.codeExpiresAt ?? 0))
			: localize('voltChannels.person.pending', "Waiting");
		case 'blocked': return localize('voltChannels.person.blocked', "Blocked");
		case 'approved': {
			if (person.role === 'owner') {
				return localize('voltChannels.person.owner', "Owner: steers every task and answers approvals");
			}
			const projects = (person.projects ?? []).map(projectName).filter(name => !!name);
			return projects.length
				? localize('voltChannels.person.memberProjects', "Member, also in {0}", projects.join(', '))
				: localize('voltChannels.person.member', "Member, in the default project");
		}
	}
}

//#endregion
