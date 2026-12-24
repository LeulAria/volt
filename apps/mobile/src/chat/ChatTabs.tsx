/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { buildChatSections, type IChatListItem, relativeTime, statusColor } from '@volt/client-core';
import { router } from 'expo-router';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useChatItems, useClient } from '../state/client';
import { useTheme } from '../theme/theme';
import { haptic, Icon, LiveTimer, Ripple, StatusIcon, T, Tap } from '../ui/core';
import { Segments, SectionTitle } from '../ui/list';
import { Sheet } from '../ui/sheets';
import { closeRecentChat, useRecentChats } from './recentChats';
import { SearchField } from '../ui/SearchField';

export const CHAT_TABS_HEIGHT = 42;

/**
 * Opens another chat in place of this one (the back gesture still returns to the list). It changes
 * the screen's chat rather than replacing the screen, so on a wide window the chat list beside it
 * stays put, scroll and all.
 */
export function switchToChat(id: string): void {
	haptic.selection();
	router.setParams({ id });
}

/** How many recent chats stay live (their transcripts open) for quick back and forth. */
const KEEP_LIVE = 3;

/**
 * The chats opened on this phone as tabs under the chat header, like the agent tabs on the
 * desktop: status, title, a close button. The last few stay open so switching back is instant.
 */
export const ChatTabs = memo(function ChatTabs({ chatId }: { readonly chatId: string }) {
	const { p, s } = useTheme();
	const client = useClient();
	const recent = useRecentChats();
	const items = useChatItems();
	const byId = useMemo(() => new Map(items.map(item => [item.id, item])), [items]);
	const tabs = useMemo(() => recent.filter(id => id === chatId || byId.has(id)), [recent, byId, chatId]);
	const scroll = useRef<ScrollView>(null);

	useEffect(() => {
		const holds = tabs.slice(0, KEEP_LIVE).filter(id => id !== chatId).map(id => client.retainTranscript(id));
		return () => holds.forEach(release => release());
	}, [client, tabs, chatId]);

	if (tabs.length < 2) {
		return null;
	}
	return (
		<ScrollView ref={scroll} horizontal showsHorizontalScrollIndicator={false} style={{ height: CHAT_TABS_HEIGHT }} contentContainerStyle={{ alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingBottom: 4 }}>
			{tabs.map(id => {
				const item = byId.get(id);
				const active = id === chatId;
				return (
					<Ripple
						key={id}
						haptics="selection"
						onPress={() => !active && switchToChat(id)}
						onLongPress={() => {
							haptic.medium();
							closeRecentChat(id);
						}}
						accessibilityLabel={`${item?.title ?? 'Chat'}${item?.statusLabel ? `, ${item.statusLabel}` : ''}`}
						style={{ flexDirection: 'row', alignItems: 'center', gap: 6, height: 30, maxWidth: 180, paddingLeft: 10, paddingRight: active ? 12 : 3, borderRadius: 15, backgroundColor: active ? s.tonal : 'transparent' }}
					>
						<StatusIcon status={item?.status ?? 'idle'} size={12} />
						<T variant="footnote" weight={active ? '600' : '500'} color={active ? s.onTonal : p.fgTertiary} numberOfLines={1} style={{ flexShrink: 1 }}>{item?.title ?? 'New chat'}</T>
						{!active ? (
							<Tap haptics="light" hitSlop={8} onPress={() => closeRecentChat(id)} accessibilityLabel="Close tab" style={{ width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center' }}>
								<Icon name="close" size={12} color={p.fgQuaternary} />
							</Tap>
						) : null}
					</Ripple>
				);
			})}
		</ScrollView>
	);
});

interface ISwitcherSection {
	readonly key: string;
	readonly title: string;
	readonly items: readonly IChatListItem[];
}

/** Every chat to jump to: search, Pinned, what needs you or is running, then each project's. */
export function ChatSwitcher({ visible, onClose, chatId }: { readonly visible: boolean; readonly onClose: () => void; readonly chatId: string }) {
	const { p, s } = useTheme();
	const items = useChatItems();
	const [query, setQuery] = useState('');
	useEffect(() => {
		if (!visible) {
			setQuery('');
		}
	}, [visible]);

	const sections = useMemo<ISwitcherSection[]>(() => {
		if (query.trim()) {
			return buildChatSections(items, { query });
		}
		const live = items.filter(item => !item.archived);
		const pinned = live.filter(item => item.pinned);
		const now = live.filter(item => !item.pinned && item.status !== 'idle' && item.status !== 'unread' && item.status !== 'stopped');
		const shown = new Set([...pinned, ...now].map(item => item.id));
		const projects = new Map<string, IChatListItem[]>();
		for (const item of live) {
			if (shown.has(item.id) || item.settled || item.snoozed) {
				continue;
			}
			const key = item.projectName ?? 'No project';
			projects.set(key, [...(projects.get(key) ?? []), item]);
		}
		return [
			...(pinned.length ? [{ key: 'pinned', title: 'Pinned', items: pinned }] : []),
			...(now.length ? [{ key: 'now', title: 'Needs you or working', items: now }] : []),
			...[...projects.entries()].map(([title, list]) => ({ key: `project:${title}`, title, items: list.slice(0, 12) })),
		];
	}, [items, query]);

	return (
		<Sheet visible={visible} onClose={onClose} title="Switch chat">
			<SearchField value={query} onChange={setQuery} placeholder="Search chats" inset={4} />
			{!sections.length ? <T variant="small" color={p.fgTertiary} style={{ padding: 14 }}>No chats match.</T> : null}
			{sections.map(section => (
				<View key={section.key}>
					<SectionTitle title={section.title} count={section.items.length} />
					<Segments>
						{section.items.map(item => (
							<Ripple key={item.id} haptics="selection" onPress={() => {
								onClose();
								if (item.id !== chatId) {
									setTimeout(() => switchToChat(item.id), 120);
								}
							}} selected={item.id === chatId} selectedColor={s.tonal} accessibilityRole="button" accessibilityLabel={item.title}
								style={{ flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 60, paddingHorizontal: 18, paddingVertical: 10 }}>
								<View style={{ width: 24, alignItems: 'center' }}><StatusIcon status={item.status} size={18} /></View>
								<View style={{ flex: 1, minWidth: 0, gap: 1 }}>
									<T weight={item.unread ? '700' : '600'} numberOfLines={1} style={{ fontSize: 16, lineHeight: 21 }}>{item.title}</T>
									<T variant="small" color={p.fgTertiary} numberOfLines={1} style={{ fontSize: 14, lineHeight: 19 }}>{[query.trim() || section.key === 'pinned' || section.key === 'now' ? item.projectName : undefined, item.branch].filter(Boolean).join(' · ') || item.preview || ' '}</T>
								</View>
								{item.status === 'working' && item.workingSince
									? <LiveTimer since={item.workingSince} color={p.info} />
									: <T variant="footnote" color={item.status !== 'idle' && item.status !== 'unread' ? statusColor(item.status, p) : p.fgTertiary}>{item.status !== 'idle' && item.status !== 'unread' ? item.statusLabel : relativeTime(item.updatedAt)}</T>}
							</Ripple>
						))}
					</Segments>
				</View>
			))}
		</Sheet>
	);
}
