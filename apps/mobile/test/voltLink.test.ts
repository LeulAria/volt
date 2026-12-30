/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildVoltLink, buildVoltOpenUrl, parseVoltLink, parseVoltOpenUrl, type VoltLink } from '@volt/client-core';
import { findPullRoot, holdLink, linkComputer, linkStep, takeHeldLink, voltLinkHref, voltLinkParam } from '../src/state/voltLink';

const fixture = JSON.parse(readFileSync(fileURLToPath(new URL('../../../src/vs/platform/voltLinks/test/common/voltLinks.fixture.json', import.meta.url).href), 'utf8')) as {
	readonly valid: readonly { readonly href: string; readonly link: VoltLink }[];
	readonly invalid: readonly string[];
};

/** The link a deep link hands to the link screen. */
const received = (url: string) => {
	const href = voltLinkHref(url);
	return href === undefined ? undefined : voltLinkParam(new URLSearchParams(href.split('?')[1]).get('to64') ?? undefined);
};

test('the shared fixture: valid links', () => {
	assert.ok(fixture.valid.length > 0);
	for (const { href, link } of fixture.valid) {
		assert.deepEqual(parseVoltLink(href), link, href);
		assert.deepEqual(parseVoltLink(buildVoltLink(link)), link, href);
		assert.deepEqual(received(buildVoltLink(link)), link, href);
		assert.deepEqual(received(buildVoltOpenUrl(link)), link, href);
	}
});

test('the shared fixture: refused links', () => {
	assert.ok(fixture.invalid.length > 0);
	for (const href of fixture.invalid) {
		const page = `https://getvolt.dev/open#${encodeURIComponent(href)}`;
		assert.equal(parseVoltLink(href), undefined, href);
		assert.equal(parseVoltOpenUrl(page), undefined, href);
		assert.equal(received(href), undefined, href);
		assert.equal(voltLinkHref(page), '/link', href);
	}
});

test('other deep links keep their routes', () => {
	for (const url of ['volt://', 'volt://settings', 'volt://chat/new', 'volt://chat/agent-1?action=stop', 'volt://pair?url=https%3A%2F%2F10.0.0.2%2Fpair%23code%3DABCD', 'https://getvolt.dev/opening', 'https://getvolt.dev/docs', 'https://example.com/open#volt%3A%2F%2Finbox']) {
		assert.equal(voltLinkHref(url), undefined, url);
	}
	// The older file route took any path on the computer; a link can't.
	assert.equal(voltLinkHref('volt://file?path=/etc/hosts'), '/link');
	assert.deepEqual(received('volt://chat/a1?env=mac'), { kind: 'session', id: 'a1', env: 'mac' });
});

test('which computer a link is on', () => {
	const computers = { environments: [{ environmentId: 'mac' }, { environmentId: 'mini' }], activeId: 'mac' };
	const on = (env?: string) => linkComputer({ kind: 'inbox', env }, computers);
	assert.deepEqual([on(), on('mac'), on('mini'), on('other')], ['here', 'here', 'other', 'unpaired']);
	assert.equal(linkComputer({ kind: 'inbox' }, { environments: [] }), 'unpaired');
});

const cols = {
	history: {
		plain: { id: 'plain', workspaceFolder: '/w/volt' },
		tree: { id: 'tree', workspaceFolder: '/w/volt', worktreePath: '/trees/t1' },
	},
	projects: {
		'project:p1': { id: 'p1', root: { scheme: 'file', path: '/w/volt' }, displayName: 'Volt' },
		'project:p2': { id: 'p2', root: { scheme: 'file', path: '/w/site' }, displayName: 'Site' },
	},
};

test('where a link leads', () => {
	const step = (href: string, live = true) => linkStep(parseVoltLink(href)!, cols, live);
	assert.deepEqual(step('volt://session/plain?turn=t1', false), { kind: 'open', pathname: '/chat/[id]', params: { id: 'plain' } });
	assert.deepEqual(step('volt://inbox'), { kind: 'open', pathname: '/inbox' });
	assert.deepEqual(step('volt://project/p2'), { kind: 'open', pathname: '/project/[id]', params: { id: 'p2' } });
	assert.deepEqual(step('volt://file/src/a.ts?project=p2#L12-L20'), { kind: 'open', pathname: '/file', params: { path: '/w/site/src/a.ts', line: '12' } });
	assert.deepEqual(step('volt://file/src/a.ts?project=p1&chat=tree'), { kind: 'open', pathname: '/file', params: { path: '/trees/t1/src/a.ts' } });
	assert.deepEqual(step('volt://pr/volt/app/7'), { kind: 'findPull', owner: 'volt', repo: 'app', number: 7 });
});

test('what is absent waits for the computer, then is gone', () => {
	for (const href of ['volt://session/gone', 'volt://project/gone', 'volt://file/a.ts?project=gone', 'volt://file/a.ts']) {
		const link = parseVoltLink(href)!;
		assert.equal(linkStep(link, cols, false).kind, 'wait', href);
		assert.equal(linkStep(link, cols, true).kind, 'missing', href);
	}
	for (const href of ['volt://artifact/a1', 'volt://ticket/linear/ENG-1', 'volt://note/n1', 'volt://automation/a1', 'volt://memory/m', 'volt://skill/s']) {
		assert.equal(linkStep(parseVoltLink(href)!, cols, false).kind, 'missing', href);
	}
});

test('finds the project of a pull request', async () => {
	const repos: Record<string, { owner: string; name: string } | undefined> = { '/a': undefined, '/c': { owner: 'Volt', name: 'App' } };
	const repoOf = async (root: string) => {
		if (root === '/b') {
			throw new Error('not a repository');
		}
		return repos[root];
	};
	assert.equal(await findPullRoot('volt', 'app', ['/a', '/b', '/x', '/c'], repoOf), '/c');
	assert.equal(await findPullRoot('volt', 'other', ['/a', '/b', '/c'], repoOf), undefined);
});

test('a link held for pairing is used once, and not much later', () => {
	const link: VoltLink = { kind: 'session', id: 'a1', env: 'mac' };
	holdLink(link, 1000);
	assert.equal(takeHeldLink(2000), voltLinkHref(buildVoltLink(link)));
	assert.equal(takeHeldLink(2000), undefined);
	holdLink(link, 1000);
	assert.equal(takeHeldLink(1000 + 11 * 60_000), undefined);
});
