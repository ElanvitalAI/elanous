import { gitAt, type GitRun } from '../../git-fs/smart-run.js';
import { loadJudgeStandards, receiptValidity } from '../judge-standards/index.js';
import { diffScenesOf, scenesInOwnDiff, simSceneIndex } from '../requirement-judge/sim-evidence.js';
import { ownChangeLines, prDelta, receiptDeltaFacts } from '../smart-merge/delta.js';
import { makeInputFp, prFactsJobInput, prFactsPolicyHash, type ImmutablePrFacts, type PrFactsInput } from './envelope.js';
import { currentRuleReads, guardServerRules, policyDocuments, readsMatch, serverRuleSections, type RuleReads } from './rule-reads.js';

export const PR_FACTS_BEGIN = '--- PR-FACTS BEGIN ---';
export const PR_FACTS_END = '--- PR-FACTS END ---';

export function receiptDeltaVerdict(input: Parameters<typeof receiptValidity>[0]): ImmutablePrFacts['receiptDelta'] {
  const v = receiptValidity(input, loadJudgeStandards());
  return v.valid ? { valid: true, line: v.line } : { valid: false, line: v.line, rerunFocusedFor: v.rerunFocusedFor };
}

export function computePrFacts(git: GitRun, i: PrFactsInput, upstream?: string): ImmutablePrFacts {
  for (const head of [i.main, i.head, i.old]) {
    if (!head) continue;
    const exists = () => git(['cat-file', '-e', `${head}^{commit}`]).status === 0;
    if (exists()) continue;
    if (upstream) {
      if (head === i.head) git(['fetch', '--no-tags', '-q', upstream, `refs/pull/${i.pr}/head`]);
      if (!exists()) git(['fetch', '--no-tags', '-q', upstream, head]);
    }
    if (!exists()) throw new Error(`Commit ${head} unavailable for PR #${i.pr}`);
  }
  const delta = prDelta(git, i.head, i.main);
  if ('error' in delta) throw new Error(delta.error);
  const lines = ownChangeLines(delta.diff);
  const index = simSceneIndex();
  const result: ImmutablePrFacts = { ownChangeOk: true, ownScenes: scenesInOwnDiff(lines, index), diffScenes: diffScenesOf(lines, index) };
  if (i.old) {
    const facts = receiptDeltaFacts(git, i.old, i.head, i.main);
    if (facts.ownDiffEqual === null || facts.mainMergesOnly === null) throw new Error('Receipt delta unavailable');
    result.receiptDelta = receiptDeltaVerdict({ receiptHead: i.old, head: i.head, ...facts });
  }
  return result;
}

if (import.meta.main) void (async () => {
  try {
    const input = prFactsJobInput(JSON.parse(process.argv[2] ?? '{}'));
    if (!input) throw new Error('Invalid PR facts inputs');
    const root = process.cwd();
    const git = gitAt(root);
    if (git(['rev-parse', 'HEAD']).stdout.trim() !== input.build || prFactsPolicyHash(root) !== input.policyHash) {
      throw new Error('Worker build or policy does not match job');
    }
    const identity = process.env.ELANOUS_GATE_REPOSITORY_IDENTITY;
    const upstream = identity && !identity.includes('://') ? `https://${identity}` : identity;
    const output = await guardServerRules(root, async () => {
      const result = computePrFacts(git, input, upstream);
      if (input.factsToken) {
        const { collectFleetFacts } = await import('./fleet.js');
        const source = JSON.parse(JSON.parse(process.argv[2]!).sources) as Parameters<typeof collectFleetFacts>[2] & { ruleReads?: RuleReads };
        if (!readsMatch(source.ruleReads, policyDocuments(root)) || Object.keys(source.ruleReads!).some(k => !serverRuleSections.has(k))) throw new Error('Invalid source policy reads');
        result.signing = await collectFleetFacts(input.pr, input.head, source, root);
        result.signing.rules = { ...source.ruleReads, ...currentRuleReads() };
      }
      result.rules = currentRuleReads() ?? undefined;
      const reasons = ['Measured PR-own diff against the requested main commit', ...(result.receiptDelta ? [result.receiptDelta.line] : [])];
      return [PR_FACTS_BEGIN, JSON.stringify({ inputFp: makeInputFp(input), result, reasons }), PR_FACTS_END].join('\n');
    });
    console.log(output);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
})();
