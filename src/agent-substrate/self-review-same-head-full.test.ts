// REVIEW-SAME-HEAD-FULL-NO-LOWER (0.4.17 P0) — the same-head save judgement (head file ⊕ route files · a same-head re-review never
// lowers) and the router copy guard. 12-16 #46780: a bare `DELTA-FINDING 1: FIXED` on the FAIL head replaced its verdict · #46793 r1: a
// «FIXED | <path:line>» evidence line is model output too.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assessDeltaReview, deltaReviewIntent, sameHeadLoweringOf, sameHeadStoredFails, type SavedReviewForDelta } from './self-review-cli.js';
import { parseRouteReviewFile } from '../land-graph/review-hold.js';
import { routeCopyKeepsFail } from '../llm-route/route-cli.js';
import { REVIEW_UNPARSED_FAIL_PLACEHOLDER } from '../kit/review-loop/unparsed-placeholder.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const HEAD = 'd29c9bb930fdd876a71efbbd60c759a46e389cdb';
const M3 = 'src/atelier/canvas-view.ts: no caller sends the card «delete» action, so pruneWeave never runs on delete';
const fail = (musts: string[]) => ({ pr: '46780', reviewed: true, headCommit: HEAD, verdict: 'fail', mustFix: musts, findings: musts.map(text => ({ text, class: 'core' })), securityFindings: [] });
const world = () => { const d = mkdtempSync(join(tmpdir(), 'same-head-full-')); dirs.push(d); return d; };
const put = (dir: string, name: string, row: Record<string, unknown>) => writeFileSync(join(dir, name), `${JSON.stringify(row)}\n`);
const assessed = (evidence?: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ pr: '46780', reviewed: true, headCommit: HEAD, verdict: 'warn', mustFix: [],
  securityFindings: [], findings: [{ text: M3, class: 'core', fixed: true }], deltaOutcome: 'reviewed', basedOn: HEAD,
  deltaFindings: [{ finding: M3, status: 'fixed', ...(evidence ? { evidence } : {}) }], ...extra });
const HEAD_FILE = 'pr-46780-d29c9bb930fd.json';
const ROUTE_FILE = 'route-terra-third-46780-d29c9bb930fd.json';

test('route review file names parse to route · PR · head12 (route names may hold dashes)', () => {
  expect(parseRouteReviewFile(ROUTE_FILE)).toEqual({ route: 'terra-third', pr: 46780, head12: 'd29c9bb930fd' });
  expect(parseRouteReviewFile(HEAD_FILE)).toBeNull();
  expect(parseRouteReviewFile('scoped-delta-46780-d29c9bb930fd.json')).toBeNull();
});

test('C1 · stored FAILs = head file ⊕ every route file of the head (other heads · clears not counted)', () => {
  const dir = world();
  put(dir, HEAD_FILE, fail([M3]));
  put(dir, ROUTE_FILE, fail([M3]));
  put(dir, 'route-claude-acp-46780-d29c9bb930fd.json', { ...fail([]), verdict: 'warn' });
  put(dir, 'route-terra-third-46780-717c52508a1d.json', { ...fail([M3]), headCommit: '717c52508a1d2d000b2e2b62b4a43dc69fa2ecc2' });
  expect(sameHeadStoredFails(dir, '46780', HEAD).map(s => s.file)).toEqual([HEAD_FILE, ROUTE_FILE]);
});

test('C1 · unknown-count FAILs are stored FAILs even without classified findings', () => {
  const dir = world();
  const unknown = { pr: '46780', reviewed: true, headCommit: HEAD, verdict: 'fail', findingsUnparsed: true,
    mustFix: [REVIEW_UNPARSED_FAIL_PLACEHOLDER], securityFindings: [] };
  put(dir, HEAD_FILE, unknown);
  put(dir, ROUTE_FILE, { ...unknown, reviewerRoute: 'terra-third' });
  expect(sameHeadStoredFails(dir, '46780', HEAD).map(s => s.file)).toEqual([HEAD_FILE, ROUTE_FILE]);
  expect(sameHeadLoweringOf(join(dir, HEAD_FILE), '46780', HEAD, assessed())).toMatchObject({ lowering: true,
    unclosed: [{ file: HEAD_FILE, open: [] }, { file: ROUTE_FILE, open: [] }] });
  const whole = { pr: '46780', reviewed: true, headCommit: HEAD, verdict: 'warn', mustFix: [], findings: [], securityFindings: [] };
  expect(sameHeadLoweringOf(join(dir, HEAD_FILE), '46780', HEAD, whole).lowering).toBe(true);
  expect(routeCopyKeepsFail(join(dir, ROUTE_FILE), '46780', HEAD, whole)).toContain('same-head lowering');
  expect(sameHeadLoweringOf(join(dir, HEAD_FILE), '46780', HEAD, { ...whole, deltaOutcome: 'reviewed', basedOn: 'f'.repeat(40) }).lowering).toBe(true);
  expect(sameHeadLoweringOf(join(dir, HEAD_FILE), '46780', HEAD, { ...unknown, verdict: 'fail' }).lowering).toBe(true);
});

test('C1 · any same-head lowering goes beside — bare FIXED · made-up evidence · sameHeadFresh · an older --since-review base', () => {
  const dir = world();
  put(dir, HEAD_FILE, fail([M3]));
  put(dir, ROUTE_FILE, fail([M3]));
  const at = join(dir, HEAD_FILE);
  for (const next of [assessed(), assessed('src/atelier/canvas-view.ts:214 `sendCardAction(\'delete\')`'), assessed(undefined, { sameHeadFresh: 'base-shown-beyond-own-diff' }),
    assessed('src/a.ts:1', { basedOn: '717c52508a1d2d000b2e2b62b4a43dc69fa2ecc2' }), { ...assessed(), verdict: 'fail', findings: [{ text: '[edge] x', class: 'edge' }] }]) {
    const l = sameHeadLoweringOf(at, '46780', HEAD, next);
    expect(l.lowering).toBe(true);
    expect(l.unclosed.map(u => u.file)).toEqual([HEAD_FILE, ROUTE_FILE]);
  }
  // the router's copy is judged the same way · a route-file-only FAIL is still a stored FAIL of the head
  expect(sameHeadLoweringOf(join(dir, ROUTE_FILE), '46780', HEAD, assessed()).lowering).toBe(true);
  put(dir, HEAD_FILE, { ...fail([]), verdict: 'warn' });
  expect(sameHeadLoweringOf(at, '46780', HEAD, assessed()).unclosed.map(u => u.file)).toEqual([ROUTE_FILE]);
});

test('E1 · a result that still blocks and names every stored finding may replace · no stored FAIL = write · another file name (a --save prefix) is not judged', () => {
  const dir = world();
  put(dir, HEAD_FILE, fail([M3]));
  expect(sameHeadLoweringOf(join(dir, HEAD_FILE), '46780', HEAD, fail([M3, 'another open core'])).lowering).toBe(false);
  // a new FAIL that drops an open finding of the stored one still lowers it (#55095)
  expect(sameHeadLoweringOf(join(dir, HEAD_FILE), '46780', HEAD, fail(['another open core'])).lowering).toBe(true);
  expect(sameHeadLoweringOf(join(dir, 'terra-46780-d29c9bb930fd.json'), '46780', HEAD, assessed()).lowering).toBe(false);
  expect(sameHeadLoweringOf(join(world(), HEAD_FILE), '46780', HEAD, assessed())).toEqual({ lowering: false, unclosed: [] });
});

test('router copy: kept on a same-head lowering · a declared scoped review is never a route verdict · writes otherwise', () => {
  const dir = world();
  put(dir, HEAD_FILE, fail([M3]));
  put(dir, ROUTE_FILE, fail([M3]));
  const before = readFileSync(join(dir, ROUTE_FILE), 'utf8');
  expect(routeCopyKeepsFail(join(dir, ROUTE_FILE), '46780', HEAD, assessed('src/x.ts:1 `y`'))).toContain('same-head lowering');
  expect(routeCopyKeepsFail(join(world(), ROUTE_FILE), '46780', HEAD, { ...assessed(), reviewScope: 'merge-resolution' })).toContain('scoped review');
  expect(routeCopyKeepsFail(join(world(), ROUTE_FILE), '46780', HEAD, assessed())).toBeNull();
  expect(readFileSync(join(dir, ROUTE_FILE), 'utf8')).toBe(before);
});

test('router copy: a failed same-head judgement keeps a route FAIL even when the new verdict is FAIL', () => {
  const dir = world();
  put(dir, ROUTE_FILE, fail([M3]));
  const before = readFileSync(join(dir, ROUTE_FILE), 'utf8');
  const brokenHead = { slice: () => { throw new Error('judgement unavailable'); } } as unknown as string;
  const kept = routeCopyKeepsFail(join(dir, ROUTE_FILE), '46780', brokenHead, { verdict: 'fail', reviewed: true });
  expect(kept).toContain('judgement unavailable');
  expect(readFileSync(join(dir, ROUTE_FILE), 'utf8')).toBe(before);
});

test('the delta parser keeps a FIXED row\'s evidence (for a signer to read) · the same-head prompt says the head verdict stands', () => {
  const prior: SavedReviewForDelta = { file: ROUTE_FILE, headCommit: HEAD, mustFix: [M3], reviewInputChars: 100, reviewDurationMs: 100, result: fail([M3]) };
  const bare = assessDeltaReview({ verdict: 'pass', reviewed: true, mustFix: [], shouldFix: [], requirements: ['DELTA-FINDING 1: FIXED'] }, prior, true, true);
  const cited = assessDeltaReview({ verdict: 'pass', reviewed: true, mustFix: [], shouldFix: [], requirements: ['DELTA-FINDING 1: FIXED | src/atelier/canvas-view.ts:214'] }, prior, true, true);
  expect(bare.valid && bare.deltaFindings).toEqual([{ finding: M3, status: 'fixed' }]);
  expect(cited.valid && cited.deltaFindings).toEqual([{ finding: M3, status: 'fixed', evidence: 'src/atelier/canvas-view.ts:214' }]);
  expect(deltaReviewIntent(prior, true, true, true)).toContain('head 판정을 바꾸지 않고 옆에 저장된다');
  expect(deltaReviewIntent(prior, true, true, false)).not.toContain('같은 head 재판정');
});
