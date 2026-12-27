// JUDGE-FACTS-CARRY-KNOWS-RULES — A judge round that runs out of time serves an earlier PR fact only if the policy sections it read are unchanged.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { collectPrFacts, type CollectorDeps } from '../../../judge-butler/collector.js';
import { judgeCell } from '../../../judge-butler/done-when.js';
import { JUDGE_STANDARDS_POLICY_FILE } from '../../../kit/judge-standards/index.js';
import { signingCache } from '../../../kit/pr-facts/sign-cache.js';
import { receiptDeltaVerdict } from '../../../kit/pr-facts/worker.js';
import { stageLedgerPath } from '../../../kit/stage-ledger/index.js';
import { indexLandLedger } from '../../../land-graph/ledger-index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PRS = [100, 101, 102] as const;
const head = (pr: number, rev = 0) => `${rev}${String(pr).padStart(39, 'a')}`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-FACTS-CARRY-KNOWS-RULES',
  title: 'A judge round that runs out of time serves an earlier PR fact only if the policy sections it read are unchanged',
  async run(ctx) {
    const home = join(ctx.universeRoot, `carry-${ctx.seed}`);
    const policyRoot = join(home, 'code');
    const policyDir = join(policyRoot, 'graphs/policies');
    const judging = join(policyDir, 'judging.yaml');
    const standards = join(policyDir, 'judge-standards.yaml');
    const signFile = join(home, 'sign-cache.json');
    const factsFile = join(home, 'pr-facts.json');
    const land = join(home, 'land.jsonl');
    mkdirSync(policyDir, { recursive: true });
    mkdirSync(dirname(stageLedgerPath(home, 'review')), { recursive: true });

    const standardsText = readFileSync(JUDGE_STANDARDS_POLICY_FILE, 'utf8');
    writeFileSync(standards, standardsText);
    const writePolicy = (text: string) => writeFileSync(judging, text);
    writePolicy('sim_evidence:\n  scene_paths: [src/scenes/]\nother: 1\n');

    let clockMs = 1_000_000;
    let head100Rev = 0;
    const writeLand = () => writeFileSync(
      land,
      PRS.map(pr => JSON.stringify({ event: 'landed', pr, head: head(pr, pr === 100 ? head100Rev : 0) }) + '\n').join(''),
    );
    writeLand();

    const round = (hardBudgetMs: number) => {
      const cache = signingCache(home, pr => indexLandLedger(land).generation(pr), () => {}, {
        file: signFile,
        rulesRoot: policyRoot,
        inactiveRefreshTicks: 0, // force collectPrFacts on each pass instead of signing-cache reuse
      });
      const deps: CollectorDeps = {
        signingCache: cache,
        rulesRoot: policyRoot,
        cacheDir: home,
        merged: new Map(PRS.map(pr => [pr, head(pr, pr === 100 ? head100Rev : 0)])),
        landedHead: pr => indexLandLedger(land).landedHead(pr),
        prMeta: pr => ({
          head: head(pr, pr === 100 ? head100Rev : 0),
          files: ['src/scenes/one.test.ts'],
          title: `PR ${pr}`,
          body: null,
          headRef: null,
        }),
        receipt: (pr, h) => {
          clockMs += 100_000;
          if (pr === 102) return null;
          return { head: h, dir: `PREGATE-GREEN/${pr}`, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0 };
        },
        olderReceiptHead: pr => (pr === 102 ? head(999) : null),
        receiptDelta: (_pr, old, h) => receiptDeltaVerdict({
          receiptHead: old,
          head: h,
          ownDiffEqual: true,
          mainMergesOnly: false,
          ownFilesChanged: [],
        }),
        security: () => [],
        budget: {
          budgetMs: 100_000,
          hardBudgetMs,
          carryMaxMs: 3 * 3_600_000,
          clock: () => clockMs,
        },
      };
      return collectPrFacts(PRS, deps);
    };

    const checks: string[] = [];
    const check = (name: string, expected: unknown, observed: unknown) => {
      const line = `${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`;
      checks.push(line);
      ctx.recorder.event('judge.facts-carry-knows-rules', { name, expected, observed, line });
    };

    try {
      // Warm up all PRs with plenty of budget so pr-facts.json stores each PR with its recorded rule reads.
      round(1_000_000);

      // 1. Unrelated section & comment change: round runs out of time after PR 100, PRs 101 & 102 are carried.
      clockMs += 60_000;
      head100Rev++;
      writeLand();
      writePolicy('# comment\nother: 2\nsim_evidence:\n  scene_paths: [src/scenes/]\n');
      const fUnrelated = round(100_000);
      check('C1-unrelated-rule-keeps-carry', [true, true], [fUnrelated.get(101)?.carried === true, fUnrelated.get(102)?.carried === true]);

      // 2. Changed read section (judging.yaml:sim_evidence): round runs out of time after PR 100.
      // PR 101 read sim_evidence → not served; PR 102 only read receipt_validity → still carried.
      clockMs += 60_000;
      head100Rev++;
      writeLand();
      writePolicy('# comment\nother: 2\nsim_evidence:\n  scene_paths: [src/other/]\n');
      const fChanged = round(100_000);
      check('U1-C1-changed-read-section-not-served', [false, true], [fChanged.has(101), fChanged.get(102)?.carried === true]);

      // 3. Re-warm PR 101, then strip `rules` from its pr-facts.json row (no recorded policy sections).
      // When the next round runs out of time, PR 101 is not served (cell is waiting, never signed).
      clockMs += 60_000;
      round(1_000_000);
      const saved = JSON.parse(readFileSync(factsFile, 'utf8')) as Record<string, { at: number; facts: unknown; rules?: unknown }>;
      if (!saved['101']?.rules) throw new Error('expected recorded rules on pr-facts.json row 101');
      delete saved['101']!.rules;
      writeFileSync(factsFile, JSON.stringify(saved));
      clockMs += 60_000;
      head100Rev++;
      writeLand();
      const fMissingRules = round(100_000);
      const cell101Status = !fMissingRules.has(101)
        ? 'waiting'
        : judgeCell({ id: 'C-101', status: 'yellow', evidence: '#101' }, fMissingRules).kind;
      check('E1-missing-rules-record-waits', [false, 'waiting'], [fMissingRules.has(101), cell101Status]);

      // 4. Unreadable policy file: no carried facts are served when the round runs out of time.
      rmSync(standards);
      clockMs += 60_000;
      head100Rev++;
      writeLand();
      const fUnreadable = round(100_000);
      check('E1-unreadable-policy-serves-nothing', [false, false], [fUnreadable.has(101), fUnreadable.has(102)]);

      const failed = checks.filter(line => {
        const [expected, observed] = line.split(', observed ');
        return expected?.split(': expected ')[1] !== observed;
      });
      ctx.recorder.event('simkit.metric', { tasks: checks.length, completed: checks.length - failed.length });
      return failed.length ? simWorldFailure(failed.join('; ')) : { ok: true };
    } catch (error) {
      return simWorldFailure(`${checks.join('; ')}; ${String(error)}`);
    }
  },
}];
