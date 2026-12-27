/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from '../../../../base/common/path.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import type { ICommonEncryptionService } from '../../../encryption/common/encryptionService.js';
import { actionOfCommand, AwsCliError, classifyAwsError, fetchCatalog, IProcessOptions, IProcessResult, mapLimit, ProcessRunner, runAws } from '../../node/awsCli.js';
import { CloudSecretKey, CloudSecretStore, machineTokenKey } from '../../node/cloudSecrets.js';
import { Fetcher, findPeer, mintAuthKey, parseTailscaleStatus, peerIPv4, tailscaleStatus } from '../../node/tailscale.js';

interface ICall {
	readonly file: string;
	readonly args: readonly string[];
	readonly options: IProcessOptions;
}

/** A runner that answers from a script instead of starting a process. */
function scripted(answer: (call: ICall, index: number) => Partial<IProcessResult>): { runner: ProcessRunner; calls: ICall[] } {
	const calls: ICall[] = [];
	const runner: ProcessRunner = async (file, args, options) => {
		const call = { file, args, options };
		calls.push(call);
		return { code: 0, stdout: '', stderr: '', ...answer(call, calls.length - 1) };
	};
	return { runner, calls };
}

const failure = (stderr: string): Partial<IProcessResult> => ({ code: 254, stderr });

// Built from pieces so this file never holds something that looks like a credential.
const ACCESS_KEY = 'AKIA' + 'IOSFODNN7EXAMPLE';
const SECRET_KEY = ['wJalrXUtnFEMI', 'K7MDENG', 'bPxRfiCYEXAMPLEKEY'].join('/');
const TAILSCALE_KEY = ['tskey', 'auth', 'kAbCdEf12345CNTRL', 'abcdefghijklmnopqrstuvwxyz123456'].join('-');

async function rejects(promise: Promise<unknown>): Promise<AwsCliError> {
	try {
		await promise;
	} catch (error) {
		assert.ok(error instanceof AwsCliError, String(error));
		return error;
	}
	throw new Error('expected the call to fail');
}

suite('Volt cloud AWS CLI', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('runs the CLI with arguments only, JSON out and no pager', async () => {
		const { runner, calls } = scripted(() => ({ stdout: '{"Account":"123456789012"}' }));
		const answer = await runAws(['sts', 'get-caller-identity'], { runner, profile: 'work', region: 'eu-west-1' });
		assert.deepStrictEqual(answer, { Account: '123456789012' });
		assert.strictEqual(calls[0].file, 'aws');
		assert.deepStrictEqual(calls[0].args, ['sts', 'get-caller-identity', '--no-cli-pager', '--output', 'json', '--profile', 'work', '--region', 'eu-west-1']);
		assert.strictEqual(calls[0].options.env?.['AWS_PAGER'], '');

		assert.strictEqual(await runAws(['ssm', 'delete-parameter'], { runner: scripted(() => ({ stdout: '' })).runner }), undefined);
		const text = scripted(() => ({ stdout: 'default\nwork\n' }));
		assert.strictEqual(await runAws(['configure', 'list-profiles'], { runner: text.runner, text: true }), 'default\nwork\n');
		assert.ok(!text.calls[0].args.includes('--output'));
	});

	test('access keys travel in the environment, never in the arguments', async () => {
		const { runner, calls } = scripted(() => ({ stdout: '{}' }));
		await runAws(['sts', 'get-caller-identity'], { runner, env: { AWS_ACCESS_KEY_ID: ACCESS_KEY, AWS_SECRET_ACCESS_KEY: SECRET_KEY } });
		assert.strictEqual(calls[0].options.env?.['AWS_ACCESS_KEY_ID'], ACCESS_KEY);
		assert.strictEqual(calls[0].options.env?.['AWS_SECRET_ACCESS_KEY'], SECRET_KEY);
		assert.strictEqual(calls[0].options.env?.['AWS_PROFILE'], undefined);
		assert.ok(!calls[0].args.join(' ').includes(ACCESS_KEY) && !calls[0].args.join(' ').includes(SECRET_KEY));
	});

	test('errors are classified', () => {
		const user = 'arn:aws:iam::123456789012:user/cli-user';
		const cases: [string, readonly string[], Partial<AwsCliError>][] = [
			[`An error occurred (AccessDenied) when calling the PassRole operation: User: ${user} is not authorized to perform: iam:PassRole on resource: arn:aws:iam::123456789012:role/x with an explicit deny in a permissions boundary`, ['scheduler', 'create-schedule'], { kind: 'denied', code: 'AccessDenied', action: 'iam:PassRole' }],
			[`An error occurred (AccessDeniedException) when calling the AddTagsToResource operation: User: ${user} is not authorized to perform: ssm:AddTagsToResource on resource: x`, ['ssm', 'put-parameter'], { kind: 'denied', action: 'ssm:AddTagsToResource' }],
			['An error occurred (UnauthorizedOperation) when calling the RunInstances operation: You are not authorized to perform this operation. Encoded authorization failure message: abc', ['ec2', 'run-instances', '--dry-run'], { kind: 'denied', code: 'UnauthorizedOperation', action: 'ec2:RunInstances' }],
			[`An error occurred (AccessDenied) when calling the DescribeStacks operation: User: ${user} is not authorized to perform: cloudformation:DescribeStacks`, ['cloudformation', 'describe-stacks'], { kind: 'denied', action: 'cloudformation:DescribeStacks' }],
			['An error occurred (DryRunOperation) when calling the RunInstances operation: Request would have succeeded, but DryRun flag is set.', ['ec2', 'run-instances'], { kind: 'dryRunOk' }],
			['An error occurred (ExpiredToken) when calling the GetCallerIdentity operation: The security token included in the request is expired', [], { kind: 'expiredToken' }],
			['Error when retrieving token from sso: Token has expired and refresh failed', [], { kind: 'expiredToken' }],
			['Unable to locate credentials. You can configure credentials by running "aws configure".', [], { kind: 'noCredentials' }],
			['The config profile (nope) could not be found', [], { kind: 'noCredentials' }],
			['An error occurred (InvalidClientTokenId) when calling the GetCallerIdentity operation: The security token included in the request is invalid.', [], { kind: 'invalidClientTokenId' }],
			['An error occurred (ThrottlingException) when calling the GetProducts operation (reached max retries: 2): Rate exceeded', [], { kind: 'throttled' }],
			['An error occurred (RequestLimitExceeded) when calling the DescribeInstances operation: Request limit exceeded.', [], { kind: 'throttled' }],
			['An error occurred (NoSuchEntity) when calling the GetRole operation: The role with name VoltFabricWorker cannot be found.', [], { kind: 'notFound', code: 'NoSuchEntity' }],
			['An error occurred (ParameterNotFound) when calling the GetParameter operation: ', [], { kind: 'notFound' }],
			['An error occurred (InvalidInstanceID.NotFound) when calling the DescribeInstances operation: The instance ID \'i-1\' does not exist', [], { kind: 'notFound' }],
			['An error occurred (ValidationError) when calling the DescribeStacks operation: Stack with id volt-fabric does not exist', [], { kind: 'notFound' }],
			['An error occurred (InvalidParameterValue) when calling the RunInstances operation: Value (x) for parameter iamInstanceProfile.name is invalid. Invalid IAM Instance Profile name', [], { kind: 'other', code: 'InvalidParameterValue' }],
			['', [], { kind: 'other' }],
		];
		for (const [stderr, args, expected] of cases) {
			const info = classifyAwsError(stderr, args);
			for (const [key, value] of Object.entries(expected)) {
				assert.strictEqual(info[key as 'kind' | 'code' | 'action'], value, `${key} of: ${stderr.slice(0, 70)}`);
			}
		}
		assert.strictEqual(actionOfCommand(['ec2', 'describe-instance-type-offerings', '--location-type', 'region']), 'ec2:DescribeInstanceTypeOfferings');
		assert.strictEqual(actionOfCommand(['--version']), undefined);
	});

	test('a failed call rejects with what went wrong', async () => {
		const denied = await rejects(runAws(['ec2', 'run-instances', '--dry-run'], { runner: scripted(() => failure('An error occurred (UnauthorizedOperation) when calling the RunInstances operation: You are not authorized to perform this operation.')).runner }));
		assert.deepStrictEqual({ kind: denied.kind, action: denied.action, code: denied.code }, { kind: 'denied', action: 'ec2:RunInstances', code: 'UnauthorizedOperation' });

		const missing = await rejects(runAws(['sts', 'get-caller-identity'], { runner: scripted(() => ({ code: undefined, errorCode: 'ENOENT' })).runner }));
		assert.strictEqual(missing.kind, 'notInstalled');
		const slow = await rejects(runAws(['sts', 'get-caller-identity'], { runner: scripted(() => ({ code: undefined, errorCode: 'ETIMEDOUT' })).runner }));
		assert.strictEqual(slow.kind, 'timeout');
		const garbled = await rejects(runAws(['sts', 'get-caller-identity'], { runner: scripted(() => ({ stdout: 'not json' })).runner }));
		assert.strictEqual(garbled.kind, 'other');
	});

	test('throttling is retried three times, then given up', async () => {
		const throttled = failure('An error occurred (ThrottlingException) when calling the GetProducts operation: Rate exceeded');
		const recovering = scripted((_call, index) => index < 2 ? throttled : { stdout: '{"ok":true}' });
		assert.deepStrictEqual(await runAws(['pricing', 'get-products'], { runner: recovering.runner, retryDelayMs: 1 }), { ok: true });
		assert.strictEqual(recovering.calls.length, 3);

		const stuck = scripted(() => throttled);
		assert.strictEqual((await rejects(runAws(['pricing', 'get-products'], { runner: stuck.runner, retryDelayMs: 1 }))).kind, 'throttled');
		assert.strictEqual(stuck.calls.length, 4, 'one call and three retries');

		const denied = scripted(() => failure('An error occurred (AccessDenied) when calling the X operation: no'));
		await rejects(runAws(['iam', 'get-role'], { runner: denied.runner, retryDelayMs: 1 }));
		assert.strictEqual(denied.calls.length, 1, 'only throttling is retried');
	});

	test('credentials never reach an error or the log', async () => {
		const logged: string[] = [];
		const stderr = `An error occurred (InvalidClientTokenId) when calling the X operation: key ${ACCESS_KEY} with secret ${SECRET_KEY} and join key ${TAILSCALE_KEY} and hunter2-hunter2`;
		const error = await rejects(runAws(['sts', 'get-caller-identity'], {
			runner: scripted(() => failure(stderr)).runner,
			env: { AWS_ACCESS_KEY_ID: ACCESS_KEY, AWS_SECRET_ACCESS_KEY: SECRET_KEY },
			secrets: ['hunter2-hunter2'],
			log: text => logged.push(text),
		}));
		assert.strictEqual(error.kind, 'invalidClientTokenId');
		for (const text of [error.message, ...logged]) {
			for (const secret of [ACCESS_KEY, SECRET_KEY, TAILSCALE_KEY, 'hunter2-hunter2']) {
				assert.ok(!text.includes(secret), text);
			}
		}
		assert.strictEqual(logged.length, 1);
		assert.ok(error.message.includes('[redacted]'));
	});

	test('the catalog asks for offerings, types and a price each, and survives a missing price', async () => {
		const describe = (type: string, vcpus: number, memory: number) => ({ InstanceType: type, VCpuInfo: { DefaultVCpus: vcpus }, MemoryInfo: { SizeInMiB: memory }, ProcessorInfo: { SupportedArchitectures: ['arm64'] } });
		const { runner, calls } = scripted(call => {
			const command = call.args.slice(0, 2).join(' ');
			if (command === 'ec2 describe-instance-type-offerings') {
				return { stdout: JSON.stringify({ InstanceTypeOfferings: [{ InstanceType: 't4g.large' }, { InstanceType: 't4g.medium' }] }) };
			}
			if (command === 'ec2 describe-instance-types') {
				return { stdout: JSON.stringify({ InstanceTypes: [describe('t4g.large', 2, 8192), describe('t4g.medium', 2, 4096)] }) };
			}
			if (call.args.some(arg => arg.includes('Value=t4g.medium'))) {
				return failure('An error occurred (AccessDeniedException) when calling the GetProducts operation: not authorized to perform: pricing:GetProducts');
			}
			return { stdout: JSON.stringify({ PriceList: [JSON.stringify({ terms: { OnDemand: { a: { priceDimensions: { b: { pricePerUnit: { USD: '0.0672000000' } } } } } } })] }) };
		});
		const catalog = await fetchCatalog('eu-west-1', { runner });
		assert.deepStrictEqual(catalog.map(type => [type.type, type.pricePerHour]), [['t4g.medium', undefined], ['t4g.large', 0.0672]]);
		const pricing = calls.filter(call => call.args[0] === 'pricing');
		assert.strictEqual(pricing.length, 2);
		// The Price List API is asked in us-east-1 about the region wanted.
		assert.ok(pricing.every(call => call.args.includes('us-east-1') && call.args.includes('Type=TERM_MATCH,Field=regionCode,Value=eu-west-1')));
		assert.ok(calls.filter(call => call.args[0] === 'ec2').every(call => call.args.includes('eu-west-1')));
	});

	test('mapLimit keeps order and the limit', async () => {
		let running = 0;
		let most = 0;
		const doubled = await mapLimit([1, 2, 3, 4, 5, 6, 7], 3, async value => {
			most = Math.max(most, ++running);
			await new Promise<void>(resolve => setTimeout(resolve, 1));
			running--;
			return value * 2;
		});
		assert.deepStrictEqual(doubled, [2, 4, 6, 8, 10, 12, 14]);
		assert.strictEqual(most, 3);
	});
});

suite('Volt cloud Tailscale', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	// The shape of `tailscale status --json`, cut down.
	const STATUS = {
		BackendState: 'Running',
		CurrentTailnet: { Name: 'example.org', MagicDNSSuffix: 'tail1234.ts.net' },
		Self: { HostName: 'mac', DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.64.0.1', 'fd7a:115c:a1e0::1'], Online: true },
		Peer: {
			'nodekey:a': { HostName: 'volt-w3f9a1c', DNSName: 'volt-w3f9a1c.tail1234.ts.net.', TailscaleIPs: ['fd7a:115c:a1e0::2', '100.64.0.2'], Online: true, Tags: ['tag:volt-worker'] },
			'nodekey:b': { HostName: 'volt-wold000', DNSName: 'volt-wold000.tail1234.ts.net.', TailscaleIPs: ['100.64.0.3'], Online: false, Tags: ['tag:volt-worker'] },
			'nodekey:c': { HostName: 'phone', DNSName: 'phone.tail1234.ts.net.', TailscaleIPs: ['100.64.0.4'], Online: true },
			'nodekey:d': { DNSName: 'nameless' },
		},
	};

	test('the status is read with the tailnet, this computer and its peers', () => {
		const status = parseTailscaleStatus(STATUS);
		assert.deepStrictEqual({ installed: status.installed, running: status.running, tailnet: status.tailnet, peers: status.peers.length }, { installed: true, running: true, tailnet: 'example.org', peers: 3 });
		assert.strictEqual(status.self?.dnsName, 'mac.tail1234.ts.net');
		const peer = findPeer(status, 'VOLT-w3f9a1c');
		assert.deepStrictEqual(peer, { hostName: 'volt-w3f9a1c', dnsName: 'volt-w3f9a1c.tail1234.ts.net', ips: ['fd7a:115c:a1e0::2', '100.64.0.2'], online: true, tags: ['tag:volt-worker'] });
		assert.strictEqual(peerIPv4(peer!), '100.64.0.2');
		assert.strictEqual(findPeer(status, 'volt-wold000')?.online, false);
		assert.strictEqual(findPeer(status, 'volt-wnone00'), undefined);
		assert.strictEqual(parseTailscaleStatus({ BackendState: 'NeedsLogin' }).running, false);
	});

	test('a missing or stopped Tailscale is reported, not thrown', async () => {
		assert.deepStrictEqual(await tailscaleStatus(scripted(() => ({ code: undefined, errorCode: 'ENOENT' })).runner), { installed: false, running: false, peers: [] });
		assert.deepStrictEqual(await tailscaleStatus(scripted(() => ({ code: 1, stderr: 'failed to connect to local Tailscale service' })).runner), { installed: true, running: false, peers: [] });
		const status = await tailscaleStatus(scripted(call => {
			assert.deepStrictEqual(call.args, ['status', '--json']);
			return { stdout: JSON.stringify(STATUS) };
		}).runner);
		assert.strictEqual(status.running, true);
	});

	test('a join key is minted single-use, ephemeral, pre-approved and tagged', async () => {
		const requests: { url: string; headers: Record<string, string>; body: string }[] = [];
		const fetcher: Fetcher = async (url, init) => {
			requests.push({ url, headers: init.headers, body: init.body });
			const body = url.endsWith('/oauth/token') ? { access_token: 'access-token-value', token_type: 'Bearer', expires_in: 3600 } : { id: 'k1', key: TAILSCALE_KEY };
			return { ok: true, status: 200, text: async () => JSON.stringify(body) };
		};
		const key = await mintAuthKey('client-id', 'client-secret-value', 'tag:volt-worker', 900, 'volt worker w3f9a1c', fetcher);
		assert.strictEqual(key, TAILSCALE_KEY);
		assert.strictEqual(requests[0].url, 'https://api.tailscale.com/api/v2/oauth/token');
		assert.strictEqual(requests[0].body, 'client_id=client-id&client_secret=client-secret-value&grant_type=client_credentials');
		assert.strictEqual(requests[1].url, 'https://api.tailscale.com/api/v2/tailnet/-/keys');
		assert.strictEqual(requests[1].headers['Authorization'], 'Bearer access-token-value');
		assert.deepStrictEqual(JSON.parse(requests[1].body), {
			capabilities: { devices: { create: { reusable: false, ephemeral: true, preauthorized: true, tags: ['tag:volt-worker'] } } },
			expirySeconds: 900,
			description: 'volt worker w3f9a1c',
		});
	});

	test('a refused OAuth client says what to check, without the secret', async () => {
		const fetcher: Fetcher = async () => ({ ok: false, status: 403, text: async () => '{"message":"client-secret-value is not allowed"}' });
		await assert.rejects(mintAuthKey('client-id', 'client-secret-value', 'tag:volt-worker', 900, 'x', fetcher), (error: Error) => {
			assert.ok(error.message.includes('HTTP 403') && error.message.includes('auth_keys'), error.message);
			assert.ok(!error.message.includes('client-secret-value'), error.message);
			return true;
		});
	});
});

suite('Volt cloud secrets', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	/** Stands in for the OS keychain: reversible, and never the clear text. */
	const encryption: ICommonEncryptionService = {
		_serviceBrand: undefined,
		encrypt: async value => `enc:${Buffer.from(value).toString('base64')}`,
		decrypt: async value => {
			if (!value.startsWith('enc:')) {
				throw new Error('not encrypted');
			}
			return Buffer.from(value.slice(4), 'base64').toString();
		},
		isEncryptionAvailable: async () => true,
	};

	test('secrets are stored encrypted, in a file only the user reads', async () => {
		const dir = join(tmpdir(), `volt-cloud-test-${generateUuid()}`);
		const file = join(dir, 'voltCloud', 'secrets.json');
		try {
			const store = new CloudSecretStore(file, encryption);
			assert.strictEqual(await store.get(CloudSecretKey.AwsSecretAccessKey), undefined);
			await Promise.all([
				store.set(CloudSecretKey.AwsSecretAccessKey, SECRET_KEY),
				store.set(CloudSecretKey.TailscaleAuthKey, TAILSCALE_KEY),
				store.set(machineTokenKey('w3f9a1c'), 'server-token'),
			]);
			assert.strictEqual(machineTokenKey('w3f9a1c'), 'machine.w3f9a1c.serverToken');

			const raw = await fs.readFile(file, 'utf8');
			assert.ok(!raw.includes(SECRET_KEY) && !raw.includes(TAILSCALE_KEY) && !raw.includes('server-token'));
			assert.deepStrictEqual(Object.keys(JSON.parse(raw)).sort(), ['aws.secretAccessKey', 'machine.w3f9a1c.serverToken', 'tailscale.authKey']);
			if (process.platform !== 'win32') {
				assert.strictEqual((await fs.stat(file)).mode & 0o777, 0o600);
			}
			assert.deepStrictEqual((await fs.readdir(join(dir, 'voltCloud'))), ['secrets.json'], 'no temporary file is left');

			// Another store on the same file reads them back.
			const again = new CloudSecretStore(file, encryption);
			assert.strictEqual(await again.get(CloudSecretKey.AwsSecretAccessKey), SECRET_KEY);
			assert.strictEqual(await again.has(CloudSecretKey.TailscaleAuthKey), true);
			await again.delete(CloudSecretKey.TailscaleAuthKey);
			assert.strictEqual(await again.get(CloudSecretKey.TailscaleAuthKey), undefined);
			assert.strictEqual(await new CloudSecretStore(file, encryption).has(CloudSecretKey.TailscaleAuthKey), false);

			// A value the keychain no longer opens reads as missing.
			await fs.writeFile(file, JSON.stringify({ 'aws.secretAccessKey': 'garbage' }));
			assert.strictEqual(await new CloudSecretStore(file, encryption).get(CloudSecretKey.AwsSecretAccessKey), undefined);
		} finally {
			await fs.rm(dir, { recursive: true, force: true });
		}
	});
});
