// ONE-KILL (WORKER-UNIFY §2-3) — the one tree kill: unit edges over seams + the ONE-KILL-* sim scenes.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { simWorldScenarios } from '../ux-sim/sim-world/worker/one-kill.js';
import { readProcessTable } from '../platform/process-tree-probe.js';
import { parseProcessTerminatePolicy, processParents, processTerminatePolicyFile, processTreeLeafFirst, readProcessTerminatePolicy, sameProcess, terminateGraceMs, terminateTree } from './terminate-tree.js';

const esrch = () => Object.assign(new Error('ESRCH'), { code: 'ESRCH' });

describe('processTreeLeafFirst', () => {
  test('leaf-first, root last, only the tree, junk rows skipped, cycles safe', () => {
    expect(processTreeLeafFirst(10, '10 1\n11 10\n12 11\n13 10\n44 99\nnoise\n')).toEqual([12, 11, 13, 10]);
    expect(processTreeLeafFirst(10, '10 11\n11 10\n')).toEqual([11, 10]);
    expect(processTreeLeafFirst(10, '')).toEqual([10]);
  });
});

describe('terminateTree (seams)', () => {
  test('descendants: TERM to every snapshot pid, KILL only to survivors after grace, pids reported', async () => {
    const alive = new Set([20, 21, 22]);
    const sent: string[] = [];
    let clock = 0;
    const r = await terminateTree({ pid: 20 }, { group: false, descendants: true, graceMs: 500, killWaitMs: 100,
      processTable: () => '20 1\n21 20\n22 21\n', now: () => clock, sleep: async (ms) => { clock += ms; },
      sendSignal: (pid, sig) => { if (!alive.has(pid)) throw esrch(); sent.push(`${pid}:${sig}`); if (sig === 'SIGKILL' || (sig === 'SIGTERM' && pid !== 22)) alive.delete(pid); } });
    expect(r).toMatchObject({ terminated: true, escalated: true, errors: [], pids: [22, 21, 20] });
    expect(sent.filter((s) => !s.endsWith(':0'))).toEqual(['22:SIGTERM', '21:SIGTERM', '20:SIGTERM', '22:SIGKILL']);
    expect(clock).toBe(500); // exactly the grace: 22 is gone on the first probe after its SIGKILL
  });
  test('everything exits on TERM: no escalation, returns before the grace', async () => {
    let clock = 0;
    const alive = new Set([30]);
    const r = await terminateTree({ pid: 30 }, { group: true, graceMs: 5_000, now: () => clock, sleep: async (ms) => { clock += ms; },
      sendSignal: (pid, sig) => { if (!alive.has(-pid) && !alive.has(pid)) throw esrch(); if (sig === 'SIGTERM') alive.clear(); } });
    expect(r).toMatchObject({ terminated: true, escalated: false });
    expect(clock).toBe(0); // gone on the first probe — no grace waited
  });
  test('EPERM is reported, never thrown; a broken process table is an error but the root still dies', async () => {
    const r = await terminateTree({ pid: 40 }, { group: false, descendants: true, graceMs: 0, killWaitMs: 0,
      processTable: () => { throw new Error('ps missing'); }, sleep: async () => {},
      sendSignal: (_pid, sig) => { if (sig !== 0) throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); } });
    expect(r.terminated).toBe(false);
    expect(r.errors.some((e) => e.startsWith('process-table:'))).toBe(true);
    expect(r.errors.some((e) => e.includes('EPERM'))).toBe(true);
  });
  test('site grace: plugin-hook reads its own policy value', async () => {
    let waited = 0;
    await terminateTree({ kill: () => true }, { group: false, site: 'plugin-hook', sleep: async (ms) => { waited = ms; } });
    expect(waited).toBe(terminateGraceMs('plugin-hook'));
    expect(terminateGraceMs('plugin-hook')).not.toBe(terminateGraceMs());
  });
});

describe('ONE-KILL-* sim scenes', () => {
  const IDS = ['ONE-KILL-IGNORES-TERM', 'ONE-KILL-GRANDCHILD', 'ONE-KILL-ALREADY-DEAD', 'ONE-KILL-WINDOWS', 'ONE-KILL-POLICY'];
  test('registered in the worker pack · expected green', () => {
    const worlds = join(import.meta.dir, '../ux-sim/worlds');
    const pack = parseYaml(readFileSync(join(worlds, 'sim-world-worker.yaml'), 'utf8')) as { scenarios: { id: string; module: string }[] };
    expect(pack.scenarios.filter((s) => s.module.endsWith('/one-kill.ts')).map((s) => s.id)).toEqual(IDS);
    const table = JSON.parse(readFileSync(join(worlds, 'expect', 'worker', 'one-kill.json'), 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(IDS.map((id) => table.entries[`worker/${id}`]?.expect)).toEqual(IDS.map(() => 'green'));
    expect(simWorldScenarios.map((s) => s.id)).toEqual(IDS);
  });
  for (const seed of [1, 2]) {
    test(`seed ${seed}: all green`, async () => {
      const out: Record<string, unknown> = {};
      for (const scene of simWorldScenarios) {
        out[scene.id] = await scene.run({ world: 'worker', scenarioId: scene.id, seed, engine: 'legacy', universeRoot: '/nonexistent',
          random: () => 0.5, recorder: { event: () => {} }, device: () => { throw new Error('no device'); } } as never);
      }
      expect(out).toEqual(Object.fromEntries(IDS.map((id) => [id, { ok: true }])));
    }, 20_000);
  }
});

describe('PID reuse guard', () => {
  test('a snapshot pid that now has another parent is never SIGKILLed; one re-parented to pid 1 still is', async () => {
    let table = '50 1\n51 50\n52 50\n';
    const alive = new Set([50, 51, 52]);
    const sent: string[] = [];
    let clock = 0;
    const r = await terminateTree({ pid: 50 }, { group: false, descendants: true, graceMs: 100, killWaitMs: 0,
      processTable: () => table, now: () => clock,
      sleep: async (ms) => { clock += ms; table = '51 1\n52 777\n'; alive.delete(50); },
      sendSignal: (pid, sig) => { if (!alive.has(pid)) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' }); if (sig !== 0) sent.push(`${pid}:${sig}`); } });
    expect(sent.filter((x) => x.endsWith('SIGKILL'))).toEqual(['51:SIGKILL']);
    expect(r.errors).toContain('skipped pid 52: no longer the snapshot process');
  });
});

describe('PID identity by start time', () => {
  test('re-parented to a subreaper with the same start time is still ours; a reused pid (new start) is not', async () => {
    let table = '60 1 T0\n61 60 T1\n62 60 T2\n';
    const alive = new Set([60, 61, 62]);
    const sent: string[] = [];
    let clock = 0;
    await terminateTree({ pid: 60 }, { group: false, descendants: true, graceMs: 100, killWaitMs: 0,
      processTable: () => table, now: () => clock,
      sleep: async (ms) => { clock += ms; table = '61 999 T1\n62 60 T9\n'; alive.delete(60); },
      sendSignal: (pid, sig) => { if (!alive.has(pid)) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' }); if (sig !== 0) sent.push(`${pid}:${sig}`); } });
    expect(sent.filter((x) => x.endsWith('SIGKILL'))).toEqual(['61:SIGKILL']);
  });
  test('the real process table carries a start column', () => {
    expect([...processParents(readProcessTable()).values()].some((p) => typeof p.start === 'string' && p.start.length > 0)).toBe(true);
  });
});

describe('identity re-check failure', () => {
  test('when the table cannot be re-read, SIGKILL is withheld from every target and reported', async () => {
    let reads = 0;
    const alive = new Set([70, 71]);
    const sent: string[] = [];
    let clock = 0;
    const r = await terminateTree({ pid: 70 }, { group: false, descendants: true, graceMs: 50, killWaitMs: 0,
      processTable: () => { if (reads++ > 0) throw new Error('ps gone'); return '70 1 A\n71 70 B\n'; },
      now: () => clock, sleep: async (ms) => { clock += ms; },
      sendSignal: (pid, sig) => { if (!alive.has(pid)) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' }); if (sig !== 0) sent.push(`${pid}:${sig}`); } });
    expect(sent.filter((x) => x.endsWith('SIGKILL'))).toEqual([]);
    expect(r.terminated).toBe(false);
    expect(r.errors.some((e) => e.includes('SIGKILL withheld'))).toBe(true);
  });
});

describe('sameProcess (lstart one-second tolerance)', () => {
  const now = new Map<number, unknown>([[1, {}], [60, {}], [999, {}]]);
  test('same start + same parent / pid 1 = same; different start = reused', () => {
    expect(sameProcess({ ppid: 60, start: 'T' }, { ppid: 60, start: 'T' }, now)).toBe(true);
    expect(sameProcess({ ppid: 60, start: 'T' }, { ppid: 1, start: 'T' }, now)).toBe(true);
    expect(sameProcess({ ppid: 60, start: 'T' }, { ppid: 60, start: 'U' }, now)).toBe(false);
  });
  test('same-second reuse (same start string) under a live, different parent is rejected', () => {
    expect(sameProcess({ ppid: 60, start: 'T' }, { ppid: 999, start: 'T' }, now)).toBe(false);
  });
  test('subreaper re-parent: start equal and the snapshot parent gone = same', () => {
    expect(sameProcess({ ppid: 61, start: 'T' }, { ppid: 999, start: 'T' }, now)).toBe(true);
  });
  test('no start column: only same parent or pid 1', () => {
    expect(sameProcess({ ppid: 61 }, { ppid: 999 }, now)).toBe(false);
    expect(sameProcess({ ppid: 61 }, { ppid: 1 }, now)).toBe(true);
  });
});

describe('honest results', () => {
  test('a group whose leader already exited is still killed, with nothing reported as skipped', async () => {
    const sent: string[] = [];
    let alive = true;
    const tables = ['50 1 A\n51 50 A\n', '51 1 A\n52 51 A\n']; // the leader 50 is gone and 52 was born after the snapshot
    const r = await terminateTree({ pid: 50 }, { group: true, descendants: true, graceMs: 0, killWaitMs: 0, platform: 'linux',
      processTable: () => tables.shift() ?? '', sleep: async () => {},
      sendSignal: (pid, signal) => {
        if (!alive) throw Object.assign(new Error('gone'), { code: 'ESRCH' });
        if (signal !== 0) sent.push(`${signal}:${pid}`);
        if (signal === 'SIGKILL' && pid === -50) alive = false;
      } });
    expect(sent).toContain('SIGKILL:-50');
    expect(r).toMatchObject({ terminated: true, errors: [] });
  });

  test('a failed descendants snapshot never reports the tree terminated, even when the root is gone', async () => {
    const r = await terminateTree({ pid: 80 }, { group: false, descendants: true, graceMs: 0, killWaitMs: 0,
      processTable: () => { throw new Error('ps missing'); }, sleep: async () => {},
      sendSignal: () => { throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' }); } });
    expect(r.terminated).toBe(false);
    expect(r.errors.some((e) => e.startsWith('process-table:'))).toBe(true);
  });
  test('an explicit unsafe pid is refused on every platform, handle fallback included', async () => {
    for (const platform of ['darwin', 'win32'] as const) {
      const kills: string[] = [];
      const r = await terminateTree({ pid: 1, kill: (sig) => { kills.push(String(sig)); return true; } }, { group: false, platform, sleep: async () => {} });
      expect(kills).toEqual([]);
      expect(r.errors).toEqual(['unsafe pid 1: refused']);
    }
  });
});

describe('policy path (DESKTOP-MAIN-BOOT-NODE-SAFE)', () => {
  test('under Bun the policy is the repo YAML, resolved on first use and read exactly as before', () => {
    const file = processTerminatePolicyFile();
    expect(file).toBe(join(import.meta.dir, '../../graphs/policies/process-terminate.yaml'));
    expect(readProcessTerminatePolicy()).toEqual(parseProcessTerminatePolicy(readFileSync(file!, 'utf8')));
  });
  test('no reachable file (\'\' · missing) → the fallback grace, never a throw', () => {
    expect(readProcessTerminatePolicy('')).toEqual({ graceMs: 2_000, killWaitMs: 1_000, sites: {} }); // 출처: src/shell-primitive/terminate-tree.ts FALLBACK_POLICY
    expect(readProcessTerminatePolicy('/nonexistent/process-terminate.yaml').sites).toEqual({});
  });
});
