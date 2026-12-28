/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Redirect, useLocalSearchParams } from 'expo-router';
import { pairingLinkParam } from '../src/state/pairingLink';

/**
 * `volt://pair?url=<pairing link>`: confirmed on the connect screen before anything is sent. A deep
 * link is sent there directly (`+native-intent`); this covers a navigation to `/pair` from inside the app.
 */
export default function PairLink() {
	const link = pairingLinkParam(useLocalSearchParams<{ url?: string; '#'?: string }>());
	return <Redirect href={link ? { pathname: '/connect', params: { link } } : '/connect'} />;
}
