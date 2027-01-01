import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { emptySweepState, ledgerPaths, readRows } from '../../elan-sim/sweep/findings.js';
import { loadSweepPolicy } from '../../elan-sim/sweep/policy.js';
import { liaisonMapAt, recordSweep, sweepLive } from '../../elan-sim/sweep/sweep.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'ELAN-SIM-SWEEP-LIVE-DETECTORS';
const HOUR_MS = 3_600_000;
const MIB = 1_048_576;

export const expectedAuditKeys = [
  'GUARDIAN|ledger-bloat',
  'LAND-STEWARD|zombie',
  'MK|pingpong',
  'RAIL-CANARY|stalled',
  'TC|orphan-address',
  'TC|self-loop',
  'WATCHERS-CHECK|breach-no-action',
  'WATCHERS-CHECK|tick-no-action',
];

export function runLiveSweepAudit() {
  const p = loadSweepPolicy();
  const now = new Date('2026-12-12T07:00:00.000Z');
  const at = (hours: number) => new Date(now.getTime() + hours * HOUR_MS).toISOString();
  const root = mkdtempSync(join(tmpdir(), 'elan-sweep-audit-'));
  const repoRoot = join(root, 'repo');
  const write = (path: string, contents: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
  };
  const ledger = (path: string, lines: readonly object[]) =>
    write(join(root, path), lines.map(row => JSON.stringify(row)).join('\n') + '\n');
  const tick = { at: at(0), kind: 'tick', why: 'KPI 위반 · 행동 0/0' };
  const old = at(-p.windowH - 1);
  const future = at(1);

  try {
    ledger('loop-agents/watchers-check/cases.jsonl', [
      { at: old, kind: 'act' },
      ...Array.from({ length: Math.max(p.live.tickNoAction.minTicks, p.live.breachNoAction.minTicks) }, () => tick),
      { at: future, kind: 'act' },
    ]);
    write(join(repoRoot, 'graphs/loop-agents/land-steward/RETIRED.yaml'), 'retired: true\n');
    ledger('loop-agents/land-steward/cases.jsonl', Array.from({ length: p.live.zombie.minTicks }, () => ({ ...tick, extra: { writer: 'LAND-STEWARD' } })));
    ledger('loop-agents/rail-canary/cases.jsonl', [{ ...tick, at: at(-24 * p.live.stalled.days) }, { ...tick, at: future }]);

    const bloated = join(root, 'loop-agents/guardian/world.jsonl');
    write(bloated, '');
    truncateSync(bloated, Math.ceil(p.live.ledgerBloat.sizeMb * MIB));

    const intake = (from: string, owner: string, count: number, since = at(0)) =>
      Array.from({ length: count }, (_, mail) => ({ since, from, owner, mail, actor: owner }));
    ledger('elan/organs/tc/prescriptions.jsonl', [
      ...intake('TC', 'TC', p.live.selfLoop.minRows),
      ...intake('MK', 'TC', p.live.pingpong.minEachWay),
      ...Array.from({ length: p.live.orphanAddress.minRows }, () => ({ since: at(0), actor: 'AUDIT-NO-BODY' })),
    ]);
    ledger('elan/organs/mk/prescriptions.jsonl', intake('TC', 'MK', p.live.pingpong.minEachWay));
    ledger('elan/organs/ux/prescriptions.jsonl', [
      ...intake('UX', 'UX', p.live.selfLoop.minRows, old),
      ...intake('UX', 'UX', p.live.selfLoop.minRows, future),
    ]);

    // A directory at the ledger path is unreadable even under a privileged test runner.
    mkdirSync(join(root, 'elan/organs/unreadable/prescriptions.jsonl'), { recursive: true });
    const map = liaisonMapAt();
    if (!map) throw new Error('audit fixture requires the installed liaison map');
    const prev = emptySweepState();
    const live = sweepLive(p, { stateRoot: root, repoRoot, map, prev, now });
    recordSweep([live], p, { stateRoot: root, map, now, ports: { board: null, mail: null } });
    return {
      keys: readRows(ledgerPaths(root, p).findings).map(row => row.key).sort(),
      status: live.status,
      unknown: live.seen.unknown,
      why: live.why,
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID,
  title: 'Live sweep records eight audit shapes and marks the unreadable ledger unknown',
  async run(ctx) {
    const audit = runLiveSweepAudit();
    ctx.recorder.event('sup:elan-sim-sweep-live-detectors', audit);
    if (JSON.stringify(audit.keys) === JSON.stringify(expectedAuditKeys)
      && audit.status === 'partial' && audit.unknown === 1 && audit.why?.includes('«?»')
      && audit.why.includes('organ:unreadable')) return { ok: true };
    return { ok: false, reason: 'live sweep audit mismatch', diff: JSON.stringify(audit) };
  },
}];
