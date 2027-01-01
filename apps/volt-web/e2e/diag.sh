#!/bin/sh
# Shows the rig's network as each container sees it.
cd "$(dirname "$0")"
export TURN_SECRET=x ADMIN_TOKEN=x
C="docker compose -f docker-compose.yml"
$C ps --format '{{.Service}} {{.State}} {{.Status}}'
echo '--- device'
$C exec -T device sh -c 'ip -4 -o addr; ip route; getent hosts voltweb.test; ping -c1 -W2 10.77.2.2 | tail -2; ping -c1 -W2 172.30.0.10 | tail -2; curl -sk -m 5 -o /dev/null -w "curl:%{http_code}\n" https://voltweb.test:8443/healthz'
echo '--- natgw'
$C exec -T natgw sh -c 'ip -4 -o addr; ip route; cat /proc/sys/net/ipv4/ip_forward; iptables -S; iptables -t nat -S; ping -c1 -W2 172.30.0.10 | tail -2'
echo '--- voltweb'
$C exec -T voltweb sh -c 'ip -4 -o addr 2>/dev/null || ifconfig | grep inet; ip route 2>/dev/null'
$C logs --tail 5 natgw
echo DIAG_DONE
