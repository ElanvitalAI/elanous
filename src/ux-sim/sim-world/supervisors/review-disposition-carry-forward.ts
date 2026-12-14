// REVIEW-DISPOSITION-CARRY-FORWARD 1차 (0.4.14 P0 · 대표 12-13 15:5x «스마트 영수증에서 해결할 일인데 아직도 단순히 head 가 바뀌었다고 다
// 무효가 되는 형태인가요» · 감사 SMART-RECEIPT-ADOPTION-AND-FLEET-LAND-1211 §3 칸 ⑦ REVIEW-ROUND-BY-DIFF ⊕ ⑧ REVIEW-WAIVER-FRESH-HEAD).
// Two scenes on a real git repository and the SHIPPED identity knobs (graphs/policies/land-review-hold.yaml identity.round_key ·
// identity.disposition_key · waiver.head_exact_same_diff):
//  ① ROUND-BY-DIFF — five saved review rounds on five heads that hold two PR-own changes (main merges in between) and a sixth
//     main-merge head: the head count caps the PR (r5), the identity door counts 2 rounds and lets it through; a real sixth change
//     still counts.
//  ② SAME-DIFF-CARRY — a crown card raised on head A; the PR merges main (head B, same PR-own diff): the card is not voided and no
//     second card is raised; 대표 YES is written for B and admits it; an own-diff change (head C) is not covered. The same run without
//     the identity door (the old pr:head key) voids the card on B — the 12-13 #45956 D-20261213-06 shape.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { greenIntakeReviewOverCap, reviewRoundCount } from '../../../agent-substrate/self-review-cli.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { createReceiptIdentity, dispositionKeyOf, loadReceiptIdentityPolicy, type ReceiptIdentity } from '../../../kit/receipt-identity/index.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { loadReviewHoldPolicy, parseReviewHoldPolicy, readReviewWaivers, reviewAdmission } from '../../../land-graph/review-hold.js';
import { parseReviewWaiverPolicy, runReviewWaiver, type ReviewWaiverPorts } from '../../../land-graph/review-waiver.js';
import { HOLD_TEXT, policyText } from '../judge/review-waiver-collect-prefilter.js';
import type { SimWorldScenario } from '../types.js';

/** A PR history: A = feature · B/D/F = main merges (same change as A or C) · C = an own-diff fix. `origin/main` = the newest main. */
function repo(): { cwd: string; door: ReceiptIdentity; heads: Record<string, string>; git: (...a: string[]) => string } {
  const cwd = mkdtempSync(join(tmpdir(), 'sim-carry-forward-'));
  const git = (...args: string[]) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.test');
  writeFileSync(join(cwd, 'base.ts'), 'export const base = 1;\n');
  git('add', '.'); git('commit', '-qm', 'base');
  const mainCommit = (n: number) => {
    git('checkout', '-q', 'main');
    writeFileSync(join(cwd, `main-${n}.ts`), `export const m${n} = ${n};\n`);
    git('add', '.'); git('commit', '-qm', `main ${n}`);
    return git('rev-parse', 'HEAD');
  };
  git('checkout', '-q', '-b', 'pr');
  writeFileSync(join(cwd, 'feature.ts'), 'export const feature = 1;\n');
  git('add', '.'); git('commit', '-qm', 'feature');
  const heads: Record<string, string> = { A: git('rev-parse', 'HEAD') };
  const mergeMain = (label: string, n: number) => {
    const m = mainCommit(n);
    git('checkout', '-q', 'pr'); git('merge', '-q', '--no-edit', m);
    heads[label] = git('rev-parse', 'HEAD');
  };
  mergeMain('B', 2);
  writeFileSync(join(cwd, 'feature.ts'), 'export const feature = 2; // review fix\n');
  git('add', '.'); git('commit', '-qm', 'fix');
  heads.C = git('rev-parse', 'HEAD');
  mergeMain('D', 3); mergeMain('E', 4); mergeMain('F', 5);
  git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'main'));
  const door = createReceiptIdentity({
    git: (args, opts) => {
      const r = spawnSync('git', [...args], { cwd, encoding: 'utf8', input: opts?.input, env: { ...process.env, ...opts?.env } });
      return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
    },
    policy: () => loadReceiptIdentityPolicy(),
  });
  return { cwd, door, heads, git };
}

const PR = 64101;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-ROUND-BY-DIFF',
  title: 'Review rounds are counted per PR-own diff: main-merge heads never spend the r5 cap, a real change still does',
  async run(ctx) {
    const r = repo();
    const root = mkdtempSync(join(tmpdir(), 'sim-round-by-diff-'));
    try {
      const shipped = loadReceiptIdentityPolicy().roundKey;
      // Five saved model rounds (a FAIL each) on A B C D E — two PR-own changes (A≡B · C≡D≡E). The PR is now at F (≡ C, a main merge).
      const dir = join(root, 'review-results');
      mkdirSync(dir, { recursive: true });
      ['A', 'B', 'C', 'D', 'E'].forEach((k, i) => writeFileSync(join(dir, `pr-${PR}-${r.heads[k]!.slice(0, 12)}.json`), JSON.stringify({
        pr: PR, headCommit: r.heads[k], reviewed: true, verdict: 'fail', mustFix: ['edge finding'], model: resourceFacts().review.primary,
        liveModelCalls: 1, reviewedAt: 1_797_000_000_000 + i * 60_000,
      })));
      const same = (a: string, b: string) => r.door.same(a, b);
      const before = greenIntakeReviewOverCap(PR, r.heads.F!, root);
      const after = greenIntakeReviewOverCap(PR, r.heads.F!, root, { same });
      const counted = reviewRoundCount(['A', 'B', 'C', 'D', 'E'].map(k => r.heads[k]!), 0, r.heads.F, same);
      // A real sixth change after five distinct changes still meets the cap (the cap is kept; only main merges stop counting).
      const real = ['A', 'C'].map(k => r.heads[k]!);
      r.git('checkout', '-q', 'pr');
      const extra: string[] = [];
      for (let i = 3; i <= 6; i++) {
        writeFileSync(join(r.cwd, 'feature.ts'), `export const feature = ${i};\n`);
        r.git('add', '.'); r.git('commit', '-qm', `fix ${i}`);
        extra.push(r.git('rev-parse', 'HEAD'));
      }
      const fiveChanges = reviewRoundCount([...real, ...extra.slice(0, 3)], 0, extra[3], same);
      ctx.recorder.event('review-round-by-diff', { shipped, before, after, rounds: counted.rounds, groups: counted.groups.map(g => g.length),
        onReviewed: counted.onReviewed, fiveChanges: fiveChanges.rounds, sixthReviewed: fiveChanges.onReviewed });
      const problems = [
        shipped !== 'own-diff' ? `shipped identity.round_key is ${shipped ?? 'absent'} (want own-diff)` : '',
        before !== true ? 'without the door five heads must cap the PR (the 12-11 round-cap shape)' : '',
        after !== false ? 'with the door the main-merge heads must not spend the cap' : '',
        counted.rounds !== 2 || !counted.onReviewed ? `rounds ${counted.rounds} onReviewed ${counted.onReviewed} (want 2 · true)` : '',
        fiveChanges.rounds !== 5 || fiveChanges.onReviewed ? `five real changes must count 5 and a sixth is new (got ${fiveChanges.rounds} · ${fiveChanges.onReviewed})` : '',
      ].filter(Boolean);
      return problems.length ? { ok: false, reason: problems[0]!, diff: problems.join('\n') } : { ok: true };
    } finally { rmSync(r.cwd, { recursive: true, force: true }); rmSync(root, { recursive: true, force: true }); }
  },
}, {
  id: 'REVIEW-WAIVER-SAME-DIFF-CARRY',
  title: 'A crown card and signature survive a main-merge-only head (same PR-own diff); an own-diff change is not covered',
  async run(ctx) {
    const r = repo();
    const root = mkdtempSync(join(tmpdir(), 'sim-same-diff-carry-'));
    try {
      const shippedKey = loadReceiptIdentityPolicy().dispositionKey;
      const shippedCarry = loadReviewHoldPolicy().headExactSameDiff === true;
      const text = policyText('2027-01-05T00:00:00Z');
      const policy = parseReviewWaiverPolicy(text);
      const hold = parseReviewHoldPolicy(HOLD_TEXT.replace('  head_exact_via: [telegram]', `  head_exact_via: [telegram]\n  head_exact_same_diff: ${shippedCarry}`), { delegationsText: text });
      const FAIL_AT = '2026-12-13T04:28:20Z';
      const world = (label: string, door: boolean) => {
        const stateRoot = join(root, label);
        let now = new Date('2026-12-13T04:30:00Z');
        const ledger = new DecisionLedger({ stateDir: join(stateRoot, 'decisions'), now: () => now,
          resolveVersion: () => ({ released: '0.4.13', dev: '0.4.14-dev.0', codename: null }) });
        const pr: PrInfo = { number: PR, head: r.heads.A!, base: 'main', draft: false, state: 'OPEN', title: 'Synthetic secret-path PR', author: 'SIM', files: ['src/sim/x.ts'] };
        const admission = (p: PrInfo) => reviewAdmission({
          pr: p.number, head: p.head, title: p.title, labels: [], files: p.files, landHold: null, pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 1 },
          // One FAIL with a security finding on A (the card path) · the land graph reads FAILs of the same identity through `carries`.
          reviews: [{ head: r.heads.A!, verdict: 'FAIL', reviewer: resourceFacts().review.primary, at: FAIL_AT, security: 1 }],
          waivers: readReviewWaivers(stateRoot, hold, p.number),
          carries: (kind, old) => r.door.carries(kind, old, p.head),
        }, hold);
        const ports: ReviewWaiverPorts = {
          now: () => now, stateRoot, listPrs: async () => [pr], hasFail: () => true, admission,
          pregate: p => ({ status: 'LIGHT_PASS_NOT_FULL_GATE', head: p.head, carried: false }),
          review: () => ({ reviewer: resourceFacts().review.primary, failAt: FAIL_AT, mustFix: ['edge: retry path'], securityFindings: ['secret path touched'] }),
          securityPathContact: () => false, comments: async () => [], comment: async () => true,
          prState: async () => 'OPEN', prNow: async () => pr, prUrl: n => `https://example.test/pull/${n}`, diffStats: () => '1 file changed',
          ledger, cardMessage: () => '9001', cardStatus: () => {}, crownIds: () => ['1'],
          sendBack: async () => ({ mailed: true, commented: true }), digest: async () => true, reviewHoldPolicy: () => hold, callLLM: null,
          ...(door ? { ownDiffId: (_n: number, h: string) => (shippedKey === 'own-diff' ? r.door.key(h) : null) } : {}),
        };
        return { stateRoot, ledger, pr, ports, admission, at: (d: string) => { now = new Date(d); } };
      };
      // ── with the identity door (the shipped keys) ──
      const w = world('door', true);
      const r1 = await runReviewWaiver(w.ports, policy, { root: join(w.stateRoot, 'g1') });
      const card = w.ledger.list({ status: 'open' })[0];
      w.pr.head = r.heads.B!;                       // the author merged main: same PR-own diff
      w.at('2026-12-13T04:39:00Z');
      const r2 = await runReviewWaiver(w.ports, policy, { root: join(w.stateRoot, 'g2') });
      const openAfterMerge = w.ledger.list({ status: 'open' });
      if (card) w.ledger.decide(card.id, 'a', { kind: 'human', via: 'telegram', platformUserId: '1' }, '과한 지적');
      w.at('2026-12-13T04:45:00Z');
      const r3 = await runReviewWaiver(w.ports, policy, { root: join(w.stateRoot, 'g3') });
      const waivers = readReviewWaivers(w.stateRoot, hold, PR);
      const onB = w.admission({ ...w.pr, head: r.heads.B! });
      const onD = w.admission({ ...w.pr, head: r.heads.D! }); // a later main merge on top of an own-diff fix — a different change
      const keys = ['A', 'B', 'C'].map(k => dispositionKeyOf(PR, r.heads[k]!, r.door.key(r.heads[k]!)));
      // ── the same run with no identity door (the old pr:head key) ──
      const o = world('legacy', false);
      await runReviewWaiver(o.ports, policy, { root: join(o.stateRoot, 'g1') });
      o.pr.head = r.heads.B!;
      o.at('2026-12-13T04:39:00Z');
      const legacy = await runReviewWaiver(o.ports, policy, { root: join(o.stateRoot, 'g2') });
      ctx.recorder.event('review-waiver-same-diff-carry', {
        shippedKey, shippedCarry, escalated: r1.escalated.length, voidedOnMerge: r2.voided.length, escalatedOnMerge: r2.escalated.length,
        openAfterMerge: openAfterMerge.length, signed: r3.signed, waivers: waivers.map(x => ({ head: x.head.slice(0, 12), via: x.via, evidence: x.evidence })),
        onB, onD: { admit: onD.admit }, keysEqualAB: keys[0] === keys[1], keysEqualAC: keys[0] === keys[2], legacyVoided: legacy.voided.length,
      });
      const problems = [
        shippedKey !== 'own-diff' ? `shipped identity.disposition_key is ${shippedKey ?? 'absent'} (want own-diff)` : '',
        !shippedCarry ? 'shipped waiver.head_exact_same_diff must be true' : '',
        r1.escalated.length !== 1 || !card ? 'the security FAIL on A must raise one crown card' : '',
        r2.voided.length !== 0 || r2.escalated.length !== 0 || openAfterMerge.length !== 1 ? 'a main-merge-only head must keep the open card (no void · no second card)' : '',
        r3.signed.length !== 1 || waivers.length !== 1 || waivers[0]!.head !== r.heads.B || (waivers[0]!.evidence as { signedHead?: string } | undefined)?.signedHead !== r.heads.A
          ? 'the YES must be written for the current head B with the signed head A as evidence' : '',
        !onB.admit || onB.via !== 'waiver' ? `head B must be admitted by the crown waiver (got ${JSON.stringify(onB)})` : '',
        onD.admit ? 'an own-diff change (C, merged as D) must not be covered by the signature' : '',
        keys[0] !== keys[1] || keys[0] === keys[2] ? 'disposition keys: A ≡ B (main merge) and A ≠ C (own-diff change)' : '',
        legacy.voided.length !== 1 ? 'without the door the old pr:head key voids the card on the main merge (the before shape)' : '',
      ].filter(Boolean);
      return problems.length ? { ok: false, reason: problems[0]!, diff: problems.join('\n') } : { ok: true };
    } finally { rmSync(r.cwd, { recursive: true, force: true }); rmSync(root, { recursive: true, force: true }); }
  },
}];
