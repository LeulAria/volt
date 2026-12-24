/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { errorMessage, type IMcpServerStatus } from '@volt/client-core';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useClient } from '../state/client';
import { useTheme } from '../theme/theme';
import { Button, T } from '../ui/core';
import { Avatar, Group, ListRow } from '../ui/list';
import { Sheet } from '../ui/sheets';

const STATE: Record<IMcpServerStatus['state'], string> = { idle: 'Starts with the next run', connecting: 'Connecting…', ready: 'Connected', error: 'Failed to start' };

/**
 * The MCP servers this chat's agents get (the project's and your own), as the desktop's `@`
 * menu lists them. Tapping one mentions it in the message (`@mcp/name`).
 */
export function McpSheet({ visible, onClose, folder, onMention }: {
	readonly visible: boolean;
	readonly onClose: () => void;
	readonly folder?: string;
	readonly onMention: (server: IMcpServerStatus) => void;
}) {
	const { p } = useTheme();
	const client = useClient();
	const [servers, setServers] = useState<readonly IMcpServerStatus[] | undefined>();
	const [error, setError] = useState<string | undefined>();

	const load = useCallback(() => {
		setError(undefined);
		client.listMcpServers(folder).then(setServers, err => setError(errorMessage(err)));
	}, [client, folder]);

	useEffect(() => {
		if (visible) {
			load();
		}
	}, [visible, load]);

	const tone = (state: IMcpServerStatus['state']) => state === 'ready' ? p.success : state === 'error' ? p.danger : state === 'connecting' ? p.info : p.fgQuaternary;
	const groups = (['project', 'user'] as const).map(scope => ({ scope, items: (servers ?? []).filter(s => s.scope === scope) })).filter(g => g.items.length);

	return (
		<Sheet visible={visible} onClose={onClose} title="MCP servers" subtitle="Tools your agents can call. Tap one to mention it.">
			{servers === undefined && !error ? <View style={{ paddingVertical: 24 }}><ActivityIndicator color={p.fgTertiary} /></View> : null}
			{error ? <T variant="small" color={p.danger} style={{ padding: 12 }}>{error}</T> : null}
			{servers?.length === 0 ? <T variant="small" color={p.fgTertiary} style={{ padding: 12 }}>No MCP servers are set up. Add them in Volt on your computer (Settings › MCP), or in the project's .cursor/mcp.json.</T> : null}
			{groups.map(group => (
				<Group key={group.scope} title={group.scope === 'project' ? 'This project' : 'Yours'}>
					{group.items.map(server => (
						<ListRow key={server.name}
							avatar={<Avatar icon="server" />}
							label={server.name}
							detail={STATE[server.state]}
							right={<View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: tone(server.state) }} />}
							onPress={() => {
								onMention(server);
								onClose();
							}}
						/>
					))}
				</Group>
			))}
			{servers?.length ? (
				<View style={{ alignItems: 'center', paddingTop: 16 }}>
					<Button label="Refresh" icon="refresh" variant="outlined" size="sm" onPress={load} />
				</View>
			) : null}
		</Sheet>
	);
}
