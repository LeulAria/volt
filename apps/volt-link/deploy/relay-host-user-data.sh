#!/bin/bash
# Volt Link relay host: iroh-relay + the Volt Link gateway behind Caddy, on one Ubuntu 24.04 arm64 machine.
# Runs as root from cloud-init (EC2 user-data). Safe to run again. Progress: /var/log/volt-relay-host.log
# Layout and reasons: see README.md next to this file. There are no secrets in this script.

# ---- values (launch-test-host.sh fills these in; "auto" derives <name>-<dashed public ip>.sslip.io) ----
RELAY_HOSTNAME="auto"          # e.g. relay.example.com
GATEWAY_DOMAIN="auto"          # e.g. gw.example.com; computers get <slug>.gw.example.com
ACME_EMAIL=""                  # contact for Let's Encrypt / ZeroSSL (may be empty)
VOLT_LINK_TGZ_URL=""           # optional https URL of the `npm pack` tarball of apps/volt-link
VOLT_LINK_TGZ_SHA256=""        # optional sha256 of that tarball
SELF_TERMINATE_MINUTES=""      # optional: power off after N minutes (test hosts)

# ---- pinned software ----
IROH_RELAY_VERSION="v1.7.0"    # same iroh release line as @number0/iroh 2.0.0 (iroh 1.7.0)
IROH_RELAY_URL="https://github.com/n0-computer/iroh/releases/download/${IROH_RELAY_VERSION}/iroh-relay-${IROH_RELAY_VERSION}-aarch64-unknown-linux-musl.tar.gz"
IROH_RELAY_SHA256="20ce9b66f2f288e6c7ae7debd3db798c9ae0d3a6d2ed3d16d7ef825377062171"
NODE_VERSION="v22.24.0"
NODE_URL="https://nodejs.org/dist/${NODE_VERSION}/node-${NODE_VERSION}-linux-arm64.tar.xz"
NODE_SHA256="2c80687029b236cb3db838be270e061391b6cee0bf32ac9aa303a3f15c405152"

RELAY_HTTP_PORT=3340           # iroh-relay, plain HTTP, loopback only (Caddy is in front)
RELAY_QUIC_PORT=7842           # iroh-relay QUIC address discovery, public UDP
GATEWAY_PORT=8787              # volt-link gateway, plain HTTP, loopback only (Caddy is in front)

set -euo pipefail
umask 022
LOG=/var/log/volt-relay-host.log
touch "$LOG"; chmod 0644 "$LOG"
exec > >(tee -a "$LOG") 2>&1
step() { echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] $*"; }
trap 'step "FAILED at line $LINENO (exit $?)"' ERR
[ "$(id -u)" = 0 ] || { echo "run as root"; exit 1; }
[ "$(uname -m)" = aarch64 ] || { echo "this script installs arm64 binaries"; exit 1; }
export DEBIAN_FRONTEND=noninteractive
step "start"

if [ -n "$SELF_TERMINATE_MINUTES" ]; then
	shutdown -h "+${SELF_TERMINATE_MINUTES}" "Volt Link test host: scheduled power off" || true
	step "power off scheduled in ${SELF_TERMINATE_MINUTES} min"
fi

# ---- names ----
if [ "$RELAY_HOSTNAME" = auto ] || [ "$GATEWAY_DOMAIN" = auto ]; then
	token=$(curl -fsS -m 5 -X PUT -H 'X-aws-ec2-metadata-token-ttl-seconds: 60' http://169.254.169.254/latest/api/token)
	ip=$(curl -fsS -m 5 -H "X-aws-ec2-metadata-token: ${token}" http://169.254.169.254/latest/meta-data/public-ipv4)
	dashed=${ip//./-}
	[ "$RELAY_HOSTNAME" = auto ] && RELAY_HOSTNAME="relay-${dashed}.sslip.io"
	[ "$GATEWAY_DOMAIN" = auto ] && GATEWAY_DOMAIN="gw-${dashed}.sslip.io"
fi
name_re='^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$'
[[ "$RELAY_HOSTNAME" =~ $name_re && "$GATEWAY_DOMAIN" =~ $name_re ]] || { echo "bad host names"; exit 1; }
step "relay=${RELAY_HOSTNAME} gateway=${GATEWAY_DOMAIN}"

# ---- packages: Caddy from its apt repository (https://caddyserver.com/docs/install#debian-ubuntu-raspbian) ----
step "apt"
apt-get update -q
apt-get install -y -q curl ca-certificates xz-utils gnupg debian-keyring debian-archive-keyring apt-transport-https
if [ ! -s /usr/share/keyrings/caddy-stable-archive-keyring.gpg ]; then
	curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
	curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
	chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg /etc/apt/sources.list.d/caddy-stable.list
	apt-get update -q
fi
apt-get install -y -q caddy

fetch() { # url sha256 dest
	local tmp; tmp=$(mktemp)
	curl -fsSL --retry 5 --retry-delay 2 -o "$tmp" "$1"
	echo "$2  $tmp" | sha256sum -c - >/dev/null || { echo "checksum mismatch for $1"; rm -f "$tmp"; exit 1; }
	mv "$tmp" "$3"
}

# ---- iroh-relay (pinned, checksum verified) ----
if [ "$(cat /usr/local/lib/iroh-relay.version 2>/dev/null)" != "$IROH_RELAY_SHA256" ]; then
	step "iroh-relay ${IROH_RELAY_VERSION}"
	d=$(mktemp -d)
	fetch "$IROH_RELAY_URL" "$IROH_RELAY_SHA256" "$d/relay.tgz"
	tar -xzf "$d/relay.tgz" -C "$d"
	install -o root -g root -m 0755 "$d/iroh-relay" /usr/local/bin/iroh-relay
	echo "$IROH_RELAY_SHA256" > /usr/local/lib/iroh-relay.version
	rm -rf "$d"
fi

# ---- Node 22 (pinned, checksum verified) ----
if [ ! -x "/opt/node-${NODE_VERSION}/bin/node" ]; then
	step "node ${NODE_VERSION}"
	d=$(mktemp -d)
	fetch "$NODE_URL" "$NODE_SHA256" "$d/node.tar.xz"
	mkdir -p "/opt/node-${NODE_VERSION}"
	tar -xJf "$d/node.tar.xz" -C "/opt/node-${NODE_VERSION}" --strip-components=1
	rm -rf "$d"
fi
for b in node npm npx; do ln -sfn "/opt/node-${NODE_VERSION}/bin/$b" "/usr/local/bin/$b"; done

# ---- users and folders ----
id -u iroh-relay >/dev/null 2>&1 || useradd --system --home-dir /var/lib/iroh-relay --shell /usr/sbin/nologin iroh-relay
id -u voltlink >/dev/null 2>&1 || useradd --system --home-dir /var/lib/volt-link --shell /usr/sbin/nologin voltlink
install -d -o iroh-relay -g iroh-relay -m 0700 /var/lib/iroh-relay /var/lib/iroh-relay/certs
install -d -o voltlink -g voltlink -m 0700 /var/lib/volt-link
install -d -o root -g root -m 0755 /etc/iroh-relay /opt/volt-link

# ---- iroh-relay config ----
# `--dev` + cert_mode "Manual" is the documented way (iroh-relay README, "dev mode with QUIC address
# discovery") to serve the relay over plain HTTP while QUIC address discovery still runs with a real
# certificate. Caddy terminates TLS for the relay name and owns that certificate.
step "config"
cat > /etc/iroh-relay/config.toml <<EOF
enable_relay = true
http_bind_addr = "127.0.0.1:${RELAY_HTTP_PORT}"
enable_quic_addr_discovery = true
enable_metrics = false
# The public URL clients dial; relay protocol v3 binds the handshake signature to it.
relay_urls = ["https://${RELAY_HOSTNAME}/"]
# The relay only forwards end-to-end encrypted packets between endpoint ids; who may talk to a
# computer is decided on the computer (trust.json), not here.
access = "everyone"

[tls]
cert_mode = "Manual"
hostname = "${RELAY_HOSTNAME}"
quic_bind_addr = "0.0.0.0:${RELAY_QUIC_PORT}"
manual_cert_path = "/var/lib/iroh-relay/certs/relay.crt"
manual_key_path = "/var/lib/iroh-relay/certs/relay.key"

[limits]
accept_conn_limit = 50.0
accept_conn_burst = 200

[limits.client.rx]
bytes_per_second = 33554432
max_burst_bytes = 67108864
EOF

cat > /etc/systemd/system/iroh-relay.service <<EOF
[Unit]
Description=iroh relay (Volt Link)
After=network-online.target
Wants=network-online.target
ConditionPathExists=/var/lib/iroh-relay/certs/relay.crt

[Service]
User=iroh-relay
Group=iroh-relay
WorkingDirectory=/var/lib/iroh-relay
Environment=RUST_LOG=info
ExecStart=/usr/local/bin/iroh-relay --dev --config-path /etc/iroh-relay/config.toml
Restart=always
RestartSec=2
LimitNOFILE=65536
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
PrivateDevices=true
ReadWritePaths=/var/lib/iroh-relay

[Install]
WantedBy=multi-user.target
EOF

# Copies the certificate Caddy holds for the relay name to iroh-relay (QUIC address discovery needs
# it) and restarts the relay when it changed (first issue, then each renewal, about every 60 days).
cat > /usr/local/sbin/volt-relay-cert-sync <<EOF
#!/bin/bash
set -euo pipefail
name="${RELAY_HOSTNAME}"
crt=\$(find /var/lib/caddy/.local/share/caddy/certificates -type f -name "\${name}.crt" -printf '%T@ %p\n' 2>/dev/null | sort -nr | head -n1 | cut -d' ' -f2-)
[ -n "\$crt" ] && [ -s "\${crt%.crt}.key" ] || exit 0
dst=/var/lib/iroh-relay/certs
if ! cmp -s "\$crt" "\$dst/relay.crt" || ! cmp -s "\${crt%.crt}.key" "\$dst/relay.key"; then
	install -o iroh-relay -g iroh-relay -m 0600 "\${crt%.crt}.key" "\$dst/relay.key"
	install -o iroh-relay -g iroh-relay -m 0644 "\$crt" "\$dst/relay.crt"
	systemctl restart iroh-relay.service
	echo "[\$(date -u +%Y-%m-%dT%H:%M:%SZ)] relay certificate installed" >> /var/log/volt-relay-host.log
fi
EOF
chmod 0755 /usr/local/sbin/volt-relay-cert-sync

cat > /etc/systemd/system/volt-relay-cert-sync.service <<EOF
[Unit]
Description=Give iroh-relay the certificate Caddy holds for the relay name

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/volt-relay-cert-sync
EOF
cat > /etc/systemd/system/volt-relay-cert-sync.timer <<EOF
[Unit]
Description=Check the relay certificate every 15 minutes

[Timer]
OnBootSec=20s
OnUnitActiveSec=15min

[Install]
WantedBy=timers.target
EOF

# ---- gateway ----
VOLT_LINK_BIN=/opt/volt-link/lib/node_modules/volt-link/bin/volt-link.mjs
cat > /etc/systemd/system/volt-link-gateway.service <<EOF
[Unit]
Description=Volt Link gateway
After=network-online.target iroh-relay.service
Wants=network-online.target
ConditionPathExists=${VOLT_LINK_BIN}

[Service]
User=voltlink
Group=voltlink
WorkingDirectory=/var/lib/volt-link
ExecStart=/usr/local/bin/node ${VOLT_LINK_BIN} gateway --dir /var/lib/volt-link --listen 127.0.0.1:${GATEWAY_PORT} --domain ${GATEWAY_DOMAIN} --relay https://${RELAY_HOSTNAME}/ --relay-quic-port ${RELAY_QUIC_PORT} --serve-file /opt/volt-link/volt-link.tgz
Restart=always
RestartSec=2
LimitNOFILE=65536
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
PrivateDevices=true
ReadWritePaths=/var/lib/volt-link

[Install]
WantedBy=multi-user.target
EOF

# Installs (or updates) the sidecar from an `npm pack` tarball: a local path or an https URL.
cat > /usr/local/sbin/volt-link-install <<'EOF'
#!/bin/bash
# usage: volt-link-install <path-or-https-url> [sha256]
set -euo pipefail
src=${1:?usage: volt-link-install <path-or-https-url> [sha256]}
tmp=$(mktemp --suffix=.tgz)
trap 'rm -f "$tmp"' EXIT
case "$src" in
	https://*) curl -fsSL --retry 5 --retry-delay 2 -o "$tmp" "$src" ;;
	http://*) echo "refusing a plain http URL"; exit 1 ;;
	*) cp -- "$src" "$tmp" ;;
esac
if [ -n "${2:-}" ]; then echo "$2  $tmp" | sha256sum -c - >/dev/null || { echo "checksum mismatch"; exit 1; }; fi
/usr/local/bin/npm install --global --prefix /opt/volt-link --omit=dev --no-audit --no-fund "$tmp"
install -o root -g root -m 0644 "$tmp" /opt/volt-link/volt-link.tgz
systemctl restart volt-link-gateway.service
echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] volt-link installed ($(sha256sum /opt/volt-link/volt-link.tgz | cut -d' ' -f1))" >> /var/log/volt-relay-host.log
EOF
chmod 0755 /usr/local/sbin/volt-link-install

# ---- Caddy: owns 80 and 443 for both names ----
# - relay name: one managed certificate; proxies the relay's WebSocket and probe endpoints.
# - gateway apex: one managed certificate.
# - *.gateway: a certificate per computer name, on demand, only for names the gateway's /ask allows.
# - upstream keep-alive is off for the gateway: one upstream connection carries one computer only.
{
	echo "{"
	[ -n "$ACME_EMAIL" ] && echo "	email ${ACME_EMAIL}"
	cat <<EOF
	on_demand_tls {
		ask http://127.0.0.1:${GATEWAY_PORT}/ask
	}
}

${RELAY_HOSTNAME} {
	reverse_proxy 127.0.0.1:${RELAY_HTTP_PORT} {
		flush_interval -1
	}
}

# iroh's captive-portal probe is plain HTTP; everything else on port 80 goes to https.
http://${RELAY_HOSTNAME} {
	handle /generate_204 {
		reverse_proxy 127.0.0.1:${RELAY_HTTP_PORT}
	}
	handle {
		redir https://{host}{uri} 308
	}
}

${GATEWAY_DOMAIN} {
	reverse_proxy 127.0.0.1:${GATEWAY_PORT} {
		transport http {
			keepalive off
		}
	}
}

*.${GATEWAY_DOMAIN} {
	tls {
		on_demand
	}
	reverse_proxy 127.0.0.1:${GATEWAY_PORT} {
		flush_interval -1
		transport http {
			keepalive off
		}
	}
}
EOF
} > /etc/caddy/Caddyfile
caddy validate --adapter caddyfile --config /etc/caddy/Caddyfile >/dev/null

# ---- start ----
step "services"
systemctl daemon-reload
systemctl enable caddy.service iroh-relay.service volt-link-gateway.service volt-relay-cert-sync.timer >/dev/null
systemctl reload-or-restart caddy.service
systemctl start volt-relay-cert-sync.timer

if [ -n "$VOLT_LINK_TGZ_URL" ]; then
	step "volt-link from ${VOLT_LINK_TGZ_URL}"
	/usr/local/sbin/volt-link-install "$VOLT_LINK_TGZ_URL" "$VOLT_LINK_TGZ_SHA256"
elif [ -f "$VOLT_LINK_BIN" ]; then
	systemctl restart volt-link-gateway.service
else
	step "volt-link not installed yet: run  volt-link-install <tarball>  (see README.md)"
fi

# The relay starts once Caddy has the certificate for its name (needs DNS and ports 80/443 open).
step "waiting for the relay certificate"
for _ in $(seq 1 90); do
	/usr/local/sbin/volt-relay-cert-sync || true
	[ -s /var/lib/iroh-relay/certs/relay.crt ] && break
	sleep 2
done
if [ -s /var/lib/iroh-relay/certs/relay.crt ]; then
	systemctl restart iroh-relay.service
	step "relay up: https://${RELAY_HOSTNAME}/ (QUIC address discovery on udp ${RELAY_QUIC_PORT})"
else
	step "no relay certificate yet; the timer keeps trying every 15 min (check: journalctl -u caddy)"
fi
step "done: relay=https://${RELAY_HOSTNAME}/ gateway=https://${GATEWAY_DOMAIN}/ (ticket: https://${GATEWAY_DOMAIN}/ticket)"
