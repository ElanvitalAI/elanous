import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { persistReviewedResult, runSelfReviewCliCommand } from '../../../agent-substrate/self-review-cli.js';
import { createLiveReviewHold } from '../../../land-graph/review-hold.js';
import { harness, HEAD_NORMAL, OPTS } from '../judge/review-verdict-devices.js';
import type { SimWorldScenario } from '../types.js';

const A = 'src/card.ts:9 core A loses a card';
const B = 'src/card.ts:10 core B loses a node';
const pr = '49384';
const base = { pr, headCommit: HEAD_NORMAL, currentHeadCommit: HEAD_NORMAL, reviewed: true, stale: false, verdict: 'fail', findings: [{ text: A, class: 'core' }], at: '2026-12-15T18:45:00Z' };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49384', title: 'Same-head open core survives empty diff and a distinct FAIL',
  async run(ctx) {
    const old = process.env.ELANOUS_STATE_DIR, oldSource = process.env.ELANOUS_STATE_DIR_SOURCE;
    const failures: string[] = [];
    const check = (id: string, ok: boolean, expected: string, observed: unknown) => {
      if (!ok) failures.push(`${id}: expected ${expected}; observed ${JSON.stringify(observed)}`);
    };
    try {
      const root = join(ctx.universeRoot, `corefix-${ctx.seed}`);
      process.env.ELANOUS_STATE_DIR = root; process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
      const dir = join(root, 'review-results'); mkdirSync(dir, { recursive: true });
      const path = join(dir, `pr-${pr}-${HEAD_NORMAL.slice(0, 12)}.json`);
      const put = (row: object) => writeFileSync(path, JSON.stringify(row));
      const hold = () => createLiveReviewHold({ stateRoot: root, configRoot: root, accept: () => true,
        carries: () => ({ same: false, unmeasured: false, reason: 'independent' }), postLand: () => true,
        nowIso: () => '2026-12-15T18:48:00Z' }).admission({ number: Number(pr), head: HEAD_NORMAL, title: 'repair', labels: [], files: ['src/card.ts'] }, null, null);
      put(base); const original = readFileSync(path, 'utf8');
      const h = harness({ ghDiff: { status: 0, stdout: '', stderr: '' } });
      const cli = await runSelfReviewCliCommand([pr], { ...OPTS, json: true, full: true }, h.deps);
      const after = readFileSync(path, 'utf8'); const admission = hold();
      check('C1 empty-diff', after === original, 'original FAIL preserved', JSON.parse(after));
      check('U1 CLI empty-diff', h.emitted.some(e => e.event === 'diff-fail') && cli.failed > 0 && !admission.admit, 'CLI diff failure and landing held', { events: h.emitted.map(e => e.event), failed: cli.failed, admission });
      put(base);
      const next = { ...base, at: '2026-12-15T18:47:00Z', mustFix: [B], findings: [{ text: B, class: 'core' }] };
      const saved = await persistReviewedResult({ enriched: next, pinnedHead: HEAD_NORMAL, pr, canonicalResultPath: path, normalized: { result: next, count: 1 }, lessonSignal: false });
      const final = readFileSync(path, 'utf8');
      check('C1 distinct FAIL', final === original && saved.path !== path, 'core A remains and core B saved beside', { original: JSON.parse(final), saved });
      check('U1 save admission', !hold().admit && JSON.stringify(JSON.parse(final)).includes(A), 'core A remains a landing hold', { admission: hold(), file: JSON.parse(final) });
      put(base);
      const reviewer = harness({ review: { verdict: 'fail', reviewed: true, mustFix: [B], shouldFix: [], findings: [{ text: B, class: 'core' }] } });
      const secondCli = await runSelfReviewCliCommand([pr], { ...OPTS, json: true, full: true }, reviewer.deps);
      const secondHead = JSON.parse(readFileSync(path, 'utf8'));
      check('U1 CLI distinct FAIL', reviewer.reviewInputs.length === 1 && JSON.stringify(secondHead).includes(A) && !hold().admit,
        'CLI reviews B while A stays open and landing held', { calls: reviewer.reviewInputs.length, result: secondCli.results, head: secondHead, admission: hold() });
      const other = join(dir, `pr-49385-${HEAD_NORMAL.slice(0, 12)}.json`);
      const clean = { ...base, pr: '49385', verdict: 'warn', mustFix: [], findings: [] };
      const ordinary = await persistReviewedResult({ enriched: clean, pinnedHead: HEAD_NORMAL, pr: '49385', canonicalResultPath: other, normalized: { result: clean, count: 0 }, lessonSignal: false });
      check('E1 no prior FAIL', ordinary.path === other && JSON.parse(readFileSync(other, 'utf8')).verdict === 'warn', 'ordinary review writes head', ordinary);
      return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
    } finally {
      if (old === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = old;
      if (oldSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = oldSource;
    }
  },
}];
