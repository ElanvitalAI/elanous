import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { contractFromCard, parseGoalContract, type GoalContract } from '../../../kit/goal-contract/index.js';
import { lintStage } from '../../../kit/principles-lint/index.js';
import { Command } from 'commander';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import type { SimWorldScenario } from '../types.js';

const proof = { kind: 'sim', ref: 'supervisors/CONTRACT-SIM-EDGE-UNIVERSE', status: 'exists' } as const;
const contract: GoalContract = {
  contract: 'goal-contract@1',
  sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: 'Code cell writes require a synthetic event', security4: 'none', proof }],
  edges: [{ id: 'E1', case: 'Unrelated scene', expect: 'fixed', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'Submit a cell to the release checklist', proof }],
};
const fail = (diff: string) => ({ ok: false as const, reason: 'contract-sim-edge-universe', diff });

function checkLookalikeScene() {
  const misleading = parseGoalContract({ ...contract, universe: undefined, edges: [], edges_none_reason: 'Documentation only',
    core: [{ ...contract.core[0], proof: { ...proof, ref: 'supervisors/FOO-LINK-MAP' } }] });
  for (const targetPaths of [['src/kit/goal-contract/index.ts'], ['docs/_index.md']]) {
    const report = lintStage('launch', { id: 'MISLEADING', subject: 'goal', targetPaths, evidenceTags: [], contract: misleading });
    if (!report.lines.some(line => line.includes('Incomplete contract: edges, universe'))) return fail(report.lines.join('\n'));
  }
  return { ok: true as const };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CONTRACT-SIM-EDGE-UNIVERSE',
  title: 'Code cell registration requires a sim device, edges and a synthetic event',
  async run(ctx) {
    const check = (stage: 'goal' | 'launch', value: GoalContract) => lintStage(stage, {
      id: 'CODE', subject: 'goal', evidenceTags: [], targetPaths: ['src/kit/goal-contract/index.ts'],
      contract: parseGoalContract(value),
    });
    for (const stage of ['goal', 'launch'] as const) {
      for (const [slot, value] of [['sim', { ...contract, sim: undefined }], ['edges', { ...contract, edges: [] }],
        ['universe', { ...contract, universe: undefined }]] satisfies [string, GoalContract][]) {
        const result = check(stage, value);
        if (!result.lines.some(line => line.includes(`Incomplete contract: ${slot}`) && line.includes('Inject a synthetic event'))) return fail(result.lines.join('\n'));
      }
    }
    const unrelated = { ...contract, core: [{ ...contract.core[0]!, proof: { ...proof, ref: 'supervisors/SUP-DSP' } }] };
    if (!check('goal', unrelated).lines.some(line => line.includes('scene must import a targeted entry point'))) return fail('Unrelated scene accepted');
    const complete = check('goal', contract);
    if (complete.findings.some(row => row.level === 'refuse')) return fail(complete.lines.join('\n'));
    const docs = parseGoalContract({ contract: 'goal-contract@1', edges_none_reason: 'Documentation only',
      core: [{ ...contract.core[0], proof: { ...proof, ref: 'supervisors/CONTRACT-DOCS-LINK' } }] });
    for (const [path, shouldRefuse] of [['docs/_index.md', false], ['src/kit/goal-contract/index.ts', true]] as const) {
      const report = lintStage('launch', { id: 'DOCS', subject: 'goal', targetPaths: [path], evidenceTags: [], contract: docs });
      if (report.findings.some(row => row.level === 'refuse') !== shouldRefuse) return fail(report.lines.join('\n'));
    }
    const mixed = lintStage('launch', {
      id: 'MIXED', subject: 'goal', targetPaths: ['docs/_index.md'], goalText: 'Changed files: package.json',
      evidenceTags: [], contract: docs,
    });
    if (!mixed.lines.some(line => line.includes('Incomplete contract: sim, edges, universe'))) return fail(mixed.lines.join('\n'));
    const lookalike = checkLookalikeScene();
    if (!lookalike.ok) return lookalike;
    // #43818 review: every targeted source needs a scene that imports it (one scene covering the first target is not enough)
    const twoTargets = lintStage('launch', { id: 'TWO', subject: 'goal', evidenceTags: [], contract: parseGoalContract(contract),
      targetPaths: ['src/kit/goal-contract/index.ts', 'src/worker/fleet-batch.ts'] });
    if (!twoTargets.lines.some(line => line.includes('No sim scene imports src/worker/fleet-batch.ts'))) return fail(twoTargets.lines.join('\n'));
    // #43818 review r2: a declared directory and a src/ux-sim source are targets too — an unrelated scene covers neither
    for (const target of ['src/kit/goal-contract/', 'src/ux-sim/sim-world/supervisors/goal-contract-door.ts']) {
      const off = lintStage('launch', { id: 'DIR', subject: 'goal', evidenceTags: [], contract: parseGoalContract(unrelated), targetPaths: [target] });
      if (!off.lines.some(line => line.includes('scene must import a targeted entry point'))) return fail(`${target}: unrelated scene accepted\n${off.lines.join('\n')}`);
    }
    // #43818 r4: a test proof whose command runs another file than its checked ref is refused
    const mismatch = parseGoalContract({ ...contract, core: [{ ...contract.core[0]!, proof: { kind: 'test', ref: 'src/kit/goal-contract/index.test.ts', command: 'bun test src/kit/principles-lint/index.test.ts', status: 'exists' } }] });
    const mm = lintStage('launch', { id: 'MISMATCH', subject: 'goal', evidenceTags: [], contract: mismatch, targetPaths: ['src/kit/goal-contract/index.ts'] });
    if (!mm.lines.some(line => line.includes('C1 proof command does not run src/kit/goal-contract/index.test.ts'))) return fail(`mismatched command accepted\n${mm.lines.join('\n')}`);
    const dirOk = lintStage('launch', { id: 'DIR', subject: 'goal', evidenceTags: [], contract: parseGoalContract(contract), targetPaths: ['src/kit/goal-contract/'] });
    if (dirOk.lines.some(line => line.includes('scene must import') || line.includes('No sim scene imports'))) return fail(dirOk.lines.join('\n'));
    // …an explicit fake entry point (#43788 fake actor · #43785 stub) is refused at the door
    for (const driver of ['stub', 'fake-actor']) {
      const faked = parseGoalContract({ ...contract, core: [{ ...contract.core[0]!, proof: { ...proof, driver } }] });
      const report = lintStage('launch', { id: 'FAKE', subject: 'goal', evidenceTags: [], targetPaths: ['src/kit/goal-contract/index.ts'], contract: faked });
      if (!report.lines.some(line => line.includes(`scene driver ${driver} is not a real entry point`))) return fail(report.lines.join('\n'));
    }
    // …and `--repo` judges scenes against the target repo's packs, not this checkout's
    mkdirSync(join(ctx.universeRoot, 'src/ux-sim/worlds'), { recursive: true }); // a repo with a pack tree that lacks the scene
    const otherRepo = lintStage('launch', { id: 'OTHER', subject: 'goal', evidenceTags: [], targetPaths: ['src/kit/goal-contract/index.ts'],
      contract: parseGoalContract(contract), repoRoot: ctx.universeRoot });
    if (!otherRepo.lines.some(line => line.includes('proof unavailable: supervisors/CONTRACT-SIM-EDGE-UNIVERSE'))) return fail(otherRepo.lines.join('\n'));
    const legacy = contractFromCard({ doneCriterion: 'Done', doneProof: { universe: 'test', command: 'bun test' } });
    if (!('value' in legacy) || !legacy.legacy || !legacy.incomplete?.includes('universe')) return fail('Legacy promotion lost its incomplete status');

    const file = join(ctx.universeRoot, 'contract.json');
    const override = getElanousConfigDirOverride();
    try {
      setElanousConfigDir(ctx.universeRoot, 'programmatic');
      const { registerReleaseCommands } = await import('../../../cli/release-cli.js');
      const release = new Command().exitOverride();
      registerReleaseCommands(release);
      const add = () => release.parseAsync(['release', 'checklist', '--version', '9.9.9',
        'add', 'CODE', 'A test code cell', '--kind', 'code', '--contract', file], { from: 'user' });
      writeFileSync(file, JSON.stringify({ ...contract, universe: undefined }));
      let output = '';
      try { await add(); } catch (error) { output = String(error); }
      if (!output.includes('Incomplete contract: universe') || !output.includes('Inject a synthetic event')) return fail(output);
      writeFileSync(file, JSON.stringify(contract));
      await add();
    } finally {
      resetElanousConfigDir();
      if (override) setElanousConfigDir(override, 'programmatic');
    }
    ctx.recorder.event('contract-sim-edge-universe', { incompleteRefused: true, unrelatedSceneRefused: true, completeStored: true });
    return { ok: true };
  },
}, {
  id: 'FOO-LINK-MAP',
  title: 'A lookalike scene cannot exempt incomplete contracts',
  async run() { return checkLookalikeScene(); },
}, {
  id: 'CONTRACT-DOCS-LINK',
  title: 'Documentation map links to the authoring manual',
  async run() {
    const root = resolve(import.meta.dir, '../../../..');
    const manual = 'manual/MANUAL-session-start-checklist-2026-07-28.md';
    const index = readFileSync(join(root, 'docs/_index.md'), 'utf8');
    return index.includes(manual) && readFileSync(join(root, 'docs', manual), 'utf8').length
      ? { ok: true } : fail('Goal authoring manual missing from the docs map');
  },
}];
