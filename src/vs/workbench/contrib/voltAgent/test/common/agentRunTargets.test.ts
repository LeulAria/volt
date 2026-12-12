/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { agentCommandScript, agentRunPrompt, detectRunScripts, findLocalUrl, forgetAgentCommand, IAgentRunProjectFiles, rememberAgentCommand, RUN_DESCRIPTION_SEPARATOR, runCommandFor, runDeviceIntent, runOpensBrowser, visibleAgentCommands } from '../../common/agentRunTargets.js';

function files(names: string[], extra: Partial<IAgentRunProjectFiles> = {}): IAgentRunProjectFiles {
	return { names: new Set(names), platform: 'mac', ...extra };
}

const FLUTTER_PUBSPEC = 'name: app\ndependencies:\n  flutter:\n    sdk: flutter\n';

suite('agentRunTargets', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('a Flutter project runs on the platforms it has folders for', () => {
		const [flutter] = detectRunScripts(files(['pubspec.yaml', 'ios', 'android', 'web', 'macos', 'lib'], { pubspec: FLUTTER_PUBSPEC }));
		assert.strictEqual(flutter.id, 'flutter');
		assert.deepStrictEqual(flutter.devices, ['ios', 'android', 'browser', 'desktop']);
	});

	test('a Dart package without Flutter is a terminal run', () => {
		const [dart] = detectRunScripts(files(['pubspec.yaml'], { pubspec: 'name: tool\n' }));
		assert.strictEqual(dart.id, 'dart');
		assert.deepStrictEqual(dart.devices, []);
	});

	test('Flutter takes the device the user picked', () => {
		const [flutter] = detectRunScripts(files(['pubspec.yaml', 'ios'], { pubspec: FLUTTER_PUBSPEC }));
		assert.strictEqual(runCommandFor(flutter, { kind: 'ios', id: 'ABC-123', name: 'iPhone 16' }), 'flutter run -d ABC-123');
		assert.strictEqual(runCommandFor(flutter, { kind: 'android', id: 'emulator-5554', name: 'Pixel' }), 'flutter run -d emulator-5554');
		// Served for Volt's browser instead of opening Chrome.
		assert.strictEqual(runCommandFor(flutter, { kind: 'browser', name: 'Volt Browser' }), 'flutter run -d web-server');
		assert.strictEqual(runCommandFor(flutter, { kind: 'desktop', id: 'macos', name: 'macOS' }), 'flutter run -d macos');
		assert.strictEqual(runCommandFor(flutter, { kind: 'android', id: 'My Phone', name: 'My Phone' }), `flutter run -d 'My Phone'`);
	});

	test('Expo and React Native pass the device on', () => {
		const expoPkg = JSON.stringify({ dependencies: { expo: '^52.0.0', 'react-native': '0.76.0' }, scripts: { start: 'expo start' } });
		const [expo] = detectRunScripts(files(['package.json'], { packageJson: expoPkg }));
		assert.strictEqual(expo.id, 'expo');
		assert.strictEqual(runCommandFor(expo, { kind: 'ios', id: 'X', name: 'iPhone' }), 'npx expo start --ios');
		assert.strictEqual(runCommandFor(expo, { kind: 'browser', name: 'Volt Browser' }), 'npx expo start --web');

		const rnPkg = JSON.stringify({ dependencies: { 'react-native': '0.76.0' } });
		const [rn] = detectRunScripts(files(['package.json', 'ios', 'android'], { packageJson: rnPkg }));
		assert.strictEqual(rn.id, 'react-native');
		assert.strictEqual(runCommandFor(rn, { kind: 'ios', id: 'UDID', name: 'iPhone' }), 'npx react-native run-ios --udid UDID');
		assert.strictEqual(runCommandFor(rn, { kind: 'android', id: 'emulator-5554', name: 'Pixel' }), 'npx react-native run-android --deviceId emulator-5554');
	});

	test('package.json scripts: the ones that start something, preferred first, with the project\'s package manager', () => {
		const pkg = JSON.stringify({
			scripts: { build: 'vite build', test: 'vitest', preview: 'vite preview', dev: 'vite', 'start:api': 'node server.js', lint: 'eslint .' },
			devDependencies: { vite: '^6.0.0' },
		});
		const scripts = detectRunScripts(files(['package.json', 'pnpm-lock.yaml'], { packageJson: pkg }));
		assert.deepStrictEqual(scripts.map(script => script.label), ['pnpm dev', 'pnpm preview', 'pnpm start:api']);
		assert.deepStrictEqual(scripts.map(script => script.devices), [['browser'], ['browser'], []]);
		assert.strictEqual(runOpensBrowser(scripts[0], undefined), true);
		assert.strictEqual(runOpensBrowser(scripts[2], undefined), false);
	});

	test('npm start and npm run', () => {
		const pkg = JSON.stringify({ scripts: { start: 'react-scripts start', dev: 'node --watch index.js' } });
		const scripts = detectRunScripts(files(['package.json'], { packageJson: pkg }));
		assert.deepStrictEqual(scripts.map(script => script.command), ['npm run dev', 'npm start']);
		assert.deepStrictEqual(scripts.map(script => script.stack), ['node', 'web']);
	});

	test('other stacks, and a plain index.html when nothing else runs', () => {
		assert.deepStrictEqual(detectRunScripts(files(['manage.py', 'go.mod'])).map(script => script.id), ['django', 'go']);
		assert.deepStrictEqual(detectRunScripts(files(['Cargo.toml'])).map(script => script.command), ['cargo run']);
		assert.deepStrictEqual(detectRunScripts(files(['index.html', 'style.css'])).map(script => script.id), ['static']);
		assert.deepStrictEqual(detectRunScripts(files(['README.md'])), []);
		assert.deepStrictEqual(detectRunScripts(files(['package.json'], { packageJson: '{ not json' })), []);
	});

	test('the local address in a run\'s output', () => {
		assert.strictEqual(findLocalUrl('  VITE v6.0.0  ready in 300 ms\n\n  >  Local:   http://localhost:5173/\n  >  Network: use --host'), 'http://localhost:5173/');
		assert.strictEqual(findLocalUrl('lib/main.dart is being served at http://localhost:54321.'), 'http://localhost:54321');
		assert.strictEqual(findLocalUrl('Starting development server at http://127.0.0.1:8000/'), 'http://127.0.0.1:8000/');
		assert.strictEqual(findLocalUrl('listening on http://0.0.0.0:3000'), 'http://localhost:3000');
		assert.strictEqual(findLocalUrl('Debugger listening on ws://127.0.0.1:9229/abc'), undefined);
		assert.strictEqual(findLocalUrl('compiled successfully'), undefined);
	});

	test('the agent prompt names the picked device, or asks for one', () => {
		const picked = agentRunPrompt({ folder: '/p', device: 'iPhone 16', runners: ['flutter run'] });
		assert.ok(picked.includes('Run it on iPhone 16'));
		assert.ok(picked.includes('flutter run'));
		assert.ok(!picked.includes('ask_question'));
		const unpicked = agentRunPrompt({ folder: '/p', runners: [] });
		assert.ok(unpicked.includes('ask_question'));
		assert.ok(unpicked.includes('device_boot'));
		assert.ok(unpicked.includes('browser_navigate'));
	});

	test('a message that asks to run on a phone offers the device picker', () => {
		assert.deepStrictEqual(runDeviceIntent('run the app on ios'), ['ios']);
		assert.deepStrictEqual(runDeviceIntent('Launch it in the Android emulator please'), ['android']);
		assert.deepStrictEqual(runDeviceIntent('can you test this on a phone?'), ['ios', 'android']);
		assert.deepStrictEqual(runDeviceIntent('Fix the login bug. Then run it on iPhone and Pixel'), ['ios', 'android']);
		assert.strictEqual(runDeviceIntent('fix the iOS build error in AppDelegate'), undefined);
		assert.strictEqual(runDeviceIntent('how does the android emulator work'), undefined);
		assert.strictEqual(runDeviceIntent('run the tests'), undefined);
	});

	test('a command the agent ran becomes a runner in its folder', () => {
		const java = agentCommandScript({ command: 'javac Main.java && java Main', title: 'Java Main', at: 1 });
		assert.deepStrictEqual(
			{ id: java.id, label: java.label, description: java.description, devices: java.devices, command: java.command, cwd: java.cwd, run: runCommandFor(java, undefined) },
			{ id: 'agent::javac Main.java && java Main', label: 'javac Main.java && java Main', description: 'Java Main', devices: [], command: 'javac Main.java && java Main', cwd: undefined, run: 'javac Main.java && java Main' },
		);
		const web = agentCommandScript({ command: 'npm run dev', cwd: 'apps/web', title: 'Dev server', web: true });
		assert.deepStrictEqual([web.description, web.devices, web.cwd], [`Dev server${RUN_DESCRIPTION_SEPARATOR}apps/web`, ['browser'], 'apps/web']);
		assert.ok(runOpensBrowser(web, undefined));
		const long = agentCommandScript({ command: `echo ${'x'.repeat(200)}` });
		assert.strictEqual(long.label.length, 80);
		assert.ok(long.label.endsWith(String.fromCharCode(0x2026)));
	});

	test('the agent\'s commands: latest first, once, failed and removed ones left out until started again', () => {
		let list = rememberAgentCommand([], { command: 'java Main', at: 1 });
		list = rememberAgentCommand(list, { command: 'npm run dev', at: 2 });
		assert.deepStrictEqual(visibleAgentCommands(list).map(entry => entry.command), ['npm run dev', 'java Main']);
		// The same start read again (a status change, a reload) does not move it up...
		list = rememberAgentCommand(list, { command: 'java Main', at: 1 });
		assert.deepStrictEqual(visibleAgentCommands(list).map(entry => entry.command), ['npm run dev', 'java Main']);
		// ...but a later start does, and an address it printed sticks.
		list = rememberAgentCommand(list, { command: 'java Main', at: 3, web: true });
		list = rememberAgentCommand(list, { command: 'java Main', at: 4 });
		assert.deepStrictEqual(visibleAgentCommands(list).map(entry => [entry.command, !!entry.web]), [['java Main', true], ['npm run dev', false]]);
		// Removed: the start it came from does not bring it back; a newer one does.
		list = forgetAgentCommand(list, { command: 'npm run dev', at: 10 });
		list = rememberAgentCommand(list, { command: 'npm run dev', at: 2 });
		assert.deepStrictEqual(visibleAgentCommands(list).map(entry => entry.command), ['java Main']);
		list = rememberAgentCommand(list, { command: 'npm run dev', at: 11 });
		assert.deepStrictEqual(visibleAgentCommands(list).map(entry => entry.command), ['npm run dev', 'java Main']);
		// The same command in another folder is another entry.
		list = rememberAgentCommand(list, { command: 'npm run dev', cwd: 'apps/web', at: 12 });
		assert.strictEqual(visibleAgentCommands(list).length, 3);
		for (let i = 0; i < 10; i++) {
			list = rememberAgentCommand(list, { command: `cmd ${i}`, at: 20 + i });
		}
		assert.deepStrictEqual(visibleAgentCommands(list).map(entry => entry.command), ['cmd 9', 'cmd 8', 'cmd 7', 'cmd 6', 'cmd 5']);
	});
});
