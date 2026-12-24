import { describe, expect, test } from 'bun:test';
import type { GraphNodeSpec } from '../../self-implement/graph-yaml.js';
import {
  approvalMessage,
  recipesFor,
  requiredContractForNode,
  resolveNodeRecipe,
  roleCommand,
} from './handler-call.js';

describe('RUNNER-SPLIT-HANDLER-CALL (src/graph-runner/runner/handler-call.ts)', () => {
  test('requiredContractForNode validates capability contract ids and rejects mismatched kinds', () => {
    const capNode = {
      nodeId: 'fetch',
      kind: 'capability',
      recipe: 'none',
      requires: 'kg.propagate@1',
    } as unknown as GraphNodeSpec;
    expect(requiredContractForNode(capNode)).toBe('kg.propagate@1');

    const badKind = {
      nodeId: 'bad',
      kind: 'agent',
      recipe: 'none',
      requires: 'kg.propagate@1',
    } as unknown as GraphNodeSpec;
    expect(() => requiredContractForNode(badKind)).toThrow(/only valid on capability nodes/);
  });

  test('recipesFor, roleCommand, and resolveNodeRecipe parse and resolve cmd, prompt, approval, and role recipes', () => {
    const recipes = recipesFor('/tmp/demo/graph.yaml', [
      'run-check:',
      '  command: echo ok',
      'ask-llm:',
      '  prompt: summarize $ARGUMENTS',
      'confirm-ship:',
      '  approval: Ship {{input.version}}?',
      '  command: echo shipped',
    ].join('\n'));

    expect(roleCommand('run-check', recipes, new Set(['run-check']))).toEqual({ command: 'echo ok' });
    expect(roleCommand('confirm-ship', recipes, new Set(['confirm-ship']))).toBeUndefined();

    const cmdNode = { nodeId: 'c', kind: 'agent', recipe: 'cmd:run-check' } as unknown as GraphNodeSpec;
    expect(resolveNodeRecipe(cmdNode, recipes, new Set())).toEqual({ command: { command: 'echo ok' } });

    const promptNode = { nodeId: 'p', kind: 'prompt', recipe: 'prompt:ask-llm' } as unknown as GraphNodeSpec;
    expect(resolveNodeRecipe(promptNode, recipes, new Set()).prompt?.prompt).toBe('summarize $ARGUMENTS');

    const approvalNode = { nodeId: 'a', kind: 'hitl', recipe: 'approval:confirm-ship' } as unknown as GraphNodeSpec;
    const resolvedApproval = resolveNodeRecipe(approvalNode, recipes, new Set());
    expect(resolvedApproval.approval?.approval).toBe('Ship {{input.version}}?');
    expect(resolvedApproval.command?.command).toBe('echo shipped');
  });

  test('approvalMessage interpolates input placeholders and validates release versions', () => {
    expect(approvalMessage('Ship {{input.version}}?', { version: '0.4.12' }, true)).toBe('Ship 0.4.12?');
    expect(() => approvalMessage('Ship {{input.version}}?', { version: 'bad' }, true)).toThrow(/must be a release version/);
    expect(() => approvalMessage('Ship {{input.missing}}?', {}, false)).toThrow(/is missing/);
  });
});

test('two-option approval recipes preserve their question and command', () => {
  const node = { nodeId: 'approve', kind: 'hitl', recipe: 'approval:ship', hitl: { options: [
    { key: 'y', exit: 'ok' }, { key: 'N', exit: 'fail', default: true },
  ] } } as unknown as GraphNodeSpec;
  const result = resolveNodeRecipe(node, { ship: { approval: 'Ship the release?', command: 'echo shipped' } }, new Set());
  expect(result.approval?.approval).toBe('Ship the release? y → ok, N → fail (default)');
  expect(result.command?.command).toBe('echo shipped');
});
