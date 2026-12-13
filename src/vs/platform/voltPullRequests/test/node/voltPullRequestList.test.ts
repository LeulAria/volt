/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { VoltPrError } from '../../common/voltPullRequests.js';
import { isGatewayTimeout } from '../../node/voltPullRequestService.js';

suite('VoltPullRequestService list pages', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('a query GitHub gave up on is read again in a smaller page', () => {
		assert.strictEqual(isGatewayTimeout(new VoltPrError('failed', 'HTTP 502')), true);
		assert.strictEqual(isGatewayTimeout(new VoltPrError('failed', 'HTTP 504: Gateway Timeout')), true);
		assert.strictEqual(isGatewayTimeout(new VoltPrError('failed', 'Something went wrong while executing your query. This may be the result of a timeout, or it could be a GitHub bug.')), true);
		assert.strictEqual(isGatewayTimeout(new VoltPrError('failed', 'We couldn\'t respond to your request in time.')), true);
		assert.strictEqual(isGatewayTimeout(new VoltPrError('network', 'GitHub did not answer in time.')), true);
	});

	test('other failures are not retried', () => {
		assert.strictEqual(isGatewayTimeout(new VoltPrError('notFound', 'Could not resolve to a Repository')), false);
		assert.strictEqual(isGatewayTimeout(new VoltPrError('rateLimited', 'HTTP 502')), false);
		assert.strictEqual(isGatewayTimeout(new VoltPrError('failed', 'Field \'foo\' doesn\'t exist on type \'PullRequest\'')), false);
		assert.strictEqual(isGatewayTimeout(new Error('boom')), false);
	});
});
