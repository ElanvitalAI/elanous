// REVIEW-DELTA-CITES-CURRENT-LINE — a delta answer quotes a line of the code as it is now; an OPEN answer without one is asked once more.
// 12-22/23: 177 of 392 OPEN answers in 24 hours said only that the code was not in view (#51295, #51500, #50847, #50784 among them).
// The real review command runs on a saved first review and a repaired head. Only GitHub and the model's words are scripted.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { reviewPullRequest } from '../../../agent-substrate/pr-reviewer.js';
import { runSelfReviewCliCommand } from '../../../agent-substrate/self-review-cli.js';
import { harness, HEAD_A, HEAD_NORMAL, OPTS } from '../judge/review-verdict-devices.js';
import type { SimWorldScenario } from '../types.js';

const FIRST = '`src/ledger.ts` 의 `decide` 는 잘린 마지막 줄 뒤에 새 줄을 이어 쓴다';
const SECOND = '`src/copy.ts` 의 `own` 은 받은 줄을 얼린 채로 넘긴다';
const LINE = "if (size > read) throw new Error('incomplete last line');";
const COPY = 'return events.map(event => structuredClone(event));';
const FILES: Record<string, string> = {
  'src/ledger.ts': `export function decide() {\n${'  step();\n'.repeat(4_000)}  ${LINE}\n}\n// END_OF_LEDGER`,
  'src/copy.ts': `export function own(events) {\n  ${COPY}\n}\n`,
  'src/guard.ts': `export const guard = 'closed at the boundary';\ncloseAtTheBoundary();\ncloseAtTheBoundary();\n// END_OF_GUARD`,
};
const change = (path: string) => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old()\n+repair()\n`;
// The PR changes all three files. The repair after the first review touches only one of them, so the reviewer sees the others cut short.
const WHOLE_PR = ['src/x.ts', 'src/ledger.ts', 'src/copy.ts'].map(change).join('');
const answer = (verdict: string, ...rows: string[]) => [`VERDICT: ${verdict}`, 'REQUIREMENTS:', ...rows.map(row => `- ${row}`)].join('\n');
const UNSEEN = 'OPEN | 안 보임 src/ledger.ts';

interface Case { id: string; findings: string[]; replies: Array<string | Error>; calls: number; verdict: 'pass' | 'fail'; shows?: string; says?: string; local?: string; cites?: object; since?: string | null }
const CASES: Case[] = [
  { id: 'C1 not in view, then the line is there: closed', findings: [FIRST], calls: 2, verdict: 'pass', cites: { asked: [1], closed: [1], open: [] },
    replies: [answer('FAIL', `DELTA-FINDING 1: ${UNSEEN}`), answer('PASS', `DELTA-FINDING 1: FIXED | 인용 src/ledger.ts:4002 "${LINE}" 길이가 다르면 멈춘다`)] },
  { id: 'C2 not in view, then a line that is not in the file: stays open', findings: [FIRST], calls: 2, verdict: 'fail', says: '안 보임', cites: { asked: [1], closed: [], open: [1] },
    replies: [answer('FAIL', `DELTA-FINDING 1: ${UNSEEN}`), answer('PASS', 'DELTA-FINDING 1: FIXED | 인용 src/ledger.ts:4002 "if (cut) refuseTheWrite(path);"')] },
  { id: 'C3 not in view, then FIXED without a line: stays open', findings: [FIRST], calls: 2, verdict: 'fail', says: '안 보임', cites: { asked: [1], closed: [], open: [1] },
    replies: [answer('FAIL', `DELTA-FINDING 1: ${UNSEEN}`), answer('PASS', 'DELTA-FINDING 1: FIXED | 고쳐졌다')] },
  { id: 'C4 open with its line: not asked again', findings: [FIRST], calls: 1, verdict: 'fail', says: 'step();',
    replies: [answer('FAIL', 'DELTA-FINDING 1: OPEN | 인용 src/ledger.ts:1 "export function decide() {" 뒤로 step(); 만 부른다')] },
  { id: 'C5 open with a made-up line: asked, and the real reason is kept', findings: [FIRST], calls: 2, verdict: 'fail', says: '실제 이유', cites: { asked: [1], closed: [], open: [1] },
    replies: [answer('FAIL', 'DELTA-FINDING 1: OPEN | 인용 src/ledger.ts:9 "append(path, everything);"'), answer('FAIL', 'DELTA-FINDING 1: OPEN | 인용 src/ledger.ts:1 "export function decide() {" 실제 이유')] },
  { id: 'C6 a file outside the finding is named: it is shown', findings: [FIRST], calls: 2, verdict: 'pass', shows: 'END_OF_GUARD', cites: { asked: [1], closed: [1], open: [] },
    replies: [answer('FAIL', 'DELTA-FINDING 1: OPEN | 안 보임 src/guard.ts'), answer('PASS', 'DELTA-FINDING 1: FIXED | 인용 src/guard.ts:1 "export const guard = \'closed at the boundary\';"')] },
  { id: 'C7 a finding left out of the answer is asked again', findings: [SECOND, FIRST], calls: 2, verdict: 'fail', says: 'structuredClone', cites: { asked: [2], closed: [2], open: [] },
    replies: [answer('FAIL', `DELTA-FINDING 1: OPEN | 인용 src/copy.ts:2 "${COPY}"`), answer('PASS', `DELTA-FINDING 2: FIXED | 인용 src/ledger.ts:4002 "${LINE}"`)] },
  { id: 'C8 left out twice: stays open', findings: [SECOND, FIRST], calls: 2, verdict: 'fail', says: 'decide', since: null, cites: { asked: [2], closed: [], open: [] },
    replies: [answer('FAIL', `DELTA-FINDING 1: FIXED | 인용 src/copy.ts:2 "${COPY}"`, 'DELTA-FINDING 7: OPEN | 다른 번호'), answer('PASS', 'DELTA-FINDING 7: FIXED | 다른 번호')] },
  { id: 'C9 a finding that names only a function: the changed file that holds it is shown', findings: ['`decide` 는 잘린 마지막 줄 뒤에 새 줄을 이어 쓴다'], calls: 2, verdict: 'pass', cites: { asked: [1], closed: [1], open: [] },
    replies: [answer('FAIL', 'DELTA-FINDING 1: OPEN | 코드가 잘려 있다'), answer('PASS', `DELTA-FINDING 1: FIXED | 인용 src/ledger.ts:4002 "${LINE}"`)] },
  { id: 'C10 a part of a line: stays open', findings: [FIRST], calls: 2, verdict: 'fail', says: '안 보임', cites: { asked: [1], closed: [], open: [1] },
    replies: [answer('FAIL', `DELTA-FINDING 1: ${UNSEEN}`), answer('PASS', 'DELTA-FINDING 1: FIXED | 인용 src/ledger.ts:4002 "if (size > read)"')] },
  { id: 'C11 a repeated line at another number: stays open', findings: [FIRST], calls: 2, verdict: 'fail', says: '안 보임', cites: { asked: [1], closed: [], open: [1] },
    replies: [answer('FAIL', 'DELTA-FINDING 1: OPEN | 안 보임 src/guard.ts'), answer('PASS', 'DELTA-FINDING 1: FIXED | 인용 src/guard.ts:9 "closeAtTheBoundary();"')], shows: 'END_OF_GUARD' },
  { id: 'C12 a local file of the same name with other lines: only the reviewed commit counts', findings: [FIRST], local: 'refuse_the_cut_line_here();', calls: 2, verdict: 'fail', says: '안 보임', cites: { asked: [1], closed: [], open: [1] },
    replies: [answer('FAIL', `DELTA-FINDING 1: ${UNSEEN}`), answer('PASS', 'DELTA-FINDING 1: FIXED | 인용 src/ledger.ts:1 "refuse_the_cut_line_here();"')] },
  { id: 'E1 the second question fails: stays open', findings: [FIRST], calls: 2, verdict: 'fail', says: '안 보임', cites: { asked: [1], closed: [], open: [1], failed: 'busy' },
    replies: [answer('FAIL', `DELTA-FINDING 1: ${UNSEEN}`), new Error('busy')] },
  { id: 'E2 only the asked finding is judged again', findings: [SECOND, FIRST], calls: 2, verdict: 'fail', says: 'structuredClone', cites: { asked: [2], closed: [2], open: [] },
    replies: [answer('FAIL', `DELTA-FINDING 1: OPEN | 인용 src/copy.ts:2 "${COPY}"`, `DELTA-FINDING 2: ${UNSEEN}`),
      answer('PASS', `DELTA-FINDING 1: FIXED | 인용 src/copy.ts:2 "${COPY}"`, `DELTA-FINDING 2: FIXED | 인용 src/ledger.ts:4002 "${LINE}"`)] },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-DELTA-CITES-CURRENT-LINE',
  title: 'A delta review quotes a real line of the current code, or is asked once more with the whole file',
  async run(ctx) {
    const old = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
    const failures: string[] = [];
    try {
      const results = join(ctx.universeRoot, 'review-results');
      mkdirSync(results, { recursive: true });
      for (const [i, c] of CASES.entries()) {
        const pr = String(58_000 + ctx.seed * 100 + i);
        const at = '2026-12-22T22:00:00Z';
        writeFileSync(join(results, `pr-${pr}-${HEAD_A.slice(0, 12)}.json`), JSON.stringify({ pr, headCommit: HEAD_A, reviewed: true, verdict: 'fail', at,
          reviewedAt: Date.parse(at), mustFix: c.findings, shouldFix: [], reviewInputChars: 100_000, reviewDurationMs: 60_000 }));
        const h = harness({ ghDiff: { status: 0, stdout: WHOLE_PR, stderr: '' } });
        const prompts: string[] = [];
        h.deps.reviewPullRequest = reviewPullRequest;
        h.deps.makeApiLlm = (() => async (prompt: string) => {
          const reply = c.replies[prompts.push(prompt) - 1];
          if (reply === undefined || reply instanceof Error) throw reply ?? new Error('asked too often');
          return reply;
        }) as typeof h.deps.makeApiLlm;
        const gh = h.deps.gh;
        h.deps.gh = (args, timeout) => {
          const path = /\/contents\/([^?]+)/.exec(args[1] ?? '')?.[1];
          if (args[0] === 'api' && path) return FILES[path] ? { status: 0, stdout: FILES[path], stderr: '' } : { status: 1, stdout: '', stderr: 'HTTP 404' };
          return args[0] === 'api' && args[1]?.includes('/compare/')
            ? { status: 0, stderr: '', stdout: args.includes('Accept: application/vnd.github.diff') ? args[1].includes(`/${HEAD_A}...`) ? change('src/x.ts') : WHOLE_PR : JSON.stringify({ status: 'ahead', merge_base_commit: { sha: HEAD_A }, ahead_by: 1,
              commits: [{ sha: HEAD_NORMAL, parents: [{ sha: HEAD_A }] }] }) } : gh(args, timeout);
        };
        const local = c.local;
        if (local) h.deps.readReferencedFile = () => ({ kind: 'ok', contents: local });
        const out = await runSelfReviewCliCommand([pr], { ...OPTS, json: true, ...(c.since === null ? {} : { sinceReview: c.since ?? 'pr' }), ...(local ? { context: ['src/ledger.ts'] } : {}) }, h.deps);
        const row = (out.results[0] ?? {}) as { reviewed?: boolean; refusal?: string; verdict?: string; mustFix?: string[]; deltaCites?: object };
        const passed = row.verdict !== 'fail';
        const whole = c.calls === 1 || !!prompts[1]?.includes(c.shows ?? 'END_OF_LEDGER') && prompts[1].includes('다시 묻는 지적') && !(c.shows && prompts[0]!.includes(c.shows));
        const ok = row.reviewed === true && !row.refusal && prompts.length === c.calls && whole && passed === (c.verdict === 'pass') && (row.mustFix?.length ?? 0) === (c.verdict === 'pass' ? 0 : 1)
          && (!c.says || !!row.mustFix?.[0]?.includes(c.says)) && JSON.stringify(row.deltaCites) === JSON.stringify(c.cites);
        ctx.recorder.event('review.delta-cites', { id: c.id, calls: prompts.length, verdict: row.verdict, must: row.mustFix, cites: row.deltaCites, ok });
        if (!ok) failures.push(`${c.id}: calls=${prompts.length} whole=${whole} ${JSON.stringify(row).slice(0, 700)}`);
      }
    } finally {
      if (old === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = old;
    }
    return failures.length ? { ok: false, reason: 'delta answers', diff: failures.join('\n') } : { ok: true };
  },
}];
