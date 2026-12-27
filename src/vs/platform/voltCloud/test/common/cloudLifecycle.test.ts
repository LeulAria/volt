/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { bootstrapScript, redactCredentials, scanForCredentials } from '../../common/cloudBootstrap.js';
import { cloudFormationTemplate, cloudFormationTemplateObject, consoleUrl } from '../../common/cloudFormation.js';
import { allowedTransitions, canTransition, CloudLaunchStepId, currentStep, failCurrentStep, newLaunchSteps, stepActive, stepDone, stepNote, transition } from '../../common/cloudLifecycle.js';
import type { CloudMachineState, ICloudMachine } from '../../common/voltCloud.js';

function machine(state: CloudMachineState, extra: Partial<ICloudMachine> = {}): ICloudMachine {
	return { id: 'w3f9a1c', name: 'AWS · t4g.large', provider: 'aws', state, createdAt: 1, updatedAt: 1, steps: newLaunchSteps(), ...extra };
}

// Built from pieces so this file never holds something that looks like a credential.
const FAKE = {
	tailscale: ['tskey', 'auth', 'kAbCdEf12345CNTRL', 'abcdefghijklmnopqrstuvwxyz123456'].join('-'),
	anthropic: ['sk', 'ant', 'api03', 'abcdefghijklmnop'].join('-'),
	awsKey: 'AKIA' + 'IOSFODNN7EXAMPLE',
	awsTemporary: 'ASIA' + 'IOSFODNN7EXAMPLE',
	privateKey: ['-----BEGIN OPENSSH', 'PRIVATE KEY-----'].join(' '),
	google: 'GOCSPX-' + 'abcdefghijklmnopqrstuvwxyz12',
	github: 'ghp_' + 'abcdefghijklmnopqrstuvwxyz0123456789',
	githubFine: 'github_pat_' + '11ABCDEFG0abcdefghijkl_mnopqrstuvwxyz',
};

suite('Volt cloud lifecycle', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('a launch walks its states in order', () => {
		let current = machine('requested');
		for (const next of ['provisioning', 'booting', 'joining', 'installing', 'ready'] as const) {
			current = transition(current, next, {}, 5);
			assert.strictEqual(current.state, next);
		}
		assert.strictEqual(current.updatedAt, 5);
	});

	test('ready, busy and idle move between each other; stop and resume go through their own states', () => {
		for (const [from, to] of [['ready', 'busy'], ['busy', 'idle'], ['idle', 'ready'], ['busy', 'ready'], ['ready', 'idle'], ['idle', 'busy']] as const) {
			assert.ok(canTransition(from, to), `${from} → ${to}`);
		}
		let current = machine('busy');
		for (const next of ['stopping', 'stopped', 'resuming', 'ready'] as const) {
			current = transition(current, next);
		}
		assert.strictEqual(current.state, 'ready');
	});

	test('illegal moves throw', () => {
		const illegal: [CloudMachineState, CloudMachineState][] = [
			['requested', 'ready'], ['requested', 'booting'], ['booting', 'installing'], ['installing', 'busy'],
			['stopped', 'ready'], ['stopped', 'busy'], ['stopping', 'ready'], ['resuming', 'busy'], ['joining', 'stopping'],
			['terminating', 'ready'], ['terminating', 'stopped'],
			['terminated', 'terminating'], ['terminated', 'failed'], ['terminated', 'ready'], ['failed', 'ready'], ['failed', 'failed'], ['ready', 'ready'],
		];
		for (const [from, to] of illegal) {
			assert.ok(!canTransition(from, to), `${from} → ${to}`);
			assert.throws(() => transition(machine(from), to), /cannot go from/);
		}
	});

	test('anything alive can be terminated or fail; a failed machine can only be terminated', () => {
		const states: CloudMachineState[] = ['requested', 'provisioning', 'booting', 'joining', 'installing', 'ready', 'busy', 'idle', 'stopping', 'stopped', 'resuming'];
		for (const state of states) {
			assert.ok(canTransition(state, 'terminating'), `${state} → terminating`);
			assert.ok(canTransition(state, 'failed'), `${state} → failed`);
		}
		assert.deepStrictEqual(allowedTransitions('failed'), ['terminating']);
		assert.deepStrictEqual(allowedTransitions('terminating'), ['terminated', 'failed']);
		assert.deepStrictEqual(allowedTransitions('terminated'), []);
	});

	test('a transition applies its patch and keeps the rest', () => {
		const failed = transition(machine('joining', { instanceId: 'i-1' }), 'failed', { error: 'did not join' }, 9);
		assert.deepStrictEqual({ state: failed.state, error: failed.error, instanceId: failed.instanceId, id: failed.id, updatedAt: failed.updatedAt },
			{ state: 'failed', error: 'did not join', instanceId: 'i-1', id: 'w3f9a1c', updatedAt: 9 });
		assert.strictEqual(transition(failed, 'terminating').error, 'did not join');
		assert.strictEqual(transition(machine('stopped', { error: 'old' }), 'resuming').error, undefined);
	});

	test('launch steps carry labels, states and times', () => {
		let steps = newLaunchSteps();
		assert.deepStrictEqual(steps.map(step => `${step.id}:${step.label}`), ['launch:Launch instance', 'boot:Boot', 'join:Join your tailnet', 'install:Install Volt', 'server:Start Volt server', 'ready:Ready']);
		assert.ok(steps.every(step => step.state === 'pending'));

		steps = stepActive(steps, CloudLaunchStepId.Launch, 'Preparing', 10);
		steps = stepActive(steps, CloudLaunchStepId.Launch, undefined, 12);
		assert.deepStrictEqual(steps[0], { id: 'launch', label: 'Launch instance', state: 'active', startedAt: 10, note: 'Preparing' });
		assert.strictEqual(currentStep(steps)?.id, 'launch');

		steps = stepDone(steps, CloudLaunchStepId.Launch, 'i-123', 20);
		assert.deepStrictEqual(steps[0], { id: 'launch', label: 'Launch instance', state: 'done', startedAt: 10, endedAt: 20, note: 'i-123' });

		steps = stepNote(stepActive(steps, CloudLaunchStepId.Boot, undefined, 21), CloudLaunchStepId.Boot, 'pending');
		steps = failCurrentStep(steps, 'out of capacity', 30);
		assert.deepStrictEqual(steps[1], { id: 'boot', label: 'Boot', state: 'failed', startedAt: 21, endedAt: 30, note: 'out of capacity' });
		assert.strictEqual(steps[2].state, 'pending');
		assert.strictEqual(currentStep(steps)?.id, 'boot');
		assert.throws(() => stepDone(steps, 'nope'), /Unknown launch step/);
		// An empty note removes the note.
		assert.strictEqual(stepDone(steps, CloudLaunchStepId.Boot, '', 31)[1].note, undefined);
	});
});

suite('Volt cloud bootstrap', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const options = { workerId: 'w3f9a1c', host: 'volt-w3f9a1c', region: 'us-east-1', paramPrefix: '/volt-fabric/desktop/w3f9a1c', hours: 4 };

	test('the script holds no credential and does what a worker needs', () => {
		const script = bootstrapScript(options);
		assert.deepStrictEqual(scanForCredentials(script), []);
		assert.ok(script.startsWith('#!/bin/bash\n'));
		assert.ok(new TextEncoder().encode(script).length < 16 * 1024, 'EC2 user-data is at most 16 KB');
		for (const expected of [
			'echo $(( $(date +%s) + 14400 )) > /var/lib/volt-cloud/expires-at',
			'--on-active="${left}s"',
			'aws ssm get-parameter --region us-east-1 --name "/volt-fabric/desktop/w3f9a1c/ts-authkey" --with-decryption',
			'aws ssm delete-parameter --region us-east-1 --name "/volt-fabric/desktop/w3f9a1c/ts-authkey"',
			'tailscale up --auth-key="file:$key" --ssh --hostname="volt-w3f9a1c"',
			'shred -u "$key"',
			'iptables  -A OUTPUT -d 169.254.169.254 -m owner --uid-owner volt -j REJECT',
			'ip6tables -A OUTPUT -d fd00:ec2::254   -m owner --uid-owner volt -j REJECT',
			'profile bwrap /usr/bin/bwrap flags=(unconfined) {',
			'https://raw.githubusercontent.com/LeulAria/VOLT/volt-update-feed/stable/latest.json',
			'sha256sum -c -',
			'--user-data-dir %h/.config/volt-server --host 0.0.0.0 --port 47800',
			'Environment=VOLT_AGENT_SERVER_IDLE_EXIT=0',
			'OOMScoreAdjust=-500',
			'stage "ready"',
		]) {
			assert.ok(script.includes(expected), `missing: ${expected}`);
		}
		// The tailnet comes before the slow part, so Volt can watch the rest.
		assert.ok(script.indexOf('tailscale up') < script.indexOf('apt-get install'));
		assert.ok(script.indexOf('volt-cloud-expiry') < script.indexOf('tailscale.com/install.sh'));
		assert.ok(bootstrapScript({ ...options, port: 47999, channel: 'beta' }).includes('--port 47999'));
	});

	test('a lifetime of 0 arms no timer', () => {
		const script = bootstrapScript({ ...options, hours: 0 });
		assert.ok(script.includes('echo 0 > /var/lib/volt-cloud/expires-at'));
		assert.ok(script.includes('if [ "$expiry" -le 0 ]; then exit 0; fi'));
		assert.ok(script.includes('no expiry: runs until stopped'));
		assert.ok(!script.includes('expiry timer armed'));
		// The metadata block still runs before the guard leaves.
		assert.ok(script.indexOf('169.254.169.254') < script.indexOf('then exit 0'));
	});

	test('values that could break out of the script are refused', () => {
		assert.throws(() => bootstrapScript({ ...options, host: 'volt"; rm -rf / #' }), /may not contain/);
		assert.throws(() => bootstrapScript({ ...options, paramPrefix: '/volt-fabric/$(id)' }), /may not contain/);
		assert.throws(() => bootstrapScript({ ...options, region: 'us-east-1; id' }), /may not contain/);
		assert.throws(() => bootstrapScript({ ...options, workerId: 'W 1' }), /may not contain/);
		assert.throws(() => bootstrapScript({ ...options, hours: -1 }), /lifetime/);
		assert.throws(() => bootstrapScript({ ...options, hours: 25 }), /lifetime/);
		assert.throws(() => bootstrapScript({ ...options, port: 22 }), /port/);
	});

	test('a script that would hold a credential is refused', () => {
		// The only free-form value is checked by shape first; a key shaped like a host name is caught by the scan.
		assert.throws(() => bootstrapScript({ ...options, host: FAKE.tailscale.toLowerCase().slice(0, 60) }), /looks like it holds a credential \(Tailscale key\)/);
	});

	test('every kind of credential is found and redacted', () => {
		assert.deepStrictEqual(scanForCredentials('nothing here: AKIA is short, tskey alone, sk-anthropic'), []);
		const expected: [string, string][] = [
			[FAKE.tailscale, 'Tailscale key'], [FAKE.anthropic, 'Anthropic API key'], [FAKE.awsKey, 'AWS access key id'], [FAKE.awsTemporary, 'AWS temporary access key id'],
			[FAKE.privateKey, 'private key'], [FAKE.google, 'Google client secret'], [FAKE.github, 'GitHub token'], [FAKE.githubFine, 'GitHub fine-grained token'],
		];
		for (const [value, name] of expected) {
			assert.deepStrictEqual(scanForCredentials(`export X="${value}"\n`), [name]);
			const redacted = redactCredentials(`before ${value} after`);
			assert.ok(!redacted.includes(value) && redacted.startsWith('before [redacted]'), name);
			// Scanning twice gives the same answer (the patterns keep no position).
			assert.deepStrictEqual(scanForCredentials(value), [name]);
		}
		assert.strictEqual(redactCredentials('the secret is hunter2-hunter2', ['hunter2-hunter2']), 'the secret is [redacted]');
	});
});

suite('Volt cloud CloudFormation stack', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('the template parses and has every IAM resource', () => {
		const template = JSON.parse(cloudFormationTemplate());
		assert.strictEqual(template.AWSTemplateFormatVersion, '2010-09-09');
		const types = Object.fromEntries(Object.entries<{ Type: string }>(template.Resources).map(([name, resource]) => [name, resource.Type]));
		assert.deepStrictEqual(types, {
			ManagerRole: 'AWS::IAM::Role',
			WorkerRole: 'AWS::IAM::Role',
			WorkerInstanceProfile: 'AWS::IAM::InstanceProfile',
			ReaperRole: 'AWS::IAM::Role',
			ReaperScheduleGroup: 'AWS::Scheduler::ScheduleGroup',
		});
		assert.strictEqual(template.Resources.ManagerRole.Properties.RoleName, 'VoltFabricManager');
		assert.strictEqual(template.Resources.WorkerRole.Properties.RoleName, 'VoltFabricWorker');
		assert.strictEqual(template.Resources.ReaperRole.Properties.RoleName, 'VoltFabricReaper');
		assert.deepStrictEqual(template.Resources.WorkerInstanceProfile.Properties.Roles, [{ Ref: 'WorkerRole' }]);
		assert.deepStrictEqual(template.Outputs.RoleArn.Value, { 'Fn::GetAtt': ['ManagerRole', 'Arn'] });
		assert.deepStrictEqual(scanForCredentials(cloudFormationTemplate()), []);
	});

	test('the manager role is for the account only and scoped by tag', () => {
		const template = cloudFormationTemplateObject();
		const text = JSON.stringify(template);
		const manager = JSON.parse(JSON.stringify(template))['Resources']['ManagerRole']['Properties'];
		const trust = manager.AssumeRolePolicyDocument.Statement[0];
		assert.deepStrictEqual(trust.Principal, { AWS: { 'Fn::Sub': 'arn:aws:iam::${AWS::AccountId}:root' } });
		assert.deepStrictEqual(trust.Condition, { StringEquals: { 'aws:PrincipalAccount': { Ref: 'AWS::AccountId' } } });

		const statements: { Sid: string; Action: string | string[]; Resource: unknown; Condition?: Record<string, Record<string, unknown>> }[] = manager.Policies[0].PolicyDocument.Statement;
		const bySid = (sid: string) => statements.find(statement => statement.Sid === sid)!;
		const actions = statements.flatMap(statement => statement.Action);
		for (const action of ['ec2:RunInstances', 'ec2:CreateTags', 'ec2:Describe*', 'ec2:TerminateInstances', 'ec2:StopInstances', 'ec2:StartInstances', 'ec2:CreateSecurityGroup', 'ec2:DeleteSecurityGroup',
			'iam:PassRole', 'ssm:PutParameter', 'ssm:GetParameter', 'ssm:DeleteParameter', 'scheduler:CreateSchedule', 'scheduler:DeleteSchedule', 'pricing:GetProducts', 'ec2:DescribeInstanceTypes', 'ec2:DescribeInstanceTypeOfferings']) {
			assert.ok(actions.includes(action), action);
		}
		assert.ok(!actions.some(action => action === '*' || action === 'iam:*' || action === 'ec2:*' || action === 'iam:CreateRole'));
		assert.deepStrictEqual(bySid('CreateTagged').Condition, { StringEquals: { 'aws:RequestTag/volt-fabric': 'desktop' } });
		assert.deepStrictEqual(bySid('ManageTagged').Condition, { StringEquals: { 'aws:ResourceTag/volt-fabric': 'desktop' } });
		assert.deepStrictEqual(bySid('PassWorkerRole').Resource, { 'Fn::GetAtt': ['WorkerRole', 'Arn'] });
		assert.deepStrictEqual(bySid('PassWorkerRole').Condition, { StringEquals: { 'iam:PassedToService': 'ec2.amazonaws.com' } });
		assert.ok(text.includes('parameter/volt-fabric/*'));
		assert.ok(text.includes('schedule/volt-fabric/*'));
	});

	test('the console link opens the create-stack page of the region', () => {
		assert.strictEqual(consoleUrl('eu-west-1', 'volt-fabric'), 'https://console.aws.amazon.com/cloudformation/home?region=eu-west-1#/stacks/create/template');
	});
});
