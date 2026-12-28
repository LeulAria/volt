#!/bin/bash
# Removes everything launch-test-host.sh made in us-east-1: instances, security groups and key pairs
# tagged volt-fabric=test AND volt-link-relay=1, and the local key files. Plain EC2 calls only.
#   ./teardown-test-host.sh          terminate and delete
#   DRY_RUN=1 ./teardown-test-host.sh   only list what would go
set -euo pipefail

REGION=${AWS_REGION:-us-east-1}
STATE_DIR=${VOLT_LINK_TEST_DIR:-$HOME/.volt-link-test}
FILTERS=(--filters 'Name=tag:volt-fabric,Values=test' 'Name=tag:volt-link-relay,Values=1')
aws() { command aws --region "$REGION" --output text "$@"; }

INSTANCES=$(aws ec2 describe-instances "${FILTERS[@]}" 'Name=instance-state-name,Values=pending,running,stopping,stopped' \
	--query 'Reservations[].Instances[].InstanceId')
GROUPS_=$(aws ec2 describe-security-groups "${FILTERS[@]}" --query 'SecurityGroups[].GroupId')
KEYS=$(aws ec2 describe-key-pairs "${FILTERS[@]}" --query 'KeyPairs[].KeyName')
echo "instances:       ${INSTANCES:-none}"
echo "security groups: ${GROUPS_:-none}"
echo "key pairs:       ${KEYS:-none}"
[ -z "${DRY_RUN:-}" ] || exit 0

if [ -n "$INSTANCES" ]; then
	# shellcheck disable=SC2086  # a list of ids
	aws ec2 terminate-instances --instance-ids $INSTANCES >/dev/null
	# shellcheck disable=SC2086
	aws ec2 wait instance-terminated --instance-ids $INSTANCES
	echo "terminated"
fi
for group in $GROUPS_; do
	# The group is free a moment after its instance is gone.
	for _ in $(seq 1 12); do
		aws ec2 delete-security-group --group-id "$group" >/dev/null 2>&1 && break
		sleep 5
	done
done
for key in $KEYS; do
	aws ec2 delete-key-pair --key-name "$key" >/dev/null
	rm -f "$STATE_DIR/${key}.pem" "$STATE_DIR/${key}.user-data.gz"
done
rm -f "$STATE_DIR/instance" "$STATE_DIR/security-group" "$STATE_DIR/known_hosts"

LEFT=$(aws ec2 describe-instances "${FILTERS[@]}" 'Name=instance-state-name,Values=pending,running,stopping,stopped' \
	--query 'Reservations[].Instances[].InstanceId')
LEFT_GROUPS=$(aws ec2 describe-security-groups "${FILTERS[@]}" --query 'SecurityGroups[].GroupId')
if [ -n "$LEFT" ] || [ -n "$LEFT_GROUPS" ]; then
	echo "still there: instances [${LEFT}] security groups [${LEFT_GROUPS}]"
	exit 1
fi
echo "nothing left"
