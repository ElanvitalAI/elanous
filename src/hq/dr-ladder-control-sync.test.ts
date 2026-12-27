import { expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classifyHq, liveObserver, loadDrLadderPolicy, runDrLadderTick, type DrDecisionFile } from './dr-ladder.js';
import { runSimWorldPackInProcess } from '../ux-sim/sim-world/kernel.js';
import { simWorldScenarios as repairScenarios } from '../ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-46911-PROOF.js';
import { simWorldScenarios as ladderScenarios } from '../ux-sim/sim-world/ops/dr-ladder-control-sync.js';
import type { SimWorldScenarioContext } from '../ux-sim/sim-world/types.js';

test('merged proof runs both handback admission and the real land tick', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'dr-merged-proof-'));
  const events: string[] = [];
  try {
    const ctx = { universeRoot, recorder: { event: (name: string) => events.push(name) } } as unknown as SimWorldScenarioContext;
    expect(await repairScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toContain('handback');
    expect(events).toContain('cron');
    expect(events).toContain('land.repair.admission');
    expect(events).toContain('land.repair.46911');
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
test('cron simulation uses its test environment even when the parent is production', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dr-cron-env-'));
  const previous = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = 'production';
    const events: { name: string; data: unknown }[] = [];
    const ctx = { universeRoot: root, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as unknown as SimWorldScenarioContext;
    expect(await ladderScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.find(event => event.name === 'cron')?.data).toEqual({ main: 'src/hq/dr-ladder.ts\n', other: '' });
  } finally {
    if (previous === undefined) Reflect.deleteProperty(process.env, 'NODE_ENV');
    else process.env.NODE_ENV = previous;
    rmSync(root, { recursive: true, force: true });
  }
});
test('cron simulation does not inherit unrelated parent environment', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dr-cron-isolation-'));
  const previous = process.env.DR_SIM_PARENT_ONLY;
  try {
    process.env.DR_SIM_PARENT_ONLY = 'parent-only';
    const ctx = { universeRoot: root, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
    expect(await ladderScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    if (previous === undefined) Reflect.deleteProperty(process.env, 'DR_SIM_PARENT_ONLY');
    else process.env.DR_SIM_PARENT_ONLY = previous;
    rmSync(root, { recursive: true, force: true });
  }
});
test('cron simulation keeps its isolated test environment on repeated runs with no parent NODE_ENV', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dr-cron-empty-env-'));
  const previous = process.env.NODE_ENV;
  try {
    Reflect.deleteProperty(process.env, 'NODE_ENV');
    for (const suffix of ['first', 'second']) {
      const events: { name: string; data: unknown }[] = [];
      const ctx = { universeRoot: join(root, suffix), recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as unknown as SimWorldScenarioContext;
      expect(await ladderScenarios[0]!.run(ctx)).toEqual({ ok: true });
      expect(events.find(event => event.name === 'cron')?.data).toEqual({ main: 'src/hq/dr-ladder.ts\n', other: '' });
    }
  } finally {
    if (previous === undefined) Reflect.deleteProperty(process.env, 'NODE_ENV');
    else process.env.NODE_ENV = previous;
    rmSync(root, { recursive: true, force: true });
  }
});
const T0 = 1_797_379_621; // 출처: #46911 — fixed epoch fixture matching dr-ladder-control-sync.ts
test('fast handback drops stale alerts, cron requires main, and the train requires a tested head', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'dr-control-sync-'));
  try {
    const packRoot = join(import.meta.dir, '../ux-sim/worlds');
    const { rows } = await runSimWorldPackInProcess({
      world: 'supervisors', only: 'GOAL-LAND-REPAIR-46911-PROOF', seed: 1, engine: 'graph', runDir, packRoot,
      expectFile: join(packRoot, 'expect/supervisors/GOAL-LAND-REPAIR-46911-PROOF.json'), expectBaseFile: null,
    });
    expect(rows.map(r => [r.actual, r.verdict, r.diffFirstLine])).toEqual([['pass', 'pass', null]]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 60_000); // 출처: #46911 — PREGATE-RED 46911-8127e5a1c9da msb1: the in-process scene passed Bun's 5s default under load (5.0s, child SIGTERM)
test('external handback cancels a pending decision file and keeps the next tick healthy', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dr-handback-pending-'));
  try {
    const policy = loadDrLadderPolicy();
    const stateDir = join(dir, 'state');
    const decisionsDir = join(dir, 'decisions');
    const eventLedger = join(dir, 'events.jsonl');
    mkdirSync(stateDir, { recursive: true });
    mkdirSync(decisionsDir, { recursive: true });
    const decId = 'DEC-20261214-125701';
    writeFileSync(join(decisionsDir, `${decId}.json`), JSON.stringify({
      decision_id: decId, source: 'synthetic', universe: 'test', scenario: 'A_MSB1',
      probes: { 'hq-cloud': 'down', 'msb1': 'up', control: 'up' }, consecutive: 5,
      first_seen_kst: '2026-12-14 12:37:01 KST', decided_kst: '2026-12-14 12:57:01 KST',
      deadline_kst: '2026-12-14 13:37:01 KST', target: 'msb1',
      approval: { required: true, by: 'OP', card_id: '', state: 'pending' },
      dry_run: true, reason: 'pending test', fence: { demote: 'hq-cloud', lease_generation: 13 },
      incident_id: 'INC-20261214-123701', control_host: 'dream',
    }));
    writeFileSync(join(stateDir, 'state.json'), JSON.stringify({
      version: 1,
      incident: {
        id: 'INC-20261214-123701', holder: 'hq-cloud', generation: 13, firstSeenAt: T0 - policy.ladder.decideAfterMin * 60,
        consecutive: 5, goodStreak: 0, worst: 'down', alertedAt: T0 - 1500, // 출처: #46911 — alerted before pending decision
        decision: { id: decId, scenario: 'A_MSB1', target: 'msb1', decidedAt: T0 - 300, approval: 'pending', generation: 13 }, // 출처: #46911 — one tick ago
      },
      unsent: [{ kind: 'suspect', text: 'obsolete outage' }],
    }));
    const sent: string[] = [];
    const handbackTick = await runDrLadderTick({
      stateDir, decisionsDir, eventLedger, controlHost: 'dream', synthetic: true,
      now: () => T0, holdExists: () => false,
      observe: () => ({
        at: T0, self: { tailnet: true },
        hq: { host: 'hq-cloud', health: false, ping: false },
        lease: { holder: 'mshq', generation: 16, renewAgeSec: 60 }, // 출처: #46911 — fresh lease renewal
        holder: { host: 'mshq', health: true, ping: true },
        standby: { host: 'msb1', ping: true, viewAgeSec: 60, viewsHqReachable: null }, // 출처: #46911 — fresh standby view
      }),
      send: async (text) => { sent.push(text); return { sent: true, messageId: sent.length }; },
    }, policy);
    expect(handbackTick.action).toBe('handback');
    expect(handbackTick.incident).toBe('INC-20261214-123701');
    expect((JSON.parse(readFileSync(join(stateDir, 'state.json'), 'utf8')) as { incident: unknown }).incident).toBeNull();
    expect(handbackTick.decisions).toEqual([join(decisionsDir, `${decId}.json`)]);
    const cancelled = JSON.parse(readFileSync(join(decisionsDir, `${decId}.json`), 'utf8')) as DrDecisionFile;
    expect(cancelled.scenario).toBe('NONE');
    expect(cancelled.approval.state).toBe('no');
    expect(sent.some(t => t.includes('cancelled'))).toBe(true);
    expect(sent.some(t => t.includes('obsolete outage'))).toBe(false);
    const nextTick = await runDrLadderTick({
      stateDir, decisionsDir, eventLedger, controlHost: 'dream', synthetic: true,
      now: () => T0 + policy.tickSec, holdExists: () => false,
      observe: () => ({
        at: T0 + policy.tickSec, self: { tailnet: true },
        hq: { host: 'mshq', health: true, ping: true },
        lease: { holder: 'mshq', generation: 16, renewAgeSec: 60 }, // 출처: #46911 — fresh lease renewal
        holder: null,
        standby: { host: 'msb1', ping: true, viewAgeSec: 60, viewsHqReachable: true }, // 출처: #46911 — fresh standby view
      }),
      send: async (text) => { sent.push(text); return { sent: true, messageId: sent.length }; },
    }, policy);
    expect(nextTick.action).toBe('healthy');
    expect(nextTick.decisions).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000); // 출처: #46911 — graph runner in-process test bound
test('external handback preserves started promotion for fencing and R_RETURN across subsequent ticks', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dr-handback-started-'));
  try {
    const policy = loadDrLadderPolicy();
    const stateDir = join(dir, 'state');
    const decisionsDir = join(dir, 'decisions');
    const eventLedger = join(dir, 'events.jsonl');
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, 'state.json'), JSON.stringify({
      version: 1,
      incident: {
        id: 'INC-20261214-123701', holder: 'hq-a', generation: 13, firstSeenAt: T0 - 3600, // 출처: #46911 — 1h incident age
        consecutive: 7, goodStreak: 0, worst: 'down', alertedAt: T0 - 3000, // 출처: #46911 — alerted earlier
        decision: { id: 'DEC-20261214-125701', scenario: 'A_MSB1', target: 'sb-b', decidedAt: T0 - 1800, approval: 'auto', startedAt: T0 - 1200, generation: 13 }, // 출처: #46911 — started promotion
      },
    }));
    const sent: string[] = [];
    const send = async (text: string) => { sent.push(text); return { sent: true, messageId: sent.length }; };
    // Tick 1: external healthy holder mshq holds lease, old HQ hq-a responds again -> fenced, incident kept.
    const fencedTick = await runDrLadderTick({
      stateDir, decisionsDir, eventLedger, controlHost: 'dream', synthetic: true,
      now: () => T0, holdExists: () => false,
      observe: () => ({
        at: T0, self: { tailnet: true },
        hq: { host: 'hq-a', health: true, ping: true },
        lease: { holder: 'mshq', generation: 16, renewAgeSec: 60 }, // 출처: #46911 — fresh lease renewal
        holder: { host: 'mshq', health: true, ping: true },
        standby: { host: 'sb-b', ping: true, viewAgeSec: 60, viewsHqReachable: true }, // 출처: #46911 — fresh standby view
      }),
      send,
    }, policy);
    expect(fencedTick.action).toBe('fenced');
    expect(fencedTick.incident).toBe('INC-20261214-123701');
    expect(fencedTick.cards.map(c => c.kind)).toEqual(['lease-moved', 'fenced']);
    // Tick 2: old HQ stays up past returnStableMin -> R_RETURN decision file proposed.
    const returnAt = T0 + policy.ladder.returnStableMin * 60;
    const returnTick = await runDrLadderTick({
      stateDir, decisionsDir, eventLedger, controlHost: 'dream', synthetic: true,
      now: () => returnAt, holdExists: () => false,
      observe: () => ({
        at: returnAt, self: { tailnet: true },
        hq: { host: 'hq-a', health: true, ping: true },
        lease: { holder: 'mshq', generation: 16, renewAgeSec: 60 }, // 출처: #46911 — fresh lease renewal
        holder: { host: 'mshq', health: true, ping: true },
        standby: { host: 'sb-b', ping: true, viewAgeSec: 60, viewsHqReachable: true }, // 출처: #46911 — fresh standby view
      }),
      send,
    }, policy);
    expect(returnTick.action).toBe('propose-return');
    expect(returnTick.decisions).toHaveLength(1);
    const rFile = JSON.parse(readFileSync(returnTick.decisions[0]!, 'utf8')) as DrDecisionFile;
    expect(rFile.scenario).toBe('R_RETURN');
    expect(rFile.target).toBe('hq-a');
    expect(rFile.approval.state).toBe('pending');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000); // 출처: #46911 — graph runner in-process test bound
test('liveObserver rejects future renewedAt as unknown instead of clamping to 0s fresh handback', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dr-live-observer-future-'));
  try {
    const policy = loadDrLadderPolicy();
    const binDir = join(dir, 'bin');
    mkdirSync(binDir, { recursive: true });
    const fakeTs = join(binDir, 'tailscale');
    writeFileSync(fakeTs, `#!/bin/sh
if [ "$1" = "status" ]; then
  echo '{"BackendState":"Running","MagicDNSSuffix":""}'
  exit 0
fi
if [ "$1" = "ping" ]; then
  echo 'pong from host'
  exit 0
fi
exit 1
`);
    chmodSync(fakeTs, 0o755); // 출처: #46911 — executable permission for fake tailscale binary
    const leasePath = join(dir, 'lease.json');
    writeFileSync(leasePath, JSON.stringify({
      holder: 'mshq',
      generation: 16,
      renewedAt: T0 + 3600, // 출처: #46911 — future timestamp (+1h) must not clamp to 0
    }));
    const observe = liveObserver(policy, { standby: 'msb1', leasePath, tailscale: fakeTs, now: () => T0 });
    const obs = observe({
      version: 1,
      incident: { id: 'INC-20261214-123701', holder: 'hq-cloud', generation: 13, firstSeenAt: T0 - 600, consecutive: 2, goodStreak: 0, worst: 'down' }, // 출처: #46911 — active incident fixture
    });
    expect(obs.lease?.renewAgeSec).toBeNull();
    expect(classifyHq({ ...obs, lease: { holder: 'hq-cloud', generation: 13, renewAgeSec: obs.lease?.renewAgeSec ?? null }, hq: { host: 'hq-cloud', health: false, ping: false } }, policy)).toBe('unknown');
    const stateDir = join(dir, 'state');
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(stateDir, 'state.json'), JSON.stringify({
      version: 1,
      incident: { id: 'INC-20261214-123701', holder: 'hq-cloud', generation: 13, firstSeenAt: T0 - 600, consecutive: 2, goodStreak: 0, worst: 'down' }, // 출처: #46911 — active incident fixture
    }));
    const tick = await runDrLadderTick({
      stateDir, decisionsDir: join(dir, 'decisions'), eventLedger: join(dir, 'events.jsonl'),
      controlHost: 'dream', synthetic: true, now: () => T0, holdExists: () => false,
      observe: () => ({ ...obs, holder: { host: 'mshq', health: true, ping: true } }),
      send: async () => ({ sent: true }),
    }, policy);
    expect(tick.action).not.toBe('handback');
    const saved = JSON.parse(readFileSync(join(stateDir, 'state.json'), 'utf8')) as { incident: { id: string } | null };
    expect(saved.incident?.id).toBe('INC-20261214-123701');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000); // 출처: #46911 — graph runner in-process test bound
test('concurrent ladder ticks serialize and a killed holder does not wedge the next tick', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dr-tick-lock-')); const stateDir = join(root, 'state'); mkdirSync(stateDir);
  const seed = () => writeFileSync(join(stateDir, 'state.json'), JSON.stringify({ version: 1, incident: { id: 'INC-20261214-123701', holder: 'old', generation: 13, firstSeenAt: T0 - 3600, consecutive: 5, goodStreak: 0, worst: 'down', decision: { id: 'DEC-20261214-125701', scenario: 'A_MSB1', target: 'standby', decidedAt: T0 - 60, approval: 'pending', generation: 13 } } }));
  const script = `const {runDrLadderTick,loadDrLadderPolicy}=await import(${JSON.stringify(new URL('./dr-ladder.ts', import.meta.url).href)}); const fs=await import('node:fs'); const path=await import('node:path'); const root=process.env.DR_FIXTURE; const now=${T0};
    const result=await runDrLadderTick({stateDir:path.join(root,'state'),decisionsDir:path.join(root,'decisions'),eventLedger:path.join(root,'events'),controlHost:'fixture',synthetic:true,now:()=>now,holdExists:()=>false,
    observe:(state)=>{if(process.env.DR_STOP){fs.writeFileSync(path.join(root,'entered'),'yes');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,30000)} const active=!!state.incident; return {at:now,self:{tailnet:true},hq:{host:active?'old':'new',health:!active,ping:!active},lease:{holder:'new',generation:16,renewAgeSec:60},holder:active?{host:'new',health:true,ping:true}:null,standby:{host:'standby',ping:true,viewAgeSec:60,viewsHqReachable:null}}},
    send:async()=>{fs.appendFileSync(path.join(root,'sent'),'sent\\n');await new Promise(r=>setTimeout(r,300));return {sent:true}}},loadDrLadderPolicy(),{walkerOnly:true});console.log(result.action)`;
  const env = { ...process.env, HOME: root, ELANOUS_STATE_DIR: root, ELANOUS_CONFIG_DIR: root, DR_FIXTURE: root };
  const start = (stop = false) => spawn(process.execPath, ['-e', script], { env: { ...env, ...(stop ? { DR_STOP: '1' } : {}) }, stdio: 'ignore' });
  const wait = (child: ReturnType<typeof start>) => new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
  try {
    seed(); const first = start(); const second = start(); expect(await Promise.all([wait(first), wait(second)])).toEqual([0, 0]);
    expect(readFileSync(join(root, 'sent'), 'utf8').trim().split('\n')).toHaveLength(1);
    seed(); const stopped = start(true); const stoppedExit = wait(stopped);
    for (let i = 0; i < 200 && !existsSync(join(root, 'entered')); i++) await new Promise(r => setTimeout(r, 25));
    expect(existsSync(join(root, 'entered'))).toBe(true); stopped.kill('SIGKILL'); await stoppedExit;
    expect(await wait(start())).toBe(0); expect(JSON.parse(readFileSync(join(stateDir, 'state.json'), 'utf8')).incident).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000); // Two real processes share only the synthetic ledger; the stopped process owns only its temporary lock.
