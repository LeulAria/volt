/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { readFileSync } from 'fs';
import { FileAccess } from '../../../../base/common/network.js';
import { join } from '../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { buildVoltLink, buildVoltOpenUrl, parseVoltLink, parseVoltOpenUrl, VoltLink } from '../../common/voltLinks.js';

/** The links every parser must agree on: this one, the phone's (apps/client-core) and the website's (apps/docs). */
interface IFixture {
	readonly valid: readonly { readonly href: string; readonly link: VoltLink }[];
	readonly invalid: readonly string[];
}

suite('voltLinks shared fixture', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const file = join(FileAccess.asFileUri('').fsPath, '..', 'src/vs/platform/voltLinks/test/common/voltLinks.fixture.json');
	const fixture = JSON.parse(readFileSync(file, 'utf8')) as IFixture;

	test('valid links', () => {
		for (const { href, link } of fixture.valid) {
			assert.deepStrictEqual(parseVoltLink(href), link, href);
			assert.deepStrictEqual(parseVoltLink(buildVoltLink(link)), link, href);
			assert.deepStrictEqual(parseVoltOpenUrl(buildVoltOpenUrl(link)), link, href);
		}
	});

	test('invalid links', () => {
		for (const href of fixture.invalid) {
			assert.strictEqual(parseVoltLink(href), undefined, href);
			assert.strictEqual(parseVoltOpenUrl(`https://getvolt.dev/open#${encodeURIComponent(href)}`), undefined, href);
		}
	});
});
