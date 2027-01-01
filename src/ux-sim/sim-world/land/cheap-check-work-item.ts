// CHEAP-CHECK-WORK-ITEM — the real cheap-check program judges PRs that change a rule's source, in a detached checkout like a gate host's.
// The git repository is synthetic; the review-record path and the unreviewed-rule verdict are the shipped ones (changed-rules.ts).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { changedRules } from '../../../../scripts/ratchets/changed-rules.js';
import { cheapScript } from '../../../kit/gate-desk/cheap-check.js';
import type { PregateRatchet } from '../../../kit/gate-desk/live.js';
import type { SimWorldScenario } from '../types.js';

const RULE = '.rules/a.md', SOURCE = 'runner.ts', BODY = 'export const runner = 2;\n';
const checks = fileURLToPath(new URL('../../../../scripts/ratchets/changed-rules.ts', import.meta.url));
// The work item is read the way test/rules-contract.test.ts reads it: the environment, then the branch (empty when detached).
const CONTRACT = `import {test,expect} from 'bun:test';
import {createHash} from 'node:crypto'; import {existsSync,readFileSync} from 'node:fs';
import {changedRules} from ${JSON.stringify(checks)};
const git = (...a) => Bun.spawnSync(['git', ...a]).stdout.toString().trim();
test('unreviewed rule', () => {
  const branch = process.env.ELANOUS_REVIEW_WORK_ITEM || process.env.GITHUB_HEAD_REF || git('branch', '--show-current');
  const path = branch ? changedRules.ruleReviewFragmentPath(branch) : '';
  const changed = new Set(git('diff', '--name-only', process.env.ELANOUS_GATE_BASE_SHA).split('\\n').filter(Boolean));
  const hash = 'sha256:' + createHash('sha256').update(readFileSync('${SOURCE}')).digest('hex');
  expect(changedRules.unreviewedRules([{path:'${RULE}',sources:['${SOURCE}']}], changed, path,
    path && existsSync(path) ? readFileSync(path, 'utf8') : '', new Map([['${SOURCE}', hash]]))).toEqual([]);
});`;
const record = (body: string) => `- rule: ${RULE} | sources: ${SOURCE}@sha256:${createHash('sha256').update(body).digest('hex')} | decision: unchanged\n`;

/** Failures of one PR that changes the rule's source and carries these review records (work item → text). */
function judge(root: string, records: Readonly<Record<string, string>>, branch?: string): string[] {
  const { CLAUDECODE: _c, AGENT: _a, REPL_ID: _r, ELANOUS_REVIEW_WORK_ITEM: _w, GITHUB_HEAD_REF: _g, ...env } = process.env;
  mkdirSync(root, { recursive: true });
  const git = (...args: string[]) => { const r = Bun.spawnSync(['git', ...args], { cwd: root, env }); assert.equal(r.exitCode, 0, r.stderr.toString()); return r.stdout.toString().trim(); };
  const put = (path: string, text: string) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
  const commit = () => { git('add', '.'); git('commit', '-qm', 'fixture'); return git('rev-parse', 'HEAD'); };
  git('init', '-qb', 'main'); git('config', 'user.name', 'SimKit'); git('config', 'user.email', 'sim@example.invalid');
  put(SOURCE, 'export const runner = 1;\n'); put('contract.test.ts', CONTRACT);
  put('scripts/ci-isolation-hardcode-gate.ts', "console.log('[isolation-gate] PASS');");
  const main = commit();
  git('update-ref', 'refs/remotes/origin/main', main);
  put(SOURCE, BODY);
  for (const [item, text] of Object.entries(records)) put(changedRules.ruleReviewFragmentPath(item), text);
  const head = commit();
  git('checkout', '-q', '--detach', head);
  const policy: PregateRatchet = { tests: ['contract.test.ts'], timeoutSec: 60, perTestTimeoutSec: 60 }; // source: this scene's one small test
  const r = Bun.spawnSync(['bun', '-e', cheapScript({ head, main, ...(branch ? { branch } : {}) }, policy)], { cwd: root, env });
  assert.ok(r.stdout.length, r.stderr.toString());
  return (JSON.parse(r.stdout.toString().trim().split('\n').at(-1)!) as { failures: string[] }).failures;
}
const RED = ['contract.test.ts > unreviewed rule'];
const scene = (id: string, title: string, cases: ReadonlyArray<readonly [Record<string, string>, string[], string?]>): SimWorldScenario => ({ id, title, async run(ctx) {
  cases.forEach(([records, want, branch], i) => assert.deepEqual(judge(join(ctx.universeRoot, id, String(i)), records, branch), want, `case ${i}`));
  return { ok: true };
} });

export const simWorldScenarios: SimWorldScenario[] = [
  scene('CHEAP-CHECK-WORK-ITEM-REVIEWED', 'A PR that changes a rule source and carries its review record is green on a detached checkout', [[{ 'OP/gate-guard': record(BODY) }, []]]),
  scene('CHEAP-CHECK-WORK-ITEM-UNREVIEWED', 'Without a review record, or with one for an older source, the same PR stays red', [[{}, RED], [{ 'OP/gate-guard': record('export const runner = 1;\n') }, RED], [{ 'OP/gate-guard': 'reviewed\n' }, RED]]),
  scene('CHEAP-CHECK-WORK-ITEM-AMBIGUOUS', 'Two review records name no single work item, so the PR stays red', [[{ 'OP/gate-guard': record(BODY), 'OP/other': record(BODY) }, RED]]),
  scene('CHEAP-CHECK-WORK-ITEM-OWN-AMONG-SEVERAL', 'Of several review records the one of the own branch counts: green when it is right, red when it is old, and red when no record is the branch\'s', [
    [{ 'OP/gate-guard': record(BODY), 'OP/other': record('export const runner = 1;\n'), 'fleet/third': 'reviewed\n' }, [], 'OP/gate-guard'],
    [{ 'OP/gate-guard': record('export const runner = 1;\n'), 'OP/other': record(BODY) }, RED, 'OP/gate-guard'],
    [{ 'OP/gate-guard': record(BODY), 'OP/other': record(BODY) }, RED, 'OP/somebody-else'],
  ]),
];
