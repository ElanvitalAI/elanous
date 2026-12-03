import { expect, test } from 'bun:test';
import { projectTabs, replaceInstructionLine } from './project-living';

test('project shows Changes only when a conversation contains a diff', () => {
  expect(projectTabs([])).toEqual(['Chat']);
  expect(projectTabs([{ blocks: [{ kind: 'tool_diff' }] }])).toEqual(['Chat', 'Changes']);
});

test('editing or forgetting one instruction preserves the other lines', () => {
  expect(replaceInstructionLine('Use Bun\nDeploy to staging', 0, 'Use Node')).toBe('Use Node\nDeploy to staging');
  expect(replaceInstructionLine('Use Bun\nDeploy to staging', 0, '')).toBe('Deploy to staging');
});
