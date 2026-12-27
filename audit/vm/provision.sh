#!/bin/bash
# Makes the disk every audit starts from: docs/audit/isolated-vm.md §The disk.
# A file of its own, since the disk is made again when this changes.
set -euo pipefail

IMAGES=https://cloud.debian.org/images/cloud/trixie/latest
IMAGE=debian-13-genericcloud-amd64.qcow2
DISK=40G

say() { echo "BFAST: $*"; }

until [ -e /vm/go ]; do sleep 0.1; done
cd /base
rm -f ready
say 'downloading Debian'
curl -fsSL --retry 3 -o SHA512SUMS "$IMAGES/SHA512SUMS"
curl -fSL --retry 3 --no-progress-meter -o "$IMAGE" "$IMAGES/$IMAGE"
grep " $IMAGE\$" SHA512SUMS | sha512sum -c - > /dev/null
mv "$IMAGE" disk.qcow2
qemu-img resize -q disk.qcow2 "$DISK"
rm -f key key.pub
ssh-keygen -q -t ed25519 -N '' -C bfast -f key
mkdir -p /tmp/seed
sed -e "s|@KEY@|$(cat key.pub)|" -e "s|@AGENT@|$(base64 -w0 /usr/local/share/bfast/agent.Dockerfile)|" \
	/usr/local/share/bfast/user-data > /tmp/seed/user-data
echo 'instance-id: bfast' > /tmp/seed/meta-data
xorriso -as mkisofs -quiet -V cidata -J -r -o /tmp/seed.iso /tmp/seed 2> /dev/null
say 'starting Debian'
(exec bfast-vm-qemu -smp 4 -m 4096 -serial file:/base/console.log \
	-drive file=disk.qcow2,if=virtio,format=qcow2,cache=unsafe,discard=unmap \
	-drive file=/tmp/seed.iso,if=virtio,format=raw,readonly=on \
	-netdev user,id=net,ipv6=off -device virtio-net-pci,netdev=net) &
machine=$!
touch console.log
tail -n +1 -F console.log --pid=$machine 2> /dev/null | grep --line-buffered -aoE 'BFAST: [^[:cntrl:]]*' || true
wait $machine
grep -aq 'BFAST: ready' console.log || { tail -n 40 console.log >&2; exit 1; }
# Nothing of the first start is needed again, and a smaller disk is a faster copy.
qemu-img convert -q -O qcow2 disk.qcow2 small.qcow2
mv small.qcow2 disk.qcow2
rm -f SHA512SUMS console.log
touch ready
