/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { TerminalCapability } from '../../../../platform/terminal/common/capabilities/capabilities.js';
import { TerminalSettingId } from '../../../../platform/terminal/common/terminal.js';
import { ITerminalInstance } from './terminal.js';

/** Without shell integration, the shell counts as ready once its output has been quiet this long. */
const QUIET_MS = 1500;
/** With shell integration expected, how long to wait for it before falling back to quiet output. */
const INTEGRATION_WAIT_MS = 8000;

/** Strips ANSI escape sequences, so the last line of output can be read as text. */
function plainText(data: string): string {
	return data.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[@-_]/g, '');
}

/**
 * Whether the last line of output asks the user something (`[Y/n]`, `(y/N)`, `Continue?`, `Password:`).
 * Text typed then would answer it, as oh-my-zsh's update question ate the `c` of `claude auth login`.
 */
export function looksLikeQuestion(tail: string): boolean {
	const line = plainText(tail).split(/\r?\n|\r/).pop()?.trimEnd() ?? '';
	return /\[[yn]\/[yn]\]$|\([yn]\/[yn]\)$|\?$|:$/i.test(line);
}

/**
 * Types `command` into a freshly opened terminal once its shell is at a prompt. `sendText` right
 * after the process starts lands while the shell's startup files still run, and anything they read
 * (oh-my-zsh's "Would you like to update? [Y/n]") swallows the start of the command.
 *
 * Ready means shell integration reported in (the startup files are done), or, without it, output
 * went quiet and the last line is not a question. While the user answers a question the wait goes on.
 */
export async function runWhenShellReady(instance: ITerminalInstance, command: string, configurationService: IConfigurationService): Promise<void> {
	await instance.processReady;
	if (instance.isDisposed) {
		return;
	}
	if (!instance.capabilities.get(TerminalCapability.CommandDetection)) {
		const integration = configurationService.getValue<boolean>(TerminalSettingId.ShellIntegrationEnabled) !== false && !instance.shellLaunchConfig.ignoreShellIntegration;
		await waitForPrompt(instance, integration);
		if (instance.isDisposed) {
			return;
		}
	}
	await instance.sendText(command, true);
}

function waitForPrompt(instance: ITerminalInstance, integration: boolean): Promise<void> {
	return new Promise<void>(resolve => {
		const store = new DisposableStore();
		const started = Date.now();
		let tail = '';
		let timer: ReturnType<typeof setTimeout> | undefined;
		const done = () => {
			if (timer) {
				clearTimeout(timer);
			}
			store.dispose();
			resolve();
		};
		const check = () => {
			timer = undefined;
			// Shell integration usually reports in once the startup files finish; give it time first.
			if (integration && Date.now() - started < INTEGRATION_WAIT_MS) {
				arm();
				return;
			}
			if (looksLikeQuestion(tail)) {
				// Waits for the user to answer; their input and the shell's output re-arm the timer.
				return;
			}
			done();
		};
		const arm = () => {
			if (timer) {
				clearTimeout(timer);
			}
			timer = setTimeout(check, QUIET_MS);
		};
		store.add(instance.capabilities.onDidAddCapabilityType(type => {
			if (type === TerminalCapability.CommandDetection) {
				done();
			}
		}));
		store.add(instance.onData(data => {
			tail = (tail + data).slice(-400);
			arm();
		}));
		store.add(instance.onDidInputData(() => arm()));
		store.add(instance.onDisposed(() => done()));
		store.add(instance.onExit(() => done()));
		arm();
	});
}
