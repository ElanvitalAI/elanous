import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import ts from 'typescript';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './merged-files-parse.js';

test('git environment preserves required Next environment types', () => {
  const source = readFileSync(new URL('./merged-files-parse.ts', import.meta.url), 'utf8');
  const start = source.indexOf('    const env =');
  const end = source.indexOf("    g('init'", start);
  expect(source.includes('    const env =')).toBe(true);
  expect(end).toBeGreaterThan(start);
  const file = '/virtual/merged-files-parse-env.ts';
  const text = `declare const process: { env: { NODE_ENV: 'development' | 'production' | 'test'; [key: string]: string | undefined } };
    declare const repo: string;
    declare function spawnSync(command: string, args: string[], options: { encoding: 'utf8'; env: typeof process.env }): { stdout: string };
    ${source.slice(start, end)}`;
  const options: ts.CompilerOptions = { noEmit: true, strict: true, skipLibCheck: true, types: [], target: ts.ScriptTarget.ES2022 };
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (name, version, ...rest) => name === file ? ts.createSourceFile(name, text, version) : getSourceFile(name, version, ...rest);
  const program = ts.createProgram([file], options, host);
  const diagnostics = ts.getPreEmitDiagnostics(program).filter(d => d.file?.fileName === file);
  expect(diagnostics.map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n'))).toEqual([]);
});

test('MERGED-FILES-PARSE runs the real land-train path and records the repair evidence', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'merged-files-parse-'));
  const events: Array<{ kind: string; data: unknown }> = [];
  try {
    const ctx = {
      universeRoot,
      recorder: { event: (kind: string, data: unknown) => events.push({ kind, data }) },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({
      kind: 'land.merged-files-parse',
      data: {
        screen: true,
        alone: null,
        together: 1,
        names: true,
        beside: null,
        own: true,
        stopped: null,
        blind: 'throws',
        rc: 0,
        said: ['Main has a broken file: src/scene.ts does not parse on main: "run" has already been declared (brought by #3) · repair FU-MAIN'],
        goals: 1,
        goalSays: true,
        byteClean: [],
        landed: true,
        merged: [1],
        whole: true,
        brokenAfter: true,
      },
    });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000);

test('git environment keeps the process environment contract explicit', () => {
  const source = readFileSync(new URL('./merged-files-parse.ts', import.meta.url), 'utf8');
  expect(source).toContain('const env = { ...process.env } as typeof process.env;');
  expect(source).not.toContain('Object.fromEntries(Object.entries(process.env)');
});

test('MERGED-FILES-PARSE byte follow-up preserves later files and reports a clean land', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'merged-files-parse-byte-'));
  const events: Array<{ kind: string; data: unknown }> = [];
  try {
    const ctx = {
      universeRoot,
      recorder: { event: (kind: string, data: unknown) => events.push({ kind, data }) },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[1]!.run(ctx)).toEqual({ ok: true });
    expect(events).toHaveLength(1);
    expect(events[0]?.data).toMatchObject({ byteClean: [], landed: true, merged: [1], whole: true, brokenAfter: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000);
