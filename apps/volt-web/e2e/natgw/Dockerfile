# The remote device's home router: forwards its private network to the "internet" behind one address.
FROM alpine:3.21
RUN apk add --no-cache iptables iproute2 tcpdump conntrack-tools
COPY entry.sh /entry.sh
ENTRYPOINT ["/bin/sh", "/entry.sh"]
