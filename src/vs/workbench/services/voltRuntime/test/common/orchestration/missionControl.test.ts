/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { estimateTokens } from '../../../common/harness/contextEngine.js';
import { buildAcpLead } from '../../../common/harness/contextPack.js';
import { classifyIntent } from '../../../common/harness/intent.js';
import { MISSION_CONTROL_ROLE, MISSION_CONTROL_TEXT, MISSION_CONTROL_TOKEN_LIMIT, parseMissionControlRecord, serializeMissionControlRecord, sessionRole, setSessionRole } from '../../../common/orchestration/missionControl.js';

suite('Volt Mission Control', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('its own text stays small and says what it must', () => {
		assert.ok(estimateTokens(MISSION_CONTROL_TEXT) < MISSION_CONTROL_TOKEN_LIMIT, `${estimateTokens(MISSION_CONTROL_TEXT)} tokens`);
		for (const part of ['Needs Attention', 'Working', 'Done', 'Draft', 'never guess', 'fleet_find', 'volt_read', 'propose_to_owner', 'volt://', 'in #project']) {
			assert.ok(MISSION_CONTROL_TEXT.includes(part), part);
		}
	});

	test('a role comes first and is said once per agent session', () => {
		const input = { mode: 'agent' as const, intent: classifyIntent('what is running?', 'agent'), role: MISSION_CONTROL_ROLE };
		const heard = new Set<string>();
		assert.ok(buildAcpLead(input, heard)?.startsWith(`[Volt] ${MISSION_CONTROL_TEXT}`));
		assert.ok(!buildAcpLead(input, heard)?.includes(MISSION_CONTROL_TEXT));
	});

	test('a role belongs to one chat until it is disposed', () => {
		const role = setSessionRole('agent-a', MISSION_CONTROL_ROLE);
		assert.strictEqual(sessionRole('agent-a'), MISSION_CONTROL_ROLE);
		assert.strictEqual(sessionRole('agent-b'), undefined);
		role.dispose();
		assert.strictEqual(sessionRole('agent-a'), undefined);
	});

	test('the record survives a round trip; a broken one is none', () => {
		const record = { sessionId: 'agent-0b0f9a52-6c0f-4c1e-9a53-000000000001' };
		assert.deepStrictEqual(parseMissionControlRecord(serializeMissionControlRecord(record)), record);
		for (const raw of [undefined, '', '{', 'null', '{"sessionId":4}', '{"sessionId":"../../etc"}']) {
			assert.strictEqual(parseMissionControlRecord(raw), undefined);
		}
	});
});
