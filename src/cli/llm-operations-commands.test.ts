import { expect, test } from 'bun:test';
import { Command } from 'commander';
import { registerLlmOperationsCommands } from './llm-operations-commands.js';
import { registerLlmDetectCommand } from './llm-detect-cli.js';

test('LLM operations own their command tree and remain available through llm', () => {
  const standalone = new Command('llm');
  registerLlmOperationsCommands(standalone);
  expect(standalone.commands.map(command => command.name())).toEqual(['pick', 'policy', 'savings']);

  const program = new Command();
  registerLlmDetectCommand(program);
  const llm = program.commands.find(command => command.name() === 'llm');
  expect(llm?.commands.map(command => command.name())).toEqual(['detect', 'pick', 'policy', 'savings']);
  const policy = llm?.commands.find(command => command.name() === 'policy');
  expect(policy?.commands.map(command => command.name())).toEqual(['show', 'lint', 'inject']);
});
