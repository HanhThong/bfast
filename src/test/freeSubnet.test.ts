import * as assert from 'assert';
import { addressesInUse, freeSubnet, peersOf, routesOf } from '../platform/freeSubnet';

// Taken from the machine where an audit cut its own user off: SSH came from
// 192.168.64.5, and Docker had given away everything up to 192.168.63.255.
const ROUTES = `Iface	Destination	Gateway 	Flags	RefCnt	Use	Metric	Mask		MTU	Window	IRTT
eth0	00000000	010012AC	0003	0	0	0	00000000	0	0	0
eth0	000012AC	00000000	0001	0	0	0	0000FFFF	0	0	0
br-1	0020A8C0	00000000	0001	0	0	0	00F0FFFF	0	0	0
`;
const TCP = `  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid
   0: 00000000:0016 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0
   1: 020012AC:0016 0540A8C0:DCEC 01 00000000:00000000 02:000A7D3C 00000000     0
   2: 020012AC:0016 0740A8C0:DCED 06 00000000:00000000 02:000A7D3C 00000000     0
`;
const TCP6 = `  sl  local_address                         remote_address                        st
   0: 0000000000000000FFFF0000020012AC:0016 0000000000000000FFFF00000540A8C0:F628 01 0
   1: 000080FE00000000FF00FE0001000000:0016 000080FE00000000FF00FE0002000000:F629 01 0
`;

const covers = (subnet: string, address: string): boolean => freeSubnet([address], 0, [{ Base: subnet, Size: Number(subnet.split('/')[1]) }]) === undefined;

suite('an address range for a Docker network', () => {
	test('whoever is connected is read off the kernel, over IPv4 and in IPv6 clothes', () => {
		assert.deepStrictEqual(peersOf(TCP), ['192.168.64.5'], 'a listener and a closed connection are nobody');
		assert.deepStrictEqual(peersOf(TCP6), ['192.168.64.5']);
		assert.deepStrictEqual(peersOf(''), []);
	});

	test('the routes are, without the one that leads everywhere', () => {
		assert.deepStrictEqual(routesOf(ROUTES), ['172.18.0.0/16', '192.168.32.0/20']);
		assert.deepStrictEqual(routesOf('nonsense\nmore nonsense'), []);
	});

	test('nobody is covered: not a range that is taken, nor a single address', () => {
		const pool = [{ Base: '192.168.0.0/16', Size: 20 }];
		const docker = ['192.168.0.0/20', '192.168.16.0/20', '192.168.32.0/20', '192.168.48.0/20'];
		assert.strictEqual(freeSubnet(docker, 0, pool), '192.168.64.0/20', 'which is what Docker took');
		assert.strictEqual(freeSubnet([...docker, '192.168.64.5'], 0, pool), '192.168.80.0/20');
		assert.ok(covers('192.168.64.0/20', '192.168.64.5') && !covers('192.168.80.0/20', '192.168.64.5'));
	});

	test('two audits that cannot see each other start looking in different places', () => {
		assert.strictEqual(freeSubnet([], 0), '10.213.0.0/24');
		assert.strictEqual(freeSubnet([], 255), '10.213.255.0/24');
		assert.strictEqual(freeSubnet(['10.213.255.0/24'], 255), '10.213.0.0/24', 'and go round');
	});

	test('a VPN that routes the whole range sends it to another, and nothing left is said', () => {
		assert.strictEqual(freeSubnet(['10.0.0.0/8'], 3), '172.30.3.0/24');
		assert.strictEqual(freeSubnet(['0.0.0.0/0'], 3), undefined);
	});

	test('what is not an IPv4 range is passed over', () => {
		const odd = ['', '22', 'fe80::1/64', '300.1.1.1', '10.213.0.0/33', '127.0.0.53'];
		assert.strictEqual(freeSubnet(odd, 0), '10.213.0.0/24');
		assert.strictEqual(freeSubnet([], 0, [{ Base: 'fd00::/8', Size: 64 }]), undefined);
	});

	test('this machine’s own addresses are among those in use', async function () {
		const found = await addressesInUse();
		if (process.platform !== 'linux') {
			assert.strictEqual(found, undefined);
			return this.skip();
		}
		assert.ok(found?.includes('127.0.0.1/8'), String(found));
	});
});
