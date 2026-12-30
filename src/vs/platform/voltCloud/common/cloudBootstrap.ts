/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The EC2 user-data that turns a stock Ubuntu 24.04 instance into a Volt worker, and the scan that
// keeps credentials out of it. The script was verified by hand on Ubuntu 24.04 arm64 (2026-12-27).

/** Where the worker says how far it is; `ssh volt@<host> cat` reads it. */
export const CLOUD_STAGE_FILE = '/var/lib/volt-cloud/stage';
/** The hard expiry as epoch seconds; `volt-cloud-guard` (re)arms the poweroff timer from it. */
export const CLOUD_EXPIRY_FILE = '/var/lib/volt-cloud/expires-at';
export const CLOUD_GUARD_COMMAND = '/usr/local/sbin/volt-cloud-guard';
export const CLOUD_AGENT_USER = 'volt';
/** The stock image's admin user: the only one with sudo. */
export const CLOUD_ADMIN_USER = 'ubuntu';
export const CLOUD_WORKSPACE_PATH = '/home/volt/work';
export const CLOUD_SERVER_PORT = 47800;
export const CLOUD_SERVER_TOKEN_FILE = '/home/volt/.config/volt-server/agentServer/token';
export const CLOUD_JOIN_KEY_PARAMETER = 'ts-authkey';
/** The SSM parameter a Volt Relay machine reads its single-use pairing code from. */
export const CLOUD_RELAY_CODE_PARAMETER = 'relay-code';
/** The SSM parameter a Volt Relay machine reads the user's Claude setup-token from, when they gave one. */
export const CLOUD_CLAUDE_TOKEN_PARAMETER = 'claude-token';
/** Where the runner finds that token (0600, the agent's user): its CLAUDE_CODE_OAUTH_TOKEN_FILE. */
export const CLOUD_CLAUDE_TOKEN_FILE = '/home/volt/.volt-runner/claude-token';
/**
 * With a Claude token, the Volt server of a Volt Link machine starts through this: it hands the
 * token in that file to Claude Code as CLAUDE_CODE_OAUTH_TOKEN (environment, never an argument).
 */
export const CLOUD_CLAUDE_ENV_COMMAND = '/usr/local/bin/volt-claude-env';
/** The SSM parameter a Volt Link machine reads its link key from (32 bytes, base64). */
export const CLOUD_LINK_KEY_PARAMETER = 'link-key';
/** The link's state on the machine (0700, the agent's user) and its key (32 raw bytes, 0600). */
export const CLOUD_LINK_DIR = '/home/volt/.volt-link';
export const CLOUD_LINK_KEY_FILE = '/home/volt/.volt-link/link.key';
/** Where the `volt-link` sidecar is unpacked (root's, read-only to the agent's user). */
export const CLOUD_LINK_INSTALL_DIR = '/opt/volt-link';
/** What this computer may open on the machine: its Volt server, its sshd and its loopback ports. */
export const CLOUD_LINK_GRANTS = 'volt,ssh,ports';
/** Where the relay runner lives on the machine, and where it keeps its token. */
export const CLOUD_RUNNER_DIR = '/home/volt/.volt/runner';
export const CLOUD_RUNNER_DATA_DIR = '/home/volt/.volt-runner';
/**
 * The desktop view: TailRemote (https://github.com/LewisOrton/tailremote, AGPL-3.0, installed from
 * its own release, never linked into Volt) streaming a headless Sway session to a browser on the
 * same tailnet. Its engine only talks to Tailscale addresses, so it needs the tailnet.
 */
export const TAILREMOTE_VERSION = '2.5.0';
/** SHA-256 of that release's .deb by Volt architecture, from its GitHub release page. */
export const TAILREMOTE_SHA256: { readonly arm64: string; readonly x64: string } = {
	arm64: '2ed230fa9826ab986533fe3112faeb96f71a5825c0c0995d61310ed9b336d951',
	x64: 'b585bbd644601b1de4b0032b5c5040f60c0bc4d733576f57d358b385742bc1f4',
};
/** TailRemote's page: 7443 over Tailscale (HTTPS), 7444 in its direct mode (a token in the link). */
export const CLOUD_DESKTOP_PORT = 7443;
export const CLOUD_DESKTOP_DIRECT_PORT = 7444;
/** How far the desktop view is: "installing", "ready" or "failed:<why>". World-readable, no secret. */
export const CLOUD_DESKTOP_STATE_FILE = '/var/lib/volt-cloud/desktop';
/** What TailRemote printed about itself (its link, with its token when it has one). 0600, the agent's user. */
export const CLOUD_DESKTOP_ACCESS_FILE = '/home/volt/.volt-desktop/access';
export const VOLT_RELEASE_FEED = 'https://raw.githubusercontent.com/LeulAria/VOLT/volt-update-feed';

export interface ICloudBootstrapOptions {
	/** The worker id, e.g. "w3f9a1c". */
	readonly workerId: string;
	/** The tailnet host name the worker takes, e.g. "volt-w3f9a1c". */
	readonly host: string;
	readonly region: string;
	/** The SSM path the join key appears under, e.g. "/volt-fabric/desktop/w3f9a1c". */
	readonly paramPrefix: string;
	/** Hard lifetime in hours; the VM powers itself off (and so terminates) after it. 0: no lifetime, no timer. */
	readonly hours: number;
	readonly port?: number;
	/** The release channel of the Volt build to install (default stable). */
	readonly channel?: string;
	/**
	 * Set: the machine does not join a tailnet. It pairs a runner with this relay (a public https
	 * origin) using the single-use code at `<paramPrefix>/relay-code`, and takes work from it.
	 */
	readonly relayUrl?: string;
	/**
	 * Set: the machine joins no tailnet and pairs with no relay. It runs the `volt-link` sidecar with
	 * the key at `<paramPrefix>/link-key`, serving its Volt server, sshd and loopback ports to
	 * `ownerId` only. Not with `relayUrl` or `desktop`.
	 */
	readonly link?: ICloudBootstrapLink;
	/**
	 * With `relayUrl` or `link`: the user's Claude setup-token waits at `<paramPrefix>/claude-token`.
	 * The machine reads it once into a file only the agent's user reads, deletes it from SSM, and the
	 * runner (the Volt server, with `link`) gives it to Claude Code. Without it Claude is not signed in.
	 */
	readonly claudeToken?: boolean;
	/**
	 * A desktop view: the machine runs a headless Sway session and TailRemote, reachable from the
	 * tailnet only. With `relayUrl` the machine then ALSO joins the tailnet (the relay keeps its
	 * tasks), with the join key at `<paramPrefix>/ts-authkey`; if that fails the machine still
	 * starts, without a desktop. Nothing here can fail the machine.
	 */
	readonly desktop?: boolean;
}

/** What a Volt Link machine is told at launch. Every field is public: no key is among them. */
export interface ICloudBootstrapLink {
	/** The link endpoint id of the computer that launches the machine: the only peer it trusts. */
	readonly ownerId: string;
	/** Relay URLs (https) for when no direct path opens; none: the sidecar's default relays. */
	readonly relays?: readonly string[];
	/** The sidecar tarball, https only. */
	readonly sidecarUrl: string;
	/** Its SHA-256, 64 hex characters: checked before anything of it runs. */
	readonly sidecarSha256: string;
	/** The ed25519 PUBLIC key ("ssh-ed25519 AAAA...") that may sign in as the agent's user. */
	readonly sshPublicKey: string;
}

// Each kind of credential that has ever been near this code. Global, for redaction.
const CREDENTIAL_PATTERNS: readonly { readonly name: string; readonly pattern: RegExp }[] = [
	{ name: 'Tailscale key', pattern: /tskey-[A-Za-z0-9_-]+/g },
	{ name: 'Volt Relay token', pattern: /\bvr[rc]_[A-Za-z0-9_-]{16,}/g },
	{ name: 'Anthropic API key', pattern: /sk-ant-[A-Za-z0-9_-]+/g },
	{ name: 'AWS access key id', pattern: /\bAKIA[0-9A-Z]{16}\b/g },
	{ name: 'AWS temporary access key id', pattern: /\bASIA[0-9A-Z]{16}\b/g },
	{ name: 'private key', pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----)?/g },
	{ name: 'Google client secret', pattern: /GOCSPX-[A-Za-z0-9_-]+/g },
	{ name: 'GitHub token', pattern: /\bghp_[A-Za-z0-9]{20,}\b/g },
	{ name: 'GitHub fine-grained token', pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
];

/**
 * Whether a value has the shape of a token from `claude setup-token` ("sk-ant-oat01-…"), with nothing
 * glued on. Reading one off Claude's terminal UI once picked up the next words, and the machine got a 401.
 */
export function isClaudeSetupToken(value: string): boolean {
	return /^sk-ant-oat\d{2}-[A-Za-z0-9_-]{40,400}$/.test(value);
}

/**
 * The setup-token in what `claude setup-token` printed to a terminal (escape codes already removed),
 * or undefined. Claude's terminal UI breaks a token wider than the terminal across lines, so a line
 * made only of token characters right after it is part of it. The words around it never are.
 */
export function findClaudeSetupToken(output: string): string | undefined {
	const lines = output.replace(/\r/g, '').split('\n');
	let found: string | undefined;
	for (let i = 0; i < lines.length; i++) {
		const start = /sk-ant-oat\d{2}-[A-Za-z0-9_-]*/.exec(lines[i]);
		if (!start) {
			continue;
		}
		let token = start[0];
		// Wrapped only when the token runs to the end of its line.
		if (lines[i].slice(start.index + token.length).trim() === '') {
			for (let j = i + 1; j < lines.length && /^[A-Za-z0-9_-]+$/.test(lines[j].trim()); j++) {
				token += lines[j].trim();
			}
		}
		if (isClaudeSetupToken(token)) {
			found = token;
		}
	}
	return found;
}

/** The kinds of credential a text looks like it holds (their names, never their values). */
export function scanForCredentials(text: string): string[] {
	const found: string[] = [];
	for (const { name, pattern } of CREDENTIAL_PATTERNS) {
		pattern.lastIndex = 0;
		if (pattern.test(text)) {
			found.push(name);
		}
	}
	return found;
}

/** The text with everything that looks like a credential, and each of `secrets`, replaced. */
export function redactCredentials(text: string, secrets: readonly string[] = []): string {
	let redacted = text;
	for (const secret of secrets) {
		if (secret.length >= 6) {
			redacted = redacted.split(secret).join('[redacted]');
		}
	}
	for (const { pattern } of CREDENTIAL_PATTERNS) {
		pattern.lastIndex = 0;
		redacted = redacted.replace(pattern, '[redacted]');
	}
	return redacted;
}

/**
 * The page to open for a machine's desktop, from what TailRemote printed on the machine (`tailremote
 * url` / `status`). Only a link to the machine itself (one of `hosts`: its tailnet names and
 * addresses) on one of TailRemote's ports is taken, since the text comes from the machine; a link
 * with a token wins. Nothing usable: TailRemote's page on the tailnet name.
 */
export function desktopViewerUrl(output: string, hosts: readonly string[], fallbackHost: string): string {
	const known = new Set(hosts.filter(Boolean).map(host => host.toLowerCase()));
	let best: { url: string; score: number } | undefined;
	for (const match of output.matchAll(/https?:\/\/[^\s"'<>\x1b]+/g)) {
		let url: URL;
		try {
			url = new URL(match[0].replace(/[.,;)\]]+$/, ''));
		} catch {
			continue;
		}
		const port = Number(url.port);
		if (!known.has(url.hostname.toLowerCase()) || (port !== CLOUD_DESKTOP_PORT && port !== CLOUD_DESKTOP_DIRECT_PORT) || url.username || url.password) {
			continue;
		}
		const score = (url.search.length > 1 || url.hash.length > 1 ? 2 : 0) + (url.protocol === 'https:' ? 1 : 0);
		if (!best || score > best.score) {
			best = { url: url.toString(), score };
		}
	}
	return best?.url ?? `https://${fallbackHost}:${CLOUD_DESKTOP_PORT}/`;
}

function checked(name: string, value: string, pattern: RegExp): string {
	if (!pattern.test(value)) {
		throw new Error(`Cloud bootstrap: "${name}" has characters a worker script may not contain.`);
	}
	return value;
}

/**
 * The last step of a machine with a desktop view, after it is ready for work: a headless Sway
 * session as a systemd user unit of the agent's user, and the pinned TailRemote streaming it.
 * Verified by hand on Ubuntu 24.04 arm64 (2026-12-27, TailRemote 2.5.1): HEADLESS-1 at 1920x1080,
 * software x264, PipeWire and the wlr portal. Every failure is written to the state file and the
 * script goes on.
 */
function desktopBlock(): string {
	const user = CLOUD_AGENT_USER;
	const home = `/home/${user}`;
	const asUser = (command: string) => `runuser -l ${user} -c 'export XDG_RUNTIME_DIR=/run/user/$(id -u); ${command}'`;
	return `
# 6. Desktop view: TailRemote ${TAILREMOTE_VERSION} on a headless Sway session. Optional.
desktop() { echo "$1" > ${CLOUD_DESKTOP_STATE_FILE}.tmp && chmod 644 ${CLOUD_DESKTOP_STATE_FILE}.tmp && mv ${CLOUD_DESKTOP_STATE_FILE}.tmp ${CLOUD_DESKTOP_STATE_FILE}; step "desktop: $1"; }
desktop_fail() { desktop "failed:$1"; desktop_net=; }
if [ -n "$desktop_net" ]; then
	desktop "installing"
	apt-get install -y -q --no-install-recommends sway foot xwayland pipewire wireplumber \\
		xdg-desktop-portal xdg-desktop-portal-wlr dbus-user-session fonts-dejavu-core >/dev/null 2>&1 \\
		|| desktop_fail "the desktop packages did not install"
else
	desktop "failed:the machine did not join your tailnet"
fi
if [ -n "$desktop_net" ]; then
	# The pinned release, checked against its SHA-256 before it is installed.
	case "$arch" in
		arm64) deb=tailremote-arm64.deb; sum=${TAILREMOTE_SHA256.arm64} ;;
		*) deb=tailremote-amd64.deb; sum=${TAILREMOTE_SHA256.x64} ;;
	esac
	pkg="$(mktemp -d)/tailremote.deb"
	if ! curl -fsSL -o "$pkg" "https://github.com/LewisOrton/tailremote/releases/download/v${TAILREMOTE_VERSION}/$deb"; then
		desktop_fail "the TailRemote download failed"
	elif ! echo "$sum  $pkg" | sha256sum -c - >/dev/null 2>&1; then
		desktop_fail "the TailRemote download does not match its SHA-256"
	elif ! apt-get install -y -q "$pkg" >/dev/null 2>&1; then
		desktop_fail "TailRemote did not install"
	fi
	rm -rf "$(dirname "$pkg")"
fi
if [ -n "$desktop_net" ]; then
	# TailRemote publishes its page inside the tailnet with Tailscale Serve, as the agent's user.
	# Never Funnel: nothing of the desktop is reachable from the internet.
	tailscale set --operator=${user} >/dev/null 2>&1 || step "desktop: could not let ${user} use Tailscale Serve"
	install -d -o ${user} -g ${user} ${home}/.config/sway ${home}/.config/xdg-desktop-portal-wlr \\
		${home}/.config/systemd/user/tailremote-host.service.d
	install -d -m 700 -o ${user} -g ${user} $(dirname ${CLOUD_DESKTOP_ACCESS_FILE})
	cat > ${home}/.config/sway/config <<'EOF'
# Volt desktop view: one virtual screen, a terminal in the work folder.
output HEADLESS-1 resolution 1920x1080 position 0 0 bg #1e1e1e solid_color
default_border pixel 1
# Hand the session to the user's services (PipeWire, the portal), then start TailRemote in it.
exec sh -c 'dbus-update-activation-environment --systemd WAYLAND_DISPLAY SWAYSOCK XDG_CURRENT_DESKTOP=sway; systemctl --user try-restart xdg-desktop-portal.service xdg-desktop-portal-wlr.service; systemctl --user restart tailremote-host.service'
exec foot --working-directory=${CLOUD_WORKSPACE_PATH}
EOF
	# The portal would ask which screen to share; there is one, and nobody to ask.
	cat > ${home}/.config/xdg-desktop-portal-wlr/config <<'EOF'
[screencast]
chooser_type=none
output_name=HEADLESS-1
max_fps=60
EOF
	cat > ${home}/.config/systemd/user/volt-desktop.service <<'EOF'
[Unit]
Description=Volt desktop view: headless Sway session
After=pipewire.service

[Service]
Environment=WLR_BACKENDS=headless
Environment=WLR_LIBINPUT_NO_DEVICES=1
Environment=WLR_RENDERER=pixman
Environment=XDG_CURRENT_DESKTOP=sway
Environment=XDG_SESSION_TYPE=wayland
ExecStart=/usr/bin/sway
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
EOF
	cat > ${home}/.config/systemd/user/tailremote-host.service.d/volt.conf <<'EOF'
[Unit]
After=volt-desktop.service
Wants=volt-desktop.service
EOF
	chown -R ${user}:${user} ${home}/.config/sway ${home}/.config/xdg-desktop-portal-wlr ${home}/.config/systemd
	${CLOUD_GUARD_COMMAND}
	# Sway starts TailRemote once its session is up (the exec in its config); the unit is enabled for later boots.
	${asUser('systemctl --user daemon-reload && systemctl --user enable --now pipewire.socket wireplumber.service >/dev/null 2>&1; systemctl --user enable tailremote-host.service >/dev/null 2>&1; systemctl --user enable --now volt-desktop.service')} \\
		|| desktop_fail "the desktop session did not start"
fi
if [ -n "$desktop_net" ]; then
	for _ in $(seq 1 30); do
		${asUser('systemctl --user is-active --quiet tailremote-host.service')} && break
		sleep 2
	done
	if ${asUser('systemctl --user is-active --quiet tailremote-host.service')}; then
		sleep 3
		# What TailRemote says about itself (its link, and its token when it has one): the agent's user only.
		(umask 077; ${asUser('tailremote status 2>&1; tailremote url 2>/dev/null')} > ${CLOUD_DESKTOP_ACCESS_FILE})
		chown ${user}:${user} ${CLOUD_DESKTOP_ACCESS_FILE}; chmod 600 ${CLOUD_DESKTOP_ACCESS_FILE}
		desktop "ready"
	else
		desktop_fail "TailRemote did not start"
	fi
fi
`;
}

/**
 * The user-data script. Runs once as root. CONTAINS NO SECRET: the one credential the VM needs
 * at boot (its Tailscale join key, or its Volt Relay pairing code) is read from an SSM SecureString by the instance role into
 * tmpfs, used once and deleted. Throws when a value could break out of the script, or when the
 * result looks like it holds a credential.
 *
 * In order of what the user waits for: expiry first, then the tailnet (so Volt can watch the
 * rest), then packages, the agent's user and the Volt server.
 *
 * With `relayUrl` there is no Tailscale at all: the single-use pairing code takes the join key's
 * place (same SSM path, same rules) and is traded for the runner's token at once, since a code
 * lives 15 minutes. The last step starts the relay runner instead of the Volt server; the runner
 * coming online on the relay is how Volt sees the machine is ready.
 *
 * With `link` there is no Tailscale either: the machine's link key takes the join key's place (same
 * SSM path, same rules), the `volt-link` sidecar serves the Volt server's TLS listener, sshd and the
 * machine's loopback ports to the launching computer's endpoint id only, and the Volt server starts
 * as on a tailnet machine. Only public values are in the script: ids, a public ssh key, addresses.
 */
export function bootstrapScript(o: ICloudBootstrapOptions): string {
	const worker = checked('workerId', o.workerId, /^[a-z0-9-]{1,32}$/);
	const host = checked('host', o.host, /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
	const region = checked('region', o.region, /^[a-z]{2}(?:-[a-z]+)+-\d{1,2}$/);
	const param = checked('paramPrefix', o.paramPrefix, /^(?:\/[A-Za-z0-9_.-]+)+$/);
	const channel = checked('channel', o.channel ?? 'stable', /^[a-z]{1,16}$/);
	const port = o.port ?? CLOUD_SERVER_PORT;
	if (!Number.isInteger(port) || port < 1024 || port > 65535) {
		throw new Error('Cloud bootstrap: the server port must be between 1024 and 65535.');
	}
	if (!Number.isFinite(o.hours) || o.hours < 0 || o.hours > 24) {
		throw new Error('Cloud bootstrap: the lifetime must be between 0 and 24 hours.');
	}
	const seconds = Math.round(o.hours * 3600);
	const relay = o.relayUrl === undefined ? undefined : checked('relayUrl', o.relayUrl, /^https:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?(?:\/[A-Za-z0-9._~/-]*)?$/).replace(/\/+$/, '');

	const httpsUrl = /^https:\/\/[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?(?::\d{1,5})?(?:\/[A-Za-z0-9._~%+/-]*)?$/;
	const link = o.link === undefined ? undefined : {
		ownerId: checked('link.ownerId', o.link.ownerId, /^(?:[0-9a-f]{64}|[a-z2-7]{52})$/),
		sidecarUrl: checked('link.sidecarUrl', o.link.sidecarUrl, httpsUrl),
		sidecarSha256: checked('link.sidecarSha256', o.link.sidecarSha256, /^[0-9a-f]{64}$/),
		sshPublicKey: checked('link.sshPublicKey', o.link.sshPublicKey, /^ssh-ed25519 [A-Za-z0-9+/]{60,100}={0,2}$/),
		relays: (o.link.relays ?? []).map(url => checked('link.relays', url, httpsUrl).replace(/\/+$/, '')),
	};
	if (link && relay !== undefined) {
		throw new Error('Cloud bootstrap: a machine connects over Volt Link or through Volt Relay, not both.');
	}
	if (link && o.desktop) {
		throw new Error('Cloud bootstrap: the desktop view needs the tailnet; a Volt Link machine has none.');
	}

	const desktop = !!o.desktop;
	// A key in SSM: read once into tmpfs ("$key"), then deleted there. By default the tailnet join key.
	const readJoinKey = (tries: number, parameter: string = CLOUD_JOIN_KEY_PARAMETER, what: string = 'join key') => `for _ in $(seq 1 ${tries}); do
	if (umask 077; aws ssm get-parameter --region ${region} --name "${param}/${parameter}" --with-decryption \\
			--query Parameter.Value --output text > "$key" 2>/dev/null) && [ -s "$key" ]; then
		aws ssm delete-parameter --region ${region} --name "${param}/${parameter}" >/dev/null 2>&1 \\
			&& step "${what} read and deleted from SSM"
		break
	fi
	sleep 2
done`;

	// Claude: the user's own setup-token, put in SSM before the launch. Read once into a file only
	// the agent's user reads, then deleted from SSM.
	const readClaudeToken = `claude=${CLOUD_CLAUDE_TOKEN_FILE}
for _ in $(seq 1 30); do
	if (umask 077; aws ssm get-parameter --region ${region} --name "${param}/${CLOUD_CLAUDE_TOKEN_PARAMETER}" --with-decryption \\
			--query Parameter.Value --output text > "$claude" 2>/dev/null) && [ -s "$claude" ]; then
		aws ssm delete-parameter --region ${region} --name "${param}/${CLOUD_CLAUDE_TOKEN_PARAMETER}" >/dev/null 2>&1 \\
			&& step "Claude token read and deleted from SSM"
		break
	fi
	sleep 2
done
[ -s "$claude" ] || { rm -f "$claude"; step "no Claude token: Claude Code is not signed in on this machine"; }
`;
	const linkClaude = !!link && !!o.claudeToken;

	// Steps 2 and 3 of a Volt Link machine. The link comes up before the long installs, so the
	// computer that launched the machine can watch the rest over it.
	const linkConnect = link === undefined ? '' : `# 2. The AWS CLI (snap) and Node.js 20 or newer (the sidecar runs on it). This machine joins no
#    tailnet and pairs with no relay.
export DEBIAN_FRONTEND=noninteractive
for attempt in 1 2 3; do snap install aws-cli --classic >/dev/null && break; sleep 3; done
command -v aws >/dev/null || fail "the AWS CLI did not install"
node_ok() { command -v node >/dev/null 2>&1 && [ "$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)" -ge 20 ]; }
if ! node_ok; then
	for attempt in 1 2 3; do
		curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null 2>&1 && apt-get install -y -q nodejs >/dev/null 2>&1 && break
		sleep 3
	done
fi
node_ok || fail "Node.js did not install"
step "$(aws --version 2>&1 | cut -d' ' -f1), node $(node -v)"

# 3. Volt Link: this machine serves its Volt server, its sshd and its loopback ports to one peer,
#    the Volt that launched it, end-to-end encrypted. It connects out; nothing is opened to the internet.
#    The agent's user exists from here on (the link runs as it): no sudo, no instance metadata.
id ${CLOUD_AGENT_USER} >/dev/null 2>&1 || useradd --create-home --shell /bin/bash ${CLOUD_AGENT_USER}
${CLOUD_GUARD_COMMAND}
install -d -m 700 /run/volt-cloud
# The sidecar: https only, and checked against its SHA-256 before anything of it runs.
stage "installing: Volt Link"
pkg=/run/volt-cloud/volt-link.tgz
for attempt in 1 2 3; do curl -fsSL --proto '=https' --tlsv1.2 -o "$pkg" "${link.sidecarUrl}" && break; sleep 3; done
[ -s "$pkg" ] || fail "the Volt Link download failed"
echo "${link.sidecarSha256}  $pkg" | sha256sum -c - >/dev/null 2>&1 || fail "the Volt Link download does not match its SHA-256"
unpacked="$(mktemp -d)"
tar -xzf "$pkg" -C "$unpacked" --no-same-owner || fail "the Volt Link download did not unpack"
rm -f "$pkg"
# An npm tarball keeps its files under package/; a plain one has them at the top.
src="$unpacked"
[ -f "$src/package.json" ] || src="$(dirname "$(find "$unpacked" -mindepth 2 -maxdepth 2 -name package.json | head -1)")"
[ -f "$src/bin/volt-link.mjs" ] || fail "the Volt Link download is incomplete"
rm -rf ${CLOUD_LINK_INSTALL_DIR}
install -d -m 755 ${CLOUD_LINK_INSTALL_DIR}
cp -R "$src/." ${CLOUD_LINK_INSTALL_DIR}/
rm -rf "$unpacked"
# Its one dependency is a pinned prebuilt binding: no install script has to run.
(cd ${CLOUD_LINK_INSTALL_DIR} && npm install --omit=dev --ignore-scripts --no-fund --no-audit >/dev/null 2>&1) || fail "the Volt Link dependencies did not install"
chown -R root:root ${CLOUD_LINK_INSTALL_DIR}
chmod -R a+rX,go-w ${CLOUD_LINK_INSTALL_DIR}

# The link key: wait for it in SSM, read it once into tmpfs, delete it there. Never an argument.
key=/run/volt-cloud/${CLOUD_LINK_KEY_PARAMETER}
stage "waiting for the link key"
${readJoinKey(600, CLOUD_LINK_KEY_PARAMETER, 'link key')}
install -d -m 700 -o ${CLOUD_AGENT_USER} -g ${CLOUD_AGENT_USER} ${CLOUD_LINK_DIR}
linked=
if [ -s "$key" ]; then
	(umask 077; base64 -d "$key" > ${CLOUD_LINK_KEY_FILE}) 2>/dev/null && [ "$(stat -c %s ${CLOUD_LINK_KEY_FILE})" -eq 32 ] && linked=1
fi
shred -u "$key" 2>/dev/null || rm -f "$key"
[ -n "$linked" ] || { rm -f ${CLOUD_LINK_KEY_FILE}; fail "could not read the link key"; }
chown ${CLOUD_AGENT_USER}:${CLOUD_AGENT_USER} ${CLOUD_LINK_KEY_FILE}
chmod 600 ${CLOUD_LINK_KEY_FILE}

# SSH for the agent's user: one PUBLIC key, whose private half never leaves the computer that launched
# this machine. sshd is reached through the link only: the security group has no inbound rule.
install -d -m 700 -o ${CLOUD_AGENT_USER} -g ${CLOUD_AGENT_USER} /home/${CLOUD_AGENT_USER}/.ssh
echo "${link.sshPublicKey}" > /home/${CLOUD_AGENT_USER}/.ssh/authorized_keys
chown ${CLOUD_AGENT_USER}:${CLOUD_AGENT_USER} /home/${CLOUD_AGENT_USER}/.ssh/authorized_keys
chmod 600 /home/${CLOUD_AGENT_USER}/.ssh/authorized_keys

cat > /etc/systemd/system/volt-link.service <<'EOF'
[Unit]
Description=Volt Link
After=network-online.target
Wants=network-online.target

[Service]
User=${CLOUD_AGENT_USER}
Group=${CLOUD_AGENT_USER}
WorkingDirectory=${CLOUD_LINK_INSTALL_DIR}
ExecStart=/usr/bin/env node ${CLOUD_LINK_INSTALL_DIR}/bin/volt-link.mjs serve --dir ${CLOUD_LINK_DIR} --key-file ${CLOUD_LINK_KEY_FILE} --forward 127.0.0.1:${port + 2} --trust ${link.ownerId}:${CLOUD_LINK_GRANTS}${link.relays.map(url => ` --relay ${url}`).join('')} --name ${host}
Restart=always
RestartSec=2
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable --now volt-link.service >/dev/null 2>&1 || fail "Volt Link did not start"
stage "joined"

`;

	// Steps 2 and 3: how the machine connects back.
	const connect = link !== undefined ? linkConnect : relay === undefined ? `# 2. Tailscale (its install script adds the official apt repository) and the AWS CLI (snap).
export DEBIAN_FRONTEND=noninteractive
for attempt in 1 2 3; do curl -fsSL https://tailscale.com/install.sh | sh >/dev/null && break; sleep 3; done
command -v tailscale >/dev/null || fail "tailscale did not install"
for attempt in 1 2 3; do snap install aws-cli --classic >/dev/null && break; sleep 3; done
command -v aws >/dev/null || fail "the AWS CLI did not install"
step "$(tailscale version | head -1), $(aws --version 2>&1 | cut -d' ' -f1)"

# 3. Join the tailnet: wait for the one-off key in SSM, read it once into tmpfs, delete it.
install -d -m 700 /run/volt-cloud
key=/run/volt-cloud/${CLOUD_JOIN_KEY_PARAMETER}
stage "waiting for the join key"
${readJoinKey(600)}
joined=
if [ -s "$key" ]; then
	tailscale up --auth-key="file:$key" --ssh --hostname="${host}" >/dev/null 2>&1 && joined=1
fi
shred -u "$key" 2>/dev/null || rm -f "$key"
[ -n "$joined" ] || fail "could not join the tailnet"
stage "joined"
${desktop ? 'desktop_net=1\n' : ''}
` : `# 2. The AWS CLI (snap). This machine joins no tailnet: it connects out to a Volt Relay.
export DEBIAN_FRONTEND=noninteractive
for attempt in 1 2 3; do snap install aws-cli --classic >/dev/null && break; sleep 3; done
command -v aws >/dev/null || fail "the AWS CLI did not install"
step "$(aws --version 2>&1 | cut -d' ' -f1)"

# 3. Pair with the relay: wait for the single-use code in SSM, read it once into tmpfs, delete it,
#    and trade it for this runner's token right away. Neither is ever an argument or in a log.
install -d -m 700 /run/volt-cloud
code=/run/volt-cloud/${CLOUD_RELAY_CODE_PARAMETER}
token=/run/volt-cloud/relay-token
stage "waiting for the pairing code"
for _ in $(seq 1 600); do
	if (umask 077; aws ssm get-parameter --region ${region} --name "${param}/${CLOUD_RELAY_CODE_PARAMETER}" --with-decryption \\
			--query Parameter.Value --output text > "$code" 2>/dev/null) && [ -s "$code" ]; then
		aws ssm delete-parameter --region ${region} --name "${param}/${CLOUD_RELAY_CODE_PARAMETER}" >/dev/null 2>&1 \\
			&& step "pairing code read and deleted from SSM"
		break
	fi
	sleep 2
done
if [ -s "$code" ]; then
	VOLT_RELAY="${relay}" VOLT_NAME="${host}" VOLT_CODE_FILE="$code" VOLT_TOKEN_FILE="$token" python3 - >/dev/null 2>&1 <<'PY'
import json, os, urllib.request
code = open(os.environ['VOLT_CODE_FILE']).read().strip()
name = os.environ['VOLT_NAME']
body = json.dumps({'kind': 'runner', 'name': name, 'machineId': name, 'code': code}).encode()
request = urllib.request.Request(os.environ['VOLT_RELAY'] + '/api/pair', data=body, headers={'content-type': 'application/json', 'user-agent': 'volt-cloud-machine'})
with urllib.request.urlopen(request, timeout=30) as response:
	token = json.load(response)['token']
fd = os.open(os.environ['VOLT_TOKEN_FILE'], os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
os.write(fd, token.encode())
os.close(fd)
PY
fi
shred -u "$code" 2>/dev/null || rm -f "$code"
[ -s "$token" ] || fail "could not pair with the relay"
stage "joined"
${desktop ? `
# 3b. Desktop view: this machine also joins your tailnet, which is the only network its desktop
#     answers on. The relay keeps its tasks. Not joining costs the desktop, never the machine.
desktop_net=
for attempt in 1 2 3; do curl -fsSL https://tailscale.com/install.sh | sh >/dev/null && break; sleep 3; done
if command -v tailscale >/dev/null; then
	key=/run/volt-cloud/${CLOUD_JOIN_KEY_PARAMETER}
${readJoinKey(60)}
	if [ -s "$key" ]; then
		tailscale up --auth-key="file:$key" --ssh --hostname="${host}" >/dev/null 2>&1 && desktop_net=1
	fi
	shred -u "$key" 2>/dev/null || rm -f "$key"
fi
[ -n "$desktop_net" ] && step "joined the tailnet for the desktop view" || step "desktop view: could not join the tailnet (continuing without it)"
` : ''}
`;

	// The last step: what answers once everything is installed.
	const start = relay === undefined ? `stage "installing: starting the Volt server"
${linkClaude ? `# Claude: the user's own setup-token, put in SSM before the launch. Read once into a file only
# the agent's user reads, then deleted from SSM. The Volt server starts through a wrapper that
# gives it to Claude Code in the environment, so agents are signed in with nobody at a terminal.
install -d -m 700 -o ${CLOUD_AGENT_USER} -g ${CLOUD_AGENT_USER} $(dirname ${CLOUD_CLAUDE_TOKEN_FILE})
${readClaudeToken}[ -s "$claude" ] && chown ${CLOUD_AGENT_USER}:${CLOUD_AGENT_USER} "$claude" && chmod 600 "$claude"
cat > ${CLOUD_CLAUDE_ENV_COMMAND} <<'EOF'
#!/bin/bash
# Runs a command with the Claude setup-token of CLAUDE_CODE_OAUTH_TOKEN_FILE in its environment.
file="\${CLAUDE_CODE_OAUTH_TOKEN_FILE:-}"
if [ -n "$file" ] && [ -s "$file" ]; then
	CLAUDE_CODE_OAUTH_TOKEN="$(tr -d '[:space:]' < "$file")"
	export CLAUDE_CODE_OAUTH_TOKEN
fi
exec "$@"
EOF
chmod 755 ${CLOUD_CLAUDE_ENV_COMMAND}
` : ''}# Volt 0.0.7 and older crash when a TLS connection is handed to the extension host. Until a
# release carries the fix, such a build passes every connection through a pipe instead.
if grep -q '_canSendSocket=!fr||!this._environmentService.args\\["socket-path"\\]' "$main" 2>/dev/null; then
	sed -i.orig 's/_canSendSocket=!fr||!this\\._environmentService\\.args\\["socket-path"\\]/_canSendSocket=!1/' "$main" \\
		&& step "this Volt build: TLS connections go to the extension host through a pipe"
fi
cat > /home/${CLOUD_AGENT_USER}/.config/systemd/user/volt-server.service <<EOF
[Unit]
Description=Volt agent server
After=network-online.target

[Service]
Environment=ELECTRON_RUN_AS_NODE=1
Environment=VOLT_AGENT_SERVER_IDLE_EXIT=0
Environment=NODE_COMPILE_CACHE=%h/.config/volt-server/compile-cache
${linkClaude ? `Environment=CLAUDE_CODE_OAUTH_TOKEN_FILE=${CLOUD_CLAUDE_TOKEN_FILE}
` : ''}WorkingDirectory=$approot
ExecStart=${linkClaude ? `${CLOUD_CLAUDE_ENV_COMMAND} ` : ''}$electron --disable-sigusr1 $main --user-data-dir %h/.config/volt-server --host 0.0.0.0 --port ${port}
Restart=on-failure
RestartSec=2
OOMScoreAdjust=-500
KillMode=control-group

[Install]
WantedBy=default.target
EOF
chown -R ${CLOUD_AGENT_USER}:${CLOUD_AGENT_USER} /home/${CLOUD_AGENT_USER}/.config
for _ in $(seq 1 30); do [ -S "/run/user/$(id -u ${CLOUD_AGENT_USER})/bus" ] && break; sleep 1; done
runuser -l ${CLOUD_AGENT_USER} -c 'export XDG_RUNTIME_DIR=/run/user/$(id -u); systemctl --user daemon-reload && systemctl --user enable --now volt-server.service' \\
	|| fail "the Volt server unit did not start"
for _ in $(seq 1 60); do [ -s /home/${CLOUD_AGENT_USER}/.config/volt-server/agentServer/runtime.json ] && break; sleep 1; done
[ -s /home/${CLOUD_AGENT_USER}/.config/volt-server/agentServer/runtime.json ] || fail "the Volt server did not start"
` : `stage "installing: starting the relay runner"
# The runner this relay was built with, from the relay itself over TLS: the two always match.
runner=${CLOUD_RUNNER_DIR}
data=${CLOUD_RUNNER_DATA_DIR}
install -d -o ${CLOUD_AGENT_USER} -g ${CLOUD_AGENT_USER} "$runner" "$data"
curl -fsSL -o /run/volt-cloud/runner.json "${relay}/runner.json" || fail "the relay did not hand out its runner"
jq -r '.files | keys[]' /run/volt-cloud/runner.json | while read -r file; do
	case "$file" in *..*|/*|*[!A-Za-z0-9/._-]*) continue ;; esac
	install -d "$runner/$(dirname "$file")"
	jq -r --arg file "$file" '.files[$file]' /run/volt-cloud/runner.json > "$runner/$file"
done
rm -f /run/volt-cloud/runner.json
[ -s "$runner/bin/volt-runner.mjs" ] || fail "the relay's runner is incomplete"
install -m 600 "$token" "$data/token"
shred -u "$token" 2>/dev/null || rm -f "$token"
${o.claudeToken ? `# Claude: the user's own setup-token, put in SSM before the launch. Read once into a file only
# the agent's user reads (the runner's CLAUDE_CODE_OAUTH_TOKEN_FILE), then deleted from SSM.
${readClaudeToken}` : ''}echo "${host}" > "$data/machine-id"
chown -R ${CLOUD_AGENT_USER}:${CLOUD_AGENT_USER} "$runner" "$data"
cat > /home/${CLOUD_AGENT_USER}/.config/systemd/user/volt-runner.service <<EOF
[Unit]
Description=Volt relay runner
After=network-online.target

[Service]
Environment=VOLT_RELAY_URL=${relay}
Environment=VOLT_RUNNER_NAME=${host}
Environment=VOLT_RUNNER_DATA=$data
Environment=VOLT_RUNNER_WORK=${CLOUD_WORKSPACE_PATH}
Environment=VOLT_RUNNER_SANDBOX_OUT=$(dirname "$main")
${o.claudeToken ? `Environment=CLAUDE_CODE_OAUTH_TOKEN_FILE=${CLOUD_CLAUDE_TOKEN_FILE}
` : ''}WorkingDirectory=$runner
ExecStart=/usr/bin/node $runner/bin/volt-runner.mjs
Restart=on-failure
RestartSec=5
KillMode=control-group

[Install]
WantedBy=default.target
EOF
chown -R ${CLOUD_AGENT_USER}:${CLOUD_AGENT_USER} /home/${CLOUD_AGENT_USER}/.config
for _ in $(seq 1 30); do [ -S "/run/user/$(id -u ${CLOUD_AGENT_USER})/bus" ] && break; sleep 1; done
runuser -l ${CLOUD_AGENT_USER} -c 'export XDG_RUNTIME_DIR=/run/user/$(id -u); systemctl --user daemon-reload && systemctl --user enable --now volt-runner.service' \\
	|| fail "the relay runner did not start"
`;

	const script = `#!/bin/bash
# Volt cloud worker ${worker}. EC2 user-data: runs once, as root. Holds no secret.
set -uo pipefail
exec > >(tee -a /var/log/volt-cloud-bootstrap.log) 2>&1
install -d -m 755 /var/lib/volt-cloud
step() { echo "volt-cloud: $(date -u +%T) $*"; }
stage() { echo "$1" > ${CLOUD_STAGE_FILE}.tmp && chmod 644 ${CLOUD_STAGE_FILE}.tmp && mv ${CLOUD_STAGE_FILE}.tmp ${CLOUD_STAGE_FILE}; step "stage: $1"; }
fail() { stage "failed:$1"; exit 1; }
stage "booting"

# 1. Hard expiry from inside the VM. Shutdown behaviour is "terminate", so powering off ends it.
#    The guard runs at every boot: it re-arms the timer from the expiry file (a stopped and
#    resumed VM keeps its deadline) and keeps the agent's user away from instance metadata.
#    An expiry of 0 is no deadline: no timer is armed.
echo ${seconds > 0 ? `$(( $(date +%s) + ${seconds} ))` : '0'} > ${CLOUD_EXPIRY_FILE}
cat > ${CLOUD_GUARD_COMMAND} <<'EOF'
#!/bin/bash
if id ${CLOUD_AGENT_USER} >/dev/null 2>&1; then
	iptables  -C OUTPUT -d 169.254.169.254 -m owner --uid-owner ${CLOUD_AGENT_USER} -j REJECT 2>/dev/null || iptables  -A OUTPUT -d 169.254.169.254 -m owner --uid-owner ${CLOUD_AGENT_USER} -j REJECT
	ip6tables -C OUTPUT -d fd00:ec2::254   -m owner --uid-owner ${CLOUD_AGENT_USER} -j REJECT 2>/dev/null || ip6tables -A OUTPUT -d fd00:ec2::254   -m owner --uid-owner ${CLOUD_AGENT_USER} -j REJECT
fi
${o.desktop ? `# Desktop view: its page answers on the tailnet and on loopback (Tailscale Serve) only.
for fw in iptables ip6tables; do
	for rule in "-i lo -j ACCEPT" "-i tailscale0 -j ACCEPT" "-j REJECT"; do
		$fw -C INPUT -p tcp -m multiport --dports ${CLOUD_DESKTOP_PORT},${CLOUD_DESKTOP_DIRECT_PORT} $rule 2>/dev/null || $fw -A INPUT -p tcp -m multiport --dports ${CLOUD_DESKTOP_PORT},${CLOUD_DESKTOP_DIRECT_PORT} $rule
	done
done
` : ''}expiry=$(cat ${CLOUD_EXPIRY_FILE} 2>/dev/null || echo 0)
systemctl stop volt-cloud-expiry.timer 2>/dev/null
systemctl reset-failed volt-cloud-expiry.service 2>/dev/null
if [ "$expiry" -le 0 ]; then exit 0; fi
left=$(( expiry - $(date +%s) ))
if [ "$left" -le 0 ]; then /sbin/poweroff; exit 0; fi
systemd-run --quiet --unit=volt-cloud-expiry --on-active="\${left}s" --timer-property=AccuracySec=1min /sbin/poweroff
EOF
chmod 755 ${CLOUD_GUARD_COMMAND}
cat > /etc/systemd/system/volt-cloud-guard.service <<'EOF'
[Unit]
Description=Volt cloud worker: expiry timer and metadata block
After=network-pre.target

[Service]
Type=oneshot
ExecStart=${CLOUD_GUARD_COMMAND}

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable volt-cloud-guard.service >/dev/null 2>&1
${CLOUD_GUARD_COMMAND}
step "${seconds > 0 ? `expiry timer armed: ${seconds}s` : 'no expiry: runs until stopped'}"

${connect}# 4. Everything the agent needs.
stage "installing: system packages"
apt-get update -q
apt-get install -y -q --no-install-recommends \\
	ca-certificates curl git jq unzip xz-utils bubblewrap socat util-linux iptables \\
	libgtk-3-0t64 libnss3 libgbm1 libasound2t64 python3-gi gir1.2-atspi-2.0 \\
	|| fail "apt packages did not install"

stage "installing: Node.js and agent CLIs"
curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null
apt-get install -y -q nodejs || fail "Node.js did not install"
npm install -g --no-fund --no-audit @anthropic-ai/claude-code @openai/codex >/dev/null 2>&1 || step "agent CLIs did not install (continuing)"
step "node $(node -v)"

# Volt's sandbox refuses bubblewrap older than 0.12.0 (a setup escape, CVE-2026-87766), and Ubuntu
# 24.04 ships 0.9.0: build the pinned release, checked against its SHA-256, over the packaged one.
BWRAP_VERSION=0.13.1
stage "installing: bubblewrap \${BWRAP_VERSION}"
BWRAP_SHA256=0e85c8702248b8dd64144f594147553650cdd0e4c951690345faace79c217c4d
# libc6-dev: without its headers gcc (installed without recommends) "cannot compile programs".
apt-get install -y -q --no-install-recommends meson ninja-build libcap-dev pkg-config gcc libc6-dev >/dev/null 2>&1 || fail "bubblewrap build tools did not install"
# Each command is chained: \`set -e\` is ignored in a subshell on the left of ||, so a failed
# meson setup used to fall through to ninja and report the wrong error. Meson's own output goes
# to the console on failure.
BWRAP_BUILD="$(mktemp -d)"
(
	cd "$BWRAP_BUILD" &&
	curl -fsSL -o bwrap.tar.xz "https://github.com/containers/bubblewrap/releases/download/v\${BWRAP_VERSION}/bubblewrap-\${BWRAP_VERSION}.tar.xz" &&
	echo "\${BWRAP_SHA256}  bwrap.tar.xz" | sha256sum -c - >/dev/null &&
	tar -xf bwrap.tar.xz &&
	cd "bubblewrap-\${BWRAP_VERSION}" &&
	meson setup _build --prefix=/usr -Dman=disabled -Dtests=false >"$BWRAP_BUILD/meson.log" 2>&1 &&
	ninja -C _build >>"$BWRAP_BUILD/meson.log" 2>&1 &&
	install -m 0755 _build/bwrap /usr/bin/bwrap
) || { tail -n 20 "$BWRAP_BUILD/meson.log" 2>/dev/null; fail "bubblewrap \${BWRAP_VERSION} did not build"; }
step "$(/usr/bin/bwrap --version)"

# bubblewrap needs an AppArmor profile on Ubuntu 24.04 (unprivileged user namespaces are restricted).
# Text from src/vs/platform/voltSandbox/node/bubblewrapBackend.ts.
cat > /etc/apparmor.d/bwrap <<'EOF'
abi <abi/4.0>,
include <tunables/global>
profile bwrap /usr/bin/bwrap flags=(unconfined) {
	userns,
	include if exists <local/bwrap>
}
EOF
apparmor_parser -r /etc/apparmor.d/bwrap && step "bwrap AppArmor profile loaded"

# The agent's user: no sudo, lingering (its systemd user units run with nobody logged in),
# and no route to the instance metadata service (the guard adds the rules now that it exists).
id ${CLOUD_AGENT_USER} >/dev/null 2>&1 || useradd --create-home --shell /bin/bash ${CLOUD_AGENT_USER}
loginctl enable-linger ${CLOUD_AGENT_USER}
${CLOUD_GUARD_COMMAND}
install -d -o ${CLOUD_AGENT_USER} -g ${CLOUD_AGENT_USER} ${CLOUD_WORKSPACE_PATH}
runuser -u ${CLOUD_AGENT_USER} -- git -C ${CLOUD_WORKSPACE_PATH} init -q -b main
step "user ${CLOUD_AGENT_USER} created, metadata blocked for it"

stage "installing: Volt"
case "$(uname -m)" in aarch64) arch=arm64 ;; x86_64) arch=x64 ;; *) fail "unsupported architecture $(uname -m)" ;; esac
feed="${VOLT_RELEASE_FEED}/${channel}/latest.json"
asset=$(curl -fsSL "$feed" | jq -c --arg suffix "-linux-$arch.tar.gz" '(.assets // .targets)[] | select(.name | endswith($suffix))' | head -1)
url=$(jq -r .url <<<"$asset"); sha=$(jq -r .sha256 <<<"$asset")
[ -n "$url" ] && [ "\${#sha}" -eq 64 ] || fail "no linux-$arch build with a SHA-256 in the release feed"
runtime=/home/${CLOUD_AGENT_USER}/.volt/runtime
install -d -o ${CLOUD_AGENT_USER} -g ${CLOUD_AGENT_USER} /home/${CLOUD_AGENT_USER}/.volt "$runtime" "$runtime/app" \\
	/home/${CLOUD_AGENT_USER}/.config /home/${CLOUD_AGENT_USER}/.config/systemd /home/${CLOUD_AGENT_USER}/.config/systemd/user /home/${CLOUD_AGENT_USER}/.config/volt-server
curl -fsSL -o "$runtime/volt.tar.gz" "$url" || fail "the Volt download failed"
echo "$sha  $runtime/volt.tar.gz" | sha256sum -c - >/dev/null || fail "the Volt download does not match its SHA-256"
tar -xzf "$runtime/volt.tar.gz" -C "$runtime/app" --strip-components=1 || fail "the Volt build did not unpack"
rm -f "$runtime/volt.tar.gz"
chown -R ${CLOUD_AGENT_USER}:${CLOUD_AGENT_USER} "$runtime"
main=$(find "$runtime/app" -name volt-agent-server-main.js -path '*out*' | head -1)
electron=$(find "$runtime/app" -maxdepth 1 -type f -perm -u+x ! -name '*.so*' ! -name chrome-sandbox ! -name chrome_crashpad_handler | head -1)
[ -n "$main" ] && [ -n "$electron" ] || fail "the Volt build has no agent server"
approot=$(dirname "$(dirname "$main")")
missing=$(ldd "$electron" | awk '/not found/ {print $1}' | tr '\\n' ' ')
[ -z "$missing" ] || step "MISSING LIBRARIES: $missing"

${start}stage "ready"
${desktop ? desktopBlock() : ''}step "bootstrap finished"
`;
	const found = scanForCredentials(script);
	if (found.length) {
		throw new Error(`Cloud bootstrap: the worker script looks like it holds a credential (${found.join(', ')}).`);
	}
	return script;
}
