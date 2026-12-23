import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { sanityTick } from '../../../guardian/host-sanity.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { elsHostsPath } from '../../../els/hosts.js';
import { loadElanLedgerPolicy, rxPath } from '../../../kit/elan-ledger/policy.js';
import { readRx } from '../../../kit/elan-ledger/rx.js';
import { loadIncidentPolicy, readIncidents } from '../../../kit/incident/index.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { reconcileClouds } from '../../../resource-ledger/host-registry.js';
import { readResourceLedger, recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// The only processes are the short stand-in commands of the graph runs. setsid, double-fork, reaper, Windows and inherited descriptors are N/A.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-GUARDIAN-HOST-LEDGER-SANITY-PROOF',
  title: 'Guardian compares the December host ledgers and repairs only confirmed drift',
  async run(ctx) {
    const graph = parse(readFileSync(join(import.meta.dir, '../../../../graphs/triggers/heal-agent.yaml'), 'utf8'));
    if (!graph.nodes.some((n: { recipe: string }) => n.recipe === 'cmd:guardian-host-sanity')
      || !graph.edges.some((e: { map: { ok: string } }) => e.map.ok === 'sanity')) return simWorldFailure('Missing sanity node');
    // 12-23: five runs ended at the room step (180 s) and the hosts were not looked at in any of them. The real graph and runner; only the
    // three commands are stand-ins. A step that runs out of time leaves the others their turn; the slow list never decides how a run ends.
    const runs: unknown[] = [];
    for (const late of ['host-room', 'host-room-list']) {
      const dir = join(ctx.universeRoot, 'graph-' + late); mkdirSync(dir, { recursive: true });
      copyFileSync(join(import.meta.dir, '../../../../graphs/triggers/heal-agent.yaml'), join(dir, 'heal-agent.yaml'));
      writeFileSync(join(dir, 'recipes.yaml'), JSON.stringify(Object.fromEntries(['heal-tick', 'host-room', 'guardian-host-sanity', 'host-room-list'].map(name =>
        [name, { command: name === late ? 'sleep 20' : `echo '{"outcome":"ok"}'`, timeout_ms: name === late ? 300 : 20_000 }])))); // 출처: #52042 the late step is cut at 300 ms, the others get a loaded host's 20 s
      const run = await runGraph(join(dir, 'heal-agent.yaml'), { deps: { root: join(dir, 'state') }, quiet: true });
      runs.push([late, run.status, run.nodes.map(n => n.nodeId)]);
    }
    ctx.recorder.event('heal.steps', { runs });
    if (JSON.stringify(runs) !== JSON.stringify([['host-room', 'failed', ['restore', 'room', 'sanity-after-room-failed', 'failed']],
      ['host-room-list', 'done', ['restore', 'room', 'sanity', 'room-list', 'done']]])) return simWorldFailure('One late step decided the others: ' + JSON.stringify(runs));
    const root = join(ctx.universeRoot, 'sanity'), ledger = resourceLedgerPath(root);
    const now = new Date('2026-12-20T22:25:00Z'), at = now.toISOString();
    const io = { stateRoot: root, policy: loadIncidentPolicy().policy! };
    const put = (path: string, data: unknown) => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify(data));
    };
    put(elsHostsPath(root), { hosts: [] });
    const declare = (host: string, tags: string[], state = 'active', kind: 'host' | 'vm' = 'host', ago = 0, extra = {}) =>
      recordWorldEvents([{ event: 'world-actor', by: 'GUARDIAN', at: new Date(+now - ago).toISOString(),
        actor: { id: kind + ':' + host, kind, host, registered: true, declaredState: state === 'active' ? 'live' : 'off',
          mode: 'owner', meta: { registryState: state, registryHealth: 'ready', tags, readiness: { at, verdict: 'ready', passed: ['base'], failed: [] }, ...extra } } }], ledger);
    declare('gone', [], 'removed');
    declare('gone', [], 'active', 'vm');
    declare('remnant', ['billing:spot'], 'retired');
    declare('fixed', ['billing:ondemand'], 'retired');
    declare('blind', ['billing:spot'], 'retired');
    declare('fresh', ['billing:spot']);
    declare('worker', ['role:hand']);
    declare('gatehand', ['role:gate', 'role:hand']);
    declare('dual', ['role:hand'], 'active', 'host', 1);
    declare('dual', ['role:test'], 'active', 'vm');
    for (const freeMbNow of [900, 800, 700]) declare('full', [], 'active', 'host', freeMbNow,
      { diskGc: { at: new Date(+now - freeMbNow).toISOString(), status: 'held', freedBytes: 0, freeMbNow } });
    const matches = ['fresh', 'remnant', 'fixed', 'blind'].map(host => ({ host, provider: host === 'blind' ? 'gcp' : 'aws', id: host, state: 'running' }));
    const facts = resolveFacts({ actors: foldWorld(readResourceLedger(ledger), now).actors, now, ledger: null, policy: null });
    const census = await reconcileClouds({ now, recentlyProposed: () => false,
      facts: () => ({ active: [...facts.hosts], retired: [...facts.retiredHosts ?? []] }),
      census: async () => ({ instances: matches.map(m => ({ ...m, name: m.host })), measured: ['aws'], unavailable: ['gcp', 'gcp'] }) });
    put(join(root, 'host-registry/reconcile/last.json'), census);
    const calls: string[] = [];
    const opts = { root, ledger, io, now, retire: async (host: string) => { calls.push(host); },
      federation: () => ({ hosts: ['gone'], seats: { LOST: 'gone' }, path: 'federation.yaml' }),
      panes: () => ['p1', 'p2'].map(address => ({ host: 'dual', cwd: '/seats/HAND-X', state: 'idle', address })) };
    const before = readFileSync(ledger, 'utf8');
    const dry = await sanityTick({ ...opts, panes: () => { throw Error('timeout'); } });
    if (!dry.unknown.some(x => x.includes('timeout')) || !dry.findings.some(f => f.kind === 'disk-gc-stuck')
      || dry.findings.some(f => f.kind === 'seat-ambiguous') || calls.length || readIncidents(io).length || before !== readFileSync(ledger, 'utf8'))
      return simWorldFailure('Timed-out pane source affected other reads or dry run wrote');
    const first = await sanityTick({ ...opts, apply: true, scheduled: true });
    ctx.recorder.event('guardian-sanity', first);
    const kinds = ['ghost-vm-actor', 'shadow-actor', 'declared-not-registered', 'registered-not-declared', 'retired-still-running',
      'untagged-provider', 'readiness-gap', 'disk-gc-stuck', 'seat-ambiguous', 'census-unavailable'];
    const has = (kind: string, detail: string) => first.findings.some(f => f.kind === kind && f.detail.includes(detail));
    if (first.errors.length || first.unknown.length || kinds.some(k => !has(k, '')) || !has('shadow-actor', 'host:dual')
      || !has('declared-not-registered', 'LOST') || !has('readiness-gap', 'git_identity, gh, codex')
      || first.findings.filter(f => f.kind === 'census-unavailable').length !== 1
      || first.findings.filter(f => f.kind === 'retired-still-running').length !== 2) return simWorldFailure(JSON.stringify(first));
    const actors = foldWorld(readResourceLedger(ledger), now).actors;
    const get = (id: string) => actors.find(a => a.id === id)!;
    if (get('host:dual').meta.registryHealth !== 'ready' || get('vm:gone').state !== 'off' || ['worker', 'full'].some(h => get('host:' + h).meta.registryHealth !== 'degraded')
      || get('host:gatehand').meta.registryHealth === 'degraded'
      || calls.join() !== 'remnant') return simWorldFailure(JSON.stringify({ actors, calls }));
    const path = rxPath(root, 'guardian', {}, loadElanLedgerPolicy());
    if (!readRx(path).some(r => r.door.includes('els pane read')) || !readRx(path).some(r => r.door.includes('federation.yaml')))
      return simWorldFailure('Missing operator prescriptions');
    const snapshot = () => JSON.stringify([readFileSync(ledger, 'utf8'), readFileSync(path, 'utf8'), readIncidents(io), calls]);
    const after = snapshot();
    if (!('skipped' in await sanityTick({ ...opts, apply: true, scheduled: true }))) return simWorldFailure('Interval ignored');
    const second = await sanityTick({ ...opts, apply: true });
    if (after !== snapshot() || second.errors.length || !kinds.every(k => readIncidents(io).some(i => i.key === 'host-sanity:' + k)))
      return simWorldFailure(JSON.stringify(second));
    put(join(root, 'host-registry/reconcile/last.json'), { ...census, unavailable: [], drift: [] });
    await sanityTick({ ...opts, apply: true });
    const tagged = foldWorld(readResourceLedger(ledger), now).actors.find(a => a.id === 'host:fresh');
    if (!JSON.stringify(tagged?.meta.tags).includes('cloud:aws')) return simWorldFailure('Census tag missing');
    return { ok: true };
  },
}];
