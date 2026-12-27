import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveDeskStore } from '../../../kit/gate-desk/live.js';
import { emptyOutOfTrainState, outOfTrainTick, parseOutOfTrainPolicy } from '../../../kit/out-of-train-merge/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentPorts } from '../../../loop-agent/runtime.js';
import { createObligationBody, liveObligationDeps } from '../../../loop-agent/v3/obligation-kind.js';
import { liveOutOfTrainDoors, OUT_OF_TRAIN_POLICY_PATH } from '../../../loop-agent/v3/out-of-train-merge-door.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MIN = 60_000;

const git = (repo: string, args: string[], env: Record<string, string> = {}) => {
  const r = spawnSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'sim',
      GIT_AUTHOR_EMAIL: 'sim@example.invalid',
      GIT_COMMITTER_NAME: 'sim',
      GIT_COMMITTER_EMAIL: 'sim@example.invalid',
      ...env,
    },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-MAIN-OUT-OF-TRAIN-MERGE-DETECT',
  title: 'Direct push without PR number triggers ratchet recheck and retries on recheck failure',
  async run(ctx) {
    const { policy } = parseOutOfTrainPolicy(readFileSync(OUT_OF_TRAIN_POLICY_PATH, 'utf8'));
    if (!policy) return simWorldFailure('policy-refused', 'out-of-train-merge policy refused');
    const root = ctx.universeRoot;
    const repo = join(root, 'repo');
    const stateRoot = join(root, 'state');
    const lg = join(stateRoot, 'land-graph');
    mkdirSync(repo, { recursive: true });
    mkdirSync(lg, { recursive: true });

    const T0 = Date.parse('2026-12-25T00:00:00Z');
    git(repo, ['init', '-q', '-b', 'main']);
    const land = (subject: string, dateMs: number) => {
      writeFileSync(join(repo, 'f.txt'), `${subject}\n`);
      git(repo, ['add', '.']);
      const date = `@${Math.floor(dateMs / 1000)} +0000`;
      git(repo, ['commit', '-q', '-m', subject], { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date });
      git(repo, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
      return git(repo, ['rev-parse', 'HEAD']);
    };
    const ledgerRow = (pr: number) => `${JSON.stringify({ at: new Date(T0).toISOString(), mode: 'live', pr, head: 'a'.repeat(40), event: 'landed' })}\n`;
    writeFileSync(join(lg, 'ledger.jsonl'), ledgerRow(101));
    writeFileSync(join(lg, 'train.jsonl'), '');

    const card = loadCard(policy.carrier);
    mkdirSync(agentHome(stateRoot, card.id), { recursive: true });
    const mails: { key: string; to: string; body: string }[] = [];
    const keys = new Set<string>();
    const post = (key: string, to: string, body: string) => {
      if (keys.has(key)) return null;
      keys.add(key);
      mails.push({ key, to, body });
      return mails.length;
    };

    const prevRepo = process.env.ELANOUS_REPO;
    process.env.ELANOUS_REPO = repo;
    try {
      const body = createObligationBody({ stateRoot, card }, { ...liveObligationDeps({ stateRoot, card }), post });
      const ports: AgentPorts = { memory: fileAgentMemory(stateRoot, card.id, card.supervisor), post, beat: () => {} };
      const tick = async (min: number) => { await supervisorTick(card, body, ports, new Date(T0 + min * MIN)); };
      const alerts = () => mails.filter(m => m.key.startsWith('out-of-train:'));
      const jobs = () => liveDeskStore(stateRoot).list().filter(j => j.kind === 'pregate-light').map(j => `${j.params.pr}@${j.params.head}`);

      // 1. In-train merge on initial lookback produces 0 alerts and 0 re-gate jobs.
      land('feat: through the train (#101)', T0 - 120 * MIN);
      await tick(0);
      if (alerts().length !== 0 || jobs().length !== 0) {
        return simWorldFailure('in-train-false-positive', `expected 0 alerts/jobs for in-train, got alerts=${alerts().length} jobs=${jobs().length}`);
      }

      // 2. Direct push (no PR) and out-of-graph gh pr merge arrive; inside grace they stay pending.
      const direct = land('hotfix: direct push onto main', T0);
      const outOfGraph = land('fix: merged by gh pr merge (#103)', T0);
      await tick(1);
      if (alerts().length !== 0 || jobs().length !== 0) {
        return simWorldFailure('alerted-inside-grace', `expected 0 alerts/jobs inside grace, got alerts=${alerts().length} jobs=${jobs().length}`);
      }

      // 3. After grace: both raise alerts to TRAIN-MANAGER and both request pregate-light ratchet rechecks.
      await tick(1 + policy.graceMin + 1);
      const alertKeys = alerts().map(m => m.key.replace('out-of-train:', '')).sort();
      if (JSON.stringify(alertKeys) !== JSON.stringify([direct, outOfGraph].sort())) {
        return simWorldFailure('missing-alerts', `alerts=${JSON.stringify(alertKeys)} want [${direct}, ${outOfGraph}]`);
      }
      if (alerts().some(m => m.to !== 'TRAIN-MANAGER')) {
        return simWorldFailure('wrong-alert-recipient', `alert recipients=${alerts().map(m => m.to).join(',')}`);
      }
      const expectedJobs = [`0@${direct}`, `103@${outOfGraph}`].sort();
      if (JSON.stringify(jobs().sort()) !== JSON.stringify(expectedJobs)) {
        return simWorldFailure('missing-recheck-job', `recheck jobs=${JSON.stringify(jobs())} want ${JSON.stringify(expectedJobs)}`);
      }
      const directBody = alerts().find(m => m.key.endsWith(direct))!.body;
      if (directBody.includes('skipped(no-pr') || !directBody.includes('pregate-light ')) {
        return simWorldFailure('direct-recheck-skipped', `direct alert body=${directBody}`);
      }

      // 4. Subsequent tick does not duplicate alerts or re-gate jobs.
      await tick(1 + policy.graceMin + 2);
      if (alerts().length !== 2 || jobs().length !== 2) {
        return simWorldFailure('duplicate-act', `alerts=${alerts().length} jobs=${jobs().length}`);
      }

      // 5. Failed recheck for a direct push (no PR) keeps it pending and retries on the next tick without duplicating the alert.
      const retryHome = join(root, 'retry-home');
      mkdirSync(retryHome, { recursive: true });
      const retrySha = 'b'.repeat(40);
      const retrySeen = new Set<string>();
      let failOnce = true;
      let retryState = emptyOutOfTrainState();
      const retryDoors = {
        ...liveOutOfTrainDoors({
          stateRoot,
          home: retryHome,
          git: (args: string[]) => args[0] === 'rev-parse'
            ? { ok: true as const, lines: [retrySha] }
            : { ok: true as const, lines: [`${retrySha}\t${Math.floor(T0 / 1000)}\tdirect retry push`] },
          post: (k: string) => {
            if (retrySeen.has(k)) return null;
            retrySeen.add(k);
            return retrySeen.size;
          },
          recheck: () => failOnce ? (failOnce = false, { ok: false as const, why: 'desk-down' }) : { ok: true as const, job: 'pregate-light-retry' },
        }),
        readState: () => structuredClone(retryState),
        writeState: (s: typeof retryState) => { retryState = structuredClone(s); return null; },
      };
      outOfTrainTick(policy, retryDoors, T0);
      const firstTry = outOfTrainTick(policy, retryDoors, T0 + (policy.graceMin + 1) * MIN);
      if (firstTry.acts[0]?.done !== false || retryState.done.includes(retrySha)) {
        return simWorldFailure('marked-done-on-recheck-fail', `firstTry=${JSON.stringify(firstTry.acts)} done=${JSON.stringify(retryState.done)}`);
      }
      const secondTry = outOfTrainTick(policy, retryDoors, T0 + (policy.graceMin + 2) * MIN);
      if (secondTry.acts[0]?.done !== true || secondTry.acts[0]?.alert !== 'dup' || !retryState.done.includes(retrySha)) {
        return simWorldFailure('retry-did-not-complete', `secondTry=${JSON.stringify(secondTry.acts)} done=${JSON.stringify(retryState.done)}`);
      }

      ctx.recorder.event('land.promise-kept-main-out-of-train-merge-detect', {
        alerted: alerts().length,
        regated: jobs().length,
        directRecheckJob: true,
        retryOnRecheckFail: true,
      });
      ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: 4, timeMs: (policy.graceMin + 2) * MIN });
      return { ok: true };
    } finally {
      if (prevRepo === undefined) delete process.env.ELANOUS_REPO;
      else process.env.ELANOUS_REPO = prevRepo;
    }
  },
}];
