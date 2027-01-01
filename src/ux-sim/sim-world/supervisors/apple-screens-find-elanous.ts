import assert from 'node:assert/strict';
import { join } from 'node:path';
import { isIP } from 'node:net';
import Bonjour from 'bonjour-service';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { announceDoor } from '../../../device-door/announce.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createHouseDevices, HOUSE_DEVICES_PATH } from '../../../device-door/house-devices.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type RecordData = { name: string; type: string; ttl: number; data: unknown };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPLE-SCREENS-FIND-ELANOUS',
  title: 'The open door announces itself without personal information',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'door');
    const runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs: async () => [], plan: async () => [] });
    const packets: RecordData[][] = [];
    const secondPackets: RecordData[][] = [];
    let firstGoodbyeAt: number | undefined;
    const receiver = new Bonjour();
    const wire = (receiver as unknown as { server: { mdns: { query: () => void; emit: (event: string, packet: unknown, source: unknown) => void } } }).server.mdns;
    wire.query = () => {};
    const browser = receiver.find({ type: 'elanous-door', protocol: 'tcp' });
    const deliver = (records: RecordData[]): void => wire.emit('response', { answers: records, additionals: [] }, { address: '127.0.0.1', family: 'IPv4', port: 5353, size: 0 }); // not-policy: fake network source
    let listeningPort: number | undefined;
    const house = createHouseDevices({
      dir: root, root, runner: () => runner, ledger: new DecisionLedger({ stateDir: root }),
      federation: () => false, platform: 'darwin', network: async () => ({ id: 'simulated-network', address: '127.0.0.1' }),
      port: 0, // not-policy: the OS selects a free isolated test port
      announce: (port) => {
        listeningPort = port;
        return announceDoor(port, () => {
          const bonjour = new Bonjour();
          const outside = bonjour as unknown as { server: { mdns: { respond: (records: RecordData[], done?: () => void) => void } } };
          outside.server.mdns.respond = (records, done) => { packets.push(records); deliver(records); done?.(); };
          const respond = outside.server.mdns.respond;
          outside.server.mdns.respond = (records, done) => { respond(records, done); if (records.some(r => r.type === 'PTR' && r.name === '_elanous-door._tcp.local' && r.ttl === 0)) firstGoodbyeAt = performance.now(); };
          return bonjour;
        });
      },
    });
    const secondRoot = join(ctx.universeRoot, 'second-door');
    const secondRunner = new ExecRequestRunner({ root: secondRoot, store: new ExecRequestStore(secondRoot), graphs: async () => [], plan: async () => [] });
    const secondHouse = createHouseDevices({
      dir: secondRoot, root: secondRoot, runner: () => secondRunner, ledger: new DecisionLedger({ stateDir: secondRoot }),
      federation: () => false, platform: 'darwin', network: async () => ({ id: 'simulated-network', address: '127.0.0.1' }),
      port: 0, // not-policy: a second OS-selected isolated test port
      announce: (port) => announceDoor(port, () => {
        const bonjour = new Bonjour();
        const outside = bonjour as unknown as { server: { mdns: { respond: (records: RecordData[], done?: () => void) => void } } };
        outside.server.mdns.respond = (records, done) => { secondPackets.push(records); deliver(records); done?.(); };
        return bonjour;
      }),
    });
    let stopLine: (() => void) | undefined;
    try {
      assert.equal(packets.length, 0, `expected no announcement for closed door, observed ${packets.length}`);
      const post = async (on: boolean): Promise<{ state: string }> => (await house.handle(new Request(`http://localhost${HOUSE_DEVICES_PATH}/door`, { method: 'POST', body: JSON.stringify({ on }) }))).json() as Promise<{ state: string }>;
      const opened = await post(true);
      assert.equal(opened.state, 'on', `expected open door, observed ${opened.state}`);
      assert.equal(packets.length, 1, `expected one announcement, observed ${packets.length}`);
      assert.equal(browser.services.length, 1, `expected one computer on the receiving device, observed ${browser.services.length}`);
      const records = packets[0]!;
      const ptr = records.find(r => r.type === 'PTR' && r.name === '_elanous-door._tcp.local');
      assert.match(String(ptr?.data), /^Elanous [0-9a-f]{16}\._elanous-door\._tcp\.local$/, `expected a generated nonpersonal label, observed ${String(ptr?.data)}`);
      const srv = records.find(r => r.type === 'SRV')?.data as { port?: unknown; target?: unknown } | undefined;
      assert.ok(typeof listeningPort === 'number' && listeningPort > 0, `expected a listening port, observed ${listeningPort}`);
      assert.equal(srv?.port, listeningPort, `expected announced port ${listeningPort}, observed ${srv?.port}`);
      assert.equal(browser.services[0]?.port, listeningPort, `expected the device to receive port ${listeningPort}, observed ${browser.services[0]?.port}`);
      assert.equal(browser.services[0]?.fqdn, ptr?.data, `expected receiver service name ${String(ptr?.data)}, observed ${browser.services[0]?.fqdn}`);
      assert.equal(browser.services[0]?.host, srv?.target, `expected receiver host ${String(srv?.target)}, observed ${browser.services[0]?.host}`);
      // A device still receives pairing digits; discovery grants no rights.
      const news: LineNews[] = [];
      const line = deviceLine({ address: `127.0.0.1:${listeningPort}`, kind: 'ipad', name: 'iPad', news: m => news.push(m) });
      stopLine = line.stop;
      for (let n = 0; n < 200 && !news.some(m => m.k === 'digits'); n++) { // not-policy: bounded simulation polling
        await Bun.sleep(10); // wait-reason: allow the real websocket to deliver pairing digits
      }
      assert.ok(news.some(m => m.k === 'digits'), `expected pairing digits after discovery, observed ${JSON.stringify(news)}`);
      assert.ok(!news.some(m => m.k === 'welcome'), `expected no rights before approval, observed ${JSON.stringify(news)}`);
      assert.match(String(srv?.target), /^elanous-[0-9a-f]{16}\.local$/, 'expected a generated host, not a person or account');
      assert.deepEqual(records.find(r => r.type === 'TXT')?.data, [], 'expected no account, key, or other TXT metadata');
      for (const record of records) {
        if (record.type === 'PTR') {
          assert.ok((record.name === '_elanous-door._tcp.local' && record.data === ptr?.data) || (record.name === '_services._dns-sd._udp.local' && record.data === '_elanous-door._tcp.local'), `unexpected PTR record: ${JSON.stringify(record)}`);
        } else if (record.type === 'SRV' || record.type === 'TXT') {
          assert.equal(record.name, ptr?.data, `unexpected service record name: ${record.name}`);
          if (record.type === 'TXT') assert.deepEqual(record.data, [], `expected empty TXT, observed ${JSON.stringify(record.data)}`);
          else assert.deepEqual(record.data, { port: listeningPort, target: srv?.target }, `unexpected service data: ${JSON.stringify(record.data)}`);
        } else if (record.type === 'A' || record.type === 'AAAA') {
          assert.equal(record.name, srv?.target, `unexpected address record name: ${record.name}`);
          assert.equal(isIP(String(record.data)), record.type === 'A' ? 4 : 6, `expected an IP address, observed ${String(record.data)}`);
        } else {
          assert.fail(`unexpected record type ${record.type}; expected only PTR, SRV, TXT, A or AAAA`);
        }
      }
      const secondOpened = await secondHouse.handle(new Request(`http://localhost${HOUSE_DEVICES_PATH}/door`, { method: 'POST', body: JSON.stringify({ on: true }) })).then(r => r.json()) as { state: string };
      assert.equal(secondOpened.state, 'on', `expected second open door, observed ${secondOpened.state}`);
      assert.equal(secondPackets.length, 1, `expected second announcement, observed ${secondPackets.length}`);
      const secondName = secondPackets[0]!.find(r => r.type === 'PTR' && r.name === '_elanous-door._tcp.local')?.data;
      assert.match(String(secondName), /^Elanous [0-9a-f]{16}\._elanous-door\._tcp\.local$/, `expected a second nonpersonal label, observed ${String(secondName)}`);
      assert.notEqual(secondName, ptr?.data, `expected distinct computer labels, observed ${String(secondName)} twice`);
      assert.equal(browser.services.length, 2, `expected two computers on the receiving device, observed ${browser.services.length}`);
      assert.notEqual(browser.services[0]?.name, browser.services[1]?.name, `expected two distinct displayed names, observed ${browser.services.map(s => s.name).join(', ')}`);
      const at = performance.now();
      const closed = await post(false);
      assert.equal(closed.state, 'off', `expected closed door, observed ${closed.state}`);
      assert.ok(firstGoodbyeAt !== undefined && firstGoodbyeAt - at < 1000, `expected withdrawal within 1000ms, observed ${firstGoodbyeAt === undefined ? 'no goodbye' : `${firstGoodbyeAt - at}ms`}`);
      assert.ok(performance.now() - at < 1000, 'expected goodbye within one second'); // not-policy: cell deadline
      assert.equal(packets.length, 2, `expected goodbye packet, observed ${packets.length} packets`);
      assert.equal(browser.services.length, 1, `expected the closed computer to disappear from the receiving device, observed ${browser.services.length} computers`);
      assert.equal(browser.services[0]?.fqdn, secondName, `expected the other computer to remain, observed ${browser.services[0]?.fqdn}`);
      assert.ok(packets[1]!.every(r => r.ttl === 0), 'expected zero-TTL goodbye for every record');
      ctx.recorder.event('door-announcement', { open: true, goodbye: true, privateMetadata: false });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
    } finally { stopLine?.(); house.stop(); secondHouse.stop(); browser.stop(); receiver.destroy(); }
  },
}];
