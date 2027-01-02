/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { IVoltHost, IVoltHostAction, VoltHostInstallState } from '../../../../../base/browser/ui/voltMobile/voltHost.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { PersistentConnectionEventType } from '../../../../../platform/remote/common/remoteAgentConnection.js';
import { IAgentSessionMeta } from '../../../../services/voltRuntime/common/history/agentHistory.js';
import { INSTALL_ROW_HEIGHT } from '../../browser/web/mobile/voltMobileInstall.js';
import {
	computerName, computerStateAfter, computerStatus, PROFILE_COMPUTER_ROWS, PROFILE_METRICS, profileActions, profileChatCount, profileChatsLine, profileHeight, profileInitial, profileLayout,
} from '../../browser/web/mobile/voltMobileProfileModel.js';

type ProfileHost = Pick<IVoltHost, 'account' | 'actions' | 'install'>;

const SWITCH: IVoltHostAction = { id: 'switch', label: 'Switch computer', icon: 'device-desktop' };
const DEVICES: IVoltHostAction = { id: 'devices', label: 'Manage devices', icon: 'device-mobile' };
const INSTALL: IVoltHostAction = { id: 'install', label: 'Install Volt', icon: 'desktop-download' };
const CLEAR: IVoltHostAction = { id: 'clear', label: 'Clear kept files', icon: 'clear-all' };
const SIGN_OUT: IVoltHostAction = { id: 'signout', label: 'Sign out', icon: 'sign-out', danger: true };

function hostOf(actions: readonly IVoltHostAction[], extra: { account?: IVoltHost['account']; install?: VoltHostInstallState } = {}): ProfileHost {
	return {
		account: extra.account,
		actions,
		install: extra.install ? { state: extra.install, prompt: async () => 'dismissed' } : undefined,
	};
}

function chat(id: string, extra: Partial<IAgentSessionMeta> = {}): IAgentSessionMeta {
	return { id, title: id, createdAt: 1, updatedAt: 10, workspaceId: 'w', workspaceLabel: 'shopfront', workspaceFolder: '/code/shopfront', turnCount: 2, preview: `${id} preview`, status: 'done', ...extra };
}

/** A group's label, its rows and the gaps between them. */
function group(rows: number): number {
	return PROFILE_METRICS.label + rows * PROFILE_METRICS.row + (rows - 1) * PROFILE_METRICS.rowGap;
}

suite('Volt mobile profile model', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('a letter stands in for a picture', () => {
		assert.strictEqual(profileInitial('ada lovelace', 'ada@example.com'), 'A');
		assert.strictEqual(profileInitial(undefined, ' grace@example.com'), 'G');
		assert.strictEqual(profileInitial('', ''), '?');
		assert.strictEqual(profileInitial(undefined, undefined), '?');
	});

	test('the account menu leaves installing to its own row', () => {
		assert.deepStrictEqual(profileActions(undefined), []);
		assert.deepStrictEqual(profileActions(hostOf([SWITCH, INSTALL, SIGN_OUT], { install: 'promptable' })), [SWITCH, SIGN_OUT]);
		// A page that does not follow installing has no row for it: the action stays in the menu.
		assert.deepStrictEqual(profileActions(hostOf([SWITCH, INSTALL, SIGN_OUT])), [SWITCH, INSTALL, SIGN_OUT]);
	});

	test('the computer is called what the page calls it, else its address', () => {
		assert.strictEqual(computerName(' Studio Mac ', '192.168.1.20'), 'Studio Mac');
		assert.strictEqual(computerName(undefined, '192.168.1.20'), '192.168.1.20');
		assert.strictEqual(computerName('  ', 'studio.tailnet.ts.net'), 'studio.tailnet.ts.net');
		// An address that only means "this machine" names nothing.
		for (const loopback of ['localhost', 'LOCALHOST', '127.0.0.1', '[::1]', '', undefined]) {
			assert.strictEqual(computerName(undefined, loopback), 'This computer', String(loopback));
		}
	});

	test('the connection is up, being tried again, or given up', () => {
		assert.strictEqual(computerStateAfter(PersistentConnectionEventType.ConnectionGain), 'connected');
		assert.strictEqual(computerStateAfter(PersistentConnectionEventType.ConnectionLost), 'reconnecting');
		assert.strictEqual(computerStateAfter(PersistentConnectionEventType.ReconnectionWait), 'reconnecting');
		assert.strictEqual(computerStateAfter(PersistentConnectionEventType.ReconnectionRunning), 'reconnecting');
		assert.strictEqual(computerStateAfter(PersistentConnectionEventType.ReconnectionPermanentFailure), 'offline');
	});

	test('the status says how the connection is, with a way out while it is down', () => {
		assert.deepStrictEqual(computerStatus('connected'), { label: 'Connected' });
		assert.deepStrictEqual(computerStatus('reconnecting'), { label: 'Reconnecting', action: 'Retry' });
		assert.deepStrictEqual(computerStatus('offline'), { label: 'Offline', action: 'Reload' });
	});

	test('the chats counted are the ones Home lists under All chats', () => {
		const sessions = [
			chat('a'),
			chat('put-away', { archived: true }),
			chat('side', { parentId: 'a' }),
			// A new chat nobody typed in is not a chat yet.
			chat('blank', { turnCount: 0, status: 'idle' }),
			chat('b'),
		];
		assert.strictEqual(profileChatCount(sessions, session => !!session.parentId), 2);
		assert.strictEqual(profileChatCount([], () => false), 0);
	});

	test('the count reads as a number of chats', () => {
		assert.strictEqual(profileChatsLine(0), '0 chats');
		assert.strictEqual(profileChatsLine(1), '1 chat');
		assert.strictEqual(profileChatsLine(201), '201 chats');
	});

	test('without a host only the computer and its group show', () => {
		const layout = profileLayout(undefined);
		assert.deepStrictEqual(layout, { install: false, account: false, computers: false, pair: undefined, accountActions: [] });
		assert.strictEqual(profileHeight(layout), PROFILE_METRICS.computer + group(PROFILE_COMPUTER_ROWS) + PROFILE_METRICS.foot);
		assert.strictEqual(profileHeight(layout), 300);
	});

	test('without a host, a computer signed in to getvolt.dev still shows who it is signed in as', () => {
		const layout = profileLayout(undefined, true);
		assert.deepStrictEqual(layout, { install: false, account: true, computers: false, pair: undefined, accountActions: [] }, 'no computers or account actions: those are the page\'s');
		assert.strictEqual(profileHeight(layout), 300 + PROFILE_METRICS.account);
	});

	test('a host adds who is signed in, the computers and the account\'s actions', () => {
		const layout = profileLayout(hostOf([SWITCH, DEVICES, CLEAR, SIGN_OUT], { account: { name: 'Ada', email: 'ada@example.com', computer: 'Studio Mac' } }));
		assert.deepStrictEqual(layout, { install: false, account: true, computers: true, pair: SWITCH, accountActions: [DEVICES, CLEAR, SIGN_OUT] });
		// The account, the computer, Computers (this one, Pair another, the note), the computer's pages, Account.
		assert.strictEqual(profileHeight(layout), PROFILE_METRICS.account + PROFILE_METRICS.computer + group(2) + PROFILE_METRICS.note + group(PROFILE_COMPUTER_ROWS) + group(3) + PROFILE_METRICS.foot);
		assert.strictEqual(profileHeight(layout), 806);
	});

	test('a page that cannot switch computers offers no pairing, and no note about it', () => {
		const layout = profileLayout(hostOf([DEVICES, SIGN_OUT], { account: { email: 'ada@example.com' } }));
		assert.strictEqual(layout.computers, true);
		assert.strictEqual(layout.pair, undefined);
		assert.deepStrictEqual(layout.accountActions, [DEVICES, SIGN_OUT]);
		assert.strictEqual(profileHeight(layout), PROFILE_METRICS.account + PROFILE_METRICS.computer + group(1) + group(PROFILE_COMPUTER_ROWS) + group(2) + PROFILE_METRICS.foot);
	});

	test('a host nobody is signed in on has no account card', () => {
		const layout = profileLayout(hostOf([SWITCH]));
		assert.strictEqual(layout.account, false);
		assert.deepStrictEqual(layout.accountActions, [], 'the only action is a row under Computers');
		assert.strictEqual(profileHeight(layout), PROFILE_METRICS.computer + group(2) + PROFILE_METRICS.note + group(PROFILE_COMPUTER_ROWS) + PROFILE_METRICS.foot);
	});

	test('installing keeps its own row above everything, out of the Account group', () => {
		const account = { name: 'Ada' };
		const offered = profileLayout(hostOf([SWITCH, INSTALL, SIGN_OUT], { account, install: 'promptable' }));
		assert.strictEqual(offered.install, true);
		assert.deepStrictEqual(offered.accountActions, [SIGN_OUT]);

		const installed = profileLayout(hostOf([SWITCH, SIGN_OUT], { account, install: 'installed' }));
		assert.strictEqual(installed.install, false);
		assert.strictEqual(profileHeight(offered) - profileHeight(installed), INSTALL_ROW_HEIGHT);
	});
});
