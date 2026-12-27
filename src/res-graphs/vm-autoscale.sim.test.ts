// SIM pack — GUARDIAN-VM-AUTOSCALE-ONOFF. Walks the REAL graph (graphs/triggers/guardian-vm-autoscale.yaml) node by node with the
// product node bodies over a fake cloud (actuator) on a 10-minute virtual clock. Live by default — no shadow stage (대표 12-04 01:30):
// the edges are hardened here instead. Literal expectations (OPS-RULES 11) · no ssh · no cloud CLI · no LLM.
import { readGraphFile } from '../graph-v2/graph-document.js';
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { loadVmAutoscalePolicy, runAutoscaleNode } from './vm-autoscale';
import type { AutoscaleDeps, AutoscaleFacts, HostLoad, JevAsk } from './vm-autoscale';

const graph = readGraphFile('graphs/triggers/guardian-vm-autoscale.yaml') as { entry_node: string; terminal_nodes: string[]; nodes: { node_id: string; recipe?: string; max_visits: number }[]; edges: { from: string; on: string; map: Record<string, string> }[] };
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const write = (path: string, value: unknown) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value)); };
// 출처: #42352 — graphs/policies/jev-sites.yaml guardian.vm-autoscale threshold (a literal here, independent of the product file)
const JEV_THRESHOLD = 0.7;
/** Jev that agrees with the rule proposal (0.9) — scenarios about guards, not about Jev */
const jevFollowsRule: JevAsk = async (state) => {
  const rule = (state as { rule: { choice: string } }).rule.choice;
  return { ok: true, probabilities: { [rule]: 0.9, keep: 0.1 }, threshold: JEV_THRESHOLD, model: 'sim' };
};

interface Vm { ncpu: number; load1: number; source?: string | null; startFails?: boolean; keepOn?: boolean; stopGuardDeny?: boolean; hq?: boolean;
  market?: 'spot' | 'fixed'; evidence?: 'missing' | 'expired'; noMajorReason?: boolean }
interface Opts {
  running?: Record<string, Vm>;
  stopped?: Record<string, Vm>;
  pressure?: boolean[];          // per tick (last value repeats) — the land stage waits for host room
  keepLease?: string;
  factsOff?: boolean;
  monthSpendUsd?: number;
  ask?: JevAsk;
}

function world(o: Opts) {
  const dir = mkdtempSync(join(tmpdir(), 'autoscale-sim-')); dirs.push(dir);
  const root = join(dir, 'root'), stateRoot = join(dir, 'state'), seatState = join(dir, 'seat');
  let now = new Date('2026-12-15T00:00:00Z'); let tickN = 0;
  const vms: Record<string, Vm & { state: string }> = {};
  for (const [h, v] of Object.entries(o.running ?? {})) vms[h] = { ...v, state: 'running' };
  for (const [h, v] of Object.entries(o.stopped ?? {})) vms[h] = { ...v, state: 'stopped' };
  const meter: string[] = Object.entries(o.running ?? {}).filter(([, v]) => v.source !== null).map(([h, v]) =>
    JSON.stringify({ ts: '2026-12-14T20:00:00+09:00', host: h, action: 'start', result: 'confirmed', source: v.source ?? 'res-graph' }));
  const calls: string[] = []; const incidents: unknown[] = [];
  write(join(seatState, 'OP/cloud-rates.tsv'), 'vm\tr7i.4xlarge\taws\tlinux\t1.28\n');
  if (o.monthSpendUsd) write(join(root, 'vm-roster/samples.jsonl'), JSON.stringify({ ts: now.toISOString(), hourlyUsd: o.monthSpendUsd * 6 }) + '\n');
  const deps: AutoscaleDeps = {
    root, stateRoot, seatState, now, policy: loadVmAutoscalePolicy(),
    rosterSampleMin: () => 10,
    meterLedger: () => meter.join('\n'),
    hostFacts: () => {
      if (o.factsOff) throw new Error('world registry unreachable (gcp4 resize)');
      return Object.entries(vms).map(([host, v]): HostLoad => {
        const justification = v.evidence === 'missing' ? undefined : {
          workKind: 'land', spotUnfitReason: 'non-resumable writer', reviewDate: v.evidence === 'expired' ? '2026-12-14' : '2026-12-16',
          ...(!v.noMajorReason ? { majorReason: 'local repair' } : {}),
        };
        return { host, ncpu: v.ncpu, load1: v.state === 'running' ? v.load1 : null,
          loadAt: v.state === 'running' ? now.toISOString() : null, hq: v.hq === true, healthy: true, gate: true,
          preemptible: v.market === 'spot', ...(justification ? { justification } : {}), startable: !v.hq && v.market !== 'spot' };
      });
    },
    leases: () => o.keepLease ? [{ host: o.keepLease, id: 'L-keep', state: 'active', reason: 'keep: rehearsal tonight', endsAt: '2027-01-01T00:00:00Z', requester: 'OP', local: false } as ReturnType<AutoscaleDeps['leases']>[number]] : [],
    jev: o.ask ?? jevFollowsRule,
    incident: { raise: input => { incidents.push(input); return 'raised'; } },
    actuate: (step, target) => {
      calls.push(`${step}:${target}`);
      if (step === 'map') return { status: 0, stdout: Object.keys(vms).map(h => `${h}\taws\telanous-${h}\tap-northeast-2\tr7i.4xlarge\tlinux\t-`).join('\n') + '\n', stderr: '' };
      const v = vms[target];
      if (step === 'stop-guard') return v?.stopGuardDeny ? { status: 3, stdout: `VM_STOP_GUARD result=deny host=${target} lanes=tsc`, stderr: '' } : { status: 0, stdout: `VM_STOP_GUARD result=allow host=${target}`, stderr: '' };
      if (step === 'state') return { status: 0, stdout: `${target}  aws  elanous-${target}  i-0abc  r7i.4xlarge  ${v?.state ?? 'unknown'}  $1.28/h\n`, stderr: '' };
      if (step === 'start') {
        if (v?.startFails) return { status: 1, stdout: '', stderr: '[cloud-vm] ⛔ start failed: InsufficientInstanceCapacity' };
        v!.state = 'running'; meter.push(JSON.stringify({ ts: now.toISOString(), host: target, action: 'start', result: 'confirmed', source: 'res-graph' }));
        return { status: 0, stdout: `[cloud-vm] ${target} start confirmed state=running`, stderr: '' };
      }
      if (step === 'stop') {
        if (v?.keepOn) return { status: 3, stdout: '', stderr: `⛔ ${target} keep-on=true — 정지 거부` };
        v!.state = 'stopped'; return { status: 0, stdout: `[cloud-vm] ${target} stop confirmed state=stopped`, stderr: '' };
      }
      return { status: 2, stdout: '', stderr: `unknown step ${step}` };
    },
  };
  const read = (name: string) => JSON.parse(readFileSync(join(root, 'vm-autoscale', name), 'utf8'));
  async function tick() {
    deps.now = now;
    const pressure = o.pressure ? o.pressure[Math.min(tickN, o.pressure.length - 1)] : false; tickN += 1;
    write(join(root, 'vm-roster/snapshot.json'), { ts: now.toISOString(), vms: Object.entries(vms).filter(([, v]) => v.state === 'running')
      .map(([host]) => ({ host, name: `elanous-${host}`, provider: 'aws', status: 'running', type: 'r7i.4xlarge', inMap: true, protect: false, hourlyUsd: 1.28, signal: '' }) as AutoscaleFacts['vms'][number]) });
    write(join(stateRoot, 'loop-agents/guardian/stage-slots.json'), { at: now.toISOString(), stages: { land: { localRoom: 0, queueDepth: pressure || Object.values(vms).some(v => v.load1 >= v.ncpu * deps.policy.pressure.hostLoadPerCpuMin) ? 1 : 0, kpi: { waitPerSlot: pressure ? 5 : 0 }, blocked: pressure ? 'host-room' : null } } });
    const path: string[] = []; const outcomes: Record<string, string> = {}; const visits: Record<string, number> = {}; let node = graph.entry_node;
    while (!graph.terminal_nodes.includes(node)) {
      const spec = graph.nodes.find(n => n.node_id === node)!;
      visits[node] = (visits[node] ?? 0) + 1; expect(visits[node]).toBeLessThanOrEqual(spec.max_visits);
      path.push(node);
      const result = await runAutoscaleNode(spec.recipe!.slice('cmd:res-autoscale-'.length), deps, path);
      outcomes[node] = result.outcome;
      const next = graph.edges.find(e => e.from === node)?.map[result.outcome]; expect(next).toBeDefined(); node = next!;
    }
    path.push(node); return { path, outcomes };
  }
  const advance = (min = 10) => { now = new Date(now.getTime() + min * 60_000); };
  /** n windows 10 minutes apart → the last run */
  const windows = async (n: number) => { let r = await tick(); for (let i = 1; i < n; i++) { advance(); r = await tick(); } return r; };
  const events = () => readFileSync(join(root, 'vm-autoscale/events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const acts = () => calls.filter(c => /^(start|stop):/.test(c));
  return { root, deps, vms, calls, acts, incidents, read, tick, advance, windows, events };
}

const idle = (extra: Partial<Vm> = {}): Vm => ({ ncpu: 16, load1: 0.4, ...extra });
const busy: Vm = { ncpu: 16, load1: 9 };

test('A1 idle N min → stop (system-owned · guard allows) — live, no shadow stage', async () => {
  const w = world({ running: { gcp3: idle() } });
  const r = await w.windows(4); // 0 · 10 · 20 · 30 min idle
  expect(r.path).toEqual(['facts', 'guard', 'decide', 'act', 'verify', 'report', 'done']);
  expect(w.acts()).toEqual(['stop:gcp3']);
  expect(w.calls.filter(c => /^(stop-guard|stop|state):gcp3$/.test(c))).toEqual(['stop-guard:gcp3', 'stop:gcp3', 'state:gcp3']);
  expect(w.vms.gcp3!.state).toBe('stopped');
});

test('A2 load spike (land waits for host room, sustained 10 min) → start the stopped VM · verified running', async () => {
  const w = world({ running: { gcp3: busy }, stopped: { aws2: idle() }, pressure: [true] });
  const first = await w.tick();
  expect([first.outcomes.guard, w.read('candidates.json').candidates.find((c: { host: string }) => c.host === 'aws2').deny]).toEqual(['none', 'pressure not sustained']);
  w.advance(); const r = await w.tick();
  expect(r.path).toEqual(['facts', 'guard', 'decide', 'act', 'verify', 'report', 'done']);
  expect(w.acts()).toEqual(['start:aws2']);
  expect([r.outcomes.verify, w.vms.aws2!.state]).toEqual(['ok', 'running']);
});

test('A3 gate hosts hot (mean load/cpu ≥ 85%) is pressure too', async () => {
  const w = world({ running: { gcp3: { ncpu: 16, load1: 15 } }, stopped: { aws2: idle() } });
  await w.windows(2);
  expect(w.acts()).toEqual(['start:aws2']);
});

test('A4 keep-on tag: cloud-vm.sh refuses (exit 3) → reason recorded · held, never re-asked every window', async () => {
  const w = world({ running: { gcp3: idle({ keepOn: true }) } });
  const r = await w.windows(4);
  expect(r.outcomes.act).toBe('fail');
  const act = w.events().find(e => e.kind === 'act');
  expect([act.ok, act.exit, act.tail]).toEqual([false, 3, '⛔ gcp3 keep-on=true — 정지 거부']);
  await w.windows(6);
  expect(w.acts()).toEqual(['stop:gcp3']); // one ask, then held for refused_hold_min
  expect(w.read('candidates.json').candidates[0].deny).toStartWith('cloud-vm refused: ⛔ gcp3 keep-on=true');
});

test('A5 keep lease («keep:») is respected', async () => {
  const w = world({ running: { gcp3: idle() }, keepLease: 'gcp3' });
  const r = await w.windows(5);
  expect([r.outcomes.guard, w.acts()]).toEqual(['none', []]);
  expect(w.read('candidates.json').candidates[0].deny).toBe('keep lease ~2027-01-01T00:00:00Z');
});

test('A6 budget cap: month spend at the current policy cap → start denied with the numbers', async () => {
  const { monthlyKrw, krwPerUsd } = loadVmAutoscalePolicy().budget;
  const cap = monthlyKrw / krwPerUsd;
  const w = world({ running: { gcp3: busy }, stopped: { aws2: idle() }, pressure: [true], monthSpendUsd: cap });
  await w.windows(2);
  expect(w.acts()).toEqual([]);
  expect(w.read('candidates.json').candidates.find((c: { host: string }) => c.host === 'aws2').deny).toEndWith(` > $${cap.toFixed(0)} (월 ${monthlyKrw}원)`);
});

test('A7 VM start failure (capacity) → the next startable VM in the SAME run · the failed one is skipped next window', async () => {
  const w = world({ running: { gcp3: busy }, stopped: { aws2: idle({ startFails: true }), aws3: idle() }, pressure: [true] });
  await w.tick(); w.advance(); const r = await w.tick();
  expect(r.path).toEqual(['facts', 'guard', 'decide', 'act', 'guard', 'decide', 'act', 'verify', 'report', 'done']);
  expect(w.acts()).toEqual(['start:aws2', 'start:aws3']);
  expect([w.vms.aws2!.state, w.vms.aws3!.state]).toEqual(['stopped', 'running']);
  expect(w.read('clock.json').failedStart.aws2.why).toBe('[cloud-vm] ⛔ start failed: InsufficientInstanceCapacity');
});

test('A8 flapping: pressure on/off/on resets the sustain clock (no start) · a started VM is not stopped inside the cooldown', async () => {
  const flicker = world({ running: { gcp3: busy }, stopped: { aws2: idle() }, pressure: [true, false, true, false] });
  await flicker.windows(4);
  expect(flicker.acts()).toEqual([]);

  const w = world({ running: { gcp3: busy }, stopped: { aws2: idle() }, pressure: [true, true, false] });
  await w.windows(2);
  expect(w.acts()).toEqual(['start:aws2']);
  await w.windows(4); // +10 … +40 min: pressure gone, aws2 idle — inside cooldown_min 45 and idle_min 30
  expect(w.acts()).toEqual(['start:aws2']);
  await w.windows(3); // past both → one stop
  expect(w.acts()).toEqual(['start:aws2', 'stop:aws2']);
});

test('A9 world facts off (gcp4 resize · registry unreachable) → no idle clock, no start pool, no VM action', async () => {
  const w = world({ running: { gcp4: idle() }, stopped: { aws2: idle() }, pressure: [true], factsOff: true });
  const r = await w.windows(6);
  expect([r.outcomes.guard, w.acts()]).toEqual(['none', []]);
  expect(w.read('facts.json').hosts).toEqual([]);
});

test('A10 stop refused by vm-stop-guard (a land/tsc lane host) → reason recorded, no stop', async () => {
  const w = world({ running: { gcp4: idle({ stopGuardDeny: true }) } });
  await w.windows(4);
  expect(w.acts()).toEqual([]);
  expect(w.events().find(e => e.kind === 'guard-deny').deny).toBe('vm-stop-guard: VM_STOP_GUARD result=deny host=gcp4 lanes=tsc');
});

test('A11 a human-started VM (cloud-meter source cloud-vm) or one with no start record is never touched without ownership', async () => {
  const w = world({ running: { aws1: idle({ source: 'cloud-vm' }), gcp2: idle({ source: null }) } });
  await w.windows(6);
  expect(w.acts()).toEqual([]);
  const denies = w.read('candidates.json').candidates.map((c: { host: string; deny: string }) => [c.host, c.deny]);
  expect(denies).toEqual([
    ['aws1', 'not ours: started by cloud-vm — a human VM needs a lease/handover'],
    ['gcp2', 'not ours: started by unknown — a human VM needs a lease/handover'],
  ]);
});

test('A12 no stop while work waits (hysteresis): an idle owned VM is kept under pressure', async () => {
  const w = world({ running: { gcp3: idle() }, pressure: [true] });
  await w.windows(5);
  expect(w.acts()).toEqual([]);
  expect(w.read('candidates.json').candidates[0].deny).toStartWith('work is waiting (land wait/slot 5 · host-room');
});

test('A13 the HQ host (ledger fact hq) is never a candidate to stop', async () => {
  const w = world({ running: { gcp1: idle({ hq: true }) } });
  await w.windows(5);
  expect(w.acts()).toEqual([]);
  expect(w.read('candidates.json').candidates[0]).toMatchObject({ host: 'gcp1', allowed: false, deny: 'hq' });
});

test('A14 Jev away (breaker open) → the rule proposal acts (decidedBy rule-fallback)', async () => {
  const w = world({ running: { gcp3: idle() }, ask: async () => ({ ok: false, reason: 'breaker-open', threshold: JEV_THRESHOLD }) });
  await w.windows(4);
  expect(w.read('decision.json')).toMatchObject({ decidedBy: 'rule-fallback', choice: 'stop', host: 'gcp3' });
  expect(w.acts()).toEqual(['stop:gcp3']);
});

test('A15 Jev unsure (top 0.55 < 0.7) → keep, recorded · no VM action', async () => {
  const w = world({ running: { gcp3: idle() }, ask: async () => ({ ok: true, probabilities: { stop: 0.55, keep: 0.45 }, threshold: JEV_THRESHOLD, model: 'sim' }) });
  const r = await w.windows(4);
  expect([r.outcomes.decide, w.acts()]).toEqual(['keep', []]);
  expect(w.read('decision.json')).toMatchObject({ decidedBy: 'jev-low-confidence', choice: 'keep' });
});

test('A16 pressure keeps an existing VM when its start evidence is expired or absent', async () => {
  for (const evidence of ['expired', 'missing'] as const) {
    const w = world({ running: { gcp3: idle({ evidence }) }, pressure: [true] });
    await w.windows(5);
    expect(w.acts()).toEqual([]);
    expect(w.read('candidates.json').candidates[0].deny).toStartWith('work is waiting');
  }
});

test('A17 a running spot VM does not count as fixed capacity; an existing fixed VM does', async () => {
  const spotOnly = world({ running: { gcp3: { ...busy, market: 'spot' } },
    stopped: { aws2: idle({ noMajorReason: true }) }, pressure: [true] });
  await spotOnly.windows(2);
  expect(spotOnly.acts()).toEqual(['start:aws2']);

  const fixedPresent = world({ running: { gcp3: busy }, stopped: { aws2: idle({ noMajorReason: true }) }, pressure: [true] });
  await fixedPresent.windows(2);
  expect(fixedPresent.acts()).toEqual([]);
  expect(fixedPresent.read('candidates.json').candidates.find((c: { host: string }) => c.host === 'aws2').deny)
    .toBe('Fixed VM needs local deficit, current spot-unfit evidence and a major reason for additional capacity');
});

test('A18 cross-month running fleet VM: this-month roster samples count toward budget and nodeAct refuses start', async () => {
  const { monthlyKrw, krwPerUsd } = loadVmAutoscalePolicy().budget;
  const cap = monthlyKrw / krwPerUsd;
  const w = world({ running: { gcp3: busy }, stopped: { aws2: idle() }, pressure: [true] });
  write(join(w.root, 'spot-workers/fleet.json'), {
    workers: [{ host: 'spot-cross', offerId: 'o1', provider: 'aws', market: 'spot', region: 'ap-northeast-2', zone: '2a',
      type: 'c7g.2xlarge', instanceId: 'i-cross', publicIp: null, tailnetIp: null, hourlyUsd: 0.5, state: 'joined',
      launchedAt: '2026-11-28T00:00:00Z', stateAt: '2026-11-28T00:05:00Z' }],
    preemptions: [], lastLaunchAt: '2026-11-28T00:00:00Z',
  });
  write(join(w.root, 'vm-roster/samples.jsonl'),
    `${JSON.stringify({ ts: '2026-12-14T15:00:00Z', guardianHost: 'spot-cross', hourlyUsd: cap * 6 })}\n`);
  await w.windows(2);
  expect(w.acts()).toEqual([]);
  expect(w.read('candidates.json').candidates.find((c: { host: string }) => c.host === 'aws2').deny)
    .toEndWith(` > $${cap.toFixed(0)} (월 ${monthlyKrw}원)`);
  write(join(w.root, 'vm-autoscale/decision.json'), {
    ts: w.deps.now.toISOString(), choice: 'start', host: 'aws2', confidence: 0.9,
    decidedBy: 'rule-fallback', why: 'pre-existing start decision',
  });
  const actRes = await runAutoscaleNode('act', w.deps, ['act']);
  expect(actRes).toMatchObject({ outcome: 'fail', why: 'Fixed start no longer eligible' });
  expect(w.acts()).toEqual([]);
  expect(w.vms.aws2!.state).toBe('stopped');
});
