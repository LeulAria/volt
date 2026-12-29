/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { VOLT_CHANNEL_PROVIDERS } from '../../../../../platform/voltChannels/common/channelCatalog.js';
import { IVoltChannelField } from '../../../../../platform/voltChannels/common/voltChannels.js';
import { IVoltChannelMember } from '../../../../../platform/voltChannels/common/voltChannelsService.js';
import { channelBadges, channelDocsUrl, channelGroup, channelNextStep, channelRowNote, channelStatus, forgetsPeople, missingChannelField, personActions, personDetail, sortPeople } from '../../browser/channels/channelModel.js';

suite('Volt Agent - chat apps', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const person = (extra: Partial<IVoltChannelMember> = {}): IVoltChannelMember => ({ kind: 'slack', id: 'U1', name: 'Ann', role: 'member', state: 'approved', at: 0, ...extra });

	test('the list says what an app needs, and files the connected and the unavailable ones apart', () => {
		assert.deepStrictEqual([
			channelBadges({ stage: 'beta', transport: 'outbound' }),
			channelBadges({ stage: 'preview', transport: 'webhook' }),
			channelBadges({ stage: 'preview', transport: 'outbound', unavailable: 'No API.' }),
		], ['Beta · Works behind any router', 'Preview · Needs a relay', 'Not available']);
		const connections = [{ kind: 'slack' as const }];
		assert.deepStrictEqual([
			channelGroup({ kind: 'slack', stage: 'beta' }, connections),
			channelGroup({ kind: 'telegram', stage: 'beta' }, connections),
			channelGroup({ kind: 'irc', stage: 'preview' }, connections),
			channelGroup({ kind: 'imessage', stage: 'preview', unavailable: 'No API.' }, connections),
		], ['connected', 'beta', 'preview', 'unavailable']);
	});

	test('every app opens its own page of the docs', () => {
		for (const { descriptor } of VOLT_CHANNEL_PROVIDERS) {
			const page = descriptor.kind === 'slack' || descriptor.kind === 'telegram' ? 'slack-and-telegram' : `chat-apps/${descriptor.kind}`;
			assert.strictEqual(channelDocsUrl(descriptor), `https://getvolt.dev/docs/tools/${page}`);
		}
	});

	test('an app is connected, reconnecting, or needs the user with the reason', () => {
		const connected = { kind: 'connected' as const, account: '@volt' };
		assert.deepStrictEqual([
			channelStatus({ state: connected }),
			channelStatus({ state: { kind: 'retrying', message: 'No network.', at: 1 } }),
			channelStatus({ state: { kind: 'error', message: 'The token was revoked.' } }),
			channelStatus({ state: connected, webhook: { url: 'https://r/h/1', problem: 'Your relay is not reachable now.' } }),
		], [
			{ tone: 'ok', label: 'Connected as @volt', problem: undefined },
			{ tone: 'busy', label: 'Reconnecting', problem: 'No network.' },
			{ tone: 'needsYou', label: 'Needs you', problem: 'The token was revoked.' },
			{ tone: 'needsYou', label: 'Needs you', problem: 'Your relay is not reachable now.' },
		]);
	});

	test('the row tells of people waiting for this app, after its own trouble', () => {
		const people = [person({ state: 'pending' }), person({ kind: 'telegram', id: '7', state: 'pending' }), person({ id: 'U2' })];
		const connected = { kind: 'connected' as const, account: '@volt' };
		assert.deepStrictEqual([
			channelRowNote({ kind: 'slack', state: connected }, { people }),
			channelRowNote({ kind: 'slack', state: { kind: 'error', message: 'Revoked.' } }, { people }),
			channelRowNote({ kind: 'discord', state: connected }, { people }),
		], ['1 person waits for you', 'Needs you: Revoked.', 'Connected as @volt']);
	});

	test('the form asks for what is missing; a saved secret may stay empty', () => {
		const fields: IVoltChannelField[] = [{ id: 'server', label: 'Server', default: 'https://a' }, { id: 'nick', label: 'Nick' }, { id: 'token', label: 'Token', secret: true }, { id: 'extra', label: 'Extra', optional: true }];
		assert.deepStrictEqual([
			missingChannelField(fields, { nick: ' ' }, false)?.id,
			missingChannelField(fields, { nick: 'volt' }, false)?.id,
			missingChannelField(fields, { nick: 'volt' }, true)?.id,
		], ['nick', 'token', undefined]);

		const connection = { values: { server: 'https://a', nick: 'volt' } };
		assert.deepStrictEqual([
			forgetsPeople(fields, { server: '', nick: 'volt', token: 'new' }, connection),
			forgetsPeople(fields, { server: 'https://b', nick: 'volt' }, connection),
			forgetsPeople(fields, { server: 'https://b' }, undefined),
		], [false, true, false]);
	});

	test('after connecting, the next step fits how people pair in the app', () => {
		const others = VOLT_CHANNEL_PROVIDERS.map(({ descriptor }) => descriptor).filter(descriptor => !/direct message in /.test(channelNextStep(descriptor)));
		assert.deepStrictEqual(others.map(({ kind }) => kind).sort(), ['ntfy', 'twitch']);
		assert.match(channelNextStep({ kind: 'twitch', label: 'Twitch', pairsInRooms: true }), /name the bot in the chat of Twitch/);
	});

	test('someone waiting can only be approved or blocked; owner comes after, from a member', () => {
		assert.deepStrictEqual([
			personActions(person({ state: 'pending' })),
			personActions(person()),
			personActions(person({ role: 'owner' })),
			personActions(person({ state: 'blocked' })),
		], [['approve', 'block'], ['projects', 'makeOwner', 'block'], ['makeMember', 'block'], ['approve']]);
	});

	test('people: who waits first, with the code to compare; closed projects are not named', () => {
		const people = [person({ id: 'b', state: 'blocked' }), person({ id: 'z', name: 'Zoe' }), person({ id: 'a' }), person({ id: 'p', name: 'Zed', state: 'pending' })];
		assert.deepStrictEqual(sortPeople(people).map(({ id }) => id), ['p', 'a', 'z', 'b']);
		const detail = (extra: Partial<IVoltChannelMember>) => personDetail(person(extra), id => id === 'web' ? 'Website' : undefined, at => `t${at}`);
		assert.deepStrictEqual([
			detail({ state: 'pending', code: 'ABCD2345', codeExpiresAt: 9 }),
			detail({ projects: ['web', 'gone'] }),
			detail({}),
			detail({ state: 'blocked' }),
		], ['Code ABCD-2345, works until t9', 'Member, also in Website', 'Member, in the default project', 'Blocked']);
	});
});
