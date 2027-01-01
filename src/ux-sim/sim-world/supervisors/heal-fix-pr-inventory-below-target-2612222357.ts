// Replay the WATCH inventory finding and a real fleet placement with one failed host.
import { mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { LandWorld, ORG_SPLIT } from '../../land-graph-world.js';
import { readHolds, setHold, tickLand } from '../../../land-graph/land-graph.js';
import { join } from 'node:path';
import { catchTick } from '../../../kit/director-catch/live.js';
import { watchHeal } from '../../../kit/director-catch/heal.js';
import { writeJsonAtomic, readJson } from '../../../kit/homeostasis/ledger.js';
import { heldHosts, loadFleetConductorPolicy, nodePlace, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { readTriggerDecl } from '../../../loops/trigger-declaration.js';
import { openTriggerRegistry, registerTrigger, requestFire } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const inventoryScenario: SimWorldScenario = {
  id: 'HEAL-FIX-PR-INVENTORY-BELOW-TARGET-2612222357', title: 'Inventory warning does not stop placement',
  async run(ctx) {
    const root = ctx.universeRoot, now = Date.parse('2026-12-22T23:57:00Z'), head = 'a'.repeat(40);
    const date = new Date(now), dir = join(root, 'loop-agents/fleet-conductor');
    mkdirSync(dir, { recursive: true });
    for (const path of ['elan/organs/op/landing-audit.jsonl', 'elan/organs/op/ceo-ticks.jsonl', 'elan/organs/pipeline-council/ticks.jsonl', 'elan/organs/capacity-council/ticks.jsonl', 'stage-meter/last-tick.json', 'loop-agents/steward-mail/last-tick.json', 'loop-agents/heal/last-tick.json']) {
      writeJsonAtomic(join(root, path), { at: date.toISOString() }); utimesSync(join(root, path), date, date);
    }
    writeJsonAtomic(join(root, 'land-rail/main-status.json'), { checkedAt: date.toISOString(), head, status: 'green' });
    const db = openTriggerRegistry(root);
    try {
      for (const graph of ['pr-triage', 'land-graph']) registerTrigger(db, readTriggerDecl(`graphs/triggers/${graph}.yaml`, process.cwd()), { now: new Date(now - 60000) });
    } finally { db.close(); }
    const prs = Array.from({ length: 1519 }, (_, i) => ({ number: i + 1, headRefOid: head, updatedAt: new Date(now - (i < 1407 ? 3 : 1) * 3600000).toISOString() }));
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    writeFileSync(join(root, 'land-graph/pr-triage.jsonl'), prs.slice(0, 126).map(pr => JSON.stringify({ at: date.toISOString(), pr: pr.number, head, state: 'readied' })).join('\n') + '\n');
    const watch = catchTick(root, now, { decisions: [], hosts: () => ['minih', 'aws2'], snapshot: { at: now, count: 1519, prs },
      git: args => ({ status: 0, stderr: '', stdout: args[0] === 'rev-parse' ? head : '25' }),
      door: () => ({ rc: 0, out: '' }),
      surgery: { wake: (graph, reason, at) => { const registry = openTriggerRegistry(root); try { return requestFire(registry, graph, at, reason) ? true : 'not requested'; } finally { registry.close(); } },
        value: () => 'not asked', repair: cell => cell.id } });
    const registry = openTriggerRegistry(root);
    let fires: number;
    try { fires = (registry.query('SELECT COUNT(*) AS n FROM graph_trigger_fires WHERE graph_id = ?').get('pr-triage') as { n: number }).n; } finally { registry.close(); }
    const goal: GoalRow = { id: 'A', version: '0.4.6', kind: 'implement', world: 'ops', priority: 'P0', title: 'A', done: '', route: 'goal', why: '', status: 'verified', attempts: 0, at: '2026-12-22T00:00:00Z', triedHosts: [], goal: 'goal A' };
    writeJsonAtomic(join(dir, 'ledger.json'), { goals: { A: goal }, batches: {}, pregates: {} });
    const launched: string[] = [];
    const ports = { hosts: () => ['minih', 'aws2'], batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 60000, cpus: 8, load1: 7 }),
      accountPin: () => ({ account: null, why: 'test' }), launch: (host: string) => { launched.push(host); return host === 'minih' ? { ok: false, detail: 'mkdir: No space left on device' } : { ok: true, detail: 'ok' }; } } as unknown as ConductorPorts;
    const deps: ConductorDeps = { now: date, dir, runId: 'sim', policy: loadFleetConductorPolicy(), ports };
    const place = nodePlace(deps), ledger = readLedger(deps);
    const holdReason = ledger.hostHolds?.minih?.why;
    const held = [...heldHosts(deps, ledger)];
    const beforeExpiry = [...heldHosts({ now: new Date(now + 20 * 60000 - 1) }, ledger)];
    const later = [...heldHosts({ now: new Date(now + 20 * 60000) }, ledger)];
    const heal = readJson<{ episodes: Record<string, { line: string; status: string }> }>(join(root, 'loop-agents/fed-auditor/catch/heal.json'));
    const result = { warning: watch.result.active.includes('PR inventory below target:open-prs'), fires, outcome: place.outcome, launched, held, later,
      episode: Object.values(heal?.episodes ?? {}).some(e => e.line === 'PR inventory below target' && e.status === 'open') };
    ctx.recorder.event('inventory-replay', result);
    const failures: string[] = [];
    const metrics = watch.result.numbers;
    if (metrics.open_prs !== 1519 || metrics.open_prs_decrease_per_h !== null || metrics.idle_2h_prs !== 1407 || metrics.new_untriaged_prs !== 1393)
      failures.push(`U1 inventory metrics: expected 1519/null/1407/1393, observed ${JSON.stringify(metrics)}`);
    if (beforeExpiry.join(',') !== 'minih' || !holdReason?.includes('launch:'))
      failures.push(`C1 host hold before expiry and diagnostic: expected minih with launch reason, observed ${JSON.stringify({ beforeExpiry, holdReason })}`);
    // Drive a persistent finding through the real WATCH ladder repeatedly, with only its outside ports faked.
    const replayRoot = join(root, 'watch-repeat');
    const wakeGraphs: string[] = [];
    const history = ['landing-repair','landing-repair','landing-repair','landing-repair','land-graph','landing-repair','landing-repair','landing-repair','land-graph','landing-repair','landing-repair','land-graph','landing-repair','landing-repair','landing-repair','landing-repair','landing-repair','landing-repair','land-graph','landing-repair','landing-repair','landing-repair','land-graph','landing-repair','landing-repair','land-graph','landing-repair','landing-repair','landing-repair','land-graph','land-graph','landing-repair'];
    writeJsonAtomic(join(replayRoot, 'loop-agents/fed-auditor/catch/heal.json'), { episodes: {}, events: [], cuts: history.map((graph, i) => ({
      at: now - (history.length - i) * 60000, cause: 'PR inventory below target', step: `wake:${graph}`, cell: 'existing-repair', ok: true, said: `woke ${graph}`,
    })) });
    const finding = { line: 'PR inventory below target', ref: 'open-prs', evidence: '{"open_prs":1519,"open_prs_decrease_per_h":null,"idle_2h_prs":1407,"new_untriaged_prs":1393,"placed_per_30m":54,"outcome_fail_ratio_1h":0.05,"done_1h":57,"failed_1h":3,"canary_pass_ratio":1,"stale_owned_cells":739,"loop_windows_folded_30m":41,"canary_decided_open":1}' };
    const tick = (at: number) => watchHeal(replayRoot, at, new Map([['PR inventory below target:open-prs', finding]]),
      () => false, () => ({ rc: 0, out: '' }), 1000,
      { wake: graph => { wakeGraphs.push(graph); return true; }, value: () => 'not used', repair: cell => cell.id });
    tick(now); tick(now);
    if (wakeGraphs.join(',') !== 'pr-triage') failures.push(`C1 duplicate tick: expected one pr-triage wake, observed ${JSON.stringify(wakeGraphs)}`);
    for (let i = 1; i < 32; i++) tick(now + i * 5 * 60000);
    const replay = readJson<{ cuts: { said: string }[] }>(join(replayRoot, 'loop-agents/fed-auditor/catch/heal.json'));
    if (replay?.cuts.slice(0, 32).map(c => c.said).join(',') !== history.map(graph => `woke ${graph}`).join(','))
      failures.push('U1 historical WATCH events were not preserved');
    if (wakeGraphs.length === 0 || wakeGraphs.some(graph => graph !== 'pr-triage'))
      failures.push(`C1 repeated inventory WATCH wakes: expected only pr-triage, observed ${JSON.stringify(wakeGraphs)}`);
    // Run the real landing tick while the inventory finding remains active. Only the
    // failed PR has a bounded hold; GitHub, receipts and the clock are LandWorld devices.
    const world = new LandWorld(ctx.seed);
    const originalRoot = world.stateRoot;
    world.stateRoot = root;
    mkdirSync(world.stateRoot, { recursive: true });
    world.orgPath = join(world.stateRoot, 'federation.yaml');
    world.setOrg(ORG_SPLIT);
    try {
      world.clock = now;
      const failedPr = world.add({ number: 2001, focused: { pass: 9, fail: 1 } });
      world.add({ number: 2002 });
      setHold(world.stateRoot, 2001, 'temporary maintenance', 'JUD', date,
        [{ kind: 'until', at: new Date(now + 10 * 60000).toISOString() }]);
      const first = await tickLand(world.deps());
      const heldPr = readHolds(world.stateRoot)['2001'];
      if (!heldPr || heldPr.reason !== 'temporary maintenance' || world.merges.has(2001) || world.merges.get(2002) !== 1)
        failures.push(`C1 release line before expiry: expected #2001 held with reason and #2002 merged once, observed ${JSON.stringify({ heldPr, merges: [...world.merges], checks: first.holdChecks })}`);
      world.clock = now + 10 * 60000 - 1;
      await tickLand(world.deps());
      if (!readHolds(world.stateRoot)['2001'] || world.merges.has(2001))
        failures.push('C1 release line: failed PR released before expiry');
      world.clock = now + 10 * 60000;
      const expired = await tickLand(world.deps());
      if (readHolds(world.stateRoot)['2001'] || world.merges.has(2001) || !expired.holdChecks?.some(c => c.pr === 2001 && c.status === 'released'))
        failures.push(`C1 expiry: expected hold released but failed check still blocks #2001, observed ${JSON.stringify({ merges: [...world.merges], checks: expired.holdChecks })}`);
      failedPr.focused = { pass: 10, fail: 0 }; // external check recovers, not a manual unhold
      await tickLand(world.deps());
      await tickLand(world.deps());
      if (world.merges.get(2001) !== 1 || world.merges.get(2002) !== 1 || world.violations.length)
        failures.push(`C1 release line after recovery: expected both merged once, observed ${JSON.stringify({ merges: [...world.merges], violations: world.violations })}`);
      ctx.recorder.event('release-line-replay', { before: first.holdChecks, after: expired.holdChecks, merges: [...world.merges] });
    } finally {
      rmSync(originalRoot, { recursive: true, force: true });
    }
    const lineExpected = { outcome: 'placed', launched: ['minih', 'aws2'] };
    const lineObserved = { outcome: place.outcome, launched };
    const freeExpected = { held: ['minih'], later: [] };
    const freeObserved = { held, later };
    if (place.outcome !== 'placed' || launched.join(',') !== 'minih,aws2')
      failures.push(`C1 the rest of the line goes on: expected ${JSON.stringify(lineExpected)}, observed ${JSON.stringify(lineObserved)}`);
    if (held.join(',') !== 'minih' || later.length !== 0)
      failures.push(`C1 nobody has to free it: expected ${JSON.stringify(freeExpected)}, observed ${JSON.stringify(freeObserved)}`);
    if (place.outcome !== 'placed' || launched.join(',') !== 'minih,aws2' || held.join(',') !== 'minih' || later.length !== 0)
      failures.push(`U1 the readings of «PR inventory below target»: expected ${JSON.stringify({ ...lineExpected, ...freeExpected })}, observed ${JSON.stringify({ ...lineObserved, ...freeObserved })}`);
    if (!result.warning || !result.episode || fires !== 1 || place.outcome !== 'placed' || launched.join(',') !== 'minih,aws2' || held.join(',') !== 'minih' || later.length !== 0)
      failures.push(`U1 the readings of «PR inventory below target»: expected ${JSON.stringify({ warning: true, episode: true, fires: 1, ...lineExpected, ...freeExpected })}, observed ${JSON.stringify(result)}`);
    if (failures.length) return simWorldFailure(failures.join('\n'));
    return { ok: true };
  },
};
export const simWorldScenarios: readonly SimWorldScenario[] = [inventoryScenario, {
  ...inventoryScenario, id: 'HEAL-FIX-PR-INVENTORY-BELOW-TARGET-2612272233',
}];
