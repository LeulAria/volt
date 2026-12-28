/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as os from 'os';
import { Disposable, MutableDisposable } from '../../../base/common/lifecycle.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { IConfigurationService } from '../../configuration/common/configuration.js';
import { OtlpBatchExporter, OtlpTransport } from '../common/otlp.js';
import { formatStall } from '../common/stalls.js';
import { VoltTracer } from '../common/tracer.js';
import {
	IVoltDiagnosticsService, IVoltHeapSnapshotResult, IVoltSpanData, IVoltStallReport, IVoltTracingConfig, readTracingConfig,
	VOLT_TRACING_ENABLED_SETTING, VOLT_TRACING_ENDPOINT_SETTING, VOLT_TRACING_HEADERS_SETTING, VOLT_TRACING_SAMPLE_RATE_SETTING, VoltAttributes,
} from '../common/voltDiagnostics.js';

const fetchTransport: OtlpTransport = async (url, body, headers, signal) => {
	const response = await fetch(url, { method: 'POST', body, headers, signal });
	const text = response.ok ? undefined : await response.text().catch(() => undefined);
	return { status: response.status, body: text };
};

export interface IVoltDiagnosticsServerOptions {
	readonly applicationName: string;
	readonly version: string;
	readonly quality?: string;
	readonly commit?: string;
	/** A line for the diagnostics log. */
	readonly log: (level: 'info' | 'warn', message: string) => void;
	readonly transport?: OtlpTransport;
}

/**
 * Diagnostics for Volt in a browser, in the agent server: what the desktop's main process does for
 * its windows' spans and stalls. A tab's spans (agent turns, startup) go to the same OTLP endpoint,
 * with the same resource attributes; its stalls are logged and traced the same way. Heap snapshots
 * are the desktop's: a server cannot reach into a browser tab's memory.
 */
export class VoltDiagnosticsServerService extends Disposable implements IVoltDiagnosticsService {

	declare readonly _serviceBrand: undefined;

	private readonly exporter = this._register(new MutableDisposable<OtlpBatchExporter>());
	private config: IVoltTracingConfig;
	private readonly tracer: VoltTracer;
	private readonly resource: VoltAttributes;

	constructor(
		private readonly options: IVoltDiagnosticsServerOptions,
		@IConfigurationService configurationService: IConfigurationService,
	) {
		super();
		this.resource = {
			'service.name': options.applicationName,
			'service.version': options.version,
			'service.instance.id': generateUuid(),
			'volt.quality': options.quality ?? 'dev',
			'volt.commit': options.commit,
			'os.type': process.platform === 'win32' ? 'windows' : process.platform,
			'os.version': os.release(),
			'host.arch': process.arch === 'x64' ? 'amd64' : process.arch === 'ia32' ? 'x86' : process.arch,
		};
		this.config = readTracingConfig(key => configurationService.getValue(key));
		this.tracer = new VoltTracer({
			sink: span => this.exporter.value?.add([span]),
			sampleRate: () => this.config.sampleRate,
			attributes: { 'volt.process': 'agent-server' },
		});
		this.apply();
		this._register(configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(VOLT_TRACING_ENABLED_SETTING) || e.affectsConfiguration(VOLT_TRACING_ENDPOINT_SETTING)
				|| e.affectsConfiguration(VOLT_TRACING_HEADERS_SETTING) || e.affectsConfiguration(VOLT_TRACING_SAMPLE_RATE_SETTING)) {
				this.config = readTracingConfig(key => configurationService.getValue(key));
				this.apply();
			}
		}));
	}

	private apply(): void {
		const previous = this.exporter.clearAndLeak();
		if (previous) {
			void previous.flush().finally(() => previous.dispose());
		}
		if (!this.config.enabled) {
			return;
		}
		this.exporter.value = new OtlpBatchExporter({
			endpoint: this.config.endpoint,
			headers: this.config.headers,
			resource: this.resource,
			scope: { name: 'volt', version: this.options.version },
			transport: this.options.transport ?? fetchTransport,
			onError: message => this.options.log('warn', message),
		});
		this.options.log('info', `Tracing on: exporting to ${this.config.endpoint} (sample rate ${this.config.sampleRate})`);
	}

	/** Spans waiting to go out (for the server's shutdown, and tests). */
	flush(): Promise<void> {
		return this.exporter.value?.flush() ?? Promise.resolve();
	}

	async exportSpans(spans: readonly IVoltSpanData[]): Promise<void> {
		// Tabs also check the setting; a late batch after it was turned off is dropped here.
		this.exporter.value?.add(spans);
	}

	async reportStall(report: IVoltStallReport): Promise<void> {
		this.options.log('warn', formatStall(report));
		if (!this.exporter.value) {
			return;
		}
		const top = report.attribution[0];
		this.tracer.recordSpan('event_loop.stall', report.startTime, report.startTime + report.durationMs, {
			attributes: {
				'volt.process': report.process,
				'volt.window.id': report.windowId,
				'volt.stall.duration_ms': Math.round(report.durationMs),
				'volt.stall.blocking_ms': report.blockingMs !== undefined ? Math.round(report.blockingMs) : undefined,
				'volt.stall.attribution.kind': top?.kind,
				'volt.stall.attribution': top?.detail,
				'volt.stall.attributions': report.attribution.length ? report.attribution.map(item => `${item.kind}: ${item.detail}`) : undefined,
			},
		});
	}

	async writeHeapSnapshots(): Promise<IVoltHeapSnapshotResult> {
		throw new Error('Heap snapshots of a browser tab are taken with the browser\'s own developer tools (Memory).');
	}
}
