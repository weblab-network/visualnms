import unittest

from collector import (ADMIN, ALIAS, IP_IFINDEX, VRF_IFINDEX, VRF_PROTO, CDP_IP, CDP_NAME, CDP_PORT, IFDESC, IFNAME, IN,
                       LL_DESC, LL_ID, LL_NAME, LL_PORT, OUT, SYSDESC, SYSNAME, UPTIME,
                       Collector, Device, Reading, parse_output, rates)


def reading(t, inside, outside, *, width=32, uptime=100, disc=0):
    return Reading(t, uptime, disc, width, inside, outside)


class CounterTests(unittest.TestCase):
    def test_last_value_before_end_of_view(self):
        walked = '.1.2.3 = STRING: "serial0"\n.1.2.3 = No more variables left in this MIB View'
        self.assertEqual(parse_output(walked), {'.1.2.3': 'serial0'})

    def test_zero_baseline_and_both_directions(self):
        baseline = reading(4, 0, 0)
        self.assertEqual(rates(None, baseline, 100_000_000), (None, None))
        self.assertEqual(rates(baseline, reading(6, 30, 6), 100_000_000), (120, 24))

    def test_single_direction_wrap(self):
        old = reading(1, (1 << 32) - 20, 10)
        self.assertEqual(rates(old, reading(3, 5, 10), 100_000_000), (100, 0))

    def test_reset_width_change_and_ambiguous_intervals(self):
        old = reading(1, 9000, 9)
        for current in (reading(3, 1, 0, uptime=2), reading(3, 1, 0, disc=2),
                        reading(3, 1, 0, width=64)):
            self.assertEqual(rates(old, current, 1_000_000), (None, None))
        self.assertEqual(rates(old, reading(3, 3, 12), 1_000_000), (None, 12))
        self.assertEqual(rates(old, reading(61, 9999, 99), 1_000_000_000), (None, None))

    def test_numeric_output_preserves_types(self):
        rows = parse_output('.1.1 = Hex-STRING: 53 57\n31\n.1.2 = 427\n.1.3 = Counter64: 9941325523\n'
                            '.1.4 = No Such Instance currently exists at this OID\n.1.5 = INTEGER: 2')
        self.assertEqual(rows, {'.1.1': b'SW1', '.1.2': 427, '.1.3': 9941325523, '.1.5': 2})


class LabSNMP:
    def __init__(self):
        self.queries = []
        self.queries_to = []
        self.n = 10
        self.without_root = False

    async def query(self, device, oids):
        self.queries_to.append(device.ip)
        if SYSNAME in oids:
            if self.without_root and device.name == 'R1':
                return {}
            return {SYSNAME: device.name, SYSDESC: device.name + ' test'}
        self.queries.append((device.name, tuple(oids)))
        return {k: 100 if k == UPTIME else self.n for k in oids if k == UPTIME or k.startswith((IN+'.',OUT+'.'))}

    async def table(self, device, oid):
        values = {IFNAME: {'2': 'Et0/1', '3': 'Et0/2'}, IFDESC: {'2': 'Ethernet0/1', '3': 'Ethernet0/2'}}
        if device.name == 'R1':
            values.update({ALIAS: {'1':'OOB','2':'trunk','4':'Customer A'}, ADMIN: {'1':1,'2':1,'4':1},
                           IP_IFINDEX:{device.ip:1,'192.0.3.1':2,'192.0.4.1':4},
                           VRF_IFINDEX:{'3.86.80.78.1':4,'3.86.80.78.2':2}, VRF_PROTO:{'3.86.80.78.1':2,'3.86.80.78.2':13},
                           CDP_IP: {'2.1': bytes([10,88,0,2])}, CDP_NAME: {'2.1': 'SW1.lab', '3.1': 'outside'},
                           CDP_PORT: {'2.1': 'Ethernet0/1', '3.1':'Ethernet0/9'},
                           LL_ID: {'43': 'Et0/2'}, LL_DESC: {'43':'Ethernet0/2'},
                           LL_NAME: {'0.43.1':'SW1'}, LL_PORT: {'0.43.1':'Ethernet0/2'}})
        else:
            values.update({CDP_NAME: {'2.1': 'R1'}, CDP_PORT: {'2.1':'Ethernet0/1'},
                           LL_ID: {'9':'Et0/2'}, LL_NAME: {'0.9.3':'R1'}, LL_PORT: {'0.9.3':'Et0/2'}})
        if device.name=='R1':
            values[IFNAME].update({'1':'Et0/0','4':'Et0/3'})
        return values.get(oid, {})


class TopologyTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.devices = {ip: Device(ip, name, 'router', name, ip, 161)
                        for ip,name in [('192.0.2.1','R1'),('192.0.2.2','SW1'),('192.0.2.3','UNSEEN')]}
        self.snmp = LabSNMP()
        self.app = Collector(self.devices, '192.0.2.1', 2, self.snmp)

    async def test_observed_parallel_circuits_and_allowlist(self):
        await self.app.discover()
        self.assertEqual(set(self.app.nodes), {'192.0.2.1','192.0.2.2'})
        self.assertEqual({l.protocol for l in self.app.links.values()}, {'CDP','LLDP'})
        self.assertEqual(len(self.app.links), 2)
        self.assertEqual(self.app.nodes['192.0.2.1'].vrfs, [{'name':'VPN', 'ports':['Et0/3']}])
        self.assertEqual(self.app.nodes['192.0.2.1'].customers, [{'name':'Customer A','port':'Et0/3','vrfs':['VPN']}])
        self.assertNotIn('192.0.2.3', self.snmp.queries_to)
        self.assertFalse(any(x not in self.devices for x in self.snmp.queries_to))
        await self.app.poll()
        self.assertTrue(all(l.samples[-1]['outBps'] is None for l in self.app.links.values()))
        self.snmp.n += 20
        await self.app.poll()
        self.assertTrue(all(l.samples[-1]['outBps']>0 for l in self.app.links.values()))
        # Both directions are from one side of a circuit. No double counting the far side.
        self.assertEqual({name for name, _ in self.snmp.queries}, {'R1'})

    async def test_seed_offline_does_not_invent_nodes(self):
        self.snmp.without_root = True
        await self.app.discover()
        self.assertEqual(self.app.phase, 'waiting')
        self.assertEqual(self.app.state()['nodes'], [])
        self.assertTrue(self.app.state()['warnings'])


if __name__ == '__main__':
    unittest.main()
