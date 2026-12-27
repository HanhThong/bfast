#!/bin/bash
# QEMU as every machine of BFAST's starts: nothing it was not given, and itself confined.
# Without smm=off, Debian resets itself on a machine that is virtual too.
exec qemu-system-x86_64 -nodefaults -no-user-config -display none -no-reboot \
	-machine q35,accel=kvm,smm=off -cpu host -device virtio-rng-pci \
	-sandbox on,obsolete=deny,elevateprivileges=deny,spawn=deny,resourcecontrol=deny "$@"
