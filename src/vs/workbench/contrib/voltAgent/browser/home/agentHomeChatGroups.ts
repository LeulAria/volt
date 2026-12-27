/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * A group the user made in the agent list ("matt work"): a named folder that holds the chats dragged
 * into it. A chat is in one group at most; it leaves its status group while it is in one.
 */
export interface IAgentHomeChatGroup {
	readonly id: string;
	readonly name: string;
	/** Chat ids, in the order they were added. */
	readonly chats: readonly string[];
	/** The folder it sits in, as a folder in a folder; absent at the top level. */
	readonly parentId?: string;
}

/** The groups inside `parentId` (the top level when undefined), in the stored order. A parent that is gone counts as the top level. */
export function childChatGroups(groups: readonly IAgentHomeChatGroup[], parentId: string | undefined): IAgentHomeChatGroup[] {
	const ids = new Set(groups.map(group => group.id));
	return groups.filter(group => (group.parentId !== undefined && ids.has(group.parentId) ? group.parentId : undefined) === parentId);
}

/** `id` and every folder inside it, at any depth. */
export function chatGroupSubtree(groups: readonly IAgentHomeChatGroup[], id: string): Set<string> {
	const ids = new Set<string>([id]);
	for (let grew = true; grew;) {
		grew = false;
		for (const group of groups) {
			if (group.parentId !== undefined && ids.has(group.parentId) && !ids.has(group.id)) {
				ids.add(group.id);
				grew = true;
			}
		}
	}
	return ids;
}

/** The folders from the top level down to `id`, `id` last. */
export function chatGroupPath(groups: readonly IAgentHomeChatGroup[], id: string): IAgentHomeChatGroup[] {
	const path: IAgentHomeChatGroup[] = [];
	const seen = new Set<string>();
	for (let group = groups.find(candidate => candidate.id === id); group && !seen.has(group.id); group = group.parentId !== undefined ? groups.find(candidate => candidate.id === group!.parentId) : undefined) {
		seen.add(group.id);
		path.unshift(group);
	}
	return path;
}

export const AGENT_HOME_CHAT_GROUPS_STORAGE_KEY = 'volt.agent.home.chatGroups';

/** Most groups kept, and most chats one group remembers (the oldest go first). */
export const AGENT_HOME_CHAT_GROUP_LIMIT = 100;
export const AGENT_HOME_CHAT_GROUP_CHAT_LIMIT = 500;
export const AGENT_HOME_CHAT_GROUP_NAME_LIMIT = 80;

const BUCKET_PREFIX = 'chatGroup:';

/** The id of a group's header in the list (a `bucket` element). */
export function chatGroupBucketId(groupId: string): string {
	return `${BUCKET_PREFIX}${groupId}`;
}

/** The group a list header stands for; undefined for Pinned, Done and the other built-in groups. */
export function chatGroupIdOfBucket(bucketId: string): string | undefined {
	return bucketId.startsWith(BUCKET_PREFIX) ? bucketId.slice(BUCKET_PREFIX.length) : undefined;
}

/** A group's name as stored: one line, trimmed, never empty. */
export function chatGroupName(raw: string, fallback: string): string {
	const tidy = raw.replace(/\s+/g, ' ').trim().slice(0, AGENT_HOME_CHAT_GROUP_NAME_LIMIT);
	return tidy || fallback;
}

/** The groups as stored; damaged entries are dropped, and a chat listed twice keeps its first group. */
export function reviveChatGroups(raw: unknown): IAgentHomeChatGroup[] {
	if (!Array.isArray(raw)) {
		return [];
	}
	const groups: IAgentHomeChatGroup[] = [];
	const ids = new Set<string>();
	const taken = new Set<string>();
	for (const entry of raw) {
		if (!entry || typeof entry !== 'object') {
			continue;
		}
		const { id, name, chats, parentId } = entry as { id?: unknown; name?: unknown; chats?: unknown; parentId?: unknown };
		if (typeof id !== 'string' || !id || ids.has(id) || typeof name !== 'string' || !name.trim()) {
			continue;
		}
		ids.add(id);
		const members: string[] = [];
		for (const chat of Array.isArray(chats) ? chats : []) {
			if (typeof chat === 'string' && chat && !taken.has(chat)) {
				taken.add(chat);
				members.push(chat);
			}
		}
		groups.push({ id, name: chatGroupName(name, name), chats: members.slice(-AGENT_HOME_CHAT_GROUP_CHAT_LIMIT), ...(typeof parentId === 'string' && parentId && parentId !== id ? { parentId } : {}) });
		if (groups.length >= AGENT_HOME_CHAT_GROUP_LIMIT) {
			break;
		}
	}
	// A parent that is gone, then a loop of folders inside each other: those go back to the top level.
	const atTop = (group: IAgentHomeChatGroup): IAgentHomeChatGroup => {
		const { parentId: _dropped, ...rest } = group;
		return rest;
	};
	const known = groups.map(group => group.parentId !== undefined && !ids.has(group.parentId) ? atTop(group) : group);
	return known.map(group => group.parentId !== undefined && chatGroupPath(known, group.id)[0]?.parentId !== undefined ? atTop(group) : group);
}

export function chatGroupOf(groups: readonly IAgentHomeChatGroup[], chatId: string): IAgentHomeChatGroup | undefined {
	return groups.find(group => group.chats.includes(chatId));
}

/** `chatId` out of every group and, with a `groupId`, into that one. An unknown group only takes it out. */
export function moveChatToGroup(groups: readonly IAgentHomeChatGroup[], chatId: string, groupId: string | undefined): IAgentHomeChatGroup[] {
	return groups.map(group => {
		const rest = group.chats.filter(id => id !== chatId);
		if (group.id === groupId) {
			return { ...group, chats: [...rest, chatId].slice(-AGENT_HOME_CHAT_GROUP_CHAT_LIMIT) };
		}
		return rest.length === group.chats.length ? group : { ...group, chats: rest };
	});
}

/**
 * A new, empty group at the end, inside the folder `parentId` when one is given (and exists). Nothing
 * changes past {@link AGENT_HOME_CHAT_GROUP_LIMIT} or for an id in use.
 */
export function addChatGroup(groups: readonly IAgentHomeChatGroup[], id: string, name: string, parentId?: string): IAgentHomeChatGroup[] {
	if (groups.length >= AGENT_HOME_CHAT_GROUP_LIMIT || groups.some(group => group.id === id)) {
		return [...groups];
	}
	const parent = parentId !== undefined && groups.some(group => group.id === parentId) ? { parentId } : {};
	return [...groups, { id, name: chatGroupName(name, name), chats: [], ...parent }];
}

/** `id` moved next to `targetId`: after it, or before. Unknown ids, or the same one twice, change nothing. */
export function moveChatGroup(groups: readonly IAgentHomeChatGroup[], id: string, targetId: string, after: boolean): IAgentHomeChatGroup[] {
	const moved = groups.find(group => group.id === id);
	if (!moved || id === targetId || !groups.some(group => group.id === targetId)) {
		return [...groups];
	}
	const rest = groups.filter(group => group !== moved);
	const at = rest.findIndex(group => group.id === targetId) + (after ? 1 : 0);
	return [...rest.slice(0, at), moved, ...rest.slice(at)];
}

export function renameChatGroup(groups: readonly IAgentHomeChatGroup[], id: string, name: string): IAgentHomeChatGroup[] {
	return groups.map(group => group.id === id ? { ...group, name: chatGroupName(name, group.name) } : group);
}

/**
 * Without the group; its chats go back to the groups their status puts them in, and the folders
 * inside it move up into its own parent.
 */
export function removeChatGroup(groups: readonly IAgentHomeChatGroup[], id: string): IAgentHomeChatGroup[] {
	const removed = groups.find(group => group.id === id);
	return groups.filter(group => group.id !== id).map(group => {
		if (group.parentId !== id) {
			return group;
		}
		const { parentId: _old, ...rest } = group;
		return removed?.parentId !== undefined ? { ...rest, parentId: removed.parentId } : rest;
	});
}
