#!/bin/bash
# Launches ONE Volt Link relay test host in us-east-1 with plain EC2 calls (no CloudFormation, IAM or SSM):
# a security group, an ssh key pair kept on this machine, and a t4g.small running relay-host-user-data.sh.
# The host powers itself off after 6 hours, and power-off terminates it. Remove it sooner with
# teardown-test-host.sh.
#
#   ./launch-test-host.sh                 launch, wait, install volt-link on it, print the names
#   ACME_EMAIL=you@example.com ./launch-test-host.sh
#   NO_PUSH=1 ./launch-test-host.sh       launch only (install later: see README.md)
set -euo pipefail

REGION=${AWS_REGION:-us-east-1}
STATE_DIR=${VOLT_LINK_TEST_DIR:-$HOME/.volt-link-test}
ACME_EMAIL=${ACME_EMAIL:-}
SELF_TERMINATE_MINUTES=${SELF_TERMINATE_MINUTES:-360}
HERE=$(cd "$(dirname "$0")" && pwd)
STAMP=$(date -u +%Y%m%d-%H%M%S)
NAME="volt-link-relay-test-${STAMP}"
TAGS="{Key=Name,Value=${NAME}},{Key=volt-fabric,Value=test},{Key=volt-link-relay,Value=1}"
aws() { command aws --region "$REGION" --output text "$@"; }

[[ "$ACME_EMAIL" =~ ^[A-Za-z0-9._%+@-]*$ ]] || { echo "ACME_EMAIL has unexpected characters"; exit 1; }
mkdir -p "$STATE_DIR"; chmod 0700 "$STATE_DIR"

# Ubuntu 24.04 arm64 from Canonical (owner 099720109477), newest image.
AMI=$(aws ec2 describe-images --owners 099720109477 \
	--filters 'Name=name,Values=ubuntu/images/hvm-ssd-gp3/ubuntu-noble-24.04-arm64-server-*' 'Name=state,Values=available' \
	--query 'sort_by(Images,&CreationDate)[-1].ImageId')
VPC=$(aws ec2 describe-vpcs --filters Name=isDefault,Values=true --query 'Vpcs[0].VpcId')
[ -n "$AMI" ] && [ "$AMI" != None ] && [ -n "$VPC" ] && [ "$VPC" != None ] || { echo "no image or no default VPC in $REGION"; exit 1; }
MY_IP=$(curl -fsS -m 10 https://checkip.amazonaws.com | tr -d '[:space:]')
[[ "$MY_IP" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "cannot learn this machine's public IP"; exit 1; }

SG=$(aws ec2 create-security-group --group-name "$NAME" --description "Volt Link relay test host" --vpc-id "$VPC" \
	--tag-specifications "ResourceType=security-group,Tags=[${TAGS}]" --query GroupId)
echo "$SG" > "$STATE_DIR/security-group"
open_port() { aws ec2 authorize-security-group-ingress --group-id "$SG" --protocol "$1" --port "$2" --cidr "$3" >/dev/null; }
open_port tcp 80 0.0.0.0/0      # ACME HTTP-01, redirect, iroh captive-portal probe
open_port tcp 443 0.0.0.0/0     # relay (WebSocket) and gateway, TLS at Caddy
open_port udp 443 0.0.0.0/0     # HTTP/3 to Caddy (optional)
open_port udp 7842 0.0.0.0/0    # iroh QUIC address discovery
open_port tcp 22 "${MY_IP}/32"  # ssh from this machine only (to install volt-link, read logs)

KEY_FILE="$STATE_DIR/${NAME}.pem"
(umask 077; aws ec2 create-key-pair --key-name "$NAME" --key-type ed25519 \
	--tag-specifications "ResourceType=key-pair,Tags=[${TAGS}]" --query KeyMaterial > "$KEY_FILE")
chmod 0600 "$KEY_FILE"

# The user-data: the script with its values filled in, gzipped (cloud-init unpacks it; limit 16 KB).
USER_DATA="$STATE_DIR/${NAME}.user-data.gz"
sed -e "s|^ACME_EMAIL=\"\"|ACME_EMAIL=\"${ACME_EMAIL}\"|" \
	-e "s|^SELF_TERMINATE_MINUTES=\"\"|SELF_TERMINATE_MINUTES=\"${SELF_TERMINATE_MINUTES}\"|" \
	"$HERE/relay-host-user-data.sh" | gzip -9 > "$USER_DATA"
[ "$(wc -c < "$USER_DATA")" -lt 16000 ] || { echo "user-data is over 16 KB"; exit 1; }

INSTANCE=$(aws ec2 run-instances --image-id "$AMI" --instance-type t4g.small --count 1 \
	--key-name "$NAME" --security-group-ids "$SG" --associate-public-ip-address \
	--instance-initiated-shutdown-behavior terminate \
	--metadata-options 'HttpTokens=required,HttpEndpoint=enabled,HttpPutResponseHopLimit=1' \
	--block-device-mappings 'DeviceName=/dev/sda1,Ebs={VolumeSize=12,VolumeType=gp3,DeleteOnTermination=true,Encrypted=true}' \
	--tag-specifications "ResourceType=instance,Tags=[${TAGS}]" "ResourceType=volume,Tags=[${TAGS}]" \
	--user-data "fileb://${USER_DATA}" --query 'Instances[0].InstanceId')
echo "$INSTANCE" > "$STATE_DIR/instance"
echo "instance ${INSTANCE} (security group ${SG}); waiting until it runs"
aws ec2 wait instance-running --instance-ids "$INSTANCE"
IP=$(aws ec2 describe-instances --instance-ids "$INSTANCE" --query 'Reservations[0].Instances[0].PublicIpAddress')
DASHED=${IP//./-}
RELAY_HOSTNAME="relay-${DASHED}.sslip.io"
GATEWAY_DOMAIN="gw-${DASHED}.sslip.io"
SSH=(ssh -i "$KEY_FILE" -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile="$STATE_DIR/known_hosts" -o ConnectTimeout=8 "ubuntu@${IP}")

if [ -z "${NO_PUSH:-}" ]; then
	echo "waiting for ssh and for the setup script (a few minutes)"
	for _ in $(seq 1 60); do "${SSH[@]}" true 2>/dev/null && break; sleep 5; done
	"${SSH[@]}" 'cloud-init status --wait >/dev/null 2>&1; tail -n 5 /var/log/volt-relay-host.log' || true
	# The sidecar is not on npm: pack it here and install it on the host.
	PACK_DIR=$(mktemp -d)
	(cd "$HERE/.." && npm pack --silent --pack-destination "$PACK_DIR" >/dev/null)
	TGZ=$(ls "$PACK_DIR"/volt-link-*.tgz)
	scp -q -i "$KEY_FILE" -o UserKnownHostsFile="$STATE_DIR/known_hosts" "$TGZ" "ubuntu@${IP}:/tmp/volt-link.tgz"
	"${SSH[@]}" 'sudo /usr/local/sbin/volt-link-install /tmp/volt-link.tgz && sleep 3 && systemctl is-active caddy iroh-relay volt-link-gateway'
	rm -rf "$PACK_DIR"
fi

cat <<EOF

public ip        ${IP}
relay            https://${RELAY_HOSTNAME}/   (QUIC address discovery: udp 7842)
gateway          https://${GATEWAY_DOMAIN}/   (computers: https://<slug>.${GATEWAY_DOMAIN})
gateway ticket   curl -fsS https://${GATEWAY_DOMAIN}/ticket
ssh              ssh -i ${KEY_FILE} -o UserKnownHostsFile=${STATE_DIR}/known_hosts ubuntu@${IP}
setup log        /var/log/volt-relay-host.log on the host
self-terminates  ${SELF_TERMINATE_MINUTES} min after boot; sooner: ${HERE}/teardown-test-host.sh
EOF
