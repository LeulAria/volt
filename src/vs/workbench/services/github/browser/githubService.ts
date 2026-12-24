/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { cancelOnDispose, CancellationToken } from '../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Event } from '../../../../base/common/event.js';
import { DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { isWeb } from '../../../../base/common/platform.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { withGitHubCredentialDeadline } from '../../../../platform/github/common/githubCredentialService.js';
import { createGitHubClientMetadata } from '../../../../platform/github/common/githubRequestMetadata.js';
import { GitHubService, IGitHubRequestProviderScope } from '../../../../platform/github/common/githubService.js';
import { IGitHubAccountClient } from '../../../../platform/github/common/account/account.js';
import { AccountClient } from '../../../../platform/github/common/account/accountClient.js';
import { IGitHubAnonymousClient } from '../../../../platform/github/common/anonymous/anonymous.js';
import { GitHubClientOptions, GitHubRequestError } from '../../../../platform/github/common/githubTypes.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { ITelemetryService, TELEMETRY_CRASH_REPORTER_SETTING_ID, TELEMETRY_OLD_SETTING_ID, TELEMETRY_SETTING_ID } from '../../../../platform/telemetry/common/telemetry.js';
import { getTelemetryLevel } from '../../../../platform/telemetry/common/telemetryUtils.js';
import { AuthenticationSession, IAuthenticationService } from '../../authentication/common/authentication.js';
import { IWorkbenchGitHubService, toGitHubAuthorizationContext } from '../common/githubService.js';
import { WorkbenchGitHubCredentialProvider } from './githubCredentialProvider.js';

export class WorkbenchGitHubService extends GitHubService implements IWorkbenchGitHubService {

	private readonly _credentialProvider: WorkbenchGitHubCredentialProvider;
	private readonly _apiScope = this._register(new MutableDisposable<IGitHubRequestProviderScope>());
	private readonly _disposeToken = cancelOnDispose(this._store);

	constructor(
		@IAuthenticationService authenticationService: IAuthenticationService,
		@ILogService logService: ILogService,
		@ITelemetryService telemetryService: ITelemetryService,
		@IProductService productService: IProductService,
		@IConfigurationService configurationService: IConfigurationService,
	) {
		const credentialProvider = new WorkbenchGitHubCredentialProvider(authenticationService);
		super({
			credentialProvider,
			useBrowserRedirects: true,
			connectorsApiBaseUri: productService.defaultChatAgent?.mcpConnectorsUrl,
			telemetrySource: isWeb ? 'web' : 'workbench',
			clientMetadata: createGitHubClientMetadata(productService, 'workbench', 'browser'),
			onDidChangeTelemetryLevel: Event.map(Event.filter(configurationService.onDidChangeConfiguration, event =>
				event.affectsConfiguration(TELEMETRY_SETTING_ID)
				|| event.affectsConfiguration(TELEMETRY_OLD_SETTING_ID)
				|| event.affectsConfiguration(TELEMETRY_CRASH_REPORTER_SETTING_ID)
			), () => getTelemetryLevel(configurationService)),
		}, logService, telemetryService);
		this._credentialProvider = this._register(credentialProvider);
	}

	async acquireAnonymousApiClient(cancellationToken: CancellationToken): Promise<IGitHubAnonymousClient> {
		CancellationToken.throwIfCanceled(cancellationToken);
		return this.acquireAnonymousClient();
	}

	async acquireAccountApiClient(providerId: string, session: AuthenticationSession, cancellationToken: CancellationToken): Promise<IGitHubAccountClient> {
		const authorization = toGitHubAuthorizationContext(providerId, session);
		return this.withLifetime(cancellationToken, async token => {
			const options = await withGitHubCredentialDeadline(token, token => this._credentialProvider.resolveClient(authorization, token));
			CancellationToken.throwIfCanceled(token);
			const client = await this.acquireApiClient(options, token);
			if (token.isCancellationRequested) {
				client.dispose();
				CancellationToken.throwIfCanceled(token);
			}
			return client;
		});
	}

	protected async acquireApiClient(options: GitHubClientOptions, cancellationToken: CancellationToken): Promise<IGitHubAccountClient> {
		CancellationToken.throwIfCanceled(cancellationToken);
		const scope = this._apiScope.value ??= this.createRequestProviderScope(this._credentialProvider);
		const reference = scope.acquireClient(options);
		return new AccountClient(reference.object.authorization, reference.object, reference);
	}

	private async withLifetime<T>(token: CancellationToken, task: (token: CancellationToken) => Promise<T>): Promise<T> {
		const lifetime = new DisposableStore();
		try {
			return await task(CancellationToken.any([token, this._disposeToken], lifetime));
		} catch (error) {
			if (isCancellationError(error) && this._disposeToken.isCancellationRequested && !token.isCancellationRequested) {
				throw new GitHubRequestError('GitHub service was disposed', 'unknown');
			}
			throw error;
		} finally {
			lifetime.dispose();
		}
	}

}

registerSingleton(IWorkbenchGitHubService, WorkbenchGitHubService, InstantiationType.Delayed);
