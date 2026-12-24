/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { StyleSheet, TextInput, View } from 'react-native';
import { useSurface, useTheme } from '../theme/theme';
import { Icon, IconButton } from './core';

/**
 * Material 3's search bar: a pill in the grouped lists' fill with the glass, the text and a clear
 * button once there is text. `inset` is its distance from the container's sides.
 */
export function SearchField({ value, onChange, placeholder, autoFocus, inset = 16 }: {
	readonly value: string;
	readonly onChange: (value: string) => void;
	readonly placeholder: string;
	readonly autoFocus?: boolean;
	/** Space between the pill and the container's sides. */
	readonly inset?: number;
	/** @deprecated The pill has no hairline to pull out; kept so callers compile. */
	readonly bleed?: number;
}) {
	const { p } = useTheme();
	const surface = useSurface();
	return (
		<View style={[styles.pill, { marginHorizontal: inset, backgroundColor: surface.segment }]}>
			<Icon name="search" size={20} color={p.fgSecondary} />
			<TextInput
				value={value}
				onChangeText={onChange}
				placeholder={placeholder}
				placeholderTextColor={p.fgTertiary}
				autoFocus={autoFocus}
				autoCapitalize="none"
				autoCorrect={false}
				keyboardAppearance={p.scheme}
				selectionColor={p.accent}
				returnKeyType="search"
				style={[styles.input, { color: p.fg }]}
			/>
			{value ? <IconButton icon="close" size={18} label="Clear" onPress={() => onChange('')} style={styles.clear} /> : null}
		</View>
	);
}

const styles = StyleSheet.create({
	pill: { flexDirection: 'row', alignItems: 'center', gap: 12, height: 52, borderRadius: 26, paddingLeft: 18, paddingRight: 6 },
	input: { flex: 1, fontSize: 16, paddingVertical: 0, height: 52 },
	clear: { width: 40, height: 40, borderRadius: 20 },
});
