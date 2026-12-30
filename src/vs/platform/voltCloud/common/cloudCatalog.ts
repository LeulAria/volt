/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The instance types Volt offers: a curated shortlist, read from the AWS CLI's JSON
// (`ec2 describe-instance-types`, `ec2 describe-instance-type-offerings`, `pricing get-products`).

import type { CloudInstanceCategory, ICloudInstanceType } from './voltCloud.js';

/** Current-generation families worth offering: Graviton first (cheaper for the same size), then Intel. */
export const SHORTLIST_FAMILIES: readonly string[] = ['t4g', 't3', 'm7g', 'm7i', 'c7g', 'c7i', 'r7g', 'r7i'];
export const SHORTLIST_SIZES: readonly string[] = ['medium', 'large', 'xlarge', '2xlarge', '4xlarge'];
export const SHORTLIST_GPU: readonly string[] = ['g5g.xlarge', 'g5.xlarge'];

/** Every type name Volt asks AWS about; the region's offerings decide which of them exist. */
export function shortlistTypeNames(): string[] {
	const names: string[] = [];
	for (const family of SHORTLIST_FAMILIES) {
		for (const size of SHORTLIST_SIZES) {
			names.push(`${family}.${size}`);
		}
	}
	return [...names, ...SHORTLIST_GPU];
}

const CATEGORY_ORDER: readonly CloudInstanceCategory[] = ['burstable', 'general', 'compute', 'memory', 'storage', 'gpu'];

/** The category from the family's first letter (t4g → burstable, c7i → compute, g5g → gpu). */
export function categoryOf(type: string): CloudInstanceCategory {
	switch (type.charAt(0).toLowerCase()) {
		case 't': return 'burstable';
		case 'c': return 'compute';
		case 'r':
		case 'x': return 'memory';
		case 'i':
		case 'd': return 'storage';
		case 'g':
		case 'p': return 'gpu';
		default: return 'general';
	}
}

export function familyOf(type: string): string {
	const dot = type.indexOf('.');
	return dot === -1 ? type : type.slice(0, dot);
}

// --- reading JSON of unknown shape

export function asRecord(value: unknown): Record<string, unknown> | undefined {
	return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export function asArray(value: unknown): readonly unknown[] {
	return Array.isArray(value) ? value : [];
}

export function asString(value: unknown): string | undefined {
	return typeof value === 'string' ? value : undefined;
}

export function asNumber(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** `a.b.c` of a JSON value, or undefined when any step is missing. */
export function at(value: unknown, ...path: string[]): unknown {
	let current = value;
	for (const key of path) {
		current = asRecord(current)?.[key];
	}
	return current;
}

// --- the CLI's answers

/** `aws ec2 describe-instance-type-offerings`: the type names a region has. */
export function parseOfferings(json: unknown): Set<string> {
	const offered = new Set<string>();
	for (const offering of asArray(at(json, 'InstanceTypeOfferings'))) {
		const type = asString(at(offering, 'InstanceType'));
		if (type) {
			offered.add(type);
		}
	}
	return offered;
}

/** `aws ec2 describe-instance-types`: one entry per type that has a known size and architecture. */
export function parseInstanceTypes(json: unknown): ICloudInstanceType[] {
	const types: ICloudInstanceType[] = [];
	for (const entry of asArray(at(json, 'InstanceTypes'))) {
		const type = asString(at(entry, 'InstanceType'));
		const vcpus = asNumber(at(entry, 'VCpuInfo', 'DefaultVCpus'));
		const memoryMiB = asNumber(at(entry, 'MemoryInfo', 'SizeInMiB'));
		const architectures = asArray(at(entry, 'ProcessorInfo', 'SupportedArchitectures'));
		const arch = architectures.includes('arm64') ? 'arm64' : architectures.includes('x86_64') ? 'x86_64' : undefined;
		if (!type || !vcpus || !memoryMiB || !arch) {
			continue;
		}
		const gpus = asArray(at(entry, 'GpuInfo', 'Gpus')).map(gpu => {
			const count = asNumber(at(gpu, 'Count')) ?? 1;
			const name = [asString(at(gpu, 'Manufacturer')), asString(at(gpu, 'Name'))].filter(Boolean).join(' ');
			return name ? `${count} x ${name}` : undefined;
		}).filter((gpu): gpu is string => !!gpu);
		types.push({
			type,
			family: familyOf(type),
			category: categoryOf(type),
			vcpus,
			memoryGiB: Math.round(memoryMiB / 1024 * 100) / 100,
			arch,
			...(gpus.length ? { gpu: gpus.join(', ') } : {}),
		});
	}
	return types;
}

/** The Price List filters for one type's on-demand Linux price (verified against us-east-1, 2026-12-27). */
export function pricingFilters(type: string, region: string): string[] {
	const term = (field: string, value: string) => `Type=TERM_MATCH,Field=${field},Value=${value}`;
	return [
		term('instanceType', type),
		term('regionCode', region),
		term('operatingSystem', 'Linux'),
		term('tenancy', 'Shared'),
		term('preInstalledSw', 'NA'),
		term('capacitystatus', 'Used'),
	];
}

/**
 * `aws pricing get-products`: USD per hour. `PriceList` holds each product as a JSON string
 * (the CLI does not parse it); the price is `.terms.OnDemand[].priceDimensions[].pricePerUnit.USD`.
 */
export function parsePrice(json: unknown): number | undefined {
	for (const item of asArray(at(json, 'PriceList'))) {
		let product: unknown = item;
		if (typeof item === 'string') {
			try {
				product = JSON.parse(item);
			} catch {
				continue;
			}
		}
		for (const term of Object.values(asRecord(at(product, 'terms', 'OnDemand')) ?? {})) {
			for (const dimension of Object.values(asRecord(at(term, 'priceDimensions')) ?? {})) {
				const usd = Number(asString(at(dimension, 'pricePerUnit', 'USD')));
				if (Number.isFinite(usd) && usd > 0) {
					return usd;
				}
			}
		}
	}
	return undefined;
}

/** By category, then vCPUs, then memory, then name (arm64 before x86_64 of the same size). */
export function sortCatalog(types: readonly ICloudInstanceType[]): ICloudInstanceType[] {
	return [...types].sort((a, b) =>
		CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category)
		|| a.vcpus - b.vcpus
		|| a.memoryGiB - b.memoryGiB
		|| (a.arch === b.arch ? 0 : a.arch === 'arm64' ? -1 : 1)
		|| a.type.localeCompare(b.type));
}

/**
 * The shortlist for a region: the described types that are on the shortlist and offered there,
 * with their prices, sorted.
 */
export function buildCatalog(instanceTypes: unknown, offerings: unknown, prices: ReadonlyMap<string, number> = new Map()): ICloudInstanceType[] {
	const shortlist = new Set(shortlistTypeNames());
	const offered = parseOfferings(offerings);
	const seen = new Set<string>();
	const types: ICloudInstanceType[] = [];
	for (const type of parseInstanceTypes(instanceTypes)) {
		if (!shortlist.has(type.type) || !offered.has(type.type) || seen.has(type.type)) {
			continue;
		}
		seen.add(type.type);
		const pricePerHour = prices.get(type.type);
		types.push(pricePerHour === undefined ? type : { ...type, pricePerHour });
	}
	return sortCatalog(types);
}

/** A catalog read back from disk: only well-formed entries survive. */
export function reviveCatalog(json: unknown): ICloudInstanceType[] {
	const types: ICloudInstanceType[] = [];
	for (const entry of asArray(json)) {
		const type = asString(at(entry, 'type'));
		const vcpus = asNumber(at(entry, 'vcpus'));
		const memoryGiB = asNumber(at(entry, 'memoryGiB'));
		const arch = at(entry, 'arch');
		if (!type || !vcpus || !memoryGiB || (arch !== 'arm64' && arch !== 'x86_64')) {
			continue;
		}
		const gpu = asString(at(entry, 'gpu'));
		const pricePerHour = asNumber(at(entry, 'pricePerHour'));
		types.push({ type, family: familyOf(type), category: categoryOf(type), vcpus, memoryGiB, arch, ...(gpu ? { gpu } : {}), ...(pricePerHour !== undefined ? { pricePerHour } : {}) });
	}
	return types;
}
