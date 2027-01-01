import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decideReviewer, loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import { liveReviewIo } from '../../../kit/stage-ledger/review-live.js';
import { dispatchTrainReview } from '../../../land-graph/train/review-dispatch.js';
import { livePaths } from '../../../land-graph/train/live.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { createReviewLoopBody, liveReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { acquireLease, cellWriterLeasePath, fileLeaseStore } from '../../../nexus/cell-writer-lease.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-8EE5842256D7B602F050-REST-REMAINING',
  title: 'Reviews launch in the requested checkout without a launcher repository',
  async run(ctx) {
    const previousRepo = process.env.GH_REPO;
    const previousSlots = process.env.ELANOUS_REVIEW_SLOT_ROOT;
    const checks: string[] = [];
    try {
      delete process.env.GH_REPO;
      for (const source of ['train', 'default'] as const) {
        const root = join(ctx.universeRoot, `checkout-${source}`);
        const stateRoot = join(root, 'state');
        const fakeRepo = join(root, 'default-repo');
        const trainRepo = join(root, 'train-repo');
        const slotRoot = join(root, 'slots');
        for (const dir of [join(stateRoot, 'land-graph'), fakeRepo, slotRoot]) mkdirSync(dir, { recursive: true });
        process.env.ELANOUS_REVIEW_SLOT_ROOT = slotRoot;
        const head = 'abcdef1234567890abcdef1234567890abcdef12';
        const store = fileLeaseStore(cellWriterLeasePath(stateRoot));
        store.append({ cell: 'JUD-LOOP-KINGDOM', version: '0.4.2', seat: 'TC', worktree: fakeRepo, head,
          startedAt: '2026-12-01T00:00:00.000Z', endedAt: null, lastReceiptAt: null, lastReceipt: null,
          assignment: { worker: 'test-worker', brain: 'gemini', host: 'test-host', door: 'door' } });
        writeFileSync(join(stateRoot, 'land-graph', 'ledger.jsonl'), `${JSON.stringify({ event: 'decision', at: '2026-12-01T03:00:00.000Z', pr: 41197, head, cls: 'review-required' })}\n`);
        if (source === 'train') {
          execFileSync('git', ['init', '-q', trainRepo]);
          execFileSync('git', ['-C', trainRepo, 'remote', 'add', 'origin', 'https://github.com/acme/train-repo.git']);
          const result = dispatchTrainReview(liveReviewIo(stateRoot), 41197, head, new Date('2026-12-01T03:01:00.000Z'), { trainRepo: livePaths({ NODE_ENV: 'test', LAND_TRAIN_REPO: trainRepo }).repo });
          if (result.state !== 'asked') checks.push(`train dispatch: ${result.state}`);
        }
        const lease = acquireLease(store, { cell: 'JUD-LOOP-KINGDOM', version: 'fixture', seat: 'HAND-AGY-3', worktree: '', head, nowMs: 0,
          assignment: { worker: 'HAND-AGY-3', brain: 'gemini', host: null, door: 'fleet-spawn' } });
        if (!lease.ok) checks.push(`${source}: lease refused`);
        const card = loadCard('review-loop');
        const calls: Array<{ cwd?: string; ghRepo?: string; args: readonly string[] }> = [];
        const ghCalls: Array<{ cwd?: string; ghRepo?: string }> = [];
        const live = liveReviewLoopDeps({ stateRoot, card }, {
          resolveRepo: () => ({ root: fakeRepo, slug: 'acme/demo-repo' }),
          runGh: (args, opts) => {
            ghCalls.push({ cwd: opts?.cwd, ghRepo: opts?.env?.GH_REPO });
            return { ok: true, stdout: JSON.stringify(args[1]?.includes('/commits?')
              ? [{ commit: { message: 'feat: jud kingdom' } }]
              : { head: { ref: 'hand-agy-3/jud-loop-kingdom', sha: head }, title: 'feat: jud kingdom', body: '' }) };
          },
          spawnReview: (args, opts) => { calls.push({ args, cwd: opts.cwd, ghRepo: opts.env.GH_REPO }); return { pid: 99123, unref: () => {} }; },
        });
        const expectedRoot = source === 'train' ? trainRepo : fakeRepo;
        const expectedSlug = source === 'train' ? 'acme/train-repo' : 'acme/demo-repo';
        const families = live.authorFamilies?.(41197, head, source === 'train' ? trainRepo : undefined);
        const policy = loadReviewMixPolicy();
        const deps = { ...live, decide: (pr: number, authorFamilies?: readonly string[]) => decideReviewer({ pr, policy,
          ...(authorFamilies === undefined ? {} : { authorFamilies }), signals: { codexLevel: 'L0', grokUsable: true, weeklyUsableAt: () => true,
            geminiBlocked: null, claude: { account: 'sim-a', home: '/sim/claude-a', looked: [], unmeasured: false } } }) };
        const body = createReviewLoopBody({ stateRoot, card }, deps);
        const { report } = await supervisorTick(card, body, { memory: fileAgentMemory(stateRoot, 'review-loop', card.supervisor), post: () => 1, beat: () => {} }, new Date('2026-12-01T03:05:00.000Z'));
        if (JSON.stringify(families) !== '["gemini"]' || ghCalls.length !== 2 || ghCalls.some(c => c.cwd !== expectedRoot || c.ghRepo !== expectedSlug)) checks.push(`${source}: author lookup ${JSON.stringify({ families, ghCalls })}`);
        if (report.subjects !== 1 || report.planned !== 1 || report.acted.length !== 1 || calls.length !== 1 || calls[0]?.cwd !== expectedRoot || calls[0]?.ghRepo !== expectedSlug || calls[0]?.args.slice(0, 3).join(' ') !== 'self review 41197' || calls[0]?.args.join(' ').includes('gemini-acp')) checks.push(`${source}: launch ${JSON.stringify({ report, calls })}`);
        ctx.recorder.event('review.checkout', { source, families, ghCalls, report, calls });
      }
      return checks.length ? { ok: false, diff: checks.join('\n') } : { ok: true };
    } finally {
      if (previousRepo === undefined) delete process.env.GH_REPO; else process.env.GH_REPO = previousRepo;
      if (previousSlots === undefined) delete process.env.ELANOUS_REVIEW_SLOT_ROOT; else process.env.ELANOUS_REVIEW_SLOT_ROOT = previousSlots;
    }
  },
}];
