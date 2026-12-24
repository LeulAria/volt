/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import assert from 'assert';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Event } from '../../../../../base/common/event.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IGitHubAccountClient } from '../../../../../platform/github/common/account/account.js';
import { IGitHubAnonymousClient } from '../../../../../platform/github/common/anonymous/anonymous.js';
import { GitHubAuthorizationContext } from '../../../../../platform/github/common/githubTypes.js';
import { ISharedProcessGitHubService } from '../../../../../platform/github/common/remote/ipc.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { NullTelemetryService } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { IAuthenticationService } from '../../../authentication/common/authentication.js';
import { NativeWorkbenchGitHubService } from '../../electron-browser/githubService.js';

suite('Native workbench GitHub API clients', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const cancellationToken = () => CancellationToken.None;

	function setup() {
		const requests: GitHubAuthorizationContext[] = [];
		const anonymousSignals: CancellationToken[] = [];
		let authenticationLookups = 0;
		let disposed = 0;
		const client = new class extends mock<IGitHubAccountClient>() {
			override dispose(): void { disposed++; }
		}();
		const anonymousClient = new class extends mock<IGitHubAnonymousClient>() {
			override dispose(): void { disposed++; }
		}();
		const pending = new DeferredPromise<IGitHubAccountClient>();
		const started = new DeferredPromise<void>();
		let delayed = false;
		const configuration = new TestConfigurationService({});
		store.add(configuration.onDidChangeConfigurationEmitter);
		const service = store.add(new NativeWorkbenchGitHubService(
			new class extends mock<IAuthenticationService>() {
				override readonly onDidChangeSessions = Event.None;
				override async getSessions(_provider: string, _scopes: readonly string[], options?: { silent?: boolean }) {
					authenticationLookups++;
					assert.deepStrictEqual(options, { silent: true });
					return [
						{ id: 'default', account: { id: 'account', label: 'Account' }, scopes: ['user:email'], accessToken: 'never-forwarded' },
						{ id: 'repo', account: { id: 'account', label: 'Account' }, scopes: ['repo'], accessToken: 'never-forwarded' },
						{ id: 'other', account: { id: 'other', label: 'Other' }, scopes: ['repo'], accessToken: 'never-forwarded' },
					];
				}
			}(),
			new NullLogService(), NullTelemetryService,
			new class extends mock<IProductService>() { override readonly applicationName = 'test'; override readonly version = '1'; }(),
			configuration,
			new class extends mock<ISharedProcessGitHubService>() {
				override async acquireAnonymousClient(cancellationToken: CancellationToken) {
					CancellationToken.throwIfCanceled(cancellationToken);
					anonymousSignals.push(cancellationToken);
					return anonymousClient;
				}
				override async acquireClient(authorization: GitHubAuthorizationContext) {
					requests.push(authorization);
					void started.complete();
					return delayed ? pending.p : client;
				}
			}(),
		));
		return {
			service, client, requests, pending, started, anonymousClient, anonymousSignals,
			delay: () => { delayed = true; }, disposed: () => disposed, authenticationLookups: () => authenticationLookups,
		};
	}

	test('forwards anonymous acquisition to IPC without resolving an account', async () => {
		const { service, anonymousClient, anonymousSignals, requests, authenticationLookups, disposed } = setup();
		const acquisitionSignal = cancellationToken();
		const client = await service.acquireAnonymousApiClient(acquisitionSignal);
		client.dispose();
		assert.deepStrictEqual({
			remoteClient: client === anonymousClient, cancellationToken: anonymousSignals[0] === acquisitionSignal,
			acquisitions: anonymousSignals.length, requests, authenticationLookups: authenticationLookups(), disposed: disposed(),
		}, { remoteClient: true, cancellationToken: true, acquisitions: 1, requests: [], authenticationLookups: 0, disposed: 1 });
	});

	test('forwards an explicitly selected session through IPC without choosing the default account', async () => {
		const { service, requests, client } = setup();
		const result = await service.acquireAccountApiClient('github', {
			id: 'other', account: { id: 'other', label: 'Other' }, scopes: ['repo'], accessToken: 'never-forwarded',
		}, cancellationToken());
		assert.deepStrictEqual({ sameClient: result === client, requests }, {
			sameClient: true, requests: [{ providerId: 'github', sessionId: 'other', accountId: 'other', scopes: ['repo'], authorizationServer: undefined }],
		});
		result.dispose();
	});

	test('disposes an explicit shared-process lease that arrives after cancellation', async () => {
		const { service, client, delay, pending, started, disposed } = setup();
		delay();
		const controller = store.add(new CancellationTokenSource());
		const rejected = assert.rejects(service.acquireAccountApiClient('github', {
			id: 'other', account: { id: 'other', label: 'Other' }, scopes: ['repo'], accessToken: 'never-forwarded',
		}, controller.token));
		await started.p;
		controller.cancel();
		await pending.complete(client);
		await rejected;
		assert.strictEqual(disposed(), 1);
	});

});
