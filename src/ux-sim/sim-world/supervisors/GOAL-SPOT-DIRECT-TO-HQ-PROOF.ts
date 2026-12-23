// SPOT-DIRECT-TO-HQ · the real boot firewall program with a recording kernel boundary, and the real pass of the spot graph.
// S: 12-23 every spot reached HQ through a relay in Tokyo: the 100 MB of a source copy took about five minutes. The firewall closes all UDP.
// Q: with the switch on, does the firewall let tailscaled send UDP to HQ's own address and to nothing else, does it follow HQ when the address
//    moves, and is it closed again when the switch is off?
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emptyFleet, loadFleet, nodeFacts, publicAddress, saveFleet } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ROOT = join(import.meta.dir, '../../../..'), HQ = '203.0.113.7', MOVED = '198.51.100.8';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SPOT-DIRECT-TO-HQ-PROOF', title: 'A spot may send UDP to HQ and to nobody else, only while the switch is on',
  async run(ctx) {
    try {
      const dir = join(ctx.universeRoot, 'fw'); mkdirSync(dir, { recursive: true });
      const at = (name: string) => join(dir, name);
      const tool = (name: string, body: string) => { writeFileSync(at(name), `#!/bin/bash\n${body}\n`); chmodSync(at(name), 0o700); };
      tool('getent', 'if [[ $1 == group ]]; then echo s:x:123:; else echo "1.2.3.4 STREAM"; fi'); tool('nft', `cat > '${at('rules')}'`); tool('curl', 'exit 22');
      const env = { ...process.env, PATH: `${dir}:${process.env.PATH}` };
      const offer = { transport: 'tailnet', relay: 'https://relay.sim.invalid', egress: { github: ['git.sim.invalid'], packages: ['pkg.sim.invalid'], derp: ['derp.sim.invalid'], gcs: [] } };
      const boot = spawnSync('bash', ['-c', 'die() { echo "$2" >&2; exit "$1"; }; transport=tailnet; offer=$OFFER; source scripts/res/spot-egress.sh; spot_egress'],
        { cwd: ROOT, encoding: 'utf8', env: { ...env, OFFER: JSON.stringify(offer) } });
      assert.equal(boot.status, 0, boot.stderr);
      const program = boot.stdout.split("<<'FIREWALL'\n")[1]!.split('\nFIREWALL')[0]!.replaceAll('/run/spot-egress.seen', at('seen')).replaceAll('/etc/spot-hq-direct', at('direct'));
      const rules = (address: string | null): string => {
        if (address === null) rmSync(at('direct'), { force: true }); else writeFileSync(at('direct'), address);
        const r = spawnSync('bash', [], { input: program, encoding: 'utf8', env });
        assert.equal(r.status, 0, r.stderr);
        return readFileSync(at('rules'), 'utf8').split('\n').map(l => l.trim()).filter(Boolean).join('\n');
      };
      const closed = rules(null), open = rules(`${HQ}\n`), line = `meta skuid 0 ip daddr ${HQ} udp sport 41641 accept`;
      // C1 the one rule is all that changes, for root's tailnet port only, behind the private ranges and before the final drop
      assert.equal(open.replace(`${line}\n`, ''), closed);
      const order = [open.indexOf('192.168.0.0/16'), open.indexOf(line), open.lastIndexOf('counter drop')];
      assert.deepEqual(order, [...order].sort((a, b) => a - b)); assert.ok(order[0]! > 0);
      // E1 empty, a range, a second address, a number that is no address or a command in the file opens nothing. The closed firewall has no UDP out but DNS and DHCP
      const bad = ['', '0.0.0.0/0', `${HQ} 8.8.8.8`, `${HQ}\n8.8.8.8`, `${HQ} accept; ip daddr 0.0.0.0/0`, 'any', '::/0', '999.1.1.1', '203.0.113.256'].map(rules);
      assert.deepEqual([...new Set(bad)], [closed]);
      assert.deepEqual(closed.split('\n').filter(l => l.includes('udp')), ['meta skuid { 0, "systemd-resolve" } meta l4proto { udp, tcp } th dport 53 accept', 'meta skuid 0 udp sport 68 udp dport 67 accept']);
      // E2 the address comes from the tailnet's own reading: one public address, or none at all
      const read = [[`${HQ}:44338`, `${HQ}:56546`, '10.37.129.2:41641', '192.168.0.26:41641', '100.100.1.2:1'], ['192.168.0.26:41641'], [`${HQ}:1`, `${MOVED}:1`], ['[2001:db8::1]:41641']].map(publicAddress);
      ctx.recorder.event('firewall', { line, bad: bad.length, read });
      assert.deepEqual(read, [HQ, null, null, null]);

      // C2 each pass of the spot graph brings every answering tailnet spot to the address HQ has now, once
      const root = join(ctx.universeRoot, 'pass'); mkdirSync(root, { recursive: true });
      const w = spotWorld(root);
      try {
        const base = w.deps(), kind = base.policy.offers.find(o => o.market === 'spot')!, now = w.now.toISOString(), hosts = ['near', 'far', 'silent', 'gate', 'ending'];
        saveFleet(base, { ...emptyFleet(), workers: hosts.map(host => ({ host, offerId: kind.id, provider: kind.provider, region: kind.region, market: kind.market, zone: kind.zone, type: kind.type,
          instanceId: host, state: host === 'ending' ? 'draining' as const : 'ready' as const, launchedAt: now, stateAt: now, hourlyUsd: kind.maxHourlyUsd, publicIp: null, tailnetIp: null, ...(host === 'gate' ? { transport: 'gateway' as const } : {}) })) });
        for (const host of hosts) { w.cloud[host] = { state: 'running' }; w.registry[host] = {}; w.load[host] = 1; }
        let fails = false, answer = 'set', named = 'near';   // one spot first: `far` answers too and is not named
        const pass = async (address: string | null) => {
          const sent: string[] = [], d = w.deps(), spot = d.spot, res = d.res;
          await nodeFacts({ ...d, resAsync: undefined, hqDirect: () => address, hqDirectSpots: () => named, res: (...a: Parameters<typeof res>) => a[1] === 'silent' ? { status: 255, stdout: '', stderr: '' } : res(...a),
            spotAsync: async (step, host, args) => {
              if (step !== 'direct') return spot(step, host, args);
              sent.push(`${host}=${String(args?.hqDirect)}`);
              return fails ? { status: 1, stdout: '', stderr: 'unreachable' } : { status: 0, stdout: `{"direct":"${answer}"}\n`, stderr: '' };
            } });
          return [...sent, loadFleet(base.root).workers.find(x => x.host === 'near')!.hqDirect ?? 'none'];
        };
        const seen = { off: await pass(''), on: await pass(HQ), again: await pass(HQ), unread: await pass(null), moved: await pass(MOVED) };
        // E3 an ssh that failed is asked again on the next pass · C3 the switch off takes the address back
        fails = true; const failed = await pass(HQ); fails = false;
        const all = { ...seen, failed, retried: await pass(HQ), back: await pass('') };
        // E4 the rule may be in place though its answer was lost: the switch off is still sent, until it is answered
        fails = true; const lost = await pass(HQ), offLost = await pass(''); fails = false;
        const kept = { lost, offLost, offAgain: await pass(''), quiet: await pass('') };
        ctx.recorder.event('answer-lost', kept);
        assert.deepEqual(kept, { lost: [`near=${HQ}`, 'asking'], offLost: ['near=', 'asking'], offAgain: ['near=', ''], quiet: [''] });
        // E5 a spot whose firewall program is older says so, is never written down as open, and is not asked every pass
        answer = 'old'; const older = [await pass(HQ), await pass(HQ), await pass('')];
        ctx.recorder.event('older', { older });
        assert.deepEqual(older, [[`near=${HQ}`, 'old'], ['old'], ['old']]);
        // C4 `all` widens it to every answering tailnet spot, a list without it narrows it again, and a name nobody has opens nothing
        answer = 'set'; const far = (sent: string[]) => sent.filter(x => x.startsWith('far='));
        named = 'all'; const wide = far(await pass(HQ)); named = 'other, near'; const narrow = far(await pass(HQ)); const quietAgain = far(await pass(HQ));
        ctx.recorder.event('named', { wide, narrow, quietAgain });
        assert.deepEqual([wide, narrow, quietAgain], [[`far=${HQ}`], ['far='], []]);
        // E6 taken off the list while HQ's address cannot be read: its rule is still withdrawn, and nothing is sent to the named spot
        named = 'all'; const again = far(await pass(HQ)); named = 'near'; const blind = await pass(null);
        ctx.recorder.event('blind', { again, blind });
        assert.deepEqual([again, blind], [[`far=${HQ}`], ['far=', 'old']]);
        ctx.recorder.event('passes', all);
        assert.deepEqual(all, { off: ['none'], on: [`near=${HQ}`, HQ], again: [HQ], unread: [HQ], moved: [`near=${MOVED}`, MOVED], failed: [`near=${HQ}`, 'asking'], retried: [`near=${HQ}`, HQ], back: ['near=', ''] });
      } finally { w.restoreEnv(); }
      return { ok: true };
    } catch (e) { return simWorldFailure(e instanceof Error ? e.stack ?? e.message : String(e)); }
  },
}];
