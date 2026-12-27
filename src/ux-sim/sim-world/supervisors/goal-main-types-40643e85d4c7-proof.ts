// MAIN-TYPES-40643E85D4C7 — the two reported scene files typecheck with no TS2345 or TS2322.
import { spawnSync } from 'node:child_process';
import { readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { simWorldScenarios as anchor } from '../enterprise/rtcu-element-anchor-stable.js';
import { simWorldScenarios as preview } from '../graph/play-shows-a-message-without-sending.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const FILES = [
  'src/ux-sim/sim-world/enterprise/rtcu-element-anchor-stable.ts',
  'src/ux-sim/sim-world/graph/play-shows-a-message-without-sending.ts',
] as const;

/** The two errors TRAIN-MANAGER recorded. A repair that hides them still fails this list. */
const FORBIDDEN = ['TS2345', 'TS2322'] as const;

export function typeErrorsIn(repo: string): readonly string[] {
  const config = ts.readConfigFile(join(repo, 'tsconfig.json'), ts.sys.readFile);
  if (config.error) return [`tsconfig unreadable: ${ts.flattenDiagnosticMessageText(config.error.messageText, ' ')}`];
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, repo);
  if (parsed.errors.length) {
    return parsed.errors.map(d => `tsconfig invalid: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
  }
  const files = FILES.map(file => resolve(repo, file));
  const program = ts.createProgram(files, { ...parsed.options, noEmit: true });
  const found: string[] = [];
  for (const file of files) {
    const source = program.getSourceFile(file);
    if (!source) {
      found.push(`${file}: source missing`);
      continue;
    }
    for (const diagnostic of [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)]) {
      const where = diagnostic.start === undefined ? '?' : source.getLineAndCharacterOfPosition(diagnostic.start).line + 1;
      found.push(`${file}:${where}: TS${diagnostic.code}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`);
    }
  }
  return found;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-40643E85D4C7-PROOF',
  title: 'The two reported scene files typecheck with no TS2345 or TS2322',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    for (const file of FILES) {
      const text = readFileSync(resolve(repo, file), 'utf8');
      if (/\bas any\b|as unknown as|@ts-ignore|@ts-expect-error/.test(text)) {
        return simWorldFailure(file, 'repair uses a hidden type escape');
      }
    }
    const errors = typeErrorsIn(repo);
    ctx.recorder.event('main-types.diagnostics', { files: FILES.length, errors: errors.length });
    const forbidden = errors.filter(line => FORBIDDEN.some(code => line.includes(code)));
    if (forbidden.length) return simWorldFailure(forbidden.join('\n'), 'reported type errors remain');
    if (errors.length) return simWorldFailure(errors.join('\n'), 'scene files do not typecheck');
    return { ok: true };
  },
}, {
  id: 'GOAL-MAIN-TYPES-40643E85D4C7-COMPATIBILITY',
  title: 'Recipe host and scenario failure compatibility',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    const targets = [
      'src/ux-sim/sim-world/enterprise/rtcu-element-anchor-stable.ts',
      'src/ux-sim/sim-world/graph/play-shows-a-message-without-sending.ts',
    ];
    const project = join(ctx.universeRoot, 'typecheck.json');
    symlinkSync(join(root, 'node_modules'), join(ctx.universeRoot, 'node_modules'), 'dir');
    writeFileSync(project, JSON.stringify({
      extends: join(root, 'tsconfig.gate.json'),
      files: targets.map(file => join(root, file)),
      include: ['src/**/*.d.ts', 'scripts/**/*.d.ts', 'test/**/*.d.ts', 'apps/desktop/src/**/*.d.ts'].map(path => join(root, path)),
    }));
    const result = spawnSync(join(root, 'node_modules/.bin/tsgo'), ['--noEmit', '-p', project, '--pretty', 'false'], {
      cwd: root, encoding: 'utf8', timeout: 120_000, maxBuffer: 16 * 1024 * 1024,
    });
    if (result.error || result.signal || result.status === null) {
      return simWorldFailure(`Compiler incomplete: ${result.error?.message ?? result.signal ?? 'unknown'}`);
    }
    const output = `${result.stdout}${result.stderr}`;
    const diagnostics = output.split(/\r?\n/u).filter(line => targets.some(file => line.includes(file)) && /error TS\d+:/.test(line));
    ctx.recorder.event('main-types.compiler', { status: result.status, diagnostics });
    if (diagnostics.length) return simWorldFailure(`Target compiler diagnostics: ${diagnostics.join(' | ')}`);
    if (result.status !== 0 && (!/error TS\d+:/.test(output) || /^error TS\d+:/m.test(output))) return simWorldFailure(`Compiler failed without attributable diagnostics: exit ${result.status}: ${output}`);

    const anchored = await anchor[0]!.run(ctx);
    if (!anchored.ok) return simWorldFailure(`Anchor scene failed: ${anchored.diff}`);
    const played = await preview[0]!.run(ctx);
    if (!played.ok) return simWorldFailure(`Preview scene failed: ${played.diff}`);
    return { ok: true };
  },
}];
