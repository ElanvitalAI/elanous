// SIM-WORLD op-channel · OP-PLAN-LIMIT (PLAN-LIMIT-NO-OP-MAIL · 대표 11-30 06:5x «정해진 답이 있는 꼴은 OP 에 올리지 않는다 · 질문이
// 안 생기는 구조»). Live: 4 of 13 ✋ in OP's inbox at 06:4x were one family, «plan-limit · auto-continue cap 10/10», from
// HAND-05 · 10 · 08 · 13. That is the TUI's own auto-continue cap, and it has a fixed answer. Each seed sends a seeded number
// of these ✋ (1–5) from one hand to OP, through the REAL route (hand-routes.yaml), into a REAL MsgStore inside the universe,
// and runs the REAL resolver tick (writer-resolver.ts) after each one. The hand's own commit (progress, seeded) is a literal
// port. Five seeds per run, `--engine both` for both engines, literal expectations (rule 11):
//   route  → every ✋ goes to DSP, never OP (a relieved rung)
//   hits 1–2 → «재개» · hit ≥ 3 with the hand's own commit → «재개(상한 1회 연장)» · hit ≥ 3 without → «주차» to the hand ⊕ ONE
//   card per ✋ to DSP (the ✋ closes, so the ladder never climbs to OP)
//   OP mail = 0 in every case
import { join } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import { buildFederationLadder } from '../../../msg/hand-raise-ladder.js';
import { routeHandBlock } from '../../../kit/mail-route/hand-route.js';
import { PLAN_LIMIT_AUTO_ANSWER, PLAN_LIMIT_PARK_ANSWER, PLAN_LIMIT_PROGRESS_ANSWER, runWriterCheckResolver, type WriterCheckPorts } from '../../../steward/space/writer-resolver.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const pick = (rnd: () => number, lo: number, hi: number): number => lo + Math.floor(rnd() * (hi - lo + 1));

function planLimitSeed(root: string, seed: number, rnd: () => number): SimWorldScenarioOutcome | Record<string, unknown> {
  const seat = `HAND-${10 + seed}`;
  const hits = pick(rnd, 1, 5);
  const progress = rnd() < 0.5;
  const store = new MsgStore(join(root, `plan-limit-s${seed}.db`));
  try {
    const ladder = buildFederationLadder({ spaces: [{ coordinator: 'OP', seats: ['OP', seat] }] });
    const ports: WriterCheckPorts = {
      worktreeOf: () => null, uncommitted: () => [], openPrs: () => [],
      recentCommits: () => (progress ? [{ sha: `c0ffee${seed}0000`, seat, files: ['src/x.ts'] }] : [{ sha: `bead${seed}00000`, seat: 'HAND-99', files: ['src/x.ts'] }]),
    };
    const deps = { ladder, now: () => Date.now(), raiseDecision: () => {}, ports };
    const answers: string[] = [];
    for (let i = 1; i <= hits; i += 1) {
      const detail = `plan-limit · auto-continue cap 10/10 (not an LLM quota) · open steps: step ${i}`;
      const route = routeHandBlock({ seat, defaultTo: 'OP', reason: 'HUMAN_DECISION', cause: 'plan-limit', detail });
      if (route.to !== 'DSP') return fail('plan-limit-route', `seed ${seed} hit ${i}: to ${route.to}`);
      store.append({ from: seat, to: route.to, kind: 'request', intent: 'decision', correlationId: `blk-${seed}-${i}`,
        body: `[✋ NEED HUMAN · ${seat}] ${detail}`, refs: [`block:blk-${seed}-${i}`, `seat:${seat}`, 'reason:HUMAN_DECISION', 'cause:plan-limit'] });
      const report = runWriterCheckResolver(store, deps);
      const a = report.resolved.length === 1 ? report.resolved[0]!.answer : null;
      answers.push(a === PLAN_LIMIT_AUTO_ANSWER ? 'resume' : a === PLAN_LIMIT_PROGRESS_ANSWER ? 'extend' : a === PLAN_LIMIT_PARK_ANSWER ? 'park' : `other:${report.resolved.length}`);
    }
    const want = Array.from({ length: hits }, (_, i) => (i < 2 ? 'resume' : progress ? 'extend' : 'park'));
    if (JSON.stringify(answers) !== JSON.stringify(want)) return fail('plan-limit-answers', `seed ${seed} (hits ${hits} · progress ${progress}): ${JSON.stringify(answers)} want ${JSON.stringify(want)}`);
    const rows = store.db.query('SELECT recipient, refs_json FROM msg_messages').all() as Array<{ recipient: string; refs_json: string | null }>;
    const toOp = rows.filter((r) => r.recipient === 'OP').length;
    if (toOp !== 0) return fail('plan-limit-op-mail', `seed ${seed}: ${toOp} mail(s) to OP`);
    const cards = rows.filter((r) => (r.refs_json ?? '').includes('plan-limit-card'));
    const wantCards = progress ? 0 : Math.max(0, hits - 2);
    if (cards.length !== wantCards || cards.some((c) => c.recipient !== 'DSP')) return fail('plan-limit-cards', `seed ${seed}: ${JSON.stringify(cards)} want ${wantCards} to DSP`);
    return { seed, seat, hits, progress, answers, toOp, cards: cards.length };
  } finally { store.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OP-PLAN-LIMIT',
  title: 'plan-limit ✋ (the TUI auto-continue cap) never mails OP: routed to DSP · resumed twice · then extended once on the hand\'s own commit, else one card to DSP (5 seeds)',
  async run(ctx) {
    const rows: Record<string, unknown>[] = [];
    for (let i = 0; i < 5; i += 1) {
      const out = planLimitSeed(ctx.universeRoot, ctx.seed + i, ctx.random);
      if ('ok' in out && out.ok === false) return out as SimWorldScenarioOutcome;
      rows.push(out);
    }
    ctx.recorder.event('op-channel:plan-limit', { engine: ctx.engine, seeds: [ctx.seed, ctx.seed + 4], rows });
    return { ok: true };
  },
}];
