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
/** Where the relay runner lives on the machine, and where it keeps its token. */
export const CLOUD_RUNNER_DIR = '/home/volt/.volt/runner';
export const CLOUD_RUNNER_DATA_DIR = '/home/volt/.volt-runner';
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

function checked(name: string, value: string, pattern: RegExp): string {
	if (!pattern.test(value)) {
		throw new Error(`Cloud bootstrap: "${name}" has characters a worker script may not contain.`);
	}
	return value;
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

	// Steps 2 and 3: how the machine connects back.
	const connect = relay === undefined ? `# 2. Tailscale (its install script adds the official apt repository) and the AWS CLI (snap).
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
for _ in $(seq 1 600); do
	if (umask 077; aws ssm get-parameter --region ${region} --name "${param}/${CLOUD_JOIN_KEY_PARAMETER}" --with-decryption \\
			--query Parameter.Value --output text > "$key" 2>/dev/null) && [ -s "$key" ]; then
		aws ssm delete-parameter --region ${region} --name "${param}/${CLOUD_JOIN_KEY_PARAMETER}" >/dev/null 2>&1 \\
			&& step "join key read and deleted from SSM"
		break
	fi
	sleep 2
done
joined=
if [ -s "$key" ]; then
	tailscale up --auth-key="file:$key" --ssh --hostname="${host}" >/dev/null 2>&1 && joined=1
fi
shred -u "$key" 2>/dev/null || rm -f "$key"
[ -n "$joined" ] || fail "could not join the tailnet"
stage "joined"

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

`;

	// The last step: what answers once everything is installed.
	const start = relay === undefined ? `stage "installing: starting the Volt server"
cat > /home/${CLOUD_AGENT_USER}/.config/systemd/user/volt-server.service <<EOF
[Unit]
Description=Volt agent server
After=network-online.target

[Service]
Environment=ELECTRON_RUN_AS_NODE=1
Environment=VOLT_AGENT_SERVER_IDLE_EXIT=0
Environment=NODE_COMPILE_CACHE=%h/.config/volt-server/compile-cache
WorkingDirectory=$approot
ExecStart=$electron --disable-sigusr1 $main --user-data-dir %h/.config/volt-server --host 0.0.0.0 --port ${port}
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
echo "${host}" > "$data/machine-id"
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
WorkingDirectory=$runner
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
expiry=$(cat ${CLOUD_EXPIRY_FILE} 2>/dev/null || echo 0)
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
apt-get install -y -q --no-install-recommends meson ninja-build libcap-dev pkg-config gcc >/dev/null 2>&1 || fail "bubblewrap build tools did not install"
(
	set -e
	cd "$(mktemp -d)"
	curl -fsSL -o bwrap.tar.xz "https://github.com/containers/bubblewrap/releases/download/v\${BWRAP_VERSION}/bubblewrap-\${BWRAP_VERSION}.tar.xz"
	echo "\${BWRAP_SHA256}  bwrap.tar.xz" | sha256sum -c - >/dev/null
	tar -xf bwrap.tar.xz
	cd "bubblewrap-\${BWRAP_VERSION}"
	meson setup _build --prefix=/usr -Dman=disabled -Dtests=false >/dev/null
	ninja -C _build >/dev/null
	install -m 0755 _build/bwrap /usr/bin/bwrap
) || fail "bubblewrap \${BWRAP_VERSION} did not build"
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
step "bootstrap finished"
`;
	const found = scanForCredentials(script);
	if (found.length) {
		throw new Error(`Cloud bootstrap: the worker script looks like it holds a credential (${found.join(', ')}).`);
	}
	return script;
}
