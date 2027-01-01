import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { deepStrictEqual, ok, strictEqual } from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { PR_VIEW_FIELDS } from '../../../agent-substrate/pr-view-rest.js';
import { seedOutboxTar } from '../../../agent-substrate/review-placement.js';
import { runSelfReviewCliCommand, type SelfReviewCliDeps } from '../../../agent-substrate/self-review-cli.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { GOVERNOR_EXIT } from '../../../kit/gh-governor/index.js';
import type { ReviewDecision } from '../../../kit/review-mix/index.js';
import type { SimWorldScenario } from '../types.js';

const HEAD = 'a'.repeat(40), REPO = 'joosung80/elanous-agent', BRANCH = 'refs/heads/feature';
type Answer = { status: number | null; stdout: string; stderr: string };
const said = (value: unknown): Answer => ({ status: 0, stderr: '', stdout: typeof value === 'string' ? value : JSON.stringify(value) });
const says = (what: string, got: unknown, want: unknown) => deepStrictEqual(got, want, `${what}: ${JSON.stringify(got)}`);
const REFUSED: Answer = { status: GOVERNOR_EXIT, stdout: '', stderr: '[gh-governor] REFUSED pr view · actor pane:p2b6add67 GraphQL budget 1001/1000 per hour' };

/** 출처: 12-22 16:54 KST — one pane's agents used its 1000 GraphQL reads. Five reviews in a row ended as «PR and source branch disagree»
 *  although both named the same head, and none of them had reached a reviewer. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-PR-FACTS-REST', title: 'A review goes on over REST when our GraphQL budget is spent, and names the budget when nothing can be read',
  async run(ctx) {
    const prev = process.env.ELANOUS_STATE_DIR, configDir = getElanousConfigDirOverride(), configSource = getElanousConfigDirOverrideSource();
    const previousPlaced = process.env.ELANOUS_REVIEW_PLACED, previousOutbox = process.env.ELANOUS_REVIEW_OUTBOX;
    const round = async (name: string, view: Answer, rest: Answer | (() => Answer), tip = HEAD, mix = false, handed?: Record<string, unknown>) => {
      const root = join(ctx.universeRoot, name); rmSync(root, { recursive: true, force: true }); mkdirSync(root, { recursive: true });
      const outbox = join(root, 'outbox');
      if (handed) {
        // The sending machine's own package, opened where the review body reads it.
        mkdirSync(outbox); strictEqual(spawnSync('tar', ['-C', outbox, '-xf', '-'], { input: seedOutboxTar(root, [5503], new Map([[5503, JSON.stringify(handed)]]))! }).status, 0);
        process.env.ELANOUS_REVIEW_PLACED = '1'; process.env.ELANOUS_REVIEW_OUTBOX = outbox;
      } else { delete process.env.ELANOUS_REVIEW_PLACED; delete process.env.ELANOUS_REVIEW_OUTBOX; }
      process.env.ELANOUS_STATE_DIR = root; setElanousConfigDir(root);
      let asked = 0, restReads = 0, views = 0; const errors: string[] = [];
      const deps: SelfReviewCliDeps = {
        prViewOnce: name !== 'asks-each-time',
        gh: args => {
          if (args[1] === 'diff' || args[1]?.includes('/compare/')) return said('diff --git a/src/a.ts b/src/a.ts\n-old\n+new\n');
          if (args[0] === 'pr') { views++; return view; }
          if (args[1] === 'repos/{owner}/{repo}/pulls/5503') { restReads++; return typeof rest === 'function' ? rest() : rest; }
          return { status: 1, stdout: '', stderr: 'not found' };
        },
        git: args => args[0] === 'ls-remote' ? said(`${tip}\t${BRANCH}\n`) : { status: 1, stdout: '', stderr: '' },
        reviewPullRequest: async (_input, llm) => { asked++; await llm('review'); return { reviewed: true, verdict: 'pass', mustFix: [], shouldFix: [] }; },
        makeApiLlm: (model, options) => async () => { options?.onResolved?.('fake', model); return 'ok'; },
        makeAcpLlm: () => async () => 'ok', renderReview: () => '', registerSink: async () => {}, log: () => {}, info: () => {}, print: () => {},
        decideReviewer: () => ({ reviewer: 'terra', primary: 'terra', order: ['terra'], fallback: [], blocked: {}, line: 'terra', fingerprint: 'sim' }) as unknown as ReviewDecision,
        error: text => { errors.push(text); }, now: () => Date.now(), envModel: () => mix ? undefined : 'fake', lookupPrGoalAcceptance: () => ({ goalLoaded: false, acceptanceChars: 0 }),
      };
      const out = await runSelfReviewCliCommand(['5503'], { ...(mix ? {} : { reviewerMix: null }), json: true, noContextPack: true }, deps);
      const file = join(root, 'review-results', `pr-5503-${HEAD.slice(0, 12)}.json`);
      const row = out.results[0] as Record<string, unknown> | undefined;
      return { asked, views, restReads, reviewed: row?.reviewed, refusal: row?.refusal, why: row?.failureReason ?? null, said: errors.join('\n'),
        savedHead: existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { headCommit: string }).headCommit : null };
    };
    const side = (sha: string, ref: string) => ({ sha, ref, repo: { name: 'elanous-agent', full_name: REPO, owner: { login: 'joosung80' } } });
    const pull = { title: 'Fix', body: 'src/a.ts:1', state: 'open', merged: false, merge_commit_sha: 'c'.repeat(40), html_url: `https://github.com/${REPO}/pull/5503`,
      head: side(HEAD, 'feature'), base: side('d'.repeat(40), 'main') };
    try {
      const over = await round('over-rest', REFUSED, said(pull));
      deepStrictEqual([over.asked, over.reviewed, over.savedHead, over.said], [1, true, HEAD, '']);
      says('over-rest uses REST without GraphQL', [over.restReads, over.views], [1, 0]);
      const both = await round('both-refused', REFUSED, { status: GOVERNOR_EXIT, stdout: '', stderr: '[gh-governor] HOLD api' });
      deepStrictEqual([both.asked, both.reviewed, both.why, both.savedHead], [0, false, 'github-budget-refused', null]);
      ok(both.said.includes('GraphQL budget 1001/1000') && !both.said.includes('source branch'), both.said);
      // The same through the reviewer mix, which reads the head before any reviewer is chosen.
      const mixed = await round('both-refused-mix', REFUSED, { status: GOVERNOR_EXIT, stdout: '', stderr: '[gh-governor] HOLD api' }, HEAD, true);
      deepStrictEqual([both.refusal, mixed.asked, mixed.reviewed, mixed.refusal], ['github-budget-refused', 0, false, 'github-budget-refused']);
      ok(String(mixed.why).startsWith('github-budget-refused: [gh-governor] REFUSED pr view'), String(mixed.why));
      // GitHub failing on the second road is GitHub's failure, not our budget, in both ways of asking.
      const down: Answer = { status: 1, stdout: '', stderr: 'HTTP 502' };
      const restDown = await round('rest-down', REFUSED, down), mixDown = await round('rest-down-mix', REFUSED, down, HEAD, true);
      deepStrictEqual([restDown.asked, restDown.why, restDown.refusal, mixDown.asked, mixDown.why, mixDown.refusal],
        [0, 'current-pr-head-unavailable', 'stale-head', 0, 'PR head could not be pinned before review', 'reviewer-mix-head-unknown']);
      // A head that really differs keeps its own reason, over REST too; so does a pull whose head repository is gone.
      const moved = await round('moved', REFUSED, said(pull), 'b'.repeat(40));
      deepStrictEqual([moved.asked, moved.why, moved.said.includes('source branch agree')], [0, 'current-pr-head-unavailable', true]);
      const goneFork = await round('gone-fork', REFUSED, said({ ...pull, head: { ...pull.head, repo: null } }));
      deepStrictEqual([goneFork.asked, goneFork.why], [0, 'current-pr-head-unavailable']);
      // REST answers first: a review leaves the shared GraphQL budget alone, whatever GraphQL would have said.
      for (const [name, view] of Object.entries({ healthy: said({}), limited: { status: 1, stdout: '', stderr: 'GraphQL: API rate limit already exceeded for user ID 101.\n' }, burst: { status: 1, stdout: '', stderr: 'GraphQL: You have exceeded a secondary rate limit.' } })) {
        const r = await round(`rest-first-${name}`, view, said(pull));
        says(name, [r.asked, r.reviewed, r.savedHead, r.views], [1, true, HEAD, 0]);
        says(`${name} REST-first`, [r.restReads, r.views], [1, 0]);
      }
      // GitHub failing on both roads is not a spent budget.
      const failed = await round('failed', down, down);
      says('failed', [failed.asked, failed.why, failed.refusal], [0, 'current-pr-head-unavailable', 'stale-head']);
      // One question for the whole review; the machine that sent the review can have asked it already. A push after that is asked for again.
      const facts = Object.fromEntries(PR_VIEW_FIELDS.map(f => [f, null])), live = { ...facts, number: 5503, title: 'Fix', body: 'src/a.ts:1', state: 'OPEN', url: pull.html_url, headRefOid: HEAD, headRefName: 'feature',
        baseRefOid: 'd'.repeat(40), baseRefName: 'main', isCrossRepository: false, headRepository: { name: 'elanous-agent' }, headRepositoryOwner: { login: 'joosung80' } };
      const own = await round('asks-once', said(live), REFUSED);
      // Twice, not once: a diff that came from GitHub may be older than the branch, so the head is asked again after it.
      says('asks once', [own.asked, own.reviewed, own.views, own.savedHead], [1, true, 2, HEAD]);
      const each = await round('asks-each-time', said(live), REFUSED);
      ok(each.views > own.views + 1, `without it: ${each.views}`);
      const sent = await round('handed', said(live), REFUSED, HEAD, false, { at: Date.now(), view: live });
      // A valid handed package is reused in a placed review without a live REST or GraphQL read.
      says('handed', [sent.asked, sent.reviewed, sent.views, sent.restReads], [1, true, 0, 0]);
      const pushed = await round('handed-then-push', said(live), REFUSED, HEAD, false, { at: Date.now(), view: { ...live, headRefOid: 'b'.repeat(40) } });
      says('pushed', [pushed.asked, pushed.reviewed, pushed.views], [0, false, 0]);
      const old = await round('handed-too-old', said(live), REFUSED, HEAD, false, { at: Date.now() - 11 * 60_000, view: live });
      says('too old', [old.reviewed, old.views], [false, 0]);
      // GitHub's hourly REST limit is a spent budget too: the loop does not count that run and starts the review again by itself.
      const spent = await round('rest-limit', REFUSED, { status: 1, stdout: '', stderr: 'gh: API rate limit exceeded for user ID 101. (HTTP 403)' });
      says('rest limit', [spent.asked, spent.refusal], [0, 'github-budget-refused']);
      says('rest limit tried both roads on each retry', [spent.restReads, spent.views], [4, 4]);
      ok(/GitHub reads are refused/i.test(`${spent.said} ${spent.refusal}`), `REST limit reason missing: ${spent.said}`);
      return { ok: true };
    } finally {
      if (previousPlaced === undefined) delete process.env.ELANOUS_REVIEW_PLACED; else process.env.ELANOUS_REVIEW_PLACED = previousPlaced;
      if (previousOutbox === undefined) delete process.env.ELANOUS_REVIEW_OUTBOX; else process.env.ELANOUS_REVIEW_OUTBOX = previousOutbox;
      if (configDir === undefined) resetElanousConfigDir(); else setElanousConfigDir(configDir, configSource);
      if (prev === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prev;
    }
  },
}];
