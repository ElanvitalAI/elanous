import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runWaitLinesReasonGate } from '../../../../scripts/ratchets/wait-lines-reason.js';
import { tickLand, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { parseReviewHoldPolicy, reviewAdmission, type ReviewHoldFacts } from '../../../land-graph/review-hold.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const originalHead = 'db3a71a1e03ac85fc5ea626b0b87faca71644177';
const product = 'src/works/open-list-check.ts';
const reasons = [
  '// Give the child time to exit before forcing termination.',
  '// Give the server time to start before retrying.',
  '// Bound the request-generation call by the deadline.',
  '// Bound the source-reading request by the deadline.',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-56622-PROOF',
  title: 'The real wait gate rejects each missing reason and landing reads the reviewed head',
  async run(ctx) {
    try {
      const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
      const source = ctx.readProduct(product);
      const root = join(ctx.universeRoot, 'wait-gate');
      mkdirSync(join(root, 'src/works'), { recursive: true });
      git(root, 'init', '-q');
      git(root, '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-qm', 'base');
      const file = join(root, product);
      writeFileSync(file, source);
      git(root, 'add', product);
      const gate = () => { const logs: string[] = []; const code = runWaitLinesReasonGate({ cwd: root, base: 'HEAD', log: m => logs.push(m) }); return { code, logs }; };
      const green = gate();
      if (green.code !== 0) return simWorldFailure(JSON.stringify(green), 'The repaired product file must pass the real wait gate');
      for (const reason of reasons) {
        if (source.split(reason).length !== 2) return simWorldFailure(reason, 'Expected exactly one repair reason');
        writeFileSync(file, source.replace(reason, ''));
        const red = gate();
        if (red.code !== 1 || !red.logs.some(line => line.includes(product))) return simWorldFailure(JSON.stringify({ reason, red }), 'Removing a reason must fail the real gate on the product file');
      }
      writeFileSync(file, source);
      if (gate().code !== 0) return simWorldFailure('gate stayed red after restore');

      const tests = git(repo, 'diff', '--name-only', `origin/main...${originalHead}`, '--', '*.test.ts').split('\n').filter(Boolean).sort();
      if (JSON.stringify(tests) !== JSON.stringify(['src/acp/made-notice.test.ts', 'src/works/open-list-check.test.ts'])) return simWorldFailure(JSON.stringify(tests), 'The original PR test files must be identified');
      for (const test of tests) {
        const before = execFileSync('git', ['show', `${originalHead}:${test}`], { cwd: repo });
        if (!before.equals(readFileSync(join(repo, test)))) return simWorldFailure(test, 'Original PR test file changed');
      }

      const policy = parseReviewHoldPolicy(`version: 1\nrequire_review:\n  pregate_status: [REVIEW_REQUIRED]\n  min_candidates: 1\n  security4_path_contact: true\nclear_verdicts: [pass, warn]\nfail_verdicts: [fail]\nfail_blocks_head: true\nwaiver:\n  ledger: land-graph/review-waivers.jsonl\n  actors: [CROWN, OP]\nheld:\n  labels: ['hold:review']\n  title_markers: ['[verification · do-not-land]']\n`);
      const head = git(repo, 'rev-parse', 'HEAD');
      const pr: PrInfo = { number: 56622, head, base: 'main', draft: false, state: 'OPEN', title: 'Repair PR #56622', author: 'fixture', files: [product] };
      const receipt: Receipt = { dir: root, rawDir: root, head, host: 'fixture', focused: ['scripts/ratchets/wait-lines-reason.test.ts'], focusedExit: 0 };
      const attempts: string[] = [];
      const reads: string[] = [];
      for (const kind of ['missing', 'stale', 'fail', 'pass'] as const) {
        const stateRoot = join(ctx.universeRoot, `land-${kind}`);
        mkdirSync(stateRoot, { recursive: true });
        const reviewHead = kind === 'stale' ? 'a'.repeat(40) : head;
        const reviews = kind === 'missing' ? [] : [{ head: reviewHead, verdict: kind === 'fail' ? 'fail' : 'pass', reviewer: 'fixture', at: '2026-12-26T00:00:00Z', security: 0, must: 0 }];
        const result = await tickLand({
          stateRoot, now: () => new Date('2026-12-26T01:00:00Z'), mode: 'live', synthetic: true, slots: 1,
          listPrs: async () => [pr], prNow: async () => pr, receipt: () => receipt, olderReceiptHead: () => null,
          focused: () => ({ pass: 1, fail: 0 }), security: () => [],
          reviewHold: current => {
            reads.push(`${kind}:${current.head}`);
            const facts: ReviewHoldFacts = { pr: current.number, head: current.head, title: current.title, labels: [], files: current.files, landHold: null,
              pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 3 }, reviews, waivers: [],
              carries: () => ({ same: false, unmeasured: false, reason: 'different head' }) };
            return reviewAdmission(facts, policy);
          },
          land: async current => { attempts.push(`${kind}:${current.head}`); return { rc: 0, text: '' }; }, post: () => {}, record: () => {},
        });
        if (result.error) return simWorldFailure(result.error, `Landing tick failed for ${kind}`);
      }
      if (JSON.stringify(attempts) !== JSON.stringify([`pass:${head}`]) || !['missing', 'stale', 'fail', 'pass'].every(kind => reads.includes(`${kind}:${head}`))) {
        return simWorldFailure(JSON.stringify({ attempts, reads }), 'Only the reviewed same head may reach landing');
      }
      ctx.recorder.event('land.repair.56622', { reasons: reasons.length, tests, attempts });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error), 'Proof scene could not complete'); }
  },
}];
