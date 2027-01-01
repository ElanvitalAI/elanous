import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { liveReviewHoldFor } from '../../../cli/land-graph-cli.js';
import { localGitLatestPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { appendLedger, landOne, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { createGreenIntake } from '../../../land-graph/train/green-intake.js';
import { liveGreenSource, resolveCars, type LivePaths } from '../../../land-graph/train/live.js';
import { fileQueueStore, parseQueue } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-ADMIT-MODEL-FAIL-HELD',
  title: 'Landing holds a demoted core failure despite a green receipt',
  async run(ctx) {
    const stateRoot = ctx.universeRoot;
    const repo = join(stateRoot, 'repo');
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
    const commit = (name: string) => {
      writeFileSync(join(repo, 'example.ts'), name);
      git('add', 'example.ts');
      git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', name);
      return git('rev-parse', 'HEAD');
    };
    git('init', '-q');
    const mainSha = commit('base');
    git('update-ref', 'refs/remotes/origin/main', mainSha);
    let head = commit('broken');
    // The clean PR has a commit of its own beside it (not on top): two PRs with one head read as a stack, and a stacked PR waits for its base.
    git('checkout', '-q', '-b', 'clean', mainSha); writeFileSync(join(repo, 'other.ts'), 'clean'); git('add', 'other.ts');
    git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'clean'); const cleanHead = git('rev-parse', 'HEAD'); git('checkout', '-q', head);
    const headOf = (n: number) => n === 46749 ? cleanHead : head;
    const paths: LivePaths = { stateRoot, repo, seatState: stateRoot, tools: repo, ledgerFile: join(stateRoot, 'train.jsonl'),
      landLock: join(stateRoot, 'land.lock'), predictorFile: join(stateRoot, 'predictor.json'), knowhowFile: join(stateRoot, 'knowhow.md') };
    const snapshot = localGitLatestPath(stateRoot, { slug: null, cwd: repo });
    mkdirSync(dirname(snapshot), { recursive: true });
    const reviews = join(stateRoot, 'review-results');
    mkdirSync(reviews, { recursive: true });
    const gate = liveReviewHoldFor(stateRoot, stateRoot, repo);
    const prs = [46748, 46749];
    const pr = (number: number): PrInfo => ({ number, head: headOf(number), title: 'Fixture', author: 'sim', state: 'OPEN', draft: false, base: 'main', files: ['example.ts'] });
    const source = liveGreenSource(paths, {
      listPrs: async () => prs.map(pr), prNow: async n => pr(n), heads: ns => new Map(ns.map(n => [n, headOf(n)])), head: () => head,
      view: (n: number) => ({ ok: true, stdout: Buffer.from(JSON.stringify({ head: { sha: headOf(Number(n)) }, state: 'open', draft: false })) }),
    }, { NODE_ENV: 'test', ELANOUS_STATE_DIR: stateRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_PREGATE_GREEN_DIR: join(stateRoot, 'green') });
    const dir = (n: number) => join(source.dir, `${n}-${headOf(n).slice(0, 12)}-sim`);
    const queueFile = join(stateRoot, 'lane.queue');
    writeFileSync(queueFile, '');
    const queue = fileQueueStore(queueFile);
    const rows: Record<string, unknown>[] = [];
    const intake = createGreenIntake({ ...source, queue, ledger: r => rows.push(r), ledgerFile: paths.ledgerFile },
      { cap: 3, windowMs: 3600000, tickMs: 1000 });
    const merged: number[] = [];
    const deps: LandDeps = {
      stateRoot, mode: 'live', slots: 1, now: () => new Date(), listPrs: async () => prs.map(pr), prNow: async n => pr(n),
      receipt: n => ({ head: headOf(n), dir: dir(n), host: 'sim', focused: ['example.test.ts'], rawDir: stateRoot }),
      reviewHold: (p, r) => gate.admission(p, r?.dir ?? null, null),
      olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      land: async p => { merged.push(p.number); return { rc: 0, text: 'merged' }; }, post: () => {}, record: () => {},
    };
    const reviewFile = (n: number) => `pr-${n}-${headOf(n).slice(0, 12)}.json`;
    const text = 'Concurrent writes lose the saved record';
    const r1Eval = { v: 1, head, core: [], edges: [{ text, source: 'should', cls: 'core', rule: 'core#4.2', disposition: 'scene' }] };
    for (const repaired of [false, true]) {
      if (repaired) { head = commit('fixed'); prs.pop(); }
      const now = Date.now();
      writeFileSync(snapshot, JSON.stringify({ v: 1, slug: null, repo, mainRef: 'refs/remotes/origin/main', mainSha,
        prRefPrefix: 'refs/remotes/origin/pr', prHeads: Object.fromEntries(prs.map(n => [n, headOf(n)])),
        lastOkAt: now, lastTryAt: now, lastError: null, lastFailure: null, lastRecovery: null, refreshes: 1, failures: 0 }));
      for (const n of prs) {
        // TRAIN-BOARD-RATCHETLESS-RECEIPT (#53515): a light GREEN boards only with its ratchet step on the receipt.
        const receipt = { pr: n, head: headOf(n), host: 'sim', status: 'LIGHT_PASS_NOT_FULL_GATE', mode: 'light', steps: [{ name: 'diff-check', exit: 0 }, { name: 'ratchet', exit: 0 }], security: { status: 'OK', candidates: [] } };
        writePregateReceipt(dir(n), receipt, receipt);
        const finding = n === 46748 ? text : 'Polish documentation';
        writeFileSync(join(reviews, reviewFile(n)), JSON.stringify({
          pr: n, headCommit: headOf(n), reviewed: true, model: 'acp:claude/opus', respondedModel: 'opus[1m]',
          at: repaired ? '2026-12-16T01:30:00Z' : '2026-12-16T01:20:00Z',
          verdict: repaired ? 'pass' : 'warn', modelVerdict: repaired ? 'pass' : n === 46748 ? 'fail' : 'warn',
          ...(n === 46748 ? { r1Eval } : {}), securityFindings: [], mustFix: [], shouldFix: repaired ? [] : [finding],
          findings: repaired ? [] : [{ class: 'edge', text: finding }], coreClear: true,
        }));
      }
      await intake.sweep();
      const queued = parseQueue(queue.snapshot()).map(q => q.pr);
      const train = await resolveCars(prs, paths, deps);
      const boarded = train.cars.map(c => c.pr);
      for (const n of prs) {
        appendLedger(stateRoot, { event: 'landing', at: new Date().toISOString(), mode: 'live', pr: n, head: headOf(n) });
        const single = await landOne(deps, n, headOf(n), { why: 'sim' });
        appendLedger(stateRoot, { event: single.rc === 0 ? 'landed' : 'refused', at: new Date().toISOString(), mode: 'live', pr: n, head: headOf(n) });
        ctx.recorder.event('landing', { n, repaired, queued, boarded, single, rows, skipped: train.skipped });
        if (n === 46748 && !repaired) {
          const reasons = [rows.find(r => r.pr === 46748 && r.why === 'review-fail')?.review, train.skipped.find(s => s.pr === 46748 && s.hold)?.why, single.text];
          if (queued.includes(n) || boarded.includes(n) || merged.includes(n) || single.rc !== 97 ||
              !reasons.every(r => typeof r === 'string' && r.includes('Concurrent writes lose the saved record') && r.includes(reviewFile(46748))))
            return { ok: false, diff: JSON.stringify({ queued, boarded, merged, reasons, rows }) };
        } else if (!queued.includes(n) || !boarded.includes(n) || single.rc !== 0 || !merged.includes(n)) {
          return { ok: false, diff: JSON.stringify({ n, repaired, queued, boarded, single, rows, skipped: train.skipped }) };
        }
      }
    }
    return { ok: true };
  },
}];
