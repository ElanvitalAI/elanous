import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LandDeps, PrInfo } from '../../../land-graph/land-graph.js';
import { createReviewIndex, loadReviewHoldPolicy, readReviewWaivers, reviewAdmission } from '../../../land-graph/review-hold.js';
import { boardingEnvelope, type LivePaths } from '../../../land-graph/train/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FAST-LANE-REVIEW-FAIL-BLOCKS',
  title: 'A fast-lane car with a core review failure cannot board',
  async run(ctx) {
    const root = ctx.universeRoot;
    const repo = join(root, 'repo');
    const stateRoot = join(root, 'state');
    const config = join(root, 'config');
    mkdirSync(repo, { recursive: true });
    mkdirSync(join(config, 'review-results'), { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args], { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q');
    git('commit', '-qm', 'main', '--allow-empty');
    git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
    mkdirSync(join(repo, 'docs'), { recursive: true });
    writeFileSync(join(repo, 'docs/change.md'), 'change\n');
    git('add', 'docs/change.md');
    git('commit', '-qm', 'change');
    const head = git('rev-parse', 'HEAD');
    const pr: PrInfo = { number: 45922, head, base: 'main', draft: false, state: 'OPEN', title: 'Sim', author: 'sim', files: ['docs/change.md'] };
    const paths: LivePaths = { stateRoot, seatState: stateRoot, repo, tools: repo, ledgerFile: join(root, 'train.jsonl'), landLock: join(root, 'land.lock'), predictorFile: join(root, 'predictor.json'), knowhowFile: join(root, 'knowhow.md') };
    const policy = loadReviewHoldPolicy();
    const now = Date.parse('2026-12-14T22:57:00Z');
    const deps = {
      stateRoot, now: () => new Date(now),
      receipt: () => ({ dir: join(root, 'green') }),
      reviewHold: (p: PrInfo) => reviewAdmission({ pr: p.number, head: p.head, title: p.title, labels: [], files: p.files, landHold: null,
        pregateSecurity: { status: 'PASS', candidates: 0 }, postLand: true, now,
        reviews: createReviewIndex(config, () => true)(p.number), waivers: readReviewWaivers(stateRoot, policy, p.number),
        carries: () => ({ same: false, unmeasured: false, reason: 'sim: same head' }) }, policy),
    } as unknown as LandDeps;
    const before = boardingEnvelope(deps, paths, pr);
    writeFileSync(join(config, 'review-results', `pr-45922-${head.slice(0, 12)}.json`), JSON.stringify({
      pr: '45922', model: 'sim-reviewer', verdict: 'fail', findings: [{ text: 'A core check is missing.', class: 'core' }],
      securityFindings: [], mustFix: ['A core check is missing.'], shouldFix: [], reviewed: true, invalid: false,
      headCommit: head, at: '2026-12-14T22:42:42.135Z',
    }));
    const after = boardingEnvelope(deps, paths, pr, undefined, before);
    const observed = { before: before.lane, after: after.lane, reviewFail: 'reviewFail' in after && after.reviewFail === true };
    ctx.recorder.event('fast-lane.review-fail', observed);
    if (observed.before !== 'board' || observed.after !== 'held' || !observed.reviewFail)
      return simWorldFailure('fast lane review admission differs', JSON.stringify(observed));
    return { ok: true };
  },
}];
