/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The page around the workbench on getvolt.dev: how much of it an on-screen keyboard covers.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { hostLinkOf, keyboardHeight } from '../src/web/hostPage.ts';

describe('the keyboard over the page', () => {
	test('an overlaid keyboard (iOS) is what the visual viewport lost at the bottom', () => {
		assert.equal(keyboardHeight(844, { height: 508, offsetTop: 0, scale: 1 }), 336);
	});

	test('a browser toolbar sliding away is not a keyboard', () => {
		assert.equal(keyboardHeight(844, { height: 780, offsetTop: 0, scale: 1 }), 0);
	});

	test('a page zoomed in, or no visual viewport at all, reports none', () => {
		assert.equal(keyboardHeight(844, { height: 400, offsetTop: 0, scale: 2 }), 0);
		assert.equal(keyboardHeight(844, undefined), 0);
	});

	test('a page that shrank for the keyboard (Android) has nothing left covered', () => {
		assert.equal(keyboardHeight(508, { height: 508, offsetTop: 0, scale: 1 }), 0);
	});
});

describe('the connection, as the page tells the workbench in its frame', () => {
	test('up only when the link is ready', () => {
		assert.equal(hostLinkOf('ready', true), 'online');
		for (const state of ['connecting', 'handshake', 'waiting', 'failed']) {
			assert.equal(hostLinkOf(state, true), 'reconnecting', state);
		}
	});

	test('without a network it is waiting for one, not trying', () => {
		assert.equal(hostLinkOf('waiting', false), 'offline');
		assert.equal(hostLinkOf('ready', false), 'online', 'a link that still answers is up, whatever the browser thinks of the network');
	});
});
