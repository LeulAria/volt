#!/bin/sh
# Source NAT from the device's network to everything beyond it, like a home router. The interface
# that holds WAN_IP is the outside.
set -eu
WAN_IF=$(ip -o -4 addr show | awk -v ip="$WAN_IP" '$4 ~ "^"ip"/" { print $2 }')
LAN_IF=$(ip -o -4 addr show | awk -v ip="$LAN_IP" '$4 ~ "^"ip"/" { print $2 }')
# Docker picks one of the two networks for the default route: it has to be the outside one, or
# the device's packets would leave by the door they came in and skip the address translation.
ip route replace default via "$WAN_GW" dev "$WAN_IF"
echo "[natgw] wan=$WAN_IF ($WAN_IP, gateway $WAN_GW) lan=$LAN_IF ($LAN_IP)"
iptables -t nat -A POSTROUTING -o "$WAN_IF" -j MASQUERADE
iptables -A FORWARD -i "$LAN_IF" -o "$WAN_IF" -j ACCEPT
iptables -A FORWARD -i "$WAN_IF" -o "$LAN_IF" -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
iptables -A FORWARD -i "$WAN_IF" -o "$LAN_IF" -j DROP
echo "[natgw] ready"
exec sleep infinity
