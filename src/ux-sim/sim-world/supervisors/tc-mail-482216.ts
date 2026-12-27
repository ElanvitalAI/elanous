import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { passingSimSeed, loadSimEvidencePolicy, publishSimReceipt, readSimSummaries } from '../../../kit/requirement-judge/sim-evidence.js';
import { runSimWorldsAtHead } from '../run-at-head.js';
import type { SimWorldScenario } from '../types.js';

const sourceRepo = resolve(import.meta.dir, '../../../..');
const scene = 'HOT-FILE-SPLIT-LIAISON-MAP-DF51AC-R2';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-482216',
  title: 'The real liaison scene publishes and consumes a head-bound two-engine simulation summary',
  async run(ctx) {
    const runRoot = join(ctx.universeRoot, 'liaison-summary-runs');
    const intakeRoot = join(ctx.universeRoot, 'liaison-summary-intake');
    const repo = join(ctx.universeRoot, 'liaison-repo');
    const git = (cwd: string, ...args: string[]) => {
      const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
      if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr.trim()}`); // not-policy: zero is the successful process exit code
      return result.stdout.trim();
    };
    const head = git(sourceRepo, 'rev-parse', '--verify', 'HEAD^{commit}');
    git(ctx.universeRoot, 'clone', '--quiet', '--no-checkout', '--shared', '--', sourceRepo, repo);
    git(repo, 'checkout', '--quiet', '--detach', head);
    git(repo, '-c', 'user.name=Simulation', '-c', 'user.email=simulation@example.invalid',
      'commit', '--quiet', '--allow-empty', '-m', 'later');
    const later = git(repo, 'rev-parse', 'HEAD');
    if (head === later || git(repo, 'rev-parse', 'HEAD^') !== head)
      return { ok: false, reason: 'fixture history invalid', diff: `Original ${head}, later ${later}` };
    const runId = `48038-${head.slice(0, 12)}-s${ctx.seed}-${scene}`;
    const summary = await runSimWorldsAtHead(repo, head, { worldId: 'supervisors', seed: ctx.seed, engine: 'both', only: scene,
      stateRoot: runRoot, runId, expectBaseFile: null, isolate: 'inline' });
    if (summary.sourceHead !== head) return { ok: false, reason: 'source head mismatch', diff: `Expected original head ${head}, measured ${summary.sourceHead ?? 'none'}` };
    const policy = loadSimEvidencePolicy();
    const isolatedPolicy = { ...policy, roots: [intakeRoot], publish: { root: intakeRoot, host: null } };
    const published = publishSimReceipt(summary.summaryPath, runId, isolatedPolicy);
    const received = readSimSummaries(isolatedPolicy).filter(row => row.runId === runId);
    // Intake must consume the independently published summary, not the runner's local summary file.
    const text = received.length === 1 ? JSON.stringify(received[0]!.summary) : undefined;
    const spec = { runId, head: summary.sourceHead, seed: ctx.seed, world: 'supervisors', scene };
    const valid = passingSimSeed(text, spec, policy);
    const wrongHead = passingSimSeed(text, { ...spec, head: 'f'.repeat(40) }, policy);
    const broken = passingSimSeed('{', spec, policy);
    ctx.recorder.event('liaison.summary.checked', { valid, wrongHead, broken, published: published !== null, received: received.length, seed: ctx.seed });
    if (!published || received.length !== 1 || !valid || wrongHead || broken)
      return { ok: false, reason: 'summary intake validation failed', diff: JSON.stringify({ published, received: received.length, valid, wrongHead, broken, events: summary.events, rows: summary.scenarios }) };
    // Exercise the actual publisher and reader with a separate, isolated intake. Each
    // summary must be measured by the kernel, not synthesized or rebound to a head.
    const intake = join(ctx.universeRoot, 'receipt-intake');
    const intakePolicy = { ...policy, roots: [intake], publish: { ...policy.publish, root: intake, host: '' } };
    for (const seed of [1, 2, 3, 4, 5]) {
      const id = `48038-${head.slice(0, 12)}-s${seed}-${scene}`;
      const measured = seed === ctx.seed ? summary : await runSimWorldsAtHead(repo, head, { worldId: 'supervisors', seed, engine: 'both', only: scene,
        stateRoot: runRoot, runId: id, expectBaseFile: null, isolate: 'inline' });
      if (measured.sourceHead !== head) return { ok: false, reason: 'source head mismatch', diff: `Expected original head ${head}, measured ${measured.sourceHead ?? 'none'} for seed ${seed}` };
      const published = publishSimReceipt(measured.summaryPath, id, intakePolicy);
      const received = readSimSummaries(intakePolicy).find(entry => entry.runId === id);
      const accepted = received && passingSimSeed(JSON.stringify(received.summary), { runId: id, head, seed, world: 'supervisors', scene }, intakePolicy);
      ctx.recorder.event('liaison.receipt.intake', { seed, published, accepted: !!accepted });
      if (!accepted) return { ok: false, reason: 'intake receipt missing or invalid', diff: `Expected published two-engine receipt for ${head} seed ${seed}; observed ${JSON.stringify({ published, received: !!received, sourceHead: received?.summary.sourceHead })}` };
    }
    const unchanged = git(repo, 'rev-parse', 'HEAD') === later && git(repo, 'rev-parse', 'HEAD^') === head;
    ctx.recorder.event('liaison.fixture.history', { original: head, later, unchanged });
    if (!unchanged) return { ok: false, reason: 'fixture history changed', diff: `Original ${head}, later ${later}` };
    return { ok: true };
  },
}];
