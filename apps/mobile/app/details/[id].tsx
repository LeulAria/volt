/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import {
	ACCESS_MODES, compactNumber, DEFAULT_ACCESS_MODE, duration, firstLine, historyOf, modelLabel, projectOf, runtimeOf, sessionsOf, shortPath, tasksOf, threadsOf, uriPath
} from '@volt/client-core';
import { router, useLocalSearchParams } from 'expo-router';
import { type ReactNode, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { chatActions } from '../../src/home/chatActions';
import { useClient, useCollections, useOptionalClient, useTranscript } from '../../src/state/client';
import { SurfaceLevelContext, useTheme } from '../../src/theme/theme';
import { haptic, Icon, IconButton, IconCircleButton, StatusIcon, T, Tap } from '../../src/ui/core';
import { Group, ListRow, SectionTitle } from '../../src/ui/list';
import { ConfirmSheet, InputSheet, SheetActions } from '../../src/ui/sheets';

export default function DetailsScreen() {
	const { id } = useLocalSearchParams<{ id: string }>();
	const client = useOptionalClient();
	if (!client || !id) {
		return null;
	}
	return <Details chatId={id} />;
}

/** A titled group of segments, one per child. */
function Section({ title, children }: { readonly title: string; readonly children: ReactNode }) {
	return <Group title={title}>{children}</Group>;
}

function Line({ icon, label, value, mono }: { readonly icon: Parameters<typeof Icon>[0]['name']; readonly label: string; readonly value?: string; readonly mono?: boolean }) {
	const { p } = useTheme();
	return (
		<View style={{ flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 18, minHeight: 56 }}>
			<Icon name={icon} size={22} color={p.fgSecondary} />
			<T weight="500" style={{ fontSize: 16 }}>{label}</T>
			<T variant={mono ? 'small' : 'body'} mono={mono} color={p.fgTertiary} numberOfLines={1} style={{ flex: 1, textAlign: 'right', fontSize: mono ? 13 : 15 }}>{value ?? ''}</T>
		</View>
	);
}

function Details({ chatId }: { readonly chatId: string }) {
	const { p, s } = useTheme();
	const insets = useSafeAreaInsets();
	const client = useClient();
	const cols = useCollections(['history', 'orch.threads', 'orch.tasks', 'sessions', 'projects', 'runtime']);
	const transcript = useTranscript(chatId);
	const meta = historyOf(cols)[chatId];
	const thread = threadsOf(cols)[chatId];
	const session = sessionsOf(cols)[chatId];
	const runtime = runtimeOf(cols);
	const project = projectOf(cols, chatId);
	const tasks = Object.values(tasksOf(cols)).filter(task => task?.parentId === chatId).sort((a, b) => (b.createdAt ?? b.startedAt ?? 0) - (a.createdAt ?? a.startedAt ?? 0));
	const access = ACCESS_MODES.find(a => a.id === (session?.accessMode ?? runtime.accessMode ?? DEFAULT_ACCESS_MODE)) ?? ACCESS_MODES[0];
	const folder = session?.worktreePath ?? session?.workingFolder ?? meta?.workspaceFolder ?? uriPath(project?.root);
	const [renaming, setRenaming] = useState(false);
	const [deleting, setDeleting] = useState(false);
	const used = transcript?.contextUsed;
	const windowSize = transcript?.contextWindow;

	return (
		<SurfaceLevelContext.Provider value="sheet">
		<View style={{ flex: 1, backgroundColor: s.sheet }}>
			{/* A solid header the list can't run under (the sheet's own scroll adjustments slid it beneath the title). */}
			<View style={{ alignItems: 'center', paddingTop: 10, backgroundColor: s.sheet }}>
				<View style={{ width: 32, height: 4, borderRadius: 2, backgroundColor: p.fgQuaternary }} />
			</View>
			<View style={{ flexDirection: 'row', alignItems: 'flex-start', paddingLeft: 20, paddingRight: 14, paddingTop: 10, paddingBottom: 6, gap: 10, backgroundColor: s.sheet, zIndex: 1 }}>
				<View style={{ flex: 1, minWidth: 0, paddingTop: 2 }}>
					<T weight="600" numberOfLines={2} style={{ fontSize: 20, lineHeight: 26, letterSpacing: -0.2 }}>{meta?.title || 'Chat'}</T>
					{project?.displayName || meta?.workspaceLabel ? <T variant="small" color={p.fgTertiary} style={{ fontSize: 14, marginTop: 2 }}>{project?.displayName ?? meta?.workspaceLabel}</T> : null}
				</View>
				<IconCircleButton icon="close" label="Close" color={p.fgSecondary} fill={s.sheetSegment} onPress={() => router.back()} />
			</View>
			<ScrollView style={{ flex: 1 }} contentInsetAdjustmentBehavior="never" automaticallyAdjustContentInsets={false} contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: insets.bottom + 24 }}>
				<Section title="Chat">
					<Line icon="cpu" label="Model" value={modelLabel(runtime, session?.providerRef ?? thread?.modelRef)} />
					{folder ? <Line icon="folder" label="Folder" value={shortPath(folder, 34)} mono /> : null}
					{session?.worktreeBranch ?? meta?.worktreeBranch ? <Line icon="branch" label="Branch" value={session?.worktreeBranch ?? meta?.worktreeBranch} mono /> : null}
					{used && windowSize ? (
						<View style={{ paddingHorizontal: 18, paddingVertical: 16, gap: 10 }}>
							<View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
								<T weight="500" style={{ fontSize: 16 }}>Context</T>
								<T variant="small" color={p.fgTertiary} style={{ fontSize: 14 }}>{compactNumber(used)} / {compactNumber(windowSize)}</T>
							</View>
							<View style={{ height: 8, borderRadius: 4, backgroundColor: p.fillStrong, overflow: 'hidden' }}>
								<View style={{ width: `${Math.min(100, (used / windowSize) * 100)}%`, height: 8, borderRadius: 4, backgroundColor: used / windowSize > 0.85 ? p.warning : p.accent }} />
							</View>
						</View>
					) : null}
				</Section>

				<Section title="Work">
					<ListRow icon="fileDiff" label="Changes" chevron onPress={() => {
						router.back();
						router.push({ pathname: '/changes/[id]', params: { id: chatId } });
					}} />
					{folder ? (
						<ListRow icon="folder" label="Files" chevron onPress={() => {
							router.back();
							router.push({ pathname: '/files', params: { root: folder, dir: folder, ...(project?.displayName ? { name: project.displayName } : {}) } });
						}} />
					) : null}
				</Section>

				<Section title="Access">
					{ACCESS_MODES.map(mode => (
						<ListRow key={mode.id} icon={mode.id === 'supervised' ? 'shieldCheck' : mode.id === 'full-access' ? 'zap' : 'shield'} iconColor={mode.id === access.id ? p.fg : p.fgTertiary}
							label={mode.label} detail={mode.description} checked={mode.id === access.id} onPress={() => void client.setAccessMode(mode.id, chatId)} />
					))}
				</Section>

				{thread?.queue.length ? (
					<Section title={`Queue · ${thread.queue.length}`}>
						{thread.queue.map(item => (
							<View key={item.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 18, paddingRight: 8, minHeight: 56 }}>
								<T numberOfLines={2} style={{ flex: 1, fontSize: 15 }}>{firstLine(item.prompt.text, 160)}</T>
								<IconButton icon="arrowUp" label="Send now" onPress={() => void client.sendQueuedNow(chatId, item.id)} />
								<IconButton icon="close" label="Remove" onPress={() => void client.removeQueued(chatId, item.id)} />
							</View>
						))}
					</Section>
				) : null}

				{tasks.length ? (
					<Section title={`Subagents · ${tasks.length}`}>
						{tasks.slice(0, 24).map(task => {
							const live = task.state === 'running' || task.state === 'queued' || task.state === 'waiting';
							return (
								<Tap key={task.id} disabled={!task.childId} onPress={() => task.childId && router.push({ pathname: '/chat/[id]', params: { id: task.childId } })} style={{ flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 18, paddingVertical: 14, minHeight: 56 }}>
									<View style={{ width: 24, alignItems: 'center' }}><StatusIcon size={18} status={task.state === 'running' ? 'working' : task.state === 'waiting' ? 'question' : task.state === 'failed' ? 'failed' : task.state === 'queued' ? 'queued' : task.state === 'cancelled' || task.state === 'interrupted' ? 'stopped' : 'unread'} /></View>
									<View style={{ flex: 1 }}>
										<T weight="600" numberOfLines={1} style={{ fontSize: 16, lineHeight: 21 }}>{task.title}</T>
										<T variant="small" color={p.fgTertiary} numberOfLines={1} style={{ fontSize: 14 }}>
											{live && task.activity ? task.activity : task.state}
											{task.startedAt && task.endedAt ? ` · ${duration(task.endedAt - task.startedAt)}` : ''}
											{task.modelLabel ? ` · ${task.modelLabel}` : ''}
										</T>
									</View>
									{live ? <IconButton icon="stop" label="Stop subagent" size={16} haptics="medium" onPress={() => void client.cancelTask(task.id)} /> : task.childId ? <Icon name="chevronRight" size={18} color={p.fgTertiary} /> : null}
								</Tap>
							);
						})}
					</Section>
				) : null}

				{meta ? (
					<View>
						<SectionTitle title="Actions" />
						<SheetActions onDone={() => haptic.selection()} actions={chatActions(client, { id: chatId, pinned: !!meta.pinned, unread: !!meta.unread, settled: !!meta.settled, snoozed: !!meta.snoozed, archived: !!meta.archived }, {
							rename: () => setRenaming(true),
							remove: () => setDeleting(true),
						})} />
					</View>
				) : null}
			</ScrollView>
			<InputSheet visible={renaming} onClose={() => setRenaming(false)} title="Rename chat" initial={meta?.title} onSubmit={title => void client.rename(chatId, title)} />
			<ConfirmSheet visible={deleting} onClose={() => setDeleting(false)} title="Delete this chat?" body="Its transcript is removed from Volt on your computer. This can't be undone." confirm="Delete" destructive onConfirm={() => {
				void client.deleteChat(chatId);
				if (router.canDismiss()) {
					router.dismissAll();
				}
			}} />
		</View>
		</SurfaceLevelContext.Provider>
	);
}
