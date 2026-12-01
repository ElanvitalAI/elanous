// SIM-WORLD supervisors — JUDGE-STANDARD-ONE-YAML (0.4.2 P0 · 대표 12-01 «초록 0/10 · 증거 형식 사유 NOT_SIGNED 18칸»). The 12-01 night
// replayed: JUD wrote 18 yellow cells «같은 head LIGHT focused exit 0 이지만 파일별 원출력 미확보 · NOT_SIGNED» — a refusal stricter
// than graphs/policies/judge-standards.yaml evidence_standard. Each scene drives the REAL judge-butler wake (wakeButler → runTick →
// planTick(evidenceStd) → judgeCell → the kit strictRefusal · disputeOf) over facts from the REAL collector; only the outside is
// faked (gh pr view · the receipt · the LLM judgment · the checklist write · the mail store, idempotent by key). The seed shuffles
// the cell order and the JUD write times only — the outcome is deterministic. Five seeds per scene, both engines.
// Expectations are independent literals (rule 11).
//   JB-STD-ONE-YAML-EVIDENCE  18 JUD yellow writes, every PR merged ⊕ same-head receipt ⊕ focused exit 0:
//                             14 unkeyed + 1 «근거키: raw-output-per-file» (not_required) → dispute (ONE OP card ⊕ ONE owner FU) + sign
//                             2 security-4 paths → never signed by the butler (JUD's own · author review request)
//                             1 «근거키: focused-new-failure» → stands (lesson · sign 0)
//                             JUD reverts a disputed cell on the same evidence → a veto (sign 0 · no second dispute)
//   JB-STD-ONE-YAML-RECEIPT   receiptValidity (pure): head differs · delta = main merges only → valid via main-merges-only
//                             (changed-tsc · rules) · the delta changed an own file → delta-focused on that file, no full re-gate
// Every scene: mail to a judge tab (JUD* · REVIEW-*) = 0.
import { join } from 'node:path';
import type { ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { loadJudgeStandards, receiptValidity } from '../../../kit/judge-standards/index.js';
import type { SimWorldEngine, SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';
import { fail, row, same, wake, yellow } from './judge-binding.js';
import { declared } from './judge-sim-receipt.js';

const SEC_FILE = 'src/shell-runner/dispatch.ts'; // remote-exec (graphs/policies/security4-paths.yaml)
interface Mail { readonly key: string; readonly to: string; readonly body: string }
const mailbox = () => {
  const mails: Mail[] = [];
  const post: ButlerPorts['post'] = (key, to, body) => { if (mails.some(m => m.key === key)) return null; mails.push({ key, to, body }); return 900 + mails.length; };
  return { mails, post };
};
const judgeTabMail = (mails: readonly Mail[]): Mail[] => mails.filter(m => /^(JUD|REVIEW)/u.test(m.to.toUpperCase()) && m.to.toUpperCase() !== 'JUDGE-BUTLER');

async function scene(ctx: SimWorldScenarioContext, tag: string, body: (seed: number, engine: SimWorldEngine) => Promise<SimWorldScenarioOutcome | null>): Promise<SimWorldScenarioOutcome> {
  for (const seed of [0, 1, 2, 3, 4].map(i => ctx.seed + i)) { const out = await body(seed, ctx.engine); if (out) return out; }
  ctx.recorder.event('judge-standard-one-yaml:scene', { scenario: ctx.scenarioId, engine: ctx.engine, seeds: 5, tag });
  return { ok: true };
}

/** Deterministic per-seed shuffle (LCG) — order only, never the outcome. */
const shuffle = <T>(xs: readonly T[], seed: number): T[] => {
  let s = (seed * 2654435761) >>> 0;
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) { s = (s * 1103515245 + 12345) >>> 0; const j = s % (i + 1); [out[i], out[j]] = [out[j]!, out[i]!]; }
  return out;
};

/** The 12-01 night wording (no key) — literal. */
const NIGHT = (pr: number): string => `#${pr} merged · 같은 head LIGHT focused exit 0 이지만 파일별 원출력 미확보 · NOT_SIGNED (JUD 12-01)`;
const judYellow = (id: string, evidence: string, at: string): CellIn => ({ ...yellow(id, evidence), updatedBy: 'JUD', updatedAt: at });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'JB-STD-ONE-YAML-EVIDENCE',
    title: 'judge-standard-one-yaml: 18 JUD yellow writes (merged · same-head receipt · focused exit 0) — 14 unkeyed + 1 not_required key → dispute (ONE OP card ⊕ ONE owner FU) + butler sign · 2 security-4 paths → sign 0 (JUD\'s own) · «근거키: focused-new-failure» → stands (sign 0) · JUD re-revert on the same evidence → veto, no second dispute · judge tab mail 0',
    async run(ctx) {
      return scene(ctx, 'evidence', async (seed, engine) => {
        const { stem, pr } = row(seed);
        const plain = Array.from({ length: 14 }, (_, i) => `${stem}-N${String(i + 1).padStart(2, '0')}`);
        const [sec1, sec2, keyed, raw] = [`${stem}-SEC1`, `${stem}-SEC2`, `${stem}-KEY`, `${stem}-RAW`];
        const ids = [...plain, sec1, sec2, keyed, raw];
        const prOf = new Map(ids.map((id, i) => [id, pr + i] as const));
        const secPrs = new Set([prOf.get(sec1)!, prOf.get(sec2)!]);
        const evidenceOf = (id: string): string => {
          const n = prOf.get(id)!;
          if (id === keyed) return `${NIGHT(n)}\nNOT_SIGNED 근거키: focused-new-failure (src/sim-${n}.test.ts)`;
          if (id === raw) return `${NIGHT(n)}\n근거키: raw-output-per-file`;
          return NIGHT(n);
        };
        const order = shuffle(ids, seed);
        const cells = order.map((id, i) => judYellow(id, evidenceOf(id), `2026-11-28T01:${String(10 + ((seed * 7 + i) % 49)).padStart(2, '0')}:00.000Z`));
        const prs = order.map(id => declared(prOf.get(id)!, id));
        const box = mailbox();
        const tag = `one-yaml-${engine}-s${seed}`;
        const more = { ports: { post: box.post }, files: (n: number) => (secPrs.has(n) ? [SEC_FILE] : [`src/sim-${n}.ts`]) };
        const out = await wake(ctx, tag, engine, cells, prs, [], undefined, undefined, more);
        const wantSigned = [...plain, raw].sort();
        if (!same(out.signed, wantSigned)) return fail('signed', `seed ${seed} ${engine}: ${JSON.stringify(out.signed)} (want ${JSON.stringify(wantSigned)}) · why ${JSON.stringify(out.why)} · refused ${JSON.stringify(out.refused)}`);
        // the executed plan (cases.jsonl): dispute for the 15 signed · lesson (veto) for the keyed one · never for security-4
        const cases = fileMemory(join(ctx.universeRoot, tag, 'butler')).cases(1000);
        const disputed = [...new Set(cases.filter(c => c.kind === 'standard-dispute').map(c => c.subject))].sort();
        if (!same(disputed, wantSigned)) return fail('dispute-cases', `seed ${seed} ${engine}: ${JSON.stringify(disputed)}`);
        const lessons = [...new Set(cases.filter(c => c.kind === 'lesson').map(c => c.subject))];
        if (!same(lessons, [keyed])) return fail('keyed-stands', `seed ${seed} ${engine}: lessons ${JSON.stringify(lessons)}`);
        // ONE OP dispute card ⊕ ONE owner (TC) FU request per disputed cell
        const cards = box.mails.filter(m => m.key.startsWith('std-dispute:'));
        const fus = box.mails.filter(m => m.key.startsWith('std-fu:'));
        if (cards.length !== 15 || cards.some(m => m.to !== 'OP') || fus.length !== 15 || fus.some(m => m.to !== 'TC'))
          return fail('dispute-mail', `seed ${seed} ${engine}: cards ${cards.length} fus ${fus.length} ${JSON.stringify(box.mails.map(m => [m.key, m.to]))}`);
        const cardOf = (id: string) => cards.find(m => m.key.startsWith(`std-dispute:${id}:`))?.body ?? '';
        if (!cardOf(plain[0]!).startsWith(`[판정 집사 → OP · 이의] ${plain[0]} — JUD 의 기준보다 엄격한 거절(근거키 없음`))
          return fail('card-no-key', `seed ${seed} ${engine}: ${cardOf(plain[0]!)}`);
        if (!cardOf(raw).includes('근거키 raw-output-per-file = not_required')) return fail('card-not-required', `seed ${seed} ${engine}: ${cardOf(raw)}`);
        const fuRaw = fus.find(m => m.key.startsWith(`std-fu:${raw}:`))?.body ?? '';
        if (!fuRaw.startsWith(`[판정 집사 · FU 요청] ${raw}: 기준 충족으로 서명`) || !fuRaw.includes('파일별 원출력 미확보')) return fail('fu-body', `seed ${seed} ${engine}: ${fuRaw}`);
        // security-4: no sign, no dispute — the author review request (never a judge tab)
        const secReq = box.mails.filter(m => m.key === `security:${sec1}` || m.key === `security:${sec2}`);
        if (secReq.length !== 2 || secReq.some(m => m.to !== 'TC')) return fail('security-4', `seed ${seed} ${engine}: ${JSON.stringify(box.mails.filter(m => m.key.startsWith('security:')))}`);
        // JUD reverts a disputed cell on the same evidence → a veto: sign 0 and no second dispute card
        const back = plain[seed % plain.length]!;
        const again = await wake(ctx, tag, engine, [judYellow(back, `${evidenceOf(back)}\nNOT_SIGNED 유지 (JUD 12-01 재확인)`, '2026-11-28T01:59:00.000Z')],
          [declared(prOf.get(back)!, back)], [], undefined, undefined, more);
        if (again.signed.length) return fail('re-revert-signed', `seed ${seed} ${engine}: ${JSON.stringify(again.signed)}`);
        if (box.mails.filter(m => m.key.startsWith(`std-dispute:${back}:`)).length !== 1) return fail('re-revert-dispute', `seed ${seed} ${engine}: ${JSON.stringify(box.mails.map(m => m.key))}`);
        if (judgeTabMail(box.mails).length) return fail('judge-tab-mail', `seed ${seed} ${engine}: ${JSON.stringify(judgeTabMail(box.mails))}`);
        ctx.recorder.event('judge-standard-one-yaml:evidence', { seed, engine, signed: out.signed.length, mails: box.mails.length });
        return null;
      });
    },
  },
  {
    id: 'JB-STD-ONE-YAML-RECEIPT',
    title: 'judge-standard-one-yaml: receipt validity by delta — head differs, delta = main merges only → valid via main-merges-only (changed-tsc · rules) · the delta changed src/a.ts → not valid, own-delta, focused re-run for src/a.ts only, no full re-gate',
    async run(ctx) {
      const policy = loadJudgeStandards();
      return scene(ctx, 'receipt', async (seed, engine) => {
        const h = (c: string) => `${c}${seed}`.repeat(20).slice(0, 40);
        const [rh, hh] = [h('a'), h('b')];
        const a = receiptValidity({ receiptHead: rh, head: hh, ownDiffEqual: false, mainMergesOnly: true, ownFilesChanged: [] }, policy);
        const gotA = [a.valid, a.via, a.valid ? a.lightChecks : null];
        if (!same(gotA, [true, 'main-merges-only', ['changed-tsc', 'rules']])) return fail('main-merges-only', `seed ${seed} ${engine}: ${JSON.stringify(a)}`);
        const b = receiptValidity({ receiptHead: rh, head: hh, ownDiffEqual: false, mainMergesOnly: false, ownFilesChanged: ['src/a.ts'] }, policy);
        const gotB = [b.valid, b.via, b.valid ? null : b.rerunFocusedFor, b.valid ? null : b.fullRegate];
        if (!same(gotB, [false, 'own-delta', ['src/a.ts'], false])) return fail('own-delta', `seed ${seed} ${engine}: ${JSON.stringify(b)}`);
        ctx.recorder.event('judge-standard-one-yaml:receipt', { seed, engine });
        return null;
      });
    },
  },
];
