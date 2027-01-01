import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Cell FU-MAIN-813EE28CF00FB69FAAD8 (RECOVERY 0.4.31 · release 0.4.32 review).
// The named retry-gateway land test (test/cli/pr-cli.test.ts > 'uses the retry gateway with
// preserved arguments, and keeps failed, empty, and populated branch results distinct') timed out
// on the default 5-second budget (the queue drains 8 gateway calls including the designed
// 80ms×1..5 backoff across 3 landing flows). The repair that landed on main (PR #59193 ·
// merge f5d9652ac8509d533c5cf55c2080133926c0b3926) raised only the time budget to the
// slow-test precedent 30_000 with marker RECOVERY 7F07EDBF9647A3B3040A-494, leaving every
// logic assertion intact — the same repair row this cell shares.
// This scene measures C1 at the landed heads the judge reads:
//   fixed  — the named test passes with the repair present on this checkout;
//   mutant — the repair line is taken out (budget restored to the default) and the
//            finding comes back: the same test times out.
// Same fixed+mutant shape as GOAL-FU-MAIN-5B0B6323B68282E4AF5A-PROOF.
const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const file = 'test/cli/pr-cli.test.ts';
const name = 'uses the retry gateway with preserved arguments';
const marker = 'RECOVERY 7F07EDBF9647A3B3040A-494';
const budget = '30_000';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-813EE28CF00FB69FAAD8-PROOF',
  title: 'retry-gateway land test stays green with the repair and times out when the repair line is taken out',
  async run(ctx) {
    const source = readFileSync(join(REPO_ROOT, file), 'utf8');
    if (source.split(marker).length !== 2) return simWorldFailure('repair marker not found exactly once', 'repair marker missing on this checkout');
    if (source.split(budget).length < 2) return simWorldFailure('30_000 budget line not found', 'repair budget missing');
    const runs: Array<{ kind: string; status: number | null; output: string }> = [];
    for (const [kind, text] of [['fixed', source], ['mutant', removeRepair(source)]] as const) {
      const root = join(ctx.universeRoot, kind);
      fixture(root, text);
      const run = spawnSync('bun', ['test', file, '-t', name], { cwd: root, encoding: 'utf8', timeout: 180_000 });
      const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
      ctx.recorder.event('retry-gateway-test', { kind, status: run.status, marker, budget: kind === 'fixed' ? budget : '5_000', output: output.slice(-2000) });
      runs.push({ kind, status: run.status, output });
    }
    const fixed = runs.find(r => r.kind === 'fixed')!;
    if (fixed.status !== 0 || !/\b1 pass\b/.test(fixed.output) || !/\b0 fail\b/.test(fixed.output))
      return simWorldFailure(`fixed run failed: exit=${fixed.status}\n${fixed.output.slice(-2000)}`, 'named test did not pass with the repair present');
    const mutant = runs.find(r => r.kind === 'mutant')!;
    if (mutant.status === 0 || !/timed?\s?out|timeout|exceed|5,?000\s?ms/iu.test(mutant.output))
      return simWorldFailure(`mutant run did not reproduce the finding: exit=${mutant.status}\n${mutant.output.slice(-2000)}`, 'taking the repair out did not bring the timeout back');
    return { ok: true };
  },
}];

function removeRepair(text: string): string {
  // The repair is the 30_000 budget line that follows the marker comment: `}, 30_000);`
  const idx = text.indexOf(marker);
  if (idx < 0) return text;
  return text.slice(0, idx) + text.slice(idx).replace(/\},\s*30_000\);/u, '});');
}

// Mirror only the test file; all other repository inputs are read-only symlinks (CF68 fixture shape).
function fixture(root: string, text: string): void {
  const parts = file.split('/');
  let source = REPO_ROOT;
  let dest = root;
  for (const part of parts.slice(0, -1)) {
    mkdirSync(dest, { recursive: true });
    for (const entry of readdirSync(source)) {
      if (entry === part || entry === 'loop-logs') continue;
      symlinkSync(join(source, entry), join(dest, entry));
    }
    source = join(source, part);
    dest = join(dest, part);
  }
  mkdirSync(dest, { recursive: true });
  writeFileSync(join(dest, parts.at(-1)!), text);
}
