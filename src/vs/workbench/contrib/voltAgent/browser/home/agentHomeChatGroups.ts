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
		const { id, name, chats } = entry as { id?: unknown; name?: unknown; chats?: unknown };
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
		groups.push({ id, name: chatGroupName(name, name), chats: members.slice(-AGENT_HOME_CHAT_GROUP_CHAT_LIMIT) });
		if (groups.length >= AGENT_HOME_CHAT_GROUP_LIMIT) {
			break;
		}
	}
	return groups;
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

/** A new, empty group at the end. Nothing changes past {@link AGENT_HOME_CHAT_GROUP_LIMIT} or for an id in use. */
export function addChatGroup(groups: readonly IAgentHomeChatGroup[], id: string, name: string): IAgentHomeChatGroup[] {
	if (groups.length >= AGENT_HOME_CHAT_GROUP_LIMIT || groups.some(group => group.id === id)) {
		return [...groups];
	}
	return [...groups, { id, name: chatGroupName(name, name), chats: [] }];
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

/** Without the group; its chats go back to the groups their status puts them in. */
export function removeChatGroup(groups: readonly IAgentHomeChatGroup[], id: string): IAgentHomeChatGroup[] {
	return groups.filter(group => group.id !== id);
}
