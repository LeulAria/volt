/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { type ChatStatus, type IconName, ICONS, type IVoltPalette, statusColor, timer, TYPE } from '@volt/client-core';
import * as Haptics from 'expo-haptics';
import { memo, type ReactNode, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Platform, Pressable, type PressableProps, type StyleProp, StyleSheet, Text, type TextProps, type TextStyle, View, type ViewStyle } from 'react-native';
import Animated, { cancelAnimation, Easing, interpolate, interpolateColor, makeMutable, type SharedValue, useAnimatedStyle, useSharedValue, withRepeat, withSpring, withTiming } from 'react-native-reanimated';
import Svg, { Path } from 'react-native-svg';
import { useNow } from '../state/client';
import { FONT, mix, useTheme } from '../theme/theme';

export const haptic = {
	selection: () => void Haptics.selectionAsync().catch(() => undefined),
	light: () => void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined),
	medium: () => void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => undefined),
	success: () => void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined),
	warning: () => void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => undefined),
	error: () => void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => undefined),
};

/** Every glyph draws its lines this wide on screen, whatever its size (lucide's absolute stroke width). */
export const ICON_LINE = 1;

export const Icon = memo(function Icon({ name, size = 18, color, strokeWidth }: { readonly name: IconName; readonly size?: number; readonly color?: string; readonly strokeWidth?: number }) {
	const { p } = useTheme();
	const def = ICONS[name];
	const fill = 'fill' in def && def.fill;
	const c = color ?? p.fg;
	return (
		<Svg width={size} height={size} viewBox="0 0 24 24" fill={fill ? c : 'none'} stroke={fill ? 'none' : c} strokeWidth={strokeWidth ?? ICON_LINE * 24 / size} strokeLinecap="round" strokeLinejoin="round">
			{def.paths.map((d, i) => <Path key={i} d={d} />)}
		</Svg>
	);
});

export type TextVariant = keyof typeof TYPE;

export interface ITProps extends TextProps {
	readonly variant?: TextVariant;
	readonly color?: string;
	readonly weight?: TextStyle['fontWeight'];
	readonly mono?: boolean;
	readonly align?: TextStyle['textAlign'];
	readonly children?: ReactNode;
}

/** Text in Volt's type scale. */
export function T({ variant = 'body', color, weight, mono, align, style, ...rest }: ITProps) {
	const { p } = useTheme();
	const t = TYPE[variant];
	return (
		<Text
			style={[{ fontSize: mono ? t.size - 1 : t.size, lineHeight: t.line, color: color ?? p.fg, ...(weight ? { fontWeight: weight } : {}), ...(mono ? { fontFamily: FONT.mono } : {}), ...(align ? { textAlign: align } : {}) }, style]}
			maxFontSizeMultiplier={1.6}
			{...rest}
		/>
	);
}

export interface IRippleProps extends Omit<PressableProps, 'style' | 'children'> {
	readonly style?: StyleProp<ViewStyle>;
	readonly children?: ReactNode;
	readonly haptics?: keyof typeof haptic | false;
	readonly centered?: boolean;
	readonly rippleColor?: string;
	/** A resting fill for the chosen item (no flash on press). */
	readonly selected?: boolean;
	readonly selectedColor?: string;
}

/** Android draws the platform's own ripple; iOS and the web draw Material's ink in JS (on the UI thread). */
const NATIVE_RIPPLE = Platform.OS === 'android';

/** Ink that reads on a strong fill (a primary or accent button), where the usual faint wash would vanish. */
function inkOn(background: unknown, p: IVoltPalette): string | undefined {
	if (typeof background !== 'string') {
		return undefined;
	}
	if (background === p.primary || background === p.fg) {
		return p.scheme === 'dark' ? 'rgba(0,0,0,0.16)' : 'rgba(255,255,255,0.26)';
	}
	if (background === p.accent || background === p.approve || background === p.danger || background === p.success) {
		return 'rgba(255,255,255,0.24)';
	}
	return undefined;
}

const RADIUS_KEYS = ['borderRadius', 'borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomLeftRadius', 'borderBottomRightRadius', 'borderTopStartRadius', 'borderTopEndRadius', 'borderBottomStartRadius', 'borderBottomEndRadius'] as const;

function radiiOf(flat: ViewStyle | undefined): ViewStyle {
	const out: Record<string, unknown> = {};
	if (flat) {
		for (const key of RADIUS_KEYS) {
			if (flat[key] !== undefined) {
				out[key] = flat[key];
			}
		}
	}
	return out as ViewStyle;
}

interface IInkGeometry {
	readonly x: number;
	readonly y: number;
	readonly r: number;
}

/**
 * The ink itself, mounted the first time its surface is pressed (a list of a hundred rows costs
 * nothing until one is touched): a clip layer in the surface's shape, and the circle the shared
 * values grow and fade on the UI thread. The clip is its own layer, so the surface keeps its shadow.
 */
const Ink = memo(function Ink({ geo, spread, alpha, color, radii }: {
	readonly geo: SharedValue<IInkGeometry>;
	readonly spread: SharedValue<number>;
	readonly alpha: SharedValue<number>;
	readonly color: string;
	readonly radii: ViewStyle;
}) {
	const wave = useAnimatedStyle(() => {
		const g = geo.value;
		return {
			width: g.r * 2,
			height: g.r * 2,
			borderRadius: g.r,
			left: g.x - g.r,
			top: g.y - g.r,
			opacity: alpha.value,
			transform: [{ scale: 0.08 + 0.92 * spread.value }],
		};
	});
	return (
		<View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.inkClip, radii]}>
			<Animated.View style={[styles.wave, { backgroundColor: color }, wave]} />
		</View>
	);
});

function JsRipple({ style, children, haptics = 'selection', onPress, onPressIn, onPressOut, centered, rippleColor, selectedColor, selected, ...rest }: IRippleProps) {
	const { p } = useTheme();
	const host = useRef<View>(null);
	const [armed, setArmed] = useState(false);
	const geo = useSharedValue<IInkGeometry>({ x: 0, y: 0, r: 0 });
	const spread = useSharedValue(0);
	const alpha = useSharedValue(0);
	const flat = armed ? StyleSheet.flatten(style) : undefined;
	return (
		<Pressable
			ref={host}
			{...rest}
			onPressIn={e => {
				const { pageX, pageY, locationX, locationY } = e.nativeEvent;
				// A touch's location is relative to the view under the finger, so measure from the page.
				host.current?.measure((_x, _y, width, height, left, top) => {
					const px = centered ? width / 2 : (left === undefined ? locationX : pageX - left);
					const py = centered ? height / 2 : (top === undefined ? locationY : pageY - top);
					// Far enough to reach the farthest corner from the touch.
					geo.value = { x: px, y: py, r: Math.hypot(Math.max(px, width - px), Math.max(py, height - py)) };
					spread.value = 0;
					spread.value = withTiming(1, { duration: 450, easing: Easing.out(Easing.cubic) });
					alpha.value = withTiming(1, { duration: 75 });
				});
				if (!armed) {
					setArmed(true);
				}
				onPressIn?.(e);
			}}
			onPressOut={e => {
				alpha.value = withTiming(0, { duration: 380, easing: Easing.out(Easing.quad) });
				onPressOut?.(e);
			}}
			onPress={e => {
				if (haptics) {
					haptic[haptics]();
				}
				onPress?.(e);
			}}
			style={[selected ? { backgroundColor: selectedColor ?? p.fill } : null, rest.disabled ? styles.disabled : null, style]}
		>
			{armed ? <Ink geo={geo} spread={spread} alpha={alpha} color={rippleColor ?? inkOn(flat?.backgroundColor, p) ?? p.fillStrong} radii={radiiOf(flat)} /> : null}
			{children}
		</Pressable>
	);
}

function NativeRipple({ style, children, haptics = 'selection', onPress, centered: _centered, rippleColor, selectedColor, selected, ...rest }: IRippleProps) {
	const { p } = useTheme();
	const color = rippleColor ?? inkOn(StyleSheet.flatten(style)?.backgroundColor, p) ?? (p.scheme === 'dark' ? 'rgba(255,255,255,0.2)' : 'rgba(0,0,0,0.12)');
	return (
		<Pressable
			{...rest}
			android_ripple={{ color, borderless: false, foreground: true }}
			onPress={e => {
				if (haptics) {
					haptic[haptics]();
				}
				onPress?.(e);
			}}
			style={[styles.nativeHost, selected ? { backgroundColor: selectedColor ?? p.fill } : null, rest.disabled ? styles.disabled : null, style]}
		>
			{children}
		</Pressable>
	);
}

/**
 * Material's ink ripple: pressed, a soft circle grows from the finger across the surface and
 * fades once let go, clipped to the surface's shape (give it a `borderRadius`). `centered` grows it
 * from the middle instead (icon buttons, tabs). Every pressable in the app presses this way: on
 * Android it is the platform's ripple, elsewhere {@link JsRipple}'s ink.
 */
export const Ripple: (props: IRippleProps) => ReactNode = NATIVE_RIPPLE ? NativeRipple : JsRipple;

/** A pressable with the ink ripple; no haptic unless asked for. */
export function Tap({ haptics, ...rest }: Omit<IRippleProps, 'haptics'> & { readonly haptics?: keyof typeof haptic }) {
	return <Ripple haptics={haptics ?? false} {...rest} />;
}

/**
 * `primary`: Volt's filled pill (near-white on dark); `tonal`: the accent's tint, Material's main
 * action; `secondary`/`outlined`: an outlined pill; `ghost`: a text button; `danger`: a red tint.
 */
export type ButtonVariant = 'primary' | 'tonal' | 'secondary' | 'outlined' | 'ghost' | 'danger';

/** A pill button in Material 3's sizes (32 / 40 / 52). */
export function Button({ label, onPress, variant = 'secondary', icon, busy, disabled, size = 'md', style, flex }: {
	readonly label: string;
	readonly onPress?: () => void;
	readonly variant?: ButtonVariant;
	readonly icon?: IconName;
	readonly busy?: boolean;
	readonly disabled?: boolean;
	readonly size?: 'sm' | 'md' | 'lg';
	readonly style?: StyleProp<ViewStyle>;
	readonly flex?: boolean;
}) {
	const { p, s } = useTheme();
	const outlined = variant === 'secondary' || variant === 'outlined';
	const bg = variant === 'primary' ? p.primary : variant === 'tonal' ? s.tonal : variant === 'danger' ? `${p.danger}1F` : 'transparent';
	const fg = variant === 'primary' ? p.onPrimary : variant === 'tonal' ? s.onTonal : variant === 'danger' ? p.danger : variant === 'ghost' ? p.fgSecondary : p.fg;
	const height = size === 'sm' ? 32 : size === 'lg' ? 52 : 40;
	return (
		<Ripple
			onPress={onPress}
			disabled={disabled || busy}
			haptics="light"
			accessibilityRole="button"
			accessibilityLabel={label}
			style={[{ height, paddingHorizontal: size === 'sm' ? 14 : size === 'lg' ? 24 : 20, borderRadius: height / 2, backgroundColor: bg, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderWidth: outlined ? 1 : 0, borderColor: p.stroke }, flex ? { flex: 1 } : null, style]}
		>
			{busy ? <ActivityIndicator size="small" color={fg} /> : icon ? <Icon name={icon} size={size === 'sm' ? 16 : 18} color={fg} /> : null}
			<T variant={size === 'lg' ? 'callout' : size === 'sm' ? 'small' : 'body'} weight="600" color={fg} numberOfLines={1} style={size === 'md' ? { fontSize: 15 } : undefined}>{label}</T>
		</Ripple>
	);
}

/** Material's pill button by its own name; the same as {@link Button}. */
export const PillButton = Button;

/**
 * A 40px round button filled with a subtle fill (a sheet's close and share, a header's actions),
 * rippling from its middle.
 */
export function IconCircleButton({ icon, onPress, label, size = 40, color, fill, style, haptics = 'selection', disabled }: {
	readonly icon: IconName;
	readonly onPress?: () => void;
	readonly label: string;
	readonly size?: number;
	readonly color?: string;
	readonly fill?: string;
	readonly style?: StyleProp<ViewStyle>;
	readonly haptics?: keyof typeof haptic;
	readonly disabled?: boolean;
}) {
	const { p } = useTheme();
	return (
		<Ripple centered haptics={haptics} onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={label} hitSlop={4}
			style={[{ width: size, height: size, borderRadius: size / 2, backgroundColor: fill ?? p.fill, alignItems: 'center', justifyContent: 'center' }, style]}>
			<Icon name={icon} size={Math.round(size * 0.5)} color={color ?? p.fg} />
		</Ripple>
	);
}

/** Volt's app icon (brand/volt-icon.png, cropped to its squircle). */
export function VoltMark({ size, style }: { readonly size: number; readonly style?: StyleProp<ViewStyle> }) {
	return (
		<View style={[{ width: size, height: size }, style]}>
			<Image source={require('../../assets/volt-mark.png')} style={{ width: size, height: size }} accessibilityIgnoresInvertColors />
		</View>
	);
}

/**
 * A bare glyph in a round button that answers a press with an ink ripple from its middle (no tile,
 * no dimming); `active` keeps a soft fill behind it while a toggle is on.
 */
export function IconButton({ icon, onPress, onLongPress, label, size = 20, color, style, haptics = 'selection', disabled, active, children }: {
	readonly icon: IconName;
	readonly onPress?: () => void;
	readonly onLongPress?: () => void;
	readonly label: string;
	readonly size?: number;
	readonly color?: string;
	readonly style?: StyleProp<ViewStyle>;
	readonly haptics?: keyof typeof haptic;
	readonly disabled?: boolean;
	/** Keeps the wash showing (a toggle that is on, a menu that is open). */
	readonly active?: boolean;
	/** Drawn over the glyph (a badge dot). */
	readonly children?: ReactNode;
}) {
	const { p } = useTheme();
	return (
		<Ripple
			centered
			haptics={haptics}
			onPress={onPress}
			onLongPress={onLongPress}
			disabled={disabled}
			accessibilityRole="button"
			accessibilityLabel={label}
			accessibilityState={{ disabled: !!disabled, ...(active !== undefined ? { selected: active } : {}) }}
			hitSlop={6}
			selected={active}
			style={[styles.iconButton, style]}
		>
			<Icon name={icon} size={size} color={color ?? p.fgSecondary} />
			{children}
		</Ripple>
	);
}

/**
 * Material 3's switch: a pill track with a round thumb. Off, the track is outlined and the thumb
 * small; on, the track takes the accent and the thumb grows and shows a check; held, the thumb
 * grows a little more. `danger` paints it red. All of it springs on the UI thread.
 */
export function Switch({ value, onValueChange, disabled, tone = 'default', accessibilityLabel }: {
	readonly value: boolean;
	readonly onValueChange: (value: boolean) => void;
	readonly disabled?: boolean;
	readonly tone?: 'default' | 'danger';
	readonly accessibilityLabel?: string;
}) {
	const { p } = useTheme();
	const on = useSharedValue(value ? 1 : 0);
	const held = useSharedValue(0);
	useEffect(() => {
		on.value = withSpring(value ? 1 : 0, { damping: 18, stiffness: 300, mass: 0.7 });
	}, [value, on]);
	const dark = p.scheme === 'dark';
	const onTrack = tone === 'danger' ? p.danger : p.accent;
	const onThumb = dark ? mix(onTrack, '#000000', 0.72) : '#FFFFFF';
	const offTrack = dark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.05)';
	const outline = dark ? 'rgba(255,255,255,0.42)' : 'rgba(0,0,0,0.42)';
	const track = useAnimatedStyle(() => ({ backgroundColor: interpolateColor(on.value, [0, 1], [offTrack, onTrack]) }), [offTrack, onTrack]);
	const ring = useAnimatedStyle(() => ({ borderColor: interpolateColor(on.value, [0, 1], [outline, onTrack]) }), [outline, onTrack]);
	const thumb = useAnimatedStyle(() => {
		const size = SWITCH.off + (SWITCH.on - SWITCH.off) * Math.min(1, Math.max(0, on.value)) + (SWITCH.held - SWITCH.on) * held.value;
		const cx = SWITCH.height / 2 + on.value * (SWITCH.width - SWITCH.height);
		return {
			width: size,
			height: size,
			borderRadius: size / 2,
			left: cx - size / 2,
			top: (SWITCH.height - size) / 2,
			backgroundColor: interpolateColor(on.value, [0, 1], [outline, onThumb]),
		};
	}, [outline, onThumb]);
	const check = useAnimatedStyle(() => ({ opacity: on.value, transform: [{ scale: 0.5 + 0.5 * on.value }] }));
	return (
		<Pressable
			onPress={() => {
				haptic.selection();
				onValueChange(!value);
			}}
			onPressIn={() => {
				held.value = withTiming(1, { duration: 120 });
			}}
			onPressOut={() => {
				held.value = withTiming(0, { duration: 180 });
			}}
			disabled={disabled}
			hitSlop={8}
			accessibilityRole="switch"
			accessibilityLabel={accessibilityLabel}
			accessibilityState={{ checked: value, disabled: !!disabled }}
			style={disabled ? styles.disabled : null}
		>
			<Animated.View style={[styles.switchTrack, track]}>
				<Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.switchRing, ring]} />
				<Animated.View style={[styles.switchThumb, thumb]}>
					<Animated.View style={check}>
						<Icon name="check" size={16} color={onTrack} strokeWidth={2.4} />
					</Animated.View>
				</Animated.View>
			</Animated.View>
		</Pressable>
	);
}

/** Material's switch by its own name; the same as {@link Switch}. */
export const M3Switch = Switch;

const SWITCH = { width: 52, height: 32, off: 16, on: 24, held: 28 } as const;

export const STATUS_ICON: Record<ChatStatus, IconName> = {
	approval: 'shieldAlert',
	question: 'help',
	working: 'circleDashed',
	queued: 'queue',
	limit: 'clock',
	failed: 'alertCircle',
	unread: 'checkCircle',
	stopped: 'pause',
	idle: 'dot',
};

export function Spin({ children, active = true, duration = 2400 }: { readonly children: ReactNode; readonly active?: boolean; readonly duration?: number }) {
	const rotation = useSharedValue(0);
	useEffect(() => {
		if (active) {
			rotation.value = withRepeat(withTiming(360, { duration, easing: Easing.linear }), -1, false);
		} else {
			cancelAnimation(rotation);
			rotation.value = 0;
		}
		return () => cancelAnimation(rotation);
	}, [active, duration, rotation]);
	const style = useAnimatedStyle(() => ({ transform: [{ rotate: `${rotation.value}deg` }] }));
	return <Animated.View style={style}>{children}</Animated.View>;
}

export function StatusIcon({ status, size = 15 }: { readonly status: ChatStatus; readonly size?: number }) {
	const { p } = useTheme();
	const color = status === 'idle' ? p.fgQuaternary : statusColor(status, p);
	const icon = <Icon name={STATUS_ICON[status]} size={status === 'idle' ? size - 4 : size} color={color} strokeWidth={status === 'working' ? 2 : 1.75} />;
	return status === 'working' ? <Spin>{icon}</Spin> : icon;
}

/** Text that breathes while the agent works on it. */
export function Shimmer({ children, active = true }: { readonly children: ReactNode; readonly active?: boolean }) {
	const opacity = useSharedValue(1);
	useEffect(() => {
		if (active) {
			opacity.value = withRepeat(withTiming(0.4, { duration: 900, easing: Easing.inOut(Easing.quad) }), -1, true);
		} else {
			cancelAnimation(opacity);
			opacity.value = withTiming(1, { duration: 150 });
		}
		return () => cancelAnimation(opacity);
	}, [active, opacity]);
	const style = useAnimatedStyle(() => ({ opacity: opacity.value }));
	return <Animated.View style={style}>{children}</Animated.View>;
}

/**
 * One clock for every live verb ("Exploring", "Running"), so rows drawn at different times sweep
 * in step, as the desktop locks its shimmers to the page clock. It runs while any shimmer shows.
 */
const shimmerClock = makeMutable(0);
let shimmerUsers = 0;

function useShimmerClock(active: boolean): void {
	useEffect(() => {
		if (!active) {
			return;
		}
		if (shimmerUsers++ === 0) {
			shimmerClock.value = 0;
			shimmerClock.value = withRepeat(withTiming(1, { duration: 1600, easing: Easing.linear }), -1, false);
		}
		return () => {
			if (--shimmerUsers === 0) {
				cancelAnimation(shimmerClock);
			}
		};
	}, [active]);
}

/** Layout keys that belong on the shimmer's wrapper, so it sits in a row as the bare text did. */
const OUTER_KEYS = ['flex', 'flexGrow', 'flexShrink', 'flexBasis', 'alignSelf', 'margin', 'marginTop', 'marginBottom', 'marginLeft', 'marginRight', 'marginHorizontal', 'marginVertical', 'minWidth', 'maxWidth', 'width'] as const;

/** The band's soft edge: three widths of the bright copy, each faint, stacked so the middle is brightest. */
const SHIMMER_BANDS = [{ width: 0.55, opacity: 0.35 }, { width: 0.35, opacity: 0.45 }, { width: 0.18, opacity: 0.6 }] as const;

/**
 * Text with a light band sweeping across it while it is live (agentTranscript.css
 * `.volt-tr-action.shimmer`): the text sits in the quiet tone and a bright copy shows through a
 * window that slides left to right. Still, it takes `color`.
 */
export const ShimmerText = memo(function ShimmerText({ active, color, from, to, style, children, numberOfLines }: {
	readonly active: boolean;
	readonly color: string;
	readonly from?: string;
	readonly to?: string;
	readonly style?: StyleProp<TextStyle>;
	readonly children: ReactNode;
	readonly numberOfLines?: number;
}) {
	const { p } = useTheme();
	useShimmerClock(active);
	const [width, setWidth] = useState(0);
	if (!active) {
		return <Text numberOfLines={numberOfLines} maxFontSizeMultiplier={1.6} style={[style, { color }]}>{children}</Text>;
	}
	const flat = StyleSheet.flatten(style) ?? {};
	const outer: Record<string, unknown> = {};
	const inner: Record<string, unknown> = { ...flat };
	for (const key of OUTER_KEYS) {
		if (key in inner) {
			outer[key] = inner[key];
			delete inner[key];
		}
	}
	const high = to ?? p.fgSecondary;
	return (
		<View style={outer as ViewStyle}>
			<Text numberOfLines={numberOfLines} maxFontSizeMultiplier={1.6} onLayout={e => setWidth(e.nativeEvent.layout.width)} style={[inner as TextStyle, { color: from ?? p.fgQuaternary }]}>{children}</Text>
			{width ? SHIMMER_BANDS.map((band, i) => (
				<ShimmerBand key={i} width={width} band={band.width * width} opacity={band.opacity} clock={shimmerClock}>
					<Text numberOfLines={numberOfLines} maxFontSizeMultiplier={1.6} style={[inner as TextStyle, { color: high, width }]}>{children}</Text>
				</ShimmerBand>
			)) : null}
		</View>
	);
});

/** One window onto the bright copy, sliding across; the copy moves the other way so it stays in register. */
function ShimmerBand({ width, band, opacity, clock, children }: { readonly width: number; readonly band: number; readonly opacity: number; readonly clock: SharedValue<number>; readonly children: ReactNode }) {
	// Every band shares one centre, which runs from past the left edge to past the right.
	const reach = width * SHIMMER_BANDS[0].width;
	const windowStyle = useAnimatedStyle(() => ({ transform: [{ translateX: interpolate(clock.value, [0, 1], [-reach, width + reach]) - band / 2 }] }), [width, band, reach]);
	const copyStyle = useAnimatedStyle(() => ({ transform: [{ translateX: band / 2 - interpolate(clock.value, [0, 1], [-reach, width + reach]) }] }), [width, band, reach]);
	return (
		<Animated.View pointerEvents="none" style={[{ position: 'absolute', top: 0, bottom: 0, left: 0, width: band, overflow: 'hidden', opacity }, windowStyle]}>
			<Animated.View style={[{ position: 'absolute', top: 0, left: 0 }, copyStyle]}>{children}</Animated.View>
		</Animated.View>
	);
}

/** A codicon-style spinner: a three-quarter ring that turns (the desktop's `codicon-loading`). */
export function Spinner({ size = 13, color }: { readonly size?: number; readonly color?: string }) {
	const { p } = useTheme();
	const c = color ?? p.iconTertiary;
	return (
		<Spin duration={900}>
			<Svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke={c} strokeWidth={1.6} strokeLinecap="round">
				<Path d="M8 1.75a6.25 6.25 0 1 1-6.25 6.25" />
			</Svg>
		</Spin>
	);
}

export function LiveTimer({ since, color, variant = 'footnote' }: { readonly since: number; readonly color?: string; readonly variant?: TextVariant }) {
	const now = useNow(1000);
	return <T variant={variant} color={color} style={{ fontVariant: ['tabular-nums'] }}>{timer((now || Date.now()) - since)}</T>;
}

/** One rounded card in the grouped lists' fill (a group of one segment). */
export function Card({ children, style, padded = true }: { readonly children: ReactNode; readonly style?: StyleProp<ViewStyle>; readonly padded?: boolean }) {
	const { s } = useTheme();
	return <View style={[{ backgroundColor: s.segment, borderRadius: 24, ...(padded ? { padding: 16 } : {}), overflow: 'hidden' }, style]}>{children}</View>;
}

export function Divider({ inset = 0 }: { readonly inset?: number }) {
	const { p } = useTheme();
	return <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: p.stroke, marginLeft: inset }} />;
}

export function EmptyState({ icon, title, body, action }: { readonly icon: IconName; readonly title: string; readonly body?: string; readonly action?: ReactNode }) {
	const { p } = useTheme();
	return (
		<View style={{ alignItems: 'center', paddingHorizontal: 32, paddingVertical: 40, gap: 8 }}>
			<View style={{ width: 64, height: 64, borderRadius: 32, backgroundColor: p.fill, alignItems: 'center', justifyContent: 'center', marginBottom: 8 }}>
				<Icon name={icon} size={28} color={p.fgSecondary} />
			</View>
			<T weight="600" align="center" style={{ fontSize: 18, lineHeight: 24 }}>{title}</T>
			{body ? <T variant="small" color={p.fgTertiary} align="center" style={{ fontSize: 14, lineHeight: 20 }}>{body}</T> : null}
			{action ? <View style={{ marginTop: 12 }}>{action}</View> : null}
		</View>
	);
}

export function Pill({ label, icon, glyph, color, bg, onPress, onLongPress, maxWidth = 180 }: {
	readonly label: string;
	readonly icon?: IconName;
	/** Drawn in place of `icon` (a brand mark). */
	readonly glyph?: ReactNode;
	readonly color?: string;
	readonly bg?: string;
	readonly onPress?: () => void;
	readonly onLongPress?: () => void;
	readonly maxWidth?: number;
}) {
	const { p } = useTheme();
	return (
		<Tap onPress={onPress} onLongPress={onLongPress} haptics="selection" style={{ flexDirection: 'row', alignItems: 'center', gap: 6, height: 32, paddingHorizontal: 12, borderRadius: 16, backgroundColor: bg ?? p.fill, maxWidth }}>
			{glyph ?? (icon ? <Icon name={icon} size={14} color={color ?? p.fgSecondary} /> : null)}
			<T variant="small" weight="500" color={color ?? p.fgSecondary} numberOfLines={1} style={{ flexShrink: 1 }}>{label}</T>
		</Tap>
	);
}

/**
 * Tabs in Material's manner: equal-width labels over a hairline, the picked one bright with an
 * indicator under it that slides across when the pick changes.
 */
export function Tabs<V extends string>({ value, options, onChange }: { readonly value: V; readonly options: readonly { readonly id: V; readonly label: string; readonly icon?: IconName }[]; readonly onChange: (value: V) => void }) {
	const { p } = useTheme();
	const [width, setWidth] = useState(0);
	const index = Math.max(0, options.findIndex(option => option.id === value));
	const slot = options.length ? width / options.length : 0;
	const x = useSharedValue(0);
	const placed = useRef(false);
	useEffect(() => {
		if (!slot) {
			return;
		}
		// The first placement jumps; later picks slide.
		x.value = placed.current ? withTiming(index * slot, { duration: 240, easing: Easing.out(Easing.cubic) }) : index * slot;
		placed.current = true;
	}, [index, slot, x]);
	const indicator = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
	return (
		<View accessibilityRole="tablist" onLayout={e => setWidth(e.nativeEvent.layout.width)} style={{ flexDirection: 'row', borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: p.stroke }}>
			{options.map(option => {
				const on = option.id === value;
				return (
					<Ripple key={option.id} accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={option.label}
						haptics={on ? false : 'selection'}
						onPress={() => {
							if (!on) {
								onChange(option.id);
							}
						}}
						style={styles.tab}>
						{option.icon ? <Icon name={option.icon} size={15} color={on ? p.fg : p.fgTertiary} /> : null}
						<T variant="small" weight={on ? '600' : '500'} color={on ? p.fg : p.fgTertiary} numberOfLines={1}>{option.label}</T>
					</Ripple>
				);
			})}
			{slot ? (
				<Animated.View pointerEvents="none" style={[{ position: 'absolute', left: 0, bottom: -StyleSheet.hairlineWidth, width: slot, height: 2, alignItems: 'center' }, indicator]}>
					<View style={{ width: '62%', height: 2, borderTopLeftRadius: 2, borderTopRightRadius: 2, backgroundColor: p.fg }} />
				</Animated.View>
			) : null}
		</View>
	);
}

const styles = StyleSheet.create({
	iconButton: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
	inkClip: { overflow: 'hidden' },
	nativeHost: { overflow: 'hidden' },
	wave: { position: 'absolute' },
	switchTrack: { width: SWITCH.width, height: SWITCH.height, borderRadius: SWITCH.height / 2 },
	switchRing: { borderRadius: SWITCH.height / 2, borderWidth: 2 },
	switchThumb: { position: 'absolute', alignItems: 'center', justifyContent: 'center' },
	disabled: { opacity: 0.4 },
	tab: { flex: 1, height: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 6 },
});
