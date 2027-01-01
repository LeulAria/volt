/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { IVoltSiteAccountService, IVoltSiteAccountState, IVoltSiteDeviceEvent, IVoltSitePairing } from '../../../../../platform/voltSiteAccount/common/voltSiteAccount.js';
import { countdownLabel, voltBridgeNotice, VoltConnectQr } from '../../browser/account/voltConnectQr.js';

suite('Volt Connect QR', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const account = { email: 'demo@example.com', url: 'https://getvolt.dev/p2p' };
	const online: IVoltSiteAccountState = { available: true, account, signingIn: false, bridge: 'online' };

	/** An account whose bridge answers each request for a code when the test says so. */
	class TestAccount extends mock<IVoltSiteAccountService>() {
		private readonly change = new Emitter<void>();
		private readonly devices = new Emitter<IVoltSiteDeviceEvent>();
		override readonly onDidChange = this.change.event;
		override readonly onDidChangeDevices = this.devices.event;
		override state: IVoltSiteAccountState = online;
		/** Each request for a code, still open. */
		readonly requests: { resolve(pairing: IVoltSitePairing): void; reject(err: Error): void }[] = [];

		constructor(disposables: Pick<DisposableStore, 'add'>) {
			super();
			disposables.add(this.change);
			disposables.add(this.devices);
		}

		override createPairing(): Promise<IVoltSitePairing> {
			return new Promise<IVoltSitePairing>((resolve, reject) => this.requests.push({ resolve, reject }));
		}

		setBridge(bridge: IVoltSiteAccountState['bridge']): void {
			this.state = { ...this.state, bridge };
			this.change.fire();
		}

		claim(name?: string): void {
			this.devices.fire({ kind: 'pairing-claimed', name });
		}
	}

	function pairing(id: string): IVoltSitePairing {
		return { pairId: id, link: `https://getvolt.dev/connect#v=1&p=${id}`, expiresAt: Date.now() + 5 * 60_000 };
	}

	function setup(options: { copy?: boolean } = {}) {
		const service = new TestAccount(store);
		const copied: string[] = [];
		const clipboard = new class extends mock<IClipboardService>() {
			override async writeText(text: string): Promise<void> { copied.push(text); }
		};
		const qr = store.add(new VoltConnectQr(options, service, clipboard));
		return { service, qr, copied };
	}

	/** Lets the answer to a request reach the panel. */
	const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0));

	test('asks for one code when made, and shows it with its hint and countdown', async () => {
		const { service, qr } = setup();
		assert.strictEqual(service.requests.length, 1);
		assert.strictEqual(qr.link, undefined);
		assert.ok(qr.element.querySelector('.volt-account-qr-placeholder'), 'waits with a spinner');

		service.requests[0].resolve(pairing('a'));
		await settle();
		assert.strictEqual(qr.link, 'https://getvolt.dev/connect#v=1&p=a');
		assert.ok(qr.element.querySelector('.volt-qr svg'), 'the code');
		assert.match(qr.element.querySelector('.volt-account-qr-hint')?.textContent ?? '', /Scan with your phone's camera/);
		assert.match(qr.element.querySelector('.volt-account-qr-countdown')?.textContent ?? '', /^New code in \d:\d\d$/);
		assert.ok(qr.element.querySelector('.volt-account-qr-actions'), 'Copy link');
		assert.strictEqual(service.requests.length, 1, 'no second code');
	});

	test('leaves Copy link to a host that has its own button', async () => {
		const { service, qr } = setup({ copy: false });
		service.requests[0].resolve(pairing('a'));
		await settle();
		assert.ok(qr.element.querySelector('.volt-qr svg'));
		assert.strictEqual(qr.element.querySelector('.volt-account-qr-actions'), null);
	});

	test('says who scanned the code', async () => {
		const { service, qr } = setup();
		const claimed: string[] = [];
		store.add(qr.onDidClaim(name => claimed.push(name)));
		// Nothing to scan yet: a claim is not this panel's code.
		service.claim('Somebody else');
		assert.deepStrictEqual(claimed, []);

		service.requests[0].resolve(pairing('a'));
		await settle();
		service.claim('Chrome on Android');
		assert.deepStrictEqual(claimed, ['Chrome on Android']);
		assert.match(qr.element.querySelector('.volt-account-qr-claimed')?.textContent ?? '', /Chrome on Android scanned the code/);
	});

	test('a code that could not be made offers Try again, and is made once this computer is reachable', async () => {
		const { service, qr } = setup();
		service.setBridge('connecting');
		service.requests[0].reject(new Error('The bridge is not running'));
		await settle();
		const error = qr.element.querySelector('.volt-account-qr-placeholder.error');
		assert.strictEqual(error?.textContent, 'The bridge is not running');
		assert.strictEqual(qr.link, undefined);
		assert.strictEqual(service.requests.length, 1, 'no retry while it is not reachable');

		service.setBridge('online');
		assert.strictEqual(service.requests.length, 2, 'asks again by itself');
		service.requests[1].resolve(pairing('b'));
		await settle();
		assert.strictEqual(qr.link, 'https://getvolt.dev/connect#v=1&p=b');
		assert.strictEqual(qr.element.querySelector('.volt-account-qr-placeholder'), null);
	});

	test('a new code replaces the one shown, and an older request\'s late answer is dropped', async () => {
		const { service, qr } = setup();
		const second = qr.refresh();
		assert.strictEqual(service.requests.length, 2);
		service.requests[1].resolve(pairing('new'));
		await second;
		assert.strictEqual(qr.link, 'https://getvolt.dev/connect#v=1&p=new');

		// The first request answers after the second: the newer code stays.
		service.requests[0].resolve(pairing('old'));
		await settle();
		assert.strictEqual(qr.link, 'https://getvolt.dev/connect#v=1&p=new');
	});

	test('a disposed panel takes no late answer', async () => {
		const { service, qr } = setup();
		qr.dispose();
		service.requests[0].resolve(pairing('a'));
		await settle();
		assert.strictEqual(qr.link, undefined);
	});

	test('counts down as m:ss', () => {
		assert.strictEqual(countdownLabel(64_000), '1:04');
		assert.strictEqual(countdownLabel(5 * 60_000), '5:00');
		assert.strictEqual(countdownLabel(900), '0:01');
		assert.strictEqual(countdownLabel(-5_000), '0:00');
	});

	test('says what is in the way while this computer is not reachable', () => {
		assert.strictEqual(voltBridgeNotice(online), undefined);
		assert.strictEqual(voltBridgeNotice({ ...online, bridge: 'connecting' })?.action, undefined, 'it connects by itself');
		const offline = voltBridgeNotice({ ...online, bridge: 'offline', bridgeError: 'ENOTFOUND' });
		assert.strictEqual(offline?.detail, 'ENOTFOUND');
		assert.strictEqual(offline?.action, undefined, 'it retries by itself');
		assert.ok(voltBridgeNotice({ ...online, bridge: 'needsServer' })?.action, 'Turn On');
		assert.ok(voltBridgeNotice({ ...online, bridge: 'off' })?.action, 'Connect');
	});
});
