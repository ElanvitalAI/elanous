// FLEET-CANDIDATES-TRUTH (0.4.24 · DIRECTOR 12-22). 12-22 measurement: 842 PRs reached main in 24 h, 32 touched a security-4 path and
// none had a `landed` ledger row, so the post-land security pass had scored nothing and its status said 0.
// The scene drives the real tickLand and status line over a real git repository (main ⊕ refs/pull/<n>/head) and the shipped policy:
//   ① a hand land (no ledger row) and a train land (ledger row) that touch a security-4 path both wait · a plain land does not ·
//      a security-4 file moved to a plain path still counts · outside the window nothing is requested
//   ② in the window each gets exactly one review request on its PR head and one FU · a second tick adds nothing
//      · one window opens at most the operating value's number, the rest go in the next · a land hit only by a scene's name is counted
//   ③ an unreadable PR head and an unreadable main say «미측정» with the reason, never 0, and the next good tick scores the land
//   ④ a land still owed after the look-back is not dropped, also across a failed read and a broken record: the status shows how many and
//      how old, and in a full window it goes before a newer land
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { appendLedger, postLandSecurityStatus, readLedger, tickLand, type LandDeps } from '../../../land-graph/land-graph.js';
import { gitAt } from '../../../land-graph/landed-local.js';
import { gitMainLandReads } from '../../../land-graph/post-land-main.js';
import { readSecurityFuQueue } from '../../../land-graph/post-land-security-fu.js';
import { loadSecurityReviewPolicy } from '../../../land-graph/security-review-policy.js';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'POST-LAND-SECURITY-FROM-MAIN',
  title: 'A hand land and a train land on main are scored alike once; an unread main says unmeasured, never 0',
  async run({ random }) {
    const root = mkdtempSync(join(tmpdir(), 'sim-sec-main-'));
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
      const base = 52000 + Math.floor(random() * 900);
      const [hand, train, plain, moved, late, scene, old, fresh] = [base, base + 1, base + 2, base + 3, base + 4, base + 5, base + 6, base - 1] as [number, number, number, number, number, number, number, number];
      const heads = new Map<number, string>();
      const put = (file: string): void => { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), `${file} ${random()}\n`); };
      // A PR head differs from its squash commit, as on GitHub: the review must be asked on the head.
      const land = (pr: number, change: () => void): void => {
        change(); git('add', '-A'); git('commit', '-qm', `fix(sim): change (#${pr})`);
        heads.set(pr, git('commit-tree', 'HEAD^{tree}', '-m', `head of ${pr}`)); git('update-ref', `refs/pull/${pr}/head`, heads.get(pr)!);
        git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      };
      put('src/oauth/moved-sim.ts'); git('add', '-A'); git('commit', '-qm', 'base');
      const direct = git('rev-parse', 'HEAD').slice(0, 12); // a security-4 commit that names no PR
      land(hand, () => put('src/oauth/hand-sim.ts'));
      land(train, () => put('src/oauth/train-sim.ts'));
      land(plain, () => put('src/sim/plain-sim.ts'));
      land(moved, () => { mkdirSync(join(repo, 'src/sim'), { recursive: true }); renameSync(join(repo, 'src/oauth/moved-sim.ts'), join(repo, 'src/sim/moved-sim.ts')); });

      land(scene, () => put('src/ux-sim/sim-world/sim/browser-secret-sim.ts'));
      const cap = await setOpsValue({ key: 'security-review.yaml#post_land_review.max_per_window', value: 2, by: 'TC', why: 'scene: a small window' }, { stateRoot: state });
      if (!cap.ok) throw new Error(JSON.stringify(cap));

      const sec = loadSecurityReviewPolicy();
      let clock = Date.now() + 60_000; let inWindow = false; let reads = run;
      appendLedger(state, { at: new Date(clock).toISOString(), pr: train, head: heads.get(train)!, mode: 'live', event: 'landed', why: `${sec.receiptLine} · land-train` });
      const requests: string[] = [];
      const d: LandDeps = {
        now: () => new Date(clock), stateRoot: state, mode: 'live', slots: 1, listPrs: async () => [],
        prNow: async n => (n === train ? { number: n, head: heads.get(n)!, base: 'main', draft: false, state: 'MERGED', title: 'train', author: 'HAND-SIM', files: ['src/oauth/train-sim.ts'] } : null),
        receipt: () => null, olderReceiptHead: () => null, focused: () => ({ pass: 0, fail: 0 }), security: () => [], terra: () => null,
        mainLands: gitMainLandReads(args => reads(args)),
        postLandPolicy: { ...sec.postLand, receiptLine: sec.receiptLine }, postLandWindow: () => inWindow,
        postLandReview: (pr, head) => { requests.push(`${pr}@${head}`); return `rv-${pr}`; },
        land: async () => { throw new Error('the post-land pass never merges'); }, post: () => {}, record: () => {},
      };
      const status = (): string => postLandSecurityStatus(state, sec.receiptLine);
      const tick = async (): Promise<string> => { clock += 60_000; await tickLand(d); return status(); };
      const want = (prs: number[]): string => prs.map(pr => `${pr}@${heads.get(pr)}`).sort().join(' ');
      const problems: string[] = [];
      const check = (name: string, ok: boolean, seen: unknown): void => { if (!ok) problems.push(`${name}: ${JSON.stringify(seen)}`); };

      check('before any read', status().includes('미측정 (읽은 기록 없음)'), status());
      const outside = await tick();
      check('outside the window', outside.includes(`착지 6 중 보안 경로 5 · 점수 대기 3 (원장 착지 행 없음 2 · 72h 넘긴 이월 0) · 가장 오래된 대기 0시간 · 시험 장면만 1 · PR 번호 없는 커밋 1: ${direct}`), outside);
      check('no request outside', requests.length === 0, requests);
      // ③ PR heads unreadable in the window: the train land (facts known) is scored, the others stay owed
      inWindow = true; reads = args => (args[0] === 'ls-remote' ? { status: 128, stdout: '' } : run(args));
      const noHeads = await tick();
      check('heads unread', noHeads.includes('미측정 (PR heads unreadable') && [...requests].sort().join(' ') === want([train]), { noHeads, requests });
      reads = run;
      await tick(); await tick();
      check('the window is full', [...requests].sort().join(' ') === want([hand, train]), requests);
      clock += 12 * 3_600_000;
      await tick(); const done = await tick();
      check('each once', [...requests].sort().join(' ') === want([hand, train, moved]), requests);
      check('one FU each', readSecurityFuQueue(state).map(r => `${r.pr}@${r.head}`).sort().join(' ') === want([hand, train, moved]), readSecurityFuQueue(state));
      check('nothing owed', done.includes('점수 대기 0 (원장 착지 행 없음 0 '), done);
      land(late, () => put('src/oauth/late-sim.ts'));
      reads = () => ({ status: 128, stdout: '' });
      const unread = await tick();
      check('main unread', unread.includes('main 보안 착지 미측정 (git log') && !unread.includes('점수 대기 0'), unread);
      reads = run; await tick();
      check('caught up', [...requests].sort().join(' ') === want([hand, train, moved, late]), requests);
      // ④ owed for 80 h with a one-review window
      inWindow = false; clock += 12 * 3_600_000;
      const one = await setOpsValue({ key: 'security-review.yaml#post_land_review.max_per_window', value: 1, by: 'TC', why: 'scene: one per window' }, { stateRoot: state });
      if (!one.ok) throw new Error(JSON.stringify(one));
      const landAt = (pr: number, file: string): void => {
        const was = process.env.GIT_COMMITTER_DATE; process.env.GIT_COMMITTER_DATE = new Date(clock).toISOString();
        try { land(pr, () => put(file)); } finally { if (was === undefined) delete process.env.GIT_COMMITTER_DATE; else process.env.GIT_COMMITTER_DATE = was; }
      };
      landAt(old, 'src/oauth/old-sim.ts'); await tick();
      clock += 80 * 3_600_000; landAt(fresh, 'src/oauth/fresh-sim.ts');
      reads = () => ({ status: 128, stdout: '' });
      const blind = await tick();
      check('a failed read keeps the age', blind.includes('가장 오래된 대기 80시간'), blind);
      reads = run;
      const aged = await tick();
      check('the backlog shows', aged.includes('점수 대기 2 (원장 착지 행 없음 2 · 72h 넘긴 이월 1) · 가장 오래된 대기 80시간'), aged);
      writeFileSync(join(state, 'land-graph', 'post-land-main.json'), '{torn');
      check('a broken record says so', status().includes('미측정 (기록 손상)'), status());
      const mended = await tick();
      check('a broken record drops nothing', mended.includes('점수 대기 2 (원장 착지 행 없음 2 · 72h 넘긴 이월 1)'), mended);
      inWindow = true; await tick(); await tick();
      check('the carried land goes first', requests.at(-1) === `${old}@${heads.get(old)}` && requests.length === 5, requests);
      clock += 12 * 3_600_000; await tick(); const clear = await tick();
      check('then the newer one', requests.at(-1) === `${fresh}@${heads.get(fresh)}` && requests.length === 6 && clear.includes('점수 대기 0'), { requests, clear });
      check('no made-up landed row', readLedger(state).filter(r => r.event === 'landed').length === 1, null);
      return problems.length ? simWorldFailure(problems.join('\n'), 'post-land security does not follow main') : { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
