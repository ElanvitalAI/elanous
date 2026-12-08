import { readFileSync } from 'node:fs';
import { expect, test } from 'bun:test';
import { parse, stringify } from 'yaml';
import { contractFromCard, contractFromDocument, legacyProof, contractFromGoal, parseGoalContract, type GoalContract } from './index.js';

const contract: GoalContract = {
  contract: 'goal-contract@1',
  core: [{ id: 'C1', claim: 'The write succeeds', security4: 'none', proof: { kind: 'test', ref: 'src/kit/goal-contract/index.test.ts', status: 'new' } }],
  edges: [], edges_none_reason: 'One input shape',
};

test('the card, goal document and fleet row extract the same contract', () => {
  const goal = 'Goal\n## CONTRACT\n```yaml\n' + stringify(contract) + '```\n';
  for (const result of [contractFromCard({ contract }), contractFromDocument(goal), contractFromGoal({ goal }), contractFromGoal({ goal, contract })]) {
    expect(result).toEqual({ value: contract });
  }
});

test('malformed blocks, wrong versions and unexplained empty edges are rejected', () => {
  expect(contractFromDocument('## CONTRACT\n```yaml\n[\n```')).toEqual({ error: 'Invalid contract YAML' });
  expect(parseGoalContract({ ...contract, contract: 'goal-contract@2' })).toHaveProperty('error');
  expect(parseGoalContract({ ...contract, edges_none_reason: undefined })).toHaveProperty('error');
  expect(parseGoalContract(contract)).toHaveProperty('value');
});

test('legacy promotion requires both completion fields', () => {
  expect(contractFromCard({ doneCriterion: 'Done' })).toHaveProperty('error');
  expect(contractFromCard({ doneCriterion: 'Done', doneProof: { universe: 'test', command: 'bun test' } })).toHaveProperty('legacy', true);
});

test('legacy promotion keeps the proof universe instead of flattening it to synthetic', () => {
  expect(legacyProof({ universe: 'sim', command: 'eln sim run supervisors/GOAL-CONTRACT-EXTRACT --pr 1' })).toEqual({ kind: 'sim', ref: 'supervisors/GOAL-CONTRACT-EXTRACT', command: 'eln sim run supervisors/GOAL-CONTRACT-EXTRACT --pr 1', status: 'exists' });
  expect(legacyProof({ universe: 'test', command: 'bun test src/kit/goal-contract/index.test.ts another.test.ts --timeout 10000' })).toEqual({ kind: 'test', ref: 'src/kit/goal-contract/index.test.ts', command: 'bun test src/kit/goal-contract/index.test.ts another.test.ts --timeout 10000', status: 'exists' });
  const quoted = "elanous sim run 'supervisors/GOAL-CONTRACT-EXTRACT' --seed 5";
  expect(legacyProof({ universe: 'sim', command: quoted })).toEqual({
    kind: 'sim', ref: 'supervisors/GOAL-CONTRACT-EXTRACT', command: quoted, status: 'exists',
  });
  expect(legacyProof({ universe: 'ops-synthetic', command: 'eln probe inject x' })).toEqual({ kind: 'synthetic', ref: 'eln probe inject x', command: 'eln probe inject x', status: 'exists' });
  const promoted = contractFromCard({ doneCriterion: 'Done', doneProof: { universe: 'sim', command: 'eln sim run land/X' } });
  expect('value' in promoted && promoted.value.core[0]!.proof.kind).toBe('sim');
});

test('an optional stable goal id is kept and an empty one is rejected', () => {
  expect(parseGoalContract({ ...contract, goal: 'GOAL-LINT-NODE' })).toEqual({ value: { ...contract, goal: 'GOAL-LINT-NODE' } });
  expect(parseGoalContract({ ...contract, goal: ' ' })).toHaveProperty('error');
});

test('card promotion keeps two proof commands that differ only in their arguments apart (#43789 review r3)', () => {
  const a = contractFromCard({ doneCriterion: 'Done', doneProof: { universe: 'sim', command: 'eln sim run supervisors/GOAL-CONTRACT-EXTRACT --pr 1' } });
  const b = contractFromCard({ doneCriterion: 'Done', doneProof: { universe: 'sim', command: 'eln sim run supervisors/GOAL-CONTRACT-EXTRACT --pr 2' } });
  if (!('value' in a) || !('value' in b)) throw new Error('legacy promotion failed');
  expect(a.value.core[0]!.proof.ref).toBe(b.value.core[0]!.proof.ref);
  expect(a.value.core[0]!.proof.command).not.toBe(b.value.core[0]!.proof.command);
  expect(parseGoalContract(a.value)).toEqual({ value: a.value });
});

test('the schema and the parser agree on proof.command: a blank command is refused by both (#43789 review r7)', () => {
  const schema = parse(readFileSync(new URL('../../../graphs/_schema/goal-contract.v1.schema.yaml', import.meta.url), 'utf8')) as
    { $defs: { proof: { properties: Record<string, { $ref?: string }> }; text: { pattern: string } } };
  expect(schema.$defs.proof.properties.command?.$ref).toBe('#/$defs/text');
  expect(new RegExp(schema.$defs.text.pattern).test('')).toBe(false);
  const withCommand = (command: string) => parseGoalContract({ ...contract, core: [{ ...contract.core[0]!, proof: { ...contract.core[0]!.proof, command } }] });
  expect(withCommand('')).toHaveProperty('error');
  expect(withCommand('bun test src/kit/goal-contract/index.test.ts')).toHaveProperty('value');
});
