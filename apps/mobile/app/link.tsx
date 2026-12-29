/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { selectProjects, type VoltLink } from '@volt/client-core';
import { type Href, router, Stack, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useCollections, useClient, useOptionalClient, useStatus } from '../src/state/client';
import { activate, useEnvironments } from '../src/state/environments';
import { findPullRoot, holdLink, linkComputer, linkStep, voltLinkParam } from '../src/state/voltLink';
import { useTheme } from '../src/theme/theme';
import { Button, EmptyState, T } from '../src/ui/core';

/**
 * A `volt://` link, on its way to the screen it names: pairs first when the phone doesn't know the
 * computer, switches to that computer, waits for its data, then hands over. What can't open says so.
 */
export default function LinkScreen() {
	const { to64 } = useLocalSearchParams<{ to64?: string }>();
	const link = useMemo(() => voltLinkParam(to64), [to64]);
	return (
		<View style={{ flex: 1, justifyContent: 'center' }}>
			<Stack.Screen options={{ title: '' }} />
			{link ? <LinkTarget key={to64} link={link} /> : <Missing text="This link doesn't open anything in Volt." />}
		</View>
	);
}

function LinkTarget({ link }: { readonly link: VoltLink }) {
	const { catalog } = useEnvironments();
	const client = useOptionalClient();
	const computer = linkComputer(link, catalog);
	useEffect(() => {
		if (computer === 'other' && link.env) {
			void activate(link.env);
		}
	}, [computer, link.env]);

	if (computer === 'unpaired') {
		return (
			<EmptyState
				icon="laptop"
				title="Pair with this computer first"
				body={catalog.environments.length ? 'This link is on a computer your phone isn\'t paired with. Volt opens it once you pair.' : 'Your phone isn\'t paired with Volt yet. Volt opens the link once you pair.'}
				action={<View style={{ gap: 10 }}>
					<Button label="Pair" variant="primary" onPress={() => {
						holdLink(link);
						router.push('/connect');
					}} />
					{catalog.environments.length ? <Button label="Go to Inbox" variant="ghost" onPress={goToInbox} /> : null}
				</View>}
			/>
		);
	}
	// While the phone switches computers, the client is still the other one's.
	return client && computer === 'here' && client.environment.environmentId === (link.env ?? catalog.activeId ?? client.environment.environmentId) ? <Resolve link={link} /> : <Opening />;
}

function Resolve({ link }: { readonly link: VoltLink }) {
	const client = useClient();
	const { live } = useStatus();
	const cols = useCollections(['history', 'projects']);
	const [failed, setFailed] = useState<string | undefined>();
	const step = linkStep(link, cols, live);

	const target = step.kind === 'open' ? JSON.stringify({ pathname: step.pathname, params: step.params }) : undefined;
	useEffect(() => {
		if (target) {
			router.replace(JSON.parse(target) as Href);
		}
	}, [target]);

	const finding = step.kind === 'findPull';
	useEffect(() => {
		if (!finding || link.kind !== 'pr') {
			return;
		}
		let cancelled = false;
		const roots = selectProjects(client.getCollections()).map(project => project.path).filter(Boolean);
		void findPullRoot(link.owner, link.repo, roots, async root => (await client.listPullRequests(root, { state: 'all', limit: 1 }))[0]?.repo).then(root => {
			if (cancelled) {
				return;
			}
			if (root) {
				router.replace({ pathname: '/pull', params: { root, number: String(link.number) } });
			} else {
				setFailed(`No project on that computer uses ${link.owner}/${link.repo}.`);
			}
		});
		return () => {
			cancelled = true;
		};
	}, [client, finding, link]);

	const text = step.kind === 'missing' ? step.text : failed;
	return text ? <Missing text={text} /> : <Opening offline={!live} />;
}

function goToInbox(): void {
	if (router.canDismiss()) {
		router.dismissAll();
	}
	router.replace('/inbox');
}

function Missing({ text }: { readonly text: string }) {
	return <EmptyState icon="link" title={text} action={<Button label="Go to Inbox" onPress={goToInbox} />} />;
}

/** Shown at once; the way out appears only when the computer takes a while to answer. */
function Opening({ offline }: { readonly offline?: boolean }) {
	const { p } = useTheme();
	const [slow, setSlow] = useState(false);
	useEffect(() => {
		const timer = setTimeout(() => setSlow(true), 4000);
		return () => clearTimeout(timer);
	}, []);
	return (
		<View style={{ alignItems: 'center', gap: 16, padding: 32 }}>
			<ActivityIndicator color={p.fgTertiary} />
			{slow ? <T variant="small" color={p.fgTertiary} align="center">{offline ? 'Waiting for your computer. The link opens when it answers.' : 'Looking for it on your computer…'}</T> : null}
			{slow ? <Button label="Go to Inbox" variant="ghost" onPress={goToInbox} /> : null}
		</View>
	);
}
