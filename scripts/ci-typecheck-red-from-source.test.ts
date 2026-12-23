// TSC-RED-FROM-SOURCE — a type RED read through .d.ts files blocks only when the source has the error too. Real compiler, four small files.
import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { serverBunPolicy } from '../src/kit/server-bun/index.js';
import { runGate, runTsc } from './ci-typecheck-changed.js';

const CHANGED = 'src/changed.ts';
/** `reason()` returns 'a' | 'b'. From source the literal widens where it is spread into a record; from its .d.ts it does not. */
const REASON = "export const reason = (x: boolean) => ({ code: x ? 'a' : 'b' });\n";
const REASON_DTS = "export declare const reason: (x: boolean) => { code: 'a' | 'b' };\n";
const WIDENS = "import { reason } from './reason.js';\nlet code = reason(true).code;\ncode = 'other';\nexport { code };\n";

function gate(changed: string, sourceRun?: { ran: boolean; out: string; why?: string }, blindFast = false, bunHome?: string) {
  const cwd = mkdtempSync(join(tmpdir(), 'tsc-from-source-'));
  const overlay = join(cwd, '.overlay');
  const runs: string[] = []; const logs: string[] = []; const errors: string[] = []; const exits: number[] = [];
  try {
    for (const d of ['src', 'apps/pwa/node_modules']) mkdirSync(join(cwd, d), { recursive: true });
    symlinkSync(resolve('node_modules'), join(cwd, 'node_modules'));
    const options = { compilerOptions: { strict: true, noEmit: true, module: 'nodenext', moduleResolution: 'nodenext', target: 'es2022', types: [], skipLibCheck: true } };
    for (const name of ['tsconfig.gate.json', 'tsconfig.pwa-env.json']) writeFileSync(join(cwd, name), JSON.stringify(options));
    writeFileSync(join(cwd, 'src/reason.ts'), REASON);
    writeFileSync(join(cwd, CHANGED), changed);
    // The gate removes an overlay after its pass, so each pass gets its own.
    const buildOverlay = () => {
      mkdirSync(join(overlay, 'src'), { recursive: true });
      writeFileSync(join(overlay, 'src/reason.d.ts'), REASON_DTS);
      cpSync(join(cwd, CHANGED), join(overlay, CHANGED));
      writeFileSync(join(overlay, 'tsconfig.overlay.json'), JSON.stringify({ ...options, files: [CHANGED] }));
      return { dir: overlay, config: 'tsconfig.overlay.json' };
    };
    runGate({
      cwd, env: {}, changedTsFiles: () => new Set([CHANGED]), requiredExportFields: () => [], literalUnionMembers: () => [],
      affectedRoots: () => ({ roots: new Set([CHANGED]) }), narrowPwaEnv: true,
      readBaselineDiagnostics: () => ({ diagnostics: [] }),
      resolveTscScript: () => resolve('node_modules/typescript/bin/tsc'),
      overlayFor: buildOverlay,
      ...(blindFast ? { tsgoScript: resolve('fast-compiler') } : bunHome ? { tsgoScript: resolve('src/kit/tsc-radius/bun-check.ts') } : {}),
      runTscCmd: (command) => {
        const from = command.includes('tsconfig.overlay.json') ? 'declarations' : /tsconfig\.gate-source\./.test(command) ? 'source' : 'other';
        if (command.includes('fast-compiler')) {
          runs.push(`fast:${from}`); // fails on the declarations, and does not see the error in the source
          return { ran: true, out: from === 'declarations' ? `${CHANGED}(2,14): error TS2322: fast\n` : '' };
        }
        if (command.includes('bun-check.ts')) { // the real one, run as the gate runs it, on a machine whose kept Bun is what `bunHome` holds
          const r = runTsc(`export NODE_ENV=test HOME='${bunHome}'; cd '${cwd}' && ${command}`);
          runs.push(`bun check: ${r.ran ? 'judged' : r.why}`);
          return r;
        }
        runs.push(from);
        if (from === 'source' && sourceRun) return sourceRun;
        const r = spawnSync('bash', ['-c', command], { cwd, encoding: 'utf8' });
        return { ran: true, out: r.stdout + r.stderr };
      },
      log: (m) => logs.push(m), warn: () => {}, error: (m) => errors.push(m),
      exit: ((code: number) => { exits.push(code); return undefined as never; }) as never,
    });
  } finally { rmSync(cwd, { recursive: true, force: true }); }
  return { runs, logs, errors: errors.join('\n'), exits };
}

test('an error only the .d.ts shows is not a RED', () => {
  const r = gate(WIDENS);
  expect(r.runs).toEqual(['declarations', 'source', 'declarations', 'source']); // the root pass, then the PWA environment pass
  expect(r.logs.join('\n')).toContain('오류 0건');
  expect([r.exits, r.errors]).toEqual([[], '']);
}, 60_000);

test('an error the source has stays a RED, told in the source\'s words', () => {
  const r = gate("import { reason } from './reason.js';\nexport const n: number = reason(true).code;\n");
  expect(r.runs).toEqual(['declarations', 'source', 'declarations', 'source']); // the root pass, then the PWA environment pass
  expect(r.exits).toEqual([1]);
  expect(r.errors).toContain('src/changed.ts(2,14): error TS2322');
}, 60_000);

test('a clean head never pays for the second read', () => {
  const r = gate("import { reason } from './reason.js';\nexport const c: string = reason(true).code;\n");
  expect(r.runs).toEqual(['declarations', 'declarations']);
  expect(r.exits).toEqual([]);
}, 60_000);

test('a source read that did not run is «not measured», never a pass', () => {
  const r = gate(WIDENS, { ran: false, out: '', why: 'no-free-slot' });
  expect(r.exits).toEqual([1]);
  expect(r.errors).toContain('못 쟀다');
}, 60_000);

test('the source is judged by the compiler that gave the RED, not by a faster one that misses the error', () => {
  const r = gate("import { reason } from './reason.js';\nexport const n: number = reason(true).code;\n", undefined, true);
  expect(r.runs).toEqual(['fast:declarations', 'declarations', 'source', 'fast:declarations', 'declarations', 'source']);
  expect(r.exits).toEqual([1]);
  expect(r.errors).toContain('src/changed.ts(2,14): error TS2322');
}, 60_000);

test('SERVER-BUN-PIN: `bun check` that cannot judge (no file · not the official one) leaves the verdict to tsc, for a red and for a clean head', () => {
  const home = mkdtempSync(join(tmpdir(), 'no-kept-bun-'));
  try {
    const red = "import { reason } from './reason.js';\nexport const n: number = reason(true).code;\n", clean = red.replace(': number', ': string');
    const none = gate(red, undefined, false, home);
    expect(none.runs).toEqual(['bun check: tsc 종료코드 70', 'declarations', 'source', 'bun check: tsc 종료코드 70', 'declarations', 'source']);
    expect([none.exits, none.errors.includes('src/changed.ts(2,14): error TS2322')]).toEqual([[1], true]);
    const { check } = serverBunPolicy();
    mkdirSync(join(home, `.bun-${check}`)); writeFileSync(join(home, `.bun-${check}`, 'bun'), '#!/bin/sh\nexit 0\n', { mode: 0o755 }); // it would pass everything
    const forged = gate(clean, undefined, false, home);
    expect(forged.runs).toEqual(['bun check: tsc 종료코드 70', 'declarations', 'bun check: tsc 종료코드 70', 'declarations']);
    expect(forged.exits).toEqual([]);
  } finally { rmSync(home, { recursive: true, force: true }); }
}, 60_000);

test('SERVER-BUN-PIN: with no room for tsc the lines of `bun check` are the RED, and the gate asked for the small size', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'bun-red-no-tsc-')), asked: string[] = [], errors: string[] = [], exits: number[] = [];
  try {
    for (const d of ['src', 'apps/pwa/node_modules']) mkdirSync(join(cwd, d), { recursive: true });
    symlinkSync(resolve('node_modules'), join(cwd, 'node_modules'));
    for (const name of ['tsconfig.gate.json', 'tsconfig.pwa-env.json']) writeFileSync(join(cwd, name), '{}');
    writeFileSync(join(cwd, CHANGED), 'export const n = 1;\n');
    const run = (says: string) => runGate({
      cwd, env: {}, changedTsFiles: () => new Set([CHANGED]), requiredExportFields: () => [], literalUnionMembers: () => [],
      affectedRoots: () => ({ roots: new Set([CHANGED]) }), narrowPwaEnv: true, readBaselineDiagnostics: () => ({ diagnostics: [] }), overlayFor: () => undefined,
      resolveTscScript: () => resolve('node_modules/typescript/bin/tsc'), tsgoScript: resolve('src/kit/tsc-radius/bun-check.ts'),
      withSlot: ((_kind: string, _owner: string, body: () => unknown, _log: unknown, compiler: string) => { asked.push(compiler); return compiler === 'tsc' ? { refused: 'no-free-slot' } : body(); }) as never,
      runTscCmd: () => ({ ran: true, out: says }),
      log: () => {}, warn: () => {}, error: (m) => errors.push(m), exit: ((code: number) => { exits.push(code); return undefined as never; }) as never,
    });
    run(''); expect([errors, exits, new Set(asked)]).toEqual([[], [], new Set(['bun'])]);
    run(`${CHANGED}(1,14): error TS2322: Type 'string' is not assignable to type 'number'.\n`);
    expect(exits).toEqual([1]);
    expect(errors.join('\n')).toContain('src/changed.ts(1,14): error TS2322');
  } finally { rmSync(cwd, { recursive: true, force: true }); }
}, 60_000);
