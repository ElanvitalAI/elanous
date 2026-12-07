import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { lintAgentDir, lintAgentYaml, type AgentPolicySource } from './agent-yaml.js';

const dir = join(import.meta.dir, '../../../graphs/loop-agents/run-doctor');

test('Run Doctor compiles its sibling policy mapping exactly as inline policies', () => {
  const source = parse(readFileSync(join(dir, 'agent.yaml'), 'utf8')) as { policies: AgentPolicySource };
  expect(source.policies).toBe('policies.yaml');
  const split = lintAgentDir(dir);
  expect(split.errors).toEqual([]);
  expect(split.ok).toBe(true);

  const policies = parse(readFileSync(join(dir, 'policies.yaml'), 'utf8')) as AgentPolicySource;
  expect(split).toMatchObject(lintAgentYaml(stringify({ ...source, policies }), dir));
  expect(split.compiled?.policies.re_success_ratio_min).toBe(0.5);
});

test.each(['missing.yaml', '../policies.yaml'])('Run Doctor refuses invalid policy reference %s', policies => {
  const source = parse(readFileSync(join(dir, 'agent.yaml'), 'utf8')) as { policies: AgentPolicySource };
  const result = lintAgentYaml(stringify({ ...source, policies }), dir);
  expect(result.ok).toBe(false);
  expect(result.compiled).toBeNull();
  expect(result.errors.some(error => error.startsWith('policies: '))).toBe(true);
});
