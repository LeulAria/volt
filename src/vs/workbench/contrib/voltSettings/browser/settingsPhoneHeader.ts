/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// What a phone's Settings starts with, above its list. Settings is a tab of the phone's bottom bar,
// so who is signed in and the workbench's tools live there; the phone workbench (voltAgent/browser/
// web/mobile) draws it, and Settings only keeps the row.

import { Emitter, Event } from '../../../../base/common/event.js';
import { IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';

export interface IVoltSettingsPhoneHeader {
	/** As tall as what `render` draws now. */
	readonly height: number;
	/** What the header shows changed its height (a row came or went): Settings draws its list again. */
	readonly onDidChangeHeight?: Event<void>;
	render(container: HTMLElement): IDisposable;
}

const onDidChangeEmitter = new Emitter<void>();
export const onDidChangeSettingsPhoneHeader = onDidChangeEmitter.event;

let current: IVoltSettingsPhoneHeader | undefined;

export function settingsPhoneHeader(): IVoltSettingsPhoneHeader | undefined {
	return current;
}

export function setSettingsPhoneHeader(header: IVoltSettingsPhoneHeader): IDisposable {
	current = header;
	onDidChangeEmitter.fire();
	const heightListener = header.onDidChangeHeight?.(() => {
		if (current === header) {
			onDidChangeEmitter.fire();
		}
	});
	return toDisposable(() => {
		heightListener?.dispose();
		if (current === header) {
			current = undefined;
			onDidChangeEmitter.fire();
		}
	});
}
