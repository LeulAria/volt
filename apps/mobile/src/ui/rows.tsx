/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IconName } from '@volt/client-core';
import { type ReactNode, useEffect, useRef } from 'react';
import { ScrollView, type StyleProp, StyleSheet, View, type ViewStyle } from 'react-native';
import { useTheme } from '../theme/theme';
import { Icon, Ripple, T } from './core';
import { GROUP, Segments, SectionTitle as GroupTitle } from './list';

/**
 * Home's and the project page's rows on top of the grouped lists (src/ui/list.tsx): titles over
 * groups, rows in segments, Material's filter chips.
 */

export function SectionTitle({ title, action, onAction, first }: { readonly title: string; readonly action?: string; readonly onAction?: () => void; readonly first?: boolean }) {
	return <GroupTitle title={title} action={action} onAction={onAction} first={first} />;
}

/** A rounded square with a white glyph on a colour (GitHub's My Work tiles). */
export function Tile({ icon, color, size = 30, glyph }: { readonly icon?: IconName; readonly color: string; readonly size?: number; readonly glyph?: string }) {
	return (
		<View style={{ width: size, height: size, borderRadius: Math.round(size * 0.3), backgroundColor: color, alignItems: 'center', justifyContent: 'center' }}>
			{icon ? <Icon name={icon} size={Math.round(size * 0.55)} color="#fff" strokeWidth={2} /> : null}
			{glyph ? <T variant={size >= 40 ? 'title3' : 'small'} weight="700" color="#fff">{glyph}</T> : null}
		</View>
	);
}

/** Rows as one group of segments. `inset` is kept so callers compile (the gap separates now). */
export function RowList({ children, style }: { readonly children: ReactNode; readonly inset?: number; readonly style?: StyleProp<ViewStyle> }) {
	return <Segments style={style}>{children}</Segments>;
}

export function NavRow({ icon, color, tile, label, detail, count, countTone, right, chevron = true, onPress, onLongPress }: {
	readonly icon?: IconName;
	readonly color?: string;
	/** Replaces the icon tile (an avatar, a status icon). */
	readonly tile?: ReactNode;
	readonly label: string;
	readonly detail?: string;
	readonly count?: number;
	/** A count that wants attention (warning colour). */
	readonly countTone?: 'attention' | 'live';
	readonly right?: ReactNode;
	readonly chevron?: boolean;
	readonly onPress?: () => void;
	readonly onLongPress?: () => void;
}) {
	const { p } = useTheme();
	const countBg = countTone === 'attention' ? p.warning : countTone === 'live' ? p.info : undefined;
	return (
		<Ripple haptics="selection" onPress={onPress} onLongPress={onLongPress} disabled={!onPress && !onLongPress} style={styles.row}>
			{tile ?? (icon ? <Tile icon={icon} color={color ?? p.fgTertiary} /> : null)}
			<View style={{ flex: 1, minWidth: 0 }}>
				<T weight="600" numberOfLines={1} style={styles.label}>{label}</T>
				{detail ? <T variant="small" color={p.fgTertiary} numberOfLines={1} style={styles.detail}>{detail}</T> : null}
			</View>
			{count !== undefined && count > 0 ? (
				countBg
					? <View style={{ minWidth: 22, height: 22, paddingHorizontal: 7, borderRadius: 11, backgroundColor: countBg, alignItems: 'center', justifyContent: 'center' }}><T variant="footnote" weight="700" color="#111">{count}</T></View>
					: <T variant="callout" color={p.fgTertiary} style={{ fontVariant: ['tabular-nums'] }}>{count}</T>
			) : null}
			{right}
			{chevron ? <Icon name="chevronRight" size={18} color={p.fgTertiary} /> : null}
		</Ripple>
	);
}

/**
 * One of Material's filter chips: a pill, outlined at rest; picked, it fills with the accent's tint
 * and leads with a check.
 */
export function Chip({ label, selected, onPress, count, attention, icon, onLayout }: {
	readonly label: string;
	readonly selected?: boolean;
	readonly onPress?: () => void;
	readonly count?: number;
	readonly attention?: boolean;
	readonly icon?: IconName;
	readonly onLayout?: (x: number) => void;
}) {
	const { p, s } = useTheme();
	const fg = selected ? s.onTonal : p.fgSecondary;
	return (
		<Ripple haptics="selection" onPress={onPress} accessibilityRole="button" accessibilityState={{ selected: !!selected }} accessibilityLabel={label}
			onLayout={onLayout ? e => onLayout(e.nativeEvent.layout.x) : undefined}
			style={[styles.chip, selected ? { backgroundColor: s.tonal, borderColor: s.tonal, paddingLeft: 10 } : { borderColor: p.stroke }]}>
			{selected ? <Icon name="check" size={16} color={fg} strokeWidth={2} /> : icon ? <Icon name={icon} size={16} color={fg} /> : null}
			<T variant="small" weight={selected ? '600' : '500'} color={selected ? s.onTonal : p.fg} style={{ fontSize: 14 }}>{label}</T>
			{count ? (
				<View style={[styles.chipCount, { backgroundColor: attention ? p.warning : selected ? 'rgba(127,127,127,0.18)' : p.fill }]}>
					<T variant="caption" weight="700" color={attention ? '#111' : selected ? s.onTonal : p.fgSecondary}>{count}</T>
				</View>
			) : null}
		</Ripple>
	);
}

/** A horizontal row of filter chips (the Inbox's and Chats' filters). */
export function Chips<V extends string>({ value, options, onChange }: { readonly value: V; readonly options: readonly { readonly id: V; readonly label: string; readonly count?: number; readonly attention?: boolean }[]; readonly onChange: (value: V) => void }) {
	// The picked chip stays in view (a filter opened from Home may sit past the screen's edge).
	const scroller = useRef<ScrollView>(null);
	const offsets = useRef<Record<string, number>>({});
	const reveal = (x: number | undefined, animated: boolean) => x !== undefined && scroller.current?.scrollTo({ x: Math.max(0, x - 16), animated });
	useEffect(() => {
		reveal(offsets.current[value], true);
	}, [value]);
	return (
		<ScrollView ref={scroller} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
			{options.map(option => {
				const on = option.id === value;
				return (
					<Chip key={option.id} label={option.label} selected={on} count={option.count} attention={option.attention} onPress={() => onChange(option.id)}
						onLayout={x => {
							const first = offsets.current[option.id] === undefined;
							offsets.current[option.id] = x;
							if (on && first) {
								reveal(x, false);
							}
						}} />
				);
			})}
		</ScrollView>
	);
}

/**
 * A project's avatar: a folder glyph in a rounded square (a git repository gets the branching
 * folder). The name is only its label for screen readers.
 */
export function ProjectAvatar({ name, size = 40, git }: { readonly name: string; readonly size?: number; readonly git?: boolean }) {
	const { p } = useTheme();
	return (
		<View accessibilityLabel={name} style={{ width: size, height: size, borderRadius: Math.round(size * 0.3), backgroundColor: p.fill, alignItems: 'center', justifyContent: 'center' }}>
			<Icon name={git ? 'folderGit' : 'folder'} size={Math.round(size * 0.5)} color={p.fgSecondary} />
		</View>
	);
}

/** Rows as one group of segments (Home's All chats / Projects / Settled list). */
export function CardGroup({ children, style }: { readonly children: ReactNode; readonly inset?: number; readonly style?: StyleProp<ViewStyle> }) {
	return <Segments style={[{ marginTop: 16 }, style]}>{children}</Segments>;
}

/** One row of a {@link CardGroup}: a glyph, the label (and a detail), a count, a chevron. */
export function CardRow({ icon, tile, label, detail, count, countColor, onPress }: {
	readonly icon?: IconName;
	readonly tile?: ReactNode;
	readonly label: string;
	readonly detail?: string;
	readonly count?: number;
	readonly countColor?: string;
	readonly onPress: () => void;
}) {
	const { p } = useTheme();
	return (
		<Ripple onPress={onPress} accessibilityRole="button" accessibilityLabel={count ? `${label}, ${count}` : label}
			unstable_pressDelay={40}
			style={styles.row}>
			{tile ?? (icon ? <View style={{ width: 24, alignItems: 'center' }}><Icon name={icon} size={22} color={p.fgSecondary} /></View> : null)}
			<View style={{ flex: 1, minWidth: 0, gap: 1 }}>
				<T weight={detail ? '600' : '500'} numberOfLines={1} style={styles.label}>{label}</T>
				{detail ? <T variant="small" color={p.fgTertiary} numberOfLines={1} style={styles.detail}>{detail}</T> : null}
			</View>
			{count ? <T color={countColor ?? p.fgTertiary} style={[styles.detail, { fontVariant: ['tabular-nums'] }]}>{count}</T> : null}
			<Icon name="chevronRight" size={18} color={p.fgTertiary} />
		</Ripple>
	);
}

const styles = StyleSheet.create({
	row: { flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 56, paddingHorizontal: GROUP.pad, paddingVertical: 14 },
	label: { fontSize: 16, lineHeight: 21 },
	detail: { fontSize: 14, lineHeight: 19 },
	chips: { gap: 8, paddingHorizontal: 16, paddingVertical: 8 },
	chip: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 34, paddingHorizontal: 14, borderRadius: 17, borderWidth: 1 },
	chipCount: { minWidth: 18, height: 18, paddingHorizontal: 5, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
});
