/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $ } from '../../../../../base/browser/dom.js';
import { IVoltHostInstall, VoltHostInstallOutcome, VoltHostInstallState } from '../../../../../base/browser/ui/voltMobile/voltHost.js';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { offersInstall, renderInstallRow } from '../../browser/web/mobile/voltMobileInstall.js';

suite('Volt mobile install row', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	/** The page's side: a state, and a prompt the test answers. */
	function fakeInstall(state: VoltHostInstallState) {
		const answers: DeferredPromise<VoltHostInstallOutcome>[] = [];
		const install: IVoltHostInstall = {
			state,
			prompt: () => {
				const answer = new DeferredPromise<VoltHostInstallOutcome>();
				answers.push(answer);
				return answer.p;
			},
		};
		return { install, answers };
	}

	test('Settings offers the install only where there is something to install', () => {
		assert.strictEqual(offersInstall('promptable'), true);
		assert.strictEqual(offersInstall('manual-ios'), true);
		assert.strictEqual(offersInstall('installed'), false);
		assert.strictEqual(offersInstall('unsupported'), false);
		assert.strictEqual(offersInstall(undefined), false, 'a page that does not say');
	});

	test('no row once installed, or where the browser cannot install', () => {
		for (const state of ['installed', 'unsupported'] as const) {
			const parent = $('div');
			store.add(renderInstallRow(parent, { install: fakeInstall(state).install, notify: () => assert.fail('nothing to say') }));
			assert.strictEqual(parent.childElementCount, 0, state);
		}
	});

	test('a tap opens the browser\'s prompt, once while it is up', async () => {
		const parent = $('div');
		const { install, answers } = fakeInstall('promptable');
		const said: string[] = [];
		store.add(renderInstallRow(parent, { install, notify: message => said.push(message) }));
		const row = parent.querySelector<HTMLButtonElement>('button.volt-mobile-install');
		assert.ok(row);
		assert.strictEqual(row.querySelector('.volt-mobile-install-title')?.textContent, 'Install Volt');

		row.click();
		assert.strictEqual(answers.length, 1, 'asked in the tap itself');
		row.click();
		assert.strictEqual(answers.length, 1, 'a second tap opens no second prompt');
		assert.ok(row.classList.contains('busy'));

		await answers[0].complete('dismissed');
		await timeout(0);
		assert.ok(!row.classList.contains('busy'));
		assert.deepStrictEqual(said, [], 'closing the prompt needs no words');

		row.click();
		assert.strictEqual(answers.length, 2, 'and it can be asked again');
		await answers[1].complete('accepted');
		await timeout(0);
	});

	test('a tap that opened nothing says so', async () => {
		const parent = $('div');
		const { install, answers } = fakeInstall('promptable');
		const said: string[] = [];
		store.add(renderInstallRow(parent, { install, notify: message => said.push(message) }));
		parent.querySelector<HTMLButtonElement>('button.volt-mobile-install')!.click();
		await answers[0].complete('unavailable');
		await timeout(0);
		assert.strictEqual(said.length, 1);
	});
});
