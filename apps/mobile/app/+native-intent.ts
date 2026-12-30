/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { pairingLinkHref } from '../src/state/pairingLink';
import { voltLinkHref } from '../src/state/voltLink';

/**
 * `volt://pair?url=<pairing link>` goes straight to the connect screen's confirmation. The router
 * decodes a deep link's query before it parses it, so the `#code=…` inside the pairing link became
 * the route's own fragment and the link arrived without its code; and the `pair` route in between
 * was a card replaced by a full-screen modal in one transition, which left a dead layer on iOS.
 *
 * Links to a place in Volt (`volt://session/…`, `https://getvolt.dev/open#…`) go to the link screen,
 * which finds the target.
 */
export function redirectSystemPath({ path }: { readonly path: string; readonly initial: boolean }): string {
	try {
		return pairingLinkHref(path) ?? voltLinkHref(path) ?? path;
	} catch {
		return path;
	}
}
