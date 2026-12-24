// An install must not erase facts that did not read the changed policy section.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse, stringify } from 'yaml';
import { collectPrFacts, type CollectorDeps } from '../../../judge-butler/collector.js';
import { indexLandLedger } from '../../../land-graph/ledger-index.js';
import { signingCache } from '../../../kit/pr-facts/sign-cache.js';
import { prFactsPolicyHash } from '../../../kit/pr-facts/envelope.js';
import { receiptDeltaVerdict } from '../../../kit/pr-facts/worker.js';
import { guardServerRules, readPolicy, withRuleReads } from '../../../kit/pr-facts/rule-reads.js';
import { JUDGE_STANDARDS_POLICY_FILE } from '../../../kit/judge-standards/index.js';
import { simSceneIndex } from '../../../kit/requirement-judge/sim-evidence-scenes.js';
import { stageLedgerPath } from '../../../kit/stage-ledger/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const prs = [101, 102, 103];
const head = (pr: number) => String(pr).padStart(40, 'a');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PR-FACTS-KEPT-BY-RULES-READ',
  title: 'A policy install keeps the PR facts that did not read its changed section',
  async run(ctx) {
    const home = join(ctx.universeRoot, `facts-${ctx.seed}`);
    const policyRoot = join(home, 'code');
    const policyDir = join(policyRoot, 'graphs/policies');
    const judging = join(policyDir, 'judging.yaml');
    const standards = join(policyDir, 'judge-standards.yaml');
    const file = join(home, 'sign-cache.json');
    const land = join(home, 'land.jsonl');
    mkdirSync(policyDir, { recursive: true });
    mkdirSync(dirname(stageLedgerPath(home, 'review')), { recursive: true });
    const standardsText = readFileSync(JUDGE_STANDARDS_POLICY_FILE, 'utf8');
    writeFileSync(standards, standardsText);
    writeFileSync(land, prs.map(pr => JSON.stringify({ event: 'landed', pr, head: head(pr) }) + '\n').join(''));
    const writePolicy = (text: string) => writeFileSync(judging, text);
    writePolicy('sim_evidence:\n  scene_paths: [src/scenes/]\nother: 1\n');
    let readAbsent = false;
    const tick = (legacy = false) => {
      const reads: number[] = [];
      const cache = signingCache(home, pr => indexLandLedger(land).generation(pr), row => {
        if (row.phase === 'collect' && row.outcome === 'miss') reads.push(row.pr);
      }, legacy ? { file, epoch: () => oldEpoch(), inactiveRefreshTicks: 1000 } : { file, rulesRoot: policyRoot, inactiveRefreshTicks: 1000 });
      const deps: CollectorDeps = {
        signingCache: cache, cacheDir: home, merged: new Map(prs.map(pr => [pr, head(pr)])),
        landedHead: pr => indexLandLedger(land).landedHead(pr),
        prMeta: pr => ({ head: head(pr), files: ['src/scenes/one.test.ts'], title: `PR ${pr}`, body: null, headRef: null }),
        receipt: (pr, h) => {
          if (readAbsent && pr === 101) (readPolicy('judging.yaml', judging) as Record<string, unknown>).absent_section;
          return pr !== 102 ? { head: h, dir: `PREGATE-GREEN/${pr}`, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0 } : null;
        },
        olderReceiptHead: pr => pr === 102 ? head(999) : null,
        receiptDelta: (_pr, old, h) => receiptDeltaVerdict({ receiptHead: old, head: h, ownDiffEqual: true, mainMergesOnly: false, ownFilesChanged: [] }),
        security: () => [], budget: { budgetMs: 1e6, hardBudgetMs: 1e7, carryMaxMs: 1e7, clock: () => 1e6 },
      };
      if (legacy) withRuleReads(policyRoot, () => collectPrFacts(prs, deps));
      else collectPrFacts(prs, deps);
      cache.flush(true);
      return reads.sort((a, b) => a - b);
    };
    const checks: string[] = [];
    // The previous build hashed the parsed files in their original order, excluding these three knobs.
    const oldEpoch = () => createHash('sha256').update(JSON.stringify([judging, standards].map(path => {
      const { pr_facts_cache: _a, postland_review: _b, live_proof: _c, ...rules } = parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
      return rules;
    }))).digest('hex');
    const check = (name: string, expected: unknown, observed: unknown) => {
      const line = `${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`;
      checks.push(line);
      ctx.recorder.event('pr-facts.rules-read', { name, expected, observed, line });
      console.log(line);
    };
    try {
      check('cold', prs, tick());
      check('unchanged', [], tick());
      writePolicy('# comment\nother: 1\nnew_section: { added: true }\nsim_evidence: { scene_paths: [src/scenes/] }\n');
      check('unrelated section, comment, whitespace and key order', [], tick());
      writePolicy('# comment\nother: 1\nnew_section: { added: true }\nsim_evidence: { scene_paths: [src/other/] }\n');
      check('changed sim_evidence', [101, 103], tick());
      const std = parse(standardsText) as { receipt_validity: { main_merges_only: { light_checks: string[] } } };
      const beforeReceiptChange = prFactsPolicyHash(policyRoot);
      std.receipt_validity.main_merges_only.light_checks.push('example-new-check');
      writeFileSync(standards, stringify(std));
      check('changed receipt_validity', [102], tick());
      check('server identity changes for receipt_validity', true, beforeReceiptChange !== prFactsPolicyHash(policyRoot));
      // Capture a real read of a missing key and then add it.
      readAbsent = true;
      writePolicy('other: 1\nnew_section: { added: true }\nsim_evidence: { scene_paths: [src/third/] }\n');
      check('record absent section', [101, 103], tick());
      writePolicy('absent_section: 42\nother: 1\nnew_section: { added: true }\nsim_evidence: { scene_paths: [src/third/] }\n');
      check('previously absent section appears', [101], tick());
      // The loader read sim_evidence, but a damaged recording omitted it from this row.
      const saved = JSON.parse(readFileSync(`${file}.v3`, 'utf8')) as { rows: Record<string, { rules: Record<string, string> }> };
      delete saved.rows['101']!.rules['judging.yaml:sim_evidence'];
      writeFileSync(`${file}.v3`, JSON.stringify(saved));
      check('unrecorded loader read', [101], tick());
      const readableStandards = readFileSync(standards, 'utf8');
      rmSync(standards);
      check('unreadable policy serves no saved rows', prs, tick());
      writeFileSync(standards, readableStandards);
      const beforeComment = prFactsPolicyHash(policyRoot);
      writePolicy(`# server comment\n${readFileSync(judging, 'utf8')}unrelated_server: true\n`);
      check('server identity ignores comment and unrelated section', beforeComment, prFactsPolicyHash(policyRoot));
      writePolicy(readFileSync(judging, 'utf8').replace('src/third/', 'src/fourth/'));
      check('server identity changes for read section', true, beforeComment !== prFactsPolicyHash(policyRoot));
      let result: string | null = null;
      try {
        result = await guardServerRules(policyRoot, async () => {
          try { (readPolicy('judging.yaml', judging) as Record<string, unknown>).unrelated_server; } catch { /* even a caught read must refuse the result */ }
          return 'result';
        });
      } catch { /* no result */ }
      check('server read outside identity', null, result);
      // Run the real previous cache format over the same facts, then install the new reader.
      rmSync(file, { force: true });
      check('previous build writes its rows', prs, tick(true));
      const old = readFileSync(file, 'utf8');
      rmSync(`${file}.v3`);
      check('previous build, same rules', [], tick());
      const newFile = readFileSync(`${file}.v3`, 'utf8');
      tick(true);
      check('previous build cannot overwrite new file', true, newFile === readFileSync(`${file}.v3`, 'utf8'));
      // The next install adds a section nobody read before: the rows taken over from the previous build stay too.
      const takenOver = readFileSync(judging, 'utf8');
      writePolicy(`${takenOver}main_receipt: { calls: 200 }\n`);
      check('taken-over rows, a new section', [], tick());
      writePolicy(takenOver.replace('src/fourth/', 'src/fifth/'));
      check('taken-over rows, a changed section', prs, tick());
      writePolicy(takenOver);
      rmSync(`${file}.v3`); writeFileSync(file, old);
      writePolicy(`${readFileSync(judging, 'utf8')}old_epoch_changed: true\n`);
      check('previous build, changed rules', prs, tick());
      // The per-head PR metadata also caches diff scenes: changing paths must remeasure that cache.
      const diffHome = join(home, 'diff');
      const scene = simSceneIndex().keys().next().value;
      if (!scene) throw new Error('No registered scene for the diff fixture');
      mkdirSync(dirname(stageLedgerPath(diffHome, 'review')), { recursive: true });
      const diffLand = join(diffHome, 'land.jsonl');
      writeFileSync(diffLand, JSON.stringify({ event: 'landed', pr: 104, head: head(104) }) + '\n');
      const diffTick = () => {
        const cache = signingCache(diffHome, pr => indexLandLedger(diffLand).generation(pr), () => {}, {
          file: join(diffHome, 'sign-cache.json'), rulesRoot: policyRoot, inactiveRefreshTicks: 1000,
        });
        const deps: CollectorDeps = { signingCache: cache, cacheDir: diffHome, merged: new Map([[104, head(104)]]),
          landedHead: () => head(104), prMeta: () => ({ head: head(104), files: ['src/scenes/fixture.yaml'], body: null }),
          ownChange: () => `diff --git a/src/scenes/fixture.yaml b/src/scenes/fixture.yaml\n+  - id: ${scene}\n`,
          receipt: () => null, security: () => [], budget: { budgetMs: 1e6, hardBudgetMs: 1e7, carryMaxMs: 1e7, clock: () => 1e6 } };
        return collectPrFacts([104], deps).get(104)?.diffScenes ?? [];
      };
      writePolicy('sim_evidence: { scene_paths: [src/scenes/] }\n');
      check('own diff uses original scene path', [scene], diffTick());
      writePolicy('sim_evidence: { scene_paths: [src/elsewhere/] }\n');
      check('own diff is remeasured after scene path changes', [], diffTick());
      const failed = checks.filter(line => {
        const [expected, observed] = line.split(', observed ');
        return expected?.split(': expected ')[1] !== observed;
      });
      return failed.length ? simWorldFailure(failed.join('; ')) : { ok: true };
    } catch (error) {
      return simWorldFailure(`${checks.join('; ')}; ${String(error)}`);
    }
  },
}];
