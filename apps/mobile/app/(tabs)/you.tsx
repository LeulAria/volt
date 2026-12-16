/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { View } from 'react-native';
import Animated from 'react-native-reanimated';
import { useConnectionTone } from '../../src/home/Connection';
import { SettingsBody } from '../../src/settings/Settings';
import { useChatItems, useClient } from '../../src/state/client';
import { useTheme } from '../../src/theme/theme';
import { useReadableInset } from '../../src/ui/adaptive';
import { Icon, T } from '../../src/ui/core';
import { LargeHeader, LargeTitle, useLargeTitleScroll } from '../../src/ui/header';
import { Segment } from '../../src/ui/list';

/** You: the computer this phone follows (the GitHub app's profile header), then every setting. */
export default function You() {
	const { p, s } = useTheme();
	const client = useClient();
	const items = useChatItems();
	const { tone, text } = useConnectionTone();
	const color = tone === 'ok' ? p.success : tone === 'busy' ? p.info : tone === 'warn' ? p.warning : p.danger;
	const working = items.filter(item => item.status === 'working').length;
	const { scroll, onScroll } = useLargeTitleScroll();
	const inset = useReadableInset(true);
	return (
		<View style={{ flex: 1, backgroundColor: p.canvas }}>
			<LargeHeader title="You" scroll={scroll} />
			<Animated.ScrollView onScroll={onScroll} scrollEventThrottle={16} contentContainerStyle={{ paddingBottom: 40, paddingHorizontal: inset }}>
				<LargeTitle title="You" scroll={scroll} />
				<Segment margin style={{ marginTop: 4 }}>
					<View style={{ flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 18, paddingVertical: 18 }}>
						<View style={{ width: 56, height: 56, borderRadius: 18, backgroundColor: s.tonal, alignItems: 'center', justifyContent: 'center' }}>
							<Icon name="laptop" size={28} color={s.onTonal} />
						</View>
						<View style={{ flex: 1, minWidth: 0, gap: 3 }}>
							<T weight="600" numberOfLines={1} style={{ fontSize: 18, lineHeight: 23 }}>{client.environment.label}</T>
							<View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
								<View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: color }} />
								<T variant="small" color={p.fgSecondary} style={{ fontSize: 14 }}>{text}</T>
								<T variant="small" color={p.fgTertiary} style={{ fontSize: 14 }}>· {items.filter(item => !item.archived).length} chats{working ? ` · ${working} working` : ''}</T>
							</View>
						</View>
					</View>
				</Segment>
				<SettingsBody />
			</Animated.ScrollView>
		</View>
	);
}
