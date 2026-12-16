/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IconName, IToast } from '@volt/client-core';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, TextInput, useWindowDimensions, View } from 'react-native';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated, { Easing, FadeInUp, FadeOutUp, interpolate, runOnJS, useAnimatedScrollHandler, useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useOptionalClient, useToasts } from '../state/client';
import { SurfaceLevelContext, useTheme } from '../theme/theme';
import { Button, haptic, Icon, IconCircleButton, Ripple, T, Tap } from './core';
import { GROUP, Segments, useInSegment } from './list';

/** The widest a bottom sheet grows. */
const SHEET_MAX_WIDTH = 560;
/** Material's emphasized-decelerate curve, for the sheet coming up. */
const ENTER = { duration: 340, easing: Easing.bezier(0.05, 0.7, 0.1, 1) };
const EXIT = { duration: 200, easing: Easing.bezier(0.3, 0, 0.8, 0.15) };

/**
 * A bottom sheet in Material 3's manner: 28px top corners, a drag handle, a title row with round
 * buttons (close, and any `actions`), then the content, often grouped lists. It rises on the UI
 * thread and follows the finger down: let go past a quarter of its height (or flick it) and it
 * leaves, otherwise it springs back. The content scrolls, and a pull down from its top drags the
 * sheet. It keeps clear of the home indicator and rides up over the keyboard.
 */
export function Sheet({ visible, onClose, title, subtitle, children, scroll = true, header, footer, actions, closeButton }: {
	readonly visible: boolean;
	readonly onClose: () => void;
	readonly title?: string;
	readonly subtitle?: string;
	readonly children: ReactNode;
	readonly scroll?: boolean;
	/** Pinned under the title while the rest scrolls (a search field). */
	readonly header?: ReactNode;
	/** Pinned at the bottom (a confirm button). */
	readonly footer?: ReactNode;
	/** Round buttons in the title row, before the close button (share, settings). */
	readonly actions?: ReactNode;
	/** The round close button in the title row; on by default when there is a title. */
	readonly closeButton?: boolean;
}) {
	return (
		<Modal visible={visible} transparent animationType="none" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
			{visible ? (
				<SheetBody onClose={onClose} title={title} subtitle={subtitle} scroll={scroll} header={header} footer={footer} actions={actions} closeButton={closeButton ?? !!title}>
					{children}
				</SheetBody>
			) : null}
		</Modal>
	);
}

function SheetBody({ onClose, title, subtitle, children, scroll, header, footer, actions, closeButton }: {
	readonly onClose: () => void;
	readonly title?: string;
	readonly subtitle?: string;
	readonly children: ReactNode;
	readonly scroll: boolean;
	readonly header?: ReactNode;
	readonly footer?: ReactNode;
	readonly actions?: ReactNode;
	readonly closeButton: boolean;
}) {
	const { p, s } = useTheme();
	const insets = useSafeAreaInsets();
	const { height: screen } = useWindowDimensions();
	const offset = useSharedValue(screen);
	const height = useSharedValue(screen);
	const scrollY = useSharedValue(0);
	const base = useSharedValue(0);

	useEffect(() => {
		offset.value = withTiming(0, ENTER);
	}, [offset]);

	/** Slides away, then tells the owner (a tap outside, the close button, a drag, Back). */
	const dismiss = useCallback(() => {
		offset.value = withTiming(height.value + 40, EXIT, done => {
			if (done) {
				runOnJS(onClose)();
			}
		});
	}, [offset, height, onClose]);

	const onScroll = useAnimatedScrollHandler(event => {
		scrollY.value = event.contentOffset.y;
	});
	const native = Gesture.Native();
	const pan = Gesture.Pan()
		.activeOffsetY(8)
		.failOffsetX([-24, 24])
		.simultaneousWithExternalGesture(native)
		.onStart(() => {
			base.value = 0;
		})
		.onUpdate(e => {
			// While the content is scrolled, the pull scrolls it; from its top on, it drags the sheet.
			if (scrollY.value > 0) {
				base.value = e.translationY;
				return;
			}
			offset.value = Math.max(0, e.translationY - base.value);
		})
		.onEnd(e => {
			if (offset.value > height.value * 0.25 || (e.velocityY > 900 && offset.value > 0)) {
				offset.value = withTiming(height.value + 40, { duration: 180, easing: Easing.out(Easing.quad) }, done => {
					if (done) {
						runOnJS(onClose)();
					}
				});
			} else {
				offset.value = withSpring(0, { damping: 26, stiffness: 320, mass: 0.8 });
			}
		});

	const sheetStyle = useAnimatedStyle(() => ({ transform: [{ translateY: offset.value }] }));
	const scrim = useAnimatedStyle(() => ({ opacity: interpolate(offset.value, [0, Math.max(1, height.value)], [1, 0], 'clamp') }));

	const titleRow = title || closeButton || actions ? (
		<View style={styles.titleRow}>
			<View style={{ flex: 1, minWidth: 0, paddingTop: 2 }}>
				{title ? <T weight="600" numberOfLines={2} style={styles.title}>{title}</T> : null}
				{subtitle ? <T variant="small" color={p.fgTertiary} numberOfLines={3} style={{ marginTop: 2, fontSize: 14, lineHeight: 19 }}>{subtitle}</T> : null}
			</View>
			{actions}
			{closeButton ? <IconCircleButton icon="close" label="Close" onPress={dismiss} fill={s.sheetSegment} color={p.fgSecondary} /> : null}
		</View>
	) : null;

	return (
		<GestureHandlerRootView style={{ flex: 1 }}>
			<SurfaceLevelContext.Provider value="sheet">
				<KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.fill}>
					<Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: p.overlay }, scrim]}>
						<Pressable style={StyleSheet.absoluteFill} onPress={dismiss} accessibilityLabel="Close" />
					</Animated.View>
					{/* Phone width at most: on an open fold or a tablet the sheet stays centred instead of spanning the hinge. */}
					<GestureDetector gesture={pan}>
						<Animated.View
							onLayout={e => {
								height.value = e.nativeEvent.layout.height;
							}}
							style={[styles.sheet, { backgroundColor: s.sheet, maxHeight: screen - insets.top - 24, paddingBottom: Math.max(insets.bottom, 12) }, sheetStyle]}>
							<View style={styles.handleArea} accessible accessibilityLabel="Drag down to close" onAccessibilityEscape={dismiss}>
								<View style={[styles.handle, { backgroundColor: p.fgQuaternary }]} />
							</View>
							{titleRow}
							{header ? <View style={{ paddingHorizontal: 12, paddingBottom: 6 }}>{header}</View> : null}
							{scroll ? (
								<GestureDetector gesture={native}>
									<Animated.ScrollView onScroll={onScroll} scrollEventThrottle={16} bounces={false} keyboardShouldPersistTaps="handled" style={{ flexShrink: 1 }} contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 8 }}>
										{children}
									</Animated.ScrollView>
								</GestureDetector>
							) : <View style={{ paddingHorizontal: 12 }}>{children}</View>}
							{footer ? <View style={{ paddingHorizontal: 20, paddingTop: 12 }}>{footer}</View> : null}
						</Animated.View>
					</GestureDetector>
				</KeyboardAvoidingView>
			</SurfaceLevelContext.Provider>
		</GestureHandlerRootView>
	);
}

export interface ISheetAction {
	readonly label: string;
	readonly icon?: IconName;
	readonly detail?: string;
	readonly destructive?: boolean;
	readonly checked?: boolean;
	readonly disabled?: boolean;
	readonly onPress?: () => void;
	/** A group heading instead of an action. */
	readonly header?: boolean;
	/** A coloured dot instead of an icon (modes). */
	readonly dot?: string;
}

/**
 * One action in a sheet: a 56px row with its glyph, label and detail, a check when chosen. In a
 * group it fills its segment; on its own it is a rounded row that ripples.
 */
export function SheetRow({ action, onDone }: { readonly action: ISheetAction; readonly onDone: () => void }) {
	const { p } = useTheme();
	const inSegment = useInSegment();
	if (action.header) {
		return <T weight="600" color={p.fgSecondary} style={styles.rowHeader}>{action.label}</T>;
	}
	const color = action.destructive ? p.danger : p.fg;
	return (
		<Ripple
			disabled={action.disabled}
			haptics="selection"
			accessibilityRole="button"
			accessibilityState={{ selected: !!action.checked, disabled: !!action.disabled }}
			accessibilityLabel={action.label}
			onPress={() => {
				onDone();
				action.onPress?.();
			}}
			style={[styles.row, inSegment ? { paddingHorizontal: GROUP.pad } : { borderRadius: 16 }]}
		>
			{action.dot ? <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: action.dot, marginHorizontal: 5 }} /> : action.icon ? <Icon name={action.icon} size={22} color={action.destructive ? p.danger : p.fgSecondary} /> : null}
			<View style={{ flex: 1, minWidth: 0, gap: 1 }}>
				<T color={color} weight={action.detail ? '600' : '500'} numberOfLines={2} style={{ fontSize: 16, lineHeight: 21 }}>{action.label}</T>
				{action.detail ? <T variant="small" color={p.fgTertiary} numberOfLines={2} style={{ fontSize: 14, lineHeight: 19 }}>{action.detail}</T> : null}
			</View>
			{action.checked ? <Icon name="check" size={20} color={p.accent} strokeWidth={2.2} /> : null}
		</Ripple>
	);
}

/**
 * Actions as grouped lists: a header starts a new titled group, and a run of destructive actions
 * (Archive, Delete) gets a group of its own at the end.
 */
export function SheetActions({ actions, onDone }: { readonly actions: readonly ISheetAction[]; readonly onDone: () => void }) {
	const groups: { title?: string; items: { action: ISheetAction; key: string }[] }[] = [];
	actions.forEach((action, i) => {
		const current = groups[groups.length - 1];
		if (action.header) {
			groups.push({ title: action.label, items: [] });
			return;
		}
		const last = current?.items[current.items.length - 1]?.action;
		if (!current || (last && !!last.destructive !== !!action.destructive)) {
			groups.push({ items: [] });
		}
		groups[groups.length - 1]!.items.push({ action, key: `${i}:${action.label}` });
	});
	return (
		<View style={{ gap: 12, paddingTop: 4 }}>
			{groups.filter(group => group.items.length).map((group, i) => (
				<View key={i}>
					{group.title ? <SheetRow action={{ label: group.title, header: true }} onDone={onDone} /> : null}
					<Segments>
						{group.items.map(item => <SheetRow key={item.key} action={item.action} onDone={onDone} />)}
					</Segments>
				</View>
			))}
		</View>
	);
}

export function ActionSheet({ visible, onClose, title, subtitle, actions }: { readonly visible: boolean; readonly onClose: () => void; readonly title?: string; readonly subtitle?: string; readonly actions: readonly ISheetAction[] }) {
	return (
		<Sheet visible={visible} onClose={onClose} title={title} subtitle={subtitle}>
			<SheetActions actions={actions} onDone={onClose} />
		</Sheet>
	);
}

/** A line of text (rename a chat, a device). */
export function InputSheet({ visible, onClose, title, initial, placeholder, confirm = 'Save', onSubmit }: {
	readonly visible: boolean;
	readonly onClose: () => void;
	readonly title: string;
	readonly initial?: string;
	readonly placeholder?: string;
	readonly confirm?: string;
	readonly onSubmit: (value: string) => void;
}) {
	const { p, s } = useTheme();
	const [value, setValue] = useState(initial ?? '');
	useEffect(() => {
		if (visible) {
			setValue(initial ?? '');
		}
	}, [visible, initial]);
	const submit = () => {
		onSubmit(value);
		onClose();
	};
	return (
		<Sheet visible={visible} onClose={onClose} title={title} scroll={false}>
			<View style={{ paddingHorizontal: 4, gap: 16, paddingBottom: 8 }}>
				<TextInput
					autoFocus
					value={value}
					onChangeText={setValue}
					placeholder={placeholder}
					placeholderTextColor={p.fgQuaternary}
					onSubmitEditing={submit}
					returnKeyType="done"
					keyboardAppearance={p.scheme}
					selectionColor={p.accent}
					style={{ height: 56, borderRadius: 16, paddingHorizontal: 18, backgroundColor: s.sheetSegment, color: p.fg, fontSize: 16 }}
				/>
				<View style={{ flexDirection: 'row', gap: 10 }}>
					<Button label="Cancel" variant="outlined" onPress={onClose} flex />
					<Button label={confirm} variant="primary" onPress={submit} flex />
				</View>
			</View>
		</Sheet>
	);
}

export function ConfirmSheet({ visible, onClose, title, body, confirm, destructive, onConfirm }: {
	readonly visible: boolean;
	readonly onClose: () => void;
	readonly title: string;
	readonly body?: string;
	readonly confirm: string;
	readonly destructive?: boolean;
	readonly onConfirm: () => void;
}) {
	const { p } = useTheme();
	return (
		<Sheet visible={visible} onClose={onClose} title={title} scroll={false}>
			<View style={{ paddingHorizontal: 8, gap: 20, paddingBottom: 8 }}>
				{body ? <T color={p.fgSecondary} style={{ fontSize: 15, lineHeight: 22 }}>{body}</T> : null}
				<View style={{ flexDirection: 'row', gap: 10 }}>
					<Button label="Cancel" variant="outlined" onPress={onClose} flex />
					<Button label={confirm} variant={destructive ? 'danger' : 'primary'} onPress={() => {
						if (destructive) {
							haptic.warning();
						}
						onConfirm();
						onClose();
					}} flex />
				</View>
			</View>
		</Sheet>
	);
}

function ToastView({ toast }: { readonly toast: IToast }) {
	const { p, s } = useTheme();
	const client = useOptionalClient();
	const color = toast.kind === 'error' ? p.danger : toast.kind === 'success' ? p.success : p.info;
	useEffect(() => {
		if (toast.kind === 'error') {
			haptic.error();
		}
	}, [toast.kind]);
	return (
		<Animated.View entering={FadeInUp.duration(220)} exiting={FadeOutUp.duration(180)} style={styles.toastShadow}>
			<Tap onPress={() => client?.dismissToast(toast.id)} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 14, paddingHorizontal: 16, borderRadius: 20, backgroundColor: s.sheetSegment }}>
				<Icon name={toast.kind === 'error' ? 'alertCircle' : toast.kind === 'success' ? 'checkCircle' : 'info'} size={20} color={color} />
				<T variant="small" style={{ flex: 1, fontSize: 14, lineHeight: 19 }} numberOfLines={3}>{toast.message}</T>
			</Tap>
		</Animated.View>
	);
}

export function Toasts() {
	const toasts = useToasts();
	const insets = useSafeAreaInsets();
	return (
		<View pointerEvents="box-none" style={{ position: 'absolute', top: insets.top + 6, left: 12, right: 12, gap: 8 }}>
			{toasts.map(toast => <ToastView key={toast.id} toast={toast} />)}
		</View>
	);
}

const styles = StyleSheet.create({
	fill: { flex: 1, justifyContent: 'flex-end' },
	sheet: { width: '100%', maxWidth: SHEET_MAX_WIDTH, alignSelf: 'center', borderTopLeftRadius: 28, borderTopRightRadius: 28, overflow: 'hidden' },
	handleArea: { alignItems: 'center', paddingTop: 10, paddingBottom: 6 },
	handle: { width: 32, height: 4, borderRadius: 2 },
	titleRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, paddingLeft: 20, paddingRight: 14, paddingTop: 6, paddingBottom: 12 },
	title: { fontSize: 20, lineHeight: 26, letterSpacing: -0.2 },
	row: { flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 56, paddingHorizontal: 12, paddingVertical: 10 },
	rowHeader: { fontSize: 14, lineHeight: 19, paddingHorizontal: 8, paddingTop: 8, paddingBottom: 8 },
	toastShadow: { borderRadius: 20, shadowColor: '#000', shadowOpacity: 0.3, shadowRadius: 18, shadowOffset: { width: 0, height: 8 }, elevation: 8 },
});
