# The container an Isolated VM runs in. docs/audit/isolated-vm.md §The three walls.
#
# QEMU and what looks after it, so that nothing has to be installed on the
# machine and nothing on it is ever mounted. No credential is in here, and no code.
FROM debian:trixie-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl iptables openssh-client qemu-system-x86 qemu-utils socat xorriso \
 && rm -rf /var/lib/apt/lists/*
COPY host.sh /usr/local/bin/bfast-vm
COPY provision.sh /usr/local/bin/bfast-vm-provision
COPY qemu.sh /usr/local/bin/bfast-vm-qemu
COPY user-data agent.Dockerfile /usr/local/share/bfast/
RUN chmod 755 /usr/local/bin/bfast-vm* \
 && chmod 644 /usr/local/share/bfast/* \
 # A new volume takes its owner from here.
 && install -d -o 65534 -g 65534 /base /vm /gate
