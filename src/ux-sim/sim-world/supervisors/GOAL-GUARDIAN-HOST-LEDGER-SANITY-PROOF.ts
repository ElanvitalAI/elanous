import { readGraphFile, oldFormText } from '../../../graph-v2/graph-document.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { notToRetire, sanityTick } from '../../../guardian/host-sanity.js';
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
    const graph = readGraphFile(join(import.meta.dir, '../../../../graphs/triggers/heal-agent.yaml'));
    const real = parse(readFileSync(join(import.meta.dir, '../../../../graphs/triggers/recipes.yaml'), 'utf8')) as Record<string, { command: string }>;
    const steps = ['host-room', 'guardian-host-sanity', 'host-room-list', 'disk-grow', 'home-ledger'];
    if (!graph.nodes.some((n: { recipe: string }) => n.recipe === 'cmd:heal-servers') || !steps.every(s => real['heal-servers']!.command.includes(s))) return simWorldFailure('Missing server step');
    // 12-23: five runs ended at the room step (180 s) and the hosts were not looked at in any of them. The real graph and runner; only the
    // commands are stand-ins. Each waits until all have started, so they answer only when they run side by side. A step that runs out
    // of time leaves the others their result; the slow list never decides how a run ends.
    const runs: unknown[] = [];
    for (const late of ['none', 'host-room', 'host-room-list']) {
      const dir = join(ctx.universeRoot, 'graph-' + late); mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'heal-agent.yaml'), oldFormText(readFileSync(join(import.meta.dir, '../../../../graphs/triggers/heal-agent.yaml'), 'utf8'), join(import.meta.dir, '../../../../graphs/triggers/heal-agent.yaml')));
      const step = join(dir, 'step.sh');
      // Polling coordinates synthetic processes; recipe timeouts bound the waits.
      writeFileSync(step, `cd '${dir}' && touch "$1.on"; until [ -e ${steps.map(s => `${s}.on`).join(' ] && [ -e ')} ]; do sleep 0.1; done; [ "$1" = '${late}' ] && { trap '' TERM; (trap '' TERM; sh -c 'echo $PPID' > child.pid; while :; do sleep 1; done) & while :; do sleep 1; done; }; echo '{"outcome":"ok"}'\n`);
      writeFileSync(join(dir, 'recipes.yaml'), JSON.stringify({ 'heal-tick': { command: `echo '{"outcome":"ok"}'`, timeout_ms: 20_000 }, // 출처: #52042 a loaded host's 20 s
        'heal-servers': { command: real['heal-servers']!.command.replace('$ELANOUS_GRAPH_DIR/../..', join(import.meta.dir, '../../../..')), timeout_ms: 60_000 }, // 출처: #52042 three times that
        'home-ledger': { command: `echo '{"outcome":"ok"}'`, timeout_ms: 20_000 }, // 출처: #52042 a loaded host's 20 s
        ...Object.fromEntries(steps.map(name => [name, { command: `sh '${step}' ${name}`, timeout_ms: name === late ? 3_000 : 20_000 }])) })); // 출처: #52042 the late step is cut early, the others get a loaded host's 20 s
      const run = await runGraph(join(dir, 'heal-agent.yaml'), { deps: { root: join(dir, 'state') }, quiet: true });
      const told = run.nodes.map(n => JSON.parse(String(n.output ?? '{}')) as { why?: string; steps?: Record<string, { outcome: string }> }).find(o => o.steps) ?? {};
      runs.push([late, run.status, run.nodes.map(n => n.nodeId), steps.map(s => told.steps?.[s]?.outcome), told.why ?? null]);
      // the late one ignores the polite signal, and so does what it started: both are gone, and neither held the run
      if (late !== 'none') { let gone = false; try { process.kill(Number(readFileSync(join(dir, 'child.pid'), 'utf8')), 0); } catch (e) { gone = (e as NodeJS.ErrnoException).code === 'ESRCH'; }
        ctx.recorder.event('heal.late-step-ended', { late, gone }); if (!gone) return simWorldFailure(`What ${late} started still runs`); }
    }
    ctx.recorder.event('heal.steps', { runs });
    const want = [['none', 'done', ['restore', 'servers', 'done'], ['ok', 'ok', 'ok', 'ok', 'ok'], null],
      ['host-room', 'failed', ['restore', 'servers', 'failed'], ['fail', 'ok', 'ok', 'ok', 'ok'], 'host-room: cut at 3000 ms'],
      ['host-room-list', 'done', ['restore', 'servers', 'done'], ['ok', 'ok', 'fail', 'ok', 'ok'], null]];
    if (JSON.stringify(runs) !== JSON.stringify(want)) return simWorldFailure('One late step decided the others: ' + JSON.stringify(runs));
    // A server the fleet list still uses, or knows under another id, is not removed (12-23: one working GCP server, named in every run).
    const fleet = [{ host: 'a', provider: 'gcp', market: 'spot', instanceId: 'elanous-spot-a', state: 'ready' }, { host: 'b', provider: 'gcp', market: 'spot', instanceId: 'elanous-spot-b', state: 'gone' }];
    const retires = [['a', 'elanous-spot-a'], ['b', 'elanous-spot-b'], ['b', '77'], ['c', 'elanous-spot-c']].map(([h, id]) => notToRetire(fleet, ['ready'], h!, 'gcp', id!));
    ctx.recorder.event('retire.known', { retires });
    if (JSON.stringify(retires.map(r => r === null || r.startsWith('unknown: '))) !== '[true,true,true,true]' || retires.filter(r => r === null).length !== 1 || retires[1] !== null) return simWorldFailure('Retired without knowing the server: ' + JSON.stringify(retires));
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
