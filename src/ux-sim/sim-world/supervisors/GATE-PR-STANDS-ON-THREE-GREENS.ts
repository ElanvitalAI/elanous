// GATE-PR-STANDS-ON-THREE-GREENS: main moves under every landing check. A PR that changes gate code lands on its last GREEN only after GREENs on
// three mains in a row and four more things DIRECTOR asked for (12-24). One case for each of them, on real git and the real desk store.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writePs1File } from '../../../platform/win-ps1-write.js';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { carryReceipt } from '../../../kit/receipt-carry/index.js';
import type { SimWorldScenario } from '../types.js';

const GATE = 'src/land-graph/gate.ts', TEST = 'src/land-graph/gate.test.ts', RULE = 'graphs/policies/limit.yaml';
const test = (...lines: string[]) => `import { gate } from './gate';\nimport { lib } from '../lib';\nimport { expect, test } from 'bun:test';\n${lines.join('\n')}\n`;
const ONE = "test('one', () => { expect(gate + lib).toBeGreaterThan(-1); });", TWO = "test('two', () => { expect(gate).toBeDefined(); });";
type Files = Record<string, string | null>;
interface Case { files?: Files; review?: Record<string, unknown> | null; rows?: string[][]; selection?: Record<string, unknown>; greens?: number; carry: boolean; why?: string }
const EDGE = ['EDGE', 'DIRECTOR', 'DIRECTOR'], WHOLE = { tests: 3, of: 3, cut: false };
const cases: Record<string, Case> = {
  'all four stand': { carry: true },
  'only two mains': { greens: 2, carry: false },
  // 1 · the full review of this head has core 0
  'no review': { review: null, carry: false, why: 'no review of this head' },
  'a review of another head': { review: { headCommit: 'f'.repeat(40) }, carry: false, why: 'no full review' },
  'only what changed was reviewed': { review: { basedOn: 'e'.repeat(40), deltaAssessment: 'delta' }, carry: false, why: 'no full review' },
  'a core finding': { review: { findings: [{ text: 'x', class: 'core' }] }, carry: false, why: 'core finding' },
  'a finding without a class': { review: { findings: [{ text: 'x' }] }, carry: false, why: 'core finding' },
  // 2 · DIRECTOR's EDGE stands on this head
  'no EDGE': { rows: [], carry: false, why: 'EDGE does not stand' },
  'an EDGE somebody else wrote': { rows: [['EDGE', 'DIRECTOR', 'TC']], carry: false, why: 'EDGE does not stand' },
  'an EDGE taken back': { rows: [EDGE, ['EDGE-WITHDRAWN', 'DIRECTOR', 'DIRECTOR']], carry: false, why: 'EDGE does not stand' },
  // 3 · every GREEN ran all the tests it reached
  'far tests cut': { selection: { tests: 3, of: 900, cut: true }, carry: false },
  'tests that ended late': { selection: { ...WHOLE, late: ['a.test.ts'] }, carry: false },
  'a GREEN that does not say what it ran': { selection: {}, carry: false },
  // 4 · nothing that measures the PR is taken back
  'a test is deleted': { files: { [TEST]: null, 'src/land-graph/other.test.ts': test(ONE) }, carry: false, why: 'takes back a test that is gone' },
  'a check is taken out': { files: { [TEST]: test(ONE) }, carry: false, why: 'takes back what a test asks' },
  'a policy value changes': { files: { [RULE]: 'limit: 9\n' }, carry: false, why: 'changes a rule' },
  // What never goes by this rule, gate or not
  'security code': { files: { 'src/secret/store.ts': 'export const s = 1;\n' }, carry: false },
  'money code': { files: { 'src/kit/spend/limit.ts': 'export const s = 1;\n' }, carry: false },
  'deletion code': { files: { 'src/disk-steward/purge.ts': 'export const s = 1;\n' }, carry: false },
  'what a customer gets': { files: { 'install/install.ps1': '# x\n' }, carry: false },
};

export function gatePrProof(root: string) {
  const repo = join(root, 'repo'); mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => {
    const r = Bun.spawnSync(['git', '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo });
    if (r.exitCode) throw Error(r.stderr.toString());
    return r.stdout.toString().trim();
  };
  const commit = (files: Files) => {
    for (const [path, text] of Object.entries(files)) {
      if (text === null) { git('rm', '-q', path); continue; }
      mkdirSync(join(repo, path, '..'), { recursive: true });
      if (path.toLowerCase().endsWith('.ps1')) writePs1File(join(repo, path), text);
      // ps1-encoding: not-ps1 the other fixture paths are not PowerShell scripts
      else writeFileSync(join(repo, path), text);
    }
    git('add', '-A'); git('commit', '-qm', 'step'); return git('rev-parse', 'HEAD');
  };
  git('init', '-qb', 'main');
  const base = commit({ 'src/lib.ts': 'export const lib = 0;\n', [GATE]: 'export const gate = 0;\n', [TEST]: test(ONE, TWO), [RULE]: 'limit: 3\n' });
  const mains = [1, 2, 3, 4].map(n => commit({ 'src/lib.ts': `export const lib = ${n};\n` }));   // every main moves a file the tests read
  const kinds = loadJobKinds(), state = join(root, 'state'), store = liveDeskStore(state), decisions = join(root, 'decisions.tsv');
  mkdirSync(join(state, 'review-results'), { recursive: true });
  const out: Record<string, { verdict: string; why: string }> = {}, wrong: string[] = [], lines: string[] = [];
  for (const [i, [name, c]] of Object.entries(cases).entries()) {
    const pr = i + 1, now = Date.parse('2026-12-24T03:00:00Z');
    git('checkout', '-q', '--detach', base);
    const head = commit({ [GATE]: `export const gate = ${pr};\n`, ...c.files });
    for (let g = 0; g < (c.greens ?? 3); g++) {
      const main = mains[3 - (c.greens ?? 3) + g]!, at = new Date(now + g * 60_000).toISOString();
      const { job } = submit(store, kinds, { kind: 'cheap-check', by: 'land-train', params: { pr: String(pr), head, main, protocol: 'preland-importers-v1' } }, now + g);
      const receiptPath = join(root, `${job.key}.json`), selection = c.selection ?? WHOLE;
      // ps1-encoding: not-ps1 fixture receipt JSON
      writeFileSync(receiptPath, JSON.stringify({ key: job.key, attempt: job.attempt, head, main, rc: 0, verdict: 'GREEN', failures: [], ...(Object.keys(selection).length ? { selection } : {}) }));
      store.write({ ...job, status: 'done', endedAt: at, updatedAt: at, result: { rc: 0, receiptPath, outTail: '' } });
    }
    // ps1-encoding: not-ps1 fixture review-results JSON
    if (c.review !== null) writeFileSync(join(state, 'review-results', `pr-${pr}-${head.slice(0, 12)}.json`), JSON.stringify({ reviewed: true, headCommit: head, verdict: 'warn', stale: false,
      invalid: false, mustFix: [], securityFindings: [], findings: [{ text: 'a scene could say more', class: 'edge' }], ...c.review }));
    for (const [kind, by, writer] of c.rows ?? [EDGE]) lines.push(['2026-12-24T03:00:00Z', `REVIEW-${pr}-${kind}`, `@${head.slice(0, 12)} read`, by, writer].join('\t'));
    // ps1-encoding: not-ps1 fixture decisions TSV
    writeFileSync(decisions, lines.join('\n') + '\n');
    const d = carryReceipt({ repo, stateRoot: state, pr, kind: 'cheap-check', oldHead: head, newHead: head, mainRange: { from: mains[2]!, to: mains[3]! }, decisions });
    out[name] = { verdict: d.verdict, why: d.why };
    if ((d.verdict === 'carry') !== c.carry || (c.why && !d.why.includes(c.why))) wrong.push(`${name}: ${d.verdict} · ${d.why}`);
  }
  return { ok: !wrong.length, wrong, out };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GATE-PR-STANDS-ON-THREE-GREENS', title: 'A gate PR lands on its last GREEN only when its review, its ruling, its checks and its tests all stand',
  async run(ctx) {
    const r = gatePrProof(join(ctx.universeRoot, `gate-${ctx.seed}`)); ctx.recorder.event('gate-pr.stands', r);
    return r.ok ? { ok: true } : { ok: false, reason: 'A gate PR was carried or refused wrongly', diff: r.wrong.join('\n') };
  },
}];
