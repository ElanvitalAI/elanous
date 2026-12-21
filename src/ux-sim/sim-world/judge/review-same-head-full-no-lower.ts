// Same-head full re-ask: exercise the real persistence and land admission on isolated fake review artifacts.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, basename } from 'node:path';
import { persistReviewedResult } from '../../../agent-substrate/self-review-cli.js';
import { createLiveReviewHold, loadReviewHoldPolicy } from '../../../land-graph/review-hold.js';
import type { IdentityMatch } from '../../../kit/receipt-identity/index.js';
import type { SimWorldScenario } from '../types.js';

const HEAD = 'd29c9bb930fdd876a71efbbd60c759a46e389cdb';
const MUST = 'M3: no caller sends the delete action';
const HEAD_NAME = 'pr-46780-d29c9bb930fd.json';
const ROUTE_NAME = 'route-terra-third-46780-d29c9bb930fd.json';
const base = { pr: '46780', headCommit: HEAD, currentHeadCommit: HEAD, stale: false, reviewed: true,
  reviewer: 'sim-reviewer', model: 'sim-model', securityFindings: [], reviewInputChars: 1000, reviewDurationMs: 1000 };
const fail = { ...base, at: '2026-12-15T18:45:00Z', verdict: 'fail', mustFix: [MUST], shouldFix: [], findings: [{ text: MUST, class: 'core' }] };
const warn = { ...base, at: '2026-12-15T18:47:00Z', verdict: 'warn', mustFix: [], shouldFix: [], findings: [] };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-SAME-HEAD-FULL-NO-LOWER',
  title: 'Same-head full review preserves FAIL and landing uses strictest route verdict',
  async run(ctx) {
    const errors: string[] = [];
    const check = (id: string, ok: boolean, got: unknown) => {
      ctx.recorder.event('review.full', { id, ok, got });
      if (!ok) errors.push(`${id}: ${JSON.stringify(got)}`);
    };
    let count = 0;
    const world = (allowReread = false) => {
      const root = join(ctx.universeRoot, `full-${ctx.seed}-${++count}`);
      const configRoot = join(root, 'config'); const stateRoot = join(root, 'state');
      const dir = join(configRoot, 'review-results'); mkdirSync(dir, { recursive: true });
      mkdirSync(join(stateRoot, 'land-graph'), { recursive: true });
      const head = join(dir, HEAD_NAME); const route = join(dir, ROUTE_NAME);
      const put = (path: string, row: object) => writeFileSync(path, `${JSON.stringify(row)}\n`);
      const save = () => persistReviewedResult({ enriched: warn, pinnedHead: HEAD, pr: '46780', canonicalResultPath: head,
        normalized: { result: warn, count: 0 }, lessonSignal: false });
      const hold = createLiveReviewHold({ stateRoot, configRoot, accept: () => true,
        ...(allowReread ? { policy: () => ({ ...loadReviewHoldPolicy(), unknownCountReread: 1 }) } : {}),
        carries: (): IdentityMatch => ({ same: false, unmeasured: false, reason: 'independent head' }),
        postLand: () => true, nowIso: () => '2026-12-15T18:48:00Z' });
      const admission = () => hold.admission({ number: 46780, head: HEAD, title: '[OP] p1 delete action', labels: [], files: ['src/atelier/canvas-view.ts'] }, null, null);
      return { configRoot, head, route, put, save, admission };
    };
    // U1: both copies hold M3. A full answer omitting all evaluations must remain beside the original.
    {
      const x = world(); x.put(x.head, fail); x.put(x.route, fail);
      const before = readFileSync(x.head, 'utf8'); const saved = await x.save();
      const beside = JSON.parse(readFileSync(saved.path, 'utf8'));
      const a = x.admission();
      check('full preserves head and records open sources', basename(saved.path) === 'scoped-same-head-rereview-46780-d29c9bb930fd.json'
        && readFileSync(x.head, 'utf8') === before && beside.verdict === 'warn'
        && JSON.stringify(beside.sameHeadUnclosed) === JSON.stringify([{ file: HEAD_NAME, open: [MUST] }, { file: ROUTE_NAME, open: [MUST] }]), beside);
      check('held after full', !a.admit && a.cls === 'review-fail' && a.why.includes(MUST), a);
    }
    // C2: a later head-file warn cannot hide the route's FAIL, even when it is the only FAIL.
    {
      const x = world(); x.put(x.head, warn); x.put(x.route, fail);
      const a = x.admission(); const saved = await x.save();
      const beside = JSON.parse(readFileSync(saved.path, 'utf8'));
      check('route fail is strictest and named', !a.admit && a.cls === 'review-fail' && a.why.includes(MUST)
        && saved.scope === 'same-head-rereview' && JSON.stringify(beside.sameHeadUnclosed) === JSON.stringify([{ file: ROUTE_NAME, open: [MUST] }]), { a, beside });
    }
    // A missing count does not erase an explicit open core finding in either artifact.
    for (const source of ['head', 'route'] as const) {
      const x = world(true);
      if (source === 'route') x.put(x.head, warn);
      x.put(x[source], { ...fail, mustFix: undefined });
      const before = readFileSync(x[source], 'utf8');
      const saved = await x.save();
      const beside = JSON.parse(readFileSync(saved.path, 'utf8'));
      const a = x.admission();
      check(`open core still holds ${source} during count retry`, !a.admit, a);
      check(`open core survives missing mustFix in ${source}`, saved.scope === 'same-head-rereview'
        && readFileSync(x[source], 'utf8') === before && beside.verdict === 'warn'
        && beside.sameHeadUnclosed?.[0]?.file === basename(x[source])
        && beside.sameHeadUnclosed[0].open.includes(MUST), beside);
    }
    // A classified ledger answer and a route WARN must not suppress the head file's open core.
    {
      const x = world();
      x.put(x.head, fail);
      x.put(x.route, warn);
      const ledger = join(x.configRoot, 'stage-ledger');
      mkdirSync(ledger, { recursive: true });
      x.put(join(ledger, 'review.jsonl'), { phase: 'result', at: warn.at,
        meta: { ...warn, pr: Number(base.pr), head: HEAD, must: [], disposition: 'clear' } });
      const a = x.admission();
      check('head FAIL survives classified ledger and route WARN', !a.admit && a.cls === 'review-fail' && a.why.includes(MUST), a);
    }
    // E1: absent a stored FAIL, the normal head artifact is still written.
    {
      const x = world(); const saved = await x.save();
      const row = JSON.parse(readFileSync(x.head, 'utf8'));
      check('no fail writes head', saved.path === x.head && saved.scope === undefined && row.verdict === 'warn', { saved, row });
    }
    return errors.length ? { ok: false, reason: 'same-head full review or admission violated the contract', diff: errors.join('\n') } : { ok: true };
  },
}];
