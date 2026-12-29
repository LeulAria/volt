/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash, randomUUID } from 'crypto';
import { RunOnceScheduler, SequencerByKey } from '../../../base/common/async.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { localize } from '../../../nls.js';
import { ChannelHost } from '../../../platform/voltChannels/common/channelHost.js';
import { IChannelSecrets, IChannelWebhookApp } from '../../../platform/voltChannels/common/channelHostTypes.js';
import { IVoltChannelResponse, VoltChannelKind } from '../../../platform/voltChannels/common/voltChannels.js';
import { IVoltDeliveryOutcome, IVoltHeldDelivery, IVoltRelayService, IVoltRelayState } from '../../../platform/voltRelay/common/voltRelay.js';

const HOOK_ID = /^channel-([a-z]+)-/;
const RETRY_MS = 30_000;
/** Claims of one delivery before it is given up; each unanswered one waits for the relay's lease (2 minutes). */
const MAX_ATTEMPTS = 5;

interface ISavedHook {
	readonly id: string;
	readonly relayId: string;
	/** Has the hook's token in it, so it is kept with the secrets. */
	readonly url: string;
}

/** What channels need of the relay connection. */
export type IChannelRelayLink = Pick<IVoltRelayService, 'getState' | 'onDidChangeState' | 'request' | 'ackDelivery'>;

/**
 * Gives each connected app that only delivers to a public address one on the user's relay, and hands
 * it what arrives there. Volt opens no port for it. The relay never gets the app's secret: it passes the
 * signature on, and the app's channel checks it here.
 */
export class ChannelRelay extends Disposable {

	private readonly saved = new Map<VoltChannelKind, ISavedHook>();
	/** App → what the relay was last told about it. */
	private readonly synced = new Map<VoltChannelKind, string>();
	private readonly deliveries = new SequencerByKey<VoltChannelKind>();
	private readonly loaded: Promise<void>;
	private syncing: Promise<void> = Promise.resolve();
	private queued = false;
	private readonly retry = this._register(new RunOnceScheduler(() => this.sync(), RETRY_MS));

	constructor(
		private readonly host: ChannelHost,
		private readonly relay: IChannelRelayLink,
		private readonly secrets: IChannelSecrets,
		private readonly log: (message: string) => void,
	) {
		super();
		this.loaded = this.load();
		this._register(host.onDidChange(() => this.sync()));
		this._register(relay.onDidChangeState(() => this.sync()));
		this.sync();
	}

	/** Takes a delivery for a chat app and answers it in its own time. False: it is not one. */
	take(delivery: IVoltHeldDelivery): boolean {
		if (!isChannelDelivery(delivery)) {
			return false;
		}
		const kind = HOOK_ID.exec(delivery.hookId)?.[1] as VoltChannelKind;
		this.deliveries.queue(kind, () => this.deliver(kind, delivery)).catch(() => this.log(`${kind}: a delivery could not be answered`));
		return true;
	}

	/** Resolves once the relay knows about every change so far. */
	async whenSynced(): Promise<void> {
		await this.loaded;
		await this.syncing;
	}

	private async load(): Promise<void> {
		for (const { kind, transport } of this.host.catalog()) {
			if (transport !== 'webhook') {
				continue;
			}
			try {
				const saved = JSON.parse(await this.secrets.get(hookKey(kind)) ?? 'null') as Partial<ISavedHook> | null;
				if (saved && typeof saved.id === 'string' && typeof saved.relayId === 'string' && typeof saved.url === 'string') {
					this.saved.set(kind, { id: saved.id, relayId: saved.relayId, url: saved.url });
				}
			} catch {
				this.log(`${kind}: its address could not be read, so it gets a new one`);
			}
		}
	}

	private sync(): void {
		if (this.queued || this._store.isDisposed) {
			return;
		}
		this.queued = true;
		this.syncing = this.syncing.then(async () => {
			await this.loaded;
			this.queued = false;
			await this.push();
		}).catch(() => {
			this.queued = false;
			this.log('the relay could not be told about chat apps');
			this.retryLater();
		});
	}

	private retryLater(): void {
		if (!this._store.isDisposed) {
			this.retry.schedule();
		}
	}

	private async push(): Promise<void> {
		const apps = await this.host.webhookApps();
		if (!apps.length && !this.saved.size) {
			return;
		}
		const state = await this.relay.getState();
		const relayId = state.status === 'online' ? state.relayId : undefined;
		if (!relayId) {
			// The relay may come back without its hooks.
			this.synced.clear();
		}
		for (const [kind, saved] of [...this.saved]) {
			if (apps.some(app => app.kind === kind)) {
				continue;
			}
			this.host.setWebhook(kind, undefined);
			// A hook on this relay stays known until the relay is there to remove it.
			if (relayId) {
				if (saved.relayId === relayId) {
					await this.relay.request('DELETE', `/hooks/${encodeURIComponent(saved.id)}`).catch(() => undefined);
				}
				this.synced.delete(kind);
				this.saved.delete(kind);
				await this.secrets.delete(hookKey(kind));
			}
		}
		for (const app of apps) {
			if (relayId) {
				await this.publish(app, relayId);
			} else {
				this.host.setWebhook(app.kind, { url: this.saved.get(app.kind)?.url, problem: offlineProblem(app, state) });
			}
		}
	}

	private async publish(app: IChannelWebhookApp, relayId: string): Promise<void> {
		const known = this.saved.get(app.kind);
		const saved = known?.relayId === relayId ? known : undefined;
		const channel = { forwardHeaders: app.headers, ...(app.verifyToken ? { verifyTokenHash: createHash('sha256').update(app.verifyToken).digest('hex') } : {}) };
		const key = JSON.stringify([relayId, channel]);
		if (saved && this.synced.get(app.kind) === key) {
			this.host.setWebhook(app.kind, { url: saved.url });
			return;
		}
		const id = saved?.id ?? `channel-${app.kind}-${randomUUID()}`;
		try {
			const reply = await this.relay.request<{ url?: string; channel?: unknown }>('PUT', `/hooks/${encodeURIComponent(id)}`, { name: app.label, enabled: true, holdOffline: true, signature: { kind: 'none' }, channel, ...(saved ? {} : { rotate: true }) });
			if (!reply.channel) {
				// It would mask the signature, and every delivery would be refused.
				await this.relay.request('DELETE', `/hooks/${encodeURIComponent(id)}`).catch(() => undefined);
				this.host.setWebhook(app.kind, { problem: localize('voltChannels.relayOld', "Your relay is too old for {0}. Update it, then connect again.", app.label) });
				return;
			}
			const url = reply.url ?? saved?.url;
			if (!url) {
				throw new Error('no address');
			}
			const hook: ISavedHook = { id, relayId, url };
			if (hook.url !== saved?.url) {
				await this.secrets.set(hookKey(app.kind), JSON.stringify(hook));
			}
			this.saved.set(app.kind, hook);
			this.synced.set(app.kind, key);
			this.host.setWebhook(app.kind, { url });
		} catch {
			this.log(`${app.kind}: the relay gave it no address`);
			this.host.setWebhook(app.kind, { url: saved?.url, problem: localize('voltChannels.relayRefused', "Your relay did not set up an address for {0}. Volt tries again in a moment.", app.label) });
			this.retryLater();
		}
	}

	private async deliver(kind: VoltChannelKind, delivery: IVoltHeldDelivery): Promise<void> {
		await this.loaded;
		// Only the address the app has now: one from before a disconnect is not its own any more.
		const response = this.saved.get(kind)?.id === delivery.hookId ? await this.host.deliver(kind, {
			method: 'POST',
			headers: Object.fromEntries(Object.entries(delivery.headers).map(([name, value]) => [name.toLowerCase(), value])),
			query: delivery.query,
			body: delivery.body,
			rawBody: new TextEncoder().encode(delivery.body),
		}) : undefined;
		if (this._store.isDisposed || (response?.status === 503 && (delivery.attempts ?? 1) < MAX_ATTEMPTS)) {
			// Unanswered, so the relay offers it again.
			return;
		}
		await this.relay.ackDelivery(delivery.id, delivery.source, outcomeOf(response));
	}
}

/** Whether it came to a chat app's address. */
export function isChannelDelivery(delivery: Pick<IVoltHeldDelivery, 'hookId' | 'source'>): boolean {
	return delivery.source === 'relay' && HOOK_ID.test(delivery.hookId);
}

function hookKey(kind: VoltChannelKind): string {
	return `volt.channels.${kind}.relay`;
}

function offlineProblem(app: IChannelWebhookApp, state: IVoltRelayState): string {
	return state.status === 'off'
		? localize('voltChannels.relayNeeded', "{0} delivers to a public address. Connect Volt to a relay to get one.", app.label)
		: localize('voltChannels.relayOffline', "Your relay is not reachable now. It holds messages until it is.");
}

/** What the relay's list of deliveries shows. */
function outcomeOf(response: IVoltChannelResponse | undefined): IVoltDeliveryOutcome {
	switch (response?.status) {
		case undefined: return { status: 'failed', error: 'This chat app is not connected.' };
		case 200: return { status: 'ran' };
		case 401: return { status: 'failed', error: 'The app did not sign this delivery, or its token expired.' };
		case 503: return { status: 'failed', error: 'The chat app was not ready.' };
		default: return { status: 'failed', error: `Refused (${response?.status}).` };
	}
}
