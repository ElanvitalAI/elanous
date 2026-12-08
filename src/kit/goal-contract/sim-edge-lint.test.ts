import { expect, test } from 'bun:test';
import {
  CORE_C0_ID,
  extractContractYaml,
  GOAL_CONTRACT_SCHEMA,
  goalContractFindingLine,
  isDocsOnlyGoal,
  lintGoalContract,
  lintGoalDocument,
  parseGoalContract,
} from './sim-edge-lint.js';

const FULL_CONTRACT = [
  `contract: ${GOAL_CONTRACT_SCHEMA}`,
  'sim:',
  '  device: land',
  '  status: exists',
  'edges:',
  '  - id: E1',
  '    case: child stuck past 2x budget',
  '    expect: pinned',
  '    proof: { kind: sim, ref: land/X-EDGE, status: new }',
  'universe:',
  '  - id: U1',
  '    universe: test',
  '    event: train.landed for the predecessor cell',
  '    proof: { kind: synthetic, ref: land/X-UNIVERSE, status: new }',
].join('\n');

const goalDoc = (contract: string): string => `# Goal\n\n## PROBLEM\nSomething.\n\n## CONTRACT\n\n\`\`\`yaml\n${contract}\n\`\`\`\n`;

const blocksOf = (findings: readonly { block?: string }[]): readonly string[] =>
  findings.map((f) => f.block).filter((block): block is string => block !== undefined).sort();

test('a goal missing sim, edges and universe is refused with a drafted fix per block', () => {
  const findings = lintGoalDocument(goalDoc(`contract: ${GOAL_CONTRACT_SCHEMA}\ncore:\n  - id: C1\n    claim: a claim\n`), ['src/a.ts']);
  expect(findings.length).toBe(3);
  expect(findings.every((f) => f.level === 'refuse' && f.draft.length > 0)).toBe(true);
  expect(blocksOf(findings)).toEqual(['edges', 'sim', 'universe']);
});

test('a goal with no CONTRACT section at all is refused on all three blocks', () => {
  const findings = lintGoalDocument('# Goal\n\n## PROBLEM\nNo contract.\n', ['src/a.ts']);
  expect(blocksOf(findings)).toEqual(['edges', 'sim', 'universe']);
});

test('the missing-sim fix drafts core C0 device build', () => {
  const findings = lintGoalContract(parseGoalContract('edges:\n  - id: E1\n    proof: { kind: sim, ref: land/E, status: new }\nuniverse:\n  - id: U1\n    universe: test\n    event: e\n    proof: { kind: synthetic, ref: land/U, status: new }\n'), ['src/a.ts']);
  expect(findings.length).toBe(1);
  const sim = findings[0]!;
  expect(sim.block).toBe('sim');
  expect(sim.draft).toContain(CORE_C0_ID);
  expect(sim.draft).toContain('build the sim device');
});

test('a complete contract passes', () => {
  expect(lintGoalContract(parseGoalContract(FULL_CONTRACT), ['src/a.ts'])).toEqual([]);
});

test('a docs-only goal passes with one link/map check scene', () => {
  const contract = `docs_only:\n  scene: ops/LINK-MAP-CHECK\n`;
  expect(lintGoalContract(parseGoalContract(contract), ['docs/conductor/SIMKIT.md'])).toEqual([]);
});

test('a docs-only goal without its link/map scene is refused with a draft', () => {
  const findings = lintGoalContract(parseGoalContract(`contract: ${GOAL_CONTRACT_SCHEMA}\n`), ['docs/x.md']);
  expect(findings.length).toBe(1);
  expect(findings[0]!.block).toBe('docs-only');
  expect(findings[0]!.draft).toContain('LINK-MAP-CHECK');
});

test('a non-docs goal with edges_none_reason still needs an edges scene', () => {
  const findings = lintGoalContract(parseGoalContract('edges_none_reason: nothing rare\nsim:\n  device: land\nuniverse:\n  - id: U1\n    universe: test\n    event: e\n    proof: { kind: synthetic, ref: land/U, status: new }\n'), ['src/a.ts']);
  expect(findings.length).toBe(1);
  expect(findings[0]!.block).toBe('edges');
  expect(findings[0]!.message).toContain('docs-only');
});

test('the #43788 fake-actor scene and the #43785 stub scene are judged invalid', () => {
  const fakeActor = FULL_CONTRACT.replace('ref: land/X-EDGE', 'ref: land/X-EDGE, driver: fake-actor');
  const stub = FULL_CONTRACT.replace('ref: land/X-UNIVERSE', 'ref: land/X-UNIVERSE, driver: stub');
  for (const [contract, scene, word] of [[fakeActor, 'land/X-EDGE', 'fake actor'], [stub, 'land/X-UNIVERSE', 'stubs']] as const) {
    const findings = lintGoalContract(parseGoalContract(contract), ['src/a.ts']);
    expect(findings.length).toBe(1);
    expect(findings[0]!.rule).toBe('invalid-scene');
    expect(findings[0]!.scene).toBe(scene);
    expect(findings[0]!.message).toContain(word);
  }
});

test('a universe row missing the synthetic event is refused', () => {
  const contract = FULL_CONTRACT.replace('    event: train.landed for the predecessor cell\n', '');
  const findings = lintGoalContract(parseGoalContract(contract), ['src/a.ts']);
  expect(findings.length).toBe(1);
  expect(findings[0]!.block).toBe('universe');
});

test('an edge row without a proof scene is refused', () => {
  const contract = FULL_CONTRACT.replace('    proof: { kind: sim, ref: land/X-EDGE, status: new }\n', '');
  const findings = lintGoalContract(parseGoalContract(contract), ['src/a.ts']);
  expect(findings.length).toBe(1);
  expect(findings[0]!.block).toBe('edges');
  expect(goalContractFindingLine(findings[0]!)).toContain('goal-contract mandatory-blocks @edges');
});

test('extractContractYaml reads the fence under ## CONTRACT and nothing else', () => {
  expect(extractContractYaml(goalDoc(FULL_CONTRACT))).toBe(FULL_CONTRACT);
  expect(extractContractYaml('# Goal\n\n## PROBLEM\nNo contract.\n')).toBe(null);
  expect(isDocsOnlyGoal(['docs/a.md', 'docs/b/c.md'])).toBe(true);
  expect(isDocsOnlyGoal(['docs/a.md', 'src/a.ts'])).toBe(false);
  expect(isDocsOnlyGoal([])).toBe(false);
});

test('a contract block declaring another schema is refused', () => {
  const findings = lintGoalContract(parseGoalContract(FULL_CONTRACT.replace(`contract: ${GOAL_CONTRACT_SCHEMA}`, 'contract: goal-contract@2')), ['src/a.ts']);
  expect(findings.length).toBe(1);
  expect(findings[0]!.rule).toBe('schema');
  expect(findings[0]!.draft).toBe(`contract: ${GOAL_CONTRACT_SCHEMA}`);
});
