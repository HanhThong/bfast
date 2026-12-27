#!/bin/bash
# What the container around an Isolated VM does. docs/audit/isolated-vm.md is the spec.
#
#   provision        make the disk every audit starts from, once
#   run <cpus> <MB>  start a machine on a throw-away copy of that disk
#   firewall         in the machine's network: keep it off private addresses
#   reconnect        open the way to its Docker anew
#   ssh [args]       a command in the machine
#   monitor <line>   a line for QEMU's own monitor
set -euo pipefail

# Less than this left on the machine around it, and the virtual one is stopped.
MIN_FREE=$((3 * 1024 * 1024))
SSH_OPTIONS=(-i /base/key -p 2222 -o UserKnownHostsFile=/vm/known_hosts -o StrictHostKeyChecking=accept-new
	-o LogLevel=ERROR -o ConnectTimeout=5)

say() { echo "BFAST: $*"; }


case "${1:-}" in
provision)
	exec bfast-vm-provision
	;;
run)
	# The firewall comes first: nothing in here may use the network before it.
	until [ -e /vm/go ]; do sleep 0.1; done
	qemu-img create -q -f qcow2 -b /base/disk.qcow2 -F qcow2 /vm/disk.qcow2
	# The machine's only way to Claude once it has no network: BFAST's gate, on a socket.
	socat TCP-LISTEN:8080,bind=127.0.0.1,fork,reuseaddr UNIX-CONNECT:/gate/claude.sock 2> /dev/null &
	# BFAST's way to the Docker in there. It comes back by itself after a roll-back.
	while :; do
		ssh "${SSH_OPTIONS[@]}" -o ServerAliveInterval=5 -o ServerAliveCountMax=2 -o ExitOnForwardFailure=yes \
			-o StreamLocalBindUnlink=yes -N -L /vm/docker.sock:/var/run/docker.sock bfast@127.0.0.1 2> /dev/null &
		echo $! > /vm/forward.pid
		wait $! || true
		sleep 0.5
	done &
	(
		while sleep 5; do
			[ "$(df --output=avail /vm | tail -1)" -ge "$MIN_FREE" ] || {
				say 'stopped: less than 3 GB of disk is left'
				kill $$
			}
		done
	) &
	exec bfast-vm-qemu -smp "$2" -m "$3" -serial file:/vm/console.log -qmp unix:/vm/monitor.sock,server=on,wait=off \
		-drive file=/vm/disk.qcow2,if=virtio,format=qcow2,cache=unsafe,discard=unmap \
		-netdev user,id=net,ipv6=off,hostfwd=tcp:127.0.0.1:2222-:22 -device virtio-net-pci,netdev=net
	;;
firewall)
	# Outside the machine, so that root in there cannot change it.
	iptables -P FORWARD DROP
	iptables -A INPUT -i lo -j ACCEPT
	iptables -A INPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
	iptables -A INPUT -j DROP
	iptables -A OUTPUT -o lo -j ACCEPT
	for server in $(awk '$1 == "nameserver" && $2 !~ /:/ { print $2 }' /etc/resolv.conf); do
		iptables -A OUTPUT -d "$server" -p udp --dport 53 -j ACCEPT
		iptables -A OUTPUT -d "$server" -p tcp --dport 53 -j ACCEPT
	done
	for range in 0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.168.0.0/16 198.18.0.0/15 224.0.0.0/3; do
		iptables -A OUTPUT -d "$range" -j REJECT
	done
	ip6tables -P OUTPUT DROP 2> /dev/null || true
	ip6tables -P INPUT DROP 2> /dev/null || true
	;;
reconnect)
	# After a roll-back: the machine knows nothing of the connection it had.
	kill "$(cat /vm/forward.pid)"
	;;
ssh)
	shift
	exec ssh "${SSH_OPTIONS[@]}" bfast@127.0.0.1 "$@"
	;;
monitor)
	shift
	{
		echo '{"execute":"qmp_capabilities"}'
		printf '{"execute":"human-monitor-command","arguments":{"command-line":"%s"}}\n' "$*"
	} | socat -t 600 - UNIX-CONNECT:/vm/monitor.sock
	;;
*)
	echo "usage: bfast-vm provision | run <cpus> <MB> | firewall | reconnect | ssh … | monitor …" >&2
	exit 64
	;;
esac
