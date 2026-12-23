// POST-LAND-SECURITY-SCORE-BY-CHANGE (0.4.25 · MAIN-RED-WAVE-527):
// Within the same security-4 class (e.g. auth, score 1.0), order post-land security reviews by what changed:
//   ① unreadable line counts are recorded as «미측정» and placed first
//   ② more product-code lines changed goes before fewer lines
//   ③ rename-only lands go last
//   ④ restarting / re-ticking in the same window neither loses an owed land nor duplicates a review
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { appendLedger, postLandSecurityStatus, tickLand, type LandDeps } from '../../../land-graph/land-graph.js';
import { gitAt } from '../../../land-graph/landed-local.js';
import { gitMainLandReads } from '../../../land-graph/post-land-main.js';
import { readSecurityFuQueue } from '../../../land-graph/post-land-security-fu.js';
import { loadSecurityReviewPolicy } from '../../../land-graph/security-review-policy.js';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'POST-LAND-SECURITY-SCORE-BY-CHANGE',
  title: 'Same-class post-land security reviews order by changed lines, unmeasured first, rename-only last',
  async run({ random }) {
    const root = mkdtempSync(join(tmpdir(), 'sim-sec-change-'));
    try {
      const repo = join(root, 'repo'); const state = join(root, 'state');
      mkdirSync(repo); mkdirSync(state);
      const run = gitAt(repo);
      const git = (...args: string[]): string => {
        const r = run(['-c', 'user.name=hand', '-c', 'user.email=hand@sim.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args]);
        if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.error ?? r.status}`);
        return (r.stdout ?? '').trim();
      };
      git('init', '-q', '-b', 'main'); git('remote', 'add', 'origin', repo);
      const base = 54000 + Math.floor(random() * 900);
      const [renamed, small, big, unmeasured] = [base + 1, base + 2, base + 3, base + 4] as const;
      const heads = new Map<number, string>();
      const put = (file: string, lines: number): void => {
        mkdirSync(dirname(join(repo, file)), { recursive: true });
        writeFileSync(join(repo, file), Array.from({ length: lines }, (_, i) => `export const l${i} = ${i};`).join('\n') + '\n');
      };
      const land = (pr: number, change: () => void): void => {
        change(); git('add', '-A'); git('commit', '-qm', `fix(sim): change (#${pr})`);
        heads.set(pr, git('commit-tree', 'HEAD^{tree}', '-m', `head of ${pr}`));
        git('update-ref', `refs/pull/${pr}/head`, heads.get(pr)!);
        git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      };

      put('src/oauth/moved-by-change.ts', 5); git('add', '-A'); git('commit', '-qm', 'base');
      land(renamed, () => {
        mkdirSync(join(repo, 'src/sim'), { recursive: true });
        renameSync(join(repo, 'src/oauth/moved-by-change.ts'), join(repo, 'src/sim/moved-by-change.ts'));
      });
      land(small, () => put('src/oauth/small.ts', 2));
      land(big, () => { put('src/oauth/big-a.ts', 20); put('src/oauth/big-b.ts', 15); });
      const unmeasuredHead = Array.from({ length: 40 }, () => Math.floor(random() * 16).toString(16)).join('');
      heads.set(unmeasured, unmeasuredHead);

      const cap = await setOpsValue({ key: 'security-review.yaml#post_land_review.max_per_window', value: 1, by: 'TC', why: 'scene: one review per window' }, { stateRoot: state });
      if (!cap.ok) throw new Error(JSON.stringify(cap));

      const sec = loadSecurityReviewPolicy();
      let clock = Date.now() + 60_000;
      let inWindow = true;
      appendLedger(state, { at: new Date(clock).toISOString(), pr: unmeasured, head: unmeasuredHead, mode: 'live', event: 'landed', why: `${sec.receiptLine} · land-train` });

      const requests: number[] = [];
      const d: LandDeps = {
        now: () => new Date(clock), stateRoot: state, mode: 'live', slots: 1, listPrs: async () => [],
        prNow: async n => (n === unmeasured ? { number: n, head: unmeasuredHead, base: 'main', draft: false, state: 'MERGED', title: 'train', author: 'HAND-SIM', files: ['src/oauth/unmeasured.ts'] } : null),
        receipt: () => null, olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [], terra: () => null,
        mainLands: gitMainLandReads(args => run(args)),
        postLandPolicy: { ...sec.postLand, receiptLine: sec.receiptLine }, postLandWindow: () => inWindow,
        postLandReview: pr => { requests.push(pr); return `rv-${pr}`; },
        land: async () => { throw new Error('the post-land pass never merges'); }, post: () => {}, record: () => {},
      };
      const tick = async (): Promise<void> => { clock += 60_000; await tickLand(d); };
      const problems: string[] = [];
      const check = (name: string, ok: boolean, seen: unknown): void => { if (!ok) problems.push(`${name}: ${JSON.stringify(seen)}`); };

      // Window 1: unmeasured line count goes first and is recorded as «미측정»; a re-tick does not duplicate.
      await tick();
      await tick();
      check('window 1 picks unmeasured first without duplicate', requests.length === 1 && requests[0] === unmeasured, requests);
      const fu1 = readSecurityFuQueue(state);
      check('unmeasured FU records 미측정', fu1.length === 1 && fu1[0]?.pr === unmeasured && fu1[0]?.changedLines === '미측정', fu1);

      // Window 2: big product-code change (35 lines, 2 files) before small (2 lines) and rename-only (0 lines).
      clock += 12 * 3_600_000;
      await tick();
      check('window 2 picks big code change', requests.length === 2 && requests[1] === big, requests);

      // Window 3: small product-code change (2 lines) before rename-only.
      clock += 12 * 3_600_000;
      await tick();
      check('window 3 picks small code change', requests.length === 3 && requests[2] === small, requests);

      // Window 4: rename-only goes last; a follow-up tick refreshes main status to 0 waiting.
      clock += 12 * 3_600_000;
      await tick();
      await tick();
      check('window 4 picks rename-only last', requests.length === 4 && requests[3] === renamed, requests);
      check('FU queue order matches', readSecurityFuQueue(state).map(r => r.pr).join(',') === [unmeasured, big, small, renamed].join(','), readSecurityFuQueue(state));
      check('status shows 0 waiting', postLandSecurityStatus(state, sec.receiptLine).includes('점수 대기 0'), postLandSecurityStatus(state, sec.receiptLine));

      return problems.length ? simWorldFailure(problems.join('\n'), 'post-land security ordering by change failed') : { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
