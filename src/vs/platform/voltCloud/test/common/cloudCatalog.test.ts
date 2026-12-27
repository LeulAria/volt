/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { buildCatalog, categoryOf, parseInstanceTypes, parseOfferings, parsePrice, pricingFilters, reviveCatalog, shortlistTypeNames } from '../../common/cloudCatalog.js';
import { recommendInstance } from '../../common/cloudRecommend.js';
import type { ICloudInstanceType } from '../../common/voltCloud.js';

function described(type: string, vcpus: number, memoryMiB: number, arch: string, gpu?: { Name: string; Manufacturer: string; Count: number }) {
	return {
		InstanceType: type,
		VCpuInfo: { DefaultVCpus: vcpus },
		MemoryInfo: { SizeInMiB: memoryMiB },
		ProcessorInfo: { SupportedArchitectures: [arch] },
		...(gpu ? { GpuInfo: { Gpus: [gpu] } } : {}),
	};
}

// The shape of `aws ec2 describe-instance-types --output json`, cut down.
const INSTANCE_TYPES = {
	InstanceTypes: [
		described('c7g.xlarge', 4, 8192, 'arm64'),
		described('t4g.large', 2, 8192, 'arm64'),
		described('t3.large', 2, 8192, 'x86_64'),
		described('t4g.medium', 2, 4096, 'arm64'),
		described('r7g.large', 2, 16384, 'arm64'),
		described('m7g.large', 2, 8192, 'arm64'),
		described('g5g.xlarge', 4, 8192, 'arm64', { Name: 'T4g', Manufacturer: 'NVIDIA', Count: 1 }),
		described('m5.large', 2, 8192, 'x86_64'),
		described('t4g.xlarge', 4, 16384, 'arm64'),
		{ InstanceType: 'broken.large' },
	],
};

const OFFERINGS = {
	InstanceTypeOfferings: ['c7g.xlarge', 't4g.large', 't3.large', 't4g.medium', 'r7g.large', 'm7g.large', 'g5g.xlarge', 'm5.large']
		.map(InstanceType => ({ InstanceType, LocationType: 'region', Location: 'us-east-1' })),
};

function priceList(usd: string) {
	// The CLI returns each product as a JSON string.
	return {
		PriceList: [JSON.stringify({
			product: { attributes: { instanceType: 't4g.large' } },
			terms: { OnDemand: { 'SKU.TERM': { priceDimensions: { 'SKU.TERM.RATE': { unit: 'Hrs', pricePerUnit: { USD: usd } } } } } },
		})],
	};
}

suite('Volt cloud catalog', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('the category comes from the family', () => {
		assert.deepStrictEqual(
			['t4g.large', 'm7i.large', 'c7g.xlarge', 'r7g.large', 'x2gd.large', 'i4i.large', 'd3.xlarge', 'g5.xlarge', 'p3.2xlarge'].map(categoryOf),
			['burstable', 'general', 'compute', 'memory', 'memory', 'storage', 'storage', 'gpu', 'gpu']);
	});

	test('the shortlist is the curated families and sizes plus two GPU types', () => {
		const names = shortlistTypeNames();
		assert.strictEqual(names.length, 8 * 5 + 2);
		assert.ok(names.includes('t4g.medium') && names.includes('r7i.4xlarge') && names.includes('g5g.xlarge') && names.includes('g5.xlarge'));
		assert.ok(!names.includes('t4g.small') && !names.includes('m7g.8xlarge'));
	});

	test('instance types are read with size, architecture and GPU', () => {
		const types = parseInstanceTypes(INSTANCE_TYPES);
		assert.strictEqual(types.length, 9, 'the entry without a size is dropped');
		assert.deepStrictEqual(types.find(type => type.type === 't4g.large'), { type: 't4g.large', family: 't4g', category: 'burstable', vcpus: 2, memoryGiB: 8, arch: 'arm64' });
		assert.deepStrictEqual(types.find(type => type.type === 'g5g.xlarge'), { type: 'g5g.xlarge', family: 'g5g', category: 'gpu', vcpus: 4, memoryGiB: 8, arch: 'arm64', gpu: '1 x NVIDIA T4g' });
		assert.deepStrictEqual(parseInstanceTypes(undefined), []);
		assert.deepStrictEqual(parseInstanceTypes({ InstanceTypes: 'nope' }), []);
	});

	test('prices are read from the Price List answer', () => {
		assert.strictEqual(parsePrice(priceList('0.0672000000')), 0.0672);
		assert.strictEqual(parsePrice(priceList('0.0000000000')), undefined, 'a zero price is not a price');
		assert.strictEqual(parsePrice({ PriceList: ['not json'] }), undefined);
		assert.strictEqual(parsePrice({ PriceList: [] }), undefined);
		assert.deepStrictEqual(pricingFilters('t4g.large', 'us-east-1').slice(0, 2), ['Type=TERM_MATCH,Field=instanceType,Value=t4g.large', 'Type=TERM_MATCH,Field=regionCode,Value=us-east-1']);
	});

	test('the catalog is the shortlist the region offers, priced and sorted', () => {
		assert.deepStrictEqual([...parseOfferings(OFFERINGS)].length, 8);
		const catalog = buildCatalog(INSTANCE_TYPES, OFFERINGS, new Map([['t4g.large', 0.0672], ['t4g.medium', 0.0336]]));
		// m5.large is not on the shortlist; t4g.xlarge is not offered here.
		assert.deepStrictEqual(catalog.map(type => type.type), ['t4g.medium', 't4g.large', 't3.large', 'm7g.large', 'c7g.xlarge', 'r7g.large', 'g5g.xlarge']);
		assert.strictEqual(catalog[1].pricePerHour, 0.0672);
		assert.strictEqual(catalog[2].pricePerHour, undefined);
	});

	test('a saved catalog is read back, dropping what is malformed', () => {
		const catalog = buildCatalog(INSTANCE_TYPES, OFFERINGS, new Map([['t4g.large', 0.0672]]));
		const revived = reviveCatalog(JSON.parse(JSON.stringify([...catalog, { type: 'x' }, null])));
		assert.deepStrictEqual(revived, catalog);
	});
});

suite('Volt cloud recommender', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const type = (name: string, vcpus: number, memoryGiB: number, arch: 'arm64' | 'x86_64', pricePerHour: number, gpu?: string): ICloudInstanceType =>
		({ type: name, family: name.split('.')[0], category: categoryOf(name), vcpus, memoryGiB, arch, pricePerHour, ...(gpu ? { gpu } : {}) });

	// us-east-1 on-demand prices, 2026-12.
	const TYPES: readonly ICloudInstanceType[] = [
		type('t4g.medium', 2, 4, 'arm64', 0.0336), type('t4g.large', 2, 8, 'arm64', 0.0672), type('t4g.xlarge', 4, 16, 'arm64', 0.1344), type('t4g.2xlarge', 8, 32, 'arm64', 0.2688),
		type('t3.medium', 2, 4, 'x86_64', 0.0416), type('t3.large', 2, 8, 'x86_64', 0.0832), type('t3.xlarge', 4, 16, 'x86_64', 0.1664),
		type('m7g.large', 2, 8, 'arm64', 0.0816), type('m7g.xlarge', 4, 16, 'arm64', 0.1632), type('m7i.large', 2, 8, 'x86_64', 0.1008),
		type('c7g.large', 2, 4, 'arm64', 0.0725), type('c7g.xlarge', 4, 8, 'arm64', 0.145), type('c7g.2xlarge', 8, 16, 'arm64', 0.29), type('c7i.xlarge', 4, 8, 'x86_64', 0.1785),
		type('r7g.large', 2, 16, 'arm64', 0.1071), type('r7g.xlarge', 4, 32, 'arm64', 0.2142), type('r7i.large', 2, 16, 'x86_64', 0.1323),
		type('g5g.xlarge', 4, 8, 'arm64', 0.42, '1 x NVIDIA T4g'), type('g5.xlarge', 4, 16, 'x86_64', 1.006, '1 x NVIDIA A10G'),
	];
	const find = (name: string) => TYPES.find(candidate => candidate.type === name)!;

	test('a small static app gets the smallest machine', () => {
		const recommendation = recommendInstance('Make a todo list html page', TYPES);
		assert.strictEqual(recommendation.type, 't4g.medium');
		assert.deepStrictEqual(recommendation.signals, ['simple']);
		assert.strictEqual(recommendation.reason, 'Static web app: 2 vCPU, 4 GiB, about $0.03/h');
	});

	test('"build" as a verb does not make a small app a heavy build', () => {
		const recommendation = recommendInstance('build a todo list html app and test it in a browser', TYPES);
		assert.strictEqual(recommendation.type, 't4g.large');
		assert.deepStrictEqual(recommendation.signals, ['browser', 'simple']);
		assert.strictEqual(recommendation.reason, 'Static web app with browser tests: 2 vCPU, 8 GiB, about $0.07/h');
	});

	test('browser tests get at least 2 vCPU and 8 GiB', () => {
		for (const prompt of ['Run the Playwright suite', 'e2e tests with Cypress', 'scrape with puppeteer in Chrome']) {
			const picked = find(recommendInstance(prompt, TYPES).type);
			assert.ok(picked.vcpus >= 2 && picked.memoryGiB >= 8, `${prompt} → ${picked.type}`);
			assert.strictEqual(picked.arch, 'arm64');
		}
	});

	test('heavy builds get a compute machine with 4 vCPU', () => {
		for (const prompt of ['Compile the Rust monorepo', 'cargo build --release', 'Fix the C++ linker error', 'Build the project']) {
			const recommendation = recommendInstance(prompt, TYPES);
			assert.strictEqual(recommendation.type, 'c7g.xlarge', prompt);
			assert.ok(recommendation.signals.includes('build'));
		}
	});

	test('databases and containers get memory', () => {
		assert.strictEqual(recommendInstance('Set up Postgres and Redis', TYPES).type, 'r7g.large');
		assert.strictEqual(recommendInstance('run it in docker', TYPES).type, 't4g.large');
		const both = find(recommendInstance('docker compose with playwright tests', TYPES).type);
		assert.ok(both.memoryGiB >= 16, both.type);
	});

	test('GPU work gets a GPU, and nothing else does', () => {
		assert.strictEqual(recommendInstance('fine-tune a PyTorch model with CUDA', TYPES).type, 'g5g.xlarge');
		assert.strictEqual(recommendInstance('train on x86 with cuda', TYPES).type, 'g5.xlarge');
		for (const prompt of ['', 'compile rust', 'postgres', 'playwright']) {
			assert.notStrictEqual(find(recommendInstance(prompt, TYPES).type).category, 'gpu');
		}
	});

	test('x86 is forced when the prompt needs it', () => {
		for (const prompt of ['needs x86', 'an amd64 docker image', 'run the Windows build under wine', 'Intel only']) {
			assert.strictEqual(find(recommendInstance(prompt, TYPES).type).arch, 'x86_64', prompt);
		}
		assert.strictEqual(recommendInstance('x86 please', TYPES).type, 't3.large');
	});

	test('the default is t4g.large', () => {
		const recommendation = recommendInstance('Refactor the settings page', TYPES);
		assert.strictEqual(recommendation.type, 't4g.large');
		assert.deepStrictEqual(recommendation.signals, []);
		assert.strictEqual(recommendation.reason, 'General development: 2 vCPU, 8 GiB, about $0.07/h');
	});

	test('the answer is always one of the types given', () => {
		const few = [find('t3.medium'), find('m7i.large')];
		for (const prompt of ['', 'compile rust', 'train with cuda', 'postgres in docker with playwright', 'todo html']) {
			assert.ok(few.some(candidate => candidate.type === recommendInstance(prompt, few).type), prompt);
		}
		assert.strictEqual(recommendInstance('compile rust', few).type, 'm7i.large', 'the closest size when nothing is big enough');
		assert.strictEqual(recommendInstance('anything', []).type, 't4g.large');
	});

	test('words inside other words are not signals', () => {
		assert.deepStrictEqual(recommendInstance('describe the trusted scripture', TYPES).signals, []);
		assert.deepStrictEqual(recommendInstance('Rebuild index', TYPES).signals, []);
	});
});
