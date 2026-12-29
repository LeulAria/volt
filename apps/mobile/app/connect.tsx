/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { errorMessage, formatCode, normalizeBaseUrl, normalizeCode, type PairingTarget, parsePairingLink, pinFingerprint } from '@volt/client-core';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { type Href, router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, TextInput, View } from 'react-native';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';
import Animated, { FadeIn, FadeInDown } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { pairWith } from '../src/state/environments';
import { pairingLinkParam } from '../src/state/pairingLink';
import { takeHeldLink } from '../src/state/voltLink';
import { useTheme } from '../src/theme/theme';
import { Button, haptic, Icon, IconButton, T, Tap, VoltMark } from '../src/ui/core';

/**
 * Pairs this phone with Volt on a computer: scan the QR the computer shows, or type its address
 * and the one-time code. A link that opened the app (volt://pair) is shown for confirmation
 * first: a link from elsewhere must not pair with a machine the user didn't choose.
 */
export default function Connect() {
	const { p, s } = useTheme();
	const insets = useSafeAreaInsets();
	const params = useLocalSearchParams<{ manual?: string; link64?: string; link?: string; '#'?: string }>();
	const link = pairingLinkParam(params);
	const [permission, requestPermission] = useCameraPermissions();
	const [manual, setManual] = useState(params.manual === '1');
	const [address, setAddress] = useState('');
	const [code, setCode] = useState('');
	const [pending, setPending] = useState<PairingTarget | undefined>(() => link ? parsePairingLink(link) : undefined);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | undefined>();
	const scanned = useRef(false);

	// A second link can arrive while this screen is already open: it re-uses the screen with new parameters.
	useEffect(() => {
		if (!link) {
			return;
		}
		const target = parsePairingLink(link);
		setPending(target);
		setBusy(false);
		setError(target ? undefined : 'That link isn\'t a Volt pairing link. Copy it again from Volt\'s Add Device window.');
		if (!target) {
			setManual(true);
		}
	}, [link]);

	// Opened by a link on a cold start, nothing is underneath to go back to.
	const close = () => {
		takeHeldLink();
		if (router.canGoBack()) {
			router.back();
		} else {
			router.replace('/');
		}
	};

	useEffect(() => {
		if (!manual && permission && !permission.granted && permission.canAskAgain) {
			void requestPermission();
		}
	}, [manual, permission, requestPermission]);

	const pair = async (target: PairingTarget) => {
		setBusy(true);
		setError(undefined);
		try {
			await pairWith(target);
			haptic.success();
			if (router.canDismiss()) {
				router.dismissAll();
			}
			router.replace('/');
			// Pairing interrupted a link: on to what it names, with Home underneath.
			const held = takeHeldLink();
			if (held) {
				router.push(held as Href);
			}
		} catch (err) {
			haptic.error();
			setError(errorMessage(err));
			setBusy(false);
			scanned.current = false;
		}
	};

	const onScan = (data: string) => {
		if (scanned.current || busy) {
			return;
		}
		const target = parsePairingLink(data);
		if (!target) {
			setError('That QR code isn\'t a Volt pairing code.');
			return;
		}
		scanned.current = true;
		haptic.medium();
		void pair(target);
	};

	const submitManual = () => {
		// A pasted pairing link carries its own code.
		const link = parsePairingLink(address);
		if (link?.kind === 'code' && !normalizeCode(code)) {
			void pair(link);
			return;
		}
		if (!address.trim()) {
			setError('Paste the pairing link from Volt on your computer (Copy Link in its Add Device window).');
			return;
		}
		const baseUrl = link?.baseUrl ?? normalizeBaseUrl(address);
		if (!baseUrl) {
			setError(`"${address.trim()}" isn't an address. Type it like 192.168.1.20:47321.`);
			return;
		}
		if (normalizeCode(code).length < 8) {
			setError('The code has 8 characters, like ABCD-2345.');
			return;
		}
		void pair({ kind: 'code', baseUrl, code: normalizeCode(code) });
	};

	const host = (target: PairingTarget) => target.baseUrl.replace(/^https?:\/\//, '');

	return (
		<View style={{ flex: 1, backgroundColor: '#000' }}>
			{!manual && permission?.granted && !pending ? (
				<CameraView style={StyleSheet.absoluteFill} facing="back" barcodeScannerSettings={{ barcodeTypes: ['qr'] }} onBarcodeScanned={busy ? undefined : result => onScan(result.data)} />
			) : null}
			<View style={[StyleSheet.absoluteFill, { backgroundColor: manual || pending || !permission?.granted ? p.canvas : 'rgba(0,0,0,0.35)' }]} />

			<View style={{ flexDirection: 'row', alignItems: 'center', paddingTop: insets.top + 6, paddingHorizontal: 12 }}>
				<IconButton icon="close" label="Close" color={manual || pending ? p.fg : '#fff'} onPress={close} style={{ backgroundColor: manual || pending ? p.fill : 'rgba(255,255,255,0.15)' }} />
				<View style={{ flex: 1 }} />
				{!pending ? (
					<Tap haptics="selection" accessibilityRole="button" accessibilityLabel={manual ? 'Scan instead' : 'Enter code'} onPress={() => {
						setManual(m => !m);
						setError(undefined);
					}} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, height: 40, paddingHorizontal: 16, borderRadius: 20, backgroundColor: manual ? p.fill : 'rgba(255,255,255,0.15)' }}>
						<Icon name={manual ? 'camera' : 'pencil'} size={15} color={manual ? p.fg : '#fff'} />
						<T variant="small" weight="600" color={manual ? p.fg : '#fff'}>{manual ? 'Scan instead' : 'Enter code'}</T>
					</Tap>
				) : null}
			</View>

			{pending ? (
				<Animated.View entering={FadeInDown.duration(260)} style={{ flex: 1, justifyContent: 'center', padding: 24, gap: 16 }}>
					<View style={{ width: 60, height: 60, borderRadius: 17, backgroundColor: p.primary, alignItems: 'center', justifyContent: 'center' }}>
						<Icon name="laptop" size={28} color={p.onPrimary} />
					</View>
					<T variant="title1" weight="800" style={{ letterSpacing: -0.6 }}>Pair with this computer?</T>
					<T variant="callout" color={p.fgTertiary}>A link asked to pair this phone with Volt at <T variant="callout" mono color={p.fg}>{host(pending)}</T>. Only continue if you opened it from your own computer.</T>
					{pending.kind === 'code' && pending.via === 'link' ? (
						<View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 12, borderRadius: 20, backgroundColor: s.segment }}>
							<Icon name="wifi" size={16} color={p.fgSecondary} />
							<T variant="small" color={p.fgSecondary} style={{ flex: 1 }}><T variant="small" weight="600" color={p.fg}>Volt Link</T> · Works from any network, no account needed.</T>
						</View>
					) : null}
					{pending.kind === 'code' && pending.pin ? (
						<View style={{ gap: 4, paddingHorizontal: 16, paddingVertical: 14, borderRadius: 20, backgroundColor: s.segment }}>
							<T variant="footnote" weight="600" color={p.fgTertiary}>Certificate SHA-256, as Volt's Add Device window shows it</T>
							<T variant="small" mono color={p.fgSecondary} selectable>{pinFingerprint(pending.pin)}</T>
						</View>
					) : null}
					{error ? <ErrorLine text={error} /> : null}
					<View style={{ gap: 10, marginTop: 12 }}>
						<Button label="Pair" variant="primary" size="lg" busy={busy} onPress={() => void pair(pending)} />
						{/* The confirmation stays while the screen leaves: clearing it here would start the camera under a screen being dismissed. */}
						<Button label="Cancel" variant="ghost" disabled={busy} onPress={close} />
					</View>
				</Animated.View>
			) : manual || !permission?.granted ? (
				<KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
					<Animated.View entering={FadeIn.duration(220)} style={{ flex: 1, justifyContent: 'center', padding: 24, gap: 14 }}>
						<VoltMark size={56} />
						<T variant="title1" weight="800" style={{ letterSpacing: -0.6 }}>Connect to Volt</T>
						<T variant="body" color={p.fgTertiary}>In Volt on your computer, run <T variant="body" weight="600" color={p.fgSecondary}>Pair a Phone or Browser…</T>. Paste the pairing link it shows: it carries your computer's certificate.</T>
						{!manual && permission && !permission.granted ? (
							<Tap haptics="light" onPress={() => void requestPermission()} style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 18, paddingVertical: 14, borderRadius: 24, backgroundColor: s.segment }}>
								<Icon name="camera" size={22} color={p.fgSecondary} />
								<T weight="500" color={p.fg} style={{ flex: 1, fontSize: 15 }}>Allow the camera to scan the code instead</T>
								<Icon name="chevronRight" size={18} color={p.fgTertiary} />
							</Tap>
						) : null}
						<Field label="Pairing link or address" value={address} onChangeText={setAddress} placeholder="https://192.168.1.20:47823/pair#code=…" keyboardType="url" />
						<Field label="Code" value={code} onChangeText={value => setCode(formatCode(value).slice(0, 9))} placeholder="ABCD-2345" mono large onSubmit={submitManual} />
						{error ? <ErrorLine text={error} /> : null}
						<Button label="Connect" variant="primary" size="lg" busy={busy} onPress={submitManual} style={{ marginTop: 8 }} />
					</Animated.View>
				</KeyboardAvoidingView>
			) : (
				<View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 24 }}>
					<View style={{ width: 250, height: 250 }}>
						{(['tl', 'tr', 'bl', 'br'] as const).map(corner => (
							<View key={corner} style={{
								position: 'absolute', width: 46, height: 46, borderColor: '#fff',
								...(corner.includes('t') ? { top: 0, borderTopWidth: 4 } : { bottom: 0, borderBottomWidth: 4 }),
								...(corner.includes('l') ? { left: 0, borderLeftWidth: 4 } : { right: 0, borderRightWidth: 4 }),
								borderTopLeftRadius: corner === 'tl' ? 22 : 0, borderTopRightRadius: corner === 'tr' ? 22 : 0,
								borderBottomLeftRadius: corner === 'bl' ? 22 : 0, borderBottomRightRadius: corner === 'br' ? 22 : 0,
							}} />
						))}
						{busy ? <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}><ActivityIndicator color="#fff" size="large" /></View> : null}
					</View>
					<View style={{ alignItems: 'center', gap: 6, paddingHorizontal: 32 }}>
						<T variant="title3" weight="700" color="#fff">{busy ? 'Connecting…' : 'Scan the pairing code'}</T>
						<T variant="small" color="rgba(255,255,255,0.75)" align="center">In Volt on your computer, run Pair a Phone or Browser… or open Settings › Devices in the browser.</T>
					</View>
					{error ? <View style={{ paddingHorizontal: 24 }}><ErrorLine text={error} light /></View> : null}
				</View>
			)}
		</View>
	);
}

function Field({ label, value, onChangeText, placeholder, mono, large, keyboardType, onSubmit }: {
	readonly label: string;
	readonly value: string;
	readonly onChangeText: (value: string) => void;
	readonly placeholder: string;
	readonly mono?: boolean;
	readonly large?: boolean;
	readonly keyboardType?: 'url' | 'default';
	readonly onSubmit?: () => void;
}) {
	const { p, s } = useTheme();
	return (
		<View style={{ gap: 6 }}>
			<T variant="small" weight="600" color={p.fgSecondary} style={{ marginLeft: 8 }}>{label}</T>
			<TextInput
				value={value}
				onChangeText={onChangeText}
				placeholder={placeholder}
				placeholderTextColor={p.fgQuaternary}
				autoCapitalize={mono ? 'characters' : 'none'}
				autoCorrect={false}
				keyboardType={keyboardType ?? 'default'}
				returnKeyType={onSubmit ? 'go' : 'next'}
				onSubmitEditing={onSubmit}
				selectionColor={p.accent}
				style={{ height: large ? 60 : 54, borderRadius: large ? 20 : 27, paddingHorizontal: 20, backgroundColor: s.segment, color: p.fg, fontSize: large ? 24 : 17, letterSpacing: large ? 4 : 0, fontFamily: mono ? 'Menlo' : undefined, textAlign: large ? 'center' : 'left' }}
			/>
		</View>
	);
}

function ErrorLine({ text, light }: { readonly text: string; readonly light?: boolean }) {
	const { p } = useTheme();
	return (
		<View style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start', paddingHorizontal: 16, paddingVertical: 12, borderRadius: 20, backgroundColor: light ? 'rgba(0,0,0,0.55)' : `${p.danger}1A` }}>
			<Icon name="alertCircle" size={16} color={p.danger} />
			<T variant="small" color={light ? '#fff' : p.fg} style={{ flex: 1 }}>{text}</T>
		</View>
	);
}
