import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { createBody as createMacrophageBody } from '../../loop-agent/bodies/macrophage.js';
import { runSimWorlds } from '../../ux-sim/sim-world/kernel.js';
import {
  planReap,
  reaperAuditPath,
  reapWithReceipt,
  recentReaps,
  registerTestUniverse,
  readLocalRegistry,
  testUniverseShape,
  type Proc,
  type Registration,
} from './index.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('kit/reap (REAP-KIT-ONE)', () => {
  test('simulated orphan injection -> exact-PID reap receipt, PID-reuse skip, self/prod immunity, and dedupe across guardian + macrophage', async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'reap-kit-sim-'));
    temps.push(stateRoot);
    const nowMs = Date.parse('2026-12-01T10:00:00.000Z');
    const threeHoursMs = 3 * 3_600_000; // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    const oneHourMs = 3_600_000; // 출처: 내부 문서 `RFC-ONE-RUNTIME`

    const procs: Proc[] = [
      // Unregistered >2h test-universe orphan (ppid 1) -> MUST reap by exact PID 4101
      { pid: 4101, ppid: 1, pgid: 4101, ageMs: threeHoursMs, cpu: 12.5, command: 'bun test /tmp/sim-univ-1/x.test.ts --test-state-dir /tmp/sim-univ-1' },
      // Young (<2h) test-universe orphan -> MUST NOT reap
      { pid: 4102, ppid: 1, pgid: 4102, ageMs: oneHourMs, cpu: 1.0, command: 'bun test /tmp/sim-univ-2/x.test.ts --test-state-dir /tmp/sim-univ-2' },
      // Expired registered group member -> MUST reap by exact PID 4201
      { pid: 4201, ppid: 1, pgid: 4200, ageMs: threeHoursMs, cpu: 0.5, command: 'elanous worker --state-root /tmp/sim-reg-1' },
      // Expired registration whose PID was reused by a different command -> MUST NOT reap
      { pid: 4301, ppid: 1, pgid: 4301, ageMs: threeHoursMs, cpu: 0.1, command: 'vim unrelated-file.txt' },
      // Production state root process -> MUST NEVER reap
      { pid: 4401, ppid: 1, pgid: 4401, ageMs: threeHoursMs, cpu: 0.2, command: 'elanous --state-root /Users/alice/.elanous' },
      // Self PID -> MUST NEVER reap
      { pid: 4501, ppid: 1, pgid: 4501, ageMs: threeHoursMs, cpu: 0.2, command: 'bun test /tmp/self-univ/x.test.ts --test-state-dir /tmp/self-univ' },
    ];

    const reg: Registration[] = [
      { host: 'worker-a', pid: 4201, pgid: 4200, cmd: 'elanous worker --state-root /tmp/sim-reg-1', at: new Date(nowMs - threeHoursMs).toISOString(), ttlMs: 2 * oneHourMs, by: 'sim-launcher' }, // 출처: 내부 문서 `RFC-ONE-RUNTIME`
      { host: 'worker-a', pid: 4301, pgid: 4301, cmd: 'elanous old-run --state-root /tmp/old', at: new Date(nowMs - threeHoursMs).toISOString(), ttlMs: 2 * oneHourMs, by: 'sim-launcher' }, // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    ];

    expect(testUniverseShape(procs[0]!.command)).toBe('test-state-dir');
    expect(testUniverseShape(procs[4]!.command)).toBeNull();

    // 1. Guardian-side reapWithReceipt kills exact PIDs [4201, 4101] and writes audit receipt
    const killedCalls: number[][] = [];
    const receipt = reapWithReceipt(
      {
        stateRoot,
        host: 'worker-a',
        by: 'GUARDIAN',
        procs,
        registry: reg,
        nowMs,
        self: new Set([4501]),
      },
      {
        kill: (_host, cands) => {
          const pids = cands.map(c => c.pid);
          killedCalls.push(pids);
          return { killed: pids, skipped: [] };
        },
      },
    );
    expect([...receipt.killed].sort((a, b) => a - b)).toEqual([4101, 4201]);
    expect(receipt.skipped).toEqual([]);
    expect(receipt.alreadyReaped).toEqual([]);
    expect(killedCalls).toHaveLength(1);

    // 2. Audit ledger recorded both exact PIDs; second pass (e.g. macrophage) dedupes and kills 0
    const recent = recentReaps(stateRoot, nowMs);
    expect(recent.has('worker-a:4101')).toBe(true);
    expect(recent.has('worker-a:4201')).toBe(true);
    const auditLines = readFileSync(reaperAuditPath(stateRoot), 'utf8').trim().split('\n');
    expect(auditLines).toHaveLength(2); // 출처: 내부 문서 `RFC-ONE-RUNTIME` (2 exact PIDs audited)

    const secondPass = reapWithReceipt(
      { stateRoot, host: 'worker-a', by: 'MACROPHAGE', procs, registry: reg, nowMs, self: new Set([4501]) },
      { kill: () => { throw new Error('must not kill already-reaped PID'); } },
    );
    expect(secondPass.killed).toEqual([]);
    expect([...secondPass.alreadyReaped].sort((a, b) => a - b)).toEqual([4101, 4201]);

    // 3. Macrophage body shares the exact same kit/reap plan & audit -> observes 0 remaining orphans
    const body = createMacrophageBody(
      { stateRoot, card: { address: 'MACROPHAGE' } as never } as never,
      {
        hosts: () => ['worker-a'],
        procs: () => procs,
        registry: () => reg,
        self: () => new Set([4501]),
        plan: (ps, rg, ms, self) => planReap(ps, rg, ms, { self }),
        recentReaps: (ms) => recentReaps(stateRoot, ms),
        kill: () => ({ killed: [], skipped: [] }),
        audit: () => {},
        lock: (fn) => fn(),
      },
    );
    const obs = await body.observe({ now: new Date(nowMs) } as never);
    expect(obs.kpi).toBe(0);
    expect(obs.subjects).toEqual([]);

    // 4. Registry writer round-trip
    expect(registerTestUniverse(stateRoot, { pid: 5001, pgid: 5001, cmd: 'bun test /tmp/r', by: 'unit' })).toBe(true);
    expect(readLocalRegistry(stateRoot).some(r => r.pid === 5001)).toBe(true);
  });

  test('KIT-DUP-RATCHET (reap): orphan reaper planReap/killExact/testUniverseShape definitions exist ONLY in src/kit/reap/index.ts', () => {
    const srcRoot = join(import.meta.dir, '..', '..');
    const definers: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        const st = statSync(full);
        if (st.isDirectory()) {
          if (name === 'fixtures') continue;
          walk(full);
          continue;
        }
        if (!name.endsWith('.ts') || name.endsWith('.test.ts')) continue;
        const rel = relative(srcRoot, full);
        if (rel === 'tui/restart-chain.ts') continue; // TUI restart-chain planner, not orphan reaper
        const text = readFileSync(full, 'utf8');
        if (/\bfunction\s+(?:planReap|killExact)\b|\bconst\s+testUniverseShape\s*=/u.test(text)) {
          definers.push(rel);
        }
      }
    };
    walk(srcRoot);
    expect(definers).toEqual(['kit/reap/index.ts']);
  });
});

test.each([1, 2, 3])('guardian source worktree reap pack passes seed %i', async seed => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'guardian-source-reap-'));
  temps.push(stateRoot);
  const result = await runSimWorlds({
    worldId: 'guardian', seed, engine: 'graph', only: 'WORKTREE-REAP-STALE-SOURCE-CLONES',
    stateRoot, runId: 'source-reap', isolate: 'inline', expectBaseFile: null,
  });
  expect({ ok: result.ok, pass: result.counts.pass }).toEqual({ ok: true, pass: 1 });
}, 30_000);

test('supervisors reap adopted runners and enforce the wall cap when ps stalls', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'runner-reap-'));
  temps.push(stateRoot);
  const result = await runSimWorlds({
    worldId: 'supervisors', seed: 1, engine: 'graph', only: 'GOAL-REPAIR-48530-PROOF',
    stateRoot, runId: 'runner-reap', expectBaseFile: null,
  });
  expect(result.counts.pass).toBe(1);
  expect(result.ok).toBe(true);
}, 30_000);
