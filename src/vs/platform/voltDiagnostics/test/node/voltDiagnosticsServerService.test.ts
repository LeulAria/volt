/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../configuration/test/common/testConfigurationService.js';
import { OtlpTraceRequest } from '../../common/otlp.js';
import { IVoltSpanData, VOLT_TRACING_ENABLED_SETTING, VOLT_TRACING_ENDPOINT_SETTING, VoltSpanKind } from '../../common/voltDiagnostics.js';
import { VoltDiagnosticsServerService } from '../../node/voltDiagnosticsServerService.js';

suite('Volt diagnostics in the agent server (a browser tab\'s spans and stalls)', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const span: IVoltSpanData = {
		traceId: '0af7651916cd43dd8448eb211c80319c',
		spanId: 'b7ad6b7169203331',
		name: 'invoke_agent',
		kind: VoltSpanKind.Internal,
		startTime: 1_700_000_000_000,
		endTime: 1_700_000_000_250,
		attributes: { 'volt.process': 'renderer', 'volt.window.id': 123456 },
	};

	function setup(enabled: boolean) {
		const posts: { url: string; body: OtlpTraceRequest }[] = [];
		const log: string[] = [];
		const service = store.add(new VoltDiagnosticsServerService({
			applicationName: 'volt',
			version: '0.0.8',
			log: (level, message) => log.push(`${level}: ${message}`),
			transport: async (url, body) => {
				posts.push({ url, body: JSON.parse(body) });
				return { status: 200 };
			},
		}, new TestConfigurationService({ [VOLT_TRACING_ENABLED_SETTING]: enabled, [VOLT_TRACING_ENDPOINT_SETTING]: 'http://collector.test:4318' })));
		return { service, posts, log };
	}

	test('a tab\'s spans go to the OTLP endpoint with the product as the resource', async () => {
		const { service, posts } = setup(true);
		await service.exportSpans([span]);
		await service.flush();
		assert.strictEqual(posts.length, 1);
		assert.strictEqual(posts[0].url, 'http://collector.test:4318/v1/traces');
		const resource = posts[0].body.resourceSpans[0];
		assert.deepStrictEqual(resource.resource.attributes.find(attribute => attribute.key === 'service.name')?.value, { stringValue: 'volt' });
		assert.deepStrictEqual(resource.scopeSpans[0].spans.map(exported => exported.name), ['invoke_agent']);
	});

	test('a tab\'s stall is logged, and traced when tracing is on', async () => {
		const { service, posts, log } = setup(true);
		await service.reportStall({ process: 'renderer', windowId: 123456, startTime: 1_700_000_000_000, durationMs: 420, attribution: [{ kind: 'command', detail: 'volt.agent.open' }] });
		await service.flush();
		assert.ok(log.some(line => line.startsWith('warn: ') && line.includes('420')), log.join('\n'));
		assert.deepStrictEqual(posts[0].body.resourceSpans[0].scopeSpans[0].spans.map(exported => exported.name), ['event_loop.stall']);
	});

	test('with tracing off nothing is exported; a stall is still logged', async () => {
		const { service, posts, log } = setup(false);
		await service.exportSpans([span]);
		await service.reportStall({ process: 'renderer', startTime: 1, durationMs: 500, attribution: [] });
		await service.flush();
		assert.deepStrictEqual(posts, []);
		assert.strictEqual(log.length, 1);
		await assert.rejects(service.writeHeapSnapshots());
	});
});
