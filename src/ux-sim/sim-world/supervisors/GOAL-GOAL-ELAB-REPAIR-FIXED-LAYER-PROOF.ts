import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { runArrivalElaboration } from '../../../self-implement/goal-elaborate.js';
import { createChildHarnessFleetDriver, realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet-policy.js';
import type { SimWorldScenario } from '../types.js';

const id = 'GOAL-GOAL-ELAB-REPAIR-FIXED-LAYER-PROOF';
const proof = { kind: 'sim', ref: 'supervisors/REPAIR-RECEIPT', status: 'new' } as const;
const goal = 'Goal: repair the stale receipt only.\n\n' + contractDocumentBlock({
  contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: 'Refresh the receipt', security4: 'none', proof }],
  edges: [{ id: 'E1', case: 'Reject stale heads', expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'Replay the repair', proof }],
});

async function check(goalFile: string, extra: boolean) {
  const requirements = ['Merge origin/main when behind. If main already has the change, commit the C1/E1/U1 proof scene.',
    ...(extra ? ['Refactor the unrelated scheduler'] : [])];
  const events: Record<string, unknown>[] = [];
  const result = await runArrivalElaboration({ goal: goalFile, prompt: 'round zero', fileExists: () => false,
    observe: (_, data) => events.push(data),
    callLLM: async ({ prompt, systemPrompt }) => {
      if (systemPrompt?.includes('elaborate')) return JSON.stringify({ files: [proof.ref], newFiles: [], requirements,
        firstTest: { path: proof.ref, name: 'receipt', redReason: 'stale head' }, stage: 'integration', level: 'L2' });
      // Only the evidence before the card counts. The card cannot supply its own authority.
      const [fixed, card] = prompt.split('### 카드');
      const missing = ['merge origin/main here and commit', 'commit a proof scene or test', 'same-head GREEN receipt',
        'Refresh the receipt', 'Reject stale heads', 'Replay the repair', proof.ref].filter(s => !fixed?.includes(s));
      if (card?.includes('unrelated scheduler') && !fixed?.includes('unrelated scheduler')) missing.push('scheduler');
      return JSON.stringify({ consistent: !missing.length, violations: missing.map(text => ({ kind: 'scope', text })) });
    } });
  assert.equal(result.parked, extra, result.detail);
  if (extra) {
    assert.match(result.detail!, /goal-elaboration-scope-conflict.*scheduler/);
    assert.equal(events.at(-1)?.attempts, 2);
  } else {
    assert.equal(events.at(-1)?.judge, 'llm');
    assert.equal(events.at(-1)?.attempts, 1);
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Repair scope includes the capsule instructions and proof rows',
  async run(ctx) {
    const repo = mkdtempSync(join(ctx.universeRoot, 'repair-'));
    const git = (...args: string[]) => {
      const result = Bun.spawnSync(['git', '-C', repo, ...args], { env: {
        ...process.env, GIT_AUTHOR_NAME: 'Sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid',
        GIT_COMMITTER_NAME: 'Sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid',
      } });
      assert.equal(result.exitCode, 0, result.stderr.toString());
      return result.stdout.toString().trim();
    };
    git('init', '-q');
    git('commit', '-q', '--allow-empty', '-m', 'base');
    const base = git('rev-parse', 'HEAD');
    git('commit', '-q', '--allow-empty', '-m', 'repair');
    const head = git('rev-parse', 'HEAD');
    const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
    const brainEnv = { ELANOUS_LLM_MODEL: 'agy:fixture', ELANOUS_LLM_PROVIDER: 'auto' };
    let feature = '';
    const driver = createChildHarnessFleetDriver({
      prHead: pr => ({ branch: 'test/repair', head, base, state: pr === 1 ? 'OPEN' : 'CLOSED', crossRepository: false }),
      git: realChildHarnessHost.git,
      start(argv, _, env) {
        assert.equal(env.ELANOUS_LLM_MODEL, brainEnv.ELANOUS_LLM_MODEL);
        feature = readFileSync(argv[argv.indexOf('--feature-file') + 1]!, 'utf8');
        const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => true });
        setTimeout(() => {
          child.stdout.emit('data', Buffer.from('{"stage":"worktree-completed","ok":true,"runId":"fixture"}\n'));
          child.emit('close', 0);
        }, 2);
        return child as unknown as ChildProcess;
      },
      rssBytes: () => null, prExists: () => true, openDraftPr: () => assert.fail('unexpected draft'),
    }, { afterDone: null, shipToHqPolicy: null });
    const launch = (repairPr: number) => driver.spawn({ goal, owner: 'sim', params: { repo, repairPr, brainEnv, goalId: id } }, policy, () => {});
    await assert.rejects(async () => launch(2), /is CLOSED/);
    assert.equal(feature, '');
    const child = await launch(1);
    await driver.cleanup!(child.ref, policy);
    await check(feature, false);
    await check(feature, true);
    ctx.recorder.event('repair-scope', { closed: 'refused', proof: 'accepted', refactor: 'scope-conflict' });
    return { ok: true };
  },
}];
