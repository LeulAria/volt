/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IconName } from '@volt/client-core';
import { Children, cloneElement, createContext, Fragment, isValidElement, memo, type ReactElement, type ReactNode, useContext } from 'react';
import { type StyleProp, StyleSheet, View, type ViewStyle } from 'react-native';
import { useSurface, useTheme } from '../theme/theme';
import { Icon, Ripple, Switch, T } from './core';

/**
 * Grouped lists in Material 3 Expressive's manner (Google Wallet, Maps, Android 16's settings): a
 * group is a stack of separate rounded segments with a 2px gap between them, filled a step lighter
 * than the page. The group's outer corners are large and the corners between segments small; a
 * group of one is fully rounded. No borders, no hairlines: the gap separates. A sentence-case
 * title sits above a group, with an optional action at its right.
 */
export const GROUP = {
	/** The group's outer corners. */
	outer: 24,
	/** The corners between two segments. */
	inner: 6,
	/** The gap between segments. */
	gap: 2,
	/** From the screen's edges. */
	margin: 16,
	/** A row's side padding inside a segment. */
	pad: 18,
} as const;

/** The corners of the segment at `first`/`last` of its group. */
export function segmentRadii(first: boolean, last: boolean): ViewStyle {
	return {
		borderTopLeftRadius: first ? GROUP.outer : GROUP.inner,
		borderTopRightRadius: first ? GROUP.outer : GROUP.inner,
		borderBottomLeftRadius: last ? GROUP.outer : GROUP.inner,
		borderBottomRightRadius: last ? GROUP.outer : GROUP.inner,
	};
}

/** True inside a segment: rows drop their own fill and corners and take the segment's padding. */
const InSegment = createContext(false);

export function useInSegment(): boolean {
	return useContext(InSegment);
}

/** The fill behind a row: its segment's inside a group, the page's (or sheet's) otherwise. */
export function useRowFill(): string {
	const surface = useSurface();
	return useContext(InSegment) ? surface.segment : surface.behind;
}

/** Children as a flat list of elements: fragments opened, `null`/`false` dropped, keys kept unique. */
export function flattenChildren(children: ReactNode, prefix = ''): ReactElement[] {
	const out: ReactElement[] = [];
	Children.toArray(children).forEach(child => {
		if (!isValidElement(child)) {
			return;
		}
		if (child.type === Fragment) {
			out.push(...flattenChildren((child.props as { children?: ReactNode }).children, `${prefix}${String(child.key)}/`));
			return;
		}
		out.push(prefix ? cloneElement(child, { key: `${prefix}${String(child.key)}` }) : child);
	});
	return out;
}

/**
 * One segment: the group's fill, its corners by position, its contents clipped to them (so a
 * row's ripple stays inside). Use it straight in a FlatList's `renderItem` with `first`/`last` from
 * the index; {@link Segments} and {@link Group} place it for you.
 */
export const Segment = memo(function Segment({ first = true, last = true, children, style, fill, margin }: {
	readonly first?: boolean;
	readonly last?: boolean;
	readonly children: ReactNode;
	readonly style?: StyleProp<ViewStyle>;
	/** Overrides the fill (a tinted segment). */
	readonly fill?: string;
	/** Keeps {@link GROUP.margin} from the screen's sides (a list's rows, outside a {@link Segments}). */
	readonly margin?: boolean;
}) {
	const surface = useSurface();
	return (
		<View style={[styles.segment, segmentRadii(first, last), { backgroundColor: fill ?? surface.segment, marginTop: first ? 0 : GROUP.gap }, margin ? { marginHorizontal: surface.level === 'sheet' ? 4 : GROUP.margin } : null, style]}>
			<InSegment.Provider value>{children}</InSegment.Provider>
		</View>
	);
});

/** A stack of segments, one per child (fragments opened, empty children skipped). */
export function Segments({ children, style, margin = true }: { readonly children: ReactNode; readonly style?: StyleProp<ViewStyle>; readonly margin?: boolean }) {
	const surface = useSurface();
	const items = flattenChildren(children);
	if (!items.length) {
		return null;
	}
	return (
		<View style={[margin ? { marginHorizontal: surface.level === 'sheet' ? 4 : GROUP.margin } : null, style]}>
			{items.map((child, i) => <Segment key={child.key ?? i} first={i === 0} last={i === items.length - 1}>{child}</Segment>)}
		</View>
	);
}

/**
 * A titled group: the sentence-case title (with `right`, or an `action` in the accent), the
 * segments, and a footnote under them.
 */
export function Group({ title, footer, right, action, actionIcon, onAction, first, children, style }: {
	readonly title?: string;
	readonly footer?: string;
	readonly right?: ReactNode;
	readonly action?: string;
	readonly actionIcon?: IconName;
	readonly onAction?: () => void;
	/** The first thing on the screen: less space above the title. */
	readonly first?: boolean;
	readonly children?: ReactNode;
	readonly style?: StyleProp<ViewStyle>;
}) {
	const { p } = useTheme();
	return (
		<View style={[{ marginTop: title ? 0 : first ? 8 : 16 }, style]}>
			{title ? <SectionTitle title={title} right={right} action={action} actionIcon={actionIcon} onAction={onAction} first={first} /> : null}
			<Segments>{children}</Segments>
			{footer ? <T variant="small" color={p.fgTertiary} style={styles.footer}>{footer}</T> : null}
		</View>
	);
}

/**
 * The title over a group: sentence case, 16px semibold, with an action at the right in the
 * accent ("See all ›", "+ New list") or any `right` node.
 */
export function SectionTitle({ title, right, action, actionIcon, onAction, first, count }: {
	readonly title: string;
	readonly right?: ReactNode;
	readonly action?: string;
	/** Drawn before the action's label ("+"); without it a chevron follows the label. */
	readonly actionIcon?: IconName;
	readonly onAction?: () => void;
	readonly first?: boolean;
	/** A quiet count after the title. */
	readonly count?: number;
}) {
	const { p } = useTheme();
	const surface = useSurface();
	return (
		<View style={[styles.title, { paddingTop: first ? 10 : 24, paddingHorizontal: surface.level === 'sheet' ? 8 : 20 }]}>
			<T weight="600" numberOfLines={1} style={styles.titleText}>
				{title}{count !== undefined ? <T weight="500" color={p.fgTertiary} style={styles.titleText}>{`  ${count}`}</T> : null}
			</T>
			<View style={{ flex: 1 }} />
			{right}
			{action ? (
				<Ripple haptics="selection" onPress={onAction} hitSlop={8} accessibilityRole="button" accessibilityLabel={action} style={styles.action}>
					{actionIcon ? <Icon name={actionIcon} size={16} color={p.accent} strokeWidth={1.8} /> : null}
					<T variant="small" weight="600" color={p.accent} style={{ fontSize: 14 }}>{action}</T>
					{actionIcon ? null : <Icon name="chevronRight" size={14} color={p.accent} strokeWidth={1.8} />}
				</Ripple>
			) : null}
		</View>
	);
}

/** @deprecated The grouped lists' {@link SectionTitle}; kept so callers compile. */
export function SectionHeader({ title, right }: { readonly title: string; readonly right?: ReactNode }) {
	return <SectionTitle title={title} right={right} />;
}

/**
 * A row that answers a press with an ink ripple from the finger. In a segment it takes the
 * segment's padding and leaves the fill to it; on its own it is a plain edge-to-edge row.
 * `selected` keeps it filled.
 */
export function ListItem({ onPress, onLongPress, disabled, style, children, accessibilityLabel, selected }: {
	readonly onPress?: () => void;
	readonly onLongPress?: () => void;
	readonly disabled?: boolean;
	readonly style?: StyleProp<ViewStyle>;
	readonly children: ReactNode;
	readonly accessibilityLabel?: string;
	readonly selected?: boolean;
}) {
	const { p } = useTheme();
	const inSegment = useInSegment();
	const base = inSegment ? styles.segmentRow : styles.row;
	if (!onPress && !onLongPress) {
		return <View style={[base, selected ? { backgroundColor: p.fill } : null, style]}>{children}</View>;
	}
	return (
		<Ripple onPress={onPress} onLongPress={onLongPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={accessibilityLabel} unstable_pressDelay={40} selected={selected} style={[base, style]}>
			{children}
		</Ripple>
	);
}

/**
 * A grouped list's row: a leading icon (or a 40px `avatar`), a title and a quieter line under it,
 * and at the right a value, a switch, a check, a chevron or an external-link mark.
 */
export function ListRow({ icon, iconColor, avatar, label, detail, value, chevron, external, onPress, onLongPress, right, destructive, checked, switchValue, onSwitch, disabled, detailLines = 2 }: {
	readonly icon?: IconName;
	readonly iconColor?: string;
	/** @deprecated Rows draw bare glyphs; kept so callers compile. */
	readonly iconBg?: string;
	/** In place of the icon: a 40px rounded square (a thumbnail, {@link Avatar}). */
	readonly avatar?: ReactNode;
	readonly label: string;
	readonly detail?: string;
	readonly value?: string;
	readonly chevron?: boolean;
	/** Opens somewhere else (a browser): an arrow out of a box at the right. */
	readonly external?: boolean;
	readonly onPress?: () => void;
	readonly onLongPress?: () => void;
	readonly right?: ReactNode;
	readonly destructive?: boolean;
	readonly checked?: boolean;
	/** A switch at the right; the whole row toggles it. */
	readonly switchValue?: boolean;
	readonly onSwitch?: (value: boolean) => void;
	readonly disabled?: boolean;
	readonly detailLines?: number;
}) {
	const { p } = useTheme();
	const toggles = switchValue !== undefined && !!onSwitch;
	return (
		<ListItem onPress={toggles ? () => onSwitch(!switchValue) : onPress} onLongPress={onLongPress} disabled={disabled} accessibilityLabel={label}>
			{avatar ?? (icon ? (
				<View style={styles.glyph}>
					<Icon name={icon} size={22} color={iconColor ?? (destructive ? p.danger : p.fgSecondary)} />
				</View>
			) : null)}
			<View style={{ flex: 1, minWidth: 0, gap: 1 }}>
				<T color={destructive ? p.danger : p.fg} weight={detail ? '600' : '500'} numberOfLines={1} style={styles.label}>{label}</T>
				{detail ? <T variant="small" color={p.fgTertiary} numberOfLines={detailLines} style={styles.detail}>{detail}</T> : null}
			</View>
			{value ? <T variant="small" color={p.fgTertiary} numberOfLines={1} style={styles.value}>{value}</T> : null}
			{right}
			{toggles ? <Switch value={switchValue} onValueChange={onSwitch} accessibilityLabel={label} disabled={disabled} /> : null}
			{checked ? <Icon name="check" size={20} color={p.accent} strokeWidth={2} /> : null}
			{external ? <Icon name="external" size={18} color={p.fgTertiary} /> : null}
			{chevron ? <Icon name="chevronRight" size={18} color={p.fgTertiary} /> : null}
		</ListItem>
	);
}

/** A 40px rounded square holding a glyph (or anything): the leading thumbnail of a two-line row. */
export function Avatar({ icon, color, fill, size = 40, children }: { readonly icon?: IconName; readonly color?: string; readonly fill?: string; readonly size?: number; readonly children?: ReactNode }) {
	const { p } = useTheme();
	return (
		<View style={{ width: size, height: size, borderRadius: Math.round(size * 0.3), backgroundColor: fill ?? p.fill, alignItems: 'center', justifyContent: 'center' }}>
			{icon ? <Icon name={icon} size={Math.round(size * 0.5)} color={color ?? p.fgSecondary} /> : children}
		</View>
	);
}

const styles = StyleSheet.create({
	segment: { overflow: 'hidden' },
	row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48, paddingHorizontal: 16, paddingVertical: 8 },
	segmentRow: { flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 56, paddingHorizontal: GROUP.pad, paddingVertical: 14 },
	glyph: { width: 24, alignItems: 'center' },
	label: { fontSize: 16, lineHeight: 21 },
	detail: { fontSize: 14, lineHeight: 19 },
	value: { maxWidth: '45%', fontSize: 14 },
	footer: { marginHorizontal: 20, marginTop: 8, lineHeight: 18 },
	title: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingBottom: 10, minHeight: 30 },
	titleText: { fontSize: 16, lineHeight: 21, letterSpacing: -0.1 },
	action: { flexDirection: 'row', alignItems: 'center', gap: 4, height: 30, paddingHorizontal: 10, marginRight: -10, borderRadius: 15 },
});
