import { readFileSync } from 'node:fs';
import { expect, test } from 'bun:test';
import { parse, stringify } from 'yaml';
import { contractFromCard, contractFromDocument, legacyProof, contractFromGoal, parseGoalContract, type GoalContract } from './index.js';

const contract: GoalContract = {
  contract: 'goal-contract@1',
  core: [{ id: 'C1', claim: 'The write succeeds', security4: 'none', proof: { kind: 'test', ref: 'src/kit/goal-contract/index.test.ts', command: 'bun test src/kit/goal-contract/index.test.ts another.test.ts --timeout 10000', status: 'new' } }],
  sim: { device: 'supervisors', status: 'exists' },
  edges: [{ id: 'E1', case: 'Duplicate write', expect: 'pinned', proof: { kind: 'sim', ref: 'supervisors/GOAL-CONTRACT-DOOR', status: 'exists' } }],
  universe: [{ id: 'U1', universe: 'test', event: 'Submit a test write', proof: { kind: 'sim', ref: 'supervisors/GOAL-CONTRACT-DOOR', status: 'exists' } }],
};

test('the card, goal document and fleet row extract the same contract', () => {
  const goal = 'Goal\n## CONTRACT\n```yaml\n' + stringify(contract) + '```\n';
  for (const result of [contractFromCard({ contract }), contractFromDocument(goal), contractFromGoal({ goal }), contractFromGoal({ goal, contract })]) {
    expect(result).toEqual({ value: contract });
  }
});

test('malformed blocks, wrong versions and missing proof blocks are reported', () => {
  expect(contractFromDocument('## CONTRACT\n```yaml\n[\n```')).toEqual({ error: 'Invalid contract YAML' });
  expect(parseGoalContract({ ...contract, contract: 'goal-contract@2' })).toHaveProperty('error');
  expect(parseGoalContract({ ...contract, edges: [] })).toHaveProperty('incomplete', ['edges']);
  expect(parseGoalContract(contract)).toHaveProperty('value');
});

test('legacy promotion requires both completion fields', () => {
  expect(contractFromCard({ doneCriterion: 'Done' })).toHaveProperty('error');
  const promoted = contractFromCard({ doneCriterion: 'Done', doneProof: { universe: 'test', command: 'bun test' } });
  expect(promoted).toHaveProperty('legacy', true);
  expect(promoted).toHaveProperty('incomplete', ['sim', 'edges', 'universe']);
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

test('where no scenes are installed no device is asked for, edges and universe still are', () => {
  const row = { kind: 'test', ref: 'a.test.ts', status: 'exists' };
  const goal = { contract: 'goal-contract@1', core: [{ id: 'C1', claim: 'c', security4: 'none', proof: row }] };
  expect(parseGoalContract(goal, false)).toMatchObject({ incomplete: ['edges', 'universe'] });
  expect(parseGoalContract(goal, true)).toMatchObject({ incomplete: ['sim', 'edges', 'universe'] });
  expect(parseGoalContract(goal)).toEqual(parseGoalContract(goal, true));
  const named = { ...goal, sim: { device: 'no-such-device', status: 'exists' } };
  expect(parseGoalContract(named, false)).not.toHaveProperty('error');
  expect(parseGoalContract(named, true)).toEqual({ error: 'sim needs a registered device and status (exists or new)' });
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
  // a promoted legacy card round-trips its value (CONTRACT-SIM-EDGE-UNIVERSE marks it incomplete: no sim · edges · universe)
  expect(parseGoalContract(a.value)).toMatchObject({ value: a.value });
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

test('a new device adds the reserved build row once', () => {
  const result = parseGoalContract({ ...contract, sim: { device: 'supervisors', status: 'new' } });
  if ('error' in result) throw new Error(result.error);
  expect(result.value.core.map(row => row.id)).toEqual(['C0', 'C1']);
  expect(result.value.core[0]?.claim).toBe('build sim device supervisors');
  expect(parseGoalContract(result.value)).toEqual(result);
  expect(parseGoalContract({ ...contract, sim: { device: 'unregistered', status: 'exists' } })).toHaveProperty('error');
});

test('a CRLF goal document whose contract ends in a flow map parses like the LF one', () => {
  const block = ['## CONTRACT', '```yaml', 'contract: goal-contract@1', 'core:', '  - id: C1', '    claim: crlf', '    security4: none',
    '    proof: { kind: test, ref: src/kit/goal-contract/index.test.ts, status: exists }', 'sim: { device: supervisors, status: exists }', '```', ''];
  const lf = contractFromDocument(block.join('\n'));
  expect('value' in lf).toBe(true);
  expect(contractFromDocument(block.join('\r\n'))).toEqual(lf);
});

test('legacy test proofs keep their file when options come before it, so the cell door finds the file (#43818 review --full)', () => {
  for (const command of ['bun test --timeout 120000 src/kit/goal-contract/index.test.ts', "bun test -t 'two words' src/kit/goal-contract/index.test.ts"]) {
    expect(legacyProof({ universe: 'test', command })).toEqual({ kind: 'test', ref: 'src/kit/goal-contract/index.test.ts', command, status: 'exists' });
  }
});
