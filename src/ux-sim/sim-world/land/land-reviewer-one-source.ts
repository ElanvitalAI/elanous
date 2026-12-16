// LAND-REVIEWER-ONE-SOURCE scene — the land door's reviewer check (the exact command the seat tool land-enqueue.sh runs:
// `bun scripts/land-review-accept.ts <result>`) over saved review results in this universe, with the shipped review.yaml.
// No shadow mode: the scene runs the live command and its rc/stdout are the door's verdict.
//   ① gemini-acp (agy neon) clear verdict → ok (12-16 #47005 was refused and re-reviewed by terra)
//   ② GLM verdict (even under an allowed reviewer id) → refuse review-reviewer-forbidden
//   ③ unknown reviewer → refuse review-reviewer-unknown
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadReviewMixPolicy, reviewerModel } from '../../../kit/review-mix/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const head = '56a5c8553593'.padEnd(40, '0');

// Model values come from the shipped policy (resource-facts route of gemini-acp · uses.yaml forbid), not literals.
function cases() {
  const policy = loadReviewMixPolicy();
  const gemini = reviewerModel('gemini-acp', policy);
  const forbidden = `fixture/${policy.forbid[0]}-model`;
  return [
    { name: 'gemini-acp-clear', doc: { pr: 47005, headCommit: head, reviewer: 'gemini-acp', model: `acp:agy/${gemini}`, verdict: 'pass', mustFix: [] }, rc: 0, line: 'ok gemini-acp mix-reviewer' },
    { name: 'glm-verdict', doc: { pr: 47005, headCommit: head, reviewer: 'gemini-acp', model: forbidden, verdict: 'pass', mustFix: [] }, rc: 1, line: 'refuse review-reviewer-forbidden:' },
    { name: 'unknown-reviewer', doc: { pr: 47005, headCommit: head, reviewer: 'unknown-fixture', model: 'fixture-model', verdict: 'pass', mustFix: [] }, rc: 1, line: 'refuse review-reviewer-unknown:' },
  ] as const;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REVIEWER-ONE-SOURCE',
  title: 'Land door accepts the review.yaml reviewers (gemini-acp) · refuses GLM and unknown reviewers',
  async run(ctx) {
    for (const c of cases()) {
      const file = join(ctx.universeRoot, `pr-47005-${c.name}.json`);
      writeFileSync(file, JSON.stringify(c.doc));
      const r = spawnSync('bun', [join(repo, 'scripts/land-review-accept.ts'), file], { cwd: repo, encoding: 'utf8', timeout: 60_000 });
      const line = (r.stdout ?? '').trim();
      ctx.recorder.event('land-review-accept', { case: c.name, rc: r.status, line });
      if (r.status !== c.rc || !line.startsWith(c.line)) {
        return simWorldFailure(`${c.name}: expected rc=${c.rc} «${c.line}…» · observed rc=${r.status} «${line}» ${(r.stderr ?? '').slice(0, 300)}`);
      }
    }
    return { ok: true };
  },
}];
