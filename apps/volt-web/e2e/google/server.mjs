/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The rig's stand-in for Google sign-in, as a container of its own (`google` in
// docker-compose.yml). The device's browser opens its account chooser; Volt Web trades codes and
// reads keys here exactly as it would at Google.

import { startFakeGoogle } from '../../test/fakeGoogle.mjs';

const google = await startFakeGoogle({
	clientId: process.env.FAKE_GOOGLE_CLIENT_ID,
	clientSecret: process.env.FAKE_GOOGLE_CLIENT_SECRET,
	accounts: JSON.parse(process.env.FAKE_GOOGLE_ACCOUNTS ?? '[]'),
	host: '0.0.0.0',
	port: Number(process.env.FAKE_GOOGLE_PORT ?? 9447),
	publicUrl: process.env.FAKE_GOOGLE_URL,
});
console.log(`[fake-google] ${google.issuer} with ${google.accounts.length} accounts`);
const stop = () => void google.stop().then(() => process.exit(0));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
