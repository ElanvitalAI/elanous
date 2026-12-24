import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { passingSimSeed, loadSimEvidencePolicy } from '../../../kit/requirement-judge/sim-evidence.js';
import { runSimWorlds } from '../kernel.js';
import type { SimWorldScenario } from '../types.js';

const scene = 'HOT-FILE-SPLIT-LIAISON-MAP-DF51AC-R2';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-482216',
  title: 'The real liaison scene produces a head-bound two-engine simulation summary',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'liaison-receipt');
    const git = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' });
    const head = git.stdout.trim();
    if (git.status !== 0 || !/^[a-f0-9]{40}$/.test(head)) return { ok: false, reason: 'source head unavailable', diff: 'git could not read HEAD' };
    const runId = `48038-${head.slice(0, 12)}-s${ctx.seed}-${scene}`;
    const summary = await runSimWorlds({ worldId: 'supervisors', seed: ctx.seed, engine: 'both', only: scene,
      stateRoot: root, runId, expectBaseFile: null, isolate: 'inline' });
    if (!summary.sourceHead) return { ok: false, reason: 'source head unavailable', diff: 'The simulation did not measure a source head' };
    // The validator uses the complete sourceHead as well as the requested seed and both engines.
    const spec = { runId, head: summary.sourceHead, seed: ctx.seed, world: 'supervisors', scene };
    const text = readFileSync(summary.summaryPath, 'utf8');
    const policy = loadSimEvidencePolicy();
    const valid = passingSimSeed(text, spec, policy);
    const wrongHead = passingSimSeed(text, { ...spec, head: 'f'.repeat(40) }, policy);
    const broken = passingSimSeed('{', spec, policy);
    ctx.recorder.event('liaison.summary.checked', { valid, wrongHead, broken, seed: ctx.seed });
    if (!valid || wrongHead || broken) return { ok: false, reason: 'summary validation failed', diff: JSON.stringify({ valid, wrongHead, broken, events: summary.events, rows: summary.scenarios }) };
    return { ok: true };
  },
}];
