/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Font from 'expo-font';
import { darkPalette, type IVoltPalette, lightPalette, MODE_COLORS, type ComposerMode, voltTheme, type VoltThemeId } from '@volt/client-core';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Platform, useColorScheme } from 'react-native';

/** `system` follows the phone (Volt Dark / Volt Light); otherwise one of the desktop's Volt themes. */
export type ThemePreference = 'system' | VoltThemeId;

const KEY = 'volt.theme';

const SYSTEM_MONO = Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' });

/** Code is set in Geist Mono, the desktop's monospace font, once {@link loadFonts} has it. */
export const FONT: { mono: string } = { mono: SYSTEM_MONO };

/** Loads the bundled fonts; the system's monospace stays if they don't load. Call before the first screen draws. */
export async function loadFonts(): Promise<void> {
	try {
		await Font.loadAsync({ GeistMono: require('../../assets/fonts/GeistMono-Variable.ttf') as number });
		FONT.mono = 'GeistMono';
	} catch {
		FONT.mono = SYSTEM_MONO;
	}
}

/**
 * Material 3 Expressive surfaces, derived from the palette so every Volt theme gets them: the page,
 * the grouped-list segments a step lighter (dark) or white (light), the bottom sheet and the
 * segments on it, the nav bar, and the tonal fill (the accent's tint) for active indicators,
 * picked chips and the main pill button.
 */
export interface ISurfaces {
	readonly page: string;
	readonly segment: string;
	readonly sheet: string;
	readonly sheetSegment: string;
	readonly bar: string;
	readonly tonal: string;
	readonly onTonal: string;
}

function rgb(color: string): readonly [number, number, number] | undefined {
	const m = /^#([0-9a-f]{6})$/i.exec(color);
	if (!m) {
		return undefined;
	}
	const n = parseInt(m[1]!, 16);
	return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** `a` moved `t` of the way to `b` (both #rrggbb; anything else returns `a`). */
export function mix(a: string, b: string, t: number): string {
	const x = rgb(a);
	const y = rgb(b);
	if (!x || !y) {
		return a;
	}
	return `#${x.map((v, i) => Math.round(v + (y[i]! - v) * t).toString(16).padStart(2, '0')).join('')}`;
}

const surfaceCache = new WeakMap<IVoltPalette, ISurfaces>();

export function surfacesOf(p: IVoltPalette): ISurfaces {
	let s = surfaceCache.get(p);
	if (!s) {
		const dark = p.scheme === 'dark';
		const segment = dark ? mix(p.canvas, p.fg, 0.07) : p.surface;
		s = {
			page: p.canvas,
			segment,
			sheet: dark ? mix(p.canvas, p.fg, 0.04) : p.canvas,
			sheetSegment: dark ? mix(p.canvas, p.fg, 0.105) : p.surface,
			bar: dark ? mix(p.canvas, p.fg, 0.045) : mix(p.canvas, '#000000', 0.035),
			tonal: dark ? mix(segment, p.accent, 0.3) : mix(p.surface, p.accent, 0.17),
			onTonal: dark ? mix(p.accent, p.fg, 0.55) : mix(p.accent, '#000000', 0.35),
		};
		surfaceCache.set(p, s);
	}
	return s;
}

/** Where a grouped list sits: on the page, or on a bottom sheet (whose segments are a step lighter). */
export type SurfaceLevel = 'page' | 'sheet';
export const SurfaceLevelContext = createContext<SurfaceLevel>('page');

/** The fill a grouped-list segment takes here (page or sheet), and the surface behind it. */
export function useSurface(): { readonly level: SurfaceLevel; readonly segment: string; readonly behind: string } {
	const { s } = useTheme();
	const level = useContext(SurfaceLevelContext);
	return level === 'sheet' ? { level, segment: s.sheetSegment, behind: s.sheet } : { level, segment: s.segment, behind: s.page };
}

export interface ITheme {
	readonly p: IVoltPalette;
	readonly s: ISurfaces;
	readonly dark: boolean;
	readonly preference: ThemePreference;
	readonly setPreference: (preference: ThemePreference) => void;
	readonly mode: (mode: ComposerMode) => { readonly fg: string; readonly bg: string; readonly send: string; readonly onSend: string };
}

const ThemeContext = createContext<ITheme | undefined>(undefined);

export function ThemeProvider({ children }: { readonly children: ReactNode }) {
	const system = useColorScheme();
	const [preference, setPref] = useState<ThemePreference>('system');
	useEffect(() => {
		void AsyncStorage.getItem(KEY).then(value => {
			if (voltTheme(value)) {
				setPref(value as VoltThemeId);
			}
		});
	}, []);
	const setPreference = useCallback((next: ThemePreference) => {
		setPref(next);
		void AsyncStorage.setItem(KEY, next);
	}, []);
	const p = preference === 'system' ? (system === 'light' ? lightPalette : darkPalette) : voltTheme(preference)?.palette ?? darkPalette;
	const dark = p.scheme === 'dark';
	const value = useMemo<ITheme>(() => {
		return {
			p,
			s: surfacesOf(p),
			dark,
			preference,
			setPreference,
			mode: mode => {
				const c = MODE_COLORS[mode];
				return mode === 'Agent'
					? { fg: p.fg, bg: p.fill, send: p.primary, onSend: p.onPrimary }
					: { fg: c.fg, bg: dark ? c.bg : c.bgLight, send: c.send, onSend: c.onSend };
			},
		};
	}, [p, dark, preference, setPreference]);
	return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ITheme {
	const theme = useContext(ThemeContext);
	if (!theme) {
		throw new Error('useTheme outside ThemeProvider');
	}
	return theme;
}
