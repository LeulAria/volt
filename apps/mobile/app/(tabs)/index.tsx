/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { type IconName, selectProjects } from '@volt/client-core';
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { RefreshControl, StyleSheet, View } from 'react-native';
import Animated from 'react-native-reanimated';
import { ChatRow } from '../../src/home/ChatRow';
import { ConnectionPill, OfflineBanner } from '../../src/home/Connection';
import { inboxCount } from '../../src/home/inbox';
import { RunGroupRow, useRunGroups } from '../../src/home/RunGroups';
import { openChat, useChatMenu } from '../../src/home/useChatMenu';
import { useChatItems, useClient, useCollections } from '../../src/state/client';
import { useTheme } from '../../src/theme/theme';
import { leadingPaneWidth, RAIL_WIDTH, useAdaptive } from '../../src/ui/adaptive';
import { Button, EmptyState, haptic, Icon, IconButton, Ripple, Spin, T } from '../../src/ui/core';
import { LargeHeader, LargeTitle, useLargeTitleScroll } from '../../src/ui/header';
import { GROUP, SectionTitle } from '../../src/ui/list';
import { CardGroup, CardRow, RowList } from '../../src/ui/rows';

const RECENT = 6;
/** Recent gets its own column on a wide window, so it shows more. */
const RECENT_WIDE = 14;
const COMPARISONS = 3;

/**
 * Home: four one-line cards for what wants a look (needs you, working, unread, pinned), then one
 * grouped list (all chats, projects, settled, archived) whose rows open their own screens, then
 * the chats you touched last.
 */
export default function Home() {
	const { p } = useTheme();
	const client = useClient();
	const items = useChatItems();
	const cols = useCollections(['projects', 'history']);
	const projects = useMemo(() => selectProjects(cols), [cols]);
	const groups = useRunGroups().filter(group => !group.archived);
	const menu = useChatMenu();
	const [refreshing, setRefreshing] = useState(false);
	const { scroll, onScroll } = useLargeTitleScroll();
	const layout = useAdaptive();
	const wide = layout.expanded;

	const active = items.filter(item => !item.archived);
	const count = (test: (item: typeof items[number]) => boolean) => active.filter(test).length;
	const recent = active.filter(item => !item.snoozed).slice(0, wide ? RECENT_WIDE : RECENT);
	const chats = (filter: string) => router.push({ pathname: '/chats', params: { filter } });
	const needs = inboxCount(items, 'needs');
	const working = count(item => item.status === 'working' || item.status === 'queued');

	const overview = (
		<>
			{/* The four "my work" cards as one segmented group, two by two: big corners outside, small between. */}
			<View style={styles.grid}>
				<View style={styles.gridRow}>
					<WorkCard icon="shieldAlert" color={p.warning} label="Needs you" count={needs} alert corner="tl" onPress={() => chats('needs')} />
					<WorkCard icon="circleDashed" color={p.info} label="Working" count={working} spin={working > 0} corner="tr" onPress={() => chats('working')} />
				</View>
				<View style={styles.gridRow}>
					<WorkCard icon="checkCircle" color={p.success} label="Unread" count={count(item => item.unread)} corner="bl" onPress={() => chats('unread')} />
					<WorkCard icon="pin" color={p.violet} label="Pinned" count={count(item => item.pinned)} corner="br" onPress={() => chats('pinned')} />
				</View>
			</View>

			<SectionTitle title="My work" />
			<CardGroup style={{ marginTop: 0 }}>
				<CardRow icon="message" label="All chats" count={active.length} onPress={() => chats('all')} />
				<CardRow icon="folder" label="Projects" count={projects.length} onPress={() => router.push('/project')} />
				<CardRow icon="inbox" label="Settled" count={count(item => item.settled && !item.snoozed)} onPress={() => chats('settled')} />
				<CardRow icon="archive" label="Archived" count={items.length - active.length} onPress={() => chats('archived')} />
			</CardGroup>

			{groups.length ? (
				<>
					<SectionTitle title="Compare models" action={groups.length > COMPARISONS ? 'See all' : undefined} onAction={() => router.push('/groups')} />
					<RowList>
						{groups.slice(0, COMPARISONS).map(group => <RunGroupRow key={group.id} group={group} projectName={projects.find(pr => pr.id === group.projectId)?.name} />)}
					</RowList>
				</>
			) : null}
		</>
	);
	const recentList = (
		<>
			<SectionTitle title="Recent" action={active.length > recent.length ? 'See all' : undefined} onAction={() => chats('all')} />
			{recent.length ? (
				<RowList>
					{recent.map(item => <ChatRow key={item.id} item={item} onPress={openChat} onLongPress={menu.show} />)}
				</RowList>
			) : (
				<EmptyState icon="message" title="No chats yet" body={`Start one here, or in Volt on ${client.environment.label}.`}
					action={<Button label="New chat" icon="compose" variant="tonal" onPress={() => router.push('/new')} />} />
			)}
		</>
	);

	return (
		<View style={{ flex: 1, backgroundColor: p.canvas }}>
			<LargeHeader
				title="Home"
				scroll={scroll}
				left={<ConnectionPill />}
				right={<>
					<IconButton icon="search" label="Search chats" color={p.fg} onPress={() => router.push({ pathname: '/chats', params: { filter: 'all', search: '1' } })} />
					<IconButton icon="compose" label="New chat" color={p.fg} onPress={() => router.push('/new')} />
				</>}
			/>
			<Animated.ScrollView
				onScroll={onScroll}
				scrollEventThrottle={16}
				contentContainerStyle={{ paddingBottom: 40 }}
				refreshControl={<RefreshControl refreshing={refreshing} tintColor={p.fgTertiary} onRefresh={() => {
					setRefreshing(true);
					haptic.light();
					client.reconnect();
					setTimeout(() => setRefreshing(false), 900);
				}} />}
			>
				<LargeTitle title="Home" scroll={scroll} />
				<OfflineBanner />
				{wide ? (
					// Wide (an open Duo or fold, a tablet): the overview on the left, Recent on the right,
					// the two meeting at the hinge on a fold.
					<View style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
						<View style={{ width: leadingPaneWidth(layout, RAIL_WIDTH) }}>{overview}</View>
						{/* Its title lines up with the cards' top, not with a section below them. */}
						<View style={{ flex: 1, minWidth: 0, marginTop: -20 }}>{recentList}</View>
					</View>
				) : <>{overview}{recentList}</>}
			</Animated.ScrollView>
			{menu.sheets}
		</View>
	);
}

/**
 * One of the four "my work" cards: the glyph in its colour on a tinted round, the count large and
 * the label under it. The four make one segmented group, so each takes its big corner from
 * `corner`; an empty one dims.
 */
function WorkCard({ icon, color, label, count, alert, spin, corner, onPress }: {
	readonly icon: IconName;
	readonly color: string;
	readonly label: string;
	readonly count: number;
	/** Shows the count in the card's colour while it is above zero (Needs you). */
	readonly alert?: boolean;
	readonly spin?: boolean;
	readonly corner: 'tl' | 'tr' | 'bl' | 'br';
	readonly onPress: () => void;
}) {
	const { p, s } = useTheme();
	const glyph = <Icon name={icon} size={20} color={count ? color : p.fgQuaternary} />;
	const big = GROUP.outer;
	const small = GROUP.inner;
	return (
		<Ripple haptics="selection" onPress={onPress} accessibilityRole="button" accessibilityLabel={`${label}, ${count}`}
			style={[styles.card, {
				backgroundColor: s.segment,
				borderTopLeftRadius: corner === 'tl' ? big : small,
				borderTopRightRadius: corner === 'tr' ? big : small,
				borderBottomLeftRadius: corner === 'bl' ? big : small,
				borderBottomRightRadius: corner === 'br' ? big : small,
			}]}>
			<View style={[styles.cardGlyph, { backgroundColor: count ? `${color}26` : p.fillFaint }]}>{spin ? <Spin>{glyph}</Spin> : glyph}</View>
			<View style={{ flex: 1, minWidth: 0 }}>
				<T weight="700" color={alert && count ? color : count ? p.fg : p.fgQuaternary} style={{ fontSize: 22, lineHeight: 27, fontVariant: ['tabular-nums'] }}>{count}</T>
				<T variant="small" weight="500" color={count ? p.fgSecondary : p.fgTertiary} numberOfLines={1} style={{ fontSize: 14 }}>{label}</T>
			</View>
		</Ripple>
	);
}

const styles = StyleSheet.create({
	grid: { paddingHorizontal: GROUP.margin, paddingTop: 8, gap: GROUP.gap },
	gridRow: { flexDirection: 'row', gap: GROUP.gap },
	card: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 76, paddingHorizontal: 16, paddingVertical: 14 },
	cardGlyph: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
});
