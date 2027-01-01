/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// What the workbench's service worker keeps in the browser (src/client/machine.mjs): which Volt
// build a page is, and which requests' answers may be kept.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildIdOf, cacheableRequest, cacheName } from '../src/client/machine.mjs';

const page = settings => `<!doctype html><html><head><meta id="vscode-workbench-web-configuration" data-settings="${JSON.stringify(settings).replace(/"/g, '&quot;')}"></head><body></body></html>`;

test('a release is known by its commit, and its files never change', () => {
	const build = buildIdOf(page({ productConfiguration: { version: '0.0.8', commit: 'ccac2c9b28e1234567890', quality: 'stable' } }));
	assert.deepEqual(build, { id: '0.0.8-ccac2c9b28e1', immutable: true });
});

test('a dev build has no commit: kept, but checked again', () => {
	assert.deepEqual(buildIdOf(page({ productConfiguration: { version: '0.0.8' } })), { id: 'dev-0.0.8', immutable: false });
	assert.deepEqual(buildIdOf('<html><body>no configuration</body></html>'), { id: 'dev-0', immutable: false });
});

test('a build id is safe as a cache name', () => {
	const build = buildIdOf(page({ productConfiguration: { version: '1.0 beta/2', commit: 'abc' } }));
	assert.match(build.id, /^[A-Za-z0-9._-]+$/);
	assert.equal(cacheName('w1a2b3c', build.id), `volt-wb-w1a2b3c-${build.id}`);
});

test('only plain GETs of the workbench\'s static files are kept', () => {
	assert.equal(cacheableRequest('GET', '/code/oss-dev/static/out/vs/base/common/strings.js'), true);
	assert.equal(cacheableRequest('GET', '/code/stable-abc/static/out/media/codicon.ttf'), true);
	assert.equal(cacheableRequest('GET', '/code/oss-dev/static/out/nls.messages.json?v=1'), true);
	// The page itself, API calls and the agent socket are never kept.
	assert.equal(cacheableRequest('GET', '/code/'), false);
	assert.equal(cacheableRequest('GET', '/code/api/workbench/session'), false);
	assert.equal(cacheableRequest('GET', '/ws'), false);
	assert.equal(cacheableRequest('POST', '/code/oss-dev/static/out/vs/base/common/strings.js'), false);
	// A partial read of a file is its own answer.
	assert.equal(cacheableRequest('GET', '/code/oss-dev/static/out/media/video.mp4'), false);
	assert.equal(cacheableRequest('GET', '/code/oss-dev/static/out/a.js', new Headers({ Range: 'bytes=0-9' })), false);
});
