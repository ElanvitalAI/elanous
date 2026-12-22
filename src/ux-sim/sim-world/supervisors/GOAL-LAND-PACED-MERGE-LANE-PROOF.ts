import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { landMergeLocked } from '../../../land-graph/train/live.js';
import { activeCooldown, liveGhGovernorPolicy, observeGhCall, type GovernorDeps } from '../../../kit/gh-governor/index.js';
import type { MergePacing } from '../../../kit/gh-governor/merge-pacing.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

// Synthetic merge children at the real locked train entry: no GitHub or host names.
async function run(ctx: SimWorldScenarioContext, mode: 'burst' | 'cooldown' | 'stale' | 'deadline' | 'corrupt') {
  const root = join(ctx.universeRoot, ctx.scenarioId);
  mkdirSync(root, { recursive: true });
  const lockFile = join(root, 'merge.lock'), calls = join(root, 'calls');
  const policy = liveGhGovernorPolicy();
  if (!policy?.landing) throw new Error('missing shipped landing policy');
  let now = Date.parse('2026-12-21T00:00:00Z'); // synthetic clock
  const start = now, waits: number[] = [], starts: number[] = [];
  let head = 'green-head';
  const d: GovernorDeps = { stateRoot: root, now: () => now, seat: 'unattributed', actor: 'land-train', policy };
  const pacing: MergePacing = { spacingMs: policy.landing.spacingSec * 1000, now: d.now,
    cooldownUntil: () => activeCooldown(d)?.until ?? 0,
    wait: async ms => { waits.push(ms); now += ms; if (mode === 'stale') head = 'new-head'; } };
  if (mode === 'stale' || mode === 'deadline')
    writeFileSync(lockFile + '.pace.json', JSON.stringify({ nextAt: now + pacing.spacingMs }));
  if (mode === 'corrupt') writeFileSync(lockFile + '.pace.json', '{broken');
  const count = mode === 'burst' ? 20 : mode === 'cooldown' ? 3 : 1;
  const rows = [];
  for (let i = 0; i < count; i++) {
    // The first merge encounters GitHub's secondary limit through the actual governor observer.
    const limited = mode === 'cooldown' && i === 0;
    rows.push(await landMergeLocked({ lockFile, pacing, env: { ...process.env }, retryMs: 1,
      timeoutMs: mode === 'deadline' ? pacing.spacingMs : policy.cooldown.maxSec * 1000 + pacing.spacingMs,
      beforeLand: () => {
        if (head !== 'green-head') return false;
        starts.push(now);
        if (limited) observeGhCall(d, { kind: 'graphql', write: true, label: 'pr merge' },
          { exitCode: 1, output: 'You have exceeded a secondary rate limit. Retry-After: 60' });
        return true;
      },
      argv: [process.execPath, '-e',
        "require('node:fs').appendFileSync(process.argv[1], 'merge\\n'); console.log('OK batch-preflight'); process.exit(Number(process.argv[2]))",
        calls, limited ? '75' : '0'],
    }));
  }
  let spawned = 0;
  try { spawned = readFileSync(calls, 'utf8').trim().split('\n').length; } catch { /* no merge child */ }
  const landed = rows.filter(r => r.landed).length;
  const held = rows.filter(r => r.held).length;
  const paced = starts.every((at, i) => !i || at - starts[i - 1]! >= pacing.spacingMs);
  const ok = mode === 'burst' ? landed === 20 && spawned === 20 && waits.length === 19 && paced
    : mode === 'cooldown' ? landed === 2 && held === 1 && spawned === 3 && waits.length === 2
      && starts[1]! >= start + 60_000 && paced
    : held === 1 && landed === 0 && spawned === 0 && (mode !== 'stale' || waits.length === 1);
  ctx.recorder.event('landing.pacing', { mode, landed, held, spawned, starts, waits });
  return ok ? { ok: true as const } : simWorldFailure(JSON.stringify({ mode, rows, spawned, starts, waits }));
}
export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-LAND-PACED-MERGE-LANE-PROOF', title: 'Twenty GREEN merge admissions share persisted serial pacing', run: ctx => run(ctx, 'burst') },
  { id: 'LAND-PACED-SECONDARY-LIMIT', title: 'Secondary limit waits once for the shared expiry before the next merge', run: ctx => run(ctx, 'cooldown') },
  { id: 'LAND-PACED-STALE-HEAD', title: 'Admission changing during pacing holds without spawning a merge', run: ctx => run(ctx, 'stale') },
  { id: 'LAND-PACED-DEADLINE', title: 'A slot beyond the deadline holds for requeue without a merge', run: ctx => run(ctx, 'deadline') },
  { id: 'LAND-PACED-CORRUPT-STATE', title: 'Unreadable persisted pacing fails closed', run: ctx => run(ctx, 'corrupt') },
];
