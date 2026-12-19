// GUARDIAN-LOAD-ACT-BODY — the pulse wiring: the macrophage sub runs the `host-load-relief` port over THIS pulse's probes, its
// host-load-host rows reach the check, the act is stamped as the contract's action (host_load_per_cpu → host-load-relief) and the
// relief ledger gets the drain row. Fakes: the probes · the ssh process table · the ssh kill · the mail port (boundary only).
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileMemory } from '../judge-butler/memory.js';
import { readReliefRows, runHostLoadReliefLive } from '../kit/host-load-relief/live.js';
import { readClamps, readHostClamps, writeClamp, writeHostClamp } from '../kit/res-organs/index.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR, type GuardianPorts, type GuardianView } from './body.js';
import type { HostProbe } from './hosts.js';
import { runResidentPulse, type PulseDeps } from './pulse.js';

const T0 = new Date('2026-12-19T04:00:00.000Z');
const MIN = 60_000; // 출처: #48217 — 장면 시계(1분 = 60 000 ms · 하루 clamp · 두 맥박 이상) 그대로(NUMGUARD)

test('the macrophage pulse drains a sustained 10x host and reaps its certain orphan through host-load-relief', () => {
  const root = mkdtempSync(join(tmpdir(), 'guardian-load-act-'));
  try {
    const memory = fileMemory(root, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
    const posts: Array<{ key: string; to: string; body: string }> = [];
    const probes: HostProbe[] = [{ host: 'lane-a', reachable: true, load1: 320, ncpu: 32 }, { host: 'lane-b', reachable: true, load1: 2, ncpu: 16 }];
    const post = (key: string, to: string, body: string) => { if (posts.some(p => p.key === key)) return null; posts.push({ key, to, body }); return 900 + posts.length; };
    const view = (now: Date): GuardianView => ({ now, probes, procs: new Map(), registry: new Map(), ready: null, hands: null });
    const ports: GuardianPorts = { memory, kill: () => ({ killed: [], skipped: [] }), writeRoute: () => {}, post, audit: () => {} };
    const seen: string[][] = []; const killed: number[] = [];
    let alive = true;
    const deps = (now: Date): PulseDeps => ({
      stateRoot: root, now, memory, probes: () => probes,
      fuelSnapshot: () => ({ ts: now.getTime(), accounts: [{ provider: 'codex', account: 'team', usedPercent: 20, status: 'ok' }] }),
      credentials: () => [], scanSecrets: () => [], refreshFuel: () => {}, supervisors: () => [], post,
      heavy: () => ({ view: view(now), ports, close: () => {} }), beat: () => {},
      // a one-host lane: the host clamp alone would not stop it — the drain cuts the stage to its floor (owned · released with it)
      stageHosts: () => ['lane-a'], stageCap: () => 4, stageQueue: () => 3, stageFloor: () => 1,
      hostLoadRelief: (ps, card, lanes) => {
        seen.push(ps.map(p => p.host));
        return runHostLoadReliefLive({ stateRoot: root, resRoot: null, hosts: ps, nowMs: now.getTime(), localHost: 'hq', post: card, ...(lanes ? { lanes } : {}), ports: {
          observe: (h) => ['me', ...(h === 'lane-a' && alive ? ['4101 1 4101 2-01:00:00 145.0 900000 me bun scripts/sim-world-runner.ts --world land'] : [])].join('\n'),
          registry: () => [],
          kill: (_h, c) => { alive = false; killed.push(...c.map(x => x.pid)); return { killed: c.map(x => x.pid), skipped: [] }; },
        } });
      },
    });
    // another writer's live clamp on lane-a · impl — the drain must not take it over and the release must leave it
    writeHostClamp(root, { stage: 'impl', host: 'lane-a', untilMs: T0.getTime() + 24 * 60 * MIN, why: 'GATE-DESK runner-loss hold', at: T0.toISOString() }, T0.getTime()); // 출처: #48217 — 장면 시계(1분 = 60 000 ms · 하루 clamp · 두 맥박 이상) 그대로(NUMGUARD)
    runResidentPulse(deps(T0));
    const r2 = runResidentPulse(deps(new Date(T0.getTime() + 16 * MIN)));
    expect(seen.length).toBeGreaterThanOrEqual(2); // 출처: #48217 — 장면 시계(1분 = 60 000 ms · 하루 clamp · 두 맥박 이상) 그대로(NUMGUARD)
    expect(seen[0]).toEqual(['lane-a', 'lane-b']);
    expect(killed).toEqual([4101]);
    const acts = readReliefRows(root).filter(r => r.kind === 'host-load-act');
    expect(acts.filter(r => r.action === 'drain').map(r => [r.host, r.ok])).toEqual([['lane-a', true]]);
    expect(acts.filter(r => r.action === 'orphan-reap').map(r => r.host)).toEqual(['lane-a']);
    // drain ⊕ reap in the same pulse keep one «after» each (the next measured pulse)
    probes[0] = { host: 'lane-a', reachable: true, load1: 200, ncpu: 32 };
    runResidentPulse(deps(new Date(T0.getTime() + 32 * MIN)));
    const after = readReliefRows(root).filter(r => r.action === 'act-after').map(r => [(r.facts as { act?: string }).act, r.before, r.after]);
    expect(after).toEqual([['drain', 320, 200], ['orphan-reap', 320, 200]]);
    expect(readHostClamps(root).filter(c => c.host === 'lane-a').map(c => [c.stage, c.why.split(' ')[0]]).sort()).toEqual([['impl', 'GATE-DESK'], ['test', 'host-load-relief']]);
    expect(readClamps(root).map(c => [c.stage, c.cap]).sort()).toEqual([['impl', 1], ['test', 1]]);
    // recovery → my host clamp and my stage cuts are lifted · the other writer's clamp stays
    probes[0] = { host: 'lane-a', reachable: true, load1: 20, ncpu: 32 };
    runResidentPulse(deps(new Date(T0.getTime() + 48 * MIN)));
    expect(readHostClamps(root).filter(c => c.host === 'lane-a').map(c => [c.stage, c.why.split(' ')[0]])).toEqual([['impl', 'GATE-DESK']]);
    expect(readClamps(root)).toEqual([]);
    const mac = r2.kpi.find(k => k.agent === 'macrophage');
    expect(String(mac?.value ?? '')).toContain('과부하 지속');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('another writer\'s stage clamp on the same stage is skipped by the drain and kept by the release (pulse path)', () => {
  const root = mkdtempSync(join(tmpdir(), 'guardian-load-act-'));
  try {
    const memory = fileMemory(root, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
    const posts: Array<{ key: string; to: string; body: string }> = [];
    const probes: HostProbe[] = [{ host: 'lane-a', reachable: true, load1: 320, ncpu: 32 }, { host: 'lane-b', reachable: true, load1: 2, ncpu: 16 }];
    const post = (key: string, to: string, body: string) => { if (posts.some(p => p.key === key)) return null; posts.push({ key, to, body }); return 900 + posts.length; };
    const view = (now: Date): GuardianView => ({ now, probes, procs: new Map(), registry: new Map(), ready: null, hands: null });
    const ports: GuardianPorts = { memory, kill: () => ({ killed: [], skipped: [] }), writeRoute: () => {}, post, audit: () => {} };
    const seen: string[][] = []; const killed: number[] = [];
    let alive = true;
    const deps = (now: Date): PulseDeps => ({
      stateRoot: root, now, memory, probes: () => probes,
      fuelSnapshot: () => ({ ts: now.getTime(), accounts: [{ provider: 'codex', account: 'team', usedPercent: 20, status: 'ok' }] }),
      credentials: () => [], scanSecrets: () => [], refreshFuel: () => {}, supervisors: () => [], post,
      heavy: () => ({ view: view(now), ports, close: () => {} }), beat: () => {},
      // a one-host lane: the host clamp alone would not stop it — the drain cuts the stage to its floor (owned · released with it)
      stageHosts: () => ['lane-a'], stageCap: () => 4, stageQueue: () => 3, stageFloor: () => 1,
      hostLoadRelief: (ps, card, lanes) => {
        seen.push(ps.map(p => p.host));
        return runHostLoadReliefLive({ stateRoot: root, resRoot: null, hosts: ps, nowMs: now.getTime(), localHost: 'hq', post: card, ...(lanes ? { lanes } : {}), ports: {
          observe: (h) => ['me', ...(h === 'lane-a' && alive ? ['4101 1 4101 2-01:00:00 145.0 900000 me bun scripts/sim-world-runner.ts --world land'] : [])].join('\n'),
          registry: () => [],
          kill: (_h, c) => { alive = false; killed.push(...c.map(x => x.pid)); return { killed: c.map(x => x.pid), skipped: [] }; },
        } });
      },
    });
    // another writer's live STAGE clamp on impl (cap 3) — the drain must not take it over and the release must leave it
    writeClamp(root, { stage: 'impl', current: 4, step: 1, untilMs: T0.getTime() + 24 * 60 * MIN, why: 'GATE-DESK capacity hold', at: T0.toISOString(), floor: 1 }, T0.getTime()); // 출처: #48217 — 장면 시계(1분 = 60 000 ms · 하루 clamp · 두 맥박 이상) 그대로(NUMGUARD)
    runResidentPulse(deps(T0));
    const r2 = runResidentPulse(deps(new Date(T0.getTime() + 16 * MIN)));
    expect(seen.length).toBeGreaterThanOrEqual(2); // 출처: #48217 — 장면 시계(1분 = 60 000 ms · 하루 clamp · 두 맥박 이상) 그대로(NUMGUARD)
    expect(seen[0]).toEqual(['lane-a', 'lane-b']);
    expect(killed).toEqual([4101]);
    const acts = readReliefRows(root).filter(r => r.kind === 'host-load-act');
    expect(acts.filter(r => r.action === 'drain').map(r => [r.host, r.ok])).toEqual([['lane-a', true]]);
    expect(acts.filter(r => r.action === 'orphan-reap').map(r => r.host)).toEqual(['lane-a']);
    // drain ⊕ reap in the same pulse keep one «after» each (the next measured pulse)
    probes[0] = { host: 'lane-a', reachable: true, load1: 200, ncpu: 32 };
    runResidentPulse(deps(new Date(T0.getTime() + 32 * MIN)));
    const after = readReliefRows(root).filter(r => r.action === 'act-after').map(r => [(r.facts as { act?: string }).act, r.before, r.after]);
    expect(after).toEqual([['drain', 320, 200], ['orphan-reap', 320, 200]]);
    expect(readHostClamps(root).filter(c => c.host === 'lane-a').map(c => [c.stage, c.why.split(' ')[0]]).sort()).toEqual([['impl', 'host-load-relief'], ['test', 'host-load-relief']]);
    // impl: the other writer's stage row is untouched (cap 3 · its why) · test: mine at the floor
    expect(readClamps(root).map(c => [c.stage, c.cap, c.why.split(' ')[0]]).sort()).toEqual([['impl', 3, 'GATE-DESK'], ['test', 1, 'host-load-relief']]);
    expect(readReliefRows(root).find(r => r.action === 'drain')?.line).toContain('impl 단계 이미 3(다른 작성자)');
    // recovery → my host clamp and my stage cuts are lifted · the other writer's clamp stays
    probes[0] = { host: 'lane-a', reachable: true, load1: 20, ncpu: 32 };
    runResidentPulse(deps(new Date(T0.getTime() + 48 * MIN)));
    expect(readHostClamps(root).filter(c => c.host === 'lane-a')).toEqual([]);
    expect(readClamps(root).map(c => [c.stage, c.cap, c.why.split(' ')[0]])).toEqual([['impl', 3, 'GATE-DESK']]);
    const mac = r2.kpi.find(k => k.agent === 'macrophage');
    expect(String(mac?.value ?? '')).toContain('과부하 지속');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
