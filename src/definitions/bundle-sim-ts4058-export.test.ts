import { expect, test } from 'bun:test';
import { resolve } from 'node:path';
import ts from 'typescript';

test('emits declarations for both bundle judge entry points', () => {
  const config = resolve(import.meta.dir, '../../tsconfig.json');
  const options = ts.readConfigFile(config, ts.sys.readFile);
  expect(options.error).toBeUndefined();
  const parsed = ts.parseJsonConfigFileContent(options.config, ts.sys, resolve(config, '..'));
  expect(parsed.errors).toEqual([]);

  const source = resolve(import.meta.dir, 'bundle-simulation.ts');
  const program = ts.createProgram([source], parsed.options);
  const declarations: string[] = [];
  const result = program.emit(program.getSourceFile(source)!, (file, contents) => {
    if (file.endsWith('/bundle-simulation.d.ts')) declarations.push(contents);
  }, undefined, true);

  expect(result.diagnostics.map(diagnostic => `TS${diagnostic.code}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')}`)).toEqual([]);
  expect(result.emitSkipped).toBe(false);
  expect(declarations).toHaveLength(1);
  expect(declarations[0]).toContain('function judgeSimulationBundle');
  expect(declarations[0]).toContain('function judgeInstalledSimulationBundle');
}, 60_000);
