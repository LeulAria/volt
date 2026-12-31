/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { VOLT_TICKET_PROVIDERS } from '../../../../../platform/voltTickets/common/voltTickets.js';
import {
	trackerConnectDefaults, trackerConnectForm, trackerConnectMethods, trackerConnectProblem, trackerConnectRequest, trackerHostOf, trackerName, trackerSignInHint,
} from '../../common/agentTrackerConnectForm.js';

suite('Volt tracker connect form', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const ids = (form: { readonly fields: readonly { readonly id: string }[] }) => form.fields.map(field => field.id);

	test('every tracker has a form, a hint and links that are https addresses', () => {
		for (const provider of VOLT_TICKET_PROVIDERS) {
			assert.ok(trackerSignInHint(provider), provider);
			for (const method of trackerConnectMethods(provider, { browserSignIn: true })) {
				const form = trackerConnectForm(provider, method.id, { ...trackerConnectDefaults(provider), host: trackerConnectDefaults(provider).host ?? 'acme.example.com', apiKey: 'a'.repeat(32) }, { browserSignIn: true });
				assert.strictEqual(form.method, method.id, provider);
				assert.ok(form.title.includes(trackerName(provider)), provider);
				// Nothing to type means the form says what happens instead.
				assert.ok(form.fields.length || form.note, `${provider} ${method.id}`);
				for (const target of [form.site, ...form.fields.map(field => field.link)]) {
					if (target) {
						assert.ok(/^https:\/\/[a-z0-9.-]+(\/|$)/.test(target.url), `${provider}: ${target.url}`);
						assert.ok(!target.label.startsWith('http') && !target.label.includes('?'), `${provider}: ${target.label}`);
					}
				}
			}
		}
	});

	test('a tracker with one way in offers no choice; a token is the default where there are several', () => {
		assert.deepStrictEqual(trackerConnectMethods('sentry').map(method => method.id), ['token']);
		assert.deepStrictEqual(trackerConnectMethods('linear').map(method => method.id), ['token']);
		assert.deepStrictEqual(trackerConnectMethods('linear', { browserSignIn: true }).map(method => method.id), ['oauth', 'token']);
		assert.deepStrictEqual(trackerConnectMethods('github').map(method => method.id), ['cli', 'token']);
		assert.deepStrictEqual(trackerConnectMethods('gitlab', { browserSignIn: true }).map(method => method.id), ['oauth', 'token', 'cli']);
		// A method the tracker does not have falls back to its first.
		assert.strictEqual(trackerConnectForm('asana', 'cli', {}).method, 'token');
	});

	test('what people paste for a site becomes its host', () => {
		assert.strictEqual(trackerHostOf(' https://Acme.atlassian.net/jira/software/projects/WEB/boards/1?x=1 '), 'acme.atlassian.net');
		assert.strictEqual(trackerHostOf('git.acme.dev:8443/dashboard'), 'git.acme.dev:8443');
		assert.strictEqual(trackerHostOf('acme.youtrack.cloud'), 'acme.youtrack.cloud');
	});

	test('Jira: a cloud site asks for email and API token, a server of one\'s own for a personal access token', () => {
		const empty = trackerConnectForm('jira', undefined, {});
		assert.deepStrictEqual(ids(empty), ['host', 'email', 'token']);
		assert.strictEqual(empty.site, undefined);

		const cloud = trackerConnectForm('jira', undefined, { host: 'https://acme.atlassian.net/browse/WEB-1' });
		assert.deepStrictEqual(ids(cloud), ['host', 'email', 'token']);
		assert.deepStrictEqual(cloud.site, { label: 'acme.atlassian.net', url: 'https://acme.atlassian.net' });
		assert.strictEqual(cloud.fields[2].link?.url, 'https://id.atlassian.com/manage-profile/security/api-tokens');
		assert.deepStrictEqual(trackerConnectRequest(cloud, { host: 'https://acme.atlassian.net/browse/WEB-1', email: ' maya@acme.com ', token: ' t0ken ' }),
			{ provider: 'jira', auth: 'token', host: 'acme.atlassian.net', token: 't0ken', email: 'maya@acme.com' });

		const server = trackerConnectForm('jira', undefined, { host: 'jira.acme.dev' });
		assert.deepStrictEqual(ids(server), ['host', 'token']);
		assert.ok(server.fields[1].link?.url.startsWith('https://jira.acme.dev/secure/ViewProfile.jspa'));
		// An email typed before the site was known is not sent to a server that has no use for it.
		assert.deepStrictEqual(trackerConnectRequest(server, { host: 'jira.acme.dev', email: 'maya@acme.com', token: 'pat' }), { provider: 'jira', auth: 'token', host: 'jira.acme.dev', token: 'pat' });
	});

	test('GitHub: the command line login types nothing; a token names its server and links to that server', () => {
		const cli = trackerConnectForm('github', undefined, trackerConnectDefaults('github'));
		assert.strictEqual(cli.method, 'cli');
		assert.deepStrictEqual(ids(cli), []);
		assert.ok(cli.note);
		assert.deepStrictEqual(trackerConnectRequest(cli, { host: 'github.com', token: 'left over' }), { provider: 'github', auth: 'cli' });
		assert.ok(trackerConnectForm('github', 'cli', {}, { cliAccount: 'maya' }).note?.includes('maya'));

		const token = trackerConnectForm('github', 'token', { host: 'github.acme.dev' });
		assert.deepStrictEqual(ids(token), ['host', 'token']);
		assert.strictEqual(token.fields[1].link?.url, 'https://github.acme.dev/settings/tokens/new?scopes=repo&description=Volt');
		assert.strictEqual(token.fields[1].link?.label, 'github.acme.dev/settings/tokens');
		assert.deepStrictEqual(trackerConnectRequest(token, { host: 'github.acme.dev', token: 'ghp_x' }), { provider: 'github', auth: 'token', host: 'github.acme.dev', token: 'ghp_x' });
	});

	test('GitLab: every way in names the server; a browser sign-in is no request', () => {
		const cli = trackerConnectForm('gitlab', 'cli', { host: 'gitlab.acme.dev' });
		assert.deepStrictEqual(ids(cli), ['host']);
		assert.deepStrictEqual(trackerConnectRequest(cli, { host: 'gitlab.acme.dev' }), { provider: 'gitlab', auth: 'cli', host: 'gitlab.acme.dev' });

		const browser = trackerConnectForm('gitlab', 'oauth', { host: 'gitlab.com' }, { browserSignIn: true });
		assert.strictEqual(browser.method, 'oauth');
		assert.ok(browser.note);
		assert.strictEqual(trackerConnectRequest(browser, { host: 'gitlab.com' }), undefined);
		// Without an app registered, the browser is not offered and the form is the token's.
		assert.strictEqual(trackerConnectForm('gitlab', 'oauth', { host: 'gitlab.com' }).method, 'token');
	});

	test('Trello: the token page needs the API key, so its link waits for one', () => {
		const before = trackerConnectForm('trello', undefined, { apiKey: 'not a key' });
		assert.strictEqual(before.fields[1].link, undefined);
		assert.ok(before.fields[1].hint);

		const key = '0123456789abcdef0123456789abcdef';
		const after = trackerConnectForm('trello', undefined, { apiKey: ` ${key} ` });
		assert.strictEqual(after.fields[1].link?.url, `https://trello.com/1/authorize?expiration=never&name=Volt&scope=read,write&response_type=token&key=${key}`);
		assert.deepStrictEqual(trackerConnectRequest(after, { apiKey: key, token: 'tok' }), { provider: 'trello', auth: 'token', token: 'tok', apiKey: key });
	});

	test('Sentry, YouTrack and Merge: the server decides where the token page is', () => {
		const sentry = trackerConnectForm('sentry', undefined, trackerConnectDefaults('sentry'));
		assert.strictEqual(sentry.fields[1].link?.url, 'https://sentry.io/settings/account/api/auth-tokens/');
		assert.strictEqual(trackerConnectForm('sentry', undefined, { host: 'sentry.acme.dev' }).fields[1].link?.url, 'https://sentry.acme.dev/settings/account/api/auth-tokens/');
		assert.deepStrictEqual(trackerConnectRequest(sentry, { host: 'sentry.io', token: 'sntryu_x' }), { provider: 'sentry', auth: 'token', host: 'sentry.io', token: 'sntryu_x' });

		const unknown = trackerConnectForm('youtrack', undefined, {});
		assert.strictEqual(unknown.site, undefined);
		assert.strictEqual(unknown.fields[1].link, undefined);
		assert.strictEqual(trackerConnectForm('youtrack', undefined, { host: 'acme.youtrack.cloud' }).fields[1].link?.url, 'https://acme.youtrack.cloud/users/me');
		// JetBrains' older cloud keeps YouTrack under /youtrack.
		assert.strictEqual(trackerConnectForm('youtrack', undefined, { host: 'acme.myjetbrains.com' }).fields[1].link?.url, 'https://acme.myjetbrains.com/youtrack/users/me');

		const merge = trackerConnectForm('merge', undefined, trackerConnectDefaults('merge'));
		assert.deepStrictEqual(ids(merge), ['host', 'token', 'accountToken']);
		assert.deepStrictEqual(trackerConnectRequest(merge, { host: 'api-eu.merge.dev', token: 'key', accountToken: 'acct' }), { provider: 'merge', auth: 'token', host: 'api-eu.merge.dev', token: 'key', accountToken: 'acct' });
	});

	test('one-server trackers ask only for the token', () => {
		for (const provider of ['asana', 'clickup', 'shortcut'] as const) {
			const form = trackerConnectForm(provider, undefined, trackerConnectDefaults(provider));
			assert.deepStrictEqual(ids(form), ['token'], provider);
			assert.ok(form.fields[0].secret && form.fields[0].link, provider);
			assert.deepStrictEqual(trackerConnectRequest(form, { token: 'tok' }), { provider, auth: 'token', token: 'tok' });
		}
		const linear = trackerConnectForm('linear', undefined, {});
		assert.deepStrictEqual(ids(linear), ['token']);
		assert.strictEqual(linear.fields[0].link?.url, 'https://linear.app/settings/account/security');
	});

	test('the first box that is empty or wrong is the problem', () => {
		const form = trackerConnectForm('jira', undefined, {});
		assert.strictEqual(trackerConnectProblem(form, {})?.field, 'host');
		assert.strictEqual(trackerConnectProblem(form, { host: 'not a host!' })?.field, 'host');
		assert.strictEqual(trackerConnectProblem(form, { host: 'acme.atlassian.net' })?.field, 'email');
		assert.strictEqual(trackerConnectProblem(form, { host: 'acme.atlassian.net', email: 'maya' })?.field, 'email');
		assert.strictEqual(trackerConnectProblem(form, { host: 'acme.atlassian.net', email: 'maya@acme.com', token: '  ' })?.field, 'token');
		assert.strictEqual(trackerConnectProblem(form, { host: 'acme.atlassian.net', email: 'maya@acme.com', token: 'x' }), undefined);
		// Nothing to type, nothing to get wrong.
		assert.strictEqual(trackerConnectProblem(trackerConnectForm('github', 'cli', {}), {}), undefined);
	});
});
