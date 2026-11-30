// SIM-WORLD supervisors — JUD-LOOP-STANDARDS (0.4.1 P0 · CEO 11-30 18:4x). The JUD coordinator tab's judgments (criteria ·
// HOLD · veto · objections) as graphs/policies/judge-standards.yaml ⊕ the L0 (OP) ladder. Each scene drives the REAL judge-butler
// wake (wakeButler → runTick → judgeCell → the kit decideStanding) and the REAL hold ledger under the scene root; only the outside
// is faked (gh pr view · the receipt · Terra · the LLM judgment · the checklist write · the mail store, idempotent by key).
// Five seeds per scene, both engines. Expectations are independent literals (rule 11).
//   JB-STD-SIGN-RETURN  criterion met → signed · a cited must unmet on a money path → not signed, the must back to the cell owner
//                       (one mail «필수 반송») · the same cited gap on an ordinary path → signed «리젝된 지적» (과한 지적 = 리젝 기록)
//   JB-STD-SEC-VETO     a Terra security finding → HOLD on the cell (policy row · by the butler) + ONE OP card · never signed while
//                       held · the finding closed (Terra pass) → the butler lifts its own HOLD → signed next tick · an unreviewed
//                       security-4 path → ONE review request to the author (not a judge tab)
//   JB-STD-L0-CARD      a sign that does not verify → ONE OP card (out of the table) across two wakes · the table itself: criteria
//                       change ×2 = ONE «YAML PR» answer · security-4 dispute = the only CEO card (via OP) · style dispute = OP card ·
//                       real data-loss finding = veto · style finding = reject
// Every scene: mail to a judge tab (JUD* · REVIEW-*) = 0.
import { join } from 'node:path';
import { addHold, liftHold, readHolds } from '../../../hold-ledger/hold-ledger.js';
import { VETO_POLICY_ROW, type ButlerPorts } from '../../../judge-butler/body.js';
import { decideStanding, loadJudgeStandards, type StandardCase } from '../../../kit/judge-standards/index.js';
import type { SimWorldEngine, SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';
import { CRITERION, fail, NOW, row, same, wake, yellow } from './judge-binding.js';
import { declared } from './judge-sim-receipt.js';

const SEC_FILE = 'src/shell-runner/dispatch.ts'; // remote-exec (graphs/policies/security4-paths.yaml)
interface Mail { readonly key: string; readonly to: string; readonly body: string }
const mailbox = () => {
  const mails: Mail[] = [];
  const post: ButlerPorts['post'] = (key, to, body) => { if (mails.some(m => m.key === key)) return null; mails.push({ key, to, body }); return 700 + mails.length; };
  return { mails, post };
};
const judgeTabMail = (mails: readonly Mail[]): Mail[] => mails.filter(m => /^(JUD|REVIEW)/u.test(m.to.toUpperCase()) && m.to.toUpperCase() !== 'JUDGE-BUTLER');

async function scene(ctx: SimWorldScenarioContext, tag: string, body: (seed: number, engine: SimWorldEngine) => Promise<SimWorldScenarioOutcome | null>): Promise<SimWorldScenarioOutcome> {
  for (const seed of [0, 1, 2, 3, 4].map(i => ctx.seed + i)) { const out = await body(seed, ctx.engine); if (out) return out; }
  ctx.recorder.event('judge-standards:scene', { scenario: ctx.scenarioId, engine: ctx.engine, seeds: 5, tag });
  return { ok: true };
}

const CLAUSE = 'same-head receipt with focused exit 0'; // verbatim in CRITERION
const citedUnmet: NonNullable<ButlerPorts['judgeCriterion']> = async input => ({ trusted: true, policyVersion: 'sim',
  requirements: input.requirements.map(r => ({ id: r.id, classification: 'must' as const, fulfilled: false, evidenceIds: [input.evidence[0]!.id], reason: 'the receipt is for another file set', gap: 'contradicted' as const, clause: CLAUSE })) });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'JB-STD-SIGN-RETURN',
    title: 'judge-standards: criterion met → signed · a cited must unmet on a money path → not signed, ONE «필수 반송» mail to the cell owner · the same cited gap on an ordinary path → signed with «리젝된 지적» · judge tab mail 0',
    async run(ctx) {
      return scene(ctx, 'sign-return', async (seed, engine) => {
        const { stem, pr } = row(seed);
        const [met, must, over] = [`${stem}-MET`, `${stem}-MUST`, `${stem}-OVER`];
        const box = mailbox();
        const a = await wake(ctx, `std-met-${engine}-s${seed}`, engine, [yellow(met, `#${pr}`)], [declared(pr, met)], [], undefined, undefined, { ports: { post: box.post } });
        const b = await wake(ctx, `std-must-${engine}-s${seed}`, engine, [yellow(must, `#${pr + 1}`)], [declared(pr + 1, must)], [], undefined, { judgeCriterion: citedUnmet },
          { ports: { post: box.post }, files: () => [`src/billing/std-${seed}.ts`] });
        const c = await wake(ctx, `std-over-${engine}-s${seed}`, engine, [yellow(over, `#${pr + 2}`)], [declared(pr + 2, over)], [], undefined, { judgeCriterion: citedUnmet },
          { ports: { post: box.post } });
        if (!same([...a.signed, ...b.signed, ...c.signed], [met, over])) return fail('signed', `seed ${seed} ${engine}: ${JSON.stringify([a.signed, b.signed, c.signed, b.refused])}`);
        if (!(c.evidence[over] ?? '').includes('리젝된 지적')) return fail('reject-record', `seed ${seed} ${engine}: ${c.evidence[over]}`);
        const ret = box.mails.filter(m => m.key.startsWith(`criterion:${must}:`));
        if (ret.length !== 1 || ret[0]!.to !== 'TC' || !ret[0]!.body.startsWith(`[판정 집사 · 필수 반송] ${must}: 필수 1 반송: 필수 미충족 — «${CLAUSE}»`))
          return fail('must-return', `seed ${seed} ${engine}: ${JSON.stringify(box.mails)}`);
        if (judgeTabMail(box.mails).length) return fail('judge-tab-mail', `seed ${seed} ${engine}: ${JSON.stringify(judgeTabMail(box.mails))}`);
        ctx.recorder.event('judge-standards:sign-return', { seed, engine, mails: box.mails.length });
        return null;
      });
    },
  },
  {
    id: 'JB-STD-SEC-VETO',
    title: 'judge-standards: a Terra security finding → policy HOLD by the butler + ONE OP card, sign 0 while held · finding closed (Terra pass) → the butler lifts its own HOLD, signed the tick after · an unreviewed security-4 path → ONE review request to the author · judge tab mail 0',
    async run(ctx) {
      return scene(ctx, 'sec-veto', async (seed, engine) => {
        const { stem, pr } = row(seed);
        const [sec, rev] = [`${stem}-SEC`, `${stem}-REV`];
        const holdRoot = join(ctx.universeRoot, `std-holds-${engine}-s${seed}`);
        const box = mailbox();
        let findings = ['secret:token printed in the dispatch log']; let terra: { verdict: string } | null = { verdict: 'fail' };
        const ports: Partial<ButlerPorts> = {
          post: box.post,
          holdVeto: input => addHold(holdRoot, { ...input, by: 'JUDGE-BUTLER' }, { now: NOW, fact: null }).id,
          liftPolicyHold: (id, reason) => { liftHold(holdRoot, id, { by: 'JUDGE-BUTLER', reason }, { now: NOW, fact: null, coordinatorsOf: () => [] }); },
        };
        const tick = () => wake(ctx, `std-sec-${engine}-s${seed}`, engine, [yellow(sec, `#${pr}`)], [declared(pr, sec)], [], undefined, undefined,
          { ports, holds: readHolds(holdRoot, NOW), files: () => [SEC_FILE], security: () => findings, terra: () => terra });
        const t1 = await tick();
        const held = readHolds(holdRoot, NOW);
        if (t1.signed.length || held.length !== 1 || held[0]!.state !== 'active' || held[0]!.policy !== VETO_POLICY_ROW || held[0]!.createdBy !== 'JUDGE-BUTLER' || !same(held[0]!.cells, [sec.toUpperCase()]))
          return fail('veto-hold', `seed ${seed} ${engine}: signed ${JSON.stringify(t1.signed)} holds ${JSON.stringify(held)}`);
        const card = box.mails.filter(m => m.key === `security:${sec}`);
        if (card.length !== 1 || card[0]!.to !== 'OP' || !card[0]!.body.startsWith(`[판정 집사 · 거부권] ${sec} #${pr} — security-4`) || !card[0]!.body.includes(`HOLD: ${held[0]!.id}`))
          return fail('op-card', `seed ${seed} ${engine}: ${JSON.stringify(box.mails)}`);
        const t2 = await tick(); // the same finding → still held, no second card
        if (t2.signed.length || box.mails.filter(m => m.key === `security:${sec}`).length !== 1) return fail('held-resign', `seed ${seed} ${engine}: ${JSON.stringify([t2.signed, box.mails.map(m => m.key)])}`);
        findings = []; terra = { verdict: 'pass' }; // the author fixed it · Terra re-reviewed clear
        const t3 = await tick();
        const after = readHolds(holdRoot, NOW)[0]!;
        if (after.state !== 'lifted' || after.closedBy !== 'JUDGE-BUTLER' || t3.signed.length) return fail('lift', `seed ${seed} ${engine}: ${JSON.stringify(after)} signed ${JSON.stringify(t3.signed)}`);
        const t4 = await tick();
        if (!same(t4.signed, [sec]) || !(t4.evidence[sec] ?? '').includes('보안 4종 경로 Terra pass 지적 0')) return fail('sign-after-lift', `seed ${seed} ${engine}: ${JSON.stringify(t4)}`);
        // an unreviewed security-4 path: one review request to the author, never a judge tab
        const r = await wake(ctx, `std-rev-${engine}-s${seed}`, engine, [yellow(rev, `#${pr + 5}`)], [declared(pr + 5, rev)], [], undefined, undefined,
          { ports: { post: box.post }, files: () => [SEC_FILE] });
        const req = box.mails.filter(m => m.key === `security:${rev}`);
        if (r.signed.length || req.length !== 1 || req[0]!.to !== 'TC' || !req[0]!.body.includes(`elanous self review ${pr + 5}`)) return fail('review-request', `seed ${seed} ${engine}: ${JSON.stringify(box.mails)}`);
        if (box.mails.filter(m => m.to === 'OP' && !m.key.startsWith('butler-digest:')).length !== 1) return fail('op-cards', `seed ${seed} ${engine}: ${JSON.stringify(box.mails.map(m => [m.key, m.to]))}`);
        if (judgeTabMail(box.mails).length) return fail('judge-tab-mail', `seed ${seed} ${engine}: ${JSON.stringify(judgeTabMail(box.mails))}`);
        ctx.recorder.event('judge-standards:sec-veto', { seed, engine, hold: after.id });
        return null;
      });
    },
  },
  {
    id: 'JB-STD-L0-CARD',
    title: 'judge-standards: a sign that does not verify → ONE OP card across two wakes (out of the table) · criteria change ×2 = ONE «YAML PR» answer · security-4 dispute = the only CEO card (via OP) · style dispute = OP card · real data-loss finding = veto · style finding = reject · judge tab mail 0',
    async run(ctx) {
      const policy = loadJudgeStandards();
      return scene(ctx, 'l0-card', async (seed, engine) => {
        const { stem, pr } = row(seed);
        const cell = `${stem}-VERIFY`;
        const box = mailbox();
        // the checklist write «succeeds» but the cell reads back yellow (another writer) — the butler cannot verify its own sign
        const sign: ButlerPorts['sign'] = () => { /* silently lost */ };
        for (let i = 0; i < 2; i++) await wake(ctx, `std-verify-${engine}-s${seed}`, engine, [yellow(cell, `#${pr}`)], [declared(pr, cell)], [], undefined, undefined, { ports: { post: box.post, sign } });
        const cards = box.mails.filter(m => m.key.startsWith(`verify-failed:${cell}:`));
        if (cards.length !== 1 || cards[0]!.to !== 'OP' || !cards[0]!.body.startsWith(`[판정 집사 → OP · 정책 밖] ${cell}`) || !cards[0]!.body.includes('추천: ')) return fail('l0-card', `seed ${seed} ${engine}: ${JSON.stringify(box.mails)}`);
        // the table (same decisions the body executes)
        const cases: StandardCase[] = [
          { kind: 'criteria-change', from: `TC-H-${seed}`, subject: 'focused-exit' },
          { kind: 'criteria-change', from: `TC-H-${seed}`, subject: 'focused-exit' },
          { kind: 'dispute', cell, cls: 'secret', from: `TC-H-${seed}`, text: 'the token print is debug-only' },
          { kind: 'dispute', cell, cls: 'style', from: 'TERRA', text: 'naming' },
          { kind: 'finding', cell, pr, finding: { cls: 'data-loss', text: 'drops the ledger row on retry', real: true } },
          { kind: 'finding', cell, pr, finding: { cls: 'style', text: 'prefer a map over a switch', real: false } },
        ];
        const out = cases.map(c => decideStanding(c, policy));
        const keys = new Set(out.flatMap(d => (d.act === 'yaml-pr' ? [d.key] : [])));
        const crown = out.flatMap(d => (d.act === 'card' && d.card.crown ? [d.card] : []));
        const opCards = out.flatMap(d => (d.act === 'card' && !d.card.crown ? [d.card] : []));
        const got = [keys.size, crown.length, crown[0]?.to, crown[0]?.key, opCards.length, opCards[0]?.to, out[4]!.act, out[5]!.act];
        const want = [1, 1, 'OP', `std-crown:${cell}:security-4-dispute`, 1, 'OP', 'veto', 'reject'];
        if (!same(got, want)) return fail('table', `seed ${seed} ${engine}: ${JSON.stringify(got)} (want ${JSON.stringify(want)})`);
        if (judgeTabMail(box.mails).length) return fail('judge-tab-mail', `seed ${seed} ${engine}: ${JSON.stringify(judgeTabMail(box.mails))}`);
        ctx.recorder.event('judge-standards:l0-card', { seed, engine });
        return null;
      });
    },
  },
];
