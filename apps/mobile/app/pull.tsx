/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { errorMessage, type IPullRequestDetail, type IPullRequestFilePatch, type PullRequestMergeMethod, relativeTime } from '@volt/client-core';
import * as Linking from 'expo-linking';
import { Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, RefreshControl, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { InlineDiff } from '../src/chat/Diff';
import { Markdown } from '../src/chat/Markdown';
import { ChecksBadge, PullRequestStatePill } from '../src/git/PullRequestBits';
import { useClient, useOptionalClient } from '../src/state/client';
import { useTheme } from '../src/theme/theme';
import { Button, EmptyState, haptic, Icon, IconButton, Tabs, T, Tap } from '../src/ui/core';
import { ListRow, Segments } from '../src/ui/list';
import { ActionSheet, ConfirmSheet, InputSheet, type ISheetAction } from '../src/ui/sheets';

type Tab = 'conversation' | 'checks' | 'files';

export default function PullScreen() {
	const { root, number } = useLocalSearchParams<{ root: string; number: string }>();
	return useOptionalClient() && root && number ? <Pull root={root} number={Number(number)} /> : null;
}

const MERGE_LABEL: Record<PullRequestMergeMethod, string> = { squash: 'Squash and merge', merge: 'Create a merge commit', rebase: 'Rebase and merge' };

/** One pull request: its state, conversation, checks and files, with Merge, Ready and comments. */
function Pull({ root, number }: { readonly root: string; readonly number: number }) {
	const { p, s } = useTheme();
	const insets = useSafeAreaInsets();
	const client = useClient();
	const [pr, setPr] = useState<IPullRequestDetail | undefined>();
	const [error, setError] = useState<string | undefined>();
	const [tab, setTab] = useState<Tab>('conversation');
	const [files, setFiles] = useState<readonly IPullRequestFilePatch[] | undefined>();
	const [openFile, setOpenFile] = useState<string | undefined>();
	const [mergeSheet, setMergeSheet] = useState(false);
	const [confirmMerge, setConfirmMerge] = useState<PullRequestMergeMethod | undefined>();
	const [commenting, setCommenting] = useState(false);
	const [busy, setBusy] = useState(false);

	const load = useCallback(() => {
		void client.getPullRequest(root, number).then(next => {
			setPr(next);
			setError(undefined);
		}, err => setError(errorMessage(err)));
	}, [client, root, number]);
	useEffect(load, [load]);
	useEffect(() => {
		if (tab === 'files' && !files) {
			void client.pullRequestFiles(root, number).then(setFiles, () => setFiles([]));
		}
	}, [client, files, number, root, tab]);

	const act = async (action: () => Promise<unknown>, done: string) => {
		setBusy(true);
		try {
			await action();
			haptic.success();
			client.toast('success', done);
			load();
		} catch (err) {
			haptic.error();
			client.toast('error', errorMessage(err));
		} finally {
			setBusy(false);
		}
	};

	if (!pr) {
		return error ? <EmptyState icon="alertCircle" title="Couldn't load the pull request" body={error} /> : <ActivityIndicator style={{ marginTop: 60 }} color={p.fgTertiary} />;
	}
	const methods = (['squash', 'merge', 'rebase'] as const).filter(method => pr.mergeOptions[method]);
	const mergeActions: ISheetAction[] = methods.map(method => ({ label: MERGE_LABEL[method], icon: 'branch', onPress: () => setConfirmMerge(method) }));
	const open = pr.state === 'open' || pr.state === 'draft';

	return (
		<View style={{ flex: 1, backgroundColor: p.canvas }}>
			<Stack.Screen options={{ title: `#${pr.number}`, headerRight: () => <IconButton icon="external" label="Open on GitHub" color={p.fg} onPress={() => void Linking.openURL(pr.url)} /> }} />
			<ScrollView refreshControl={<RefreshControl refreshing={false} onRefresh={load} tintColor={p.fgTertiary} />} contentContainerStyle={{ paddingBottom: insets.bottom + 110 }}>
				<View style={{ paddingHorizontal: 16, paddingTop: 8, gap: 10 }}>
					<T variant="footnote" color={p.fgTertiary}>{pr.repo.owner}/{pr.repo.name} #{pr.number}</T>
					<T variant="title2" weight="700" style={{ letterSpacing: -0.3 }}>{pr.title}</T>
					<View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
						<PullRequestStatePill state={pr.state} />
						<T variant="small" color={p.fgTertiary}><T variant="small" weight="600" color={p.fgSecondary}>{pr.author.login}</T> · {relativeTime(pr.updatedAt)}</T>
					</View>
					<View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
						<Icon name="branch" size={13} color={p.fgTertiary} />
						<T variant="footnote" mono color={p.fgSecondary}>{pr.baseRefName} ← {pr.headRefName}</T>
						<T variant="footnote" color={p.diffAddedFg}>+{pr.additions}</T>
						<T variant="footnote" color={p.diffRemovedFg}>-{pr.deletions}</T>
						<T variant="footnote" color={p.fgTertiary}>{pr.changedFiles} {pr.changedFiles === 1 ? 'file' : 'files'}</T>
					</View>
				</View>
				<MergeBox pr={pr} />
				<View style={{ paddingHorizontal: 16, paddingTop: 14 }}>
					<Tabs value={tab} onChange={setTab} options={[{ id: 'conversation', label: 'Conversation' }, { id: 'checks', label: `Checks${pr.checks.total ? ` ${pr.checks.total}` : ''}` }, { id: 'files', label: `Files ${pr.changedFiles}` }]} />
				</View>
				{tab === 'conversation' ? (
					<View style={{ paddingHorizontal: 16, paddingTop: 14, gap: 14 }}>
						<Comment author={pr.author.login} at={pr.createdAt} body={pr.body || '_No description._'} />
						{[...pr.conversation.map(c => ({ id: c.id, author: c.author.login, at: c.createdAt, body: c.body, state: undefined as string | undefined })), ...pr.reviewList.filter(r => r.body || r.state !== 'COMMENTED').map(r => ({ id: r.id, author: r.author.login, at: r.at, body: r.body, state: r.state }))]
							.sort((a, b) => a.at - b.at)
							.map(item => <Comment key={item.id} author={item.author} at={item.at} body={item.body} state={item.state} />)}
						<Button label="Comment" icon="message" onPress={() => setCommenting(true)} />
					</View>
				) : tab === 'checks' ? (
					<View style={{ paddingTop: 14 }}>
						{pr.checkRuns.length ? (
							<Segments>
								{pr.checkRuns.map(run => (
									<ListRow key={`${run.workflow}:${run.name}`}
										icon={run.state === 'success' ? 'checkCircle' : run.state === 'failure' || run.state === 'cancelled' ? 'xCircle' : run.state === 'pending' ? 'circleDashed' : 'circle'}
										iconColor={run.state === 'success' ? p.success : run.state === 'failure' || run.state === 'cancelled' ? p.danger : run.state === 'pending' ? p.warning : p.fgTertiary}
										label={run.name}
										detail={run.workflow || run.summary ? [run.workflow, run.summary].filter(Boolean).join(' · ') : undefined}
										detailLines={1}
										value={run.required ? 'Required' : undefined}
										external={!!run.url}
										onPress={run.url ? () => void Linking.openURL(run.url!) : undefined} />
								))}
							</Segments>
						) : <EmptyState icon="checkCircle" title="No checks" />}
						{pr.checks.failed ? <View style={{ padding: 16 }}><Button label="Re-run failed checks" icon="refresh" busy={busy} onPress={() => void act(() => client.rerunFailedChecks(root, pr.number), 'Checks restarted')} /></View> : null}
					</View>
				) : (
					<View style={{ paddingTop: 14 }}>
						{!files ? <ActivityIndicator style={{ marginTop: 24 }} color={p.fgTertiary} /> : <Segments>{files.map(file => (
							<View key={file.path}>
								<Tap haptics="selection" onPress={() => setOpenFile(openFile === file.path ? undefined : file.path)} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 18, paddingVertical: 14, minHeight: 52 }}>
									<Icon name={openFile === file.path ? 'chevronDown' : 'chevronRight'} size={16} color={p.fgTertiary} />
									<T variant="small" mono numberOfLines={1} ellipsizeMode="head" style={{ flex: 1 }}>{file.path}</T>
									<T variant="footnote" color={p.diffAddedFg}>+{file.additions}</T>
									<T variant="footnote" color={p.diffRemovedFg}>-{file.deletions}</T>
								</Tap>
								{openFile === file.path ? (file.patch ? <InlineDiff diff={`--- a/${file.previousPath ?? file.path}\n+++ b/${file.path}\n${file.patch}`} /> : <T variant="footnote" color={p.fgTertiary} style={{ padding: 16 }}>No text diff (binary or too large).</T>) : null}
							</View>
						))}</Segments>}
					</View>
				)}
			</ScrollView>
			{open && pr.viewerCanMerge ? (
				<View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, flexDirection: 'row', gap: 10, paddingHorizontal: 16, paddingTop: 10, paddingBottom: Math.max(insets.bottom, 12), backgroundColor: s.bar }}>
					{pr.state === 'draft'
						? <Button label="Ready for review" icon="check" variant="primary" size="lg" flex busy={busy} onPress={() => void act(() => client.markPullRequestReady(root, pr.number), 'Ready for review')} />
						: <Button label={pr.readyToMerge ? 'Merge' : pr.mergeable === 'conflicting' ? 'Conflicts' : 'Merge…'} icon="branch" variant={pr.readyToMerge ? 'primary' : 'outlined'} size="lg" flex busy={busy} disabled={pr.mergeable === 'conflicting' || !methods.length} onPress={() => setMergeSheet(true)} />}
				</View>
			) : null}
			<ActionSheet visible={mergeSheet} onClose={() => setMergeSheet(false)} title="Merge pull request" subtitle={pr.readyToMerge ? undefined : 'Checks or reviews are not all green yet.'} actions={mergeActions} />
			<ConfirmSheet visible={!!confirmMerge} onClose={() => setConfirmMerge(undefined)} title={confirmMerge ? `${MERGE_LABEL[confirmMerge]}?` : ''}
				body={`#${pr.number} goes into ${pr.baseRefName}${pr.mergeOptions.deleteBranchOnMerge ? ` and ${pr.headRefName} is deleted` : ''}.`} confirm="Merge"
				onConfirm={() => confirmMerge && void act(() => client.mergePullRequest(root, pr.number, { method: confirmMerge, headOid: pr.headRefOid, deleteBranch: pr.mergeOptions.deleteBranchOnMerge }), `Merged #${pr.number}`)} />
			<InputSheet visible={commenting} onClose={() => setCommenting(false)} title="Comment" placeholder="Leave a comment" confirm="Comment"
				onSubmit={body => body.trim() && void act(() => client.commentOnPullRequest(root, pr.number, body.trim()), 'Comment posted')} />
		</View>
	);
}

/** GitHub's merge box: checks, reviews and whether it can merge. */
function MergeBox({ pr }: { readonly pr: IPullRequestDetail }) {
	const { p } = useTheme();
	if (pr.state === 'merged' || pr.state === 'closed') {
		return null;
	}
	const lines: { icon: 'checkCircle' | 'xCircle' | 'circleDashed' | 'alertCircle'; color: string; text: string }[] = [];
	if (pr.checks.total) {
		lines.push(pr.checks.state === 'success' ? { icon: 'checkCircle', color: p.success, text: 'All checks have passed' }
			: pr.checks.state === 'failure' ? { icon: 'xCircle', color: p.danger, text: `${pr.checks.failed} failing ${pr.checks.failed === 1 ? 'check' : 'checks'}` }
				: { icon: 'circleDashed', color: p.warning, text: `${pr.checks.pending} ${pr.checks.pending === 1 ? 'check' : 'checks'} running` });
	}
	if (pr.reviewDecision) {
		lines.push(pr.reviewDecision === 'approved' ? { icon: 'checkCircle', color: p.success, text: 'Approved' } : pr.reviewDecision === 'changesRequested' ? { icon: 'xCircle', color: p.danger, text: 'Changes requested' } : { icon: 'alertCircle', color: p.warning, text: 'Review required' });
	}
	lines.push(pr.mergeable === 'conflicting' ? { icon: 'xCircle', color: p.danger, text: 'This branch has conflicts' } : pr.readyToMerge ? { icon: 'checkCircle', color: p.success, text: 'Ready to merge' } : { icon: 'alertCircle', color: p.fgTertiary, text: pr.mergeState === 'behind' ? 'Behind the base branch' : pr.mergeState === 'blocked' ? 'Merging is blocked' : 'Not ready to merge yet' });
	return (
		<Segments style={{ marginTop: 16 }}>
			{lines.map((line, i) => (
				<View key={i} style={{ flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 18, minHeight: 56 }}>
					<Icon name={line.icon} size={22} color={line.color} />
					<T weight="500" style={{ fontSize: 16 }}>{line.text}</T>
				</View>
			))}
			{pr.checks.failing.length ? <View style={{ paddingHorizontal: 18, paddingVertical: 12, gap: 4 }}><ChecksBadge checks={pr.checks} /><T variant="small" color={p.fgTertiary} numberOfLines={2}>{pr.checks.failing.join(', ')}</T></View> : null}
		</Segments>
	);
}

function Comment({ author, at, body, state }: { readonly author: string; readonly at: number; readonly body: string; readonly state?: string }) {
	const { p, s } = useTheme();
	return (
		<View style={{ borderRadius: 24, backgroundColor: s.segment, overflow: 'hidden' }}>
			<View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingTop: 14, paddingBottom: 4 }}>
				<View style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: s.tonal, alignItems: 'center', justifyContent: 'center' }}><T variant="small" weight="700" color={s.onTonal}>{author.slice(0, 1).toUpperCase()}</T></View>
				<T variant="small" weight="600">{author}</T>
				{state && state !== 'COMMENTED' ? <T variant="footnote" weight="600" color={state === 'APPROVED' ? p.success : state === 'CHANGES_REQUESTED' ? p.danger : p.fgTertiary}>{state === 'APPROVED' ? 'approved' : state === 'CHANGES_REQUESTED' ? 'requested changes' : state.toLowerCase()}</T> : null}
				<View style={{ flex: 1 }} />
				<T variant="footnote" color={p.fgQuaternary}>{relativeTime(at)}</T>
			</View>
			<View style={{ paddingHorizontal: 16, paddingTop: 4, paddingBottom: 14 }}><Markdown text={body} compact /></View>
		</View>
	);
}
