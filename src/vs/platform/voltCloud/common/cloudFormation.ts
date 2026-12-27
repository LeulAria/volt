/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The CloudFormation stack that gives Volt a narrow, tag-scoped way into an AWS account: one
// role Volt signs in to, one the workers run as, one the outside reaper uses.

export const CLOUD_STACK_NAME = 'volt-fabric';
/** The tag every resource Volt makes carries (`volt-fabric=desktop`). */
export const CLOUD_FABRIC_TAG = 'volt-fabric';
export const CLOUD_FABRIC_ENV = 'desktop';
export const CLOUD_MANAGER_ROLE = 'VoltFabricManager';
export const CLOUD_WORKER_ROLE = 'VoltFabricWorker';
export const CLOUD_REAPER_ROLE = 'VoltFabricReaper';
/** The schedule group the reaper's schedules live in. */
export const CLOUD_SCHEDULE_GROUP = 'volt-fabric';
export const CLOUD_PARAMETER_ROOT = '/volt-fabric';

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

const sub = (text: string): Json => ({ 'Fn::Sub': text });
const fabricTags: Json = [{ Key: CLOUD_FABRIC_TAG, Value: CLOUD_FABRIC_ENV }];

function assumedBy(service: string): Json {
	return {
		Version: '2012-10-17',
		Statement: [{
			Effect: 'Allow',
			Principal: { Service: service },
			Action: 'sts:AssumeRole',
			...(service === 'ec2.amazonaws.com' ? {} : { Condition: { StringEquals: { 'aws:SourceAccount': { Ref: 'AWS::AccountId' } } } }),
		}],
	};
}

const tagged = (key: 'aws:RequestTag' | 'aws:ResourceTag'): Json => ({ StringEquals: { [`${key}/${CLOUD_FABRIC_TAG}`]: CLOUD_FABRIC_ENV } });

/** The stack as an object (for tests); `cloudFormationTemplate` is its text. */
export function cloudFormationTemplateObject(): { [key: string]: Json } {
	const managerStatements: Json[] = [
		{
			Sid: 'Read',
			Effect: 'Allow',
			Action: ['ec2:Describe*', 'ec2:DescribeInstanceTypes', 'ec2:DescribeInstanceTypeOfferings', 'pricing:GetProducts'],
			Resource: '*',
		},
		{
			// What RunInstances and CreateSecurityGroup make must be tagged volt-fabric at creation.
			Sid: 'CreateTagged',
			Effect: 'Allow',
			Action: ['ec2:RunInstances', 'ec2:CreateSecurityGroup'],
			Resource: [
				sub('arn:aws:ec2:*:${AWS::AccountId}:instance/*'),
				sub('arn:aws:ec2:*:${AWS::AccountId}:volume/*'),
				sub('arn:aws:ec2:*:${AWS::AccountId}:network-interface/*'),
				sub('arn:aws:ec2:*:${AWS::AccountId}:security-group/*'),
			],
			Condition: tagged('aws:RequestTag'),
		},
		{
			// What a launch only uses. AWS has no tag condition for these on RunInstances; the
			// security group must still be one of Volt's.
			Sid: 'LaunchWith',
			Effect: 'Allow',
			Action: ['ec2:RunInstances', 'ec2:CreateSecurityGroup'],
			Resource: [
				'arn:aws:ec2:*::image/*',
				sub('arn:aws:ec2:*:${AWS::AccountId}:subnet/*'),
				sub('arn:aws:ec2:*:${AWS::AccountId}:vpc/*'),
			],
		},
		{
			Sid: 'LaunchIntoOwnSecurityGroup',
			Effect: 'Allow',
			Action: 'ec2:RunInstances',
			Resource: sub('arn:aws:ec2:*:${AWS::AccountId}:security-group/*'),
			Condition: tagged('aws:ResourceTag'),
		},
		{
			Sid: 'TagOnlyAtCreation',
			Effect: 'Allow',
			Action: 'ec2:CreateTags',
			Resource: sub('arn:aws:ec2:*:${AWS::AccountId}:*/*'),
			Condition: {
				StringEquals: {
					'ec2:CreateAction': ['RunInstances', 'CreateSecurityGroup'],
					[`aws:RequestTag/${CLOUD_FABRIC_TAG}`]: CLOUD_FABRIC_ENV,
				},
			},
		},
		{
			Sid: 'ManageTagged',
			Effect: 'Allow',
			Action: ['ec2:TerminateInstances', 'ec2:StopInstances', 'ec2:StartInstances', 'ec2:DeleteSecurityGroup'],
			Resource: [
				sub('arn:aws:ec2:*:${AWS::AccountId}:instance/*'),
				sub('arn:aws:ec2:*:${AWS::AccountId}:security-group/*'),
			],
			Condition: tagged('aws:ResourceTag'),
		},
		{
			// Only the worker's role to EC2 and the reaper's to the scheduler; no other role can be handed out.
			Sid: 'PassWorkerRole',
			Effect: 'Allow',
			Action: 'iam:PassRole',
			Resource: { 'Fn::GetAtt': ['WorkerRole', 'Arn'] },
			Condition: { StringEquals: { 'iam:PassedToService': 'ec2.amazonaws.com' } },
		},
		{
			Sid: 'PassReaperRole',
			Effect: 'Allow',
			Action: 'iam:PassRole',
			Resource: { 'Fn::GetAtt': ['ReaperRole', 'Arn'] },
			Condition: { StringEquals: { 'iam:PassedToService': 'scheduler.amazonaws.com' } },
		},
		{
			Sid: 'JoinKeys',
			Effect: 'Allow',
			Action: ['ssm:PutParameter', 'ssm:GetParameter', 'ssm:DeleteParameter'],
			Resource: sub(`arn:aws:ssm:*:\${AWS::AccountId}:parameter${CLOUD_PARAMETER_ROOT}/*`),
		},
		{
			// Canonical's public parameter with the current Ubuntu image id.
			Sid: 'UbuntuImageId',
			Effect: 'Allow',
			Action: 'ssm:GetParameter',
			Resource: 'arn:aws:ssm:*::parameter/aws/service/canonical/ubuntu/*',
		},
		{
			Sid: 'Reaper',
			Effect: 'Allow',
			Action: ['scheduler:CreateSchedule', 'scheduler:DeleteSchedule', 'scheduler:GetSchedule', 'scheduler:UpdateSchedule'],
			Resource: sub(`arn:aws:scheduler:*:\${AWS::AccountId}:schedule/${CLOUD_SCHEDULE_GROUP}/*`),
		},
	];

	return {
		AWSTemplateFormatVersion: '2010-09-09',
		Description: 'Volt cloud machines: a tag-scoped role for Volt, a role for its workers and one for the reaper that ends them on time.',
		Resources: {
			ManagerRole: {
				Type: 'AWS::IAM::Role',
				Properties: {
					RoleName: CLOUD_MANAGER_ROLE,
					Description: 'Volt signs in to this role to launch and end its cloud machines.',
					MaxSessionDuration: 3600,
					AssumeRolePolicyDocument: {
						Version: '2012-10-17',
						Statement: [{
							// The account itself, and the caller must be one of its own principals.
							Effect: 'Allow',
							Principal: { AWS: sub('arn:aws:iam::${AWS::AccountId}:root') },
							Action: 'sts:AssumeRole',
							Condition: { StringEquals: { 'aws:PrincipalAccount': { Ref: 'AWS::AccountId' } } },
						}],
					},
					Policies: [{
						PolicyName: 'volt-fabric-manager',
						PolicyDocument: { Version: '2012-10-17', Statement: managerStatements },
					}],
					Tags: fabricTags,
				},
			},
			WorkerRole: {
				Type: 'AWS::IAM::Role',
				Properties: {
					RoleName: CLOUD_WORKER_ROLE,
					Description: 'What a Volt cloud machine runs as: it reads and deletes its Tailscale join key.',
					AssumeRolePolicyDocument: assumedBy('ec2.amazonaws.com'),
					Policies: [{
						PolicyName: 'volt-fabric-worker',
						PolicyDocument: {
							Version: '2012-10-17',
							Statement: [{
								// One path per worker would need a principal tag, and an EC2 role session
								// carries none: every worker can read /volt-fabric/*. A join key lives there
								// for seconds and is single-use, ephemeral and tag-locked.
								Effect: 'Allow',
								Action: ['ssm:GetParameter', 'ssm:DeleteParameter'],
								Resource: sub(`arn:aws:ssm:*:\${AWS::AccountId}:parameter${CLOUD_PARAMETER_ROOT}/*`),
							}],
						},
					}],
					Tags: fabricTags,
				},
			},
			WorkerInstanceProfile: {
				Type: 'AWS::IAM::InstanceProfile',
				Properties: {
					InstanceProfileName: CLOUD_WORKER_ROLE,
					Roles: [{ Ref: 'WorkerRole' }],
				},
			},
			ReaperRole: {
				Type: 'AWS::IAM::Role',
				Properties: {
					RoleName: CLOUD_REAPER_ROLE,
					Description: 'EventBridge Scheduler ends a Volt cloud machine at its expiry, even when Volt is closed.',
					AssumeRolePolicyDocument: assumedBy('scheduler.amazonaws.com'),
					Policies: [{
						PolicyName: 'volt-fabric-reaper',
						PolicyDocument: {
							Version: '2012-10-17',
							Statement: [{
								Effect: 'Allow',
								Action: 'ec2:TerminateInstances',
								Resource: sub('arn:aws:ec2:*:${AWS::AccountId}:instance/*'),
								Condition: tagged('aws:ResourceTag'),
							}],
						},
					}],
					Tags: fabricTags,
				},
			},
			ReaperScheduleGroup: {
				Type: 'AWS::Scheduler::ScheduleGroup',
				Properties: {
					Name: CLOUD_SCHEDULE_GROUP,
					Tags: fabricTags,
				},
			},
		},
		Outputs: {
			RoleArn: {
				Description: 'The role Volt signs in to.',
				Value: { 'Fn::GetAtt': ['ManagerRole', 'Arn'] },
			},
			WorkerInstanceProfile: {
				Description: 'The instance profile of Volt cloud machines.',
				Value: { Ref: 'WorkerInstanceProfile' },
			},
			ReaperRoleArn: {
				Description: 'The role EventBridge Scheduler uses to end a machine.',
				Value: { 'Fn::GetAtt': ['ReaperRole', 'Arn'] },
			},
		},
	};
}

/** The template text (JSON). Creating it needs CAPABILITY_NAMED_IAM: its roles have fixed names. */
export function cloudFormationTemplate(): string {
	return JSON.stringify(cloudFormationTemplateObject(), undefined, '\t');
}

/**
 * The console page that creates a stack from an uploaded template. The one-click "quick create"
 * link (`#/stacks/quickcreate?templateURL=…`) needs the template at an S3 URL, and Volt does not
 * host one yet, so the user uploads the file Volt wrote.
 */
export function consoleUrl(region: string, _stackName: string = CLOUD_STACK_NAME): string {
	return `https://console.aws.amazon.com/cloudformation/home?region=${encodeURIComponent(region)}#/stacks/create/template`;
}
