// REVIEW-BUDGET-STOPS-ONE-PR — the real review door, the real land admission, the real review ledger and the real loop body, in one
// synthetic root. Fakes: GitHub, the reviewer's answer, the review child. Synthetic PR numbers · LLM 0 · no network.
import { deepStrictEqual, match, ok } from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runSelfReviewCliCommand, landRereviewHead, type SelfReviewCliDeps } from '../../../agent-substrate/self-review-cli.js';
import { applyR1Door } from '../../../agent-substrate/review-r1-door.js';
import { liveReviewHoldFor } from '../../../cli/land-graph-cli.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { emptyReviewLoopState, writeReviewLoopState } from '../../../kit/review-loop/index.js';
import { projectReviewLedger, requestReview } from '../../../kit/stage-ledger/review.js';
import { liveReviewIo } from '../../../kit/stage-ledger/review-live.js';
import { createLiveReviewHold, loadReviewHoldPolicy } from '../../../land-graph/review-hold.js';
import { mainMergedIndexPath, type Landings } from '../../../land-graph/landed-local.js';
import { postCheckHead, unverifiedLine, writeBudgetStop } from '../../../land-graph/review-budget.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { cardsRoot, loadCard } from '../../../loop-agent/card.js';
import { createReviewLoopBody, liveReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import type { SimWorldScenario } from '../types.js';

const h = (c: string) => c.repeat(40);
const OLD = h('e'), FIXED = h('c'), PLAIN = ['src/kit/example/store.ts'];
const core = 'Concurrent requests lose data because the write is not atomic', late = 'A late write is dropped when the store restarts';
const diff = 'diff --git a/src/kit/example/store.ts b/src/kit/example/store.ts\n-old\n+new\n';

/** Five rounds on file. The first FAIL's core is closed; the last round found another one, answered on the head `FIXED`. */
export function world(root: string, pr: number) {
  const dir = join(root, 'review-results'); mkdirSync(dir, { recursive: true });
  const put = (head: string, at: string, row: object) => writeFileSync(join(dir, `pr-${pr}-${head.slice(0, 12)}.json`), JSON.stringify({ pr: String(pr),
    headCommit: head, at, reviewed: true, model: resourceFacts().review.primary, reviewInputChars: 100000, reviewDurationMs: 60000, securityFindings: [], ...row }));
  const r1 = applyR1Door({ pr: String(pr), head: h('a'), at: '2026-01-01T00:00:00Z', root, owner: 'author', size: null, review: { verdict: 'fail', mustFix: [core], shouldFix: [] } });
  ok(r1);
  put(h('a'), '2026-01-01T00:00:00Z', { verdict: 'fail', mustFix: [core], ...r1.fields });
  for (const [i, c] of ['b', 'd', 'f'].entries()) put(h(c), `2026-01-02T0${i}:00:00Z`, { verdict: 'warn', mustFix: [], findings: [] });
  const last = (security: string[] = []) => put(OLD, '2026-01-03T00:00:00Z', { verdict: 'fail', mustFix: [late], findings: [{ text: late, class: 'core' }],
    securityFindings: security, r1Gate: { open: [], late: [late] } });
  last();
  let calls = 0, verdict: 'warn' | 'fail' | 'none' = 'warn', state = 'OPEN';
  const deps: SelfReviewCliDeps = {
    gh: args => args[0] === 'api' && args[1]?.includes('/compare/')
      ? { status: 0, stderr: '', stdout: args.includes('Accept: application/vnd.github.diff') ? diff : JSON.stringify({ status: 'ahead', merge_base_commit: { sha: h('9') }, ahead_by: 1, commits: [{ sha: FIXED }], files: [{ filename: PLAIN[0], status: 'modified', additions: 1, deletions: 1, patch: '-old\n+new' }] }) }
      : args.includes('diff') ? { status: 0, stderr: '', stdout: diff }
      : { status: 0, stderr: '', stdout: JSON.stringify({ title: 'Fix', state, body: 'src/kit/example/store.ts:1', headRefOid: FIXED, headRefName: 'feature', baseRefName: 'main', baseRefOid: h('9'), headRepositoryOwner: { login: 'owner' }, headRepository: { name: 'repo' }, files: [{ path: PLAIN[0] }] }) },
    reviewPullRequest: async (_input, llm) => { calls++; await llm('review'); if (verdict === 'none') throw new Error('no answer'); return { reviewed: true, verdict, mustFix: verdict === 'fail' ? [core] : [], shouldFix: [], findings: verdict === 'fail' ? [{ text: core, class: 'core' }] : [], requirements: [] }; },
    makeApiLlm: (model, options) => async () => { options?.onResolved?.('fake', model); return 'ok'; },
    makeAcpLlm: () => async () => 'ok', renderReview: () => '', registerSink: async () => {}, log: () => {}, info: () => {}, error: () => {}, print: () => {},
    now: () => Date.parse('2026-01-04T00:00:00Z'), envModel: () => resourceFacts().review.primary, lookupPrGoalAcceptance: () => ({ goalLoaded: false, acceptanceChars: 0 }),
  };
  const review = async (full = true) => (await runSelfReviewCliCommand([String(pr)], { reviewerMix: null, json: true, noContextPack: true, full, save: 'pr' }, deps)).results[0];
  const ledger = () => { const r = liveReviewIo(root)!.store.read(); if (!r.ok) throw new Error('ledger'); return projectReviewLedger(r.rows); };
  return { review, last, put, ledger, calls: () => calls, github: (v: 'OPEN' | 'MERGED') => { state = v; }, say: (v: typeof verdict) => { verdict = v; } };
}

export async function inRoot<T>(root: string, run: () => Promise<T>): Promise<T> {
  const prev = process.env.ELANOUS_STATE_DIR, config = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  process.env.ELANOUS_STATE_DIR = root; setElanousConfigDir(root);
  try { return await run(); } finally {
    if (prev === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prev;
    if (config === undefined) resetElanousConfigDir(); else setElanousConfigDir(config, source);
  }
}
export const repoIn = (root: string) => { const repo = join(root, 'repo'); mkdirSync(repo); execFileSync('git', ['-C', repo, 'init', '-q']); return repo; };
export const ask = (pr: number, files: readonly string[] = PLAIN, head = FIXED) => ({ number: pr, head, title: 'Fix', labels: [], files });
const on = (head: string | null): Landings => ({ at: () => head ? '2026-01-04T00:00:00Z' : null, heads: prs => new Map(head ? prs.map(pr => [pr, head]) : []) });

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'REVIEW-BUDGET-STOPS-ONE-PR',
  title: 'A PR whose review rounds are used up lands and is checked once after landing',
  async run({ universeRoot, seed }) {
    const pr = 55000 + seed;
    await inRoot(join(universeRoot, 'pass'), async () => {
      const root = join(universeRoot, 'pass'), w = world(root, pr), gate = liveReviewHoldFor(root, root, repoIn(root));
      // Before the door has refused it, the fixed head waits for its review as it does today.
      const before = gate.admission(ask(pr), null, null), key = gate.fp(ask(pr));
      deepStrictEqual([before.admit, !before.admit && before.cls], [false, 'review-required']);
      const refused = await w.review();
      deepStrictEqual([refused?.refusal, w.calls()], ['r1-core-closed', 0]);
      ok(gate.fp(ask(pr)) !== key, 'a cached decision is asked again');
      const a = gate.admission(ask(pr), null, null);
      deepStrictEqual([a.admit, a.admit && a.via], [true, 'post-check'], JSON.stringify(a));
      gate.admission(ask(pr), null, null);
      deepStrictEqual(w.ledger().list.map(e => [e.pr, e.head, e.scope, e.state]), [[pr, FIXED, 'core', 'requested']]);
      match(unverifiedLine(w.ledger(), on(FIXED)), /안 됨 1 .*것 1\) · 아직 착지 전 0/u);
      match(unverifiedLine(w.ledger(), on(null)), /안 됨 0 .*것 0\) · 아직 착지 전 1/u);
      match(unverifiedLine(w.ledger(), null), /^확인 안 됨 1 /u);
      // A newer head of the same PR replaces this one on the count.
      const [listed] = w.ledger().list, newer = { ...listed!, head: h('8'), requestedAt: '2999-01-01T00:00:00Z', reviewed: true };
      match(unverifiedLine({ list: [listed!, newer] }, on(h('8'))), /안 됨 0 /u);
      // The head that got the FAIL never passes, and neither does another head the door did not refuse.
      deepStrictEqual([gate.admission(ask(pr, PLAIN, OLD), null, null).admit, gate.admission(ask(pr, PLAIN, h('7')), null, null).admit], [false, false]);
      // A head reviewed before it was listed is not read again, nor is any head when a saved review is unreadable.
      deepStrictEqual([postCheckHead(w.ledger(), String(pr), FIXED, [OLD], false), postCheckHead(w.ledger(), String(pr), FIXED, [FIXED], false), postCheckHead(w.ledger(), String(pr), FIXED, [], true)], [FIXED, undefined, undefined]);
      // The door now reads the listed head once. A core finding there blocks that head, and the list no longer counts it.
      w.say('fail');
      const checked = await w.review();
      deepStrictEqual([checked?.reviewed, checked?.verdict, w.calls()], [true, 'fail', 1], JSON.stringify(checked));
      deepStrictEqual(gate.admission(ask(pr), null, null).admit, false);
      match(unverifiedLine(w.ledger(), on(FIXED)), /안 됨 0 /u);
      await w.review();
      deepStrictEqual(w.calls(), 1);
    });
    return { ok: true };
  },
}, {
  id: 'REVIEW-BUDGET-PROTECTED-WAITS',
  title: 'Secrets, permission, deletion, money, real input and customer files still wait, with one round open to them',
  async run({ universeRoot, seed }) {
    const pr = 55100 + seed, root = join(universeRoot, 'keep');
    await inRoot(root, async () => {
      const w = world(root, pr), gate = liveReviewHoldFor(root, root, repoIn(root));
      await w.review();
      for (const file of ['src/auth/session.ts', 'src/secret/store.ts', 'src/disk-steward/sweep.ts', 'src/land-graph/review-hold.ts', 'src/kit/budget-meter/index.ts',
        'src/nexus/llm-spend-policy/index.ts', 'src/rtcu/skydive-lane.ts', 'apps/desktop/src/main.ts', 'native/win/setup.cs', 'release/feed.yaml', '.\\src\\rtcu\\mouse.ts']) {
        const a = gate.admission(ask(pr, [...PLAIN, file]), null, null);
        ok(!a.admit && a.cls === 'review-fail', file);
        // A closed-r1 cap refusal is handled by delegation, not another review request.
        deepStrictEqual(landRereviewHead([{ pr, head: FIXED, event: 'decision', cls: a.cls, why: a.why }], String(pr), FIXED, [OLD], false), undefined, `${file}: ${a.why}`);
      }
      ok(!gate.admission(ask(pr, []), null, null).admit, 'files unknown');
      // A security finding in the last FAIL waits whatever the files are.
      w.last(['token written to the log']);
      ok(!liveReviewHoldFor(join(root, '.'), `${root}/`, join(root, 'repo')).admission(ask(pr), null, null).admit, 'security finding');
      deepStrictEqual(w.ledger().list.length, 0);
    });
    return { ok: true };
  },
}, {
  id: 'REVIEW-BUDGET-LIST-OR-WAIT',
  title: 'Without a line on the list no PR passes, and the loop runs a listed head over an earlier cap refusal',
  async run({ universeRoot, seed }) {
    const pr = 55200 + seed, root = join(universeRoot, 'list');
    await inRoot(root, async () => {
      world(root, pr);
      writeBudgetStop(root, { pr, head: FIXED, rounds: 5, why: 'sim', at: '2026-01-04T00:00:00Z' });
      const gateWith = (onPostCheck?: () => void) => createLiveReviewHold({ stateRoot: root, configRoot: root, accept: () => true, postLand: () => true, policy: () => loadReviewHoldPolicy(),
        carries: () => ({ same: false, unmeasured: false, reason: 'another head' }), ...(onPostCheck ? { onPostCheck } : {}) }).admission(ask(pr), null, null);
      const failed = gateWith(() => { throw new Error('disk full'); });
      ok(!failed.admit && /list write failed/u.test(failed.why), JSON.stringify(failed));
      ok(!gateWith().admit, 'no list wired');
      ok(gateWith(() => {}).admit);

      const io = liveReviewIo(root)!, card = loadCard('review-loop', `${cardsRoot()}/`), env = { stateRoot: root, card }, home = agentHome(root, card.id);
      const other = pr + 1;
      for (const [n, scope] of [[pr, 'core'], [other, 'core']] as const) ok(requestReview(io, { pr: n, head: FIXED, actor: 'LAND-TRAIN', via: 'land-train', scope }).ok);
      const held = (n: number, postCheck: boolean) => [`${n}@${FIXED.slice(0, 12)}`, { pr: n, head: FIXED, at: '2026-01-04T00:00:00Z', why: 'waiver-needed', ...(postCheck ? { postCheck: true as const } : {}) }];
      ok(writeReviewLoopState(home, { ...emptyReviewLoopState(), capHeld: Object.fromEntries([held(pr, false), held(other, true)]) }));
      mkdirSync(join(root, 'land-graph'), { recursive: true });
      writeFileSync(mainMergedIndexPath(root), JSON.stringify({ v: 2, tip: 'a'.repeat(40), oldestPr: 1, merges: { [pr]: { sha: 'a'.repeat(40), committedAt: '2026-01-04T00:00:00Z' } } }));
      const started: string[] = [];
      const live = liveReviewLoopDeps(env, { slotRoot: join(root, 'slots'), reviewCap: () => 18, now: () => Date.parse('2026-01-04T01:00:00Z'), resolveRepo: () => ({ root: join(root, 'none'), slug: null }),
        runGh: () => ({ ok: true, stdout: JSON.stringify({ headRefName: 'x', commits: [] }) }), spawnReview: args => { started.push(String(args[2])); return { pid: 1, unref: () => {} }; } });
      const deps = { ...live, landRows: () => [], landQueueP0: () => new Set<number>(), trainRequests: () => [], p0GreenWaits: () => [], proactiveGreenWaits: () => [], result: () => null, alive: () => true, logTail: () => '',
        hostRoom: undefined, fleetRoom: undefined, production: undefined, directRounds: undefined, authorFamilies: () => [], repairLanded: undefined, post: () => null,
        decide: (n: number) => ({ pr: n, primary: 'terra', reviewer: 'terra', order: ['terra'], fallback: [], blocked: {}, claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: 'fixture' }) } as never;
      const tick = async (more: object) => {
        const body = createReviewLoopBody(env, { ...(deps as object), ...more } as never), facts: string[] = [], observe = body.observe.bind(body);
        body.observe = async (...args) => { const o = await observe(...args); facts.push(...o.facts); return o; };
        const { report } = await supervisorTick(card, body, { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => null, beat: () => {}, speak: () => {}, llm: null }, new Date('2026-01-04T01:00:00Z'), `${cardsRoot()}/`);
        return { error: report.error, facts: facts.join('\n') };
      };
      // The count is shown on a tick that can read neither the landing ledger nor any wait.
      match((await tick({ landRows: () => null, judgeRequests: () => [] })).facts, /원장을 읽지 못했다[^]*착지 뒤 확인 안 됨 1 /u);
      const lit = await tick({});
      deepStrictEqual([lit.error, started], [undefined, [String(pr)]], lit.facts);
      match(lit.facts, /착지 뒤 확인 안 됨 1 .*아직 착지 전 1/u);
    });
    return { ok: true };
  },
}, {
  id: 'REVIEW-LANDED-HEAD-ONCE-MORE',
  title: 'Over the round cap, the head that landed is read once more, whole, and the result says why',
  async run({ universeRoot, seed }) {
    const pr = 55300 + seed, root = join(universeRoot, 'again'), role = process.env.ELANOUS_HOST_ROLE;
    process.env.ELANOUS_HOST_ROLE = 'hq';
    try {
    await inRoot(root, async () => {
      const w = world(root, pr), saved = () => JSON.parse(readFileSync(join(root, 'review-results', `pr-${pr}-${FIXED.slice(0, 12)}.json`), 'utf8')) as { at: string; capRelease?: string; deltaAssessment?: string };
      w.put(FIXED, '2026-01-03T12:00:00Z', { verdict: 'warn', mustFix: [], findings: [] });
      const refused = async (why: string, full = true) => { const n = w.calls(), r = await w.review(full); deepStrictEqual([!!r?.reviewed && r?.liveModelCalls !== 0, w.calls()], [false, n], why); };
      await refused('an open PR keeps its verdict');
      w.github('MERGED');
      await refused('a review of the changes only', false);
      process.env.ELANOUS_REVIEW_PLACED = '1';
      try { await refused('a placed body does not see every result'); } finally { delete process.env.ELANOUS_REVIEW_PLACED; }
      process.env.ELANOUS_HOST_ROLE = 'worker';
      await refused('a server that is not HQ'); process.env.ELANOUS_HOST_ROLE = 'hq';
      // No answer does not use the one review up.
      w.say('none'); await w.review().catch(() => null); deepStrictEqual([w.calls(), saved().capRelease], [1, undefined]);
      w.say('warn'); const again = await w.review();
      deepStrictEqual([again?.reviewed, again?.headCommit, w.calls(), saved().capRelease], [true, FIXED, 2, 'landed-head-recheck'], JSON.stringify(again));
      deepStrictEqual(saved().deltaAssessment, undefined, 'a whole review, not only what changed since an earlier one');
      await refused('the second time');
    });
    // An open FAIL of the landed head is only answered by a person: this door neither reads that head nor touches its file.
    const failed = join(universeRoot, 'failed');
    await inRoot(failed, async () => {
      const w = world(failed, pr), own = join(failed, 'review-results', `pr-${pr}-${FIXED.slice(0, 12)}.json`);
      w.put(FIXED, '2026-01-03T12:00:00Z', { verdict: 'fail', mustFix: [late], findings: [{ text: late, class: 'core' }] });
      const before = readFileSync(own, 'utf8');
      w.github('MERGED'); await w.review();
      deepStrictEqual([w.calls(), readFileSync(own, 'utf8') === before], [0, true], 'a head with an open FAIL');
      ok(!liveReviewHoldFor(failed, failed, repoIn(failed)).admission(ask(pr), null, null).admit, 'the FAIL still blocks');
    });
    } finally { if (role === undefined) delete process.env.ELANOUS_HOST_ROLE; else process.env.ELANOUS_HOST_ROLE = role; }
    return { ok: true };
  },
}];
