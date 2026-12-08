export const goalContractFixture = (claim: string, ref: string): string => [
  '## CONTRACT',
  '```yaml',
  'contract: goal-contract@1',
  'core:',
  '  - id: lint-output',
  `    claim: ${JSON.stringify(claim)}`,
  '    security4: none',
  `    proof: { kind: test, ref: ${JSON.stringify(ref)}, status: exists }`,
  'edges_none_reason: This focused fixture covers one goal behavior.',
  '```',
].join('\n');
