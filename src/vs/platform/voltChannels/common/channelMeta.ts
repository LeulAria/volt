/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../base/common/cancellation.js';
import { ChannelFatalError, ChannelHttpError, IChannelRequest, IChannelResponse, isSignedBody, required, WebhookChannelBase } from './channelKit.js';
import { IVoltChannelButton, IVoltChannelIO, IVoltChannelRequest, VoltChannelKind } from './voltChannels.js';

/** What WhatsApp and Messenger share: Meta's Graph API and its signed webhooks. */

const GRAPH = 'https://graph.facebook.com/v27.0';
/** Meta cuts, or refuses, a longer title. */
const MAX_TITLE = 20;

export const META_WEBHOOK = { signatureHeader: 'x-hub-signature-256', signaturePrefix: 'sha256=', signatureEncoding: 'hex', secretField: 'appSecret', verifyField: 'verifyToken' } as const;

export abstract class MetaChannelBase extends WebhookChannelBase {
	constructor(kind: VoltChannelKind, label: string, protected readonly values: Readonly<Record<string, string>>, io: IVoltChannelIO, limits: { readonly maxLength: number; readonly buttonText: number }) {
		super(kind, label, io, { ...limits, maxButtons: 3, gapMs: 300 });
	}

	protected override get verifyToken(): string {
		return required(this.values, 'verifyToken', 'The verify token');
	}

	protected isAuthentic(request: IVoltChannelRequest): Promise<boolean> {
		return isSignedBody(required(this.values, 'appSecret', 'The app secret'), request.rawBody ?? request.body, request.headers[META_WEBHOOK.signatureHeader], 'hex', META_WEBHOOK.signaturePrefix);
	}

	protected graph(method: string, path: string, init?: IChannelRequest, token?: CancellationToken): Promise<IChannelResponse> {
		return this.request(`${GRAPH}/${path}`, { ...init, method, headers: { Authorization: `Bearer ${required(this.values, 'token', 'The access token')}` } }, token);
	}

	/** Reads who this is. Every refusal here needs the user: the token, or what it may do. */
	protected async identity(path: string, token: CancellationToken): Promise<IChannelResponse> {
		// Both are needed before the first delivery, so a missing one is said now.
		required(this.values, 'appSecret', 'The app secret');
		required(this.values, 'verifyToken', 'The verify token');
		try {
			return await this.graph('GET', path, undefined, token);
		} catch (error) {
			if (error instanceof ChannelHttpError && error.status >= 400 && error.status < 500 && !['4', '80007'].includes(error.code ?? '')) {
				throw new ChannelFatalError(error.status === 401 || error.code === '190'
					? `${this.label} refused the access token. Make a new one and paste it.`
					: `${this.label} does not let this token use this account. Check the token's permissions and the number or page it belongs to.`);
			}
			throw error;
		}
	}

	protected override canShow(button: IVoltChannelButton): boolean {
		return !!button.action && button.label.length <= MAX_TITLE;
	}
}
