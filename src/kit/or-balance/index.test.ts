// OR-BALANCE-ALERT E4 sim (0.4.3 P1):
// Verifies uses.yaml `alerts.openrouter_balance` + liaison-map.yaml `hq-or-balance-low` +
// guardian 연료관 (`runResidentPulse`) raising `hq-or-balance-low` (owner GUARDIAN · subscribers OP)
// on low synthetic balance and resolving it on recovered balance without flapping or duplicate opens.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileMemory } from '../../judge-butler/memory.js';
import { runResidentPulse, type PulseDeps } from '../../guardian-agent/pulse.js';
import type { UsageSnapshot } from '../../guardian-agent/fuel.js';
import { readCases } from '../case-ledger/index.js';
import { loadIncidentPolicy, type IncidentFanout } from '../incident/index.js';
import { fanoutLines, loadLiaisonMap } from '../liaison/index.js';
import {
  evaluateOpenRouterBalance,
  readOrBalanceAlertPolicy,
  reconcileOpenRouterBalanceIncident,
} from './index.js';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const T0 = new Date('2026-12-01T10:00:00.000Z');

describe('OR-BALANCE-ALERT — policy SSOT & guardian pulse incident lifecycle', () => {
  test('uses.yaml alert declaration matches liaison-map.yaml (owner + subscriber fanout)', () => {
    const policy = readOrBalanceAlertPolicy();
    expect(policy).not.toBeNull();
    expect(policy!.incidentKey).toBe('hq-or-balance-low');
    expect(policy!.owner).toBe('GUARDIAN');
    expect(policy!.subscribers).toContain('OP');
    expect(policy!.resolveUsd >= policy!.lowUsd).toBe(true);

    const map = loadLiaisonMap();
    expect(map).not.toBeNull();
    const fanout: IncidentFanout = {
      key: policy!.incidentKey,
      state: 'opened',
      owner: policy!.owner,
      detail: 'OpenRouter balance low',
      since: T0.toISOString(),
      severity: policy!.severity,
    };
    const lines = fanoutLines(map!, fanout);
    expect(lines.map(l => l.to)).toEqual(['OP']);
  });

  test('synthetic low balance opens 1 incident via runResidentPulse, hysteresis holds, recovered balance resolves', () => {
    const root = mkdtempSync(join(tmpdir(), 'or-balance-sim-'));
    dirs.push(root);
    const policy = readOrBalanceAlertPolicy()!;
    const { policy: incPolicy } = loadIncidentPolicy();
    expect(incPolicy).not.toBeNull();

    let currentSnap: UsageSnapshot | null = {
      ts: T0.getTime() - 30_000,
      accounts: [{ provider: 'openrouter', account: 'default', usedPercent: null, leftUsd: policy.lowUsd - 5, status: 'ok' }],
    };
    const mem = fileMemory(join(root, 'guardian'), { demoters: new Set(['OP', 'SIM']) });
    const posts: Array<{ key: string; to: string; body: string }> = [];

    const makeDeps = (now: Date): PulseDeps => ({
      stateRoot: root,
      now,
      memory: mem,
      probes: () => [],
      fuelSnapshot: () => currentSnap,
      refreshFuel: () => {},
      credentials: () => [],
      scanSecrets: () => [],
      supervisors: () => [],
      post: (key, to, body) => { posts.push({ key, to, body }); return posts.length; },
      heavy: () => ({ view: { hosts: [], procs: new Map(), supply: { ready: 0, idle: 0 } } as never, ports: { writeRoute: () => {} } as never, close: () => {} }),
      beat: () => {},
    });

    // Tick 1: low balance -> opens 1 hq-or-balance-low incident owned by GUARDIAN
    runResidentPulse(makeDeps(T0));
    const afterLow = readCases(root, incPolicy!.domain).filter(c => c.id === 'hq-or-balance-low');
    expect(afterLow.length).toBe(1);
    expect(afterLow[0]!.owner).toBe('GUARDIAN');
    expect(afterLow[0]!.state).toBe('detected');

    // Tick 2: still low -> merges into the same 1 incident (no duplicate open)
    currentSnap = {
      ts: T0.getTime() + 60_000,
      accounts: [{ provider: 'openrouter', account: 'default', usedPercent: null, leftUsd: policy.lowUsd - 7, status: 'ok' }],
    };
    runResidentPulse(makeDeps(new Date(T0.getTime() + 120_000)));
    const afterStillLow = readCases(root, incPolicy!.domain).filter(c => c.id === 'hq-or-balance-low');
    expect(afterStillLow.length).toBe(1);
    expect(afterStillLow[0]!.state).toBe('detected');

    // Tick 3: inside hysteresis band -> stays open (no premature resolve)
    if (policy.resolveUsd > policy.lowUsd) {
      const mid = (policy.lowUsd + policy.resolveUsd) / 2;
      currentSnap = {
        ts: T0.getTime() + 180_000,
        accounts: [{ provider: 'openrouter', account: 'default', usedPercent: null, leftUsd: mid, status: 'ok' }],
      };
      runResidentPulse(makeDeps(new Date(T0.getTime() + 240_000)));
      const afterMid = readCases(root, incPolicy!.domain).filter(c => c.id === 'hq-or-balance-low');
      expect(afterMid[0]!.state).toBe('detected');
    }

    // Tick 4: recovered balance (>= resolveUsd) -> resolves hq-or-balance-low
    currentSnap = {
      ts: T0.getTime() + 300_000,
      accounts: [{ provider: 'openrouter', account: 'default', usedPercent: null, leftUsd: policy.resolveUsd + 5, status: 'ok' }],
    };
    runResidentPulse(makeDeps(new Date(T0.getTime() + 360_000)));
    const afterRecovered = readCases(root, incPolicy!.domain).filter(c => c.id === 'hq-or-balance-low');
    expect(afterRecovered.length).toBe(1);
    expect(afterRecovered[0]!.state).toBe('resolved');
  });

  test('fanout emits opened and resolved events and unknown/errored snapshot is a safe no-op', () => {
    const root = mkdtempSync(join(tmpdir(), 'or-balance-fanout-'));
    dirs.push(root);
    const policy = readOrBalanceAlertPolicy()!;
    const fanouts: IncidentFanout[] = [];

    // Unknown / error snapshot -> noop
    const unknownSnap: UsageSnapshot = {
      ts: T0.getTime(),
      accounts: [{ provider: 'openrouter', account: 'default', usedPercent: null, status: 'error' }],
    };
    expect(evaluateOpenRouterBalance(unknownSnap, policy).state).toBe('unknown');
    expect(reconcileOpenRouterBalanceIncident({ stateRoot: root, now: T0, snap: unknownSnap, fanout: e => fanouts.push(e) })?.action).toBe('noop');
    expect(fanouts).toEqual([]);

    // Low -> opened fanout; recovered -> resolved fanout
    const lowSnap: UsageSnapshot = {
      ts: T0.getTime(),
      accounts: [{ provider: 'openrouter', account: 'default', usedPercent: null, leftUsd: 2, status: 'ok' }],
    };
    const r1 = reconcileOpenRouterBalanceIncident({ stateRoot: root, now: T0, snap: lowSnap, fanout: e => fanouts.push(e) });
    expect(r1?.action).toBe('opened');

    const okSnap: UsageSnapshot = {
      ts: T0.getTime() + 60_000,
      accounts: [{ provider: 'openrouter', account: 'default', usedPercent: null, leftUsd: policy.resolveUsd + 10, status: 'ok' }],
    };
    const r2 = reconcileOpenRouterBalanceIncident({ stateRoot: root, now: new Date(T0.getTime() + 60_000), snap: okSnap, fanout: e => fanouts.push(e) });
    expect(r2?.action).toBe('resolved');
    expect(fanouts.map(f => `${f.key}:${f.state}:${f.owner}`)).toEqual([
      'hq-or-balance-low:opened:GUARDIAN',
      'hq-or-balance-low:resolved:GUARDIAN',
    ]);
  });
});
