import { execFileSync } from 'node:child_process';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readAudits, remoteBranchOf, runAudit } from '../../../kit/landing-audit/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OP-ELAN-LANDING-AUDITOR-3',
  title: 'Landing repairs use the remote branch at the audited head or skip with branch-unknown',
  async run(ctx) {
    const root = ctx.universeRoot;
    const repo = join(root, 'client');
    const origin = join(root, 'origin.git');
    // Only the remote advertises the branch. A tag at the other head must not authorize a repair.
    execFileSync('git', ['init', '-q', '--bare', origin]);
    execFileSync('git', ['init', '-q', repo]);
    execFileSync('git', ['remote', 'add', 'origin', origin], { cwd: repo });
    mkdirSync(join(origin, 'refs/heads/OP'), { recursive: true });
    writeFileSync(join(origin, 'refs/heads/OP/fix'), 'a'.repeat(40) + '\n');
    writeFileSync(join(origin, 'refs/tags/old'), 'b'.repeat(40) + '\n');

    const nowMs = Date.parse('2026-12-09T00:30:00Z');
    const manager = join(root, 'loop-agents/train-manager');
    mkdirSync(manager, { recursive: true });
    const tick = join(manager, 'train-supervision.json');
    writeFileSync(tick, '{}');
    utimesSync(tick, new Date(nowMs), new Date(nowMs));
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    const refusal = { at: '2026-12-09T00:20:00Z', event: 'decision', action: 'refuse', cls: 'pregate-red', why: 'ratchet=1' };
    writeFileSync(join(root, 'land-graph/ledger.jsonl'), [
      { ...refusal, pr: 101, head: 'a'.repeat(40) },
      { ...refusal, pr: 102, head: 'b'.repeat(40) },
    ].map(row => JSON.stringify(row)).join('\n') + '\n');

    const calls: string[][] = [];
    runAudit({
      stateRoot: root, nowMs, branchOf: remoteBranchOf(repo, 10_000),
      run(argv) { calls.push([...argv]); return { rc: 0, out: 'ok' }; },
    });
    const repairs = readAudits(root)[0]?.acts.filter(a => a.act === 'repair-one') ?? [];
    ctx.recorder.event('op.landing-repairs', { calls, repairs });
    const expected = ['land', 'repair', 'one', '101', '--head', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', '--branch', 'OP/fix'];
    const skipped = repairs.find(a => a.pr === 102);
    if (JSON.stringify(calls) !== JSON.stringify([expected]) || repairs.find(a => a.pr === 101)?.rc !== 0)
      return { ok: false, diff: 'Expected only the OP/fix repair, got ' + JSON.stringify(calls) };
    if (skipped?.rc !== null || !skipped.out?.startsWith('branch-unknown:'))
      return { ok: false, diff: 'Expected a recorded branch-unknown skip, got ' + JSON.stringify(skipped) };
    return { ok: true };
  },
}];
