/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter } from '../../../../../base/common/event.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IVoltSpeechEvent, IVoltSpeechService, IVoltSpeechStartOptions, VoltSpeechEngine } from '../../../../../platform/voltSpeech/common/voltSpeech.js';
import { IVoltPredictionService } from '../../../../services/voltRuntime/common/prediction.js';
import { AgentVoiceDictation } from '../../browser/composer/agentVoiceDictation.js';

suite('Agent voice dictation', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function start() {
		const events = store.add(new Emitter<IVoltSpeechEvent>());
		let sessionId = '';
		const speech = new class extends mock<IVoltSpeechService>() {
			override readonly onDidEvent = events.event;
			override start(options: IVoltSpeechStartOptions): Promise<VoltSpeechEngine> {
				sessionId = options.sessionId;
				return new Promise(() => { /* the microphone never opens in a test */ });
			}
			override async cancel(): Promise<void> { }
		};
		const dictation = store.add(new AgentVoiceDictation(speech, new TestConfigurationService(), new NullLogService(), new class extends mock<IVoltPredictionService>() { }));
		const log: string[] = [];
		store.add(dictation.onDidCommit(text => log.push(`commit ${text}`)));
		store.add(dictation.onDidFail(message => log.push(`fail ${message}`)));
		dictation.toggle();
		return { dictation, events, sessionId, log };
	}

	test('a recognizer that fails keeps the words already on screen', () => {
		const { dictation, events, sessionId, log } = start();
		events.fire({ sessionId, type: 'partial', text: 'keep these words' });
		events.fire({ sessionId, type: 'error', message: 'gone' });
		assert.deepStrictEqual(log, ['commit keep these words', 'fail gone']);
		assert.strictEqual(dictation.active, false);
	});

	test('a recognizer that fails with nothing heard only reports it', () => {
		const { dictation, events, sessionId, log } = start();
		events.fire({ sessionId, type: 'error', message: 'gone' });
		assert.deepStrictEqual(log, ['fail gone']);
		assert.strictEqual(dictation.active, false);
	});
});
