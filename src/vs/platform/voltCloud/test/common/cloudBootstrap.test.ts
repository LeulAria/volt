/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { bootstrapScript, CLOUD_CLAUDE_ENV_COMMAND, CLOUD_CLAUDE_TOKEN_FILE, CLOUD_LINK_KEY_FILE, findClaudeSetupToken, isClaudeSetupToken, scanForCredentials } from '../../common/cloudBootstrap.js';

suite('Volt cloud: bootstrap script', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const script = (relayUrl?: string) => bootstrapScript({ workerId: 'wtest01', host: 'volt-wtest01', region: 'us-east-1', paramPrefix: '/volt/test', hours: 1, ...(relayUrl ? { relayUrl } : {}) });

	test('the bubblewrap build installs the C headers gcc needs', () => {
		// Found on EC2 (2026-12-27): gcc without recommends lacks libc6-dev, meson reports
		// "Compiler cc cannot compile programs" and the machine never starts its runner.
		for (const text of [script(), script('https://relay.example.com')]) {
			const install = text.split('\n').find(line => line.includes('meson ninja-build'));
			assert.ok(install, 'the build tools are installed');
			assert.match(install, /\blibc6-dev\b/);
		}
	});

	test('a failed bubblewrap build step stops the build', () => {
		// `set -e` is ignored in a subshell on the left of ||, so every build command is chained.
		const text = script('https://relay.example.com');
		const start = text.indexOf('BWRAP_BUILD="$(mktemp -d)"');
		const end = text.indexOf('did not build', start);
		assert.ok(start >= 0 && end > start, 'the build block is there');
		const block = text.slice(start, end);
		assert.doesNotMatch(block, /set -e/);
		for (const step of ['meson setup', 'ninja -C _build', 'install -m 0755 _build/bwrap']) {
			const line = block.split('\n').find(candidate => candidate.includes(step));
			assert.ok(line, `${step} is in the build`);
			if (!step.startsWith('install')) {
				assert.match(line, /&&\s*$/, `${step} is chained to the next command`);
			}
		}
	});

	test('a relay machine with a Claude token reads it once from SSM for its runner', () => {
		const text = bootstrapScript({ workerId: 'wtest01', host: 'volt-wtest01', region: 'us-east-1', paramPrefix: '/volt/test', hours: 1, relayUrl: 'https://relay.example.com', claudeToken: true });
		assert.ok(text.includes('--name "/volt/test/claude-token" --with-decryption'), 'reads the parameter');
		assert.ok(text.includes('delete-parameter --region us-east-1 --name "/volt/test/claude-token"'), 'deletes it once read');
		assert.ok(text.includes(`Environment=CLAUDE_CODE_OAUTH_TOKEN_FILE=${CLOUD_CLAUDE_TOKEN_FILE}`), 'the runner gets the file');
		// The file is written before $data is handed to the agent's user, so it ends up theirs, 0600.
		assert.ok(text.indexOf(`claude=${CLOUD_CLAUDE_TOKEN_FILE}`) < text.indexOf('chown -R volt:volt "$runner" "$data"'));
		assert.deepStrictEqual(scanForCredentials(text), []);
	});

	test('without a Claude token nothing about it is in the script', () => {
		for (const text of [script(), script('https://relay.example.com')]) {
			assert.ok(!text.includes('claude-token'));
			assert.ok(!text.includes('CLAUDE_CODE_OAUTH_TOKEN_FILE'));
		}
	});

	const BASE = { workerId: 'wtest01', host: 'volt-wtest01', region: 'us-east-1', paramPrefix: '/volt/test', hours: 1 };

	test('no machine installs a desktop viewer', () => {
		for (const text of [script(), script('https://relay.example.com')]) {
			assert.ok(!/tailremote|sway|desktop_net|7443|7444/i.test(text));
		}
		assert.ok(!script('https://relay.example.com').includes('tailscale'), 'a relay machine joins no tailnet');
	});

	// Public values only: an endpoint id, a sidecar address with its SHA-256, and a PUBLIC ssh key.
	const LINK = {
		ownerId: 'ab'.repeat(32),
		sidecarUrl: 'https://downloads.example.com/volt-link/volt-link-0.1.0.tgz',
		sidecarSha256: '0123456789abcdef'.repeat(4),
		sshPublicKey: `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI${'Fq7'.repeat(14)}x`,
	};

	test('a Volt Link machine has no Tailscale and no relay: it serves a link to its owner only', () => {
		const text = bootstrapScript({ ...BASE, link: { ...LINK, relays: ['https://relay.example.com/'] } });
		assert.ok(!/tailscale|tskey|volt-runner|relay-code/i.test(text), 'no tailnet, no relay runner');
		// The key: from SSM into tmpfs, deleted there, decoded into a 0600 file of the agent's user, shredded.
		const read = text.indexOf('--name "/volt/test/link-key" --with-decryption');
		const deleted = text.indexOf('delete-parameter --region us-east-1 --name "/volt/test/link-key"');
		const decoded = text.indexOf(`(umask 077; base64 -d "$key" > ${CLOUD_LINK_KEY_FILE})`);
		const shredded = text.indexOf('shred -u "$key"', decoded);
		assert.ok(read >= 0 && read < deleted && deleted < decoded && decoded < shredded, 'read once, deleted, decoded, shredded');
		assert.ok(text.includes('key=/run/volt-cloud/link-key'), 'into tmpfs');
		assert.ok(text.includes(`chown volt:volt ${CLOUD_LINK_KEY_FILE}`) && text.includes(`chmod 600 ${CLOUD_LINK_KEY_FILE}`));
		assert.ok(text.includes(`-eq 32 ] && linked=1`), 'a key is 32 bytes');
		// The sidecar: https only, checked before anything of it runs, no install scripts.
		const download = text.indexOf(`curl -fsSL --proto '=https' --tlsv1.2 -o "$pkg" "${LINK.sidecarUrl}"`);
		const check = text.indexOf(`echo "${LINK.sidecarSha256}  $pkg" | sha256sum -c -`);
		const unpack = text.indexOf('tar -xzf "$pkg"');
		const install = text.indexOf('npm install --omit=dev --ignore-scripts');
		assert.ok(download >= 0 && download < check && check < unpack && unpack < install, 'download, check, unpack, install');
		// The unit: the agent's user, the Volt server's TLS listener, the owner and nobody else.
		const unit = text.slice(text.indexOf("cat > /etc/systemd/system/volt-link.service <<'EOF'"), text.indexOf('systemctl enable --now volt-link.service'));
		assert.ok(unit.includes('User=volt') && unit.includes('Restart=always'));
		assert.ok(unit.includes(`serve --dir /home/volt/.volt-link --key-file ${CLOUD_LINK_KEY_FILE} --forward 127.0.0.1:47802 --trust ${LINK.ownerId}:volt,ssh,ports --relay https://relay.example.com --name volt-wtest01`));
		assert.strictEqual((unit.match(/--trust /g) ?? []).length, 1, 'one trusted peer');
		assert.ok(!/--forward (?!127\.0\.0\.1:)/.test(unit), 'loopback only');
		// SSH: the public key, for the agent's user only.
		assert.ok(text.includes(`echo "${LINK.sshPublicKey}" > /home/volt/.ssh/authorized_keys`));
		assert.ok(!text.includes('/home/ubuntu/.ssh'), 'the admin user gets no key');
		// The link is up before the long installs, and the Volt server keeps its flags.
		assert.ok(text.indexOf('stage "joined"') < text.indexOf('stage "installing: system packages"'));
		assert.ok(text.includes('--user-data-dir %h/.config/volt-server --host 0.0.0.0 --port 47800'));
		assert.ok(text.trimEnd().endsWith('step "bootstrap finished"'));
		assert.deepStrictEqual(scanForCredentials(text), []);
	});

	test('a Volt Link script holds no secret, and refuses one', () => {
		const text = bootstrapScript({ ...BASE, link: LINK });
		assert.ok(!/PRIVATE KEY|sk-ant-|--secret|--code/.test(text));
		assert.ok(!text.includes('--relay '), 'no relay given: the sidecar uses its defaults');
		// A private key handed in by mistake never reaches a script.
		const privateKey = ['-----BEGIN OPENSSH', 'PRIVATE KEY-----'].join(' ');
		assert.throws(() => bootstrapScript({ ...BASE, link: { ...LINK, sshPublicKey: privateKey } }), /link\.sshPublicKey/);
		assert.throws(() => bootstrapScript({ ...BASE, link: { ...LINK, sshPublicKey: `${LINK.sshPublicKey} me@mac; id` } }), /link\.sshPublicKey/);
	});

	test('a Volt Link sidecar address is https only, and nothing in it can break out of the script', () => {
		for (const sidecarUrl of ['http://downloads.example.com/volt-link.tgz', 'ftp://downloads.example.com/volt-link.tgz', 'https://downloads.example.com/$(id).tgz', 'https://downloads.example.com/a b.tgz', 'https://u:p@downloads.example.com/x.tgz', 'https://downloads.example.com/x.tgz?sig=1', 'https://downloads.example.com/x.tgz"; rm -rf /']) {
			assert.throws(() => bootstrapScript({ ...BASE, link: { ...LINK, sidecarUrl } }), /link\.sidecarUrl/, sidecarUrl);
		}
		for (const sidecarSha256 of ['', 'abc', 'g'.repeat(64), 'A'.repeat(64), `${'a'.repeat(64)} x`]) {
			assert.throws(() => bootstrapScript({ ...BASE, link: { ...LINK, sidecarSha256 } }), /link\.sidecarSha256/, sidecarSha256);
		}
		for (const relay of ['http://relay.example.com', 'https://relay.example.com/$(id)', 'https://relay.example.com --trust x']) {
			assert.throws(() => bootstrapScript({ ...BASE, link: { ...LINK, relays: [relay] } }), /link\.relays/, relay);
		}
	});

	test('the owner of a Volt Link machine is an endpoint id and nothing else', () => {
		assert.ok(bootstrapScript({ ...BASE, link: { ...LINK, ownerId: 'a2'.repeat(26) } }).includes(`--trust ${'a2'.repeat(26)}:volt,ssh,ports`), 'base32 form');
		for (const ownerId of ['', 'abc', 'AB'.repeat(32), `${'ab'.repeat(32)}:volt`, `${'ab'.repeat(31)}a `, `${'ab'.repeat(32)} --trust ${'cd'.repeat(32)}`, 'ab'.repeat(33)]) {
			assert.throws(() => bootstrapScript({ ...BASE, link: { ...LINK, ownerId } }), /link\.ownerId/, ownerId);
		}
	});

	test('Volt Link is not combined with Volt Relay', () => {
		assert.throws(() => bootstrapScript({ ...BASE, link: LINK, relayUrl: 'https://relay.example.com' }), /not both/);
	});

	test('a Volt Link machine with a Claude token gives it to its Volt server from a file', () => {
		const text = bootstrapScript({ ...BASE, link: LINK, claudeToken: true });
		const read = text.indexOf('--name "/volt/test/claude-token" --with-decryption');
		const unit = text.indexOf('cat > /home/volt/.config/systemd/user/volt-server.service');
		assert.ok(read >= 0 && read < unit, 'read before the server starts');
		assert.ok(text.includes('delete-parameter --region us-east-1 --name "/volt/test/claude-token"'), 'deleted once read');
		assert.ok(text.includes(`Environment=CLAUDE_CODE_OAUTH_TOKEN_FILE=${CLOUD_CLAUDE_TOKEN_FILE}`));
		assert.ok(text.includes(`ExecStart=${CLOUD_CLAUDE_ENV_COMMAND} $electron --disable-sigusr1`), 'the server starts through the wrapper');
		assert.ok(text.includes('file="${CLAUDE_CODE_OAUTH_TOKEN_FILE:-}"'), 'the wrapper reads the file named in its environment');
		assert.ok(!/CLAUDE_CODE_OAUTH_TOKEN=(?!"\$\(tr )/.test(text), 'the token is never written into the script or a unit');
		assert.ok(text.includes('chown volt:volt "$claude" && chmod 600 "$claude"'));
		assert.deepStrictEqual(scanForCredentials(text), []);
		// Without a token: no wrapper, and the interactive sign-in is what there is.
		const plain = bootstrapScript({ ...BASE, link: LINK });
		assert.ok(!plain.includes('claude-token') && !plain.includes(CLOUD_CLAUDE_ENV_COMMAND));
		assert.ok(plain.includes('ExecStart=$electron --disable-sigusr1'));
	});

	test('a setup token is recognised only with nothing glued to it', () => {
		const token = `sk-ant-oat01-${'a1B2_c3-'.repeat(12)}`;
		assert.ok(isClaudeSetupToken(token));
		assert.ok(!isClaudeSetupToken(`${token} Store this token`), 'words after it');
		assert.ok(!isClaudeSetupToken(`sk-ant-api03-${'a'.repeat(80)}`), 'an API key is not a setup token');
		assert.ok(!isClaudeSetupToken('sk-ant-oat01-short'));
	});

	test('the setup token is found in what claude setup-token printed, wrapped or not', () => {
		const token = `sk-ant-oat01-${'Ab3_x-9Q'.repeat(12)}AA`;
		const page = (body: string) => ` ✔ Long-lived authentication token created\n\n Your OAuth token (valid for 1 year):\n\n${body}\n\n Store this token securely. You won't be able to see it again.\n`;
		assert.strictEqual(findClaudeSetupToken(page(token)), token, 'on one line');
		assert.strictEqual(findClaudeSetupToken(page(`${token.slice(0, 50)}\n${token.slice(50, 90)}\n${token.slice(90)}`)), token, 'wrapped at the terminal width');
		assert.strictEqual(findClaudeSetupToken(page(token).replace(/\n/g, '\r\n')), token, 'with CRLF');
		assert.strictEqual(findClaudeSetupToken(' Use this token by setting: export CLAUDE_CODE_OAUTH_TOKEN=<token>\n'), undefined, 'no token yet');
		assert.strictEqual(findClaudeSetupToken(`${token.slice(0, 30)}\n`), undefined, 'cut short');
	});
});
