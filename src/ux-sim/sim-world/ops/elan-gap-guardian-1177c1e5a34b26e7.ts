import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { HostDoctorRemote } from '../../../fleet/host-doctor.js';
import { reviveHost } from '../../../kit/res-organs/host-revive.js';
import { hostEntries } from '../../../guardian-agent/world.js';
import { elanJudgePrompt, parseBrainMissing, parseBrainPicks } from '../../../kit/elan-resident/index.js';
import { hostViews, loadWorldRowsPolicy } from '../../../kit/res-organs/world-rows-live.js';
import { worldRows, type Choice } from '../../../kit/res-organs/world-rows.js';
import { calm } from '../../../kit/res-organs/world-scenes.js';
import { recordWorldEvents, readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-GAP-GUARDIAN-1177C1E5A34B26E7',
  title: 'Guardian revives unreachable hosts when registry reconciliation has no target',
  async run(ctx) {
    const ledgerPath = join(ctx.universeRoot, 'hosts.jsonl');
    const now = () => new Date('2026-12-09T00:00:00Z');
    const at = now().toISOString();
    const policy = loadWorldRowsPolicy();
    const hosts = ['mbp', 'gcp3', 'gate1', 'gate2', 'gate3', 'gate4'];
    const lan = new Map([['192.168.7.12', 'mbp'], ['192.168.7.13', 'gcp3']]);
    const offline = new Set(['mbp', 'gcp3']);
    for (const [lanAddress, host] of lan) recordWorldEvents([{ event: 'world-actor', by: 'OP', at,
      actor: { id: 'host:' + host, host, kind: 'host', mode: 'owner', registered: true, meta: { lanAddress } },
    }], ledgerPath);

    // The normal route times out. Only a reconnect via the registered LAN device can restore it.
    const remote: HostDoctorRemote = (endpoint, command) => {
      const host = lan.get(endpoint);
      if (!host) return { status: null, timedOut: true, stdout: '', stderr: 'Connection timed out' };
      const ok = (stdout: string) => ({ status: 0, stdout, stderr: '' });
      if (command === 'uname -s') return ok(host === 'mbp' ? 'Darwin' : 'Linux');
      if (command === 'tailscale status --json') return ok('{"BackendState":"Running","Peer":{"p":{"TailscaleIPs":["100.64.1.2"]}}}');
      if (command === 'route -n get 100.64.1.2') return ok(offline.has(host) ? 'interface: en0' : 'interface: utun7');
      if (command === 'ip route get 100.64.1.2') return ok(offline.has(host) ? '100.64.1.2 dev eth0' : '100.64.1.2 dev tailscale0');
      if (command === 'tailscale down && tailscale up --accept-routes') { offline.delete(host); return ok(''); }
      return { status: 1, stdout: '', stderr: 'unavailable' };
    };
    const probe = (host: string) => ({ host, reachable: !offline.has(host), load1: offline.has(host) ? null : 1, ncpu: 8 });
    const pending = ['mbp', 'gcp3'].flatMap(host => ['runtime', 'mirror', 'config'].map(item => ({ host, item })));
    const read = () => {
      const probes = hosts.map(probe);
      const entries = hostEntries(probes, at);
      const down = entries.filter(e => e.status === 'unreachable').map(e => e.id);
      const views = hostViews(ctx.universeRoot, { probes, leases: [] }, at, hosts.map(host => ({ host, registryHealth: host === 'mbp' || host === 'gcp3' ? 'down' : 'ready' })));
      const table = worldRows({ ...calm(), hosts: views, registryDrift: 0 }, policy);
      const blocked = pending.filter(d => down.includes(d.host)).length;
      const alive = entries.length - down.length;
      ctx.recorder.event('guardian.probes', { alive, blocked, down });
      return { alive, blocked, down, choices: table.choices.filter(c => ['host-revive', 'registry-reconcile'].includes(c.action)) };
    };
    // A deterministic brain device reads the actual prompt. Remove the rows as a negative control.
    const judge = (choices: readonly Choice[]) => {
      const prompt = elanJudgePrompt('Guardian', '4/6 alive', ['6 blocked'], ['hosts unreachable'], [], choices, 2,
        { idleOrgans: ['registry-reconcile'] });
      const picks = [...prompt.user.matchAll(/^- host-revive (\S+) —/gmu)].map(m => ({ action: 'host-revive', target: m[1] }));
      const answer = JSON.stringify({ picks, missing: picks.length ? [] : [{ organ: 'host-revive', why: 'No recovery row' }] });
      return { picks: parseBrainPicks(answer, choices, 2), missing: parseBrainMissing(answer).map(m => m.organ) };
    };
    const before = read();
    assert.deepEqual([before.alive, before.blocked, before.down], [4, 6, ['mbp', 'gcp3']]);
    assert.deepEqual(before.choices.map(c => c.action), ['host-revive', 'host-revive']);
    assert.deepEqual(judge([]).missing, ['host-revive']);
    const turn = judge(before.choices);
    assert.deepEqual(turn.missing, []);
    assert.deepEqual(turn.picks?.map(p => p.target), ['mbp', 'gcp3']);
    for (const pick of turn.picks!) {
      const result = await reviveHost(pick.target, { remote, ledgerPath, now, probe });
      assert.equal(result.ok, true, result.line);
      const after = read();
      assert.deepEqual([after.alive, after.blocked], pick.target === 'mbp' ? [5, 3] : [6, 0]);
    }
    const recovered = read();
    assert.deepEqual(recovered.choices, []);
    ctx.recorder.event('simkit.metric', { hostsRecovered: recovered.alive - before.alive });
    assert.equal(readResourceLedger(ledgerPath).filter(e => e.event === 'world-host-cognition' && e.result === 'acted').length, 2);
    offline.add('mbp');
    const again = read();
    assert.deepEqual(again.choices.map(c => [c.action, c.target]), [['host-revive', 'mbp']]);
    assert.deepEqual(judge(again.choices).missing, []);
    assert.equal((await reviveHost('mbp', { remote, ledgerPath, now, probe })).ok, false); // cooldown
    assert.equal(read().alive, 5);
    return { ok: true };
  },
}];
